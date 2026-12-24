import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Process } from "../../../src/util/process"
import { getPlatformEligibility, resetPlatformProbeCacheForTests } from "../../../src/provider/ax-engine/platform"

const darwin = process.platform === "darwin"
type TextResult = Awaited<ReturnType<typeof Process.text>>

function stubProbes(answer: (cmd: string) => { code: number; text: string }): { commands: () => string[] } {
  const commands: string[] = []
  vi.spyOn(Process, "text").mockImplementation(async (cmd: string[]) => {
    commands.push(cmd[0]!)
    return answer(cmd[0]!) as unknown as TextResult
  })
  return { commands: () => [...commands] }
}

beforeEach(() => resetPlatformProbeCacheForTests())
afterEach(() => {
  vi.restoreAllMocks()
  resetPlatformProbeCacheForTests()
})

test.skipIf(!darwin)("a complete platform probe is spawned once per process", async () => {
  const spy = stubProbes((cmd) => ({ code: 0, text: cmd === "sw_vers" ? "15.4\n" : "Apple M3 Max\n" }))
  const first = await getPlatformEligibility()
  const second = await getPlatformEligibility()
  expect(second).toEqual(first)
  expect(spy.commands()).toEqual(["sw_vers", "sysctl"])
})

test.skipIf(!darwin)("a probe that timed out is retried instead of being remembered", async () => {
  let fail = true
  const spy = stubProbes((cmd) =>
    fail ? { code: 124, text: "" } : { code: 0, text: cmd === "sw_vers" ? "15.4\n" : "Apple M3 Max\n" },
  )
  await getPlatformEligibility()
  const failedSpawns = spy.commands().length
  fail = false
  await getPlatformEligibility()
  expect(spy.commands().length).toBeGreaterThan(failedSpawns)
  const settled = spy.commands().length
  await getPlatformEligibility()
  expect(spy.commands().length).toBe(settled)
})
