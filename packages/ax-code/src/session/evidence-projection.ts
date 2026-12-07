import { createHash } from "node:crypto"
import type { ModelMessage, ToolResultPart } from "ai"

/**
 * Read-only tools whose identical visible output may be replaced by a pointer to
 * an earlier copy in the same request. Execution is never skipped: this operates
 * only on the final projected request after normal message conversion.
 */
const DEDUPE_TOOLS = new Set(["read", "grep", "glob"])

// Keep one full returned view, even when the underlying source has more data.
// Only recognized built-in pagination footers may be referenced (ADR-122).
const READ_HOLDS = ["total not counted", "Output capped", "line truncated to"]
const GREP_HOLDS = ["(Results truncated:"]
const GLOB_HOLDS = ["(Results are truncated"]

/** True when an output must stay verbatim: instruction-bearing or partial/hidden. */
function holds(toolName: string, text: string, footer?: string): boolean {
  if (text.includes("<system-reminder>")) return true
  if (text.includes("line truncated to")) return true
  if (toolName === "read") {
    if (!text.includes("<type>file</type>")) return true
    return !footer && READ_HOLDS.some((marker) => text.includes(marker))
  }
  if (toolName === "grep")
    return (
      text.includes("results or context truncated") || (!footer && GREP_HOLDS.some((marker) => text.includes(marker)))
    )
  if (toolName === "glob") return !footer && GLOB_HOLDS.some((marker) => text.includes(marker))
  return true
}

function partialFooter(toolName: string, text: string): string | undefined {
  if (toolName === "read")
    return /\n\n(\((?:Showing lines \d+-\d+\. More lines remain; total not counted\. Use offset=\d+ to continue\.|Output capped at \d+ KB\. Showing lines \d+-\d+ of file\. Use offset=\d+ to continue\.)\))\n<\/content>$/.exec(
      text,
    )?.[1]
  if (toolName === "grep")
    return /\n(\(Results truncated: showing \d+ of \d+ matches \(\d+ hidden\)\. Consider using a more specific path or pattern\.\))\n?$/.exec(
      text,
    )?.[1]
  if (toolName === "glob")
    return /\n(\(Results are truncated: showing first \d+ results(?:\.\.\.|\. Consider using a more specific path or pattern\.)\))\n?$/.exec(
      text,
    )?.[1]
  return undefined
}

type Evidence = {
  hold: boolean
  footer?: string
  identity?: string
  bytes: number
  /** The inputs this entry was computed from, kept by reference. */
  toolName: string
  value: string
}

// What a projection needs from one tool-result text, memoized per part object.
// MessageV2.toModelMessages runs on every agent step and its per-message
// conversion cache hands over the same ModelMessage objects, and so the same
// parts, for unchanged history. Without this memo each step re-scanned and
// SHA-256 hashed every historical read/grep/glob result (O(history) per step).
// Parts are immutable there, which that cache already relies on: a changed
// result is a new object. The inputs are still compared by reference on a hit,
// so an object reused with another tool name or text is recomputed.
const evidence = new WeakMap<object, Evidence>()

function evidenceOf(part: ToolResultPart): Evidence {
  const output = part.output
  if (output.type !== "text") return { hold: true, bytes: 0, toolName: part.toolName, value: "" }
  const info = evidence.get(part)
  if (info && info.toolName === part.toolName && info.value === output.value) return info
  const text = output.value
  const footer = partialFooter(part.toolName, text)
  const hold = holds(part.toolName, text, footer)
  const computed: Evidence = {
    hold,
    footer,
    identity: hold ? undefined : createHash("sha256").update(`${part.toolName}\u0000${text}`).digest("hex"),
    bytes: Buffer.byteLength(text),
    toolName: part.toolName,
    value: text,
  }
  evidence.set(part, computed) // @scan-suppress lifecycle_scan: Weak keys expire with the cached parts.
  return computed
}

/**
 * Operates on the final visible request, never on durable or conversion-cached
 * parts. Content-addressed by tool name plus exact output bytes, so a changed
 * result never collides. Only the replacement is dropped; every tool-call/result
 * pair and the first full copy are retained.
 */
export function projectToolEvidence(messages: ModelMessage[]): {
  messages: ModelMessage[]
  omittedBytes: number
  duplicates: number
} {
  const visible = new Map<string, string>()
  let omittedBytes = 0
  let duplicates = 0
  const projected = messages.map((message): ModelMessage => {
    if (message.role !== "tool") return message
    let changed = false
    const content = message.content.map((part) => {
      if (part.type !== "tool-result" || part.output.type !== "text") return part
      if (!DEDUPE_TOOLS.has(part.toolName)) return part
      const info = evidenceOf(part)
      if (info.hold) return part
      const prior = visible.get(info.identity!)
      if (prior === undefined) {
        visible.set(info.identity!, part.toolCallId)
        return part
      }
      const reference = `Exact ${part.toolName} output is already visible in tool result ${JSON.stringify(prior)}. Reuse that content; this call returned identical text.`
      const value = info.footer
        ? `${reference}\nThis is the same partial view; omitted source content is still unavailable.\n${info.footer}`
        : reference
      // Never regress request size: a pointer longer than the text it replaces
      // leaves the original output in place.
      if (Buffer.byteLength(value) >= info.bytes) return part
      changed = true
      duplicates++
      omittedBytes += info.bytes - Buffer.byteLength(value)
      return { ...part, output: { ...part.output, value } }
    })
    return changed ? { ...message, content } : message
  })
  return { messages: duplicates ? projected : messages, omittedBytes, duplicates }
}
