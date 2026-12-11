import path from "path"
import { scan } from "./fs-compat"

export const root = path.join(import.meta.dirname, "..")

const live = new Set([
  "test/browser-workflow/workbench-live.test.ts",
  "test/browser-workflow/workflow-live.test.ts",
  "test/session/structured-output-integration.test.ts",
  "test/computer-e2e/agent-e2e.live.test.ts",
  "test/mcp/webmcp-interact-live.test.ts",
  "test/mcp/webmcp-live.test.ts",
  "test/mcp/webmcp-read-extensions-live.test.ts",
])

const e2e = new Set([
  "test/cli/smoke.test.ts",
  "test/control-plane/session-proxy-middleware.test.ts",
  "test/control-plane/workspace-sync.test.ts",
  "test/control-plane/workspace-server-sse.test.ts",
  // The local e2e group includes real-shell tests. CI runs these once in
  // runtime-contract with retries disabled.
  "test/tool/bash.test.ts",
  "test/tool/bash-background.test.ts",
  "test/tool/bash-process-cleanup-native.test.ts",
  "test/tool/bash-strict-mode.test.ts",
  "test/mcp/headers.test.ts",
  "test/mcp/loopback.test.ts",
  "test/mcp/oauth-callback.test.ts",
  "test/mcp/oauth-browser.test.ts",
  "test/script/update-models.test.ts",
  "test/server/global-session-list.test.ts",
  "test/server/project-init-git.test.ts",
  "test/server/session-list.test.ts",
  "test/server/session-messages.test.ts",
  "test/server/session-select.test.ts",
  // Real filesystem, ripgrep, LSP, PTY, TUI renderer, provider-CLI, and script
  // integration tests depend on host binaries/runtime flags or external process
  // behavior. Keep them out of deterministic release validation.
  "test/cli/tui/prompt-submit-key.test.ts",
  "test/file/index.test.ts",
  "test/file/ripgrep.test.ts",
  "test/lsp/perf-sampler.test.ts",
  "test/lsp/prewarm.test.ts",
  "test/lsp/workspace-symbol.test.ts",
  "test/provider/cli/cli-language-model.test.ts",
  "test/pty/pty-output-isolation.test.ts",
  "test/pty/pty-session.test.ts",
  "test/tool/debug_runtime_workflow.test.ts",
  "test/tool/glob.test.ts",
  "test/tool/grep.test.ts",
  "test/tool/ls.test.ts",
  "test/tool/skill.test.ts",
  "test/tool/tool.test.ts",
  "test/tool/verify_project.test.ts",
  "test/tool/goal-assurance.test.ts",
])

const runtimeContract = new Set([
  "test/session/processor.test.ts",
  "test/session/message-v2.test.ts",
  "test/session/media-projection.test.ts",
  "test/plugin/data.test.ts",
  "test/plugin/lifetime.test.ts",
  "test/plugin/lifecycle.test.ts",
  "test/plugin/auth-override.test.ts",
  "test/session/prompt-tools.test.ts",
  "test/cli/run-request-error.test.ts",
  "test/script/node-launcher.test.ts",
  "test/script/source-launcher.test.ts",
  "test/tuimcp/controller.test.ts",
  "test/tuimcp/endpoint.test.ts",
  "test/tuimcp/mcp.test.ts",
  "test/util/filesystem.test.ts",
  "test/tool/registry-profile.test.ts",
  "test/session/steering.test.ts",
  "test/server/session-steering.test.ts",
  "test/session/evidence.test.ts",
  "test/session/tool-discovery.test.ts",
  "test/session/reminder-projection.test.ts",
  "test/tool/read-recipe.test.ts",
  "test/skill/candidate.test.ts",
  "test/workflow/harness-eval.test.ts",
  "test/workflow/harness-capture.test.ts",
  "test/session/prompt.test.ts",
  "test/tool/batch.test.ts",
  "test/tool/bash.test.ts",
  "test/tool/bash-background.test.ts",
  "test/tool/bash-process-cleanup.test.ts",
  "test/tool/bash-process-cleanup-native.test.ts",
  "test/session/message-recovery.test.ts",
  "test/permission/next.test.ts",
  "test/tool/bash-strict-mode.test.ts",
  "test/tool/goal-assurance.test.ts",
  "test/session/goal-check-verification.test.ts",
  "test/quality/source-state.test.ts",
])

const recovery = new Set([
  "test/account/repo.test.ts",
  "test/auth/auth.test.ts",
  "test/control-plane/workspace-recovery.test.ts",
  "test/isolation/isolation.test.ts",
  "test/project/project.test.ts",
  "test/provider/models.test.ts",
  "test/session/diff-recovery.test.ts",
  "test/session/message-recovery.test.ts",
  "test/session/prompt-flow.test.ts",
  "test/session/session-recovery.test.ts",
])

// Focused coverage for the ax-tui consumption boundary on Node 26+.
// Native source-mode rendering remains in `check:tui-snapshot` under Node 26.
// Framework-internal tests (spinner, vendored-native-resolver,
// package-integrity) moved to the ax-tui repo with ADR-074.
const tuiRenderer = new Set([
  "test/cli/tui/tui-ffi-coordinate-guard.test.ts",
  "test/cli/tui/tui-ffi-pointer-pin.test.ts",
  "test/cli/tui/render-anti-patterns.test.ts",
  "test/script/build-deps.test.ts",
  "test/script/check-tui-layering.test.ts",
  "test/script/esbuild-solid-plugin.test.ts",
  "test/script/tui-dist.test.ts",
  "test/script/tui-startup-smoke.test.ts",
  "test/script/workspace-metadata.test.ts",
])

// Heavy or timing-sensitive suites run in a separate advisory CI lane.
const quarantined = new Set([
  "test/lsp/call-hierarchy.test.ts",
  "test/lsp/envelope-coverage.test.ts",
  "test/lsp/lsp-cache-integration.test.ts",
  "test/lsp/request-collapse.test.ts",
  "test/code-intelligence/builder.test.ts",
  "test/control-plane/sse.test.ts",
])

export const defaultExcludedTests = [...live, ...e2e, ...recovery, ...quarantined]

// Each offline file has one primary Linux lane. Local groups and platform
// qualification can exercise the same file under different conditions.
export const ciGroups = ["deterministic", "runtime-contract", "integration", "quarantine"] as const

export async function list() {
  const out = await scan("test/**/*.test.ts", { cwd: root, absolute: false })
  out.sort()
  return out
}

export function pick(all: string[], name: string) {
  if (name === "integration") return all.filter((file) => e2e.has(file) && !runtimeContract.has(file))
  if (name === "runtime-contract") return all.filter((file) => runtimeContract.has(file))
  if (name === "quarantine") return all.filter((file) => quarantined.has(file))
  if (name === "live") return all.filter((file) => live.has(file))
  if (name === "e2e") return all.filter((file) => e2e.has(file))
  if (name === "recovery") return all.filter((file) => recovery.has(file))
  if (name === "tui-renderer") return all.filter((file) => tuiRenderer.has(file))
  if (name === "deterministic")
    return all.filter(
      (file) => !live.has(file) && !e2e.has(file) && !runtimeContract.has(file) && !quarantined.has(file),
    )
  if (name === "unit")
    return all.filter((file) => !live.has(file) && !e2e.has(file) && !recovery.has(file) && !quarantined.has(file))
  throw new Error(`Unknown test group: ${name}`)
}

export function check(all: string[]) {
  const known = [...new Set([...defaultExcludedTests, ...tuiRenderer, ...runtimeContract])]
  const miss = known.filter((file) => !all.includes(file))
  if (miss.length) throw new Error(`Missing grouped tests:\n${miss.join("\n")}`)
  const covered = new Map<string, string>()
  for (const group of [...ciGroups, "live"]) {
    for (const file of pick(all, group)) {
      const earlier = covered.get(file)
      if (earlier) throw new Error(`Multiple primary test groups for ${file}: ${earlier}, ${group}`)
      covered.set(file, group)
    }
  }
  const uncovered = all.filter((file) => !covered.has(file))
  if (uncovered.length) throw new Error(`Tests without a CI lane:\n${uncovered.join("\n")}`)
}
