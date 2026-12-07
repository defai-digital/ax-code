import { describe, expect, test, vi } from "vitest"
import { storePath } from "@solidjs/signals"
import { flush, createStore } from "solid-js"
import {
  dispatchStoreBackedSyncEvent,
  setHeapPressureSourceForTests,
  type SyncEventStoreState,
} from "../../../src/cli/tui/context/sync-store-event"
import type { SyncedSessionRisk } from "../../../src/cli/tui/context/sync-session-risk"

type Session = { id: string; revert?: { messageID: string } }
type Todo = { id: string }
type Diff = { path: string }
type Status =
  | string
  | {
      type: "idle"
    }
  | {
      type: "busy"
      waitState?: "llm" | "tool"
    }
type Message = { id: string; sessionID: string }
type Part = { id: string; messageID: string; type?: string; text?: string }

const reviewRisk: SyncedSessionRisk = {
  id: "risk_1",
  quality: {
    review: {
      workflow: "review",
      overallStatus: "pass",
      readyForBenchmark: true,
      labeledItems: 1,
      resolvedLabeledItems: 1,
      unresolvedLabeledItems: 0,
      missingLabels: 0,
      totalItems: 1,
      nextAction: null,
      gates: [],
    },
    debug: null,
    qa: null,
  },
}

function createTestStore() {
  return createStore<SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>>({
    stream_health: "connecting",
    permission: {},
    question: {},
    todo: {},
    session_diff: {},
    session_status: {},
    session_error: {},
    session_risk: {},
    session_goal: {},
    task_queue: [],
    session: [],
    message: {},
    part: {},
    vcs: undefined,
  })
}

function dispatchAndFlush<T>(value: T): T {
  flush()
  return value
}

describe("tui sync store event", () => {
  test("live insertion and byte-budget enforcement honor the admitted session limit", () => {
    const [store, setStore] = createTestStore()
    const messages = Array.from({ length: 251 }, (_, i) => ({
      id: `msg_${String(i).padStart(4, "0")}`,
      sessionID: "ses_1",
    }))
    setStore(storePath("session", [{ id: "ses_1" }]))
    flush()
    setStore(storePath("message", "ses_1", messages.slice(0, 250)))
    flush()
    dispatchAndFlush(
      dispatchStoreBackedSyncEvent<Session, Todo, Diff, Status, Message, Part, typeof store>({
        event: { type: "message.updated", properties: { info: messages[250] } },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => {},
        replyPermission: () => {},
        replyQuestion: () => {},
        syncMcpStatus: () => {},
        syncLspStatus: () => {},
        syncDebugEngine: () => {},
        bootstrap: () => {},
        onWarn: () => {},
        maxSessionMessages: 100,
        sessionMessageLimit: (id) => (id === "ses_1" ? 300 : 100),
        getActiveSessionID: () => "ses_1",
      }),
    )
    flush()
    expect(store.message.ses_1).toHaveLength(251)
    expect(store.message.ses_1[0]).toEqual(messages[0])
  })

  test("a live eviction of the oldest loaded message drops the stale older-page cursor", () => {
    const [store, setStore] = createTestStore()
    const messages = Array.from({ length: 101 }, (_, i) => ({
      id: `msg_${String(i).padStart(4, "0")}`,
      sessionID: "ses_1",
    }))
    setStore(storePath("session", [{ id: "ses_1" }]))
    flush()
    setStore(storePath("message", "ses_1", messages.slice(0, 100)))
    flush()
    setStore(storePath("message_cursor" as never, { ses_1: "cursor-before-msg_0000" } as never))
    flush()
    setStore(storePath("message_truncated" as never, { ses_1: true } as never))
    flush()
    dispatchAndFlush(
      dispatchStoreBackedSyncEvent<Session, Todo, Diff, Status, Message, Part, typeof store>({
        event: { type: "message.updated", properties: { info: messages[100] } },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => {},
        replyPermission: () => {},
        replyQuestion: () => {},
        syncMcpStatus: () => {},
        syncLspStatus: () => {},
        syncDebugEngine: () => {},
        bootstrap: () => {},
        onWarn: () => {},
        maxSessionMessages: 100,
        sessionMessageLimit: () => 100,
        getActiveSessionID: () => "ses_1",
      }),
    )
    flush()
    expect(store.message.ses_1).toHaveLength(100)
    expect(store.message.ses_1[0].id).toBe("msg_0001")
    expect((store as { message_cursor?: Record<string, string> }).message_cursor?.ses_1).toBeUndefined()
    expect((store as { message_truncated?: Record<string, boolean> }).message_truncated?.ses_1).toBe(true)
  })

  test("live updates retain recovered undo history, then resume the normal cap after restore", () => {
    const [store, setStore] = createTestStore()
    const messages = Array.from({ length: 350 }, (_, i) => ({
      id: `msg_${String(i).padStart(4, "0")}`,
      sessionID: "ses_1",
    }))
    setStore(storePath("session", [{ id: "ses_1", revert: { messageID: messages[48].id } }]))
    flush()
    setStore(storePath("message", "ses_1", messages))
    flush()
    const update = () =>
      dispatchAndFlush(
        dispatchStoreBackedSyncEvent<
          Session,
          Todo,
          Diff,
          Status,
          Message,
          Part,
          SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
        >({
          event: { type: "message.updated", properties: { info: messages[349] } },
          autonomous: false,
          setStore,
          clearSessionSyncState: () => {},
          replyPermission: () => {},
          replyQuestion: () => {},
          syncMcpStatus: () => {},
          syncLspStatus: () => {},
          syncDebugEngine: () => {},
          bootstrap: () => {},
          onWarn: () => {},
          maxSessionMessages: 100,
        }),
      )
    update()
    expect(store.message.ses_1).toHaveLength(350)
    expect(store.message.ses_1[48].id).toBe(messages[48].id)
    const original = store.session[0]
    dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: JSON.parse(
          JSON.stringify({ type: "session.updated", properties: { info: { id: "ses_1", revert: undefined } } }),
        ),
        autonomous: false,
        setStore,
        clearSessionSyncState: () => {},
        replyPermission: () => {},
        replyQuestion: () => {},
        syncMcpStatus: () => {},
        syncLspStatus: () => {},
        syncDebugEngine: () => {},
        bootstrap: () => {},
        onWarn: () => {},
        maxSessionMessages: 100,
      }),
    )
    flush()
    expect(store.session[0]).toBe(original)
    expect(store.session[0].revert).toBeUndefined()
    update()
    expect(store.message.ses_1).toHaveLength(100)
  })
  test("stores non-autonomous permission requests in the permission bucket", () => {
    const [store, setStore] = createTestStore()
    const replies: string[] = []

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: {
          type: "permission.asked",
          properties: {
            id: "perm_1",
            sessionID: "ses_1",
            permission: "shell",
            patterns: [],
            metadata: {},
            always: [],
          },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission(payload) {
          replies.push(JSON.stringify(payload))
        },
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    expect(handled).toBe(true)
    expect(replies).toEqual([])
    expect(store.permission).toEqual({
      ses_1: [
        {
          id: "perm_1",
          sessionID: "ses_1",
          permission: "shell",
          patterns: [],
          metadata: {},
          always: [],
        },
      ],
    })
  })

  test("keeps autonomous permission requests in the supervised TUI bucket by default", async () => {
    const [store, setStore] = createTestStore()
    const replies: unknown[] = []
    const request = {
      id: "perm_1",
      sessionID: "ses_1",
      permission: "shell",
      patterns: [],
      metadata: {},
      always: [],
    }

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: {
          type: "permission.asked",
          properties: request,
        },
        autonomous: true,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission(payload) {
          replies.push(payload)
        },
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    await Promise.resolve()

    expect(handled).toBe(true)
    expect(replies).toEqual([])
    expect(store.permission).toEqual({
      ses_1: [request],
    })
  })

  test("keeps server permission requests pending even with client auto-reply enabled", async () => {
    const [store, setStore] = createTestStore()
    const replies: unknown[] = []

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: {
          type: "permission.asked",
          properties: {
            id: "perm_1",
            sessionID: "ses_1",
            permission: "shell",
            patterns: [],
            metadata: {},
            always: [],
          },
        },
        autonomous: true,
        autoReplyRequests: true,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission(payload) {
          replies.push(payload)
        },
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    await Promise.resolve()

    expect(handled).toBe(true)
    expect(replies).toHaveLength(0)
    expect(store.permission.ses_1).toHaveLength(1)
  })

  test("keeps autonomous questions in the supervised TUI bucket by default", async () => {
    const [store, setStore] = createTestStore()
    const replies: unknown[] = []
    const request = {
      id: "q_1",
      sessionID: "ses_1",
      questions: [
        {
          header: "Scope",
          question: "Which scope should be used?",
          options: [{ label: "Narrow", description: "Only the targeted files." }],
        },
      ],
    }

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: {
          type: "question.asked",
          properties: request,
        },
        autonomous: true,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion(payload) {
          replies.push(payload)
        },
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    await Promise.resolve()

    expect(handled).toBe(true)
    expect(replies).toEqual([])
    expect(store.question).toEqual({
      ses_1: [request],
    })
  })

  test("clears session sync state and removes session-scoped data on session deletion", () => {
    const [store, setStore] = createTestStore()
    const cleared: string[] = []

    setStore((draft) => {
      Object.assign(draft, {
        permission: {
          ses_1: [{ id: "perm_1", sessionID: "ses_1", permission: "shell", patterns: [], metadata: {}, always: [] }],
        },
        question: {},
        todo: { ses_1: [{ id: "todo_1" }] },
        session_diff: { ses_1: [{ path: "file.ts" }] },
        session_status: { ses_1: "working" },
        session_risk: { ses_1: reviewRisk },
        session_goal: { ses_1: { objective: "delete" } },
        session: [{ id: "ses_1" }],
        message: { ses_1: [{ id: "msg_1", sessionID: "ses_1" }] },
        part: { msg_1: [{ id: "part_1", messageID: "msg_1" }] },
        vcs: undefined,
      })
    })
    flush()
    // TUI transcript paging bags live on the same store; delete must drop them too.
    setStore(storePath("message_cursor" as never, { ses_1: "cursor" } as never))
    flush()
    setStore(storePath("message_window" as never, { ses_1: 300 } as never))
    flush()
    setStore(storePath("message_truncated" as never, { ses_1: true } as never))
    flush()

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: {
          type: "session.deleted",
          properties: {
            info: { id: "ses_1" },
          },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState(sessionID) {
          cleared.push(sessionID)
        },
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    expect(handled).toBe(true)
    expect(cleared).toEqual(["ses_1"])
    expect(store).toEqual({
      stream_health: "connecting",
      permission: {},
      question: {},
      todo: {},
      session_diff: {},
      session_status: {},
      session_error: {},
      session_risk: {},
      session_goal: {},
      task_queue: [],
      session: [],
      message: {},
      part: {},
      vcs: undefined,
      message_cursor: {},
      message_window: {},
      message_truncated: {},
    })
  })

  test("applies session status idle updates so the TUI can clear thinking state after interrupt", () => {
    const [store, setStore] = createTestStore()

    setStore(
      storePath("session_status", "ses_1", {
        type: "busy",
        waitState: "llm",
      }),
    )
    flush()

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent({
        event: {
          type: "session.status",
          properties: {
            sessionID: "ses_1",
            status: { type: "idle" } as Status,
          },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    expect(handled).toBe(true)
    expect(store.session_status.ses_1).toEqual({ type: "idle" })
  })

  test("applies live goal updates to the session goal bucket", () => {
    const [store, setStore] = createTestStore()

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent({
        event: {
          type: "session.goal",
          properties: {
            sessionID: "ses_1",
            goal: {
              objective: "finish all phases",
              status: "active",
            },
          },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    expect(handled).toBe(true)
    expect(store.session_goal.ses_1).toEqual({
      objective: "finish all phases",
      status: "active",
    })
  })

  test("projects task queue lifecycle events into the sync store", () => {
    const [store, setStore] = createTestStore()

    for (const event of [
      {
        type: "task.queue.created",
        properties: { item: { id: "task_1", sessionID: "ses_1", status: "queued" } },
      },
      {
        type: "task.queue.updated",
        properties: { item: { id: "task_1", sessionID: "ses_1", status: "running" } },
      },
    ] as const) {
      const handled = dispatchAndFlush(
        dispatchStoreBackedSyncEvent({
          event,
          autonomous: false,
          setStore,
          clearSessionSyncState: () => undefined,
          replyPermission: () => undefined,
          replyQuestion: () => undefined,
          syncMcpStatus: () => undefined,
          syncLspStatus: () => undefined,
          syncDebugEngine: () => undefined,
          bootstrap: () => undefined,
          onWarn: () => undefined,
          maxSessionMessages: 100,
        }),
      )
      expect(handled).toBe(true)
    }

    expect(store.task_queue).toEqual([{ id: "task_1", sessionID: "ses_1", status: "running" }])

    const deleted = dispatchAndFlush(
      dispatchStoreBackedSyncEvent({
        event: {
          type: "task.queue.deleted",
          properties: { id: "task_1", projectID: "project_1", sessionID: "ses_1" },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    expect(deleted).toBe(true)
    expect(store.task_queue).toEqual([])
  })

  test("removes part buckets for messages trimmed by maxSessionMessages", () => {
    const [store, setStore] = createTestStore()

    setStore((draft) => {
      Object.assign(draft, {
        message: {
          ses_1: [
            { id: "msg_1", sessionID: "ses_1" },
            { id: "msg_2", sessionID: "ses_1" },
          ],
        },
        part: {
          msg_1: [{ id: "part_1", messageID: "msg_1" }],
          msg_2: [{ id: "part_2", messageID: "msg_2" }],
        },
      })
    })
    flush()

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: {
          type: "message.updated",
          properties: {
            info: { id: "msg_3", sessionID: "ses_1" },
          },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 2,
      }),
    )

    expect(handled).toBe(true)
    expect(store.message.ses_1).toEqual([
      { id: "msg_2", sessionID: "ses_1" },
      { id: "msg_3", sessionID: "ses_1" },
    ])
    expect(store.part).toEqual({
      msg_2: [{ id: "part_2", messageID: "msg_2" }],
    })
  })

  test("an elided part snapshot whose prefix the renderer holds applies without a resync", () => {
    const [store, setStore] = createTestStore()
    setStore((draft) => {
      Object.assign(draft, {
        message: { ses_1: [{ id: "msg_1", sessionID: "ses_1" }] },
        part: { msg_1: [{ id: "part_1", messageID: "msg_1", type: "text", text: "Hello, wor" }] },
      })
    })
    flush()
    const resync = vi.fn()
    const warn = vi.fn()
    const dispatch = (event: unknown) =>
      dispatchAndFlush(
        dispatchStoreBackedSyncEvent<
          Session,
          Todo,
          Diff,
          Status,
          Message,
          Part,
          SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
        >({
          event: event as never,
          autonomous: false,
          setStore,
          clearSessionSyncState: () => undefined,
          replyPermission: () => undefined,
          replyQuestion: () => undefined,
          syncMcpStatus: () => undefined,
          syncLspStatus: () => undefined,
          syncDebugEngine: () => undefined,
          bootstrap: () => undefined,
          resyncSession: resync,
          onWarn: warn,
          maxSessionMessages: 10,
        }),
      )
    const elided = (end: number, tail: string, extra: Record<string, unknown> = {}) => ({
      type: "message.part.updated",
      properties: {
        part: { id: "part_1", messageID: "msg_1", sessionID: "ses_1", type: "text", time: { start: 1 }, ...extra },
        elided: { end, tail },
      },
    })

    // The renderer holds exactly the assumed prefix: text untouched, no resync.
    expect(dispatch(elided(10, "Hello, wor"))).toBe(true)
    expect(store.part.msg_1?.[0]).toMatchObject({ text: "Hello, wor", time: { start: 1 } })
    // The renderer is ahead (its deltas raced past the snapshot): still fine.
    expect(dispatch(elided(5, "Hello"))).toBe(true)
    expect(resync).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()

    // The renderer is behind the assumed prefix: a delta went missing.
    dispatch(elided(12, "Hello, world"))
    expect(resync).toHaveBeenCalledTimes(1)
    expect(resync.mock.calls[0]?.[0]).toBe("ses_1")
    expect(warn).toHaveBeenCalledWith("elided part snapshot drift", expect.stringContaining("part_1"))
    // Same length, different content: also drift.
    dispatch(elided(10, "Hello, WOR"))
    expect(resync).toHaveBeenCalledTimes(2)

    // A part whose message the transcript does not hold was refused by
    // retention: a refetch cannot restore it, so it is not drift.
    dispatch({
      type: "message.part.updated",
      properties: {
        part: { id: "part_9", messageID: "msg_9", sessionID: "ses_1", type: "text", time: { start: 1 } },
        elided: { end: 3, tail: "abc" },
      },
    })
    expect(resync).toHaveBeenCalledTimes(2)
    // The transcript still holds msg_1 but not part_2: the renderer lost it,
    // so the elided snapshot re-inserts it text-less and every later delta is
    // skipped as a gap. That is drift.
    dispatch({
      type: "message.part.updated",
      properties: {
        part: { id: "part_2", messageID: "msg_1", sessionID: "ses_1", type: "text", time: { start: 1 } },
        elided: { end: 3, tail: "abc" },
      },
    })
    expect(resync).toHaveBeenCalledTimes(3)
    expect(store.part.msg_1?.find((entry) => entry.id === "part_2")?.text).toBeUndefined()
    // A snapshot without `elided` is an ordinary full snapshot.
    dispatch({
      type: "message.part.updated",
      properties: {
        part: {
          id: "part_1",
          messageID: "msg_1",
          sessionID: "ses_1",
          type: "text",
          text: "Hello, world!",
          time: { start: 1 },
        },
      },
    })
    expect(store.part.msg_1?.[0]?.text).toBe("Hello, world!")
    expect(resync).toHaveBeenCalledTimes(3)
  })

  test("deltas cannot heal a part an elided snapshot re-inserted without text", () => {
    const [store, setStore] = createTestStore()
    setStore((draft) => {
      Object.assign(draft, {
        message: { ses_1: [{ id: "msg_1", sessionID: "ses_1" }] },
        part: {},
      })
    })
    flush()
    const resync = vi.fn()
    const dispatch = (event: unknown) =>
      dispatchAndFlush(
        dispatchStoreBackedSyncEvent<
          Session,
          Todo,
          Diff,
          Status,
          Message,
          Part,
          SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
        >({
          event: event as never,
          autonomous: false,
          setStore,
          clearSessionSyncState: () => undefined,
          replyPermission: () => undefined,
          replyQuestion: () => undefined,
          syncMcpStatus: () => undefined,
          syncLspStatus: () => undefined,
          syncDebugEngine: () => undefined,
          bootstrap: () => undefined,
          resyncSession: resync,
          onWarn: () => undefined,
          maxSessionMessages: 10,
        }),
      )

    // msg_1 is in the transcript while the renderer holds no part for it: the
    // state a session snapshot that raced the stream leaves behind.
    dispatch({
      type: "message.part.updated",
      properties: {
        part: { id: "part_1", messageID: "msg_1", sessionID: "ses_1", type: "text", time: { start: 1 } },
        elided: { end: 3, tail: "abc" },
      },
    })
    expect(resync).toHaveBeenCalledTimes(1)
    expect(resync.mock.calls[0]?.[1]).toContain("missing the 3-char prefix")
    // The re-inserted part has no text, and the delta that would extend it is
    // skipped because its offset is past the empty accumulated text.
    expect(store.part.msg_1?.[0]?.text).toBeUndefined()
    dispatch({
      type: "message.part.delta",
      properties: { messageID: "msg_1", partID: "part_1", field: "text", delta: "abc def", offset: 3 },
    })
    expect(store.part.msg_1?.[0]?.text).toBeUndefined()
  })

  test("applies runtime branch updates through the same store-backed dispatcher", () => {
    const [store, setStore] = createTestStore()

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent({
        event: {
          type: "vcs.branch.updated",
          properties: { branch: "feature/test" },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    expect(handled).toBe(true)
    expect(store.vcs).toEqual({ branch: "feature/test" })
  })

  test("schedules workflow dashboard probes from workflow runtime events", async () => {
    const [_store, setStore] = createTestStore()
    const scheduled: string[] = []
    const synced: string[] = []

    const handled = dispatchAndFlush(
      dispatchStoreBackedSyncEvent({
        event: {
          type: "workflow.child.updated",
          properties: {
            child: {
              id: "child_1",
              runID: "workflow_run_1",
              phaseID: "phase_1",
              status: "completed",
            },
          },
        },
        autonomous: false,
        setStore,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        syncWorkflowDashboard: () => {
          synced.push("workflow")
        },
        scheduleRuntimeProbe(task) {
          scheduled.push(task.key)
          void Promise.resolve(task.run())
        },
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )

    await Promise.resolve()

    expect(handled).toBe(true)
    expect(scheduled).toEqual(["workflow"])
    expect(synced).toEqual(["workflow"])
  })

  test("schedules workflow dashboard probes from lifecycle and budget events", async () => {
    const [_store, setStore] = createTestStore()
    const scheduled: string[] = []
    const synced: string[] = []

    for (const event of [
      { type: "workflow.run.completed", properties: { run: { id: "workflow_run_1", status: "completed" } } },
      {
        type: "workflow.budget.exceeded",
        properties: { entry: { id: "workflow_budget_1" }, exceeded: ["total tokens 101/100"] },
      },
    ] as const) {
      const handled = dispatchAndFlush(
        dispatchStoreBackedSyncEvent({
          event,
          autonomous: false,
          setStore,
          clearSessionSyncState: () => undefined,
          replyPermission: () => undefined,
          replyQuestion: () => undefined,
          syncMcpStatus: () => undefined,
          syncLspStatus: () => undefined,
          syncDebugEngine: () => undefined,
          syncWorkflowDashboard: () => {
            synced.push("workflow")
          },
          scheduleRuntimeProbe(task) {
            scheduled.push(task.key)
            void Promise.resolve(task.run())
          },
          bootstrap: () => undefined,
          onWarn: () => undefined,
          maxSessionMessages: 100,
        }),
      )

      expect(handled).toBe(true)
    }

    await Promise.resolve()

    expect(scheduled).toEqual(["workflow", "workflow"])
    expect(synced).toEqual(["workflow", "workflow"])
  })
})

describe("heap-pressure adaptive transcript budget", () => {
  function dispatchTo(
    store: ReturnType<typeof createTestStore>[0],
    setStore: ReturnType<typeof createTestStore>[1],
    event: unknown,
    activeSessionID = "ses_1",
  ) {
    return dispatchAndFlush(
      dispatchStoreBackedSyncEvent<
        Session,
        Todo,
        Diff,
        Status,
        Message,
        Part,
        SyncEventStoreState<Session, Todo, Diff, Status, Message, Part>
      >({
        event: event as never,
        autonomous: false,
        setStore,
        getActiveSessionID: () => activeSessionID,
        clearSessionSyncState: () => undefined,
        replyPermission: () => undefined,
        replyQuestion: () => undefined,
        syncMcpStatus: () => undefined,
        syncLspStatus: () => undefined,
        syncDebugEngine: () => undefined,
        bootstrap: () => undefined,
        onWarn: () => undefined,
        maxSessionMessages: 100,
      }),
    )
  }

  test("high heap pressure narrows the admitted transcript toward the floor", () => {
    setHeapPressureSourceForTests(() => 0.95)
    try {
      const [store, setStore] = createTestStore()
      dispatchTo(store, setStore, { type: "session.created", properties: { info: { id: "ses_1" } } })
      // 30 messages × 200 KB text parts ≈ 6 MB, well above the 2 MB pressure floor.
      for (let index = 0; index < 30; index++) {
        dispatchTo(store, setStore, {
          type: "message.updated",
          properties: { info: { id: `msg_${String(index).padStart(3, "0")}`, sessionID: "ses_1" } },
        })
        dispatchTo(store, setStore, {
          type: "message.part.updated",
          properties: {
            part: {
              id: `part_${index}`,
              messageID: `msg_${String(index).padStart(3, "0")}`,
              sessionID: "ses_1",
              type: "text",
              text: "x".repeat(200 * 1024),
            },
          },
        })
      }
      const retained = store.message.ses_1 ?? []
      expect(retained.length).toBeGreaterThan(0)
      expect(retained.length).toBeLessThan(30)
      expect(retained[retained.length - 1].id).toBe("msg_029")
      // The pressure warning is written for the app layer to surface.
      expect(store.memory_pressure?.ratio).toBe(0.95)
    } finally {
      setHeapPressureSourceForTests(undefined)
    }
  })

  test("normal pressure keeps the full budget and writes no memory_pressure", () => {
    setHeapPressureSourceForTests(() => 0.1)
    try {
      const [store, setStore] = createTestStore()
      dispatchTo(store, setStore, { type: "session.created", properties: { info: { id: "ses_1" } } })
      for (let index = 0; index < 30; index++) {
        dispatchTo(store, setStore, {
          type: "message.updated",
          properties: { info: { id: `msg_${String(index).padStart(3, "0")}`, sessionID: "ses_1" } },
        })
        dispatchTo(store, setStore, {
          type: "message.part.updated",
          properties: {
            part: {
              id: `part_${index}`,
              messageID: `msg_${String(index).padStart(3, "0")}`,
              sessionID: "ses_1",
              type: "text",
              text: "x".repeat(200 * 1024),
            },
          },
        })
      }
      expect(store.message.ses_1).toHaveLength(30)
      expect(store.memory_pressure).toBeUndefined()
    } finally {
      setHeapPressureSourceForTests(undefined)
    }
  })

  test("memory_pressure updates are rate-limited to one per minute", () => {
    setHeapPressureSourceForTests(() => 0.95)
    try {
      const [store, setStore] = createTestStore()
      dispatchTo(store, setStore, { type: "session.created", properties: { info: { id: "ses_1" } } })
      for (let index = 0; index < 5; index++) {
        dispatchTo(store, setStore, {
          type: "message.updated",
          properties: { info: { id: `msg_${index}`, sessionID: "ses_1" } },
        })
      }
      const first = store.memory_pressure
      expect(first).toBeDefined()
      // Further dispatches within the same minute must not rewrite the flag.
      for (let index = 5; index < 10; index++) {
        dispatchTo(store, setStore, {
          type: "message.updated",
          properties: { info: { id: `msg_${index}`, sessionID: "ses_1" } },
        })
      }
      expect(store.memory_pressure).toBe(first)
    } finally {
      setHeapPressureSourceForTests(undefined)
    }
  })
})
