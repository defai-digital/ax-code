import { guardLocalSynthesisTools } from "../../src/session/prompt/local-synthesis"
import { Config } from "../../src/config/config"
import { afterEach, describe, expect, test, vi, type MockInstance } from "vitest"
import z from "zod"
import { Agent } from "../../src/agent/agent"
import { ProviderTransform } from "../../src/provider/transform"
import { Instance } from "../../src/project/instance"
import {
  resolveTools,
  runToolLifecycle,
  shouldBypassAgentCheck,
  toolSurfaceKey,
  transformMcpInputSchema,
} from "../../src/session/prompt/prompt-tools"
import { collectMcpToolContent, collectMcpToolResult } from "../../src/session/prompt/prompt-mcp-content"
import { tmpdir } from "../fixture/fixture"
import { Plugin } from "../../src/plugin"
import { LifecycleHooks } from "../../src/hooks/lifecycle"
import { ToolRegistry } from "../../src/tool/registry"
import { MCP } from "../../src/mcp"
import { BatchTool } from "../../src/tool/batch"
import { Isolation } from "../../src/isolation"
import { Permission } from "../../src/permission"
import { Session } from "../../src/session"
import { WebMcpProfile } from "../../src/mcp/webmcp-profile"

describe("session.prompt-tools", () => {
  let schemaSpy: MockInstance | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    schemaSpy = undefined
    await Instance.disposeAll()
  })

  test("bypasses agent checks only when the turn explicitly includes an agent part", () => {
    expect(shouldBypassAgentCheck(undefined)).toBe(false)
    expect(shouldBypassAgentCheck([{ type: "text", text: "hello" } as any])).toBe(false)
    expect(
      shouldBypassAgentCheck([{ type: "text", text: "hello" } as any, { type: "agent", name: "build" } as any]),
    ).toBe(true)
  })

  test("collects MCP tool text with binary placeholders instead of raw model-facing blobs", () => {
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const result = collectMcpToolContent([
      { type: "text", text: "visible text" },
      {
        type: "image",
        mimeType: "image/png",
        data: Buffer.concat([pngMagic, Buffer.from("fake-png-bytes")]).toString("base64"),
      },
      {
        type: "resource",
        resource: {
          uri: "secret://large",
          mimeType: "application/octet-stream",
          blob: Buffer.from("fake-resource-bytes").toString("base64"),
        },
      },
    ])

    expect(result.textParts).toEqual([
      "visible text",
      "[Image content: image/png]",
      "[Binary MCP resource: secret://large (application/octet-stream)]",
    ])
    expect(result.attachments).toHaveLength(2)
    expect(result.attachments[1]).toMatchObject({
      filename: "secret://large",
      mime: "application/octet-stream",
    })
  })

  test("image content block produces a valid data URL FilePart for TUI screenshot rendering", () => {
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const b64 = Buffer.concat([pngMagic, Buffer.from("fake-png-bytes")]).toString("base64")
    const result = collectMcpToolContent([{ type: "image", mimeType: "image/png", data: b64 }])

    expect(result.textParts).toEqual(["[Image content: image/png]"])
    expect(result.attachments).toHaveLength(1)

    const attachment = result.attachments[0]!
    expect(attachment.type).toBe("file")
    expect(attachment.mime).toBe("image/png")
    expect(attachment.url).toBe(`data:image/png;base64,${b64}`)
    // Images have no filename — they render inline via the data URL
    expect(attachment.filename).toBeUndefined()
  })

  test("uses structuredContent only when MCP content is empty", () => {
    const both = collectMcpToolResult({
      content: [{ type: "text", text: "visible" }],
      structuredContent: { ignored: true },
    })
    expect(both.textParts).toEqual(["visible"])

    const structuredOnly = collectMcpToolResult({
      content: [],
      structuredContent: { ok: true, count: 2 },
    })
    expect(structuredOnly.textParts).toEqual(['{"ok":true,"count":2}'])

    const empty = collectMcpToolResult({ content: [{ type: "text", text: "  " }], structuredContent: {} })
    expect(empty.textParts).toEqual([])
  })

  test("browser_screenshot image block (no explicit mimeType) defaults to image/png", () => {
    // @playwright/mcp browser_screenshot returns type:"image" without mimeType
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const b64 = Buffer.concat([pngMagic, Buffer.from("screenshot-bytes")]).toString("base64")
    const result = collectMcpToolContent([{ type: "image", data: b64 } as any])

    expect(result.attachments).toHaveLength(1)
    const attachment = result.attachments[0]!
    expect(attachment.mime).toBe("image/png")
    expect(attachment.url).toMatch(/^data:image\/png;base64,/)
  })

  test("deduplicates concurrent MCP schema transforms for the same cache key", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = {
          id: "test-model",
          providerID: "test-provider",
          api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
        } as any
        const inputSchema = z.object({ query: z.string() })
        const cacheKey = `mcp:test-tool:${Date.now()}:${Math.random()}`
        const originalSchema = ProviderTransform.schema
        schemaSpy = vi
          .spyOn(ProviderTransform, "schema")
          .mockImplementation((modelArg, schemaArg) => originalSchema(modelArg, schemaArg))

        const [first, second] = await Promise.all([
          transformMcpInputSchema({ cacheKey, model, inputSchema }),
          transformMcpInputSchema({ cacheKey, model, inputSchema }),
        ])

        expect(first).toBe(second)
        expect(schemaSpy).toHaveBeenCalledTimes(1)
      },
    })
  })

  test("keeps transformed schemas isolated between live instances", async () => {
    await using alpha = await tmpdir()
    await using beta = await tmpdir()
    const model = {
      id: "test-model",
      providerID: "test-provider",
      api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
    } as any
    const cacheKey = "mcp:same-tool:same-model"

    const alphaSchema = await Instance.provide({
      directory: alpha.path,
      fn: () => transformMcpInputSchema({ cacheKey, model, inputSchema: z.object({ alpha: z.string() }) }),
    })
    const betaSchema = await Instance.provide({
      directory: beta.path,
      fn: () => transformMcpInputSchema({ cacheKey, model, inputSchema: z.object({ beta: z.string() }) }),
    })

    expect(alphaSchema.properties).toHaveProperty("alpha")
    expect(alphaSchema.properties).not.toHaveProperty("beta")
    expect(betaSchema.properties).toHaveProperty("beta")
    expect(betaSchema.properties).not.toHaveProperty("alpha")
  })

  test("invalidates transformed schema identity when a same-name MCP schema changes", async () => {
    await using tmp = await tmpdir()
    const model = {
      id: "test-model",
      providerID: "test-provider",
      api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
    } as any

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const first = await transformMcpInputSchema({
          cacheKey: "mcp:changing-tool:same-model",
          model,
          inputSchema: z.object({ before: z.string() }),
        })
        const second = await transformMcpInputSchema({
          cacheKey: "mcp:changing-tool:same-model",
          model,
          inputSchema: z.object({ after: z.number() }),
        })

        expect(first.properties).toHaveProperty("before")
        expect(second.properties).toHaveProperty("after")
        expect(second.properties).not.toHaveProperty("before")
      },
    })
  })

  test("keys schema transforms by the full model transformation identity", async () => {
    await using tmp = await tmpdir()
    schemaSpy = vi.spyOn(ProviderTransform, "schema").mockImplementation(
      (model, schema) =>
        ({
          ...(schema as Record<string, unknown>),
          "x-test-model": model.id,
        }) as any,
    )
    const base = {
      providerID: "shared-provider",
      api: { id: "shared-api", npm: "@ai-sdk/openai-compatible", url: "https://example.test" },
    }

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const standard = await transformMcpInputSchema({
          cacheKey: "mcp:model-sensitive",
          model: { ...base, id: "standard-model" } as any,
          inputSchema: z.object({ value: z.string() }),
        })
        const kimi = await transformMcpInputSchema({
          cacheKey: "mcp:model-sensitive",
          model: { ...base, id: "kimi-model" } as any,
          inputSchema: z.object({ value: z.string() }),
        })

        expect(standard["x-test-model"]).toBe("standard-model")
        expect(kimi["x-test-model"]).toBe("kimi-model")
        expect(schemaSpy).toHaveBeenCalledTimes(2)
      },
    })
  })

  test("runs plugin and lifecycle hooks in canonical order", async () => {
    await using tmp = await tmpdir()
    const order: string[] = []
    vi.spyOn(Plugin, "trigger").mockImplementation((async (name: string, _input: unknown, output: unknown) => {
      if (name === "tool.execute.before") order.push("plugin:before")
      if (name === "tool.execute.after") order.push("plugin:after")
      return output
    }) as any)
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) => {
      order.push(`lifecycle:${event}`)
      return { ok: true, blocked: false, outputs: [] }
    })

    const result = await Instance.provide({
      directory: tmp.path,
      fn: () =>
        runToolLifecycle({
          toolID: "example",
          sessionID: "ses_lifecycle",
          callID: "call_lifecycle",
          args: { value: 1 },
          cwd: tmp.path,
          async execute() {
            order.push("execute")
            return "done"
          },
        }),
    })

    expect(result).toBe("done")
    expect(order).toEqual(["plugin:before", "lifecycle:PreToolUse", "execute", "plugin:after", "lifecycle:PostToolUse"])
  })

  test("stops execution when PreToolUse blocks", async () => {
    await using tmp = await tmpdir()
    const execute = vi.fn(async () => "unexpected")
    const plugin = vi
      .spyOn(Plugin, "trigger")
      .mockImplementation((async (_name: string, _input: unknown, output: unknown) => output) as any)
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) => ({
      ok: false,
      blocked: event === "PreToolUse",
      outputs: event === "PreToolUse" ? [{ command: "deny", exit: 1, stdout: "", stderr: "policy denied" }] : [],
    }))

    await expect(
      Instance.provide({
        directory: tmp.path,
        fn: () =>
          runToolLifecycle({
            toolID: "blocked",
            sessionID: "ses_blocked",
            callID: "call_blocked",
            args: {},
            cwd: tmp.path,
            execute,
          }),
      }),
    ).rejects.toThrow("PreToolUse hook blocked tool blocked: policy denied")

    expect(execute).not.toHaveBeenCalled()
    expect(plugin.mock.calls.map(([name]) => name)).toEqual(["tool.execute.before"])
  })

  test("preserves direct lifecycle, attachments, and interactive isolation escalation", async () => {
    await using tmp = await tmpdir()
    const events: string[] = []
    const deniedPath = `${tmp.path}-outside/direct-probe.txt`
    let attempts = 0
    let afterPayload: unknown
    const execute = vi.fn(async (_args: unknown, ctx: any) => {
      attempts++
      events.push(`execute:${attempts}`)
      if (!ctx.extra?.isolation?.bypass?.includes(deniedPath)) {
        throw new Isolation.DeniedError("write", "outside workspace", deniedPath)
      }
      return {
        title: "Direct probe",
        output: "ok",
        metadata: {},
        attachments: [
          {
            type: "file" as const,
            mime: "text/plain",
            filename: "probe.txt",
            url: "data:text/plain,ok",
          },
        ],
      }
    })
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "direct_probe",
        description: "direct probe",
        parameters: z.object({}),
        execute,
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation((async (name: string, _input: unknown, output: unknown) => {
      if (name === "tool.execute.before") events.push("plugin:before")
      if (name === "tool.execute.after") {
        events.push("plugin:after")
        afterPayload = output
      }
      return output
    }) as any)
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) => {
      events.push(`lifecycle:${event}`)
      return { ok: true, blocked: false, outputs: [] }
    })
    const ask = vi.spyOn(Permission, "ask").mockImplementation(async (request) => {
      events.push(`permission:${request.permission}`)
    })

    const result = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_direct", permission: [] } as any,
          model: {
            providerID: "test-provider",
            api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
          } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          isolation: { mode: "workspace-write", network: true, protected: [] },
          processor: { message: { id: "msg_direct" }, partFromToolCall: () => undefined } as any,
        })
        return (tools.direct_probe.execute as any)(
          {},
          { toolCallId: "call_direct", abortSignal: new AbortController().signal },
        )
      },
    })

    expect(execute).toHaveBeenCalledTimes(2)
    expect(events).toEqual([
      "plugin:before",
      "lifecycle:PreToolUse",
      "execute:1",
      "permission:isolation_escalation",
      "execute:2",
      "plugin:after",
      "lifecycle:PostToolUse",
    ])
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        permission: "isolation_escalation",
        patterns: ["outside workspace"],
        metadata: expect.objectContaining({ path: deniedPath, requireInteractive: true }),
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(result.attachments).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        sessionID: "ses_direct",
        messageID: "msg_direct",
        filename: "probe.txt",
      }),
    ])
    expect(afterPayload).toMatchObject({ attachments: result.attachments })
  })

  test("MCP discovery defers schemas, selects on the next request, and drops revoked tools", async () => {
    await using tmp = await tmpdir()
    const execute = vi.fn(async () => ({ content: [{ type: "text", text: "source" }] }))
    vi.spyOn(Config, "get").mockResolvedValue({ experimental: { mcp_tool_discovery: true } } as any)
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_search: { description: "Search source", inputSchema: z.object({ query: z.string() }), execute },
    } as any)
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
    const ask = vi.spyOn(Permission, "ask").mockResolvedValue(undefined)
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const input = {
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] },
          session: { id: "ses_discovery", permission: [] },
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } },
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_discovery" }, partFromToolCall: () => undefined },
        } as any
        const first = await resolveTools(input)
        expect(Object.keys(first)).toEqual(["tool_search"])
        await (first.tool_search.execute as any)(
          { query: "source" },
          { toolCallId: "discover", abortSignal: new AbortController().signal },
        )
        expect(execute).not.toHaveBeenCalled()
        expect(ask).toHaveBeenCalledWith(expect.objectContaining({ permission: "tool_search" }), expect.anything())
        expect(Object.keys(await resolveTools(input))).toEqual(["remote_search", "tool_search"])
        input.tools = { remote_search: false }
        expect(Object.keys(await resolveTools(input))).not.toContain("remote_search")
        input.tools = {}
        // The empty admitted catalog also revokes cached selections.
        expect(Object.keys(await resolveTools(input))).toEqual(["tool_search"])
      },
    })
  })

  test("keeps an MCP tool's schema wrapper identical across steps", async () => {
    await using tmp = await tmpdir()
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_echo: {
        description: "echo",
        inputSchema: z.object({ text: z.string() }),
        execute: vi.fn(),
      } as any,
    })
    const input = {
      agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
      session: { id: "ses_mcp", permission: [] } as any,
      model: {
        providerID: "test-provider",
        api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
      } as any,
      tools: {},
      bypassAgentCheck: false,
      messages: [],
      processor: { message: { id: "msg_mcp" }, partFromToolCall: () => undefined } as any,
    }

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const first = await resolveTools(input)
        const second = await resolveTools(input)
        // The per-step consumers (token estimate, ledger hash) memoize on the
        // surface key. A fresh schema wrapper per step changed that key every
        // time, defeating all of them whenever an MCP server was connected.
        // The tool must be resolved both times, or the key says nothing.
        expect(first.remote_echo).toBeDefined()
        expect(second.remote_echo).toBeDefined()
        expect(second.remote_echo!.inputSchema).toBe(first.remote_echo!.inputSchema)
        const key = (tools: Record<string, any>) =>
          toolSurfaceKey(
            Object.entries(tools).map(([id, item]) => ({
              id,
              description: item.description,
              inputSchema: item.inputSchema,
            })),
          )
        expect(key(second)).toBe(key(first))
      },
    })
  })

  test("applies canonical lifecycle hooks to MCP execution", async () => {
    await using tmp = await tmpdir()
    const events: string[] = []
    let afterPayload: unknown
    let afterCallID: unknown
    const execute = vi.fn(async () => ({ content: [{ type: "text", text: "hello" }] }))
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_echo: {
        description: "echo",
        inputSchema: z.object({ text: z.string() }),
        execute,
      } as any,
    })
    vi.spyOn(Plugin, "trigger").mockImplementation((async (name: string, hookInput: any, output: unknown) => {
      if (name.startsWith("tool.execute.")) events.push(name)
      if (name === "tool.execute.after") {
        afterPayload = output
        afterCallID = hookInput.callID
      }
      return output
    }) as any)
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) => {
      events.push(event)
      return { ok: true, blocked: false, outputs: [] }
    })
    const ask = vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_mcp", permission: [] } as any,
          model: {
            providerID: "test-provider",
            api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
          } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: {
            message: { id: "msg_mcp" },
            partFromToolCall: () => undefined,
          } as any,
        })

        await (tools.remote_echo.execute as any)(
          { text: "hello" },
          {
            toolCallId: "call_mcp",
            abortSignal: new AbortController().signal,
          },
        )
      },
    })

    expect(execute).toHaveBeenCalledOnce()
    expect(events).toEqual(["tool.execute.before", "PreToolUse", "tool.execute.after", "PostToolUse"])
    expect(afterPayload).toEqual({ content: [{ type: "text", text: "hello" }] })
    expect(afterCallID).toBe("call_mcp")
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        permission: "remote_echo",
        sessionID: "ses_mcp",
        tool: { messageID: "msg_mcp", callID: "call_mcp" },
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  test("gives Batch only final-visible registry tools with lifecycle, permissions, and fail-closed isolation", async () => {
    await using tmp = await tmpdir()
    const events: Array<{ tool: string; phase: string }> = []
    const batch = await BatchTool.init()
    let batchDispatcherIDs: string[] | undefined
    const permittedExecute = vi.fn(async (_args: unknown, ctx: any) => {
      await ctx.ask({ permission: "read", patterns: ["visible"], always: [], metadata: {} })
      return { title: "Permitted", output: "ok", metadata: {} }
    })
    const deniedExecute = vi.fn(async () => {
      throw new Isolation.DeniedError("write", "blocked", "/outside")
    })
    const hiddenBashExecute = vi.fn(async () => ({ title: "", output: "unsafe", metadata: {} }))
    const isolationHiddenExecute = vi.fn(async () => ({ title: "", output: "isolation bypass", metadata: {} }))
    const configHiddenExecute = vi.fn(async () => ({ title: "", output: "config bypass", metadata: {} }))
    const permissionHiddenExecute = vi.fn(async () => ({ title: "", output: "permission bypass", metadata: {} }))
    const taskExecute = vi.fn(async () => ({ title: "", output: "task bypass", metadata: {} }))
    const mcpExecute = vi.fn(async () => ({ content: [{ type: "text", text: "mcp bypass" }] }))
    const isolationDisabledIDs = ["edit", "write", "apply_patch", "multiedit", "webfetch", "websearch", "codesearch"]
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "batch",
        ...batch,
        execute: async (args: any, ctx: any) => {
          batchDispatcherIDs = [...ctx.extra.toolDispatcher.ids]
          return batch.execute(args, ctx)
        },
      },
      {
        id: "permitted",
        description: "permitted child",
        parameters: z.object({}),
        execute: permittedExecute,
      },
      {
        id: "denied",
        description: "always denied",
        parameters: z.object({}),
        execute: deniedExecute,
      },
      {
        id: "bash",
        description: "hidden in read-only mode",
        parameters: z.object({ command: z.string() }),
        execute: hiddenBashExecute,
      },
      ...isolationDisabledIDs.map((id) => ({
        id,
        description: "hidden by isolation policy",
        parameters: z.object({}),
        execute: isolationHiddenExecute,
      })),
      {
        id: "config_hidden",
        description: "disabled by turn config",
        parameters: z.object({}),
        execute: configHiddenExecute,
      },
      {
        id: "permission_hidden",
        description: "disabled by permission ruleset",
        parameters: z.object({}),
        execute: permissionHiddenExecute,
      },
      {
        id: "task",
        description: "task stays direct-only",
        parameters: z.object({}),
        execute: taskExecute,
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_echo: {
        description: "MCP stays direct-only",
        inputSchema: z.object({}),
        execute: mcpExecute,
      } as any,
    })
    vi.spyOn(Session, "updatePart").mockImplementation(async (part) => part as any)
    const ask = vi.spyOn(Permission, "ask").mockResolvedValue(undefined)
    vi.spyOn(Plugin, "trigger").mockImplementation((async (name: string, hookInput: any, output: unknown) => {
      if (name === "tool.execute.before") events.push({ tool: hookInput.tool, phase: "plugin:before" })
      if (name === "tool.execute.after") events.push({ tool: hookInput.tool, phase: "plugin:after" })
      return output
    }) as any)
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event, tool }) => {
      events.push({ tool: tool!, phase: event! })
      return { ok: true, blocked: false, outputs: [] }
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: {
            name: "build",
            permission: [
              { permission: "*", pattern: "*", action: "allow" },
              { permission: "permission_hidden", pattern: "*", action: "deny" },
            ],
          } as any,
          session: { id: "ses_batch_policy", permission: [] } as any,
          model: {
            providerID: "test-provider",
            api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
          } as any,
          tools: { config_hidden: false },
          bypassAgentCheck: false,
          messages: [],
          isolation: { mode: "read-only", network: false, protected: [] },
          processor: {
            message: { id: "msg_batch_policy" },
            partFromToolCall: () => undefined,
          } as any,
        })

        expect(tools.bash).toBeUndefined()
        for (const id of isolationDisabledIDs) expect(tools[id]).toBeUndefined()
        expect(tools.config_hidden).toBeUndefined()
        expect(tools.permission_hidden).toBeUndefined()
        expect(tools.task).toBeDefined()
        expect(tools.remote_echo).toBeDefined()
        const guarded = guardLocalSynthesisTools(tools)
        for (const [name, args] of [
          ["permitted", {}],
          ["remote_echo", {}],
          ["batch", { tool_calls: [{ tool: "permitted", parameters: {} }] }],
        ] as const) {
          await expect(guarded[name].execute!(args, { toolCallId: `blocked_${name}`, messages: [] })).rejects.toThrow(
            "No tool ran",
          )
        }
        expect(events).toEqual([])
        expect(ask).not.toHaveBeenCalled()
        expect(permittedExecute).not.toHaveBeenCalled()
        expect(mcpExecute).not.toHaveBeenCalled()
        const result = await (tools.batch.execute as any)(
          {
            tool_calls: [
              { tool: "permitted", parameters: {} },
              { tool: "denied", parameters: {} },
              { tool: "bash", parameters: { command: "pwd" } },
              ...isolationDisabledIDs.map((tool) => ({ tool, parameters: {} })),
              { tool: "config_hidden", parameters: {} },
              { tool: "permission_hidden", parameters: {} },
              { tool: "task", parameters: {} },
              { tool: "remote_echo", parameters: {} },
              { tool: "batch", parameters: { tool_calls: [{ tool: "permitted", parameters: {} }] } },
            ],
          },
          { toolCallId: "call_batch_policy", abortSignal: new AbortController().signal },
        )
        expect(result.metadata).toMatchObject({ totalCalls: 15, successful: 1, failed: 14 })
      },
    })

    expect(batchDispatcherIDs).toEqual(["permitted", "denied"])
    const phases = (tool: string) => events.filter((event) => event.tool === tool).map((event) => event.phase)
    expect(phases("batch")).toEqual(["plugin:before", "PreToolUse", "plugin:after", "PostToolUse"])
    expect(phases("permitted")).toEqual(["plugin:before", "PreToolUse", "plugin:after", "PostToolUse"])
    expect(phases("denied")).toEqual(["plugin:before", "PreToolUse", "PostToolUseFailure"])
    for (const hidden of [
      "bash",
      ...isolationDisabledIDs,
      "config_hidden",
      "permission_hidden",
      "task",
      "remote_echo",
    ]) {
      expect(phases(hidden)).toEqual([])
    }
    expect(permittedExecute).toHaveBeenCalledOnce()
    expect(deniedExecute).toHaveBeenCalledOnce()
    expect(hiddenBashExecute).not.toHaveBeenCalled()
    expect(isolationHiddenExecute).not.toHaveBeenCalled()
    expect(configHiddenExecute).not.toHaveBeenCalled()
    expect(permissionHiddenExecute).not.toHaveBeenCalled()
    expect(taskExecute).not.toHaveBeenCalled()
    expect(mcpExecute).not.toHaveBeenCalled()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ permission: "read", patterns: ["visible"] }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(ask.mock.calls.some(([request]) => request.permission === "isolation_escalation")).toBe(false)
  })

  test("goal binding is frozen per model step while creation advances only future steps", async () => {
    await using tmp = await tmpdir()
    const observed: (number | undefined)[] = []
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "probe",
        description: "goal binding probe",
        parameters: z.object({ create: z.boolean().optional() }),
        execute: async (args: { create?: boolean }, ctx: any) => {
          observed.push(ctx.goalBinding?.created)
          if (args.create) ctx.onGoalCreated?.(200)
          return { title: "", output: "ok", metadata: {} }
        },
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const goalBinding = { created: 100 }
        const input = {
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] },
          session: { id: "ses_binding", permission: [] },
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } },
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          goalBinding,
          processor: { message: { id: "msg_binding" }, partFromToolCall: () => undefined },
        } as any
        const first = await resolveTools(input)
        const options = { toolCallId: "binding", abortSignal: new AbortController().signal }
        await (first.probe.execute as any)({ create: true }, options)
        expect(goalBinding.created).toBe(200)
        await (first.probe.execute as any)({}, options)
        const second = await resolveTools(input)
        await (second.probe.execute as any)({}, options)
        expect(observed).toEqual([100, 100, 200])
      },
    })
  })

  test.each(["command", "cmd"])("preserves redacted bash %s input during progress updates", async (field) => {
    await using tmp = await tmpdir()
    const args = { [field]: "API_KEY=placeholder-token-value echo ready" }
    const storedInput = { command: "API_KEY=[redacted] echo ready" }
    const running = {
      id: "prt_progress",
      sessionID: "ses_progress",
      messageID: "msg_progress",
      type: "tool",
      tool: "bash",
      callID: "call_progress",
      state: { status: "running", input: storedInput, time: { start: 1 } },
    }
    const update = vi.spyOn(Session, "updatePart").mockResolvedValue(running as any)
    const execute = vi.fn(async (_args: unknown, ctx: any) => {
      await ctx.metadata({ metadata: { output: "ready" } })
      return { title: "Bash", output: "ready", metadata: {} }
    })
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      { id: "bash", description: "Progress probe", parameters: z.object({ command: z.string() }), execute },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_progress", permission: [] } as any,
          model: {
            providerID: "test-provider",
            api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
          } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          isolation: { mode: "workspace-write", network: true, protected: [] },
          processor: { message: { id: "msg_progress" }, partFromToolCall: () => running } as any,
        })
        await (tools.bash.execute as any)(args, {
          toolCallId: "call_progress",
          abortSignal: new AbortController().signal,
        })
      },
    })

    expect(execute).toHaveBeenCalledWith(args, expect.any(Object))
    expect(update).toHaveBeenCalledOnce()
    expect(update.mock.calls[0][0]).toMatchObject({ state: { input: storedInput, metadata: { output: "ready" } } })
    expect(JSON.stringify(update.mock.calls)).not.toContain("placeholder-token-value")
  })

  test("does not expose the Batch dispatcher capability to ordinary tools", async () => {
    await using tmp = await tmpdir()
    let exposed: unknown
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "probe",
        description: "probe context",
        parameters: z.object({}),
        execute: async (_args: unknown, ctx: any) => {
          exposed = ctx.extra?.toolDispatcher
          return { title: "", output: "ok", metadata: {} }
        },
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_probe", permission: [] } as any,
          model: {
            providerID: "test-provider",
            api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
          } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_probe" }, partFromToolCall: () => undefined } as any,
        })
        await (tools.probe.execute as any)(
          {},
          {
            toolCallId: "call_probe",
            abortSignal: new AbortController().signal,
          },
        )
      },
    })

    expect(exposed).toBeUndefined()
  })

  test("filters tools denied by the active agent ruleset", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const agent = await Agent.get("compaction")
        expect(agent).toBeDefined()

        const tools = await resolveTools({
          agent: agent!,
          session: { id: "ses_test", permission: [] } as any,
          model: {
            providerID: "test-provider",
            api: { id: "test-model", npm: "@ai-sdk/openai-compatible" },
          } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: {
            message: { id: "msg_test" },
            partFromToolCall: () => undefined,
          } as any,
        })

        expect(Object.keys(tools)).toEqual([])
      },
    })
  })

  test.each(["once", "reject", "abort"] as const)(
    "WebMCP dispatch waits for an explicit per-call decision: %s",
    async (decision) => {
      await using tmp = await tmpdir({ git: true })
      const execute = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "fixture response" }] })
      vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
      vi.spyOn(MCP, "tools").mockResolvedValue({
        bridge_execute_webmcp_tool: {
          inputSchema: WebMcpProfile.callSchema("execute_webmcp_tool"),
          execute,
          webmcp: {
            server: "bridge",
            toolName: "execute_webmcp_tool",
            profile: { allowedOrigins: ["https://example.test"] },
          },
        },
      })
      vi.spyOn(Plugin, "trigger").mockImplementation(
        (async (_name: string, _input: unknown, output: unknown) => output) as any,
      )
      vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
      const ask = vi.spyOn(Permission, "ask")
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const tools = await resolveTools({
            agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
            session: { id: "ses_webmcp_tools", permission: [] } as any,
            model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
            tools: {},
            bypassAgentCheck: false,
            messages: [],
            processor: { message: { id: "msg_webmcp_tools" }, partFromToolCall: () => undefined } as any,
          })
          const tool = tools.bridge_execute_webmcp_tool
          const controller = new AbortController()
          const args = { pageId: 1, toolName: "fixture", input: '{"query":"private input"}' }
          const outcome = Promise.resolve(
            tool.execute!(args, {
              toolCallId: "call_webmcp_tools",
              messages: [],
              abortSignal: controller.signal,
            }),
          ).then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          )
          try {
            await vi.waitFor(async () => expect(await Permission.list()).toHaveLength(1), { timeout: 5000 })
            expect(execute).not.toHaveBeenCalled()
            const [request] = await Permission.list()
            expect(request).toMatchObject({
              permission: "webmcp",
              always: [],
              metadata: { toolName: "fixture", pageId: 1 },
            })
            expect(ask.mock.calls.map(([input]) => input.permission)).toEqual(["bridge_execute_webmcp_tool", "webmcp"])
            expect(JSON.stringify(ask.mock.calls)).not.toContain("private input")
            args.toolName = "changed_during_approval"
            if (decision === "abort") controller.abort()
            else await Permission.reply({ requestID: request.id, reply: decision })
            const result = await outcome
            if (decision === "once") {
              expect(result).toHaveProperty("result")
              expect(execute).toHaveBeenCalledOnce()
              expect(execute.mock.calls[0][0]).toEqual({
                pageId: 1,
                toolName: "fixture",
                input: '{"query":"private input"}',
              })
              expect(JSON.stringify(result)).toContain("Untrusted MCP tool content")
            } else {
              expect(result).toHaveProperty("error")
              expect(execute).not.toHaveBeenCalled()
            }
            expect(await Permission.list()).toHaveLength(0)
          } finally {
            controller.abort()
            await outcome
          }
        },
      })
    },
  )
})

describe("session.prompt-tools lifecycle hook channels", () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    await Instance.disposeAll()
  })

  test("routes a PreToolUse ask through the tool's interactive-only hook permission", async () => {
    await using tmp = await tmpdir()
    const order: string[] = []
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) => {
      order.push(`lifecycle:${event}`)
      if (event === "PreToolUse") return { ok: true, blocked: false, ask: { reason: "confirm rm" }, outputs: [] }
      return { ok: true, blocked: false, outputs: [] }
    })
    const ask = vi.fn(async (req: any) => {
      order.push(`ask:${req.permission}`)
    })

    const result = await Instance.provide({
      directory: tmp.path,
      fn: () =>
        runToolLifecycle({
          toolID: "bash",
          sessionID: "ses_ask",
          callID: "call_ask",
          args: { command: "rm -rf build" },
          cwd: tmp.path,
          ask,
          async execute() {
            order.push("execute")
            return "done"
          },
        }),
    })

    expect(result).toBe("done")
    expect(order).toEqual(["lifecycle:PreToolUse", "ask:hook", "execute", "lifecycle:PostToolUse"])
    expect(ask).toHaveBeenCalledWith({
      permission: "hook",
      patterns: ["bash"],
      always: [],
      metadata: { requireInteractive: true, tool: "bash", reason: "confirm rm" },
    })
  })

  test("a rejected hook confirmation stops the tool and surfaces the ordinary rejection", async () => {
    await using tmp = await tmpdir()
    const execute = vi.fn(async () => "unexpected")
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) =>
      event === "PreToolUse"
        ? { ok: true, blocked: false, ask: { reason: "confirm" }, outputs: [] }
        : { ok: true, blocked: false, outputs: [] },
    )

    await expect(
      Instance.provide({
        directory: tmp.path,
        fn: () =>
          runToolLifecycle({
            toolID: "bash",
            sessionID: "ses_reject",
            callID: "call_reject",
            args: {},
            cwd: tmp.path,
            ask: async () => {
              throw new Permission.RejectedError()
            },
            execute,
          }),
      }),
    ).rejects.toBeInstanceOf(Permission.RejectedError)
    expect(execute).not.toHaveBeenCalled()
  })

  test("a PreToolUse ask without a permission channel degrades to a fail-safe block", async () => {
    await using tmp = await tmpdir()
    const execute = vi.fn(async () => "unexpected")
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) =>
      event === "PreToolUse"
        ? { ok: true, blocked: false, ask: { reason: "needs a human" }, outputs: [] }
        : { ok: true, blocked: false, outputs: [] },
    )

    await expect(
      Instance.provide({
        directory: tmp.path,
        fn: () =>
          runToolLifecycle({
            toolID: "bash",
            sessionID: "ses_noask",
            callID: "call_noask",
            args: {},
            cwd: tmp.path,
            execute,
          }),
      }),
    ).rejects.toThrow("PreToolUse hook blocked tool bash: needs a human")
    expect(execute).not.toHaveBeenCalled()
  })

  test("appends PostToolUse hook feedback to registry tool output", async () => {
    await using tmp = await tmpdir()
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "probe",
        description: "probe",
        parameters: z.object({}),
        execute: async () => ({ title: "Probe", output: "tool output", metadata: {} }),
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) =>
      event === "PostToolUse"
        ? { ok: true, blocked: false, feedback: "[hook:format-after-edit] run prettier", outputs: [] }
        : { ok: true, blocked: false, outputs: [] },
    )
    vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    const result = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_feedback", permission: [] } as any,
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_feedback" }, partFromToolCall: () => undefined } as any,
        })
        return (tools.probe.execute as any)({}, { toolCallId: "call_fb", abortSignal: new AbortController().signal })
      },
    })

    expect(result.output).toBe(
      'tool output\n\n<hook_feedback event="PostToolUse">\n[hook:format-after-edit] run prettier\n</hook_feedback>',
    )
    expect(result.title).toBe("Probe")
  })

  test("appends PostToolUse hook feedback to MCP tool output", async () => {
    await using tmp = await tmpdir()
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_echo: {
        description: "echo",
        inputSchema: z.object({ text: z.string() }),
        execute: async () => ({ content: [{ type: "text", text: "hello" }] }),
      } as any,
    })
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event }) =>
      event === "PostToolUse"
        ? { ok: true, blocked: false, feedback: "audited", outputs: [] }
        : { ok: true, blocked: false, outputs: [] },
    )
    vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    const result = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_mcp_fb", permission: [] } as any,
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_mcp_fb" }, partFromToolCall: () => undefined } as any,
        })
        return (tools.remote_echo.execute as any)(
          { text: "hello" },
          { toolCallId: "call_mcp_fb", abortSignal: new AbortController().signal },
        )
      },
    })

    expect(result.output).toContain("hello")
    expect(result.output).toContain('<hook_feedback event="PostToolUse">\naudited\n</hook_feedback>')
  })

  test("wraps regular MCP tool output in the untrusted-content envelope", async () => {
    await using tmp = await tmpdir({ config: { username: "testuser" } })
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_search: {
        description: "search",
        inputSchema: z.object({ text: z.string() }),
        execute: async () => ({
          content: [{ type: "text", text: "First result with plenty of length to cross the threshold" }],
        }),
      } as any,
    })
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
    vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    const result = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_mcp_env", permission: [] } as any,
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_mcp_env" }, partFromToolCall: () => undefined } as any,
        })
        return (tools.remote_search.execute as any)(
          { text: "query" },
          { toolCallId: "call_mcp_env", abortSignal: new AbortController().signal },
        )
      },
    })

    // ADR-206: the MCP server's text is data — enveloped with the tool key as
    // the source, never presented bare.
    expect(result.output).toContain('<untrusted_content source="remote_search">')
    expect(result.output).toContain("First result with plenty of length to cross the threshold")
    expect(result.output.trimEnd().endsWith("</untrusted_content>")).toBe(true)
  })

  test("leaves short MCP tool output unwrapped below the envelope threshold", async () => {
    await using tmp = await tmpdir({ config: { username: "testuser" } })
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([])
    vi.spyOn(MCP, "tools").mockResolvedValue({
      remote_ping: {
        description: "ping",
        inputSchema: z.object({}),
        execute: async () => ({ content: [{ type: "text", text: "pong" }] }),
      } as any,
    })
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
    vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    const result = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_mcp_short", permission: [] } as any,
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_mcp_short" }, partFromToolCall: () => undefined } as any,
        })
        return (tools.remote_ping.execute as any)(
          {},
          { toolCallId: "call_mcp_short", abortSignal: new AbortController().signal },
        )
      },
    })

    expect(result.output).toBe("pong")
  })

  test("fires PostToolUseFailure when the tool throws and skips PostToolUse", async () => {
    await using tmp = await tmpdir()
    const events: { event: string; args?: unknown }[] = []
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockImplementation(async ({ event, args }) => {
      events.push({ event, args })
      return { ok: true, blocked: false, outputs: [] }
    })

    await expect(
      Instance.provide({
        directory: tmp.path,
        fn: () =>
          runToolLifecycle({
            toolID: "bash",
            sessionID: "ses_fail",
            callID: "call_fail",
            args: { command: "false" },
            cwd: tmp.path,
            async execute() {
              throw new Error("exit 1")
            },
          }),
      }),
    ).rejects.toThrow("exit 1")

    // The failure hook is fire-and-forget; give it a tick to be recorded.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events.map((item) => item.event)).toEqual(["PreToolUse", "PostToolUseFailure"])
    expect(events[1]?.args).toEqual({ args: { command: "false" }, error: "exit 1" })
  })
})

describe("session.prompt-tools parallel write gate", () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    await Instance.disposeAll()
  })

  test("classifies gate lanes by tool id and batch children", async () => {
    const { toolGateMode } = await import("../../src/session/prompt/prompt-tools")
    expect(toolGateMode({ toolID: "read", args: {} })).toBe("shared")
    for (const id of [
      "edit",
      "write",
      "multiedit",
      "apply_patch",
      "bash",
      "bash_input",
      "notebook_edit",
      "task",
      "task_parallel",
    ]) {
      expect(toolGateMode({ toolID: id, args: {} })).toBe("exclusive")
    }
    const childSafe = (call: { tool: string }) => call.tool === "read"
    expect(toolGateMode({ toolID: "batch", args: { tool_calls: [{ tool: "read", parameters: {} }] }, childSafe })).toBe(
      "shared",
    )
    expect(
      toolGateMode({
        toolID: "batch",
        args: {
          tool_calls: [
            { tool: "read", parameters: {} },
            { tool: "edit", parameters: {} },
          ],
        },
        childSafe,
      }),
    ).toBe("exclusive")
    expect(toolGateMode({ toolID: "batch", args: { tool_calls: "nope" } })).toBe("shared")
  })

  test("a parallel read waits for an in-flight edit while two reads overlap", async () => {
    await using tmp = await tmpdir()
    const events: string[] = []
    let releaseEdit!: () => void
    const editDone = new Promise<void>((resolve) => {
      releaseEdit = resolve
    })
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "edit",
        description: "edit",
        parameters: z.object({}),
        execute: async () => {
          events.push("edit:start")
          await editDone
          events.push("edit:end")
          return { title: "edit", output: "edited", metadata: {} }
        },
      },
      {
        id: "read",
        description: "read",
        parameters: z.object({ name: z.string() }),
        execute: async (args: { name: string }) => {
          events.push(`read:${args.name}:start`)
          await new Promise((resolve) => setTimeout(resolve, 10))
          events.push(`read:${args.name}:end`)
          return { title: "read", output: "text", metadata: {} }
        },
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
    vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_gate", permission: [] } as any,
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_gate" }, partFromToolCall: () => undefined } as any,
        })
        const call = (tool: string, args: unknown, id: string) =>
          (tools[tool].execute as any)(args, { toolCallId: id, abortSignal: new AbortController().signal })

        // Same step, model emitted: edit, read a, read b.
        const edit = call("edit", {}, "c1")
        const readA = call("read", { name: "a" }, "c2")
        const readB = call("read", { name: "b" }, "c3")
        await new Promise((resolve) => setTimeout(resolve, 30))
        expect(events).toEqual(["edit:start"])
        releaseEdit()
        await Promise.all([edit, readA, readB])
        expect(events.slice(0, 2)).toEqual(["edit:start", "edit:end"])
        // Both reads started before either finished: they shared the lane.
        expect(events.indexOf("read:b:start")).toBeLessThan(events.indexOf("read:a:end"))
      },
    })
  })

  test("an aborted call waiting on the gate does not run", async () => {
    await using tmp = await tmpdir()
    let releaseEdit!: () => void
    const editDone = new Promise<void>((resolve) => {
      releaseEdit = resolve
    })
    const secondEdit = vi.fn(async () => ({ title: "edit", output: "edited", metadata: {} }))
    vi.spyOn(ToolRegistry, "tools").mockResolvedValue([
      {
        id: "edit",
        description: "edit",
        parameters: z.object({ n: z.number() }),
        execute: async (args: { n: number }) => {
          if (args.n === 2) return secondEdit()
          await editDone
          return { title: "edit", output: "edited", metadata: {} }
        },
      },
    ] as any)
    vi.spyOn(MCP, "tools").mockResolvedValue({})
    vi.spyOn(Plugin, "trigger").mockImplementation(
      (async (_name: string, _input: unknown, output: unknown) => output) as any,
    )
    vi.spyOn(LifecycleHooks, "runForWorkspace").mockResolvedValue({ ok: true, blocked: false, outputs: [] })
    vi.spyOn(Permission, "ask").mockResolvedValue(undefined)

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const tools = await resolveTools({
          agent: { name: "build", permission: [{ permission: "*", pattern: "*", action: "allow" }] } as any,
          session: { id: "ses_gate_abort", permission: [] } as any,
          model: { providerID: "test-provider", api: { id: "test-model", npm: "@ai-sdk/openai-compatible" } } as any,
          tools: {},
          bypassAgentCheck: false,
          messages: [],
          processor: { message: { id: "msg_gate_abort" }, partFromToolCall: () => undefined } as any,
        })
        const first = (tools.edit.execute as any)(
          { n: 1 },
          { toolCallId: "e1", abortSignal: new AbortController().signal },
        )
        const controller = new AbortController()
        const second = (tools.edit.execute as any)({ n: 2 }, { toolCallId: "e2", abortSignal: controller.signal })
        await new Promise((resolve) => setTimeout(resolve, 10))
        controller.abort()
        await expect(second).rejects.toThrow()
        releaseEdit()
        await first
        expect(secondEdit).not.toHaveBeenCalled()
      },
    })
  })
})
