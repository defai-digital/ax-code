import { describe, expect, test } from "vitest"
import { storePath } from "@solidjs/signals"
import { flush, createStore } from "solid-js"
import {
  AX_CODE_TUI_DEFERRED_BOOTSTRAP_CONCURRENCY,
  AX_CODE_TUI_DEFERRED_BOOTSTRAP_DELAY_MS,
  createLatestBootstrapBackgroundScheduler,
  createSyncBootstrapFlow,
  tuiDeferredBootstrapConcurrency,
  tuiDeferredBootstrapDelayMs,
} from "../../../src/cli/tui/context/sync-bootstrap-flow"
import { createStoreBackedBootstrapTasks } from "../../../src/cli/tui/context/sync-bootstrap-assembly"
import { createInitialSyncState } from "../../../src/cli/tui/context/sync-state"

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0))

function createClient() {
  return {
    app: {
      agents: async () => ({ data: [] }),
    },
    command: {
      list: async () => ({ data: [] }),
    },
    config: {
      get: async () => ({ data: {} }),
      providers: async () => ({ data: { providers: [], default: {} } }),
    },
    experimental: {
      resource: {
        list: async () => ({ data: {} }),
      },
    },
    formatter: {
      status: async () => ({ data: [] }),
    },
    lsp: {
      status: async () => ({ data: [] }),
    },
    mcp: {
      status: async () => ({ data: {} }),
    },
    path: {
      get: async () => ({ data: { state: "", config: "", worktree: "", directory: "" } }),
    },
    permission: {
      list: async () => ({ data: [] }),
    },
    provider: {
      auth: async () => ({ data: {} }),
      list: async () => ({ data: { all: [], default: {}, connected: [] } }),
    },
    question: {
      list: async () => ({ data: [] }),
    },
    session: {
      list: async () => ({ data: [] as Array<{ id: string }> }),
      status: async () => ({ data: {} }),
    },
    vcs: {
      get: async () => ({ data: undefined }),
    },
  } as any
}

describe("tui sync bootstrap flow", () => {
  test.each(["reconnect", "stop"])("invalidates deferred responses after %s with the same client", async (action) => {
    const [store, setStore] = createStore(createInitialSyncState())
    const guards: Array<() => boolean> = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let mcpCalls = 0
    const client = createClient()
    client.mcp.status = async () => {
      if (++mcpCalls === 1) await gate
      return { data: { test: { status: "connected" } } }
    }
    const flow = createSyncBootstrapFlow({
      store,
      setStatus: (status) => setStore(storePath("status", status)),
      setSessionLoaded: (loaded) => setStore(storePath("session_loaded", loaded)),
      resetSessionSync: () => undefined,
      wrap: async (_label, promise) => promise,
      client,
      syncIsolation: async () => undefined,
      syncAutonomous: async () => undefined,
      syncWorkspaces: async () => undefined,
      syncDebugEngine: async () => undefined,
      syncSmartLlm: async () => undefined,
      syncSuperLong: async () => undefined,
      syncWorkflowDashboard: async () => undefined,
      createTasks(requests, onProvidersReady, isRequestCurrent) {
        guards.push(isRequestCurrent)
        return createStoreBackedBootstrapTasks({
          continueFromArgs: false,
          store,
          setStore,
          requests,
          onProvidersReady,
          isRequestCurrent,
        })
      },
      createSpan: () => () => undefined,
      recordStartup: () => undefined,
      logWarn: () => undefined,
      logError: () => undefined,
      onFailure: () => undefined,
      deferredDelayMs: 0,
    })
    await flow.run()
    await nextTick()
    expect(mcpCalls).toBe(1)
    expect(guards[0]()).toBe(true)
    if (action === "reconnect") await flow.run()
    else flow.stop()
    expect(guards[0]()).toBe(false)
    release()
    await nextTick()
    if (action === "stop") expect(store.mcp).toEqual({})
    else {
      expect(guards[1]()).toBe(true)
      expect(store.mcp).toEqual({ test: { status: "connected" } })
    }
    flow.stop()
    const runsBeforeStop = guards.length
    await flow.run()
    expect(guards).toHaveLength(runsBeforeStop)
  })

  test("exposes bounded deferred bootstrap tuning for packaged startup support", () => {
    expect(tuiDeferredBootstrapDelayMs({})).toBe(2_000)
    expect(tuiDeferredBootstrapDelayMs({ [AX_CODE_TUI_DEFERRED_BOOTSTRAP_DELAY_MS]: "0" })).toBe(0)
    expect(tuiDeferredBootstrapDelayMs({ [AX_CODE_TUI_DEFERRED_BOOTSTRAP_DELAY_MS]: "5000" })).toBe(5_000)
    expect(tuiDeferredBootstrapDelayMs({ [AX_CODE_TUI_DEFERRED_BOOTSTRAP_DELAY_MS]: "bad" })).toBe(2_000)

    expect(tuiDeferredBootstrapConcurrency({})).toBe(1)
    expect(tuiDeferredBootstrapConcurrency({ [AX_CODE_TUI_DEFERRED_BOOTSTRAP_CONCURRENCY]: "3" })).toBe(3)
    expect(tuiDeferredBootstrapConcurrency({ [AX_CODE_TUI_DEFERRED_BOOTSTRAP_CONCURRENCY]: "0" })).toBe(1)
    expect(tuiDeferredBootstrapConcurrency({ [AX_CODE_TUI_DEFERRED_BOOTSTRAP_CONCURRENCY]: "bad" })).toBe(1)
  })

  test("coalesces overlapping background bootstrap runs to the latest queued run", async () => {
    const events: string[] = []
    let releaseFirst = () => {}
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const schedule = createLatestBootstrapBackgroundScheduler({
      onCoalesced() {
        events.push("coalesced")
      },
    })

    schedule(async () => {
      events.push("first:start")
      await firstGate
      events.push("first:finish")
    })
    await Promise.resolve()

    schedule(async () => {
      events.push("second:start")
    })
    schedule(async () => {
      events.push("third:start")
    })

    expect(events).toEqual(["first:start", "coalesced", "coalesced"])

    releaseFirst()
    await nextTick()

    expect(events).toEqual(["first:start", "coalesced", "coalesced", "first:finish", "third:start"])
  })

  test("runs the bootstrap orchestration and records startup markers", async () => {
    const [store, setStore] = createStore(createInitialSyncState())
    const startup: Array<{ name: string; data?: Record<string, unknown> }> = []
    const spanPayloads = new Map<string, Array<Record<string, unknown> | undefined>>()
    const statuses: string[] = []
    const sessionLoaded: boolean[] = []
    const runtimeCalls: string[] = []
    let resetCalls = 0

    const flow = createSyncBootstrapFlow({
      store,
      setStatus(status) {
        statuses.push(status)
        setStore(storePath("status", status))
        flush()
      },
      setSessionLoaded(loaded) {
        sessionLoaded.push(loaded)
        setStore(storePath("session_loaded", loaded))
        flush()
      },
      resetSessionSync() {
        resetCalls++
      },
      wrap: async (_label, promise) => promise,
      client: {
        ...createClient(),
        session: {
          list: async () => ({ data: [{ id: "ses_1" }, { id: "ses_2" }] as never }),
          status: async () => ({ data: { ses_1: "working" as never } }),
        },
        config: {
          get: async () => ({ data: { theme: "dark" } as never }),
          providers: async () => ({ data: { providers: [{ id: "openai" } as never], default: { chat: "openai" } } }),
        },
        provider: {
          auth: async () => ({ data: {} }),
          list: async () => ({
            data: { all: [{ id: "openai" } as never], default: { chat: "openai" }, connected: [] },
          }),
        },
      } as never,
      syncIsolation: async () => {
        runtimeCalls.push("isolation")
      },
      syncAutonomous: async () => {
        runtimeCalls.push("autonomous")
      },
      syncWorkspaces: async () => {
        runtimeCalls.push("workspaces")
      },
      syncDebugEngine: async () => {
        runtimeCalls.push("debug")
      },
      syncSmartLlm: async () => {
        runtimeCalls.push("smart")
      },
      syncSuperLong: async () => undefined,
      syncWorkflowDashboard: async () => {
        runtimeCalls.push("workflow")
      },
      createTasks(requests, onProvidersReady) {
        return createStoreBackedBootstrapTasks({
          continueFromArgs: true,
          store,
          setStore,
          requests,
          onProvidersReady,
        })
      },
      createSpan(name) {
        return (data) => {
          const payloads = spanPayloads.get(name) ?? []
          payloads.push(data)
          spanPayloads.set(name, payloads)
        }
      },
      recordStartup(name, data) {
        startup.push({ name, data })
      },
      logWarn: () => undefined,
      logError: () => undefined,
      onFailure: () => undefined,
      deferredDelayMs: 0,
      deferredBackground: false,
      now: () => 1_000_000,
    })

    await flow.run()

    expect(resetCalls).toBe(1)
    expect(sessionLoaded).toEqual([false, true])
    expect(statuses).toEqual(["partial", "complete"])
    expect(store.session.map((session) => session.id)).toEqual(["ses_1", "ses_2"])
    expect(store.provider.map((provider) => provider.id)).toEqual(["openai"])
    expect((store.config as Record<string, unknown>).theme).toBe("dark")
    expect(runtimeCalls.sort()).toEqual(["autonomous", "debug", "isolation", "smart", "workflow", "workspaces"])
    expect(startup).toEqual([
      { name: "tui.startup.sessionListReady", data: undefined },
      { name: "tui.startup.syncPartial", data: undefined },
      { name: "tui.startup.providersReady", data: { failed: false } },
      { name: "tui.startup.bootstrapCoreReady", data: { rejected: 0 } },
      { name: "tui.startup.bootstrapDeferredReady", data: { rejected: 0 } },
    ])
    expect(spanPayloads.get("tui.startup.bootstrap")).toEqual([undefined])
    expect(spanPayloads.get("tui.startup.bootstrapCore")).toEqual([{ rejected: 0 }])
    expect(spanPayloads.get("tui.startup.bootstrapDeferred")).toEqual([{ rejected: 0 }])
  })

  test("routes failures through the bootstrap lifecycle failure handler and rethrows the original error", async () => {
    const [store, setStore] = createStore(createInitialSyncState())
    const failures: string[] = []
    const failureContexts: Array<{ startup: boolean }> = []

    const flow = createSyncBootstrapFlow({
      store,
      setStatus(status) {
        setStore(storePath("status", status))
        flush()
      },
      setSessionLoaded(loaded) {
        setStore(storePath("session_loaded", loaded))
        flush()
      },
      resetSessionSync: () => undefined,
      wrap: async (_label, promise) => promise,
      client: createClient() as never,
      syncIsolation: async () => undefined,
      syncAutonomous: async () => undefined,
      syncWorkspaces: async () => undefined,
      syncDebugEngine: async () => undefined,
      syncSmartLlm: async () => undefined,
      syncSuperLong: async () => undefined,
      syncWorkflowDashboard: async () => undefined,
      createTasks() {
        throw new Error("bootstrap flow failed")
      },
      createSpan() {
        return () => undefined
      },
      recordStartup: () => undefined,
      logWarn: () => undefined,
      logError: () => undefined,
      async onFailure(error, context) {
        failures.push(String(error))
        failureContexts.push(context)
      },
      deferredDelayMs: 0,
      deferredBackground: false,
    })

    await expect(flow.run()).rejects.toThrow("bootstrap flow failed")
    expect(failures).toEqual(["Error: bootstrap flow failed"])
    expect(failureContexts).toEqual([{ startup: true }])
  })

  test("reports a later bootstrap run as non-startup so recovery failures do not exit the TUI", async () => {
    const [store, setStore] = createStore(createInitialSyncState())
    const failureContexts: Array<{ startup: boolean }> = []
    let runs = 0

    const flow = createSyncBootstrapFlow({
      store,
      setStatus(status) {
        setStore(storePath("status", status))
        flush()
      },
      setSessionLoaded(loaded) {
        setStore(storePath("session_loaded", loaded))
        flush()
      },
      resetSessionSync: () => undefined,
      wrap: async (_label, promise) => promise,
      client: createClient() as never,
      syncIsolation: async () => undefined,
      syncAutonomous: async () => undefined,
      syncWorkspaces: async () => undefined,
      syncDebugEngine: async () => undefined,
      syncSmartLlm: async () => undefined,
      syncSuperLong: async () => undefined,
      syncWorkflowDashboard: async () => undefined,
      createTasks() {
        runs++
        throw new Error(`bootstrap attempt ${runs} failed`)
      },
      createSpan() {
        return () => undefined
      },
      recordStartup: () => undefined,
      logWarn: () => undefined,
      logError: () => undefined,
      onFailure(_error, context) {
        failureContexts.push(context)
      },
      deferredDelayMs: 0,
      deferredBackground: false,
    })

    // Startup run: the store is still in its initial "loading" status.
    await expect(flow.run()).rejects.toThrow("bootstrap attempt 1 failed")
    expect(failureContexts).toEqual([{ startup: true }])

    // A bootstrap re-run only happens in a live TUI after a successful first
    // bootstrap moved the store past "loading" (e.g. a reconnect recovery).
    setStore(storePath("status", "complete"))
    flush()
    await expect(flow.run()).rejects.toThrow("bootstrap attempt 2 failed")
    expect(failureContexts).toEqual([{ startup: true }, { startup: false }])
  })

  test("serializes overlapping bootstrap runs so only one mutates the store at a time", async () => {
    const [store, setStore] = createStore(createInitialSyncState())
    const events: string[] = []
    let runID = 0
    let activeTasks = 0
    let maxActiveTasks = 0
    let releaseFirst = () => {}
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const flow = createSyncBootstrapFlow({
      store,
      setStatus(status) {
        setStore(storePath("status", status))
        flush()
      },
      setSessionLoaded(loaded) {
        setStore(storePath("session_loaded", loaded))
        flush()
      },
      resetSessionSync() {
        events.push("reset")
      },
      wrap: async (_label, promise) => promise,
      client: createClient() as never,
      syncIsolation: async () => undefined,
      syncAutonomous: async () => undefined,
      syncWorkspaces: async () => undefined,
      syncDebugEngine: async () => undefined,
      syncSmartLlm: async () => undefined,
      syncSuperLong: async () => undefined,
      syncWorkflowDashboard: async () => undefined,
      createTasks() {
        const current = ++runID
        return {
          blockingTasks: [
            async () => {
              activeTasks++
              maxActiveTasks = Math.max(maxActiveTasks, activeTasks)
              events.push(`task:${current}:start`)
              if (current === 1) await firstGate
              events.push(`task:${current}:finish`)
              activeTasks--
            },
          ],
          coreTasks: [],
          deferredTasks: [],
        }
      },
      createSpan() {
        return () => undefined
      },
      recordStartup: () => undefined,
      logWarn: () => undefined,
      logError: () => undefined,
      onFailure: () => undefined,
      deferredDelayMs: 0,
      deferredBackground: false,
    })

    const first = flow.run()
    await nextTick()
    const second = flow.run()
    await nextTick()

    expect(events).toEqual(["reset", "task:1:start"])
    releaseFirst()
    await Promise.all([first, second])

    expect(events).toEqual(["reset", "task:1:start", "task:1:finish", "reset", "task:2:start", "task:2:finish"])
    expect(maxActiveTasks).toBe(1)
  })
})
