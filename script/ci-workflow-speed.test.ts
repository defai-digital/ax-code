import { describe, expect, test } from "vitest"
import { DETERMINISTIC_SHARD_COUNT } from "./ci-release-deterministic-skip"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"

const toolchain = readFileSync(".github/actions/setup-ax-code-toolchain/action.yml", "utf8")
const release = readFileSync(".github/workflows/release.yml", "utf8")
const ci = readFileSync(".github/workflows/ax-code-ci.yml", "utf8")
const repoStructure = readFileSync(".github/workflows/repo-structure.yml", "utf8")
const codeql = readFileSync(".github/workflows/codeql.yml", "utf8")
const typescriptNative = readFileSync(".github/workflows/typescript-native.yml", "utf8")

function workflowJob(source: string, name: string) {
  return source.match(new RegExp(`^  ${name}:\\n[\\s\\S]*?(?=^  \\w[\\w-]*:|$(?![\\s\\S]))`, "m"))?.[0]
}

function githubAutomationSources(directory = ".github"): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return githubAutomationSources(target)
    if (!/\.(?:ya?ml|sh)$/.test(entry.name)) return []
    return [readFileSync(target, "utf8")]
  })
}

describe("CI workflow speed policy", () => {
  test("framework CI builds only its own PTY dependency", () => {
    const workflow = readFileSync(".github/workflows/ax-tui.yml", "utf8")
    expect(workflow).toContain("pnpm install --frozen-lockfile --ignore-scripts")
    expect(workflow).toContain("pnpm --dir packages/ax-tui rebuild node-pty")
  })

  test("registry authentication stays scoped to GitHub Packages", () => {
    const npmrc = readFileSync(".npmrc", "utf8")
    expect(npmrc).toContain("@defai-digital:registry=https://npm.pkg.github.com")
    expect(npmrc).not.toContain("_authToken")
    expect(toolchain).toContain("registry-url: https://npm.pkg.github.com")
    expect(toolchain).toContain('scope: "@defai-digital"')
    expect(toolchain).toContain("PACKAGE_READ_TOKEN: ${{ github.token }}")
    expect(toolchain).toContain("umask 077")
    expect(toolchain).toContain("//npm.pkg.github.com/:_authToken=%s")
    expect(toolchain).toContain('"$PACKAGE_READ_TOKEN" > "$config"')
    expect(toolchain).toContain("NPM_CONFIG_USERCONFIG=%s")
    expect(toolchain).not.toContain("NODE_AUTH_TOKEN=%s")
    expect(toolchain).not.toContain("SDK_PACKAGES_TOKEN")
  })

  test("every registry-consuming CI job has effective read-only package access", () => {
    for (const file of readdirSync(".github/workflows").filter((name) => name.endsWith(".yml"))) {
      const workflow = readFileSync(path.join(".github/workflows", file), "utf8")
      const jobsStart = workflow.indexOf("\njobs:")
      const defaults = workflow.slice(0, jobsStart).match(/^permissions:\n((?:  [^\n]+\n)+)/m)?.[1] ?? ""
      const jobs = workflow.slice(jobsStart).split(/(?=^  [A-Za-z_][\w-]*:\n)/m)
      for (const job of jobs) {
        if (!job.includes("uses: ./.github/actions/setup-ax-code-toolchain")) continue
        const permissions = job.match(/^    permissions:\n((?:      [^\n]+\n)+)/m)?.[1] ?? defaults
        expect(permissions, `${file}: ${job.split("\n")[0]}`).toMatch(/^ +packages: read$/m)
      }
    }
  })

  test("native Linux qualification passes scoped package authentication into its container", () => {
    const workflow = readFileSync(".github/workflows/qualify-linux-candidate.yml", "utf8")
    expect(workflow).toContain("packages: read")
    expect(workflow).toContain("PACKAGE_READ_TOKEN: ${{ github.token }}")
    expect(workflow).toContain("umask 077")
    expect(workflow).toContain("trap 'rm -f \"$config\"' EXIT")
    expect(workflow).toContain("-e NPM_CONFIG_USERCONFIG=/run/ax-code-packages.npmrc")
    expect(workflow).toContain('-v "$config:/run/ax-code-packages.npmrc:ro"')
    expect(workflow).not.toContain("SDK_PACKAGES_TOKEN")
    expect(workflow).not.toContain("-e PACKAGE_READ_TOKEN")
  })

  test("AX Code and SDK automation enforce the Node 26 support floor", () => {
    for (const source of githubAutomationSources()) {
      for (const match of source.matchAll(/node-version:\s*["']?(\d+)/g)) {
        expect(Number(match[1])).toBeGreaterThanOrEqual(26)
      }
    }
    expect(toolchain).toContain('default: "26"')
    for (const filename of ["package.json", "packages/ax-code/package.json", "packages/sdk/js/package.json"]) {
      expect(JSON.parse(readFileSync(filename, "utf8")).engines.node).toBe(">=26")
    }
    expect(JSON.parse(readFileSync("package.json", "utf8")).scripts.preinstall).toContain(
      "node script/check-node-version.mjs",
    )
    expect(readFileSync("script/only-allow-pnpm.mjs", "utf8")).toContain("!supportsNodeVersion()")
  })

  test("repository script tests run once in repo-structure, not in ax-code CI", () => {
    expect(ci).not.toContain("pnpm run test:scripts")
    expect(repoStructure).toContain("pnpm run test:scripts")
  })

  test("native evidence rebuilds skip unchanged pull requests and pushes and cache cargo", () => {
    const plan = workflowJob(ci, "evidence-plan")
    const lane = workflowJob(ci, "evidence-native")
    const action = readFileSync(".github/actions/build-evidence-cache/action.yml", "utf8")
    expect(plan).toBeDefined()
    expect(lane).toBeDefined()
    expect(plan).toContain("Decide native evidence rebuild")
    expect(plan).toContain("steps.native.outputs.run")
    expect(plan).toContain('cache: ""')
    expect(plan).toContain("script/ci-native-evidence-needed.ts")
    expect(plan).toContain("Skipping native evidence rebuild")
    expect(plan).toContain('event_name="${{ github.event_name }}"')
    expect(plan).toContain("/compare/${before}...${{ github.sha }}")
    expect(plan).toContain("github.event.pull_request.number")
    expect(plan).not.toContain('if [ "${{ github.event_name }}" != "pull_request" ]; then')
    expect(lane).toContain("needs: evidence-plan")
    expect(lane).toContain("needs.evidence-plan.outputs.run == 'true'")
    expect(lane).not.toContain("Decide native evidence rebuild")
    expect(action).toContain("Swatinem/rust-cache@f13886b937689c021905a6b90929199931d60db1")
    expect(action).toContain("workspaces: crates -> target")
  })

  test("deterministic tests split across GitHub runners with resource limits for private repositories", () => {
    const lane = workflowJob(ci, "deterministic")
    expect(lane).toBeDefined()
    expect(lane).toContain("timeout-minutes: 20")
    const shards = Array.from({ length: DETERMINISTIC_SHARD_COUNT }, (_, index) => index + 1).join(", ")
    expect(lane).toContain(`shard: [${shards}]`)
    expect(lane).toContain("AX_TEST_SHARD_INDEX: ${{ matrix.shard }}")
    expect(lane).toContain(`AX_TEST_SHARD_COUNT: "${DETERMINISTIC_SHARD_COUNT}"`)
    expect(lane).toContain(`name: deterministic (\${{ matrix.shard }}/${DETERMINISTIC_SHARD_COUNT})`)
    expect(lane).toContain("test:ci -- deterministic --rerun-on-fail 0")
    expect(lane).not.toContain("AX_TEST_SHARD_SIZE")
    expect(lane).toContain("AX_TEST_MAX_WORKERS: ${{ github.event.repository.private && '2' || '6' }}")
    expect(lane).toContain("name: ax-code-deterministic-report-${{ matrix.shard }}")
  })

  test("SDK generation, typecheck, and scans stay off the deterministic test runners", () => {
    const lane = workflowJob(ci, "checks")
    expect(lane).toBeDefined()
    expect(lane).toContain("pnpm --dir packages/sdk/js run build")
    expect(lane).toContain("pnpm --dir packages/sdk/js test")
    expect(lane).toContain("pnpm --dir packages/ax-code run typecheck")
    expect(lane).toContain("pnpm run test:extracted-packages")
    expect(lane).not.toContain("test:ci -- deterministic")
  })

  test("CI runs the risk inventory once and builds PTY only in jobs that exercise it", () => {
    expect(ci.match(/pnpm --dir packages\/ax-code run test:risk/g)).toHaveLength(1)
    expect(workflowJob(ci, "checks")).toContain("run test:risk")
    for (const job of ["checks", "deterministic", "runtime-contract", "quarantine"]) {
      const lane = workflowJob(ci, job)
      expect(lane).toContain("pnpm install --frozen-lockfile --ignore-scripts")
      expect(lane).not.toContain("rebuild-node-pty.mjs")
    }
    for (const job of ["integration", "tui-node26-smoke", "windows-snapshot"]) {
      const lane = workflowJob(ci, job)
      expect(lane).toContain("pnpm install --frozen-lockfile --ignore-scripts")
      expect(lane).toContain("rebuild-node-pty.mjs")
    }
    expect(workflowJob(ci, "tui-node26-smoke")).not.toContain("AX_TEST_FILES:")
    expect(workflowJob(ci, "live")).toBeUndefined()
  })

  test("runtime contracts run in a bounded lane with their own report and no retries", () => {
    const lane = workflowJob(ci, "runtime-contract")
    expect(lane).toBeDefined()
    expect(lane).toContain("timeout-minutes: 15")
    expect(lane).toContain('AX_TEST_MAX_WORKERS: "2"')
    expect(lane).toContain('node-version: "26"')
    expect(lane).toContain("test:ci -- runtime-contract --rerun-on-fail 0")
    expect(lane).toContain("name: ax-code-runtime-contract-report")
    expect(lane).toContain("if-no-files-found: error")
    for (const file of ["test-ci.ts", "test-groups.ts"]) {
      const source = readFileSync(`packages/ax-code/script/${file}`, "utf8")
      expect(source).toContain('"--retry=0"')
    }
  })

  test("the shared JS toolchain caches the pnpm store", () => {
    expect(toolchain).toMatch(/pnpm\/action-setup@[a-f0-9]{40} # v6/)
    expect(toolchain).toContain("run_install: false")
    expect(toolchain).toContain("default: pnpm")
    expect(toolchain).toContain("cache: ${{ inputs.cache }}")
    expect(toolchain).toMatch(/cache-dependency-path:[\s\S]*pnpm-lock\.yaml/)
  })

  test("the shared JS toolchain does not prepare a local ax-tui checkout", () => {
    expect(toolchain).not.toContain("repository: defai-digital/ax-tui")
    expect(toolchain).not.toContain("ax-tui-src")
    expect(toolchain).not.toContain("ln -sfn")
    expect(toolchain).toContain("cache-dependency-path: pnpm-lock.yaml")
  })

  test("the Node 26 TUI startup lane is enabled by default", () => {
    const lane = ci.match(/^  tui-node26-smoke:\n[\s\S]*?(?=^  \w[\w-]*:|$(?![\s\S]))/m)?.[0]
    expect(lane).toBeDefined()
    expect(lane).not.toContain("AX_CODE_TUI_NODE26_SMOKE")
    expect(lane).toContain('node-version: "26"')
    expect(lane).toContain("pnpm install --frozen-lockfile")
    expect(lane).toContain("setup:cli -- --source --override-homebrew")
    expect(lane).toContain("tui:startup-smoke")
    expect(lane).toContain("--timeout-ms 45000")
    expect(lane).toContain("path: .tmp/tui-startup-smoke/debug/")
  })

  test("GitHub automation remains Node and pnpm only", () => {
    const automation = githubAutomationSources().join("\n")
    expect(automation).not.toMatch(/oven-sh\/setup-bun|\bbunx\b|\bbun-version\b/i)
    expect(automation).not.toMatch(/\bbun\s+(?:install|run|test|build|x)\b/i)
  })

  test("the release workflow never cancels an in-flight publish", () => {
    expect(release).toMatch(/cancel-in-progress:\s*false/)
  })

  test("the release workflow runs the self-scan before deterministic tests", () => {
    const scan = release.indexOf("pnpm run check:self-scan")
    const deterministic = release.indexOf("test:ci -- deterministic")
    expect(scan).toBeGreaterThan(-1)
    expect(deterministic).toBeGreaterThan(scan)
    const decision = release.indexOf("script/ci-release-deterministic-skip.ts")
    expect(decision).toBeGreaterThan(scan)
    expect(deterministic).toBeGreaterThan(decision)
    expect(release).toContain("steps.test-evidence.outputs.skip_deterministic != 'true'")
    expect(release).toContain("steps.test-evidence.outputs.skip_runtime != 'true'")
    expect(release).toContain("test:ci -- runtime-contract --rerun-on-fail 0")
    expect(release).toContain("checks: read")
  })

  test("release installer tests stay on the platform that owns them", () => {
    expect(release).toContain("runner.os != 'Windows'")
    expect(release).toContain("pnpm exec vitest run script/install-unix.test.ts")
    expect(release).toContain("runner.os == 'Windows'")
    expect(release).toContain("pnpm exec vitest run script/install-powershell.test.ts")
    expect(release).not.toContain("pnpm exec vitest run script/install-unix.test.ts script/install-powershell.test.ts")
  })

  test("extended CodeQL stays on the weekly schedule", () => {
    expect(codeql).toContain('cron: "23 8 * * 1"')
    expect(codeql).toContain("workflow_dispatch:")
    expect(codeql).not.toMatch(/^ {2}push:/m)
    expect(codeql).not.toMatch(/^ {2}pull_request:/m)
  })

  test("TypeScript native qualification leaves Windows runners off the push path", () => {
    const plan = workflowJob(typescriptNative, "native-matrix")
    const lane = workflowJob(typescriptNative, "native")
    expect(plan).toBeDefined()
    expect(lane).toBeDefined()
    expect(plan).toContain('"${{ github.event_name }}" = "schedule"')
    expect(plan).toContain('"${{ github.event_name }}" = "workflow_dispatch"')
    expect(plan).not.toContain("windows-11-arm")
    expect(plan).toContain("windows-2022")
    const pushInclude = plan?.match(/include='(\[[^\]]+\])'/)?.[1] ?? ""
    expect(pushInclude).not.toContain("windows-")
    expect(lane).toContain("needs: native-matrix")
    expect(lane).toContain("fromJSON(needs.native-matrix.outputs.include)")
    expect(lane).not.toContain("windows-11-arm")
    expect(lane).not.toContain("windows-2022")
    expect(typescriptNative).toContain('cron: "47 6 * * 1"')
  })

  test("native qualification covers compiler delivery changes without rebuilding unrelated application changes", () => {
    const pathsFor = (event: string) => {
      const block = typescriptNative.match(new RegExp(`^  ${event}:\\n[\\s\\S]*?(?=^  \\w|^\\S)`, "m"))?.[0]
      expect(block).toBeDefined()
      return [...block!.matchAll(/^      - "([^"]+)"$/gm)].map((match) => match[1])
    }
    const push = pathsFor("push")
    const pullRequest = pathsFor("pull_request")
    expect(push).toEqual(pullRequest)
    const triggers = (filename: string) => push.some((pattern) => path.matchesGlob(filename, pattern))
    for (const filename of [
      "packages/ax-code-intel/src/typescript-native.ts",
      "packages/ax-code-intel/src/client.ts",
      "packages/ax-code-intel/test/fixture/fake-lsp-server.js",
      "packages/ax-code-intel/package.json",
      "packages/ax-code/script/build-node-tui.ts",
      "packages/ax-code/script/build-deps.ts",
      "packages/ax-code/src/lsp-glue.ts",
      "packages/ax-code/src/cli/boot-node.ts",
      "packages/ax-code/src/cli/cmd/debug/lsp.ts",
      "packages/ax-code/src/index-node-tui.ts",
      "packages/ax-code/src/code-intelligence/lsp-cache.ts",
      "packages/ax-code/src/project/bootstrap.ts",
      "packages/ax-code/src/config/config.ts",
      "packages/ax-code/src/bun/package-manager.ts",
      "packages/ax-code/src/bun.ts",
      "packages/ax-code/test/lsp/diagnostics-aggregated.test.ts",
      "packages/util/src/work-queue.ts",
      "packages/plugin/tsconfig.json",
      "packages/sdk/js/package.json",
      "packages/sdk/js/tsconfig.json",
      "packages/ax-code/tsconfig.json",
      "package.json",
      "tsconfig.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "script/verify-typescript-native.cjs",
      "script/verify-typescript-native.test.ts",
      "script/node-ffi-runner.mjs",
      "script/solid-loader.mjs",
      ".github/actions/setup-ax-code-toolchain/action.yml",
      ".github/workflows/typescript-native.yml",
    ]) {
      expect(triggers(filename), filename).toBe(true)
    }
    for (const filename of [
      "packages/ax-code/src/session/prompt.ts",
      "packages/ax-code/src/provider/models-snapshot.json",
      "packages/ax-code/src/cli/tui/routes/session/index.tsx",
      "packages/ax-code/test/session/prompt.test.ts",
      "packages/ax-code-intel/perf/fixtures/synthetic/python-project/main.py",
      "packages/ax-code-intel/README.md",
      "crates/ax-code-fs/src/lib.rs",
      "docs/cli.md",
    ]) {
      expect(triggers(filename), filename).toBe(false)
    }
  })

  test("retired diagnostic and agent workflows stay outside the active workflow directory", () => {
    expect(existsSync(".github/workflows/agent-run.yml")).toBe(false)
    expect(existsSync(".github/workflows/tuimcp-debug.yml")).toBe(false)
  })

  test("Windows x64 runtime keeps PTY cache reuse without an ARM planning job", () => {
    const lane = workflowJob(ci, "windows-snapshot")
    expect(workflowJob(ci, "windows-plan")).toBeUndefined()
    expect(lane).toContain("os: [windows-2022]")
    expect(lane).toContain("actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9")
    expect(lane).toContain("steps.pty-cache.outputs.cache-hit != 'true'")
    expect(ci).not.toContain("windows-11-arm")
    expect(ci).toContain('cron: "11 7 * * 1"')
  })
})
