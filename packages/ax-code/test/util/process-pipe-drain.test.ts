import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { PassThrough } from "node:stream"
import type { ChildProcess } from "node:child_process"
import launch from "cross-spawn"
import { expect, test, vi } from "vitest"
import { tmpdir } from "../fixture/fixture"

vi.mock("cross-spawn", () => ({ default: vi.fn() }))

// This suite mocks cross-spawn for deterministic pipe fixtures. Real-child tests
// opt back into the actual module so they exercise the kernel pipe behavior.
async function useRealSpawn() {
  const actual = await vi.importActual<{ default: typeof launch }>("cross-spawn")
  vi.mocked(launch).mockImplementation(actual.default)
}

test("retains pipe data and natural EOF delivered after the parent exit event", async () => {
  vi.resetModules()
  const { Process } = await import("../../src/util/process")
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdout, stderr }) as unknown as ChildProcess
  vi.mocked(launch).mockReturnValueOnce(child)
  let ended = false
  stdout.once("end", () => {
    ended = true
  })
  const result = Process.run(["delayed-pipe-fixture"])
  child.emit("exit", 0, null)
  setTimeout(() => {
    stdout.end("final output")
    stderr.end("final diagnostic")
    child.emit("close", 0, null)
  }, 10)
  const output = await result
  expect(output.stdout.toString()).toBe("final output")
  expect(output.stderr.toString()).toBe("final diagnostic")
  expect(ended).toBe(true)
  expect(child).toHaveProperty("outputTruncated", false)
})

test("marks forced EOF as incomplete without discarding buffered pipe data", async () => {
  vi.resetModules()
  const { Process } = await import("../../src/util/process")
  vi.useFakeTimers()
  try {
    const stdout = new PassThrough()
    const fixture = Object.assign(new EventEmitter(), { stdout }) as unknown as ChildProcess
    vi.mocked(launch).mockReturnValueOnce(fixture)
    const child = Process.spawn(["inherited-pipe-fixture"], { stdout: "pipe" })
    stdout.write("retained output")
    const drained = Process.drain(stdout)
    child.emit("exit", 0, null)

    await vi.advanceTimersByTimeAsync(100)
    await vi.runOnlyPendingTimersAsync()

    expect((await drained).toString()).toBe("retained output")
    expect(child.outputTruncated).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

test("delivers every buffered line to a slow consumer after the child exits", async () => {
  vi.resetModules()
  const { Process } = await import("../../src/util/process")
  await useRealSpawn()
  try {
    const total = 40_000
    const script = `let s = ""; for (let i = 0; i < ${total}; i++) s += String(i).padStart(5, "0") + "\\n"; process.stdout.write(s)`
    const child = Process.spawn([process.execPath, "-e", script], { stdout: "pipe" })
    const lines: string[] = []
    let remainder = ""
    for await (const chunk of child.stdout! as AsyncIterable<Buffer>) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      remainder += chunk.toString("utf8")
      const parts = remainder.split("\n")
      remainder = parts.pop() ?? ""
      for (const line of parts) lines.push(line)
    }
    if (remainder) lines.push(remainder)
    expect(lines).toHaveLength(total)
    expect(lines[0]).toBe("00000")
    expect(lines[total - 1]).toBe("39999")
    expect(child.outputTruncated).toBe(false)
  } finally {
    vi.mocked(launch).mockReset()
  }
}, 30000)

test("ends promptly when a descendant keeps the pipe open after the child exits", async () => {
  vi.resetModules()
  const { Process } = await import("../../src/util/process")
  await useRealSpawn()
  await using tmp = await tmpdir()
  const pidFile = path.join(tmp.path, "grandchild.pid")
  let grandchildPid: number | undefined
  try {
    const script = `
const { spawn } = require("node:child_process")
const fs = require("node:fs")
const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
  stdio: ["ignore", "inherit", "inherit"],
})
grandchild.unref()
fs.writeFileSync(process.argv[1], String(grandchild.pid))
process.stdout.write("parent output\\n")
`
    const startedAt = Date.now()
    const child = Process.spawn([process.execPath, "-e", script, pidFile], { stdout: "pipe" })
    const output = await Process.drain(child.stdout!)
    const elapsed = Date.now() - startedAt
    expect(output.toString()).toBe("parent output\n")
    expect(child.outputTruncated).toBe(true)
    expect(elapsed).toBeLessThan(2000)
    grandchildPid = Number(await readFile(pidFile, "utf8"))
  } finally {
    vi.mocked(launch).mockReset()
    if (grandchildPid !== undefined && Number.isSafeInteger(grandchildPid) && grandchildPid > 0) {
      try {
        process.kill(grandchildPid, "SIGKILL")
      } catch {
        // The grandchild may already have exited on its own.
      }
    }
  }
}, 15000)

test("unrefs the timeout timer when the child is unref'd", async () => {
  vi.resetModules()
  const { Process } = await import("../../src/util/process")
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() }) as unknown as ChildProcess
  vi.mocked(launch).mockReturnValueOnce(child)
  const timer = { unref: vi.fn() }
  const setTimeoutSpy = vi
    .spyOn(globalThis, "setTimeout")
    .mockReturnValue(timer as unknown as ReturnType<typeof setTimeout>)
  try {
    Process.spawn(["unref-timeout-fixture"], { unref: true, timeout: 30000 })
    expect(timer.unref).toHaveBeenCalledTimes(1)
  } finally {
    setTimeoutSpy.mockRestore()
  }
})
