import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createServer, type Server, type Socket } from "node:net"
import { realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rm } from "node:fs/promises"
import { createHeadlessClient, HeadlessRequestError } from "../src/headless.js"
import { createIpcTransport } from "../src/headless/ipc-transport.js"
import * as ipcProtocol from "../src/headless/ipc-protocol.js"
import {
  IPC_MAX_FRAME_BYTES,
  IpcFrameTooLargeError,
  readIpcMessages,
  writeIpcMessage,
} from "../src/headless/ipc-protocol.js"
import { applyHeadlessProjectionEvent, createHeadlessProjectionState } from "../src/headless/projection.js"
import type { IpcRequestMessage } from "../src/headless/ipc-protocol.js"

describe("ipc transport client", () => {
  let server: Server
  let socketPath: string
  let lastRequest: IpcRequestMessage | undefined
  const sockets = new Set<Socket>()
  let stalledRequests: IpcRequestMessage[] = []

  beforeEach(async () => {
    socketPath = join(canonicalTmpdir(), `ax-code-ipc-client-test-${Date.now()}.sock`)
    lastRequest = undefined
    sockets.clear()
    stalledRequests = []
    server = createServer((socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
      handleSocket(socket)
    })
    await listen(server, socketPath)
  })

  afterEach(async () => {
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    server.close()
    await rm(socketPath, { force: true })
  })

  function handleSocket(socket: Socket) {
    handleSocketMessages(socket).catch(() => undefined)
  }

  async function handleSocketMessages(socket: Socket) {
    try {
      for await (const message of readIpcMessages(socket)) {
        if (message.type === "request") {
          lastRequest = message
          if (message.path.includes("stalled")) {
            stalledRequests.push(message)
            continue
          }
          if (message.path === "/global/health") {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 200,
              body: { healthy: true },
            })
          } else if (message.path === "/session") {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 200,
              body: { id: "sess-1" },
            })
          } else if (message.path === "/error") {
            await writeIpcMessage(socket, {
              type: "error",
              id: message.id,
              code: "TEST_ERROR",
              message: "something went wrong",
            })
          } else if (message.path === "/not-found") {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 404,
              body: { error: "missing" },
            })
          } else if (message.path === "/session/sess-1/prompt_async") {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 202,
            })
          } else if (message.path === "/session/sess-1/abort") {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 200,
              body: true,
            })
          } else if (message.path === "/null" || message.path === "/session/null/abort") {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 200,
              body: null,
            })
          } else {
            await writeIpcMessage(socket, {
              type: "response",
              id: message.id,
              status: 200,
              body: true,
            })
          }
        }
      }
    } finally {
      socket.destroy()
    }
  }

  test.each([
    {
      type: "permission.reply" as const,
      body: { requestID: "permission/1", reply: "once" as const },
      path: "/permission/permission%2F1/reply",
      payload: { reply: "once" },
    },
    {
      type: "question.reply" as const,
      body: { requestID: "question/1", answers: [["Keep existing behavior"]] },
      path: "/question/question%2F1/reply",
      payload: { answers: [["Keep existing behavior"]] },
    },
  ])("routes $type through the canonical request-id endpoint", async ({ type, body, path, payload }) => {
    const transport = createIpcTransport({ socketPath })
    try {
      await transport.sendCommand(
        type === "permission.reply" && "reply" in body
          ? { type, body }
          : { type: "question.reply", body: { requestID: body.requestID, answers: payload.answers } },
      )
      expect(lastRequest?.path).toBe(path)
      expect(lastRequest?.body).toEqual(payload)
    } finally {
      await transport.close?.()
    }
  })

  test("removes request abort listeners after synchronous frame encoding failures", async () => {
    const transport = createIpcTransport({ socketPath })
    const add = vi.spyOn(AbortSignal.prototype, "addEventListener")
    const remove = vi.spyOn(AbortSignal.prototype, "removeEventListener")
    try {
      const controller = new AbortController()
      await expect(
        transport.requestJson({
          method: "POST",
          path: "/session",
          signal: controller.signal,
          body: { unsupported: () => undefined },
        }),
      ).rejects.toThrow()
      const unmatched = add.mock.calls.filter(
        (call, i) =>
          call[0] === "abort" &&
          !remove.mock.calls.some(
            (removed, j) =>
              removed[0] === "abort" && removed[1] === call[1] && remove.mock.contexts[j] === add.mock.contexts[i],
          ),
      )
      expect(unmatched).toHaveLength(0)
      expect(await transport.requestJson({ method: "GET", path: "/global/health" })).toEqual({ healthy: true })
    } finally {
      await transport.close?.()
      add.mockRestore()
      remove.mockRestore()
    }
  })

  test("cancels one request, ignores its late response, and preserves concurrent callers", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      const controller = new AbortController()
      const outcome = expect(
        transport.requestJson({ method: "POST", path: "/stalled", signal: controller.signal }),
      ).rejects.toMatchObject({ name: "AbortError" })
      await vi.waitFor(() => expect(stalledRequests).toHaveLength(1))
      const other = transport.requestJson({ method: "GET", path: "/global/health" })
      controller.abort()
      await outcome
      expect(await other).toEqual({ healthy: true })
      for (const socket of sockets) {
        await writeIpcMessage(socket, {
          type: "response",
          id: stalledRequests[0].id,
          status: 200,
          body: { late: true },
        })
      }
      expect(await transport.requestJson({ method: "GET", path: "/global/health" })).toEqual({ healthy: true })
    } finally {
      await transport.close?.()
    }
  })

  test("times out a command without replaying it or closing the shared transport", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await expect(
        transport.sendCommand(
          { type: "session.prompt", sessionID: "stalled", body: { parts: [] } },
          { timeoutMs: 250 },
        ),
      ).rejects.toMatchObject({ name: "TimeoutError" })
      expect(stalledRequests).toHaveLength(1)
      expect(await transport.requestJson({ method: "GET", path: "/global/health" })).toEqual({ healthy: true })
    } finally {
      await transport.close?.()
    }
  })

  test("does not connect or dispatch an already aborted request", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      const controller = new AbortController()
      controller.abort()
      await expect(
        transport.requestJson({ method: "GET", path: "/global/health", signal: controller.signal }),
      ).rejects.toMatchObject({ name: "AbortError" })
      expect(lastRequest).toBeUndefined()
      expect(sockets.size).toBe(0)
    } finally {
      await transport.close?.()
    }
  })

  test("preserves HTTP-equivalent response errors", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      const error = await transport.requestJson({ method: "GET", path: "/not-found" }).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(HeadlessRequestError)
      expect(error).toMatchObject({ status: 404, body: { error: "missing" }, method: "GET", path: "/not-found" })
    } finally {
      await transport.close?.()
    }
  })

  test("round-trips a request and response", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      const health = await transport.requestJson<{ healthy: boolean }>({
        path: "/global/health",
        method: "GET",
      })
      expect(health).toEqual({ healthy: true })
      expect(lastRequest?.method).toBe("GET")
      expect(lastRequest?.path).toBe("/global/health")
    } finally {
      await transport.close?.()
    }
  })

  test("preserves an explicit JSON null response", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await expect(transport.requestJson({ method: "GET", path: "/null" })).resolves.toBeNull()
      await expect(transport.sendCommand({ type: "session.abort", sessionID: "null" })).resolves.toEqual({
        accepted: true,
        status: 200,
        body: null,
      })
    } finally {
      await transport.close?.()
    }
  })

  test("includes directory and workspace headers", async () => {
    const transport = createIpcTransport({
      socketPath,
      directory: "/tmp/project",
      experimental_workspaceID: "ws-1",
    })
    try {
      await transport.requestJson<unknown>({ path: "/session", method: "POST" })
      expect(lastRequest?.headers?.["x-ax-code-directory"]).toBe("/tmp/project")
      expect(lastRequest?.headers?.["x-opencode-directory"]).toBe("/tmp/project")
      expect(lastRequest?.headers?.["x-ax-code-workspace"]).toBe("ws-1")
      expect(lastRequest?.headers?.["x-opencode-workspace"]).toBe("ws-1")
    } finally {
      await transport.close?.()
    }
  })

  test("propagates error responses", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await expect(transport.requestJson<unknown>({ path: "/error", method: "GET" })).rejects.toThrow(
        "something went wrong",
      )
    } finally {
      await transport.close?.()
    }
  })

  test("rejects non-ok route responses", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await expect(transport.requestJson<unknown>({ path: "/not-found", method: "GET" })).rejects.toThrow(
        'Headless runtime request failed (404): {"error":"missing"}',
      )
    } finally {
      await transport.close?.()
    }
  })

  test("preserves command response status", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await expect(
        transport.sendCommand({
          type: "session.prompt",
          mode: "async",
          sessionID: "sess-1",
          body: { parts: [] },
        }),
      ).resolves.toEqual({ accepted: true, status: 202 })

      await expect(
        transport.sendCommand({
          type: "session.abort",
          sessionID: "sess-1",
        }),
      ).resolves.toEqual({ accepted: true, status: 200, body: true })
    } finally {
      await transport.close?.()
    }
  })

  test("yields events pushed by the server", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      // Ensure the connection handshake is complete before subscribing.
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      const events = [{ type: "server.connected" }, { type: "session.created", properties: { info: { id: "sess-1" } } }]

      const received: unknown[] = []
      const subscription = transport.subscribe()

      // Broadcast events after the subscription is active.
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const event of events) {
        for (const socket of sockets) {
          await writeIpcMessage(socket, { type: "event", event })
        }
      }

      for await (const event of subscription) {
        received.push(event)
        if (received.length === events.length) break
      }

      expect(received).toEqual(events)
    } finally {
      await transport.close?.()
    }
  })

  test("keeps global controls and matching workspace events when filtering IPC envelopes", async () => {
    const directory = "/workspace/current/"
    const transport = createIpcTransport({ socketPath, directory })
    try {
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      const subscription = transport.subscribe()[Symbol.asyncIterator]()
      const nextEvent = subscription.next()
      for (const socket of sockets) {
        await writeIpcMessage(socket, {
          type: "event",
          event: {
            directory: "/workspace/other",
            payload: { type: "session.created", properties: { info: { id: "ignored" } } },
          },
        })
        for (const payload of [
          { type: "server.resync_required", properties: { reason: "cursor_expired", cursor: "latest" } },
          { type: "server.connected", properties: {} },
          { type: "server.heartbeat", properties: {} },
        ]) {
          await writeIpcMessage(socket, { type: "event", event: { directory: "global", payload } })
        }
        await writeIpcMessage(socket, {
          type: "event",
          event: {
            directory: "/workspace/current",
            payload: { type: "session.created", properties: { info: { id: "matching" } } },
          },
        })
      }

      const next = await nextEvent
      expect(next.value).toEqual({
        type: "server.resync_required",
        properties: { reason: "cursor_expired", cursor: "latest" },
      })
      const state = createHeadlessProjectionState()
      expect(applyHeadlessProjectionEvent(state, next.value!)).toEqual({
        handled: true,
        effects: [{ type: "bootstrap.reload" }],
      })
      const connected = await subscription.next()
      expect(connected.value).toEqual({ type: "server.connected", properties: {} })
      applyHeadlessProjectionEvent(state, connected.value!)
      expect(state.stream_health).toBe("connected")
      expect((await subscription.next()).value).toEqual({ type: "server.heartbeat", properties: {} })
      expect((await subscription.next()).value).toMatchObject({
        type: "session.created",
        properties: { info: { id: "matching" } },
      })
    } finally {
      await transport.close?.()
    }
  })

  test("broadcasts each event to every concurrent subscriber", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      const sub1 = transport.subscribe()[Symbol.asyncIterator]()
      const sub2 = transport.subscribe()[Symbol.asyncIterator]()
      const p1 = sub1.next()
      const p2 = sub2.next()

      // Allow both generators to register their waiters.
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const socket of sockets) {
        await writeIpcMessage(socket, { type: "event", event: { type: "server.connected" } })
      }

      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1.done).toBe(false)
      expect(r1.value).toEqual({ type: "server.connected" })
      expect(r2.done).toBe(false)
      expect(r2.value).toEqual({ type: "server.connected" })

      // Both generators are paused at their previous yield here. An event
      // arriving now must be buffered independently for both subscribers,
      // rather than placed into one shared queue that the first .next() steals.
      for (const socket of sockets) {
        await writeIpcMessage(socket, {
          type: "event",
          event: { type: "session.created", properties: { info: { id: "sess-buffered" } } },
        })
      }
      await new Promise((resolve) => setTimeout(resolve, 50))

      const buffered1 = sub1.next()
      const buffered2 = sub2.next()
      // Unblock an incorrect shared-queue implementation promptly instead of
      // waiting for the test timeout.
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const socket of sockets) {
        await writeIpcMessage(socket, { type: "event", event: { type: "server.heartbeat" } })
      }

      const [b1, b2] = await Promise.all([buffered1, buffered2])
      const expected = { type: "session.created", properties: { info: { id: "sess-buffered" } } }
      expect(b1.value).toEqual(expected)
      expect(b2.value).toEqual(expected)
    } finally {
      await transport.close?.()
    }
  })

  test("delivers a connection's opening event to both subscribers waiting on the dial", async () => {
    const transport = createIpcTransport({ socketPath })
    const event = { type: "server.connected", properties: {} }
    const readMessages = readIpcMessages
    const reader = vi.spyOn(ipcProtocol, "readIpcMessages").mockImplementation(async function* (socket) {
      if (sockets.has(socket)) yield* readMessages(socket)
      else yield { type: "event", event }
    })
    try {
      const first = transport.subscribe()[Symbol.asyncIterator]()
      const second = transport.subscribe()[Symbol.asyncIterator]()
      expect(await Promise.all([first.next(), second.next()])).toEqual([
        { value: event, done: false },
        { value: event, done: false },
      ])
    } finally {
      await transport.close?.()
      reader.mockRestore()
    }
  })

  test("drains buffered events before ending after a remote disconnect", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      const subscription = transport.subscribe()[Symbol.asyncIterator]()
      const firstPromise = subscription.next()
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const socket of sockets) {
        await writeIpcMessage(socket, { type: "event", event: { type: "server.connected" } })
      }
      expect((await firstPromise).value).toEqual({ type: "server.connected" })

      const tail = [
        { type: "session.created", properties: { info: { id: "sess-tail" } } },
        { type: "server.heartbeat" },
      ]
      for (const socket of [...sockets]) {
        for (const event of tail) await writeIpcMessage(socket, { type: "event", event })
        socket.end()
      }

      expect((await subscription.next()).value).toEqual(tail[0])
      expect((await subscription.next()).value).toEqual(tail[1])
      expect((await subscription.next()).done).toBe(true)
    } finally {
      await transport.close?.()
    }
  })

  test("resynchronizes after overflow and only yields new events after the marker", async () => {
    const transport = createIpcTransport({ socketPath })
    const controller = new AbortController()
    try {
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      const subscription = transport.subscribe({ signal: controller.signal })[Symbol.asyncIterator]()
      const firstPromise = subscription.next()
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const socket of sockets) {
        await writeIpcMessage(socket, { type: "event", event: { type: "server.connected" } })
      }
      await firstPromise

      for (const socket of sockets) {
        for (let index = 0; index <= 1000; index += 1) {
          await writeIpcMessage(socket, {
            type: "event",
            event: { type: "session.created", properties: { info: { id: `sess-${index}` } } },
          })
        }
      }
      // A response written after the event burst proves the reader has handled
      // every preceding event frame before the assertion below.
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      expect(await subscription.next()).toEqual({
        done: false,
        value: {
          type: "server.resync_required",
          properties: { reason: "buffer_overflow", cursor: "ipc:buffer_overflow" },
        },
      })
      const live = { type: "server.heartbeat", properties: {} }
      for (const socket of sockets) {
        await writeIpcMessage(socket, { type: "event", event: live })
      }
      expect(await subscription.next()).toEqual({ done: false, value: live })
    } finally {
      controller.abort()
      await transport.close?.()
    }
  })

  test("abort ends a pending subscription cleanly instead of throwing", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await transport.requestJson<unknown>({ path: "/global/health", method: "GET" })

      const controller = new AbortController()
      const subscription = transport.subscribe({ signal: controller.signal })[Symbol.asyncIterator]()
      const nextPromise = subscription.next()

      // Wait for the waiter to be registered, then abort while it is pending.
      await new Promise((resolve) => setTimeout(resolve, 50))
      controller.abort()

      const next = await nextPromise
      expect(next.done).toBe(true)
    } finally {
      await transport.close?.()
    }
  })

  test.each(["transport", "client"])(
    "return ends an idle %s subscription without closing the shared socket",
    async (surface) => {
      const transport = createIpcTransport({ socketPath })
      try {
        await transport.requestJson({ path: "/global/health", method: "GET" })
        const source = surface === "client" ? createHeadlessClient({ transport }) : transport
        const subscription = source.subscribe()[Symbol.asyncIterator]()
        const pending = subscription.next()
        let returned = false
        const closing = subscription.return!().then((result) => {
          returned = true
          return result
        })
        await vi.waitFor(() => expect(returned).toBe(true), { timeout: 200 })
        expect(await closing).toMatchObject({ done: true })
        expect(await pending).toMatchObject({ done: true })
        expect(await transport.requestJson({ path: "/global/health", method: "GET" })).toEqual({ healthy: true })
      } finally {
        await transport.close?.()
      }
    },
  )

  test("a late first subscriber receives buffered events after remote EOF", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      const closed = expect(transport.requestJson({ path: "/stalled", method: "GET" })).rejects.toThrow(
        /IPC transport closed/,
      )
      await vi.waitFor(() => expect(stalledRequests).toHaveLength(1))
      const event = { type: "server.connected", properties: {} }
      for (const socket of sockets) {
        await writeIpcMessage(socket, { type: "event", event })
        socket.end()
      }
      await closed
      const subscription = transport.subscribe()[Symbol.asyncIterator]()
      expect(await subscription.next()).toEqual({ value: event, done: false })
      expect(await subscription.next()).toMatchObject({ done: true })
    } finally {
      await transport.close?.()
    }
  })

  test("subscribing after explicit close does not open a socket", async () => {
    const transport = createIpcTransport({ socketPath })
    await transport.close?.()
    const subscription = transport.subscribe()[Symbol.asyncIterator]()
    await expect(subscription.next()).resolves.toMatchObject({ done: true })
    expect(sockets.size).toBe(0)
  })

  test("drops undefined query values before writing the request frame", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      await transport.requestJson<unknown>({
        path: "/global/health",
        method: "GET",
        query: { a: 1, b: undefined, c: "x" },
      })
      expect(lastRequest?.query).toEqual({ a: 1, c: "x" })
    } finally {
      await transport.close?.()
    }
  })

  test("fails a pending request and tears down the socket on an oversized frame header", async () => {
    const transport = createIpcTransport({ socketPath })
    try {
      // Trigger the connection handshake so the reader is actively consuming
      // the socket before we inject the malicious frame.
      await transport.requestJson<{ healthy: boolean }>({ path: "/global/health", method: "GET" })

      // Send a stalled request that the server will never reply to, so the
      // pending promise stays open while we inject the oversized header.
      const pending = transport.requestJson<unknown>({ path: "/stalled", method: "GET" })
      await vi.waitFor(() => expect(stalledRequests).toHaveLength(1))

      // The fake server writes a raw 4-byte header advertising a frame larger
      // than the cap, followed by a few body bytes. The decoder must reject
      // this without buffering the full body.
      for (const socket of sockets) {
        const oversized = Buffer.alloc(4 + 8)
        oversized.writeUInt32BE(IPC_MAX_FRAME_BYTES + 1, 0)
        oversized.writeUInt32BE(0xdeadbeef, 4)
        socket.write(oversized)
      }

      // The pending request must be rejected with the frame-too-large error
      // surfaced verbatim, not a generic "IPC transport closed" error.
      const error = await pending.catch((reason: unknown) => reason)
      expect(error).toBeInstanceOf(IpcFrameTooLargeError)
      expect((error as IpcFrameTooLargeError).length).toBe(IPC_MAX_FRAME_BYTES + 1)
      expect((error as IpcFrameTooLargeError).max).toBe(IPC_MAX_FRAME_BYTES)

      // The reader destroyed the socket, so subsequent requests cannot reuse
      // the (now-closed) transport.
      await expect(transport.close?.()).resolves.toBeUndefined()
    } finally {
      await transport.close?.()
    }
  })
})

function listen(server: Server, socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      resolve()
    }
    server.once("error", onError)
    server.listen(socketPath, onListening)
  })
}

function canonicalTmpdir(): string {
  try {
    return realpathSync(tmpdir())
  } catch {
    return tmpdir()
  }
}
