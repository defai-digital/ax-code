import path from "path"
import { check, ciGroups, list, pick } from "./test-group"
import { exists, readText, writeText } from "./fs-compat"

const risk = {
  bootstrap: ["test/cli/boot.test.ts", "test/cli/smoke.test.ts"],
  sandbox: ["test/isolation/isolation.test.ts", "test/tool/bash.test.ts", "test/permission/next.test.ts"],
  provider: [
    "test/provider/models.test.ts",
    "test/provider/transform.test.ts",
    "test/session/llm.test.ts",
    "test/session/structured-output.test.ts",
    "test/session/structured-output-integration.test.ts",
  ],
  persistence: [
    "test/session/diff-recovery.test.ts",
    "test/session/message-recovery.test.ts",
    "test/session/prompt-flow.test.ts",
    "test/session/prompt-resume.test.ts",
    "test/session/revert-compact.test.ts",
    "test/session/session-recovery.test.ts",
  ],
  migration: ["test/cli/boot.test.ts", "test/storage/json-migration.test.ts"],
} satisfies Record<string, string[]>

async function main() {
  const all = await list()
  check(all)
  const groups = [...ciGroups, "live"].map((group) => ({ group, files: new Set(pick(all, group)) }))
  const miss = Object.values(risk)
    .flat()
    .filter((file) => !all.includes(file))
  if (miss.length) throw new Error(`Missing risk tests:\n${miss.join("\n")}`)

  const out = [] as string[]
  out.push("## ax-code risk map")
  out.push("")
  for (const [name, files] of Object.entries(risk)) {
    const counts = groups.flatMap(({ group, files: members }) => {
      const count = files.filter((file) => members.has(file)).length
      return count ? [`${count} ${group}`] : []
    })
    out.push(`- ${name}: ${files.length} files (${counts.join(", ")})`)
  }
  out.push("")
  out.push("Files:")
  for (const [name, files] of Object.entries(risk)) {
    out.push(`- ${name}: ${files.join(", ")}`)
  }
  out.push("")

  const text = out.join("\n")
  console.log(text)
  const file = process.env["GITHUB_STEP_SUMMARY"]
  if (file) {
    const previous = (await exists(file)) ? await readText(file) : ""
    await writeText(file, `${previous}${text}\n`)
  }

  const target = path.resolve(import.meta.dirname, "../../..", ".internal/reports/testing/test-risk.md")
  await writeText(target, text)
}

await main()
