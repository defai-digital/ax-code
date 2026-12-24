import { toErrorMessage } from "./error-message"
import { stringifyTolerant } from "./json-tolerant"
import { parseJsonPayload } from "./json-value"

export namespace Rpc {
  export type Context = { signal: AbortSignal }

  type SerializedError = {
    name?: string
    message: string
    stack?: string
  }

  type Definition = {
    [method: string]: (input: any, context: Context) => any
  }

  type MessageTarget = {
    postMessage: (data: string) => void | null
    onmessage: ((ev: MessageEvent<any>) => any) | null
    /**
     * Optional fast-fail hook. The wire (e.g. process-stdio transport
     * in `cli/tui/thread.ts createProcessWire`) calls this when it
     * detects it can no longer deliver messages — broken stdin pipe,
     * child exit, stdout error, etc. The RPC client registers a
     * handler here that immediately rejects every pending call,
     * instead of letting each one wait the full 60s `RPC_TIMEOUT_MS`.
     * Without this, a backend crash makes the TUI appear frozen for
     * up to a minute while in-flight calls drain one by one.
     */
    onWireDeath?: (() => void) | null
    /**
     * Indicates the physical transport closed before the RPC client attached
     * its `onWireDeath` handler. This preserves the startup failure signal so
     * the first client call fails immediately instead of timing out.
     */
    wireClosed?: boolean
  }

  export type WireMessage = Record<string, any> & {
    type?: unknown
  }

  let emitMessage: ((data: string) => void) | undefined

  export function decodeWireMessage(value: unknown): WireMessage | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
    return value as WireMessage
  }

  /**
   * `data` is the serialized frame, or the frame a transport already decoded
   * while validating it (the TUI process wire). A decoded frame is used as is,
   * so a large one is not parsed twice on the receiving thread.
   */
  export function parseWireMessage(data: string | WireMessage): WireMessage | undefined {
    const parsed = typeof data === "string" ? parseJsonPayload(data) : data
    if (parsed === undefined) return undefined
    return decodeWireMessage(parsed)
  }

  // Defensive double-init guard. The current architecture calls exactly
  // one of `listen()` or `listenStdio()` per process (the TUI backend
  // picks worker vs stdio at startup and they're mutually exclusive
  // branches), so `emitMessage` is naturally a singleton. If a future
  // change ever called both — e.g. a debug mode that mirrors RPC to
  // both stdout and a worker — the second call would silently hijack
  // the first transport's outbound channel and the first transport's
  // results would land in the wrong place. Throw loudly here so the
  // mistake is caught at startup rather than as a phantom delivery
  // failure later.
  function bindEmitMessage(next: (data: string) => void, source: "listen" | "listenStdio") {
    if (emitMessage) {
      throw new Error(
        `Rpc.${source} called but an emit channel is already bound — listen() and listenStdio() are mutually exclusive in the same process`,
      )
    }
    emitMessage = next
  }

  /**
   * Test-only reset for the bound emit channel. Tests legitimately
   * exercise `listen()` and `listenStdio()` in sequence within the same
   * process; production code calls exactly one and never resets. Do not
   * call this from non-test code — the guard above exists to catch
   * exactly that mistake.
   */
  export function _resetEmitMessageForTest(): void {
    emitMessage = undefined
  }

  function serializeError(error: unknown): SerializedError {
    if (error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
      }
    }
    return {
      message: toErrorMessage(error),
    }
  }

  /**
   * Two-tier event serialization via `stringifyTolerant`: plain
   * JSON.stringify on the fast path, and only when that throws a
   * replacer that converts BigInt to strings and replaces true cycles.
   * This runs on every `emit` (including whole `message.part.updated`
   * parts), so the replacer-free fast path matters. The previous
   * WeakSet-based replacer ran unconditionally, disabled V8's fast
   * JSON.stringify path, and silently replaced ANY object reached twice
   * — including shared non-cyclic references — with "[Circular]".
   */
  function stringifyEventMessage(message: unknown): string {
    try {
      return stringifyTolerant(message)
    } catch (error) {
      return JSON.stringify({
        type: "rpc.event",
        event: "rpc.serialization_error",
        data: { error: toErrorMessage(error) },
      })
    }
  }

  function hydrateError(error: SerializedError | undefined) {
    const result = new Error(error?.message ?? "RPC request failed")
    if (error?.name) result.name = error.name
    if (error?.stack) result.stack = error.stack
    return result
  }

  function requestHandler(rpc: Definition, method: unknown) {
    // Only explicitly registered methods belong to the RPC interface. Looking
    // through the prototype chain can invoke Object.prototype functions.
    const handler = typeof method === "string" && Object.hasOwn(rpc, method) ? rpc[method] : undefined
    if (typeof handler !== "function") {
      throw new Error(`Unknown RPC method: ${typeof method === "string" ? method : "<invalid>"}`)
    }
    return handler
  }

  export function listen(rpc: Definition) {
    const active = new Map<number, AbortController>()
    bindEmitMessage((data) => postMessage(data), "listen")
    onmessage = async (evt) => {
      // Malformed messages must not crash the worker: onmessage is a raw
      // assignment (not addEventListener), so any throw here kills it and
      // strands every in-flight RPC promise. Parse defensively and drop.
      const parsed = parseWireMessage(evt.data)
      if (!parsed) return
      if (parsed.type === "rpc.cancel") {
        const controller = active.get(parsed.id)
        active.delete(parsed.id)
        controller?.abort()
        return
      }
      if (parsed.type === "rpc.request") {
        const controller = new AbortController()
        active.set(parsed.id, controller)
        // Route responses through `emitMessage` so the same indirection
        // applies to both rpc.result/rpc.error and rpc.event frames.
        // Calling postMessage directly here was the same as
        // emitMessage today (it's set on the line above) but diverged
        // from `emit()` and `listenStdio`'s `safeWrite`-based path,
        // which made future wrapping (logging, buffering) fragile.
        try {
          const handler = requestHandler(rpc, parsed.method)
          const result = await handler(parsed.input, { signal: controller.signal })
          if (!controller.signal.aborted) emitMessage?.(JSON.stringify({ type: "rpc.result", result, id: parsed.id }))
        } catch (error) {
          if (!controller.signal.aborted)
            emitMessage?.(JSON.stringify({ type: "rpc.error", error: serializeError(error), id: parsed.id }))
        } finally {
          if (active.get(parsed.id) === controller) active.delete(parsed.id)
        }
      }
    }
  }

  export function emit(event: string, data: unknown) {
    emitMessage?.(stringifyEventMessage({ type: "rpc.event", event, data }))
  }

  export const RPC_MAX_QUEUED_WRITE_BYTES = 64 * 1024 * 1024
  export const RPC_STDIO_DRAIN_TIMEOUT_MS = 5_000

  type QueuedWriteStream = {
    write(data: string): boolean
    on(event: "drain", listener: () => void): unknown
    off?(event: "drain", listener: () => void): unknown
  }

  export function createRpcQueuedWriter(
    stream: QueuedWriteStream,
    input: {
      onError: (error: Error) => void
      maxBufferedBytes?: number
    },
  ): { write(data: string): void; drain(): Promise<void>; dispose(): void } {
    const maxBufferedBytes = input.maxBufferedBytes ?? RPC_MAX_QUEUED_WRITE_BYTES
    let queue: Array<{ data: string; bytes: number }> = []
    let queuedBytes = 0
    let streamBytes = 0
    let waiting = false
    let disposed = false
    let drainWaiters: Array<() => void> = []

    const settleDrains = () => {
      for (const resolve of drainWaiters) resolve()
      drainWaiters = []
    }
    const dispose = () => {
      if (disposed) return
      disposed = true
      queue = []
      queuedBytes = 0
      streamBytes = 0
      stream.off?.("drain", flush)
      settleDrains()
    }
    const fail = (error: Error) => {
      dispose()
      input.onError(error)
    }
    const writeDirect = (data: string, bytes: number) => {
      if (stream.write(data) === false) {
        streamBytes = bytes
        waiting = true
      }
    }
    const flush = () => {
      if (disposed || !waiting) return
      waiting = false
      streamBytes = 0
      try {
        while (queue.length > 0 && !disposed) {
          const next = queue.shift()!
          queuedBytes -= next.bytes
          writeDirect(next.data, next.bytes)
          if (waiting) return
        }
        if (queue.length === 0) settleDrains()
      } catch (error) {
        fail(error instanceof Error ? error : new Error(toErrorMessage(error)))
      }
    }
    stream.on("drain", flush)

    return {
      write(data) {
        if (disposed) return
        const bytes = Buffer.byteLength(data, "utf8")
        if (streamBytes + queuedBytes + bytes > maxBufferedBytes) {
          fail(new Error(`RPC output queue exceeded ${maxBufferedBytes} bytes`))
          return
        }
        if (waiting || queue.length > 0) {
          queue.push({ data, bytes })
          queuedBytes += bytes
          return
        }
        try {
          writeDirect(data, bytes)
        } catch (error) {
          fail(error instanceof Error ? error : new Error(toErrorMessage(error)))
        }
      },
      drain() {
        if (disposed) return Promise.resolve()
        if (!waiting && queue.length === 0) {
          dispose()
          return Promise.resolve()
        }
        return new Promise<void>((resolve) => {
          drainWaiters.push(resolve)
        })
      },
      dispose,
    }
  }

  export async function listenStdio(
    rpc: Definition,
    io: {
      stdin?: Pick<NodeJS.ReadStream, "on" | "setEncoding">
      stdout?: Pick<NodeJS.WriteStream, "write" | "on">
      onFatal?: (error: Error) => void
    } = {},
  ) {
    const stdin = io.stdin ?? process.stdin
    const stdout = io.stdout ?? process.stdout
    const active = new Map<number, AbortController>()
    let stdoutBroken = false
    const failOutput = (error: Error) => {
      if (stdoutBroken) return
      stdoutBroken = true
      writer.dispose()
      for (const controller of active.values()) controller.abort(error)
      active.clear()
      // eslint-disable-next-line no-console
      console.error("rpc listenStdio output failed", toErrorMessage(error))
      io.onFatal?.(error)
    }
    const writer = createRpcQueuedWriter(stdout, { onError: failOutput })
    // Without an "error" handler, an EPIPE on stdout (parent closed our
    // stdin pipe during shutdown) crashes the backend without cleanup.
    stdout.on?.("error", (error: unknown) => {
      failOutput(error instanceof Error ? error : new Error(toErrorMessage(error)))
    })
    const safeWrite = (data: string) => {
      if (!stdoutBroken) writer.write(data)
    }
    bindEmitMessage((data) => {
      safeWrite(data + "\n")
    }, "listenStdio")

    stdin.setEncoding("utf8")
    let buffer = ""
    const handleLine = async (line: string) => {
      if (stdoutBroken || !line.trim()) return
      const parsed = parseWireMessage(line)
      if (!parsed) return
      if (parsed.type === "rpc.cancel") {
        const controller = active.get(parsed.id)
        active.delete(parsed.id)
        controller?.abort()
        return
      }
      if (parsed.type !== "rpc.request") return
      const controller = new AbortController()
      active.set(parsed.id, controller)
      try {
        const handler = requestHandler(rpc, parsed.method)
        const result = await handler(parsed.input, { signal: controller.signal })
        if (!controller.signal.aborted) safeWrite(JSON.stringify({ type: "rpc.result", result, id: parsed.id }) + "\n")
      } catch (error) {
        if (!controller.signal.aborted)
          safeWrite(JSON.stringify({ type: "rpc.error", error: serializeError(error), id: parsed.id }) + "\n")
      } finally {
        if (active.get(parsed.id) === controller) active.delete(parsed.id)
      }
    }

    // Wrap `void handleLine(...)` paths so a thrown handler doesn't
    // become a silently-lost rejection. Any unexpected throw here is
    // surfaced via console; the protocol-level errors are already
    // converted to `rpc.error` frames inside handleLine itself.
    const dispatch = (line: string) =>
      handleLine(line).catch((error) => {
        // eslint-disable-next-line no-console
        console.error("rpc listenStdio handler threw", toErrorMessage(error))
      })

    await new Promise<void>((resolve) => {
      let settled = false
      let finalizing = false
      const finish = () => {
        if (settled) return
        settled = true
        for (const controller of active.values()) controller.abort()
        active.clear()
        writer.dispose()
        resolve()
      }
      const finalizeAfterOutputDrain = (lastLine: string) => {
        if (finalizing) return
        finalizing = true
        // An unterminated frame can start an asynchronous handler at EOF.
        // Bound its completion and the remaining output with one deadline.
        const timeout = setTimeout(finish, RPC_STDIO_DRAIN_TIMEOUT_MS)
        timeout.unref?.()
        void dispatch(lastLine)
          .then(() => writer.drain())
          .catch(() => undefined)
          .finally(() => {
            clearTimeout(timeout)
            finish()
          })
      }
      stdin.on("data", (chunk) => {
        buffer += String(chunk)
        while (true) {
          const index = buffer.indexOf("\n")
          if (index < 0) break
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          void dispatch(line)
        }
      })
      stdin.on("end", () => {
        const line = buffer
        buffer = ""
        finalizeAfterOutputDrain(line)
      })
      stdin.on("close", () => {
        finalizeAfterOutputDrain("")
      })
    })
  }

  // Timeout for a single RPC call. If the worker crashes, drops the
  // response, or never gets the message (broken channel), the caller
  // would otherwise hang forever and leak its entry in `pending`.
  // 60s matches the TUI's typical request envelope and is generous
  // enough for any legitimate intra-process RPC. See BUG-77.
  const RPC_TIMEOUT_MS = 60_000
  const MAX_TIMER_DELAY_MS = 2_147_483_647

  type PendingEntry = {
    resolve: (value: any) => void
    reject: (reason: unknown) => void
    cleanup: () => void
  }

  export function client<T extends Definition>(target: MessageTarget) {
    const pending = new Map<number, PendingEntry>()
    const listeners = new Map<string, Set<(data: any) => void>>()
    // Wrap before Number.MAX_SAFE_INTEGER. Past that point `id++` loses
    // precision and can collide, dropping a response and stranding the
    // caller until the 60s timeout. Long-lived TUI sessions can route
    // a lot of RPC traffic through here; the bound is defensive.
    const ID_WRAP = Number.MAX_SAFE_INTEGER - 1
    let id = 0
    let wireClosed = false
    const wireClosedError = () => new Error("RPC wire closed")
    // Fast-fail every pending call when the wire signals it's dead.
    // Without this hook, a backend crash leaves callers waiting up to
    // RPC_TIMEOUT_MS each before they reject — which is what made the
    // TUI appear frozen for ~60s after a backend exit.
    const handleWireDeath = () => {
      if (wireClosed) return
      wireClosed = true
      const error = wireClosedError()
      for (const [pendingId, entry] of pending) {
        entry.cleanup()
        entry.reject(error)
        pending.delete(pendingId)
      }
    }
    target.onWireDeath = handleWireDeath
    // A process transport can exit while the TUI is still constructing its
    // client. Honor that already-observed failure after installing the handler.
    if (target.wireClosed) handleWireDeath()
    const cancelRequest = (requestId: number) => {
      try {
        target.postMessage(JSON.stringify({ type: "rpc.cancel", id: requestId }))
      } catch {
        // The cancelled caller is already settled; fail other pending calls
        // if the cancellation frame discovers a broken transport.
        handleWireDeath()
      }
    }
    target.onmessage = async (evt) => {
      // See Rpc.listen — drop malformed messages instead of crashing.
      const parsed = parseWireMessage(evt.data)
      if (!parsed) return
      if (parsed.type === "rpc.result" || parsed.type === "rpc.error") {
        const entry = pending.get(parsed.id)
        if (entry) {
          entry.cleanup()
          pending.delete(parsed.id)
          if (parsed.type === "rpc.error") {
            entry.reject(hydrateError(parsed.error))
          } else {
            entry.resolve(parsed.result)
          }
        }
      }
      if (parsed.type === "rpc.event") {
        const handlers = listeners.get(parsed.event)
        if (handlers) {
          for (const handler of handlers) {
            // A throwing handler would reject this async onmessage with no
            // listener attached — an unhandled rejection that can kill the
            // client process (the server side in `listen` already guards its
            // dispatch for the same reason). Isolate each handler so one bad
            // consumer cannot take down the wire.
            try {
              // Promise.resolve passes void returns through untouched and
              // adopts Promise returns so their rejections are handled too.
              void Promise.resolve(handler(parsed.data)).catch((error) => {
                // eslint-disable-next-line no-console
                console.error("rpc event handler rejection", { event: parsed.event, error: toErrorMessage(error) })
              })
            } catch (error) {
              // eslint-disable-next-line no-console
              console.error("rpc event handler failed", { event: parsed.event, error: toErrorMessage(error) })
            }
          }
        }
      }
    }
    return {
      call<Method extends keyof T>(
        method: Method,
        input: Parameters<T[Method]>[0],
        options?: { signal?: AbortSignal; timeoutMs?: number },
      ): Promise<ReturnType<T[Method]>> {
        const signal = options?.signal
        if (signal?.aborted) return Promise.reject(signal.reason)
        if (wireClosed) return Promise.reject(wireClosedError())
        // Per-call overrides let long model routes outlive the 60s control-plane deadline.
        const requestedTimeoutMs = options?.timeoutMs
        const timeoutMs =
          typeof requestedTimeoutMs === "number" && Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0
            ? requestedTimeoutMs
            : RPC_TIMEOUT_MS
        const requestId = id
        id = id >= ID_WRAP ? 0 : id + 1
        return new Promise((resolve, reject) => {
          let sent = false
          const onAbort = () => {
            const entry = pending.get(requestId)
            if (!entry) return
            entry.cleanup()
            pending.delete(requestId)
            reject(signal?.reason)
            if (sent) cancelRequest(requestId)
          }
          let timer: ReturnType<typeof setTimeout> | undefined
          const cleanup = () => {
            if (timer) clearTimeout(timer)
            signal?.removeEventListener("abort", onAbort)
          }
          const armTimeout = (remaining: number) => {
            const delay = Math.min(remaining, MAX_TIMER_DELAY_MS)
            timer = setTimeout(() => {
              if (remaining > MAX_TIMER_DELAY_MS) {
                armTimeout(remaining - MAX_TIMER_DELAY_MS)
                return
              }
              cleanup()
              pending.delete(requestId)
              reject(new Error(`RPC call "${String(method)}" timed out after ${timeoutMs}ms`))
              cancelRequest(requestId)
            }, delay)
          }
          armTimeout(timeoutMs)
          pending.set(requestId, { resolve, reject, cleanup })
          signal?.addEventListener("abort", onAbort, { once: true })
          try {
            const message = JSON.stringify({ type: "rpc.request", method, input, id: requestId })
            if (signal?.aborted) {
              onAbort()
              return
            }
            sent = true
            target.postMessage(message)
          } catch (error) {
            // Serialization failures affect this call only. A synchronous send
            // failure also closes the client so other calls cannot hang until
            // their deadlines or keep sending through the broken transport.
            cleanup()
            pending.delete(requestId)
            reject(error instanceof Error ? error : new Error(toErrorMessage(error)))
            if (sent) handleWireDeath()
          }
        })
      },
      on<Data>(event: string, handler: (data: Data) => void) {
        let handlers = listeners.get(event)
        if (!handlers) {
          handlers = new Set()
          listeners.set(event, handlers)
        }
        handlers.add(handler)
        return () => {
          const current = listeners.get(event)
          if (current) current.delete(handler)
        }
      },
    }
  }
}
