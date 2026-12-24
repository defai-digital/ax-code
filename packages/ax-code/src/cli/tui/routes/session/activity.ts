import type { Part } from "@ax-code/sdk/v2"
import type { ReplayEvent } from "@/replay/event"
import { Env } from "@/util/env"
import { agentControlActivityItems } from "./agent-control-activity"
import { routeEvent, type AgentInfo } from "./route"

export type Activity = {
  id: string
  icon: string
  label: string
  status: string
  tool: string
  time?: number
  description?: string
  category: string
}

export function statusLabel(status: string): string {
  switch (status) {
    case "completed":
      return "ok"
    case "error":
      return "ERR"
    case "running":
      return "running"
    case "pending":
      return "pending"
    case "fast":
      return "fast"
    case "standard":
      return "standard"
    case "delegate":
      return "delegate"
    case "switch":
      return "switch"
    case "blocked":
      return "blocked"
    case "assess":
      return "assess"
    case "plan":
      return "plan"
    case "await_approval":
      return "approval"
    case "execute":
      return "exec"
    case "validate":
      return "validate"
    case "recover":
      return "recover"
    case "summarize":
      return "summary"
    case "complete":
      return "done"
    case "deep":
      return "deep"
    case "xdeep":
      return "xdeep"
    case "passed":
      return "passed"
    case "failed":
      return "failed"
    case "allow":
      return "allow"
    case "ask":
      return "ask"
    case "deny":
      return "deny"
    case "allow_with_checkpoint":
      return "checkpoint"
    case "approved":
      return "approved"
    case "rejected":
      return "rejected"
    case "not_required":
      return "skip"
    default:
      return status
  }
}

export function activityIcon(tool: string): string {
  switch (tool) {
    case "bash":
      return "$"
    case "read":
      return "\u2192"
    case "edit":
    case "write":
      return "\u270E"
    case "glob":
    case "grep":
    case "codesearch":
      return "\u2315"
    case "webfetch":
    case "websearch":
      return "\u2295"
    case "task":
      return "\u25C8"
    case "route.delegate":
      return "↳"
    case "route.switch":
      return "⇄"
    default:
      return "\u00B7"
  }
}

export function activityLabel(part: Part): string {
  if (part.type !== "tool") return ""
  const state = part.state as { status: string; title?: string; error?: string }
  if (state.title) {
    const title = Env.redactForRecord(state.title)
    return title.length > 33 ? title.slice(0, 30) + "..." : title
  }
  if (state.status === "pending") return `${part.tool} (pending)`
  if (state.status === "error" && state.error) {
    const label = Env.redactForRecord(`${part.tool}: ${state.error}`).replace(/\n/g, " ")
    return label.length > 33 ? label.slice(0, 30) + "..." : label
  }
  return part.tool
}

function toolItem(part: Part): Activity | undefined {
  if (part.type !== "tool") return
  const state = part.state as {
    status: string
    time?: { start: number; end?: number }
  }
  return {
    id: part.id,
    icon: activityIcon(part.tool),
    label: activityLabel(part),
    status: state.status,
    tool: part.tool,
    time: state.time?.start,
    category: part.tool,
  }
}

function routeItem(row: { event_data: ReplayEvent; time_created: number }, agents?: AgentInfo[]): Activity | undefined {
  const item = routeEvent(row, agents)
  if (!item) return
  return {
    id: item.id,
    icon: item.icon,
    label: item.title,
    status: item.mode,
    tool: `route.${item.mode}`,
    time: item.time,
    description: item.detail,
    category: "routing",
  }
}

/**
 * Activity rows derived from the event log only. Callers that re-run on every
 * tool-part event but whose rows change far less often memoize this part and
 * pass it to activityItems, which keeps the same concatenation order.
 */
export function rowActivityItems(rows: { event_data: ReplayEvent; time_created: number }[], agents?: AgentInfo[]) {
  return [...rows.map((row) => routeItem(row, agents)).filter((item) => !!item), ...agentControlActivityItems(rows)]
}

type ActivityCandidate = { kind: "tool"; time: number; part: Part } | { kind: "row"; time: number; item: Activity }

export function activityItems(
  parts: Part[],
  rows: { event_data: ReplayEvent; time_created: number }[],
  agents?: AgentInfo[],
  limit?: number,
  rowItems: Activity[] = rowActivityItems(rows, agents),
) {
  if (limit === undefined) {
    const all = [...parts.map(toolItem).filter((item) => !!item), ...rowItems]
    return all.toSorted((a, b) => (b.time ?? 0) - (a.time ?? 0))
  }
  if (limit <= 0) return []
  // Bounded selection for callers that render only the newest few rows: the
  // sidebar recomputes this on every tool-part event, so pick the newest
  // candidates by time BEFORE building their Activity (label redaction runs a
  // dozen regexes per tool part) and only build the rows that can be returned.
  // Inserting only before strictly smaller times keeps ties in production
  // order, matching the stable full sort.
  const top: ActivityCandidate[] = []
  const consider = (candidate: ActivityCandidate) => {
    let index = top.length
    while (index > 0 && top[index - 1]!.time < candidate.time) index--
    if (index >= limit) return
    top.splice(index, 0, candidate)
    if (top.length > limit) top.pop()
  }
  for (const part of parts) {
    if (part.type !== "tool") continue
    const state = part.state as { time?: { start: number; end?: number } }
    consider({ kind: "tool", time: state.time?.start ?? 0, part })
  }
  for (const item of rowItems) {
    consider({ kind: "row", time: item.time ?? 0, item })
  }
  return top.map((candidate) => (candidate.kind === "tool" ? toolItem(candidate.part)! : candidate.item))
}
