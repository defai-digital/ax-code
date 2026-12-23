import { expect, test } from "vitest"
import {
  DETERMINISTIC_SHARD_COUNT,
  DETERMINISTIC_SHARD_NAMES,
  deterministicSuiteAlreadyPassed,
  parseCheckRunTsv,
  runtimeContractAlreadyPassed,
  type CheckRun,
} from "./ci-release-deterministic-skip"

function shard(index: number, conclusion: string, completedAt: string, status = "completed"): CheckRun {
  return { name: `deterministic (${index}/${DETERMINISTIC_SHARD_COUNT})`, status, conclusion, completedAt }
}

function green(completedAt = "2026-09-30T20:12:00Z"): CheckRun[] {
  return Array.from({ length: DETERMINISTIC_SHARD_COUNT }, (_, index) => shard(index + 1, "success", completedAt))
}

test("skips when every latest shard succeeded", () => {
  expect(deterministicSuiteAlreadyPassed(green())).toBe(true)
})

test("runs when a shard is missing or not green", () => {
  expect(deterministicSuiteAlreadyPassed([])).toBe(false)
  expect(deterministicSuiteAlreadyPassed(green().slice(0, DETERMINISTIC_SHARD_COUNT - 1))).toBe(false)
  const failed = green()
  failed[2] = shard(3, "failure", "2026-09-30T20:12:00Z")
  expect(deterministicSuiteAlreadyPassed(failed)).toBe(false)
  const running = green()
  running[0] = shard(1, "", "2026-09-30T20:12:00Z", "in_progress")
  expect(deterministicSuiteAlreadyPassed(running)).toBe(false)
})

test("uses the latest attempt for each shard", () => {
  const runs = green("2026-09-30T17:30:00Z")
  runs.push(shard(3, "failure", "2026-09-30T20:12:00Z"))
  expect(deterministicSuiteAlreadyPassed(runs)).toBe(false)
  const recovered = green("2026-09-30T17:30:00Z")
  recovered.push(shard(3, "success", "2026-09-30T20:12:00Z"))
  expect(deterministicSuiteAlreadyPassed(recovered)).toBe(true)
})

test("treats a tied failing attempt as not green", () => {
  const runs = green("2026-09-30T20:12:00Z")
  runs.push(shard(DETERMINISTIC_SHARD_COUNT, "cancelled", "2026-09-30T20:12:00Z"))
  expect(deterministicSuiteAlreadyPassed(runs)).toBe(false)
})

test("ignores unrelated checks and blank lines", () => {
  const runs = [
    ...green(),
    { name: "runtime-contract", status: "completed", conclusion: "failure", completedAt: "2026-09-30T20:13:00Z" },
  ]
  expect(deterministicSuiteAlreadyPassed(runs)).toBe(true)
  const parsed = parseCheckRunTsv(
    [
      "",
      "not-a-run",
      ...DETERMINISTIC_SHARD_NAMES.map((name) => `${name}\tcompleted\tsuccess\t2026-09-30T20:12:00Z`),
    ].join("\n"),
  )
  expect(deterministicSuiteAlreadyPassed(parsed)).toBe(true)
})

test("requires independent runtime-contract evidence for the release", () => {
  const passed: CheckRun = {
    name: "runtime-contract",
    status: "completed",
    conclusion: "success",
    completedAt: "2026-09-30T20:12:00Z",
  }
  expect(runtimeContractAlreadyPassed(green())).toBe(false)
  expect(runtimeContractAlreadyPassed([passed])).toBe(true)
  expect(deterministicSuiteAlreadyPassed([passed])).toBe(false)
  expect(runtimeContractAlreadyPassed([passed, { ...passed, status: "queued", completedAt: "" }])).toBe(false)
  expect(
    runtimeContractAlreadyPassed([
      passed,
      { ...passed, status: "in_progress", conclusion: "", completedAt: "2026-09-30T20:13:00Z" },
    ]),
  ).toBe(false)
})
