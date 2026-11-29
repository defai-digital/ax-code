import { describe, expect, test } from "vitest"
import {
  applyHeadlessProjectionEvent,
  createHeadlessClientProjectionState,
  createHeadlessProjectionState,
  type HeadlessRuntimeEvent,
} from "../src/headless.js"
import type { Event } from "../src/v2/index.js"

const send = (state: unknown, event: unknown) =>
  applyHeadlessProjectionEvent(state as never, event as HeadlessRuntimeEvent)

describe("headless projection complete snapshots", () => {
  test("a complete snapshot that drops a field clears it", () => {
    const state = createHeadlessProjectionState<{ id: string; title?: string; revert?: { messageID: string } }>()

    send(state, {
      type: "session.updated",
      properties: { info: { id: "sess-1", title: "app", revert: { messageID: "msg-9" } } },
    })
    expect(state.session[0]?.revert).toEqual({ messageID: "msg-9" })

    // JSON omits cleared optional fields, so the absent key must delete it.
    send(state, { type: "session.updated", properties: { info: { id: "sess-1", title: "app" } } })
    expect(Object.prototype.hasOwnProperty.call(state.session[0]!, "revert")).toBe(false)
  })

  test("the projected task queue is bounded newest-biased", () => {
    const state = createHeadlessProjectionState()
    for (let i = 0; i < 520; i++) {
      send(state, { type: "task.queue.created", properties: { item: { id: `tsk_${String(i).padStart(4, "0")}` } } })
    }
    expect(state.task_queue).toHaveLength(500)
    // The 20 lowest ids are evicted; the newest remain.
    expect(state.task_queue[0]?.id).toBe("tsk_0020")
    expect(state.task_queue.at(-1)?.id).toBe("tsk_0519")
  })

  test("ignores non-headless generated events for the client projection", () => {
    const state = createHeadlessClientProjectionState()
    const before = JSON.stringify(state)
    const event = {
      type: "command.executed",
      properties: { name: "review", sessionID: "sess-1", arguments: "", messageID: "msg-1" },
    } as Event

    expect(applyHeadlessProjectionEvent(state, event)).toEqual({ handled: false, effects: [] })
    expect(JSON.stringify(state)).toBe(before)
  })

  test("a generated vcs branch event without a branch clears the projection", () => {
    const state = createHeadlessClientProjectionState()
    state.vcs = { branch: "main" }

    expect(applyHeadlessProjectionEvent(state, { type: "vcs.branch.updated", properties: {} } as Event)).toEqual({
      handled: true,
      effects: [],
    })
    expect(state.vcs).toBeUndefined()
  })

  test("a generated vcs branch event with a branch updates the projection", () => {
    const state = createHeadlessClientProjectionState()

    applyHeadlessProjectionEvent(state, { type: "vcs.branch.updated", properties: { branch: "dev" } } as Event)

    expect(state.vcs).toEqual({ branch: "dev" })
  })

  test("a delta queued behind the terminal snapshot does not re-extend a finished part", () => {
    type Part = { id: string; messageID: string; type?: string; text?: string; time?: { start: number; end?: number } }
    const state = createHeadlessProjectionState<
      { id: string },
      undefined,
      undefined,
      undefined,
      { id: string; sessionID: string },
      Part
    >()

    send(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "" } },
    })
    send(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "abc", offset: 0 },
    })
    // The processor trims trailing whitespace and publishes the final part
    // while the batch holding that whitespace is still in delivery.
    send(state, {
      type: "message.part.updated",
      properties: {
        part: { id: "prt_1", messageID: "msg_1", type: "text", text: "abc", time: { start: 1, end: 2 } },
      },
    })
    send(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "   ", offset: 3 },
    })

    expect(state.part["msg_1"]?.[0]?.text).toBe("abc")
  })

  test("a delta queued behind a completion-hook rewrite does not corrupt the final text", () => {
    type Part = { id: string; messageID: string; type?: string; text?: string; time?: { start: number; end?: number } }
    const state = createHeadlessProjectionState<
      { id: string },
      undefined,
      undefined,
      undefined,
      { id: string; sessionID: string },
      Part
    >()

    send(state, {
      type: "message.part.updated",
      properties: { part: { id: "prt_1", messageID: "msg_1", type: "text", text: "" } },
    })
    send(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "a", offset: 0 },
    })
    // experimental.text.complete replaced the whole streamed text.
    send(state, {
      type: "message.part.updated",
      properties: {
        part: { id: "prt_1", messageID: "msg_1", type: "text", text: "X", time: { start: 1, end: 2 } },
      },
    })
    send(state, {
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_1", field: "text", delta: "bc", offset: 1 },
    })

    expect(state.part["msg_1"]?.[0]?.text).toBe("X")
  })
})
