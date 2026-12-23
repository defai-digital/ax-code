import { describe, expect, test } from "vitest"
import fs from "fs/promises"
import path from "path"
import { windowsNodeLauncherScript } from "../../../script/node-launcher"

const PACKAGE_ROOT = path.resolve(import.meta.dirname, "../../..")
const REPO_ROOT = path.resolve(PACKAGE_ROOT, "../..")
const TUI_ROOT = path.join(PACKAGE_ROOT, "src/cli/tui")
const APP_SRC = path.join(TUI_ROOT, "app.tsx")
const APP_COMMANDS_SRC = path.join(TUI_ROOT, "app-commands.ts")
const PROMPT_COMMANDS_SRC = path.join(TUI_ROOT, "component/prompt/prompt-commands.tsx")
const PROMPT_PASTE_SRC = path.join(TUI_ROOT, "component/prompt/prompt-paste.ts")
const PROMPT_SUBMIT_CONTROLLER_SRC = path.join(TUI_ROOT, "component/prompt/prompt-submit-controller.ts")
const EVENT_SRC = path.join(PACKAGE_ROOT, "src/server/tui-event.ts")
const HELPER_SRC = path.join(TUI_ROOT, "context/helper.tsx")
const RENDERER_SRC = path.join(TUI_ROOT, "renderer.ts")
const EXIT_CONTEXT_SRC = path.join(TUI_ROOT, "context/exit.tsx")
const THREAD_SRC = path.join(TUI_ROOT, "thread.ts")
const WORKER_SRC = path.join(TUI_ROOT, "worker.ts")
const SESSION_ROUTE_SRC = path.join(TUI_ROOT, "routes/session/index.tsx")
const TASK_RENDERER_SRC = path.join(TUI_ROOT, "routes/session/tool-renderers/task.tsx")
const PERMISSION_PROMPT_SRC = path.join(TUI_ROOT, "routes/session/permission.tsx")
const QUESTION_PROMPT_SRC = path.join(TUI_ROOT, "routes/session/question.tsx")
const DIALOG_MESSAGE_SRC = path.join(TUI_ROOT, "routes/session/dialog-message.tsx")
const DISPLAY_COMMANDS_SRC = path.join(TUI_ROOT, "routes/session/display-commands.ts")
const TIMELINE_FORK_DIALOG_SRC = path.join(TUI_ROOT, "routes/session/dialog-fork-from-timeline.tsx")
const TIMELINE_DIALOG_SRC = path.join(TUI_ROOT, "routes/session/dialog-timeline.tsx")
const SIDEBAR_SRC = path.join(TUI_ROOT, "routes/session/sidebar.tsx")
const SESSION_COMPARE_SRC = path.join(TUI_ROOT, "routes/session/compare.ts")
const SESSION_DRE_SRC = path.join(TUI_ROOT, "routes/session/dre.ts")
const SESSION_ROLLBACK_SRC = path.join(TUI_ROOT, "routes/session/rollback.ts")
const SESSION_LIST_DIALOG_SRC = path.join(TUI_ROOT, "component/dialog-session-list.tsx")
// The workspace session-list dialog re-exports this same shared implementation.
const WORKSPACE_SESSION_LIST_DIALOG_SRC = SESSION_LIST_DIALOG_SRC
const SESSION_RENAME_DIALOG_SRC = path.join(TUI_ROOT, "component/dialog-session-rename.tsx")
const SPINNER_SRC = path.join(TUI_ROOT, "component/spinner.tsx")
const SPINNER_PROFILE_SRC = path.join(TUI_ROOT, "component/spinner-profile.ts")
const TOOL_PRIMITIVES_SRC = path.join(TUI_ROOT, "routes/session/tool-renderers/primitives.tsx")
const LIVENESS_VIEW_MODEL_SRC = path.join(TUI_ROOT, "component/prompt/liveness-view-model.ts")
const WORKSPACE_LIST_DIALOG_SRC = path.join(TUI_ROOT, "component/dialog-workspace-list.tsx")
const DIALOG_COMMAND_SRC = path.join(TUI_ROOT, "component/dialog-command.tsx")
const THEME_DIALOG_SRC = path.join(TUI_ROOT, "component/dialog-theme-list.tsx")
const DIALOG_PROVIDER_SRC = path.join(TUI_ROOT, "component/dialog-provider.tsx")
const PROMPT_SRC = path.join(TUI_ROOT, "component/prompt/index.tsx")
const FOOTER_ANIMATION_SRC = path.join(TUI_ROOT, "component/footer-animation.tsx")
const PROMPT_HELPERS_SRC = path.join(TUI_ROOT, "component/prompt/prompt-helpers.ts")
const AUTOCOMPLETE_SRC = path.join(TUI_ROOT, "component/prompt/autocomplete.tsx")
const PROMPT_HISTORY_SRC = path.join(TUI_ROOT, "component/prompt/history.tsx")
const PROMPT_FRECENCY_SRC = path.join(TUI_ROOT, "component/prompt/frecency.tsx")
const PROMPT_STASH_SRC = path.join(TUI_ROOT, "component/prompt/stash.tsx")
const DIALOG_SELECT_SRC = path.join(TUI_ROOT, "ui/dialog-select.tsx")
const DIALOG_SRC = path.join(TUI_ROOT, "ui/dialog.tsx")
const DIALOG_PROMPT_SRC = path.join(TUI_ROOT, "ui/dialog-prompt.tsx")
const DIALOG_CONFIRM_SRC = path.join(TUI_ROOT, "ui/dialog-confirm.tsx")
const DIALOG_EXPORT_OPTIONS_SRC = path.join(TUI_ROOT, "ui/dialog-export-options.tsx")
const DIALOG_HELP_SRC = path.join(TUI_ROOT, "ui/dialog-help.tsx")
const TOAST_SRC = path.join(TUI_ROOT, "ui/toast.tsx")
const LINK_SRC = path.join(TUI_ROOT, "ui/link.tsx")
const CLIPBOARD_SRC = path.join(TUI_ROOT, "util/clipboard.ts")
const LOCAL_SRC = path.join(TUI_ROOT, "context/local.tsx")
const KV_SRC = path.join(TUI_ROOT, "context/kv.tsx")
const ROUTE_SRC = path.join(TUI_ROOT, "context/route.tsx")
const SYNC_SRC = path.join(TUI_ROOT, "context/sync.tsx")
const THEME_SRC = path.join(TUI_ROOT, "context/theme.tsx")
const SYNC_BOOTSTRAP_FLOW_SRC = path.join(TUI_ROOT, "context/sync-bootstrap-flow.ts")
const SYNC_BOOTSTRAP_PLAN_SRC = path.join(TUI_ROOT, "context/sync-bootstrap-plan.ts")
const SYNC_BOOTSTRAP_PHASE_PLAN_SRC = path.join(TUI_ROOT, "context/sync-bootstrap-phase-plan.ts")
const SYNC_BOOTSTRAP_REQUEST_SRC = path.join(TUI_ROOT, "context/sync-bootstrap-request.ts")
const SYNC_BOOTSTRAP_RUNNER_SRC = path.join(TUI_ROOT, "context/sync-bootstrap-runner.ts")
const HOME_SRC = path.join(TUI_ROOT, "routes/home.tsx")
const RENDER_ADAPTER_SRC = path.join(TUI_ROOT, "routes/session/render-adapter.tsx")
const TRANSCRIPT_VIEW_SRC = path.join(TUI_ROOT, "routes/session/transcript.tsx")
const STARTUP_TRACE_SRC = path.join(TUI_ROOT, "util/startup-trace.ts")
const BACKGROUND_TASK_SRC = path.join(TUI_ROOT, "util/background-task.ts")
const LIFECYCLE_SRC = path.join(TUI_ROOT, "util/lifecycle.ts")
const MICRO_TASK_SRC = path.join(TUI_ROOT, "util/microtask.ts")
const RECONNECT_RECOVERY_SRC = path.join(TUI_ROOT, "util/reconnect-recovery.ts")
const RENDERABLE_SAFETY_SRC = path.join(TUI_ROOT, "util/renderable-safety.ts")
const RESILIENT_STREAM_SRC = path.join(TUI_ROOT, "util/resilient-stream.ts")
const SDK_SRC = path.join(TUI_ROOT, "context/sdk.tsx")
const TIMER_SRC = path.join(TUI_ROOT, "util/timer.ts")
const DEFERRED_STARTUP_SRCS = [
  path.join(TUI_ROOT, "component/prompt/history.tsx"),
  path.join(TUI_ROOT, "component/prompt/frecency.tsx"),
  path.join(TUI_ROOT, "component/prompt/stash.tsx"),
  path.join(TUI_ROOT, "context/theme.tsx"),
]
const DOCTOR_PRELOAD_SRC = path.resolve(import.meta.dirname, "../../../src/cli/cmd/doctor/preload.ts")
const DEBUG_EXPLAIN_SRC = path.resolve(import.meta.dirname, "../../../src/cli/cmd/debug/explain-impl.ts")
const BUILD_NODE_TUI_SRC = path.join(PACKAGE_ROOT, "script/build-node-tui.ts")
const TUI_STARTUP_SMOKE_SRC = path.join(PACKAGE_ROOT, "script/tui-startup-smoke.ts")
const SOURCE_SOLID_LOADER_SRC = path.join(REPO_ROOT, "script/solid-loader.mjs")
const NODE_PTY_PATCH_SRC = path.join(REPO_ROOT, "patches/node-pty-prebuilt-multiarch@0.10.1-pre.5.patch")

describe("AX Code TUI stability guardrails", () => {
  test("never rebuilds JSX props or option rows that are never mounted", async () => {
    const code = (source: string) =>
      source
        .split("\n")
        .filter((line) => !line.trim().startsWith("//"))
        .join("\n")
    // A JSX prop is a getter that builds fresh elements on every read; copies
    // read only by a condition are never inserted, so they are never destroyed.
    const prompt = code(await fs.readFile(PROMPT_SRC, "utf8"))
    expect(prompt).toContain("const footerRight = children(() => props.footerRight)")
    expect(prompt.match(/props\.footerRight/g)).toHaveLength(1)
    const permission = code(await fs.readFile(PERMISSION_PROMPT_SRC, "utf8"))
    expect(permission).toContain("const header = children(() => props.header)")
    expect(permission.match(/props\.header/g)).toHaveLength(1)
    // measure() runs from an unowned renderer callback; reading the compiled
    // footer getter there would create an undisposed JSX memo per layout.
    const dialogSelect = code(await fs.readFile(DIALOG_SELECT_SRC, "utf8"))
    expect(dialogSelect).toContain("const footerVisible = createMemo(() => Boolean(props.footer) && line().showFooter)")
    // The closed autocomplete stays mounted but hidden; it must not rebuild rows.
    const autocomplete = code(await fs.readFile(AUTOCOMPLETE_SRC, "utf8"))
    expect(autocomplete).toContain("if (!store.visible) return []")
    expect(autocomplete).toContain("createMemo(() => (store.visible ? insertGroupHeaders(options()) : []))")
  })

  test("keeps finished code visible while its highlight resolves", async () => {
    const adapter = await fs.readFile(RENDER_ADAPTER_SRC, "utf8")

    // ax-tui 1.0.3 paints nothing for a filetyped `code` while
    // `drawUnstyledText` is false and the async tree-sitter highlight is still
    // running (src/renderables/Code.ts:99,289-315): the block collapsed and
    // returned with different wrapping. The framework default (true) draws the
    // plain buffer first and lets the highlight replace it, which is also how
    // Kimi Code keeps a streamed block stable.
    // See .internal/reports/2026-09-26-tui-transcript-stability-plan.md.
    expect(adapter).toContain("drawUnstyledText={props.drawUnstyledText ?? true}")
    expect(adapter).not.toContain("drawUnstyledText={props.drawUnstyledText ?? false}")
  })

  test("does not fold a finished reply the user watched stream", async () => {
    const transcript = await fs.readFile(TRANSCRIPT_VIEW_SRC, "utf8")

    // The fold used to fire on `isFinal()`, collapsing a >50-line answer and
    // re-anchoring the sticky bottom the moment the turn completed.
    expect(transcript).toContain("untrack(() => isFinal())")
    expect(transcript).toContain("transcriptFoldView(")
    expect(transcript).not.toMatch(/isFinal\(\)\s*&&\s*lines\(\)\.length\s*>\s*\d+/)
  })

  test("keeps AX Code TUI wired as the default renderer path", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")
    const renderer = await fs.readFile(RENDERER_SRC, "utf8")

    expect(app).toContain('from "./renderer"')
    expect(app).toContain("getTuiRenderProfile")
    expect(app).not.toMatch(/runNativeTuiSlice|AX_CODE_TUI_NATIVE/i)
    expect(renderer).toContain('from "ax-tui/solid"')
    expect(renderer).toContain("render(boundedRoot, createTuiRenderOptionsFromProfile(profile, options))")
  })

  test("keeps the Node TUI runtime on Solid client modules", async () => {
    const build = await fs.readFile(BUILD_NODE_TUI_SRC, "utf8")
    const loader = await fs.readFile(SOURCE_SOLID_LOADER_SRC, "utf8")

    for (const text of [build, loader]) {
      expect(text).toContain("solid-js/dist/solid.js")
      expect(text).toContain("solid-js/store/dist/store.js")
      expect(text).toContain("solid-js/web/dist/web.js")
    }
    expect(build).toContain(
      'build.onResolve({ filter: /^solid-js$/ }, () => ({ path: "solid-js/dist/solid.js", external: true }))',
    )
    expect(build).toContain("build.onResolve({ filter: /^solid-js\\/store$/ }")
    expect(build).toContain("build.onResolve({ filter: /^solid-js\\/web$/ }")
    expect(loader).toContain('["solid-js",')
    expect(loader).toContain('["solid-js/store",')
    expect(loader).toContain('["solid-js/web",')
  })

  test("installs dependencies without lifecycle scripts and requires a working release PTY", async () => {
    const build = await fs.readFile(BUILD_NODE_TUI_SRC, "utf8")

    expect(build).toContain('copyTuiDistPackage(tuiSourceDir, path.join(outRoot, "node_modules"))')
    expect(build).toContain('await import("ax-tui/native")')
    expect(build).toContain("stagedLicenseHash !== stagedTarget.licenseSha256")
    // AX Code TUI's public Solid transform owns its Babel dependencies, while the
    // precompiled CLI excludes that unshipped entry and its dependency set.
    expect(build).toContain("collectPackageRuntimeDependencies")
    expect(build).toContain("withoutTuiTransformDependencies")
    expect(build).toContain('spawnSync("npm", args')
    expect(build).toContain('shell: process.platform === "win32"')
    expect(build).not.toContain('"npm.cmd"')
    expect(build).toContain('"--ignore-scripts"')
    expect(build).toContain('runNpm(["rebuild", "node-pty-prebuilt-multiarch"], gypEnv)')
    expect(build).toContain("resolveLegacyNodeGypPython()")
    expect(build).toContain("gypEnv.npm_config_target")
    expect(build).toContain('spawnSync(ptyCheckNode, [path.join(dir, "..", "..", "script", "verify-pty.cjs"), ptyDir]')
    expect(build).toContain('bundledNodeRuntime ? path.join(bundledNodeDir, "bin", bundledNodeName) : process.execPath')
    expect(build).toContain('"node-pty native addon build failed"')
    expect(build).toContain("if (release) throw new Error(message)")
    expect(build).toContain("windowsNodeLauncherScript()")
    expect(windowsNodeLauncherScript()).toContain("switched terminal code page")
  })

  test("keeps node-pty Windows fallback compatible with Node 26 release runners", async () => {
    const patch = await fs.readFile(NODE_PTY_PATCH_SRC, "utf8")

    expect(patch).toContain("const isWindows = os.platform() === 'win32';")
    expect(patch).toContain("const env = { ...process.env };")
    expect(patch).toContain("shell: isWindows")
    expect(patch).toContain("'CL'")
    expect(patch).toContain("'LINK'")
    expect(patch).toContain("'npm_config_ldflags'")
    expect(patch).toContain("delete env[name];")
    expect(patch).toContain("env.GYP_DEFINES")
    expect(patch).toContain("'enable_lto=false'")
    expect(patch).toContain("'enable_thin_lto=false'")
    expect(patch).toContain("'lto_jobs='")
  })

  test("keeps TUI startup smoke resilient to missing workspace node-pty builds", async () => {
    const smoke = await fs.readFile(TUI_STARTUP_SMOKE_SRC, "utf8")

    expect(smoke).toContain("function loadBundledNodePty(")
    expect(smoke).toContain('"dist"')
    expect(smoke).toContain("TUI startup smoke cannot load node-pty-prebuilt-multiarch.")
    expect(smoke).toContain("rebuild native dependencies")
  })

  test("keeps renderer startup configured for terminal stability", async () => {
    const renderer = await fs.readFile(RENDERER_SRC, "utf8")

    expect(renderer).toContain("resolveTuiRenderProfile")
    expect(renderer).toContain("createTuiRenderOptionsFromProfile")
    expect(renderer).toContain("targetFps: 60")
    expect(renderer).toContain("exitOnCtrlC: false")
    expect(renderer).not.toContain("testing:")
    expect(renderer).toContain("useThread: advancedTerminal")
    // Auto/full retain the full-screen mapping; explicit inline selects split-footer.
    expect(renderer).toContain('const fullScreenMode = advancedTerminal ? "alternate-screen" : "main-screen"')
    expect(renderer).toContain("screenMode: tuiScreenModeFor(screen.screen, fullScreenMode),")
    // Terminal title is decoupled from the advanced profile (probe-free OSC
    // escape); only AX_CODE_DISABLE_TERMINAL_TITLE disables it.
    expect(renderer).toContain("allowTerminalTitle: !terminalTitleDisabled")
    expect(renderer).toContain("autoFocus: false")
    expect(renderer).toContain("openConsoleOnError: false")
    // Mouse capture is on by default but configurable: tui.json `mouse` opts
    // out, and AX_CODE_DISABLE_MOUSE hard-disables it and wins over config.
    expect(renderer).toContain('useMouse: !input.disableMouse && (input.mouse ?? screen.screen !== "inline")')
    // Kitty keyboard is decoupled from the advanced profile (probe-free
    // flags push) and on by default; the opt-out flag disables it.
    expect(renderer).toContain("useKittyKeyboard: input.kittyKeyboard ?? true")
    expect(renderer).toContain("useKittyKeyboard: profile.useKittyKeyboard ? {} : null")
  })

  test("flushes terminal cleanup before TUI process exit", async () => {
    const renderer = await fs.readFile(RENDERER_SRC, "utf8")
    const exitContext = await fs.readFile(EXIT_CONTEXT_SRC, "utf8")
    const app = await fs.readFile(APP_SRC, "utf8")
    const thread = await fs.readFile(THREAD_SRC, "utf8")

    expect(renderer).toContain("disableTuiMouseTracking()")
    expect(renderer).toContain("await flushTuiStdout()")
    expect(exitContext).toContain("await destroyTuiRenderer(renderer, input.profile)")
    expect(app).toContain("await destroyTuiRenderer(renderer, props.profile)")
    expect(thread).toContain("await flushTuiStdout()")
    expect(thread).toContain("process.exit(process.exitCode ?? 0)")
  })

  test("inline mounts its own root without full-screen overlays and exposes screen selection", async () => {
    const [app, inline] = await Promise.all([
      fs.readFile(APP_SRC, "utf8"),
      fs.readFile(path.join(TUI_ROOT, "inline/index.tsx"), "utf8"),
    ])
    expect(app).toContain('if (renderProfile.screenMode === "split-footer")')
    expect(app).toContain("<InlineRoot")
    expect(inline).not.toMatch(/<App\b|<DialogStack\b|<VisualCapabilityProvider\b/)
    for (const file of [THREAD_SRC, path.join(TUI_ROOT, "attach.ts"), path.join(TUI_ROOT, "../cmd/runtime.ts")]) {
      const source = await fs.readFile(file, "utf8")
      const option = source.slice(source.indexOf('.option("screen", {')).split("})")[0]
      expect(option).toContain('choices: ["auto", "full", "inline"]')
      expect(option).not.toContain("hidden: true")
    }
  })

  test("keeps passthrough external output enabled in the app runtime", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).toContain('renderer.externalOutputMode = "passthrough"')
  })

  test("does not block first paint on a pre-render terminal color probe", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).not.toContain("getTerminalBackgroundColor")
  })

  test("does not probe the terminal palette unless the system theme is active", async () => {
    const theme = await fs.readFile(THEME_SRC, "utf8")

    expect(theme).toContain("() => store.active")
    expect(theme).toContain('if (active !== "system") return')
    expect(theme).toContain("if (!Flag.AX_CODE_TUI_ADVANCED_TERMINAL)")
    expect(theme).toContain("scheduleDeferredStartupTask(() => resolveSystemTheme(store.mode)")
    expect(theme).not.toContain("onMount(() => {\n      resolveSystemTheme(store.mode)")
  })

  test("routes all terminal title writes through the profile-gated helpers", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")
    const exitContext = await fs.readFile(EXIT_CONTEXT_SRC, "utf8")
    const renderer = await fs.readFile(RENDERER_SRC, "utf8")

    expect(renderer).toContain("allowTerminalTitle")
    expect(renderer).toContain("setTuiTerminalTitle")
    expect(renderer).toContain("clearTuiTerminalTitle")
    // Title/progress are written directly to stdout (kimi-code style), not
    // routed through the renderer's flaky native setTerminalTitle.
    expect(renderer).not.toContain("renderer.setTerminalTitle")
    expect(renderer).toContain("supportsTuiTerminalProgress")
    expect(renderer).toContain("setTuiTerminalProgress")
    expect(app).toContain("setTuiTerminalTitle")
    expect(app).toContain("clearTuiTerminalTitle")
    expect(app).toContain("setTuiTerminalProgress")
    // The tab title is composed from project, activity and session title
    // (ADR-276) inside a memo, so it is rewritten only when a part changes.
    // The A/X morph lives in the footer (component/footer-animation), never
    // in a per-frame tab title: Ghostty debounces title writes by 75 ms.
    expect(app).toContain("const terminalTitle = createMemo(() => {")
    expect(app).toContain("composeAxCodeTerminalTitle({")
    expect(app).toContain("setTuiTerminalTitle(terminalTitle(), renderProfile)")
    expect(app).toContain("activity: activity?.label,")
    expect(app).toContain("attention: activity?.attention,")
    expect(app).not.toContain("setTitleSpinnerFrame")
    expect(app).not.toContain("TITLE_SPINNER_FRAMES")
    expect(app).not.toContain("scheduleTuiInterval(() => setTuiTerminalTitle")
    // The progress keepalive interval is module state in renderer.ts, outside
    // Solid's cleanup tracking — App must stop it on unmount (the error
    // boundary replaces the app without otherwise clearing progress).
    expect(app).toMatch(/onCleanup\(\(\) => \{\s*setTuiTerminalProgress\(false, renderProfile\)/)
    expect(app).toContain(
      'setTuiProgramChrome({ enabled: false, busy: false, animations: false, statusText: "" }, renderProfile)',
    )
    // The tab title is claimed at TUI boot (before the renderer mounts,
    // kimi-code style) so the tab shows "AX-Code | <project>" instead of the
    // launcher's process name ("node") even if mount is slow or crashes.
    // Lowercase "ax-code" remains the machine process title (util/process-title.ts).
    expect(app).toContain("setTuiTerminalTitle(axCodeEntryTerminalTitle(input.directory), renderProfile)")
    expect(exitContext).toContain("await destroyTuiRenderer(renderer, input.profile)")
  })

  test("gates OSC progress on terminal support and TTY stdout", async () => {
    const renderer = await fs.readFile(RENDERER_SRC, "utf8")

    // OSC 9;4 must never reach terminals without support: iTerm2/kitty parse
    // plain OSC 9;<text> as a desktop notification, so activation there would
    // spam a bogus "4;3" notification every second via the keepalive.
    expect(renderer).toContain("if (!profile.allowTerminalTitle || !supported) active = false")
    // Node pipes leave isTTY undefined. Require a confirmed terminal before
    // writing escape bytes to stdout, including progress keepalive writes.
    expect(renderer).toContain("if (stream.isTTY !== true) return false")
  })

  test("does not register the terminal suspend command on Windows", async () => {
    const commands = await fs.readFile(APP_COMMANDS_SRC, "utf8")

    // SIGTSTP does not exist on Windows (process.kill(0, "SIGTSTP") throws),
    // so the command must be gated out at registration time.
    expect(commands).toContain('...(process.platform === "win32"')
    expect(commands).toContain('value: "terminal.suspend"')
  })

  test("does not eagerly import the heavy session route on app startup", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).not.toContain('import { Session } from "@tui/routes/session"')
    expect(app).toContain('import("@tui/routes/session")')
    expect(app).toContain("ensureSessionRouteLoaded")
  })

  test("recovers from lazy session route load failures instead of hanging on the loading fallback", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).toContain("handleSessionRouteLoadFailure")
    expect(app).toContain('ensureSessionRouteLoaded("route").catch((error) => {')
    expect(app).toContain('ensureSessionRouteLoaded("startup-preload")')
    expect(app).toContain('message: uiText("ui.failedToLoadSessionView")')
    expect(app).toContain('route.navigate({ type: "home" })')
  })

  test("avoids async createEffect in the session startup path", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")

    expect(session).not.toContain("createEffect(async")
    expect(session).toContain("runInitialSessionSync")
    expect(session).toContain('sync(sessionID, { missing: "throw" })')
    expect(session).toContain("createSessionEntrySyncRetryState")
    expect(session).toContain("nextSessionEntrySyncRetry")
    expect(session).toContain("toBottom()")
    expect(session).not.toContain("scroll.scrollBy(100_000)")
    expect(session).not.toContain("MAX_SESSION_ENTRY_SYNC_ATTEMPTS")
  })

  test("handles delegated task preview session sync failures without unhandled rejections", async () => {
    // The task-preview sync used to live inside routes/session/index.tsx
    // before the tool renderers were extracted into routes/session/tool-renderers/.
    // The anti-pattern guard now reads the extracted task renderer.
    const task = await fs.readFile(TASK_RENDERER_SRC, "utf8")

    expect(task).toContain("void sync.session.sync(id).catch((error) => {")
    expect(task).toContain('log.warn("task child session preview sync failed"')
  })

  test("handles question prompt replies and rejects without leaking unhandled failures", async () => {
    const question = await fs.readFile(QUESTION_PROMPT_SRC, "utf8")

    expect(question).toContain("function submitQuestionRequest(")
    expect(question).toContain("void Promise.resolve()")
    expect(question).toContain("log.warn(failureLabel, { error, requestID: id })")
    expect(question).toContain('"question prompt reply failed"')
    expect(question).toContain('"question prompt reject failed"')
    expect(question).toContain('"Failed to submit question response"')
    expect(question).toContain('"Failed to reject question"')
    expect(question).toContain("if (total === 0) {")
  })

  test("handles permission prompt replies without leaking unhandled failures", async () => {
    const permission = await fs.readFile(PERMISSION_PROMPT_SRC, "utf8")

    expect(permission).toContain("function submitPermissionReply(")
    expect(permission).toContain("void Promise.resolve()")
    expect(permission).toContain("log.warn(failureLabel, { error, requestID: id })")
    expect(permission).toContain('"permission prompt once-reply failed"')
    expect(permission).toContain('"permission prompt always-reply failed"')
    expect(permission).toContain('"permission prompt reject failed"')
    expect(permission).toContain('t("permission.failOnce")')
    expect(permission).toContain('t("permission.failAlways")')
    expect(permission).toContain('t("permission.failReject")')
  })

  test("handles dialog message revert failures without leaking stale prompt state", async () => {
    const dialogMessage = await fs.readFile(DIALOG_MESSAGE_SRC, "utf8")

    // The v2 SDK client resolves `{error}` instead of rejecting, so the revert
    // must check the resolved result rather than rely on a dead `.catch`; a
    // failed revert returns early instead of clobbering the prompt / clearing.
    expect(dialogMessage).toContain("const result = await sdk.client.session.revert({")
    expect(dialogMessage).toContain("if (revertError) {")
    expect(dialogMessage).toContain('log.warn("dialog message revert failed"')
    expect(dialogMessage).toContain(
      'message: typeof revertError === "string" ? revertError : "Failed to revert message"',
    )
    expect(dialogMessage).toContain("props.setPrompt(promptState(sync.data.part[msg.id] ?? []))")
    expect(dialogMessage).toContain('message: uiText("ui.messageIsNoLongerAvailable")')
    expect(dialogMessage).toContain("dialog.clear()")
  })

  test("handles dialog message copy and fork failures without leaking unhandled rejections", async () => {
    const dialogMessage = await fs.readFile(DIALOG_MESSAGE_SRC, "utf8")

    expect(dialogMessage).toContain('log.warn("dialog message copy failed"')
    expect(dialogMessage).toContain('message: error instanceof Error ? error.message : "Failed to copy message"')
    expect(dialogMessage).toContain('log.warn("dialog message fork failed"')
    expect(dialogMessage).toContain('message: error instanceof Error ? error.message : "Failed to fork session"')
    expect(dialogMessage).toContain('message: uiText("ui.messageIsNoLongerAvailable")')
    expect(dialogMessage).toContain("messageID: msg.id")
    expect(dialogMessage).toContain("promptState(sync.data.part[msg.id] ?? [])")
  })

  test("handles timeline fork failures without leaking unhandled rejections", async () => {
    const timelineForkDialog = await fs.readFile(TIMELINE_FORK_DIALOG_SRC, "utf8")

    expect(timelineForkDialog).toContain('log.warn("timeline fork failed"')
    expect(timelineForkDialog).toContain('message: error instanceof Error ? error.message : "Failed to fork session"')
    expect(timelineForkDialog).toContain("onSelect: (dialog) => forkMessage(message.id, dialog)")
    expect(timelineForkDialog).toContain('title: uiText("ui.noForkTargetAvailable")')
    expect(timelineForkDialog).toContain(
      'description: uiText("ui.noUserMessagesWithTextContentAreAvailableToForkFrom")',
    )
    expect(timelineForkDialog).toContain("if (option.disabled) return")
  })

  test("keeps the timeline dialog from rendering as a blank empty state", async () => {
    const timelineDialog = await fs.readFile(TIMELINE_DIALOG_SRC, "utf8")

    expect(timelineDialog).toContain('title: uiText("ui.noTimelineMessageAvailable")')
    expect(timelineDialog).toContain('description: uiText("ui.noUserMessagesWithTextContentAreAvailableInThisSession")')
    expect(timelineDialog).toContain("disabled: true")
    expect(timelineDialog).toContain("if (option.disabled) return")
  })

  test("handles session list deletion failures without leaking unhandled rejections", async () => {
    const sessionListDialog = await fs.readFile(SESSION_LIST_DIALOG_SRC, "utf8")

    expect(sessionListDialog).toContain(".catch(() => false)")
    expect(sessionListDialog).toContain('message: uiText("ui.failedToDeleteSession")')
    expect(sessionListDialog).toContain("sync.data.session.filter((session) => session.id !== option.value)")
  })

  test("keeps session list dialogs resilient when listing or search requests fail", async () => {
    const sessionListDialog = await fs.readFile(SESSION_LIST_DIALOG_SRC, "utf8")
    const workspaceSessionListDialog = await fs.readFile(WORKSPACE_SESSION_LIST_DIALOG_SRC, "utf8")

    expect(sessionListDialog).toContain('"session list search failed"')
    expect(sessionListDialog).toContain('message: error instanceof Error ? error.message : "Failed to search sessions"')
    expect(sessionListDialog).toContain("return info.value")

    expect(workspaceSessionListDialog).toContain('log.warn("workspace session list load failed"')
    expect(workspaceSessionListDialog).toContain('"workspace session list search failed"')
    expect(workspaceSessionListDialog).toContain(
      'message: error instanceof Error ? error.message : "Failed to load workspace sessions"',
    )
    expect(workspaceSessionListDialog).toContain(
      'message: error instanceof Error ? error.message : "Failed to search sessions"',
    )
    expect(workspaceSessionListDialog).toContain("return info.value")
  })

  test("waits for session rename updates before clearing the dialog", async () => {
    const sessionRenameDialog = await fs.readFile(SESSION_RENAME_DIALOG_SRC, "utf8")

    expect(sessionRenameDialog).toContain("onConfirm={async (value) => {")
    expect(sessionRenameDialog).toContain("await sdk.client.session.update({")
    expect(sessionRenameDialog).toContain("dialog.clear()")
  })

  test("handles workspace deletion failures without treating transport errors as success", async () => {
    const workspaceListDialog = await fs.readFile(WORKSPACE_LIST_DIALOG_SRC, "utf8")

    expect(workspaceListDialog).toContain(".then((result) => !result.error)")
    expect(workspaceListDialog).toContain(".catch(() => false)")
    expect(workspaceListDialog).toContain('message: uiText("ui.failedToDeleteWorkspace")')
  })

  test("handles workspace open and create failures without leaking unhandled rejections", async () => {
    const workspaceListDialog = await fs.readFile(WORKSPACE_LIST_DIALOG_SRC, "utf8")

    expect(workspaceListDialog).toContain("await client.session.list({ roots: true, limit: 1 }).catch(() => undefined)")
    expect(workspaceListDialog).toContain("if (!input.forceCreate && (!listed || listed.error)) {")
    expect(workspaceListDialog).toContain('message: "Failed to open workspace"')
    expect(workspaceListDialog).toContain("listed = await client.session.list({ roots: true, limit: 1 })")
    expect(workspaceListDialog).toContain(
      'message: error instanceof Error ? error.message : "Failed to open workspace"',
    )
    expect(workspaceListDialog).toContain("await sync.workspace.sync()")
    expect(workspaceListDialog).toContain("await props.onSelect(workspace.directory)")
  })

  test("handles session summarize failures without leaking unhandled rejections", async () => {
    const displayCommands = await fs.readFile(DISPLAY_COMMANDS_SRC, "utf8")

    expect(displayCommands).toContain("void Promise.resolve()")
    expect(displayCommands).toContain("input.sdk.client.session.summarize({")
    expect(displayCommands).toContain('message: error instanceof Error ? error.message : "Failed to summarize session"')
    expect(displayCommands).toContain('message: uiText("ui.connectAProviderToSummarizeThisSession")')
    expect(displayCommands).toContain("dialog.clear()")
  })

  test("handles DRE web command failures without leaving stale dialogs behind", async () => {
    const displayCommands = await fs.readFile(DISPLAY_COMMANDS_SRC, "utf8")

    expect(displayCommands).toContain('value: "session.report.web"')
    expect(displayCommands).toContain('message: uiText("ui.failedToOpenRunReportInTheBrowser")')
    expect(displayCommands).toContain(".finally(() => dialog.clear())")
  })

  test("closes transcript copy and export commands when the session is no longer available", async () => {
    const displayCommands = await fs.readFile(DISPLAY_COMMANDS_SRC, "utf8")

    expect(displayCommands).toContain(
      'input.toast.show({ message: uiText("ui.sessionIsNoLongerAvailable"), variant: "warning" })',
    )
    expect(displayCommands).toContain("if (!data) {")
    expect(displayCommands).toContain("dialog.clear()")
  })

  test("closes jump-to-last-user after moving the session view", async () => {
    const displayCommands = await fs.readFile(DISPLAY_COMMANDS_SRC, "utf8")

    expect(displayCommands).toContain('value: "session.messages_last_user"')
    expect(displayCommands).toContain("input.jumpToLastUser()")
    expect(displayCommands).toContain("dialog.clear()")
  })

  test("handles undo and redo session revert failures without leaking stale prompt state", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")
    // Source can be reformatted by prettier (e.g. `message:` line-broken
    // from its value), so collapse whitespace before substring assertions.
    const collapsed = session.replace(/\s+/g, " ")

    // An unloaded undo boundary must remain actionable so history can be fetched.
    expect(collapsed).toContain("enabled: !!session()?.revert?.messageID || !!undoMessageID(messages(), undefined),")
    expect(
      collapsed.match(/if \(!\(await ensureRevertHistory\(\)\) \|\| route.sessionID !== sessionID\) return/g),
    ).toHaveLength(2)
    expect(collapsed).toContain('log.warn("session rollback abort failed"')
    // The v2 SDK client resolves `{error}` instead of rejecting, so the
    // rollback abort guard surfaces failures from the resolved result (the
    // thrown Error is toasted by DialogRollback, keeping the dialog open).
    expect(collapsed).toContain('sdkErrorMessage(aborted.error, "Failed to stop the running session before rollback")')
    expect(collapsed).toContain('log.warn("session undo abort failed"')
    // The v2 SDK client resolves `{error}` instead of rejecting, so undo/redo
    // check the resolved result (matching the rollback guard above) rather than
    // relying on dead `.catch`/`try-catch` branches.
    expect(collapsed).toContain('sdkErrorMessage(aborted.error, "Failed to stop the running session before undo")')
    expect(collapsed).toContain('log.warn("session undo failed"')
    expect(collapsed).toContain('log.warn("session redo failed"')
    expect(collapsed).toContain('sdkErrorMessage(result.error, "Failed to undo previous message")')
    expect(collapsed).toContain('sdkErrorMessage(result.error, "Failed to redo the previous message")')
    expect(collapsed).toContain("prompt.set(promptState(sync.data.part[messageID] ?? []))")
    expect(collapsed).toContain("if (!messageID) {")
    expect(collapsed).toContain("dialog.clear()")
  })

  test("disposes the session reconnect recovery gate on route cleanup", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")

    expect(session).toContain("const reconnectSession = createReconnectRecoveryGate(")
    expect(session).toContain("onCleanup(() => reconnectSession.dispose())")
  })

  test("guards session route sync completions against stale route switches", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")

    expect(session).toContain("let sessionSyncGeneration = 0")
    expect(session).toContain("const generation = ++sessionSyncGeneration")
    expect(session).toContain("if (generation !== sessionSyncGeneration) return")
    expect(session).toContain("sessionSyncGeneration++")
  })

  test("returns home and shows a toast when the current session is deleted", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).toContain("sdk.event.on(SessionApi.Event.Deleted.type")
    expect(app).toContain('if (route.data.type === "session" && route.data.sessionID === evt.properties.info.id)')
    expect(app).toContain('route.navigate({ type: "home" })')
    expect(app).toContain('message: uiText("ui.theCurrentSessionWasDeleted")')
  })

  test("keeps startup routing scoped to session-list readiness instead of full sync completion", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")
    const sync = await fs.readFile(SYNC_SRC, "utf8")

    expect(sync).toContain("session_loaded")
    expect(app).toContain("sync.data.session_loaded")
    expect(app).not.toContain('sync.status === "loading"')
    expect(app).not.toContain('sync.status !== "complete"')
    expect(app).not.toContain('sync.status === "complete" &&')
  })

  test("defers lower-priority sync hydration out of the initial bootstrap burst", async () => {
    const requests = await fs.readFile(SYNC_BOOTSTRAP_REQUEST_SRC, "utf8")
    const plan = await fs.readFile(SYNC_BOOTSTRAP_PLAN_SRC, "utf8")
    const phasePlan = await fs.readFile(SYNC_BOOTSTRAP_PHASE_PLAN_SRC, "utf8")
    const coreStart = plan.indexOf("export function createCoreBootstrapPhaseTasks")
    const deferredStart = plan.indexOf("export function createDeferredBootstrapPhaseTasks")
    const coreBlock = coreStart >= 0 && deferredStart > coreStart ? plan.slice(coreStart, deferredStart) : ""
    const deferredBlock = deferredStart >= 0 ? plan.slice(deferredStart) : ""

    expect(requests).toContain('"tui bootstrap debug-engine"')
    expect(requests).toContain('"tui bootstrap worktree.list"')
    expect(requests).toContain('"tui bootstrap mcp.status"')
    expect(coreBlock).not.toContain("input.lspPromise")
    expect(coreBlock).not.toContain("input.mcpPromise")
    expect(coreBlock).not.toContain("input.resourcePromise")
    expect(coreBlock).not.toContain("input.formatterPromise")
    expect(coreBlock).not.toContain("input.workspacesTask")
    expect(coreBlock).not.toContain("input.debugEngineTask")
    expect(deferredBlock).toContain("input.lspPromise")
    expect(deferredBlock).toContain("input.mcpPromise")
    expect(deferredBlock).toContain("input.resourcePromise")
    expect(deferredBlock).toContain("input.formatterPromise")
    expect(deferredBlock).toContain("input.workspacesTask")
    expect(deferredBlock).toContain("input.debugEngineTask")
    expect(phasePlan).toContain('input.setStatus("complete")')
  })

  test("does not gate context providers on a generic ready flag", async () => {
    const helper = await fs.readFile(HELPER_SRC, "utf8")

    expect(helper).not.toContain("<Show")
    expect(helper).not.toContain("init.ready")
  })

  test("defers startup-adjacent filesystem hydration off async onMount handlers", async () => {
    for (const file of DEFERRED_STARTUP_SRCS) {
      const text = await fs.readFile(file, "utf8")

      expect(text).not.toContain("onMount(async")
      expect(text).toContain("scheduleDeferredStartupTask")
    }
  })

  test("keeps the session sidebar timer fan-out bounded", async () => {
    const sidebar = await fs.readFile(SIDEBAR_SRC, "utf8")
    const sessionRoute = await fs.readFile(SESSION_ROUTE_SRC, "utf8")
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const matches = sidebar.match(/setInterval\(/g) ?? []

    // Sidebar must not introduce its own timers. The session route owns
    // one shared status tick and passes it into both the prompt and
    // sidebar, so busy labels can update without duplicating timer
    // fan-out in the sidebar tree.
    expect(matches.length).toBe(0)
    expect(sessionRoute).toContain("const [statusTick, setStatusTick] = createSignal(0)")
    expect(sessionRoute).toContain("statusTick={statusTick}")
    expect(sidebar).toContain("props.statusTick?.()")
    expect(prompt).toContain("props.statusTick?.() ?? localStatusTick()")
    expect(sidebar).not.toContain("1_000")
    expect(sidebar).not.toContain("clockId")
    expect(sidebar).not.toContain("clockTick")
    expect(sidebar).not.toContain("Elapsed")
    expect(sidebar).not.toContain("tokens")
    expect(sidebar).not.toContain("sidebar-eta")
    expect(sidebar).not.toContain("./usage")
  })

  test("keeps queued sidebar delete controls stable for fixed-width glyphs", async () => {
    const sidebar = await fs.readFile(SIDEBAR_SRC, "utf8")
    const start = sidebar.indexOf("<For each={queued()}>")
    const end = sidebar.indexOf("<Show when={todoRemaining()", start)
    const queuedBlock = sidebar.slice(start, end)

    expect(sidebar).toContain('const QUEUED_DELETE_ICON = "x"')
    expect(sidebar).toContain("const QUEUED_DELETE_ICON_WIDTH = 2")
    expect(queuedBlock).toContain("width={QUEUED_DELETE_ICON_WIDTH}")
    expect(queuedBlock).toContain("dropQueued(item.id)")
    expect(queuedBlock).toContain("<text style={{ fg: theme.warning }}>{QUEUED_DELETE_ICON}</text>")
    // The pause/resume, steer, and edit controls are also fixed-width boxes so
    // wide glyphs stay aligned.
    expect(queuedBlock).toContain("width={QUEUED_SEND_ICON_WIDTH}")
    expect(queuedBlock).toContain("void togglePauseQueued(item.id)")
    expect(queuedBlock).toContain("width={QUEUED_STEER_ICON_WIDTH}")
    expect(queuedBlock).toContain("void steerQueued(item.id)")
    expect(queuedBlock).toContain("width={QUEUED_EDIT_ICON_WIDTH}")
    expect(queuedBlock).toContain("editQueued(item.id)")
    // Click handlers stay on the width-boxed containers, never on <text> (wide
    // emoji measured inside an interactive text node misaligns the row).
    expect(queuedBlock).not.toMatch(/<text[^>]*onMouseUp/)
  })

  test("keeps the theme dialog reactive while custom themes hydrate", async () => {
    const dialog = await fs.readFile(THEME_DIALOG_SRC, "utf8")

    expect(dialog).toContain("createMemo")
    expect(dialog).toContain("ensureCustomThemesLoaded")
  })

  test("keeps one malformed custom theme from breaking custom theme hydration", async () => {
    const theme = await fs.readFile(THEME_SRC, "utf8")

    expect(theme).toContain('const log = Log.create({ service: "tui.theme" })')
    expect(theme).toContain("Filesystem.readJson<ThemeJson>(item).catch")
    expect(theme).toContain('log.warn("failed to load custom theme"')
    expect(theme).toContain("if (!theme) continue")
    // Themes must also resolve in both modes before entering the picker, so a
    // typo'd color reference can't crash the TUI during live preview.
    expect(theme).toContain('log.warn("skipping invalid custom theme"')
    expect(theme).toContain("result[name] = theme")
    expect(theme).not.toContain("result[name] = await Filesystem.readJson(item)")
  })

  test("avoids async onMount in the provider oauth dialog flow", async () => {
    const dialogProvider = await fs.readFile(DIALOG_PROVIDER_SRC, "utf8")

    expect(dialogProvider).not.toContain("onMount(async")
    expect(dialogProvider).toContain("let cancelled = false")
  })

  test("handles provider dialog async actions without leaking unhandled rejections", async () => {
    const dialogProvider = await fs.readFile(DIALOG_PROVIDER_SRC, "utf8")

    expect(dialogProvider).toContain("function runProviderDialogAction(")
    // Must return the promise (not fire-and-forget) so DialogSelect's
    // confirmInFlight latch spans nested Disconnect/Replace menus.
    expect(dialogProvider).toContain("return Promise.resolve()")
    expect(dialogProvider).toContain('log.warn("provider dialog action failed"')
    expect(dialogProvider).toContain('action: "select-provider"')
  })

  test("keeps the api-key and oauth-code prompts open until auth resolves (gh#257)", async () => {
    const dialogProvider = await fs.readFile(DIALOG_PROVIDER_SRC, "utf8")

    // The auth prompts await their result via DialogPrompt's onConfirm and opt
    // out of auto-close so empty input / invalid codes keep the dialog open and
    // can surface inline error state instead of closing before the async result.
    expect(dialogProvider).toContain("onConfirm={async (value) =>")
    expect(dialogProvider).toContain("autoClose={false}")
    // Empty API key keeps the dialog open with a message instead of closing.
    expect(dialogProvider).toContain('message: uiText("ui.apiKeyIsRequired")')
    // Invalid oauth code stays in the dialog and shows the inline error state,
    // surfacing the server's message rather than a generic "Invalid code".
    expect(dialogProvider).toContain('setError(sdkErrorMessage(result.error, "Invalid code"))')
  })

  test("refreshes provider-backed runtime state after connect and disconnect flows", async () => {
    const dialogProvider = await fs.readFile(DIALOG_PROVIDER_SRC, "utf8")

    expect(dialogProvider).toContain("await sdk.client.instance.dispose()")
    expect(dialogProvider).toContain("await sync.bootstrap()")
    expect(dialogProvider).toContain("function selectDefaultModelForProvider(")
    expect(dialogProvider).toContain("local.model.set({ providerID, modelID }, { recent: true })")
    expect(dialogProvider).toContain(
      'toast.show({ variant: "success", message: t("status.disconnected", { name: provider.name }) })',
    )
    expect(dialogProvider).toContain(
      'toast.show({ variant: "success", message: t("status.connected", { name: provider.name }) })',
    )
    expect(dialogProvider).toContain("dialog.replace(() => <DialogModel providerID={provider.id} />)")
    expect(dialogProvider).toContain("dialog.clear()")
  })

  test("keeps app-level lazy dialog loaders marker-guarded and user-visible on failure", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")
    const dialogs = await fs.readFile(path.join(TUI_ROOT, "tui-dialogs.tsx"), "utf8")
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")

    expect(app).toContain("createTuiDialogLoaders")
    expect(dialogs).toContain("const marker = input.dialog.stack")
    expect(dialogs).toContain("pendingDialogLoads.get(input.dialog) === request && input.dialog.stack === marker")
    expect(dialogs).toContain("if (!view || !current()) return")
    expect(dialogs).toContain('fail: "Failed to open provider dialog"')
    expect(dialogs).toContain('fail: "Failed to open model dialog"')
    expect(dialogs).toContain('fail: "Failed to open session list"')
    expect(dialogs).toContain('fail: "Failed to open workspace list"')
    expect(dialogs).toContain('fail: "Failed to open agent list"')
    expect(dialogs).toContain('fail: "Failed to open MCP list"')
    expect(dialogs).toContain('fail: "Failed to open status"')
    expect(dialogs).toContain('fail: "Failed to open themes"')
    expect(dialogs).toContain('fail: "Failed to open help"')

    expect(prompt).toContain("if (dialog.stack.at(-1) !== marker) return")
    expect(prompt).toContain('toast.show({ message: uiText("ui.failedToOpenProviderDialog"), variant: "error" })')
  })

  test("opens docs through a failure-safe app command", async () => {
    const commands = await fs.readFile(APP_COMMANDS_SRC, "utf8")

    expect(commands).toContain('value: "docs.open"')
    expect(commands).toContain('Log.Default.warn("failed to open docs", { error })')
    expect(commands).toContain('message: error instanceof Error ? error.message : "Failed to open docs"')
    expect(commands).toContain("dialog.clear()")
  })

  test("surfaces error-boundary issue URL copy failures instead of silently rejecting", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).toContain("const [copyError, setCopyError] = createSignal<string | undefined>()")
    expect(app).toContain("void Clipboard.copy(issueURL.toString())")
    expect(app).toContain('setCopyError(error instanceof Error ? error.message : "Failed to copy issue URL")')
    expect(app).toContain("{copyError() && <text fg={colors.muted}>{copyError()}</text>}")
  })

  test("keeps startup and continue fork retries bounded, gated, and cancellable", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).toContain("const RETRY_DELAY_MS = 250")
    expect(app).toContain("const MAX_SESSION_FORK_ATTEMPTS = 3")
    expect(app).toContain("const retryTimers = new Set<() => void>()")
    expect(app).toContain("let forkRetryDisposed = false")
    expect(app).toContain("for (const cancel of retryTimers) cancel()")
    expect(app).toContain("retryTimers.clear()")
    expect(app).toContain("retryTimers.delete(cancel)")
    expect(app).toContain('name: "app-session-fork-retry"')
    expect(app).toContain("if (forkRetryDisposed) return")
    expect(app).toContain('toast.show({ message: uiText("ui.failedToForkSession"), variant: "error" })')
    expect(app).toContain("if (continued || !sync.data.session_loaded || !args.continue) return")
    expect(app).toContain(
      "if (startupForkStarted || !sync.data.session_loaded || !args.sessionID || !args.fork) return",
    )
    expect(app).toContain('forkSessionWithRetries({ sessionID, source: "continue" })')
    expect(app).toContain('forkSessionWithRetries({ sessionID: args.sessionID, source: "startup" })')
  })

  test("handles command dispatch async actions without leaking unhandled rejections", async () => {
    const dialogCommand = await fs.readFile(DIALOG_COMMAND_SRC, "utf8")

    expect(dialogCommand).toContain("function runCommandAction(")
    expect(dialogCommand).toContain('log.warn("command action failed"')
    expect(dialogCommand).toContain('runCommandAction(option, "keybind")')
    expect(dialogCommand).toContain('runCommandAction(option, "trigger")')
    expect(dialogCommand).toContain('runCommandAction(option, "slash")')
    expect(dialogCommand).toMatch(/await executor\s*\.execute\(option, route, args\)\s*\.catch\(/)
    expect(dialogCommand).toContain('if (result.status === "error")')
  })

  test("waits for provider and model readiness before home prompt auto-submit", async () => {
    const home = await fs.readFile(HOME_SRC, "utf8")

    expect(home).toContain("sync.data.provider_loaded")
    expect(home).toContain("local.model.current()")
    expect(home).not.toContain("sync.ready && local.model.ready")
  })

  test("keeps autocomplete free of interval polling for prompt anchor tracking", async () => {
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")

    expect(autocomplete).toContain("scheduleMicrotaskTask")
    expect(autocomplete).not.toContain("setInterval(")
  })

  test("keeps TUI microtasks behind the named background task boundary", async () => {
    const backgroundTask = await fs.readFile(BACKGROUND_TASK_SRC, "utf8")
    const microtask = await fs.readFile(MICRO_TASK_SRC, "utf8")
    const files = [
      AUTOCOMPLETE_SRC,
      DIALOG_EXPORT_OPTIONS_SRC,
      DIALOG_PROMPT_SRC,
      DIALOG_SELECT_SRC,
      DIALOG_SRC,
      PROMPT_SRC,
      SESSION_ROUTE_SRC,
    ]

    expect(backgroundTask).toContain('Log.create({ service: "tui.background-task" })')
    expect(backgroundTask).toContain("taskName: input.name")
    expect(backgroundTask).toContain('"tui background task failed"')
    expect(backgroundTask).toContain('"tui background task error handler failed"')
    expect(microtask).toContain("return runTuiBackgroundTask(task, input)")

    for (const file of files) {
      const text = await fs.readFile(file, "utf8")
      for (const match of text.matchAll(/scheduleMicrotaskTask\(/g)) {
        const call = text.slice(match.index, match.index + 500)
        expect(call, file).toContain("name:")
      }
    }
  })

  test("keeps TUI component timers behind the named timer boundary", async () => {
    const timer = await fs.readFile(TIMER_SRC, "utf8")
    const app = await fs.readFile(APP_SRC, "utf8")
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const promptSubmit = await fs.readFile(PROMPT_SUBMIT_CONTROLLER_SRC, "utf8")
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")
    const toast = await fs.readFile(TOAST_SRC, "utf8")
    const keybind = await fs.readFile(path.join(TUI_ROOT, "context/keybind.tsx"), "utf8")
    const pulse = await fs.readFile(path.join(TUI_ROOT, "routes/session/autonomous-pulse.ts"), "utf8")

    expect(timer).toContain("runTuiBackgroundTask")
    expect(timer).toContain("clearTimeout(timer)")
    expect(timer).toContain("clearInterval(timer)")
    expect(timer).toContain("handle.unref?.()")

    for (const [text, name] of [
      [app, "app-session-fork-retry"],
      [prompt, "prompt-status-tick"],
      [promptSubmit, "prompt-route-handoff"],
      [prompt, "prompt-retry-countdown"],
      [session, "session-status-tick"],
      [session, "session-sync-retry"],
      [session, "session-scroll-to-bottom"],
      [session, "session-pinned-input-geom"],
      [toast, "toast-auto-dismiss"],
      [keybind, "keybind-leader-timeout"],
      [pulse, "autonomous-pulse"],
    ]) {
      expect(text).toContain(`name: "${name}"`)
    }
  })

  test("keeps TUI listener and process handlers behind named lifecycle cleanup", async () => {
    const lifecycle = await fs.readFile(LIFECYCLE_SRC, "utf8")
    const sdk = await fs.readFile(SDK_SRC, "utf8")
    const resilientStream = await fs.readFile(RESILIENT_STREAM_SRC, "utf8")
    const bootstrapRunner = await fs.readFile(SYNC_BOOTSTRAP_RUNNER_SRC, "utf8")
    const thread = await fs.readFile(THREAD_SRC, "utf8")
    const worker = await fs.readFile(WORKER_SRC, "utf8")
    const reconnect = await fs.readFile(RECONNECT_RECOVERY_SRC, "utf8")

    expect(lifecycle).toContain('Log.create({ service: "tui.lifecycle" })')
    expect(lifecycle).toContain("target.addEventListener(type, listener, input.options)")
    expect(lifecycle).toContain("target.removeEventListener(type, listener, input.options)")
    expect(lifecycle).toContain("process.on(event, handler)")
    expect(lifecycle).toContain("process.off(event, handler)")
    // The shared crash-handler helper derives named handlers from the prefix.
    expect(lifecycle).toContain("`${prefix}-uncaught-exception`")
    expect(lifecycle).toContain("`${prefix}-unhandled-rejection`")

    expect(sdk).toContain("scheduleTuiTimeout(flush")
    expect(sdk).toContain('name: "sdk-event-batch-flush"')
    expect(sdk).toContain("registerTuiEventListener(abort.signal")
    expect(sdk).toContain("registerTuiEventListener(ctrl.signal")
    expect(sdk).toContain("runTuiCleanup(unsub")
    expect(resilientStream).toContain("registerTuiEventListener(options.signal")
    expect(bootstrapRunner).toContain("registerTuiEventListener(signal")
    expect(reconnect).toContain("scheduleTuiTimeout(")
    expect(reconnect).toContain('name: "reconnect-recovery-stabilize"')

    expect(thread).toContain("registerTuiProcessHandler")
    // uncaught/unhandled crash handlers moved into the shared registerTuiCrashHandlers
    // helper (names derived from the "thread" prefix); thread keeps SIGUSR2 directly.
    // Rejections are non-fatal by policy: thread passes an explicit onRejection
    // that logs + records diagnostics and lets the session continue.
    expect(thread).toContain("registerTuiCrashHandlers(error, {")
    expect(thread).toContain('namePrefix: "thread",')
    expect(thread).toContain("onRejection: createTuiRejectionHandler(")
    expect(thread).toContain('name: "thread-sigusr2-reload"')
    expect(thread).not.toContain('process.on("uncaughtException"')
    expect(thread).not.toContain('process.off("uncaughtException"')
    expect(worker).toContain("registerTuiProcessHandler")
    expect(worker).toContain('name: "worker-unhandled-rejection"')
    expect(worker).toContain('name: "worker-uncaught-exception"')
    expect(worker).not.toContain('process.on("unhandledRejection"')
  })

  test("keeps AX Code TUI renderable operations behind named safety helpers", async () => {
    const safety = await fs.readFile(RENDERABLE_SAFETY_SRC, "utf8")
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const dialog = await fs.readFile(DIALOG_SRC, "utf8")
    const keybind = await fs.readFile(path.join(TUI_ROOT, "context/keybind.tsx"), "utf8")
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")
    const dialogSelect = await fs.readFile(DIALOG_SELECT_SRC, "utf8")

    expect(safety).toContain('Log.create({ service: "tui.renderable-safety" })')
    expect(safety).toContain("export function focusRenderable")
    expect(safety).toContain("export function blurRenderable")
    expect(safety).toContain("export function renderableChildren")
    expect(safety).toContain("export function findRenderableChild")

    expect(session).toContain("renderableChildren<ScrollChild>")
    expect(session).toContain("findRenderableChild<ScrollChild>")
    expect(session).toContain("focusRenderable(promptRef.current")
    expect(prompt).toContain("focusRenderable(input")
    expect(prompt).toContain("blurRenderable(input")
    expect(prompt).toContain("focusRenderable(r.target")
    expect(dialog).toContain("renderableChildren<Renderable>")
    expect(dialog).toContain("focusRenderable(focus")
    expect(dialog).toContain("blurRenderable(focus")
    expect(keybind).toContain("focusRenderable(focus")
    expect(keybind).toContain("blurRenderable(focus")
    expect(autocomplete).toContain("findRenderableChild<{")
    expect(dialogSelect).toContain("findRenderableChild<{")
  })

  test("prioritizes file attachment suggestions for bare @ autocomplete", async () => {
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")

    // File attachments stay first; the static reference forms (@diff, @git:N, ...) come last (ADR-236).
    expect(autocomplete).toMatch(
      /store\.visible === "@"\s*\?\s*\[\.\.\.\(filesValue \|\| \[\]\), \.\.\.mcpResources\(\), \.\.\.agentsValue, \.\.\.refsValue\]\s*:\s*\[\.\.\.commandsValue\]/,
    )
  })

  test("handles prompt session interrupts without leaking unhandled rejections", async () => {
    const commands = await fs.readFile(PROMPT_COMMANDS_SRC, "utf8")

    expect(commands).toContain('log.warn("prompt session interrupt failed"')
    expect(commands).toContain('message: error instanceof Error ? error.message : "Failed to interrupt session"')
    expect(commands).toContain("void sdk.client.session")
    expect(commands).toContain(".abort({")
    expect(commands).toContain(".catch((error) => {")
  })

  test("keeps pending prompt submission cancellable with explicit stage state", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const submit = await fs.readFile(PROMPT_SUBMIT_CONTROLLER_SRC, "utf8")

    expect(prompt).toContain("pendingSubmitKeyIntent")
    expect(prompt).toContain("cancelPendingSubmit")
    expect(submit).toContain("new AbortController()")
    expect(submit).toContain("let submitInFlight = false")
    expect(submit).toContain("submitRunID++")
    expect(submit).toContain("cancelRouteHandoff = undefined")
    expect(submit).toContain("if (startingNewSession) sessionID = SessionID.descending()")
    expect(submit).toContain("setSubmitPending(true)")
    expect(submit).toContain('setSubmitStage("dispatching")')
    expect(prompt).toContain("pending: submitPending() || submitController.submitInFlight")
    expect(prompt).toContain("useTextareaKeybindings({ submit: false, interceptEnter: true })")
    expect(prompt).toContain("function isPromptSubmitKey(event: KeyEvent)")
    expect(prompt).toContain("isUnmodifiedPromptSubmitKey(event)")
    expect(prompt).toContain("useKeyboard((evt) => {")
    expect(prompt).toContain("evt.stopPropagation()")
    expect(prompt).toContain("isPromptSubmitKey(e)")
    expect(prompt).toContain("submitSafely()")
    expect(prompt).toContain("function submitSafely()")
    expect(prompt).not.toContain("onSubmit={submit}")
    expect(prompt).toContain("pendingSubmitStatusText(submitStage())")
  })

  test("routes autocomplete Enter before prompt submit while submit still prioritizes slash dispatch", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")

    const keyboardHandlerStart = prompt.indexOf("useKeyboard((evt) => {")
    const keyboardHandlerEnd = prompt.indexOf("const fileStyleId", keyboardHandlerStart)
    const keyboardHandler = prompt.slice(keyboardHandlerStart, keyboardHandlerEnd)
    expect(keyboardHandler).toContain("if (pasteSubmitGate.deferSubmitUntilPasteHandled())")
    expect(keyboardHandler).toContain("if (autocomplete.onKeyDown(evt)) return")
    expect(autocomplete).toContain(
      'if (name === "return" || name === "enter" || name === "linefeed" || name === "kpenter")',
    )
    expect(autocomplete).toContain("if (!selected) {")
    expect(autocomplete).toContain("return false")
    expect(autocomplete).toContain("return true")
    expect(autocomplete).toContain("if (!select()) return false")
    expect(autocomplete).toContain("onKeyDown: (e: KeyEvent) => boolean")

    const submitSrc = await fs.readFile(PROMPT_SUBMIT_CONTROLLER_SRC, "utf8")
    const submitStart = submitSrc.indexOf("async function submit()")
    const submitEnd = submitSrc.indexOf("const selectedModel", submitStart)
    const submitBody = submitSrc.slice(submitStart, submitEnd)
    const slashDispatch = submitBody.indexOf("command.trySlash(slashName)")
    const autocompleteReturn = submitBody.indexOf("if (autocomplete?.visible && !options?.steer) {")

    expect(slashDispatch).toBeGreaterThan(-1)
    expect(autocompleteReturn).toBeGreaterThan(-1)
    expect(slashDispatch).toBeLessThan(autocompleteReturn)
    const slashDispatchBlock = submitBody.slice(slashDispatch, autocompleteReturn)
    expect(slashDispatchBlock).toContain("clearPromptDraft()")
    expect(submitBody).toContain("const slashHasArguments = slashToken ? routedText.trim() !== slashToken : false")
    expect(submitBody).toContain('workRouted.kind === "prompt"')

    const textareaSubmitStart = prompt.indexOf("if (isPromptSubmitKey(e)) {")
    const textareaSubmitEnd = prompt.indexOf("// Handle clipboard paste", textareaSubmitStart)
    const textareaSubmitBody = prompt.slice(textareaSubmitStart, textareaSubmitEnd)
    const autocompleteConsume = textareaSubmitBody.indexOf("if (autocomplete.onKeyDown(e)) return")
    const preventDefault = textareaSubmitBody.indexOf("e.preventDefault()")
    const submitCall = textareaSubmitBody.indexOf("submitSafely()")
    expect(autocompleteConsume).toBeGreaterThan(-1)
    expect(preventDefault).toBeGreaterThan(autocompleteConsume)
    expect(submitCall).toBeGreaterThan(preventDefault)
  })

  test("exposes durable backend prompt commands in slash autocomplete", async () => {
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")
    const displayCommands = await fs.readFile(DISPLAY_COMMANDS_SRC, "utf8")

    // Server-side Command.Default builtins must be allowlisted or "/" autocomplete hides them.
    expect(autocomplete).toContain('"goal"')
    expect(autocomplete).toContain('"council"')
    expect(autocomplete).toContain('"plan"')
    expect(autocomplete).toContain('"debug"')
    expect(autocomplete).toContain('"verified-fix"')
    expect(autocomplete).toContain("MERGE_AND_SYNC_GITHUB")
    expect(autocomplete).not.toContain('"adr"')
    expect(autocomplete).not.toContain('"prd"')
    expect(autocomplete).toContain("defaultCommandSlashAllowlist")
    expect(autocomplete).not.toContain('serverCommand.source === "skill") continue')
    expect(displayCommands).toContain('title: uiText("ui.viewSessionGoal")')
    expect(displayCommands).toContain('value: "session.goal"')
    expect(displayCommands).not.toContain('name: "goal"')
  })

  test("deduplicates server commands that match client-side slash names in autocomplete", async () => {
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")

    // The commands memo must collect client-side slash names and skip
    // server-side commands whose name collides, preventing a duplicate
    // entry whose onSelect only inserts text (trailing space bypasses
    // the prompt's slash dispatch and routes to the server instead).
    expect(autocomplete).toContain("clientSlashNames")
    expect(autocomplete).toContain("clientSlashNames.has(serverCommand.name)")
  })

  test("hides assistant thinking spinner once the message has an error", async () => {
    const transcript = await fs.readFile(path.join(TUI_ROOT, "routes/session/transcript.tsx"), "utf8")

    expect(transcript).toContain("isAssistantThinkingActive")
    expect(transcript).toContain("sessionStatusType: statusType")
    expect(transcript).toContain('props.message.error?.name === "MessageAbortedError"')
  })

  test("keeps newly-created prompt sessions durable before the route handoff", async () => {
    const submit = await fs.readFile(PROMPT_SUBMIT_CONTROLLER_SRC, "utf8")

    expect(submit).toContain("const startingNewSession = sessionID == null")
    expect(submit).toContain("settlePromptLocally({ clearPrompt: !startingNewSession })")
    expect(submit).toContain("function settlePromptLocally(options: { clearPrompt: boolean })")
    expect(submit).toContain("finishPendingSubmit()")
    expect(submit).toContain("routeToSession(sessionID)")
    expect(submit).toContain("let cancelRouteHandoff: (() => void) | undefined")
    expect(submit).toContain('blurRenderable(input, { name: "prompt-route-handoff-blur" })')
    expect(submit).toContain("cancelRouteHandoff = scheduleTuiTimeout(")
    expect(submit).toContain('name: "prompt-route-handoff"')
    expect(submit).toContain("if (submitRunID !== runID) return")
    expect(submit).toContain("sdk.client.session.create(")
    // New sessions must be created in the intended workspace, not the pinned one.
    expect(submit).toContain("directory: props.workspaceID ?? sdk.baseDirectory")
    expect(submit).toContain("upsertSessionInStore(createdSession)")
    expect(submit).toContain('setSubmitStage("dispatching")')
    expect(submit.indexOf("upsertSessionInStore(createdSession)")).toBeLessThan(
      submit.lastIndexOf("routeToSession(sessionID)"),
    )
    expect(submit.indexOf('path: "prompt_async"')).toBeLessThan(submit.lastIndexOf("routeToSession(sessionID)"))
    expect(submit).not.toContain("releaseSubmitAbort()")
    expect(submit).not.toContain("await Promise.resolve()")
  })

  test("initializes session sdk before reactive workspace effects use it", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")

    expect(session.indexOf("const sdk = useSDK()")).toBeLessThan(
      session.indexOf("sdk.setWorkspace(session()?.directory)"),
    )
  })

  test("declares subagentStatus before footerLayout so prompt startup avoids TDZ", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const subagentStatus = prompt.indexOf("const subagentStatus = createMemo")
    const footerLayout = prompt.indexOf("const footerLayout = createMemo")

    expect(subagentStatus).toBeGreaterThan(-1)
    expect(footerLayout).toBeGreaterThan(-1)
    expect(subagentStatus).toBeLessThan(footerLayout)
  })

  test("keeps animated spinners out of the compiled runtime render path", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const spinner = await fs.readFile(SPINNER_SRC, "utf8")
    const profile = await fs.readFile(SPINNER_PROFILE_SRC, "utf8")
    const liveness = await fs.readFile(LIVENESS_VIEW_MODEL_SRC, "utf8")

    expect(profile).toContain('runtimeMode()) !== "compiled"')
    expect(spinner).toContain("shouldUseTuiAnimations")
    // prompt delegates animation gating to liveness-view-model rather than
    // calling shouldUseTuiAnimations directly
    expect(liveness).toContain("shouldUseTuiAnimations")
    expect(prompt).toContain("footerLivenessIndicator")
    expect(prompt).toContain('type === "native-spinner"')
  })

  test("keeps the disabled-animation spinner fallback on the shared 2-cell gutter", async () => {
    const spinner = await fs.readFile(SPINNER_SRC, "utf8")

    // The animated spinner paints [1-cell glyph][1-cell gap] before its text.
    // The static fallback prefix must keep that 2-cell gutter so every row a
    // Spinner leads stays aligned when animations are off; "..." spans 4
    // cells and "·" has East-Asian-ambiguous width, so both are banned.
    expect(spinner).toContain('DEFAULT_FALLBACK_PREFIX = "- "')
    expect(spinner).not.toContain('"... "')
  })

  test("keeps tool row gutters stable across running, pending, and finished states", async () => {
    const primitives = await fs.readFile(TOOL_PRIMITIVES_SRC, "utf8")
    const inlineStart = primitives.indexOf("export function InlineTool")
    const blockStart = primitives.indexOf("export function BlockTool")
    const inline = primitives.slice(inlineStart, blockStart)
    const block = primitives.slice(blockStart)

    // InlineTool: the spinner glyph, the completed icon, and the pending
    // "..." marker must all paint at the box gutter (paddingLeft 3) with the
    // label two cells later, so the row never shifts when its state changes.
    // A per-state <text paddingLeft={...}> reintroduces the old skew.
    expect(inline).toContain("paddingLeft={3}")
    expect(inline).not.toContain("<text paddingLeft=")

    // BlockTool: the finished title renders the same stripped text as the
    // spinner row and indents by the shared glyph gutter, so the title
    // column does not move when the spinner stops.
    expect(block).toContain("{toolTitleText(props.title)}")
    expect(block).toContain("paddingLeft={TOOL_TITLE_GLYPH_GUTTER}")
    expect(block).not.toContain(".replace(/^# /")
  })

  test("renders the reasoning label as a real localized row without markdown underscores", async () => {
    const transcript = await fs.readFile(TRANSCRIPT_VIEW_SRC, "utf8")
    const start = transcript.indexOf("function ReasoningPart")
    const end = transcript.indexOf("function TextPart", start)
    const reasoning = transcript.slice(start, end)

    // The literal "_Thinking:_ " prefix showed raw markdown underscores in
    // the transcript. The label is now a separate localized italic row that
    // both branches paint identically, so the finalize swap changes no row.
    expect(reasoning).not.toContain("_Thinking:_")
    expect(reasoning).toContain("attributes={TextAttributes.ITALIC}")
    expect(reasoning).toContain('{uiText("ui.thinking")}')
  })

  test("gates reasoning cleaning inside the memo and keeps it behind the paint throttle", async () => {
    const transcript = await fs.readFile(TRANSCRIPT_VIEW_SRC, "utf8")
    const start = transcript.indexOf("function ReasoningPart")
    const end = transcript.indexOf("function TextPart", start)
    const reasoning = transcript.slice(start, end)

    // Solid memos recompute eagerly even when nothing reads them (pinned in
    // test/cli/tui/unobserved-memo.test.ts). So the throttle has to sit between
    // the store text and the cleaning, and the hidden-thinking check has to
    // return before the painted text is read, inside the same memo. A check in
    // `visible` alone left every hidden part cleaning at paint rate, and an
    // eager `display` memo re-split the text on each paint although only the
    // finished branch renders it.
    const throttle = reasoning.indexOf("createStreamPaintThrottle({")
    const content = reasoning.indexOf("const content = createMemo(() => {")
    const visible = reasoning.indexOf("const visible = createMemo(() => {")
    expect(throttle).toBeGreaterThan(-1)
    expect(content).toBeGreaterThan(throttle)
    expect(visible).toBeGreaterThan(content)
    expect(reasoning.slice(throttle, content)).toContain("text: () => props.part.text")
    const contentBody = reasoning.slice(content, visible)
    // The return itself, not merely the call: a bare `ctx.showThinking()` that
    // fell through would still clean the text.
    const gate = 'if (!ctx.showThinking()) return ""'
    expect(contentBody).toContain(gate)
    expect(contentBody.indexOf(gate)).toBeLessThan(contentBody.indexOf("paintedRaw()"))
    // A finished part is cleaned from its own text: the throttled copy is only
    // updated by the paint effect, which runs after this memo, so reading it at
    // the finalize swap saw the previous (possibly empty) paint and dropped the
    // block for a frame.
    expect(contentBody).toContain("props.part.time.end !== undefined ? props.part.text : paintedRaw()")
    expect(reasoning).not.toContain("const display = createMemo(")
    expect(reasoning).toContain("display={codeDisplayView(")
  })

  test("blends the autonomous pulse only for the live text part", async () => {
    const transcript = await fs.readFile(TRANSCRIPT_VIEW_SRC, "utf8")
    const start = transcript.indexOf("const autonomousBg = createMemo(() => {")
    expect(start).toBeGreaterThan(-1)
    const body = transcript.slice(start, transcript.indexOf("})", start))

    // pulsePhase is one module-level signal shared by every mounted TextPart,
    // and Solid memos recompute eagerly even without readers. An ungated memo
    // blended a color at 10 Hz in every historical part of the transcript
    // while any autonomous answer was live. Pinned as the return itself, which
    // has to come before the signal is read.
    const gate = "if (!isLiveAutonomous()) return undefined"
    expect(body).toContain(gate)
    expect(body.indexOf(gate)).toBeLessThan(body.indexOf("pulsePhase()"))
  })

  test("keeps the footer A/X pixel morph owned by the footer component", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const footer = await fs.readFile(FOOTER_ANIMATION_SRC, "utf8")

    // The footer busy indicator is the A/X brand mark drawn in braille (the
    // only CJK-safe dot-matrix family) by component/footer-animation. The local
    // 8-cell "Knight Rider" scanner (createFrames/createColors), its
    // Ambiguous-width block glyphs, ax-tui's one-line <spinner>, and astral
    // emoji must not come back.
    expect(prompt).toContain("FooterAnimationSpinner")
    expect(footer).toContain("brailleDotBit")
    expect([...footer].some((char) => (char.codePointAt(0) ?? 0) >= 0x1f000)).toBe(false)
    for (const banned of ["AxTuiSpinner", "createFrames", "createColors", "ui/spinner"]) {
      expect(footer).not.toContain(banned)
      expect(prompt).not.toContain(banned)
    }
  })

  test("keeps session route view namespaces distinct from core session namespaces", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")
    const wrappers = [
      { src: SESSION_COMPARE_SRC, core: "SessionCompare", view: "SessionCompareView" },
      { src: SESSION_DRE_SRC, core: "SessionDre", view: "SessionDreView" },
      { src: SESSION_ROLLBACK_SRC, core: "SessionRollback", view: "SessionRollbackView" },
    ]

    expect(session).not.toContain("shouldRenderSessionSidebar")
    expect(session).not.toContain("sidebarRenderEnabled")

    for (const wrapper of wrappers) {
      const text = await fs.readFile(wrapper.src, "utf8")

      expect(text).toContain(`import { ${wrapper.core} as ${wrapper.core}Core }`)
      expect(text).toContain(`export namespace ${wrapper.view}`)
      expect(text).not.toContain(`export namespace ${wrapper.core} {`)
    }
  })

  test("handles pasted SVG and image read failures without silently falling back to raw paths", async () => {
    const paste = await fs.readFile(PROMPT_PASTE_SRC, "utf8")

    expect(paste).toContain('host.log.warn("prompt svg paste read failed"')
    expect(paste).toContain('message: error instanceof Error ? error.message : "Failed to read pasted SVG"')
    expect(paste).toContain('host.log.warn("prompt image paste read failed"')
    expect(paste).toContain('message: error instanceof Error ? error.message : "Failed to read pasted image"')
    expect(paste).toContain("event.preventDefault()")
    expect(paste).toContain("return undefined")
  })

  test("syncs prompt store immediately after terminal paste inserts", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")
    const refreshStart = prompt.indexOf("function requestInputLayoutRefresh")
    const refreshEnd = prompt.indexOf("function clearPromptDraft", refreshStart)
    const refreshBody = prompt.slice(refreshStart, refreshEnd)
    const syncStart = prompt.indexOf("function syncPromptInputFromRenderable")
    const syncEnd = prompt.indexOf("function requestInputLayoutRefresh", syncStart)
    const syncBody = prompt.slice(syncStart, syncEnd)
    const paste = await fs.readFile(PROMPT_PASTE_SRC, "utf8")
    const pasteStart = paste.indexOf("async function handleTerminalPaste(event: PasteEvent)")
    const pasteEnd = paste.indexOf("async function pasteClipboardText", pasteStart)
    const pasteBody = paste.slice(pasteStart, pasteEnd)

    expect(refreshBody).toContain("syncPromptInputFromRenderable({ autocomplete: options.autocomplete })")
    expect(syncBody).toContain("sanitizePromptInput(raw)")
    expect(syncBody).toContain('setStore("prompt", "input", value)')
    expect(syncBody).toContain("if (options.autocomplete === false) autocomplete?.hide()")
    expect(syncBody).toContain("autocomplete?.onInput(value)")
    expect(autocomplete).toContain("hide: () => void")
    expect(autocomplete).toContain("hide,")
    expect(prompt).toContain("let suppressAutocompleteOnNextContentChange = false")
    expect(prompt).toContain("function suppressAutocompleteForNextContentChange()")
    expect(prompt).toContain("createPromptPasteSubmitGate")
    expect(prompt).toContain("pasteSubmitGate.deferSubmitUntilPasteHandled()")
    expect(prompt).toContain("onPaste={paste.handleTerminalPaste}")
    expect(prompt).toContain("const suppressAutocomplete = suppressAutocompleteOnNextContentChange")
    expect(prompt).toContain(
      "syncPromptInputFromRenderable({ autocomplete: suppressAutocomplete ? false : undefined })",
    )
    expect(pasteBody).toContain("event.preventDefault()")
    expect(pasteBody).toContain("host.suppressAutocompleteForNextContentChange()")
    expect(pasteBody).toContain("host.input.insertText(normalizedText)")
    expect(pasteBody).toContain("host.requestInputLayoutRefresh({ autocomplete: false })")
  })

  test("keeps dialog selection post-update work on cancellable microtasks", async () => {
    const dialogSelect = await fs.readFile(DIALOG_SELECT_SRC, "utf8")

    expect(dialogSelect).toContain("scheduleMicrotaskTask")
    expect(dialogSelect).toContain("function runDialogSelectAction(")
    expect(dialogSelect).toContain('"dialog select action failed"')
    expect(dialogSelect).toContain('"dialog select keybind failed"')
    expect(dialogSelect).toContain('"Failed to complete the selected action"')
    expect(dialogSelect).toContain("return Promise.resolve()")
    expect(dialogSelect).toContain("onSubmit={confirmSelected}")
    expect(dialogSelect).toContain('keyBindings={[{ name: "return", action: "submit" }]}')
    expect(dialogSelect).toContain("confirmInFlight")
    expect(dialogSelect).toContain("height={1}")
    expect(dialogSelect).toContain('overflow="hidden"')
    expect(dialogSelect).toContain('wrapMode="none"')
    expect(dialogSelect).not.toContain("setTimeout(")
  })

  test("keeps dialog focus handoff work on cancellable microtasks", async () => {
    for (const file of [DIALOG_SRC, DIALOG_PROMPT_SRC, DIALOG_EXPORT_OPTIONS_SRC]) {
      const text = await fs.readFile(file, "utf8")

      expect(text).toContain("scheduleMicrotaskTask")
      expect(text).not.toContain("setTimeout(")
    }
  })

  test("handles dialog prompt async confirms without leaking unhandled rejections", async () => {
    const dialogPrompt = await fs.readFile(DIALOG_PROMPT_SRC, "utf8")

    expect(dialogPrompt).toContain("function runDialogPromptAction(")
    expect(dialogPrompt).toContain('log.warn("dialog prompt confirm failed"')
    expect(dialogPrompt).toContain("void Promise.resolve()")
    expect(dialogPrompt).toContain("dialog.clear()")
  })

  test("handles dialog confirm async callbacks without leaking unhandled rejections", async () => {
    const dialogConfirm = await fs.readFile(DIALOG_CONFIRM_SRC, "utf8")

    expect(dialogConfirm).toContain("function runDialogConfirmAction(")
    expect(dialogConfirm).toContain('log.warn("dialog confirm action failed"')
    // The handler must run synchronously (before the callers' dialog.clear()
    // fires the item's onClose) so DialogConfirm.show resolves true/false, not
    // undefined; async follow-ups still route rejections to the toast.
    expect(dialogConfirm).toContain("void Promise.resolve(action()).catch(fail)")
    expect(dialogConfirm).not.toContain("void Promise.resolve()\n      .then(action)")
  })

  test("keeps dialog confirm cancel actions clickable when inactive", async () => {
    const dialogConfirm = await fs.readFile(DIALOG_CONFIRM_SRC, "utf8")

    expect(dialogConfirm).toContain("backgroundColor={key === store.active ? theme.primary : theme.backgroundElement}")
    expect(dialogConfirm).toContain('onMouseOver={() => setStore("active", key)}')
    expect(dialogConfirm).toContain('onMouseDown={() => setStore("active", key)}')
  })

  test("opens clicked tui links through a failure-safe browser launch path", async () => {
    const link = await fs.readFile(LINK_SRC, "utf8")

    expect(link).toContain('Log.Default.warn("link open failed"')
    expect(link).toContain('message: error instanceof Error ? error.message : "Failed to open link"')
    expect(link).toContain("void open(props.href).catch((error) => {")
  })

  test("keeps clipboard fallback writes from silently succeeding on failure or timeout", async () => {
    const clipboard = await fs.readFile(CLIPBOARD_SRC, "utf8")

    expect(clipboard).toContain('throw new Error("Timed out writing to clipboard")')
    expect(clipboard).toContain("input.then(")
    expect(clipboard).toContain('type: "error" as const')
    expect(clipboard).toContain("await waitForWrite(clipboardy.write(text))")
    expect(clipboard).not.toContain("await waitForWrite(clipboardy.write(text)).catch(() => {})")
  })

  test("clears console selections only after clipboard copy succeeds", async () => {
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(app).toContain("renderer.console.onCopySelection = async (text: string) => {")
    expect(app).toContain(".then(() => {")
    expect(app).toContain('toast.show({ message: uiText("ui.copiedToClipboard"), variant: "info", duration: 1500 })')
    expect(app).toContain("renderer.clearSelection()")
  })

  test("keeps session and permission derived state in component-scoped memos", async () => {
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")
    const permission = await fs.readFile(PERMISSION_PROMPT_SRC, "utf8")

    expect(session).toContain("const subagentTasks = createMemo(() => {")
    expect(session).not.toContain("const tasks = createMemo(() => {")
    expect(permission).toContain("const permissionInfo = createMemo(() => {")
    expect(permission).not.toContain("const current = info()")
  })

  test("keeps prompt editing and navigation resilient across duplicate summaries and wide characters", async () => {
    const prompt = await fs.readFile(PROMPT_SRC, "utf8")
    const promptHelpers = await fs.readFile(PROMPT_HELPERS_SRC, "utf8")
    const autocomplete = await fs.readFile(AUTOCOMPLETE_SRC, "utf8")
    const question = await fs.readFile(QUESTION_PROMPT_SRC, "utf8")

    expect(promptHelpers).toContain("function stringIndexFromDisplayOffset(")
    expect(promptHelpers).toContain("export function expandPromptTextParts(")
    const promptCommands = await fs.readFile(PROMPT_COMMANDS_SRC, "utf8")
    expect(promptCommands).toContain("const text = expandPromptTextParts(store.prompt.input, store.prompt.parts)")
    // End-of-buffer cursor checks go through endDisplayOffset: the native
    // buffer counts "\n" as 1 while stringWidth counts it as 0, so a raw
    // stringWidth comparison breaks history navigation on multi-line prompts.
    expect(prompt).toContain("input.cursorOffset === endDisplayOffset(input.plainText)")
    expect(prompt).toContain("input.cursorOffset = endDisplayOffset(input.plainText)")
    expect(prompt).not.toContain("stringWidth(input.plainText)")
    expect(promptCommands).toContain('message: uiText("ui.noEditorConfiguredSetVisualOrEditorToUseEditor")')
    // A server-generated user message (auto-route, plan_exit) moves the agent
    // chip and restores its model only for this session. Persisting it as the
    // agent's global override would shadow config pins in unrelated sessions.
    expect(prompt).not.toContain("local.model.set(msg.model)")
    expect(prompt).toContain("shouldAdoptMessageModelFromHistory(local.model.session.has(sessionID))")
    expect(prompt).toContain("local.model.session.set(sessionID, msg.model, msg.agent)")
    expect(prompt).toContain(
      "if (msg.model && msg.variant !== undefined && current && providerModelEquals(current, msg.model))",
    )
    expect(prompt).not.toContain("if (msg.variant) local.model.variant.set(msg.variant)")
    // A history message without a variant must not wipe the stored variant.
    expect(prompt).not.toContain(
      "if (msg.model && current && providerModelEquals(current, msg.model)) local.model.variant.set(msg.variant)",
    )
    expect(prompt).toContain("sanitizePromptInput(raw)")
    expect(prompt).toContain("if (!isRenderableAlive(input)) return")
    expect(prompt).toContain("syncInputCursorColor()")
    expect(prompt).not.toContain("if (inputBlocked()) input.cursorColor")
    expect(autocomplete).toContain("const rawPath = selected.path ?? selected.value ?? selected.display")
    expect(question).toContain("focusRenderable(val")
  })

  test("keeps dialogs, routes, and toasts following the guarded control flow", async () => {
    const dialogExport = await fs.readFile(DIALOG_EXPORT_OPTIONS_SRC, "utf8")
    const dialogHelp = await fs.readFile(DIALOG_HELP_SRC, "utf8")
    const route = await fs.readFile(ROUTE_SRC, "utf8")
    const toast = await fs.readFile(TOAST_SRC, "utf8")

    expect(dialogExport).toContain("dialog.clear()")
    expect(dialogHelp).toContain("<scrollbox")
    expect(dialogHelp).toContain("maxBodyHeight")
    // Native locale checks exercise help navigation and clear-before-close.
    // Keep Escape under the provider's selection/context-menu policy, and
    // prevent a return to an unscoped global help keyboard listener.
    expect(dialogHelp).toContain("dialog.registerEscapeHandler(clearSearch)")
    expect(dialogHelp).not.toContain("useKeyboard(")
    expect(route).toContain("function parseInitialRoute(")
    expect(toast).toContain("queue: [] as QueuedToast[]")
    expect(toast).toContain("function scheduleNextToast(entry: QueuedToast)")
  })

  test("keeps toast duration defaults under explicit caller control", async () => {
    const event = await fs.readFile(EVENT_SRC, "utf8")

    expect(event).toContain('duration: z.number().optional().describe("Duration in milliseconds")')
  })

  test("surfaces local model preference persistence failures instead of silently dropping them", async () => {
    const local = await fs.readFile(LOCAL_SRC, "utf8")
    const app = await fs.readFile(APP_SRC, "utf8")

    expect(local).toContain('const log = Log.create({ service: "tui.local" })')
    expect(local).toContain('log.warn("failed to persist local model preferences"')
    expect(local).toContain("optionalStateErrorMessage")
    expect(local).toContain("shouldSurfaceOptionalStateError")
    expect(local).toContain("if (state.saveWarningShown) return")
    expect(local).toContain("state.saveWarningShown = false")
    expect(local).toContain("readOptionalJsonState<any>(filePath)")
    expect(local).toContain("persistenceBlocked: false")
    expect(local).toContain("if (state.persistenceBlocked)")
    expect(local).toContain("persistence disabled to avoid overwriting state")
    expect(local).toContain('"Failed to load model preferences"')
    // `--model` is a startup pin for this run, not a stored preference: parse
    // it once, rank it above every stored layer, and report malformed syntax
    // once without leaving an override. A user pick clears the pin, and the
    // app must not seed it through local.model.set on mount.
    expect(local).toContain("const [startupModel, setStartupModel] = createSignal(parseStartupModel())")
    expect(local).toContain("return Provider.parseModel(args.model)")
    expect(local).toContain("Invalid model format: ${args.model}")
    expect(local).toContain("startup: startupModel()")
    expect(local).toContain("setStartupModel(undefined)")
    expect(local).not.toContain("startup: args.model")
    expect(app).not.toContain("Provider.parseModel(args.model)")
    expect(app).not.toContain('import { Provider } from "@/provider/provider"')
    expect(local).toContain("sessionModelPreference(sessionModels(), sessionID, a.name)")
    expect(local).toContain("modelStore.model[a.name]")
    expect(local).toContain("const resolved = isModelValid(model) ? model : resolvePin(model)")
    expect(local).not.toContain("if (isModelValid({ providerID, modelID }))")
  })

  test("preserves invalid kv state instead of overwriting it after load failure", async () => {
    const kv = await fs.readFile(KV_SRC, "utf8")

    expect(kv).toContain('const log = Log.create({ service: "tui.kv" })')
    expect(kv).toContain("function isKVStore(input: unknown)")
    expect(kv).toContain("createStore<Record<string, any>>({})")
    expect(kv).toContain("readOptionalJsonState<Record<string, any>>(filePath)")
    expect(kv).toContain("persistenceBlocked = true")
    expect(kv).toContain("persistence disabled to avoid overwriting state")
    expect(kv).toContain("persistence disabled to avoid overwriting invalid state")
    expect(kv).toContain("if (persistenceBlocked) return")
  })

  test("surfaces prompt history persistence failures instead of silently dropping them", async () => {
    const history = await fs.readFile(PROMPT_HISTORY_SRC, "utf8")

    expect(history).toContain('const log = Log.create({ service: "tui.prompt-history" })')
    expect(history).toContain('log.warn("failed to load prompt history"')
    expect(history).toContain('log.warn("failed to append prompt history"')
    expect(history).toContain("optionalStateErrorMessage")
    expect(history).toContain("shouldSurfaceOptionalStateError")
    expect(history).toContain('"Failed to load prompt history"')
    expect(history).toContain('"Failed to save prompt history"')
    expect(history).toContain("/prompt-history")
    expect(history).toContain("directoryRequestHeaders")
    expect(history).not.toContain("prompt-history.jsonl")
    expect(history).toContain("if (writeWarningShown) return")
  })

  test("reloads prompt history when the active workspace directory changes", async () => {
    const history = await fs.readFile(PROMPT_HISTORY_SRC, "utf8")

    expect(history).toContain("createEffect(")
    expect(history).toContain("() => sdk.directory")
    expect(history).toContain('setStore("history", [])')
    expect(history).toContain("refreshProjectHistory(directory)")
    expect(history).toContain("appendProjectHistory(entry, directory)")
  })

  test("surfaces frecency persistence failures instead of silently dropping them", async () => {
    const frecency = await fs.readFile(PROMPT_FRECENCY_SRC, "utf8")

    expect(frecency).toContain('const log = Log.create({ service: "tui.frecency" })')
    expect(frecency).toContain('log.warn("failed to load frecency data"')
    expect(frecency).toContain('log.warn("failed to persist frecency data"')
    expect(frecency).toContain('log.warn("failed to append frecency data"')
    expect(frecency).toContain("optionalStateErrorMessage")
    expect(frecency).toContain("shouldSurfaceOptionalStateError")
    expect(frecency).toContain('"Failed to load file frecency"')
    expect(frecency).toContain('"Failed to save file frecency"')
    expect(frecency).toContain('"code" in error && error.code === "ENOENT"')
    expect(frecency).toContain("if (writeWarningShown) return")
  })

  test("surfaces prompt stash persistence failures instead of silently dropping them", async () => {
    const stash = await fs.readFile(PROMPT_STASH_SRC, "utf8")

    expect(stash).toContain('const log = Log.create({ service: "tui.prompt-stash" })')
    expect(stash).toContain('log.warn("failed to load prompt stash"')
    expect(stash).toContain('log.warn("prompt stash write failed"')
    expect(stash).toContain("optionalStateErrorMessage")
    expect(stash).toContain("shouldSurfaceOptionalStateError")
    expect(stash).toContain('"Failed to load prompt stash"')
    expect(stash).toContain('"Failed to save prompt stash"')
    expect(stash).toContain('"code" in error && error.code === "ENOENT"')
    expect(stash).toContain("if (writeWarningShown) return")
  })

  test("navigates new prompt sessions with a bounded route handoff", async () => {
    const submit = await fs.readFile(PROMPT_SUBMIT_CONTROLLER_SRC, "utf8")

    expect(submit).toContain("upsertSessionInStore")
    expect(submit).toContain("cancelRouteHandoff = scheduleTuiTimeout(")
    expect(submit).toContain("cancelRouteHandoff?.()")
    expect(submit).toContain('type: "session"')
    expect(submit).not.toContain("temporary hack to make sure the message is sent")
    expect(submit).not.toContain("navigationTimer = setTimeout")
  })

  test("keeps doctor checking the AX Code TUI preload dependency with bundled-runtime awareness", async () => {
    const doctor = await fs.readFile(DOCTOR_PRELOAD_SRC, "utf8")

    // resolveSync is now imported from ../../bun/node-compat (Bun→Node
    // migration) instead of the Bun global.
    expect(doctor).toContain("resolveFn(")
    expect(doctor).toContain('"ax-tui/solid/preload"')
    expect(doctor).toContain("Bundled runtime")
    expect(doctor).toContain("source/dev TUI may fail to start")
  })

  test("keeps startup tracing wired around the first render and bootstrap phases", async () => {
    const startupTrace = await fs.readFile(STARTUP_TRACE_SRC, "utf8")
    const app = await fs.readFile(APP_SRC, "utf8")
    const thread = await fs.readFile(THREAD_SRC, "utf8")
    const sync = await fs.readFile(SYNC_SRC, "utf8")
    const bootstrapFlow = await fs.readFile(SYNC_BOOTSTRAP_FLOW_SRC, "utf8")
    const bootstrapPhasePlan = await fs.readFile(SYNC_BOOTSTRAP_PHASE_PLAN_SRC, "utf8")
    const bootstrapRunner = await fs.readFile(SYNC_BOOTSTRAP_RUNNER_SRC, "utf8")
    const home = await fs.readFile(HOME_SRC, "utf8")
    const session = await fs.readFile(SESSION_ROUTE_SRC, "utf8")

    expect(startupTrace).toContain("beginTuiStartup")
    expect(startupTrace).toContain("createTuiStartupSpan")
    expect(startupTrace).toContain("elapsedMs")
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.threadStarted"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.workerTargetResolved"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendHandshakeStarted"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendReady"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.workerReady"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.threadTransportSelected"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.appImportStarted"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.appImportReady"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.appImportFailed"')
    expect(app).toContain("beginTuiStartup")
    expect(app).toContain('recordTuiStartupOnce("tui.startup.rendererProfile", renderProfile)')
    expect(app).toContain("tui.startup.renderDispatched")
    expect(app).toContain('createTuiStartupSpan("tui.startup.sessionRouteImport"')
    expect(sync).toContain("createSpan: createTuiStartupSpan")
    expect(sync).toContain("recordStartup: recordTuiStartupOnce")
    expect(sync).toContain("createRuntimeSyncProbeScheduler")
    expect(sync).toContain("scheduleRuntimeProbe: runtimeProbeScheduler.schedule")
    expect(bootstrapRunner).toContain('input.createSpan("tui.startup.bootstrap")')
    expect(bootstrapRunner).toContain('createNamedSpan("tui.startup.bootstrapCore")')
    expect(bootstrapRunner).toContain('createNamedSpan("tui.startup.bootstrapDeferred")')
    expect(bootstrapFlow).toContain('input.recordStartup("tui.startup.sessionListReady")')
    expect(bootstrapFlow).toContain("AX_CODE_TUI_DEFERRED_BOOTSTRAP_DELAY_MS")
    expect(bootstrapFlow).toContain("AX_CODE_TUI_DEFERRED_BOOTSTRAP_CONCURRENCY")
    expect(bootstrapPhasePlan).toContain('input.recordStartup("tui.startup.bootstrapDeferredReady"')
    expect(home).toContain('recordTuiStartupOnce("tui.startup.homeMounted"')
    expect(home).toContain('recordTuiStartupOnce("tui.startup.homePromptReady"')
    expect(session).toContain('recordTuiStartupOnce("tui.startup.sessionMounted"')
  })

  test("keeps AX Code TUI worker startup bounded with a readiness handshake", async () => {
    const thread = await fs.readFile(THREAD_SRC, "utf8")
    const worker = await fs.readFile(WORKER_SRC, "utf8")

    expect(thread).toContain("DEFAULT_TUI_WORKER_READY_TIMEOUT_MS = 10_000")
    expect(thread).toContain("DEFAULT_TUI_UPGRADE_CHECK_DELAY_MS = 30_000")
    expect(thread).toContain("DEFAULT_TUI_UPGRADE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000")
    expect(thread).toContain("DEFAULT_TUI_BACKEND_SHUTDOWN_TIMEOUT_MS = 5_000")
    expect(thread).toContain("DEFAULT_TUI_BACKEND_TERMINATE_GRACE_MS = 1_000")
    expect(thread).toContain("AX_CODE_TUI_WORKER_READY_TIMEOUT_MS")
    expect(thread).toContain("AX_CODE_TUI_UPGRADE_CHECK_DELAY_MS")
    expect(thread).toContain("AX_CODE_TUI_UPGRADE_CHECK_INTERVAL_MS")
    expect(thread).toContain("AX_CODE_TUI_BACKEND_TRANSPORT")
    expect(thread).toContain('path.join(Global.Path.state, "upgrade-check.json")')
    expect(thread).toContain("shouldRunStartupUpgradeCheck()")
    expect(thread).toContain("readOptionalJsonState<TuiStartupUpgradeCheckState>(statePath)")
    expect(thread).toContain('persisted.status === "invalid"')
    expect(thread).toContain("skipping startup upgrade check because state failed to load")
    expect(thread).toContain('runtime.hasBun && runtime.mode !== "compiled" ? "worker" : "process"')
    expect(thread).toContain('backendProcessCommand(commandArgs = ["tui-backend", "--stdio"])')
    expect(thread).toContain("spawn(command.command, command.args")
    expect(thread).toContain('client.call("health", undefined)')
    expect(thread).toContain("TUI backend did not become ready")
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendTargetResolved"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendSpawned"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendHandshakeFailed"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.workerHandshakeFailed"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendProtocolNoise"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.backendProcessStdinClosed"')
    expect(thread).toContain("Shell.killTree(child")
    expect(thread).toContain("worker.terminate()")
    expect(worker).toContain("health()")
    expect(worker).toContain("runtimeMode()")
    expect(worker).toContain("startTuiBackend")
    expect(worker).toContain("isWorkerEntrypoint")
    expect(worker).toContain("Rpc.listenStdio(rpc, {")
    expect(worker).toContain("onFatal(error) {")
    expect(worker).toContain('DiagnosticLog.recordProcess("backend.signalExit"')
  })

  test("surfaces workspace sync failures instead of leaving rejected RPC calls detached", async () => {
    const thread = await fs.readFile(THREAD_SRC, "utf8")

    expect(thread).toContain('client.call("setWorkspace", { workspaceID }).catch((error) => {')
    expect(thread).toContain('log.warn("failed to set workspace"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.setWorkspaceFailed"')
  })

  test("worker target() resolves compiled, legacy flat-bundle, and source-dev layouts", async () => {
    // Regression guard for old flat source bundles. target() must probe
    // ./worker.js BEFORE falling through to ./worker.ts; otherwise legacy
    // bundles can fail at TUI launch with a ModuleNotFound for worker.ts.
    const thread = await fs.readFile(THREAD_SRC, "utf8")

    // Compiled-binary path (bunfs-rooted absolute string, set by build.ts)
    expect(thread).toContain("AX_CODE_WORKER_PATH")
    // Compiled-binary-style nested layout (cli/tui/worker.js)
    expect(thread).toContain('new URL("./cli/tui/worker.js", import.meta.url)')
    // Source-bundle flat layout (worker.js sibling to bundled index.js)
    expect(thread).toContain('new URL("./worker.js", import.meta.url)')
    // Source/dev raw .ts layout (worker.ts sibling to thread.ts)
    expect(thread).toContain('new URL("./worker.ts", import.meta.url)')
  })

  test("keeps the AX Code TUI app import diagnostic-only before renderer startup", async () => {
    const thread = await fs.readFile(THREAD_SRC, "utf8")
    const explain = await fs.readFile(DEBUG_EXPLAIN_SRC, "utf8")

    expect(thread).toContain('import("./app")')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.appImportStarted"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.appImportReady"')
    expect(thread).toContain('DiagnosticLog.recordProcess("tui.appImportFailed"')
    expect(thread).toContain("TUI app failed to load.")
    expect(thread).toContain("elapsedMs")
    expect(thread).not.toContain("DEFAULT_TUI_APP_IMPORT_TIMEOUT_MS")
    expect(thread).not.toContain('withTimeout(\n          import("./app")')
    expect(explain).toContain('case "tui.appImportFailed":')
    expect(explain).toContain("tui.appImportReady")
  })
})
