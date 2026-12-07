import { afterEach, expect, test, vi } from "vitest"
import { createRoot, flush } from "solid-js"
import { createDebouncedSignal } from "@/cli/tui/util/signal"

afterEach(() => {
  vi.useRealTimers()
})

test("debounces terminal input and drops pending input when the dialog closes", () => {
  vi.useFakeTimers()
  const { search, setSearch, close } = createRoot((close) => {
    const [search, setSearch] = createDebouncedSignal("", 150)
    return { search, setSearch, close }
  })

  try {
    setSearch("a")
    vi.advanceTimersByTime(100)
    setSearch("ax")
    vi.advanceTimersByTime(149)
    flush()
    expect(search()).toBe("")

    vi.advanceTimersByTime(1)
    flush()
    expect(search()).toBe("ax")

    setSearch("ax code")
    setSearch.clear()
    vi.advanceTimersByTime(150)
    flush()
    expect(search()).toBe("ax")

    setSearch("closed")
  } finally {
    close()
  }

  vi.advanceTimersByTime(150)
  flush()
  expect(search()).toBe("ax")
})
