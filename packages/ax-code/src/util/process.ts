import { type ChildProcess } from "child_process"
import { type Readable } from "node:stream"
import launch from "cross-spawn"
import { Shell } from "../shell/shell"
import { toErrorMessage } from "./error-message"

// A container can leave a descendant holding the stdout/stderr pipe open after
// the direct child exits. Poll at this interval to tell an open-but-idle pipe
// apart from one that still has unread output for a slow consumer.
const PIPE_DRAIN_INTERVAL_MS = 100
// Upper bound on the post-exit drain so a continuously writing descendant or
// very slow consumer cannot delay EOF forever.
const PIPE_DRAIN_MAX_MS = 5_000

function streamBytesRead(stream: Readable): number | undefined {
  // Child stdio pipes are net.Sockets with a numeric `bytesRead`; other
  // Readable implementations may not expose it, so read it defensively.
  const value = (stream as unknown as { bytesRead?: unknown }).bytesRead
  return typeof value === "number" ? value : undefined
}

export namespace Process {
  export type Stdio = "inherit" | "pipe" | "ignore" | number
  export type Shell = boolean

  export interface Options {
    cwd?: string
    env?: NodeJS.ProcessEnv | null
    stdin?: Stdio
    stdout?: Stdio
    stderr?: Stdio
    shell?: Shell
    abort?: AbortSignal
    detached?: boolean
    kill?: NodeJS.Signals | number
    timeout?: number
    /**
     * Unref the child (and its pipe sockets) so a still-running child does not
     * keep the parent process alive. Used for best-effort background probes
     * where the parent may be a short-lived CLI that should exit without
     * waiting for the child.
     */
    unref?: boolean
  }

  export interface RunOptions extends Omit<Options, "stdout" | "stderr"> {
    nothrow?: boolean
  }

  export interface Result {
    code: number
    stdout: Buffer
    stderr: Buffer
  }

  export interface TextResult extends Result {
    text: string
  }

  export class RunFailedError extends Error {
    readonly cmd: string[]
    readonly code: number
    readonly stdout: Buffer
    readonly stderr: Buffer

    constructor(cmd: string[], code: number, stdout: Buffer, stderr: Buffer) {
      const text = stderr.toString().trim()
      super(
        text
          ? `Command failed with code ${code}: ${cmd.join(" ")}\n${text}`
          : `Command failed with code ${code}: ${cmd.join(" ")}`,
      )
      this.name = "ProcessRunFailedError"
      this.cmd = [...cmd]
      this.code = code
      this.stdout = stdout
      this.stderr = stderr
    }
  }

  export type Child = ChildProcess & {
    exited: Promise<number>
    /** A still-open output pipe was ended after the post-exit drain grace. */
    outputTruncated: boolean
  }

  type KillableProcess = {
    pid?: number
    kill: (signal?: NodeJS.Signals | number) => boolean | void
    exitCode?: number | null
    signalCode?: NodeJS.Signals | number | null
  }

  export async function killProcessTree(
    proc: KillableProcess,
    options?: { signal?: NodeJS.Signals | number },
  ): Promise<void> {
    if (!proc.pid) return
    const signal = options?.signal
    const exited = () =>
      (proc.exitCode !== undefined && proc.exitCode !== null) ||
      (proc.signalCode !== undefined && proc.signalCode !== null)
    await Shell.killTree(
      {
        pid: proc.pid,
        kill: (killSignal?: NodeJS.Signals | number) => {
          return proc.kill(killSignal)
        },
      },
      { exited, signal },
    )
  }

  /**
   * argv for running a shell command string. Stock Windows has no `sh`, so
   * use `cmd /c` there and `sh -c` everywhere else.
   */
  export function shellCommand(command: string, platform: NodeJS.Platform = process.platform): string[] {
    return platform === "win32" ? ["cmd", "/c", command] : ["sh", "-c", command]
  }

  export function spawn(cmd: string[], opts: Options = {}): Child {
    if (cmd.length === 0) throw new Error("Command is required")
    opts.abort?.throwIfAborted()

    const spawnOpts: Parameters<typeof launch>[2] = {
      cwd: opts.cwd,
      // Argv spawn only. Callers that need a shell must pass
      // `Process.shellCommand(command)` as argv (`sh -c` / `cmd /c`).
      shell: opts.shell === true,
      detached: opts.detached,
      stdio: [opts.stdin ?? "ignore", opts.stdout ?? "ignore", opts.stderr ?? "ignore"],
      windowsHide: process.platform === "win32",
    }
    if (opts.env === null) spawnOpts.env = {}
    else if (opts.env) spawnOpts.env = { ...opts.env }

    const file = cmd[0]
    const args = cmd.slice(1)
    const proc = launch(file, args, spawnOpts) // lgtm[js/shell-command-injection-from-environment, js/indirect-command-line-injection]
    const child = proc as Child
    child.outputTruncated = false

    let closed = false
    let termination: Promise<void> | undefined
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    let aborted = false

    const terminate = (graceful = true) => {
      if (closed) return
      if (proc.exitCode !== null || proc.signalCode !== null) return
      closed = true
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (graceful) aborted = true
      else timedOut = true
      // Snapshot and signal the tree before the parent can exit and orphan its
      // descendants. Shell.killTree owns the bounded hard-kill escalation.
      termination = killProcessTree(proc, { signal: opts.kill }).catch(() => undefined)
    }

    const exited = new Promise<number>((resolve, reject) => {
      const done = () => {
        if (opts.abort && onAbort) {
          opts.abort.removeEventListener("abort", onAbort)
        }
        if (timeoutTimer) clearTimeout(timeoutTimer)
      }

      proc.once("exit", (code, signal) => {
        done()
        // A short-lived caller must not exit while descendant cleanup is pending.
        void Promise.resolve(termination).then(() => resolve(timedOut ? 124 : aborted ? 1 : (code ?? (signal ? 1 : 0))))
        // Background children spawned by the command inherit the pipe FDs and
        // keep them open, preventing stream EOF. Force a graceful EOF
        // (push(null)) after the drain grace instead of destroy()ing: destroy
        // truncates buffered output under backpressure and surfaces as
        // ERR_STREAM_PREMATURE_CLOSE, while push(null) lets consumers read
        // everything already buffered and then see a clean `end`. A slow
        // consumer can still have unread bytes in the kernel pipe when the
        // grace expires, so re-arm while a stream has data in flight and only
        // force EOF once it has been idle for a full interval or the total cap
        // is reached. Unref each pipe handle on forced EOF so a descendant-held
        // FD cannot keep the CLI alive.
        const streams: Readable[] = []
        if (opts.stdout === "pipe" && proc.stdout) streams.push(proc.stdout)
        if (opts.stderr === "pipe" && proc.stderr) streams.push(proc.stderr)
        // Monotonic, so a wall-clock adjustment cannot stretch or cut the cap.
        const drainStartedAt = performance.now()
        const lastBytesRead = new Map<Readable, number | undefined>()
        const doneStreams = new Set<Readable>()
        for (const stream of streams) lastBytesRead.set(stream, streamBytesRead(stream))
        let drainTimer: ReturnType<typeof setTimeout> | undefined
        const forceEof = (stream: Readable) => {
          // A descendant may still write to the inherited pipe after the forced
          // EOF; without an error listener that ERR_STREAM_PUSH_AFTER_EOF would
          // be an uncaught exception that crashes the parent process.
          stream.on("error", () => {})
          stream.push(null)
          ;(stream as unknown as { unref?: () => void }).unref?.()
        }
        const scheduleDrain = () => {
          drainTimer = setTimeout(() => {
            // Timers run before the poll phase, where pipe reads land. Sample
            // one loop turn later so bytes that became readable while the loop
            // was busy count as data in flight instead of being cut off.
            setImmediate(sampleDrain)
          }, PIPE_DRAIN_INTERVAL_MS)
          drainTimer.unref()
        }
        const sampleDrain = () => {
          const elapsed = performance.now() - drainStartedAt
          let pending = false
          for (const stream of streams) {
            if (doneStreams.has(stream)) continue
            if (stream.readableEnded || stream.destroyed || stream.closed) {
              doneStreams.add(stream)
              continue
            }
            const bytesRead = streamBytesRead(stream)
            const previous = lastBytesRead.get(stream)
            const grew = typeof bytesRead === "number" && bytesRead > (typeof previous === "number" ? previous : 0)
            if (typeof bytesRead === "number") lastBytesRead.set(stream, bytesRead)
            // Reading readableLength does not switch the stream's mode, so a
            // consumer's own listeners remain the only ones attached.
            const inFlight = stream.readableLength > 0 || grew
            if (inFlight && elapsed < PIPE_DRAIN_MAX_MS) {
              pending = true
              continue
            }
            child.outputTruncated = true
            forceEof(stream)
            doneStreams.add(stream)
          }
          if (pending) scheduleDrain()
        }
        scheduleDrain()
        proc.once("close", () => {
          if (drainTimer) clearTimeout(drainTimer)
        })
      })

      proc.once("error", (error) => {
        done()
        reject(error)
      })
    })
    void exited.catch(() => undefined)

    const onAbort = () => terminate(true)
    if (opts.abort) {
      opts.abort.addEventListener("abort", onAbort, { once: true })
      if (opts.abort.aborted) terminate(true)
    }

    if (opts.timeout !== undefined) {
      timeoutTimer = setTimeout(() => terminate(false), opts.timeout)
    }

    child.exited = exited
    if (opts.unref) {
      proc.unref()
      timeoutTimer?.unref()
      if (opts.stdout === "pipe") (proc.stdout as unknown as { unref?: () => void })?.unref?.()
      if (opts.stderr === "pipe") (proc.stderr as unknown as { unref?: () => void })?.unref?.()
    }
    return child
  }

  export async function run(cmd: string[], opts: RunOptions = {}): Promise<Result> {
    const proc = spawn(cmd, {
      cwd: opts.cwd,
      env: opts.env,
      stdin: opts.stdin,
      shell: opts.shell,
      detached: opts.detached,
      abort: opts.abort,
      kill: opts.kill,
      timeout: opts.timeout,
      unref: opts.unref,
      stdout: "pipe",
      stderr: "pipe",
    })

    if (!proc.stdout || !proc.stderr) throw new Error("Process output not available")

    const out = await Promise.all([proc.exited, drain(proc.stdout), drain(proc.stderr)])
      .then(([code, stdout, stderr]) => ({
        code,
        stdout,
        stderr,
      }))
      .catch((err: unknown) => {
        if (!opts.nothrow) throw err
        return {
          code: 1,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from(toErrorMessage(err)),
        }
      })
    if (out.code === 0 || opts.nothrow) return out
    throw new RunFailedError(cmd, out.code, out.stdout, out.stderr)
  }

  // Drain a child stream tolerantly. The strict `node:stream/consumers` buffer()
  // rejects with ERR_STREAM_PREMATURE_CLOSE when a stream is destroyed before it
  // reaches a natural EOF — a race that surfaces under concurrent spawns. `spawn`
  // no longer destroy()s the pipes: after the post-exit grace it pushes a graceful
  // EOF and unrefs the pipe handle, so consumers still receive every buffered
  // `data` event before `end`/`close`. Collecting via raw events and resolving on
  // end/close/error returns the full output without the spurious rejection.
  export function drain(stream: Readable): Promise<Buffer> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      stream.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      const finish = () => resolve(Buffer.concat(chunks))
      stream.once("end", finish)
      stream.once("close", finish)
      stream.once("error", finish)
      // Listeners are attached first to avoid missing an event that fires in
      // between. If the stream already ended/closed before we subscribed (for
      // example a pipe drained on a previous turn), settle now instead of
      // waiting for events that will never fire again; a repeated resolve is a
      // harmless no-op.
      if (stream.readableEnded || stream.destroyed || stream.closed) finish()
    })
  }

  export async function stop(proc: ChildProcess) {
    await killProcessTree(proc)
  }

  export async function text(cmd: string[], opts: RunOptions = {}): Promise<TextResult> {
    const out = await run(cmd, opts)
    return {
      ...out,
      text: out.stdout.toString(),
    }
  }

  export async function lines(cmd: string[], opts: RunOptions = {}): Promise<string[]> {
    return (await text(cmd, opts)).text.split(/\r?\n/).filter(Boolean)
  }
}
