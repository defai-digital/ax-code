import { describe, expect, test } from "vitest"
import {
  applyHeadlessProjectionEvent,
  createHeadlessProjectionState,
  runtimeProbeKeysForEvent,
} from "../../../src/runtime/headless"

type Session = { id: string; revert?: { messageID: string }; share?: { url: string } }
type Todo = { id: string }
type Diff = { path: string }
type Status = { type: "idle" | "busy" }
type Message = { id: string; sessionID: string }
type Part = {
  id: string
  messageID: string
  type?: string
  text?: string
  time?: { start: number; end?: number }
}
type TaskQueueItem = { id: string; sessionID?: string; status: "queued" | "running" | "completed" }

describe("headless projection", () => {
  test("serialized complete session snapshots clear omitted fields and preserve identity", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()
    applyHeadlessProjectionEvent(state, {
      type: "session.updated",
      properties: { info: { id: "ses_1", revert: { messageID: "old" }, share: { url: "url" } } },
    })
    const original = state.session[0]
    applyHeadlessProjectionEvent(
      state,
      JSON.parse(
        JSON.stringify({
          type: "session.updated",
          properties: { info: { id: "ses_1", revert: undefined, share: undefined } },
        }),
      ),
    )
    expect(state.session[0]).toBe(original)
    expect(state.session[0]).toEqual({ id: "ses_1" })
  })
  test("tracks stream health from control events and fixture state", () => {
    const fixture = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>({
      streamHealth: "fixture",
    })
    expect(fixture.stream_health).toBe("fixture")

    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()
    expect(state.stream_health).toBe("connecting")

    applyHeadlessProjectionEvent(state, { type: "server.connected", properties: {} })
    expect(state.stream_health).toBe("connected")

    applyHeadlessProjectionEvent(state, { type: "server.instance.disposed" })
    expect(state.stream_health).toBe("unavailable")
  })

  test("requests an authoritative bootstrap when event replay has a gap", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    const result = applyHeadlessProjectionEvent(state, {
      type: "server.resync_required",
      properties: { reason: "cursor_expired", cursor: "boot:10" },
    })

    expect(result).toEqual({ handled: true, effects: [{ type: "bootstrap.reload" }] })
  })

  test("requests an authoritative bootstrap when an event cannot be serialized", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    const result = applyHeadlessProjectionEvent(state, {
      type: "server.serialization_error",
      properties: { error: "event payload was not serializable" },
    } as any)

    expect(result).toEqual({ handled: true, effects: [{ type: "bootstrap.reload" }] })
  })

  test("preserves pending permission requests regardless of client autonomy", () => {
    const manual = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()
    const autonomous = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    const request = {
      id: "perm_1",
      sessionID: "ses_1",
      permission: "shell",
      patterns: [],
      metadata: {},
      always: [],
    }

    const manualResult = applyHeadlessProjectionEvent(
      manual,
      {
        type: "permission.asked",
        properties: request,
      },
      {
        autonomous: false,
      },
    )
    const autonomousResult = applyHeadlessProjectionEvent(
      autonomous,
      {
        type: "permission.asked",
        properties: request,
      },
      {
        autonomous: true,
      },
    )

    expect(manual.permission).toEqual({
      ses_1: [request],
    })
    expect(manualResult.effects).toEqual([])
    expect(autonomous.permission).toEqual({ ses_1: [request] })
    expect(autonomousResult.effects).toEqual([])
  })

  test("countdown cancellation clears the deadline without replacing the pending request", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()
    const request = {
      id: "perm_countdown",
      sessionID: "ses_1",
      permission: "webmcp",
      patterns: ["list_pages"],
      metadata: { server: "bridge" },
      always: [],
    }
    const first = applyHeadlessProjectionEvent(
      state,
      { type: "permission.asked", properties: { ...request, autoOnceAt: 15000 } },
      { autonomous: true },
    )
    const original = state.permission.ses_1[0]
    expect(original.autoOnceAt).toBe(15000)
    const cancelled = applyHeadlessProjectionEvent(
      state,
      { type: "permission.asked", properties: request },
      { autonomous: true },
    )
    expect(state.permission.ses_1).toHaveLength(1)
    expect(state.permission.ses_1[0]).toBe(original)
    expect(original.autoOnceAt).toBeUndefined()
    expect(first.effects).toEqual([])
    expect(cancelled.effects).toEqual([])
  })

  test("never auto-replies human-confirmation permissions under autonomous mode", () => {
    for (const permission of [
      "isolation_escalation",
      "bash_destructive",
      "computer",
      "webmcp",
      "external_directory",
    ] as const) {
      const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()
      const request = {
        id: `perm_${permission}`,
        sessionID: "ses_1",
        permission,
        patterns: ["*"],
        metadata: permission === "external_directory" ? { requireInteractive: true } : {},
        always: [],
      }

      const result = applyHeadlessProjectionEvent(
        state,
        {
          type: "permission.asked",
          properties: request,
        },
        { autonomous: true },
      )

      // The client must leave the server in control of every pending ask.
      expect(result.effects).toEqual([])
      expect(state.permission).toEqual({ ses_1: [request] })
    }
  })

  test("removes shifted message parts when session messages exceed the configured limit", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_1",
          sessionID: "ses_1",
        },
      },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: {
        part: {
          id: "part_1",
          messageID: "msg_1",
          type: "text",
          text: "hello",
        },
      },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_2",
          sessionID: "ses_1",
        },
      },
    })
    applyHeadlessProjectionEvent(
      state,
      {
        type: "message.updated",
        properties: {
          info: {
            id: "msg_3",
            sessionID: "ses_1",
          },
        },
      },
      {
        maxSessionMessages: 2,
      },
    )

    expect(state.message).toEqual({
      ses_1: [
        {
          id: "msg_2",
          sessionID: "ses_1",
        },
        {
          id: "msg_3",
          sessionID: "ses_1",
        },
      ],
    })
    expect(state.part).toEqual({})
  })

  test("removes all overflow messages and parts when the projection cap shrinks", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    for (const id of ["1", "2", "3"]) {
      applyHeadlessProjectionEvent(state, {
        type: "message.updated",
        properties: {
          info: {
            id: `msg_${id}`,
            sessionID: "ses_1",
          },
        },
      })
      applyHeadlessProjectionEvent(state, {
        type: "message.part.updated",
        properties: {
          part: {
            id: `part_${id}`,
            messageID: `msg_${id}`,
            type: "text",
            text: id,
          },
        },
      })
    }

    applyHeadlessProjectionEvent(
      state,
      {
        type: "message.updated",
        properties: {
          info: {
            id: "msg_4",
            sessionID: "ses_1",
          },
        },
      },
      {
        maxSessionMessages: 1,
      },
    )

    expect(state.message.ses_1).toEqual([{ id: "msg_4", sessionID: "ses_1" }])
    expect(state.part).toEqual({})
  })

  test("falls back to the default projection cap when the configured cap is not finite", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    for (let index = 0; index < 101; index++) {
      const id = String(index).padStart(3, "0")
      applyHeadlessProjectionEvent(
        state,
        {
          type: "message.updated",
          properties: {
            info: {
              id: `msg_${id}`,
              sessionID: "ses_1",
            },
          },
        },
        {
          maxSessionMessages: Number.NaN,
        },
      )
      applyHeadlessProjectionEvent(state, {
        type: "message.part.updated",
        properties: {
          part: {
            id: `part_${id}`,
            messageID: `msg_${id}`,
            type: "text",
            text: id,
          },
        },
      })
    }

    expect(state.message.ses_1).toHaveLength(100)
    expect(state.message.ses_1[0]).toEqual({ id: "msg_001", sessionID: "ses_1" })
    expect(state.part.msg_000).toBeUndefined()
  })

  test("maps runtime events to runtime probe keys without TUI-specific handlers", () => {
    expect(runtimeProbeKeysForEvent({ type: "mcp.tools.changed" })).toEqual(["mcp"])
    expect(runtimeProbeKeysForEvent({ type: "lsp.updated" })).toEqual(["lsp", "debug-engine"])
    expect(runtimeProbeKeysForEvent({ type: "workflow.run.updated", properties: {} })).toEqual(["workflow"])
    expect(runtimeProbeKeysForEvent({ type: "workflow.run.completed", properties: {} })).toEqual(["workflow"])
    expect(runtimeProbeKeysForEvent({ type: "workflow.budget.exceeded", properties: {} })).toEqual(["workflow"])
    expect(runtimeProbeKeysForEvent({ type: "vcs.branch.updated", properties: { branch: "main" } })).toEqual([])
  })

  test("tracks live session goal updates", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "session.goal",
      properties: {
        sessionID: "ses_1",
        goal: { objective: "finish all phases", status: "active" },
      },
    })

    expect(state.session_goal.ses_1).toEqual({ objective: "finish all phases", status: "active" })
  })

  test("recovers visible state after transient reconnect", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, { type: "server.connected", properties: {} })
    applyHeadlessProjectionEvent(state, { type: "server.instance.disposed" })
    expect(state.stream_health).toBe("unavailable")

    applyHeadlessProjectionEvent(state, { type: "server.connected", properties: {} })
    applyHeadlessProjectionEvent(state, {
      type: "session.updated",
      properties: { info: { id: "ses_1" } },
    })

    expect(state.stream_health).toBe("connected")
    expect(state.session).toEqual([{ id: "ses_1" }])
  })

  test("keeps cancellation followed by a new prompt visible as the latest session tail", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "session.status",
      properties: { sessionID: "ses_1", status: { type: "busy" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "session.status",
      properties: { sessionID: "ses_1", status: { type: "idle" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.updated",
      properties: { info: { id: "msg_cancelled", sessionID: "ses_1" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.updated",
      properties: { info: { id: "msg_new_prompt", sessionID: "ses_1" } },
    })

    expect(state.session_status.ses_1).toEqual({ type: "idle" })
    expect(state.message.ses_1).toEqual([
      { id: "msg_cancelled", sessionID: "ses_1" },
      { id: "msg_new_prompt", sessionID: "ses_1" },
    ])
  })

  test("replays compacted tail history without retaining trimmed messages", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    for (const id of ["1", "2", "3"]) {
      applyHeadlessProjectionEvent(
        state,
        {
          type: "message.updated",
          properties: { info: { id: `msg_${id}`, sessionID: "ses_1" } },
        },
        { maxSessionMessages: 2 },
      )
    }

    expect(state.message.ses_1).toEqual([
      { id: "msg_2", sessionID: "ses_1" },
      { id: "msg_3", sessionID: "ses_1" },
    ])
  })

  test("review artifact arrival requests workflow projection refresh", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    const result = applyHeadlessProjectionEvent(state, {
      type: "workflow.artifact.written",
      properties: {
        id: "artifact_1",
        runID: "run_1",
        kind: "review",
      },
    })

    expect(result.effects).toEqual([{ type: "runtime.probe", key: "workflow" }])
  })

  test("deduplicates metadata updates and keeps the latest product state", () => {
    const state = createHeadlessProjectionState<
      Session & { metadata?: Record<string, unknown> },
      Todo,
      Diff,
      Status,
      Message,
      Part
    >()

    applyHeadlessProjectionEvent(state, {
      type: "session.updated",
      properties: { info: { id: "ses_1", metadata: { app: { pinned: false } } } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "session.updated",
      properties: { info: { id: "ses_1", metadata: { app: { pinned: true } } } },
    })

    expect(state.session).toEqual([{ id: "ses_1", metadata: { app: { pinned: true } } }])
  })

  test("tracks queue items and clears session-scoped queue state on session delete", () => {
    const state = createHeadlessProjectionState<
      Session,
      Todo,
      Diff,
      Status,
      Message,
      Part,
      unknown,
      unknown,
      TaskQueueItem
    >()

    applyHeadlessProjectionEvent(state, {
      type: "task.queue.created",
      properties: { item: { id: "task_1", sessionID: "ses_1", status: "queued" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "task.queue.updated",
      properties: { item: { id: "task_1", sessionID: "ses_1", status: "running" } },
    })

    expect(state.task_queue).toEqual([{ id: "task_1", sessionID: "ses_1", status: "running" }])

    applyHeadlessProjectionEvent(state, {
      type: "session.deleted",
      properties: { info: { id: "ses_1" } },
    })

    expect(state.task_queue).toEqual([])
  })

  test("caps the projected task queue to the most recent window", () => {
    const state = createHeadlessProjectionState<
      Session,
      Todo,
      Diff,
      Status,
      Message,
      Part,
      unknown,
      unknown,
      TaskQueueItem
    >()

    for (let index = 0; index < 600; index++) {
      applyHeadlessProjectionEvent(state, {
        type: "task.queue.created",
        properties: { item: { id: `task_${String(index).padStart(4, "0")}`, status: "completed" } },
      })
    }

    // Oldest rows fall off; the id-sorted tail (newest) is retained.
    expect(state.task_queue).toHaveLength(500)
    expect(state.task_queue[0].id).toBe("task_0100")
    expect(state.task_queue[499].id).toBe("task_0599")

    // Updates to retained rows still merge in place.
    applyHeadlessProjectionEvent(state, {
      type: "task.queue.updated",
      properties: { item: { id: "task_0599", status: "running" } },
    })
    expect(state.task_queue[499]).toEqual({ id: "task_0599", status: "running" })
  })

  test("tracks and clears session errors", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "session.error",
      properties: {
        sessionID: "ses_1",
        error: { message: "Provider failed" },
      },
    })

    expect(state.session_error.ses_1).toEqual({ message: "Provider failed" })

    applyHeadlessProjectionEvent(state, {
      type: "session.deleted",
      properties: {
        info: { id: "ses_1" },
      },
    })

    expect(state.session_error.ses_1).toBeUndefined()
  })

  test("part and message snapshots merge in place and only causally stale text is preserved", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hello" } },
    })
    const originalPart = state.part["msg_1"]?.[0]
    expect(originalPart?.text).toBe("hello")

    // Delta appends keep the same object.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: " world" },
    })
    expect(state.part["msg_1"]?.[0]).toBe(originalPart)
    expect(originalPart?.text).toBe("hello world")

    // A snapshot from before the delta must not rewind accumulated text.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hel" } },
    })
    expect(state.part["msg_1"]?.[0]).toBe(originalPart)
    expect(originalPart?.text).toBe("hello world")

    // A fresh snapshot merges onto the same object instead of replacing it —
    // replacing would swap the Solid store proxy identity and remount the
    // whole message row in the TUI on every part-snapshot window.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hello world!" } },
    })
    expect(originalPart?.text).toBe("hello world!")

    // Same identity guarantee for messages.
    applyHeadlessProjectionEvent(state, {
      type: "message.updated",
      properties: { info: { id: "msg_1", sessionID: "ses_1" } },
    })
    const originalMessage = state.message["ses_1"]?.[0]
    applyHeadlessProjectionEvent(state, {
      type: "message.updated",
      properties: { info: { id: "msg_1", sessionID: "ses_1" } },
    })
    expect(state.message["ses_1"]?.[0]).toBe(originalMessage)
  })

  test("an authoritative prefix rollback applies when no newer delta is pending", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hello world" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hello" } },
    })

    expect(state.part["msg_1"]?.[0]?.text).toBe("hello")
  })

  test("a terminal snapshot may trim pending streamed text", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hello" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "   " },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: {
        part: {
          id: "prt_1",
          messageID: "msg_1",
          type: "text",
          text: "hello",
          time: { start: 1, end: 2 },
        },
      },
    })

    expect(state.part["msg_1"]?.[0]?.text).toBe("hello")
    expect(state.part["msg_1"]?.[0]?.time?.end).toBe(2)
  })

  test("a delta queued behind the terminal snapshot does not re-extend a finished part", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "abc", offset: 0 },
    })
    // The processor trims trailing whitespace and publishes the final part
    // while the batch holding that whitespace is still queued.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: {
        part: { id: "prt_1", messageID: "msg_1", type: "text", text: "abc", time: { start: 1, end: 2 } },
      },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "   ", offset: 3 },
    })

    expect(state.part["msg_1"]?.[0]?.text).toBe("abc")
  })

  test("a delta queued behind a completion-hook rewrite does not corrupt the final text", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "" } },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "a", offset: 0 },
    })
    // experimental.text.complete replaced the whole streamed text.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: {
        part: { id: "prt_1", messageID: "msg_1", type: "text", text: "X", time: { start: 1, end: 2 } },
      },
    })
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "bc", offset: 1 },
    })

    expect(state.part["msg_1"]?.[0]?.text).toBe("X")
  })

  test("a delta already contained in an applied snapshot does not duplicate text", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    // text-start persists the empty part.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "" } },
    })

    // The full-snapshot channel (or a bootstrap refetch / replay) lands first
    // with the complete streamed text...
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "Wed 19 Aug 2026, 22:46:03 EDT" } },
    })

    // ...then the first stream chunk — already contained in that snapshot —
    // arrives on the delta channel. It must not be appended again ("WedWed").
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: {
        sessionID: "ses_1",
        messageID: "msg_1",
        partID: "prt_1",
        field: "text",
        delta: "Wed 19 Aug 2026, 22:46:03 EDT",
        offset: 0,
      },
    })
    expect(state.part["msg_1"]?.[0]?.text).toBe("Wed 19 Aug 2026, 22:46:03 EDT")
  })

  test("replay-style full-text delta against an already-populated part does not duplicate text", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    // A bootstrap refetch populated the part from the DB...
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "full stored answer" } },
    })

    // ...then replay emits the whole stored part text as a single text-delta
    // (offset 0). Every character is already applied — nothing may append.
    applyHeadlessProjectionEvent(state, {
      type: "message.part.delta",
      properties: {
        sessionID: "ses_1",
        messageID: "msg_1",
        partID: "prt_1",
        field: "text",
        delta: "full stored answer",
        offset: 0,
      },
    })
    expect(state.part["msg_1"]?.[0]?.text).toBe("full stored answer")
  })

  test("offset deltas append only the missing suffix, ignore gaps, and heal from snapshots", () => {
    const state = createHeadlessProjectionState<Session, Todo, Diff, Status, Message, Part>()

    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "" } },
    })

    const delta = (text: string, offset: number) =>
      applyHeadlessProjectionEvent(state, {
        type: "message.part.delta",
        properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: text, offset },
      })
    const text = () => state.part["msg_1"]?.[0]?.text

    // Normal ordered streaming.
    delta("hello", 0)
    expect(text()).toBe("hello")

    // Partially contained delta: only the not-yet-applied suffix appends.
    delta("lo world", 3)
    expect(text()).toBe("hello world")

    // Fully contained duplicate delta: no-op.
    delta("hello world", 0)
    expect(text()).toBe("hello world")

    // Gap (offset beyond the current text): ignored — the following snapshot
    // is authoritative and heals the hole.
    delta("!!!", 99)
    expect(text()).toBe("hello world")
    applyHeadlessProjectionEvent(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "hello world!" } },
    })
    expect(text()).toBe("hello world!")
  })
})
