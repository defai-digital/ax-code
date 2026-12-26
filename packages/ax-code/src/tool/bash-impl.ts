import z from "zod"
import { spawn, type ChildProcess } from "child_process"
import { StringDecoder } from "node:string_decoder"
import { Tool } from "./tool"
import path from "path"
import DESCRIPTION from "./bash.txt"
import DESCRIPTION_AX_ENGINE from "./bash-ax-engine.txt"
import { Log } from "../util/log"
import { AX_ENGINE_PROVIDER_ID } from "@/provider/ax-engine/constants"
import { Instance } from "../project/instance"
import { defer } from "@/util/defer"
import { lazy } from "@/util/lazy"
import { Language } from "web-tree-sitter"
import fs from "fs/promises"

import { Filesystem } from "@/util/filesystem"
import { Env } from "@/util/env"
import { MAX_AUTO_ACCEPT_COMMAND } from "../permission/bash-auto-accept"
import { toErrorMessage } from "@/util/error-message"
import { TOAST_DURATION_LONG_MS } from "@/constants/server"
import { createRequire } from "module"
import { Flag } from "@/flag/flag.ts"
import { Shell } from "@/shell/shell"
import { ToolBoolean, ToolNumber } from "./schema"
import { isLocalHostname } from "@/util/local-host"
import { uniqueStrings } from "@/util/string-list"

import { BashArity } from "@/permission/arity"
import { Permission } from "@/permission"
import { Config } from "@/config/config"
import { Bus } from "@/bus"
import { NotificationEvent } from "@/notification/events"
import { Truncate } from "./truncate"
import { Plugin } from "@/plugin"
import { Isolation } from "@/isolation"
import { OsSandbox } from "@/isolation/os-sandbox"
import { EgressProxy } from "@/isolation/egress-proxy"
import { BlastRadius } from "@/session/blast-radius"
import { assertSymlinkInsideProject } from "./external-directory"
import { classifyDestructiveCommand, findWrappedCommand, gitSubcommand } from "./bash-destructive"
import {
  classifyReadOnlyCommand,
  explicitBashAllowOverride,
  planReadOnlyError,
  readonlyRedirectDenial,
} from "./bash-readonly"
import { gitConfigInvocation, gitConfigLocationFlags, isDangerousGitConfigKey } from "./bash-git-config"
import { BashNetworkHeuristics } from "./bash-network-heuristics"
import { denyDestructiveInOpsStrict } from "./bash-strict"
import { assertValidationPipeline } from "./bash-validation-pipeline"
import { detectSandboxDenial } from "./bash-sandbox-escalation"
import { BackgroundShell } from "./bash-background"
import { closeBashPipesAfterDrain, signalBashProcessTree } from "./bash-process-cleanup"
import { withCommandAlias } from "./bash-input"
import { normalizeToWorkspacePath, resolveToolFilePath } from "./file-path"
import { estimateAutonomousLineDelta } from "./file-content"
import {
  absolutePathLiterals,
  assertStaticRedirectTarget,
  assertSupportedWindowsRedirect,
  DYNAMIC_REDIRECTION_DIAGNOSTIC,
  expandLeadingTilde,
  spawnHomeDirectory,
  decodeAnsiCQuoted,
  decodeShellLiteral,
  hasDynamicRedirection,
  hasDynamicShellExpansion,
  isStaticPathArg,
  staticallyCheckablePathArgs,
  staticallyCreatedPathArgs,
  stripShellQuotes,
  wgetHostDirectory,
  tailBashMetadata,
  truncateBashMetadata,
} from "./bash-helpers"
import { recordDestructiveApproval } from "./ops-shared"

import { BASH_MAX_METADATA_LENGTH as MAX_METADATA_LENGTH } from "@/constants/network"
const DEFAULT_TIMEOUT = Flag.AX_CODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS || 2 * 60 * 1000

// Browser-launcher command names on macOS, Linux, Windows.
const BROWSER_OPEN_RE = /^(open|xdg-open|start|sensible-browser)\s+/

// Matches local HTML file paths. The negative lookahead prevents matching
// remote URLs that happen to end in .html (e.g. https://example.com/page.html).
const LOCAL_HTML_PATH_RE = /^(?!https?:\/\/).*\.html?(?:\s*$|#|\?)/i

// Patterns that identify intentional (non-development) browser opens.
// These are allowed through even when targeting localhost/local files.
const BROWSER_INTENT_PASSTHROUGH_RE = /(?:callback|oauth|auth|token|run-report|mcp)/i
const BROWSER_OPEN_ARG_RE = /"[^"]*"|'[^']*'|[^\s]+/g
const WRITE_REDIRECT_OPERATORS = new Set([">", ">>", ">|", "&>", "&>>", "<>"])

// tree-sitter node types that are a command's words. Expansions and
// substitutions are included so a bare `$VAR` / `$(cmd)` argument reaches the
// dynamic-path scan; a quoted form arrives as `string`/`concatenation`.
const COMMAND_WORD_NODE_TYPES = new Set([
  "command_name",
  "word",
  "string",
  "raw_string",
  "number",
  // $'...' quoting; dropping it hid an argument such as the -rf of
  // `rm $'-rf' /` from the destructive classifier.
  "ansi_c_string",
  "concatenation",
  "simple_expansion",
  "expansion",
  "command_substitution",
  "process_substitution",
])

// Shells that execute the string after `-c`. Parsing the inner string keeps
// destructive and read-only classification from being bypassed by choosing a
// different POSIX shell.
const SHELL_COMMAND_INTERPRETERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "mksh", "ash", "fish"])

/**
 * Locate the shell option that makes the interpreter run a command string
 * (`-c`, or fish's `--command`). POSIX shells accept clustered short options
 * (`sh -ec '...'`), so matching only the literal "-c" word leaves the inner
 * command unparsed, skipping the destructive/read-only scans. Ksh also runs an
 * inline operand without `-c`. Options are only scanned before the first operand;
 * every separate `-o`/`-O` value and the long-option values are skipped, while
 * Zsh/Ksh option names attached to `-o` remain in the same word.
 */
function shellCommandOption(
  parts: readonly string[],
  executable: string,
  decode: (value: string) => string | undefined = (value) => value,
  startIndex = 1,
): { commandIndex?: number; attached?: string; implicit?: boolean } | undefined {
  const attachedOptionNames = executable === "zsh" || executable === "ksh" || executable === "mksh"
  const inlineWithoutC = executable === "ksh" || executable === "mksh"
  let skipValues = 0
  let commandOption = inlineWithoutC
  let explicitCommandOption = false
  const command = (commandIndex: number) => ({
    commandIndex,
    implicit: inlineWithoutC && !explicitCommandOption,
  })
  for (let index = startIndex; index < parts.length; index++) {
    if (skipValues > 0) {
      skipValues--
      continue
    }
    const part = decode(parts[index]!)
    if (part === undefined) return undefined
    if (part === "--" || part === "-" || part === "+") {
      return commandOption ? command(index + 1) : undefined
    }
    if (!part.startsWith("-") && !part.startsWith("+")) {
      return commandOption ? command(index) : undefined
    }
    if (part.startsWith("--")) {
      const separator = part.indexOf("=")
      const name = separator >= 0 ? part.slice(0, separator) : part
      // fish accepts `--command <cmds>` and `--command=<cmds>`.
      if (name === "--command") {
        return separator >= 0 ? { attached: part.slice(separator + 1) } : { commandIndex: index + 1 }
      }
      if (separator < 0 && (name === "--rcfile" || name === "--init-file" || name === "--emulate")) {
        skipValues++
      }
      continue
    }
    const letters = part.slice(1)
    const optionNameIndex = attachedOptionNames ? letters.indexOf("o") : -1
    const flags = optionNameIndex < 0 ? letters : letters.slice(0, optionNameIndex)
    if (part.startsWith("-") && flags.includes("c")) {
      commandOption = true
      explicitCommandOption = true
    }
    if (attachedOptionNames) {
      if (optionNameIndex >= 0 && optionNameIndex === letters.length - 1) skipValues++
    } else {
      for (const letter of letters) {
        if (letter === "o" || letter === "O") skipValues++
      }
    }
  }
  return commandOption ? command(parts.length) : undefined
}

/**
 * Returns the target argument if the command is a browser-open call targeting
 * a local HTML file or localhost URL that should be intercepted. Returns null
 * for OAuth flows, the run report, MCP auth, or non-local targets.
 */
function isBrowserOpenToLocal(command: string): string | null {
  const normalized = command.trimStart()
  if (!BROWSER_OPEN_RE.test(normalized)) return null
  const args = normalized.replace(BROWSER_OPEN_RE, "").trim().match(BROWSER_OPEN_ARG_RE) ?? []
  const target = stripShellQuotes(args[args.length - 1] ?? "")
  if (!LOCAL_HTML_PATH_RE.test(target) && !isLocalBrowserUrl(target)) return null
  if (BROWSER_INTENT_PASSTHROUGH_RE.test(target)) return null
  return target
}

function isLocalBrowserUrl(target: string) {
  try {
    const url = new URL(stripShellQuotes(target))
    if (url.protocol !== "http:" && url.protocol !== "https:") return false
    return isLocalHostname(url.hostname)
  } catch {
    return false
  }
}

function isWriteFileRedirect(redirect: { childCount: number; child(index: number): { type: string } | null }) {
  for (let i = 0; i < redirect.childCount; i++) {
    const child = redirect.child(i)
    if (child && WRITE_REDIRECT_OPERATORS.has(child.type)) return true
  }
  return false
}

// ADR-235: a resolved absolute path that lives inside the .git/ control
// directory (hooks, config, HEAD, refs, info) gets a permission ask instead
// of the historical isolation-throw, so a user or autonomous guardian can
// approve an ordinary `git <subcommand>` touching .git/ indirectly. The
// match is intentionally narrow — a top-level `.git` directory, or a
// `/.git/` segment anywhere on the absolute path. Bare `.git` (the
// directory itself, not a file inside it) is also treated as a control
// path so directory-level operations like `rm -rf .git` still surface the
// ask before the worktree collapses.
function isGitControlPath(absolutePath: string): boolean {
  const normalized = absolutePath.replace(/\\/g, "/")
  if (normalized === ".git" || normalized.endsWith("/.git")) return true
  return /(^|\/)\.git(\/|$)/.test(normalized)
}

// Permission rules are matched as wildcards whose spaces are literal: "git push
// *" compiles to ^git push( .*)?$, so a tab, a run of spaces, or a
// backslash-newline continuation in the requested pattern never matches a deny
// rule like "rm *" and the command would be allowed. tree-sitter keeps the
// source spelling verbatim, so normalize the pattern text to the single-space
// form the rules are written in. Collapsing whitespace cannot widen a grant:
// every pattern is normalized the same way, and the wildcard stays anchored.
function normalizePermissionCommand(text: string): string {
  return text
    .replace(/\\\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

const log = Log.create({ service: "bash-tool" })
const CLEANUP_KILL_TIMEOUT_MS = 250
const isBunRuntime = Boolean((process.versions as Record<string, string | undefined>).bun)
const useSetsidProcessGroup = process.platform === "linux" && isBunRuntime

// Track child process roots so we can clean them up if the parent
// process exits through its synchronous exit handler. Without this,
// background commands can become orphans that keep running.
const trackedPIDs = new Set<number>()
const cleanupTimers = new Map<number, ReturnType<typeof setTimeout>>()

const forgetTrackedPID = (pid: number) => {
  trackedPIDs.delete(pid)
  const timer = cleanupTimers.get(pid)
  if (!timer) return
  clearTimeout(timer)
  cleanupTimers.delete(pid)
}

const cleanupDetachedProcess = (pid: number, hard = false) => {
  const signal = hard ? "SIGKILL" : "SIGTERM"
  const terminated = signalBashProcessTree(pid, signal)
  if (!terminated) {
    forgetTrackedPID(pid)
    return
  }
  if (hard) {
    forgetTrackedPID(pid)
    return
  }
  const timer = setTimeout(() => {
    cleanupDetachedProcess(pid, true)
  }, CLEANUP_KILL_TIMEOUT_MS)
  cleanupTimers.set(pid, timer)
}

const cleanupDetachedProcesses = (hard = false) => {
  for (const pid of trackedPIDs) {
    cleanupDetachedProcess(pid, hard)
  }
}

process.once("exit", () => {
  cleanupDetachedProcesses(true)
  for (const timer of cleanupTimers.values()) clearTimeout(timer)
  cleanupTimers.clear()
})

// Resolve the tree-sitter .wasm FILE PATHS rather than `import(...wasm)`. Bun's
// wasm import returned the path, but Node instantiates the module (its `env`
// import then fails: "Cannot find package 'env'"). createRequire.resolve gives
// the path under both runtimes and both layouts: from source (web-tree-sitter /
// tree-sitter-bash in node_modules) and the built bundle (shipped beside it via
// build-node-tui's distDeps). web-tree-sitter loads the bytes itself.
const requireWasm = createRequire(import.meta.url)

const parser = lazy(async () => {
  const { Parser } = await import("web-tree-sitter")
  const treePath = requireWasm.resolve("web-tree-sitter/tree-sitter.wasm")
  await Parser.init({
    locateFile() {
      return treePath
    },
  })
  const bashPath = requireWasm.resolve("tree-sitter-bash/tree-sitter-bash.wasm")
  const bashLanguage = await Language.load(bashPath)
  const p = new Parser()
  p.setLanguage(bashLanguage)
  return p
})

// TODO: we may wanna rename this tool so it works better on other shells
export const BashTool = Tool.define("bash", async (initCtx) => {
  const config = await Config.get()
  const shell = Shell.acceptable(config.shell)
  log.info("bash tool using shell", { shell })
  const description = initCtx?.model?.providerID === AX_ENGINE_PROVIDER_ID ? DESCRIPTION_AX_ENGINE : DESCRIPTION

  // Named schema so async Tool.define init keeps z.infer<Parameters> (without
  // this, tsgo widens params to unknown under the initCtx callback form).
  const parameters = withCommandAlias(
    z.object({
      command: z.string().describe("The command to execute"),
      timeout: ToolNumber(z.number().min(1).max(600_000))
        .describe("Optional timeout in milliseconds (max 600000)")
        .optional(),
      workdir: z
        .string()
        .describe(
          `The working directory to run the command in. Defaults to ${Instance.directory}. Use this instead of 'cd' commands.`,
        )
        .optional(),
      run_in_background: ToolBoolean.describe(
        "Set to true to run this command in the background. The call returns immediately with a shell ID; use the bash_output tool to read incremental output and kill_shell to terminate it. Use for long-running processes like dev servers, watchers, or slow builds. The timeout parameter is ignored for background commands.",
      ).optional(),
      description: z
        .string()
        .max(200)
        .describe(
          "Clear, concise description of what this command does in 5-10 words. Examples:\nInput: ls\nOutput: Lists files in current directory\n\nInput: git status\nOutput: Shows working tree status\n\nInput: npm install\nOutput: Installs package dependencies\n\nInput: mkdir foo\nOutput: Creates directory 'foo'",
        )
        // Cosmetic only. Fall back to the command when a weaker tool-calling
        // model omits it.
        .optional(),
    }),
  )

  return {
    description: description
      .replaceAll("${shell}", shell)
      .replaceAll("${directory}", Instance.directory)
      .replaceAll("${maxLines}", String(Truncate.MAX_LINES))
      .replaceAll("${maxBytes}", String(Truncate.MAX_BYTES)),
    parameters,
    async execute(params: z.infer<typeof parameters>, ctx) {
      // The title (and the tool result's `description` metadata) is user-visible
      // and durable: a model that pastes the command into `description` must not
      // leak a credential through that field instead of `command`.
      const description = Env.redactForRecord(params.description ?? params.command).slice(0, 80)
      if (params.workdir !== undefined) {
        resolveToolFilePath(params.workdir, Instance.directory)
      }
      if (params.command.includes("\x00")) throw new Error("Command contains null byte")
      if (hasDynamicRedirection(params.command)) throw new Error(DYNAMIC_REDIRECTION_DIAGNOSTIC)

      const browserOpenIntercept = isBrowserOpenToLocal(params.command)
      if (browserOpenIntercept && (await Config.get()).browser?.interceptOpen !== false) {
        log.info("browser open intercepted", {
          toolName: "bash",
          command: params.command,
          status: "intercepted",
          durationMs: 0,
        })
        Bus.publishDetached(NotificationEvent.ToastShow, {
          title: "Browser preview ready",
          message: `${browserOpenIntercept} — open manually when ready`,
          variant: "info",
          duration: TOAST_DURATION_LONG_MS,
        })
        const msg = `[Browser open intercepted] Preview is ready at: ${browserOpenIntercept}\n\nThe browser was not opened automatically to avoid disrupting your active development session. Open it manually when ready, or ask to open it explicitly.`
        return {
          title: description,
          metadata: {
            output: msg,
            exit: 0,
            description,
            hang: {
              processId: null,
              signal: null,
              timeoutMs: 0,
              timedOut: false,
              aborted: false,
              outputBytes: Buffer.byteLength(msg),
              outputTruncated: false,
              lastOutputAt: null,
              killStartedAt: null,
              killCompletedAt: null,
              killDurationMs: null,
            },
            truncated: false as const,
          },
          output: msg,
        }
      }
      const requestedCwd = params.workdir ? resolveToolFilePath(params.workdir, Instance.directory) : Instance.directory
      await assertSymlinkInsideProject(requestedCwd)
      const cwd = params.workdir
        ? await fs.realpath(requestedCwd).catch(() => {
            throw new Error(
              `Working directory does not exist: ${params.workdir}. ` +
                `Session working directory: ${Instance.directory}. Omit workdir or pass a path under it.`,
            )
          })
        : Instance.directory
      if (params.timeout !== undefined && (!Number.isFinite(params.timeout) || params.timeout < 1)) {
        // Reject NaN, Infinity, 0, and negatives: timeout=0 combined
        // with the `+ 100` in the kill timer fires ~100ms later,
        // giving commands almost no time to run. NaN would bypass the
        // comparison entirely, producing undefined behaviour
        // downstream.
        throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a finite positive number.`)
      }
      const timeout = params.timeout ?? DEFAULT_TIMEOUT
      // Foreground timeout adoption (bash.auto_background_on_timeout, default
      // true): a timed-out command keeps running in the background registry
      // instead of being killed, so slow builds/test suites are not lost.
      const autoBackgroundOnTimeout = (await Config.get()).bash?.auto_background_on_timeout !== false
      // Fail fast before permission prompts and before spawning: a shell
      // spawned past the capacity limit would leak.
      if (params.run_in_background) BackgroundShell.assertCapacity(ctx.sessionID)
      const tree = await parser().then((p) => p.parse(params.command))
      if (!tree) {
        throw new Error("Failed to parse command")
      }
      // web-tree-sitter Trees own memory outside the V8 heap and have no
      // FinalizationRegistry: only delete() frees them. bash is a hot tool, so
      // leaking one tree per call grows the WASM heap for the process lifetime.
      // Mirrors the ownership pattern in code-intelligence/syntactic.ts.
      using _parsedCommandTree = defer(() => tree.delete())
      assertValidationPipeline(tree.rootNode)
      // Admission and spawning must inspect the same plugin-adjusted environment.
      const shellEnv = await Plugin.trigger(
        "shell.env",
        { cwd, sessionID: ctx.sessionID, callID: ctx.callID },
        { env: {} },
      )
      // Strip secrets from process.env before forwarding to the child.
      // See Env.sanitize for the rationale — LLM-invoked shell commands
      // must not see provider tokens, passwords, or other credentials
      // held by the parent process.
      const sanitizedEnv = Env.sanitize({
        ...process.env,
        ...shellEnv.env,
      })
      const home = spawnHomeDirectory(sanitizedEnv)
      const gitRelocationEnvironment = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_CONFIG"].some(
        (name) => sanitizedEnv[name] !== undefined,
      )
      // Shell assignments and env wrappers may change Git's destination after
      // this snapshot. Preserve their semantics and require interactive admission.
      let shellEnvironmentChanges = tree.rootNode.descendantsOfType("variable_assignment").length > 0
      const directories = new Set<string>()
      if (!Instance.containsPath(cwd)) directories.add(cwd)
      const resolvedPaths = new Set<string>()
      const commandNames = new Set<string>()
      const redirectWritePaths = new Set<string>()
      const patterns = new Set<string>()
      const always = new Set<string>()
      // commandText → reason. Populated for both top-level commands and
      // commands nested inside eval / shell -c strings; drives the
      // interactive-only bash_destructive ask below.
      const destructiveCommands = new Map<string, string>()
      let dynamicPathAccess = false
      const decodeCommandParts = (parts: string[]) =>
        parts.map((part) => {
          const decoded = decodeShellLiteral(part)
          if (decoded === undefined) dynamicPathAccess = true
          return decoded ?? decodeAnsiCQuoted(part) ?? part
        })
      // Set when any scanned command wraps network-capable interpreted code
      // (python -c 'urllib…') or enters another network namespace (docker
      // run / nsenter): the per-command-name network check cannot see those,
      // so assertBashNetwork gets an explicit suspect flag instead.
      let networkWrapperSuspect = false
      let foundCommands = false
      const externalReviewClis = new Set<string>()
      // ADR-208: the plan agent's bash is read-only. Every parsed command —
      // pipeline stages, `;`/`&&` segments, subshells, command substitutions,
      // and `bash -c` / `eval` inner strings — must pass the fail-closed
      // allowlist in bash-readonly.ts before any permission prompt or spawn.
      // ADR-224 amends ADR-208 (3): an explicit allow rule in the
      // USER-configured permission section overrides the classifier denial
      // for the matching command only (see explicitBashAllowOverride).
      const planReadOnly = ctx.agent === "plan"
      const planDenials: string[] = []
      // Built from Config directly — the built-in agent defaults that shape
      // ctx.ask's ruleset are deliberately excluded. Managed config merges
      // last with the highest priority, so evaluate()'s last-match semantics
      // inside the matcher keep a managed deny winning over a user allow.
      const planUserRules = planReadOnly ? Permission.fromConfig((await Config.get()).permission ?? {}) : undefined
      const planAllowOverride = (text: string): boolean => {
        if (!planUserRules) return false
        const pattern = explicitBashAllowOverride(text, planUserRules)
        if (pattern === undefined) return false
        log.info("plan agent bash classifier overridden by explicit user allow rule", { pattern })
        return true
      }
      const recordPlanWriteRedirect = (
        redirect: { childCount: number; child(index: number): { type: string } | null },
        target: string | undefined,
      ) => {
        if (!planReadOnly || !isWriteFileRedirect(redirect)) return
        // fd duplication (`>&1`) redirects between descriptors, not files.
        if (target !== undefined && (target === "" || target.startsWith("&"))) return
        const denial = readonlyRedirectDenial(target)
        if (denial) planDenials.push(denial)
      }

      // `decoded` marks a word already normalized by decodeShellLiteral.
      // A `$`, backtick, or glob that survives decoding came from a quoted or
      // escaped literal, so re-scanning the decoded value as dynamic would
      // reject a fully static path that the decoder proved literal.
      const recordResolvedPath = async (raw: string, decoded = false) => {
        const arg = stripShellQuotes(raw)
        if (!arg) return
        if (!decoded && hasDynamicShellExpansion(arg)) {
          dynamicPathAccess = true
          return
        }
        const literal = expandLeadingTilde(arg, home)
        if (!literal) {
          dynamicPathAccess = true
          return
        }
        const resolved = Isolation.resolveClosestExistingPath(path.resolve(cwd, literal))
        const normalized =
          process.platform === "win32" ? Filesystem.windowsPath(resolved).replace(/\//g, "\\") : resolved
        resolvedPaths.add(normalized)
        if (!Instance.containsPath(normalized)) {
          const dir = (await Filesystem.isDir(normalized)) ? normalized : path.dirname(normalized)
          directories.add(dir)
        }
        return normalized
      }

      /**
       * File operands an in-place editor writes, or undefined when the command
       * is not one (or is not editing in place). Conservative by design: an
       * operand that turns out to be a script is only ever over-recorded.
       */
      const inPlaceWriteOperands = (name: string, args: readonly string[]): string[] | undefined => {
        const operands = (skipValueFlags: ReadonlySet<string>, skipFirstPositional: boolean) => {
          const files: string[] = []
          let first = skipFirstPositional
          for (let i = 0; i < args.length; i++) {
            const arg = args[i]!
            if (arg === "--") {
              files.push(...args.slice(i + 1).filter((rest) => rest.length > 0))
              break
            }
            if (skipValueFlags.has(arg)) {
              i++
              continue
            }
            if (arg.startsWith("-")) continue
            if (first) {
              first = false
              continue
            }
            files.push(arg)
          }
          return files
        }
        switch (name) {
          case "sed": {
            const inPlace = args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place"))
            if (!inPlace) return undefined
            // With -e/-f every positional is a file; otherwise the first
            // positional is the script.
            const explicitScript = args.some(
              (arg) =>
                arg === "-e" ||
                arg === "-f" ||
                /^-[a-zA-Z]*[ef]$/.test(arg) ||
                arg.startsWith("--expression") ||
                arg.startsWith("--file"),
            )
            return operands(new Set(["-e", "--expression", "-f", "--file"]), !explicitScript)
          }
          case "perl": {
            const inPlace = args.some((arg) => /^-[a-zA-Z]*i/.test(arg) && !arg.startsWith("-I"))
            if (!inPlace) return undefined
            return operands(new Set(["-e", "-E", "-M", "-m"]), false)
          }
          case "gawk":
          case "awk": {
            const inPlace = args.some(
              (arg, i) => (arg === "-i" && args[i + 1] === "inplace") || arg === "--include=inplace",
            )
            if (!inPlace) return undefined
            const programFromFile = args.some((arg) => arg === "-f" || arg.startsWith("--file"))
            return operands(new Set(["-i", "-f", "--file", "-v", "-F"]), !programFromFile)
          }
          case "truncate":
            // Numeric flag values (`-s 0`) are not part of the parsed operand
            // list, so only path-valued flags consume a following token.
            return operands(new Set(["-r", "--reference"]), false)
          case "patch": {
            // `patch [options] [originalfile [patchfile]]`: only the first
            // positional is written.
            const files = operands(
              new Set(["-i", "--input", "-d", "--directory", "-o", "--output", "-r", "--reject-file"]),
              false,
            )
            return files.length > 0 ? [files[0]!] : []
          }
          default:
            return undefined
        }
      }

      const recordInnerCommandPaths = async (parts: string[], decoded = false) => {
        const name = parts[0]
        if (!name) return
        commandNames.add(name)
        const args = parts.slice(1)

        // Wrapper/network heuristics: busybox dispatches to a named applet
        // (`busybox wget …` must be judged as `wget`), interpreter one-liners
        // and container/namespace invocations are network-suspect.
        const heuristics = BashNetworkHeuristics.inspect(name, args)
        if (heuristics.applet) commandNames.add(heuristics.applet)
        if (heuristics.inlineCodeNetworkSuspect || heuristics.sandboxEscapeSuspect) networkWrapperSuspect = true

        // cp/mv/install write to the LAST positional argument; tee writes to
        // every positional operand. Track those as write targets so the
        // autonomous blocked/protected-path check applies (`cp x .env`,
        // `install -m 600 x .git/config`, `tee secrets`), not just the
        // isolation workspace-boundary check. The remaining commands
        // (cd/rm/mkdir/touch/chmod/chown/cat) have no such single-dest shape.
        if (["cp", "mv", "install"].includes(name)) {
          const positionals: string[] = []
          let targetDir: string | undefined
          for (let i = 0; i < args.length; i++) {
            const arg = args[i]!
            // `-t DIR` / `--target-directory DIR` / `--target-directory=DIR`
            // name the destination explicitly; every positional is a source.
            if (arg === "-t" || arg === "--target-directory") {
              const next = args[i + 1]
              if (next) targetDir = (await recordResolvedPath(next, decoded)) ?? targetDir
              i++
              continue
            }
            const inlineTarget = arg.match(/^--target-directory=(.+)$/)?.[1]
            if (inlineTarget) {
              targetDir = (await recordResolvedPath(inlineTarget, decoded)) ?? targetDir
              continue
            }
            if (arg.startsWith("-")) continue
            const resolved = await recordResolvedPath(arg, decoded)
            if (resolved) positionals.push(resolved)
          }
          // The written file is <dir>/<source basename> when the destination
          // is a directory (explicit -t, or a trailing existing directory), so
          // directory-scoped protected patterns such as `.git/hooks/**` see
          // the real target rather than the directory itself.
          const sources = targetDir ? positionals : positionals.slice(0, -1)
          const dest = targetDir ?? positionals.at(-1)
          if (dest) {
            const intoDirectory = targetDir !== undefined || (sources.length > 0 && (await Filesystem.isDir(dest)))
            if (intoDirectory)
              // @scan-suppress security_scan - the joined path is only recorded so the protected-path check sees the real copy target; it is never used to read or write a file here.
              for (const source of sources) redirectWritePaths.add(path.join(dest, path.basename(source)))
            else redirectWritePaths.add(dest)
          }
          return
        }
        // In-place editors write to their file operands without any redirect
        // or modeled destination, so a relative in-workspace operand would
        // otherwise escape the protected/blocked-path and line-budget checks
        // (`sed -i … .git/config`, `truncate -s 0 .env`).
        const inPlaceOperands = inPlaceWriteOperands(name, args)
        if (inPlaceOperands) {
          for (const operand of inPlaceOperands) {
            const resolved = await recordResolvedPath(operand, decoded)
            if (resolved) redirectWritePaths.add(resolved)
          }
          return
        }
        if (name === "tee") {
          let operands = false
          for (const arg of args) {
            // `--` ends option parsing: a later `-x` is a file named "-x".
            if (!operands && arg === "--") {
              operands = true
              continue
            }
            if (!operands && arg.startsWith("-")) continue
            const resolved = await recordResolvedPath(arg, decoded)
            if (resolved) redirectWritePaths.add(resolved)
          }
          return
        }
        if (["cd", "rm", "mkdir", "touch", "chmod", "chown", "cat"].includes(name)) {
          for (const arg of args) {
            if (arg.startsWith("-") || (name === "chmod" && arg.startsWith("+"))) continue
            await recordResolvedPath(arg, decoded)
          }
          return
        }

        if (["curl", "wget"].includes(name)) {
          const isWget = name === "wget"
          // wget accepts any unambiguous prefix of a long option (`--output-doc`);
          // only the options modelled here are resolved, so an abbreviation of
          // anything else stays an unknown flag. curl requires exact names.
          const WGET_LONG = [
            "output-document",
            "output-file",
            "append-output",
            "directory-prefix",
            "recursive",
            "mirror",
            "force-directories",
            "no-directories",
            "no-host-directories",
            "page-requisites",
            "adjust-extension",
            "background",
          ]
          const wgetLong = (arg: string): { name: string; value: string | undefined } | undefined => {
            if (!isWget) return undefined
            const m = arg.match(/^--([a-z][a-z-]*)(?:=(.*))?$/s)
            if (!m) return undefined
            const hits = WGET_LONG.filter((option) => option.startsWith(m[1]!))
            return hits.length === 1 ? { name: hits[0]!, value: m[2] } : undefined
          }
          // wget writes the URL basename unless `-O` names the document; curl
          // does so only with `-O` (--remote-name).
          let remoteName = isWget
          // curl `--output-dir DIR` relocates every relative output; wget
          // `-P DIR` / `--directory-prefix DIR` relocates only the files it
          // names itself (`-O` and the `-o` log stay relative to the cwd).
          // Either may follow the output flag, so recording is deferred.
          let outputDir: string | undefined
          // wget -x lays files out as <prefix>/<host>/<url path>, -nd flattens
          // them again (the later flag wins), and -r / -m default to the
          // layout unless -nd was given; -nH drops the host directory.
          let layout = false
          // -r / -m / -p fetch files discovered on the way (the tree root is
          // recorded for them); -E may append .html to what it saves.
          let recursive = false
          let noDirs = false
          let noHost = false
          let adjustExtension = false
          // -b detaches and, unless -o / -a named a log, writes `wget-log`.
          let background = false
          let logNamed = false
          // Boolean short flags of a wget cluster, read left to right up to the
          // first value-taking letter (which owns the rest of the token).
          const wgetFlags = (letters: string) => {
            if (!isWget) return
            for (let k = 0; k < letters.length; k++) {
              const letter = letters[k]!
              if ("eiBtTwQlARDIXUoOaP".includes(letter)) return
              if (letter === "n") {
                const next = letters[k + 1]
                if (next === "d") layout = !(noDirs = true)
                if (next === "H") noHost = true
                k++
                continue
              }
              if (letter === "x") layout = true
              if (letter === "r" || letter === "m" || letter === "p") recursive = true
              if (letter === "E") adjustExtension = true
              if (letter === "b") background = true
            }
          }
          const pending: Array<{ value: string; relocate: boolean }> = []
          const operands: string[] = []
          for (let i = 0; i < args.length; i++) {
            const arg = args[i]
            if (!arg) continue
            // `--` ends option parsing: everything after it is a URL.
            if (arg === "--") {
              for (const rest of args.slice(i + 1)) if (rest) operands.push(stripShellQuotes(rest))
              break
            }
            const long = wgetLong(arg)
            const curlDir = isWget ? null : arg.match(/^--output-dir(?:=(.*))?$/)
            // wget's `-P` may be bundled (`-qP DIR`, `-qPDIR`); a value-taking
            // `o`/`O`/`a` before it would own the rest of the token instead.
            const shortDir = isWget ? arg.match(/^-([b-np-zA-NP-Z0-9#]*?)P(.*)$/) : null
            if (curlDir || shortDir || long?.name === "directory-prefix") {
              if (shortDir) wgetFlags(shortDir[1]!)
              // `--directory-prefix=` carries an (empty) value; only a bare
              // `--directory-prefix` / `-P` takes the next argument.
              let dir = curlDir ? curlDir[1] : shortDir ? shortDir[2] : long!.value
              if (dir === undefined || (shortDir !== null && dir === "")) dir = args[++i]
              if (dir) outputDir = stripShellQuotes(dir)
              continue
            }
            if (
              long &&
              [
                "recursive",
                "mirror",
                "page-requisites",
                "force-directories",
                "no-directories",
                "no-host-directories",
                "adjust-extension",
                "background",
              ].includes(long.name)
            ) {
              if (["recursive", "mirror", "page-requisites"].includes(long.name)) recursive = true
              if (long.name === "adjust-extension") adjustExtension = true
              if (long.name === "background") background = true
              if (long.name === "force-directories") layout = true
              if (long.name === "no-directories") layout = !(noDirs = true)
              if (long.name === "no-host-directories") noHost = true
              continue
            }
            // curl's -O is --remote-name and takes NO value: the download is
            // written to the URL basename. Only wget's -O takes an output
            // path, so treat -O as value-taking for wget alone.
            // Short options may be bundled (`wget -qO path`, `curl -so path`):
            // getopt consumes the cluster left to right, so the FIRST output
            // letter ends the flags and the rest of the token (or, when nothing
            // follows, the next argument) is its value. The lazy `*?` is what
            // keeps `-ooutput.json` anchored at the first `o`, not the last.
            // Flag letters include digits and `#` (`-4`, `-6`, `-0`, `-#`).
            // wget's `-a` appends to a log file: a write like `-o`.
            const cluster = arg.match(isWget ? /^-([a-zA-Z0-9#]*?)([oOa])(.*)$/ : /^-([a-zA-Z0-9#]*?)(o)(.*)$/)
            if (cluster) wgetFlags(cluster[1]!)
            // curl's `-O` may also sit inside a cluster (`curl -sO URL`); only
            // letters before the first value-taking `o` are still flags. Do not
            // stop here: `-sOofile` still carries an `-o` value to record.
            if (!isWget && (arg === "--remote-name" || arg === "--remote-name-all" || /^-[a-np-zA-Z0-9#]*O/.test(arg)))
              remoteName = true
            // wget's `-O` names the document (so the URL basename is not
            // written); its `-o`/`--output-file` and `-a`/`--append-output`
            // are the log file, which is still a write.
            const namesDocument = isWget && (long?.name === "output-document" || cluster?.[2] === "O")
            if (namesDocument) remoteName = false
            const curlOutput = isWget ? null : arg.match(/^--output(?:=(.*))?$/)
            const wgetOutput =
              long && ["output-document", "output-file", "append-output"].includes(long.name) ? long : undefined
            if (
              isWget &&
              (cluster?.[2] === "o" || cluster?.[2] === "a" || (wgetOutput && long?.name !== "output-document"))
            )
              logNamed = true
            const takesOutputValue =
              (curlOutput !== null && curlOutput[1] === undefined) ||
              (wgetOutput !== undefined && wgetOutput.value === undefined) ||
              (cluster !== null && cluster[3] === "")
            if (takesOutputValue) {
              const next = args[i + 1]
              if (next) pending.push({ value: stripShellQuotes(next), relocate: !isWget })
              i++
              continue
            }
            // Short options take a glued value too: `curl -oPATH`, `wget -OPATH`.
            const inline = curlOutput?.[1] ?? wgetOutput?.value ?? (cluster ? cluster[3] : undefined)
            if (inline) {
              pending.push({ value: stripShellQuotes(inline), relocate: !isWget })
              continue
            }
            if (arg === "-" || !arg.startsWith("-")) {
              operands.push(stripShellQuotes(arg))
              continue
            }
            // Remaining bare wget flag clusters (`-r`, `-x`, `-nH`, `-rnH`).
            const bare = arg.match(/^-([a-zA-Z0-9#]+)$/)
            if (bare) wgetFlags(bare[1]!)
          }
          const recordOutput = async (value: string, relocate: boolean) => {
            // @scan-suppress security_scan - recordResolvedPath checks Instance.containsPath on this path.
            const target = relocate && outputDir && !path.isAbsolute(value) ? path.join(outputDir, value) : value
            const output = await recordResolvedPath(target, decoded)
            if (output) redirectWritePaths.add(output)
          }
          for (const item of pending) {
            // `-o -` / `-O -` stream to stdout: no file is written.
            if (item.value !== "-") await recordOutput(item.value, item.relocate)
          }
          if (isWget && background && !logNamed) await recordOutput("wget-log", false)
          if (remoteName) {
            // Record the real download target <dir>/<url basename> for every
            // operand: without a scheme both tools assume http, so a
            // scheme-less operand beside a schemed one is still a download.
            // The basename is the last path segment: the authority, query
            // string and fragment are not part of it, and an empty path means
            // index.html for wget.
            for (const url of operands) {
              const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`
              const authority = wgetHostDirectory(full)
              const segments = full
                .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "")
                .split(/[?#]/)[0]!
                .split("/")
              const last = segments.pop() ?? ""
              const dirs = segments.filter(Boolean)
              const basename = last || (isWget ? "index.html" : "")
              if (!basename) continue
              // -E appends .html to HTML documents; whether it applies depends
              // on the response, so record both names.
              const names = adjustExtension && !/\.html?$/i.test(basename) ? [basename, `${basename}.html`] : [basename]
              if (isWget && (layout || (recursive && !noDirs))) {
                const hostDir = noHost || !authority ? [] : [authority]
                // @scan-suppress security_scan - recordResolvedPath checks Instance.containsPath on these segments.
                for (const file of names) await recordOutput(path.join(...hostDir, ...dirs, file), true)
                // A recursive fetch writes whatever it discovers under the
                // tree root, which cannot be enumerated statically: record the
                // root (the host directory, or the prefix itself under -nH) so
                // the gate at least sees the directory.
                if (recursive) await recordOutput(hostDir[0] ?? ".", true)
              } else {
                for (const file of names) await recordOutput(file, true)
                // With -nd (or no layout) a recursive fetch flattens everything
                // into the prefix itself, so that is the tree root.
                if (isWget && recursive) await recordOutput(".", true)
              }
            }
          }
          return
        }

        if (name === "dd") {
          for (const arg of args) {
            const output = arg.match(/^of=(.+)$/)?.[1]
            if (output) {
              const resolved = await recordResolvedPath(output, decoded)
              if (resolved) redirectWritePaths.add(resolved)
            }
          }
          return
        }

        if (["rsync", "scp"].includes(name)) {
          for (const arg of args) {
            if (arg.startsWith("-") || /^[^/][^:]*:/.test(arg)) continue
            await recordResolvedPath(arg, decoded)
          }
          return
        }

        if (["python", "python3", "node", "ruby", "perl"].includes(name)) {
          for (let i = 0; i < args.length; i++) {
            const arg = args[i]
            if (!arg) continue
            if (arg === "-c" || arg === "-e") {
              const code = args[i + 1]
              if (code) {
                for (const literal of absolutePathLiterals(stripShellQuotes(code))) {
                  await recordResolvedPath(literal)
                }
              }
              i++
              continue
            }
            if (arg.startsWith("-")) continue
            await recordResolvedPath(arg, decoded)
            break
          }
          return
        }

        const gitConfigCall = name === "git" ? gitSubcommand(args) : undefined
        if (gitConfigCall?.subcommand === "config") {
          // git config writes to .git/config (or --file <path>) internally,
          // not via a shell redirect, so the implicit destination is surfaced
          // here. Dangerous keys (hook injection, arbitrary command wrappers,
          // protocol handlers) record the effective target — including the
          // implicit .git/config default — so protected-path and blast-radius
          // checks apply. Reads (--get/--list/...) are skipped entirely.
          // Every other non-read invocation still records the effective write
          // target: `git config --file=<outside> user.email x` and
          // `git -C <outside> config user.email x` are real writes outside the
          // git-owned default and must hit the same isolation and
          // external-directory checks as any redirect. The implicit
          // .git/config default stays unrecorded for benign keys when it is
          // workspace-internal and DEFAULT_PROTECTED — recording it would
          // turn ordinary `git config user.email x` into a false-positive
          // denial — but a `-C <dir>` / --git-dir relocation that pushes the
          // target outside the workspace is recorded and denied.
          // Use gitSubcommand (not args[0] === "config") so a leading git
          // global flag (`git -C dir config ...`, `git -c x=y config ...`)
          // doesn't let a dangerous write slip past this check — see
          // bash-destructive.ts.
          const rest = gitConfigCall.rest
          const config = gitConfigInvocation(rest)
          const isRead = config.isRead
          if (!isRead) {
            if (
              config.unresolvedLocation ||
              shellEnvironmentChanges ||
              (config.file === undefined && gitRelocationEnvironment)
            ) {
              dynamicPathAccess = true
              return
            }
            // -C chdirs before anything else resolves, so it is the base for
            // relative --file targets AND the implicit default; --git-dir
            // replaces the .git directory for the implicit default.
            const location = gitConfigLocationFlags(args.slice(0, args.length - rest.length - 1))
            const explicitFile = config.file
            const key = config.key
            // Section moves and editor invocations can change arbitrary keys.
            const dangerous = config.wholeFile || (key !== undefined && isDangerousGitConfigKey(key, config.value))
            // Keep the directory as raw input until the containment check;
            // append the implicit config filename only when resolving below.
            const target = stripShellQuotes(explicitFile ?? location.gitDir ?? ".git")
            const targetPath = expandLeadingTilde(target, home)
            // Validate every -C value before resolving: dynamic ($VAR, globs)
            // and ~user values cannot name a static base directory, so the
            // effective write target is unknowable — force the interactive
            // external-directory ask instead of guessing, mirroring the
            // generic arg scan's dynamicPathAccess handling.
            const cdParts: string[] = []
            let cdUnresolvable = false
            for (const raw of location.cdChain) {
              const part = expandLeadingTilde(stripShellQuotes(raw), home)
              if (part === undefined || hasDynamicShellExpansion(part)) {
                cdUnresolvable = true
                break
              }
              cdParts.push(part)
            }
            const unresolvable = targetPath === undefined || hasDynamicShellExpansion(target) || cdUnresolvable
            if (unresolvable) {
              dynamicPathAccess = true
            } else {
              // git folds each later -C relative to the previous one; resolve
              // the chain here so the effective base sits next to the
              // Instance.containsPath(absolute) below validates the resolved
              // target before any isolation or blast-radius recording.
              let base = cwd
              for (const part of cdParts) base = path.resolve(base, part)
              let lexical =
                explicitFile === undefined ? path.resolve(base, targetPath!, "config") : path.resolve(base, targetPath!)
              // Before Instance.containsPath(absolute), inspect read-only Git metadata.
              // A gitfile, absent .git directory, or commondir needs interactive
              // admission because this parser cannot prove Git's discovery result.
              if (explicitFile === undefined) {
                const gitDirectory = path.dirname(lexical)
                const directory = await fs.stat(gitDirectory).catch(() => undefined)
                if (!directory?.isDirectory() || (await Filesystem.exists(path.join(gitDirectory, "commondir")))) {
                  dynamicPathAccess = true
                  return
                }
                // Resolve the existing directory even when config is absent;
                // Instance.containsPath(absolute) must check where Git creates it.
                lexical = path.join(await fs.realpath(gitDirectory), "config")
              }
              // Resolve before the benign-key exception, including symlinked .git
              // and new files created through a parent symlink.
              const absolute = Isolation.resolveClosestExistingPath(lexical)
              if (explicitFile || dangerous || !Instance.containsPath(absolute)) {
                const resolved = await recordResolvedPath(absolute)
                if (resolved) redirectWritePaths.add(resolved)
              }
            }
          }
          return
        }

        for (const arg of args) {
          if (arg.startsWith("-")) continue
          const unquoted = stripShellQuotes(arg)
          if (!unquoted) continue
          if (hasDynamicShellExpansion(unquoted) || unquoted.startsWith("~")) {
            dynamicPathAccess = true
            continue
          }
          if (path.isAbsolute(unquoted)) {
            await recordResolvedPath(unquoted)
            continue
          }
          // Relative args that traverse out of the workspace (e.g.
          // `../../etc/passwd`) are potential escape targets even for
          // commands we don't model explicitly. Without this, a write via an
          // unrecognized command (`sed -i ... ../../outside`) slips past the
          // workspace boundary. We only record args that actually resolve
          // outside the workspace so harmless in-workspace barewords (sed
          // expressions, grep patterns, subcommands) aren't flagged.
          if (unquoted.includes("..") && !Instance.containsPath(path.resolve(cwd, unquoted))) {
            await recordResolvedPath(unquoted)
          }
        }
      }

      for (const node of tree.rootNode.descendantsOfType("command")) {
        if (!node) continue

        // Get full command text including redirects if present
        let commandText = node.parent?.type === "redirected_statement" ? node.parent.text : node.text

        const command = []
        for (let i = 0; i < node.childCount; i++) {
          const child = node.child(i)
          if (!child) continue
          // Bare expansions and substitutions are real arguments too. Dropping
          // them hid a dynamic path from the isolation / external_directory
          // scan, while the quoted form (`"$F"`, a `string` node) was kept and
          // the redirect scan already treats these types as dynamic.
          if (!COMMAND_WORD_NODE_TYPES.has(child.type)) continue
          command.push(child.text)
        }

        const normalizedCommand = decodeCommandParts(command)
        const destructiveReason = classifyDestructiveCommand(normalizedCommand)
        if (destructiveReason) destructiveCommands.set(commandText, destructiveReason)

        // Look through wrapper commands (sudo, env, nohup, xargs, ...) so a
        // wrapped `bash -c` / `eval` gets the same inner-string path,
        // redirect, and network scanning as an unwrapped invocation —
        // mirroring how classifyDestructiveCommand already sees through
        // wrappers via findWrappedCommand.
        const unwrappedCommand = findWrappedCommand(normalizedCommand)
        const wrapperParts = unwrappedCommand
          ? normalizedCommand.slice(0, normalizedCommand.length - unwrappedCommand.args.length - 1)
          : []
        const envWrapper = wrapperParts.findIndex((part) => path.basename(part) === "env")
        if (
          (envWrapper >= 0 && envWrapper < wrapperParts.length - 1) ||
          ["export", "unset", "source", "."].includes(normalizedCommand[0])
        ) {
          shellEnvironmentChanges = true
        }
        // Keep raw words for the shell's next parsing stage. Removing outer
        // quotes first loses whether backslashes and quote fragments are literal.
        const rawUnwrapped = findWrappedCommand(command)
        const rawScanParts = rawUnwrapped ? [rawUnwrapped.name, ...rawUnwrapped.args] : command
        const scanParts = unwrappedCommand ? [unwrappedCommand.name, ...unwrappedCommand.args] : normalizedCommand
        const executable = path.basename(scanParts[0] ?? "").replace(/\.(?:exe|cmd|bat)$/i, "")
        if (["claude", "grok", "codex"].includes(executable)) externalReviewClis.add(executable)

        // Plan-agent read-only classification (ADR-208). Shell/eval/source
        // wrappers are skipped here: when their inner command string decodes,
        // the inner scan below classifies every nested command, and the
        // fail-closed branch below denies anything it cannot inspect.
        if (
          planReadOnly &&
          executable !== "eval" &&
          !SHELL_COMMAND_INTERPRETERS.has(executable) &&
          executable !== "source" &&
          executable !== "."
        ) {
          const denial = classifyReadOnlyCommand(normalizedCommand)
          if (denial && !planAllowOverride(commandText)) planDenials.push(`${commandText}: ${denial}`)
        }

        // Commands that wrap or delegate to other commands.
        // For shell invocations with -c, and eval, we parse the inner
        // command string to extract paths. For source/., we resolve
        // the script path. Arguments containing command substitution
        // ($(...), `...`, ${...}) are opaque — flag the whole command.
        // Match on the basename so `/bin/bash -c` and `/usr/bin/rm` take the
        // same inner-parse and path-recording branches as the bare names.
        if (
          executable === "eval" ||
          SHELL_COMMAND_INTERPRETERS.has(executable) ||
          executable === "source" ||
          executable === "."
        ) {
          const shellCommand = SHELL_COMMAND_INTERPRETERS.has(executable)
            ? shellCommandOption(scanParts, executable)
            : undefined
          const isShellWithC = shellCommand !== undefined
          const isEval = executable === "eval"

          // Collect the inner command string for eval / shell -c
          let innerCmd: string | undefined
          if (isShellWithC && shellCommand !== undefined) {
            // scanParts (decoded words) and rawScanParts (raw words) can
            // split differently when quote-sensitive wrapper skipping
            // disagrees: `env "-u" NAME sh -c ...` sees through to sh on
            // the decoded view but stops at the quoted flag on the raw
            // view. Never index one view with an index from the other —
            // that silently parses the wrong word as the inner command.
            // Parse the raw view independently, and fail closed when the two
            // views disagree on the unwrapped command.
            if (
              (unwrappedCommand === undefined) !== (rawUnwrapped === undefined) ||
              unwrappedCommand?.name !== rawUnwrapped?.name
            ) {
              dynamicPathAccess = true
            }
            if (shellCommand.attached !== undefined) {
              innerCmd = shellCommand.attached
            } else if (shellCommand.commandIndex !== undefined && shellCommand.commandIndex < scanParts.length) {
              // The raw view may split differently, so anchor its parser to
              // the actual shell token instead of a wrapper's own -c option.
              const rawShellIndex = rawScanParts.length - scanParts.length
              const rawShellName = rawShellIndex < 0 ? undefined : decodeShellLiteral(rawScanParts[rawShellIndex]!)
              const rawShellCommand =
                rawShellName === undefined ||
                path
                  .basename(rawShellName)
                  .replace(/\.(?:exe|cmd|bat)$/i, "")
                  .toLowerCase() !== executable
                  ? undefined
                  : shellCommandOption(rawScanParts, executable, decodeShellLiteral, rawShellIndex + 1)
              const rawArg =
                rawShellCommand?.commandIndex === undefined ? undefined : rawScanParts[rawShellCommand.commandIndex]
              innerCmd = rawArg === undefined ? undefined : decodeShellLiteral(rawArg)
              if (innerCmd === undefined) dynamicPathAccess = true
            } else {
              dynamicPathAccess = true
            }
          } else if (isEval) {
            // eval concatenates all its arguments into a single command
            const evalArgs = rawScanParts.slice(1).map(decodeShellLiteral)
            if (evalArgs.some((arg) => arg === undefined)) dynamicPathAccess = true
            else if (evalArgs.length > 0) innerCmd = evalArgs.join(" ")
          }

          if (innerCmd) {
            // Parse the inner command string to extract paths from
            // known commands (rm, cat, etc.). Individual args that
            // contain command substitution ($(...), `...`, ${...})
            // are skipped since they can't be statically resolved —
            // the outer bash permission prompt still fires as a
            // safety net for those cases.
            const p = await parser()
            const innerTree = p.parse(innerCmd)
            if (innerTree) {
              using _innerCommandTree = defer(() => innerTree.delete())
              assertValidationPipeline(innerTree.rootNode)
              if (innerTree.rootNode.descendantsOfType("variable_assignment").length > 0) shellEnvironmentChanges = true
              for (const innerNode of innerTree.rootNode.descendantsOfType("command")) {
                if (!innerNode) continue
                const innerParts: string[] = []
                for (let j = 0; j < innerNode.childCount; j++) {
                  const c = innerNode.child(j)
                  if (!c) continue
                  // Same word set as the outer scan: a bare `$F` inside
                  // `bash -c 'cat $F'` is a simple_expansion and must reach the
                  // dynamic-path scan like its quoted form already does.
                  if (COMMAND_WORD_NODE_TYPES.has(c.type)) innerParts.push(c.text)
                }
                const normalizedInnerParts = decodeCommandParts(innerParts)
                const innerDestructiveReason = classifyDestructiveCommand(normalizedInnerParts)
                if (innerDestructiveReason) destructiveCommands.set(innerNode.text, innerDestructiveReason)
                if (planReadOnly) {
                  const innerDenial = classifyReadOnlyCommand(normalizedInnerParts)
                  if (innerDenial && !planAllowOverride(innerNode.text)) {
                    planDenials.push(`${innerNode.text}: ${innerDenial}`)
                  }
                }
                const innerCommand = findWrappedCommand(normalizedInnerParts)
                const innerWrappers = innerCommand
                  ? normalizedInnerParts.slice(0, normalizedInnerParts.length - innerCommand.args.length - 1)
                  : []
                const innerEnvWrapper = innerWrappers.findIndex((part) => path.basename(part) === "env")
                if (
                  (innerEnvWrapper >= 0 && innerEnvWrapper < innerWrappers.length - 1) ||
                  ["export", "unset", "source", "."].includes(normalizedInnerParts[0])
                ) {
                  shellEnvironmentChanges = true
                }
                await recordInnerCommandPaths(
                  innerCommand ? [innerCommand.name, ...innerCommand.args] : normalizedInnerParts,
                  true,
                )
              }
              // Inner-tree redirect targets: `bash -c "echo > /etc/x"` and
              // `eval "echo >> /etc/x"` would otherwise bypass the outer
              // file_redirect scan because the redirect lives inside the
              // string argument, not as a sibling AST node of the outer
              // command.
              for (const innerRedirect of innerTree.rootNode.descendantsOfType("file_redirect")) {
                if (!innerRedirect) continue
                for (let j = 0; j < innerRedirect.childCount; j++) {
                  const c = innerRedirect.child(j)
                  if (!c) continue
                  if (!["word", "string", "raw_string", "concatenation"].includes(c.type)) {
                    // A write-redirect target the classifier cannot decode
                    // (expansion, substitution) is denied for the plan agent.
                    if (
                      ["simple_expansion", "expansion", "command_substitution", "process_substitution"].includes(c.type)
                    ) {
                      recordPlanWriteRedirect(innerRedirect, undefined)
                    }
                    continue
                  }
                  // decodeShellLiteral joins split-quoted targets
                  // (`> ".git/con"fig`), mirroring the outer scan at the
                  // top-level redirect loop; a word it cannot decode is dynamic
                  // and must fail closed rather than resolve to a bogus path.
                  const target = decodeShellLiteral(c.text)
                  if (target === undefined) {
                    dynamicPathAccess = true
                    recordPlanWriteRedirect(innerRedirect, undefined)
                    continue
                  }
                  if (!target || /^&/.test(target)) continue
                  recordPlanWriteRedirect(innerRedirect, target)
                  assertStaticRedirectTarget(target)
                  assertSupportedWindowsRedirect(c.text, isEval ? shell : scanParts[0])
                  const resolved = await recordResolvedPath(target)
                  if (resolved && isWriteFileRedirect(innerRedirect)) redirectWritePaths.add(resolved)
                }
              }
            }
          }

          // Fail closed when the wrapper's inner command string could not be
          // extracted and statically parsed (`bash -c` with dynamic text,
          // `bash script.sh`, `source script`): the plan agent cannot run
          // commands this classifier never saw (ADR-208).
          if (
            planReadOnly &&
            (executable === "source" || executable === "." || shellCommand?.implicit || !innerCmd) &&
            !planAllowOverride(commandText)
          ) {
            planDenials.push(`${commandText}: ${executable} executes commands this classifier cannot inspect`)
          }

          // For source/. and implicit Ksh script operands (not eval or shell -c), resolve args as file paths.
          if ((!isShellWithC || shellCommand?.implicit) && !isEval) {
            for (const arg of scanParts.slice(1)) {
              if (arg.startsWith("-")) continue
              await recordResolvedPath(arg, true)
            }
          }
        } else {
          await recordInnerCommandPaths(scanParts, true)
        }

        // not an exhaustive list, but covers most common cases
        if (["cd", "rm", "cp", "mv", "mkdir", "touch", "chmod", "chown", "cat"].includes(executable)) {
          for (const arg of scanParts.slice(1)) {
            if (arg.startsWith("-") || (executable === "chmod" && arg.startsWith("+"))) continue
            await recordResolvedPath(arg, true)
          }
        }

        // cd covered by above check; track that we found a command
        // so the fallback below doesn't re-add skipped commands. A redirected
        // `cd` (e.g. `cd . > file`) writes a file, so it must still be
        // evaluated as a bash pattern — its durable option is the exact
        // command, not `cd *`, which would allow any later redirected cd.
        const redirectedStatement = node.parent?.type === "redirected_statement"
        if (command.length && command[0] !== "cd") {
          patterns.add(normalizePermissionCommand(commandText))
          always.add(normalizePermissionCommand(BashArity.prefix(command).join(" ") + " *"))
        } else if (command.length && command[0] === "cd" && redirectedStatement) {
          patterns.add(normalizePermissionCommand(commandText))
          always.add(normalizePermissionCommand(commandText))
        }
        if (command.length) foundCommands = true
      }

      // Redirection targets must be sandboxed: in workspace-write mode the
      // model could otherwise read/write arbitrary files outside the workspace
      // through redirect syntax that the per-command path scan ignored. Only
      // write redirects are counted against autonomous blast-radius caps.
      for (const redirect of tree.rootNode.descendantsOfType("file_redirect")) {
        if (!redirect) continue
        for (let i = 0; i < redirect.childCount; i++) {
          const child = redirect.child(i)
          if (!child) continue
          // Expansion targets (`>$F`, `>$(cmd)`, `>`cmd``, `> >(cmd)`) resolve
          // to paths the preflight cannot know. Record a dynamic path access
          // so the interactive admission fires instead of silently skipping
          // the write.
          if (["simple_expansion", "expansion", "command_substitution", "process_substitution"].includes(child.type)) {
            dynamicPathAccess = true
            recordPlanWriteRedirect(redirect, undefined)
            continue
          }
          if (!["word", "string", "raw_string", "concatenation"].includes(child.type)) continue
          // decodeShellLiteral joins split-quoted targets (`> ".git/con"fig`)
          // into the word the shell will actually write; a word it cannot
          // decode (embedded expansion, glob, bare ~) is dynamic.
          const target = decodeShellLiteral(child.text)
          if (target === undefined) {
            dynamicPathAccess = true
            recordPlanWriteRedirect(redirect, undefined)
            continue
          }
          // Skip fd dup (&1 etc.) — opaque or non-path.
          if (!target || /^&/.test(target)) continue
          recordPlanWriteRedirect(redirect, target)
          assertStaticRedirectTarget(target)
          assertSupportedWindowsRedirect(child.text, shell)
          const literal = expandLeadingTilde(target, home)
          if (!literal) throw new Error(DYNAMIC_REDIRECTION_DIAGNOSTIC)
          // Instance.containsPath(normalized) below records outside-workspace
          // redirect targets for the external-directory prompt; this join is not unsandboxed.
          const resolved = Isolation.resolveClosestExistingPath(path.resolve(cwd, literal))
          if (!resolved) continue
          const normalized =
            process.platform === "win32" ? Filesystem.windowsPath(resolved).replace(/\//g, "\\") : resolved
          resolvedPaths.add(normalized)
          if (isWriteFileRedirect(redirect)) redirectWritePaths.add(normalized)
          if (!Instance.containsPath(normalized)) {
            const dir = (await Filesystem.isDir(normalized)) ? normalized : path.dirname(normalized)
            directories.add(dir)
          }
        }
      }

      // ADR-208: fail closed before any permission prompt (the first ctx.ask
      // is the external_directory admission below) and before the blast-radius
      // checks, so the model sees the plan-agent reason rather than a
      // downstream policy error.
      if (planReadOnly && planDenials.length > 0) throw new Error(planReadOnlyError(planDenials))

      for (const filePath of redirectWritePaths) {
        if (Filesystem.contains(Instance.worktree, filePath)) {
          BlastRadius.assertWritable(ctx.sessionID, normalizeToWorkspacePath(filePath, Instance.worktree))
        }
      }

      // Pre-validation: check that paths referenced by read-only commands
      // actually exist before spawning the process. This saves a wasted LLM
      // turn — instead of getting a generic shell error, the model receives
      // a structured message naming the missing path. A compound command may
      // create a path before reading it (`cat > prompt; ax-code "$(cat
      // prompt)"`), so record ordered, statically-known creation sites first.
      // This only suppresses the convenience preflight; normal shell errors,
      // isolation, permissions, and blast-radius checks still apply.
      const normalizeResolvedPath = (value: string) =>
        process.platform === "win32" ? Filesystem.windowsPath(value).replace(/\//g, "\\") : value
      const staticResolvedPath = (raw: string, base: string) => {
        const staticPath = isStaticPathArg(raw)
        if (!staticPath) return undefined
        return normalizeResolvedPath(path.resolve(base, staticPath))
      }

      // Track top-level `cd` commands so relative paths in a compound command
      // resolve against the directory in effect at that point (`cd sub && cat
      // file.txt`). Fail-open: a cd with anything other than exactly one
      // static path argument, or any cd inside a subshell / command
      // substitution, disables tracking entirely and every path resolves
      // against the base cwd (the previous behavior).
      const effectiveCwdAt = new Map<number, string>()
      let skipExistenceChecks = false
      {
        let effectiveCwd = cwd
        for (const node of tree.rootNode.descendantsOfType("command")) {
          if (!node) continue
          effectiveCwdAt.set(node.id, effectiveCwd)
          const parts: string[] = []
          for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i)
            if (!child) continue
            if (["command_name", "word", "string", "raw_string", "concatenation"].includes(child.type)) {
              parts.push(child.text)
            }
          }
          if (parts.length === 0 || stripShellQuotes(parts[0]!) !== "cd") continue
          let nested = false
          let alternation = false
          for (let p = node.parent; p; p = p.parent) {
            if (
              p.type === "subshell" ||
              p.type === "command_substitution" ||
              p.type === "process_substitution" ||
              p.type === "function_definition"
            ) {
              nested = true
              break
            }
            if (p.type === "list" || p.type === "pipeline") {
              for (let i = 0; i < p.childCount; i++) {
                const op = p.child(i)?.type
                if (op === "||" || op === "|") {
                  alternation = true
                  break
                }
              }
              if (alternation) break
            }
          }
          const target = parts.length === 2 && !parts[1]!.startsWith("-") ? isStaticPathArg(parts[1]!) : undefined
          if (nested) continue
          if (alternation || target === undefined) {
            skipExistenceChecks = true
            if (target === undefined) {
              effectiveCwdAt.clear()
              break
            }
            continue
          }
          effectiveCwd = path.resolve(effectiveCwd, target)
        }
      }
      const cwdFor = (node: { id: number }) => effectiveCwdAt.get(node.id) ?? cwd

      const createdAt = new Map<string, number>()
      const recordCreation = (raw: string, position: number, base: string) => {
        const resolved = staticResolvedPath(raw, base)
        if (!resolved) return
        const previous = createdAt.get(resolved)
        if (previous === undefined || position < previous) createdAt.set(resolved, position)
      }
      for (const redirect of tree.rootNode.descendantsOfType("file_redirect")) {
        if (!redirect || !isWriteFileRedirect(redirect)) continue
        let base = cwd
        for (let p = redirect.parent; p; p = p.parent) {
          if (p.type === "command") {
            base = cwdFor(p)
            break
          }
        }
        for (let i = 0; i < redirect.childCount; i++) {
          const child = redirect.child(i)
          if (!child || !["word", "string", "raw_string", "concatenation"].includes(child.type)) continue
          const target = stripShellQuotes(child.text)
          if (!target || /^&/.test(target)) continue
          recordCreation(target, redirect.endIndex, base)
        }
      }
      for (const node of tree.rootNode.descendantsOfType("command")) {
        if (!node) continue
        const parts: string[] = []
        for (let i = 0; i < node.childCount; i++) {
          const child = node.child(i)
          if (!child) continue
          if (["command_name", "word", "string", "raw_string", "concatenation"].includes(child.type)) {
            parts.push(child.text)
          }
        }
        const cmd = parts[0] ? stripShellQuotes(parts[0]) : undefined
        if (!cmd) continue
        for (const arg of staticallyCreatedPathArgs(cmd, parts.slice(1))) {
          recordCreation(arg, node.endIndex, cwdFor(node))
        }
      }

      const missingPaths: string[] = []
      for (const node of skipExistenceChecks ? [] : tree.rootNode.descendantsOfType("command")) {
        if (!node) continue
        const parts: string[] = []
        for (let i = 0; i < node.childCount; i++) {
          const c = node.child(i)
          if (!c) continue
          if (["command_name", "word", "string", "raw_string", "concatenation"].includes(c.type)) {
            parts.push(c.text)
          }
        }
        const cmd = parts[0]
        if (!cmd) continue
        for (const arg of staticallyCheckablePathArgs(cmd, parts.slice(1))) {
          const resolved = staticResolvedPath(arg, cwdFor(node))
          if (!resolved) continue
          const creation = createdAt.get(resolved)
          if (creation !== undefined && creation < node.startIndex) continue
          const exists = await Filesystem.exists(resolved)
          if (!exists) missingPaths.push(resolved)
        }
      }
      if (missingPaths.length > 0) {
        const unique = uniqueStrings(missingPaths)
        throw new Error(
          `Path does not exist: ${unique.slice(0, 3).join(", ")}${unique.length > 3 ? ` (and ${unique.length - 3} more)` : ""}.\n` +
            `Hint: use the Glob or Read tool to discover available files before running commands against them.\n` +
            `Session working directory: ${Instance.directory}. Prefer paths under it; omit workdir to use it as the default.`,
        )
      }

      if (dynamicPathAccess) {
        await ctx.ask({
          permission: "external_directory",
          patterns: [params.command],
          always: [],
          metadata: {
            reason: "dynamic shell path",
            requireInteractive: true,
          },
        })
      }

      // ADR-235: a shell-level write that reaches a .git/ control path is
      // asked about even where isolation does not forbid it. The pattern is
      // the workspace-relative path so user ruleset entries keyed on
      // ".git/**" / ".git/HEAD" keep matching.
      const resolvedPathsList = [...resolvedPaths]
      // The isolation boundary and protected-path checks run first over EVERY
      // resolved path, exactly as before (ADR-235 must never relax them).
      Isolation.assertBash(ctx.extra?.isolation, cwd, Instance.directory, Instance.worktree, resolvedPathsList)
      // Only when isolation let the write through (for example full-access
      // mode) does a .git control path still need an explicit approval.
      const gitControlPaths = resolvedPathsList.filter(isGitControlPath)
      if (gitControlPaths.length > 0) {
        const asked = new Set<string>()
        for (const filePath of gitControlPaths) {
          const rel = normalizeToWorkspacePath(filePath, Instance.worktree) || filePath
          if (asked.has(rel)) continue
          asked.add(rel)
          await ctx.ask({
            permission: "edit",
            patterns: [rel],
            always: [],
            metadata: { reason: "git_control_path" },
          })
        }
      }
      Isolation.assertBashNetwork(ctx.extra?.isolation, commandNames, { wrapperSuspect: networkWrapperSuspect })

      // OS sandbox wrap for bash (Seatbelt / bubblewrap). App-layer checks
      // above always run; the default `auto` backend adds kernel enforcement
      // whenever the platform supports it.
      let osWrap: OsSandbox.WrapResult | undefined
      let egressProxy: EgressProxy.Handle | undefined
      if (Isolation.shouldUseOsSandbox(ctx.extra?.isolation)) {
        const state = ctx.extra!.isolation!
        // Egress allowlist (ADR-232): start a loopback proxy and constrain the
        // child to it. Only platforms with an OS sandbox are wired; Windows has
        // none, so the setting is ignored there (doctor reports it).
        const useEgressProxy =
          Isolation.egressConfigured(state) && (process.platform === "darwin" || process.platform === "linux")
        if (useEgressProxy) {
          egressProxy = await EgressProxy.start({
            allowedDomains: state.allowedDomains ?? [],
            deniedDomains: state.deniedDomains,
          })
        }
        // Linux routes the child through the proxy by sharing the host network
        // namespace (bubblewrap), which makes the proxy advisory there; macOS
        // keeps the deny-all profile and admits only the proxy's loopback port.
        const shareNetwork = useEgressProxy && process.platform === "linux"
        osWrap = OsSandbox.wrapCommand({
          command: params.command,
          shell,
          cwd,
          workspaceRoot: Instance.directory,
          worktree: Instance.worktree,
          network: state.network || shareNetwork,
          egressPort: useEgressProxy && process.platform === "darwin" ? egressProxy!.port : undefined,
          protectedPaths: state.protected,
        })
        if (useEgressProxy) {
          log.info("egress allowlist active", {
            enforcement: Isolation.egressEnforcement(state),
            allowed: state.allowedDomains?.length ?? 0,
          })
        }
        if (!osWrap.active && state.backend === "os") {
          await egressProxy?.stop()
          throw new Isolation.DeniedError(
            "bash",
            `OS isolation backend is required but unavailable: ${osWrap.reason}. ` +
              `Set isolation.backend to "app" or "auto", or install platform sandbox tools.`,
          )
        }
        if (!osWrap.active) {
          // No kernel enforcement: a loopback proxy alone would be advisory, so
          // do not leave it running.
          await egressProxy?.stop()
          egressProxy = undefined
          log.info("os sandbox unavailable; using app-layer isolation only", { reason: osWrap.reason })
        }
      }

      // The prompts below can reject (or ops strict mode can deny) after the
      // sandbox profile was written and the egress proxy started; neither
      // reaches the spawn cleanup, so release them here.
      try {
        if (directories.size > 0) {
          const globs = Array.from(directories).map((dir) => {
            // Preserve POSIX-looking paths with /s, even on Windows
            if (dir.startsWith("/")) return `${dir.replace(/[\\/]+$/, "")}/*`
            return path.join(dir, "*")
          })
          await ctx.ask({
            permission: "external_directory",
            patterns: globs,
            always: globs,
            metadata: {},
          })
        }

        // If tree-sitter found no command nodes at all (e.g. parsing edge
        // cases, subshells, or unusual syntax), fall back to prompting for
        // the entire raw command so the permission check is never bypassed.
        // Don't fall back if we found commands but intentionally skipped
        // them (e.g. cd-only commands are handled by the directory check).
        if (patterns.size === 0 && !foundCommands) {
          patterns.add(normalizePermissionCommand(params.command))
          always.add(normalizePermissionCommand(params.command))
        }

        // Destructive commands always require interactive confirmation:
        // `bash_destructive` is in the permission layer's INTERACTIVE_ONLY set,
        // so neither wildcard allow rules nor autonomous auto-approval can skip
        // this ask. No `always` patterns are offered — approval is per call.
        if (destructiveCommands.size > 0) {
          // Cloud-operations strict mode (PRD-2026-09-04 P2): when `ops.strict`
          // is enabled, the ask is replaced by a hard deny (enforceSafetyPolicy
          // style) that directs the model to the ops plan/apply workflow. The
          // flag is global config, so this also applies to subagent bash calls.
          if (config.ops?.strict === true) denyDestructiveInOpsStrict(destructiveCommands)

          await ctx.ask({
            permission: "bash_destructive",
            patterns: Array.from(destructiveCommands.keys()),
            always: [],
            metadata: {
              tool: "bash",
              reasons: Object.fromEntries(destructiveCommands),
            },
          })

          // Journal linkage (PRD sequencing item 3): record the approval next to
          // the active operation plan — or the unplanned-mutations sentinel when
          // no approved plan exists. Best-effort by contract: recordDestructive
          // Approval never throws, so a journaling failure can never block or
          // fail the command on this hot path.
          try {
            recordDestructiveApproval({
              projectID: Instance.project.id,
              sessionID: ctx.sessionID,
              commands: Array.from(destructiveCommands.keys()),
              reason: [...new Set(destructiveCommands.values())].join("; "),
            })
          } catch (error) {
            log.warn("failed to journal bash_destructive approval; continuing", { error: toErrorMessage(error) })
          }
        }

        if (patterns.size > 0) {
          await ctx.ask({
            permission: "bash",
            patterns: Array.from(patterns),
            always: Array.from(always),
            // Include parsed redirect/write targets for the auto-accept protected-path gate.
            metadata: {
              paths: [...new Set([...resolvedPathsList, ...redirectWritePaths])],
              command: Env.redactForRecord(params.command),
              // Never publish raw credentials or approve a truncated/redacted approximation.
              ...(params.command.length <= MAX_AUTO_ACCEPT_COMMAND &&
              Env.redactForRecord(params.command) === params.command
                ? { bashCommand: params.command, bashCwd: cwd }
                : {}),
            },
          })
        }
      } catch (error) {
        OsSandbox.cleanupProfile(osWrap?.active === true ? osWrap.profilePath : undefined)
        void egressProxy?.stop()
        throw error
      }

      // Background shells keep stdin open ("pipe") so bash_input can write
      // to them later. Trade-off: a background command that reads stdin to
      // EOF now blocks until bash_input sends input/EOF or the shell exits,
      // instead of getting immediate EOF at spawn. Foreground commands stay
      // on "ignore" — they are bounded and non-interactive by design.
      const stdinMode = params.run_in_background ? "pipe" : "ignore"
      // Sandbox-denial escalation ladder (PRD phase-2 R3). Attempt 0 runs
      // under the OS sandbox wrap; if the sandbox itself denies an operation
      // (detectSandboxDenial below), the user is asked once and the command
      // retries exactly once with the wrap relaxed. Background shells return
      // before any failure is observable, so they never reach the retry.
      for (let attempt = 0; ; attempt++) {
        // undefined on the escalated retry: spawn the command unsandboxed.
        const activeWrap = attempt === 0 ? osWrap : undefined
        // The egress proxy env only applies while the sandbox wrap is active;
        // the relaxed retry spawns unsandboxed, so it must not be proxied.
        const attemptEnv =
          activeWrap?.active === true && egressProxy
            ? { ...sanitizedEnv, ...EgressProxy.proxyEnv(egressProxy.port) }
            : { ...sanitizedEnv }
        let proc: ChildProcess
        try {
          proc =
            activeWrap?.active === true
              ? spawn(activeWrap.file, activeWrap.args, {
                  cwd,
                  env: attemptEnv,
                  stdio: [stdinMode, "pipe", "pipe"],
                  detached: process.platform !== "win32",
                  windowsHide: process.platform === "win32",
                })
              : useSetsidProcessGroup
                ? spawn("setsid", [shell, "-c", params.command], {
                    cwd,
                    env: attemptEnv,
                    stdio: [stdinMode, "pipe", "pipe"],
                    detached: false,
                    windowsHide: process.platform === "win32",
                  })
                : spawn(params.command, {
                    shell,
                    cwd,
                    env: attemptEnv,
                    stdio: [stdinMode, "pipe", "pipe"],
                    detached: process.platform !== "win32",
                    windowsHide: process.platform === "win32",
                  })
        } catch (error) {
          // A synchronous spawn throw (invalid arguments, resource limits)
          // never reaches the close/error listeners below — clean up the
          // seatbelt profile here or it leaks in os.tmpdir().
          OsSandbox.cleanupProfile(activeWrap?.active === true ? activeWrap.profilePath : undefined)
          void egressProxy?.stop()
          throw error
        }
        const commandStartedAt = Date.now()
        const seatbeltProfile = activeWrap?.active === true ? activeWrap.profilePath : undefined
        const cleanupSeatbelt = () => {
          OsSandbox.cleanupProfile(seatbeltProfile)
          // The egress proxy lived only for this command (ADR-232).
          void egressProxy?.stop()
        }
        if (proc.pid) {
          trackedPIDs.add(proc.pid)
        } else {
          log.warn("spawned bash process has no pid and cannot be tracked for cleanup", {
            command: params.command,
            cwd,
          })
          cleanupSeatbelt()
        }
        proc.on("close", cleanupSeatbelt)
        proc.on("error", cleanupSeatbelt)

        if (params.run_in_background) {
          // Background shells outlive this tool call: no timeout timer, and the
          // turn's abort signal must not kill them. They stay in trackedPIDs so
          // process exit still reaps them; BackgroundShell forgets the PID on
          // its own exit via onExited.
          let info: ReturnType<typeof BackgroundShell.register>
          try {
            info = BackgroundShell.register({
              sessionID: ctx.sessionID,
              command: params.command,
              description,
              proc,
              onExited: () => {
                if (proc.pid) forgetTrackedPID(proc.pid)
              },
            })
          } catch (error) {
            // Capacity can fill while this call waited on its permission
            // prompt (the pre-spawn check passed earlier). An unregistered
            // process would be invisible to bash_output/kill_shell and run
            // until app exit — kill it before surfacing the error.
            void Shell.killTree(proc, { exited: () => proc.exitCode !== null })
              .then(() => {
                if (proc.pid) forgetTrackedPID(proc.pid)
              })
              .catch((killError) => {
                log.warn("failed to kill unregistered background shell", { pid: proc.pid, error: killError })
              })
            throw error
          }
          const msg =
            `Command running in background with shell ID: ${info.id}\n` +
            `Use the bash_output tool with shell_id "${info.id}" to read its output, and kill_shell to terminate it.`
          // Record cast: this branch's metadata carries a `background` key the
          // foreground branches lack, and the shared inferred metadata type
          // must accommodate both shapes.
          const backgroundMetadata: Record<string, any> = {
            output: msg,
            exit: null,
            description,
            background: { shellID: info.id, pid: proc.pid ?? null },
            truncated: false as const,
          }
          return {
            title: description,
            metadata: backgroundMetadata,
            output: msg,
          }
        }

        let output = ""
        // Hard cap on raw output to protect process memory against
        // commands that produce gigabytes of stdout/stderr. Previously
        // only the metadata snapshot was truncated; the `output` string
        // itself grew unbounded and accumulated the full stream in RAM
        // until the process was killed by the OOM killer. 10MB matches
        // the size at which we should surface a clear "output too large"
        // signal rather than silently truncating forever.
        const OUTPUT_HARD_CAP = 10 * 1024 * 1024
        let truncated = false
        let timedOut = false
        let aborted = false
        let exited = false
        let outputBytes = 0
        let lastOutputAt: number | undefined
        let killStartedAt: number | undefined
        let killCompletedAt: number | undefined

        const hangMetadata = () => ({
          processId: proc.pid ?? null,
          signal: proc.signalCode ?? null,
          timeoutMs: timeout,
          timedOut,
          aborted,
          outputBytes,
          outputTruncated: truncated,
          lastOutputAt: lastOutputAt ?? null,
          killStartedAt: killStartedAt ?? null,
          killCompletedAt: killCompletedAt ?? null,
          killDurationMs:
            killStartedAt !== undefined && killCompletedAt !== undefined ? killCompletedAt - killStartedAt : null,
        })

        const publishMetadata = (outputSnapshot: string) => {
          try {
            ctx.metadata({
              metadata: {
                output: outputSnapshot,
                description,
                hang: hangMetadata(),
              },
            })
          } catch (error) {
            log.warn("bash metadata publish failed", {
              pid: proc.pid,
              error: toErrorMessage(error),
            })
          }
        }

        // Initialize metadata with empty output
        publishMetadata("")

        // Coalesce live progress publishes so a high-volume stream (e.g.
        // `find /`) does not issue one DB write + bus broadcast per stdout
        // chunk. The final output is returned by the tool result (never via
        // publishMetadata), so a throttled snapshot is never lost. A snapshot
        // that has not changed since the last publish is skipped: past the
        // metadata cap the transcript shows the *tail*, which keeps moving while
        // the command produces output, so a live card stays live without ever
        // repeating a byte-identical publish.
        const METADATA_PUBLISH_INTERVAL_MS = 100
        let lastPublishedSnapshot: string | undefined
        let lastPublishedAt = 0
        // Once the hard cap is crossed `output` stops changing, so its tail
        // snapshot is computed once and reused instead of re-encoded every tick.
        let frozenSnapshot: string | undefined

        const stdoutDecoder = new StringDecoder("utf8")
        const stderrDecoder = new StringDecoder("utf8")
        const append = (chunk: Buffer, decoder: StringDecoder) => {
          const priorOutputBytes = outputBytes
          outputBytes += chunk.byteLength
          lastOutputAt = Date.now()
          if (priorOutputBytes < OUTPUT_HARD_CAP) {
            const remaining = OUTPUT_HARD_CAP - priorOutputBytes
            output += decoder.write(chunk.subarray(0, remaining))
          }
          if (outputBytes > OUTPUT_HARD_CAP && !truncated) {
            output += "\n\n[output truncated at 10MB]"
            truncated = true
          }
          // Check the interval first: Buffer.byteLength(output) scans the whole
          // accumulated string, so measuring it on every chunk makes a verbose
          // command O(n^2). Both early returns are no-publish paths, so the
          // published snapshots are unchanged.
          const now = Date.now()
          if (now - lastPublishedAt < METADATA_PUBLISH_INTERVAL_MS) return
          // Past the cap the transcript's live window needs the newest lines,
          // and the head would be a frozen duplicate: publish the tail.
          let snapshot: string
          if (truncated) {
            // The truncation tick itself appends the marker above before this
            // point, so the frozen snapshot captures the final output; a tick
            // that skipped publishing here still publishes it on the next one.
            frozenSnapshot ??= tailBashMetadata(output, MAX_METADATA_LENGTH)
            snapshot = frozenSnapshot
          } else if (output.length > MAX_METADATA_LENGTH) {
            // UTF-8 byte length is never below the UTF-16 length, so measuring
            // the whole string is unnecessary once it exceeds the cap in units.
            snapshot = tailBashMetadata(output, MAX_METADATA_LENGTH)
          } else {
            snapshot =
              Buffer.byteLength(output, "utf8") > MAX_METADATA_LENGTH
                ? tailBashMetadata(output, MAX_METADATA_LENGTH)
                : output
          }
          if (snapshot === lastPublishedSnapshot) return
          publishMetadata(snapshot)
          lastPublishedSnapshot = snapshot
          lastPublishedAt = now
        }

        const appendStdout = (chunk: Buffer) => append(chunk, stdoutDecoder)
        const appendStderr = (chunk: Buffer) => append(chunk, stderrDecoder)
        const attachOutput = () => {
          proc.stdout?.on("data", appendStdout)
          proc.stderr?.on("data", appendStderr)
        }
        const detachOutput = () => {
          proc.stdout?.off("data", appendStdout)
          proc.stderr?.off("data", appendStderr)
        }
        attachOutput()

        const kill = async () => {
          if (killStartedAt !== undefined) return
          killStartedAt = Date.now()
          await Shell.killTree(proc, { exited: () => exited })
          killCompletedAt = Date.now()
        }

        const abortHandler = () => {
          aborted = true
          void kill().catch((error) => {
            log.warn("bash abort kill failed", {
              error,
            })
          })
        }

        ctx.abort.addEventListener("abort", abortHandler, { once: true })

        // Timeout adoption: hand the live child to the background shell
        // registry so its progress survives the tool call, instead of
        // killing it. Aborts never adopt — the abort handler above keeps
        // its kill semantics.
        const adoptIntoBackground = (): BackgroundShell.Info | undefined => {
          let info: BackgroundShell.Info | undefined
          try {
            info = BackgroundShell.register({
              sessionID: ctx.sessionID,
              command: params.command,
              description,
              proc,
              seedOutput: output,
              outputDecoders: truncated ? undefined : { stdout: stdoutDecoder, stderr: stderrDecoder },
              onExited: () => {
                if (proc.pid) forgetTrackedPID(proc.pid)
              },
            })
          } catch (error) {
            // Capacity can fill while this command ran (pre-spawn checks
            // cover only explicit background starts). Fall back to kill.
            log.warn("bash timeout adoption failed; killing instead", { pid: proc.pid, error })
            return undefined
          }
          log.info("bash command adopted into background on timeout", {
            shellID: info.id,
            pid: proc.pid,
            timeout,
          })
          return info
        }

        let adoptedInfo: BackgroundShell.Info | undefined
        let procExitCode: number | null = null
        let outputDrainTimedOut = false

        await new Promise<void>((resolve, reject) => {
          const detachForeground = () => {
            clearTimeout(timeoutTimer)
            ctx.abort.removeEventListener("abort", abortHandler)
            proc.off("exit", onExit)
            proc.off("close", onClose)
            proc.off("error", onError)
          }

          const cleanup = () => {
            detachOutput()
            detachForeground()
            if (proc.pid) forgetTrackedPID(proc.pid)
          }

          const onExit = () => {
            exited = true
            procExitCode = proc.exitCode
            closeBashPipesAfterDrain(proc, () => {
              outputDrainTimedOut = true
            })
          }

          const onClose = () => {
            cleanup()
            // Cutoffs discard partial UTF-8 sequences at the end of a pipe.
            if (!truncated) {
              if (!outputDrainTimedOut || proc.stdout?.readableEnded) output += stdoutDecoder.end()
              if (!outputDrainTimedOut || proc.stderr?.readableEnded) output += stderrDecoder.end()
            }
            resolve()
          }

          const onError = (error: Error) => {
            exited = true
            cleanup()
            reject(error)
          }

          const timeoutTimer = setTimeout(() => {
            // A received exit already scheduled the pipe drain and closure.
            if (exited) return
            timedOut = true
            if (autoBackgroundOnTimeout && !ctx.abort.aborted) {
              detachOutput()
              adoptedInfo = adoptIntoBackground()
              if (adoptedInfo) {
                // The registry now owns decoding, drain, and PID cleanup.
                detachForeground()
                resolve()
                return
              }
              attachOutput()
            }
            void kill().catch((error) => {
              log.warn("bash timeout kill failed", { timeout, error })
            })
          }, timeout)

          // These are attached synchronously on the newly spawned child.
          proc.once("exit", onExit) // @scan-suppress race_scan
          proc.once("close", onClose) // @scan-suppress race_scan
          proc.once("error", onError) // @scan-suppress race_scan

          if (ctx.abort.aborted) {
            aborted = true
            void kill().catch((error) => {
              log.warn("bash pre-aborted kill failed", {
                error,
              })
            })
          }
        })

        // Timeout adoption result: a normal (non-error) completion that ends
        // the tool call promptly while the command keeps running. Placed
        // before the timed-out kill handling and the sandbox-escalation
        // retry: both would assume a finished process, and escalating would
        // spawn a duplicate command.
        if (adoptedInfo) {
          const elapsedSeconds = Math.round((Date.now() - commandStartedAt) / 100) / 10
          let msg =
            `Command exceeded its ${timeout} ms timeout after ${elapsedSeconds}s and is still running. ` +
            `It was moved to the background instead of being killed, and the output captured so far is preserved.\n` +
            `Shell ID: ${adoptedInfo.id}\n` +
            `Use bash_output with shell_id "${adoptedInfo.id}" to read incremental output, ` +
            `waitfor with task_id "${adoptedInfo.id}" to wait for completion (timeout in seconds), ` +
            `or kill_shell to terminate it. Do not rerun the command while it is still running.`
          if (externalReviewClis.size) {
            msg +=
              `\nThe external CLI review (${[...externalReviewClis].join(", ")}) has not completed; ` +
              `read its output with bash_output before drawing any conclusion, and do not start a duplicate review.`
          }
          return {
            title: description,
            metadata: {
              output: truncateBashMetadata(output, MAX_METADATA_LENGTH),
              exit: null,
              description,
              hang: hangMetadata(),
              background: { shellID: adoptedInfo.id, pid: proc.pid ?? null, adopted: true },
              truncated: false as const,
            },
            output: msg,
          }
        }

        const resultMetadata: string[] = []

        if (timedOut) {
          resultMetadata.push(`bash tool terminated command after exceeding timeout ${timeout} ms`)
          if (externalReviewClis.size)
            resultMetadata.push(
              `External CLI review (${[...externalReviewClis].join(", ")}) did not complete. Preserve this failed attempt and inspect its output before retrying. ` +
                `Do not infer a cause from silence or keep varying model, prompt size and timeout. Use a bounded retry only for a concrete correction or transient failure; report an unavailable reviewer instead of inventing a verdict.`,
            )
        }

        if (aborted) {
          resultMetadata.push("User aborted the command")
        }

        if (outputDrainTimedOut) {
          resultMetadata.push("Output is incomplete because a pipe remained open after the command exited")
        }

        if (resultMetadata.length > 0) {
          output += "\n\n<bash_metadata>\n" + resultMetadata.join("\n") + "\n</bash_metadata>"
        }

        if (proc.exitCode === 0) {
          for (const filePath of redirectWritePaths) {
            if (Filesystem.contains(Instance.worktree, filePath)) {
              await BlastRadius.recordWriteAndAssert(
                ctx.sessionID,
                filePath,
                await estimateAutonomousLineDelta(filePath),
              )
            }
          }
        }

        const truncateResult = await Truncate.output(output)
        const truncateMeta = truncateResult.truncated
          ? {
              truncated: true as const,
              outputPath: truncateResult.outputPath,
              fullOutputPath: truncateResult.fullOutputPath,
              originalSize: truncateResult.originalSize,
              truncatedTo: truncateResult.truncatedTo,
              contentHint: truncateResult.contentHint,
            }
          : { truncated: false as const }

        // Sandbox-denial escalation: only the first (wrapped) attempt can be
        // denied by the OS sandbox. On approval, retry once with the wrap
        // relaxed; on denial (including headless auto-deny of the
        // INTERACTIVE_ONLY isolation_escalation permission) fall through and
        // return the original failure unchanged.
        if (attempt === 0) {
          const denial = detectSandboxDenial({
            wrap: osWrap,
            isolation: ctx.extra?.isolation,
            exit: procExitCode ?? proc.exitCode,
            timedOut,
            aborted,
            output,
          })
          if (denial) {
            log.info("os sandbox denial detected; requesting escalation", {
              command: params.command,
              mechanism: denial.mechanism,
              evidence: denial.evidence,
            })
            try {
              await ctx.ask({
                permission: "isolation_escalation",
                patterns: [params.command],
                always: [],
                metadata: {
                  reason: "os_sandbox_denial",
                  mechanism: denial.mechanism,
                  evidence: denial.evidence,
                  requireInteractive: true,
                },
              })
              log.info("os sandbox escalation approved; retrying without OS sandbox", { command: params.command })
              continue
            } catch (error) {
              // CorrectedError (reject-with-feedback) and aborts propagate so
              // the model sees the feedback; plain rejections and ruleset
              // denials keep today's behavior — return the original failure.
              if (!(error instanceof Permission.RejectedError) && !(error instanceof Permission.DeniedError)) {
                throw error
              }
              log.info("os sandbox escalation denied; returning original failure", { command: params.command })
            }
          }
        }

        return {
          title: description,
          metadata: {
            output: truncateBashMetadata(output, MAX_METADATA_LENGTH),
            exit: procExitCode ?? proc.exitCode,
            description,
            hang: hangMetadata(),
            ...truncateMeta,
          },
          output: truncateResult.content,
        }
      }
    },
  }
})
