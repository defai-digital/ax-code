import { describe, expect, test } from "vitest"
import path from "path"
import { readFile, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { spawn, spawnSync } from "node:child_process"
import { tmpdir } from "../fixture/fixture"
import {
  aggregateRunResults,
  didLastRunFail,
  mapWithConcurrency,
  num,
  parseJUnit,
  pickMatrixShard,
  resolveCoverageEnabled,
  resolveMatrixShard,
  resolveRerunOnFail,
  resolveRunExitCode,
  resolveShardConcurrency,
  resolveTestCIGroup,
  renderSummaryText,
  shardFiles,
} from "../../script/test-ci"

describe("script.test-ci", () => {
  test("missing, empty, skipped-only, or failed reports cannot become a passing process", async () => {
    await using tmp = await tmpdir()
    expect(resolveRunExitCode(0, await parseJUnit(path.join(tmp.path, "missing.xml")))).toBe(1)
    expect(resolveRunExitCode(0, { tests: 0, skipped: 0, failures: 0, ignored: 0 })).toBe(1)
    expect(resolveRunExitCode(0, { tests: 2, skipped: 2, failures: 0, ignored: 0 })).toBe(1)
    expect(resolveRunExitCode(0, { tests: 2, skipped: 0, failures: 1, ignored: 0 })).toBe(1)
    expect(resolveRunExitCode(1, { tests: 2, skipped: 0, failures: 0, ignored: 0 })).toBe(1)
    expect(resolveRunExitCode(0, { tests: 2, skipped: 1, failures: 0, ignored: 0 })).toBe(0)
  })

  test("a process that exits without writing JUnit cannot reuse a passing report", async () => {
    await using tmp = await tmpdir()
    const preload = path.join(tmp.path, "exit-before-vitest.mjs")
    await writeFile(
      preload,
      'import { basename } from "node:path"\nif (basename(process.argv[1] ?? "") === "vitest.mjs") process.exit(0)\n',
    )
    await writeFile(
      path.join(tmp.path, "runtime-contract-1.xml"),
      '<testsuite tests="1" failures="0" errors="0"><testcase name="old result" /></testsuite>',
    )

    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "script/test-ci.ts", "runtime-contract", "--rerun-on-fail", "0", "--dir", tmp.path],
      {
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
      },
    )

    expect(result.error).toBeUndefined()
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1)
    const receipt = JSON.parse(await readFile(path.join(tmp.path, "runtime-contract-1.result.json"), "utf8"))
    expect(receipt).toMatchObject({ code: 0, resultCode: 1, stats: { tests: 0 } })
  })

  test.each(["single worker without coverage", "failed sharded run"])(
    "clears earlier LCOV for a %s",
    async (scenario) => {
      await using tmp = await tmpdir()
      const preload = path.join(tmp.path, "report-without-coverage.mjs")
      const sharded = scenario === "failed sharded run"
      await writeFile(
        preload,
        `
      import { basename } from "node:path"
      import { writeFileSync } from "node:fs"
      if (basename(process.argv[1] ?? "") === "vitest.mjs") {
        const junit = process.argv.find((arg) => arg.startsWith("--outputFile.junit=")).slice("--outputFile.junit=".length)
        writeFileSync(junit, '<testsuite tests="1"><testcase name="ran"/></testsuite>')
        process.exit(${sharded ? 1 : 0})
      }
    `,
      )
      await writeFile(path.join(tmp.path, "lcov.info"), "TN:\nSF:src/index.ts\nDA:1,1\nend_of_record\n")

      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "script/test-ci.ts",
          "runtime-contract",
          "--dir",
          tmp.path,
          "--coverage",
          "--coverage-dir",
          tmp.path,
          "--coverage-summary-out",
          path.join(tmp.path, "coverage.json"),
          "--coverage-report-out",
          path.join(tmp.path, "coverage.md"),
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            AX_TEST_COVERAGE: "1",
            AX_TEST_SHARD_INDEX: "1",
            AX_TEST_SHARD_COUNT: "19",
            AX_TEST_SHARD_SIZE: sharded ? "1" : "",
            NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
          },
        },
      )
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(1)
      await expect(readFile(path.join(tmp.path, "lcov.info"))).rejects.toMatchObject({ code: "ENOENT" })
      if (sharded) expect(result.stdout).toMatch(/Running \d+ runtime-contract shards/)
      else expect(result.stderr).toMatch(/Coverage was requested but .* was not created/)
    },
  )

  test("an exited worker can return its report when a descendant still holds the output pipes", async () => {
    await using tmp = await tmpdir()
    const preload = path.join(tmp.path, "hold-vitest-output.mjs")
    await writeFile(
      preload,
      `
      import { basename } from "node:path"
      import { spawn } from "node:child_process"
      import { writeFileSync } from "node:fs"
      if (basename(process.argv[1] ?? "") === "vitest.mjs") {
        const junit = process.argv.find((arg) => arg.startsWith("--outputFile.junit=")).split("=").slice(1).join("=")
        writeFileSync(junit, '<testsuite tests="1"><testcase name="ran"/></testsuite>')
        const descendant = spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], {
          stdio: ["ignore", "inherit", "inherit"],
        })
        descendant.unref()
        process.stdout.write("worker output before exit\\n", () => process.exit(0))
      }
    `,
    )

    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "script/test-ci.ts", "runtime-contract", "--rerun-on-fail", "0", "--dir", tmp.path],
      {
        encoding: "utf8",
        timeout: 3000,
        env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
      },
    )
    expect(result.error).toBeUndefined()
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(await readFile(path.join(tmp.path, "runtime-contract-1.stdout.log"), "utf8")).toContain(
      "worker output before exit",
    )
  })

  test("workers do not wait for caller stdin and still write artifacts after caller stdout closes", async () => {
    await using tmp = await tmpdir()
    const preload = path.join(tmp.path, "check-vitest-stdio.mjs")
    await writeFile(
      preload,
      `
      import { basename } from "node:path"
      import { writeFileSync } from "node:fs"
      if (basename(process.argv[1] ?? "") === "vitest.mjs") {
        for await (const chunk of process.stdin) throw new Error("Unexpected input: " + chunk)
        const junit = process.argv.find((arg) => arg.startsWith("--outputFile.junit=")).slice("--outputFile.junit=".length)
        writeFileSync(junit, '<testsuite tests="1"><testcase name="ran"/></testsuite>')
        process.stdout.write("captured worker output\\n", () => process.exit(0))
      }
    `,
    )

    const runner = spawn(
      process.execPath,
      ["--import", "tsx", "script/test-ci.ts", "runtime-contract", "--rerun-on-fail", "0", "--dir", tmp.path],
      {
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 5000,
        env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
      },
    )
    runner.stdout.destroy()
    try {
      const exit = await new Promise<number | null>((resolve, reject) => {
        runner.once("error", reject)
        runner.once("close", resolve)
      })
      expect(exit).toBe(0)
      expect(await readFile(path.join(tmp.path, "runtime-contract-1.stdout.log"), "utf8")).toContain(
        "captured worker output",
      )
    } finally {
      runner.stdin.destroy()
    }
  })
  test("never reruns integration contracts even when a caller requests retries", () => {
    expect(resolveRerunOnFail({ group: "integration", flagValue: "2", githubActions: "true" })).toBe(0)
  })

  test("a matrix shard with no tests exits nonzero before starting workers", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "script/test-ci.ts", "deterministic"], {
      cwd: path.resolve(import.meta.dirname, "../.."),
      env: { ...process.env, AX_TEST_SHARD_INDEX: "999999", AX_TEST_SHARD_COUNT: "999999" },
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("refusing an empty CI run")
    expect(result.stdout).not.toContain("Starting deterministic")
  })
  test("never reruns runtime contracts even when CI or a flag requests retries", () => {
    expect(resolveRerunOnFail({ group: "runtime-contract", flagValue: undefined, githubActions: "true" })).toBe(0)
    expect(resolveRerunOnFail({ group: "runtime-contract", flagValue: "2", githubActions: "true" })).toBe(0)
  })

  test("only applies the GitHub Actions retry default when running on GitHub Actions", () => {
    expect(resolveRerunOnFail({ flagValue: undefined, githubActions: "true" })).toBe(1)
    expect(resolveRerunOnFail({ flagValue: undefined, githubActions: "false" })).toBe(0)
    expect(resolveRerunOnFail({ flagValue: "0", githubActions: "true" })).toBe(0)
  })

  test.each(["2files", "2.5", "9007199254740992"])("rejects invalid CI integers %s", (value) => {
    expect(() => resolveRerunOnFail({ flagValue: value, githubActions: undefined })).toThrow("Invalid value")
    expect(() => resolveMatrixShard({ indexValue: "1", countValue: value })).toThrow("Invalid value")
    expect(() => resolveMatrixShard({ indexValue: value, countValue: "4" })).toThrow("Invalid value")
    expect(() => resolveShardConcurrency({ envValue: value, coverage: false, shardCount: 4 })).toThrow("Invalid value")
  })

  test("parses valid non-negative integers and keeps default when option missing", () => {
    const saved = process.argv
    try {
      process.argv = ["bun", "test-ci.ts", "--rerun-on-fail", "2"]
      expect(num("--rerun-on-fail")).toBe(2)
      expect(num("--not-exists", 3)).toBe(3)
      process.argv = ["bun", "test-ci.ts"]
    } finally {
      process.argv = saved
    }
  })

  test("throws on negative rerun value", () => {
    const saved = process.argv
    try {
      process.argv = ["bun", "test-ci.ts", "--rerun-on-fail", "-1"]
      expect(() => num("--rerun-on-fail")).toThrowError("Invalid value for --rerun-on-fail: -1")
    } finally {
      process.argv = saved
    }
  })

  test("splits deterministic files into bounded sequential shards", () => {
    expect(shardFiles(["a", "b", "c", "d", "e"], 2)).toEqual([["a", "b"], ["c", "d"], ["e"]])
    expect(() => shardFiles(["a"], 0)).toThrow("Shard size must be a positive integer")
  })

  test("round-robin matrix shards partition files without overlap or omission", () => {
    const files = ["a", "b", "c", "d", "e"]
    const shards = [1, 2, 3, 4].map((index) => pickMatrixShard(files, index, 4))
    expect(shards).toEqual([["a", "e"], ["b"], ["c"], ["d"]])
    expect(shards.flat().sort()).toEqual(files)
    expect(pickMatrixShard([], 1, 4)).toEqual([])
    expect(() => pickMatrixShard(files, 0, 4)).toThrow("Matrix shard index must be between 1 and 4: 0")
    expect(() => pickMatrixShard(files, 1, 0)).toThrow("Matrix shard count must be a positive integer: 0")
  })

  test("reads GitHub matrix shard env only when both values are present", () => {
    expect(resolveMatrixShard({ indexValue: undefined, countValue: undefined })).toBeUndefined()
    expect(resolveMatrixShard({ indexValue: "", countValue: "" })).toBeUndefined()
    expect(resolveMatrixShard({ indexValue: "2", countValue: "4" })).toEqual({ index: 2, count: 4 })
    expect(() => resolveMatrixShard({ indexValue: "1", countValue: undefined })).toThrow(
      "AX_TEST_SHARD_INDEX and AX_TEST_SHARD_COUNT must be set together",
    )
    expect(() => resolveMatrixShard({ indexValue: undefined, countValue: "4" })).toThrow(
      "AX_TEST_SHARD_INDEX and AX_TEST_SHARD_COUNT must be set together",
    )
    expect(() => resolveMatrixShard({ indexValue: "0", countValue: "4" })).toThrow(
      "Invalid value for AX_TEST_SHARD_INDEX: 0",
    )
    expect(() => resolveMatrixShard({ indexValue: "1", countValue: "0" })).toThrow(
      "Invalid value for AX_TEST_SHARD_COUNT: 0",
    )
  })

  test("skips V8 coverage on GitHub Actions unless AX_TEST_COVERAGE=1", () => {
    expect(resolveCoverageEnabled({ coverageFlag: true, githubActions: "true", forceCoverage: undefined })).toBe(false)
    expect(resolveCoverageEnabled({ coverageFlag: true, githubActions: "true", forceCoverage: "1" })).toBe(true)
    expect(resolveCoverageEnabled({ coverageFlag: true, githubActions: undefined, forceCoverage: undefined })).toBe(
      true,
    )
    expect(resolveCoverageEnabled({ coverageFlag: false, githubActions: "true", forceCoverage: undefined })).toBe(false)
  })

  test("keeps coverage shards serial and overlaps plain shards by default", () => {
    expect(resolveShardConcurrency({ envValue: undefined, coverage: true, shardCount: 35 })).toBe(1)
    expect(resolveShardConcurrency({ envValue: undefined, coverage: false, shardCount: 35 })).toBe(2)
    expect(resolveShardConcurrency({ envValue: undefined, coverage: false, shardCount: 1 })).toBe(1)
    expect(resolveShardConcurrency({ envValue: "4", coverage: true, shardCount: 35 })).toBe(4)
    expect(() => resolveShardConcurrency({ envValue: "0", coverage: false, shardCount: 2 })).toThrow(
      "Invalid value for AX_TEST_SHARD_CONCURRENCY: 0",
    )
  })

  test("mapWithConcurrency preserves input order while overlapping work", async () => {
    const seen: number[] = []
    const results = await mapWithConcurrency([1, 2, 3, 4], 2, async (value) => {
      seen.push(value)
      await new Promise((resolve) => setTimeout(resolve, value === 1 ? 20 : 0))
      return value * 10
    })
    expect(results).toEqual([10, 20, 30, 40])
    expect(seen).toHaveLength(4)
    expect(new Set(seen)).toEqual(new Set([1, 2, 3, 4]))
  })

  test("failed shard scheduling drains active shards before caller cleanup", async () => {
    const active = Promise.withResolvers<void>()
    const failure = new Error("shard failed")
    const started: number[] = []
    let cleaned = false
    let cleanedDuringShard: boolean | undefined
    const result = mapWithConcurrency([0, 1, 2], 2, async (shard) => {
      started.push(shard)
      if (shard === 1) throw failure
      await active.promise
      cleanedDuringShard = cleaned
      return shard
    })
      .finally(() => {
        cleaned = true
      })
      .catch((error) => error)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const cleanedBeforeRelease = cleaned
    active.resolve()
    expect(await result).toBe(failure)
    expect(cleanedBeforeRelease).toBe(false)
    expect(cleanedDuringShard).toBe(false)
    expect(cleaned).toBe(true)
    expect(started).toEqual([0, 1])
  })

  test.each([0, -1, 1.5, NaN, Infinity])("rejects invalid shard concurrency %s before dispatch", async (limit) => {
    let started = false
    await expect(
      mapWithConcurrency([1], limit, async () => {
        started = true
      }),
    ).rejects.toThrow("Concurrency must be a positive integer")
    expect(started).toBe(false)
  })

  test("aggregates shard reports without dropping coverage metadata", () => {
    const results = ["shard-1.xml", "shard-2.xml"].map((file, index) => ({
      code: 0,
      file: `/tmp/${file}`,
      ignored: index,
      coverageDir: "/tmp/coverage",
      stats: { tests: 10, failures: 0, skipped: index, time: 1.25 },
    }))

    const result = aggregateRunResults("deterministic", 1, "/tmp/junit", results)

    expect(result.coverageDir).toBe("/tmp/coverage")
    expect(result.artifacts).toEqual(["/tmp/shard-1.xml", "/tmp/shard-2.xml"])
    expect(result.stats).toEqual({ tests: 20, failures: 0, skipped: 1, time: 2.5 })
    expect(result.ignored).toBe(1)
  })

  test("rejects inconsistent shard coverage directories", () => {
    const result = (coverageDir: string) => ({
      code: 0,
      file: `/tmp/${path.basename(coverageDir)}.xml`,
      ignored: 0,
      coverageDir,
      stats: { tests: 1, failures: 0, skipped: 0, time: 0.1 },
    })

    expect(() => aggregateRunResults("deterministic", 1, "/tmp/junit", [result("/tmp/a"), result("/tmp/b")])).toThrow(
      "Test shards wrote to different coverage directories",
    )
  })

  test("returns zeroed junit metrics when junit xml file is missing", async () => {
    await using tmp = await tmpdir()
    const result = await parseJUnit(path.join(tmp.path, "missing.xml"))

    expect(result).toEqual({ tests: 0, failures: 0, skipped: 0, time: 0, ignored: 0 })
  })

  test("parses junit with harmless effect interruption as ignored error", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(
      junit,
      [
        `<testsuite tests=\"1\" failures=\"0\" errors=\"1\" skipped=\"0\" time=\"1.23\">`,
        `<testcase classname=\"x\" name=\"a\">`,
        `<error message=\"All fibers interrupted without error\">fiber done</error>`,
        "</testcase>",
        "</testsuite>",
      ].join("\n"),
    )

    const result = await parseJUnit(junit)

    expect(result.tests).toBe(1)
    expect(result.failures).toBe(0)
    expect(result.ignored).toBe(1)
    expect(resolveRunExitCode(1, result)).toBe(0)
    expect(resolveRunExitCode(137, result)).toBe(137)
  })

  test("falls back to testcase count when junit root tests attr is missing", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(
      junit,
      [
        '<testsuite skipped="1" time="0.50">',
        '<testcase classname="x" name="ok">',
        "</testcase>",
        '<testcase classname="x" name="also-ok">',
        "</testcase>",
        "</testsuite>",
      ].join("\n"),
    )

    const result = await parseJUnit(junit)

    expect(result.tests).toBe(2)
    expect(result.skipped).toBe(1)
    expect(result.failures).toBe(0)
  })

  test("keeps non-harmless failures from being ignored", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(
      junit,
      [
        `<testsuite tests=\"1\" failures=\"0\" errors=\"1\" skipped=\"0\" time=\"0.50\">`,
        `<testcase classname=\"x\" name=\"a\">`,
        `<error message=\"boom\">stack trace</error>`,
        "</testcase>",
        "</testsuite>",
      ].join("\n"),
    )

    const result = await parseJUnit(junit)

    expect(result.tests).toBe(1)
    expect(result.failures).toBe(1)
    expect(result.ignored).toBe(0)
  })

  test("does not treat a lookalike interruption as harmless", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(
      junit,
      '<testsuite tests="1" failures="0" errors="1"><testcase name="test">' +
        '<error message="Unexpected failure: All fibers interrupted without error">trace</error>' +
        "</testcase></testsuite>",
    )

    const result = await parseJUnit(junit)
    expect(result).toMatchObject({ failures: 1, ignored: 0 })
    expect(resolveRunExitCode(1, result)).toBe(1)
  })

  test("does not join tag fragments across comments or CDATA in malformed reports", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(junit, "<testsuite><test<!-- note -->case/><test<![CDATA[log]]>case/></testsuite>")
    const result = await parseJUnit(junit)
    expect(result.tests).toBe(0)
    expect(resolveRunExitCode(0, result)).toBe(1)
  })

  test("keeps explicit zero totals and ignores element-like text when a total is absent", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    const failure = '<error message="All fibers interrupted without error">example</error>'
    await writeFile(
      junit,
      '<testsuite tests="1" failures="0" errors="0"><testcase name="test">' +
        `<system-out><![CDATA[<skipped/><failure/>${failure}]]></system-out>` +
        "</testcase></testsuite>",
    )
    const result = await parseJUnit(junit)
    expect(result).toMatchObject({ tests: 1, skipped: 0, failures: 0, ignored: 0 })
    expect(resolveRunExitCode(0, result)).toBe(0)

    await writeFile(junit, '<testsuites tests="0"><testsuite><testcase name="fixture"/></testsuite></testsuites>')
    expect(resolveRunExitCode(0, await parseJUnit(junit))).toBe(1)
  })

  test.each([0, 1])("does not excuse an exit with errors=%i and no JUnit error elements", async (errors) => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(
      junit,
      [
        `<testsuite tests="1" failures="0" errors="${errors}">`,
        `<testcase classname="x" name="ok">`,
        `<system-out>All fibers interrupted without error</system-out>`,
        `</testcase>`,
        `</testsuite>`,
      ].join("\n"),
    )

    const result = await parseJUnit(junit)
    expect(result).toMatchObject({ failures: errors, ignored: 0 })
    expect(resolveRunExitCode(1, result)).toBe(1)
  })

  test("renders one-run summary output without rerun sections", () => {
    const summary = renderSummaryText("deterministic", [
      {
        code: 0,
        file: "/tmp/report-1.xml",
        ignored: 0,
        stats: {
          tests: 12,
          failures: 0,
          skipped: 0,
          time: 1.5,
        },
      },
    ])

    expect(summary).toContain("## ax-code deterministic")
    expect(summary).toContain("- initial: passed")
    expect(summary).toContain("- tests: 12")
    expect(summary).toContain("- runtime: 1.50s")
    // `Artifacts:` is a section header (no leading dash) followed by
    // dash-prefixed artifact entries.
    expect(summary).toContain("Artifacts:")
    expect(summary).toContain("- report-1.xml (passed)")
  })

  test("renders rerun summary and ignores/skip highlights", () => {
    const summary = renderSummaryText("recovery", [
      {
        code: 1,
        file: "/tmp/recovery-1.xml",
        ignored: 1,
        stats: {
          tests: 8,
          failures: 0,
          skipped: 2,
          time: 3.25,
        },
      },
      {
        code: 0,
        file: "/tmp/recovery-2.xml",
        ignored: 0,
        stats: {
          tests: 8,
          failures: 0,
          skipped: 0,
          time: 2.75,
        },
      },
    ])

    expect(summary).toContain("- initial: failed")
    expect(summary).toContain("- reruns: 1")
    expect(summary).toContain("- likely flaky: yes")
    expect(summary).toContain("- ignored harmless errors: 1")
    expect(summary).toContain("- max skipped across runs: 2")
    expect(summary).toContain("- recovery-2.xml (passed)")
  })

  test("retries once on GitHub Actions unless --rerun-on-fail is set", () => {
    expect(resolveRerunOnFail({ flagValue: undefined, githubActions: undefined })).toBe(0)
    expect(resolveRerunOnFail({ flagValue: undefined, githubActions: "true" })).toBe(1)
    expect(resolveRerunOnFail({ flagValue: "0", githubActions: "true" })).toBe(0)
    expect(resolveRerunOnFail({ flagValue: "2", githubActions: undefined })).toBe(2)
    expect(() => resolveRerunOnFail({ flagValue: "-1", githubActions: "true" })).toThrowError(
      "Invalid value for --rerun-on-fail: -1",
    )
  })

  test("treats --rerun-on-fail as last-run-wins", () => {
    expect(didLastRunFail([])).toBe(true)
    expect(
      didLastRunFail([
        { code: 1, file: "/tmp/a.xml", ignored: 0, stats: { tests: 1, failures: 0, skipped: 0, time: 1 } },
        { code: 0, file: "/tmp/b.xml", ignored: 0, stats: { tests: 1, failures: 0, skipped: 0, time: 1 } },
      ]),
    ).toBe(false)
    expect(
      didLastRunFail([
        { code: 1, file: "/tmp/a.xml", ignored: 0, stats: { tests: 1, failures: 0, skipped: 0, time: 1 } },
        { code: 1, file: "/tmp/b.xml", ignored: 0, stats: { tests: 1, failures: 1, skipped: 0, time: 1 } },
      ]),
    ).toBe(true)
  })

  test("defaults to deterministic when no positional group is provided", () => {
    expect(resolveTestCIGroup()).toBe("deterministic")
    expect(resolveTestCIGroup(["--dir", "../../.internal/reports/testing/junit"])).toBe("deterministic")
    expect(resolveTestCIGroup(["--", "--dir", "../../.internal/reports/testing/junit"])).toBe("deterministic")
  })

  test("defaults to deterministic when positional group is empty", () => {
    expect(resolveTestCIGroup(["", "recovery"])).toBe("deterministic")
  })

  test("uses the first positional group when provided", () => {
    expect(resolveTestCIGroup(["deterministic"])).toBe("deterministic")
    expect(resolveTestCIGroup(["recovery", "--rerun-on-fail", "1"])).toBe("recovery")
    expect(resolveTestCIGroup(["--", "recovery", "--rerun-on-fail", "1"])).toBe("recovery")
  })

  test("falls back to failure tag counts when failures attribute is invalid", async () => {
    await using tmp = await tmpdir()
    const junit = path.join(tmp.path, "report.xml")
    await writeFile(
      junit,
      [
        `<testsuite tests=\"1\" failures=\"oops\" errors=\"0\" skipped=\"0\" time=\"0.10\">`,
        `<testcase classname=\"x\" name=\"a\">`,
        `<failure message=\"assertion failed\">expected</failure>`,
        "</testcase>",
        "</testsuite>",
      ].join("\n"),
    )

    const result = await parseJUnit(junit)

    expect(result.failures).toBe(1)
    expect(result.tests).toBe(1)
  })

  test("handles testsuites root tag while rendering skip maxima", () => {
    const summary = renderSummaryText("native", [
      {
        code: 1,
        file: "/tmp/native-1.xml",
        ignored: 0,
        stats: {
          tests: 4,
          failures: 1,
          skipped: 1,
          time: 0.75,
        },
      },
      {
        code: 1,
        file: "/tmp/native-2.xml",
        ignored: 0,
        stats: {
          tests: 4,
          failures: 2,
          skipped: 0,
          time: 0.45,
        },
      },
    ])

    expect(summary).toContain("- reruns: 1")
    expect(summary).toContain("- likely flaky: no")
    expect(summary).toContain("- max skipped across runs: 1")
    expect(summary).toContain("- native-2.xml (failed)")
  })
})

test("summaries report each shard's status and retain a failed process with passing assertions", () => {
  const result = aggregateRunResults("deterministic", 2, "/tmp/junit", [
    { code: 0, file: "/tmp/pass.xml", ignored: 0, stats: { tests: 4, failures: 0, skipped: 0, time: 1 } },
    { code: 1, file: "/tmp/process-failure.xml", ignored: 0, stats: { tests: 3, failures: 0, skipped: 0, time: 1 } },
  ])
  const summary = renderSummaryText("deterministic", [result])
  expect(summary).toContain("- pass.xml (passed)")
  expect(summary).toContain("- process-failure.xml (failed)")
  expect(summary).toContain("- final: failed")
  expect(summary).toContain("- final failures: 0")
  expect(didLastRunFail([result])).toBe(true)
})
