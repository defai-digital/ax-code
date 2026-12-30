import { spawn, type ChildProcess } from "child_process"
import { createRequire } from "module"
import path from "path"
import fs from "fs/promises"
import { existsSync } from "fs"
import type { Readable } from "node:stream"
import { check, list, pick, root } from "./test-group"
import { writeCoverageArtifacts } from "./test-coverage"
import { prepareTestNative } from "./test-native"
import { mapWithConcurrency as mapConcurrent } from "../src/util/concurrency"

export type Result = {
  code: number
  file: string
  artifacts?: string[]
  artifactResults?: Array<{ file: string; code: number }>
  ignored: number
  coverageDir?: string
  stats: {
    tests: number
    failures: number
    skipped: number
    time: number
  }
}

type ShardCoverage = {
  blobFile: string
  reportsDirectory: string
}

const harmlessEffectInterrupt = "All fibers interrupted without error"
const testingReports = path.resolve(root, "../../.internal/reports/testing")
const EXIT_PIPE_DRAIN_MS = 250

// Resolve the vitest CLI from the installed package (its ./vitest.mjs bin is not
// exposed via "exports"). Spawned with the current node so CI runs Bun-free.
function vitestCli() {
  const require = createRequire(import.meta.url)
  return path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs")
}

function arg(name: string) {
  const idx = process.argv.indexOf(name)
  if (idx === -1) return
  return process.argv[idx + 1]
}

function flag(name: string) {
  return process.argv.includes(name)
}

export function resolveTestCIGroup(argv = process.argv.slice(2)) {
  const args = argv[0] === "--" ? argv.slice(1) : argv
  const group = args[0]
  if (!group || group.startsWith("-")) return "deterministic"
  return group
}

function parseInteger(value: string) {
  const parsed = /^[+-]?\d+$/.test(value.trim()) ? Number(value) : NaN
  return Number.isSafeInteger(parsed) ? parsed : NaN
}

export function num(name: string, fallback = 0) {
  const value = arg(name)
  if (!value) return fallback
  const parsed = parseInteger(value)
  if (Number.isNaN(parsed) || parsed < 0) throw new Error(`Invalid value for ${name}: ${value}`)
  return parsed
}

export function resolveRerunOnFail(input: {
  flagValue: string | undefined
  githubActions: string | undefined
  group?: string
}) {
  if (input.group === "runtime-contract" || input.group === "integration") return 0
  if (input.flagValue != null && input.flagValue !== "") {
    const parsed = parseInteger(input.flagValue)
    if (Number.isNaN(parsed) || parsed < 0) {
      throw new Error(`Invalid value for --rerun-on-fail: ${input.flagValue}`)
    }
    return parsed
  }
  // Last-run-wins already greens a passing retry. Default one retry on GitHub
  // Actions so a single flake does not fail the required job; local runs stay
  // fail-fast unless `--rerun-on-fail` is passed.
  return input.githubActions === "true" ? 1 : 0
}

export function shardFiles(files: string[], size: number) {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error(`Shard size must be a positive integer: ${size}`)
  const shards: string[][] = []
  for (let index = 0; index < files.length; index += size) shards.push(files.slice(index, index + size))
  return shards
}

export function resolveMatrixShard(input: { indexValue: string | undefined; countValue: string | undefined }) {
  const hasIndex = input.indexValue != null && input.indexValue !== ""
  const hasCount = input.countValue != null && input.countValue !== ""
  if (!hasIndex && !hasCount) return
  if (!hasIndex || !hasCount) {
    throw new Error("AX_TEST_SHARD_INDEX and AX_TEST_SHARD_COUNT must be set together")
  }
  const count = parseInteger(input.countValue!)
  const index = parseInteger(input.indexValue!)
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`Invalid value for AX_TEST_SHARD_COUNT: ${input.countValue}`)
  }
  if (!Number.isSafeInteger(index) || index < 1 || index > count) {
    throw new Error(`Invalid value for AX_TEST_SHARD_INDEX: ${input.indexValue}`)
  }
  return { index, count }
}

export function pickMatrixShard<T>(files: T[], index: number, count: number) {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`Matrix shard count must be a positive integer: ${count}`)
  }
  if (!Number.isSafeInteger(index) || index < 1 || index > count) {
    throw new Error(`Matrix shard index must be between 1 and ${count}: ${index}`)
  }
  return files.filter((_, fileIndex) => fileIndex % count === index - 1)
}

export function resolveCoverageEnabled(input: {
  coverageFlag: boolean
  githubActions: string | undefined
  forceCoverage: string | undefined
}) {
  if (!input.coverageFlag) return false
  // Required GitHub jobs still pass `--coverage`. V8 instrumentation is what
  // forced workers=1 and serial shards on main. Opt back in with AX_TEST_COVERAGE=1.
  if (input.githubActions === "true" && input.forceCoverage !== "1") return false
  return true
}

function coverageOn() {
  return resolveCoverageEnabled({
    coverageFlag: flag("--coverage"),
    githubActions: process.env.GITHUB_ACTIONS,
    forceCoverage: process.env.AX_TEST_COVERAGE,
  })
}

export function resolveShardConcurrency(input: {
  envValue: string | undefined
  coverage: boolean
  shardCount: number
}) {
  if (input.envValue != null && input.envValue !== "") {
    const parsed = parseInteger(input.envValue)
    if (Number.isNaN(parsed) || parsed < 1) {
      throw new Error(`Invalid value for AX_TEST_SHARD_CONCURRENCY: ${input.envValue}`)
    }
    return parsed
  }
  if (input.shardCount <= 1) return 1
  // V8 coverage keeps a large instrumented graph in each Vitest process.
  // Overlapping those shards on one runner is what forced workers=1 on main.
  if (input.coverage) return 1
  return 2
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error(`Concurrency must be a positive integer: ${concurrency}`)
  }
  return mapConcurrent(items, concurrency, mapper)
}

function attrs(text: string) {
  return Object.fromEntries(Array.from(text.matchAll(/(\w+)="([^"]*)"/g)).map((part) => [part[1], part[2]]))
}

function reportCount(value: string | undefined, fallback: number) {
  const parsed = value === undefined ? NaN : parseInteger(value)
  return Number.isNaN(parsed) || parsed < 0 ? fallback : parsed
}

export async function parseJUnit(file: string) {
  if (!existsSync(file)) {
    return { tests: 0, failures: 0, skipped: 0, time: 0, ignored: 0 }
  }
  // A non-whitespace separator cannot join tag fragments or terminate a tag name.
  const text = (await fs.readFile(file, "utf8")).replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "#")
  const rootTag = text.match(/<(testsuites|testsuite)(?=[\s>])([^>]*)>/)
  const data = rootTag ? attrs(rootTag[2] ?? "") : {}
  const tests = reportCount(data.tests, text.match(/<testcase(?=[\s/>])/g)?.length ?? 0)
  const errorTags = [...text.matchAll(/<error(?=[\s/>])([^>]*)>/g)]
  const failureCount = reportCount(data.failures, text.match(/<failure(?=[\s/>])/g)?.length ?? 0)
  const errorCount = reportCount(data.errors, errorTags.length)
  const failures = failureCount + errorCount
  const skipped = reportCount(data.skipped, text.match(/<skipped(?=[\s/>])/g)?.length ?? 0)
  const time = Number.parseFloat(data.time ?? "") || 0
  const ignored =
    failureCount === 0 &&
    errorCount === 1 &&
    errorTags.length === 1 &&
    attrs(errorTags[0]![1]!).message === harmlessEffectInterrupt
      ? 1
      : 0
  return { tests, failures: Math.max(0, failures - ignored), skipped, time, ignored }
}

export function resolveRunExitCode(
  code: number,
  stats: { tests: number; skipped: number; failures: number; ignored: number },
) {
  // Missing reports, empty collections, and entirely skipped suites provide no
  // executed-test evidence, even if the child happens to exit successfully.
  if (stats.tests <= stats.skipped || stats.failures > 0) return code || 1
  return code === 1 && stats.ignored > 0 ? 0 : code
}

// Mirror a child stream to a writer while capturing its text.
function tee(stream: Readable | null, writer: NodeJS.WriteStream): Promise<string> {
  if (!stream) return Promise.resolve("")
  return new Promise((resolve) => {
    let text = ""
    stream.setEncoding("utf8")
    stream.on("data", (chunk: string) => {
      if (!writer.destroyed) writer.write(chunk)
      text += chunk
    })
    const finish = () => resolve(text)
    stream.once("end", finish)
    stream.once("close", finish)
    stream.once("error", finish)
  })
}

async function collectChild(proc: ChildProcess) {
  const output = Promise.all([tee(proc.stdout, process.stdout), tee(proc.stderr, process.stderr)])
  const exit = await new Promise<{ code: number; signal?: string; error?: string }>((resolve) => {
    proc.once("exit", (code, signal) => resolve({ code: code ?? 1, ...(signal ? { signal } : {}) }))
    proc.once("error", (error) => resolve({ code: 1, error: error.message }))
  })
  // A descendant may still hold the pipes after Vitest has exited.
  const timer = setTimeout(() => {
    proc.stdout?.destroy()
    proc.stderr?.destroy()
  }, EXIT_PIPE_DRAIN_MS).unref()
  try {
    const [stdout, stderr] = await output
    return { stdout, stderr, exit }
  } finally {
    clearTimeout(timer)
  }
}

async function run(
  group: string,
  files: string[],
  dir: string,
  run: number,
  coverageDir: string | undefined,
  shard?: number,
  shardCoverage?: ShardCoverage,
) {
  const file = path.join(dir, `${group}-${run}${shard ? `-shard-${shard}` : ""}.xml`)
  // The 30s per-test timeout and setup/preload files come from vitest.config.ts.
  // The exact file set is passed through the config's `include` via AX_TEST_FILES
  // (vitest positional filters can't reliably target an exact set).
  const command = [vitestCli(), "run", "--reporter=default", "--reporter=junit"]
  // This lane measures first-attempt behavior independently of the normal
  // deterministic group's timing-sensitive retry policy.
  if (group === "runtime-contract" || group === "integration") command.push("--retry=0")
  if (shardCoverage) {
    command.push("--reporter=blob", `--outputFile.junit=${file}`, `--outputFile.blob=${shardCoverage.blobFile}`)
  } else {
    command.push(`--outputFile.junit=${file}`)
  }
  const maxWorkers = process.env.AX_TEST_MAX_WORKERS
  if (maxWorkers) {
    command.push(`--maxWorkers=${maxWorkers}`)
  }
  if (coverageDir) {
    command.push(
      "--coverage.enabled",
      "--coverage.provider=v8",
      ...(shardCoverage ? ["--coverage.reporter=json"] : ["--coverage.reporter=text", "--coverage.reporter=lcov"]),
      `--coverage.reportsDirectory=${shardCoverage?.reportsDirectory ?? coverageDir}`,
    )
  }
  // An early exit must never inherit test evidence from a previous run.
  await fs.rm(file, { force: true })
  const started = Date.now()
  const label = `${group} run ${run}${shard ? ` shard ${shard}` : ""}`
  console.log(`Starting ${label}: ${files.length} test files`)
  const proc = spawn(process.execPath, command, {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, AX_TEST_FILES: JSON.stringify(files) },
  })
  const { stdout, stderr, exit } = await collectChild(proc)
  const stats = await parseJUnit(file)
  const resultCode = exit.signal || exit.error ? exit.code : resolveRunExitCode(exit.code, stats)
  const durationMs = Date.now() - started
  const prefix = file.replace(/\.xml$/, "")
  await fs.writeFile(`${prefix}.stdout.log`, stdout)
  await fs.writeFile(`${prefix}.stderr.log`, stderr)
  await fs.writeFile(
    `${prefix}.result.json`,
    JSON.stringify({ files, ...exit, resultCode, durationMs, stats }, null, 2) + "\n",
  )
  if (stats.tests <= stats.skipped) console.error(`${label}: no executed tests in the JUnit report`)
  console.log(`Finished ${label}: exit ${exit.code}, ${stats.failures} failures, ${(durationMs / 1000).toFixed(1)}s`)
  return {
    code: resultCode,
    file,
    ignored: stats.ignored,
    coverageDir,
    stats,
  } satisfies Result
}

async function mergeCoverageReports(blobDir: string, coverageDir: string) {
  const lcovFile = path.join(coverageDir, "lcov.info")
  const command = [
    vitestCli(),
    `--merge-reports=${blobDir}`,
    "--reporter=dot",
    "--coverage.enabled",
    "--coverage.provider=v8",
    "--coverage.reporter=text",
    "--coverage.reporter=lcov",
    `--coverage.reportsDirectory=${coverageDir}`,
  ]
  const proc = spawn(process.execPath, command, {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  })
  const {
    exit: { code },
  } = await collectChild(proc)
  if (code !== 0) throw new Error(`Vitest coverage merge failed with exit code ${code}`)

  if (!existsSync(lcovFile)) throw new Error(`Vitest coverage merge did not create ${lcovFile}`)
}

export function didLastRunFail(runs: Result[]) {
  return (runs.at(-1)?.code ?? 1) !== 0
}

function artifactResults(result: Result) {
  return result.artifactResults ?? (result.artifacts ?? [result.file]).map((file) => ({ file, code: result.code }))
}

export function aggregateRunResults(group: string, run: number, dir: string, results: Result[]): Result {
  if (results.length === 0) throw new Error("Cannot aggregate an empty test run")
  const coverageDirs = new Set(results.flatMap((result) => (result.coverageDir ? [result.coverageDir] : [])))
  if (coverageDirs.size > 1) throw new Error("Test shards wrote to different coverage directories")

  return {
    code: results.some((result) => result.code !== 0) ? 1 : 0,
    file: path.join(dir, `${group}-${run}${results.length > 1 ? "-shards" : ""}.xml`),
    artifacts: results.flatMap((result) => result.artifacts ?? [result.file]),
    artifactResults: results.flatMap(artifactResults),
    ignored: results.reduce((sum, result) => sum + result.ignored, 0),
    coverageDir: coverageDirs.values().next().value,
    stats: results.reduce(
      (sum, result) => ({
        tests: sum.tests + result.stats.tests,
        failures: sum.failures + result.stats.failures,
        skipped: sum.skipped + result.stats.skipped,
        time: sum.time + result.stats.time,
      }),
      { tests: 0, failures: 0, skipped: 0, time: 0 },
    ),
  }
}

function fmt(ms: number) {
  return `${ms.toFixed(2)}s`
}

export function renderSummaryText(group: string, runs: Result[]) {
  const out = [] as string[]
  const first = runs[0]
  const retry = runs.slice(1)
  const flaky = first.code !== 0 && retry.some((run) => run.code === 0)

  out.push(`## ax-code ${group}`)
  out.push("")
  out.push(`- initial: ${first.code === 0 ? "passed" : "failed"}`)
  out.push(`- tests: ${first.stats.tests}`)
  out.push(`- failures: ${first.stats.failures}`)
  out.push(`- skipped: ${first.stats.skipped}`)
  out.push(`- runtime: ${fmt(first.stats.time)}`)
  const final = runs[runs.length - 1]!
  out.push(`- final: ${final.code === 0 ? "passed" : "failed"}`)
  out.push(`- final tests: ${final.stats.tests}`)
  out.push(`- final failures: ${final.stats.failures}`)
  if (retry.length) {
    out.push(`- reruns: ${retry.length}`)
    out.push(`- likely flaky: ${flaky ? "yes" : "no"}`)
  }
  if (runs.some((run) => run.ignored > 0)) {
    out.push(`- ignored harmless errors: ${runs.reduce((sum, run) => sum + run.ignored, 0)}`)
  }
  if (runs.some((run) => run.stats.skipped > 0)) {
    out.push(`- max skipped across runs: ${Math.max(...runs.map((run) => run.stats.skipped))}`)
  }
  out.push("")
  out.push("Artifacts:")
  for (const run of runs) {
    for (const artifact of artifactResults(run)) {
      out.push(`- ${path.basename(artifact.file)} (${artifact.code === 0 ? "passed" : "failed"})`)
    }
  }
  out.push("")
  return out.join("\n")
}

async function summary(group: string, runs: Result[]) {
  const text = renderSummaryText(group, runs)
  console.log(text)
  const file = process.env["GITHUB_STEP_SUMMARY"]
  if (file) {
    const existing = await fs.readFile(file, "utf8").catch(() => "")
    await fs.writeFile(file, `${existing}${text}\n`)
  }
}

async function main() {
  // A caller may close its output pipe while we still owe it test artifacts.
  const handleOutputError = (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error
  }
  process.stdout.on("error", handleOutputError)
  process.stderr.on("error", handleOutputError)
  const group = resolveTestCIGroup()

  const all = await list()
  check(all)
  const matrix = resolveMatrixShard({
    indexValue: process.env.AX_TEST_SHARD_INDEX,
    countValue: process.env.AX_TEST_SHARD_COUNT,
  })
  let files = pick(all, group)
  if (matrix) {
    files = pickMatrixShard(files, matrix.index, matrix.count)
    console.log(`Using GitHub matrix shard ${matrix.index}/${matrix.count}: ${files.length} files`)
  }
  if (files.length === 0) {
    throw new Error(`No tests in group: ${group}; refusing an empty CI run`)
  }
  const coverageDir = coverageOn()
    ? path.resolve(root, arg("--coverage-dir") ?? path.join(testingReports, "coverage"))
    : undefined
  if (flag("--coverage") && !coverageDir) {
    console.log("Skipping V8 coverage on GitHub Actions (set AX_TEST_COVERAGE=1 to enable)")
  }

  const dir = path.resolve(root, arg("--dir") ?? path.join(testingReports, "junit"))
  await fs.mkdir(dir, { recursive: true })

  if (files.some((file) => file.includes("/tui/"))) {
    console.log("Preparing manifest-verified TUI native dependencies before tests")
    process.env.AX_TEST_TUI_NATIVE_CACHE = await prepareTestNative({
      cacheDir: process.env.AX_TEST_TUI_NATIVE_CACHE ?? path.join(testingReports, "native-cache"),
    })
    console.log("TUI native dependencies are ready for offline test workers")
  }

  const shardSize = process.env.AX_TEST_SHARD_SIZE ? parseInteger(process.env.AX_TEST_SHARD_SIZE) : files.length
  const shards = shardFiles(files, shardSize)
  const runPass = async (runNumber: number): Promise<Result> => {
    // Failed shards skip the merge, so clear any previous report before they run.
    if (coverageDir) await fs.rm(path.join(coverageDir, "lcov.info"), { force: true })
    const coverageWorkDir =
      coverageDir && shards.length > 1
        ? await fs.mkdtemp(path.join(dir, `.coverage-${group}-${runNumber}-`))
        : undefined
    const blobDir = coverageWorkDir ? path.join(coverageWorkDir, "blobs") : undefined
    if (blobDir) await fs.mkdir(blobDir, { recursive: true })

    try {
      const concurrency = resolveShardConcurrency({
        envValue: process.env.AX_TEST_SHARD_CONCURRENCY,
        coverage: coverageDir !== undefined,
        shardCount: shards.length,
      })
      if (shards.length > 1) {
        console.log(`Running ${shards.length} ${group} shards with concurrency ${concurrency}`)
      }
      const results = await mapWithConcurrency(shards, concurrency, async (shard, index) => {
        const shardNumber = shards.length > 1 ? index + 1 : undefined
        const shardCoverage = coverageWorkDir
          ? {
              blobFile: path.join(blobDir!, `shard-${shardNumber}.json`),
              reportsDirectory: path.join(coverageWorkDir, `shard-${shardNumber}`),
            }
          : undefined
        return await run(group, shard, dir, runNumber, coverageDir, shardNumber, shardCoverage)
      })

      const result = aggregateRunResults(group, runNumber, dir, results)
      if (blobDir && result.code === 0) await mergeCoverageReports(blobDir, coverageDir!)
      return result
    } finally {
      if (coverageWorkDir) await fs.rm(coverageWorkDir, { recursive: true, force: true })
    }
  }

  const reruns = resolveRerunOnFail({
    group,
    flagValue: arg("--rerun-on-fail"),
    githubActions: process.env.GITHUB_ACTIONS,
  })
  const runs = [] as Result[]
  runs.push(await runPass(1))
  for (let i = 0; i < reruns; i++) {
    if (runs[runs.length - 1]?.code === 0) break
    runs.push(await runPass(i + 2))
  }

  await summary(group, runs)
  const failed = didLastRunFail(runs)
  if (coverageDir && !failed) {
    const lcovFile = path.join(coverageDir, "lcov.info")
    if (!existsSync(lcovFile)) throw new Error(`Coverage was requested but ${lcovFile} was not created`)
    await writeCoverageArtifacts({
      group,
      lcovFile,
      summaryFile: path.resolve(
        root,
        arg("--coverage-summary-out") ?? path.join(testingReports, "coverage-summary.json"),
      ),
      reportFile: path.resolve(root, arg("--coverage-report-out") ?? path.join(testingReports, "coverage-report.md")),
      baselineFile: arg("--coverage-baseline") ? path.resolve(root, arg("--coverage-baseline")!) : undefined,
    })
  }
  if (failed) process.exit(1)
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.main) {
  await main()
}
