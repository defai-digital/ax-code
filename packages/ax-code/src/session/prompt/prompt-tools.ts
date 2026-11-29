/**
 * Tool resolution and schema caching for the prompt loop.
 *
 * Extracted from prompt.ts to reduce file size and improve maintainability.
 */

import z from "zod"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv"
import {
  hookRewriteApproval,
  rewriteRecordValue,
  type HookRewriteApproval,
  type HookRewriteRecord,
} from "../../hooks/input-rewrite"
export { effectiveInputForApproval } from "../../hooks/input-rewrite"
import { type Tool as AITool, tool, jsonSchema, type ToolCallOptions, asSchema } from "ai"
import { Log } from "../../util/log"
import { Env } from "../../util/env"
import { Agent } from "../../agent/agent"
import { Provider } from "../../provider/provider"
import { ModelID } from "../../provider/schema"
import { Plugin } from "../../plugin"
import { Session } from ".."
import { MessageV2 } from "../message-v2"
import { PartID } from "../schema"
import { ToolRegistry } from "../../tool/registry"
import { codeModeToolIDs } from "../../tool/execute"
import { nestedToolPart } from "../../tool/nested-dispatch"
import { Tool } from "../../tool/tool"
import { MCP } from "../../mcp"
import { ToolDiscovery } from "../tool-discovery"
import { McpPermissionPattern } from "../../mcp/permission-pattern"
import { McpElicitation } from "../../mcp/elicitation"
import { WebMcpApprovals } from "../../mcp/webmcp-approvals"
import { WebMcpAutoApproval } from "../../mcp/webmcp-auto-approval"
import { WebMcpProfile } from "../../mcp/webmcp-profile"
import { BrowserWorkflow } from "../../browser-workflow/service"
import { BrowserSelection } from "../../browser-workflow/selection"
import { isKnownCliProviderID } from "../../provider/cli/ids"
import { ProviderTransform } from "../../provider/transform"
import { Permission } from "@/permission"
import { Isolation } from "@/isolation"
import { Config } from "@/config/config"
import { Instance } from "../../project/instance"
import { Truncate } from "@/tool/truncate"
import { truncateUtf8Bytes } from "@/tool/bash-helpers"
import { uniqueStrings } from "@/util/string-list"
import { isRecord } from "@/util/record"
import { defer } from "@/util/defer"
import { wrapUntrustedContent } from "../../util/untrusted-content"
import { ToolWriteGate } from "../tool-write-gate"
import { sessionRunValue } from "../tool-cycle-ring"
import type { SessionProcessor } from "../processor"
import {
  MAX_MCP_HOOK_FEEDBACK_BYTES,
  boundMcpResultText,
  collectMcpToolResult,
  mcpResultPartMetadata,
} from "./prompt-mcp-content"
import { permissionRulesetFromLegacyTools } from "./prompt-permission"
import { estimateToolDefinitionTokens } from "./prompt-request"
import { createHash } from "node:crypto"

const log = Log.create({ service: "session.prompt.tools" })

/**
 * ADR-174 rule 11: the T2 breaker counts across the prompt run and resets on the
 * next user message. One processor runs per model step, so a breaker owned by the
 * processor reset every step and a model making one failing call per step never
 * tripped it.
 */
function webmcpTurnBreaker(processor: SessionProcessor.Info): WebMcpProfile.InteractBreaker {
  return sessionRunValue(
    processor.message.sessionID,
    "webmcp-interact-breaker",
    () => new WebMcpProfile.InteractBreaker(processor.message.id),
  )
}

function webmcpTargetSummary(metadata: Record<string, unknown> | undefined): string | undefined {
  if (!metadata) return undefined
  const parts: string[] = []
  if (typeof metadata.tool === "string") parts.push(metadata.tool)
  const target = isRecord(metadata.target) ? metadata.target : undefined
  if (target && typeof target.uid === "string" && target.uid) parts.push(`uid ${target.uid}`)
  if (target && typeof target.name === "string" && target.name) parts.push(`"${target.name.slice(0, 60)}"`)
  if (typeof metadata.pageOrigin === "string") parts.push(`on ${metadata.pageOrigin}`)
  return parts.length > 0 ? parts.join(" ") : undefined
}

// Schema transforms may capture project-defined tool schemas. Keep the LRU and
// in-flight work scoped to the active project instance so two projects with
// the same tool ID/model cannot reuse each other's schema. The conversion memo
// below is keyed on the parameters object itself, so it cannot cross projects
// and lives at module scope (the estimate runs outside an instance too).
type PendingSchema = { promise: Promise<any> }
/**
 * A registry tool's converted JSON schema depends only on its zod parameters,
 * and both the preflight estimate and `resolveTools` need it for every tool on
 * every model step. `ToolRegistry.tools()` memoizes initialized definitions per
 * agent/model, so the parameters object is stable across steps and is a safe
 * memo key: a replaced definition is a new object and simply misses.
 */
type ToolSchemaConversion = {
  json: any
  /** `ProviderTransform.schema` output per model identity. */
  transformed: Map<string, any>
}
const schemaState = Instance.state(() => ({
  cache: new Map<string, any>(),
  mcpPending: new Map<string, PendingSchema>(),
}))
const conversions = new WeakMap<object, ToolSchemaConversion>()
const SCHEMA_CACHE_MAX = 500
const SCHEMA_CACHE_DROP = 100
const SCHEMA_VARIANT_MAX = 16

function touchSchemaCache(cache: Map<string, any>, cacheKey: string, value: any) {
  cache.delete(cacheKey)
  cache.set(cacheKey, value)
}

function setSchemaCache(cache: Map<string, any>, cacheKey: string, value: any) {
  if (!cache.has(cacheKey) && cache.size >= SCHEMA_CACHE_MAX) {
    let dropped = 0
    for (const key of cache.keys()) {
      cache.delete(key)
      if (++dropped >= SCHEMA_CACHE_DROP) break
    }
  }
  cache.set(cacheKey, value)
}

function schemaFingerprint(schema: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(schema) ?? "undefined")
    .digest("base64url")
}

/** Identity of everything `ProviderTransform.schema` may branch on. */
function schemaIdentityForModel(model: Provider.Model) {
  return schemaFingerprint({
    id: model.id,
    providerID: model.providerID,
    apiID: model.api.id,
    npm: model.api.npm,
    url: model.api.url,
  })
}

/** `z.toJSONSchema` for one tool's parameters, converted once per process. */
function toolSchemaConversion(parameters: object) {
  const cached = conversions.get(parameters)
  if (cached) return cached
  const json = z.toJSONSchema(parameters as Parameters<typeof z.toJSONSchema>[0])
  const entry: ToolSchemaConversion = { json, transformed: new Map() }
  conversions.set(parameters, entry)
  return entry
}

/**
 * Provider-transformed schema for one model. The transform branches on the
 * model family, so results are keyed by the same model identity the MCP cache
 * uses; the per-tool map is bounded because one process can serve several
 * models for the same definition. `ProviderTransform.schema` never mutates its
 * input, so the converted schema can be handed to it repeatedly.
 */
function transformedToolSchema(input: { parameters: object; model: Provider.Model; modelIdentity: string }) {
  const entry = toolSchemaConversion(input.parameters)
  const cached = entry.transformed.get(input.modelIdentity)
  if (cached !== undefined) return { json: entry.json, schema: cached }
  const schema = ProviderTransform.schema(input.model, entry.json)
  if (entry.transformed.size >= SCHEMA_VARIANT_MAX) entry.transformed.clear()
  entry.transformed.set(input.modelIdentity, schema)
  return { json: entry.json, schema }
}

/**
 * `jsonSchema()` wrapper for a transformed schema, memoized per schema object.
 * The wrapper is a plain immutable descriptor of its schema and the AI SDK only
 * reads it, so one instance can serve every step. Sharing it keeps the tool
 * surface's schema identity stable, which is what lets the per-step consumers
 * (token estimate, ledger hash, request provenance) memoize their own work.
 */
const aiSchemaByJson = new WeakMap<object, any>()
function aiToolSchema(schema: any) {
  if (typeof schema !== "object" || schema === null) return jsonSchema(schema)
  const cached = aiSchemaByJson.get(schema)
  if (cached !== undefined) return cached
  const wrapped = jsonSchema(schema)
  aiSchemaByJson.set(schema, wrapped)
  return wrapped
}

/** Stable identity for an object that is reused across steps. */
const schemaIdentities = new WeakMap<object, number>()
let nextSchemaIdentity = 1
function schemaIdentityOf(schema: unknown) {
  if (typeof schema !== "object" || schema === null) return 0
  const known = schemaIdentities.get(schema)
  if (known !== undefined) return known
  const id = nextSchemaIdentity++
  schemaIdentities.set(schema, id)
  return id
}

/**
 * Identity key for a resolved tool surface: id, description and schema object
 * identity of every tool, compared as a set. Pure per-surface work (schema
 * hashing, token estimation) is memoized on this key so an unchanged surface is
 * not re-serialized on every step. Two surfaces share a key only when their
 * schemas are the same objects — the immutability assumption the AI SDK
 * conversion cache, the token estimate cache and the evidence projection
 * already make.
 */
export function toolSurfaceKey(tools: Iterable<{ id: string; description?: string; inputSchema?: unknown }>) {
  const parts: string[] = []
  for (const tool of tools) {
    parts.push(`${tool.id}\u0000${tool.description ?? ""}\u0000${schemaIdentityOf(tool.inputSchema)}`)
  }
  parts.sort()
  return parts.join("\n")
}

const SURFACE_MEMO_MAX = 16

/**
 * Bounded LRU for a value that is a pure function of a `toolSurfaceKey`.
 * Callers must never memoize `undefined`.
 */
export function memoizedSurface<T>(cache: Map<string, T>, key: string, compute: () => T): T {
  const cached = cache.get(key)
  if (cached !== undefined) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const value = compute()
  while (cache.size >= SURFACE_MEMO_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  cache.set(key, value)
  return value
}

/** Preflight/compaction tool-schema token totals, keyed by resolved surface. */
const estimateMemo = new Map<string, number>()

export async function transformMcpInputSchema(input: {
  cacheKey: string
  model: Provider.Model
  inputSchema: Parameters<typeof asSchema>[0]
}) {
  const current = schemaState()
  const schemaJson = await Promise.resolve(asSchema(input.inputSchema).jsonSchema)
  const modelIdentity = schemaIdentityForModel(input.model)
  const cacheKey = `${input.cacheKey}:${modelIdentity}:${schemaFingerprint(schemaJson)}`
  const cached = current.cache.get(cacheKey)
  if (cached !== undefined) {
    touchSchemaCache(current.cache, cacheKey, cached)
    return cached
  }

  const pending = current.mcpPending.get(cacheKey)
  if (pending) return pending.promise

  const inFlight: PendingSchema = {
    promise: (async () => {
      const cachedAfterAwait = current.cache.get(cacheKey)
      if (cachedAfterAwait !== undefined) {
        touchSchemaCache(current.cache, cacheKey, cachedAfterAwait)
        return cachedAfterAwait
      }
      const transformed = ProviderTransform.schema(input.model, schemaJson)
      setSchemaCache(current.cache, cacheKey, transformed)
      return transformed
    })(),
  }
  current.mcpPending.set(cacheKey, inFlight)
  try {
    return await inFlight.promise
  } finally {
    if (current.mcpPending.get(cacheKey) === inFlight) current.mcpPending.delete(cacheKey)
  }
}

/**
 * Compute the isolation state with path and network bypasses applied.
 * Used when retrying tool execution after isolation escalation.
 */
export function isolationRetryState(input: {
  isolation: Isolation.State | undefined
  pathBypass: string[]
  networkBypass: boolean
}): Isolation.State | undefined {
  if (!input.isolation) return undefined
  const bypass = uniqueStrings([...(input.isolation.bypass ?? []), ...input.pathBypass])
  return {
    ...input.isolation,
    network: input.networkBypass ? true : input.isolation.network,
    ...(bypass.length ? { bypass } : {}),
  }
}

/**
 * Shared evidence boundary for every supported tool surface. The execution
 * closure remains surface-specific (registry isolation, MCP permission, etc.)
 * while plugin and user lifecycle hooks stay consistent.
 */
/** Permission name used when a PreToolUse hook answers `ask`. Interactive-only. */
export const HOOK_CONFIRMATION_PERMISSION = "hook"

/**
 * Tools that mutate the workspace, run code, or reach outside the process
 * and therefore take the exclusive lane of the session write gate when the
 * model calls them in parallel with other tools. Everything else is shared.
 * MCP tools are exclusive: their side effects are unknown to the harness.
 */
const EXCLUSIVE_TOOL_IDS: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "multiedit",
  "apply_patch",
  "notebook_edit",
  "refactor_apply",
  "bash",
  "bash_input",
  "ops_apply",
  "task",
  "task_parallel",
])

export function toolGateMode(input: {
  toolID: string
  args: unknown
  childSafe?: (call: { tool: string; parameters: unknown }) => boolean
}): "shared" | "exclusive" {
  if (input.toolID === "execute") return "exclusive"
  if (EXCLUSIVE_TOOL_IDS.has(input.toolID)) return "exclusive"
  if (input.toolID === "batch") {
    // A batch is only as safe as its least safe child.
    const calls = isRecord(input.args) && Array.isArray(input.args["tool_calls"]) ? input.args["tool_calls"] : []
    for (const call of calls) {
      if (!isRecord(call) || typeof call["tool"] !== "string") return "exclusive"
      if (!input.childSafe?.({ tool: call["tool"], parameters: call["parameters"] })) return "exclusive"
    }
  }
  return "shared"
}

/** Wrap PostToolUse hook feedback so the model can tell it apart from tool output. */
export function formatHookFeedback(feedback: string) {
  return `\n\n<hook_feedback event="PostToolUse">\n${feedback}\n</hook_feedback>`
}

/**
 * Hook feedback for the MCP result path, under its own budget. Feedback is
 * appended AFTER the tool-output cap, so neither side can squeeze the other
 * out: untrusted output keeps its 8 MiB and trusted plugin signals always
 * keep up to 64 KiB. The feedback body truncates before formatting, so the
 * format wrapper never copies an unbounded plugin string.
 */
export function boundMcpHookFeedback(feedback: string): string {
  const overhead = Buffer.byteLength(formatHookFeedback(""), "utf8")
  const marker = `[hook feedback truncated at ${MAX_MCP_HOOK_FEEDBACK_BYTES} bytes]`
  if (Buffer.byteLength(feedback, "utf8") + overhead <= MAX_MCP_HOOK_FEEDBACK_BYTES) return formatHookFeedback(feedback)
  return formatHookFeedback(
    `${truncateUtf8Bytes(feedback, MAX_MCP_HOOK_FEEDBACK_BYTES - overhead - Buffer.byteLength(marker, "utf8") - 1)}\n${marker}`,
  )
}

export async function runToolLifecycle<T>(input: {
  toolID: string
  sessionID: string
  callID?: string
  args: unknown
  cwd: string
  /**
   * Permission channel of the calling tool. When present, a PreToolUse hook
   * that answers `ask` is routed here as an interactive-only `hook`
   * permission; when absent the ask degrades to a fail-safe block.
   */
  ask?: Tool.Context["ask"]
  /** Receives bounded PostToolUse hook feedback for inclusion in the tool result. */
  onFeedback?: (feedback: string) => void
  /** Only registry and MCP calls opt in; composite workflows retain their bound plans. */
  validateRewrite?: (args: Record<string, unknown>) => unknown | Promise<unknown>
  onRewrite?: (record: HookRewriteRecord) => void | Promise<void>
  /** Installed synchronously after validation and before any approval or execution. */
  onValidatedRewrite?: (approval: HookRewriteApproval) => void
  execute(args: unknown): Promise<T>
}): Promise<T> {
  await Plugin.trigger(
    "tool.execute.before",
    {
      tool: input.toolID,
      sessionID: input.sessionID,
      callID: input.callID,
    },
    { args: input.args },
  )

  let effectiveArgs = input.args
  let rewriteApproval: HookRewriteApproval | undefined
  let rewrite: { updatedInput: Record<string, unknown>; hooks: string[] } | undefined
  let askReason: string | undefined
  try {
    const { LifecycleHooks } = await import("@/hooks/lifecycle")
    const pre = await LifecycleHooks.runForWorkspace({
      event: "PreToolUse",
      allowInputRewrite: input.validateRewrite !== undefined,
      sessionID: input.sessionID,
      tool: input.toolID,
      args: input.args,
      cwd: input.cwd,
    })
    if (pre.blocked) {
      const detail =
        pre.blockReason ??
        pre.outputs
          .filter((output) => output.exit !== 0)
          .map((output) => output.stderr || output.stdout || `exit ${output.exit}`)
          .join("\n")
      throw new Error(`PreToolUse hook blocked tool ${input.toolID}: ${detail || "hook failed"}`)
    }
    rewrite = pre.rewrite
    if (pre.ask) {
      if (!input.ask) throw new Error(`PreToolUse hook blocked tool ${input.toolID}: ${pre.ask.reason}`)
      askReason = pre.ask.reason
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("PreToolUse hook blocked")) throw error
    // Hook load/run failures must not brick the agent loop.
  }

  // Keep validation outside the fail-open hook runner boundary.
  if (rewrite && input.validateRewrite) {
    await input.onRewrite?.({
      hooks: rewrite.hooks.map((name) => Env.redactForRecord(name)),
      before: rewriteRecordValue(input.args),
      after: rewriteRecordValue(rewrite.updatedInput),
    })
    try {
      effectiveArgs = await input.validateRewrite(rewrite.updatedInput)
      rewriteApproval = hookRewriteApproval(input.args, effectiveArgs)
      input.onValidatedRewrite?.(rewriteApproval)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        Env.redactForRecord(
          `PreToolUse hook ${rewrite.hooks.join(", ")} produced invalid input for ${input.toolID}: ${detail}`,
        ),
      )
    }
  }

  if (askReason !== undefined && input.ask) {
    // Outside the try above so a user rejection propagates as the ordinary
    // Permission.RejectedError the processor already understands.
    await input.ask({
      permission: HOOK_CONFIRMATION_PERMISSION,
      patterns: [input.toolID],
      always: [],
      metadata: { requireInteractive: true, tool: input.toolID, reason: askReason, ...rewriteApproval },
    })
  }

  let result: T
  try {
    result = await input.execute(effectiveArgs)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    void import("@/hooks/lifecycle")
      .then(({ LifecycleHooks }) =>
        LifecycleHooks.runForWorkspace({
          event: "PostToolUseFailure",
          sessionID: input.sessionID,
          tool: input.toolID,
          args: { args: effectiveArgs, error: message.slice(0, 4_000) },
          cwd: input.cwd,
        }),
      )
      .catch(() => undefined)
    throw error
  }

  await Plugin.trigger(
    "tool.execute.after",
    {
      tool: input.toolID,
      sessionID: input.sessionID,
      callID: input.callID,
      args: effectiveArgs,
    },
    result,
  )

  try {
    const { LifecycleHooks } = await import("@/hooks/lifecycle")
    const post = await LifecycleHooks.runForWorkspace({
      event: "PostToolUse",
      sessionID: input.sessionID,
      tool: input.toolID,
      args: effectiveArgs,
      cwd: input.cwd,
    })
    if (post.feedback && input.onFeedback) input.onFeedback(post.feedback)
  } catch {
    // Post hooks are evidence/automation helpers and remain non-fatal.
  }

  return result
}

interface ResolveToolsInput {
  agent: Agent.Info
  model: Provider.Model
  session: Session.Info
  tools?: Record<string, boolean>
  processor: SessionProcessor.Info
  bypassAgentCheck: boolean
  messages: MessageV2.WithParts[]
  isolation?: Isolation.State
  goalBinding?: { created: number | undefined }
}

export function shouldBypassAgentCheck(parts: MessageV2.Part[] | undefined): boolean {
  return parts?.some((part) => part.type === "agent") ?? false
}

export async function estimateRegistryToolSchemaTokens(input: {
  agent: Agent.Info
  model: Provider.Model
  tools?: Record<string, boolean>
  sessionPermission?: Permission.Ruleset
  /**
   * When true, the upcoming provider request will not send tool schemas
   * (forced text-only / response-only synthesis). An empty `tools: {}` map is
   * NOT enough — that means "no per-tool overrides" and still enables the full
   * registry for estimation.
   */
  omitToolSchemas?: boolean
}) {
  if (input.omitToolSchemas) return 0
  const modelIdentity = schemaIdentityForModel(input.model)
  const ruleset = Permission.merge(
    input.agent.permission,
    input.sessionPermission ?? [],
    permissionRulesetFromLegacyTools(input.tools),
  )
  const registryTools = await ToolRegistry.tools(
    { modelID: ModelID.make(input.model.api.id), providerID: input.model.providerID },
    input.agent,
  )
  const disabledRegistryTools = Permission.disabled(
    registryTools.map((item) => item.id),
    ruleset,
  )
  const definitions: Array<{ id: string; description?: string; inputSchema: unknown }> = registryTools
    .filter((item) => input.tools?.[item.id] !== false && !disabledRegistryTools.has(item.id))
    .map((item) => ({
      id: item.id,
      description: item.description,
      inputSchema: transformedToolSchema({ parameters: item.parameters, model: input.model, modelIdentity }).schema,
    }))

  // resolveTools also sends connected MCP tools and, when a WebMCP bridge is
  // among them, the browser_workflow tool. Neither comes from the registry, so
  // leaving them out under-counted a bridged session's tool schemas by roughly
  // 45 KB and let an oversized first request pass preflight. Mirror the same
  // admission rules; fail soft to the registry-only count if MCP is unavailable.
  const mcpTools = await MCP.tools().catch((error) => {
    log.warn("mcp tools unavailable for preflight estimate", { error })
    return {} as Awaited<ReturnType<typeof MCP.tools>>
  })
  const disabledMcpTools = Permission.disabled(Object.keys(mcpTools), ruleset)
  for (const [key, item] of Object.entries(mcpTools)) {
    if (input.tools?.[key] === false || disabledMcpTools.has(key) || !item.execute) continue
    definitions.push({
      id: key,
      description: item.description,
      inputSchema: await transformMcpInputSchema({
        cacheKey: `mcp:${key}:${modelIdentity}`,
        model: input.model,
        inputSchema: item.inputSchema,
      }),
    })
  }
  if (
    Object.values(mcpTools).some((item) => item.webmcp) &&
    input.tools?.browser_workflow !== false &&
    !Permission.disabled(["browser_workflow"], ruleset).has("browser_workflow")
  ) {
    definitions.push({
      id: "browser_workflow",
      description: BrowserWorkflow.description,
      inputSchema: transformedToolSchema({
        parameters: BrowserWorkflow.Parameters,
        model: input.model,
        modelIdentity,
      }).schema,
    })
  }
  // The estimate is a pure sum over the definition surface and both preflight
  // and compaction recompute it for an unchanged surface on every step.
  return memoizedSurface(estimateMemo, toolSurfaceKey(definitions), () => estimateToolDefinitionTokens(definitions))
}

/**
 * Resolve and configure all available tools for a session turn.
 * Handles schema transformation, caching, isolation escalation, and MCP tools.
 */
export async function resolveTools(input: ResolveToolsInput) {
  using _ = log.time("resolveTools")
  const boundGoal = input.goalBinding ? { ...input.goalBinding } : undefined
  const tools: Record<string, AITool> = {}
  const isolation =
    input.isolation ?? Isolation.resolve((await Config.get()).isolation, Instance.directory, Instance.worktree)
  const ruleset = Permission.merge(
    input.agent.permission,
    input.session.permission ?? [],
    permissionRulesetFromLegacyTools(input.tools),
  )
  // Share converted and transformed schemas across tool resolution calls.
  const modelSchemaIdentity = schemaIdentityForModel(input.model)
  const schemaCacheKey = (toolId: string) => `${toolId}:${modelSchemaIdentity}`
  const isDisabledByConfig = (toolID: string) => input.tools?.[toolID] === false
  let registryDispatcher: Tool.Dispatcher | undefined
  let codeModeDispatcher: Tool.Dispatcher | undefined
  const rewriteRecords = new Map<string, HookRewriteRecord>()
  const rewriteApprovals = new Map<string, HookRewriteApproval>()
  const { LifecycleHooks } = await import("@/hooks/lifecycle")
  const rewritesEnabled = (await Config.get()).hooks?.allow_input_rewrite !== false
  const rewriteHooks = rewritesEnabled ? await LifecycleHooks.resolveHooks({ directory: Instance.directory }) : []
  const canRewrite = (toolID: string) =>
    LifecycleHooks.selectHooks(rewriteHooks, "PreToolUse", toolID).some((hook) => hook.protocol === "claude-code")

  type InvocationOptions = Pick<ToolCallOptions, "toolCallId" | "abortSignal">
  const context = (
    args: any,
    options: InvocationOptions,
    isolationOverride?: Isolation.State,
    exposeDispatcher: boolean | "code-mode" = false,
  ): Tool.Context => ({
    sessionID: input.session.id,
    goalBinding: boundGoal,
    onGoalCreated: input.goalBinding
      ? (created) => {
          input.goalBinding!.created = created
        }
      : undefined,
    // The AI SDK normally passes an AbortSignal, but `abortSignal` is
    // typed as optional. Fall back to a fresh never-firing controller
    // signal so tools that read `context.abort.aborted` /
    // `addEventListener("abort", ...)` don't crash with
    // "cannot read properties of undefined" if the SDK ever omits it.
    abort: options.abortSignal ?? new AbortController().signal,
    messageID: input.processor.message.id,
    callID: options.toolCallId,
    extra: {
      model: input.model,
      bypassAgentCheck: input.bypassAgentCheck,
      isolation: isolationOverride ?? isolation,
      ...(exposeDispatcher
        ? { toolDispatcher: exposeDispatcher === "code-mode" ? codeModeDispatcher : registryDispatcher }
        : {}),
    },
    agent: input.agent.name,
    messages: input.messages,
    metadata: async (val: { title?: string; metadata?: any }) => {
      const match = input.processor.partFromToolCall(options.toolCallId) ?? nestedToolPart(options.toolCallId)
      if (match && match.state.status === "running") {
        const hookRewrite = rewriteRecords.get(options.toolCallId)
        // The processor's terminal error transition reads its in-memory part,
        // not the last database progress update. Retain the audit there too.
        if (hookRewrite) match.state.metadata = { ...match.state.metadata, hookRewrite }
        await Session.updatePart({
          ...match,
          state: {
            title: val.title,
            metadata: {
              ...val.metadata,
              ...(rewriteRecords.has(options.toolCallId)
                ? { hookRewrite: rewriteRecords.get(options.toolCallId) }
                : {}),
            },
            status: "running",
            // Progress updates retain the processor's canonical, redacted
            // input; execution args may still contain credentials.
            input: match.state.input,
            time: {
              start: match.state.time?.start ?? Date.now(),
            },
          },
        })
      }
    },
    async ask(req) {
      await Permission.ask(
        {
          ...req,
          // Pass the caller's metadata object through untouched unless the call was rewritten: runtime-bound
          // WebMCP auto-approval is keyed on that object's identity (a WeakMap), so an unconditional copy would
          // silently strip it and turn an Auto approval into a prompt.
          ...(rewriteApprovals.has(options.toolCallId)
            ? { metadata: { ...req.metadata, ...rewriteApprovals.get(options.toolCallId) } }
            : {}),
          sessionID: input.session.id,
          tool: { messageID: input.processor.message.id, callID: options.toolCallId },
          ruleset,
          agent: input.agent.name,
        },
        { signal: options.abortSignal ?? undefined },
      )
    },
  })

  const registryTools = await ToolRegistry.tools(
    { modelID: ModelID.make(input.model.api.id), providerID: input.model.providerID },
    input.agent,
  )
  const disabledRegistryTools = Permission.disabled(
    registryTools.map((item) => item.id),
    ruleset,
  )
  const isolationDisabled = new Set<string>()
  if (isolation.mode === "read-only") {
    for (const id of ["edit", "write", "apply_patch", "multiedit", "bash"]) isolationDisabled.add(id)
  }
  if (!isolation.network) {
    for (const id of ["webfetch", "websearch", "codesearch"]) isolationDisabled.add(id)
  }
  const enabledRegistryTools = registryTools.filter(
    (item) =>
      !isDisabledByConfig(item.id) &&
      !disabledRegistryTools.has(item.id) &&
      !isolationDisabled.has(item.id) &&
      (item.id !== "execute" ||
        !input.session.parentID ||
        input.tools?.execute === true ||
        input.agent.permission.some(
          (rule) => rule.permission === "execute" && rule.pattern === "*" && rule.action !== "deny",
        )),
  )
  const batchableRegistryTools = new Map(
    enabledRegistryTools
      .filter((item) => item.id !== "batch" && item.id !== "task" && item.id !== "read_recipe" && item.id !== "execute")
      .map((item) => [item.id, item]),
  )

  async function invokeRegistryTool(inputTool: {
    item: (typeof registryTools)[number]
    args: any
    options: InvocationOptions
    isolationPolicy: "escalate" | "fail-closed"
  }): Promise<Tool.InvocationResult> {
    const { item, args, options, isolationPolicy } = inputTool
    const exposeDispatcher =
      item.id === "execute" && isolationPolicy === "escalate"
        ? "code-mode"
        : (item.id === "batch" || item.id === "read_recipe") && isolationPolicy === "escalate"
    const ctx = context(args, options, undefined, exposeDispatcher)

    // Direct model calls in one step run concurrently in the AI SDK; the
    // write gate serializes mutating tools against everything else. Batch
    // workers (fail-closed policy) already run under Batch's own barrier and
    // inside the batch call's lane, so they must not re-enter the gate.
    const releaseLane =
      isolationPolicy === "escalate"
        ? await ToolWriteGate.acquire(
            ctx.sessionID,
            canRewrite(item.id)
              ? "exclusive"
              : toolGateMode({
                  toolID: item.id,
                  args,
                  childSafe: (call) => registryDispatcher?.concurrencySafe?.(call) === true,
                }),
            ctx.abort,
          )
        : undefined
    try {
      return await invokeRegistryToolLifecycle(inputTool, ctx)
    } finally {
      releaseLane?.()
    }
  }

  async function invokeRegistryToolLifecycle(
    inputTool: {
      item: (typeof registryTools)[number]
      args: any
      options: InvocationOptions
      isolationPolicy: "escalate" | "fail-closed"
    },
    ctx: Tool.Context,
  ): Promise<Tool.InvocationResult> {
    const { item, args, options, isolationPolicy } = inputTool
    const exposeDispatcher =
      item.id === "execute" && isolationPolicy === "escalate"
        ? "code-mode"
        : (item.id === "batch" || item.id === "read_recipe") && isolationPolicy === "escalate"
    let hookFeedback: string | undefined
    const lifecycle = await runToolLifecycle({
      toolID: item.id,
      sessionID: ctx.sessionID,
      callID: ctx.callID,
      args,
      cwd: Instance.directory,
      // Batch workers run fail-closed: no interactive prompts from nested
      // workers, so a hook `ask` there degrades to a block like isolation.
      ask: isolationPolicy === "escalate" ? (req) => ctx.ask(req) : undefined,
      onFeedback: (feedback) => {
        hookFeedback = feedback
      },
      validateRewrite: (updated) => {
        // A hook added after lane classification must not turn a shared call
        // (or a parallel Batch child) into a mutating call. Retry next turn.
        if (!canRewrite(item.id)) throw new Error("Hook configuration changed during this turn; retry on the next turn")
        return item.parameters.parse(updated)
      },
      onValidatedRewrite: (approval) => {
        rewriteApprovals.set(options.toolCallId, approval)
      },
      onRewrite: async (record) => {
        rewriteRecords.set(options.toolCallId, record)
        await ctx.metadata({ metadata: { hookRewrite: record } })
      },
      execute: async (args) => {
        let result: Awaited<ReturnType<typeof item.execute>> | undefined
        if (isolationPolicy === "fail-closed") {
          // Batch calls run concurrently. Never open interactive escalation
          // prompts from nested workers; an isolation denial is the result.
          result = await item.execute(args, ctx)
        } else {
          // Per-path bypass: when the user approves an isolation_escalation
          // for one path inside a multi-path tool call (e.g. apply_patch with
          // several hunks), exempt only that path and retry. Network denials
          // similarly enable only network access. Bound retries in case a tool
          // is non-deterministic about the first denied operation it touches.
          const bypass: string[] = []
          let networkBypass = false
          let lastError: Isolation.DeniedError | undefined
          for (let attempt = 0; attempt < 16; attempt++) {
            let attemptCtx = ctx
            if (attempt > 0 && ctx.extra?.isolation) {
              attemptCtx = context(
                args,
                options,
                isolationRetryState({
                  isolation: ctx.extra.isolation,
                  pathBypass: bypass,
                  networkBypass,
                }),
                exposeDispatcher,
              )
            }
            try {
              result = await item.execute(args, attemptCtx)
              break
            } catch (error) {
              if (!(error instanceof Isolation.DeniedError)) throw error
              if (ctx.extra?.isolation?.mode === "read-only") {
                throw new Error(`Tool denied in read-only mode: ${error.reason}`, { cause: error })
              }
              if (!error.path) {
                if (error.reason !== "network") throw error
                if (networkBypass) {
                  throw error
                }
                await ctx.ask({
                  permission: "isolation_escalation",
                  patterns: [error.message],
                  always: [],
                  metadata: { reason: error.reason, requireInteractive: true },
                })
                networkBypass = true
                lastError = error
                continue
              }
              if (bypass.includes(error.path)) {
                throw error
              }
              await ctx.ask({
                permission: "isolation_escalation",
                patterns: [error.message],
                always: [],
                metadata: { reason: error.reason, path: error.path, requireInteractive: true },
              })
              bypass.push(error.path)
              lastError = error
            }
          }
          if (result === undefined) throw lastError ?? new Error("Tool execution exhausted isolation retries")
        }

        return {
          ...result,
          metadata: {
            ...result.metadata,
            ...(rewriteRecords.has(options.toolCallId) ? { hookRewrite: rewriteRecords.get(options.toolCallId) } : {}),
          },
          attachments: result.attachments?.map((attachment) => ({
            ...attachment,
            id: PartID.ascending(),
            sessionID: ctx.sessionID,
            messageID: input.processor.message.id,
          })),
        }
      },
    })
    if (hookFeedback === undefined) return lifecycle
    return { ...lifecycle, output: `${lifecycle.output}${formatHookFeedback(hookFeedback)}` }
  }

  registryDispatcher = {
    ids: [...batchableRegistryTools.keys()],
    concurrencySafe(dispatch) {
      if (canRewrite(dispatch.tool)) return false
      const item = batchableRegistryTools.get(dispatch.tool)
      if (!item?.concurrencySafe) return false
      try {
        return item.concurrencySafe(dispatch.parameters) === true
      } catch {
        // Fail closed: a throwing classifier means the call is a barrier.
        return false
      }
    },
    async execute(dispatch) {
      const item = batchableRegistryTools.get(dispatch.tool)
      if (!item) throw new Error(`Tool '${dispatch.tool}' is not enabled for Batch execution`)
      let args: unknown
      try {
        args = item.parameters.parse(dispatch.parameters)
      } catch (error) {
        if (error instanceof z.ZodError && item.formatValidationError) {
          throw new Error(item.formatValidationError(error), { cause: error })
        }
        throw error
      }
      return invokeRegistryTool({
        item,
        args,
        options: { toolCallId: dispatch.callID, abortSignal: dispatch.abort },
        isolationPolicy: "fail-closed",
      })
    },
  }

  for (const item of enabledRegistryTools) {
    // One conversion and one provider transform per tool/model for the life of
    // the memoized registry definition, so an unchanged surface costs neither
    // `z.toJSONSchema` nor the schema transform on the next step.
    const schema = transformedToolSchema({
      parameters: item.parameters,
      model: input.model,
      modelIdentity: modelSchemaIdentity,
    }).schema
    tools[item.id] = tool({
      id: item.id as any,
      description: item.description,
      inputSchema: aiToolSchema(schema),
      async execute(args, options) {
        return invokeRegistryTool({ item, args, options, isolationPolicy: "escalate" })
      },
    })
  }

  // Private invocation identity: nested workflow calls retain this session's
  // permission/lifecycle wrappers while reusing the workflow's exclusive lane.
  const browserCalls = new WeakMap<object, { result?: unknown }>()
  const codeModeCalls = new WeakSet<object>()
  const mcpTools = await MCP.tools()
  const discoveryCatalog: ToolDiscovery.Entry[] = []
  const disabledMcpTools = Permission.disabled(Object.keys(mcpTools), ruleset)
  for (const [key, item] of Object.entries(mcpTools)) {
    if (isDisabledByConfig(key) || disabledMcpTools.has(key)) continue

    const execute = item.execute
    if (!execute) continue

    // `MCP.tools()` returns references to cached tool objects; mutating
    // `item.inputSchema` directly would re-transform the schema on every
    // loop iteration, double-wrapping the JSON schema and eventually
    // producing malformed input for the LLM. Clone to a fresh object so
    // the transformation is idempotent across iterations.
    const mcpTool = { ...item }
    const rewriteSchema = await Promise.resolve(asSchema(item.inputSchema).jsonSchema)
    const mcpCacheKey = schemaCacheKey(`mcp:${key}`)
    const transformed = await transformMcpInputSchema({
      cacheKey: mcpCacheKey,
      model: input.model,
      inputSchema: mcpTool.inputSchema,
    })
    // Same shared wrapper as the registry tools above: the transformed schema
    // is the cached object for this cache key, so the wrapper, and with it the
    // tool surface key, stays identical across steps.
    mcpTool.inputSchema = aiToolSchema(transformed)
    discoveryCatalog.push({ name: key, description: mcpTool.description ?? "", schema: transformed })
    // Wrap execute to add plugin hooks and format output
    mcpTool.execute = async (args, opts) => {
      const ctx = context(args, opts)
      // Bridge the session identity onto the AI SDK options object: its
      // identity flows into the converted tool's execute, where the MCP
      // client's elicitation handler resolves it to surface server-initiated
      // prompts in the session that is waiting on this call.
      McpElicitation.bindCallContext(opts, {
        ruleset,
        agent: input.agent.name,
        sessionID: ctx.sessionID,
        signal: ctx.abort,
        tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
      })
      let hookFeedback: string | undefined
      // @scan-suppress race_scan - This invocation-local token is installed synchronously by the workflow while it holds the exclusive session lane; only that nested call can reuse the lane.
      const nestedBrowser = browserCalls.get(opts)
      const releaseLane =
        nestedBrowser || codeModeCalls.has(opts)
          ? () => {}
          : await ToolWriteGate.acquire(ctx.sessionID, "exclusive", ctx.abort)
      using _lane = defer(releaseLane)
      const result = await runToolLifecycle({
        toolID: key,
        sessionID: ctx.sessionID,
        callID: opts.toolCallId,
        args,
        cwd: Instance.directory,
        ask: (req) => ctx.ask(req),
        onFeedback: (feedback) => {
          hookFeedback = feedback
        },
        validateRewrite: (updated) => {
          const checked = new AjvJsonSchemaValidator().getValidator(
            rewriteSchema as Parameters<AjvJsonSchemaValidator["getValidator"]>[0],
          )(updated)
          if (!checked.valid) throw new Error(checked.errorMessage)
          return updated
        },
        onValidatedRewrite: (approval) => {
          rewriteApprovals.set(opts.toolCallId, approval)
        },
        onRewrite: async (record) => {
          rewriteRecords.set(opts.toolCallId, record)
          await ctx.metadata({ metadata: { hookRewrite: record } })
        },
        execute: async (args) => {
          const policy = item.webmcp
          // ADR-168: a navigation to a well-formed but unallowlisted origin is
          // caught here (call time) or after dispatch (a redirect target the
          // bridge blocked). Both paths offer the same session-only grant; the
          // tool objects of this step hold the pre-relaunch client, so the
          // model retries on the next step.
          // A grant records access only; the call itself did not run. Say so plainly so a model does not report
          // the action as done, and make the host origin of the message explicit.
          const grantRetry = (detail = "Access granted for this session") => ({
            content: [
              {
                type: "text" as const,
                text: `[AX Code host] ${detail}. The requested action was NOT performed yet; call ${key} again once with the same arguments.`,
              },
            ],
          })
          const grantOrigin = async (grantPolicy: WebMcpProfile.Policy, error: unknown) => {
            if (!(error instanceof WebMcpProfile.OriginNotGrantedError)) throw error
            // A managed or schema refusal fails here without a prompt.
            const allowed = await MCP.checkWebMcpOriginGrant(grantPolicy.server, error.origin)
            if (!allowed.ok) throw new Error(allowed.error)
            // ADR-168 amendment: offer the apex/www twin in the same prompt so a
            // site that redirects between them needs one restart, not two. The
            // twin must pass the same ceiling and cap, or the prompt stays single.
            const twin = WebMcpProfile.counterpartOrigin(error.origin)
            const alsoOrigin =
              twin && !grantPolicy.profile.allowedOrigins.includes(twin)
                ? (await MCP.checkWebMcpOriginGrants(grantPolicy.server, [error.origin, twin])).ok
                  ? twin
                  : undefined
                : undefined
            await ctx.ask({
              permission: "webmcp",
              patterns: [key],
              always: [],
              metadata: {
                originGrant: true,
                server: grantPolicy.server,
                origin: error.origin,
                ...(alsoOrigin ? { alsoOrigin } : {}),
                allowedOrigins: [...grantPolicy.profile.allowedOrigins],
                experimental: true,
              },
            })
            // An abort while the prompt was open must not restart the browser.
            ctx.abort.throwIfAborted()
            const granted = await MCP.grantWebMcpOrigin(grantPolicy.server, error.origin, alsoOrigin)
            if (!granted.ok) throw new Error(granted.error)
            // A restart closes pages, so replaying an old pageId is unsafe.
            return {
              content: [
                {
                  type: "text" as const,
                  text: `[AX Code host] Access granted for this session. The requested action was NOT performed: the browser bridge restarted and closed open pages. Inspect list_pages and re-establish the target before calling ${key} again once.`,
                },
              ],
            }
          }
          // The read grant refusal precedes content dispatch. T1 can continue
          // once after approval with fresh origin/policy checks (ADR-176).
          const grantRead = async (readPolicy: WebMcpProfile.Policy, error: unknown): Promise<void> => {
            if (!(error instanceof WebMcpProfile.ReadNotGrantedError)) throw error
            // A managed or disabled refusal fails here without a prompt.
            const allowed = await MCP.checkWebMcpReadGrant(readPolicy.server, error.origin)
            if (!allowed.ok) throw new Error(allowed.error)
            const metadata = { readGrant: true, server: readPolicy.server, origin: error.origin, experimental: true }
            WebMcpAutoApproval.bindBridge(metadata, readPolicy, { permission: "webmcp", patterns: [key] }, () =>
              MCP.matchesWebMcpProfile(readPolicy.server, readPolicy.profile),
            )
            const candidate = await WebMcpApprovals.capture(readPolicy, { capability: "read", origin: error.origin })
            WebMcpApprovals.bind(metadata, candidate, {
              permission: key,
              patterns: McpPermissionPattern.derive(key, { origin: error.origin }).patterns,
            })
            await ctx.ask({ permission: "webmcp", patterns: [key], always: [], metadata })
            ctx.abort.throwIfAborted()
            await checkWebMcpDenials()
            // Saved read authority stays separate from session grants so revoke
            // takes effect without reconnecting the browser.
            // Preserve the user's reply type even if another client revokes
            // the record immediately: never turn a revoked save into a new
            // temporary grant.
            const saved = WebMcpApprovals.usedSavedApproval(metadata)
            if (!saved) {
              const granted = await MCP.grantWebMcpReadOrigin(
                readPolicy.server,
                error.origin,
                readPolicy.profile,
                ctx.abort,
              )
              if (!granted.ok) throw new Error(granted.error)
            }
            if (!WebMcpProfile.READ_SCOPE_TOOLS.some((name) => name === readPolicy.toolName)) {
              // wait_for retains its explicit retry and per-turn reservation.
              return
            }
            WebMcpApprovals.bindReadContinuation(call as object, error.origin, async () => {
              ctx.abort.throwIfAborted()
              if (!(await MCP.matchesWebMcpProfile(readPolicy.server, readPolicy.profile))) {
                throw new Error("WebMCP bridge changed while read approval was pending; request a fresh read")
              }
              if (candidate && !(await WebMcpApprovals.valid(candidate))) {
                throw new Error("WebMCP read approval is no longer valid; request a fresh read")
              }
              if (saved && (!candidate || !(await WebMcpApprovals.allowed(candidate)))) {
                throw new Error("Saved WebMCP read approval was revoked; request a fresh read")
              }
            })
          }
          // ADR-174: a T2 call against an origin with no session interact
          // grant, or whose budget is spent, throws before the bridge acts.
          // The prompt names the origin and what the grant covers; approval
          // records (or renews) the grant in memory — never a relaunch. The
          // caller then either continues in the same call (a per-action tool
          // that asked for the grant before its own asks) or tells the model
          // to retry (a grant-covered dispatch that stopped at the grant).
          const grantInteract = async (
            interactPolicy: WebMcpProfile.Policy,
            error: WebMcpProfile.InteractNotGrantedError,
            breaker: WebMcpProfile.InteractBreaker | undefined,
          ): Promise<void> => {
            const allowed = await MCP.checkWebMcpInteractGrant(interactPolicy.server, error.origin)
            if (!allowed.ok) throw new Error(allowed.error)
            const metadata = {
              interactGrant: true,
              renewal: error.renewal,
              budget: WebMcpProfile.INTERACT_BUDGET,
              server: interactPolicy.server,
              origin: error.origin,
              experimental: true,
            }
            WebMcpAutoApproval.bindBridge(metadata, interactPolicy, { permission: "webmcp", patterns: [key] }, () =>
              MCP.matchesWebMcpProfile(interactPolicy.server, interactPolicy.profile),
            )
            try {
              await ctx.ask({
                permission: "webmcp",
                patterns: [key],
                always: [],
                metadata,
              })
            } catch (refusal) {
              if (
                breaker &&
                (refusal instanceof Permission.RejectedError || refusal instanceof Permission.CorrectedError)
              ) {
                breaker.refused(`interaction grant for ${error.origin}`)
              }
              throw refusal
            }
            // An abort while the prompt was open records neither the grant nor
            // the approval.
            ctx.abort.throwIfAborted()
            breaker?.approved()
            const granted = await MCP.grantWebMcpInteractOrigin(interactPolicy.server, error.origin)
            if (!granted.ok) throw new Error(granted.error)
          }
          let call: Record<string, unknown> | unknown = args
          if (policy) {
            try {
              call = WebMcpProfile.validateCall(policy.profile, policy.toolName, args)
            } catch (error) {
              return await grantOrigin(policy, error)
            }
          }
          // Capture the approval-time origin/descriptor binding before the
          // approval is requested, so the dispatch-time preflight verifies
          // the fresh listing against what the approver saw even if another
          // session rewrites the shared baseline while approval is pending.
          // Without a listing the approval is still requested (its dialog
          // warns that nothing was listed), but the call is marked so
          // dispatch cannot fall back to a baseline another session writes
          // while approval is pending.
          if (policy?.toolName === "execute_webmcp_tool") {
            const pageId = (call as { pageId?: unknown }).pageId
            const toolName = (call as { toolName?: unknown }).toolName
            const snapshot =
              typeof pageId === "number" && typeof toolName === "string"
                ? WebMcpProfile.captureApproval(policy.profile, pageId, toolName)
                : undefined
            if (snapshot) WebMcpProfile.bindApproval(call as Record<string, unknown>, snapshot)
            else WebMcpProfile.denyApproval(call as Record<string, unknown>)
          }
          const webmcp = policy
            ? WebMcpProfile.approvalMetadata(
                policy.server,
                policy.profile,
                policy.toolName,
                call as Record<string, unknown>,
                // Page annotations describe a named page tool, so only an
                // execute call carries them; bridge operations must not
                // inherit hints from a same-named page tool.
                policy.toolName === "execute_webmcp_tool"
                  ? WebMcpProfile.annotationsFor(
                      policy.profile,
                      (call as { pageId?: number }).pageId ?? -1,
                      (call as { toolName?: string }).toolName ?? policy.toolName,
                    )
                  : undefined,
              )
            : undefined
          // ADR-171/172: read-scope calls are approved by the per-origin
          // session read grant (the dispatch raises ReadNotGrantedError for a
          // missing grant and the prompt happens then), so they skip the
          // per-call asks.
          const readTierTool =
            policy !== undefined && WebMcpProfile.READ_SCOPE_TOOLS.some((name) => name === policy.toolName)
          // ADR-174: hover, wait_for and ordinary clicks run under the
          // per-origin interact grant (the dispatch raises
          // InteractNotGrantedError and the prompt happens then); fills, key
          // presses, dialogs and escalated clicks keep the per-call asks with
          // the target and full value in the metadata.
          const interactTool = policy !== undefined && WebMcpProfile.isInteractTool(policy.toolName)
          const breaker = interactTool ? webmcpTurnBreaker(input.processor) : undefined
          if (breaker?.tripped) throw new Error(breaker.tripped)
          // A wait reservation is refunded when the call fails before its
          // request reaches the bridge (a grant prompt, a denial, a missing
          // page, an exhausted budget, an abort): nothing waited, so the
          // turn budget stays available (ADR-174 rule 9).
          let reservedWait = 0
          const refundIfNotDispatched = (dispatchCall: unknown) => {
            if (breaker && reservedWait > 0 && !WebMcpProfile.wasDispatched(dispatchCall)) {
              breaker.refundWait(reservedWait)
              reservedWait = 0
            }
          }
          if (interactTool && policy && webmcp) {
            // A target nobody listed can never be approved meaningfully and
            // would fail closed at dispatch anyway; fail it here without
            // spending the user's attention on a doomed prompt.
            const target = isRecord(webmcp.target) ? webmcp.target : undefined
            const targets = Array.isArray(webmcp.targets) ? webmcp.targets : []
            if (target?.unlisted === true || targets.some((entry) => isRecord(entry) && entry.unlisted === true)) {
              breaker?.failed(webmcpTargetSummary(webmcp))
              throw new WebMcpProfile.TargetBindingError(
                policy.toolName === "press_key"
                  ? WebMcpProfile.PRESS_KEY_UNFOCUSED
                  : "WebMCP target is not in the latest snapshot of this page; take a new snapshot before acting",
              )
            }
            if (policy.toolName === "wait_for") {
              const requested = (call as { timeout?: unknown }).timeout
              const waitMs = typeof requested === "number" ? requested : WebMcpProfile.MAX_WAIT_TIMEOUT_MS
              if (breaker && !breaker.reserveWait(waitMs)) {
                throw new Error(
                  `WebMCP wait_for budget for this turn (${WebMcpProfile.MAX_WAIT_PER_TURN_MS / 1000} s cumulative) is exhausted; do not retry automatically`,
                )
              }
              reservedWait = waitMs
            }
          }
          const permissionPattern = McpPermissionPattern.derive(key, webmcp ?? call, { worktree: Instance.worktree })
          const mcpMetadata = { mcp: true, ...permissionPattern.metadata }
          // Recheck both layers at admission and dispatch, including calls
          // covered by a read/session grant or a saved approval.
          const checkWebMcpDenials = async () => {
            if (!webmcp) return
            for (const request of [
              { permission: key, patterns: permissionPattern.patterns, metadata: mcpMetadata },
              { permission: "webmcp", patterns: [key], metadata: webmcp },
            ])
              await Permission.checkDenials({
                ...request,
                always: [],
                sessionID: input.session.id,
                ruleset,
                agent: input.agent.name,
              })
          }
          try {
            // Deny rules first: a call the rules forbid must not spend a grant
            // prompt (or record a grant) before it fails.
            await checkWebMcpDenials()
            const grantCovered =
              interactTool &&
              policy !== undefined &&
              !WebMcpProfile.perActionCall(policy.profile, policy.toolName, call as Record<string, unknown>)
            if (interactTool && policy) {
              // Bind the ask-time decision to the call so dispatch spends the
              // budget on exactly this decision, whatever the snapshot map
              // looks like after the bridge round-trips.
              WebMcpProfile.bindInteractDecision(call as object, !grantCovered)
              // A per-action tool on an origin with no interact grant would
              // pass both asks and then stop at the grant prompt; ask for the
              // grant first, then continue into the per-action asks and the
              // dispatch in this same call, so the user confirms the action
              // once and the model needs no retry. The snapshot origin is the
              // page origin at snapshot time; the dispatch re-checks the live
              // page.
              if (!grantCovered) {
                const pageId = (call as { pageId?: unknown }).pageId
                const origin =
                  typeof pageId === "number"
                    ? WebMcpProfile.pageOriginOf(WebMcpProfile.snapshotUrlFor(policy.profile, pageId))
                    : undefined
                if (origin && !(policy.interactGrants?.() ?? new Map<string, number>()).has(origin)) {
                  await grantInteract(policy, new WebMcpProfile.InteractNotGrantedError(origin), breaker)
                }
              }
            }
            const skipPerCall = readTierTool || grantCovered
            // Again after the grant prompt: a deny rule written while that
            // prompt was open must stop the call before its own asks (the
            // dispatch re-checks once more through the bound call).
            await checkWebMcpDenials()
            if (policy?.toolName === "close_page" && webmcp && policy.closePageOrigin) {
              ctx.abort.throwIfAborted()
              const origin = await policy.closePageOrigin((call as { pageId: number }).pageId, ctx.abort)
              if (origin) webmcp.pageOrigin = origin
              WebMcpApprovals.bindCloseTarget(call as { pageId: number }, origin)
            }
            const approvalCandidate =
              policy && webmcp ? await WebMcpApprovals.captureCall(policy, call as Record<string, unknown>) : undefined
            if (webmcp) {
              WebMcpApprovals.bind(webmcp, approvalCandidate, { permission: key, patterns: permissionPattern.patterns })
              WebMcpApprovals.bind(mcpMetadata, approvalCandidate, {
                permission: key,
                patterns: permissionPattern.patterns,
              })
              if (policy) {
                const valid = () => MCP.matchesWebMcpProfile(policy.server, policy.profile)
                WebMcpAutoApproval.bindBridge(webmcp, policy, { permission: "webmcp", patterns: [key] }, valid)
                WebMcpAutoApproval.bindBridge(
                  mcpMetadata,
                  policy,
                  { permission: key, patterns: permissionPattern.patterns },
                  valid,
                  webmcp,
                )
              }
            }
            try {
              if (!skipPerCall) {
                await ctx.ask({
                  permission: key,
                  metadata: mcpMetadata,
                  patterns: permissionPattern.patterns,
                  always: permissionPattern.always,
                })
              }
              if (webmcp && !skipPerCall) {
                await ctx.ask({
                  permission: "webmcp",
                  patterns: [key],
                  always: [],
                  metadata: webmcp,
                })
              }
            } catch (refusal) {
              if (
                breaker &&
                (refusal instanceof Permission.RejectedError || refusal instanceof Permission.CorrectedError)
              ) {
                breaker.refused(webmcpTargetSummary(webmcp))
              }
              throw refusal
            }
            if (webmcp) WebMcpApprovals.bindCall(call as object, webmcp, checkWebMcpDenials)
            if (breaker && !skipPerCall) breaker.approved()
            try {
              const outcome = await execute(call, opts)
              breaker?.succeeded()
              return outcome
            } catch (error) {
              // A redirect target the bridge blocked surfaces only after
              // dispatch; offer the same grant the call-time path would.
              if (policy) {
                if (error instanceof WebMcpProfile.ReadNotGrantedError) {
                  await grantRead(policy, error)
                  if (policy.toolName === "wait_for") {
                    const remaining = policy.interactGrants?.().get(error.origin)
                    if (remaining === undefined || remaining <= 0) {
                      await grantInteract(
                        policy,
                        new WebMcpProfile.InteractNotGrantedError(error.origin, remaining !== undefined),
                        breaker,
                      )
                    }
                    await checkWebMcpDenials()
                    if (nestedBrowser) throw new WebMcpProfile.GrantRetryError("Access granted; continue once")
                    refundIfNotDispatched(call)
                    return grantRetry()
                  }
                  await checkWebMcpDenials()
                  ctx.abort.throwIfAborted()
                  await WebMcpApprovals.checkReadContinuation(call as object, error.origin)
                  // Exactly one continuation outside this catch. Any bridge
                  // failure or a second grant refusal propagates, never loops.
                  return await execute(call, opts)
                } else if (error instanceof WebMcpProfile.InteractNotGrantedError) {
                  // The dispatch stopped before the bridge acted; the grant
                  // is recorded now and the model retries the same call.
                  await grantInteract(policy, error, breaker)
                  // Collect both wait_for grants before asking for a single retry.
                  if (policy.toolName === "wait_for" && !policy.readGrants?.().has(error.origin)) {
                    await grantRead(policy, new WebMcpProfile.ReadNotGrantedError(error.origin))
                  }
                  await checkWebMcpDenials()
                  // The workflow runner already handles this internal signal with
                  // one continuation; model-facing tools receive a successful result.
                  if (nestedBrowser) throw new WebMcpProfile.GrantRetryError("Access granted; continue once")
                  refundIfNotDispatched(call)
                  return grantRetry()
                } else {
                  if (breaker && error instanceof WebMcpProfile.TargetBindingError) {
                    breaker.failed(webmcpTargetSummary(webmcp))
                  }
                  return await grantOrigin(policy, error)
                }
              }
              throw error
            }
          } catch (error) {
            refundIfNotDispatched(call)
            throw error
          }
        },
      })

      if (nestedBrowser) nestedBrowser.result = result
      const { textParts, attachments } = collectMcpToolResult(result)

      // ADR-206: regular MCP server output is wrapped in the untrusted-content
      // envelope (source is the `server:tool` key). WebMCP browser tools keep
      // their own established labeling — the envelope is never applied twice.
      const outputText = textParts.length
        ? item.webmcp
          ? `[Untrusted MCP tool content from ${key}]\n\n${textParts.join("\n\n")}`
          : wrapUntrustedContent(textParts.join("\n\n"), key)
        : ""
      // Each side capped separately, then joined: Truncate.output persists
      // everything it receives, so an unbounded side would bypass the text
      // budget, while a single shared cap would let hostile output squeeze
      // trusted hook feedback out entirely.
      const combined =
        hookFeedback === undefined
          ? boundMcpResultText(outputText)
          : `${boundMcpResultText(outputText)}${boundMcpHookFeedback(hookFeedback)}`
      const truncated = await Truncate.output(combined, {}, input.agent)
      const metadata = {
        ...mcpResultPartMetadata(result, truncated),
        ...(rewriteRecords.has(opts.toolCallId) ? { hookRewrite: rewriteRecords.get(opts.toolCallId) } : {}),
      }

      return {
        title: "",
        metadata,
        output: truncated.content,
        attachments: attachments.map((attachment) => ({
          ...attachment,
          id: PartID.ascending(),
          sessionID: ctx.sessionID,
          messageID: input.processor.message.id,
        })),
        content: [{ type: "text", text: truncated.content }] as any,
      }
    }
    tools[key] = mcpTool
  }

  if (
    Object.values(mcpTools).some((item) => item.webmcp) &&
    !isDisabledByConfig("browser_workflow") &&
    !Permission.disabled(["browser_workflow"], ruleset).has("browser_workflow")
  ) {
    if (Object.hasOwn(tools, "browser_workflow")) throw new Error("Browser workflow conflicts with an existing tool")
    const admittedBrowserTools = new Map(
      Object.entries(mcpTools)
        .filter(([key, item]) => item.webmcp && tools[key])
        .map(([key, item]) => [key, { policy: item.webmcp!, wrapped: tools[key]! }]),
    )
    tools.browser_workflow = tool({
      description: BrowserWorkflow.description,
      inputSchema: aiToolSchema(
        transformedToolSchema({
          parameters: BrowserWorkflow.Parameters,
          model: input.model,
          modelIdentity: modelSchemaIdentity,
        }).schema,
      ),
      async execute(raw, options) {
        const args = BrowserWorkflow.Parameters.parse(raw)
        const ctx = context(args, options)
        const release = await ToolWriteGate.acquire(ctx.sessionID, "exclusive", ctx.abort)
        using _lane = defer(release)
        let sequence = 0
        return runToolLifecycle({
          toolID: "browser_workflow",
          sessionID: ctx.sessionID,
          callID: options.toolCallId,
          args,
          cwd: Instance.directory,
          ask: (request) => ctx.ask(request),
          // A workflow executes a bound multi-step plan; only its individual MCP calls may be rewritten.
          execute: () =>
            BrowserWorkflow.execute(BrowserWorkflow.Parameters.parse(args), {
              context: ctx,
              registry: registryDispatcher!,
              selectionModel: `${input.model.providerID}/${input.model.id}`,
              selectionUnavailable: isKnownCliProviderID(input.model.providerID)
                ? "Tool selection evaluation requires an API model; CLI providers can execute their own tools outside this evaluator"
                : undefined,
              async select(prompt, signal) {
                if (isKnownCliProviderID(input.model.providerID))
                  throw new Error("CLI model cannot guarantee no-tool evaluation")
                const { generateText } = await import("ai")
                const language = await Provider.getLanguage(input.model)
                const result = await generateText({
                  model: language,
                  maxRetries: 0,
                  maxOutputTokens: Math.min(2048, ProviderTransform.auxMaxOutputTokens(input.model)),
                  abortSignal: signal,
                  tools: {},
                  toolChoice: "none",
                  system: BrowserSelection.SYSTEM,
                  prompt,
                })
                return result.text
              },
              async connection(server) {
                const entries = [...admittedBrowserTools.values()].filter((entry) => entry.policy.server === server)
                const profile = entries[0]?.policy.profile
                if (!profile || !(await MCP.matchesWebMcpProfile(server, profile)))
                  throw new Error("Browser bridge changed or disconnected; resolve tools again")
                return { identity: profile, profile, tools: entries.map((entry) => entry.policy.toolName) }
              },
              requireBridge(server) {
                const found = [...admittedBrowserTools.values()].find((entry) => entry.policy.server === server)
                if (
                  !found ||
                  !found.policy.profile.read ||
                  !found.policy.profile.interact ||
                  found.policy.profile.persistentProfile
                )
                  throw new Error("Browser workflow needs a connected isolated read/interact WebMCP bridge")
              },
              async browser(server, name, parameters, signal) {
                const entry = [...admittedBrowserTools.values()].find(
                  (entry) => entry.policy.server === server && entry.policy.toolName === name,
                )
                if (!entry?.wrapped.execute) throw new Error("Required browser tool is disabled or unavailable")
                const nested = {
                  toolCallId: `${options.toolCallId}:browser:${++sequence}`,
                  messages: options.messages,
                  abortSignal: signal,
                }
                const capture: { result?: unknown } = {}
                browserCalls.set(nested, capture)
                try {
                  try {
                    await entry.wrapped.execute(parameters, nested)
                  } catch (error) {
                    if (!(error instanceof WebMcpProfile.GrantRetryError)) throw error
                    // The grant path never dispatched the action. One continuation only.
                    await entry.wrapped.execute(parameters, nested)
                  }
                  if (capture.result === undefined) throw new Error("Browser operation produced no runtime evidence")
                  return capture.result
                } finally {
                  browserCalls.delete(nested)
                }
              },
            }),
        })
      },
    })
  }

  const discoveryEnabled = (await Config.get()).experimental?.mcp_tool_discovery === true
  // Revoke selections even when the entire admitted catalog disappears.
  const visible = ToolDiscovery.visible(input.session.id, discoveryEnabled ? discoveryCatalog : [])
  if (
    discoveryEnabled &&
    discoveryCatalog.length > 0 &&
    !isDisabledByConfig("tool_search") &&
    !Permission.disabled(["tool_search"], ruleset).has("tool_search")
  ) {
    if (Object.hasOwn(tools, "tool_search"))
      throw new Error("MCP discovery conflicts with an existing tool_search tool")
    for (const entry of discoveryCatalog) if (!visible.has(entry.name)) delete tools[entry.name]
    tools.tool_search = tool({
      description: ToolDiscovery.description(discoveryCatalog),
      inputSchema: ToolDiscovery.Query,
      async execute(args, options) {
        const ctx = context(args, options)
        return runToolLifecycle({
          toolID: "tool_search",
          sessionID: ctx.sessionID,
          callID: ctx.callID,
          args,
          cwd: Instance.directory,
          ask: (req) => ctx.ask(req),
          // Discovery changes tool visibility, so only concrete tool execution accepts rewrites.
          execute: async () => {
            ctx.abort.throwIfAborted()
            await ctx.ask({ permission: "tool_search", patterns: [args.query], always: ["*"], metadata: {} })
            ctx.abort.throwIfAborted()
            const result = ToolDiscovery.search(ctx.sessionID, discoveryCatalog, args)
            return {
              title: `Discovered ${result.tools.length} tools`,
              metadata: { count: result.tools.length },
              output: JSON.stringify(result),
            }
          },
        })
      },
    })
  }
  if (tools.execute) {
    // Resolve only after MCP discovery has removed invisible entries. This is
    // exactly the current model-visible set, with orchestration tools removed.
    const ids = codeModeToolIDs(Object.keys(tools))
    const registry = new Map(enabledRegistryTools.map((item) => [item.id, item]))
    codeModeDispatcher = {
      ids,
      concurrencySafe: (call) => registryDispatcher?.concurrencySafe?.(call) === true,
      async execute(call) {
        if (!ids.includes(call.tool)) throw new Error("Tool is unavailable to Code Mode")
        call.abort.throwIfAborted()
        const item = registry.get(call.tool)
        if (item) {
          const args = item.parameters.parse(call.parameters)
          const options = { toolCallId: call.callID, abortSignal: call.abort }
          // execute holds the exclusive session lane; its shared Batch barrier
          // orders children. Keep interactive approval and isolation escalation.
          return invokeRegistryToolLifecycle(
            { item, args, options, isolationPolicy: "escalate" },
            context(args, options),
          )
        }
        const wrapped = tools[call.tool]
        if (!wrapped?.execute) throw new Error("Tool has no executor")
        const options = { toolCallId: call.callID, abortSignal: call.abort, messages: [] }
        codeModeCalls.add(options)
        try {
          const result = await wrapped.execute(call.parameters, options)
          if (!isRecord(result) || typeof result.output !== "string")
            throw new Error("Tool returned an unsupported result")
          return result as Tool.InvocationResult
        } finally {
          codeModeCalls.delete(options)
        }
      },
    }
    const perToolBudget = Math.max(40, Math.floor(6000 / Math.max(1, ids.length)))
    const summaries = await Promise.all(
      ids.map(async (id) => {
        const schema = registry.get(id)?.parameters
        const json = schema
          ? toolSchemaConversion(schema).json
          : await Promise.resolve(asSchema(tools[id]!.inputSchema).jsonSchema)
        const properties = isRecord(json) && isRecord(json.properties) ? json.properties : {}
        const required = isRecord(json) && Array.isArray(json.required) ? json.required : []
        const summary = JSON.stringify(
          Object.fromEntries(
            Object.entries(properties).map(([name, property]) => [
              name,
              isRecord(property)
                ? `${property.type ?? "value"}${required.includes(name) ? " (required)" : ""}`
                : "value",
            ]),
          ),
        )
        return `${id}: ${summary.length <= perToolBudget ? summary : summary.slice(0, perToolBudget) + "..."}`
      }),
    )
    tools.execute.description +=
      "\nAvailable tools (argument schema summaries; consult normal schemas for details):\n" + summaries.join("\n")
  }
  return tools
}
