/**
 * State projections for the headless AX Code SDK: fold typed runtime events
 * (`applyHeadlessProjectionEvent`) into a projection of sessions, messages,
 * permissions, and questions (`createHeadlessProjectionState`), with helpers
 * for pending interactive prompts and autonomous-mode effects.
 *
 * @module
 */

import type {
  Event,
  FileDiff,
  Message,
  Part,
  PermissionRequest,
  QuestionRequest,
  Session,
  SessionStatus,
  Todo,
} from "../v2/index.js"
import {
  isHeadlessRuntimeEvent,
  type HeadlessRuntimeEvent,
  type HeadlessRuntimeProbeKey,
  type HeadlessRuntimeStatusEvent,
} from "./event.js"

// Keep this public SDK projection aligned with the runtime permission policy.
// These requests must remain pending for an explicit human reply even when a
// headless consumer enables autonomous projection effects.
const INTERACTIVE_ONLY_PERMISSIONS: ReadonlySet<string> = new Set([
  "isolation_escalation",
  "bash_destructive",
  "ops_approve",
  "webmcp",
  "hook",
])
const NEVER_AUTONOMOUS_AUTOAPPROVE_PERMISSIONS: ReadonlySet<string> = new Set(["computer"])
const DEFAULT_MAX_SESSION_MESSAGES = 100
// Task-queue rows are retained newest-first up to this cap, mirroring the
// runtime's projection so a long-lived stream cannot grow without bound.
const MAX_PROJECTED_TASK_QUEUE_ITEMS = 500
const pendingPartDeltaText = new WeakMap<object, Map<string, Map<string, string>>>()

/** Projected app state folded from headless runtime events (sessions, messages, permissions, ...). */
export interface HeadlessProjectionState<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
> {
  stream_health: HeadlessStreamHealth
  permission: Record<string, PermissionRequest[]>
  question: Record<string, QuestionRequest[]>
  todo: Record<string, TTodo[]>
  session_diff: Record<string, TDiff[]>
  session_status: Record<string, TStatus>
  session_error: Record<string, unknown>
  session_risk: Record<string, TRisk>
  session_goal: Record<string, TGoal | null>
  task_queue: TTaskQueueItem[]
  session: TSession[]
  message: Record<string, TMessage[]>
  part: Record<string, TPart[]>
  vcs: { branch: string } | undefined
}

/** Health of the event stream driving a projection. */
export type HeadlessStreamHealth = "fixture" | "connecting" | "connected" | "unavailable" | "error"

/** Side effect emitted while applying an event (auto-reply, runtime probe, bootstrap reload). */
export type HeadlessProjectionEffect =
  | { type: "permission.auto_reply"; requestID: string }
  | { type: "question.auto_reply"; requestID: string; questions: QuestionRequest["questions"] }
  | { type: "runtime.probe"; key: HeadlessRuntimeProbeKey }
  | { type: "bootstrap.reload" }

/** Result of applying one event to a projection (`handled` plus any effects). */
export type HeadlessProjectionApplyResult = {
  handled: boolean
  effects: HeadlessProjectionEffect[]
}

/** Create an empty projection. Safe in any JS runtime; no I/O. */
export function createHeadlessProjectionState<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  input: { streamHealth?: HeadlessStreamHealth } = {},
): HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem> {
  return {
    stream_health: input.streamHealth ?? "connecting",
    permission: {},
    question: {},
    todo: {},
    session_diff: {},
    session_status: {},
    session_error: {},
    session_risk: {},
    session_goal: {},
    task_queue: [],
    session: [],
    message: {},
    part: {},
    vcs: undefined,
  }
}

/**
 * Projection state for events from `createHeadlessClient().subscribe()`, using
 * the generated v2 types.
 */
export type HeadlessClientProjectionState = HeadlessProjectionState<
  Session,
  Todo,
  FileDiff,
  SessionStatus,
  Message,
  Part
>

/** Create an empty projection typed for events from `createHeadlessClient().subscribe()`. */
export function createHeadlessClientProjectionState(
  input: { streamHealth?: HeadlessStreamHealth } = {},
): HeadlessClientProjectionState {
  return createHeadlessProjectionState<Session, Todo, FileDiff, SessionStatus, Message, Part>(input)
}

// Any well-formed headless runtime event; the constraint for the internal
// narrowing predicate below.
type AnyHeadlessRuntimeEvent = HeadlessRuntimeEvent<
  { id: string },
  unknown,
  unknown,
  unknown,
  { id: string; sessionID: string },
  { id: string; messageID: string }
>

// Module-local type predicate over `unknown`. The exported guard stays a plain
// boolean so it does not narrow generated `Event` unions for existing callers.
function isHeadlessProjectionEvent<TEvent extends AnyHeadlessRuntimeEvent>(event: unknown): event is TEvent {
  return isHeadlessRuntimeEvent(event)
}

/** Fold one runtime event into a projection and return any follow-up effects. */
export function applyHeadlessProjectionEvent<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  event: HeadlessRuntimeEvent<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TGoal, TTaskQueueItem>,
  options?: {
    autonomous?: boolean
    maxSessionMessages?: number
  },
): HeadlessProjectionApplyResult
/**
 * Accept events straight from `createHeadlessClient().subscribe()` for the
 * generated-type projection. Non-headless events return
 * `{ handled: false, effects: [] }`.
 */
export function applyHeadlessProjectionEvent(
  state: HeadlessClientProjectionState,
  event: Event,
  options?: {
    autonomous?: boolean
    maxSessionMessages?: number
  },
): HeadlessProjectionApplyResult
/** Implementation signature shared by the overloads above. */
export function applyHeadlessProjectionEvent<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  event: HeadlessRuntimeEvent<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TGoal, TTaskQueueItem> | Event,
  options: {
    autonomous?: boolean
    maxSessionMessages?: number
  } = {},
): HeadlessProjectionApplyResult {
  const effects: HeadlessProjectionEffect[] = []

  // `client.subscribe()` yields the generated v2 `Event` union, which contains
  // many non-headless events. Ignore those exactly like the unhandled branch
  // below instead of requiring callers to pre-filter or cast.
  if (
    !isHeadlessProjectionEvent<
      HeadlessRuntimeEvent<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TGoal, TTaskQueueItem>
    >(event)
  ) {
    return { handled: false, effects }
  }

  switch (event.type) {
    case "server.connected":
    case "server.heartbeat":
      state.stream_health = "connected"
      return { handled: true, effects }

    case "server.serialization_error":
    case "server.resync_required":
      effects.push({ type: "bootstrap.reload" })
      return { handled: true, effects }

    case "server.instance.disposed":
      state.stream_health = "unavailable"
      effects.push({ type: "bootstrap.reload" })
      return { handled: true, effects }

    case "permission.asked":
      if (
        options.autonomous &&
        event.properties.metadata?.requireInteractive !== true &&
        !INTERACTIVE_ONLY_PERMISSIONS.has(event.properties.permission) &&
        !NEVER_AUTONOMOUS_AUTOAPPROVE_PERMISSIONS.has(event.properties.permission)
      ) {
        effects.push({ type: "permission.auto_reply", requestID: event.properties.id })
        return { handled: true, effects }
      }
      appendRequest(state.permission, event.properties, true)
      return { handled: true, effects }

    case "permission.replied":
      removeRequest(state.permission, event.properties.sessionID, event.properties.requestID)
      return { handled: true, effects }

    case "question.asked":
      if (options.autonomous) {
        effects.push({
          type: "question.auto_reply",
          requestID: event.properties.id,
          questions: event.properties.questions,
        })
        return { handled: true, effects }
      }
      appendRequest(state.question, event.properties)
      return { handled: true, effects }

    case "question.replied":
    case "question.rejected":
      removeRequest(state.question, event.properties.sessionID, event.properties.requestID)
      return { handled: true, effects }

    case "todo.updated":
      state.todo[event.properties.sessionID] = event.properties.todos
      return { handled: true, effects }

    case "session.diff":
      state.session_diff[event.properties.sessionID] = event.properties.diff
      return { handled: true, effects }

    case "session.goal":
      state.session_goal[event.properties.sessionID] = event.properties.goal
      return { handled: true, effects }

    case "session.status":
      state.session_status[event.properties.sessionID] = event.properties.status
      return { handled: true, effects }

    case "session.error":
      if (event.properties.sessionID) {
        state.session_error[event.properties.sessionID] = event.properties.error
      }
      return { handled: true, effects }

    case "task.queue.created":
    case "task.queue.updated":
      upsertByID(state.task_queue, event.properties.item, true)
      if (state.task_queue.length > MAX_PROJECTED_TASK_QUEUE_ITEMS) {
        state.task_queue.splice(0, state.task_queue.length - MAX_PROJECTED_TASK_QUEUE_ITEMS)
      }
      return { handled: true, effects }

    case "task.queue.deleted":
      removeByID(state.task_queue, event.properties.id)
      return { handled: true, effects }

    case "scheduled.task.created":
    case "scheduled.task.updated":
    case "scheduled.task.deleted":
      return { handled: false, effects }

    case "session.created":
    case "session.updated":
      upsertByID(state.session, event.properties.info, true)
      return { handled: true, effects }

    case "session.deleted":
      deleteSessionState(state, event.properties.info.id)
      return { handled: true, effects }

    case "message.updated":
      upsertMessage(state, event.properties.info, options.maxSessionMessages)
      return { handled: true, effects }

    case "message.removed":
      removeMessage(state, event.properties.sessionID, event.properties.messageID)
      return { handled: true, effects }

    case "message.part.updated":
      upsertPart(state, event.properties.part)
      return { handled: true, effects }

    case "message.part.delta":
      if (event.properties.field === "text") {
        appendPartTextDelta(
          state,
          event.properties.messageID,
          event.properties.partID,
          event.properties.delta,
          event.properties.offset,
        )
      }
      return { handled: true, effects }

    case "message.part.removed":
      removePart(state, event.properties.messageID, event.properties.partID)
      return { handled: true, effects }

    case "vcs.branch.updated":
      // Generated events may omit `branch`; only store a known string branch and
      // clear the projection otherwise, mirroring the runtime's optional field.
      state.vcs = typeof event.properties.branch === "string" ? { branch: event.properties.branch } : undefined
      return { handled: true, effects }

    case "mcp.tools.changed":
      effects.push({ type: "runtime.probe", key: "mcp" })
      return { handled: true, effects }

    case "lsp.updated":
      effects.push({ type: "runtime.probe", key: "lsp" }, { type: "runtime.probe", key: "debug-engine" })
      return { handled: true, effects }

    case "provider.updated":
      return { handled: false, effects }

    case "code.index.progress":
    case "code.index.state":
      effects.push({ type: "runtime.probe", key: "debug-engine" })
      return { handled: true, effects }

    case "workflow.run.created":
    case "workflow.run.updated":
    case "workflow.run.started":
    case "workflow.run.blocked":
    case "workflow.run.paused":
    case "workflow.run.resumed":
    case "workflow.run.completed":
    case "workflow.run.failed":
    case "workflow.run.cancelled":
    case "workflow.phase.updated":
    case "workflow.phase.started":
    case "workflow.phase.completed":
    case "workflow.phase.failed":
    case "workflow.child.created":
    case "workflow.child.updated":
    case "workflow.child.started":
    case "workflow.child.completed":
    case "workflow.child.failed":
    case "workflow.child.cancelled":
    case "workflow.artifact.written":
    case "workflow.budget.appended":
    case "workflow.budget.warning":
    case "workflow.budget.exceeded":
    case "workflow.verification.attached":
      effects.push({ type: "runtime.probe", key: "workflow" })
      return { handled: true, effects }
  }

  const _exhaustive: never = event
  void _exhaustive
  return { handled: false, effects }
}

/** Which runtime subsystems a host should re-probe after a status event. */
export function runtimeProbeKeysForEvent(event: HeadlessRuntimeStatusEvent): HeadlessRuntimeProbeKey[] {
  switch (event.type) {
    case "mcp.tools.changed":
      return ["mcp"]
    case "lsp.updated":
      return ["lsp", "debug-engine"]
    case "code.index.progress":
    case "code.index.state":
      return ["debug-engine"]
    case "vcs.branch.updated":
      return []
    case "workflow.run.created":
    case "workflow.run.updated":
    case "workflow.run.started":
    case "workflow.run.blocked":
    case "workflow.run.paused":
    case "workflow.run.resumed":
    case "workflow.run.completed":
    case "workflow.run.failed":
    case "workflow.run.cancelled":
    case "workflow.phase.updated":
    case "workflow.phase.started":
    case "workflow.phase.completed":
    case "workflow.phase.failed":
    case "workflow.child.created":
    case "workflow.child.updated":
    case "workflow.child.started":
    case "workflow.child.completed":
    case "workflow.child.failed":
    case "workflow.child.cancelled":
    case "workflow.artifact.written":
    case "workflow.budget.appended":
    case "workflow.budget.warning":
    case "workflow.budget.exceeded":
    case "workflow.verification.attached":
      return ["workflow"]
  }
  return []
}

function appendRequest<TRequest extends { id: string; sessionID: string }>(
  target: Record<string, TRequest[]>,
  request: TRequest,
  complete = false,
) {
  const list = target[request.sessionID] ?? []
  upsertByID(list, request, complete)
  target[request.sessionID] = list
}

function removeRequest<TRequest extends { id: string }>(
  target: Record<string, TRequest[]>,
  sessionID: string,
  requestID: string,
) {
  target[sessionID] = (target[sessionID] ?? []).filter((request) => request.id !== requestID)
}

function upsertByID<T extends { id: string }>(list: T[], item: T, complete = false) {
  const result = binarySearch(list, item.id, (entry) => entry.id)
  if (result.found) {
    mergeSnapshotInPlace(list[result.index], item, complete)
    return
  }
  list.splice(result.index, 0, item)
}

// A complete snapshot omits cleared optional fields (`JSON.stringify` drops
// `undefined`), so a key absent from `incoming` must be deleted or the cleared
// value lingers forever. Mirrors the runtime's projection reducer.
function mergeSnapshotInPlace<T extends { id: string }>(existing: T, incoming: T, complete = false) {
  if (complete) {
    for (const key of Object.keys(existing) as Array<keyof T>) {
      if (!Object.prototype.hasOwnProperty.call(incoming, key)) delete existing[key]
    }
  }
  for (const key of Object.keys(incoming) as Array<keyof T>) {
    existing[key] = incoming[key]
  }
}

function deleteSessionState<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  sessionID: string,
) {
  state.session = state.session.filter((session) => session.id !== sessionID)
  state.task_queue = state.task_queue.filter((item) => {
    const scoped = item as TTaskQueueItem & { sessionID?: string }
    return scoped.sessionID !== sessionID
  })
  for (const message of state.message[sessionID] ?? []) {
    delete state.part[message.id]
    clearPendingMessageDeltaText(state, message.id)
  }
  delete state.permission[sessionID]
  delete state.question[sessionID]
  delete state.todo[sessionID]
  delete state.session_diff[sessionID]
  delete state.session_status[sessionID]
  delete state.session_error[sessionID]
  delete state.session_risk[sessionID]
  delete state.session_goal[sessionID]
  delete state.message[sessionID]
}

function upsertMessage<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  message: TMessage,
  maxSessionMessages = DEFAULT_MAX_SESSION_MESSAGES,
) {
  const list = state.message[message.sessionID] ?? []
  upsertByID(list, message, true)
  for (const removed of shiftOverflow(list, maxSessionMessages)) {
    delete state.part[removed.id]
    clearPendingMessageDeltaText(state, removed.id)
  }
  state.message[message.sessionID] = list
}

function removeMessage<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk = unknown,
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  sessionID: string,
  messageID: string,
) {
  removeByID(state.message[sessionID] ?? [], messageID)
  delete state.part[messageID]
  clearPendingMessageDeltaText(state, messageID)
}

function upsertPart<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk,
  TGoal,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  part: TPart,
) {
  const list = state.part[part.messageID] ?? []
  const result = binarySearch(list, part.id, (entry) => entry.id)
  if (result.found) mergePartSnapshotInPlace(state, list[result.index], part)
  else list.splice(result.index, 0, part)
  state.part[part.messageID] = list
}

function appendPartTextDelta<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk,
  TGoal,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  messageID: string,
  partID: string,
  delta: string,
  offset?: number,
) {
  const list = state.part[messageID] ?? []
  const result = binarySearch(list, partID, (entry) => entry.id)
  if (!result.found) return
  const part = list[result.index] as TPart & { type?: string; text?: string; time?: { end?: unknown } }
  if (part.type !== "text" && part.type !== "reasoning") return
  // A terminal snapshot carries the whole final text and is authoritative.
  // The delta channel and the snapshot channel drain independently, so a
  // batch can still be in delivery when the finished part arrives: applying
  // it afterwards re-added trailing whitespace the processor trimmed, or
  // streamed characters a completion hook had replaced.
  if (typeof part.time?.end === "number") return
  const current = part.text ?? ""
  let next: string
  if (typeof offset === "number") {
    if (offset > current.length) return
    next = current + delta.slice(current.length - offset)
  } else {
    next = current + delta
  }
  if (next === current) return
  part.text = next
  setPendingPartDeltaText(state, messageID, partID, next)
}

function removePart<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TRisk,
  TGoal,
  TTaskQueueItem extends { id: string } = { id: string },
>(
  state: HeadlessProjectionState<TSession, TTodo, TDiff, TStatus, TMessage, TPart, TRisk, TGoal, TTaskQueueItem>,
  messageID: string,
  partID: string,
) {
  removeByID(state.part[messageID] ?? [], partID)
  clearPendingPartDeltaText(state, messageID, partID)
}

function mergePartSnapshotInPlace<TPart extends { id: string; messageID: string }>(
  state: object,
  existing: TPart,
  incoming: TPart,
) {
  const previous = (existing as { text?: unknown }).text
  const next = (incoming as { text?: unknown }).text
  const pending = getPendingPartDeltaText(state, incoming.messageID, incoming.id)
  const terminal = typeof (incoming as { time?: { end?: unknown } }).time?.end === "number"
  // Only protect text actually extended by a delta and not yet acknowledged
  // by an equal/newer snapshot. Otherwise a legitimate prefix rollback would
  // be indistinguishable from a stale coalesced snapshot and ignored forever.
  // A terminal snapshot is authoritative and may legitimately trim trailing
  // whitespace from the accumulated stream.
  const preservePendingDelta =
    !terminal &&
    typeof pending === "string" &&
    previous === pending &&
    typeof next === "string" &&
    next.length < pending.length &&
    pending.startsWith(next)

  for (const key of Object.keys(incoming) as Array<keyof TPart>) {
    if (key === "text" && preservePendingDelta) continue
    existing[key] = incoming[key]
  }
  if (Object.prototype.hasOwnProperty.call(incoming, "text") && !preservePendingDelta) {
    clearPendingPartDeltaText(state, incoming.messageID, incoming.id)
  }
}

function getPendingPartDeltaText(state: object, messageID: string, partID: string) {
  return pendingPartDeltaText.get(state)?.get(messageID)?.get(partID)
}

function setPendingPartDeltaText(state: object, messageID: string, partID: string, text: string) {
  let messages = pendingPartDeltaText.get(state)
  if (!messages) {
    messages = new Map()
    pendingPartDeltaText.set(state, messages)
  }
  let parts = messages.get(messageID)
  if (!parts) {
    parts = new Map()
    messages.set(messageID, parts)
  }
  parts.set(partID, text)
}

function clearPendingPartDeltaText(state: object, messageID: string, partID: string) {
  const messages = pendingPartDeltaText.get(state)
  const parts = messages?.get(messageID)
  if (!messages || !parts) return
  parts.delete(partID)
  if (parts.size === 0) messages.delete(messageID)
  if (messages.size === 0) pendingPartDeltaText.delete(state)
}

function clearPendingMessageDeltaText(state: object, messageID: string) {
  const messages = pendingPartDeltaText.get(state)
  if (!messages) return
  messages.delete(messageID)
  if (messages.size === 0) pendingPartDeltaText.delete(state)
}

function removeByID<T extends { id: string }>(list: T[], id: string) {
  const result = binarySearch(list, id, (entry) => entry.id)
  if (!result.found) return undefined
  const [removed] = list.splice(result.index, 1)
  return removed
}

function shiftOverflow<T>(list: T[], maxSize: number) {
  const finiteMaxSize = Number.isFinite(maxSize) ? maxSize : DEFAULT_MAX_SESSION_MESSAGES
  const limit = Math.max(0, Math.floor(finiteMaxSize))
  if (list.length <= limit) return []
  return list.splice(0, list.length - limit)
}

function binarySearch<T>(array: T[], id: string, compare: (item: T) => string): { found: boolean; index: number } {
  let left = 0
  let right = array.length - 1
  while (left <= right) {
    const mid = Math.floor((left + right) / 2)
    const midId = compare(array[mid])
    if (midId === id) return { found: true, index: mid }
    if (midId < id) left = mid + 1
    else right = mid - 1
  }
  return { found: false, index: left }
}
