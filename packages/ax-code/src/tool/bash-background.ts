import type { ChildProcess } from "child_process"
import { StringDecoder } from "string_decoder"
import { BackgroundOutputSpool } from "./background-output-spool"
import { safeUtf8PrefixLength } from "./bash-helpers"
import { BASH_PIPE_DRAIN_MS, closeBashPipesAfterDrain } from "./bash-process-cleanup"
import { Log } from "../util/log"
import { Shell } from "@/shell/shell"
import { Bus } from "@/bus"
import { NotificationEvent } from "@/notification/events"
import { TOAST_DURATION_LONG_MS } from "@/constants/server"
import { abortError } from "@/util/abort"
import { ProcessRegistry } from "@/runtime/process-registry"
import { BackgroundNotification } from "../session/background-notification"

const log = Log.create({ service: "bash-background" })

/**
 * Registry of shells started with `bash` + `run_in_background`. Shells
 * outlive the tool call (and the turn) but not the process: every PID is
 * also in bash-impl's trackedPIDs set, so process exit still reaps them.
 * Output accumulates here and is consumed incrementally by `bash_output`;
 * `kill_shell` terminates the process group.
 */
export namespace BackgroundShell {
  export type Status = "running" | "completed" | "failed" | "killed"
  export type OutputStream = "stdout" | "stderr"

  export interface Observer {
    onOutput?(stream: OutputStream, text: string): void
    onExit?(info: Info): void
  }

  const MAX_OBSERVER_BACKLOG_BYTES = 64 * 1024
  const MAX_OBSERVER_BACKLOG_RECORDS = 128
  const MAX_GLOBAL_OBSERVER_BYTES = 2 * 1024 * 1024
  const MAX_SHELLS_PER_SESSION = 16
  const MAX_ACTIVE_SHELLS = 32
  const MAX_FINISHED_PER_SESSION = 16
  const MAX_FINISHED_SHELLS = 64
  const FINISHED_TTL_MS = 30 * 60 * 1000
  const MAX_COMMAND_PREVIEW_BYTES = 8 * 1024
  const MAX_DESCRIPTION_PREVIEW_BYTES = 1024

  export interface Info {
    id: string
    sessionID: string
    command: string
    description: string
    status: Status
    exitCode: number | null
    startedAt: number
    endedAt: number | null
    /** Output integrity is independent of command exit status and remains sticky across reads. */
    outputStatus: BackgroundOutputSpool["integrity"]
    metadataTruncated: boolean
    /**
     * A persistent shell (persistent monitor) is expected to outlive the turn.
     * Task finalization ignores it: it will never complete within the caller's
     * budget, so waiting for its exit would only burn that budget.
     */
    persistent?: boolean
  }

  interface Entry extends Omit<Info, "outputStatus"> {
    proc?: ChildProcess
    spool: BackgroundOutputSpool
    exited: boolean
    killRequested: boolean
    killPending?: Promise<void>
    onExited?: () => void
    observers: Set<Observer>
    observerBacklog: Array<{ stream: OutputStream; text: string }>
    observerBacklogBytes: number
    observerBacklogReplayed: boolean
    observerBacklogDropped: boolean
  }

  const shells = new Map<string, Entry>()
  let counter = 0
  let observerBytes = 0
  let retentionTimer: ReturnType<typeof setInterval> | undefined

  export function assertCapacity(sessionID: string) {
    const active = list(sessionID).filter((s) => s.status === "running")
    if (
      active.length >= MAX_SHELLS_PER_SESSION ||
      list().filter((s) => s.status === "running").length >= MAX_ACTIVE_SHELLS
    ) {
      throw new Error(
        `Too many running background shells (limit ${MAX_SHELLS_PER_SESSION} per session, ${MAX_ACTIVE_SHELLS} per process). ` +
          `Use kill_shell to terminate ones you no longer need, or wait for them to finish.`,
      )
    }
  }

  function clearBacklog(entry: Entry) {
    observerBytes -= entry.observerBacklogBytes
    entry.observerBacklog = []
    entry.observerBacklogBytes = 0
  }

  function forget(entry: Entry) {
    entry.spool.dispose()
    clearBacklog(entry)
    shells.delete(entry.id)
    if (!shells.size && retentionTimer) {
      clearInterval(retentionTimer)
      retentionTimer = undefined
    }
  }

  function expireFinished() {
    for (const entry of shells.values()) {
      if (entry.endedAt === null || Date.now() - entry.endedAt < FINISHED_TTL_MS) continue
      entry.spool.expire()
      if (entry.observerBacklog.length) entry.observerBacklogDropped = true
      clearBacklog(entry)
    }
  }

  function evictFinished(sessionID: string) {
    const finished = [...shells.values()]
      .filter((s) => s.status !== "running")
      .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    const sessionFinished = finished.filter((s) => s.sessionID === sessionID)
    while (sessionFinished.length > MAX_FINISHED_PER_SESSION) forget(sessionFinished.shift()!)
    const remaining = finished.filter((s) => shells.has(s.id))
    while (remaining.length > MAX_FINISHED_SHELLS) forget(remaining.shift()!)
  }

  function preview(text: string, limit: number) {
    // Slice before encoding so an arbitrarily long command does not create a retained/temporary duplicate.
    const bytes = Buffer.from(text.slice(0, limit))
    const end = safeUtf8PrefixLength(bytes, limit)
    return { text: bytes.toString("utf8", 0, end), truncated: text.length > limit || end < bytes.length }
  }

  /** Bounded unread-output tail included in exit notifications. */
  const EXIT_NOTIFICATION_TAIL_BYTES = 2048

  export function register(input: {
    sessionID: string
    command: string
    description: string
    proc: ChildProcess
    /** Output captured before adoption (foreground timeout path); seeds the spool. */
    seedOutput?: string
    /** Decoders handed off with the streams so partial UTF-8 sequences survive adoption. */
    outputDecoders?: Record<OutputStream, StringDecoder>
    onExited?: () => void
  }): Info {
    const proc = input.proc
    assertCapacity(input.sessionID)
    evictFinished(input.sessionID)
    counter += 1
    const id = `bash_${counter}`
    const command = preview(input.command, MAX_COMMAND_PREVIEW_BYTES)
    const description = preview(input.description, MAX_DESCRIPTION_PREVIEW_BYTES)
    const entry: Entry = {
      id,
      sessionID: input.sessionID,
      command: command.text,
      description: description.text,
      metadataTruncated: command.truncated || description.truncated,
      status: "running",
      exitCode: null,
      startedAt: Date.now(),
      endedAt: null,
      persistent: false,
      proc,
      spool: new BackgroundOutputSpool(),
      exited: false,
      killRequested: false,
      onExited: input.onExited,
      observers: new Set(),
      observerBacklog: [],
      observerBacklogBytes: 0,
      observerBacklogReplayed: false,
      observerBacklogDropped: false,
    }
    shells.set(id, entry)
    retentionTimer ??= setInterval(expireFinished, 60_000).unref()

    // ADR-209: record the shell for the startup orphan sweep. Background
    // shells are spawned detached, so the child is its own group leader and
    // a sweep signals the whole group. Best effort; failures are logged
    // inside the registry and never affect the shell.
    if (proc.pid) {
      void ProcessRegistry.register({ pid: proc.pid, pgid: proc.pid, kind: "shell", command: entry.command })
    }

    // Seed before any stream listener can fire so the adopted history stays
    // ordered ahead of live output. The spool enforces its own size caps.
    if (input.seedOutput) entry.spool.append(input.seedOutput)

    const appendText = (stream: OutputStream, text: string) => {
      if (!text || entry.status !== "running" || shells.get(id) !== entry) return
      entry.spool.append(text)
      if (!entry.observerBacklogReplayed) {
        const remaining = Math.min(
          MAX_OBSERVER_BACKLOG_BYTES - entry.observerBacklogBytes,
          MAX_GLOBAL_OBSERVER_BYTES - observerBytes,
        )
        const replay = preview(text, Math.max(0, remaining))
        if (replay.text && entry.observerBacklog.length < MAX_OBSERVER_BACKLOG_RECORDS) {
          const bytes = Buffer.byteLength(replay.text)
          entry.observerBacklog.push({ stream, text: replay.text })
          entry.observerBacklogBytes += bytes
          observerBytes += bytes
          if (replay.truncated) entry.observerBacklogDropped = true
        } else {
          entry.observerBacklogDropped = true
        }
      }
      for (const observer of entry.observers) {
        try {
          observer.onOutput?.(stream, text)
        } catch (error) {
          log.warn("background shell observer output failed", {
            id,
            error: error instanceof Error ? error.message : error,
          })
        }
      }
    }
    // Per-stream decoders: a 'data' chunk can split a multi-byte UTF-8
    // character, and Buffer#toString would emit replacement characters at
    // the boundary. StringDecoder buffers the partial sequence instead.
    const stdoutDecoder = input.outputDecoders?.stdout ?? new StringDecoder("utf8")
    const stderrDecoder = input.outputDecoders?.stderr ?? new StringDecoder("utf8")
    let outputDrainTimedOut = false
    proc.stdout?.on("data", (chunk: Buffer) => appendText("stdout", stdoutDecoder.write(chunk)))
    proc.stderr?.on("data", (chunk: Buffer) => appendText("stderr", stderrDecoder.write(chunk)))

    // bash_input writes can race with process exit: EPIPE then arrives
    // asynchronously on the stdin stream. Log-and-swallow here so a stray
    // EPIPE never becomes an uncaught exception; write() reports failures
    // to its own caller through a dedicated one-shot listener.
    proc.stdin?.on("error", (error) => {
      log.warn("background shell stdin error", { id, error: error instanceof Error ? error.message : error })
    })

    proc.once("exit", () => {
      entry.exited = true
      closeBashPipesAfterDrain(proc, () => {
        outputDrainTimedOut = true
        entry.spool.markDropped()
      })
    })

    proc.once("close", () => {
      if (!outputDrainTimedOut || proc.stdout?.readableEnded) appendText("stdout", stdoutDecoder.end())
      if (!outputDrainTimedOut || proc.stderr?.readableEnded) appendText("stderr", stderrDecoder.end())
      const status = entry.killRequested ? "killed" : proc.exitCode === 0 ? "completed" : "failed"
      finish(entry, status, proc.exitCode)
      // Best-effort UX: the close event can fire outside the Instance async
      // context (where Bus state is unavailable), and a throw here would be
      // an uncaught exception inside an EventEmitter handler.
      try {
        Bus.publishDetached(NotificationEvent.ToastShow, {
          title: `Background command ${entry.status}`,
          message: `${entry.description} (shell ${id}, exit ${entry.exitCode ?? "?"})`,
          variant: entry.status === "completed" ? "info" : "warning",
          duration: TOAST_DURATION_LONG_MS,
        })
        // ADR-259: observation-only Notification hook (background task
        // complete). No command text or description — the shell id, status
        // and exit code identify the task without secrets. Fire-and-forget.
        void import("@/hooks/lifecycle")
          .then(({ LifecycleHooks }) =>
            LifecycleHooks.runForWorkspace({
              event: "Notification",
              sessionID: entry.sessionID,
              args: {
                sessionID: entry.sessionID,
                kind: "background_task",
                shellID: id,
                status: entry.status,
                exitCode: entry.exitCode,
              },
            }),
          )
          .catch((error) => log.warn("Notification lifecycle hooks failed", { id, error }))
      } catch (error) {
        log.warn("background shell toast publish failed", { id, error: error instanceof Error ? error.message : error })
      }
    })

    proc.on("error", (error) => {
      appendText("stderr", `\n[background shell error] ${error instanceof Error ? error.message : String(error)}`)
      // A failed signal or other child error does not prove the process
      // exited. Node also emits close after a failed spawn.
    })

    log.info("background shell started", { id, pid: proc.pid, sessionID: input.sessionID })
    return toInfo(entry)
  }

  function finish(entry: Entry, status: Status, exitCode: number | null) {
    if (entry.status !== "running") return
    const registryPid = entry.proc?.pid
    entry.exited = true
    entry.status = status
    entry.exitCode = exitCode
    entry.endedAt = Date.now()
    entry.spool.finishedAt = entry.endedAt
    entry.onExited?.()
    entry.onExited = undefined
    entry.proc = undefined
    // Deliberate kills (kill_shell, monitor timeout, session teardown) are
    // already known to their initiator; only natural exits notify.
    if (status !== "killed") {
      try {
        BackgroundNotification.recordShellExit({
          sessionID: entry.sessionID,
          shellID: entry.id,
          description: entry.description,
          status,
          exitCode,
          durationMs: entry.endedAt - entry.startedAt,
          outputTail: entry.spool.peekTail(EXIT_NOTIFICATION_TAIL_BYTES),
          outputIntegrity: entry.spool.integrity,
        })
      } catch {
        // Notification recording is best-effort; exit handling continues.
      }
    }
    const info = toInfo(entry)
    for (const observer of entry.observers) {
      try {
        observer.onExit?.(info)
      } catch (error) {
        log.warn("background shell observer exit failed", {
          id: entry.id,
          error: error instanceof Error ? error.message : error,
        })
      }
    }
    entry.observers.clear()
    evictFinished(entry.sessionID)
    // ADR-209: every terminal state (completed, failed, killed) removes the
    // registry entry so only a hard owner death leaves one behind.
    if (registryPid) void ProcessRegistry.unregister(registryPid, "shell")
    log.info("background shell finished", { id: entry.id, status, exitCode })
  }

  function toInfo(entry: Entry): Info {
    return {
      id: entry.id,
      sessionID: entry.sessionID,
      command: entry.command,
      description: entry.description,
      status: entry.status,
      exitCode: entry.exitCode,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      outputStatus: entry.spool.integrity,
      metadataTruncated: entry.metadataTruncated,
      persistent: entry.persistent,
    }
  }

  export function get(id: string, sessionID?: string): Info | undefined {
    expireFinished()
    const entry = shells.get(id)
    if (!entry) return undefined
    if (sessionID !== undefined && entry.sessionID !== sessionID) return undefined
    return toInfo(entry)
  }

  /**
   * Mark a shell as persistent (or clear the mark). Persistent shells are
   * ignored by `waitForCompletion`: they run until the session ends or
   * `kill_shell`, so waiting for their exit would consume the caller's whole
   * budget without ever producing a completion signal.
   */
  export function markPersistent(id: string, sessionID: string, persistent = true): Info | undefined {
    expireFinished()
    const entry = shells.get(id)
    if (!entry || entry.sessionID !== sessionID) return undefined
    entry.persistent = persistent
    return toInfo(entry)
  }

  export function list(sessionID?: string): Info[] {
    expireFinished()
    return [...shells.values()].filter((s) => sessionID === undefined || s.sessionID === sessionID).map(toInfo)
  }

  /**
   * Observe decoded output without consuming the incremental bash_output
   * cursor. A short backlog is replayed so a fast command cannot finish
   * between BashTool returning and its caller attaching the observer.
   */
  export function observe(id: string, sessionID: string, observer: Observer): (() => void) | undefined {
    expireFinished()
    const entry = shells.get(id)
    if (!entry || entry.sessionID !== sessionID) return undefined
    return observeEntry(entry, observer, true)
  }

  function observeEntry(entry: Entry, observer: Observer, replayBacklog: boolean): () => void {
    const { id } = entry
    entry.observers.add(observer)
    if (replayBacklog && observer.onOutput && !entry.observerBacklogReplayed) {
      entry.observerBacklogReplayed = true
      for (const chunk of entry.observerBacklog) {
        try {
          observer.onOutput(chunk.stream, chunk.text)
        } catch (error) {
          log.warn("background shell observer backlog failed", {
            id,
            error: error instanceof Error ? error.message : error,
          })
        }
      }
      clearBacklog(entry)
      if (entry.observerBacklogDropped) {
        try {
          observer.onOutput(
            "stderr",
            "\n[background observer replay truncated or expired; inspect bash_output integrity]\n",
          )
        } catch (error) {
          log.warn("background shell observer notice failed", { id, error: String(error) })
        }
      }
    }
    if (entry.status !== "running") {
      try {
        observer.onExit?.(toInfo(entry))
      } catch (error) {
        log.warn("background shell observer initial exit failed", {
          id,
          error: error instanceof Error ? error.message : error,
        })
      }
      entry.observers.delete(observer)
    }

    return () => {
      entry.observers.delete(observer)
    }
  }

  /**
   * Resolve once every non-persistent shell that belongs to `sessionID` and is
   * running at call time has finished. Persistent shells are ignored: they
   * never complete within a caller's budget. A session with nothing to wait
   * for resolves `"completed"` immediately, and a shell that finishes between
   * the snapshot and the observer attach is settled by observe's initial exit
   * callback. With `timeoutMs`, an unfinished wait resolves `"timeout"`
   * instead of hanging. The observers, timer, and abort listener are always
   * released on completion, timeout, or abort; abort still throws.
   */
  export async function waitForCompletion(
    sessionID: string,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<"completed" | "timeout"> {
    if (opts.signal?.aborted) throw abortError()
    expireFinished()
    const running = [...shells.values()].filter(
      (entry) => entry.sessionID === sessionID && entry.status === "running" && !entry.persistent,
    )
    if (running.length === 0) return "completed"
    if (opts.timeoutMs !== undefined && opts.timeoutMs <= 0) return "timeout"

    let timedOut = false
    await new Promise<void>((resolve, reject) => {
      let remaining = running.length
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const unsubscribers: Array<() => void> = []
      const settle = (error?: Error) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        opts.signal?.removeEventListener("abort", onAbort)
        for (const unsubscribe of unsubscribers) unsubscribe()
        if (error) reject(error)
        else resolve()
      }
      const onAbort = () => settle(abortError())
      opts.signal?.addEventListener("abort", onAbort, { once: true })
      if (opts.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timedOut = true
          settle()
        }, opts.timeoutMs)
      }

      for (const shell of running) {
        const unsubscribe = observeEntry(
          shell,
          {
            onExit: () => {
              remaining -= 1
              if (remaining <= 0) settle()
            },
          },
          false,
        )
        unsubscribers.push(unsubscribe)
        if (settled) unsubscribe()
      }
    })
    if (opts.signal?.aborted) throw abortError()
    return timedOut ? "timeout" : "completed"
  }

  /** Wait until this shell has unread output, exits, the timeout elapses, or abort fires. Then consume like read(). */
  export async function waitAndRead(
    id: string,
    sessionID: string,
    opts: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<{ info: Info; output: string; dropped: boolean } | undefined> {
    expireFinished()
    const entry = shells.get(id)
    if (!entry || entry.sessionID !== sessionID) return undefined
    if (opts.signal?.aborted) throw abortError()

    const hasUnread = entry.spool.unreadBytes > 0 || entry.spool.integrity === "storage_error"
    if (entry.status === "running" && !hasUnread && opts.timeoutMs > 0) {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        let unsub: (() => void) | undefined
        const settle = (error?: Error) => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          unsub?.()
          opts.signal?.removeEventListener("abort", onAbort)
          if (error) reject(error)
          else resolve()
        }
        const onAbort = () => settle(abortError())
        timer = setTimeout(() => settle(), opts.timeoutMs)
        opts.signal?.addEventListener("abort", onAbort, { once: true })
        // Ignore already-consumed observer backlog so a second wait is not
        // woken by output read() already returned. Only future output/exit.
        unsub = observeEntry(
          entry,
          {
            onOutput: () => {
              if (entry.spool.unreadBytes > 0 || entry.spool.integrity === "storage_error") settle()
            },
            onExit: () => settle(),
          },
          false,
        )
        if (settled) unsub?.()
      })
      if (opts.signal?.aborted) throw abortError()
    }

    return read(id, sessionID)
  }

  /** Return output produced since the previous read() for this shell. */
  export function read(id: string, sessionID?: string): { info: Info; output: string; dropped: boolean } | undefined {
    expireFinished()
    const entry = shells.get(id)
    if (!entry) return undefined
    if (sessionID !== undefined && entry.sessionID !== sessionID) return undefined
    const { output, dropped } = entry.spool.read()
    const info = toInfo(entry)
    if (entry.status !== "running") forget(entry)
    return { info, output, dropped }
  }

  /**
   * Write to a running shell's stdin (bash_input). Throws on unknown or
   * cross-session shells, on shells that are no longer running, and on the
   * EPIPE/write-after-exit race (the process may exit between lookup and
   * write). When `eof` is set, stdin is closed after the write so commands
   * that read until end-of-input (e.g. `cat`) can finish.
   */
  // How long a write waits for the child to drain stdin before returning with
  // the rest still queued. A child that never reads (e.g. `sleep`) would
  // otherwise hold the tool call open once the pipe buffer fills.
  const STDIN_FLUSH_TIMEOUT_MS = 5_000

  export async function write(
    id: string,
    sessionID: string,
    data: string,
    opts: { eof?: boolean; signal?: AbortSignal; flushTimeoutMs?: number },
  ): Promise<{ info: Info; pending: boolean }> {
    expireFinished()
    const entry = shells.get(id)
    if (!entry || entry.sessionID !== sessionID) {
      throw new Error(
        `No background shell with ID "${id}" in this session. Call bash_output without shell_id to list available shells.`,
      )
    }
    if (entry.status !== "running" || entry.exited) {
      throw new Error(
        `Background shell "${id}" is ${entry.status} — stdin is closed. Its output remains readable via bash_output.`,
      )
    }
    const stdin = entry.proc?.stdin
    if (!stdin || stdin.destroyed || stdin.writableEnded || !stdin.writable) {
      throw new Error(`Background shell "${id}" stdin is no longer writable (the process may have just exited).`)
    }
    opts.signal?.throwIfAborted()
    const pending = await new Promise<boolean>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        stdin.removeListener("error", onError)
        opts.signal?.removeEventListener("abort", onAbort)
      }
      const fail = (error: unknown) => {
        cleanup()
        reject(
          new Error(
            `Failed to write to background shell "${id}" — the process exited while writing: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        )
      }
      const onError = (error: Error) => fail(error)
      // The queued bytes stay buffered and still reach the child if it reads
      // later; only the wait for that is abandoned.
      const onAbort = () => {
        cleanup()
        reject(new Error(`Write to background shell "${id}" was aborted before the process read its stdin.`))
      }
      stdin.once("error", onError)
      opts.signal?.addEventListener("abort", onAbort, { once: true })
      const done = (error?: Error | null) => {
        if (error) return fail(error)
        cleanup()
        resolve(false)
      }
      timer = setTimeout(() => {
        cleanup()
        resolve(true)
      }, opts.flushTimeoutMs ?? STDIN_FLUSH_TIMEOUT_MS)
      try {
        if (opts.eof) stdin.end(data, done)
        else stdin.write(data, done)
      } catch (error) {
        // Write-after-exit can also fail synchronously (ERR_STREAM_DESTROYED).
        fail(error)
      }
    })
    return { info: toInfo(entry), pending }
  }

  export async function kill(id: string, sessionID?: string): Promise<Info | undefined> {
    expireFinished()
    const entry = shells.get(id)
    if (!entry) return undefined
    if (sessionID !== undefined && entry.sessionID !== sessionID) return undefined
    if (entry.status === "running") {
      entry.killPending ??= terminate(entry).finally(() => {
        entry.killPending = undefined
      })
      await entry.killPending
    }
    return toInfo(entry)
  }

  async function terminate(entry: Entry) {
    entry.killRequested = true
    const proc = entry.proc!
    try {
      await Shell.killTree(proc, { exited: () => entry.exited })
      if (entry.status === "running" && (proc.pid || entry.exited)) {
        let timedOut = false
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            proc.off("close", done)
            resolve()
          }
          const timer = setTimeout(() => {
            timedOut = true
            done()
          }, BASH_PIPE_DRAIN_MS)
          proc.once("close", done)
        })
        // libuv runs the timers phase before the poll phase, so a timer that
        // expired while the loop was blocked fires before already-queued
        // exit/close events. Yield one loop turn so those callbacks can mark
        // the dead process as exited instead of reporting it as alive.
        if (timedOut) await new Promise<void>((resolve) => setImmediate(resolve))
        if (entry.status === "running") {
          if (!entry.exited)
            throw new Error(`Background shell "${entry.id}" did not exit after termination was requested.`)
          entry.spool.markDropped()
        }
      }
      finish(entry, "killed", proc.exitCode)
    } finally {
      if (entry.status === "running") entry.killRequested = false
    }
  }

  /** Kill and forget every shell belonging to a session (used on session removal). */
  export async function killForSession(sessionID: string): Promise<void> {
    const entries = [...shells.values()].filter((entry) => entry.sessionID === sessionID)
    const results = await Promise.allSettled(
      entries.map(async (entry) => {
        await kill(entry.id, sessionID)
        forget(entry)
      }),
    )
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length > 0)
      throw new AggregateError(failures, `Failed to terminate background shells for ${sessionID}`)
  }

  export function retentionStatsForTests() {
    expireFinished()
    return {
      shells: shells.size,
      observerBytes,
      observerRecords: [...shells.values()].reduce((n, s) => n + s.observerBacklog.length, 0),
      ...BackgroundOutputSpool.statsForTests(),
    }
  }

  /** Test-only: forget all shells without killing anything. */
  export function resetForTests() {
    for (const entry of shells.values()) forget(entry)
    BackgroundOutputSpool.reset()
    BackgroundNotification.resetForTests()
    counter = 0
  }
}
