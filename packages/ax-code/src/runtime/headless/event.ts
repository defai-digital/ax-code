import type { PermissionRequest, QuestionRequest } from "@ax-code/sdk/v2"

export const HEADLESS_RUNTIME_SCHEMA_VERSION = 1

export type HeadlessMessageEvent<
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
> =
  | { type: "message.updated"; properties: { info: TMessage } }
  | { type: "message.removed"; properties: { sessionID: string; messageID: string } }
  | { type: "message.part.updated"; properties: { part: TPart } }
  | {
      type: "message.part.delta"
      properties: {
        sessionID: string
        messageID: string
        partID: string
        field: string
        delta: string
        offset?: number
      }
    }
  | { type: "message.part.removed"; properties: { sessionID: string; messageID: string; partID: string } }

export type HeadlessRequestEvent =
  | { type: "permission.asked"; properties: PermissionRequest }
  | { type: "permission.replied"; properties: { sessionID: string; requestID: string } }
  | { type: "question.asked"; properties: QuestionRequest }
  | { type: "question.replied"; properties: { sessionID: string; requestID: string } }
  | { type: "question.rejected"; properties: { sessionID: string; requestID: string } }

export type HeadlessRuntimeProbeKey = "mcp" | "lsp" | "debug-engine" | "workflow"

/**
 * Workflow status events that refresh the workflow runtime probe.
 * The status union, HEADLESS_RUNTIME_EVENT_TYPES, and both probe switches
 * derive from this list. The public SDK headless mirror is a separate copy.
 */
export const WORKFLOW_PROBE_EVENT_TYPES = [
  "workflow.run.created",
  "workflow.run.updated",
  "workflow.run.started",
  "workflow.run.blocked",
  "workflow.run.paused",
  "workflow.run.resumed",
  "workflow.run.completed",
  "workflow.run.failed",
  "workflow.run.cancelled",
  "workflow.phase.updated",
  "workflow.phase.started",
  "workflow.phase.completed",
  "workflow.phase.failed",
  "workflow.child.created",
  "workflow.child.updated",
  "workflow.child.started",
  "workflow.child.completed",
  "workflow.child.failed",
  "workflow.child.cancelled",
  "workflow.artifact.written",
  "workflow.budget.appended",
  "workflow.budget.warning",
  "workflow.budget.exceeded",
  "workflow.verification.attached",
] as const

export type WorkflowProbeEventType = (typeof WORKFLOW_PROBE_EVENT_TYPES)[number]

export type WorkflowProbeEvent = {
  [Type in WorkflowProbeEventType]: {
    type: Type
    properties: Record<string, unknown>
  }
}[WorkflowProbeEventType]

const workflowProbeEventTypes: ReadonlySet<string> = new Set(WORKFLOW_PROBE_EVENT_TYPES)

export function isWorkflowProbeEvent<T extends { type: string }>(event: T): event is T & WorkflowProbeEvent {
  return workflowProbeEventTypes.has(event.type)
}

export type HeadlessRuntimeStatusEvent =
  | { type: "mcp.tools.changed" }
  | { type: "lsp.updated" }
  | { type: "provider.updated" }
  | { type: "code.index.progress" }
  | { type: "code.index.state" }
  | { type: "vcs.branch.updated"; properties: { branch?: string } }
  | WorkflowProbeEvent

export type HeadlessSessionEvent<TSession extends { id: string }, TTodo, TDiff, TStatus, TGoal = unknown> =
  | { type: "todo.updated"; properties: { sessionID: string; todos: TTodo[] } }
  | { type: "session.diff"; properties: { sessionID: string; diff: TDiff[] } }
  | { type: "session.goal"; properties: { sessionID: string; goal: TGoal | null } }
  | { type: "session.deleted"; properties: { info: { id: string } } }
  | { type: "session.created"; properties: { info: TSession } }
  | { type: "session.updated"; properties: { info: TSession } }
  | { type: "session.status"; properties: { sessionID: string; status: TStatus } }
  | { type: "session.error"; properties: { sessionID?: string; error: unknown } }

export type HeadlessTaskQueueEvent<TTaskQueueItem extends { id: string }> =
  | { type: "task.queue.created"; properties: { item: TTaskQueueItem } }
  | { type: "task.queue.updated"; properties: { item: TTaskQueueItem } }
  | { type: "task.queue.deleted"; properties: { id: string; projectID: string; sessionID?: string } }

export type HeadlessScheduledTaskEvent<TScheduledTask> =
  | { type: "scheduled.task.created"; properties: { task: TScheduledTask } }
  | { type: "scheduled.task.updated"; properties: { task: TScheduledTask } }
  | { type: "scheduled.task.deleted"; properties: { id: string; projectID: string; directory: string } }

export type HeadlessControlEvent =
  | { type: "server.connected"; properties: Record<string, never> }
  | { type: "server.heartbeat"; properties: Record<string, never> }
  | { type: "server.serialization_error"; properties: { error: string } }
  | {
      type: "server.resync_required"
      properties: {
        reason: "invalid_cursor" | "server_restarted" | "cursor_expired" | "cursor_ahead" | "buffer_overflow"
        cursor: string
      }
    }
  | { type: "server.instance.disposed" }

export type HeadlessRuntimeEvent<
  TSession extends { id: string },
  TTodo,
  TDiff,
  TStatus,
  TMessage extends { id: string; sessionID: string },
  TPart extends { id: string; messageID: string },
  TGoal = unknown,
  TTaskQueueItem extends { id: string } = { id: string },
  TScheduledTask = unknown,
> =
  | HeadlessRequestEvent
  | HeadlessSessionEvent<TSession, TTodo, TDiff, TStatus, TGoal>
  | HeadlessTaskQueueEvent<TTaskQueueItem>
  | HeadlessScheduledTaskEvent<TScheduledTask>
  | HeadlessMessageEvent<TMessage, TPart>
  | HeadlessRuntimeStatusEvent
  | HeadlessControlEvent

export const HEADLESS_RUNTIME_EVENT_TYPES = new Set<string>([
  "message.updated",
  "message.removed",
  "message.part.updated",
  "message.part.delta",
  "message.part.removed",
  "permission.asked",
  "permission.replied",
  "question.asked",
  "question.replied",
  "question.rejected",
  "todo.updated",
  "session.diff",
  "session.goal",
  "session.deleted",
  "session.created",
  "session.updated",
  "session.status",
  "session.error",
  "task.queue.created",
  "task.queue.updated",
  "task.queue.deleted",
  "scheduled.task.created",
  "scheduled.task.updated",
  "scheduled.task.deleted",
  "mcp.tools.changed",
  "lsp.updated",
  "provider.updated",
  "code.index.progress",
  "code.index.state",
  "vcs.branch.updated",
  ...WORKFLOW_PROBE_EVENT_TYPES,
  "server.connected",
  "server.heartbeat",
  "server.serialization_error",
  "server.resync_required",
  "server.instance.disposed",
])

export function headlessRuntimeEventType(event: unknown) {
  if (!event || typeof event !== "object") return undefined
  if (!("type" in event)) return undefined
  const value = (event as { type?: unknown }).type
  return typeof value === "string" ? value : undefined
}

export function isHeadlessRuntimeEvent(event: unknown) {
  const type = headlessRuntimeEventType(event)
  return !!type && HEADLESS_RUNTIME_EVENT_TYPES.has(type)
}

export function headlessSessionStatusType(event: unknown, sessionID?: string) {
  const candidate = eventProperties(event)
  if (!candidate || headlessRuntimeEventType(event) !== "session.status") return undefined
  if (sessionID && candidate.sessionID !== sessionID) return undefined
  const status = candidate.status
  if (!status || typeof status !== "object") return undefined
  if (!("type" in status)) return undefined
  return typeof status.type === "string" ? status.type : undefined
}

export function isHeadlessSessionIdleEvent(event: unknown, sessionID?: string) {
  return headlessSessionStatusType(event, sessionID) === "idle"
}

export function headlessSessionErrorMessage(event: unknown, sessionID?: string) {
  const candidate = eventProperties(event)
  if (!candidate || headlessRuntimeEventType(event) !== "session.error") return undefined
  if (sessionID && candidate.sessionID !== sessionID) return undefined
  const error = candidate.error
  if (!error || typeof error !== "object") return "Session error"
  const data = (error as { data?: unknown }).data
  if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
    return data.message
  }
  if ("message" in error && typeof error.message === "string") return error.message
  if ("name" in error && typeof error.name === "string") return error.name
  return "Session error"
}

function eventProperties(event: unknown) {
  if (!event || typeof event !== "object") return undefined
  if (!("properties" in event)) return undefined
  const properties = event.properties
  return properties && typeof properties === "object" ? (properties as Record<string, unknown>) : undefined
}
