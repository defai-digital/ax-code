import { afterEach, describe, expect, test, vi } from "vitest"
import { EventEmitter } from "node:events"
import { Rpc } from "../../src/util/rpc"

type Endpoint = {
  onmessage: ((event: { data: string }) => void | Promise<void>) | null
  onWireDeath?: (() => void) | null
  postMessage(data: string): void
}

function createRpcPair() {
  const target: Endpoint = {
    onmessage: null,
    postMessage(data) {
      queueMicrotask(() => {
        const handler = globalThis.onmessage as ((event: MessageEvent<string>) => void | Promise<void>) | null
        handler?.({ data } as MessageEvent<string>)
      })
    },
  }

  const prevOnMessage = globalThis.onmessage
  const prevPostMessage = globalThis.postMessage
  globalThis.onmessage = null
  globalThis.postMessage = ((data: string) => {
    queueMicrotask(() => {
      target.onmessage?.({ data })
    })
  }) as typeof globalThis.postMessage

  return {
    target,
    restore() {
      globalThis.onmessage = prevOnMessage
      globalThis.postMessage = prevPostMessage
    },
  }
}

function createStdioRpcPair(definition: Parameters<typeof Rpc.listen>[0]) {
  const stdin = new EventEmitter() as EventEmitter & { setEncoding: (encoding: BufferEncoding) => typeof stdin }
  stdin.setEncoding = () => stdin
  const target: Endpoint = {
    onmessage: null,
    postMessage(data) {
      queueMicrotask(() => stdin.emit("data", data + "\n"))
    },
  }
  const stdout = {
    write(data: string) {
      queueMicrotask(() => target.onmessage?.({ data }))
      return true
    },
    on() {
      return stdout
    },
  }
  const done = Rpc.listenStdio(definition, {
    stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
    stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
  })
  return {
    target,
    async restore() {
      stdin.emit("close")
      await done
    },
  }
}

async function flushMicrotasks() {
  for (let index = 0; index < 10; index++) await Promise.resolve()
}

afterEach(() => {
  globalThis.onmessage = null
  // The Rpc namespace's `emitMessage` channel is a singleton with a
  // double-init guard (production code calls listen() OR listenStdio()
  // exactly once). Tests legitimately swap between them, so reset
  // between cases.
  Rpc._resetEmitMessageForTest()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("Rpc", () => {
  describe.each(["worker", "stdio"] as const)("%s cancellation", (transport) => {
    function connect(definition: Parameters<typeof Rpc.listen>[0]) {
      if (transport === "stdio") return createStdioRpcPair(definition)
      const pair = createRpcPair()
      Rpc.listen(definition)
      return pair
    }

    test.each(["missing", "toString", "constructor", "__proto__", "inherited"])(
      "rejects unregistered method %s without waiting for the deadline",
      async (method) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
        const inherited = vi.fn(() => "unexpected")
        const definition = Object.assign(Object.create({ inherited }), { run: () => "ok" })
        const pair = connect(definition)
        const client = Rpc.client<{ [method: string]: (input: undefined) => string }>(pair.target)
        const settled = vi.fn()
        const pending = client.call(method, undefined).then(settled, settled)
        try {
          await flushMicrotasks()
          expect(settled).toHaveBeenCalledWith(expect.objectContaining({ message: `Unknown RPC method: ${method}` }))
          expect(inherited).not.toHaveBeenCalled()
          expect(vi.getTimerCount()).toBe(0)
          await expect(client.call("run", undefined)).resolves.toBe("ok")
        } finally {
          pair.target.onWireDeath?.()
          await pending
          await pair.restore()
        }
      },
    )

    test("allows explicitly registered methods with Object.prototype names", async () => {
      const pair = connect({ toString: () => "registered" })
      try {
        const client = Rpc.client<{ toString(input: undefined): string }>(pair.target)
        await expect(client.call("toString", undefined)).resolves.toBe("registered")
      } finally {
        await pair.restore()
      }
    })

    test("rejects pre-aborted calls without dispatching", async () => {
      const run = vi.fn(() => "ok")
      const pair = connect({ run })
      try {
        const client = Rpc.client<{ run(input: undefined): string }>(pair.target)
        const controller = new AbortController()
        controller.abort()

        await expect(client.call("run", undefined, { signal: controller.signal })).rejects.toMatchObject({
          name: "AbortError",
        })
        expect(run).not.toHaveBeenCalled()
      } finally {
        await pair.restore()
      }
    })

    test("rejects promptly, cancels the server signal, and removes the deadline", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const gate = Promise.withResolvers<string>()
      let serverSignal: AbortSignal | undefined
      const pair = connect({
        run(_input: undefined, context?: { signal: AbortSignal }) {
          serverSignal = context?.signal
          return gate.promise
        },
      })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      const controller = new AbortController()
      const settled = vi.fn()
      const pending = client.call("run", undefined, { signal: controller.signal }).then(settled, settled)
      try {
        await flushMicrotasks()
        controller.abort()
        await flushMicrotasks()

        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ name: "AbortError" }))
        expect(serverSignal?.aborted).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        gate.resolve("late success")
        await pending
        await pair.restore()
      }
    })

    test("cancels server work when the RPC deadline expires", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const gate = Promise.withResolvers<string>()
      let serverSignal: AbortSignal | undefined
      const pair = connect({
        run(_input: undefined, context?: { signal: AbortSignal }) {
          serverSignal = context?.signal
          return gate.promise
        },
      })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      const pending = client.call("run", undefined).catch((error: unknown) => error)
      try {
        await vi.advanceTimersByTimeAsync(60_000)

        expect(await pending).toEqual(expect.objectContaining({ message: expect.stringContaining("timed out") }))
        expect(serverSignal?.aborted).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        gate.resolve("late success")
        await flushMicrotasks()
        await pair.restore()
      }
    })

    test("honors a per-call timeoutMs shorter than the default", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const pair = connect({ run: () => new Promise<string>(() => {}) })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      const settled = vi.fn()
      const pending = client.call("run", undefined, { timeoutMs: 1_500 }).then(settled, settled)
      try {
        await vi.advanceTimersByTimeAsync(1_499)
        expect(settled).not.toHaveBeenCalled()

        await vi.advanceTimersByTimeAsync(1)
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("1500ms") }))
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        await pending
        await pair.restore()
      }
    })

    test("honors a per-call timeoutMs longer than the default", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const pair = connect({ run: () => new Promise<string>(() => {}) })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      const settled = vi.fn()
      const pending = client.call("run", undefined, { timeoutMs: 180_000 }).then(settled, settled)
      try {
        await vi.advanceTimersByTimeAsync(60_000)
        expect(settled).not.toHaveBeenCalled()

        await vi.advanceTimersByTimeAsync(120_000)
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("180000ms") }))
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        await pending
        await pair.restore()
      }
    })

    test("does not overflow the platform timer for a very long per-call timeout", async () => {
      const pair = connect({
        run: () => new Promise<string>((resolve) => setTimeout(() => resolve("ok"), 20)),
      })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      try {
        await expect(client.call("run", undefined, { timeoutMs: 2_147_483_648 })).resolves.toBe("ok")
      } finally {
        await pair.restore()
      }
    })

    test("expires a very long per-call timeout after the full requested delay", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const pair = connect({ run: () => new Promise<string>(() => {}) })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      const settled = vi.fn()
      const pending = client.call("run", undefined, { timeoutMs: 2_147_483_648 }).then(settled, settled)
      try {
        await vi.advanceTimersByTimeAsync(2_147_483_647)
        expect(settled).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining({ message: expect.stringContaining("2147483648ms") }),
        )
      } finally {
        await pending
        await pair.restore()
      }
    })

    test("falls back to the default timeout when timeoutMs is not a positive finite number", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const pair = connect({ run: () => new Promise<string>(() => {}) })
      const client = Rpc.client<{ run(input: undefined): Promise<string> }>(pair.target)
      const settled = vi.fn()
      const pending = client.call("run", undefined, { timeoutMs: 0 }).then(settled, settled)
      try {
        await vi.advanceTimersByTimeAsync(59_999)
        expect(settled).not.toHaveBeenCalled()

        await vi.advanceTimersByTimeAsync(1)
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("60000ms") }))
      } finally {
        await pending
        await pair.restore()
      }
    })

    test("removes cancellation listeners after success", async () => {
      const pair = connect({ run: () => "ok" })
      try {
        const client = Rpc.client<{ run(input: undefined): string }>(pair.target)
        const controller = new AbortController()
        const removeListener = vi.spyOn(controller.signal, "removeEventListener")

        await expect(client.call("run", undefined, { signal: controller.signal })).resolves.toBe("ok")

        expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function))
      } finally {
        await pair.restore()
      }
    })

    test("removes cancellation listeners after a server error", async () => {
      const pair = connect({
        run() {
          throw new Error("server failure")
        },
      })
      try {
        const client = Rpc.client<{ run(input: undefined): string }>(pair.target)
        const controller = new AbortController()
        const removeListener = vi.spyOn(controller.signal, "removeEventListener")

        await expect(client.call("run", undefined, { signal: controller.signal })).rejects.toThrow("server failure")

        expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function))
      } finally {
        await pair.restore()
      }
    })

    test("does not cancel a completed or subsequent call", async () => {
      const serverSignals: AbortSignal[] = []
      const pair = connect({
        run(_input: undefined, context: { signal: AbortSignal }) {
          serverSignals.push(context.signal)
          return "ok"
        },
      })
      try {
        const client = Rpc.client<{ run(input: undefined): string }>(pair.target)
        const controller = new AbortController()

        await client.call("run", undefined, { signal: controller.signal })
        controller.abort()
        await expect(client.call("run", undefined)).resolves.toBe("ok")

        expect(serverSignals.map((signal) => signal.aborted)).toEqual([false, false])
      } finally {
        await pair.restore()
      }
    })
  })

  test("cleans up cancellation when the wire dies", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const target: Endpoint = { onmessage: null, postMessage: vi.fn() }
    const client = Rpc.client<{ run(input: undefined): string }>(target)
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, "removeEventListener")
    const pending = client.call("run", undefined, { signal: controller.signal })

    target.onWireDeath?.()

    await expect(pending).rejects.toThrow("RPC wire closed")
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })

  test("a synchronous send failure rejects other pending calls and closes the client", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const failure = new Error("transport failed")
    const postMessage = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw failure
      })
    const target: Endpoint = { onmessage: null, postMessage }
    const client = Rpc.client<{ run(input: undefined): string }>(target)
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, "removeEventListener")
    const firstSettled = vi.fn()
    const first = client.call("run", undefined, { signal: controller.signal }).then(firstSettled, firstSettled)
    try {
      await expect(client.call("run", undefined)).rejects.toBe(failure)
      await flushMicrotasks()
      expect(firstSettled).toHaveBeenCalledWith(expect.objectContaining({ message: "RPC wire closed" }))
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function))
      expect(vi.getTimerCount()).toBe(0)
      await expect(client.call("run", undefined)).rejects.toThrow("RPC wire closed")
      expect(postMessage).toHaveBeenCalledTimes(2)
    } finally {
      target.onWireDeath?.()
      await first
    }
  })

  test("request serialization failure leaves other calls and the transport usable", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const postMessage = vi.fn()
    const target: Endpoint = { onmessage: null, postMessage }
    const client = Rpc.client<{ run(input: unknown): string }>(target)
    const pending = client.call("run", undefined)
    try {
      const circular: Record<string, unknown> = {}
      circular.self = circular
      await expect(client.call("run", circular)).rejects.toBeInstanceOf(TypeError)
      expect(postMessage).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)
      await target.onmessage?.({ data: JSON.stringify({ type: "rpc.result", id: 0, result: "ok" }) })
      await expect(pending).resolves.toBe("ok")
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      target.onWireDeath?.()
      await pending.catch(() => {})
    }
  })

  test("does not send a request cancelled during serialization", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const postMessage = vi.fn()
    const target: Endpoint = { onmessage: null, postMessage }
    const client = Rpc.client<{ run(input: { toJSON(): string }): string }>(target)
    const controller = new AbortController()

    await expect(
      client.call(
        "run",
        {
          toJSON() {
            controller.abort()
            return "cancelled"
          },
        },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(postMessage).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  test("decodeWireMessage accepts only decoded object messages", () => {
    expect(Rpc.decodeWireMessage({ type: "rpc.request", id: 1 })).toEqual({ type: "rpc.request", id: 1 })
    expect(Rpc.decodeWireMessage(null)).toBeUndefined()
    expect(Rpc.decodeWireMessage([])).toBeUndefined()
    expect(Rpc.decodeWireMessage("not an object")).toBeUndefined()
  })

  test("parseWireMessage parses JSON object messages before decoding", () => {
    expect(Rpc.parseWireMessage(`  ${JSON.stringify({ type: "rpc.request", id: 1 })}\n`)).toEqual({
      type: "rpc.request",
      id: 1,
    })
    expect(Rpc.parseWireMessage("{not json")).toBeUndefined()
    expect(Rpc.parseWireMessage("")).toBeUndefined()
    expect(Rpc.parseWireMessage("[]")).toBeUndefined()
  })

  test("returns successful handler results", async () => {
    const pair = createRpcPair()
    try {
      Rpc.listen({
        async plusOne(value: number) {
          return value + 1
        },
      })
      const client = Rpc.client<{ plusOne(input: number): Promise<number> }>(pair.target)

      await expect(client.call("plusOne", 1)).resolves.toBe(2)
    } finally {
      pair.restore()
    }
  })

  test("rejects immediately when the worker handler throws", async () => {
    const pair = createRpcPair()
    try {
      Rpc.listen({
        explode() {
          throw new Error("worker exploded")
        },
      })
      const client = Rpc.client<{ explode(input: undefined): Promise<void> }>(pair.target)

      await expect(client.call("explode", undefined)).rejects.toThrow("worker exploded")
    } finally {
      pair.restore()
    }
  })

  test("rejects new calls immediately after the transport has closed", async () => {
    const postMessage = vi.fn()
    const target: Endpoint = {
      onmessage: null,
      postMessage,
    }
    const client = Rpc.client<{ health(input: undefined): Promise<void> }>(target)

    target.onWireDeath?.()

    await expect(client.call("health", undefined)).rejects.toThrow("RPC wire closed")
    expect(postMessage).not.toHaveBeenCalled()
  })

  test("serializes unprintable worker handler failures", async () => {
    const pair = createRpcPair()
    try {
      const responses: string[] = []
      pair.target.onmessage = (event) => {
        responses.push(event.data)
      }
      Rpc.listen({
        explode() {
          throw {
            toString() {
              throw new Error("cannot print")
            },
          }
        },
      })

      const handler = globalThis.onmessage as ((event: MessageEvent<string>) => void | Promise<void>) | null
      expect(handler).toBeFunction()
      await expect(
        Promise.resolve(
          handler?.({
            data: JSON.stringify({ type: "rpc.request", method: "explode", id: 11 }),
          } as MessageEvent<string>),
        ),
      ).resolves.toBeUndefined()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(responses.map((line) => JSON.parse(line))).toContainEqual({
        type: "rpc.error",
        id: 11,
        error: { message: "Unknown error" },
      })
    } finally {
      pair.restore()
    }
  })

  test("drops malformed and non-object worker messages without crashing", async () => {
    const pair = createRpcPair()
    try {
      Rpc.listen({
        plusOne(value: number) {
          return value + 1
        },
      })

      const handler = globalThis.onmessage as ((event: MessageEvent<string>) => void | Promise<void>) | null
      expect(handler).toBeFunction()
      await expect(Promise.resolve(handler?.({ data: "not json" } as MessageEvent<string>))).resolves.toBeUndefined()
      await expect(Promise.resolve(handler?.({ data: "null" } as MessageEvent<string>))).resolves.toBeUndefined()
      await expect(Promise.resolve(handler?.({ data: "[]" } as MessageEvent<string>))).resolves.toBeUndefined()
    } finally {
      pair.restore()
    }
  })

  test("queued stdio writes preserve order across backpressure", () => {
    const stream = Object.assign(new EventEmitter(), {
      write: vi.fn((_data: string) => false),
    })
    const writer = Rpc.createRpcQueuedWriter(stream, { onError: vi.fn() })

    writer.write("first")
    writer.write("second")
    writer.write("third")
    expect(stream.write).toHaveBeenCalledTimes(1)
    expect(stream.write).toHaveBeenLastCalledWith("first")

    stream.write.mockReturnValue(true)
    stream.emit("drain")
    expect(stream.write.mock.calls.map(([data]) => data)).toEqual(["first", "second", "third"])
    writer.dispose()
  })

  test("does not duplicate a frame when backpressure persists across drains", () => {
    const stream = Object.assign(new EventEmitter(), {
      write: vi.fn((_data: string) => false),
    })
    const writer = Rpc.createRpcQueuedWriter(stream, { onError: vi.fn() })

    writer.write("first")
    writer.write("second")
    stream.emit("drain")
    expect(stream.write.mock.calls.map(([data]) => data)).toEqual(["first", "second"])

    stream.write.mockReturnValue(true)
    stream.emit("drain")
    expect(stream.write.mock.calls.map(([data]) => data)).toEqual(["first", "second"])
    writer.dispose()
  })

  test("routes a synchronous write failure during drain through the error callback", () => {
    const failure = new Error("broken stream")
    const stream = Object.assign(new EventEmitter(), {
      write: vi.fn((_data: string) => false),
    })
    const onError = vi.fn()
    const writer = Rpc.createRpcQueuedWriter(stream, { onError })

    writer.write("first")
    writer.write("second")
    stream.write.mockImplementation(() => {
      throw failure
    })
    expect(() => stream.emit("drain")).not.toThrow()
    expect(onError).toHaveBeenCalledWith(failure)
  })

  test("queued stdio writes are byte-bounded and reject later writes after overflow", () => {
    const stream = Object.assign(new EventEmitter(), {
      write: vi.fn((_data: string) => false),
    })
    const onError = vi.fn()
    const writer = Rpc.createRpcQueuedWriter(stream, { onError, maxBufferedBytes: 10 })

    writer.write("first")
    writer.write("12345")
    expect(onError).not.toHaveBeenCalled()
    writer.write("6")
    expect(onError).toHaveBeenCalledWith(new Error("RPC output queue exceeded 10 bytes"))

    writer.write("ignored")
    stream.emit("drain")
    expect(stream.write).toHaveBeenCalledTimes(1)
  })

  test("rejects an oversized first write before passing it to the stream", () => {
    const stream = Object.assign(new EventEmitter(), { write: vi.fn(() => false) })
    const onError = vi.fn()
    const writer = Rpc.createRpcQueuedWriter(stream, { onError, maxBufferedBytes: 3 })

    try {
      writer.write("éé")
      expect(onError).toHaveBeenCalledWith(new Error("RPC output queue exceeded 3 bytes"))
      expect(stream.write).not.toHaveBeenCalled()
    } finally {
      writer.dispose()
    }
  })

  test("an asynchronous stdout error aborts active RPCs and reports the same fatal error once", async () => {
    const stdin = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
    const stdout = Object.assign(new EventEmitter(), { write: vi.fn(() => true) })
    const onFatal = vi.fn()
    let requestSignal: AbortSignal | undefined
    const done = Rpc.listenStdio(
      {
        respond: (_input, { signal }) => {
          requestSignal = signal
          return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
        },
      },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
        onFatal,
      },
    )

    try {
      stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "respond", id: 12 }) + "\n")
      expect(requestSignal?.aborted).toBe(false)
      const failure = new Error("broken stdout")
      stdout.emit("error", failure)
      stdout.emit("error", new Error("stdout already closed"))
      expect(requestSignal?.reason).toBe(failure)
      expect(onFatal.mock.calls).toEqual([[failure]])
      await flushMicrotasks()
      expect(stdout.write).not.toHaveBeenCalled()
    } finally {
      stdin.emit("close")
      await done
    }
  })

  test("stdio EOF waits for an accepted response before disposing the writer", async () => {
    const stdin = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
    const stdout = Object.assign(new EventEmitter(), {
      write: vi.fn((_data: string) => false),
    })
    let closed = false
    const done = Rpc.listenStdio(
      { respond: () => "ok" },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
      },
    ).then(() => {
      closed = true
    })

    stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "respond", id: 11 }) + "\n")
    await new Promise((resolve) => setTimeout(resolve, 0))
    stdin.emit("end")
    stdin.emit("close")
    await flushMicrotasks()
    expect(closed).toBe(false)
    expect(stdout.write).toHaveBeenCalledTimes(1)

    stdout.write.mockReturnValue(true)
    stdout.emit("drain")
    await done
    expect(closed).toBe(true)
    expect(stdout.write).toHaveBeenCalledTimes(1)
  })

  test("stdio EOF bounds shutdown while an unterminated final request is pending", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const stdin = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
    const stdout = Object.assign(new EventEmitter(), { write: vi.fn(() => true) })
    const response = Promise.withResolvers<string>()
    let requestSignal: AbortSignal | undefined
    let closed = false
    const done = Rpc.listenStdio(
      {
        respond: (_input, { signal }) => {
          requestSignal = signal
          return response.promise
        },
      },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
      },
    ).then(() => {
      closed = true
    })

    try {
      stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "respond", id: 13 }))
      stdin.emit("end")
      stdin.emit("close")
      expect(requestSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(Rpc.RPC_STDIO_DRAIN_TIMEOUT_MS)
      expect(requestSignal?.aborted).toBe(true)
      expect(closed).toBe(true)
    } finally {
      response.resolve("late response")
      await done
      vi.useRealTimers()
    }
    expect(stdout.write).not.toHaveBeenCalled()
  })

  test("supports newline-framed stdio requests and event emission", async () => {
    const stdin = new EventEmitter() as EventEmitter & { setEncoding: (encoding: BufferEncoding) => typeof stdin }
    stdin.setEncoding = () => stdin
    const writes: string[] = []
    const stdout = {
      write(line: string) {
        writes.push(line)
        return true
      },
      on() {
        return stdout
      },
    }

    const done = Rpc.listenStdio(
      {
        async plusOne(value: number) {
          Rpc.emit("seen", value)
          return value + 1
        },
      },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
      },
    )

    stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "plusOne", input: 1, id: 7 }) + "\n")
    await new Promise((resolve) => setTimeout(resolve, 0))
    stdin.emit("close")
    await done

    const parsed = writes.map((line) => JSON.parse(line))
    expect(parsed).toContainEqual({ type: "rpc.event", event: "seen", data: 1 })
    expect(parsed).toContainEqual({ type: "rpc.result", result: 2, id: 7 })
  })

  test("stdio event serialization does not fail the active request", async () => {
    const stdin = new EventEmitter() as EventEmitter & { setEncoding: (encoding: BufferEncoding) => typeof stdin }
    stdin.setEncoding = () => stdin
    const writes: string[] = []
    const stdout = {
      write(line: string) {
        writes.push(line)
        return true
      },
      on() {
        return stdout
      },
    }

    const done = Rpc.listenStdio(
      {
        async emitNonJson() {
          const data: Record<string, unknown> = { count: 1n }
          data.self = data
          Rpc.emit("non-json", data)
          return "ok"
        },
      },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
      },
    )

    stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "emitNonJson", id: 8 }) + "\n")
    await new Promise((resolve) => setTimeout(resolve, 0))
    stdin.emit("close")
    await done

    const parsed = writes.map((line) => JSON.parse(line))
    expect(parsed).toContainEqual({
      type: "rpc.event",
      event: "non-json",
      data: { count: "1", self: "[Circular]" },
    })
    expect(parsed).toContainEqual({ type: "rpc.result", result: "ok", id: 8 })
  })

  test("emit delivers shared non-cyclic references in full", async () => {
    const stdin = new EventEmitter() as EventEmitter & { setEncoding: (encoding: BufferEncoding) => typeof stdin }
    stdin.setEncoding = () => stdin
    const writes: string[] = []
    const stdout = {
      write(line: string) {
        writes.push(line)
        return true
      },
      on() {
        return stdout
      },
    }

    const shared = { patterns: ["/tmp/outside/*"] }
    const done = Rpc.listenStdio(
      {
        async emitShared() {
          Rpc.emit("shared", { first: shared, second: shared })
          return "ok"
        },
      },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
      },
    )

    stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "emitShared", id: 9 }) + "\n")
    await new Promise((resolve) => setTimeout(resolve, 0))
    stdin.emit("close")
    await done

    // The old WeakSet replacer collapsed `second` to "[Circular]"; the
    // two-tier stringify keeps both copies intact.
    const parsed = writes.map((line) => JSON.parse(line))
    expect(parsed).toContainEqual({
      type: "rpc.event",
      event: "shared",
      data: {
        first: { patterns: ["/tmp/outside/*"] },
        second: { patterns: ["/tmp/outside/*"] },
      },
    })
    expect(parsed).toContainEqual({ type: "rpc.result", result: "ok", id: 9 })
  })

  test("emit still emits when the payload contains a true cycle", async () => {
    const stdin = new EventEmitter() as EventEmitter & { setEncoding: (encoding: BufferEncoding) => typeof stdin }
    stdin.setEncoding = () => stdin
    const writes: string[] = []
    const stdout = {
      write(line: string) {
        writes.push(line)
        return true
      },
      on() {
        return stdout
      },
    }

    const done = Rpc.listenStdio(
      {
        async emitCyclic() {
          const data: Record<string, unknown> = { count: 7 }
          data.self = data
          Rpc.emit("cyclic", data)
          return "ok"
        },
      },
      {
        stdin: stdin as unknown as Pick<NodeJS.ReadStream, "on" | "setEncoding">,
        stdout: stdout as unknown as Pick<NodeJS.WriteStream, "write" | "on">,
      },
    )

    stdin.emit("data", JSON.stringify({ type: "rpc.request", method: "emitCyclic", id: 10 }) + "\n")
    await new Promise((resolve) => setTimeout(resolve, 0))
    stdin.emit("close")
    await done

    const parsed = writes.map((line) => JSON.parse(line))
    expect(parsed).toContainEqual({
      type: "rpc.event",
      event: "cyclic",
      data: { count: 7, self: "[Circular]" },
    })
    expect(parsed).toContainEqual({ type: "rpc.result", result: "ok", id: 10 })
  })
})
