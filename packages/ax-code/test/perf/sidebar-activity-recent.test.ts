import { describe, expect, test } from "vitest"
import { activityItems, rowActivityItems } from "@/cli/tui/routes/session/activity"
import type { ReplayEvent } from "@/replay/event"
import type { Part } from "@ax-code/sdk/v2"

// Perf fix (finding 2): the sidebar activity memo used to load the ENTIRE
// session event log (up to 10k rows) on every streamed part update. It now
// fetches only the most recent ~100 rows (recentBySessionWithTimestamp),
// because the activity list only ever renders the 10 newest items. This test
// proves the visible output (top 10) is identical whether we feed activityItems
// the full log or just the most recent 100 rows — the justification for the
// LIMITed query.

function routeRow(messageID: string, time: number) {
  return {
    event_data: {
      sessionID: "s1",
      type: "agent.route",
      messageID,
      routeMode: "switch",
      fromAgent: "build",
      toAgent: "review",
      confidence: 0.9,
    } as unknown as ReplayEvent,
    time_created: time,
  }
}

function toolPart(id: string, start: number): Part {
  return {
    id,
    type: "tool",
    tool: "read",
    state: { status: "completed", time: { start } },
  } as unknown as Part
}

describe("sidebar activity recent-rows equivalence", () => {
  test("top 10 items are identical from the full log vs the most recent 100 rows", () => {
    // 150 route events in ascending time/sequence order — larger than the
    // 100-row window the sidebar now requests.
    const fullRows = Array.from({ length: 150 }, (_, i) => routeRow(`m${i}`, i + 1))
    // A handful of older tool parts that are passed identically in both cases.
    const parts = [toolPart("p1", 5), toolPart("p2", 12)]

    // recentBySessionWithTimestamp returns the newest `limit` rows in ascending
    // sequence order — i.e. the tail of the log.
    const recentRows = fullRows.slice(-100)

    const fromFull = activityItems(parts, fullRows, []).slice(0, 10)
    const fromRecent = activityItems(parts, recentRows, []).slice(0, 10)

    expect(fromRecent).toEqual(fromFull)
    // Sanity: the visible items really are the newest ones.
    expect(fromFull[0].time).toBe(150)
    expect(fromFull.length).toBe(10)
  })

  test("short sessions (fewer than the window) are unaffected", () => {
    const rows = Array.from({ length: 8 }, (_, i) => routeRow(`m${i}`, i + 1))
    const fromFull = activityItems([], rows, []).slice(0, 10)
    const fromRecent = activityItems([], rows.slice(-100), []).slice(0, 10)
    expect(fromRecent).toEqual(fromFull)
  })
})

function timedToolPart(id: string, start: number | undefined): Part {
  return {
    id,
    type: "tool",
    tool: "read",
    state: { status: "completed", time: start === undefined ? undefined : { start } },
  } as unknown as Part
}

describe("sidebar activity bounded selection", () => {
  test("limit selects the same newest items as sorting everything, ties included", () => {
    const rows = Array.from({ length: 60 }, (_, i) => routeRow(`m${i}`, Math.floor(i / 4) + 1))
    const parts = [
      timedToolPart("p1", 3),
      timedToolPart("p2", 15),
      timedToolPart("p3", 15),
      timedToolPart("p4", undefined),
      timedToolPart("p5", 16),
    ]
    for (const limit of [1, 3, 10, 25, 200]) {
      expect(activityItems(parts, rows, [], limit)).toEqual(activityItems(parts, rows, []).slice(0, limit))
    }
    expect(activityItems([], [], [], 10)).toEqual([])
    expect(activityItems(parts, [], [], 10)).toEqual(activityItems(parts, [], []).slice(0, 10))
  })
})

describe("sidebar activity limited-selection equivalence", () => {
  test("limited result equals the full-sort slice for generated parts, ties, missing times and rows", () => {
    const rows = Array.from({ length: 80 }, (_, i) => routeRow(`m${i}`, Math.floor(i / 3) % 9))
    const parts: Part[] = []
    for (let i = 0; i < 240; i++) {
      if (i % 19 === 0) {
        parts.push({ id: `text-${i}`, type: "text", text: "ignored" } as unknown as Part)
      } else if (i % 11 === 0) {
        parts.push(timedToolPart(`p${i}`, undefined))
      } else {
        parts.push(timedToolPart(`p${i}`, Math.floor(i / 4) % 10))
      }
    }
    const full = activityItems(parts, rows, [])
    expect(full.length).toBeGreaterThan(50)
    for (const limit of [0, 1, 2, 7, 10, 25, 100, 500]) {
      expect(activityItems(parts, rows, [], limit)).toEqual(full.slice(0, limit))
    }
    const rowItems = rowActivityItems(rows, [])
    for (const limit of [1, 7, 25]) {
      expect(activityItems(parts, rows, [], limit, rowItems)).toEqual(full.slice(0, limit))
    }
  })
})

describe("sidebar activity precomputed row items", () => {
  test("passing memoized row items yields the same result as deriving them inline", () => {
    const rows = Array.from({ length: 30 }, (_, i) => routeRow(`m${i}`, i + 1))
    const parts = [toolPart("p1", 5), toolPart("p2", 12), toolPart("p3", 31)]
    const rowItems = rowActivityItems(rows, [])
    expect(activityItems(parts, rows, [], 10, rowItems)).toEqual(activityItems(parts, rows, [], 10))
    expect(activityItems(parts, rows, [], undefined, rowItems)).toEqual(activityItems(parts, rows, []))
  })
})
