import type { Event } from "../v2/index.js"
import type { HeadlessRuntimeCommand, HeadlessRuntimeCommandResult } from "./command.js"
import type { HeadlessRequestOptions } from "./request.js"

/** A JSON route request plus optional cancellation and deadline controls. */
export type HeadlessTransportRequest = HeadlessRequestOptions & {
  path: string
  method: "GET" | "POST" | "DELETE"
  query?: Record<string, string | number | boolean | undefined>
  body?: Record<string, unknown>
}

/** Independent cancellation controls for an event subscription. */
export type HeadlessTransportSubscribeOptions = {
  signal?: AbortSignal
}

/** Cancel an in-flight read before an async generator queues return/throw behind it. */
export function createCancellableSubscription(
  signal: AbortSignal | undefined,
  start: (signal: AbortSignal) => AsyncGenerator<Event>,
): AsyncGenerator<Event> {
  const stop = new AbortController()
  const subscription = start(signal ? AbortSignal.any([signal, stop.signal]) : stop.signal)
  const end = subscription.return.bind(subscription)
  const fail = subscription.throw.bind(subscription)
  subscription.return = (value) => {
    stop.abort()
    return end(value)
  }
  subscription.throw = (error) => {
    stop.abort()
    return fail(error)
  }
  return subscription
}

/**
 * Transport-agnostic interface for headless runtime communication.
 *
 * The existing HTTP/SSE path and the new IPC path both implement this
 * interface so that `createHeadlessClient` can stay transport-neutral.
 */
export interface HeadlessTransport {
  /** Send a JSON request and return the parsed JSON response. */
  requestJson<TResult>(request: HeadlessTransportRequest): Promise<TResult>

  /** Send a headless runtime command (prompt, command, permission reply, etc.). */
  sendCommand(command: HeadlessRuntimeCommand, options?: HeadlessRequestOptions): Promise<HeadlessRuntimeCommandResult>

  /** Subscribe to the runtime event stream. */
  subscribe(options?: HeadlessTransportSubscribeOptions): AsyncIterable<Event>

  /** Optional cleanup. Safe to call multiple times. */
  close?(): Promise<void>
}

export type HeadlessTransportSessionCreateInput = {
  title?: string
}

export type HeadlessTransportSessionCreateResult = {
  id: string
}

/**
 * Minimal helper used by transport implementations to create a session
 * without depending on the full generated client.
 */
export type HeadlessTransportSession = {
  create(input?: HeadlessTransportSessionCreateInput): Promise<HeadlessTransportSessionCreateResult>
}
