import { afterEach, describe, expect, test, vi } from "vitest"
import fs from "node:fs"
import { EventEmitter } from "events"
import { PassThrough } from "node:stream"
import type { ChildProcess } from "child_process"
import { BackgroundShell } from "../../src/tool/bash-background"
import { Shell } from "../../src/shell/shell"
import { ProcessRegistry } from "../../src/runtime/process-registry"
import { BASH_PIPE_DRAIN_MS } from "../../src/tool/bash-process-cleanup"

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const shell of BackgroundShell.list()) {
    await BackgroundShell.kill(shell.id)
  }
  BackgroundShell.resetForTests()
})

// Process-free BackgroundShell registry coverage: fakeProc() is an
// EventEmitter, so no child process is ever spawned. pid stays undefined so
// afterEach's kill() cannot signal a real process.
describe("BackgroundShell registry", () => {
  function fakeProc(): ChildProcess {
    const proc = new EventEmitter() as any
    proc.stdout = new EventEmitter()
    proc.stderr = new EventEmitter()
    proc.pid = undefined
    proc.exitCode = null
    return proc as ChildProcess
  }

  test("capacity limit rejects new background shells per session", () => {
    for (let i = 0; i < 16; i++) {
      BackgroundShell.register({ sessionID: "ses_bg_cap", command: "noop", description: "fake", proc: fakeProc() })
    }
    expect(() => BackgroundShell.assertCapacity("ses_bg_cap")).toThrow(/Too many running background shells/)
    expect(() =>
      BackgroundShell.register({ sessionID: "ses_bg_cap", command: "noop", description: "fake", proc: fakeProc() }),
    ).toThrow(/Too many running background shells/)
    expect(() => BackgroundShell.assertCapacity("ses_bg_cap_other")).not.toThrow()
  })

  test("waitAndRead does not hang after consuming initial output", async () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({
      sessionID: "ses_bg_wait_race",
      command: "noop",
      description: "fake",
      proc,
    })
    ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("first\n"))
    const first = await BackgroundShell.waitAndRead(info.id, "ses_bg_wait_race", { timeoutMs: 50 })
    expect(first?.output).toContain("first")

    const pending = BackgroundShell.waitAndRead(info.id, "ses_bg_wait_race", { timeoutMs: 2_000 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("second\n"))
    const second = await pending
    expect(second?.output).toContain("second")
    expect(second?.output).not.toContain("first")
  })

  test("drains stdout that arrives after the child exit event", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] })
    const stdout = new PassThrough()
    const proc = Object.assign(fakeProc(), { stdout, stderr: null, exitCode: 0 })
    const sessionID = "ses_bg_drain"
    const info = BackgroundShell.register({ sessionID, command: "echo complete", description: "fake", proc })

    proc.emit("exit", 0, null)
    await vi.advanceTimersByTimeAsync(10)
    expect(stdout.destroyed).toBe(false)
    stdout.end("complete\n")
    proc.emit("close", 0, null)

    expect(BackgroundShell.read(info.id, sessionID)).toMatchObject({
      info: { status: "completed", outputStatus: "complete" },
      output: "complete\n",
      dropped: false,
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  test("kill waits for the output drain after process-tree termination returns", async () => {
    const stdout = new PassThrough()
    const proc = Object.assign(fakeProc(), { stdout, stderr: null })
    const sessionID = "ses_bg_kill_drain"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })
    vi.spyOn(Shell, "killTree").mockImplementation(async () => {
      proc.emit("exit", null, "SIGTERM")
    })

    const killed = BackgroundShell.kill(info.id, sessionID)
    await Promise.resolve()
    stdout.end("shutdown output\n")
    proc.emit("close", null, "SIGTERM")

    expect(await killed).toMatchObject({ status: "killed", outputStatus: "complete" })
    expect(BackgroundShell.read(info.id, sessionID)?.output).toBe("shutdown output\n")
  })

  test("concurrent kill requests share a termination attempt and keep a still-running shell registered", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    vi.spyOn(ProcessRegistry, "register").mockResolvedValue(undefined)
    vi.spyOn(ProcessRegistry, "unregister").mockResolvedValue(undefined)
    const killTree = vi.spyOn(Shell, "killTree").mockResolvedValue(undefined)
    const proc = Object.assign(fakeProc(), { pid: 123 })
    const sessionID = "ses_bg_kill_no_exit"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })

    try {
      const kills = Promise.allSettled([
        BackgroundShell.kill(info.id, sessionID),
        BackgroundShell.kill(info.id, sessionID),
      ])
      await vi.advanceTimersByTimeAsync(1000)
      expect(await kills).toEqual([
        { status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("did not exit") }) },
        { status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("did not exit") }) },
      ])
      expect(killTree).toHaveBeenCalledTimes(1)
      expect(BackgroundShell.get(info.id, sessionID)).toMatchObject({ status: "running", outputStatus: "complete" })
    } finally {
      Object.assign(proc, { exitCode: 0 })
      proc.emit("exit", 0, null)
      proc.emit("close", 0, null)
    }
    expect(BackgroundShell.get(info.id, sessionID)?.status).toBe("completed")
  })

  test("kill observes an exit delivered after the drain timer wins the race", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate"] })
    vi.spyOn(ProcessRegistry, "register").mockResolvedValue(undefined)
    vi.spyOn(ProcessRegistry, "unregister").mockResolvedValue(undefined)
    const killTree = vi.spyOn(Shell, "killTree").mockResolvedValue(undefined)
    const proc = Object.assign(fakeProc(), { pid: 123 })
    const sessionID = "ses_bg_kill_drain_timeout"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })

    const kill = BackgroundShell.kill(info.id, sessionID)
    // Let terminate reach the drain race and register its timer.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    // The timer wins; flush the microtasks that follow the timer callback so
    // terminate reaches its post-timeout yield while the process events are
    // still queued (delivered on the next loop turn, after the timer phase).
    vi.advanceTimersByTime(BASH_PIPE_DRAIN_MS)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    Object.assign(proc, { exitCode: 0 })
    proc.emit("exit", 0, null)
    proc.emit("close", 0, null)
    await vi.advanceTimersByTimeAsync(0)

    expect(await kill).toMatchObject({ status: "killed", exitCode: 0 })
    expect(killTree).toHaveBeenCalledTimes(1)
  })

  test("session cleanup keeps shells that did not exit and still cleans up other shells", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    vi.spyOn(ProcessRegistry, "register").mockResolvedValue(undefined)
    const unregister = vi.spyOn(ProcessRegistry, "unregister").mockResolvedValue(undefined)
    const stuck = Object.assign(fakeProc(), { pid: 123 })
    const stopped = Object.assign(fakeProc(), { pid: 124 })
    vi.spyOn(Shell, "killTree").mockImplementation(async (proc) => {
      if (proc === stopped) stopped.emit("close", null, "SIGTERM")
    })
    const sessionID = "ses_bg_cleanup_no_exit"
    const first = BackgroundShell.register({ sessionID, command: "noop", description: "stuck", proc: stuck })
    const second = BackgroundShell.register({ sessionID, command: "noop", description: "stopped", proc: stopped })

    try {
      const cleanup = Promise.allSettled([BackgroundShell.killForSession(sessionID)])
      await vi.advanceTimersByTimeAsync(1000)
      expect(await cleanup).toEqual([{ status: "rejected", reason: expect.any(Error) }])
      expect(BackgroundShell.get(first.id, sessionID)?.status).toBe("running")
      expect(BackgroundShell.get(second.id, sessionID)).toBeUndefined()
      expect(unregister.mock.calls).toEqual([[stopped.pid, "shell"]])
    } finally {
      stuck.emit("close", null, "SIGTERM")
    }
  })

  test("process errors after spawn do not record a false exit", () => {
    vi.spyOn(ProcessRegistry, "register").mockResolvedValue(undefined)
    const unregister = vi.spyOn(ProcessRegistry, "unregister").mockResolvedValue(undefined)
    const proc = Object.assign(fakeProc(), { pid: 125 })
    const sessionID = "ses_bg_process_error"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })
    try {
      proc.emit("error", new Error("failed to send signal"))
      expect(BackgroundShell.get(info.id, sessionID)?.status).toBe("running")
      expect(unregister).not.toHaveBeenCalled()
      proc.emit("error", new Error("failed again"))
    } finally {
      Object.assign(proc, { exitCode: 0 })
      proc.emit("close", 0, null)
    }
    expect(BackgroundShell.read(info.id, sessionID)).toMatchObject({
      info: { status: "completed" },
      output: expect.stringContaining("failed again"),
    })
    expect(unregister).toHaveBeenCalledOnce()
  })

  test.each(["completion", "incremental read"] as const)(
    "waiting for %s preserves the replay buffer for the first output observer",
    async (mode) => {
      const proc = fakeProc()
      const sessionID = "ses_bg_passive_observer"
      const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })
      const stdout = proc.stdout as unknown as EventEmitter
      stdout.emit("data", Buffer.from("early line\n"))
      expect(BackgroundShell.read(info.id, sessionID)?.output).toBe("early line\n")

      const waiting =
        mode === "completion"
          ? BackgroundShell.waitForCompletion(sessionID)
          : BackgroundShell.waitAndRead(info.id, sessionID, { timeoutMs: 2000 })
      stdout.emit("data", Buffer.from("next line\n"))
      const observed = vi.fn()
      BackgroundShell.observe(info.id, sessionID, { onOutput: observed })
      proc.emit("close", 0, null)
      await waiting

      expect(observed.mock.calls).toEqual([
        ["stdout", "early line\n"],
        ["stdout", "next line\n"],
      ])
    },
  )

  test("reports incomplete output if a descendant holds the pipe open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] })
    const stdout = new PassThrough()
    const proc = Object.assign(fakeProc(), { stdout, stderr: null, exitCode: 0 })
    const sessionID = "ses_bg_pipe_held"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })
    stdout.once("close", () => proc.emit("close", 0, null))
    stdout.write("captured\n")
    stdout.write(Buffer.from([0xe2, 0x82]))

    proc.emit("exit", 0, null)
    await vi.advanceTimersByTimeAsync(1000)

    expect(BackgroundShell.read(info.id, sessionID)).toMatchObject({
      info: { status: "completed", outputStatus: "dropped" },
      output: "captured\n",
      dropped: true,
    })
  })

  test("flushes the normally ended stdout decoder when stderr hits the drain cutoff", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const proc = Object.assign(fakeProc(), { stdout, stderr, exitCode: 0 })
    const sessionID = "ses_bg_stderr_held"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })
    stderr.once("close", () => proc.emit("close", 0, null))
    const stdoutEnded = new Promise<void>((resolve) => stdout.once("end", resolve))
    stdout.end(Buffer.from([0xe2, 0x82]))
    await stdoutEnded
    stderr.write(Buffer.from([0xe2, 0x82]))
    proc.emit("exit", 0, null)
    await vi.advanceTimersByTimeAsync(1000)

    expect(BackgroundShell.read(info.id, sessionID)).toMatchObject({ output: "\ufffd", dropped: true })
  })

  test("clears the stdin flush timer when a write completes synchronously", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const stdin = new PassThrough()
    vi.spyOn(stdin, "write").mockImplementation((_data, ...args: unknown[]) => {
      const callback = args.at(-1)
      if (typeof callback === "function") callback(null)
      return true
    })
    const proc = Object.assign(fakeProc(), { stdin })
    const sessionID = "ses_bg_synchronous_write"
    const info = BackgroundShell.register({ sessionID, command: "noop", description: "fake", proc })

    expect(await BackgroundShell.write(info.id, sessionID, "input", {})).toMatchObject({ pending: false })
    expect(vi.getTimerCount()).toBe(0)
  })

  test("waitAndRead abort rejects without consuming later output", async () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({
      sessionID: "ses_bg_wait_abort",
      command: "noop",
      description: "fake",
      proc,
    })
    const controller = new AbortController()
    const pending = BackgroundShell.waitAndRead(info.id, "ses_bg_wait_abort", {
      timeoutMs: 5_000,
      signal: controller.signal,
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
    ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("after-abort\n"))
    const later = BackgroundShell.read(info.id, "ses_bg_wait_abort")
    expect(later?.output).toContain("after-abort")
  })

  test("waitForCompletion resolves on close and rejects on abort", async () => {
    const sessionID = "ses_bg_wait_completion"
    const first = fakeProc()
    const second = fakeProc()
    BackgroundShell.register({ sessionID, command: "noop", description: "first", proc: first })
    BackgroundShell.register({ sessionID, command: "noop", description: "second", proc: second })

    let settled = false
    const completion = BackgroundShell.waitForCompletion(sessionID).then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    ;(first as unknown as EventEmitter).emit("close")
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    ;(second as unknown as EventEmitter).emit("close")
    await completion
    expect(settled).toBe(true)

    // A shell that already finished before the wait started is not waited on.
    const finished = fakeProc()
    BackgroundShell.register({ sessionID, command: "noop", description: "finished", proc: finished })
    ;(finished as unknown as EventEmitter).emit("close")
    await expect(BackgroundShell.waitForCompletion(sessionID)).resolves.toBe("completed")

    // Abort rejects and releases the observer: the later close must not
    // re-settle the rejected wait or throw.
    const pending = fakeProc()
    BackgroundShell.register({ sessionID, command: "noop", description: "pending", proc: pending })
    const controller = new AbortController()
    const aborted = BackgroundShell.waitForCompletion(sessionID, { signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" })
    ;(pending as unknown as EventEmitter).emit("close")

    await expect(BackgroundShell.waitForCompletion(sessionID)).resolves.toBe("completed")
    await expect(BackgroundShell.waitForCompletion("ses_bg_wait_completion_none")).resolves.toBe("completed")
  })

  test("waitForCompletion ignores persistent shells and reports timeout", async () => {
    const sessionID = "ses_bg_wait_persistent"
    const persistentProc = fakeProc()
    const persistent = BackgroundShell.register({
      sessionID,
      command: "tail -f log",
      description: "persistent",
      proc: persistentProc,
    })
    BackgroundShell.markPersistent(persistent.id, sessionID)
    expect(BackgroundShell.get(persistent.id, sessionID)?.persistent).toBe(true)

    // A persistent shell is expected to keep running, so it must not make the
    // wait block; the wait resolves immediately with no completable work.
    await expect(BackgroundShell.waitForCompletion(sessionID)).resolves.toBe("completed")
    expect(BackgroundShell.get(persistent.id)?.status).toBe("running")

    const runningProc = fakeProc()
    BackgroundShell.register({ sessionID, command: "sleep 60", description: "running", proc: runningProc })

    // A bounded wait reports timeout instead of hanging and releases its
    // observers, so a later close cannot re-settle the returned result.
    await expect(BackgroundShell.waitForCompletion(sessionID, { timeoutMs: 20 })).resolves.toBe("timeout")

    const controller = new AbortController()
    const aborted = BackgroundShell.waitForCompletion(sessionID, { signal: controller.signal })
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" })
    ;(runningProc as unknown as EventEmitter).emit("close")
  })

  test("multi-byte UTF-8 characters split across chunks are not corrupted", () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({ sessionID: "ses_bg_utf8", command: "noop", description: "fake", proc })
    const bytes = Buffer.from("héllo", "utf8")
    ;(proc.stdout as unknown as EventEmitter).emit("data", bytes.subarray(0, 2))
    ;(proc.stdout as unknown as EventEmitter).emit("data", bytes.subarray(2))
    const read = BackgroundShell.read(info.id, "ses_bg_utf8")
    expect(read!.output).toBe("héllo")
  })

  test("observer backlog preserves stdout and stderr boundaries", () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({
      sessionID: "ses_bg_observer",
      command: "noop",
      description: "fake",
      proc,
    })
    ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("stdout-part"))
    ;(proc.stderr as unknown as EventEmitter).emit("data", Buffer.from("stderr-part"))

    const chunks: Array<{ stream: BackgroundShell.OutputStream; text: string }> = []
    const unsubscribe = BackgroundShell.observe(info.id, "ses_bg_observer", {
      onOutput: (stream, text) => chunks.push({ stream, text }),
    })

    expect(chunks).toEqual([
      { stream: "stdout", text: "stdout-part" },
      { stream: "stderr", text: "stderr-part" },
    ])
    unsubscribe?.()
  })

  test("evicts oldest unread finished shells beyond the retention cap", () => {
    const ids: string[] = []
    for (let i = 0; i < 20; i++) {
      const proc = fakeProc()
      const info = BackgroundShell.register({
        sessionID: "ses_bg_evict",
        command: `noop ${i}`,
        description: "fake",
        proc,
      })
      ids.push(info.id)
      ;(proc as unknown as EventEmitter).emit("close")
    }
    const proc = fakeProc()
    BackgroundShell.register({ sessionID: "ses_bg_evict", command: "trigger", description: "fake", proc })
    const remaining = BackgroundShell.list("ses_bg_evict")
    const finished = remaining.filter((s) => s.status !== "running")
    expect(finished.length).toBeLessThanOrEqual(16)
    // The oldest finished shells were evicted, the newest retained.
    expect(remaining.some((s) => s.id === ids[0])).toBe(false)
    expect(remaining.some((s) => s.id === ids[19])).toBe(true)
  })

  test("unread output is capped and marked dropped", () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({ sessionID: "ses_bg_buf", command: "noop", description: "fake", proc })
    ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("x".repeat(3 * 1024 * 1024)))
    const read = BackgroundShell.read(info.id, "ses_bg_buf")
    expect(read).toBeDefined()
    expect(read!.dropped).toBe(true)
    expect(read!.output.length).toBeLessThanOrEqual(2 * 1024 * 1024)
  })

  test("many sessions retain bounded disk, metadata and observer replay", () => {
    const ids: string[] = []
    const payload = Buffer.from("x".repeat(1024 * 1024))
    for (let i = 0; i < 70; i++) {
      const proc = fakeProc()
      const info = BackgroundShell.register({ sessionID: `session_${i}`, command: "noop", description: "fake", proc })
      ids.push(info.id)
      ;(proc.stdout as unknown as EventEmitter).emit("data", payload)
      ;(proc as unknown as EventEmitter).emit("close")
      const stats = BackgroundShell.retentionStatsForTests()
      expect(stats.reservedBytes).toBeLessThanOrEqual(64 * 1024 * 1024)
      expect(stats.observerBytes).toBeLessThanOrEqual(2 * 1024 * 1024)
    }
    expect(BackgroundShell.list()).toHaveLength(64)
    expect(BackgroundShell.get(ids[0])).toBeUndefined()
    expect(BackgroundShell.read(ids[6])?.info.outputStatus).toBe("expired")
    const latest = BackgroundShell.read(ids[69])!
    expect(latest.output).toBe(payload.toString())
    expect(latest.info.outputStatus).toBe("complete")
  })

  test("global active admission does not evict running shells", () => {
    for (let i = 0; i < 32; i++) {
      const proc = fakeProc()
      BackgroundShell.register({ sessionID: `active_${i}`, command: "noop", description: "fake", proc })
      ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("active output"))
    }
    expect(() => BackgroundShell.assertCapacity("another")).toThrow(/32 per process/)
    expect(BackgroundShell.list()).toHaveLength(32)
    for (const info of BackgroundShell.list()) {
      expect(info.status).toBe("running")
      expect(info.outputStatus).toBe("complete")
    }
  })

  test("idle timer expires finished output and backlog without touching running ownership", () => {
    vi.useFakeTimers()
    const finishedProc = fakeProc()
    const finished = BackgroundShell.register({
      sessionID: "expired",
      command: "noop",
      description: "fake",
      proc: finishedProc,
    })
    ;(finishedProc.stdout as unknown as EventEmitter).emit("data", Buffer.from("old proof"))
    ;(finishedProc as unknown as EventEmitter).emit("close")
    const activeProc = fakeProc()
    const active = BackgroundShell.register({
      sessionID: "active",
      command: "noop",
      description: "fake",
      proc: activeProc,
    })
    ;(activeProc.stdout as unknown as EventEmitter).emit("data", Buffer.from("live proof"))
    vi.advanceTimersByTime(31 * 60 * 1000)
    const expired = BackgroundShell.read(finished.id, "expired")!
    expect(expired.output).toBe("")
    expect(expired.dropped).toBe(true)
    expect(expired.info.outputStatus).toBe("expired")
    expect(BackgroundShell.get(active.id)?.status).toBe("running")
    expect(BackgroundShell.read(active.id)?.output).toBe("live proof")
  })

  test("observer replay bounds records and Unicode bytes with a single visible notice", () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({ sessionID: "observer_limits", command: "noop", description: "fake", proc })
    for (let i = 0; i < 200; i++) (proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("é"))
    expect(BackgroundShell.retentionStatsForTests().observerRecords).toBe(128)
    const output: string[] = []
    const exits: BackgroundShell.Info[] = []
    const unsubscribe = BackgroundShell.observe(info.id, "observer_limits", {
      onOutput: (_, text) => output.push(text),
      onExit: (value) => exits.push(value),
    })
    expect(output.slice(0, 128).join("")).toBe("é".repeat(128))
    expect(output[128]).toContain("replay truncated or expired")
    ;(proc.stderr as unknown as EventEmitter).emit("data", Buffer.from("live"))
    ;(proc as unknown as EventEmitter).emit("close")
    expect(output.at(-1)).toBe("live")
    expect(exits).toHaveLength(1)
    unsubscribe?.()
    const second = vi.fn()
    BackgroundShell.observe(info.id, "observer_limits", { onOutput: second })
    expect(second).not.toHaveBeenCalled()
    expect(BackgroundShell.read(info.id)?.output).toBe("é".repeat(200) + "live")
  })

  test("cross-session reads and observers do not consume private output; removal cleans disk", async () => {
    const proc = fakeProc()
    const info = BackgroundShell.register({ sessionID: "owner", command: "noop", description: "fake", proc })
    ;(proc.stdout as unknown as EventEmitter).emit("data", Buffer.from("private proof"))
    ;(proc as unknown as EventEmitter).emit("close")
    const directory = BackgroundShell.retentionStatsForTests().directory!
    expect(BackgroundShell.read(info.id, "other")).toBeUndefined()
    expect(BackgroundShell.observe(info.id, "other", { onOutput: vi.fn() })).toBeUndefined()
    await BackgroundShell.killForSession("other")
    expect(fs.existsSync(directory)).toBe(true)
    await BackgroundShell.killForSession("owner")
    expect(fs.existsSync(directory)).toBe(false)
    expect(BackgroundShell.retentionStatsForTests().observerBytes).toBe(0)
  })

  test("metadata previews are byte bounded and disclose truncation", () => {
    const info = BackgroundShell.register({
      sessionID: "previews",
      command: "é".repeat(20_000),
      description: "🦊".repeat(1000),
      proc: fakeProc(),
    })
    expect(Buffer.byteLength(info.command)).toBeLessThanOrEqual(8192)
    expect(Buffer.byteLength(info.description)).toBeLessThanOrEqual(1024)
    expect(info.command + info.description).not.toContain("�")
    expect(info.metadataTruncated).toBe(true)
  })
})
