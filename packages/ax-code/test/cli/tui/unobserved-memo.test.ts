import { flush } from "solid-js"
import { describe, expect, test } from "vitest"
// The client reactivity the TUI renderer runs on. The package ESM entry
// resolves to the non-reactive server build under vitest.
const { createMemo, createRoot, createSignal } = (await import("ax-tui/solid/runtime")) as typeof import("solid-js")

// A Solid memo is eager: it recomputes on every source write even when nothing
// reads it. ReasoningPart and TextPart in routes/session/transcript.tsx keep
// per-paint and per-pulse work away from inactive parts by returning from
// inside the memo before reading the fast-changing source. This pins the
// behavior those guards rely on.
describe("Solid memo eagerness on the client build", () => {
  test("a memo is recomputed on every source write even when nothing reads it", () => {
    createRoot((dispose) => {
      const [source, setSource] = createSignal(1, { ownedWrite: true })
      let runs = 0
      const memo = createMemo(() => {
        runs++
        return source() * 2
      })
      expect(runs).toBe(1)
      setSource(2)
      flush()
      setSource(3)
      flush()
      expect(runs).toBe(3)
      expect(memo()).toBe(6)
      dispose()
    })
  })

  test("a memo that returns before reading its source is not subscribed to it", () => {
    createRoot((dispose) => {
      const [source, setSource] = createSignal("a", { ownedWrite: true })
      const [show, setShow] = createSignal(false, { ownedWrite: true })
      let runs = 0
      const content = createMemo(() => {
        runs++
        if (!show()) return ""
        return source().toUpperCase()
      })
      setSource("bb")
      flush()
      setSource("ccc")
      flush()
      expect(runs).toBe(1)
      setShow(true)
      flush()
      expect(content()).toBe("CCC")
      dispose()
    })
  })
})
