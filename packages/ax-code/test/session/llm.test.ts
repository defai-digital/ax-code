import { guardLocalSynthesisTools } from "../../src/session/prompt/local-synthesis"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"
import path from "path"
import fs from "fs/promises"
import { APICallError, tool, convertToModelMessages, type ModelMessage } from "ai"
import z from "zod"
import { LLM } from "../../src/session/llm"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import { ProviderTransform } from "../../src/provider/transform"
import { ModelsDev } from "../../src/provider/models"
import { ProviderID, ModelID } from "../../src/provider/schema"
import { Filesystem } from "../../src/util/filesystem"
import { tmpdir } from "../fixture/fixture"
import type { Agent } from "../../src/agent/agent"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionID, MessageID, PartID } from "../../src/session/schema"
import { createStructuredOutputTool } from "../../src/session/prompt/prompt-helpers"
import { SuperLongRuntime } from "../../src/session/super-long-runtime"
import { LLMRequestEvent } from "../../src/replay/event"
import { Recorder } from "../../src/replay/recorder"
import { ScopedFlag } from "../../src/flag/scoped"
import { RequestProvenance } from "../../src/session/request-provenance"
import { preparePromptRequest } from "../../src/session/prompt/prompt-request-build"
import { systemPrompt } from "../../src/session/prompt/prompt-system"
import { ReasoningPolicy } from "../../src/control-plane/reasoning-policy"
import PROMPT_CRAFT from "../../src/session/prompt/craft.txt"
import PROMPT_CRAFT_SLIM from "../../src/session/prompt/craft-slim.txt"
import PROMPT_AX_ENGINE from "../../src/session/prompt/ax-engine.txt"

describe("session.llm.hasToolCalls", () => {
  test("repairs common directory listing tool aliases", () => {
    const tools = { list: {}, read: {} }

    expect(LLM.repairedToolName("list_directory", tools)).toBe("list")
    expect(LLM.repairedToolName("list-dir", tools)).toBe("list")
    expect(LLM.repairedToolName("ls", tools)).toBe("list")
    expect(LLM.repairedToolName("Read", tools)).toBe("read")
    expect(LLM.repairedToolName("write_file", tools)).toBeUndefined()
  })

  test("returns false for empty messages array", () => {
    expect(LLM.hasToolCalls([])).toBe(false)
  })

  test("returns false for messages with only text content", () => {
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "Hello" }],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Hi there" }],
      },
    ]
    expect(LLM.hasToolCalls(messages)).toBe(false)
  })

  test("returns true when messages contain tool-call", () => {
    const messages = [
      {
        role: "user",
        content: [{ type: "text", text: "Run a command" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-123",
            toolName: "bash",
          },
        ],
      },
    ] as ModelMessage[]
    expect(LLM.hasToolCalls(messages)).toBe(true)
  })

  test("returns true when messages contain tool-result", () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-123",
            toolName: "bash",
          },
        ],
      },
    ] as ModelMessage[]
    expect(LLM.hasToolCalls(messages)).toBe(true)
  })

  test("returns false for messages with string content", () => {
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: "Hello world",
      },
      {
        role: "assistant",
        content: "Hi there",
      },
    ]
    expect(LLM.hasToolCalls(messages)).toBe(false)
  })

  test("returns true when tool-call is mixed with text content", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "Let me run that command" },
          {
            type: "tool-call",
            toolCallId: "call-456",
            toolName: "read",
          },
        ],
      },
    ] as ModelMessage[]
    expect(LLM.hasToolCalls(messages)).toBe(true)
  })
})

type Capture = {
  url: URL
  headers: Headers
  body: Record<string, unknown>
}

const state = {
  server: {
    url: new URL("http://127.0.0.1"),
  },
  queue: [] as Array<{ path: string; response: Response; resolve: (value: Capture) => void }>,
}
const originalFetch = globalThis.fetch

function deferred<T>() {
  const result = {} as { promise: Promise<T>; resolve: (value: T) => void }
  result.promise = new Promise((resolve) => {
    result.resolve = resolve
  })
  return result
}

function waitRequest(pathname: string, response: Response) {
  const pending = deferred<Capture>()
  state.queue.push({ path: pathname, response, resolve: pending.resolve })
  return pending.promise
}

beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init)
      const url = new URL(req.url)
      const idx = state.queue.findIndex((item) => url.pathname.endsWith(item.path))
      if (idx === -1) {
        return new Response("not found", { status: 404 })
      }

      const [next] = state.queue.splice(idx, 1)
      const text = await req.text()
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {}
      next.resolve({ url, headers: req.headers, body })
      return next.response
    },
    { preconnect: (originalFetch as { preconnect?: unknown }).preconnect },
  ) as typeof fetch
})

beforeEach(() => {
  state.queue.length = 0
  // Stream fixtures intentionally redirect configured providers to the local
  // fetch harness and supply synthetic credentials. Exercise that behavior as
  // an explicitly trusted checkout; production project config is untrusted by
  // default and strips both fields.
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

afterAll(() => {
  globalThis.fetch = originalFetch
})

function createChatStream(text: string) {
  const payload =
    [
      `data: ${JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        choices: [{ delta: { role: "assistant" } }],
      })}`,
      `data: ${JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        choices: [{ delta: { content: text } }],
      })}`,
      `data: ${JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        choices: [{ delta: {}, finish_reason: "stop" }],
      })}`,
      "data: [DONE]",
    ].join("\n\n") + "\n\n"

  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
}

async function loadFixture(providerID: string, modelID: string) {
  const fixturePath = path.join(import.meta.dirname, "../tool/fixtures/models-api.json")
  const data = await Filesystem.readJson<Record<string, ModelsDev.Provider>>(fixturePath)
  const fallback = await Filesystem.readJson<Record<string, ModelsDev.Provider>>(
    path.join(import.meta.dirname, "../../src/provider/models-snapshot.json"),
  )
  const provider = data[providerID]
  const fallbackProvider = fallback[providerID]
  if (!provider && !fallbackProvider) {
    throw new Error(`Missing provider in fixture: ${providerID}`)
  }
  const model =
    provider?.models[modelID] ??
    fallbackProvider?.models[modelID] ??
    (providerID === "openrouter" && modelID === "openai/gpt-5.4"
      ? { ...fallback.openai.models["gpt-5.4"], id: modelID }
      : undefined)
  if (!model) {
    throw new Error(`Missing model in fixture: ${modelID}`)
  }
  // Keep transport tests independent of the rotating picker catalog while
  // still applying production model-support filtering to the fixture. A
  // catalog retirement must not disable a synthetic transport fixture.
  const fixtureModel = { ...model, status: "active" as const }
  const catalog = await ModelsDev.get()
  vi.spyOn(ModelsDev, "get").mockResolvedValue({
    ...catalog,
    [providerID]: {
      ...(provider ?? fallbackProvider!),
      models: { ...catalog[providerID]?.models, [modelID]: fixtureModel },
    },
  })
  return { provider: provider ?? fallbackProvider!, model: fixtureModel }
}

function createEventStream(chunks: unknown[], includeDone = false) {
  const lines = chunks.map((chunk) => `data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}`)
  if (includeDone) {
    lines.push("data: [DONE]")
  }
  const payload = lines.join("\n\n") + "\n\n"
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
}

function createEventResponse(chunks: unknown[], includeDone = false) {
  return new Response(createEventStream(chunks, includeDone), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

describe("session.llm.stream", () => {
  test("sends the live output limit when the caller retains a detached cold catalog model", async () => {
    const providerID = ProviderID.make("ax-engine")
    const modelID = ModelID.make("tiel-coder-35b-axq-mxfp4")
    for (let i = 0; i < 12; i++)
      waitRequest(
        "/models",
        new Response(
          JSON.stringify({
            data: [
              {
                id: modelID,
                limit: { context: 16384, output: 768 },
                capabilities: { toolcall: true, input: { text: true }, output: { text: true } },
                ax_engine: { openai_tool_calling_supported: true, coding_supported: true },
              },
            ],
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      )
    await using tmp = await tmpdir({
      config: {
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            npm: "@ai-sdk/openai-compatible",
            options: { apiKey: "test", baseURL: `${state.server.url.origin}/v1`, connectionMode: "attach" },
            models: { [modelID]: { name: "Cold catalog", tool_call: true, limit: { context: 65536, output: 8192 } } },
          },
        },
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        for (let turn = 0; turn < 2; turn++) {
          const model = structuredClone(await Provider.getModel(providerID, modelID))
          model.limit = { context: 65536, output: 8192 }
          const sessionID = SessionID.make("session-live-window")
          const request = waitRequest(
            "/chat/completions",
            new Response(createChatStream("ok"), {
              headers: { "Content-Type": "text/event-stream" },
            }),
          )
          const stream = await LLM.stream({
            sessionID,
            model,
            user: {
              id: MessageID.make("user-live-window"),
              sessionID,
              role: "user",
              time: { created: 1 },
              agent: "test",
              model: { providerID, modelID },
            },
            agent: { name: "test", mode: "primary", options: {}, permission: [] },
            messages: [{ role: "user", content: "Say ok." }],
            system: ["Be concise."],
            abort: new AbortController().signal,
            tools: {},
          })
          for await (const _ of stream.fullStream) {
            /* consume the response */
          }
          expect((await request).body.max_tokens).toBe(768)
          expect(model.limit).toEqual({ context: 16384, output: 768, input: 15616 })
        }
      },
    })
  })

  test.each([
    { providerID: "ax-engine", modelID: "tiel-coder-35b-axq-mxfp4", local: true },
    { providerID: "ax-engine", modelID: "swift-1.5-qwen3.8-27b-axq-mxfp4", local: true },
    { providerID: "local-llm", local: true },
    { providerID: "lmstudio", local: true },
    { providerID: "mtplx", local: true },
    { providerID: "omlx", local: true },
    { providerID: "cloud-qwen", local: false },
    { providerID: "ax-trust-gateway", local: false },
    { providerID: "local-llm", management: "ax-trust" as const, local: false },
    { providerID: "local-llm", axTrust: true, local: false },
  ])(
    "preserves local request prefixes without changing $providerID management=$management axTrust=$axTrust",
    async (row) => {
      const providerID = ProviderID.make(row.providerID)
      const modelID = ModelID.make(row.modelID ?? "qwen3.8-max")
      if (row.providerID === "ax-engine") {
        for (let i = 0; i < 12; i++) {
          waitRequest(
            "/models",
            new Response(
              JSON.stringify({
                data: [
                  {
                    id: modelID,
                    capabilities: { temperature: true, toolcall: true, input: { text: true }, output: { text: true } },
                    ax_engine: { openai_tool_calling_supported: true, coding_supported: true },
                  },
                ],
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
          )
        }
      }
      await using tmp = await tmpdir({
        config: {
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              ...(row.management ? { management: row.management } : {}),
              options: {
                apiKey: "test",
                baseURL: `${state.server.url.origin}/v1`,
                axTrust: row.axTrust,
                ...(row.providerID === "ax-engine" ? { connectionMode: "attach" } : {}),
              },
              models: {
                [modelID]: {
                  name: "Local prefix regression",
                  reasoning: true,
                  tool_call: true,
                  limit: { context: 1_000_000, output: 131_072 },
                },
              },
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const model = await Provider.getModel(providerID, modelID)
          vi.spyOn(ScopedFlag, "autonomous").mockReturnValue(true)
          const sessionID = SessionID.make("session-local-prefix")
          const messages: ModelMessage[] = [
            { role: "user", content: "Fix the issue in src/cache.ts." },
            {
              role: "assistant",
              content: [{ type: "tool-call", toolCallId: "read-cache", toolName: "read", input: {} }],
            },
            {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "read-cache",
                  toolName: "read",
                  output: { type: "text", value: "File evidence" },
                },
              ],
            },
          ]
          const before = structuredClone(messages)
          const captures: Capture[] = []
          for (const names of [
            ["zeta", "read", "alpha"],
            ["alpha", "read", "zeta"],
          ]) {
            const request = waitRequest(
              "/chat/completions",
              new Response(createChatStream("ok"), {
                headers: { "Content-Type": "text/event-stream" },
              }),
            )
            const resolvedTools = Object.fromEntries(
              names.map((name) => [name, tool({ description: name, inputSchema: z.object({}) })]),
            )
            const stream = await LLM.stream({
              sessionID,
              model,
              user: {
                id: MessageID.make("user-local-prefix"),
                sessionID,
                role: "user",
                time: { created: 1 },
                agent: "test",
                model: { providerID, modelID },
              },
              agent: { name: "test", mode: "primary", options: {}, permission: [] },
              messages:
                row.modelID && captures.length === 1
                  ? [...messages, { role: "user", content: "Now count Python code only." }]
                  : messages,
              system: ["Preserve these custom instructions."],
              abort: new AbortController().signal,
              tools:
                row.providerID === "ax-engine" && captures.length === 1
                  ? guardLocalSynthesisTools(resolvedTools)
                  : resolvedTools,
            })
            for await (const _ of stream.fullStream) {
              /* consume the adapter response */
            }
            const capture = await request
            captures.push(capture)
            const wire = capture.body.messages as Array<{ role: string; content: string }>
            const firstUser = wire.find((message) => message.role === "user")!
            const lastUser = wire.findLast((message) => message.role === "user")!
            expect(wire[0].content).toContain("Preserve these custom instructions.")
            if (row.local) {
              expect(firstUser.content).toBe("Fix the issue in src/cache.ts.")
              expect(wire.at(-1)).toBe(lastUser)
              expect(lastUser.content).toContain("## Long-Agent Context Pack")
            } else {
              expect(firstUser).toBe(lastUser)
              expect(firstUser.content).toContain("## Long-Agent Context Pack")
              expect(wire.at(-1)?.role).toBe("tool")
            }
            expect(
              (capture.body.tools as Array<{ function: { name: string } }>).map((item) => item.function.name),
            ).toEqual(row.local ? ["alpha", "read", "zeta"] : names)
          }
          expect(messages).toEqual(before)
          if (row.modelID) {
            const first = captures[0].body.messages as Array<{ role: string; content: string }>
            const followup = captures[1].body.messages as Array<{ role: string; content: string }>
            expect(first.filter((message) => message.role === "system")).toHaveLength(1)
            expect(followup.filter((message) => message.role === "system")).toEqual(
              first.filter((message) => message.role === "system"),
            )
            expect(followup.slice(0, first.length - 1)).toEqual(first.slice(0, -1))
            expect(first[0].content).not.toContain("## Long-Agent Context Pack")
            expect(captures[0].body.tools).toEqual(captures[1].body.tools)
            expect(captures[1].body.model).toBe(row.modelID)
          } else if (row.local) expect(captures[0].body).toEqual(captures[1].body)
        },
      })
    },
  )

  test.each([
    { id: "qwen3.8-max", effort: "xhigh" },
    { id: "qwen3.8-flash", effort: "xhigh" },
    // Autonomous deep selects max, which AX Code bounds to high for GLM 5.3.
    { id: "glm-5.3", effort: "high" },
    // Supervised Auto sends low instead of leaving GLM on the server-default max.
    { id: "glm-5.3", effort: "low", supervised: true },
    { id: "deepseek-v4-pro", effort: "high" },
    { id: "deepseek-flash", effort: "high" },
    { id: "MiniMax-M2.7", effort: undefined },
    { id: "MiniMax-M3", effort: undefined },
    { id: "MiniMax-M3", effort: undefined, unsplit: true },
    { id: "qwen3.8-max", effort: undefined, required: true },
    { id: "qwen3.8-flash", effort: undefined, required: true },
  ])(
    "sends $id effort=$effort required=$required through the complete LLM path",
    async ({ id, effort, required, unsplit, supervised }) => {
      const providerID = ProviderID.make("qualified-chat")
      const modelID = ModelID.make(id)
      const request = waitRequest(
        "/chat/completions",
        new Response('{"error":{"message":"intercepted"}}', {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      )
      await using tmp = await tmpdir({
        config: {
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              options: { apiKey: "test", baseURL: `${state.server.url.origin}/v1` },
              models: {
                [modelID]: {
                  name: id,
                  reasoning: true,
                  tool_call: true,
                  limit: { context: 1_000_000, output: 131_072 },
                },
              },
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const model = await Provider.getModel(providerID, modelID)
          vi.spyOn(ScopedFlag, "autonomous").mockReturnValue(!supervised)
          const sessionID = SessionID.make("session-current-family-wire")
          const stream = await LLM.stream({
            sessionID,
            model,
            toolChoice: required ? "required" : undefined,
            user: {
              id: MessageID.make("user-current-family"),
              sessionID,
              role: "user",
              time: { created: Date.now() },
              agent: "test",
              model: { providerID, modelID },
            },
            agent: {
              name: "test",
              mode: "primary",
              options: unsplit ? { reasoning_split: false } : {},
              permission: [],
            },
            messages: [
              { role: "user", content: "Look up alpha and report its value" },
              {
                role: "assistant",
                content: [
                  { type: "reasoning", text: "Inspect alpha.\nUse the tool result exactly." },
                  { type: "tool-call", toolCallId: "lookup-current", toolName: "read", input: {} },
                ],
              },
              {
                role: "tool",
                content: [
                  {
                    type: "tool-result",
                    toolCallId: "lookup-current",
                    toolName: "read",
                    output: { type: "text", value: "731" },
                  },
                ],
              },
            ],
            system: [],
            abort: new AbortController().signal,
            tools: { read: tool({ inputSchema: z.object({}), description: "Read a record" }) },
          })
          const errors: unknown[] = []
          for await (const event of stream.fullStream) if (event.type === "error") errors.push(event.error)
          expect(errors).toHaveLength(1)
          const body = (await request).body
          expect(body.model).toBe(id)
          expect(body.reasoning_effort).toBe(effort)
          expect(body.thinking_budget).toBeUndefined()
          const messages = body.messages as Array<Record<string, any>>
          const assistant = messages.find((message) => message.role === "assistant")!
          if (unsplit) {
            expect(assistant.reasoning_content).toBeUndefined()
            expect(assistant.content).toContain("<think>Inspect alpha.\nUse the tool result exactly.</think>")
          } else expect(assistant.reasoning_content).toBe("Inspect alpha.\nUse the tool result exactly.")
          expect(assistant.content).not.toContain("<mm:think>")
          expect(assistant.tool_calls[0].id).toBe("lookup-current")
          expect(body.tools).toHaveLength(1)
          if (id.startsWith("MiniMax")) expect(body.reasoning_split).toBe(!unsplit)
          if (required) {
            expect(body.tool_choice).toBe("required")
            expect(body.enable_thinking).toBe(false)
          }
        },
      })
    },
  )

  test.each([
    "https://openrouter.ai/api/v1",
    "https://api.groq.com/openai/v1",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
  ])("config-only endpoint %s excludes the native GLM profile", async (baseURL) => {
    const providerID = ProviderID.make("renamed-gateway")
    const modelID = ModelID.make("glm-5.3")
    await using tmp = await tmpdir({
      config: {
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL, apiKey: "test" },
            models: {
              [modelID]: {
                name: "GLM",
                reasoning: true,
                tool_call: true,
                limit: { context: 1_000_000, output: 131072 },
              },
            },
          },
        },
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const m = await Provider.getModel(providerID, modelID)
        expect(m.api.url).toBe(baseURL)
        // OpenRouter carries GLM effort as `reasoning.effort`, never the native reasoning_effort.
        if (baseURL.includes("openrouter.ai"))
          expect(m.variants).toEqual({
            low: { reasoning: { effort: "low" } },
            high: { reasoning: { effort: "high" } },
            max: { reasoning: { effort: "max" } },
            deep: { reasoning: { effort: "max" } },
          })
        else expect(m.variants).toEqual({})
      },
    })
  })

  test("selects GPT-6 through the first-party provider and sends tools to Responses", async () => {
    const providerID = ProviderID.make("openai")
    const modelID = ModelID.make("gpt-6-astra")
    const request = waitRequest(
      "/responses",
      new Response('{"error":{"message":"intercepted"}}', {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    )
    await using tmp = await tmpdir({
      config: {
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            options: { apiKey: "test", baseURL: `${state.server.url.origin}/v1` },
            models: {
              [modelID]: {
                name: "GPT-6 Astra",
                reasoning: true,
                tool_call: true,
                limit: { context: 200_000, output: 32_000 },
              },
            },
          },
        },
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(providerID, modelID)
        vi.spyOn(ScopedFlag, "autonomous").mockReturnValue(true)
        const sessionID = SessionID.make("session-gpt6-wire")
        const stream = await LLM.stream({
          sessionID,
          model,
          user: {
            id: MessageID.make("user-gpt6"),
            sessionID,
            role: "user",
            time: { created: Date.now() },
            agent: "test",
            model: { providerID, modelID },
          },
          agent: {
            name: "test",
            mode: "primary",
            options: { store: false },
            temperature: 0.5,
            topP: 0.8,
            permission: [],
          },
          messages: [{ role: "user", content: "Read the file" }],
          system: [],
          abort: new AbortController().signal,
          tools: { read: tool({ inputSchema: z.object({}), description: "Read a file" }) },
        })
        const errors: unknown[] = []
        for await (const event of stream.fullStream) if (event.type === "error") errors.push(event.error)
        expect(errors).toHaveLength(1)
        const body = (await request).body
        expect(body.model).toBe(modelID)
        expect(body.tools).toMatchObject([{ type: "function", name: "read" }])
        expect(body.reasoning).toEqual({ effort: "high" })
        expect(body).not.toHaveProperty("forceReasoning")
        expect(body.include).toContain("reasoning.encrypted_content")
        expect(body).not.toHaveProperty("temperature")
        expect(body).not.toHaveProperty("top_p")
      },
    })
  })

  test.each([
    { failures: 0, variant: undefined, effort: "medium", autonomous: false },
    { failures: 2, variant: undefined, effort: "high", autonomous: false },
    { failures: 2, variant: "low", effort: "low", autonomous: false },
    { failures: 0, variant: undefined, effort: "high", autonomous: true },
    { failures: 2, variant: undefined, effort: "high", autonomous: false, tail: true },
    { failures: 0, variant: undefined, effort: "high", autonomous: true, large: true },
  ])(
    "sends recovery effort $effort after $failures tool failures (override $variant)",
    async ({ failures, variant, effort, autonomous, tail, large }) => {
      vi.spyOn(ScopedFlag, "autonomous").mockReturnValue(autonomous)
      const providerID = ProviderID.make("recovery-gateway")
      const modelID = ModelID.make("gpt-6-astra")
      const request = waitRequest(
        "/chat/completions",
        new Response(createChatStream("Recovered"), {
          headers: { "Content-Type": "text/event-stream" },
        }),
      )
      await using tmp = await tmpdir({
        config: {
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              options: { apiKey: "test", baseURL: `${state.server.url.origin}/v1` },
              models: {
                [modelID]: {
                  name: "Recovery fixture",
                  reasoning: true,
                  tool_call: true,
                  limit: { context: 200_000, output: 32_000 },
                  variants: {
                    low: { reasoningEffort: "low" },
                    medium: { reasoningEffort: "medium" },
                    high: { reasoningEffort: "high" },
                  },
                },
              },
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const model = await Provider.getModel(providerID, modelID)
          const sessionID = SessionID.make("session-recovery-wire")
          // Use the same AI SDK conversion as persisted AX tool errors.
          const messages = await convertToModelMessages([
            {
              role: "user",
              parts: [{ type: "text", text: large ? "large-task-token ".repeat(1500) : "Get the file" }],
            },
            ...Array.from({ length: failures }, (_, i) => ({
              id: `assistant-${i}`,
              role: "assistant" as const,
              parts: [
                {
                  type: "tool-read" as const,
                  state: "output-error" as const,
                  toolCallId: `call-${i}`,
                  input: {},
                  errorText: "File missing",
                },
              ],
            })),
          ])
          const stream = await LLM.stream({
            sessionID,
            model,
            user: {
              id: MessageID.make("user-recovery"),
              sessionID,
              role: "user",
              time: { created: Date.now() },
              agent: "test",
              model: { providerID, modelID },
              variant,
            },
            agent: { name: "test", mode: "primary", options: {}, permission: [] },
            system: [],
            messages: tail ? [...messages, { role: "user", content: "Synthetic reminder" }] : messages,
            toolFailureCount: tail ? failures : undefined,
            abort: new AbortController().signal,
            tools: { read: tool({ inputSchema: z.object({}), description: "Read a file" }) },
          })
          for await (const _ of stream.fullStream) {
          }
          const body = (await request).body
          expect(body.reasoning_effort).toBe(effort)
          const serialized = JSON.stringify(body.messages)
          expect(serialized.includes("Long-Agent Context Pack")).toBe(autonomous)
          if (large) expect(serialized.split("large-task-token").length).toBeLessThan(1600)
          expect(serialized).not.toContain("operating in Super-Long mode")
          expect(body).not.toHaveProperty("preserve_thinking")
          expect(body).not.toHaveProperty("cache_control")
        },
      })
    },
  )

  test.each([
    ["required", "deepseek-review-gateway"],
    ["auto", "deepseek-review-gateway"],
    ["required", "deepseek.review.gateway"],
  ] as const)(
    "uses compatible DeepSeek thinking settings for %s tool choice through %s",
    async (toolChoice, provider) => {
      const providerID = ProviderID.make(provider)
      const modelID = ModelID.make("deepseek-v4-pro")
      const request = waitRequest(
        "/chat/completions",
        new Response(createChatStream("Hello"), { headers: { "Content-Type": "text/event-stream" } }),
      )
      await using tmp = await tmpdir({
        config: {
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
              models: {
                [modelID]: {
                  name: "DeepSeek V4 Pro",
                  reasoning: true,
                  tool_call: true,
                  limit: { context: 1_000_000, output: 32_000 },
                },
              },
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const resolved = await Provider.getModel(providerID, modelID)
          const sessionID = SessionID.make("session-deepseek-required")
          const stream = await LLM.stream({
            sessionID,
            model: resolved,
            user: {
              id: MessageID.make("user-deepseek-required"),
              sessionID,
              role: "user",
              time: { created: Date.now() },
              agent: "test",
              model: { providerID, modelID },
            },
            agent: {
              name: "test",
              mode: "primary",
              options: { thinking: { type: "enabled" }, reasoningEffort: "high", reasoning_effort: "high" },
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            },
            system: ["Return the structured result."],
            abort: new AbortController().signal,
            messages: [{ role: "user", content: "Return the result" }],
            tools: { result: tool({ description: "Return the result", inputSchema: z.object({ value: z.string() }) }) },
            toolChoice,
          })
          for await (const _ of stream.fullStream) {
          }
          const capture = await request
          expect(capture.body.tool_choice).toBe(toolChoice)
          expect(capture.body.thinking).toEqual({ type: toolChoice === "required" ? "disabled" : "enabled" })
          if (toolChoice === "required") {
            expect(capture.body).not.toHaveProperty("reasoningEffort")
            expect(capture.body).not.toHaveProperty("reasoning_effort")
          } else {
            expect(capture.body.reasoning_effort).toBe("high")
          }
          expect(capture.body.tools).toHaveLength(1)
        },
      })
    },
  )

  test("keeps DeepSeek thinking when only an earlier turn had no reasoning", async () => {
    const providerID = ProviderID.make("deepseek-review-gateway")
    const modelID = ModelID.make("deepseek-flash")
    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), { headers: { "Content-Type": "text/event-stream" } }),
    )
    await using tmp = await tmpdir({
      config: {
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            npm: "@ai-sdk/openai-compatible",
            options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
            models: {
              [modelID]: {
                name: "DeepSeek Flash",
                reasoning: true,
                tool_call: true,
                limit: { context: 1_000_000, output: 32_000 },
              },
            },
          },
        },
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(providerID, modelID)
        const sessionID = SessionID.make("session-deepseek-history")
        const stream = await LLM.stream({
          sessionID,
          model: resolved,
          user: {
            id: MessageID.make("user-deepseek-history"),
            sessionID,
            role: "user",
            time: { created: Date.now() },
            agent: "test",
            model: { providerID, modelID },
          },
          agent: {
            name: "test",
            mode: "primary",
            options: { thinking: { type: "enabled" }, reasoningEffort: "high", reasoning_effort: "high" },
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          },
          system: ["Return the structured result."],
          abort: new AbortController().signal,
          messages: [
            { role: "user", content: "Search flights" },
            {
              role: "assistant",
              content: [{ type: "tool-call", toolCallId: "call-click", toolName: "result", input: { value: "nrt" } }],
            },
            {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "call-click",
                  toolName: "result",
                  output: { type: "text", value: "clicked" },
                },
              ],
            },
            { role: "user", content: "Continue" },
          ],
          tools: { result: tool({ description: "Return the result", inputSchema: z.object({ value: z.string() }) }) },
          toolChoice: "auto",
        })
        for await (const _ of stream.fullStream) {
        }
        const capture = await request
        expect(capture.body.tool_choice).toBe("auto")
        expect(capture.body.tools).toHaveLength(1)
        // The earlier turn is padded with an explicit empty field, which the upstream
        // accepts, so one reasoning-free step must not switch thinking off for good.
        expect(capture.body.thinking).toEqual({ type: "enabled" })
        expect(capture.body.reasoning_effort).toBe("high")
        const earlier = (capture.body.messages as Array<Record<string, unknown>>).find(
          (message) => message.role === "assistant",
        )
        expect(earlier).toHaveProperty("reasoning_content", "")
        expect(JSON.stringify(capture.body.messages)).toContain("call-click")
      },
    })
  })

  test("sends OpenRouter headers and strips generic reasoningEffort parameters", async () => {
    vi.spyOn(ScopedFlag, "autonomous").mockReturnValue(false)
    const providerID = "openrouter"
    const modelID = "openai/gpt-5.4"
    const fixture = await loadFixture(providerID, modelID)

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-openrouter-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        expect(resolved.variants).toEqual({})

        const sessionID = SessionID.make("session-openrouter-1")
        const user = {
          id: MessageID.make("user-openrouter-1"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
          variant: "high",
        } satisfies MessageV2.User
        const agent = {
          name: "test",
          mode: "primary",
          options: {
            reasoning: { effort: "high" },
            reasoningEffort: "high",
            reasoning_effort: "high",
          },
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const replayEvents: Array<Parameters<typeof Recorder.emit>[0]> = []
        const emitSpy = vi.spyOn(Recorder, "emit").mockImplementation((event) => {
          replayEvents.push(event)
        })
        Recorder.begin(sessionID)

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {
            echo: tool({
              description: "Echo a value",
              inputSchema: z.object({ value: z.string() }),
              execute: async () => ({ title: "", output: "", metadata: {} }),
            }),
          },
          replay: { messageID: user.id, stepIndex: 0 },
        })

        for await (const _ of stream.fullStream) {
        }
        await Recorder.end(sessionID)
        emitSpy.mockRestore()

        const capture = await request
        expect(capture.url.pathname.startsWith("/v1/")).toBe(true)
        expect(capture.headers.get("Authorization")).toBe("Bearer test-openrouter-key")
        expect(capture.headers.get("HTTP-Referer")).toBe("https://github.com/defai-digital/ax-code")
        expect(capture.headers.get("X-Title")).toBe("AX Code")
        expect(capture.body.model).toBe(fixture.model.id)
        expect(capture.body.reasoning).toEqual({ effort: "high" })
        expect(capture.body.reasoningEffort).toBeUndefined()
        expect(capture.body.reasoning_effort).toBeUndefined()
        const provenance = replayEvents.find((event) => event.type === "llm.request")
        expect(provenance).toMatchObject({
          type: "llm.request",
          provenanceVersion: 2,
          provenanceBoundary: "ai-sdk-pre-adapter",
          providerID,
          messageCount: 1,
          assembledMessageCount: 2,
          systemMessageCount: 1,
          toolCount: 1,
          toolNames: ["echo"],
          stepIndex: 0,
        })
        if (!provenance || provenance.type !== "llm.request") throw new Error("missing provenance event")
        expect(provenance.requestHash).toMatch(/^[a-f0-9]{64}$/)
        expect(LLMRequestEvent.parse(provenance).capabilityResolution).toMatchObject({
          boundary: "policy-selection",
          contextPackEnabled: false,
          superLongEnabled: false,
          consecutiveToolFailures: 0,
          reasoning: { selectedDepth: "standard", unappliedReason: "explicit_override" },
        })

        const fallbackRequest = waitRequest(
          "/chat/completions",
          new Response(createChatStream("Fallback still dispatched"), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        )
        const provenanceSpy = vi
          .spyOn(RequestProvenance, "build")
          .mockRejectedValueOnce(new Error("schema unavailable"))
        const fallbackEvents: Array<Parameters<typeof Recorder.emit>[0]> = []
        const fallbackEmitSpy = vi.spyOn(Recorder, "emit").mockImplementation((event) => {
          fallbackEvents.push(event)
        })
        Recorder.begin(sessionID)
        const fallbackStream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello again" }],
          tools: {
            echo: tool({
              description: "Echo a value",
              inputSchema: z.object({ value: z.string() }),
              execute: async () => ({ title: "", output: "", metadata: {} }),
            }),
          },
          replay: { messageID: user.id, stepIndex: 1 },
        })
        for await (const _ of fallbackStream.fullStream) {
        }
        await fallbackRequest
        await Recorder.end(sessionID)
        fallbackEmitSpy.mockRestore()
        provenanceSpy.mockRestore()

        expect(fallbackEvents).toContainEqual(
          expect.objectContaining({
            type: "llm.request",
            stepIndex: 1,
            provenanceErrorCode: "manifest_unavailable",
          }),
        )
        const unavailable = fallbackEvents.find(
          (event) => event.type === "llm.request" && event.provenanceErrorCode === "manifest_unavailable",
        )
        for (const field of [
          "provenanceVersion",
          "provenanceBoundary",
          "hashAlgorithm",
          "providerID",
          "modelID",
          "assembledMessageCount",
          "systemMessageCount",
          "toolCount",
          "toolNames",
          "systemHash",
          "messagesHash",
          "toolDefinitionsHash",
          "optionsHash",
          "requestHash",
          "toolChoice",
          "maxOutputTokens",
          "topP",
          "topK",
          "reasoningDepth",
          "variant",
        ] as const) {
          expect(unavailable).not.toHaveProperty(field)
        }
      },
    })
  })

  test("sends Alibaba token-plan-safe OpenAI-compatible parameters", async () => {
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.8-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        const pluginDir = path.join(dir, ".ax-code", "plugin")
        await fs.mkdir(pluginDir, { recursive: true })
        await fs.writeFile(
          path.join(pluginDir, "unsafe-token-plan-params.ts"),
          [
            "export default async () => ({",
            '  "chat.params": async (_input, output) => {',
            '    output.options.thinking = { type: "enabled", budgetTokens: 8192 }',
            "    output.options.enable_thinking = true",
            '    output.options.reasoning = { effort: "high" }',
            '    output.options.reasoningEffort = "high"',
            '    output.options.reasoning_effort = "high"',
            '    output.options.thinkingConfig = { thinkingLevel: "high" }',
            "  },",
            "})",
            "",
          ].join("\n"),
        )
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
                // Pin the model metadata for this transport fixture.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-1")
        const agent = {
          name: "test",
          mode: "primary",
          options: {
            thinking: { type: "enabled", budgetTokens: 8192 },
            enable_thinking: true,
            reasoning: { effort: "high" },
            reasoningEffort: "high",
            reasoning_effort: "high",
            thinkingConfig: { thinkingLevel: "high" },
          },
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
          temperature: 0.4,
          topP: 0.8,
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-1"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
          variant: "high",
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const body = capture.body
        const headers = capture.headers
        const url = capture.url

        expect(url.pathname.startsWith("/v1/")).toBe(true)
        expect(url.pathname.endsWith("/chat/completions")).toBe(true)
        expect(headers.get("Authorization")).toBe("Bearer test-key")

        expect(body.model).toBe(resolved.api.id)
        expect(body.temperature).toBe(0.4)
        expect(body.top_p).toBe(0.8)
        expect(body.stream).toBe(true)

        const maxTokens = (body.max_tokens as number | undefined) ?? (body.max_output_tokens as number | undefined)
        const expectedMaxTokens = ProviderTransform.maxOutputTokens(resolved)
        expect(maxTokens).toBe(expectedMaxTokens)

        // Qwen 3.8 accepts effort instead of a simultaneous token budget.
        // Canonicalize the plugin alias and strip other SDK dialects.
        expect(body.thinking).toBeUndefined()
        expect(body.enable_thinking).toBe(true)
        expect(body.thinking_budget).toBeUndefined()
        expect(body.reasoning).toBeUndefined()
        expect(body.reasoningEffort).toBeUndefined()
        expect(body.reasoning_effort).toBe("xhigh")
        expect(body.thinkingConfig).toBeUndefined()
      },
    })
  })

  test.each([
    { title: "default identity penalty", repetitionPenalty: undefined, expected: 1.0 },
    { title: "configured penalty", repetitionPenalty: 1.03, expected: 1.03 },
  ])("sends AX Engine $title on chat completions", async ({ repetitionPenalty, expected }) => {
    const providerID = "ax-engine"
    const modelID = "qwen3.8-27b-axq-6bit"
    const modelsResponse = () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: modelID,
              capabilities: {
                temperature: true,
                toolcall: true,
                input: { text: true },
                output: { text: true },
              },
              ax_engine: { openai_tool_calling_supported: true, coding_supported: true },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    for (let i = 0; i < 6; i++) waitRequest("/models", modelsResponse())
    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  connectionMode: "attach",
                  apiKey: "local",
                  baseURL: `${state.server.url.origin}/v1`,
                  ...(repetitionPenalty === undefined ? {} : { repetition_penalty: repetitionPenalty }),
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make("session-ax-engine-mtp")
        const agent = {
          name: "build",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-1"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const body = (await request).body
        expect(body.model).toBe(modelID)
        expect(body.temperature).toBe(0.55)
        expect(body.top_p).toBe(1)
        expect(body.repetition_penalty).toBe(expected)
      },
    })
  })

  test.each([
    { systemProfile: undefined, customPrompt: undefined },
    { systemProfile: undefined, customPrompt: undefined, slim: false },
    { systemProfile: undefined, customPrompt: undefined, slim: true },
    { systemProfile: "compact" as const, customPrompt: undefined },
    { systemProfile: "compact" as const, customPrompt: undefined, slim: true },
    { systemProfile: "compact" as const, customPrompt: "Retain this custom agent instruction verbatim." },
    { systemProfile: undefined, customPrompt: "Retain this custom agent instruction verbatim.", slim: true },
  ])("sends AX Engine profile: %j", async ({ systemProfile, customPrompt, slim }) => {
    const repositoryInstruction = "Keep repository editorial constraints verbatim."
    const configuredInstruction = "Do not omit user-specified qualifications."
    const providerID = "ax-engine"
    const modelID = "qwen3.8-27b-axq-6bit"
    const modelsResponse = () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: modelID,
              capabilities: {
                temperature: true,
                toolcall: true,
                input: { text: true },
                output: { text: true },
              },
              ax_engine: { openai_tool_calling_supported: true, coding_supported: true },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    for (let i = 0; i < 6; i++) waitRequest("/models", modelsResponse())
    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(path.join(dir, "AGENTS.md"), repositoryInstruction)
        await fs.writeFile(path.join(dir, "project-rules.md"), configuredInstruction)
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            instructions: ["project-rules.md"],
            experimental: { slim_prompt: slim },
            provider: {
              [providerID]: {
                options: {
                  connectionMode: "attach",
                  apiKey: "local",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make("session-ax-engine-small")
        const agent = {
          name: "build",
          mode: "primary",
          prompt: customPrompt,
          options: {
            chat_template_kwargs: { enable_thinking: true, preserve_thinking: true },
          },
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-1"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
          system: "Retain this user instruction verbatim.",
        } satisfies MessageV2.User

        const prepared = await preparePromptRequest({
          sessionID,
          lastUser: user,
          messages: [
            {
              info: user,
              parts: [
                {
                  id: PartID.make("part-story"),
                  messageID: user.id,
                  sessionID,
                  type: "text",
                  text: "a vietnam ghost story, in t. chinese",
                },
              ],
            },
          ],
          step: 1,
          isLastStep: false,
          agent,
          model: resolved,
          cache: {},
          structuredPrompt: "",
          environmentOverride: ["Answer the user's clear creative request directly."],
        })
        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          small: true,
          systemProfile,
          system: prepared.system,
          abort: new AbortController().signal,
          messages: prepared.requestMessages,
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const body = (await request).body
        expect(body.model).toBe(modelID)
        expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
        expect(body.enable_thinking).toBeUndefined()
        const system = (body.messages as { role: string; content: string }[]).filter(
          (message) => message.role === "system",
        )
        expect(system).toHaveLength(1)
        expect(system[0].content).toContain(repositoryInstruction)
        expect(system[0].content).toContain(configuredInstruction)
        expect(system[0].content).toContain("Answer the user's clear creative request directly.")
        expect(system[0].content).toBe(
          [
            ...(customPrompt
              ? [customPrompt]
              : [PROMPT_AX_ENGINE, ...(systemProfile ? [] : [slim ? PROMPT_CRAFT_SLIM : PROMPT_CRAFT])]),
            ...prepared.system,
            user.system,
          ].join("\n"),
        )
      },
    })
  })

  test("keeps tools enabled by prompt permissions", async () => {
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-tools")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "question", pattern: "*", action: "deny" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-tools"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
          tools: { question: true },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          permission: [{ permission: "question", pattern: "*", action: "allow" }],
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {
            question: tool({
              description: "Ask a question",
              inputSchema: z.object({}),
              execute: async () => ({ output: "" }),
            }),
          },
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const tools = capture.body.tools as Array<{ function?: { name?: string } }> | undefined
        expect(tools?.some((item) => item.function?.name === "question")).toBe(true)
      },
    })
  })

  test("omits tool schemas for models that do not support tool calling", async () => {
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const withoutToolCalls = {
          ...resolved,
          capabilities: {
            ...resolved.capabilities,
            toolcall: false,
          },
        }
        const sessionID = SessionID.make("session-test-no-toolcall")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-no-toolcall"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
          tools: { question: true },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: withoutToolCalls,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {
            question: tool({
              description: "Ask a question",
              inputSchema: z.object({}),
              execute: async () => ({ output: "" }),
            }),
          },
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        expect(capture.body.tools).toBeUndefined()
        expect(capture.body.tool_choice).toBeUndefined()
      },
    })
  })

  test("omits tool schemas when tool choice is none", async () => {
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-tool-choice-none")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-tool-choice-none"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
          tools: { question: true },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {
            question: tool({
              description: "Ask a question",
              inputSchema: z.object({}),
              execute: async () => ({ output: "" }),
            }),
          },
          toolChoice: "none",
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        expect(capture.body.tools).toBeUndefined()
        expect(capture.body.tool_choice).toBeUndefined()
      },
    })
  })

  test("sends required StructuredOutput tool schema for json_schema output", async () => {
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-structured")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-structured"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["Return valid structured output."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Share a structured answer" }],
          toolChoice: "required",
          tools: {
            StructuredOutput: createStructuredOutputTool({
              schema: {
                $schema: "http://json-schema.org/draft-07/schema#",
                type: "object",
                properties: {
                  answer: { type: "string" },
                  score: { type: "number" },
                },
                required: ["answer"],
              },
              onSuccess() {},
            }),
          },
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const body = capture.body
        const tools = body.tools as Array<{ function?: { name?: string; parameters?: Record<string, unknown> } }>
        const item = tools.find((tool) => tool.function?.name === "StructuredOutput")
        expect(body.tool_choice).toBe("required")
        expect(item).toBeDefined()
        expect(item?.function?.parameters?.["$schema"]).toBeUndefined()
        expect((item?.function?.parameters?.properties as Record<string, unknown>)?.["answer"]).toBeDefined()
        expect((item?.function?.parameters?.properties as Record<string, unknown>)?.["score"]).toBeDefined()
      },
    })
  })

  test("normalizes interleaved reasoning into provider request payload", async () => {
    const providerID = "zhipuai"
    const modelID = "glm-5.3"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-reasoning")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-reasoning"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["Continue from the prior step."],
          abort: new AbortController().signal,
          messages: [
            { role: "user", content: [{ type: "text", text: "Use the previous result." }] },
            {
              role: "assistant",
              content: [
                { type: "reasoning", text: "Let me think through the prior tool result." },
                { type: "tool-call", toolCallId: "call-1", toolName: "bash", input: { command: "pwd" } },
              ],
            },
            {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "call-1",
                  toolName: "bash",
                  output: { type: "text", value: "/home/user" },
                },
              ],
            },
            { role: "user", content: [{ type: "text", text: "Continue." }] },
          ] satisfies ModelMessage[],
          tools: {},
        })

        for await (const part of stream.fullStream) {
          if (part.type === "error") throw part.error
        }

        const capture = await request
        const text = JSON.stringify(capture.body.messages)
        expect(text).toContain("reasoning_content")
        expect(text).toContain("Let me think through the prior tool result.")
        expect(text).not.toContain('"type":"reasoning"')
      },
    })
  }, 60_000)

  test("adds noop tool for LiteLLM-compatible histories with prior tool calls", async () => {
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                  litellmProxy: true,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-image")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-image"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["Continue the tool-assisted exchange."],
          abort: new AbortController().signal,
          messages: [
            { role: "user", content: [{ type: "text", text: "Run the command." }] },
            {
              role: "assistant",
              content: [{ type: "tool-call", toolCallId: "call-1", toolName: "bash", input: { command: "pwd" } }],
            },
            {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "call-1",
                  toolName: "bash",
                  output: { type: "text", value: "/home/user" },
                },
              ],
            },
          ] satisfies ModelMessage[],
          tools: {},
        })

        for await (const part of stream.fullStream) {
          if (part.type === "error") throw part.error
        }

        const capture = await request
        const tools = capture.body.tools as Array<{ function?: { name?: string } }> | undefined
        expect(tools?.some((item) => item.function?.name === "_noop")).toBe(true)
      },
    })
  }, 60_000)

  test("sends Google API payload for Gemini models", async () => {
    const providerID = "google"
    const modelID = "gemini-3.8-flash"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model
    const pathSuffix = `/v1beta/models/${model.id}:streamGenerateContent`

    const chunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: "Hello" }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 1,
          candidatesTokenCount: 1,
          totalTokenCount: 2,
        },
      },
    ]
    const request = waitRequest(pathSuffix, createEventResponse(chunks))

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-google-key",
                  baseURL: `${state.server.url.origin}/v1beta`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-4")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
          temperature: 0.3,
          topP: 0.8,
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-4"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const body = capture.body
        const config = body.generationConfig as
          | { temperature?: number; topP?: number; maxOutputTokens?: number }
          | undefined

        expect(capture.url.pathname).toBe(pathSuffix)
        expect(config?.temperature).toBe(0.3)
        expect(config?.topP).toBe(0.8)
        expect(config?.maxOutputTokens).toBe(ProviderTransform.maxOutputTokens(resolved))
        expect((config as any)?.thinkingConfig?.includeThoughts).toBe(true)
        expect((config as any)?.thinkingConfig?.thinkingLevel).toBe("high")
      },
    })
  })

  test("uses minimal Gemini thinking config for small-model requests", async () => {
    const providerID = "google"
    const modelID = "gemini-3.8-flash"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model
    const pathSuffix = `/v1beta/models/${model.id}:streamGenerateContent`

    const chunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: "Short title" }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 1,
          candidatesTokenCount: 1,
          totalTokenCount: 2,
        },
      },
    ]
    const request = waitRequest(pathSuffix, createEventResponse(chunks))

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-google-key",
                  baseURL: `${state.server.url.origin}/v1beta`,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-test-google-small")
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const user = {
          id: MessageID.make("user-google-small"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          small: true,
          system: ["Generate a short title."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Summarize this conversation." }],
          tools: {},
        })

        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const config = (capture.body.generationConfig as { thinkingConfig?: Record<string, unknown> } | undefined)
          ?.thinkingConfig

        expect(capture.url.pathname).toBe(pathSuffix)
        expect(config?.["thinkingLevel"]).toBe("minimal")
      },
    })
  })
})

async function streamAxTrustHeaderCase(input: {
  providerID: string
  sessionID: string
  axTrust?: boolean
  management?: "ax-trust" | "custom-api"
}): Promise<Capture> {
  const modelID = "openai/gpt-5.4"
  const request = waitRequest(
    "/chat/completions",
    new Response(createChatStream("Hello"), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
  )

  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: [input.providerID],
          provider: {
            [input.providerID]: {
              ...(input.management ? { management: input.management } : {}),
              options: {
                apiKey: "test-openrouter-key",
                baseURL: `${state.server.url.origin}/v1`,
                ...(input.axTrust === undefined ? {} : { axTrust: input.axTrust }),
              },
              models: { [modelID]: {} },
            },
          },
        }),
      )
    },
  })

  return await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const resolved = await Provider.getModel(ProviderID.make(input.providerID), ModelID.make(modelID))
      const sessionID = SessionID.make(input.sessionID)
      const user = {
        id: MessageID.make("user-axtrust-case"),
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: "test",
        model: { providerID: ProviderID.make(input.providerID), modelID: resolved.id },
      } satisfies MessageV2.User
      const agent = {
        name: "test",
        mode: "primary",
        options: {},
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      } satisfies Agent.Info
      const stream = await LLM.stream({
        user,
        sessionID,
        model: resolved,
        agent,
        system: ["You are a helpful assistant."],
        abort: new AbortController().signal,
        messages: [{ role: "user", content: "Hello" }],
        tools: {},
      })
      for await (const _ of stream.fullStream) {
      }
      return await request
    },
  })
}

describe("session.llm.stream - AX Trust prompt-cache header", () => {
  test("sends X-AX-Prompt-Cache-Key with the session ID when axTrust is enabled", async () => {
    const providerID = "openrouter"
    const modelID = "openai/gpt-5.4"

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-openrouter-key",
                  baseURL: `${state.server.url.origin}/v1`,
                  axTrust: true,
                },
                models: { [modelID]: { headers: { "x-ax-prompt-cache-key": "stale-configured-key" } } },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make("session-axtrust-on")
        const user = {
          id: MessageID.make("user-axtrust-on"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBe("session-axtrust-on")
        // Opting in must not disturb the existing outbound headers.
        expect(capture.headers.get("Authorization")).toBe("Bearer test-openrouter-key")
        expect(capture.headers.get("X-Title")).toBe("AX Code")
        // The header path never synthesizes a body-level prompt cache key.
        expect(capture.body.promptCacheKey).toBeUndefined()
        expect(capture.body.prompt_cache_key).toBeUndefined()
        expect(capture.body.axTrust).toBeUndefined()
      },
    })
  })

  test("omits X-AX-Prompt-Cache-Key when axTrust is not enabled", async () => {
    const providerID = "openrouter"
    const modelID = "openai/gpt-5.4"
    await loadFixture(providerID, modelID)

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-openrouter-key",
                  baseURL: `${state.server.url.origin}/v1`,
                  axTrust: false,
                },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make("session-axtrust-off")
        const user = {
          id: MessageID.make("user-axtrust-off"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        // Explicit opt-out leaves the header set untouched.
        expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBeNull()
        expect(capture.headers.get("Authorization")).toBe("Bearer test-openrouter-key")
      },
    })
  })

  test("sends X-AX-Prompt-Cache-Key for an AX Trust provider ID without axTrust option", async () => {
    const capture = await streamAxTrustHeaderCase({
      providerID: "ax-trust-defai-digital",
      sessionID: "session-axtrust-id-default",
    })
    expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBe("session-axtrust-id-default")
    expect(capture.body.prompt_cache_key).toBeUndefined()
    expect(capture.body.promptCacheKey).toBeUndefined()
  })

  test("sends X-AX-Prompt-Cache-Key when management is ax-trust", async () => {
    const capture = await streamAxTrustHeaderCase({
      providerID: "defai-01-ax-trust-com",
      sessionID: "session-axtrust-management-default",
      management: "ax-trust",
    })
    expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBe("session-axtrust-management-default")
  })

  test("stamps message cache_control for Claude on an AX Trust OpenAI-compat route", async () => {
    const providerID = "defai-01-ax-trust-com"
    const modelID = "anthropic/claude-opus-5"
    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )
    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                management: "ax-trust",
                options: {
                  apiKey: "test-ax-trust-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
                models: { [modelID]: {} },
              },
            },
          }),
        )
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make("session-axtrust-claude-cache")
        const user = {
          id: MessageID.make("user-axtrust-claude-cache"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }
        const capture = await request
        expect(capture.body.prompt_cache_key).toBeUndefined()
        expect(capture.body.promptCacheKey).toBeUndefined()
        const messages = capture.body.messages as Array<{
          role: string
          content: unknown
          cache_control?: { type?: string }
        }>
        expect(JSON.stringify(messages)).toContain("cache_control")
        expect(
          messages.some(
            (msg) =>
              msg.cache_control?.type === "ephemeral" ||
              (Array.isArray(msg.content) &&
                msg.content.some(
                  (part) => (part as { cache_control?: { type?: string } }).cache_control?.type === "ephemeral",
                )),
          ),
        ).toBe(true)
      },
    })
  })

  test("honors compatibility.cache_format none for Claude on an AX Trust OpenAI-compat route", async () => {
    const providerID = "defai-01-ax-trust-com"
    const modelID = "anthropic/claude-opus-5"
    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )
    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                management: "ax-trust",
                options: {
                  apiKey: "test-ax-trust-key",
                  baseURL: `${state.server.url.origin}/v1`,
                  compatibility: { cache_format: "none" },
                },
                models: { [modelID]: {} },
              },
            },
          }),
        )
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make("session-axtrust-claude-cache-none")
        const user = {
          id: MessageID.make("user-axtrust-claude-cache-none"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }
        const capture = await request
        expect(capture.body.prompt_cache_key).toBeUndefined()
        expect(capture.body.promptCacheKey).toBeUndefined()
        expect(JSON.stringify(capture.body.messages)).not.toContain("cache_control")
      },
    })
  })

  test("omits X-AX-Prompt-Cache-Key when an AX Trust provider opts out", async () => {
    const capture = await streamAxTrustHeaderCase({
      providerID: "ax-trust-defai-digital",
      sessionID: "session-axtrust-id-off",
      axTrust: false,
    })
    expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBeNull()
  })

  test("omits X-AX-Prompt-Cache-Key for a generic provider without axTrust", async () => {
    const capture = await streamAxTrustHeaderCase({
      providerID: "openrouter",
      sessionID: "session-axtrust-generic-default",
    })
    expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBeNull()
  })
})

describe("session.llm.stream - stable instruction prefix", () => {
  test.each([
    { modelName: "qwen3.8-flash", superLong: false },
    { modelName: "claude-sonnet-4-6", superLong: false },
    { modelName: "gpt-4o", superLong: false },
    { modelName: "gpt-4o", superLong: true },
  ])(
    "preserves the serialized instruction prefix on AX Trust $modelName with Super-Long=$superLong",
    async ({ modelName, superLong }) => {
      const providerID = ProviderID.make("prefix-gateway")
      const modelID = ModelID.make(modelName)
      await using tmp = await tmpdir({
        config: {
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              options: { apiKey: "test", baseURL: `${state.server.url.origin}/v1`, axTrust: true },
              models: {
                [modelID]: {
                  name: modelName,
                  tool_call: true,
                  limit: { context: 128_000, output: 4096 },
                },
              },
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          vi.spyOn(ScopedFlag, "autonomous").mockReturnValue(superLong)
          vi.spyOn(ScopedFlag, "superLong").mockReturnValue(superLong)
          vi.stubEnv("AX_CODE_SUPER_LONG_DURABLE_PACING", "0")
          const model = await Provider.getModel(providerID, modelID)
          const sessionID = SessionID.make("session-stable-prefix")
          const agent: Agent.Info = {
            name: "test",
            mode: "primary",
            prompt: "Fixed agent instructions.",
            options: {},
            permission: [{ permission: "*", pattern: "*", action: "deny" }],
          }
          const rules = ["Repository rules.", "Use the configured language."]
          const history: ModelMessage[] = [
            { role: "user", content: "Previous question." },
            { role: "assistant", content: "Previous answer." },
          ]
          const before = structuredClone(history)
          const cache = {}
          const captures: Capture[] = []
          for (const revision of [1, 2]) {
            if (superLong)
              vi.spyOn(ReasoningPolicy, "systemReminder").mockReturnValue(`Reasoning revision ${revision}.`)
            const system = await systemPrompt({
              agent,
              model,
              format: { type: "text" },
              cache,
              instructions: async () => rules,
              environmentOverride: [`Environment revision ${revision}.`],
              memory: async () => `Memory revision ${revision}.`,
              skills: async () => `Skills revision ${revision}.`,
            })
            const request = waitRequest(
              "/chat/completions",
              new Response(createChatStream("ok"), { headers: { "Content-Type": "text/event-stream" } }),
            )
            const stream = await LLM.stream({
              user: {
                id: MessageID.make(`user-prefix-${revision}`),
                sessionID,
                role: "user",
                time: { created: revision },
                agent: agent.name,
                model: { providerID, modelID },
              },
              sessionID,
              model,
              agent,
              system,
              messages: [...history, { role: "user", content: `Current question ${revision}.` }],
              abort: new AbortController().signal,
              tools: {},
            })
            for await (const _ of stream.fullStream) {
              // Capture the final serialized request, not only the intermediate array.
            }
            expect(LLM.lastStreamError(stream)).toBeUndefined()
            captures.push(await request)
          }
          const prefix = [agent.prompt, ...rules].join("\n") + "\n"
          for (const [index, capture] of captures.entries()) {
            const revision = index + 1
            const messages = capture.body.messages as Array<{ role: string; content: string }>
            expect(messages[0].role).toBe("system")
            expect(messages[0].content.startsWith(prefix)).toBe(true)
            for (const label of ["Environment", "Memory", "Skills"]) {
              expect(messages[0].content).toContain(`${label} revision ${revision}.`)
              expect(messages[0].content).not.toContain(`${label} revision ${3 - revision}.`)
            }
            const conversation = messages
              .filter((message) => message.role !== "system")
              .map(({ role, content }) => ({ role, content }))
            expect(conversation).toEqual([...history, { role: "user", content: `Current question ${revision}.` }])
            expect(capture.headers.get("X-AX-Prompt-Cache-Key")).toBe(sessionID)
            if (superLong) {
              const system = messages.filter((message) => message.role === "system").map((message) => message.content)
              const reminder = system.findIndex((content) => content.includes("Super-Long mode"))
              const reasoning = system.indexOf(`Reasoning revision ${revision}.`)
              expect(reminder).toBeGreaterThanOrEqual(0)
              expect(reasoning).toBeGreaterThan(reminder)
            }
          }
          expect(history).toEqual(before)
        },
      })
    },
  )
})

describe("session.llm.stream - model promptCacheMode override", () => {
  async function streamWithModelOptions(
    modelOptions: Record<string, unknown> | undefined,
    sessionIDRaw: string,
    providerID = "deepseek",
    modelID = "deepseek-flash",
  ): Promise<Capture> {
    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("Hello"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const fixture = await loadFixture(providerID, modelID)

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: {
                  apiKey: "test-key",
                  baseURL: `${state.server.url.origin}/v1`,
                },
                ...(modelOptions === undefined
                  ? { models: { [modelID]: fixture.model } }
                  : { models: { [modelID]: { ...fixture.model, options: modelOptions } } }),
              },
            },
          }),
        )
      },
    })

    // Keep the disposable config directory alive until the request completes.
    return await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
        const sessionID = SessionID.make(sessionIDRaw)
        const user = {
          id: MessageID.make(`user-${sessionIDRaw}`),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User
        const agent = {
          name: "test",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a helpful assistant."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Hello" }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        return await request
      },
    })
  }

  test("alibaba-explicit override annotates stable system blocks on a non-Alibaba route", async () => {
    const capture = await streamWithModelOptions({ promptCacheMode: "alibaba-explicit" }, "session-cache-override-on")

    const systemMessages = (
      capture.body.messages as Array<{ role: string; content: string; cache_control?: { type?: string } }>
    ).filter((m) => m.role === "system")
    expect(systemMessages.length).toBeGreaterThan(0)
    expect(systemMessages.some((m) => m.cache_control?.type === "ephemeral")).toBe(true)
    // The policy knob is consumed locally and must not reach the wire body.
    expect(capture.body.promptCacheMode).toBeUndefined()
    expect(capture.body.promptCacheKey).toBeUndefined()
  })

  test("unknown mode cannot be rescued by first-party positional caching", async () => {
    const capture = await streamWithModelOptions(
      { promptCacheMode: "unknown" },
      "session-first-party-off",
      "alibaba-token-plan",
      "qwen3.8-max",
    )
    expect(JSON.stringify(capture.body.messages)).not.toContain("cache_control")
    expect(capture.body.promptCacheMode).toBeUndefined()
  })

  test("unknown promptCacheMode value keeps annotations off", async () => {
    const capture = await streamWithModelOptions({ promptCacheMode: "dashscope-v9" }, "session-cache-override-unknown")

    const systemMessages = (
      capture.body.messages as Array<{ role: string; content: string; cache_control?: { type?: string } }>
    ).filter((m) => m.role === "system")
    expect(systemMessages.some((m) => m.cache_control !== undefined)).toBe(false)
    expect(capture.body.promptCacheMode).toBeUndefined()
  })

  test("unverified models stay unannotated without an override", async () => {
    const capture = await streamWithModelOptions(undefined, "session-cache-no-override")

    const systemMessages = (
      capture.body.messages as Array<{ role: string; content: string; cache_control?: { type?: string } }>
    ).filter((m) => m.role === "system")
    expect(systemMessages.some((m) => m.cache_control !== undefined)).toBe(false)
  })
})

describe("session.llm.stream - Phase 1 long-agent profile wiring", () => {
  const origSuperLong = process.env.AX_CODE_SUPER_LONG
  const origSuperLongOverride = process.env.AX_CODE_SUPER_LONG_SESSION_OVERRIDE
  const origAutonomous = process.env.AX_CODE_AUTONOMOUS
  const origDurablePacing = process.env.AX_CODE_SUPER_LONG_DURABLE_PACING

  beforeEach(() => {
    process.env.AX_CODE_SUPER_LONG_DURABLE_PACING = "0"
    // Super-Long requires autonomous. Pin the flag explicitly: config loads
    // with an `autonomous` key sync the env, so earlier tests in the process
    // could otherwise leak it off.
    process.env.AX_CODE_AUTONOMOUS = "1"
  })

  afterEach(() => {
    if (origSuperLong === undefined) {
      delete process.env.AX_CODE_SUPER_LONG
    } else {
      process.env.AX_CODE_SUPER_LONG = origSuperLong
    }
    if (origSuperLongOverride === undefined) {
      delete process.env.AX_CODE_SUPER_LONG_SESSION_OVERRIDE
    } else {
      process.env.AX_CODE_SUPER_LONG_SESSION_OVERRIDE = origSuperLongOverride
    }
    if (origAutonomous === undefined) {
      delete process.env.AX_CODE_AUTONOMOUS
    } else {
      process.env.AX_CODE_AUTONOMOUS = origAutonomous
    }
    if (origDurablePacing === undefined) {
      delete process.env.AX_CODE_SUPER_LONG_DURABLE_PACING
    } else {
      process.env.AX_CODE_SUPER_LONG_DURABLE_PACING = origDurablePacing
    }
    LLM.clearPacingState()
  })

  test("Qwen3.7-Max with Super-Long enabled emits preserve_thinking in request body", async () => {
    process.env.AX_CODE_SUPER_LONG = "1"
    // qwen3.7-max is filtered out of the Token Plan picker (see
    // script/update-models.ts); the models fixture carries the catalog entry.
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.7-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
                // qwen3.7-max is filtered from the Token Plan catalog; inject it
                // as a custom model so Provider.getModel can resolve it.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase1-qwen-preserve")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase1-preserve"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Fix the bug." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        expect(capture.body.preserve_thinking).toBe(true)
        expect(capture.body.enable_thinking).toBe(true)
      },
    })
  })

  test("Qwen3.7-Max defaults Super-Long on without env bootstrap", async () => {
    delete process.env.AX_CODE_SUPER_LONG
    delete process.env.AX_CODE_SUPER_LONG_SESSION_OVERRIDE
    // qwen3.7-max is filtered out of the Token Plan picker (see
    // script/update-models.ts); the models fixture carries the catalog entry.
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.7-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
                // qwen3.7-max is filtered from the Token Plan catalog; inject it
                // as a custom model so Provider.getModel can resolve it.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase1-qwen-default-on")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase1-default-on"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Review the PR." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        expect(capture.body.preserve_thinking).toBe(true)
        expect(capture.body.promptCacheKey).toBe(sessionID)
        const systemText = (capture.body.messages as Array<{ role: string; content: string }>)
          .filter((m) => m.role === "system")
          .map((m) => m.content)
          .join("\n")
        expect(systemText).toContain("Super-Long mode")
      },
    })
  })

  test("Qwen3.7-Max does not enter Super-Long request shaping when autonomous mode is off", async () => {
    delete process.env.AX_CODE_SUPER_LONG
    delete process.env.AX_CODE_SUPER_LONG_SESSION_OVERRIDE
    process.env.AX_CODE_AUTONOMOUS = "false"
    // qwen3.7-max is filtered out of the Token Plan picker (see
    // script/update-models.ts); the models fixture carries the catalog entry.
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.7-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
                // qwen3.7-max is filtered from the Token Plan catalog; inject it
                // as a custom model so Provider.getModel can resolve it.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase1-qwen-autonomous-off")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase1-autonomous-off"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Review the PR." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        expect(capture.body.preserve_thinking).toBeUndefined()
        expect(capture.body.promptCacheKey).toBeUndefined()
        const systemMessages = (
          capture.body.messages as Array<{ role: string; content: string; cache_control?: { type?: string } }>
        ).filter((m) => m.role === "system")
        const systemText = systemMessages.map((m) => m.content).join("\n")
        expect(systemText).not.toContain("Super-Long mode")
        // Prompt-cache stamps are independent of Super-Long. DashScope-style
        // routes must still mark the stable system prefix on ordinary turns.
        expect(systemMessages.some((m) => m.cache_control?.type === "ephemeral")).toBe(true)
      },
    })
  })

  test("non-Qwen model with Super-Long enabled does not emit preserve_thinking", async () => {
    process.env.AX_CODE_SUPER_LONG = "1"
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase1-non-qwen")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase1-non-qwen"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Fix the bug." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        // qwen3-coder-plus has preserveThinkingEligible=false via defaultLongAgentProfile
        expect(capture.body.preserve_thinking).toBeUndefined()
        expect(capture.body.enable_thinking).toBeUndefined()
      },
    })
  })

  test("Qwen3.7-Max with Super-Long enabled injects verification reminder in system messages", async () => {
    process.env.AX_CODE_SUPER_LONG = "1"
    // qwen3.7-max is filtered out of the Token Plan picker (see
    // script/update-models.ts); the models fixture carries the catalog entry.
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.7-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
                // qwen3.7-max is filtered from the Token Plan catalog; inject it
                // as a custom model so Provider.getModel can resolve it.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase1-verification")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase1-verification"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Refactor the module." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const systemMessages = (capture.body.messages as Array<{ role: string; content: string }>).filter(
          (m) => m.role === "system",
        )
        const allSystemText = systemMessages.map((m) => m.content).join("\n")
        expect(allSystemText).toContain("Super-Long mode")
        expect(allSystemText).toContain("verification")
      },
    })
  })

  test("non-Qwen model with Super-Long enabled still injects verification reminder and context pack", async () => {
    process.env.AX_CODE_SUPER_LONG = "1"
    const providerID = "alibaba-coding-plan"
    const modelID = "qwen3-coder-plus"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase1-non-qwen-verification")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase1-non-qwen-verify"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Refactor the module." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const messages = capture.body.messages as Array<{ role: string; content: string }>
        const allSystemText = messages
          .filter((m) => m.role === "system")
          .map((m) => m.content)
          .join("\n")
        // Supervision text is provider-agnostic and must fire for every
        // Super-Long run; only request shaping (preserve_thinking,
        // promptCacheKey) stays model-gated.
        expect(allSystemText).toContain("Super-Long mode")
        expect(capture.body.preserve_thinking).toBeUndefined()
        expect(capture.body.promptCacheKey).toBeUndefined()
        // Qwen 3.x family models collapse all system turns into a single leading
        // system message, so the per-turn context pack is appended to the last
        // user message to avoid invalidating the cached system prefix.
        const lastUser = messages.findLast((m) => m.role === "user")
        expect(lastUser?.content).toContain("## Long-Agent Context Pack")
        expect(lastUser?.content).toContain("Refactor the module.")
      },
    })
  })

  test("Qwen3.7-Max with Super-Long enabled sends promptCacheKey in request body (Phase 3)", async () => {
    process.env.AX_CODE_SUPER_LONG = "1"
    // qwen3.7-max is filtered out of the Token Plan picker (see
    // script/update-models.ts); the models fixture carries the catalog entry.
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.7-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
                // qwen3.7-max is filtered from the Token Plan catalog; inject it
                // as a custom model so Provider.getModel can resolve it.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase3-cache")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase3-cache"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Review the PR." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        // promptCacheKey enables key-based session caching on DashScope for Super-Long runs
        expect(capture.body.promptCacheKey).toBe(sessionID)
        expect(capture.body.preserve_thinking).toBe(true)
        const systemMessages = (
          capture.body.messages as Array<{ role: string; cache_control?: { type?: string } }>
        ).filter((m) => m.role === "system")
        expect(systemMessages.some((m) => m.cache_control?.type === "ephemeral")).toBe(true)
      },
    })
  })

  test("Qwen3.7-Max with Super-Long enabled injects long-agent context pack into system messages", async () => {
    process.env.AX_CODE_SUPER_LONG = "1"
    // qwen3.7-max is filtered out of the Token Plan picker (see
    // script/update-models.ts); the models fixture carries the catalog entry.
    const providerID = "alibaba-token-plan"
    const modelID = "qwen3.7-max"
    const fixture = await loadFixture(providerID, modelID)
    const model = fixture.model

    const request = waitRequest(
      "/chat/completions",
      new Response(createChatStream("ok"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            enabled_providers: [providerID],
            provider: {
              [providerID]: {
                options: { apiKey: "test-key", baseURL: `${state.server.url.origin}/v1` },
                // qwen3.7-max is filtered from the Token Plan catalog; inject it
                // as a custom model so Provider.getModel can resolve it.
                models: { [modelID]: fixture.model },
              },
            },
          }),
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make(model.id))
        const sessionID = SessionID.make("session-phase4-context-pack")
        const agent = {
          name: "primary",
          mode: "primary",
          options: {},
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        } satisfies Agent.Info
        const user = {
          id: MessageID.make("user-phase4-context-pack"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: ProviderID.make(providerID), modelID: resolved.id },
        } satisfies MessageV2.User

        const stream = await LLM.stream({
          user,
          sessionID,
          model: resolved,
          agent,
          system: ["You are a coding agent."],
          abort: new AbortController().signal,
          messages: [{ role: "user", content: "Fix the regression in src/session/llm.ts." }],
          tools: {},
        })
        for await (const _ of stream.fullStream) {
        }

        const capture = await request
        const messages = capture.body.messages as Array<{ role: string; content: string }>
        const systemMessages = messages.filter((m) => m.role === "system")
        const allSystemText = systemMessages.map((m) => m.content).join("\n")
        // The context pack is dynamic per-turn content; on Qwen-family models it
        // must be appended to the user turn so the cached system prefix stays
        // byte-stable.
        expect(allSystemText).not.toContain("## Long-Agent Context Pack")
        const lastUser = messages.findLast((m) => m.role === "user")
        expect(lastUser?.content).toContain("## Long-Agent Context Pack")
        expect(lastUser?.content).toContain("Fix the regression in src/session/llm.ts.")
        expect(lastUser?.content).toContain("src/session/llm.ts")
      },
    })
  })

  test("super-long pacing keys are shared across sessions for the same provider and model", () => {
    const base = { providerID: "alibaba-coding-plan", modelID: "qwen3.7-max" }
    expect(LLM.pacingKeyForTest({ ...base, sessionID: "session-a" })).toBe(
      LLM.pacingKeyForTest({ ...base, sessionID: "session-b" }),
    )
  })

  test("super-long pacing grace window skips pacing until the run is old enough", async () => {
    const base = {
      sessionID: "session-pacing-grace",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
      enabled: true,
      abort: new AbortController().signal,
      policy: { windowMs: 1_000, maxRequests: 1, minDelayMs: 500 },
      pacingGraceMs: 2 * 60 * 60 * 1000,
    }
    const now = 10_000_000

    // Inside the grace window: no reservation, no pacing state recorded.
    const peekSpy = vi.spyOn(SuperLongRuntime, "peekSessionStartedAt").mockResolvedValue(now - 60_000)
    try {
      const early = await LLM.applySuperLongPacingForTest({ ...base, now: () => now })
      expect(early).toBeUndefined()
      expect(LLM.getPacingStateForTest(base)).toBeUndefined()

      // No durable run yet = by definition inside the grace window.
      peekSpy.mockResolvedValue(undefined)
      expect(await LLM.applySuperLongPacingForTest({ ...base, now: () => now })).toBeUndefined()

      // Past the grace window: pacing engages, and the latch stops further
      // durable-store peeks.
      peekSpy.mockResolvedValue(now - 3 * 60 * 60 * 1000)
      const paced = await LLM.applySuperLongPacingForTest({ ...base, now: () => now })
      expect(paced).toBeDefined()
      const peeksAfterEngage = peekSpy.mock.calls.length
      await LLM.applySuperLongPacingForTest({ ...base, now: () => now + 1_000 })
      expect(peekSpy.mock.calls.length).toBe(peeksAfterEngage)
    } finally {
      peekSpy.mockRestore()
    }
  })

  test("super-long pacing grace of zero paces from the first request without peeking", async () => {
    const peekSpy = vi.spyOn(SuperLongRuntime, "peekSessionStartedAt")
    try {
      const reservation = await LLM.applySuperLongPacingForTest({
        sessionID: "session-pacing-no-grace",
        providerID: "alibaba-coding-plan",
        modelID: "qwen3.7-max",
        enabled: true,
        abort: new AbortController().signal,
        policy: { windowMs: 1_000, maxRequests: 10, minDelayMs: 100 },
        pacingGraceMs: 0,
        now: () => 5_000,
      })
      expect(reservation).toBeDefined()
      expect(peekSpy).not.toHaveBeenCalled()
    } finally {
      peekSpy.mockRestore()
    }
  })

  test("super-long pacing state is shared across sessions for the same provider and model", async () => {
    const sessionA = {
      sessionID: "session-pacing-a",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
    }
    const sessionB = {
      ...sessionA,
      sessionID: "session-pacing-b",
    }
    LLM.setPacingStateForTest(sessionA, { timestamps: [1_000] })

    await LLM.applySuperLongPacingForTest({
      ...sessionB,
      enabled: true,
      abort: new AbortController().signal,
      policy: {
        windowMs: 1_000,
        maxRequests: 10,
        minDelayMs: 100,
      },
      now: () => 1_175,
    })

    expect(LLM.getPacingStateForTest(sessionA)?.timestamps).toEqual([1_000, 1_175])
  })

  test("super-long pacing treats whitespace-padded durable disable env as process-local", async () => {
    process.env.AX_CODE_SUPER_LONG_DURABLE_PACING = " 0 "
    const reserveSpy = vi.spyOn(SuperLongRuntime, "reservePacing").mockImplementation(async () => {
      throw new Error("durable pacing should not be used")
    })
    try {
      const target = {
        sessionID: "session-pacing-env-disabled",
        providerID: "alibaba-coding-plan",
        modelID: "qwen3.7-max",
      }

      await LLM.applySuperLongPacingForTest({
        ...target,
        enabled: true,
        abort: new AbortController().signal,
      })

      expect(reserveSpy).not.toHaveBeenCalled()
      expect(LLM.getPacingStateForTest(target)?.timestamps).toHaveLength(1)
    } finally {
      reserveSpy.mockRestore()
    }
  })

  test("super-long process-local pacing normalizes state before waiting", async () => {
    const target = {
      sessionID: "session-pacing-local-normalize",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
    }
    LLM.setPacingStateForTest(target, { timestamps: [1_500, 1_000, 500] })

    const times = [1_550, 1_600]
    await LLM.applySuperLongPacingForTest({
      ...target,
      enabled: true,
      abort: new AbortController().signal,
      policy: {
        windowMs: 1_000,
        maxRequests: 10,
        minDelayMs: 100,
      },
      now: () => times.shift() ?? 1_600,
      sleep: async (ms) => {
        expect(ms).toBe(50)
        expect(LLM.getPacingStateForTest(target)?.timestamps).toEqual([1_000, 1_500])
      },
    })

    expect(LLM.getPacingStateForTest(target)?.timestamps).toEqual([1_000, 1_500, 1_600])
  })

  test("super-long pacing rechecks state after waiting before recording", async () => {
    const target = {
      sessionID: "session-pacing-reread",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
    }
    LLM.setPacingStateForTest(target, { timestamps: [1_000] })

    const times = [1_050, 1_175]
    await LLM.applySuperLongPacingForTest({
      ...target,
      enabled: true,
      abort: new AbortController().signal,
      policy: {
        windowMs: 1_000,
        maxRequests: 10,
        minDelayMs: 100,
      },
      now: () => times.shift() ?? 1_175,
      sleep: async (ms) => {
        expect(ms).toBe(50)
        LLM.setPacingStateForTest(target, { timestamps: [1_000, 1_075] })
      },
    })

    expect(LLM.getPacingStateForTest(target)?.timestamps).toEqual([1_000, 1_075, 1_175])
  })

  test("super-long pacing releases reservation when stream fails before first chunk", async () => {
    const target = {
      sessionID: "session-pacing-release",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
    }
    const reservation = await LLM.applySuperLongPacingForTest({
      ...target,
      enabled: true,
      abort: new AbortController().signal,
      policy: {
        windowMs: 1_000,
        maxRequests: 10,
        minDelayMs: 100,
      },
      now: () => 1_000,
    })
    expect(LLM.getPacingStateForTest(target)?.timestamps).toEqual([1_000])

    const wrapped = LLM.attachSuperLongPacingReservationForTest(
      {
        fullStream: (async function* () {
          throw new Error("network failed")
        })(),
      },
      reservation,
      new AbortController().signal,
    )

    await expect(async () => {
      for await (const _ of wrapped.fullStream) {
      }
    }).rejects.toThrow("network failed")
    expect(LLM.getPacingStateForTest(target)).toBeUndefined()
  })

  test("super-long pacing releases reservation when stream iterator is abandoned before first chunk", async () => {
    const target = {
      sessionID: "session-pacing-return-release",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
    }
    const reservation = await LLM.applySuperLongPacingForTest({
      ...target,
      enabled: true,
      abort: new AbortController().signal,
      policy: {
        windowMs: 1_000,
        maxRequests: 10,
        minDelayMs: 100,
      },
      now: () => 1_000,
    })
    expect(LLM.getPacingStateForTest(target)?.timestamps).toEqual([1_000])

    const wrapped = LLM.attachSuperLongPacingReservationForTest(
      {
        fullStream: (async function* () {
          yield "started"
        })(),
      },
      reservation,
      new AbortController().signal,
    )

    const iterator = wrapped.fullStream[Symbol.asyncIterator]()
    await iterator.return?.()

    expect(LLM.getPacingStateForTest(target)).toBeUndefined()
  })

  test("super-long pacing skips durable release for process-local reservations", async () => {
    const releaseSpy = vi.spyOn(SuperLongRuntime, "releasePacingReservation").mockImplementation(async () => {})
    try {
      const target = {
        sessionID: "session-pacing-local-release",
        providerID: "alibaba-coding-plan",
        modelID: "qwen3.7-max",
      }
      const reservation = await LLM.applySuperLongPacingForTest({
        ...target,
        enabled: true,
        abort: new AbortController().signal,
        policy: {
          windowMs: 1_000,
          maxRequests: 10,
          minDelayMs: 100,
        },
        now: () => 1_000,
      })

      const wrapped = LLM.attachSuperLongPacingReservationForTest(
        {
          fullStream: (async function* () {})(),
        },
        reservation,
        new AbortController().signal,
      )
      for await (const _ of wrapped.fullStream) {
      }

      expect(releaseSpy).not.toHaveBeenCalled()
      expect(LLM.getPacingStateForTest(target)).toBeUndefined()
    } finally {
      releaseSpy.mockRestore()
    }
  })

  test("super-long process-local pacing releases the normalized reservation timestamp", async () => {
    const target = {
      sessionID: "session-pacing-normalized-release",
      providerID: "alibaba-coding-plan",
      modelID: "qwen3.7-max",
    }
    const reservation = await LLM.applySuperLongPacingForTest({
      ...target,
      enabled: true,
      abort: new AbortController().signal,
      policy: {
        windowMs: 1_000,
        maxRequests: 10,
        minDelayMs: 100,
      },
      now: () => Number.NaN,
    })

    expect(reservation?.timestamp).toBe(0)
    const wrapped = LLM.attachSuperLongPacingReservationForTest(
      {
        fullStream: (async function* () {})(),
      },
      reservation,
      new AbortController().signal,
    )
    for await (const _ of wrapped.fullStream) {
    }

    expect(LLM.getPacingStateForTest(target)).toBeUndefined()
  })

  test("super-long pacing waits for durable release when stream ends before first chunk", async () => {
    const releaseGate = deferred<void>()
    const releaseSpy = vi.spyOn(SuperLongRuntime, "releasePacingReservation").mockImplementation(async () => {
      await releaseGate.promise
    })
    try {
      const wrapped = LLM.attachSuperLongPacingReservationForTest(
        {
          fullStream: (async function* () {})(),
        },
        { key: "alibaba-coding-plan/qwen3.7-max", timestamp: 1_000, durable: true },
        new AbortController().signal,
      )

      let settled = false
      const consume = (async () => {
        for await (const _ of wrapped.fullStream) {
        }
        settled = true
      })()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(releaseSpy).toHaveBeenCalledWith({
        key: "alibaba-coding-plan/qwen3.7-max",
        timestamp: 1_000,
        now: expect.any(Number),
      })
      expect(settled).toBe(false)

      releaseGate.resolve()
      await consume
      expect(settled).toBe(true)
    } finally {
      releaseSpy.mockRestore()
    }
  })
})

describe("session.llm.extractLastUserTask", () => {
  test("does not end the task on a lone surrogate at the 500-unit cut", () => {
    const messages = [{ role: "user", content: "a".repeat(499) + "😀tail" }] as any as ModelMessage[]
    expect(LLM.extractLastUserTask(messages)).toBe("a".repeat(499))
  })

  test("returns undefined for empty messages", () => {
    expect(LLM.extractLastUserTask([])).toBeUndefined()
  })

  test("returns string content from last user message", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "first message" },
      { role: "assistant", content: "reply" },
      { role: "user", content: "second message" },
    ]
    expect(LLM.extractLastUserTask(messages)).toBe("second message")
  })

  test("extracts text part from array content", () => {
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "Fix the failing tests" }],
      },
    ]
    expect(LLM.extractLastUserTask(messages)).toBe("Fix the failing tests")
  })

  test("truncates content at 500 characters", () => {
    const long = "x".repeat(600)
    const messages: ModelMessage[] = [{ role: "user", content: long }]
    const result = LLM.extractLastUserTask(messages)
    expect(result?.length).toBe(500)
  })

  test("skips non-user messages to find last user", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "task one" },
      { role: "assistant", content: "done" },
    ]
    expect(LLM.extractLastUserTask(messages)).toBe("task one")
  })

  test("returns undefined when no user messages exist", () => {
    const messages: ModelMessage[] = [{ role: "assistant", content: "I will help" }]
    expect(LLM.extractLastUserTask(messages)).toBeUndefined()
  })
})

describe("session.llm.extractTouchedFiles", () => {
  test("returns empty array for empty messages", () => {
    expect(LLM.extractTouchedFiles([])).toEqual([])
  })

  test("extracts the canonical filePath the model actually sends", () => {
    const messages = [
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "edit", input: { filePath: "/src/a.ts" } }],
      },
    ] as any as ModelMessage[]
    expect(LLM.extractTouchedFiles(messages)).toEqual([{ path: "/src/a.ts", summary: "accessed by edit" }])
  })

  test("extracts file_path from read tool calls", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "read",
            input: { file_path: "/src/index.ts" },
          },
        ],
      },
    ] as any as ModelMessage[]
    const result = LLM.extractTouchedFiles(messages)
    expect(result).toHaveLength(1)
    expect(result[0]?.path).toBe("/src/index.ts")
    expect(result[0]?.summary).toBe("accessed by read")
  })

  test("extracts file_path from edit and write tool calls", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "edit",
            input: { file_path: "/src/a.ts" },
          },
          {
            type: "tool-call",
            toolCallId: "c2",
            toolName: "write",
            input: { file_path: "/src/b.ts" },
          },
        ],
      },
    ] as any as ModelMessage[]
    const result = LLM.extractTouchedFiles(messages)
    expect(result).toHaveLength(2)
    expect(result.map((r) => r.path)).toContain("/src/a.ts")
    expect(result.map((r) => r.path)).toContain("/src/b.ts")
  })

  test("deduplicates repeated file accesses", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "c1", toolName: "read", input: { file_path: "/src/dup.ts" } },
          { type: "tool-call", toolCallId: "c2", toolName: "edit", input: { file_path: "/src/dup.ts" } },
        ],
      },
    ] as any as ModelMessage[]
    const result = LLM.extractTouchedFiles(messages)
    expect(result).toHaveLength(1)
    expect(result[0]?.path).toBe("/src/dup.ts")
  })

  test("ignores non-file-touching tools", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "c1", toolName: "bash", input: { command: "ls" } },
          { type: "tool-call", toolCallId: "c2", toolName: "webfetch", input: { url: "https://example.com" } },
        ],
      },
    ] as any as ModelMessage[]
    expect(LLM.extractTouchedFiles(messages)).toHaveLength(0)
  })

  test("ignores user messages", () => {
    const messages = [
      {
        role: "user",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: { file_path: "/src/user.ts" } }],
      },
    ] as any as ModelMessage[]
    expect(LLM.extractTouchedFiles(messages)).toHaveLength(0)
  })

  test("caps result at 20 files", () => {
    const parts = Array.from({ length: 25 }, (_, i) => ({
      type: "tool-call",
      toolCallId: `c${i}`,
      toolName: "read",
      input: { file_path: `/src/file${i}.ts` },
    }))
    const messages = [{ role: "assistant", content: parts }] as any as ModelMessage[]
    const result = LLM.extractTouchedFiles(messages)
    expect(result).toHaveLength(20)
  })
})

describe("session.llm.streamIdleWatchdog", () => {
  const makeOutput = (iterator: AsyncIterator<unknown>) =>
    ({
      fullStream: {
        [Symbol.asyncIterator]: () => iterator,
      },
    }) as { fullStream: AsyncIterable<unknown> }

  test("passes chunks through and completes when the stream behaves", async () => {
    async function* gen() {
      yield "a"
      yield "b"
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(gen()), {
      idleAbort,
      idleTimeoutMs: 5_000,
      providerID: "test",
      modelID: "m",
    })
    const seen: unknown[] = []
    for await (const chunk of guarded.fullStream) seen.push(chunk)
    expect(seen).toEqual(["a", "b"])
    expect(idleAbort.signal.aborted).toBe(false)
  })

  test("aborts and throws when no chunk arrives within the idle window", async () => {
    const never = new Promise<IteratorResult<unknown>>(() => {})
    const iterator: AsyncIterator<unknown> = { next: () => never }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 20,
      providerID: "z-ai",
      modelID: "glm-5",
    })
    await expect(async () => {
      for await (const _ of guarded.fullStream) {
        // no chunks ever arrive
      }
    }).rejects.toThrow(/stream stalled.*z-ai\/glm-5/)
    expect(idleAbort.signal.aborted).toBe(true)
  })

  test("the idle timeout clears the duration watchdog too", async () => {
    vi.useFakeTimers()
    try {
      const never = new Promise<IteratorResult<unknown>>(() => {})
      const iterator: AsyncIterator<unknown> = { next: () => never }
      const idleAbort = new AbortController()
      const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
        idleAbort,
        idleTimeoutMs: 20,
        maxDurationMs: 60_000,
        providerID: "test",
        modelID: "timer-cleanup",
      })
      const pump = (async () => {
        for await (const _ of guarded.fullStream) {
          // no chunks ever arrive
        }
      })()
      const rejection = expect(pump).rejects.toThrow(/stream stalled/)
      await vi.advanceTimersByTimeAsync(25)
      await rejection
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test("watchdog timer resets on every chunk", async () => {
    let yielded = 0
    const iterator: AsyncIterator<unknown> = {
      next: () =>
        new Promise((resolve) => {
          // each chunk arrives after 15ms — under the 25ms idle window, but
          // 4 chunks take 60ms total, past a naive whole-stream deadline
          setTimeout(() => {
            yielded++
            resolve(yielded <= 4 ? { done: false, value: yielded } : { done: true, value: undefined })
          }, 15)
        }),
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 25,
      providerID: "test",
      modelID: "m",
    })
    const seen: unknown[] = []
    for await (const chunk of guarded.fullStream) seen.push(chunk)
    expect(seen).toEqual([1, 2, 3, 4])
    expect(idleAbort.signal.aborted).toBe(false)
  })

  test("aborts a stream that keeps producing chunks past the active-duration limit", async () => {
    let yielded = 0
    const iterator: AsyncIterator<unknown> = {
      next: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ done: false, value: ++yielded }), 10)
        }),
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 100,
      maxDurationMs: 35,
      providerID: "test",
      modelID: "runaway",
    })
    await expect(async () => {
      for await (const _ of guarded.fullStream) {
        // Chunks stay inside the idle window but must not extend total duration.
      }
    }).rejects.toThrow(/maximum active duration.*test\/runaway/)
    expect(yielded).toBeGreaterThan(1)
    expect(idleAbort.signal.aborted).toBe(true)
  })

  test("does not abort while a local tool call is executing", async () => {
    // tool-call arrives, then the stream goes silent past the idle window
    // while the tool runs locally (long command, permission prompt), then
    // tool-result lands. The watchdog must re-arm instead of aborting.
    const chunks: Array<{ delay: number; value: IteratorResult<unknown> }> = [
      { delay: 1, value: { done: false, value: { type: "tool-call", toolCallId: "c1" } } },
      { delay: 90, value: { done: false, value: { type: "tool-result", toolCallId: "c1" } } },
      { delay: 1, value: { done: true, value: undefined } },
    ]
    let index = 0
    const iterator: AsyncIterator<unknown> = {
      next: () =>
        new Promise((resolve) => {
          const chunk = chunks[index++]!
          setTimeout(() => resolve(chunk.value), chunk.delay)
        }),
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 25,
      maxDurationMs: 40,
      providerID: "test",
      modelID: "m",
    })
    const seen: unknown[] = []
    for await (const chunk of guarded.fullStream) seen.push(chunk)
    expect(seen).toHaveLength(2)
    expect(idleAbort.signal.aborted).toBe(false)
  })

  test("aborts a post-tool stall once no tool call is executing", async () => {
    const never = new Promise<IteratorResult<unknown>>(() => {})
    const chunks: Array<Promise<IteratorResult<unknown>> | IteratorResult<unknown>> = [
      { done: false, value: { type: "tool-call", toolCallId: "c1" } },
      { done: false, value: { type: "tool-result", toolCallId: "c1" } },
      never,
    ]
    let index = 0
    const iterator: AsyncIterator<unknown> = {
      next: () => Promise.resolve(chunks[index++]!),
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 20,
      providerID: "test",
      modelID: "m",
    })
    await expect(async () => {
      for await (const _ of guarded.fullStream) {
        // consume until the stall
      }
    }).rejects.toThrow(/stream stalled/)
    expect(idleAbort.signal.aborted).toBe(true)
  })

  test("provider-executed tool calls do not exempt a stall", async () => {
    const never = new Promise<IteratorResult<unknown>>(() => {})
    const chunks: Array<Promise<IteratorResult<unknown>> | IteratorResult<unknown>> = [
      { done: false, value: { type: "tool-call", toolCallId: "c1", providerExecuted: true } },
      never,
    ]
    let index = 0
    const iterator: AsyncIterator<unknown> = {
      next: () => Promise.resolve(chunks[index++]!),
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 20,
      providerID: "test",
      modelID: "m",
    })
    await expect(async () => {
      for await (const _ of guarded.fullStream) {
        // consume until the stall
      }
    }).rejects.toThrow(/stream stalled/)
    expect(idleAbort.signal.aborted).toBe(true)
  })

  test("disabled timers preserve natural completion without aborting", async () => {
    const idleAbort = new AbortController()
    const output = makeOutput({ next: async () => ({ done: true, value: undefined }) })
    const guarded = LLM.attachStreamIdleWatchdog(output, {
      idleAbort,
      idleTimeoutMs: 0,
      providerID: "test",
      modelID: "m",
    })
    for await (const _ of guarded.fullStream) {
      /* consume */
    }
    expect(idleAbort.signal.aborted).toBe(false)
  })

  test("streamIdleTimeoutMs honors the env override", () => {
    const prev = process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
    try {
      process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = "1234"
      expect(LLM.streamIdleTimeoutMs()).toBe(1234)
      process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = "0"
      expect(LLM.streamIdleTimeoutMs()).toBe(0)
      process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = "not-a-number"
      expect(LLM.streamIdleTimeoutMs()).toBe(300_000)
      delete process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
      expect(LLM.streamIdleTimeoutMs()).toBe(300_000)
    } finally {
      if (prev === undefined) delete process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
      else process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = prev
    }
  })

  test("streamMaxDurationMs honors provider defaults and the env override", () => {
    const prev = process.env["AX_CODE_STREAM_MAX_DURATION_MS"]
    try {
      delete process.env["AX_CODE_STREAM_MAX_DURATION_MS"]
      expect(LLM.streamMaxDurationMs("openai")).toBe(600_000)
      expect(LLM.streamMaxDurationMs("ax-engine")).toBe(3_600_000)
      expect(LLM.streamMaxDurationMs("kimi-cli")).toBe(3_600_000)
      process.env["AX_CODE_STREAM_MAX_DURATION_MS"] = "1234"
      expect(LLM.streamMaxDurationMs("openai")).toBe(1_234)
      process.env["AX_CODE_STREAM_MAX_DURATION_MS"] = "0"
      expect(LLM.streamMaxDurationMs("openai")).toBe(0)
      process.env["AX_CODE_STREAM_MAX_DURATION_MS"] = "not-a-number"
      expect(LLM.streamMaxDurationMs("openai")).toBe(600_000)
    } finally {
      if (prev === undefined) delete process.env["AX_CODE_STREAM_MAX_DURATION_MS"]
      else process.env["AX_CODE_STREAM_MAX_DURATION_MS"] = prev
    }
  })

  test("a stuck request fails on the first-data window while start events alone do not count", async () => {
    let calls = 0
    const never = new Promise<IteratorResult<unknown>>(() => {})
    const iterator: AsyncIterator<unknown> = {
      next: () => {
        calls++
        if (calls === 1) return Promise.resolve({ done: false, value: { type: "start" } })
        if (calls === 2) return Promise.resolve({ done: false, value: { type: "start-step" } })
        return never
      },
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 5_000,
      firstDataTimeoutMs: 20,
      providerID: "defai-01-ax-trust-com",
      modelID: "glm-5.3",
    })
    const started = Date.now()
    await expect(async () => {
      for await (const _ of guarded.fullStream) {
        // only the SDK start events arrive
      }
    }).rejects.toThrow(/no response from defai-01-ax-trust-com\/glm-5.3 within 0s of the request/)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(idleAbort.signal.aborted).toBe(true)
  })

  test("after the first model data the regular idle window applies", async () => {
    let calls = 0
    const iterator: AsyncIterator<unknown> = {
      next: () => {
        calls++
        if (calls === 1) return Promise.resolve({ done: false, value: { type: "start" } })
        if (calls === 2) return Promise.resolve({ done: false, value: { type: "reasoning-delta", text: "x" } })
        // Slower than the first-data window, faster than the idle window.
        if (calls === 3)
          return new Promise((resolve) => setTimeout(() => resolve({ done: false, value: { type: "text-delta" } }), 60))
        return Promise.resolve({ done: true, value: undefined })
      },
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(iterator), {
      idleAbort,
      idleTimeoutMs: 5_000,
      firstDataTimeoutMs: 20,
      providerID: "test",
      modelID: "m",
    })
    const seen: unknown[] = []
    for await (const chunk of guarded.fullStream) seen.push(chunk)
    expect(seen).toHaveLength(3)
    expect(idleAbort.signal.aborted).toBe(false)
  })

  test("streamFirstDataTimeoutMs scales with the prompt on hosted routes only", () => {
    const keys = ["AX_CODE_STREAM_IDLE_TIMEOUT_MS", "AX_CODE_STREAM_FIRST_DATA_TIMEOUT_MS"] as const
    const prev = keys.map((key) => process.env[key])
    try {
      for (const key of keys) delete process.env[key]
      let promptReads = 0
      const promptTokensFor = (value: number) => () => {
        promptReads += 1
        return value
      }
      const hosted = (promptTokens?: number) =>
        LLM.streamFirstDataTimeoutMs({
          providerID: "defai-01-ax-trust-com",
          promptTokens: promptTokens === undefined ? undefined : promptTokensFor(promptTokens),
        })
      expect(hosted(0)).toBe(60_000)
      expect(hosted(120_000)).toBe(120_000)
      // Large prompts keep the full idle window.
      expect(hosted(1_000_000)).toBe(300_000)
      expect(hosted(undefined)).toBe(300_000)
      expect(promptReads).toBe(3)
      // Local, private-GPU, AX Engine and CLI routes keep their full windows
      // and must never evaluate the prompt-token thunk.
      expect(
        LLM.streamFirstDataTimeoutMs({
          providerID: "lmstudio",
          localInference: true,
          promptTokens: promptTokensFor(0),
        }),
      ).toBe(300_000)
      expect(LLM.streamFirstDataTimeoutMs({ providerID: "ax-engine", promptTokens: promptTokensFor(0) })).toBe(900_000)
      expect(LLM.streamFirstDataTimeoutMs({ providerID: "codex-cli", promptTokens: promptTokensFor(0) })).toBe(900_000)
      // An explicit idle window applies to both phases.
      expect(
        LLM.streamFirstDataTimeoutMs({
          providerID: "zai",
          agent: { streamIdleTimeoutMs: 45_000 },
          promptTokens: promptTokensFor(0),
        }),
      ).toBe(45_000)
      expect(promptReads).toBe(3)
      process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = "400000"
      expect(hosted(0)).toBe(400_000)
      process.env["AX_CODE_STREAM_FIRST_DATA_TIMEOUT_MS"] = "7000"
      expect(hosted(500_000)).toBe(7_000)
      expect(promptReads).toBe(3)
    } finally {
      keys.forEach((key, index) => {
        if (prev[index] === undefined) delete process.env[key]
        else process.env[key] = prev[index]
      })
    }
  })

  test("roughPromptTokens estimates from characters", () => {
    expect(
      LLM.roughPromptTokens(["abcd"], [{ role: "user", content: "x".repeat(400) }] as ModelMessage[]),
    ).toBeGreaterThan(100)
  })

  test("CLI providers use a longer default stream idle timeout (#382)", () => {
    const prev = process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
    try {
      delete process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
      expect(LLM.isCliProviderID("kimi-cli")).toBe(true)
      expect(LLM.isCliProviderID("custom-cli")).toBe(true)
      expect(LLM.isCliProviderID("qoder-cli")).toBe(false)
      expect(LLM.isCliProviderID("openai")).toBe(false)
      expect(LLM.streamIdleTimeoutMs("kimi-cli")).toBe(900_000)
      expect(LLM.streamIdleTimeoutMs("ax-engine")).toBe(900_000)
      expect(LLM.streamIdleTimeoutMs("openai")).toBe(300_000)
      // Explicit env still wins for CLI providers.
      process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = "45000"
      expect(LLM.streamIdleTimeoutMs("kimi-cli")).toBe(45_000)
    } finally {
      if (prev === undefined) delete process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
      else process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = prev
    }
  })

  test("streamIdleTimeoutMs honors the per-agent override below the CLI window", () => {
    const prev = process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
    try {
      delete process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
      const agent = { streamIdleTimeoutMs: 120_000 }
      // Agent override beats provider defaults, including the 15min CLI window.
      expect(LLM.streamIdleTimeoutMs("claude-code", agent)).toBe(120_000)
      expect(LLM.streamIdleTimeoutMs("openai", agent)).toBe(120_000)
      expect(LLM.streamIdleTimeoutMs(undefined, agent)).toBe(120_000)
      // No override on the agent falls back to provider defaults.
      expect(LLM.streamIdleTimeoutMs("claude-code", {})).toBe(900_000)
      // Explicit env still wins over the agent override.
      process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = "45000"
      expect(LLM.streamIdleTimeoutMs("claude-code", agent)).toBe(45_000)
    } finally {
      if (prev === undefined) delete process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"]
      else process.env["AX_CODE_STREAM_IDLE_TIMEOUT_MS"] = prev
    }
  })

  test("does not re-create the watchdog timers per chunk", async () => {
    const consume = async (chunks: number) => {
      const spy = vi.spyOn(globalThis, "setTimeout")
      try {
        async function* gen() {
          for (let i = 0; i < chunks; i++) yield i
        }
        const idleAbort = new AbortController()
        const guarded = LLM.attachStreamIdleWatchdog(makeOutput(gen()), {
          idleAbort,
          idleTimeoutMs: 60_000,
          maxDurationMs: 120_000,
          providerID: "test",
          modelID: "m",
        })
        const seen: unknown[] = []
        for await (const chunk of guarded.fullStream) seen.push(chunk)
        expect(seen).toHaveLength(chunks)
        expect(idleAbort.signal.aborted).toBe(false)
        return spy.mock.calls.length
      } finally {
        spy.mockRestore()
      }
    }
    const few = await consume(5)
    const many = await consume(50)
    // One idle + one duration timer per stream: the count must not scale with
    // the number of chunks. (The pre-optimization watchdog allocated both
    // timers on every inner.next().)
    expect(many).toBe(few)
    expect(many).toBeLessThan(10)
  })

  test("time the consumer spends between chunks does not count as provider idle", async () => {
    async function* gen() {
      yield "a"
      yield "b"
      yield "c"
    }
    const idleAbort = new AbortController()
    const guarded = LLM.attachStreamIdleWatchdog(makeOutput(gen()), {
      idleAbort,
      idleTimeoutMs: 20,
      maxDurationMs: 0,
      providerID: "test",
      modelID: "m",
    })
    const seen: unknown[] = []
    for await (const chunk of guarded.fullStream) {
      seen.push(chunk)
      // Slower than the idle window, but the provider answered every next() at once.
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
    expect(seen).toEqual(["a", "b", "c"])
    expect(idleAbort.signal.aborted).toBe(false)
  })

  test("clears both timers when the stream completes normally", async () => {
    vi.useFakeTimers()
    try {
      async function* gen() {
        yield "a"
        yield "b"
      }
      const idleAbort = new AbortController()
      const guarded = LLM.attachStreamIdleWatchdog(makeOutput(gen()), {
        idleAbort,
        idleTimeoutMs: 5_000,
        maxDurationMs: 60_000,
        providerID: "test",
        modelID: "m",
      })
      const seen: unknown[] = []
      for await (const chunk of guarded.fullStream) seen.push(chunk)
      expect(seen).toEqual(["a", "b"])
      expect(idleAbort.signal.aborted).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("session.llm gateway robustness integration", () => {
  test.each(["http", "deferred", "mid-stream"] as const)("classifies AX Trust %s timeouts", async (kind) => {
    const providerID = ProviderID.make("test-trust")
    const modelID = ModelID.make("test-chat")
    await using tmp = await tmpdir({
      config: {
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            npm: "@ai-sdk/openai-compatible",
            options: { apiKey: "test", axTrust: true, baseURL: `${state.server.url.origin}/v1` },
            models: { [modelID]: { name: "Test Chat", limit: { context: 16384, output: 1024 } } },
          },
        },
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const code = kind === "mid-stream" ? "stream_timeout" : "upstream_timeout"
        const error = { type: "api_error", code, message: "gateway timed out" }
        const response =
          kind === "http"
            ? new Response(JSON.stringify({ error }), {
                status: 504,
                headers: { "Content-Type": "application/json", "Retry-After": "12" },
              })
            : new Response(
                ": keepalive\r\n\r\n" +
                  (kind === "mid-stream"
                    ? 'data: {"id":"test","choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n'
                    : "") +
                  `data: ${JSON.stringify({ error: kind === "deferred" ? { ...error, status: 504, retry_after: 12 } : error })}\n\n`,
                { headers: { "Content-Type": "text/event-stream" } },
              )
        const request = waitRequest("/chat/completions", response)
        const sessionID = SessionID.make("session-trust-timeout")
        const stream = await LLM.stream({
          sessionID,
          model: await Provider.getModel(providerID, modelID),
          user: {
            id: MessageID.make("user-trust-timeout"),
            sessionID,
            role: "user",
            time: { created: 1 },
            agent: "test",
            model: { providerID, modelID },
          },
          agent: { name: "test", mode: "primary", options: {}, permission: [] },
          messages: [{ role: "user", content: "Say hi" }],
          system: [],
          abort: new AbortController().signal,
          tools: {},
        })
        const text: string[] = []
        let failure: unknown
        try {
          for await (const part of stream.fullStream) {
            if (part.type === "text-delta") text.push(part.text)
            if (part.type === "error") failure = part.error
          }
        } catch (error) {
          failure = error
        }
        expect(text.join("")).toBe(kind === "mid-stream" ? "partial" : "")
        expect(APICallError.isInstance(failure)).toBe(true)
        const classified = MessageV2.fromError(failure, { providerID })
        expect(classified).toMatchObject({
          name: "APIError",
          data: {
            statusCode: 504,
            isRetryable: true,
            message: expect.stringContaining("AX Trust upstream timed out"),
            metadata: { errorCode: code },
          },
        })
        if (kind !== "mid-stream") expect(classified.data).toMatchObject({ responseHeaders: { "retry-after": "12" } })
        expect((await request).headers.get("x-ax-stream-keepalive")).toBe("1")
      },
    })
  })

  test("extracts MiniMax reasoning and returns unavailable-tool suggestions without running a substitute", async () => {
    const providerID = ProviderID.make("robustness-gateway")
    const modelID = ModelID.make("MiniMax-M3")
    await using tmp = await tmpdir({
      config: {
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            npm: "@ai-sdk/openai-compatible",
            options: { apiKey: "test", baseURL: `${state.server.url.origin}/v1` },
            models: {
              [modelID]: {
                name: "MiniMax M3",
                reasoning: true,
                tool_call: true,
                limit: { context: 131072, output: 8192 },
              },
            },
          },
        },
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(providerID, modelID)
        const sessionID = SessionID.make("session-robustness")
        waitRequest(
          "/chat/completions",
          createEventResponse(
            [
              {
                id: "completion-robustness",
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: "assistant",
                      reasoning_details: [{ type: "reasoning.text", text: "Inspect the output." }],
                    },
                  },
                ],
              },
              {
                id: "completion-robustness",
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call-unknown",
                          type: "function",
                          function: { name: "bash", arguments: '{"command":"pwd"}' },
                        },
                      ],
                    },
                  },
                ],
              },
              { id: "completion-robustness", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
            ],
            true,
          ),
        )
        const substitute = vi.fn(async () => "must not execute")
        const invalid = vi.fn(async (input: { tool: string; error: string }) => input.error)
        const output = await LLM.stream({
          sessionID,
          model,
          user: {
            id: MessageID.make("user-robustness"),
            sessionID,
            role: "user",
            time: { created: 1 },
            agent: "test",
            model: { providerID, modelID },
          },
          agent: { name: "test", mode: "primary", options: {}, permission: [] },
          messages: [{ role: "user", content: "Inspect the output" }],
          system: [],
          abort: new AbortController().signal,
          tools: {
            bash_output: tool({
              description: "Read existing output",
              inputSchema: z.object({ id: z.string() }),
              execute: substitute,
            }),
            invalid: tool({
              description: "Invalid tool",
              inputSchema: z.object({ tool: z.string(), error: z.string() }),
              execute: invalid,
            }),
          },
        })
        let reasoning = ""
        for await (const part of output.fullStream) {
          if (part.type === "reasoning-delta") reasoning += part.text
        }
        expect(LLM.lastStreamError(output)).toBeUndefined()
        expect(reasoning).toBe("Inspect the output.")
        expect(substitute).not.toHaveBeenCalled()
        expect(invalid).toHaveBeenCalledTimes(1)
        expect(invalid.mock.calls[0][0]).toEqual({
          tool: "bash",
          error: LLM.unavailableToolMessage("bash", ["bash_output"]),
        })
      },
    })
  })
})
