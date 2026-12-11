import { spawn } from "child_process"
import { createRequire } from "module"
import path from "path"
import { check, list, pick, root } from "./test-group"

// Resolve the vitest CLI entry from the installed package. vitest's bin
// (./vitest.mjs) isn't exposed via "exports", so resolve the package root and
// join the bin path manually. Spawned with the current node so the runner is
// Bun-free (the per-file timeout lives in vitest.config.ts).
function vitestCli() {
  const require = createRequire(import.meta.url)
  const pkg = require.resolve("vitest/package.json")
  return path.join(path.dirname(pkg), "vitest.mjs")
}

async function main() {
  const name = process.argv[2]
  if (!name) throw new Error("Missing test group")

  const all = await list()
  check(all)
  const next = pick(all, name)
  if (next.length === 0) {
    throw new Error(`No tests in group: ${name}; refusing an empty test run`)
  }

  console.log(`Running ${name} tests (${next.length})`)
  // Pass the exact file list through the config's `include` via AX_TEST_FILES;
  // vitest positional filters can't reliably target an exact set (see config).
  const proc = spawn(
    process.execPath,
    [vitestCli(), "run", ...(["runtime-contract", "integration"].includes(name) ? ["--retry=0"] : [])],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, AX_TEST_FILES: JSON.stringify(next) },
    },
  )
  const code: number = await new Promise((resolve) => {
    proc.on("exit", (value) => resolve(value ?? 1))
    proc.on("error", (error) => {
      console.error(`Could not start Vitest: ${error.message}`)
      resolve(1)
    })
  })
  process.exit(code)
}

await main()
