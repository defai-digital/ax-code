import path from "node:path"
import { fileURLToPath } from "node:url"

export const DETERMINISTIC_SHARD_COUNT = 8

export const DETERMINISTIC_SHARD_NAMES = Array.from(
  { length: DETERMINISTIC_SHARD_COUNT },
  (_, index) => `deterministic (${index + 1}/${DETERMINISTIC_SHARD_COUNT})`,
)

export type CheckRun = {
  name: string
  status: string
  conclusion: string
  completedAt: string
}

export function parseCheckRunTsv(text: string): CheckRun[] {
  const runs: CheckRun[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const [name, status, conclusion, completedAt] = line.split("\t")
    if (!name || !status || completedAt === undefined) continue
    runs.push({ name, status, conclusion: conclusion ?? "", completedAt })
  }
  return runs
}

function latestCheckPassed(runs: readonly CheckRun[], name: string): boolean {
  const matching = runs.filter((run) => run.name === name)
  // A queued attempt may have no start time. It cannot establish success or
  // be reliably ordered ahead of an earlier result.
  if (matching.some((run) => run.completedAt === "")) return false
  const latestAt = matching.reduce((max, run) => (run.completedAt > max ? run.completedAt : max), "")
  return (
    latestAt !== "" &&
    matching
      .filter((run) => run.completedAt === latestAt)
      .every((run) => run.status === "completed" && run.conclusion === "success")
  )
}

export function deterministicSuiteAlreadyPassed(runs: readonly CheckRun[]): boolean {
  return DETERMINISTIC_SHARD_NAMES.every((name) => latestCheckPassed(runs, name))
}

export function runtimeContractAlreadyPassed(runs: readonly CheckRun[]): boolean {
  return latestCheckPassed(runs, "runtime-contract")
}

async function readStdin() {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8")
}

async function main() {
  const text = process.argv.length > 2 ? process.argv.slice(2).join("\n") : await readStdin()
  const runs = parseCheckRunTsv(text)
  console.log(`skip_deterministic=${deterministicSuiteAlreadyPassed(runs)}`)
  console.log(`skip_runtime=${runtimeContractAlreadyPassed(runs)}`)
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  void main()
}
