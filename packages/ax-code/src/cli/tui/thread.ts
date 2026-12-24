import { cmd } from "@/cli/cmd/cmd"
import { cliBooleanFlagValue } from "@/cli/boolean-flag"
import { Rpc } from "@/util/rpc"
import type { rpc } from "./worker"
import { createRequire } from "module"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { UI } from "@/cli/ui"
import { Log } from "@/util/log"
import { withTimeout } from "@/util/timeout"
import { withNetworkOptions } from "./network-options"
import { withSessionContinuationOptions, withTuiMcpOption } from "@/cli/session-options"
import { Filesystem } from "@/util/filesystem"
import type { Event } from "@ax-code/sdk/v2"
import type { EventSource } from "./context/sdk"
import { win32DisableProcessedInput, win32InstallCtrlCGuard } from "./win32"
import { ensureShellEnv } from "@/runtime/shell-env"
import { writeHeapSnapshot } from "v8"
import { DiagnosticLog } from "@/debug/diagnostic-log"
import { Global } from "@/global"
import { Installation } from "@/installation"
import { internalBaseUrl } from "@/util/internal-url"
import { TUI_BACKEND_EXITED, type StreamConnectionStatus } from "./util/resilient-stream"
import { runtimeMode } from "@/installation/runtime-mode"
import { spawn } from "node:child_process"
import { drainTuiStdin, flushTuiStdout } from "./terminal-cleanup"
import { parseIntegerEnv } from "./util/env"
import { formatWorkerLoadError } from "./util/log-error"
import { parseTuiJsonPayload } from "./util/json"
import { hasExplicitNetworkBindFlag } from "./util/network-flags"
import { Flag } from "@/flag/flag"
import { confirmDirectoryScope } from "@/cli/directory-scope-prompt"
import {
  createTuiRejectionHandler,
  registerTuiCrashHandlers,
  registerTuiProcessHandler,
  exitTuiAfterCrash,
} from "./util/lifecycle"
import { readOptionalJsonState } from "./util/optional-json-state"
import { toErrorMessage } from "@/util/error-message"
import { Shell } from "@/shell/shell"
import { readNonTtyStdin } from "@/cli/stdin"
import { knownCommands, unknownProjectError } from "./project-arg"
import {
  nextTuiStartupUpgradeCheckState,
  shouldRunTuiStartupUpgradeCheck,
  type TuiStartupUpgradeCheckState,
} from "./upgrade-check-view-model"

declare global {
  const AX_CODE_WORKER_PATH: string
}

type RpcClient = ReturnType<typeof Rpc.client<typeof rpc>>
const log = Log.create({ service: "tui.thread" })
const require = createRequire(import.meta.url)
// Node resolves relative `--import` specifiers against the cwd it starts in.
// The TUI command later changes cwd to the selected project before it creates
// the backend subprocess, so preserve the original base while it is available.
const processStartupCwd = process.cwd()

export const DEFAULT_TUI_WORKER_READY_TIMEOUT_MS = 10_000
// Node source runs (npm run dev / cli on Node + tsx) transpile and import the
// whole CLI graph inside the backend child on every spawn. A cold Windows start
// measured ~42s, which the packaged-runtime 10s budget can never cover, so
// source runs get a larger ceiling. Compiled / node-bundled backends boot in
// well under a second and keep the tight default.
export const DEFAULT_TUI_WORKER_READY_TIMEOUT_MS_NODE_SOURCE = 90_000
export const DEFAULT_TUI_UPGRADE_CHECK_DELAY_MS = 30_000
export const DEFAULT_TUI_UPGRADE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000
export const DEFAULT_TUI_BACKEND_SHUTDOWN_TIMEOUT_MS = 5_000
export const DEFAULT_TUI_BACKEND_TERMINATE_GRACE_MS = 1_000

export type BackendTransport = "worker" | "process"
type RpcWireTarget = {
  postMessage: (data: string) => void | null
  onmessage: ((ev: MessageEvent<any>) => any) | null
  // See `Rpc.MessageTarget.onWireDeath` — process-stdio transport calls
  // this on broken stdin / EPIPE / child exit so the RPC client can
  // fast-fail every pending call instead of waiting the full
  // RPC_TIMEOUT_MS each.
  onWireDeath?: (() => void) | null
  wireClosed?: boolean
}

type BackendRuntime = {
  mode: BackendTransport
  target: string
  pid?: number
  wire: RpcWireTarget
  terminate: () => Promise<void>
}

export function tuiWorkerReadyTimeoutMs(
  env: Record<string, string | undefined> = process.env,
  mode: ReturnType<typeof runtimeMode> = runtimeMode(),
) {
  return parseIntegerEnv({
    env,
    name: "AX_CODE_TUI_WORKER_READY_TIMEOUT_MS",
    fallback:
      mode === "node-source" ? DEFAULT_TUI_WORKER_READY_TIMEOUT_MS_NODE_SOURCE : DEFAULT_TUI_WORKER_READY_TIMEOUT_MS,
    min: 1,
  })
}

export function tuiBackendTransport(
  env: Record<string, string | undefined> = process.env,
  runtime: { hasBun?: boolean; mode?: string } = {
    hasBun: Boolean(process.versions.bun),
    mode: process.versions.bun ? runtimeMode() : "node-source",
  },
): BackendTransport {
  const requested = env.AX_CODE_TUI_BACKEND_TRANSPORT
  // The process backend works on every runtime, so an explicit request is always
  // honored. Worker mode needs Bun's global `Worker` and a loadable worker entry,
  // neither of which exists under Node (the node-bundled dist ships no worker
  // bundle), so a requested (or default) "worker" transport is only honored on
  // the Bun source/dev runtime; everything else (Node, Bun-compiled) falls back
  // to the process backend rather than ReferenceError on `new Worker`.
  if (requested === "process") return "process"
  return runtime.hasBun && runtime.mode !== "compiled" ? "worker" : "process"
}

export function tuiUpgradeCheckDelayMs(env: Record<string, string | undefined> = process.env) {
  return parseIntegerEnv({
    env,
    name: "AX_CODE_TUI_UPGRADE_CHECK_DELAY_MS",
    fallback: DEFAULT_TUI_UPGRADE_CHECK_DELAY_MS,
    min: 0,
  })
}

export function tuiUpgradeCheckIntervalMs(env: Record<string, string | undefined> = process.env) {
  return parseIntegerEnv({
    env,
    name: "AX_CODE_TUI_UPGRADE_CHECK_INTERVAL_MS",
    fallback: DEFAULT_TUI_UPGRADE_CHECK_INTERVAL_MS,
    min: 0,
  })
}

export function tsxLoaderImportSpecifier() {
  return pathToFileURL(require.resolve("tsx")).href
}

export function resolveBackendImportSpecifier(specifier: string, startupCwd = processStartupCwd) {
  if (specifier.startsWith("file:")) return specifier
  const resolved = path.isAbsolute(specifier) ? specifier : path.resolve(startupCwd, specifier)
  // `--import` feeds Node's ESM loader, which rejects a bare Windows absolute
  // path (`C:\…`) with ERR_UNSUPPORTED_ESM_URL_SCHEME ("Received protocol 'c:'").
  // Return a file:// URL on every platform, matching tsxLoaderImportSpecifier().
  return pathToFileURL(resolved).href
}

function tuiUpgradeCheckStatePath() {
  // Managed user-state root plus a fixed leaf; this is not a caller path.
  // @scan-suppress security_scan
  return path.join(Global.Path.state, "upgrade-check.json")
}

async function shouldRunStartupUpgradeCheck() {
  const intervalMs = tuiUpgradeCheckIntervalMs()
  const statePath = tuiUpgradeCheckStatePath()
  const nowMs = Date.now()
  const persisted = await readOptionalJsonState<TuiStartupUpgradeCheckState>(statePath)
  if (persisted.status === "invalid") {
    log.debug("skipping startup upgrade check because state failed to load", {
      statePath,
      error: persisted.error,
    })
    return false
  }
  return shouldRunTuiStartupUpgradeCheck({
    state: persisted.status === "found" ? persisted.value : undefined,
    currentVersion: Installation.VERSION,
    nowMs,
    intervalMs,
  })
}

// Persist AFTER a completed check — the worker reports whether the version
// probe actually ran. Writing the timestamp up front meant an offline or
// flaky run consumed the whole interval without ever checking.
async function recordStartupUpgradeCheck() {
  const statePath = tuiUpgradeCheckStatePath()
  await Filesystem.writeJson(
    statePath,
    nextTuiStartupUpgradeCheckState({
      currentVersion: Installation.VERSION,
      nowMs: Date.now(),
    }),
  ).catch((error) => {
    log.debug("failed to persist upgrade check state", {
      statePath,
      error,
    })
  })
}

export function backendProcessCommand(commandArgs = ["tui-backend", "--stdio"]) {
  if (runtimeMode() === "compiled") {
    return {
      command: process.execPath,
      args: commandArgs,
      label: `${process.execPath} ${commandArgs.join(" ")}`,
    }
  }

  // POSIX launchers keep the process argv at "AX-Code /dev/null …" (macOS
  // Terminal job titles read the full argv), so argv[1] is not the CLI entry
  // there. The index-node-tui entry records its own path in AX_CODE_CLI_ENTRY
  // at boot; argv[1] remains the fallback for direct `node <entry>` runs.
  const entry = Flag.AX_CODE_CLI_ENTRY ?? process.argv[1]
  if (!entry) throw new Error("Cannot start TUI backend process: missing CLI entrypoint")
  const resolvedEntry = path.isAbsolute(entry) ? entry : path.resolve(process.cwd(), entry)
  // A source run executes a `.ts` entry, which plain `node` cannot load — forward
  // the tsx loader. A node-bundled run executes a `.js` entry and needs nothing.
  // Also forward the solid-loader (tsconfig path aliases, .tsx JSX transform,
  // text-asset imports, Bun→Node module rebinding). Bun resolved tsconfig paths
  // natively; on Node + tsx the solid-loader's resolve hook is required.
  let loaderArgs: string[] = []
  if (/\.[cm]?tsx?$/.test(resolvedEntry)) {
    loaderArgs = ["--import", tsxLoaderImportSpecifier()]
    // Forward the solid-loader if the parent process uses it. Convert relative
    // paths to absolute so the child process resolves correctly regardless of
    // its CWD. Launchers that move the Node flag chain into NODE_OPTIONS (the
    // short-argv POSIX form) hide it from process.execArgv, so the node-ffi
    // runner also records the loader in AX_CODE_CLI_SOLID_LOADER.
    const envLoader = Flag.AX_CODE_CLI_SOLID_LOADER
    if (envLoader) {
      loaderArgs.push("--import", resolveBackendImportSpecifier(envLoader))
    }
    for (let i = 0; !envLoader && i < process.execArgv.length; i++) {
      const arg = process.execArgv[i]
      if (arg === "--import" && process.execArgv[i + 1]?.includes("solid-loader")) {
        const loaderPath = process.execArgv[i + 1]
        loaderArgs.push("--import", resolveBackendImportSpecifier(loaderPath))
        break
      }
      if (arg.startsWith("--import=") && arg.includes("solid-loader")) {
        const loaderPath = arg.slice("--import=".length)
        loaderArgs.push("--import", resolveBackendImportSpecifier(loaderPath))
        break
      }
    }
  }
  // Use the Node export condition for the backend process. `--conditions=browser`
  // makes packages like `ws` resolve to their browser stubs (no WebSocketServer),
  // which breaks Server.listen / @hono/node-ws when the TUI starts a real HTTP
  // loopback (--port, network bind). Solid client resolution for the TUI itself
  // is handled by solid-loader aliases in the parent process; the backend is
  // server code and must see Node package exports.
  const args = [...loaderArgs, "--conditions=node", resolvedEntry, ...commandArgs]
  return {
    command: process.execPath,
    args,
    label: `${process.execPath} ${args.join(" ")}`,
  }
}

function decodeBackendProtocolMessage(line: string): Rpc.WireMessage | undefined {
  const parsed = parseTuiJsonPayload(line)
  if (!parsed || typeof parsed !== "object") return undefined
  const type = (parsed as { type?: unknown }).type
  if (type !== "rpc.result" && type !== "rpc.error" && type !== "rpc.event") return undefined
  return Rpc.decodeWireMessage(parsed)
}

// A single RPC result includes the serialized transcript, including tool output.
// Bound individual UTF-8 frames, not stdout chunks, which can contain many frames.
const MAX_BACKEND_STDOUT_FRAME_BYTES = 64 * 1024 * 1024

export function createProcessWire(child: any, target: string): RpcWireTarget {
  const wire: RpcWireTarget = {
    onmessage: null,
    onWireDeath: null,
    wireClosed: false,
    postMessage(data) {
      const stdin = child.stdin
      if (!stdin || stdin.destroyed) {
        // Pipe is gone (child exited / stdin closed). Fire onWireDeath
        // so the RPC client fast-fails every pending call instead of
        // waiting the full 60s `RPC_TIMEOUT_MS` each. Idempotent —
        // null'd handlers below mean a second death event is a no-op.
        DiagnosticLog.recordProcess("tui.backendStdinUnavailable", { target })
        notifyWireDeath()
        return
      }
      try {
        writer?.write(data + "\n")
      } catch (error) {
        DiagnosticLog.recordProcess("tui.backendStdinWriteFailed", { target, error })
        Log.Default.warn("TUI backend stdin write failed", {
          target,
          error: toErrorMessage(error),
        })
        notifyWireDeath()
      }
    },
  }
  let fragments: string[] = []
  let bufferedBytes = 0
  // The backend can exit before a write discovers the broken stdin pipe.
  // Notify the RPC client from the child lifecycle too, so startup and
  // in-flight requests fail immediately instead of waiting for timeouts.
  const notifyWireDeath = () => {
    if (wire.wireClosed) return
    wire.wireClosed = true
    writer?.dispose()
    fragments = []
    bufferedBytes = 0
    const onWireDeath = wire.onWireDeath
    wire.onmessage = null
    wire.onWireDeath = null
    onWireDeath?.()
  }
  const writer = child.stdin
    ? Rpc.createRpcQueuedWriter(child.stdin, {
        onError(error) {
          DiagnosticLog.recordProcess("tui.backendStdinQueueFailed", { target, error })
          notifyWireDeath()
          try {
            child.kill?.()
          } catch (killError) {
            DiagnosticLog.recordProcess("tui.backendStdinQueueKillFailed", { target, error: killError })
          }
        },
      })
    : undefined
  // Stream-level "error" events (EPIPE, broken pipe on SIGKILL, etc.)
  // crash the parent process if no listener is attached. These pipes
  // exist only in process transport — the worker transport's
  // MessageChannel cannot emit such errors. Swallow + log here so a
  // backend crash is reported as a graceful "backend exited" rather
  // than tearing down the thread.
  child.stdin?.on("error", (error: unknown) => {
    DiagnosticLog.recordProcess("tui.backendStdinStreamError", { target, error })
    Log.Default.warn("TUI backend stdin stream error", {
      target,
      error: toErrorMessage(error),
    })
    notifyWireDeath()
  })
  // `exit` is emitted for a running backend that stops. `error` covers a
  // spawn failure where no exit event is guaranteed. The helper is idempotent.
  child.on?.("exit", notifyWireDeath)
  child.on?.("error", notifyWireDeath)
  // EOF is permanent even if the backend stays alive. The data listener has
  // already delivered complete frames before end; fail remaining requests.
  child.stdout?.on("end", notifyWireDeath)
  child.stdout?.on("close", notifyWireDeath)
  child.stdout?.on("error", (error: unknown) => {
    DiagnosticLog.recordProcess("tui.backendStdoutStreamError", { target, error })
    Log.Default.warn("TUI backend stdout stream error", {
      target,
      error: toErrorMessage(error),
    })
    notifyWireDeath()
  })
  child.stderr?.on("error", (error: unknown) => {
    DiagnosticLog.recordProcess("tui.backendStderrStreamError", { target, error })
    Log.Default.warn("TUI backend stderr stream error", {
      target,
      error: toErrorMessage(error),
    })
  })
  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (chunk: unknown) => {
    if (wire.wireClosed) return
    const text = String(chunk)
    let offset = 0
    while (offset < text.length && !wire.wireClosed) {
      const index = text.indexOf("\n", offset)
      const fragment = text.slice(offset, index < 0 ? text.length : index)
      bufferedBytes += Buffer.byteLength(fragment, "utf8")
      if (bufferedBytes > MAX_BACKEND_STDOUT_FRAME_BYTES) {
        const detail = { target, bytes: bufferedBytes, maxBytes: MAX_BACKEND_STDOUT_FRAME_BYTES }
        DiagnosticLog.recordProcess("tui.backendStdoutFrameTooLarge", detail)
        Log.Default.warn("TUI backend RPC frame exceeds size limit; closing wire", detail)
        // Dropping part of a response strands the pending RPC and makes its
        // tail look like stdout noise. Fail every pending call immediately.
        notifyWireDeath()
        return
      }
      if (fragment) fragments.push(fragment)
      if (index < 0) return
      const line = fragments.join("")
      fragments = []
      bufferedBytes = 0
      offset = index + 1
      if (!line.trim()) continue
      const frame = decodeBackendProtocolMessage(line)
      if (!frame) {
        DiagnosticLog.recordProcess("tui.backendProtocolNoise", {
          target,
          length: line.length,
        })
        Log.Default.warn("TUI backend process wrote non-protocol stdout", {
          target,
          length: line.length,
        })
        continue
      }
      // Hand over the decoded frame: Rpc.client would otherwise parse the same
      // line a second time on this thread, doubling the JSON cost of every
      // event and of multi-MiB transcript replies.
      wire.onmessage?.({ data: frame } as MessageEvent<any>)
    }
  })
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: unknown) => {
    const text = String(chunk).trim()
    if (!text) return
    DiagnosticLog.recordProcess("tui.backendProcessStderr", { text })
    Log.Default.warn("TUI backend process stderr", { text })
  })
  return wire
}

async function createBackendRuntime(input: {
  mode: BackendTransport
  workerTarget?: URL | string
  processCommand?: ReturnType<typeof backendProcessCommand>
  env: Record<string, string>
  cwd: string
}): Promise<BackendRuntime> {
  if (input.mode === "worker") {
    if (!input.workerTarget) throw new Error("Worker backend selected without a worker target")
    // Reached only under the Bun source/dev runtime (see tuiBackendTransport):
    // Bun provides a global `Worker` and can load the worker entry directly. The
    // ambient DOM `WorkerOptions` lib type lacks `env`, so cast.
    const worker = new Worker(input.workerTarget, { env: input.env } as unknown as WorkerOptions)
    return {
      mode: "worker",
      target: String(input.workerTarget),
      wire: worker as unknown as RpcWireTarget,
      terminate: async () => {
        worker.terminate()
      },
    }
  }

  const command = input.processCommand ?? backendProcessCommand()
  const child = spawn(command.command, command.args, {
    cwd: input.cwd,
    env: input.env,
    stdio: ["pipe", "pipe", "pipe"],
  }) as any
  let terminating = false
  let exited = false
  let resolveExited: () => void = () => {}
  const exitedPromise = new Promise<void>((resolve) => {
    resolveExited = resolve
  })
  child.on("error", (error: unknown) => {
    DiagnosticLog.recordProcess("tui.backendProcessError", { error, target: command.label })
    Log.Default.error("TUI backend process failed", {
      error: toErrorMessage(error),
      target: command.label,
    })
  })
  child.on("exit", (code: number | null, signal: string | null) => {
    exited = true
    resolveExited()
    if (terminating) return
    DiagnosticLog.recordProcess("tui.backendProcessExited", { code, signal, target: command.label })
    Log.Default.warn("TUI backend process exited", { code, signal, target: command.label })
  })
  const waitForExit = async (timeoutMs: number) => {
    const timeout = new Promise<"timeout">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), timeoutMs)
      timer.unref?.()
    })
    return Promise.race([exitedPromise.then(() => "exited" as const), timeout])
  }
  return {
    mode: "process",
    target: command.label,
    pid: child.pid,
    wire: createProcessWire(child, command.label),
    terminate: async () => {
      terminating = true
      DiagnosticLog.recordProcess("tui.backendProcessTerminateStarted", {
        target: command.label,
        pid: child.pid,
      })
      try {
        child.stdin?.end()
        DiagnosticLog.recordProcess("tui.backendProcessStdinClosed", {
          target: command.label,
          pid: child.pid,
        })
      } catch (error) {
        DiagnosticLog.recordProcess("tui.backendProcessStdinCloseFailed", {
          target: command.label,
          pid: child.pid,
          error,
        })
      }
      const hasExited = () => exited || child.exitCode !== null || child.signalCode !== null
      const terminateProcess = () =>
        Shell.killTree(child, {
          exited: () => hasExited(),
        })
          .then(() => {
            DiagnosticLog.recordProcess("tui.backendProcessKilled", {
              target: command.label,
              pid: child.pid,
            })
          })
          .catch((error) => {
            DiagnosticLog.recordProcess("tui.backendProcessKillFailed", {
              target: command.label,
              pid: child.pid,
              error,
            })
          })

      await terminateProcess()
      if ((await waitForExit(DEFAULT_TUI_BACKEND_TERMINATE_GRACE_MS)) === "timeout" && !exited) {
        await terminateProcess()
        await waitForExit(DEFAULT_TUI_BACKEND_TERMINATE_GRACE_MS)
      }
      DiagnosticLog.recordProcess("tui.backendProcessTerminateCompleted", {
        target: command.label,
        pid: child.pid,
        exited,
      })
    },
  }
}

// Server routes that await model or command work before responding need a
// much larger deadline than control-plane RPCs; `/compact` alone often exceeds
// the default 60s timeout with a large context or a local model.
export const LONG_REQUEST_RPC_TIMEOUT_MS = 30 * 60 * 1000

// Synchronous session routes from the generated SDK that await the model:
// summarize, recap, command, shell, and prompt (`/message`). Async variants
// (`prompt_async`, `command_async`, `shell_async`) return immediately and keep
// the default deadline.
const LONG_REQUEST_ROUTE_PATTERN = /(?:^|\/)session\/[^/]+\/(?:summarize|recap|command|shell|message)$/

export function workerFetchTimeoutMs(method: string, url: string): number | undefined {
  if (method.toUpperCase() !== "POST") return undefined
  let pathname: string
  try {
    pathname = new URL(url).pathname
  } catch {
    return undefined
  }
  return LONG_REQUEST_ROUTE_PATTERN.test(pathname) ? LONG_REQUEST_RPC_TIMEOUT_MS : undefined
}

export function createWorkerFetch(client: RpcClient): typeof fetch {
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    request.signal.throwIfAborted()
    const body = request.body ? await request.text() : undefined
    const timeoutMs = workerFetchTimeoutMs(request.method, request.url)
    const result = await client.call(
      "fetch",
      {
        url: request.url,
        method: request.method,
        headers: Object.fromEntries(request.headers.entries()),
        body,
      },
      timeoutMs === undefined ? { signal: request.signal } : { signal: request.signal, timeoutMs },
    )
    request.signal.throwIfAborted()
    const nullBody = request.method === "HEAD" || [204, 205, 304].includes(result.status)
    return new Response(nullBody ? null : result.body, {
      status: result.status,
      headers: result.headers,
    })
  }
  return fn as typeof fetch
}

export function createEventSource(client: RpcClient, wire?: RpcWireTarget): EventSource {
  let lastStatus: StreamConnectionStatus | undefined
  let statusVersion = 0
  let wireDead = false
  const statusListeners = new Set<(status: StreamConnectionStatus) => void>()
  const notifyStatus = (handler: (status: StreamConnectionStatus) => void, status: StreamConnectionStatus) => {
    try {
      handler(status)
    } catch (error) {
      log.warn("event status listener failed", { error: toErrorMessage(error) })
    }
  }
  const emitStatus = (status: StreamConnectionStatus) => {
    statusVersion++
    lastStatus = status
    for (const handler of statusListeners) notifyStatus(handler, status)
  }
  client.on<StreamConnectionStatus>("event.status", (status) => {
    if (wireDead) return
    emitStatus(status)
  })
  const snapshotVersion = statusVersion
  void client
    .call("eventStatus", undefined)
    .then((status) => {
      // A batched wire read can deliver a live status before this RPC's
      // promise continuation runs. Never replace it with the older snapshot.
      if (!status || statusVersion !== snapshotVersion) return
      emitStatus(status)
    })
    .catch(() => undefined)

  // When the backend wire dies (process transport), the RPC client fast-fails
  // pending calls but no status event reaches the UI — the transcript looks
  // alive while every action times out. Chain onto the onWireDeath hook the
  // RPC client installed (Rpc.client assigns it before this runs) and surface
  // a terminal status the UI can react to with a fatal dialog.
  if (wire) {
    const previous = wire.onWireDeath
    wire.onWireDeath = () => {
      if (wireDead) return
      wireDead = true
      try {
        previous?.()
      } catch (error) {
        log.warn("previous wire-death hook failed", { error: toErrorMessage(error) })
      }
      emitStatus({
        connected: false,
        phase: "stopped",
        attempt: 0,
        reason: "error",
        error: TUI_BACKEND_EXITED,
      })
    }
    // The wire can die between Rpc.client creation and this chaining (the
    // transport nulls the handler after firing). Replay the terminal status
    // for an already-observed death.
    if (wire.wireClosed) wire.onWireDeath()
  }

  return {
    on: (handler) => {
      const offEvent = client.on<Event>("event", handler)
      // The worker forwards the GlobalBus events its per-directory "/event"
      // SSE stream cannot carry — installation.updated /
      // installation.update-available, which cli/upgrade.ts publishes via
      // Bus.publish → emitGlobal against the launch cwd, and events from a
      // different instance directory (e.g. a worktree) — on the "global.event"
      // RPC channel. Same-directory events are dropped in the worker, which
      // already sees them on "/event", so the TUI never processes a raw,
      // un-coalesced duplicate. Forward whatever arrives into the same handler
      // so upgrade events reach the TUI regardless of the active workspace.
      const offGlobal = client.on<{ directory?: string; payload: Event }>("global.event", (event) =>
        handler(event.payload),
      )
      return () => {
        offEvent()
        offGlobal()
      }
    },
    onStatus: (handler) => {
      if (lastStatus) notifyStatus(handler, lastStatus)
      statusListeners.add(handler)
      return () => {
        statusListeners.delete(handler)
      }
    },
    status: () => lastStatus,
    setWorkspace: (workspaceID) => {
      void client.call("setWorkspace", { workspaceID }).catch((error) => {
        log.warn("failed to set workspace", { workspaceID, error })
        DiagnosticLog.recordProcess("tui.setWorkspaceFailed", { workspaceID, error })
      })
    },
  }
}

async function target() {
  if (typeof AX_CODE_WORKER_PATH !== "undefined") return AX_CODE_WORKER_PATH
  // Compiled-binary layout (legacy fallback): worker is at cli/tui/worker.js
  // relative to the entry point. Kept for backwards compatibility with builds
  // that emit the source-tree directory shape.
  const dist = new URL("./cli/tui/worker.js", import.meta.url)
  if (await Filesystem.exists(fileURLToPath(dist))) return dist
  const legacyDist = new URL("./cli/cmd/tui/worker.js", import.meta.url)
  if (await Filesystem.exists(fileURLToPath(legacyDist))) return legacyDist
  // Legacy flat bundle layout: worker.js sits next to the bundled index.js.
  // Probe this before the source/dev .ts fallback so old source-bundle installs
  // do not crash with a ModuleNotFound on worker.ts.
  const flat = new URL("./worker.js", import.meta.url)
  if (await Filesystem.exists(fileURLToPath(flat))) return flat
  // Source/dev layout: worker.ts is the sibling source file under src/.
  // Bun's runtime can load .ts directly, so this is the contributor path.
  return new URL("./worker.ts", import.meta.url)
}

async function input(value?: string) {
  const piped = process.stdin.isTTY ? undefined : await readNonTtyStdin()
  if (!value) return piped
  if (!piped) return value
  return piped + "\n" + value
}

export const TuiThreadCommand = cmd({
  command: "$0 [project]",
  describe: "start ax-code tui",
  builder: (yargs) =>
    withSessionContinuationOptions(
      withTuiMcpOption(
        withNetworkOptions(yargs)
          .positional("project", {
            type: "string",
            describe: "path to start ax-code in",
          })
          .option("model", {
            type: "string",
            alias: ["m"],
            describe:
              "model to use: provider/model from `ax-code models`, or family name deepseek, glm, qwen (Flash defaults)",
          }),
      ),
    )
      .option("prompt", {
        type: "string",
        describe: "initial TUI prompt (interactive; for scripts use ax-code run --prompt)",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("screen", {
        type: "string",
        choices: ["auto", "full", "inline"] as const,
        describe:
          "terminal screen mode (default auto). 'inline' opts into the inline split-footer renderer; overrides AX_CODE_TUI_SCREEN and tui.json `screen`",
      }),
  handler: async (args) => {
    const [{ assertTuiMcpPlatform }, { Instance }, { TuiConfig }, { resolveNetworkOptions }] = await Promise.all([
      import("@/tuimcp/endpoint"),
      import("@/project/instance"),
      import("@/config/tui"),
      import("@/cli/network"),
    ])
    if (args.tuiMcp || args.tuiDebug) assertTuiMcpPlatform()
    // Keep ENABLE_PROCESSED_INPUT cleared even if other code flips it.
    // (Important when running under `bun run` wrappers on Windows.)
    const unguard = win32InstallCtrlCGuard()
    try {
      // Must be the very first thing — disables CTRL_C_EVENT before any Worker
      // spawn or async work so the OS cannot kill the process group.
      win32DisableProcessedInput()

      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        process.exitCode = 1
        return
      }
      // Shell env fills missing keys only. Await it before touching process.env
      // so the retired-overlay scrub below cannot be reverted by a shell profile.
      await ensureShellEnv()
      // The retired renderer overlay must stay disabled. Keep
      // the legacy variables present with disabled values so shell environment
      // hydration cannot re-add a stale `AX_CODE_NATIVE_RENDER=1` or yoga scope.
      // Must run before the AX Code TUI renderer is resolved and before any child
      // inherits the environment.
      process.env.AX_CODE_NATIVE_RENDER = "0"
      process.env.AX_CODE_NATIVE_RENDER_SCOPE = ""

      DiagnosticLog.recordProcess("tui.threadStarted", {
        args: process.argv.slice(2),
        engine: "ax-code-tui",
      })

      // Resolve relative --project paths from the caller's original cwd, then
      // use the real cwd after chdir so the thread and worker share the same
      // directory key. Filesystem.callerCwd() handles the --cwd offset.
      const root = Filesystem.resolve(Filesystem.callerCwd())
      const next = args.project
        ? Filesystem.resolve(path.isAbsolute(args.project) ? args.project : path.join(root, args.project))
        : root
      // Issue #414: a bare positional word that is not an existing path is a
      // mistyped subcommand (e.g. `ax-code config`), not a directory to open.
      // Report an unknown-command error instead of a confusing chdir failure.
      // Real directory arguments (`.`, `~`, absolute/relative paths, including
      // ones that no longer exist) keep the original chdir error path.
      if (args.project) {
        const errorMessage = unknownProjectError(args.project, await Filesystem.exists(next), knownCommands())
        if (errorMessage) {
          UI.error(errorMessage)
          process.exitCode = 1
          return
        }
      }
      try {
        process.chdir(next)
      } catch {
        UI.error("Failed to change directory to " + next)
        // Match the sibling failure paths (readiness handshake, thread error,
        // app-import failure): a chdir failure is a hard startup error, so the
        // process must exit non-zero rather than reporting success.
        process.exitCode = 1
        return
      }
      const cwd = Filesystem.resolve(process.cwd())

      const scopeGate = await confirmDirectoryScope(cwd)
      if (!scopeGate.proceed) {
        UI.error(scopeGate.message ?? "Aborted.")
        process.exitCode = 1
        return
      }

      const backendTransport = tuiBackendTransport()
      const file = backendTransport === "worker" ? await target() : undefined
      const processCommand = backendTransport === "process" ? backendProcessCommand() : undefined
      DiagnosticLog.recordProcess("tui.backendTargetResolved", {
        mode: backendTransport,
        target: file ? String(file) : processCommand?.label,
        runtimeMode: runtimeMode(),
      })
      // Sibling event under the worker-era name. Kept alongside
      // backendTargetResolved for observability backwards compat — the
      // other backend/worker event pairs (Spawned, Ready, HandshakeFailed)
      // already emit both names, and dashboards / log-watchers tuned to
      // the older `tui.worker*` taxonomy continue to fire here.
      DiagnosticLog.recordProcess("tui.workerTargetResolved", {
        mode: backendTransport,
        target: file ? String(file) : processCommand?.label,
        runtimeMode: runtimeMode(),
      })

      // TRUST BOUNDARY: the TUI backend (worker/process) is a trusted peer that
      // runs the same ax-code code as this thread — not model-controlled input —
      // so it gets the FULL process env. Do NOT pass `Env.sanitize()` here: it
      // strips /KEY|SECRET|TOKEN|.../ names, which silently dropped env-provided
      // provider API keys (`ANTHROPIC_API_KEY=… ax-code`) from the backend's
      // provider loader — always broken on Windows and never recovered in worker
      // mode (see finding #7). Secrets are re-stripped via `Env.sanitize()` at
      // every model-controlled spawn point *inside* the backend (tool/bash-impl.ts,
      // pty/index.ts, mcp/impl.ts, session/prompt/prompt-shell-command.ts), so they never
      // leak from the backend into an LLM-driven shell.
      const backendEnv: Record<string, string | undefined> = { ...process.env }
      if (cliBooleanFlagValue(process.argv, "--print-logs") === true) backendEnv.AX_CODE_PRINT_LOGS = "1"
      const backend = await createBackendRuntime({
        mode: backendTransport,
        workerTarget: file,
        processCommand,
        cwd,
        env: Object.fromEntries(Object.entries(backendEnv).filter((e): e is [string, string] => e[1] !== undefined)),
      })
      let client!: RpcClient
      let unregisterProcessHandlers: Array<() => void> = []
      let backendReady = false
      let stopped = false
      const stop = async () => {
        if (stopped) return
        stopped = true
        for (const unregister of unregisterProcessHandlers) unregister()
        if (backendReady && client) {
          await withTimeout(client.call("shutdown", undefined), DEFAULT_TUI_BACKEND_SHUTDOWN_TIMEOUT_MS).catch(
            (error) => {
              Log.Default.warn("backend shutdown failed", {
                error: toErrorMessage(error),
              })
            },
          )
        }
        await backend.terminate()
      }
      try {
        DiagnosticLog.recordProcess("tui.backendSpawned", {
          mode: backend.mode,
          target: backend.target,
          pid: backend.pid,
        })
        DiagnosticLog.recordProcess("tui.workerSpawned", {
          mode: backend.mode,
          target: backend.target,
          pid: backend.pid,
        })
        if (backend.mode === "worker") {
          const worker = backend.wire as unknown as Worker
          worker.onerror = (e) => {
            DiagnosticLog.recordProcess("tui.workerError", { error: e, target: backend.target })
            Log.Default.error(e)
            UI.error(formatWorkerLoadError(backend.target, e))
            // Attempt graceful backend termination before exit so the child
            // process (if any) is cleaned up and the terminal state is restored.
            backend
              .terminate()
              .catch((err) => {
                log.warn("failed to terminate backend after worker error", { error: toErrorMessage(err) })
              })
              .finally(() => {
                process.exit(1)
              })
          }
          worker.onmessageerror = (e) => {
            DiagnosticLog.recordProcess("tui.workerMessageError", { error: e })
            Log.Default.error(e)
          }
        }

        client = Rpc.client<typeof rpc>(backend.wire)
        const workerReadyTimeoutMs = tuiWorkerReadyTimeoutMs()
        DiagnosticLog.recordProcess("tui.backendHandshakeStarted", {
          mode: backend.mode,
          target: backend.target,
          pid: backend.pid,
          timeoutMs: workerReadyTimeoutMs,
        })
        const workerReady = await withTimeout(
          client.call("health", undefined),
          workerReadyTimeoutMs,
          `TUI backend did not become ready after ${workerReadyTimeoutMs}ms`,
        ).catch(async (error) => {
          DiagnosticLog.recordProcess("tui.backendHandshakeFailed", {
            error,
            mode: backend.mode,
            target: backend.target,
            pid: backend.pid,
            timeoutMs: workerReadyTimeoutMs,
          })
          DiagnosticLog.recordProcess("tui.workerHandshakeFailed", {
            error,
            mode: backend.mode,
            target: backend.target,
            pid: backend.pid,
            timeoutMs: workerReadyTimeoutMs,
          })
          Log.Default.error("TUI backend failed readiness handshake", {
            error: toErrorMessage(error),
            mode: backend.mode,
            target: backend.target,
            pid: backend.pid,
            timeoutMs: workerReadyTimeoutMs,
          })
          UI.error(
            [
              "TUI backend did not become ready.",
              "This usually points to backend transport startup, AX Code TUI preload, or runtime packaging.",
              "Run with --debug --print-logs and inspect process.jsonl around tui.backendHandshakeFailed.",
            ].join("\n"),
          )
          process.exitCode = 1
          return undefined
        })
        if (!workerReady) return
        backendReady = true
        DiagnosticLog.recordProcess("tui.backendReady", {
          ...workerReady,
          mode: backend.mode,
          target: backend.target,
          pid: backend.pid,
          timeoutMs: workerReadyTimeoutMs,
        })
        DiagnosticLog.recordProcess("tui.workerReady", {
          ...workerReady,
          mode: backend.mode,
          target: backend.target,
          pid: backend.pid,
          timeoutMs: workerReadyTimeoutMs,
        })
        const internalEvents = createEventSource(client, backend.wire)
        let threadErrorExitScheduled = false
        const error = (e: unknown) => {
          DiagnosticLog.recordProcess("tui.threadError", { error: e })
          Log.Default.error(e)
          process.exitCode = 1
          if (threadErrorExitScheduled) return
          threadErrorExitScheduled = true
          exitTuiAfterCrash()
        }
        const reload = () => {
          client.call("reload", undefined).catch((err) => {
            Log.Default.warn("backend reload failed", {
              error: toErrorMessage(err),
            })
          })
        }
        unregisterProcessHandlers = [
          registerTuiCrashHandlers(error, {
            namePrefix: "thread",
            // Rejections (async event handlers, dropped promises) must not kill
            // the interactive session — log + record diagnostics and continue.
            onRejection: createTuiRejectionHandler({
              onError: (e) => DiagnosticLog.recordProcess("tui.threadUnhandledRejection", { error: e }),
            }),
          }),
          registerTuiProcessHandler("SIGUSR2", reload, { name: "thread-sigusr2-reload" }),
        ]

        const prompt = await input(args.prompt)
        const config = await Instance.provide({
          directory: cwd,
          fn: () => TuiConfig.get(),
        })

        const network = await resolveNetworkOptions(args)
        // AX Code TUI keeps the internal worker-fetch bridge unless network flags
        // force a real HTTP loopback (--port, hostname, mDNS).
        const external =
          hasExplicitNetworkBindFlag() || network.mdns || network.port !== 0 || network.hostname !== "127.0.0.1"

        const transport = external
          ? {
              url: (await client.call("server", network)).url,
              fetch: undefined,
              events: undefined,
            }
          : {
              url: internalBaseUrl(),
              fetch: createWorkerFetch(client),
              events: internalEvents,
            }
        DiagnosticLog.recordProcess("tui.threadTransportSelected", {
          mode: external ? "external" : "internal",
          url: transport.url,
          engine: "ax-code-tui",
        })

        const upgradeDelayMs = tuiUpgradeCheckDelayMs()
        // Upgrade checks are non-critical and can touch installation/network
        // surfaces. Keep them away from the first interactive turn, especially
        // in packaged installs where the TUI shares a stdio backend with prompt
        // submission.
        const runUpgradeCheck = () =>
          shouldRunStartupUpgradeCheck()
            .then(async (shouldRun) => {
              if (!shouldRun) return
              const checked = await client.call("checkUpgrade", { directory: cwd })
              if (checked) await recordStartupUpgradeCheck()
            })
            .catch((error) => {
              log.debug("upgrade check request failed", {
                directory: cwd,
                error,
              })
            })
        const upgradeTimer = upgradeDelayMs === 0 ? undefined : setTimeout(runUpgradeCheck, upgradeDelayMs)
        upgradeTimer?.unref?.()

        try {
          const appImportStartedAt = performance.now()
          DiagnosticLog.recordProcess("tui.appImportStarted", {})
          const app = await import("./app").catch((error) => {
            const elapsedMs = Math.round(performance.now() - appImportStartedAt)
            DiagnosticLog.recordProcess("tui.appImportFailed", {
              error,
              elapsedMs,
            })
            Log.Default.error("TUI app import failed", {
              error: toErrorMessage(error),
              elapsedMs,
            })
            UI.error(
              [
                "TUI app failed to load.",
                "This usually points to AX Code TUI/Solid module startup or bundled-runtime packaging.",
                "Run with --debug --print-logs and inspect process.jsonl around tui.appImportFailed.",
              ].join("\n"),
            )
            process.exitCode = 1
            return undefined
          })
          if (!app) return
          DiagnosticLog.recordProcess("tui.appImportReady", {
            elapsedMs: Math.round(performance.now() - appImportStartedAt),
          })
          const { tui } = app
          await tui({
            url: transport.url,
            async onSnapshot() {
              const tuiSnapshot = writeHeapSnapshot("tui.heapsnapshot")
              const server = await client.call("snapshot", undefined)
              return [tuiSnapshot, server]
            },
            config,
            // Highest-priority screen selection; resolved against the env flag
            // and tui.json `screen` inside the render profile (ADR-261).
            screen: args.screen,
            directory: cwd,
            fetch: transport.fetch,
            events: transport.events,
            args: {
              tuiMcp: args.tuiMcp || args.tuiDebug,
              tuiDebug: args.tuiDebug,
              continue: args.continue,
              sessionID: args.session,
              agent: args.agent,
              model: args.model,
              prompt,
              fork: args.fork,
            },
          })
        } finally {
          if (upgradeTimer) clearTimeout(upgradeTimer)
          await stop()
        }
      } finally {
        await stop()
      }
    } finally {
      unguard?.()
    }
    await flushTuiStdout()
    // Swallow in-flight terminal input (Kitty key-release bytes, paste tails)
    // so it cannot echo into the restored shell prompt after we exit. Bounded;
    // resolves early once stdin goes idle.
    await drainTuiStdin()
    // Honor an exit code set by exit(reason) (e.g. a bootstrap failure) —
    // exiting unconditionally with 0 here reported fatal startup failures as
    // success to the shell.
    process.exit(process.exitCode ?? 0)
  },
})
