import { afterEach, describe, expect, test, vi, type MockInstance } from "vitest"
import path from "path"
import { readFile } from "fs/promises"
import { Agent } from "../../src/agent/agent"
import type { Provider } from "../../src/provider/provider"
import { Instance } from "../../src/project/instance"
import { Bus } from "../../src/bus"
import { Permission } from "../../src/permission"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { SessionProcessor } from "../../src/session/processor"
import { MessageV2 } from "../../src/session/message-v2"
import { resolvePromptLoopErrorTransition } from "../../src/session/prompt/prompt-loop-errors"
import { providerFallbackSwitchState } from "../../src/session/prompt/prompt-helpers"
import { SessionRetry } from "../../src/session/retry"
import { ProviderConcurrencyGovernor } from "../../src/provider/concurrency-governor"
import { MessageID, SessionID, PartID } from "../../src/session/schema"
import { TaskQueue } from "../../src/session/task-queue"
import { tmpdir } from "../fixture/fixture"
import * as ImageResize from "../../src/session/image-resize"
import { preparePromptRequest } from "../../src/session/prompt/prompt-request-build"
import { Recorder } from "../../src/replay/recorder"
import { Snapshot } from "../../src/snapshot"
import { DesktopBrowser } from "../../src/mcp/desktop-browser"
import { PassThrough } from "node:stream"
import { streamText, type ModelMessage } from "ai"
import { CliLanguageModel } from "../../src/provider/cli/cli-language-model"
import { codexCliParser } from "../../src/provider/cli/parser"
import { Process } from "../../src/util/process"
import { ProviderID, ModelID } from "../../src/provider/schema"
import { TokenLedger } from "../../src/provider/token-ledger"
import { TokenEstimate } from "../../src/provider/token-estimate"
import { ObservedWindow } from "../../src/provider/observed-window"
import { SessionCompaction } from "../../src/session/compaction"
import { completionClamp } from "../../src/session/compaction-budget"
import { StreamRepetition } from "../../src/session/stream-repetition"
import {
  maybeScheduleUsageCompaction,
  maybeSchedulePreflightCompaction,
} from "../../src/session/prompt/prompt-loop-compaction"

const model: Provider.Model = {
  id: "test-model" as any,
  providerID: "test" as any,
  name: "Test",
  family: "test",
  api: {
    id: "test-model",
    url: "https://example.com",
    npm: "@ai-sdk/openai-compatible",
  },
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: false,
    toolcall: true,
    input: { text: true, audio: false, image: false, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
  limit: {
    context: 128_000,
    output: 8_192,
  },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-01-01",
}

let imageResizeSpy: MockInstance | undefined
let streamSpy: MockInstance | undefined
let sleepSpy: MockInstance | undefined
let lastStreamErrorSpy: MockInstance | undefined

afterEach(() => {
  imageResizeSpy?.mockRestore()
  imageResizeSpy = undefined
  streamSpy?.mockRestore()
  streamSpy = undefined
  sleepSpy?.mockRestore()
  sleepSpy = undefined
  lastStreamErrorSpy?.mockRestore()
  lastStreamErrorSpy = undefined
})

function processorDependencies(overrides: Partial<SessionProcessor.Dependencies>): SessionProcessor.Dependencies {
  return {
    stream: (input) => LLM.stream(input),
    lastStreamError: (stream) => LLM.lastStreamError(stream),
    sleep: (ms, signal) => SessionRetry.sleep(ms, signal),
    ...overrides,
  }
}

async function createProcessorFixture(root: string, deps?: SessionProcessor.Dependencies, abort = AbortSignal.any([])) {
  const session = await Session.create({})
  const user = await Session.updateMessage({
    id: MessageID.ascending(),
    sessionID: session.id,
    role: "user",
    time: { created: Date.now() },
    agent: "build",
    model: { providerID: model.providerID, modelID: model.id },
    tools: {},
    mode: "build",
  } as MessageV2.User)
  const assistant = await Session.updateMessage({
    id: MessageID.ascending(),
    parentID: user.id,
    sessionID: session.id,
    role: "assistant",
    mode: "build",
    agent: "build",
    path: { cwd: root, root },
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    modelID: model.id,
    providerID: model.providerID,
    time: { created: Date.now() },
  } as MessageV2.Assistant)
  const processor = SessionProcessor.create(
    {
      assistantMessage: assistant as MessageV2.Assistant,
      sessionID: session.id,
      model,
      abort,
    },
    deps,
  )
  const streamInput: LLM.StreamInput = {
    user: user as MessageV2.User,
    agent: await Agent.get("build"),
    abort,
    sessionID: session.id,
    system: [],
    messages: [{ role: "user", content: "normal" }],
    tools: {},
    model,
  }
  return { processor, streamInput }
}

function successfulTextStream(text = "done") {
  return {
    fullStream: (async function* () {
      yield { type: "start" }
      yield { type: "start-step" }
      yield { type: "text-start", id: "text_1" }
      yield { type: "text-delta", id: "text_1", text }
      yield { type: "text-end", id: "text_1" }
      yield {
        type: "finish-step",
        finishReason: "stop",
        usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
      }
      yield { type: "finish" }
    })(),
  } as any
}

describe("session.processor", () => {
  test("anchors the rendered request without treating durable IDs as model-message offsets", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream: async () => successfulTextStream() }),
        )
        const messages: ModelMessage[] = [
          { role: "user", content: "Read the file" },
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "call", toolName: "read", input: {} }] },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "call",
                toolName: "read",
                output: { type: "text", value: "x".repeat(4_000) },
              },
            ],
          },
        ]
        await processor.process({ ...streamInput, messages, messageIDs: ["user", "assistant"] })
        const tail: ModelMessage = { role: "user", content: "Continue" }
        const ledger = TokenLedger.forSession(streamInput.sessionID)
        const breakdown = ledger.current({
          messageIDs: ["user", "assistant", "next"],
          revision: TokenLedger.revisionFor(streamInput.sessionID),
          routeKey: ObservedWindow.routeKeyFor(model),
          tail: { system: [], messages: [...messages, tail] },
        })
        expect(breakdown.measured).toBe(100)
        expect(breakdown.estimated).toBe(TokenEstimate.messageTokens(tail))
      },
    })
  })

  test("two native CLI turns preserve consumption without inflating the next request or its calibrated window", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const nativeModel: Provider.Model = {
          ...model,
          providerID: ProviderID.make("codex-cli"),
          id: ModelID.make("synthetic-model"),
          api: { ...model.api, npm: "cli" },
          capabilities: { ...model.capabilities, toolcall: false },
          limit: { context: 200_000, output: 8_000 },
        }
        const cli = new CliLanguageModel({
          providerID: nativeModel.providerID,
          modelID: nativeModel.id,
          binary: "synthetic-cli",
          args: [],
          parser: codexCliParser,
          promptMode: "arg",
          promptFlag: "-p",
        })
        const originalSpawn = Process.spawn
        const spawn = vi.spyOn(Process, "spawn").mockImplementation((cmd, options) => {
          if (cmd[0] !== "synthetic-cli") return originalSpawn(cmd, options)
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const exited = new Promise<number>((resolve) =>
            setTimeout(() => {
              stdout.end(
                [
                  { type: "item.completed", item: { type: "agent_message", text: "Synthetic completed work." } },
                  {
                    type: "turn.completed",
                    usage: { input_tokens: 600_000, cached_input_tokens: 500_000, output_tokens: 80 },
                  },
                ]
                  .map((event) => JSON.stringify(event))
                  .join("\n") + "\n",
              )
              stderr.end()
              resolve(0)
            }, 0),
          )
          return {
            stdout,
            stderr,
            exited,
            exitCode: null,
            signalCode: null,
            kill: () => true,
            stdin: null,
          } as unknown as Process.Child
        })
        const success = vi.spyOn(ObservedWindow.store(), "recordSuccess")
        const create = vi.spyOn(SessionCompaction, "create").mockResolvedValue(undefined)
        try {
          const session = await Session.create({})
          const ref = { providerID: nativeModel.providerID, modelID: nativeModel.id }
          const messages: ModelMessage[] = []
          const ids: string[] = []
          const agent = await Agent.get("build")
          const ledger = TokenLedger.forSession(session.id)
          for (let turn = 0; turn < 2; turn++) {
            const user = await Session.updateMessage({
              id: MessageID.ascending(),
              sessionID: session.id,
              role: "user",
              agent: "build",
              model: ref,
              time: { created: Date.now() },
            })
            if (user.role !== "user") throw new Error("Expected synthetic user")
            const text = "Synthetic input. ".repeat(450)
            await Session.updatePart({
              id: PartID.ascending(),
              sessionID: session.id,
              messageID: user.id,
              type: "text",
              text,
            })
            messages.push({ role: "user", content: text })
            ids.push(user.id)
            const request = ledger.current({
              messageIDs: ids,
              revision: "0",
              toolSchemaHash: "",
              systemHash: "",
              routeKey: ObservedWindow.routeKeyFor(nativeModel),
              tail: { system: [], messages },
            })
            expect(request.total).toBeLessThan(20_000)
            expect(
              completionClamp({ context: 200_000, used: request.total, reserve: 20_000, staticCeiling: 8_000 }),
            ).toBe(8_000)
            const assistant = await Session.updateMessage({
              id: MessageID.ascending(),
              parentID: user.id,
              sessionID: session.id,
              role: "assistant",
              agent: "build",
              mode: "build",
              path: { cwd: tmp.path, root: tmp.path },
              modelID: nativeModel.id,
              providerID: nativeModel.providerID,
              time: { created: Date.now() },
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            if (assistant.role !== "assistant") throw new Error("Expected synthetic assistant")
            const processor = SessionProcessor.create(
              { assistantMessage: assistant, sessionID: session.id, model: nativeModel, abort: AbortSignal.any([]) },
              processorDependencies({
                stream: async (input) =>
                  streamText({ model: cli, messages: input.messages, maxRetries: 0 }) as unknown as Awaited<
                    ReturnType<typeof LLM.stream>
                  >,
              }),
            )
            expect(
              await processor.process({
                user,
                agent,
                abort: AbortSignal.any([]),
                sessionID: session.id,
                system: [],
                messages,
                messageIDs: [...ids],
                tools: {},
                model: nativeModel,
              }),
            ).toBe("continue")
            const persisted = await MessageV2.get({ sessionID: session.id, messageID: assistant.id })
            expect(persisted.info).toMatchObject({
              role: "assistant",
              tokens: { input: 100_000, cache: { read: 500_000 }, scope: "run" },
            })
            expect(processor.message.error).toBeUndefined()
            expect(processor.lastStepUsage?.context?.input).toBeGreaterThan(0)
            expect(persisted.parts.find((part) => part.type === "step-finish")).toMatchObject({
              tokens: { scope: "run", context: processor.lastStepUsage?.context },
            })
            expect(
              await maybeScheduleUsageCompaction({
                sessionID: session.id,
                agent: "build",
                userModel: ref,
                model: nativeModel,
                lastFinished: processor.message,
                lastFinishedStepTokens: processor.lastStepUsage,
              }),
            ).toBe(false)
            messages.push({ role: "assistant", content: "Synthetic completed work." })
            ids.push(assistant.id)
          }
          expect(success).not.toHaveBeenCalled()
          expect(create).not.toHaveBeenCalled()
          expect(TokenLedger.driftFor(ObservedWindow.routeKeyFor(nativeModel))).toBe(1)
          expect(
            await maybeSchedulePreflightCompaction({
              sessionID: session.id,
              agent: "build",
              agentInfo: agent,
              userModel: ref,
              model: nativeModel,
              userParts: [],
              system: [],
              requestMessages: [...messages, { role: "user", content: "x".repeat(900_000) }],
              omitToolSchemas: true,
            }),
          ).toEqual({ action: "compact" })
          expect(create).toHaveBeenCalledTimes(1)
        } finally {
          spawn.mockRestore()
          success.mockRestore()
          create.mockRestore()
        }
      },
    })
  })

  test("preserves distinct generated tests that share fenced setup code", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const output = Array.from({ length: 40 }, (_, i) =>
          [
            `Test ${i} covers its own input and expected output.`,
            "```ts",
            `test("case ${i}", async () => {`,
            "  await using tmp = await tmpdir({ git: true })",
            `  expect(await search(tmp.path, "case ${i}")).toHaveLength(${i})`,
            "})",
            "```",
            "",
          ].join("\n"),
        ).join("\n")
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream: async () => successfulTextStream(output) }),
        )
        await processor.process(streamInput)
        expect(processor.message.error).toBeUndefined()
        const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        expect(persisted.parts.find((part) => part.type === "text")).toMatchObject({ text: output.trimEnd() })
      },
    })
  })

  test("records the typed diagnostic when a true output loop stops the stream", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const events = vi.spyOn(Recorder, "emit")
        try {
          const { processor, streamInput } = await createProcessorFixture(
            tmp.path,
            processorDependencies({
              stream: async () =>
                successfulTextStream("The model keeps repeating this sentence without progress.\n".repeat(100)),
            }),
          )
          expect(await processor.process(streamInput)).toBe("stop")
          expect(processor.message.error?.name).toBe("MessageOutputLoopError")
          expect(events).toHaveBeenCalledWith(
            expect.objectContaining({
              type: "error",
              errorType: "MessageOutputLoopError",
              message: expect.stringContaining("Model output loop detected"),
            }),
          )
        } finally {
          events.mockRestore()
        }
      },
    })
  })

  test("an unclosed reasoning fence does not hide a prose loop in text", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const output = Array.from(
          { length: 70 },
          (_, i) =>
            `I need to recheck the same source again before I can proceed with the change.\nPass ${i} is next.\n`,
        ).join("")
        const stream = successfulTextStream(output)
        const textEvents = stream.fullStream
        stream.fullStream = (async function* () {
          for await (const event of textEvents) {
            if (event.type === "text-start") {
              yield { type: "reasoning-start", id: "reasoning_1" }
              yield { type: "reasoning-delta", id: "reasoning_1", text: "Here is a draft:\n```ts\n" }
              yield { type: "reasoning-end", id: "reasoning_1" }
            }
            yield event
          }
        })()
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream: async () => stream }),
        )
        expect(await processor.process(streamInput)).toBe("stop")
        expect(processor.message.error?.name).toBe("MessageOutputLoopError")
      },
    })
  })

  test.each(["completed", "interrupted"] as const)("preserves interleaved text blocks when %s", async (outcome) => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const stream = successfulTextStream()
        const events = stream.fullStream
        stream.fullStream = (async function* () {
          for await (const event of events) {
            if (event.type === "text-start") {
              yield { type: "text-start", id: "first" }
              yield { type: "text-delta", id: "first", text: "First " }
              yield { type: "text-start", id: "second" }
              yield { type: "text-delta", id: "second", text: "Second " }
              yield { type: "text-delta", id: "first", text: "block" }
              yield { type: "text-delta", id: "second", text: "block" }
              if (outcome === "interrupted") throw new Error("connection lost")
              yield { type: "text-end", id: "second" }
              yield { type: "text-end", id: "first" }
            } else if (event.type !== "text-delta" && event.type !== "text-end") {
              yield event
            }
          }
        })()
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream: async () => stream }),
        )
        expect(await processor.process(streamInput)).toBe(outcome === "completed" ? "continue" : "stop")
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const parts = saved.parts.filter((part) => part.type === "text")
        expect(parts.map((part) => part.text)).toEqual(["First block", "Second block"])
        expect(parts.every((part) => typeof part.time?.end === "number")).toBe(true)
      },
    })
  })

  test.each(["image/png", "application/pdf"])(
    "keeps current user media and stops instead of answering after silently stripping it: %s",
    async (mime) => {
      await using tmp = await tmpdir({ git: true, config: { attachment: { image: { auto_resize: false } } } })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const { processor, streamInput } = await createProcessorFixture(tmp.path)
          const parts: MessageV2.FilePart[] = Array.from({ length: 2 }, (_, index) => ({
            id: PartID.ascending(),
            messageID: streamInput.user.id,
            sessionID: streamInput.sessionID,
            type: "file",
            mime,
            filename: `comparison-${index}`,
            url: `data:${mime};base64,${Buffer.alloc(600_000, index).toString("base64")}`,
          }))
          await Session.updateParts(parts)
          const messages = [{ info: streamInput.user, parts }]
          const original = JSON.stringify(messages)
          imageResizeSpy = vi.spyOn(ImageResize, "maybeResizeImage")
          const request = await preparePromptRequest({
            sessionID: streamInput.sessionID,
            messages,
            lastUser: streamInput.user,
            step: 1,
            isLastStep: false,
            agent: streamInput.agent,
            model,
            cache: {},
            structuredPrompt: "",
            environmentOverride: [],
          })
          streamSpy = vi
            .spyOn(LLM, "stream")
            .mockRejectedValueOnce(new MessageV2.RequestTooLargeError({ message: "request too large" }))
            .mockRejectedValueOnce(new MessageV2.RequestTooLargeError({ message: "request too large" }))
            .mockResolvedValueOnce(successfulTextStream("I cannot see the images"))
          const result = await processor.process(
            { ...streamInput, messages: request.requestMessages },
            {
              mediaRecovery: {
                projection: "normal",
                mediaCount: request.mediaCount,
                protectedMediaCount: request.protectedMediaCount,
                project: request.projectMessages,
              },
            },
          )
          expect(result).toBe("stop")
          expect(imageResizeSpy).not.toHaveBeenCalled()
          expect(streamSpy).toHaveBeenCalledTimes(1)
          expect(processor.message.error?.name).toBe("RequestTooLargeError")
          expect(processor.message.error?.data.message).toContain("preserved")
          expect(JSON.stringify(messages)).toBe(original)
          expect(
            (await MessageV2.get({ sessionID: streamInput.sessionID, messageID: streamInput.user.id })).parts,
          ).toEqual(parts)
          expect((await Session.messages({ sessionID: streamInput.sessionID })).at(-1)?.info).toMatchObject({
            error: { name: "RequestTooLargeError" },
          })
        },
      })
    },
  )

  test("skips unchanged media projections instead of resending an identical oversized request", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const messages = [{ role: "user" as const, content: "historical media ".repeat(100) }]
        streamSpy = vi
          .spyOn(LLM, "stream")
          .mockRejectedValueOnce(new MessageV2.RequestTooLargeError({ message: "request too large" }))
          .mockResolvedValueOnce(successfulTextStream())
        const project = vi.fn(async (mode: "normal" | "degraded" | "stripped") =>
          mode === "degraded" ? structuredClone(messages) : [{ role: "user" as const, content: "smaller" }],
        )
        const result = await processor.process(
          { ...streamInput, messages },
          {
            mediaRecovery: { projection: "normal", mediaCount: 2, project },
          },
        )
        expect(result).toBe("continue")
        expect(streamSpy).toHaveBeenCalledTimes(2)
        expect(streamSpy.mock.calls[1][0].messages).toEqual([{ role: "user", content: "smaller" }])
        expect(project.mock.calls.map(([mode]) => mode)).toEqual(["degraded", "stripped"])
      },
    })
  })

  test.each([false, true])("recovers both original images with tail reminders enabled: %s", async (tailReminders) => {
    await using tmp = await tmpdir({ git: true, config: { experimental: { tail_reminders: tailReminders } } })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { PhotonImage } = await import("@silvia-odwyer/photon-node")
        const width = 900,
          height = 600
        const pixels = new Uint8Array(width * height * 4)
        let seed = 1234567
        for (let i = 0; i < pixels.length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
          pixels[i] = i % 4 === 3 ? 255 : seed >>> 24
        }
        const image = new PhotonImage(pixels, width, height)
        let url: string
        try {
          url = `data:image/png;base64,${Buffer.from(image.get_bytes()).toString("base64")}`
        } finally {
          image.free()
        }
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const parts: MessageV2.FilePart[] = Array.from({ length: 2 }, (_, index) => ({
          id: PartID.ascending(),
          messageID: streamInput.user.id,
          sessionID: streamInput.sessionID,
          type: "file",
          mime: "image/png",
          filename: `comparison-${index}.png`,
          url,
        }))
        await Session.updateParts(parts)
        const reminder: MessageV2.TextPart = {
          id: PartID.ascending(),
          messageID: streamInput.user.id,
          sessionID: streamInput.sessionID,
          type: "text",
          text: "Keep both original images and follow the latest request.",
          synthetic: true,
          metadata: { axDynamicReminder: true },
        }
        const messages: MessageV2.WithParts[] = [{ info: streamInput.user, parts: [...parts, reminder] }]
        const original = JSON.stringify(messages)
        const request = await preparePromptRequest({
          sessionID: streamInput.sessionID,
          messages,
          lastUser: streamInput.user,
          step: 1,
          isLastStep: false,
          agent: streamInput.agent,
          model,
          cache: {},
          structuredPrompt: "",
          environmentOverride: [],
        })
        const requestBytes: number[] = []
        streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async (input: LLM.StreamInput) => {
          const wire = JSON.stringify(input.messages)
          expect(wire.split(reminder.text)).toHaveLength(2)
          if (tailReminders) expect(input.messages.at(-1)).toEqual({ role: "user", content: reminder.text })
          requestBytes.push(Buffer.byteLength(wire))
          if (Buffer.byteLength(wire) > 1200 * 1024)
            throw Object.assign(new Error("request too large"), { statusCode: 413 })
          const images = [...wire.matchAll(/data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)/g)]
          expect(images).toHaveLength(2)
          for (const match of images) {
            const decoded = PhotonImage.new_from_byteslice(Buffer.from(match[1], "base64"))
            try {
              expect([decoded.get_width(), decoded.get_height()]).toEqual([width, height])
            } finally {
              decoded.free()
            }
          }
          return successfulTextStream("Both images are available for comparison")
        })
        const result = await processor.process(
          { ...streamInput, messages: request.requestMessages },
          {
            mediaRecovery: {
              projection: "normal",
              mediaCount: request.mediaCount,
              protectedMediaCount: request.protectedMediaCount,
              project: request.projectMessages,
            },
          },
        )
        expect(result).toBe("continue")
        expect(requestBytes).toHaveLength(2)
        expect(requestBytes[0]).toBeGreaterThan(1200 * 1024)
        expect(requestBytes[1]).toBeLessThan(1200 * 1024)
        expect(processor.message.error).toBeUndefined()
        expect(JSON.stringify(messages)).toBe(original)
        expect(parts.every((part) => part.url === url && part.mime === "image/png")).toBe(true)
        expect(
          (await MessageV2.get({ sessionID: streamInput.sessionID, messageID: streamInput.user.id })).parts,
        ).toEqual(parts)
      },
    })
  })

  test("cancellation during media projection does not send another request or start compaction", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const controller = new AbortController()
        const { processor, streamInput } = await createProcessorFixture(tmp.path, undefined, controller.signal)
        streamSpy = vi
          .spyOn(LLM, "stream")
          .mockRejectedValue(new MessageV2.RequestTooLargeError({ message: "request too large" }))
        const project = vi.fn(async () => {
          controller.abort()
          return [{ role: "user" as const, content: "smaller" }]
        })
        const result = await processor.process(streamInput, {
          mediaRecovery: {
            projection: "normal",
            mediaCount: 2,
            protectedMediaCount: 2,
            project,
          },
        })
        expect(result).toBe("stop")
        expect(streamSpy).toHaveBeenCalledTimes(1)
        expect(project).toHaveBeenCalledTimes(1)
        expect(processor.message.error?.name).toBe("MessageAbortedError")
      },
    })
  })

  test("recovers request-too-large failures through the bounded media projection ladder", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        streamInput.messages = [{ role: "user", content: "normal".repeat(20) }]
        const requestTooLarge = () =>
          new MessageV2.RequestTooLargeError({ message: "request entity too large" }).toObject()
        streamSpy = vi
          .spyOn(LLM, "stream")
          .mockRejectedValueOnce(requestTooLarge())
          .mockRejectedValueOnce(requestTooLarge())
          .mockResolvedValueOnce(successfulTextStream())
        const project = vi.fn(async (projection: "normal" | "degraded" | "stripped") => [
          { role: "user" as const, content: projection.repeat(projection === "degraded" ? 2 : 1) },
        ])
        const projections: string[] = []

        const result = await processor.process(streamInput, {
          mediaRecovery: {
            projection: "normal",
            mediaCount: 4,
            project,
            onProjection: (projection) => projections.push(projection),
          },
        })

        expect(result).toBe("continue")
        expect(streamSpy).toHaveBeenCalledTimes(3)
        expect(streamSpy.mock.calls.map((call) => call[0].messages)).toEqual([
          [{ role: "user", content: "normal".repeat(20) }],
          [{ role: "user", content: "degraded".repeat(2) }],
          [{ role: "user", content: "stripped" }],
        ])
        expect(project.mock.calls.map((call) => call[0])).toEqual(["degraded", "stripped"])
        expect(projections).toEqual(["degraded", "stripped"])
        expect(processor.message.error).toBeUndefined()
      },
    })
  })

  test("recognizes nonthrowing stream 413 errors and compacts only after media is stripped", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        streamInput.messages = [{ role: "user", content: "normal".repeat(20) }]
        const requestTooLarge = Object.assign(new Error("413 status code (no body)"), { statusCode: 413 })
        streamSpy = vi
          .spyOn(LLM, "stream")
          .mockResolvedValueOnce({
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              yield { type: "finish-step", finishReason: "error", usage: undefined }
              yield { type: "finish" }
            })(),
          } as any)
          .mockRejectedValue(requestTooLarge)
        lastStreamErrorSpy = vi.spyOn(LLM, "lastStreamError").mockReturnValue(requestTooLarge)
        const project = vi.fn(async (projection: "normal" | "degraded" | "stripped") => [
          { role: "user" as const, content: projection.repeat(projection === "degraded" ? 2 : 1) },
        ])

        const result = await processor.process(streamInput, {
          mediaRecovery: {
            projection: "normal",
            mediaCount: 1,
            project,
          },
        })

        expect(result).toBe("compact_request_too_large")
        expect(streamSpy).toHaveBeenCalledTimes(3)
        expect(project.mock.calls.map((call) => call[0])).toEqual(["degraded", "stripped"])
        expect(lastStreamErrorSpy).toHaveBeenCalledTimes(1)
        expect(processor.message.error).toBeUndefined()
      },
    })
  })

  test("compacts on a nonthrowing stream context-overflow error", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const contextOverflow = {
          type: "error",
          error: { code: "context_length_exceeded" },
        }
        const stream = vi.fn(
          async () =>
            ({
              fullStream: (async function* () {
                yield { type: "start" }
                yield { type: "start-step" }
                yield { type: "finish-step", finishReason: "error", usage: undefined }
                yield { type: "finish" }
              })(),
            }) as any,
        )
        const lastStreamError = vi.fn(() => contextOverflow)
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream, lastStreamError }),
        )

        const result = await processor.process(streamInput)

        expect(result).toBe("compact")
        expect(stream).toHaveBeenCalledTimes(1)
        expect(lastStreamError).toHaveBeenCalledTimes(1)
        expect(processor.message.error).toBeUndefined()
      },
    })
  })

  test("flushes pending deltas before breaking for compaction", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    const start = src.indexOf("if (needsCompaction) {")
    const end = src.indexOf("\n                break", start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)

    // Delta flush must be awaited so events are delivered before compaction rewrites history (BUG-4).
    expect(src.slice(start, end)).toContain("await deltaBatcher.flush()")
    // Part finalization is consolidated into the final DB transaction (BUG-5),
    // so persistFinalizedInFlightParts should NOT appear in the compaction block.
    expect(src.slice(start, end)).not.toContain("persistFinalizedInFlightParts")
  })

  test("finalizes in-flight parts in the final transaction, not in the catch block", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    // persistFinalizedInFlightParts was removed — part finalization is now
    // inlined into the single final DB transaction (BUG-5).
    expect(src).not.toContain("persistFinalizedInFlightParts")
    // The final transaction must write every finalized part alongside other
    // cleanup, using the synchronous writers so a failed row write throws and
    // rolls the batch back instead of rejecting in the background after it
    // commits. A part made durable earlier was only stored (see persistEarly):
    // this write is also the one and only announcement of its final value.
    expect(src).toContain("for (const p of finalizedParts) Session.updatePartSync(p)")
  })

  test("resets short-lived tool loop state across compaction", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    expect(src).toContain("const resetShortLivedToolLoopState = () => {")
    expect(src).not.toContain("recentToolRing.length = 0")
    expect(src).toContain("toolCallTimestamps.length = 0")
    expect(src).toContain("for (const key of Object.keys(toolInputCache)) delete toolInputCache[key]")
    const start = src.indexOf("if (needsCompaction) {")
    const end = src.indexOf("\n                break", start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(src.slice(start, end)).toContain("resetShortLivedToolLoopState()")
  })

  test("resets short-lived tool loop state across processor errors", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    const catchStart = src.indexOf("} catch (e: unknown) {")
    // Per-provider circuit breaker (STAB-14b) passes providerID into retryable().
    const retryStart = src.indexOf(
      "const retry = replayUnsafe ? undefined : SessionRetry.retryable(error, input.model.providerID)",
      catchStart,
    )
    expect(catchStart).toBeGreaterThan(-1)
    expect(retryStart).toBeGreaterThan(catchStart)
    expect(src.slice(catchStart, retryStart)).toContain("resetShortLivedToolLoopState()")
  })

  test("continue-loop-on-deny config is read per process call", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    expect(src).not.toContain("cachedShouldBreak")
    expect(src).toContain(
      "const shouldBreak = autonomous ? false : (await Config.get()).experimental?.continue_loop_on_deny !== true",
    )
  })

  test("delta batch timer does not keep the process alive", async () => {
    // Batched in session/delta-batcher.ts (PERF-05); processor wires it with
    // onFlushError so timer failures never become unhandled rejections.
    const batcherSrc = await readFile(path.join(import.meta.dirname, "../../src/session/delta-batcher.ts"), "utf-8")
    expect(batcherSrc).toContain("scheduleUnref")
    const timeoutSrc = await readFile(path.join(import.meta.dirname, "../../../util/src/timeout.ts"), "utf-8")
    expect(timeoutSrc).toContain("id.unref?.()")
    expect(batcherSrc).toContain("onFlushError")
    const processorSrc = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    expect(processorSrc).toContain('import { createDeltaBatcher } from "./delta-batcher"')
    expect(processorSrc).toContain("onFlushError:")
    expect(processorSrc).toContain("partWriteBatcher")
  })

  test("appends already-wrapped error-pattern guidance without re-wrapping it", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    // guidance() already returns a <system-reminder> block (pinned by
    // tool-error-pattern.test.ts), so the call site must not wrap it again.
    expect(src).toContain("annotatedError = `${base}\\n\\n${guidance}`")
    expect(src).not.toContain("annotatedError = `${base}\\n\\n<system-reminder>\\n${guidance}\\n</system-reminder>`")
  })

  test("sanitizes tool output before appending doom-loop reminders", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    expect(src).toContain("`${sanitizeForXmlTag(value.output.output)}\\n\\n<system-reminder>")
  })

  test("stores sanitized rejected permission and question errors", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    expect(src).toContain("const sanitizedError = sanitizeForXmlTag(errorMsg)")
    expect(src).toContain("let annotatedError = sanitizedError")
  })

  test("clears per-attempt tool rate-limit timestamps before retrying", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/processor-impl.ts"), "utf-8")
    const catchStart = src.indexOf("} catch (e: unknown) {")
    const retryStart = src.indexOf("const errStack", catchStart)
    expect(catchStart).toBeGreaterThan(-1)
    expect(retryStart).toBeGreaterThan(catchStart)
    expect(src.slice(catchStart, retryStart)).toContain("resetShortLivedToolLoopState()")
  })

  test("provider fallback only partially resets consecutive error budget", async () => {
    const fallbackSwitch = providerFallbackSwitchState({
      current: { providerID: "current" as any, modelID: "model-a" as any },
      fallback: { providerID: "fallback" as any, modelID: "model-b" as any },
      errorMessage: "rate limited",
      consecutiveErrors: 5,
    })

    const transition = await resolvePromptLoopErrorTransition(
      {
        sessionID: SessionID.descending(),
        currentModel: { providerID: "current" as any, modelID: "model-a" as any },
        error: new Error("rate limited"),
        consecutiveErrors: 4,
        fallbackModelOverride: undefined,
        step: 1,
      },
      {
        async handleError() {
          return {
            action: "fallback",
            fallbackModel: { providerID: "fallback" as any, modelID: "model-b" as any },
            consecutiveErrors: fallbackSwitch.nextConsecutiveErrors,
          }
        },
      },
    )

    expect(fallbackSwitch.nextConsecutiveErrors).toBe(2)
    expect(transition).toMatchObject({
      action: "retry",
      consecutiveErrors: 2,
      fallbackModelOverride: { providerID: "fallback", modelID: "model-b" },
      resetCachedModel: true,
    })
  })

  test("successful fallback step preserves the fallback override for the remainder of the continuation", async () => {
    const fallbackModel = { providerID: "fallback" as any, modelID: "model-b" as any }
    const transition = await resolvePromptLoopErrorTransition({
      sessionID: SessionID.descending(),
      currentModel: { providerID: "current" as any, modelID: "model-a" as any },
      error: undefined,
      consecutiveErrors: 2,
      fallbackModelOverride: fallbackModel,
      step: 2,
    })

    expect(transition).toEqual({
      action: "continue",
      consecutiveErrors: 0,
      fallbackModelOverride: fallbackModel,
      resetCachedModel: false,
    })
  })

  test("prompt loop resolves provider errors before processor stop decisions", async () => {
    const src = await readFile(path.join(import.meta.dirname, "../../src/session/prompt-impl.ts"), "utf-8")
    const errorTransitionStart = src.indexOf("const errorTransition = await resolvePromptLoopErrorTransition")
    const processorDecisionStart = src.indexOf("const processorDecision = processorLoopDecision")

    expect(errorTransitionStart).toBeGreaterThan(-1)
    expect(processorDecisionStart).toBeGreaterThan(-1)
    expect(errorTransitionStart).toBeLessThan(processorDecisionStart)
    expect(src.slice(errorTransitionStart, processorDecisionStart)).toContain("if (processor.message.error)")
    expect(src.slice(errorTransitionStart, processorDecisionStart)).toContain("continue")
  })

  test("marks tool-using steps as tool-calls even when provider finish reason is stop", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-input-start", id: "call_1", toolName: "glob" }
            yield { type: "tool-call", toolCallId: "call_1", toolName: "glob", input: { pattern: "**/*" } }
            yield {
              type: "tool-result",
              toolCallId: "call_1",
              input: { pattern: "**/*" },
              output: { output: "match", title: "Glob", metadata: {}, attachments: [] },
            }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })

        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(result).toBe("continue")
        expect(processor.message.finish).toBe("tool-calls")
      },
    })
  })

  test("finalizes a waitfor result claim only after the tool result is persisted", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const child = await Session.create({ parentID: streamInput.sessionID })
        const queued = await TaskQueue.enqueue({
          sessionID: child.id,
          kind: "subagent",
          title: "background task",
          payload: {
            source: "task",
            resumeOnRestart: true,
            deliveryStatus: "pending",
            parentSessionID: streamInput.sessionID,
          },
        })
        const item = await TaskQueue.setStatus({ id: queued.id, status: "completed" })
        const callID = "call_waitfor_delivery"
        await TaskQueue.claimResultDelivery({
          id: item.id,
          claim: {
            owner: "waitfor",
            sessionID: streamInput.sessionID,
            messageID: processor.message.id,
            callID,
            time: Date.now(),
          },
        })
        expect((await TaskQueue.get(item.id)).payload["deliveryStatus"]).toBe("delivering")

        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-input-start", id: callID, toolName: "waitfor" }
            yield {
              type: "tool-call",
              toolCallId: callID,
              toolName: "waitfor",
              input: { task_id: item.id, timeout: 30 },
            }
            yield {
              type: "tool-result",
              toolCallId: callID,
              input: { task_id: item.id, timeout: 30 },
              output: {
                output: "task result",
                title: "background task",
                metadata: { taskID: item.id, delivered: true },
                attachments: [],
              },
            }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const result = await processor.process(streamInput)

        expect(result).toBe("continue")
        expect((await TaskQueue.get(item.id)).payload["deliveryStatus"]).toBe("delivered")
      },
    })
  })

  test("tool-call loop tracking does not crash on non-printable serialization errors", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)
        const broken = function brokenThrowable() {
          return undefined
        }
        Object.defineProperty(broken, Symbol.toPrimitive, {
          value() {
            throw new Error("cannot stringify")
          },
        })
        const badInput = {
          toJSON() {
            throw broken
          },
        }

        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-input-start", id: "call_1", toolName: "glob" }
            yield { type: "tool-call", toolCallId: "call_1", toolName: "glob", input: badInput }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })

        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(result).toBe("continue")
        expect(processor.message.error).toBeUndefined()
      },
    })
  })

  test("autonomous doom-loop detection preserves the triggering tool result", async () => {
    await using tmp = await tmpdir({ git: true })
    const previousAutonomous = process.env.AX_CODE_AUTONOMOUS
    process.env.AX_CODE_AUTONOMOUS = "true"

    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await Session.create({})
          const user = await Session.updateMessage({
            id: MessageID.ascending(),
            sessionID: session.id,
            role: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: model.providerID, modelID: model.id },
            tools: {},
            mode: "build",
          } as MessageV2.User)
          const assistant = await Session.updateMessage({
            id: MessageID.ascending(),
            parentID: user.id,
            sessionID: session.id,
            role: "assistant",
            mode: "build",
            agent: "build",
            path: { cwd: tmp.path, root: tmp.path },
            tokens: {
              input: 0,
              output: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: model.id,
            providerID: model.providerID,
            time: { created: Date.now() },
          } as MessageV2.Assistant)

          streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              for (let i = 1; i <= 3; i++) {
                yield { type: "tool-input-start", id: `call_${i}`, toolName: "glob" }
                yield { type: "tool-call", toolCallId: `call_${i}`, toolName: "glob", input: { pattern: "**/*" } }
                yield {
                  type: "tool-result",
                  toolCallId: `call_${i}`,
                  input: { pattern: "**/*" },
                  output: { output: `match ${i}`, title: "Glob", metadata: {}, attachments: [] },
                }
              }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
              }
              yield { type: "finish" }
            })(),
          } as any)

          const processor = SessionProcessor.create({
            assistantMessage: assistant as MessageV2.Assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.any([]),
          })

          const result = await processor.process({
            user: user as MessageV2.User,
            agent: await Agent.get("build"),
            abort: AbortSignal.any([]),
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })

          expect(result).toBe("continue")
          const saved = await MessageV2.get({ sessionID: session.id, messageID: assistant.id })
          const toolParts = saved.parts.filter((part) => part.type === "tool")
          expect(toolParts).toHaveLength(3)
          const repeatedPart = toolParts[2]
          expect(repeatedPart?.state.status).toBe("completed")
          if (repeatedPart?.state.status !== "completed") throw new Error("repeated tool call did not complete")
          expect(repeatedPart.state.output).toContain("Doom-loop detection")
        },
      })
    } finally {
      if (previousAutonomous === undefined) delete process.env.AX_CODE_AUTONOMOUS
      else process.env.AX_CODE_AUTONOMOUS = previousAutonomous
    }
  })

  test.each([
    ["escalates when each repeated call is its own step and returns the same output", () => "[]", 1, "glob"],
    ["only warns when the repeated call keeps returning new output", (step: number) => `poll ${step}`, 0, "glob"],
    [
      "ignores a fresh desktop read id when comparing outputs",
      () => `{"readId":"${crypto.randomUUID()}","text":"same page"}`,
      1,
      "desktop_webmcp",
    ],
    [
      "ignores a fresh desktop read id before hashing a long result",
      () => JSON.stringify({ readId: crypto.randomUUID(), text: "same page ".repeat(600) }),
      1,
      "desktop_webmcp",
    ],
    [
      "preserves read ids from other tools as progress",
      () => `{"readId":"${crypto.randomUUID()}","text":"same page"}`,
      0,
      "glob",
    ],
  ])("autonomous doom-loop %s", async (_name, outputFor, minimumAsks, toolName) => {
    await using tmp = await tmpdir({ git: true })
    vi.stubEnv("AX_CODE_AUTONOMOUS", "true")
    const askSpy = vi.spyOn(Permission, "ask").mockResolvedValue(undefined as any)
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const { streamInput } = await createProcessorFixture(tmp.path)
          let step = 0
          streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async () => {
            const id = `call_step_${++step}`
            return {
              fullStream: (async function* () {
                yield { type: "start" }
                yield { type: "start-step" }
                yield { type: "tool-input-start", id, toolName }
                yield { type: "tool-call", toolCallId: id, toolName, input: { pattern: "**/*" } }
                yield {
                  type: "tool-result",
                  toolCallId: id,
                  input: { pattern: "**/*" },
                  output: { output: outputFor(step), title: "Glob", metadata: {}, attachments: [] },
                }
                yield {
                  type: "finish-step",
                  finishReason: "tool-calls",
                  usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                }
                yield { type: "finish" }
              })(),
            } as any
          })

          // One identical call per model step, as small models loop in practice. The
          // prompt loop creates a processor (and assistant message) for every step.
          for (let i = 0; i < 6; i++) {
            const assistant = await Session.updateMessage({
              id: MessageID.ascending(),
              parentID: streamInput.user.id,
              sessionID: streamInput.sessionID,
              role: "assistant",
              mode: "build",
              agent: "build",
              path: { cwd: tmp.path, root: tmp.path },
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.id,
              providerID: model.providerID,
              time: { created: Date.now() },
            } as MessageV2.Assistant)
            const processor = SessionProcessor.create({
              assistantMessage: assistant as MessageV2.Assistant,
              sessionID: streamInput.sessionID,
              model,
              abort: AbortSignal.any([]),
            })
            await processor.process(streamInput)
          }

          const doomAsks = askSpy.mock.calls.filter(([request]) => request.permission === "doom_loop")
          if (minimumAsks === 0) expect(doomAsks).toHaveLength(0)
          else expect(doomAsks.length).toBeGreaterThanOrEqual(minimumAsks)
        },
      })
    } finally {
      askSpy.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  test("interactive doom-loop detection injects a reminder after the user approves", async () => {
    await using tmp = await tmpdir({ git: true })
    // Not autonomous: the detector asks for permission. Non-Claude providers
    // (Qwen, GLM, etc.) have no built-in loop detection, so this injected
    // reminder is the only signal the model receives to change strategy.

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // Auto-approve every doom_loop ask with "once" so the repeated tool
        // call proceeds and the reminder lands on the tool result. Subscribe
        // inside the instance context so the Bus resolves the right store.
        const unsub = Bus.subscribe(Permission.Event.Asked, (event) => {
          if (event.properties.permission !== "doom_loop") return
          void Permission.reply({ requestID: event.properties.id, reply: "once" })
        })
        try {
          const session = await Session.create({})
          const user = await Session.updateMessage({
            id: MessageID.ascending(),
            sessionID: session.id,
            role: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: model.providerID, modelID: model.id },
            tools: {},
            mode: "build",
          } as MessageV2.User)
          const assistant = await Session.updateMessage({
            id: MessageID.ascending(),
            parentID: user.id,
            sessionID: session.id,
            role: "assistant",
            mode: "build",
            agent: "build",
            path: { cwd: tmp.path, root: tmp.path },
            tokens: {
              input: 0,
              output: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: model.id,
            providerID: model.providerID,
            time: { created: Date.now() },
          } as MessageV2.Assistant)

          streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              for (let i = 1; i <= 3; i++) {
                yield { type: "tool-input-start", id: `call_${i}`, toolName: "glob" }
                yield { type: "tool-call", toolCallId: `call_${i}`, toolName: "glob", input: { pattern: "**/*" } }
                yield {
                  type: "tool-result",
                  toolCallId: `call_${i}`,
                  input: { pattern: "**/*" },
                  output: { output: `match ${i}`, title: "Glob", metadata: {}, attachments: [] },
                }
              }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
              }
              yield { type: "finish" }
            })(),
          } as any)

          const processor = SessionProcessor.create({
            assistantMessage: assistant as MessageV2.Assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.any([]),
          })

          const result = await processor.process({
            user: user as MessageV2.User,
            agent: await Agent.get("build"),
            abort: AbortSignal.any([]),
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })

          expect(result).toBe("continue")
          const saved = await MessageV2.get({ sessionID: session.id, messageID: assistant.id })
          const toolParts = saved.parts.filter((part) => part.type === "tool")
          expect(toolParts).toHaveLength(3)
          const repeatedPart = toolParts[2]
          expect(repeatedPart?.state.status).toBe("completed")
          if (repeatedPart?.state.status !== "completed") throw new Error("repeated tool call did not complete")
          expect(repeatedPart.state.output).toContain("Doom-loop detection")
        } finally {
          unsub()
        }
      },
    })
  })

  test("resets tool tracking for a later non-tool step in the same stream", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-call", toolCallId: "call_1", toolName: "glob", input: { pattern: "**/*" } }
            yield {
              type: "tool-result",
              toolCallId: "call_1",
              input: { pattern: "**/*" },
              output: { output: "match", title: "Glob", metadata: {}, attachments: [] },
            }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "start-step" }
            yield { type: "text-start", id: "text_1" }
            yield { type: "text-delta", id: "text_1", text: "done" }
            yield { type: "text-end", id: "text_1" }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 110, outputTokens: 15, totalTokens: 125 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })

        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(result).toBe("continue")
        expect(processor.message.finish).toBe("stop")

        // The provider streamed `tool-call` without a preceding
        // `tool-input-start`; the tool part and its result must still persist
        // instead of being silently dropped.
        const saved = await MessageV2.get({ sessionID: session.id, messageID: assistant.id })
        const toolParts = saved.parts.filter((part) => part.type === "tool")
        expect(toolParts).toHaveLength(1)
        const globPart = toolParts[0]
        expect(globPart?.state.status).toBe("completed")
        if (globPart?.state.status !== "completed") throw new Error("glob tool part did not complete")
        expect(globPart.state.output).toBe("match")
      },
    })
  })

  test.each([
    ["rate-limit", false],
    ["upstream stream failed", false],
    ["upstream stream timed out", false],
    ["upstream stream failed", true],
    ["upstream stream timed out", true],
  ] as const)("bounded provider failure %s, recover=%s", async (failure, recover) => {
    SessionRetry.resetNetworkCircuit(model.providerID)
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        const err =
          failure === "rate-limit"
            ? new MessageV2.APIError({ message: "Rate Limited", isRetryable: true }).toObject()
            : failure

        let calls = 0
        const stream = vi.fn(async () => {
          if (++calls === 1 || !recover) throw err
          // The processor consumes only fullStream from this SDK test double.
          return {
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              yield { type: "text-start", id: "recovered" }
              yield { type: "text-delta", id: "recovered", text: "recovered" }
              yield { type: "text-end", id: "recovered" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
              }
              yield { type: "finish" }
            })(),
          } as unknown as Awaited<ReturnType<typeof LLM.stream>>
        })
        const sleep = vi.fn(async () => {})

        const processor = SessionProcessor.create(
          {
            assistantMessage: assistant as MessageV2.Assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.any([]),
          },
          processorDependencies({ stream, sleep }),
        )

        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        if (recover) {
          expect(result).toBe("continue")
          expect(stream).toHaveBeenCalledTimes(2)
          expect(sleep).toHaveBeenCalledTimes(1)
          expect(processor.message.error).toBeUndefined()
          expect(processor.message.finish).toBe("stop")
          expect(SessionRetry.networkCircuitOpen(model.providerID)).toBe(false)
          const saved = await MessageV2.get({ sessionID: session.id, messageID: assistant.id })
          expect(saved.parts.some((part) => part.type === "text" && part.text === "recovered")).toBe(true)
          return
        }
        expect(result).toBe("stop")
        // Gateway stream interruptions use the existing three-hit network
        // circuit; rate limits retain the generic retry budget.
        const attempts = failure === "rate-limit" ? SessionRetry.RETRY_MAX_ATTEMPTS + 1 : 3
        expect(stream.mock.calls.length).toBe(attempts)
        expect(sleep.mock.calls.length).toBe(attempts - 1)
        expect(SessionRetry.networkCircuitOpen(model.providerID)).toBe(failure !== "rate-limit")
        SessionRetry.resetNetworkCircuit(model.providerID)
        expect(processor.message.error).toBeDefined()
      },
    })
  })

  test("retries a stream that ends without a finish event", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        let calls = 0
        streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async () => {
          calls++
          return {
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              if (calls === 1) return
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              }
              yield { type: "finish" }
            })(),
          } as any
        })
        sleepSpy = vi.spyOn(SessionRetry, "sleep").mockResolvedValue()

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })
        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(result).toBe("continue")
        expect(calls).toBe(2)
        expect(sleepSpy).toHaveBeenCalledTimes(1)
        expect(processor.message.error).toBeUndefined()
      },
    })
  })

  test("releases the provider concurrency slot before the retry backoff sleep", async () => {
    // `username` keeps the fixture hermetic in sandboxes where the current uid
    // has no passwd entry (os.userInfo() then throws ENOENT).
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // Start from clean governor/circuit state regardless of test order.
        ProviderConcurrencyGovernor.resetForTests(model.providerID)
        SessionRetry.resetNetworkCircuit(model.providerID)
        try {
          // The backoff sleep is the one window where the attempt's slot is
          // held with no provider request in flight: an acquirer competing
          // for the same provider (tighter limit) must not wait out its
          // abort timeout on a slot the failed attempt still pins.
          let probeOutcome = "not-run"
          const { processor, streamInput } = await createProcessorFixture(
            tmp.path,
            processorDependencies({
              stream: vi
                .fn()
                .mockRejectedValueOnce(new MessageV2.APIError({ message: "Overloaded", isRetryable: true }).toObject())
                .mockResolvedValueOnce(successfulTextStream("recovered")),
              sleep: async () => {
                try {
                  const slot = await ProviderConcurrencyGovernor.acquire({
                    providerID: model.providerID,
                    limit: 1,
                    crossProcess: false,
                    signal: AbortSignal.timeout(300),
                  })
                  slot[Symbol.dispose]()
                  probeOutcome = "acquired"
                } catch {
                  probeOutcome = "blocked-until-timeout"
                }
              },
            }),
          )
          const result = await processor.process(streamInput)
          expect(result).toBe("continue")
          expect(probeOutcome).toBe("acquired")
        } finally {
          ProviderConcurrencyGovernor.resetForTests(model.providerID)
          SessionRetry.resetNetworkCircuit(model.providerID)
        }
      },
    })
  })

  test("records an abort that fires after the last chunk instead of returning an empty continue", async () => {
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const controller = new AbortController()
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "partial" }
                  // Abort after the last chunk; the stream then closes
                  // without a finish event and without throwing.
                  controller.abort()
                })(),
              }) as any,
          }),
          controller.signal,
        )
        const result = await processor.process(streamInput)
        // Every other abort path records MessageAbortedError and stops; a
        // late abort must not masquerade as a normal empty turn.
        expect(result).toBe("stop")
        expect(processor.message.error?.name).toBe("MessageAbortedError")
      },
    })
  })

  test("opens the network circuit when every stream ends after finish-step without finish", async () => {
    // The synthetic missing-finish error counts toward the per-provider network
    // circuit, so start from a clean streak regardless of test order.
    SessionRetry.resetNetworkCircuit(model.providerID)
    // `username` keeps the fixture hermetic in sandboxes where the current uid
    // has no passwd entry (os.userInfo() then throws ENOENT).
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        // Every attempt reports a completed step with usage but never the
        // terminal `finish` event. A successful finish-step must not restore
        // the retry budget or clear the network failure streak before the
        // stream is known to have completed, otherwise attempt resets to 0 on
        // every retry and the budget never runs out.
        let calls = 0
        streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async () => {
          calls++
          return {
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              }
            })(),
          } as any
        })
        sleepSpy = vi.spyOn(SessionRetry, "sleep").mockResolvedValue()

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })
        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(result).toBe("stop")
        // The first two truncations increment the network failure streak and
        // retry; the third opens the circuit, so the retry budget is bounded
        // by the circuit threshold instead of the generic attempt ceiling.
        expect(calls).toBe(3)
        expect(sleepSpy).toHaveBeenCalledTimes(2)
        expect(SessionRetry.networkCircuitOpen(model.providerID)).toBe(true)
        SessionRetry.resetNetworkCircuit(model.providerID)
        expect(processor.message.error).toBeDefined()
      },
    })
  })

  test("defers error publication after retry exhaustion to the prompt loop", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        const err = new MessageV2.APIError({
          message: "Rate Limited",
          isRetryable: true,
        }).toObject()

        const events: string[] = []
        const unsub = Bus.subscribe(Session.Event.Error, () => {
          events.push("error")
        })

        streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async () => {
          throw err
        })
        sleepSpy = vi.spyOn(SessionRetry, "sleep").mockResolvedValue()

        try {
          const processor = SessionProcessor.create({
            assistantMessage: assistant as MessageV2.Assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.any([]),
          })

          const result = await processor.process({
            user: user as MessageV2.User,
            agent: await Agent.get("build"),
            abort: AbortSignal.any([]),
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })

          expect(result).toBe("stop")
          expect(events).toHaveLength(0)
        } finally {
          unsub()
        }
      },
    })
  })

  test("retries Alibaba short-window quota and continues when the next attempt succeeds", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        const quota = new MessageV2.APIError({
          message:
            "Alibaba rejected the request as exceeding short-window allocatable token quota. This is a per-request or TPS/TPM reservation limit, not total plan usage. ax-code treats this as retryable short-window throttling; if it persists, wait briefly or lower the per-request output cap via AX_CODE_ALIBABA_OUTPUT_TOKEN_MAX (e.g. 2048 or 1024). Details: https://www.alibabacloud.com/help/en/model-studio/error-code#token-limit",
          isRetryable: true,
          statusCode: 429,
          metadata: { errorCode: "alibaba_token_plan_short_window_quota" },
        }).toObject()

        let calls = 0
        streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async () => {
          calls++
          if (calls === 1) throw quota
          return {
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              yield { type: "text-start", id: "text_1" }
              yield { type: "text-delta", id: "text_1", text: "done" }
              yield { type: "text-end", id: "text_1" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
              }
              yield { type: "finish" }
            })(),
          } as any
        })
        sleepSpy = vi.spyOn(SessionRetry, "sleep").mockResolvedValue()

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })

        const result = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(result).toBe("continue")
        expect(calls).toBe(2)
        expect(sleepSpy.mock.calls.length).toBe(1)
        const delay = sleepSpy.mock.calls[0]?.[0]
        expect(delay).toBeGreaterThanOrEqual(45_000)
        expect(delay).toBeLessThanOrEqual(75_000)
        expect(processor.message.error).toBeUndefined()
      },
    })
  })

  test("resets retry budget when process restarts after compaction", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const user = await Session.updateMessage({
          id: MessageID.ascending(),
          sessionID: session.id,
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: model.providerID, modelID: model.id },
          tools: {},
          mode: "build",
        } as MessageV2.User)
        const assistant = await Session.updateMessage({
          id: MessageID.ascending(),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          mode: "build",
          agent: "build",
          path: { cwd: tmp.path, root: tmp.path },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        } as MessageV2.Assistant)

        let callCount = 0
        streamSpy = vi.spyOn(LLM, "stream").mockImplementation(async () => {
          callCount++
          if (callCount === 1) {
            throw new MessageV2.APIError({
              message: "Rate Limited",
              isRetryable: true,
            }).toObject()
          }
          if (callCount === 2) {
            throw new MessageV2.ContextOverflowError({
              message: "Context window exceeded",
            }).toObject()
          }
          if (callCount <= 2 + SessionRetry.RETRY_MAX_ATTEMPTS) {
            throw new MessageV2.APIError({
              message: "Rate Limited",
              isRetryable: true,
            }).toObject()
          }
          return {
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              yield { type: "text-start", id: "text_1" }
              yield { type: "text-delta", id: "text_1", text: "done" }
              yield { type: "text-end", id: "text_1" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
              }
              yield { type: "finish" }
            })(),
          } as any
        })
        sleepSpy = vi.spyOn(SessionRetry, "sleep").mockResolvedValue()

        const processor = SessionProcessor.create({
          assistantMessage: assistant as MessageV2.Assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.any([]),
        })

        const first = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })
        expect(first).toBe("compact")

        const second = await processor.process({
          user: user as MessageV2.User,
          agent: await Agent.get("build"),
          abort: AbortSignal.any([]),
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })

        expect(second).toBe("continue")
        expect(callCount).toBe(2 + SessionRetry.RETRY_MAX_ATTEMPTS + 1)
        expect(sleepSpy.mock.calls.length).toBe(1 + SessionRetry.RETRY_MAX_ATTEMPTS)
      },
    })
  })

  test("collapses cumulative reasoning snapshots to the final snapshot", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        // MiniMax-M3-style cumulative snapshots: each snapshot is a NEW
        // reasoning id whose text extends the previous one (ADR-064 D4).
        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            for (const [id, text] of [
              ["reasoning_1", "thinking step one"],
              ["reasoning_2", "thinking step one and two"],
              ["reasoning_3", "thinking step one and two and three"],
            ]) {
              yield { type: "reasoning-start", id }
              yield { type: "reasoning-delta", id, text }
              yield { type: "reasoning-end", id }
            }
            yield { type: "text-start", id: "text_1" }
            yield { type: "text-delta", id: "text_1", text: "done" }
            yield { type: "text-end", id: "text_1" }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const result = await processor.process(streamInput)

        expect(result).toBe("continue")
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const reasoningParts = saved.parts.filter((part) => part.type === "reasoning")
        expect(reasoningParts).toHaveLength(1)
        expect(reasoningParts[0]?.text).toBe("thinking step one and two and three")
      },
    })
  })

  test("preserves non-prefix reasoning blocks", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            for (const [id, text] of [
              ["reasoning_1", "thinking about X"],
              ["reasoning_2", "now considering Y"],
            ]) {
              yield { type: "reasoning-start", id }
              yield { type: "reasoning-delta", id, text }
              yield { type: "reasoning-end", id }
            }
            yield { type: "text-start", id: "text_1" }
            yield { type: "text-delta", id: "text_1", text: "done" }
            yield { type: "text-end", id: "text_1" }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const result = await processor.process(streamInput)

        expect(result).toBe("continue")
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const reasoningParts = saved.parts.filter((part) => part.type === "reasoning")
        expect(reasoningParts.map((part) => part.text)).toEqual(["thinking about X", "now considering Y"])
      },
    })
  })

  test("annotates raw DSML tool-call markup emitted as plain text", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const markup =
          '<｜｜DSML｜｜tool_calls><｜｜DSML｜｜invoke name="bash">' +
          '<｜｜DSML｜｜parameter name="command">ls</｜｜DSML｜｜parameter>' +
          "</｜｜DSML｜｜invoke></｜｜DSML｜｜tool_calls>"
        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "text-start", id: "text_1" }
            yield { type: "text-delta", id: "text_1", text: markup }
            yield { type: "text-end", id: "text_1" }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const result = await processor.process(streamInput)

        expect(result).toBe("continue")
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const textParts = saved.parts.filter((part) => part.type === "text")
        expect(textParts).toHaveLength(1)
        expect(textParts[0]?.text).toContain(markup)
        expect(textParts[0]?.text).toContain("raw tool-call markup (DSML) as plain text")
        expect(textParts[0]?.text).toContain("It was not executed")
        // The markup must never be parsed or executed — no tool parts.
        expect(saved.parts.filter((part) => part.type === "tool")).toHaveLength(0)
      },
    })
  })

  test("does not annotate text merely mentioning the DSML format", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const text = "The <｜｜DSML｜｜tool_calls> tag wraps tool invocations in the DSML format."
        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "text-start", id: "text_1" }
            yield { type: "text-delta", id: "text_1", text }
            yield { type: "text-end", id: "text_1" }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const result = await processor.process(streamInput)

        expect(result).toBe("continue")
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const textParts = saved.parts.filter((part) => part.type === "text")
        expect(textParts).toHaveLength(1)
        expect(textParts[0]?.text).toBe(text)
      },
    })
  })

  test("shows the model a tool failure's nextAction and no retry advice when it says to stop", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const failure = new DesktopBrowser.Failure({
          reason: "provider-gone",
          message: "No project browser is enrolled for this coding session.",
          nextAction: "Ask the user to enable agent access in the project browser pane.",
        })
        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-input-start", id: "call_web", toolName: "desktop_webmcp" }
            yield { type: "tool-call", toolCallId: "call_web", toolName: "desktop_webmcp", input: { action: "list" } }
            yield { type: "tool-error", toolCallId: "call_web", input: { action: "list" }, error: failure }
            yield {
              type: "finish-step",
              finishReason: "tool-calls",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        await processor.process(streamInput)

        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const part = saved.parts.find((item) => item.type === "tool" && item.tool === "desktop_webmcp")
        expect(part?.type === "tool" && part.state.status).toBe("error")
        if (part?.type !== "tool" || part.state.status !== "error") return
        expect(part.state.error).toContain("nextAction: Ask the user to enable agent access")
        expect(part.state.error).not.toMatch(/try again|before retrying/i)
        // Clients render the closed reason and next step from the persisted error state.
        expect(part.state.metadata).toEqual({
          reason: "provider-gone",
          nextAction: "Ask the user to enable agent access in the project browser pane.",
        })
      },
    })
  })

  test("persists redacted bash input and hides only credential fields of other tools", async () => {
    await using tmp = await tmpdir({ git: true })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(tmp.path)
        const secretCommand = "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI AWS_REGION=us-east-1 aws s3 ls"
        const redactedCommand = "AWS_SECRET_ACCESS_KEY=[redacted] AWS_REGION=us-east-1 aws s3 ls"
        streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-input-start", id: "call_bash", toolName: "bash" }
            yield { type: "tool-call", toolCallId: "call_bash", toolName: "bash", input: { command: secretCommand } }
            yield {
              type: "tool-result",
              toolCallId: "call_bash",
              input: { command: secretCommand },
              output: { output: "ok", title: "Bash", metadata: {}, attachments: [] },
            }
            yield { type: "tool-input-start", id: "call_glob", toolName: "glob" }
            yield {
              type: "tool-call",
              toolCallId: "call_glob",
              toolName: "glob",
              input: { pattern: "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI" },
            }
            yield {
              type: "tool-result",
              toolCallId: "call_glob",
              input: { pattern: "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI" },
              output: { output: "match", title: "Glob", metadata: {}, attachments: [] },
            }
            yield { type: "tool-input-start", id: "call_fetch", toolName: "webfetch" }
            yield {
              type: "tool-call",
              toolCallId: "call_fetch",
              toolName: "webfetch",
              input: { url: "https://alice:s3cret@example.com/page" },
            }
            yield {
              type: "tool-result",
              toolCallId: "call_fetch",
              input: { url: "https://alice:s3cret@example.com/page" },
              output: { output: "fetched", title: "WebFetch", metadata: {}, attachments: [] },
            }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
            yield { type: "finish" }
          })(),
        } as any)

        const result = await processor.process(streamInput)

        expect(result).toBe("continue")
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const toolParts = saved.parts.filter((part) => part.type === "tool")
        expect(toolParts).toHaveLength(3)

        const bashPart = toolParts.find((part) => part.tool === "bash")
        expect(bashPart).toBeDefined()
        expect(bashPart?.state.status).toBe("completed")
        if (bashPart?.state.status === "completed") {
          expect(bashPart.state.input).toEqual({ command: redactedCommand })
        }

        const globPart = toolParts.find((part) => part.tool === "glob")
        expect(globPart).toBeDefined()
        if (globPart?.state.status === "completed") {
          // A `pattern` is document content, not a credential field, so it is
          // persisted verbatim.
          expect(globPart.state.input).toEqual({ pattern: "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI" })
        }

        const fetchPart = toolParts.find((part) => part.tool === "webfetch")
        expect(fetchPart).toBeDefined()
        if (fetchPart?.state.status === "completed") {
          // A URL-valued field is a credential carrier on every tool, not just
          // bash: the persisted copy loses the userinfo.
          expect(fetchPart.state.input).toEqual({ url: "https://alice:[redacted]@example.com/page" })
        }
      },
    })
  })

  test.each([false, true])("a reasoning loop preserves other open parts (unclosed fence: %s)", async (fenced) => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const visible = Array.from({ length: 300 }, (_, i) => `Visible answer line ${i} with real content.`).join("\n")
        const validReasoning =
          (fenced ? "```ts\n" : "") +
          Array.from({ length: 100 }, (_, i) => `Reasoning about distinct case ${i}.\n`).join("")
        const repeatedReasoning = Array.from(
          { length: 100 },
          (_, i) => `I need to recheck the same source again before I can proceed with the change.\nAttempt ${i}.\n`,
        ).join("")
        expect(visible.length).toBeGreaterThan(StreamRepetition.TRUNCATED_LOOP_HEAD_CHARS)
        expect(validReasoning.length).toBeGreaterThan(StreamRepetition.TRUNCATED_LOOP_HEAD_CHARS)
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: visible }
                  // A tagged thinking block can open after visible text started
                  // (provider/think-tags.ts); only the reasoning repeats.
                  yield { type: "reasoning-start", id: "reasoning_1" }
                  yield { type: "reasoning-delta", id: "reasoning_1", text: validReasoning }
                  yield { type: "reasoning-start", id: "reasoning_2" }
                  yield {
                    type: "reasoning-delta",
                    id: "reasoning_2",
                    text: repeatedReasoning,
                  }
                })(),
              }) as any,
          }),
        )
        expect(await processor.process(streamInput)).toBe("stop")
        expect(processor.message.error?.name).toBe("MessageOutputLoopError")
        const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        // The loop was in reasoning: the valid visible answer is kept whole.
        expect(persisted.parts.find((part) => part.type === "text")).toMatchObject({ text: visible })
        expect(persisted.parts.filter((part) => part.type === "reasoning")).toEqual([
          expect.objectContaining({ text: validReasoning.trimEnd() }),
          expect.objectContaining({
            text: expect.stringContaining("repetitive output removed by the output-loop guard"),
          }),
        ])
      },
    })
  })

  test("finalization persists the final value before its first await and never writes the stale snapshot", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "partial answer" }
                  yield { type: "error", error: new Error("upstream disconnected") }
                })(),
              }) as any,
          }),
        )
        // The stream fails with the coalesced mid-stream snapshot of the
        // streamed text still queued. Hold the snapshot patch, the first await
        // of finalization, past the progress window: the queued stale snapshot
        // must not be written in the meantime, and the finalized text must
        // already be durable, because a crash during that wait must not lose a
        // reply the user has watched.
        // The initial snapshot is a real git call. Resolve it at once, so the
        // wait below covers the path under test and not the speed of git.
        const track = vi.spyOn(Snapshot, "track").mockResolvedValue("tree")
        let releasePatch: (() => void) | undefined
        let tearingDown = false
        const patch = vi.spyOn(Snapshot, "patch").mockImplementation(
          () =>
            new Promise((resolve) => {
              releasePatch = () => resolve({ hash: "", files: [] })
              // Reached only during teardown, after a failed assertion: never hold it.
              if (tearingDown) releasePatch()
            }),
        )
        const original = Session.updatePart.force
        const staleWrites: unknown[] = []
        const force = vi.spyOn(Session.updatePart, "force").mockImplementation((part: MessageV2.Part) => {
          if (part.type === "text" && part.text && part.time?.end === undefined) staleWrites.push(part)
          return original(part)
        })
        const storedText = async () => {
          const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
          return persisted.parts.find((part) => part.type === "text")
        }
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        const pending = processor.process(streamInput)
        // Observed from the start, so a rejection before the gate is reached
        // never surfaces as an unhandled rejection while the test waits.
        void pending.catch(() => undefined)
        try {
          await vi.waitFor(() => expect(releasePatch).toBeDefined())
          await new Promise((resolve) => setTimeout(resolve, 400))
          expect(staleWrites).toEqual([])
          await vi.waitFor(async () => {
            const text = await storedText()
            expect(text).toMatchObject({ text: "partial answer" })
            expect(text?.type === "text" ? text.time?.end : undefined).toBeTypeOf("number")
          })
          // Still inside the held patch: the message itself is not finalized yet,
          // and the finished part is not announced yet. Only the final
          // transaction announces it, once, as the last event of the part: an
          // earlier announcement would let a delta batch still in delivery land
          // behind the finished text.
          expect(processor.message.time.completed).toBeUndefined()
          expect(announced).toBe(0)
          releasePatch!()
          expect(await pending).toBe("stop")
        } finally {
          // Let a held patch go, so process() settles even after a failed assertion.
          tearingDown = true
          releasePatch?.()
          await pending.catch(() => undefined)
          unsubscribe()
          force.mockRestore()
          patch.mockRestore()
          track.mockRestore()
        }
        expect(processor.message.error).toBeDefined()
        expect(processor.message.time.completed).toBeTypeOf("number")
        expect(staleWrites).toEqual([])
        expect(announced).toBe(1)
      },
    })
  })

  test("a dequeued progress write that fails during finalization does not skip the final transaction", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const failStream = Promise.withResolvers<void>()
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "partial answer" }
                  // The test releases the error once the progress write is in flight.
                  await failStream.promise
                  yield { type: "error", error: new Error("upstream disconnected") }
                })(),
              }) as any,
          }),
        )
        const track = vi.spyOn(Snapshot, "track").mockResolvedValue("tree")
        const patch = vi.spyOn(Snapshot, "patch").mockResolvedValue({ hash: "", files: [] })
        const original = Session.updatePart.force
        let rejectProgress: ((error: Error) => void) | undefined
        // Set before cleanup starts: a progress write that reaches the mock
        // after that must not open a gate nobody releases.
        let tearingDown = false
        const force = vi.spyOn(Session.updatePart, "force").mockImplementation((part: MessageV2.Part) => {
          if (!tearingDown && part.type === "text" && part.text === "partial answer" && part.time?.end === undefined) {
            return new Promise<MessageV2.Part>((_resolve, reject) => {
              rejectProgress = reject
            })
          }
          return original(part)
        })
        const persistedText = async () => {
          const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
          return persisted.parts.find((part) => part.type === "text")
        }
        const pending = processor.process(streamInput)
        // Observed from the start, so a rejection before the gate is reached
        // never surfaces as an unhandled rejection while the test waits.
        void pending.catch(() => undefined)
        try {
          await vi.waitFor(() => expect(rejectProgress).toBeDefined(), { timeout: 5000 })
          // The stream fails while the progress write is still in flight.
          // Finalization must wait for that write instead of persisting the
          // final value first and letting the stale one land after it.
          failStream.resolve()
          await vi.waitFor(() => expect(patch).toHaveBeenCalledWith("tree"), { timeout: 5000 })
          expect(processor.message.error).toBeDefined()
          expect(processor.message.time.completed).toBeUndefined()
          const heldText = await persistedText()
          expect(heldText).toMatchObject({ type: "text", text: "" })
          expect(heldText?.type === "text" ? heldText.time?.end : undefined).toBeUndefined()
          rejectProgress!(new Error("SQLITE_IOERR: disk I/O error"))
          expect(await pending).toBe("stop")
        } finally {
          // Settle the held write and refuse new gates, so process() can finish
          // even after a failed assertion.
          tearingDown = true
          failStream.resolve()
          rejectProgress?.(new Error("test teardown"))
          await pending.catch(() => undefined)
          force.mockRestore()
          patch.mockRestore()
          track.mockRestore()
        }
        // The reported failure did not skip the final transaction.
        expect(processor.message.time.completed).toBeTypeOf("number")
        const text = await persistedText()
        expect(text).toMatchObject({ text: "partial answer" })
        if (text?.type === "text") expect(text.time?.end).toBeTypeOf("number")
      },
    })
  })

  test("a failed announcement write on the compaction exit is made once by the final transaction", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "final words" }
                  // The text part is still open when the step asks for compaction.
                  yield {
                    type: "finish-step",
                    finishReason: "stop",
                    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                  }
                  yield { type: "finish" }
                })(),
              }) as any,
          }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        // The silent write of the finalized text succeeds, and the write that
        // announces it fails once, as a transient storage error does. The
        // final transaction must then store and announce the part, once.
        const original = Session.updatePartSync
        let failed = false
        const sync = vi
          .spyOn(Session, "updatePartSync")
          .mockImplementation((part: MessageV2.Part, options?: { publish?: boolean }) => {
            if (
              part.type === "text" &&
              part.text === "final words" &&
              part.time?.end !== undefined &&
              options?.publish !== false &&
              !failed
            ) {
              failed = true
              throw new Error("SQLITE_IOERR: disk I/O error")
            }
            return original(part, options)
          })
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        try {
          expect(await processor.process(streamInput)).toBe("compact")
        } finally {
          unsubscribe()
          sync.mockRestore()
          overflow.mockRestore()
        }
        expect(failed).toBe(true)
        expect(processor.message.error).toBeUndefined()
        expect(announced).toBe(1)
        const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const text = persisted.parts.find((part) => part.type === "text")
        expect(text).toMatchObject({ text: "final words" })
        if (text?.type === "text") expect(text.time?.end).toBeTypeOf("number")
      },
    })
  })

  test("a failed final transaction does not lose the announcement the compaction exit already made", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "final words" }
                  // The text part is still open when the step asks for compaction.
                  yield {
                    type: "finish-step",
                    finishReason: "stop",
                    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                  }
                  yield { type: "finish" }
                })(),
              }) as any,
          }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        // The bookkeeping of the final transaction fails after the compaction
        // exit already announced the finished part. The message update of the
        // step before is left alone: only the final one fails.
        const original = Session.updateMessageSync
        const sync = vi.spyOn(Session, "updateMessageSync").mockImplementation((info: MessageV2.Info) => {
          if (processor.message.time.completed !== undefined) throw new Error("SQLITE_IOERR: disk I/O error")
          return original(info)
        })
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        try {
          await expect(processor.process(streamInput)).rejects.toThrow("SQLITE_IOERR")
        } finally {
          unsubscribe()
          sync.mockRestore()
          overflow.mockRestore()
        }
        // The announcement was made before the transaction ran, and the rolled
        // back transaction made none: exactly one, and it matches what the
        // session stores.
        expect(announced).toBe(1)
        const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const text = persisted.parts.find((part) => part.type === "text")
        expect(text).toMatchObject({ text: "final words" })
        if (text?.type === "text") expect(text.time?.end).toBeTypeOf("number")
      },
    })
  })

  test("the compaction exit writes the finalized parts without persisting their stale snapshots first", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "abc   " }
                  // The text part is still open when the step asks for compaction.
                  yield {
                    type: "finish-step",
                    finishReason: "stop",
                    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                  }
                  yield { type: "finish" }
                })(),
              }) as any,
          }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        // finish-step runs a real Snapshot.patch (git) before the compaction
        // branch. Resolve it at once, so the 250 ms progress window cannot
        // elapse on a loaded machine: the snapshot queued by the delta is
        // still waiting when the compaction exit supersedes it.
        const patch = vi.spyOn(Snapshot, "patch").mockResolvedValue({ hash: "", files: [] })
        // Every stored write of a non-empty text part, whichever way it takes:
        // `updatePart.force` for the ones that announce, `updatePartSync` for
        // the silent early write and for the final transaction.
        const originalForce = Session.updatePart.force
        const originalSync = Session.updatePartSync
        const textWrites: Array<{ text: string; end?: number; published: boolean }> = []
        const force = vi.spyOn(Session.updatePart, "force").mockImplementation((part: MessageV2.Part) => {
          if (part.type === "text" && part.text)
            textWrites.push({ text: part.text, end: part.time?.end, published: true })
          return originalForce(part)
        })
        const sync = vi
          .spyOn(Session, "updatePartSync")
          .mockImplementation((part: MessageV2.Part, options?: { publish?: boolean }) => {
            if (part.type === "text" && part.text) {
              textWrites.push({ text: part.text, end: part.time?.end, published: options?.publish !== false })
            }
            return originalSync(part, options)
          })
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        try {
          expect(await processor.process(streamInput)).toBe("compact")
        } finally {
          unsubscribe()
          sync.mockRestore()
          force.mockRestore()
          patch.mockRestore()
          // Restored here: this file's afterEach only restores its own named
          // spies, and a leaked overflow answer forces later tests to compact.
          overflow.mockRestore()
        }
        // The finalized value is stored twice: silently when the compaction
        // exit makes it durable, then by the announcement that follows the
        // delta flush. A mid-stream snapshot of the still-open text used to be
        // flushed first and published ahead of it.
        expect(textWrites).toEqual([
          { text: "abc", end: expect.any(Number), published: false },
          { text: "abc", end: expect.any(Number), published: true },
        ])
        expect(announced).toBe(1)
        const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const text = persisted.parts.find((part) => part.type === "text")
        expect(text).toMatchObject({ text: "abc" })
        if (text?.type === "text") expect(text.time?.end).toBeTypeOf("number")
      },
    })
  })

  test("the compaction exit drops every superseded snapshot before its first await", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "answer" }
                  yield { type: "reasoning-start", id: "reasoning_1" }
                  yield { type: "reasoning-delta", id: "reasoning_1", text: "thinking" }
                  // Both parts are still open when the step asks for compaction.
                  yield {
                    type: "finish-step",
                    finishReason: "stop",
                    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                  }
                  yield { type: "finish" }
                })(),
              }) as any,
          }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        // Resolve the snapshot patch of finish-step at once, so the progress
        // window cannot elapse on a loaded machine before the compaction exit
        // supersedes the queued snapshot.
        const patch = vi.spyOn(Snapshot, "patch").mockResolvedValue({ hash: "", files: [] })
        // A slow delta subscriber, as a slow plugin hook produces, holds the
        // delta flush until released.
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        let held = false
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartDelta, async () => {
          held = true
          await gate
        })
        const original = Session.updatePart.force
        const staleWrites: string[] = []
        const force = vi.spyOn(Session.updatePart, "force").mockImplementation((part: MessageV2.Part) => {
          if ((part.type === "text" || part.type === "reasoning") && part.text && part.time?.end === undefined) {
            staleWrites.push(`${part.type}:${part.text}`)
          }
          return original(part)
        })
        const stored = async () => MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const pending = processor.process(streamInput)
        // Observed from the start, so a rejection before the gate is reached
        // never surfaces as an unhandled rejection while the test waits.
        void pending.catch(() => undefined)
        try {
          await vi.waitFor(() => expect(held).toBe(true))
          // While the flush is held, the stale snapshots must not be written,
          // and both parts must already hold their final text durably: a crash
          // in this window must not lose what the user has watched.
          await vi.waitFor(async () => {
            const persisted = await stored()
            expect(persisted.parts.find((part) => part.type === "text")).toMatchObject({
              text: "answer",
              time: expect.objectContaining({ end: expect.any(Number) }),
            })
            expect(persisted.parts.find((part) => part.type === "reasoning")).toMatchObject({
              text: "thinking",
              time: expect.objectContaining({ end: expect.any(Number) }),
            })
          })
          expect(staleWrites).toEqual([])
          release()
          expect(await pending).toBe("compact")
        } finally {
          // Open the gate, so process() can finish even after a failed assertion.
          release()
          await pending.catch(() => undefined)
          force.mockRestore()
          unsubscribe()
          patch.mockRestore()
          overflow.mockRestore()
        }
        expect(staleWrites).toEqual([])
      },
    })
  })

  test.each(["interrupted", "compaction"] as const)(
    "a finalized text part is announced once on the %s exit",
    async (exit) => {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const { processor, streamInput } = await createProcessorFixture(
            tmp.path,
            processorDependencies({
              stream: async () =>
                ({
                  fullStream: (async function* () {
                    yield { type: "start" }
                    yield { type: "start-step" }
                    yield { type: "text-start", id: "text_1" }
                    yield { type: "text-delta", id: "text_1", text: "final words" }
                    if (exit === "interrupted") {
                      yield { type: "error", error: new Error("upstream disconnected") }
                      return
                    }
                    yield {
                      type: "finish-step",
                      finishReason: "stop",
                      usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                    }
                    yield { type: "finish" }
                  })(),
                }) as any,
            }),
          )
          const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(exit === "compaction")
          let announced = 0
          const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
            if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
          })
          try {
            expect(await processor.process(streamInput)).toBe(exit === "compaction" ? "compact" : "stop")
          } finally {
            unsubscribe()
            overflow.mockRestore()
          }
          // The early write and the final transaction must not both announce
          // it: a consumer that prints finished text (ax-code run) would print
          // the reply twice.
          expect(announced).toBe(1)
        },
      })
    },
  )

  test("a failed early write on the compaction exit does not fail the turn", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "final words" }
                  yield {
                    type: "finish-step",
                    finishReason: "stop",
                    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                  }
                  yield { type: "finish" }
                })(),
              }) as any,
          }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        // The silent early write of the finalized text fails once, as a
        // transient storage error does. Only that write fails: a progress
        // snapshot would not reach the path this test pins. The failure must
        // not surface as a model failure of the turn, and the final
        // transaction must store the part and announce it once.
        const original = Session.updatePartSync
        let failed = false
        const sync = vi
          .spyOn(Session, "updatePartSync")
          .mockImplementation((part: MessageV2.Part, options?: { publish?: boolean }) => {
            if (
              part.type === "text" &&
              part.text === "final words" &&
              part.time?.end !== undefined &&
              options?.publish === false &&
              !failed
            ) {
              failed = true
              throw new Error("SQLITE_IOERR: disk I/O error")
            }
            return original(part, options)
          })
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        try {
          expect(await processor.process(streamInput)).toBe("compact")
        } finally {
          unsubscribe()
          sync.mockRestore()
          overflow.mockRestore()
        }
        expect(failed).toBe(true)
        expect(processor.message.error).toBeUndefined()
        const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const text = persisted.parts.find((part) => part.type === "text")
        expect(text).toMatchObject({ text: "final words" })
        if (text?.type === "text") expect(text.time?.end).toBeTypeOf("number")
        expect(announced).toBe(1)
      },
    })
  })

  test.each([false, true])("compaction waits for the last delta (failure: %s)", async (failDelta) => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // The stream waits until the slow subscriber below holds the first
        // delta batch, so the second batch is sure to queue behind it.
        let firstBatchHeld: () => void = () => undefined
        const held = new Promise<void>((resolve) => {
          firstBatchHeld = resolve
        })
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({
            stream: async () =>
              ({
                fullStream: (async function* () {
                  yield { type: "start" }
                  yield { type: "start-step" }
                  yield { type: "text-start", id: "text_1" }
                  yield { type: "text-delta", id: "text_1", text: "abc" }
                  await held
                  yield { type: "text-delta", id: "text_1", text: "def   " }
                  // The text part is still open when the step asks for compaction.
                  yield {
                    type: "finish-step",
                    finishReason: "stop",
                    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
                  }
                  yield { type: "finish" }
                })(),
              }) as any,
          }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        // Resolve the snapshot patch of finish-step at once: the sync point
        // below must not wait on git.
        const patch = vi.spyOn(Snapshot, "patch").mockResolvedValue({ hash: "", files: [] })
        const storedEnd = async () => {
          const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
          const text = persisted.parts.find((part) => part.type === "text")
          return text?.type === "text" ? text.time?.end : undefined
        }
        // A slow delta subscriber, as a slow plugin hook produces, holds the
        // first batch, so the second one is not published until it is released.
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        const events: string[] = []
        const unsubscribeDelta = Bus.subscribe(MessageV2.Event.PartDelta, async (event) => {
          events.push(`delta:${event.properties.delta}`)
          if (events.length === 1) {
            firstBatchHeld()
            await gate
          }
        })
        const unsubscribeUpdated = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          const part = event.properties.part
          if (part.type === "text" && part.time?.end !== undefined) events.push("finished")
        })
        const publish = Bus.publish
        const delivery = vi.spyOn(Bus, "publish").mockImplementation(async (def, properties) => {
          const result = await publish(def, properties)
          if (
            failDelta &&
            def === MessageV2.Event.PartDelta &&
            typeof properties === "object" &&
            properties !== null &&
            "delta" in properties &&
            properties.delta === "def   "
          ) {
            throw new Error("delta delivery failed")
          }
          return result
        })
        const pending = processor.process(streamInput)
        // Observed from the start, so a rejection before the gate is reached
        // never surfaces as an unhandled rejection while the test waits.
        void pending.catch(() => undefined)
        try {
          await vi.waitFor(() => expect(events).toEqual(["delta:abc"]))
          // The compaction exit has made the finished value durable and now
          // waits in its delta flush for the held batch.
          await vi.waitFor(async () => expect(await storedEnd()).toBeTypeOf("number"))
          // Not announced yet: the snapshot that finishes the part must be its
          // last event. A consumer that appends deltas would otherwise put the
          // trimmed whitespace back behind the final text.
          expect(events).toEqual(["delta:abc"])
          release()
          expect(await pending).toBe("compact")
          expect(processor.message.error).toBeUndefined()
        } finally {
          // Open both gates, so process() can finish even after a failed assertion.
          firstBatchHeld()
          release()
          await pending.catch(() => undefined)
          unsubscribeDelta()
          unsubscribeUpdated()
          delivery.mockRestore()
          patch.mockRestore()
          overflow.mockRestore()
        }
        expect(events).toEqual(["delta:abc", "delta:def   ", "finished"])
      },
    })
  })

  test("a part the compaction exit finished is not altered by a failed stream close", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let earlyEnd: number | undefined
        // Assigned once the fixture exists; `return` below reads it through
        // this binding.
        let storedEnd = async (): Promise<number | undefined> => undefined
        const fullStream = {
          [Symbol.asyncIterator]() {
            const events = [
              { type: "start" },
              { type: "start-step" },
              { type: "text-start", id: "text_1" },
              { type: "text-delta", id: "text_1", text: "final words" },
              // The text part is still open when the step asks for compaction.
              {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
              },
              { type: "finish" },
            ]
            let index = 0
            return {
              next: async () =>
                events[index] ? { done: false, value: events[index++] } : { done: true, value: undefined },
              // Breaking out of the loop closes the reader. Cleanup that fails
              // (llm-impl rethrows non-Abort errors) fails the stream after the
              // compaction exit has already stored and announced the part.
              return: async () => {
                earlyEnd = await storedEnd()
                await new Promise((resolve) => setTimeout(resolve, 40))
                throw new Error("reader cleanup failed")
              },
            }
          },
        }
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream: async () => ({ fullStream }) as any }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        storedEnd = async () => {
          const persisted = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
          const text = persisted.parts.find((part) => part.type === "text")
          return text?.type === "text" ? text.time?.end : undefined
        }
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        let result: string | undefined
        try {
          result = await processor.process(streamInput)
        } finally {
          unsubscribe()
          overflow.mockRestore()
        }
        // Compaction was already requested, and that result is returned ahead
        // of the recorded error.
        expect(result).toBe("compact")
        expect(processor.message.error).toBeDefined()
        // The compaction exit had stored and announced the part when the close
        // failed.
        expect(earlyEnd).toBeTypeOf("number")
        // The part was announced as finished before the close was attempted.
        // The failure of that close concerns the stream, not the reply: its
        // stored end time stays the announced one, and nothing announces it
        // again.
        expect(await storedEnd()).toBe(earlyEnd)
        expect(announced).toBe(1)
      },
    })
  })

  test("a stream close that stalls does not withhold the finished parts of a compaction exit", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let closing = false
        let release!: () => void
        const closed = new Promise<void>((resolve) => {
          release = resolve
        })
        const fullStream = {
          [Symbol.asyncIterator]() {
            const events = [
              { type: "start" },
              { type: "start-step" },
              { type: "text-start", id: "text_1" },
              { type: "text-delta", id: "text_1", text: "final words" },
              // The text part is still open when the step asks for compaction.
              {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
              },
              { type: "finish" },
            ]
            let index = 0
            return {
              next: async () =>
                events[index] ? { done: false, value: events[index++] } : { done: true, value: undefined },
              // Breaking out of the loop closes the reader, and the processor
              // waits for that close before its final transaction. A close that
              // stalls holds the turn right there.
              return: async () => {
                closing = true
                await closed
                return { done: true as const, value: undefined }
              },
            }
          },
        }
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream: async () => ({ fullStream }) as any }),
        )
        const overflow = vi.spyOn(SessionCompaction, "isOverflow").mockResolvedValue(true)
        let announced = 0
        const unsubscribe = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
          if (event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) announced++
        })
        const pending = processor.process(streamInput)
        void pending.catch(() => undefined)
        try {
          // The processor has left the stream loop and is waiting for the close.
          await vi.waitFor(() => expect(closing).toBe(true))
          // The finished part was announced before the close was attempted, as
          // a consumer that only prints finished text (ax-code run) relies on.
          expect(announced).toBe(1)
          release()
          expect(await pending).toBe("compact")
        } finally {
          // Open the gate, so process() can finish even after a failed assertion.
          release()
          await pending.catch(() => undefined)
          unsubscribe()
          overflow.mockRestore()
        }
        expect(announced).toBe(1)
      },
    })
  })
})

test("keeps persisted tool failure signals when tail reminders append a user message", async () => {
  await using tmp = await tmpdir({ git: true, config: { experimental: { tail_reminders: true } } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const { processor, streamInput } = await createProcessorFixture(tmp.path)
      await Session.updateParts([
        {
          type: "text",
          id: PartID.ascending(),
          messageID: streamInput.user.id,
          sessionID: streamInput.sessionID,
          text: "Read the file",
        },
        {
          type: "text",
          id: PartID.ascending(),
          messageID: streamInput.user.id,
          sessionID: streamInput.sessionID,
          text: "Keep working.",
          synthetic: true,
          metadata: { axDynamicReminder: true },
        },
        ...[0, 1].map((i) => ({
          type: "tool" as const,
          id: PartID.ascending(),
          messageID: processor.message.id,
          sessionID: streamInput.sessionID,
          tool: "read",
          callID: `failed-${i}`,
          state: { status: "error" as const, input: {}, error: "File missing", time: { start: 1, end: 2 } },
        })),
      ])
      const request = await preparePromptRequest({
        sessionID: streamInput.sessionID,
        messages: await Session.messages({ sessionID: streamInput.sessionID }),
        lastUser: streamInput.user,
        step: 2,
        isLastStep: false,
        agent: streamInput.agent,
        model,
        cache: {},
        structuredPrompt: "",
        environmentOverride: [],
      })
      expect(request.requestMessages.at(-1)).toMatchObject({
        role: "user",
        content: expect.stringContaining("Keep working."),
      })
      expect(request.toolFailureCount).toBe(2)
      streamSpy = vi.spyOn(LLM, "stream").mockResolvedValue(successfulTextStream())
      await processor.process({
        ...streamInput,
        messages: request.requestMessages,
        toolFailureCount: request.toolFailureCount,
      })
      expect(streamSpy.mock.calls[0][0].toolFailureCount).toBe(2)
    },
  })
})

test("goal planning deadline reaches the provider request before tools are disabled without mutating history", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const { streamInput } = await createProcessorFixture(tmp.path)
      const messages = await Session.messages({ sessionID: streamInput.sessionID })
      const before = structuredClone(messages)
      for (const [name, step, isLastStep, expected] of [
        ["goal-plan-writer", 8, false, false],
        ["goal-plan-writer", 9, false, true],
        ["goal-plan-writer", 10, false, true],
        ["goal-plan-writer", 11, false, true],
        ["goal-plan-writer", 12, true, false],
        ["build", 9, false, false],
      ] as const) {
        const request = await preparePromptRequest({
          sessionID: streamInput.sessionID,
          messages,
          lastUser: streamInput.user,
          step,
          isLastStep,
          agent: { ...streamInput.agent, name, steps: 12 },
          model,
          cache: {},
          structuredPrompt: "",
          environmentOverride: [],
        })
        expect(JSON.stringify(request.requestMessages).includes("tool-enabled model turns left in this segment")).toBe(
          expected,
        )
        expect(
          JSON.stringify(await request.projectMessages("stripped")).includes(
            "tool-enabled model turns left in this segment",
          ),
        ).toBe(expected)
      }
      expect(messages).toEqual(before)
      expect(await Session.messages({ sessionID: streamInput.sessionID })).toEqual(before)
    },
  })
})

test("local checkpoints preserve the system prefix and follow tool evidence in every media projection", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const { streamInput } = await createProcessorFixture(tmp.path)
      const messages = await Session.messages({ sessionID: streamInput.sessionID })
      const before = structuredClone(messages)
      const input = {
        sessionID: streamInput.sessionID,
        messages,
        lastUser: streamInput.user,
        step: 2,
        isLastStep: false,
        agent: streamInput.agent,
        model,
        cache: {},
        structuredPrompt: "",
        environmentOverride: [],
      }
      const baseline = await preparePromptRequest(input)
      const reminder = "Answer from the successful inspection; do not repeat the query."
      const checkpoint = await preparePromptRequest({ ...input, turnInstruction: reminder })
      expect(checkpoint.system).toEqual(baseline.system)
      expect(checkpoint.requestMessages.slice(0, -1)).toEqual(baseline.requestMessages)
      expect(checkpoint.requestMessages.at(-1)).toEqual({ role: "user", content: reminder })
      expect((await checkpoint.projectMessages("stripped")).at(-1)).toEqual({ role: "user", content: reminder })
      expect(messages).toEqual(before)
      expect(await Session.messages({ sessionID: streamInput.sessionID })).toEqual(before)
    },
  })
})

test.each(["api", "socket"])(
  "partial output is preserved without replay after a transient %s failure",
  async (kind) => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const stream = vi.fn(
          async () =>
            ({
              fullStream: (async function* () {
                yield { type: "start" }
                yield { type: "start-step" }
                yield { type: "text-start", id: "partial" }
                yield { type: "text-delta", id: "partial", text: "Already published" }
                if (kind === "api") {
                  throw new MessageV2.APIError({ message: "Service Unavailable", statusCode: 503, isRetryable: true })
                }
                throw new TypeError("terminated", {
                  cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" }),
                })
              })(),
            }) as unknown as Awaited<ReturnType<typeof LLM.stream>>,
        )
        const sleep = vi.fn(async () => {})
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream, sleep }),
        )
        expect(await processor.process(streamInput)).toBe("stop")
        expect(processor.recoverySafe).toBe(false)
        expect(stream).toHaveBeenCalledTimes(1)
        expect(sleep).not.toHaveBeenCalled()
        if (kind === "socket") {
          expect(processor.message.error).toMatchObject({
            name: "APIError",
            data: {
              isRetryable: false,
              metadata: {
                code: "ECONNRESET",
                syscall: "read",
                partialResponse: "true",
                errorCode: "stream_interrupted_after_output",
              },
            },
          })
          expect(processor.message.error?.data.message).toContain("Send a follow-up to continue")
        }
        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        expect(saved.parts.some((part) => part.type === "text" && part.text === "Already published")).toBe(true)
      },
    })
  },
)

test.each(["open", "ended", "empty-delta"])(
  "retry discards empty parts before a transient failure (%s)",
  async (mode) => {
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const stream = vi
          .fn()
          .mockResolvedValueOnce({
            fullStream: (async function* () {
              yield { type: "start" }
              yield { type: "start-step" }
              yield { type: "text-start", id: "text_old" }
              yield { type: "reasoning-start", id: "reasoning_old" }
              if (mode === "empty-delta") {
                yield { type: "text-delta", id: "text_old", text: "" }
                yield { type: "reasoning-delta", id: "reasoning_old", text: "" }
              }
              if (mode === "ended") {
                yield { type: "text-end", id: "text_old" }
                yield { type: "reasoning-end", id: "reasoning_old" }
              }
              throw new MessageV2.APIError({ message: "Service Unavailable", statusCode: 503, isRetryable: true })
            })(),
          } as unknown as Awaited<ReturnType<typeof LLM.stream>>)
          .mockResolvedValueOnce(successfulTextStream("recovered"))
        const sleep = vi.fn(async () => {})
        const { processor, streamInput } = await createProcessorFixture(
          tmp.path,
          processorDependencies({ stream, sleep }),
        )

        expect(await processor.process(streamInput)).toBe("continue")
        expect(stream).toHaveBeenCalledTimes(2)
        expect(sleep).toHaveBeenCalledTimes(1)
        expect(processor.message.error).toBeUndefined()

        const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
        const abandoned = saved.parts.filter(
          (part) => (part.type === "text" || part.type === "reasoning") && part.text.trim().length === 0,
        )
        expect(abandoned).toEqual([])
        const unfinished = saved.parts.filter(
          (part) => (part.type === "text" || part.type === "reasoning") && !part.time?.end,
        )
        expect(unfinished).toEqual([])
        expect(saved.parts.some((part) => part.type === "text" && part.text === "recovered")).toBe(true)
      },
    })
  },
)

test("whitespace-only text does not lock replay when the stream ends without finish", async () => {
  await using tmp = await tmpdir({ git: true, config: { username: "test" } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const stream = vi
        .fn()
        .mockResolvedValueOnce({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "text-start", id: "text_ws" }
            yield { type: "text-delta", id: "text_ws", text: "\n" }
          })(),
        } as unknown as Awaited<ReturnType<typeof LLM.stream>>)
        .mockResolvedValueOnce(successfulTextStream("recovered"))
      const sleep = vi.fn(async () => {})
      const { processor, streamInput } = await createProcessorFixture(
        tmp.path,
        processorDependencies({ stream, sleep }),
      )

      expect(await processor.process(streamInput)).toBe("continue")
      expect(stream).toHaveBeenCalledTimes(2)
      expect(sleep).toHaveBeenCalledTimes(1)
      expect(processor.message.error).toBeUndefined()

      const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
      const abandoned = saved.parts.filter(
        (part) => (part.type === "text" || part.type === "reasoning") && part.text.trim().length === 0,
      )
      expect(abandoned).toEqual([])
      expect(saved.parts.some((part) => part.type === "text" && part.text === "recovered")).toBe(true)
    },
  })
})

// Policy (exact tokens only): an attempt that finished a step and then lost
// its connection really spent those tokens, and its step-finish part is the
// per-step record of that spend (context gauge, ACP usage and harness metrics
// read step parts). A replay-safe retry keeps both the tokens and the step
// record instead of rewriting history to look like one attempt.
test("a replay-safe retry after finish-step keeps the abandoned attempt's tokens and step record", async () => {
  await using tmp = await tmpdir({ git: true, config: { username: "test" } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const stream = vi
        .fn()
        .mockResolvedValueOnce({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield {
              type: "finish-step",
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
            }
          })(),
        } as unknown as Awaited<ReturnType<typeof LLM.stream>>)
        .mockResolvedValueOnce(successfulTextStream("recovered"))
      const sleep = vi.fn(async () => {})
      const { processor, streamInput } = await createProcessorFixture(
        tmp.path,
        processorDependencies({ stream, sleep }),
      )

      expect(await processor.process(streamInput)).toBe("continue")
      expect(stream).toHaveBeenCalledTimes(2)
      expect(processor.message.tokens.input).toBe(200)
      expect(processor.message.tokens.output).toBe(20)

      const saved = await MessageV2.get({ sessionID: streamInput.sessionID, messageID: processor.message.id })
      const steps = saved.parts.filter((part) => part.type === "step-finish")
      expect(steps).toHaveLength(2)
      const stepInput = steps.reduce((sum, part) => sum + (part.type === "step-finish" ? part.tokens.input : 0), 0)
      expect(stepInput).toBe(processor.message.tokens.input)
    },
  })
})

test("tool input start locks automatic replay before tool-call", async () => {
  await using tmp = await tmpdir({ git: true, config: { username: "test" } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const stream = vi
        .fn()
        .mockResolvedValueOnce({
          fullStream: (async function* () {
            yield { type: "start" }
            yield { type: "start-step" }
            yield { type: "tool-input-start", id: "call_old", toolName: "read" }
            throw new MessageV2.APIError({ message: "Service Unavailable", statusCode: 503, isRetryable: true })
          })(),
        } as unknown as Awaited<ReturnType<typeof LLM.stream>>)
        .mockResolvedValueOnce(successfulTextStream("recovered"))
      const sleep = vi.fn(async () => {})
      const { processor, streamInput } = await createProcessorFixture(
        tmp.path,
        processorDependencies({ stream, sleep }),
      )
      expect(await processor.process(streamInput)).toBe("stop")
      expect(processor.recoverySafe).toBe(false)
      expect(stream).toHaveBeenCalledTimes(1)
      expect(sleep).not.toHaveBeenCalled()
    },
  })
})

test("a setup prepared by the caller is used for the first attempt only", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const setups: unknown[] = []
      const stream = vi.fn(async (input: LLM.StreamInput) => {
        setups.push(input.setup)
        if (setups.length === 1) {
          throw new MessageV2.APIError({ message: "Service Unavailable", statusCode: 503, isRetryable: true })
        }
        return successfulTextStream("recovered") as unknown as Awaited<ReturnType<typeof LLM.stream>>
      })
      const sleep = vi.fn(async () => {})
      const { processor, streamInput } = await createProcessorFixture(
        tmp.path,
        processorDependencies({ stream, sleep }),
      )
      const prepared = Promise.resolve([{}, {}, {}] as unknown as Awaited<LLM.ProviderSetup>)
      await processor.process({ ...streamInput, setup: prepared })
      expect(stream).toHaveBeenCalledTimes(2)
      expect(setups[0]).toBe(prepared)
      // A retry sets up again instead of replaying a possibly rejected promise.
      expect(setups[1]).toBeUndefined()
    },
  })
})
