import { NativePerf } from "@/perf/native"
import { createHash } from "node:crypto"
import { MessageV2 } from "./message-v2"
import path from "path"
import { Log } from "@/util/log"
import { Session } from "."
import { Agent } from "@/agent/agent"
import { Snapshot } from "@/snapshot"
import { SessionSummary } from "./summary"
import { Bus } from "@/bus"
import { SessionRetry } from "./retry"
import { ProviderConcurrencyGovernor } from "@/provider/concurrency-governor"
import { SessionStatus } from "./status"
import { StreamRepetition } from "./stream-repetition"
import { Plugin } from "@/plugin"
import { ScopedFlag } from "@/flag/scoped"
import { DOOM_LOOP_THRESHOLD, AUTONOMOUS_MAX_CYCLE_LEN } from "@/constants/session"
import { BlastRadius } from "./blast-radius"
import { resolveAutonomyBudget } from "./autonomy-budget"
import { detectCycle, type RingEntry } from "./cycle-detection"
import { ensureSessionToolCycleRing, sessionDoomLoopDetections } from "./tool-cycle-ring"
import type { Provider } from "@/provider/provider"
import { LLM } from "./llm"
import { Config } from "@/config/config"
import { SessionCompaction } from "./compaction"
import { Permission } from "@/permission"
import { Question } from "@/question"
import { SelfCorrection } from "./correction"
import { failureDisposition } from "./correction/detector"
import { ToolErrorPatternTracker } from "./tool-error-pattern"
import { PartID, TaskQueueID } from "./schema"
import type { SessionID, MessageID } from "./schema"
import { TaskQueue } from "./task-queue"
import { NamedError } from "@ax-code/util/error"
import { Recorder } from "@/replay/recorder"
import { SessionShard } from "./shard"
import { asRecord } from "@/util/record"
import { toErrorMessage } from "../util/error-message"
import { isCliUsageModel } from "@/provider/context-usage"
import { usageScope, usageSource } from "@/provider/usage"
import { ObservedWindow } from "@/provider/observed-window"
import { TokenLedger } from "@/provider/token-ledger"
import { AgentOptimizationTrace } from "@/session/agent-optimization-trace"
import { longAgentProfileForModel } from "@/provider/agent-optimization-profile"
import { LongAgentContextPacker } from "@/context/long-agent-packer"
import { createDeltaBatcher } from "./delta-batcher"
import { createPartWriteBatcher } from "./part-write-batcher"
import { MediaProjection } from "./media-projection"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { toolInputFilePath } from "@/tool/file-path"
import { FILE_TOUCHING_TOOLS, MUTATION_TOOLS } from "@/tool/mutation-tools"
import { Truncate } from "@/tool/truncate"
import { Env } from "@/util/env"
import { ToolResultBudget } from "./tool-result-budget"

export namespace SessionProcessor {
  const log = Log.create({ service: "session.processor" })

  /**
   * Process-boundary effects that focused tests may replace without mutating
   * module namespaces. Safety, persistence, dispatch, cancellation, and
   * lifecycle dependencies intentionally remain concrete.
   */
  export interface Dependencies {
    stream: typeof LLM.stream
    lastStreamError: typeof LLM.lastStreamError
    sleep: typeof SessionRetry.sleep
  }

  // Resolve lazily so existing instrumentation and module spies observe the
  // same production calls instead of being bypassed by captured references.
  const defaultDeps: Dependencies = {
    get stream() {
      return LLM.stream
    },
    get lastStreamError() {
      return LLM.lastStreamError
    },
    get sleep() {
      return SessionRetry.sleep
    },
  }

  /** Strip XML tags that could escape a <system-reminder> wrapper and inject arbitrary LLM instructions. */
  function sanitizeForXmlTag(input: string): string {
    return input.replace(/<\/?system-reminder\b[^>]*>/gi, "[tag-stripped]")
  }

  /**
   * The tool-error text the model sees. Some tool errors (DesktopBrowser.Failure)
   * keep the single recovery step in `data.nextAction`, and their tool description
   * tells the model to follow it; Error.message alone drops it, so models that
   * cannot see the step guess and retry.
   */
  function toolErrorText(error: unknown): string {
    const message = toErrorMessage(error)
    const { nextAction } = toolFailureSignal(error)
    if (!nextAction || message.includes(nextAction)) return message
    return `${message}\nnextAction: ${nextAction}`
  }

  /**
   * The closed `reason` and `nextAction` a structured tool failure carries. They are
   * persisted on the error state so clients (Desktop's WebMCP rows) can render them;
   * only these two strings are copied, never the rest of the error data.
   */
  function toolFailureSignal(error: unknown): { reason?: string; nextAction?: string } {
    // Only the desktop browser failure carries this closed contract (ADR-266).
    if (!(error instanceof Error) || error.name !== "DesktopBrowserUnavailable" || !("data" in error)) return {}
    const data = error.data
    if (!data || typeof data !== "object") return {}
    const reason = "reason" in data && typeof data.reason === "string" && data.reason ? data.reason : undefined
    const nextAction =
      "nextAction" in data && typeof data.nextAction === "string" && data.nextAction ? data.nextAction : undefined
    return { ...(reason ? { reason } : {}), ...(nextAction ? { nextAction } : {}) }
  }

  // Tool-input keys whose value is always a URL: a credential in the userinfo
  // has no other field to be recognized by, and the whole string is what the
  // record and the audit report render.
  const CREDENTIAL_URL_FIELD_NAMES = new Set(["url", "uri", "href", "endpoint", "base_url", "baseurl", "webhook"])
  // Redaction must reach arbitrarily deep nested inputs — MCP and custom tools
  // put credentials at paths like request.options.transport.headers.Authorization
  // — so it is bounded by budget, not by a shallow depth cap. The hard depth
  // bound covers pathological nesting; the bulk budget caps how many array
  // elements a single top-level field may visit. A credential lives on a
  // *named* object key, so plain-object descent always completes and a wide
  // array can never starve a sibling field. Only array elements past a field's
  // budget are returned untouched.
  const TOOL_INPUT_REDACTION_DEPTH = 32
  const TOOL_INPUT_REDACTION_BULK_BUDGET = 2_000

  interface ToolInputRedactionBudget {
    remaining: number
  }

  /**
   * Redact one persisted tool-input value, returning the original reference when
   * nothing in it is a credential. Copy-on-write keeps the common case — a tool
   * input with no credential field, including a large document payload — free of
   * allocations on the per-tool-call path. Traversal is bounded by a depth of
   * `TOOL_INPUT_REDACTION_DEPTH`, and by a per-field budget of
   * `TOOL_INPUT_REDACTION_BULK_BUDGET` visited array elements; objects past the
   * depth bound and array elements past the budget are returned untouched.
   */
  function redactToolInputValue(key: string, value: unknown, depth: number, budget: ToolInputRedactionBudget): unknown {
    if (Env.isCredentialKeyName(key)) return "[redacted]"
    if (typeof value === "string") {
      if (!CREDENTIAL_URL_FIELD_NAMES.has(key.toLowerCase())) return value
      const redacted = Env.redactSecrets(value)
      return redacted === value ? value : redacted
    }
    if (value === null || typeof value !== "object" || depth >= TOOL_INPUT_REDACTION_DEPTH) return value
    // Array elements inherit the parent key: a URL field can hold a list, and
    // the element index is not a field name of its own.
    if (Array.isArray(value)) {
      let next: unknown[] | undefined
      for (let index = 0; index < value.length; index++) {
        // Bulk arrays are the only traversal the budget caps. Breaking here
        // skips the rest of this array; every later field still gets its own.
        if (budget.remaining <= 0) break
        budget.remaining--
        const item = value[index]
        const redacted = redactToolInputValue(key, item, depth + 1, budget)
        if (redacted === item) continue
        next ??= [...value]
        next[index] = redacted
      }
      return next ?? value
    }
    let next: Record<string, unknown> | undefined
    for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
      const redacted = redactToolInputValue(nestedKey, nestedValue, depth + 1, budget)
      if (redacted === nestedValue) continue
      next ??= { ...(value as Record<string, unknown>) }
      next[nestedKey] = redacted
    }
    return next ?? value
  }

  function redactToolInputFields(input: Record<string, unknown>): Record<string, unknown> {
    let next: Record<string, unknown> | undefined
    for (const [key, value] of Object.entries(input)) {
      // One budget per top-level field: exhausting it on a bulk array must not
      // leave a later field's credentials in clear text.
      const budget: ToolInputRedactionBudget = { remaining: TOOL_INPUT_REDACTION_BULK_BUDGET }
      const redacted = redactToolInputValue(key, value, 0, budget)
      if (redacted === value) continue
      next ??= { ...input }
      next[key] = redacted
    }
    return next ?? input
  }

  /**
   * Redact a tool input before it is persisted (event log, message parts,
   * doom-loop fingerprints). The stream's original `value.input` still drives
   * actual tool execution upstream of the processor — never route this redacted
   * copy back into execution, and never mutate the caller's object in place.
   *
   * Credentials reach a command as `KEY=` assignments but also as HTTP headers
   * (`Authorization: Bearer …`, `X-Api-Key: …`, `Cookie: …`), CLI flags
   * (`--password=…`) and quoted URLs (`https://u:pw@host`), so a
   * `bash`/`monitor`/`bash_input` input takes the full record redaction.
   * `redactForRecord` owns the pass order (see `util/env.ts`). Every other tool
   * keeps its document content verbatim and loses only credential-named fields
   * and URL userinfo.
   */
  export function redactPersistedToolInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
    const redact = Env.redactForRecord
    if (tool === "execute" && typeof input["code"] === "string") return { ...input, code: redact(input["code"]) }
    if (tool === "bash") {
      const command =
        typeof input["command"] === "string" && input["command"].trim() !== "" ? input["command"] : undefined
      const cmd = typeof input["cmd"] === "string" && input["cmd"].trim() !== "" ? input["cmd"] : undefined
      const raw = command ?? cmd
      if (raw === undefined) return input
      const next: Record<string, unknown> = { ...input, command: redact(raw) }
      delete next.cmd
      // A model that pastes the command into `description` must not leak the
      // credential through the field that becomes the tool title.
      if (typeof input["description"] === "string") next["description"] = redact(input["description"])
      return next
    }
    if (tool === "monitor") {
      if (typeof input["command"] !== "string") return input
      const next: Record<string, unknown> = { ...input, command: redact(input["command"]) }
      if (typeof input["description"] === "string") next["description"] = redact(input["description"])
      return next
    }
    if (tool === "bash_input") {
      if (typeof input["input"] !== "string") return input
      return { ...input, input: redact(input["input"]) }
    }
    return redactToolInputFields(input)
  }

  function safeString(value: unknown): string {
    try {
      return String(value)
    } catch {
      return "[unprintable]"
    }
  }

  function safeStringify(value: unknown): string {
    try {
      const serialized = JSON.stringify(value)
      if (serialized === undefined) return safeString(value)
      return serialized
    } catch {
      return safeString(value)
    }
  }

  // Cap fingerprint length to avoid O(n log n) cost on megabyte-scale tool
  // inputs (e.g. write tool with full file content). Doom-loop detection only
  // needs a fingerprint, not the full serialized payload (PERF-09b). The cap
  // alone made any two inputs sharing the capped prefix collide — two large
  // `write` inputs differing only after 4 KB would fingerprint identically and
  // raise a false doom-loop warning — so an oversized canonical form keeps the
  // capped prefix and appends "#" plus the SHA-256 hex of the WHOLE string.
  // Inputs at or under the cap return the canonical string itself, byte-identical
  // to the historical behavior.
  const MAX_CANONICAL_LENGTH = 4096

  export function toolInputFingerprint(obj: unknown): string {
    const seen = new WeakSet<object>()
    const visit = (value: unknown, depth: number): string => {
      if (depth > 50) return safeStringify(value)
      if (value === null || typeof value !== "object") return safeStringify(value)
      if (seen.has(value)) return '"[circular]"'
      seen.add(value)
      if (Array.isArray(value)) {
        return "[" + value.map((entry) => visit(entry, depth + 1)).join(",") + "]"
      }
      return (
        "{" +
        Object.keys(value as Record<string, unknown>)
          .sort()
          .map((key) => JSON.stringify(key) + ":" + visit((value as Record<string, unknown>)[key], depth + 1))
          .join(",") +
        "}"
      )
    }
    const result = visit(obj, 0)
    if (result.length <= MAX_CANONICAL_LENGTH) return result
    return result.slice(0, MAX_CANONICAL_LENGTH) + "#" + createHash("sha256").update(result).digest("hex")
  }

  export type Info = Awaited<ReturnType<typeof create>>
  export type Result = Awaited<ReturnType<Info["process"]>>
  export type MediaRecovery = {
    projection: MediaProjection.Mode
    mediaCount: number
    protectedMediaCount?: number
    project: (projection: MediaProjection.Mode) => Promise<LLM.StreamInput["messages"]>
    onProjection?: (projection: MediaProjection.Mode) => void
  }

  export function create(
    input: {
      assistantMessage: MessageV2.Assistant
      sessionID: SessionID
      model: Provider.Model
      abort: AbortSignal
      messages?: MessageV2.WithParts[]
    },
    deps: Dependencies = defaultDeps,
  ) {
    const toolcalls: Record<string, MessageV2.ToolPart> = {}
    const toolInputCache: Record<string, string> = {}
    const jsonSafeInput = (value: unknown): Record<string, any> => {
      const seen = new WeakSet<object>()
      try {
        const serialized = JSON.stringify(value, (_key, next) => {
          if (typeof next === "bigint") return next.toString()
          if (typeof next === "object" && next !== null) {
            if (seen.has(next)) return "[Circular]"
            seen.add(next)
          }
          return next
        })
        if (serialized === undefined) return { value: safeString(value) }
        const parsed = JSON.parse(serialized)
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { value: parsed }
      } catch (error) {
        return { serialization_error: safeString(error) }
      }
    }
    const canonicalize = (obj: unknown): string => toolInputFingerprint(obj)
    // Output comparison ignores desktop_webmcp's per-read id: a fresh readId would otherwise
    // make an unchanged page read look like progress. Other ids (jobs, documents) still count.
    const outputFingerprint = (tool: string, obj: unknown): string => {
      // Normalize before canonicalization adds its whole-output hash for long results.
      const output =
        tool === "desktop_webmcp" && typeof obj === "string"
          ? obj.replace(/("readId":")[0-9a-f-]{36}/gi, "$1<id>")
          : obj
      return canonicalize(output)
    }
    const recentToolRing: RingEntry[] = ensureSessionToolCycleRing(input.sessionID)
    const doomLoopWarnings: Record<string, string> = {}
    // Run-scoped count of autonomous doom-loop detections per tool. The first
    // detection warns; a repeat in the same prompt run means the model saw the
    // warning in a tool result and re-entered the cycle anyway, so it
    // escalates to the interactive doom_loop permission.
    const doomLoopDetections = sessionDoomLoopDetections(input.sessionID)
    // Window large enough to evaluate the longest cycle length plus headroom.
    const recentToolRingLimit = Math.max(DOOM_LOOP_THRESHOLD, AUTONOMOUS_MAX_CYCLE_LEN * 3)
    const finishTrackedToolCall = (input: {
      toolCallId: string
      tool: string
      eventInput: unknown
      fallbackInput: unknown
      output?: unknown
      /** Precomputed canonical form of `output`; avoids a second full walk. */
      outputFingerprint?: string
    }) => {
      recentToolRing.push({
        tool: input.tool,
        // The cache holds the redacted canonical form from tool-call time;
        // the fallback paths (cache miss) must redact too so ring entries
        // never smuggle a credential back in via the raw event input.
        input:
          toolInputCache[input.toolCallId] ??
          (input.eventInput
            ? safeStringify(redactPersistedToolInput(input.tool, jsonSafeInput(input.eventInput)))
            : safeStringify(redactPersistedToolInput(input.tool, jsonSafeInput(input.fallbackInput)))),
        output:
          input.output === undefined
            ? undefined
            : (input.outputFingerprint ?? outputFingerprint(input.tool, input.output)),
      })
      if (recentToolRing.length > recentToolRingLimit) recentToolRing.shift()
      delete toolcalls[input.toolCallId]
      delete toolInputCache[input.toolCallId]
      delete doomLoopWarnings[input.toolCallId]
    }
    const resetShortLivedToolLoopState = () => {
      // The cycle ring is run-scoped so identical bash across turns is
      // visible. Compaction / stream-error still drop per-turn caches.
      toolCallTimestamps.length = 0
      for (const key of Object.keys(toolInputCache)) delete toolInputCache[key]
      for (const key of Object.keys(doomLoopWarnings)) delete doomLoopWarnings[key]
    }
    let stepToolCallCount = 0
    // Reasoning prefix coalescing (ADR-064 D4): some gateways (e.g.
    // MiniMax-M3) send cumulative reasoning snapshots — each snapshot arrives
    // as a NEW reasoning-start id whose text is the previous snapshot plus a
    // suffix. Without coalescing every intermediate snapshot is persisted as
    // its own part. Track the last ended reasoning part for this assistant
    // message; reset implicitly because a processor is created per message.
    let lastEndedReasoning: { id: PartID; text: string } | undefined
    let stepErrorSurfaces: string[] = []
    let stepTouchedFiles: Array<{ path: string; summary: string }> = []
    // O(1) membership for path dedup (PERF-09); was O(n) linear scan.
    const stepTouchedFilePaths = new Set<string>()
    let stepToolObservations: AgentOptimizationTrace.ToolObservation[] = []
    const fileTouchingTools = FILE_TOUCHING_TOOLS
    // Mutating subset of fileTouchingTools (read-only tools like `read` never
    // claim writes). Used to attribute patch-part files to this message's own
    // file-writing tool calls (ADR-065 D2). Membership lives in
    // `tool/mutation-tools.ts` so the goal gate and this attribution cannot
    // drift apart again.
    const fileMutatingTools = MUTATION_TOOLS
    // Absolute, forward-slash-normalized paths (same form Snapshot.patch emits
    // for `files`) written by COMPLETED mutating tool parts of this assistant
    // message. Populated at tool-result time; subtracted from patch-part
    // `files` to compute `externalFiles`. Bash writes are deliberately NOT
    // claimed — the shell can write anything — so bash writes and concurrent
    // external edits both land in `externalFiles`.
    const claimedFiles = new Set<string>()
    const normalizeClaimedPath = (raw: string): string | undefined => {
      if (raw.length === 0 || raw.includes("\x00")) return undefined
      // Tools resolve relative input paths against the session working
      // directory (resolveToolFilePath in tool/file-path.ts); mirror that so
      // claims match the absolute form Snapshot.patch emits for `files`.
      const resolved = (path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(Instance.directory, raw)).replaceAll(
        "\\",
        "/",
      )
      // Only paths inside the worktree can ever appear in `files`.
      if (!Filesystem.contains(Instance.worktree, resolved)) return undefined
      return resolved
    }
    const claimCompletedToolFiles = (tool: string, toolInput: Record<string, unknown>, metadata: unknown) => {
      if (!fileMutatingTools.has(tool)) return
      const claimed: string[] = []
      if (tool === "apply_patch") {
        // apply_patch input is only `patchText` — no file path. Its RESULT
        // metadata carries the touched files (see tool/apply_patch.ts):
        // metadata.files[] entries with absolute `filePath` / `movePath`.
        const files = asRecord(metadata)["files"]
        if (Array.isArray(files)) {
          for (const entry of files) {
            const record = asRecord(entry)
            for (const key of ["filePath", "movePath"]) {
              const value = record[key]
              if (typeof value === "string") claimed.push(value)
            }
          }
        }
      } else {
        const inputPath = toolInputFilePath(toolInput)
        if (inputPath) claimed.push(inputPath)
        if (tool === "refactor_apply") {
          // RefactorApplyTool takes a plan id, not a path: its result metadata
          // carries the applied paths as a flat string array (top level and
          // inside `result`), so input-path extraction alone would leave every
          // refactor write in `externalFiles`.
          for (const source of [metadata, asRecord(metadata)["result"]]) {
            const files = asRecord(source)["filesChanged"]
            if (!Array.isArray(files)) continue
            for (const file of files) {
              if (typeof file === "string") claimed.push(file)
            }
          }
        }
        if (tool === "image_gen") {
          // image_gen takes a prompt and a name; the saved file's path (its
          // name gains a suffix and an extension) is only in metadata.path.
          const saved = asRecord(metadata)["path"]
          if (typeof saved === "string" && saved.length > 0) claimed.push(saved)
        }
        if (tool === "multiedit") {
          // multiedit can fan out across files: edits[].filePath overrides the
          // top-level filePath per edit (see tool/multiedit.ts).
          const edits = toolInput["edits"]
          if (Array.isArray(edits)) {
            for (const edit of edits) {
              const value = asRecord(edit)["filePath"]
              if (typeof value === "string" && value.length > 0) claimed.push(value)
            }
          }
        }
      }
      for (const raw of claimed) {
        const normalized = normalizeClaimedPath(raw)
        if (normalized) claimedFiles.add(normalized)
      }
    }
    // Patch-part files this message did NOT claim via a completed mutating
    // tool call. Omitted from the part when empty to keep parts lean.
    const computeExternalFiles = (files: string[]): string[] => files.filter((file) => !claimedFiles.has(file))
    // Per-session sliding-window rate limiter. Defaults 30 calls / 10s;
    // overridable via autonomy.budget.tool_calls.rate (resolved at turn start).
    let rateLimitWindowMs = 10_000
    let rateLimitMaxCalls = 30
    const toolCallTimestamps: number[] = []
    const deltaBatcher = createDeltaBatcher({
      sessionID: input.sessionID,
      messageID: input.assistantMessage.id,
      publish: (event) =>
        Bus.publish(MessageV2.Event.PartDelta, {
          sessionID: event.sessionID as SessionID,
          messageID: event.messageID as MessageID,
          partID: event.partID as PartID,
          field: event.field,
          delta: event.delta,
          offset: event.offset,
        }),
      onFlushError: (error) => log.warn("delta flush failed", { error }),
    })
    // Mid-stream progress snapshots for text/reasoning (PERF-05). State
    // transitions still use forceImmediate so tool/text start-end stay ordered.
    // Size-aware window: a part streamed from 0 to 1 MiB over 50 s rewrote
    // 200 upserts / 101 MB at a fixed 250 ms; ~1 ms per 1,024 UTF-16 units
    // (floor 250 ms) measured 117 upserts / 43 MiB on the same ramp, and a part
    // that is already large settles near 1 MiB/s of rewrite bandwidth. The
    // batcher clamps this to 2,000 ms. src/sdk/programmatic-impl.ts derives SDK
    // text events from these snapshots, so very large parts stream to
    // programmatic consumers in chunks up to 2 s apart. The TUI uses the 16 ms
    // message.part.delta channel and is unaffected.
    const partWriteBatcher = createPartWriteBatcher<MessageV2.Part>({
      // A silent write only stores the part. A finished text or reasoning part
      // is made durable ahead of its announcement (see `persistEarly`).
      write: (part, options) =>
        options?.silent ? Session.updatePartSync(part, { publish: false }) : Session.updatePart.force(part),
      onError: (error, partID) => log.warn("part write batch failed", { error, partID }),
      windowFor: (part) => {
        if (part.type === "text" || part.type === "reasoning") return Math.max(250, part.text.length / 1024)
        return 250
      },
    })
    // A write queued now and drained later by `flush()`: observed now so a
    // failure in between is not an unhandled rejection. It was already
    // reported through the batcher's onError.
    const observeWrite = (done: Promise<void>) => {
      void done.catch(() => undefined)
      return done
    }
    const partBase = () => ({
      id: PartID.ascending(),
      messageID: input.assistantMessage.id,
      sessionID: input.assistantMessage.sessionID,
    })
    let snapshot: string | undefined
    let blocked = false
    let attempt = 0
    let replayUnsafe = false
    let needsCompaction = false
    let requestTooLargeCompaction = false
    // Underlying provider/stream error captured when a turn finishes with no
    // usage (an "empty model turn"). Surfaced via `result.streamError` so the
    // prompt loop can attribute the stall to its real cause.
    let lastStreamError: unknown
    // Usage of the most recent finish-step event. `assistantMessage.tokens`
    // accumulates across steps, so per-step decisions (empty-turn detection)
    // must read this instead.
    let lastStepUsage: MessageV2.Assistant["tokens"] | undefined
    let lastStatusWrite = 0
    let lastWaitState: string | undefined
    let lastActiveTool: string | undefined
    let lastToolCallID: string | undefined
    const STATUS_THROTTLE_MS = 1_000
    const TOOL_LABEL_THROTTLE_MS = 1_500
    const setBusyStatus = async (patch: Partial<Extract<SessionStatus.Info, { type: "busy" }>> = {}) => {
      const now = Date.now()
      // Throttle redundant writes. State transitions (llm<->tool) still
      // publish immediately, but tool label churn is intentionally slower:
      // rapid sequential tool calls can otherwise pressure the TUI with
      // updates that are too fast for users to read.
      const stateChanged = patch.waitState !== undefined && patch.waitState !== lastWaitState
      const toolChanged =
        ("activeTool" in patch && patch.activeTool !== lastActiveTool) ||
        ("toolCallID" in patch && patch.toolCallID !== lastToolCallID)
      const forced = patch.step !== undefined || patch.startedAt !== undefined
      const throttleMs = toolChanged ? TOOL_LABEL_THROTTLE_MS : STATUS_THROTTLE_MS
      if (!stateChanged && !forced && now - lastStatusWrite < throttleMs) return
      lastStatusWrite = now
      if (patch.waitState !== undefined) lastWaitState = patch.waitState
      if ("activeTool" in patch) lastActiveTool = patch.activeTool
      if ("toolCallID" in patch) lastToolCallID = patch.toolCallID
      const current = await SessionStatus.get(input.sessionID)
      const base: Extract<SessionStatus.Info, { type: "busy" }> =
        current.type === "busy"
          ? current
          : {
              type: "busy",
              startedAt: now,
              lastActivityAt: now,
            }
      await SessionStatus.set(input.sessionID, {
        ...base,
        ...patch,
        type: "busy",
        startedAt: patch.startedAt ?? base.startedAt ?? now,
        lastActivityAt: patch.lastActivityAt ?? now,
      })
    }

    const result = {
      get recoverySafe() {
        return !replayUnsafe
      },
      get message() {
        return input.assistantMessage
      },
      get streamError() {
        return lastStreamError
      },
      get lastStepUsage() {
        return lastStepUsage
      },
      partFromToolCall(toolCallID: string) {
        return toolcalls[toolCallID]
      },
      async process(
        streamInput: LLM.StreamInput,
        options?: { mediaRecovery?: MediaRecovery; synthesisOnly?: boolean },
      ) {
        log.info("process started", { sessionId: input.sessionID, command: "session.process", status: "started" })
        attempt = 0
        needsCompaction = false
        requestTooLargeCompaction = false
        lastStreamError = undefined
        let activeStreamInput = streamInput
        let activeMediaProjection = options?.mediaRecovery?.projection ?? "normal"
        const autonomous = ScopedFlag.autonomous()
        const shouldBreak = autonomous ? false : (await Config.get()).experimental?.continue_loop_on_deny !== true
        if (autonomous) {
          // Resolve first-class autonomy.budget (+ legacy experimental caps)
          // so users can widen limits for long refactors without code changes.
          const cfg = await Config.get()
          const budget = resolveAutonomyBudget(cfg)
          BlastRadius.applyConfigCaps(input.sessionID, {
            steps: budget.toolCallsPerSegment,
            files: budget.filesTotal,
            lines: budget.linesTotal,
            blockedPaths: budget.blockedPaths,
            linesExemptPaths: budget.linesExemptPaths,
            perTool: budget.perTool,
          })
          rateLimitMaxCalls = budget.toolCallRate.count
          rateLimitWindowMs = budget.toolCallRate.windowSeconds * 1000
          // Per-tool counters reset every turn — tool-call cap is meant
          // to catch a single runaway loop, not the cumulative total
          // across many user turns. Cumulative caps (steps/files/lines)
          // intentionally do not reset.
          BlastRadius.resetToolCalls(input.sessionID)
        }
        // Capture initial git snapshot before the first step so that
        // step-start parts carry a baseline for computeDiff.  Without
        // this, computeDiff never finds a `from` snapshot and always
        // returns [], causing /diff to show "No file changes" even when
        // files were modified.  See GitHub issue #301.
        try {
          snapshot = await NativePerf.runAsync("session.snapshot.track", undefined, () => Snapshot.track())
        } catch (error) {
          if (Snapshot.UnsupportedPathError.isInstance(error)) throw error
          log.warn("snapshot track failed; continuing without undo coverage", { error })
          snapshot = undefined
        }
        // ADR-279: classify this request once per process() call — a subagent
        // (child) session is "background" so Layer 1 of the provider governor
        // keeps one slot in reserve for a person's request; parentage cannot
        // change mid-turn, so every retry attempt reuses the same class. Lazy
        // so a turn that never reaches the governor skips the session lookup;
        // a failed lookup fails safe to "interactive" (today's behavior).
        let priorityPromise: Promise<ProviderConcurrencyGovernor.Priority> | undefined
        const acquirePriority = () =>
          (priorityPromise ??= Session.get(input.sessionID)
            .then((session) => (session.parentID ? "background" : "interactive"))
            .catch(() => "interactive"))
        while (true) {
          blocked = false
          let currentText: MessageV2.TextPart | undefined
          let reasoningMap: Record<string, MessageV2.ReasoningPart> = {}
          const emptyAttemptParts = new Set<PartID>()
          const finalizeBufferedPart = (
            part: MessageV2.TextPart | MessageV2.ReasoningPart,
            input: { overwriteEndTime: boolean },
          ) => {
            part.text = part.text.trimEnd()
            if (input.overwriteEndTime || !part.time?.end) {
              part.time = { start: part.time?.start ?? Date.now(), end: Date.now() }
            }
          }
          // Tracks whether the stream loop errored (used by the final
          // transaction to decide whether to overwrite part end times).
          let streamErrored = false
          // The stream channel whose repetition guard tripped; the catch reads
          // it to truncate only the looped output.
          let outputLoopChannel: "reasoning" | "text" | undefined
          // Finalized parts the compaction exit already announced. They are
          // final: the finalization below leaves them as announced.
          const announcedFinalParts = new Set<PartID>()
          // Makes a finalized part durable without announcing it. The write
          // replaces the coalesced progress snapshot of that part, so the stale
          // text is never written, and the value survives a crash during the
          // awaits that follow. The announcement is separate: on the compaction
          // exit it follows the delta flush (`announceFinal`), so it is the
          // last event of the part; on the other exit the final transaction
          // publishes it, as it did before this change set. Announcing from
          // both places made `ax-code run` print the reply twice, and one
          // published before the last delta let consumers that append deltas
          // (the SDK projection) put trimmed whitespace back behind the final
          // text. A failed write is reported through onError.
          const persistEarly = (part: MessageV2.TextPart | MessageV2.ReasoningPart) => {
            observeWrite(partWriteBatcher.forceImmediate(part, { silent: true }))
          }
          // Stores and announces a finalized part and records it as announced,
          // so that nothing announces it a second time. The compaction exit
          // calls it once every delta of the part has been delivered. That is
          // where this event was published before this change set as well,
          // ahead of the stream close and of the final transaction, so a close
          // that stalls or fails and a transaction that fails cannot withhold
          // the reply. A write that fails is logged and left to the final
          // transaction.
          const announceFinal = (part: MessageV2.TextPart | MessageV2.ReasoningPart) => {
            try {
              Session.updatePartSync(part)
              announcedFinalParts.add(part.id)
            } catch (error) {
              log.warn("announcing a finalized part failed; the final transaction announces it", {
                error,
                partID: part.id,
              })
            }
          }
          // Released in the `finally` below, on every exit from this
          // attempt (success, retry `continue`, or terminal `break`/give-up),
          // and earlier at catch entry once the request has failed — the
          // retry backoff sleep must not hold the slot. NOT a
          // `using` declaration: combined with this try/catch/continue/while
          // structure, `using` was observed to silently break the outer
          // `attempt` counter's persistence across iterations (chaos.test.ts
          // "retryable error retries then succeeds" looped forever instead of
          // giving up after its budget — reproduced with a no-op `using` in
          // this exact position, unrelated to the governor's own logic) — an
          // explicit variable + finally avoids whatever that interaction is.
          let _providerSlot: { [Symbol.dispose](): void } | undefined
          try {
            // Bound how many concurrent requests this process (and, best
            // effort, this machine) sends to one provider — see
            // .internal/prd/complete/PRD-2026-09-22-provider-concurrency-resilience.md.
            // Held for the whole attempt (setup through full stream drain).
            // Inside the try (not before it) so a pre-aborted signal is
            // caught by the same `input.abort.aborted` handling below as any
            // other abort point in this attempt, instead of throwing past it
            // uncaught (chaos.test.ts "pre-aborted signal stops immediately").
            _providerSlot = await ProviderConcurrencyGovernor.acquire({
              providerID: input.model.providerID,
              signal: input.abort,
              priority: await acquirePriority(),
            })
            let usedTools = false
            let receivedFinish = false
            const requestStartedAt = Date.now()
            let stepStartTime = 0
            let stepParts: Array<
              | { type: "text"; text: string }
              | { type: "reasoning"; text: string }
              | { type: "tool_call"; callID: string; tool: string; input: Record<string, unknown> }
            > = []
            // ADR-258: emitted string outputs of the current step's tool
            // calls, in arrival order. Errors count toward the aggregate
            // budget but are never spilled.
            let stepToolResults: Array<{ part: MessageV2.ToolPart; text: string; bytes: number; error: boolean }> = []
            lastStreamError = undefined
            // A setup the caller started ahead of time belongs to the first
            // attempt only: a retry must set up again rather than replay a
            // rejected or stale promise.
            const preparedSetup = activeStreamInput.setup
            activeStreamInput = { ...activeStreamInput, setup: undefined }
            const stream = await deps.stream({
              ...activeStreamInput,
              setup: preparedSetup,
              replay: {
                messageID: input.assistantMessage.id,
                stepIndex: attempt,
              },
            })

            // Heartbeat: update lastActivityAt periodically during long
            // streaming responses so the TUI doesn't show "no activity"
            // while the model is actively generating text/reasoning.
            let lastHeartbeat = Date.now()
            const HEARTBEAT_INTERVAL_MS = 15_000

            // In-stream repetition guard: every other loop guard in this
            // pipeline works on completed turns, so a model repeating itself
            // inside a single reasoning/text stream (common with small local
            // models) would otherwise generate forever with a fresh heartbeat
            // and no error. Fed with text/reasoning deltas below; a detection
            // aborts the turn with a typed, non-retryable error.
            // Reasoning and visible text have independent Markdown state: an
            // unfinished code fence in reasoning must not mask a text loop.
            const repetitionGuards = {
              reasoning: StreamRepetition.create(),
              text: StreamRepetition.create(),
            }
            const guardStreamOutput = (channel: keyof typeof repetitionGuards, delta: string) => {
              const detection = repetitionGuards[channel].push(delta)
              if (!detection) return
              log.warn("model output repetition detected, aborting stream", {
                sessionId: input.sessionID,
                command: "session.process",
                status: "output_loop",
                channel,
                kind: detection.kind,
                count: detection.count,
                unit: detection.unit,
              })
              outputLoopChannel = channel
              throw new MessageV2.OutputLoopError({
                message:
                  `Model output loop detected: the model repeated the same content ${detection.count} times ` +
                  `within a single response ("${detection.unit}"). The turn was stopped to prevent an endless ` +
                  "generation loop. Re-prompt with a smaller scope, or switch to a different model.",
              })
            }

            for await (const value of stream.fullStream) {
              input.abort.throwIfAborted()

              const now = Date.now()
              if (now - lastHeartbeat >= HEARTBEAT_INTERVAL_MS) {
                lastHeartbeat = now
                await setBusyStatus({ lastActivityAt: now })
              }

              switch (value.type) {
                case "start":
                  await setBusyStatus({
                    step: attempt,
                    waitState: "llm",
                    activeTool: undefined,
                    toolCallID: undefined,
                  })
                  break

                case "reasoning-start":
                  if (value.id in reasoningMap) {
                    continue
                  }
                  const reasoningPart = {
                    ...partBase(),
                    type: "reasoning" as const,
                    text: "",
                    time: {
                      start: Date.now(),
                    },
                    metadata: value.providerMetadata,
                  }
                  emptyAttemptParts.add(reasoningPart.id)
                  reasoningMap[value.id] = reasoningPart
                  await partWriteBatcher.forceImmediate(reasoningPart)
                  break

                case "reasoning-delta":
                  // Test the delta, not the accumulated text: trim() on a growing
                  // concatenated string flattens it, making every delta O(length).
                  const reasoningNonBlank = value.text.trim().length > 0
                  if (reasoningNonBlank) replayUnsafe = true
                  if (value.id in reasoningMap) {
                    const part = reasoningMap[value.id]
                    const offset = part.text.length
                    part.text += value.text
                    if (reasoningNonBlank) emptyAttemptParts.delete(part.id)
                    guardStreamOutput("reasoning", value.text)
                    if (value.providerMetadata) part.metadata = value.providerMetadata
                    deltaBatcher.push(part.id, value.text, offset)
                    // Coalesce SQLite progress snapshots for long reasoning.
                    partWriteBatcher.schedule({ ...part })
                  }
                  break

                case "reasoning-end":
                  if (value.id in reasoningMap) {
                    deltaBatcher.flush()?.catch((err) => log.warn("delta flush failed", { error: err }))
                    const part = reasoningMap[value.id]
                    finalizeBufferedPart(part, { overwriteEndTime: true })
                    if (value.providerMetadata) part.metadata = value.providerMetadata
                    stepParts.push({ type: "reasoning", text: part.text })
                    await partWriteBatcher.forceImmediate(part)
                    delete reasoningMap[value.id]
                    // Reasoning prefix coalescing (ADR-064 D4): when the
                    // previous ended reasoning part is a strict prefix of this
                    // one, the gateway sent cumulative snapshots — drop the
                    // superseded snapshot so chains (A, AB, ABC) collapse to
                    // just ABC. Genuine multi-block reasoning (non-prefix)
                    // is left untouched.
                    const prev = lastEndedReasoning
                    if (
                      prev &&
                      prev.text.length > 0 &&
                      part.text.length > prev.text.length &&
                      part.text.startsWith(prev.text)
                    ) {
                      try {
                        await Session.removePart({
                          sessionID: input.sessionID,
                          messageID: input.assistantMessage.id,
                          partID: prev.id,
                        })
                      } catch (error) {
                        log.warn("failed to remove superseded reasoning part", { error, partID: prev.id })
                      }
                      // Drop the superseded snapshot from the step summary.
                      // Scan from the end and remove a single match so
                      // identical earlier blocks are not over-removed.
                      for (let i = stepParts.length - 1; i >= 0; i--) {
                        const entry = stepParts[i]
                        if (entry.type === "reasoning" && entry.text === prev.text) {
                          stepParts.splice(i, 1)
                          break
                        }
                      }
                    }
                    lastEndedReasoning = { id: part.id, text: part.text }
                  }
                  break

                case "tool-input-start":
                  replayUnsafe = true
                  usedTools = true
                  await setBusyStatus({
                    waitState: "tool",
                    activeTool: value.toolName,
                    toolCallID: value.id,
                  })
                  const base = partBase()
                  const part = await Session.updatePart.force({
                    ...base,
                    id: toolcalls[value.id]?.id ?? base.id,
                    type: "tool",
                    tool: value.toolName,
                    callID: value.id,
                    state: {
                      status: "pending",
                      input: {},
                      raw: "",
                    },
                  })
                  toolcalls[value.id] = part as MessageV2.ToolPart
                  break

                case "tool-input-delta":
                  break

                case "tool-input-end":
                  break

                case "tool-call": {
                  replayUnsafe = true
                  usedTools = true
                  await setBusyStatus({
                    waitState: "tool",
                    activeTool: value.toolName,
                    toolCallID: value.toolCallId,
                  })
                  // Rate limit: prune timestamps outside the window, then check
                  const now = Date.now()
                  while (toolCallTimestamps.length > 0 && toolCallTimestamps[0]! < now - rateLimitWindowMs) {
                    toolCallTimestamps.shift()
                  }
                  if (toolCallTimestamps.length >= rateLimitMaxCalls) {
                    log.warn("tool call rate limit exceeded", {
                      sessionID: input.sessionID,
                      tool: value.toolName,
                      callsInWindow: toolCallTimestamps.length,
                      limit: rateLimitMaxCalls,
                      windowSeconds: rateLimitWindowMs / 1000,
                    })
                    throw new Error(
                      `Tool call rate limit exceeded: ${rateLimitMaxCalls} calls in ${rateLimitWindowMs / 1000}s. ` +
                        "This may indicate a runaway agent loop. " +
                        "Raise via autonomy.budget.tool_calls.rate in ax-code.json (or /limits to inspect).",
                    )
                  }
                  toolCallTimestamps.push(now)
                  stepToolCallCount++

                  // Autonomous step cap (ADR-004 / PRD v4.2.0). The
                  // per-session step counter is incremented at every
                  // tool call so that any branch that loops without
                  // making progress eventually fails with a typed
                  // error instead of an opaque rate-limit warning.
                  // Also bump the per-tool counter (PRD v4.2.1 P2-3)
                  // so that flooding one tool — bash spam, mass-edit
                  // — trips before the aggregate session cap.
                  if (autonomous) {
                    BlastRadius.incrementStep(input.sessionID)
                    BlastRadius.incrementToolCall(input.sessionID, value.toolName)
                    BlastRadius.assertWithinCaps(input.sessionID)
                  }

                  const toolInput = asRecord(value.input)
                  if (fileTouchingTools.has(value.toolName)) {
                    const filePath = toolInputFilePath(toolInput)
                    if (filePath && !stepTouchedFilePaths.has(filePath)) {
                      stepTouchedFilePaths.add(filePath)
                      stepTouchedFiles.push({ path: filePath, summary: `accessed by ${value.toolName}` })
                    }
                  }

                  // stepParts feeds the durable `llm.output` event and
                  // `tool.call` feeds the event log — persist the redacted
                  // copy; execution already consumed the original upstream.
                  const persistedInput = redactPersistedToolInput(value.toolName, toolInput)
                  stepParts.push({
                    type: "tool_call",
                    callID: value.toolCallId,
                    tool: value.toolName,
                    input: persistedInput,
                  })
                  Recorder.emit({
                    type: "tool.call",
                    sessionID: input.sessionID,
                    messageID: input.assistantMessage.id,
                    tool: value.toolName,
                    callID: value.toolCallId,
                    input: persistedInput,
                    stepIndex: attempt,
                  })
                  // Some providers stream `tool-call` without a preceding
                  // `tool-input-start` (non-streamed tool input). Create the
                  // tool part on the fly so the running-state transition,
                  // doom-loop detection, and the later `tool-result` /
                  // `tool-error` attach to a real part instead of silently
                  // dropping the tool output.
                  let match = toolcalls[value.toolCallId]
                  if (!match) {
                    const base = partBase()
                    match = (await Session.updatePart.force({
                      ...base,
                      type: "tool",
                      tool: value.toolName,
                      callID: value.toolCallId,
                      state: { status: "pending", input: {}, raw: "" },
                    })) as MessageV2.ToolPart
                    toolcalls[value.toolCallId] = match
                  }
                  if (match) {
                    const storedInput = redactPersistedToolInput(value.toolName, jsonSafeInput(value.input))
                    const part = await Session.updatePart.force({
                      ...match,
                      tool: value.toolName,
                      state: {
                        status: "running",
                        input: storedInput,
                        time: {
                          start: Date.now(),
                        },
                      },
                      metadata: value.providerMetadata,
                    })
                    toolcalls[value.toolCallId] = part as MessageV2.ToolPart

                    // Doom loop detection: cycle-aware. Looks for the
                    // shortest repeating pattern in the recent ring + the
                    // current call. k=1 matches the legacy "same call N
                    // times" behavior; k>=2 catches A->B->A->B and longer
                    // shapes that exact-repeat detection misses. Patterns
                    // are required to repeat at least
                    // DOOM_LOOP_THRESHOLD times for k=1 and 2 times for
                    // k>=2 (a longer cycle is itself stronger evidence).
                    // Cache the canonical form so tool-result does not
                    // re-walk the input graph (PERF-02).
                    // Canonicalize the same redacted copy that was persisted
                    // above so doom-loop fingerprints match the stored part
                    // (and the tool-result cache reuse below stays
                    // consistent) even when the command held credentials.
                    const inputStr = canonicalize(storedInput)
                    toolInputCache[value.toolCallId] = inputStr
                    const allRecent = [...recentToolRing, { tool: value.toolName, input: inputStr }]
                    const cycleLen = detectCycle(allRecent, AUTONOMOUS_MAX_CYCLE_LEN)
                    // Guarded synthesis rejects every execution callback. Do
                    // not ask permission to repeat an action that cannot run;
                    // its dedicated two-attempt limit owns convergence.
                    if (cycleLen !== null && !options?.synthesisOnly) {
                      // Always inject a reminder into the tool result so the model
                      // sees the hint regardless of provider or mode. Non-Claude
                      // providers (Qwen, GLM, etc.) don't receive Anthropic's
                      // built-in loop detection, so this is the only signal they get.
                      // Word the reminder to match the detected shape: k=1 is the
                      // same call repeated; k>=2 is a multi-step cycle (A->B->A->B).
                      doomLoopWarnings[value.toolCallId] =
                        cycleLen === 1
                          ? "Doom-loop detection saw this tool call repeat with the same input. The tool was still executed so the conversation history stays consistent. On the next step, change strategy instead of repeating the same call. Before another call, state what new information it would give; if none, use what you already have, ask the user, or finish."
                          : `Doom-loop detection saw this tool call form part of a repeating ${cycleLen}-step cycle. The tool was still executed so the conversation history stays consistent. On the next step, break the cycle and change strategy instead of repeating the same sequence of calls. Before another call, state what new information it would give; if none, use what you already have, ask the user, or finish.`
                      if (autonomous) {
                        // First detection: warn only. The model sees the tool
                        // result plus a reminder in its history, which should
                        // prompt a strategy change.
                        // Repeat detection for the same tool within this run:
                        // the model ignored the warning and re-entered the
                        // cycle, so warning again would just spin unattended.
                        // Escalate to the same interactive doom_loop
                        // permission that supervised mode uses — a human
                        // decides whether the repetition is intentional.
                        // (An explicit user allow rule for doom_loop still
                        // skips the prompt; that is a deliberate opt-out.)
                        // Keyed by call signature, so one tool's earlier loop does not use up
                        // the warning for a different call. Escalation also needs the earlier
                        // repeats to have returned the same output: a poll or read whose result
                        // keeps changing is progress, and only gets the warning.
                        const signature = `${value.toolName}:${inputStr}`
                        const priorDetections = doomLoopDetections.get(signature) ?? 0
                        doomLoopDetections.set(signature, priorDetections + 1)
                        const stuck = detectCycle(allRecent, AUTONOMOUS_MAX_CYCLE_LEN, { compareOutput: true }) !== null
                        if (priorDetections >= 1 && stuck) {
                          log.warn("autonomous doom_loop repeated after warning, escalating to permission ask", {
                            tool: value.toolName,
                            sessionID: input.sessionID,
                            detections: priorDetections + 1,
                          })
                          const agent = await Agent.get(input.assistantMessage.agent)
                          await Permission.ask(
                            {
                              permission: "doom_loop",
                              patterns: [value.toolName],
                              sessionID: input.assistantMessage.sessionID,
                              metadata: {
                                tool: value.toolName,
                                input: storedInput,
                              },
                              always: [value.toolName],
                              ruleset: agent?.permission ?? [],
                            },
                            { signal: input.abort },
                          )
                        }
                        // Filter rather than clear: clearing the whole
                        // ring rearms detection for ALL tools, widening
                        // the next-detection window for unrelated tools
                        // that happened to be interleaved with this one.
                        // Keeping unrelated history preserves cycle
                        // detection on neighbours.
                        const before = recentToolRing.length
                        for (let i = recentToolRing.length - 1; i >= 0; i--) {
                          if (recentToolRing[i]!.tool === value.toolName) recentToolRing.splice(i, 1)
                        }
                        log.warn("autonomous doom_loop detected, dropped offending tool from ring", {
                          tool: value.toolName,
                          sessionID: input.sessionID,
                          removed: before - recentToolRing.length,
                          remaining: recentToolRing.length,
                        })
                      } else {
                        // `Agent.get()` returns undefined if the agent
                        // was removed or renamed mid-session (e.g. via
                        // config reload). Accessing `.permission` on
                        // undefined would crash the entire processor
                        // pipeline mid-loop. An empty ruleset falls
                        // through to the default "ask" behavior, which
                        // is the same semantic the full ruleset would
                        // have for a doom_loop permission that isn't
                        // explicitly allowed — the user sees the prompt
                        // either way. See BUG-68.
                        const agent = await Agent.get(input.assistantMessage.agent)
                        await Permission.ask(
                          {
                            permission: "doom_loop",
                            patterns: [value.toolName],
                            sessionID: input.assistantMessage.sessionID,
                            metadata: {
                              tool: value.toolName,
                              input: storedInput,
                            },
                            always: [value.toolName],
                            ruleset: agent?.permission ?? [],
                          },
                          // Without the signal, a session cancel while a
                          // permission dialog is open leaves the tool-call
                          // frame owned by the pending deferred. The session
                          // shows idle but the leftover promise is still
                          // attached.
                          { signal: input.abort },
                        )
                      }
                    }
                  }
                  break
                }
                case "tool-result": {
                  usedTools = true
                  await setBusyStatus({
                    waitState: "llm",
                    activeTool: undefined,
                    toolCallID: undefined,
                  })
                  const match = toolcalls[value.toolCallId]
                  if (match && match.state.status === "running") {
                    const toolEndTime = Date.now()
                    const storedInput =
                      value.input === undefined
                        ? match.state.input
                        : redactPersistedToolInput(match.tool, jsonSafeInput(value.input))
                    // Reuse the form computed at tool-call time so doom-loop
                    // comparisons stay consistent and we avoid a second full
                    // object-graph walk on large tool inputs (PERF-02).
                    const completedInput = toolInputCache[value.toolCallId] ?? canonicalize(storedInput)
                    const completedOutput = outputFingerprint(match.tool, value.output.output)
                    const completedCycleLen = detectCycle(
                      [...recentToolRing, { tool: match.tool, input: completedInput, output: completedOutput }],
                      AUTONOMOUS_MAX_CYCLE_LEN,
                      { compareOutput: true },
                    )
                    const completedLoopWarning =
                      completedCycleLen === null
                        ? undefined
                        : completedCycleLen === 1
                          ? "Doom-loop detection saw this tool call repeat with the same input and output. Change strategy instead of repeating the same call. Before another call, state what new information it would give; if none, use what you already have, ask the user, or finish."
                          : `Doom-loop detection saw this tool call form part of a repeating ${completedCycleLen}-step input/output cycle. Break the cycle and change strategy instead of repeating the same sequence of calls. Before another call, state what new information it would give; if none, use what you already have, ask the user, or finish.`
                    const doomLoopWarning = doomLoopWarnings[value.toolCallId] ?? completedLoopWarning
                    const output =
                      doomLoopWarning && typeof value.output.output === "string"
                        ? `${sanitizeForXmlTag(value.output.output)}\n\n<system-reminder>\n${doomLoopWarning}\n</system-reminder>`
                        : value.output.output
                    const completedPart: MessageV2.ToolPart = {
                      ...match,
                      state: {
                        status: "completed",
                        input: storedInput,
                        output,
                        metadata: value.output.metadata,
                        title: value.output.title,
                        time: {
                          start: match.state.time.start,
                          end: toolEndTime,
                        },
                        attachments: value.output.attachments,
                      },
                    }
                    await Session.updatePart.force(completedPart)
                    if (typeof output === "string" && output.length > 0) {
                      stepToolResults.push({
                        part: completedPart,
                        text: output,
                        bytes: Buffer.byteLength(output, "utf-8"),
                        error: false,
                      })
                    }
                    // Attribute patch-part files to this message's own writes:
                    // claim the paths this completed mutating tool wrote so
                    // later patch parts can separate them from external edits.
                    claimCompletedToolFiles(match.tool, storedInput, value.output.metadata)
                    const resultMetadata = asRecord(value.output.metadata)
                    const resultTaskID = resultMetadata?.["taskID"]
                    if (
                      match.tool === "waitfor" &&
                      resultMetadata?.["delivered"] === true &&
                      typeof resultTaskID === "string" &&
                      resultTaskID.startsWith("tsk_")
                    ) {
                      await TaskQueue.completeWaitForResultDelivery({
                        id: TaskQueueID.make(resultTaskID),
                        sessionID: input.sessionID,
                        messageID: input.assistantMessage.id,
                        callID: value.toolCallId,
                      }).catch((error) => {
                        log.warn("failed to finalize waitfor result delivery", {
                          taskQueueID: resultTaskID,
                          sessionID: input.sessionID,
                          error,
                        })
                      })
                    }
                    Recorder.emit({
                      type: "tool.result",
                      sessionID: input.sessionID,
                      messageID: input.assistantMessage.id,
                      tool: match.tool,
                      callID: value.toolCallId,
                      status: "completed",
                      output: typeof output === "string" ? output.slice(0, 1000) : undefined,
                      metadata: value.output.metadata,
                      durationMs: toolEndTime - match.state.time.start,
                      stepIndex: attempt,
                      deterministic: false,
                    })
                    stepToolObservations.push({
                      tool: match.tool,
                      input: storedInput,
                      status: "completed",
                    })

                    // Self-correction: clear retry budget on success
                    SelfCorrection.recordSuccess(input.sessionID, match.tool)
                    // Pattern tracker: clear error patterns on success
                    ToolErrorPatternTracker.recordSuccess(input.sessionID, match.tool)

                    finishTrackedToolCall({
                      toolCallId: value.toolCallId,
                      tool: match.tool,
                      eventInput: value.input,
                      fallbackInput: match.state.input,
                      output: value.output.output,
                      outputFingerprint: completedOutput,
                    })
                  } else {
                    log.warn("late or duplicate tool result ignored", {
                      toolCallID: value.toolCallId,
                      status: match?.state.status ?? "missing",
                      sessionID: input.sessionID,
                    })
                  }
                  break
                }

                case "tool-error": {
                  usedTools = true
                  await setBusyStatus({
                    waitState: "llm",
                    activeTool: undefined,
                    toolCallID: undefined,
                  })
                  const match = toolcalls[value.toolCallId]
                  if (match && match.state.status === "running") {
                    const errorMsg = toolErrorText(value.error)
                    const errorCode = value.error instanceof Error ? value.error.name : "Unknown"
                    const toolErrorEnd = Date.now()
                    const toolInput =
                      value.input === undefined
                        ? match.state.input
                        : redactPersistedToolInput(match.tool, jsonSafeInput(value.input))

                    // Self-correction: analyze the failure BEFORE persisting
                    // the tool error so we can append the reflection prompt
                    // to the error message the LLM sees. Previously the
                    // prompt was computed but discarded, making the whole
                    // self-correction feature a no-op — the log showed
                    // "self-correction active" but the model received no
                    // guidance on its next turn.
                    // Sanitize once so subsequent appends don't re-sanitize already-added
                    // <system-reminder> blocks (which would corrupt their XML tags).
                    const sanitizedError = sanitizeForXmlTag(errorMsg)
                    let annotatedError = sanitizedError
                    const doomLoopWarning = doomLoopWarnings[value.toolCallId]
                    if (
                      !(value.error instanceof Permission.RejectedError) &&
                      !(value.error instanceof Question.RejectedError)
                    ) {
                      const disposition = failureDisposition(errorMsg, toolFailureSignal(value.error))
                      const correction = SelfCorrection.analyze(input.sessionID, match.tool, errorMsg, disposition)
                      if (correction) {
                        log.info("self-correction active", {
                          tool: match.tool,
                          strategy: correction.signal.strategy,
                          attempt: correction.signal.attempt,
                        })
                        annotatedError = `${sanitizedError}\n\n<system-reminder>\n${correction.prompt}\n</system-reminder>`
                      }

                      // Pattern tracker: detect repeated errors and append
                      // proactive guidance when the same pattern recurs 3+ times.
                      // This is complementary to SelfCorrection — SelfCorrection
                      // handles individual failures; the pattern tracker handles
                      // systemic mistakes across multiple turns.
                      const patternCount = ToolErrorPatternTracker.record(
                        input.sessionID,
                        match.tool,
                        errorMsg,
                        ToolErrorPatternTracker.filePathFromInput(toolInput),
                      )
                      if (patternCount >= 3) {
                        const guidance = ToolErrorPatternTracker.guidance(
                          input.sessionID,
                          match.tool,
                          errorMsg,
                          disposition,
                        )
                        if (guidance) {
                          log.info("error pattern guidance triggered", {
                            tool: match.tool,
                            patternCount,
                          })
                          const base = annotatedError === errorMsg ? sanitizedError : annotatedError
                          // guidance() already returns a <system-reminder> block; only the
                          // plain payloads (self-correction, doom-loop) are wrapped here.
                          annotatedError = `${base}\n\n${guidance}`
                        }
                      }
                    }
                    if (doomLoopWarning) {
                      const base = annotatedError === errorMsg ? sanitizedError : annotatedError
                      annotatedError = `${base}\n\n<system-reminder>\n${doomLoopWarning}\n</system-reminder>`
                    }

                    const failedPart: MessageV2.ToolPart = {
                      ...match,
                      state: {
                        status: "error",
                        input: toolInput,
                        error: annotatedError,
                        ...(() => {
                          const metadata = {
                            ...toolFailureSignal(value.error),
                            ...(match.state.metadata?.hookRewrite
                              ? { hookRewrite: match.state.metadata.hookRewrite }
                              : {}),
                          }
                          return Object.keys(metadata).length > 0 ? { metadata } : {}
                        })(),
                        time: {
                          start: match.state.time.start,
                          end: toolErrorEnd,
                        },
                      },
                    }
                    await Session.updatePart.force(failedPart)
                    stepToolResults.push({
                      part: failedPart,
                      text: annotatedError,
                      bytes: Buffer.byteLength(annotatedError, "utf-8"),
                      error: true,
                    })
                    Recorder.emit({
                      type: "tool.result",
                      sessionID: input.sessionID,
                      messageID: input.assistantMessage.id,
                      tool: match.tool,
                      callID: value.toolCallId,
                      status: "error",
                      errorCode,
                      errorMessage: errorMsg.slice(0, 1000),
                      error: errorMsg.slice(0, 1000),
                      durationMs: toolErrorEnd - match.state.time.start,
                      stepIndex: attempt,
                      deterministic: false,
                    })

                    stepErrorSurfaces.push(match.tool)
                    stepToolObservations.push({
                      tool: match.tool,
                      input: toolInput,
                      status: "error",
                    })
                    if (
                      value.error instanceof Permission.RejectedError ||
                      value.error instanceof Question.RejectedError
                    ) {
                      blocked = shouldBreak
                    }
                    finishTrackedToolCall({
                      toolCallId: value.toolCallId,
                      tool: match.tool,
                      eventInput: value.input,
                      fallbackInput: match.state.input,
                      output: errorMsg,
                    })
                  } else {
                    log.warn("late or duplicate tool error ignored", {
                      toolCallID: value.toolCallId,
                      status: match?.state.status ?? "missing",
                      sessionID: input.sessionID,
                    })
                  }
                  break
                }
                case "error":
                  throw value.error

                case "start-step":
                  usedTools = false
                  receivedFinish = false
                  // Do NOT reset `snapshot` here — it must carry forward from
                  // the previous step-finish (or the initial track before the
                  // loop) so that step-start parts record a valid baseline
                  // for computeDiff.  Previously `snapshot = undefined` caused
                  // every step-start to have no snapshot, making /diff always
                  // empty (GitHub issue #301).
                  stepStartTime = Date.now()
                  stepParts = []
                  stepToolResults = []
                  // Judge repetition per model step: identical phrasing across
                  // separate steps is normal (e.g. recapping a plan), identical
                  // phrasing many times within one step is a generation loop.
                  repetitionGuards.reasoning.reset()
                  repetitionGuards.text.reset()
                  stepToolCallCount = 0
                  stepErrorSurfaces = []
                  stepTouchedFiles = []
                  stepTouchedFilePaths.clear()
                  stepToolObservations = []
                  await setBusyStatus({
                    step: attempt,
                    startedAt: stepStartTime,
                    waitState: "llm",
                    activeTool: undefined,
                    toolCallID: undefined,
                  })
                  Recorder.emit({
                    type: "step.start",
                    sessionID: input.sessionID,
                    messageID: input.assistantMessage.id,
                    stepIndex: attempt,
                  })
                  await Session.updatePart.force({
                    ...partBase(),
                    snapshot,
                    type: "step-start",
                  })
                  break

                case "finish-step":
                  await setBusyStatus({
                    step: attempt,
                    waitState: "llm",
                    activeTool: undefined,
                    toolCallID: undefined,
                  })
                  const source = usageSource(value.usage)
                  const usage = Session.getUsage({
                    model: input.model,
                    usage: value.usage ?? { inputTokens: 0, outputTokens: 0 },
                    metadata: value.providerMetadata,
                  })
                  lastStepUsage = usage.tokens
                  const usageLog = {
                    command: "session.processor.usage",
                    status: source === "missing" ? "missing" : "ok",
                    usageSource: usage.source,
                    providerID: input.model.providerID,
                    modelID: input.model.id,
                    inputTokens: usage.tokens.input,
                    outputTokens: usage.tokens.output,
                    reasoningTokens: usage.tokens.reasoning,
                    cacheReadTokens: usage.tokens.cache.read,
                    cacheWriteTokens: usage.tokens.cache.write,
                    totalTokens: usage.tokens.total,
                  }
                  if (source === "missing") {
                    // A missing-usage finish almost always means the stream
                    // errored or returned an empty completion. Capture the
                    // non-throwing onError cause so the empty-turn diagnostic
                    // can name it instead of reporting an unattributable stall.
                    lastStreamError = deps.lastStreamError(stream)
                    log.warn("provider usage missing", {
                      ...usageLog,
                      streamError: lastStreamError === undefined ? undefined : toErrorMessage(lastStreamError),
                    })
                    if (lastStreamError !== undefined) {
                      const normalizedStreamError = MessageV2.fromError(lastStreamError, {
                        providerID: input.model.providerID,
                      })
                      if (
                        MessageV2.RequestTooLargeError.isInstance(normalizedStreamError) ||
                        MessageV2.ContextOverflowError.isInstance(normalizedStreamError)
                      ) {
                        throw lastStreamError
                      }
                    }
                  } else log.info("provider usage normalized", usageLog)
                  // ADR-139 D2/D3: anchor the per-session ledger on exact
                  // input-side usage and feed the observed-window success
                  // floor with the served prompt size. Output/reasoning are
                  // never part of the anchor quantity.
                  {
                    const routeKey = ObservedWindow.routeKeyFor(input.model)
                    if (!isCliUsageModel(input.model) && TokenLedger.isAnchorable(value.usage)) {
                      const promptSize = usage.tokens.input + usage.tokens.cache.read + usage.tokens.cache.write
                      void ObservedWindow.store()
                        .recordSuccess(routeKey, promptSize, { catalogLimit: input.model.limit.context })
                        .catch((error) => log.warn("observed-window recordSuccess failed", { error }))
                    }
                    const requestIDs = activeStreamInput.messageIDs
                    const requestMessages = activeStreamInput.messages ?? []
                    if (requestIDs?.length) {
                      const ledger = TokenLedger.forSession(input.sessionID)
                      const predicted = ledger.lastPrediction()
                      const anchor = ledger.recordAnchor({
                        messageIDs: requestIDs,
                        messages: requestMessages,
                        revision: TokenLedger.revisionFor(input.sessionID),
                        toolSchemaHash: TokenLedger.toolSchemaHashForRecord(activeStreamInput.tools ?? {}),
                        systemHash: TokenLedger.systemHashFor(activeStreamInput.system ?? []),
                        usage: {
                          input: usage.tokens.input,
                          cacheRead: usage.tokens.cache.read,
                          cacheWrite: usage.tokens.cache.write,
                          source,
                          scope: isCliUsageModel(input.model) ? "run" : usageScope(value.usage),
                        },
                        routeKey,
                      })
                      // Drift compares the RAW tail estimate against the
                      // measured tail DELTA (new measured minus the anchor's
                      // measured share). Comparing the corrected total against
                      // the new measured value dilutes the tail error with the
                      // exact anchor share, so the EWMA would converge to
                      // sqrt(bias) instead of bias and never correct a
                      // persistently under-estimated tail.
                      if (anchor && predicted) {
                        const measuredTail = anchor.measuredInputTokens - predicted.measured
                        if (predicted.base > 0 && measuredTail > 0) {
                          TokenLedger.recordDrift(routeKey, predicted.base, measuredTail)
                        }
                      }
                    }
                  }
                  const finishReason =
                    typeof value.finishReason === "string"
                      ? value.finishReason
                      : ((value.finishReason as { type?: string })?.type ?? String(value.finishReason ?? "stop"))
                  input.assistantMessage.finish = usedTools ? "tool-calls" : finishReason
                  input.assistantMessage.tokens = {
                    ...(usage.tokens.scope ? { scope: usage.tokens.scope, context: usage.tokens.context } : {}),
                    total: (usage.tokens.total ?? 0) + (input.assistantMessage.tokens.total ?? 0),
                    input: usage.tokens.input + input.assistantMessage.tokens.input,
                    output: usage.tokens.output + input.assistantMessage.tokens.output,
                    reasoning: usage.tokens.reasoning + input.assistantMessage.tokens.reasoning,
                    cache: {
                      read: usage.tokens.cache.read + input.assistantMessage.tokens.cache.read,
                      write: usage.tokens.cache.write + input.assistantMessage.tokens.cache.write,
                    },
                  }
                  // Preserve the start-step baseline before advancing to the
                  // post-tool snapshot. patch() must compare against this old
                  // hash; comparing against the newly tracked hash makes a
                  // successful tool turn look unchanged, so revert has no
                  // file ledger to restore.
                  const stepBaseline = snapshot
                  let trackedSnapshot: string | undefined
                  if (usedTools) {
                    try {
                      snapshot = await NativePerf.runAsync("session.snapshot.track", undefined, () => Snapshot.track())
                      trackedSnapshot = snapshot
                    } catch (error) {
                      if (Snapshot.UnsupportedPathError.isInstance(error)) throw error
                      log.warn("snapshot track failed after tools; continuing without undo coverage", { error })
                    }
                  }
                  // Save the post-tool snapshot for step-finish and carry it
                  // forward as the next step-start baseline. This preserves
                  // computeDiff's from/to pair while patchData retains the
                  // pre-tool hash needed for revert.
                  const stepSnapshot = snapshot
                  let patchData: { hash: string; files: string[] } | undefined
                  if (stepBaseline) {
                    try {
                      // When this step's track succeeded, pass its tree so
                      // patch() diffs trees directly instead of restaging the
                      // worktree that capture just staged.
                      const patch = await NativePerf.runAsync("session.snapshot.patch", undefined, () =>
                        Snapshot.patch(stepBaseline, trackedSnapshot ? { fromTrack: trackedSnapshot } : undefined),
                      )
                      if (patch.files.length) patchData = patch
                    } catch (err) {
                      log.warn("snapshot patch failed", { error: err })
                    }
                  }
                  // Batch step-finish + message update + patch in one transaction.
                  // Must open the transaction on the store that actually owns
                  // these rows: when session sharding is on, updatePart/updateMessage
                  // route to the project's shard DB (a separate connection/context
                  // from the registry `Database`), so a `Database.transaction` here
                  // would wrap the wrong connection and each write below would
                  // silently auto-commit on its own — losing the atomicity this
                  // batch exists for. The sync writers are used (not the async
                  // `.force()` forms) so a failed row write throws here and rolls
                  // the batch back instead of rejecting in the background.
                  SessionShard.storeFor(input.sessionID, { write: true }).transaction(() => {
                    Session.updatePartSync({
                      id: PartID.ascending(),
                      reason: usedTools ? "tool-calls" : finishReason,
                      snapshot: stepSnapshot,
                      messageID: input.assistantMessage.id,
                      sessionID: input.assistantMessage.sessionID,
                      type: "step-finish",
                      tokens: usage.tokens,
                    })
                    Session.updateMessageSync(input.assistantMessage)
                    if (patchData) {
                      const externalFiles = computeExternalFiles(patchData.files)
                      Session.updatePartSync({
                        ...partBase(),
                        type: "patch",
                        hash: patchData.hash,
                        files: patchData.files,
                        ...(externalFiles.length > 0 ? { externalFiles } : {}),
                      })
                    }
                  })
                  Recorder.emit({
                    type: "step.finish",
                    sessionID: input.sessionID,
                    messageID: input.assistantMessage.id,
                    stepIndex: attempt,
                    finishReason: usedTools ? "tool-calls" : finishReason,
                    tokens: {
                      input: usage.tokens.input,
                      output: usage.tokens.output,
                      reasoning: usage.tokens.reasoning,
                      cache: usage.tokens.cache,
                    },
                  })
                  const requestTiming = LLM.timing(stream)
                  Recorder.emit({
                    type: "llm.response",
                    sessionID: input.sessionID,
                    messageID: input.assistantMessage.id,
                    finishReason: usedTools ? "tool-calls" : finishReason,
                    tokens: {
                      input: usage.tokens.input,
                      output: usage.tokens.output,
                      reasoning: usage.tokens.reasoning,
                      cache: usage.tokens.cache,
                    },
                    // End-to-end provider latency includes model resolution,
                    // local-engine readiness, prefill, and decoding. Step part
                    // timestamps remain anchored to the SDK start-step event.
                    latencyMs: Date.now() - requestStartedAt,
                    ...(requestTiming ? { timing: requestTiming } : {}),
                    stepIndex: attempt,
                  })
                  if (stepParts.length > 0) {
                    Recorder.emit({
                      type: "llm.output",
                      sessionID: input.sessionID,
                      messageID: input.assistantMessage.id,
                      stepIndex: attempt,
                      parts: stepParts,
                    })
                  }
                  // Phase 5: emit agent-optimization trace for local analysis.
                  {
                    const profile = longAgentProfileForModel(input.model.id, input.model.providerID, {
                      contextWindow: input.model.limit.context,
                      thinking: input.model.capabilities.reasoning,
                      toolCalling: input.model.capabilities.toolcall,
                    })
                    const routeClass: AgentOptimizationTrace.RouteClass =
                      profile.contextPackingBudget === "wide" ? "premium" : "cheap"
                    const failureDetect = AgentOptimizationTrace.detectRepeatedFailure(stepErrorSurfaces)
                    const contextPack = LongAgentContextPacker.pack({
                      tokenBudget: profile.contextPackTokenBudget,
                      touchedFiles: stepTouchedFiles,
                      toolConstraints:
                        stepToolCallCount > 0 ? `${stepToolCallCount} tool call(s) observed in this step.` : undefined,
                      historicalFailures: failureDetect.detected
                        ? [`${failureDetect.surface ?? "unknown"} repeated ${failureDetect.count ?? 0} times`]
                        : undefined,
                    })
                    const tierCounts = [0, 1, 2, 3].map(
                      (tier) => contextPack.entries.filter((entry) => entry.tier === tier).length,
                    ) as [number, number, number, number]
                    const verification = AgentOptimizationTrace.verificationStatusFromObservations({
                      observations: stepToolObservations,
                      repeatedFailureDetected: failureDetect.detected,
                    })
                    const traceEvent: AgentOptimizationTrace.TraceEvent = {
                      sessionID: input.sessionID,
                      eventID: `${input.sessionID}-step-${attempt}`,
                      timestamp: new Date().toISOString(),
                      routeClass,
                      providerID: input.model.providerID,
                      modelID: input.model.id,
                      contextPackSummary: AgentOptimizationTrace.contextPackSummary(
                        contextPack.totalTokens,
                        tierCounts,
                        contextPack.droppedTiers,
                      ),
                      toolCallCount: stepToolCallCount,
                      repeatedFailureCount: failureDetect.count ?? 0,
                      repeatedFailureSignal: failureDetect.detected,
                      verificationCommand: verification.command,
                      verificationStatus: verification.status,
                      patchOutcome: patchData ? "accepted" : "not-attempted",
                      cacheReadTokens: usage.tokens.cache.read,
                      cacheWriteTokens: usage.tokens.cache.write,
                      inputTokens: usage.tokens.input,
                      outputTokens: usage.tokens.output,
                    }
                    Recorder.emit({
                      type: "agent.optimization.trace",
                      stepIndex: attempt,
                      ...traceEvent,
                    })
                    log.info("agent-optimization-trace", {
                      command: "session.processor.trace",
                      status: "ok",
                      trace: AgentOptimizationTrace.serialize(traceEvent),
                    })
                  }
                  SessionSummary.summarize(
                    {
                      sessionID: input.sessionID,
                      messageID: input.assistantMessage.parentID,
                    },
                    input.messages,
                  ).catch((e) => log.warn("summarize failed", { error: e }))
                  if (
                    !input.assistantMessage.summary &&
                    (await SessionCompaction.isOverflow({
                      tokens: usage.tokens,
                      model: input.model,
                      // Providers that omit `usage` leave effectiveTokenTotal at
                      // 0; fall back to the ledger's estimate of the request we
                      // just sent so auto-compaction still engages.
                      fallbackTokens: TokenLedger.forSession(input.sessionID).lastTotal(),
                    }))
                  ) {
                    needsCompaction = true
                  }
                  // Retry limits apply to consecutive provider failures. The
                  // concurrency-limit streak is cleared at finish-step: a
                  // completed step means the provider is currently admitting
                  // requests, so past pool contention should not keep
                  // stretching future retry delays for this provider. The
                  // network failure streak is cleared only after the terminal
                  // `finish` event (below), because a `finish-step` can still
                  // be followed by a severed connection (STAB-14).
                  SessionRetry.recordConcurrencySuccess(input.model.providerID)
                  // ADR-258: bound the summed tool output of this step. Each
                  // result already carries its per-tool truncation; this pass
                  // spills the largest emitted outputs through the same
                  // Truncate path (head preview + spill file note) until the
                  // projected total fits the budget. Errors count toward the
                  // total but are never spill candidates. Call ids and result
                  // order are unchanged, only output text shrinks, and a
                  // spilled result keeps at least a 2 KB preview.
                  if (stepToolResults.length > 0) {
                    const overrideBytes = (await Config.get()).tool_output?.step_budget_bytes
                    const budgetBytes = ToolResultBudget.resolveBudgetBytes({
                      contextTokens: input.model.limit.context,
                      overrideBytes,
                    })
                    const plan = ToolResultBudget.plan({
                      results: stepToolResults.map((entry) => ({ bytes: entry.bytes, error: entry.error })),
                      budgetBytes,
                    })
                    for (const index of plan.spill) {
                      const entry = stepToolResults[index]!
                      try {
                        const truncated = await Truncate.output(entry.text, {
                          maxBytes: ToolResultBudget.PREVIEW_FLOOR_BYTES,
                        })
                        if (!truncated.truncated) continue
                        const state = entry.part.state
                        if (state.status !== "completed") continue
                        await Session.updatePart.force({
                          ...entry.part,
                          state: { ...state, output: truncated.content },
                        })
                      } catch (error) {
                        log.warn("step tool-result budget spill failed", {
                          error,
                          sessionID: input.sessionID,
                          callID: entry.part.callID,
                        })
                      }
                    }
                    if (plan.spill.length > 0) {
                      log.info("step tool-result budget applied", {
                        command: "session.processor.step-budget",
                        status: "ok",
                        sessionID: input.sessionID,
                        messageID: input.assistantMessage.id,
                        stepIndex: attempt,
                        budgetBytes,
                        results: stepToolResults.length,
                        spilled: plan.spill.length,
                        projectedBytes: plan.projectedBytes,
                      })
                    }
                  }
                  break

                case "text-start":
                  currentText = {
                    ...partBase(),
                    type: "text",
                    text: "",
                    time: {
                      start: Date.now(),
                    },
                    metadata: value.providerMetadata,
                  }
                  emptyAttemptParts.add(currentText.id)
                  await partWriteBatcher.forceImmediate(currentText)
                  break

                case "text-delta":
                  // Same as reasoning-delta: never trim() the accumulated text per delta.
                  const textNonBlank = value.text.trim().length > 0
                  if (textNonBlank) replayUnsafe = true
                  if (currentText) {
                    const offset = currentText.text.length
                    currentText.text += value.text
                    if (textNonBlank) emptyAttemptParts.delete(currentText.id)
                    guardStreamOutput("text", value.text)
                    if (value.providerMetadata) currentText.metadata = value.providerMetadata
                    deltaBatcher.push(currentText.id, value.text, offset)
                    // Coalesce progress snapshots so multi-KB streams do not
                    // issue one DB write per provider delta (PERF-05).
                    partWriteBatcher.schedule({ ...currentText })
                  }
                  break

                case "text-end":
                  if (currentText) {
                    deltaBatcher.flush()?.catch((err) => log.warn("delta flush failed", { error: err }))
                    currentText.text = currentText.text.trimEnd()
                    const textOutput = await Plugin.trigger(
                      "experimental.text.complete",
                      {
                        sessionID: input.sessionID,
                        messageID: input.assistantMessage.id,
                        partID: currentText.id,
                      },
                      { text: currentText.text },
                    )
                    currentText.text = textOutput.text
                    if (currentText.text.trim()) emptyAttemptParts.delete(currentText.id)
                    // DSML markup annotation (ADR-064 D3): DeepSeek-class
                    // models sometimes emit raw tool-call markup as plain text
                    // when a gateway fails to translate tool calls. The markup
                    // is never parsed or executed — annotate the stored text so
                    // users understand what happened. Requiring an
                    // `invoke name=` guards against text merely discussing the
                    // format.
                    if (
                      currentText.text.includes("<｜｜DSML｜｜tool_calls") &&
                      currentText.text.includes("invoke name=")
                    ) {
                      currentText.text +=
                        "\n\n[AX Code: the provider emitted raw tool-call markup (DSML) as plain text. " +
                        "It was not executed. This usually means the gateway failed to translate tool calls — " +
                        "consider switching model or reporting the provider.]"
                      log.warn("provider emitted raw DSML tool-call markup as plain text", {
                        sessionID: input.sessionID,
                        providerID: input.model.providerID,
                        modelID: input.model.id,
                      })
                    }
                    currentText.time = {
                      start: currentText.time?.start ?? Date.now(),
                      end: Date.now(),
                    }
                    if (value.providerMetadata) currentText.metadata = value.providerMetadata
                    stepParts.push({ type: "text", text: currentText.text })
                    await partWriteBatcher.forceImmediate(currentText)
                  }
                  currentText = undefined
                  break

                case "finish":
                  receivedFinish = true
                  break

                default:
                  log.info("unhandled", {
                    ...value,
                  })
                  continue
              }
              if (needsCompaction) {
                // Make the in-flight parts durable before the first await: a
                // slow delta subscriber can hold up the flush below for long.
                // See `persistEarly` for why the writes are silent.
                if (currentText) {
                  finalizeBufferedPart(currentText, { overwriteEndTime: false })
                  persistEarly(currentText)
                }
                for (const part of Object.values(reasoningMap)) {
                  finalizeBufferedPart(part, { overwriteEndTime: false })
                  persistEarly(part)
                }
                // Await delta flush so all detached events are delivered
                // before compaction rewrites history (BUG-4).
                await deltaBatcher.flush()
                // The silent writes above are stored before compaction
                // rewrites history. A failed one is already reported through
                // onError, and the announcement below stores the part again.
                await partWriteBatcher.flush().catch(() => undefined)
                // Every delta of these parts has been delivered: announce them
                // now (see `announceFinal`).
                for (const part of [...(currentText ? [currentText] : []), ...Object.values(reasoningMap)]) {
                  announceFinal(part)
                }
                // Reset error pattern tracker on compaction — the context
                // window is about to be rewritten, so stale pattern counts
                // would mislead guidance in the new context.
                ToolErrorPatternTracker.reset(input.sessionID)
                resetShortLivedToolLoopState()
                break
              }
            }
            // Only the terminal `finish` event proves the provider stream
            // completed, so only it restores the retry budget. A `finish-step`
            // can arrive with valid usage and still be followed by a severed
            // connection; resetting there let every retry restart the budget
            // and loop forever without ever exhausting it.
            if (receivedFinish) {
              attempt = 0
              // A completed stream is the only proof the provider path is
              // healthy, so clear the network failure streak here rather than
              // at finish-step (STAB-14).
              SessionRetry.recordNetworkSuccess(input.model.providerID)
            }
            // If the stream ended without a "finish" event and we're not
            // doing compaction, the connection was likely severed by a
            // network interruption. Throw so the catch path triggers retry.
            if (!receivedFinish && !needsCompaction) {
              if (input.abort.aborted) {
                // An abort landing between the last chunk and the stream
                // closing never throws — the stream simply ends — so without
                // this branch the attempt fell through to the shared
                // finalization below and returned "continue" with no error
                // recorded, unlike every other abort path (see the
                // abort-during-retry-sleep handling in the catch). Record the
                // same AbortedError those paths record; the finalization's
                // `if (input.assistantMessage.error) return "stop"` then
                // returns the same result they return.
                input.assistantMessage.error = new MessageV2.AbortedError({
                  message: "Aborted while streaming a response",
                }).toObject()
              } else {
                throw new MessageV2.APIError({
                  message: "Stream ended without finish event — possible network interruption",
                  isRetryable: true,
                }).toObject()
              }
            }
          } catch (e: unknown) {
            streamErrored = true
            // The provider request is over the moment control reaches this
            // catch. Release the concurrency slot here rather than only in
            // the `finally` below: that finally waits for this whole catch —
            // including the `deps.sleep` backoff (30-120s for
            // concurrency-limit errors) and any media-recovery projection —
            // so a finally-only release pinned the slot and its
            // cross-process lease with no request in flight for the entire
            // backoff, blocking other sessions on the same provider. The
            // next attempt re-acquires fresh at the top of the loop. Disposal
            // is idempotent, but clearing the variable keeps the finally from
            // releasing a second time.
            _providerSlot?.[Symbol.dispose]()
            _providerSlot = undefined
            deltaBatcher.flush()?.catch((err) => log.warn("delta flush failed", { error: err }))
            resetShortLivedToolLoopState()
            const errStack = e instanceof Error ? e.stack : undefined
            const errName = e instanceof Error ? e.name : (e as { constructor?: { name?: string } })?.constructor?.name
            const errMessage = toErrorMessage(e)
            log.error("process failed", {
              sessionId: input.sessionID,
              command: "session.process",
              status: "error",
              errorCode: errName ?? "Unknown",
              error: e,
              stack: JSON.stringify(errStack),
            })
            Recorder.emit({
              type: "error",
              sessionID: input.sessionID,
              messageID: input.assistantMessage.id,
              errorType: errName ?? "Unknown",
              message: errMessage.slice(0, 2000),
              stepIndex: attempt,
            })
            const error = MessageV2.fromError(e, {
              providerID: input.model.providerID,
              usageScope: isCliUsageModel(input.model) ? "run" : "request",
              routeKey: ObservedWindow.routeKeyFor(input.model),
              sessionID: input.sessionID,
              catalogLimit: input.model.limit.context,
            })
            if (MessageV2.OutputLoopError.isInstance(error)) {
              // Truncate the looped text before the finalization below persists
              // it: the full repetition would re-induce the same pattern when
              // the aborted message is fed back on the retry, and bloats the
              // session record (observed: a 100KB reasoning part of pure loop).
              // Only the channel that tripped the guard is looped. Tagged
              // thinking can open after visible text started
              // (provider/think-tags.ts); text that was streaming normally is a
              // valid answer and must be kept whole.
              const looped = outputLoopChannel ?? (["reasoning", "text"] as const)
              for (const [channel, parts] of [
                ["reasoning", Object.values(reasoningMap)],
                ["text", currentText ? [currentText] : []],
              ] as const) {
                if (!looped.includes(channel)) continue
                for (const part of parts) part.text = StreamRepetition.truncateLoopedText(part.text)
              }
            }
            // Start-only attempts persist empty parts, but remain safe to replay.
            // Remove them before the next attempt drops their local references.
            if (!replayUnsafe) {
              // Drain progress snapshots before removal: an empty delta can
              // queue an upsert even though the attempt remains replay-safe.
              // Batcher failures are already reported; removal must still run.
              await deltaBatcher.flush()?.catch((error) => log.warn("delta flush failed", { error }))
              await partWriteBatcher.flush().catch((error) => log.warn("part flush before retry failed", { error }))
              // Keep ids after text-end/reasoning-end retire their local parts,
              // so completed empty blocks cannot leak into a recovered answer.
              for (const partID of emptyAttemptParts) {
                try {
                  await Session.removePart({
                    sessionID: input.sessionID,
                    messageID: input.assistantMessage.id,
                    partID,
                  })
                } catch (error) {
                  log.warn("failed to remove empty part before retry", { error, partID })
                }
              }
              if (currentText && currentText.text.trim().length === 0) currentText = undefined
              for (const [id, part] of Object.entries(reasoningMap)) {
                if (part.text.trim().length === 0) delete reasoningMap[id]
              }
            }
            if (replayUnsafe) {
              // Even compaction/media repair cannot replay a request that
              // already published output or started a tool.
              input.assistantMessage.error ??=
                MessageV2.APIError.isInstance(error) &&
                error.data.isRetryable &&
                MessageV2.isReplayableNetworkError(e, input.model.providerID)
                  ? new MessageV2.APIError({
                      ...error.data,
                      isRetryable: false,
                      message: `${error.data.message}. Partial output was saved; automatic retry was stopped because output or tool execution already started. Send a follow-up to continue.${error.data.metadata?.requestID ? ` Request ID: ${error.data.metadata.requestID}` : ""}`,
                      metadata: {
                        ...error.data.metadata,
                        errorCode: "stream_interrupted_after_output",
                        partialResponse: "true",
                      },
                    }).toObject()
                  : error
            } else if (MessageV2.RequestTooLargeError.isInstance(error)) {
              const recovery = options?.mediaRecovery
              let retryMedia = false
              if (recovery?.mediaCount) {
                const currentBytes = Buffer.byteLength(JSON.stringify(activeStreamInput.messages))
                let nextProjection = MediaProjection.next(activeMediaProjection)
                while (nextProjection && !input.abort.aborted) {
                  let messages: LLM.StreamInput["messages"]
                  try {
                    messages = await recovery.project(nextProjection)
                  } catch (projectionError) {
                    log.warn("media recovery projection failed", { error: projectionError })
                    break
                  }
                  if (input.abort.aborted) break
                  if (Buffer.byteLength(JSON.stringify(messages)) < currentBytes) {
                    activeStreamInput = { ...activeStreamInput, messages }
                    activeMediaProjection = nextProjection
                    recovery.onProjection?.(nextProjection)
                    retryMedia = true
                    break
                  }
                  // With one or two images the old degraded projection could
                  // resend exactly the same rejected body. Skip no-op recovery.
                  nextProjection = MediaProjection.next(nextProjection)
                }
              }
              if (retryMedia && recovery) {
                attempt++
                log.warn("provider request too large; retrying with reduced media", {
                  command: "session.process.media-recovery",
                  status: "retry",
                  sessionID: input.sessionID,
                  providerID: input.model.providerID,
                  modelID: input.model.id,
                  mediaCount: recovery.mediaCount,
                  projection: activeMediaProjection,
                  attempt,
                })
                continue
              }
              if (input.abort.aborted) {
                input.assistantMessage.error = new MessageV2.AbortedError({
                  message: "This operation was aborted",
                }).toObject()
              } else if (recovery?.protectedMediaCount) {
                // Compaction's request-size replay strips media. It cannot
                // complete a task whose current user input is still required.
                input.assistantMessage.error = new MessageV2.RequestTooLargeError({
                  ...error.data,
                  message:
                    "The provider rejected the request size. Current user attachments were preserved; automatic image reduction could not fit this request. Send smaller or fewer attachments, or use an endpoint with a larger request limit.",
                }).toObject()
              } else {
                requestTooLargeCompaction = true
                needsCompaction = true
                Session.publishError({ sessionID: input.assistantMessage.sessionID, error })
              }
            } else if (MessageV2.ContextOverflowError.isInstance(error)) {
              needsCompaction = true
              Session.publishError({
                sessionID: input.assistantMessage.sessionID,
                error,
              })
            } else {
              const retry = replayUnsafe ? undefined : SessionRetry.retryable(error, input.model.providerID)
              if (retry !== undefined) {
                attempt++
                // Concurrency-limit hits get an extended attempt budget (a
                // saturated shared pool routinely outlasts the generic
                // budget); every other retryable condition keeps the
                // generic RETRY_MAX_ATTEMPTS.
                const apiError = MessageV2.APIError.isInstance(error) ? error : undefined
                const maxAttempts = SessionRetry.maxAttemptsFor(apiError)
                if (attempt <= maxAttempts) {
                  const delay = SessionRetry.delay(attempt, apiError, input.model.providerID)
                  await SessionStatus.set(input.sessionID, {
                    type: "retry",
                    attempt,
                    message: retry,
                    next: Date.now() + delay,
                  })
                  await deps.sleep(delay, input.abort).catch((error) => {
                    if (input.abort.aborted) return
                    log.warn("retry sleep failed, retrying immediately", {
                      command: "session.prompt.process",
                      status: "error",
                      error,
                      attempt,
                      sessionID: input.sessionID,
                    })
                  })
                  if (input.abort.aborted) {
                    // An abort during the retry sleep must reach the normal
                    // give-up flow below: it finalizes this attempt's parts,
                    // persists the assistant message and returns "stop". A bare
                    // `break` left the retry loop before that finalization and
                    // returned `undefined`, so an aborted turn skipped part
                    // finalization and looked like a normal empty turn to the
                    // prompt loop.
                    input.assistantMessage.error = new MessageV2.AbortedError({
                      message: "Aborted while retrying after a transient provider failure",
                    }).toObject()
                  } else {
                    continue
                  }
                }
                const apiErrorMessage =
                  apiError && typeof apiError.data?.message === "string" ? apiError.data.message : retry
                // A stable, machine-readable code (never the message suffix
                // below) so a later automatic-requeue decision does not need
                // to parse "(stopped after N retries)" text.
                const terminalErrorCode = apiError ? SessionRetry.terminalErrorCode(apiError) : undefined
                // `??=`: an abort recorded above is the terminal cause and must
                // not be relabeled as a retry-budget exhaustion.
                input.assistantMessage.error ??=
                  apiError && apiError.data
                    ? new MessageV2.APIError({
                        ...apiError.data,
                        isRetryable: false,
                        metadata: {
                          ...apiError.data.metadata,
                          retryExhausted: "true",
                          ...(terminalErrorCode ? { errorCode: terminalErrorCode } : {}),
                        },
                        message: `${apiErrorMessage} (stopped after ${maxAttempts} retries)`,
                      }).toObject()
                    : new NamedError.Unknown({
                        message: `${retry} (stopped after ${maxAttempts} retries)`,
                      }).toObject()
              } else {
                input.assistantMessage.error ??= error
              }
              // The prompt loop decides whether this provider failure can be
              // recovered by retrying or switching providers. It publishes a
              // terminal session error and transitions to idle only after
              // that decision is final.
            }
          } finally {
            _providerSlot?.[Symbol.dispose]()
          }
          // Finalize in-flight text/reasoning parts in memory before the
          // transaction so all DB writes happen in a single batch (BUG-5). The
          // parts the compaction exit already announced are final and stay as
          // announced: they are neither finalized again nor written again.
          const finalizeOverwrite = { overwriteEndTime: streamErrored }
          const finalizedParts = [...(currentText ? [currentText] : []), ...Object.values(reasoningMap)].filter(
            (part) => !announcedFinalParts.has(part.id),
          )
          // Persist the finalized values before the first await, so the reply
          // the user already watched is durable before the snapshot patch
          // below can take long: a crash during that wait must not lose it.
          // See `persistEarly` for why the writes are silent.
          for (const part of finalizedParts) {
            finalizeBufferedPart(part, finalizeOverwrite)
            persistEarly(part)
          }
          // Resolve async snapshot before batching final DB writes
          let finalPatch: { hash: string; files: string[] } | undefined
          if (snapshot) {
            const finalSnapshot = snapshot
            try {
              const patch = await NativePerf.runAsync("session.snapshot.patch", undefined, () =>
                Snapshot.patch(finalSnapshot),
              )
              if (patch.files.length) finalPatch = patch
            } catch (err) {
              log.warn("snapshot patch failed", { error: err })
            }
            snapshot = undefined
          }
          // Drain coalesced mid-stream writes so finalization sees the latest
          // progress and does not race a pending timer (PERF-05). A failure is
          // already reported through onError and must not reject `process()`
          // past the transaction, which rewrites those parts: otherwise the
          // partial reply, the closed tool parts and the recorded error would
          // all be lost.
          await partWriteBatcher
            .flush()
            .catch((error) => log.warn("part flush before finalization failed; finalizing anyway", { error }))
          // Batch final cleanup writes in one transaction. See the sharding note
          // above the step-finish batch: this must run on the same store the
          // writes below resolve to, not unconditionally on the registry `Database`.
          input.assistantMessage.time.completed = Date.now()
          SessionShard.storeFor(input.sessionID, { write: true }).transaction(() => {
            for (const p of finalizedParts) Session.updatePartSync(p)
            if (finalPatch) {
              const externalFiles = computeExternalFiles(finalPatch.files)
              Session.updatePartSync({
                id: PartID.ascending(),
                messageID: input.assistantMessage.id,
                sessionID: input.sessionID,
                type: "patch",
                hash: finalPatch.hash,
                files: finalPatch.files,
                ...(externalFiles.length > 0 ? { externalFiles } : {}),
              })
            }
            // Use local toolcalls record instead of DB query to find incomplete tools
            for (const part of Object.values(toolcalls)) {
              if (part.type === "tool" && part.state.status !== "completed" && part.state.status !== "error") {
                Session.updatePartSync({
                  ...part,
                  state: {
                    ...part.state,
                    status: "error",
                    error: "Tool execution aborted",
                    time: {
                      start:
                        part.state.status === "running" && "time" in part.state ? part.state.time.start : Date.now(),
                      end: Date.now(),
                    },
                  },
                })
              }
            }
            Session.updateMessageSync(input.assistantMessage)
          })
          // Compaction can rewrite this message immediately after return, so
          // all detached deltas must be delivered first.
          await deltaBatcher.flush()
          if (needsCompaction) return requestTooLargeCompaction ? "compact_request_too_large" : "compact"
          if (blocked) return "stop"
          if (input.assistantMessage.error) return "stop"
          return "continue"
        }
      },
    }
    return result
  }
}
