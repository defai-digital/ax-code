import { describe, expect, test } from "vitest"
import { stringifyMasking } from "../../src/util/json-masking"

describe("util/json-masking", () => {
  test("serializes plain objects identically to JSON.stringify", () => {
    const payload = {
      type: "tool.result",
      properties: { items: [{ id: 1 }, { id: 2 }], nested: { flag: true, count: 3 } },
    }

    expect(stringifyMasking(payload)).toBe(JSON.stringify(payload))
  })

  test("encodes bigint values as decimal strings", () => {
    expect(stringifyMasking({ sequence: 9007199254740993n })).toBe('{"sequence":"9007199254740993"}')
  })

  test("replaces true cycles with [Circular]", () => {
    const payload: Record<string, unknown> = { type: "tool.result", count: 42 }
    payload.self = payload

    const encoded = stringifyMasking(payload)

    expect(encoded).toContain('"[Circular]"')
    expect(JSON.parse(encoded!)).toEqual({ type: "tool.result", count: 42, self: "[Circular]" })
  })

  test("masks shared non-cyclic references on the second visit (differs from stringifyTolerant)", () => {
    const shared = { patterns: ["/tmp/outside/*"] }

    const encoded = stringifyMasking({ first: shared, second: shared })

    expect(JSON.parse(encoded!)).toEqual({
      first: { patterns: ["/tmp/outside/*"] },
      second: "[Circular]",
    })
  })

  test("returns undefined for undefined (raw JSON.stringify result; caller owns the fallback)", () => {
    expect(stringifyMasking(undefined)).toBeUndefined()
  })

  test("forwards space so pretty-printed callers keep their indent", () => {
    expect(stringifyMasking({ count: 1 }, 2)).toBe(JSON.stringify({ count: 1 }, null, 2))
  })

  test("propagates a throwing toJSON so callers can emit their own error frame", () => {
    expect(() =>
      stringifyMasking({
        toJSON() {
          throw new Error("boom")
        },
      }),
    ).toThrow("boom")
  })
})
