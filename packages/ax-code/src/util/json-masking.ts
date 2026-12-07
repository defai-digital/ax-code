/**
 * Circular-safe JSON.stringify for display/logging: masks EVERY revisited
 * object — including shared non-cyclic references — as "[Circular]" and
 * renders bigint as a decimal string.
 *
 * Deliberately different from stringifyTolerant (json-tolerant.ts), which
 * masks only TRUE cycles and serializes shared DAG references in full. Use
 * stringifyMasking for bounded human-readable summaries (tool titles,
 * denied-error rulesets, event-log records) where any repeated object should
 * collapse to "[Circular]".
 *
 * Returns the raw JSON.stringify result (string | undefined); callers own
 * their fallback string and error handling. Throws when serialization itself
 * throws (e.g. a throwing toJSON/getter) so callers can emit their own frame.
 *
 * `space` is forwarded to JSON.stringify for callers that pretty-print
 * (transcript). Omit it for the compact form.
 */
export function stringifyMasking(value: unknown, space?: string | number): string | undefined {
  const seen = new WeakSet<object>()
  return JSON.stringify(
    value,
    (_key, v) => {
      if (typeof v === "bigint") return v.toString()
      if (v && typeof v === "object") {
        if (seen.has(v)) return "[Circular]"
        seen.add(v)
      }
      return v
    },
    space,
  )
}
