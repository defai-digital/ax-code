import { afterEach, describe, expect, test, vi } from "vitest"
import {
  createExternalSessionWatch,
  EXTERNAL_SESSION_POLL_INTERVAL_MS,
  EXTERNAL_SESSION_POLL_MAX_INTERVAL_MS,
  EXTERNAL_SESSION_POLL_TIMEOUT_MS,
  latestMessageFingerprint,
  type LatestMessageInfo,
  type LatestMessagePart,
} from "../../../src/cli/tui/context/sync-external-session-watch"

type Latest = { info: LatestMessageInfo; parts: LatestMessagePart[] }

function harness(initial: { remote?: Latest; local?: Latest } = {}) {
  const timers: Array<() => void> = []
  const delays: number[] = []
  const state = {
    remote: initial.remote as Latest | undefined,
    local: initial.local as Latest | undefined,
    covered: false,
    failFetch: false,
    failResync: false,
    fetches: 0,
  }
  const resyncs: string[] = []
  const errors: unknown[] = []
  const watch = createExternalSessionWatch({
    async fetchLatest() {
      state.fetches++
      if (state.failFetch) throw new Error("backend unreachable")
      return state.remote
    },
    localFingerprint: () => latestMessageFingerprint(state.local?.info, state.local?.parts),
    isLocallyCovered: () => state.covered,
    async resync(sessionID) {
      resyncs.push(sessionID)
      if (state.failResync) throw new Error("resync failed")
      // A resync loads the store's view into the TUI.
      state.local = state.remote
    },
    onError: (_sessionID, error) => errors.push(error),
    setTimer: (run, ms) => {
      timers.push(run)
      delays.push(ms)
      return timers.length
    },
    clearTimer: () => {},
  })
  /** Runs the pending poll and waits for it to settle. */
  async function tick() {
    const run = timers.shift()
    if (!run) throw new Error("no poll scheduled")
    run()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  return { state, watch, resyncs, errors, tick, timers, delays }
}

const user = (id: string): Latest => ({ info: { id }, parts: [{ id: `${id}-text` }] })
const assistant = (id: string, completed?: number, parts: LatestMessagePart[] = []): Latest => ({
  info: { id, time: { completed } },
  parts,
})

afterEach(() => {
  vi.useRealTimers()
})

describe("latestMessageFingerprint", () => {
  test("changes when a message, part, part status or completion changes", () => {
    const base = latestMessageFingerprint({ id: "m1" }, [{ id: "p1", state: { status: "running" } }])
    expect(latestMessageFingerprint({ id: "m2" }, [{ id: "p1", state: { status: "running" } }])).not.toBe(base)
    expect(latestMessageFingerprint({ id: "m1" }, [{ id: "p1", state: { status: "completed" } }])).not.toBe(base)
    expect(latestMessageFingerprint({ id: "m1" }, [{ id: "p1", state: { status: "running" } }, { id: "p2" }])).not.toBe(
      base,
    )
    expect(
      latestMessageFingerprint({ id: "m1", time: { completed: 5 } }, [{ id: "p1", state: { status: "running" } }]),
    ).not.toBe(base)
    expect(latestMessageFingerprint(undefined, undefined)).toBe("none")
  })
})

describe("external session watch", () => {
  test("a turn another process ran is loaded without reopening the session", async () => {
    const h = harness({ remote: assistant("m1", 1), local: assistant("m1", 1) })
    h.watch.watch("ses_1")

    await h.tick()
    expect(h.resyncs).toEqual([])

    // Desktop sends an instruction: the shared store gains a user message and then its answer.
    h.state.remote = user("m2")
    await h.tick()
    expect(h.resyncs).toEqual(["ses_1"])

    h.state.remote = assistant("m3", 9, [{ id: "p1" }])
    await h.tick()
    expect(h.resyncs).toEqual(["ses_1", "ses_1"])
    expect(h.state.local).toEqual(h.state.remote)
  })

  test("polls without resyncing while nothing changes", async () => {
    const h = harness({ remote: assistant("m1", 1), local: assistant("m1", 1) })
    h.watch.watch("ses_1")
    for (let i = 0; i < 5; i++) await h.tick()
    expect(h.resyncs).toEqual([])
    expect(h.timers).toHaveLength(1)
  })

  test("resyncs once per change, even when the local view can never match", async () => {
    const h = harness({ remote: assistant("m2", 1) })
    // The TUI's resync does not reproduce the store's fingerprint (for example, a part it drops).
    h.watch = createExternalSessionWatch({
      fetchLatest: async () => h.state.remote,
      localFingerprint: () => "never-matches",
      isLocallyCovered: () => false,
      resync: async (sessionID) => {
        h.resyncs.push(sessionID)
      },
      setTimer: (run) => {
        h.timers.push(run)
        return h.timers.length
      },
      clearTimer: () => {},
    })
    h.watch.watch("ses_1")
    for (let i = 0; i < 4; i++) await h.tick()
    expect(h.resyncs).toEqual(["ses_1"])
  })

  test("does not poll while this TUI's own runtime is running the turn", async () => {
    const h = harness({ remote: assistant("m1", 1), local: assistant("m1", 1) })
    h.watch.watch("ses_1")
    h.state.covered = true
    h.state.remote = user("m2")
    await h.tick()
    expect(h.resyncs).toEqual([])

    // The local event stream delivered the turn, so the views agree once the runtime is idle.
    h.state.local = h.state.remote
    h.state.covered = false
    await h.tick()
    expect(h.resyncs).toEqual([])
  })

  test("does not resync when local coverage changes during a poll", async () => {
    const timers: Array<() => void> = []
    let resolveLatest!: (latest: Latest) => void
    const pending = new Promise<Latest>((resolve) => {
      resolveLatest = resolve
    })
    let covered = false
    const resyncs: string[] = []
    const watch = createExternalSessionWatch({
      fetchLatest: () => pending,
      localFingerprint: () => "none",
      isLocallyCovered: () => covered,
      resync: async (sessionID) => {
        resyncs.push(sessionID)
      },
      setTimer: (run) => {
        timers.push(run)
        return timers.length
      },
      clearTimer: () => {},
    })
    const stop = watch.watch("ses_1")
    timers.shift()!()
    // A local turn starts (or SSE disconnects) while the shared-store lookup is pending.
    covered = true
    resolveLatest(user("m1"))
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(resyncs).toEqual([])

    // The unchanged remote message must still be reconsidered once the TUI is idle again.
    covered = false
    timers.shift()!()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(resyncs).toEqual(["ses_1"])
    stop()
  })

  test.each(["text", "reasoning"])("resyncs when the latest %s part completes", async (type) => {
    const running = { id: "p1", type, text: "partial", time: { start: 1 } }
    const completed = { id: "p1", type, text: "complete", time: { start: 1, end: 2 } }
    const h = harness({ remote: assistant("m1", undefined, [running]), local: assistant("m1", undefined, [running]) })
    const stop = h.watch.watch("ses_1")
    await h.tick()
    expect(h.resyncs).toEqual([])
    h.state.remote = assistant("m1", undefined, [completed])
    await h.tick()
    expect(h.resyncs).toEqual(["ses_1"])
    expect(h.state.local).toEqual(h.state.remote)
    stop()
  })

  test("a failed resync is retried, and repeated failures are reported once", async () => {
    const h = harness({ remote: assistant("m1", 1), local: assistant("m1", 1) })
    h.watch.watch("ses_1")
    h.state.remote = user("m2")
    h.state.failResync = true
    await h.tick()
    await h.tick()
    expect(h.resyncs).toEqual(["ses_1", "ses_1"])
    expect(h.errors).toHaveLength(1)

    h.state.failResync = false
    await h.tick()
    expect(h.resyncs).toHaveLength(3)
    expect(h.state.local).toEqual(h.state.remote)

    h.state.failFetch = true
    await h.tick()
    expect(h.errors).toHaveLength(2)
  })

  test("backs off after consecutive unchanged polls and resets when the remote changes", async () => {
    const h = harness({ remote: assistant("m1", 1), local: assistant("m1", 1) })
    const stop = h.watch.watch("ses_1")
    expect(h.delays).toEqual([EXTERNAL_SESSION_POLL_INTERVAL_MS])

    // The first poll establishes the baseline; the next four are still unchanged.
    for (let i = 0; i < 5; i++) await h.tick()
    expect(h.delays).toEqual(Array(6).fill(EXTERNAL_SESSION_POLL_INTERVAL_MS))

    // The fifth consecutive unchanged poll doubles the delay for the next one.
    await h.tick()
    expect(h.delays.at(-1)).toBe(EXTERNAL_SESSION_POLL_INTERVAL_MS * 2)

    await h.tick()
    expect(h.delays.at(-1)).toBe(EXTERNAL_SESSION_POLL_INTERVAL_MS * 4)

    for (let i = 0; i < 4; i++) await h.tick()
    expect(h.delays.at(-1)).toBe(EXTERNAL_SESSION_POLL_MAX_INTERVAL_MS)

    h.state.remote = user("m2")
    await h.tick()
    expect(h.delays.at(-1)).toBe(EXTERNAL_SESSION_POLL_INTERVAL_MS)
    expect(h.resyncs).toEqual(["ses_1"])
    stop()
  })

  test("a hung poll times out as a failure and later polls still run", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const timers: Array<() => void> = []
    const errors: unknown[] = []
    const resyncs: string[] = []
    const signals: Array<AbortSignal | undefined> = []
    const gate = Promise.withResolvers<Latest>()
    const latest = user("m1")
    let calls = 0
    const watch = createExternalSessionWatch({
      fetchLatest: (_sessionID, options) => {
        calls += 1
        signals.push(options?.signal)
        if (calls === 1) return gate.promise
        return Promise.resolve(latest)
      },
      localFingerprint: () => latestMessageFingerprint(latest.info, latest.parts),
      isLocallyCovered: () => false,
      resync: async (sessionID) => {
        resyncs.push(sessionID)
      },
      onError: (_sessionID, error) => errors.push(error),
      setTimer: (run) => {
        timers.push(run)
        return timers.length
      },
      clearTimer: () => {},
    })
    const stop = watch.watch("ses_1")
    timers.shift()!()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(calls).toBe(1)
    expect(timers).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(EXTERNAL_SESSION_POLL_TIMEOUT_MS)
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(errors).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(timers).toHaveLength(1)

    // A late result from the timed-out lookup must not resync or disturb the next poll.
    gate.resolve(assistant("late", 1))
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(resyncs).toEqual([])

    timers.shift()!()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(calls).toBe(2)
    expect(resyncs).toEqual([])
    expect(errors).toHaveLength(1)
    stop()
  })

  test("stopping the watch ends polling for that session", async () => {
    const h = harness({ remote: assistant("m1", 1), local: assistant("m1", 1) })
    const stop = h.watch.watch("ses_1")
    stop()
    h.state.remote = user("m2")
    await h.tick()
    expect(h.resyncs).toEqual([])
    expect(h.state.fetches).toBe(0)
    expect(h.timers).toHaveLength(0)
  })
})
