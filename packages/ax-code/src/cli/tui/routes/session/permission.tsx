import { compactDetail, truncateDetail } from "../../inline/prompt-detail"
import { useLanguage } from "@tui/context/language"
import { useContentDimensions } from "@tui/context/content-dimensions"
import { canPersistPermission, canConfirmPersistentPermission } from "@/permission/interaction"
import { storePath } from "@solidjs/signals"
import { createStore } from "solid-js"
import { children, createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { Portal, useKeyboard, useTerminalDimensions, type JSX } from "ax-tui/solid"
import type { TextareaRenderable } from "ax-tui"
import { useKeybind } from "../../context/keybind"
import { useTheme, selectedForeground } from "../../context/theme"
import type { PermissionRequest } from "@ax-code/sdk/v2"
import { useSDK } from "../../context/sdk"
import { SplitBorder } from "../../component/border"
import { useSync } from "../../context/sync"
import { useTextareaKeybindings } from "../../component/textarea-keybindings"
import path from "path"
import { Locale } from "@/util/locale"
import { useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { useTuiConfig } from "../../context/tui-config"
import { diffDisplayView } from "./view-model"
import { SessionDiffRenderer } from "./render-adapter"
import { Log } from "@/util/log"
import { normalize as normalizePathValue, diffSummary } from "./format"
import { Global } from "@/global"
import { withTimeout } from "@/util/timeout"
import { replyError } from "../../util/error-message"
import { CONFIRM_KEYS } from "../../util/keys"
import {
  canSaveWebMcpApproval,
  webMcpAllowlistPreview,
  permissionOptionsStack,
} from "../../component/webmcp-allowlist-model"
import { webMcpApprovalLines } from "@/mcp/webmcp-approval"
import {
  createPermissionSubmitLatch,
  endPermissionSubmitFor,
  tryBeginPermissionSubmit,
  type PermissionSubmitLatch,
} from "../../util/permission-submit-latch"

import {
  approvalInput,
  permissionCommandView,
  permissionRewriteView,
  permissionSearchView,
} from "./permission-command-view-model"

const log = Log.create({ service: "tui.permission" })

type PermissionStage = "permission" | "always" | "reject" | "webmcp-allowlist"

// The reply request goes through a no-timeout fetch (SDK connections stay
// open indefinitely for streaming), so a dropped/stalled response never
// rejects on its own. Without a bound here, `store.submitting` (below) can
// latch true forever, silently swallowing every further Enter/click on this
// prompt — the "confirmation gets stuck" failure mode. See #341.
const PERMISSION_REPLY_TIMEOUT_MS = 20_000

function normalizePath(input?: string) {
  return normalizePathValue(input, Global.Path.home)
}

function EditBody(props: { request: PermissionRequest; expanded: boolean }) {
  const { t } = useLanguage()
  const themeState = useTheme()
  const theme = themeState.theme
  const syntax = themeState.syntax
  const config = useTuiConfig()
  const dimensions = useContentDimensions()
  const terminalDimensions = useTerminalDimensions()

  const filepath = createMemo(() => (props.request.metadata?.filepath as string) ?? "")
  const diff = createMemo(() => (props.request.metadata?.diff as string) ?? "")
  const summary = createMemo(() => diffSummary(diff()))

  const view = createMemo(() =>
    diffDisplayView({
      diffStyle: config.diff_style,
      width: props.expanded ? terminalDimensions().width : dimensions().width,
      filePath: filepath(),
      wrapMode: "word",
    }),
  )

  return (
    <box flexDirection="column" gap={1}>
      <Show when={summary()}>
        {(s) => (
          <text paddingLeft={1} fg={theme.textMuted}>
            {s().hunks} {s().hunks === 1 ? "hunk" : "hunks"} · <span style={{ fg: theme.success }}>+{s().added}</span>{" "}
            <span style={{ fg: theme.error }}>−{s().removed}</span>
          </text>
        )}
      </Show>
      <Show when={diff()}>
        <scrollbox
          height="100%"
          verticalScrollbarOptions={{
            trackOptions: {
              backgroundColor: theme.background,
              foregroundColor: theme.borderActive,
            },
          }}
        >
          <SessionDiffRenderer
            diff={diff()}
            display={view()}
            syntaxStyle={syntax()}
            colors={{
              fg: theme.text,
              addedBg: theme.diffAddedBg,
              removedBg: theme.diffRemovedBg,
              contextBg: theme.diffContextBg,
              addedSignColor: theme.diffHighlightAdded,
              removedSignColor: theme.diffHighlightRemoved,
              lineNumberFg: theme.diffLineNumber,
              lineNumberBg: theme.diffContextBg,
              addedLineNumberBg: theme.diffAddedLineNumberBg,
              removedLineNumberBg: theme.diffRemovedLineNumberBg,
            }}
          />
        </scrollbox>
      </Show>
      <Show when={!diff()}>
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>{t("permission.noDiff")}</text>
        </box>
      </Show>
    </box>
  )
}

function TextBody(props: { title: string; description?: string; icon?: string }) {
  const { theme } = useTheme()
  return (
    <>
      <box flexDirection="row" gap={1} paddingLeft={1}>
        <Show when={props.icon}>
          <text fg={theme.textMuted} flexShrink={0}>
            {props.icon}
          </text>
        </Show>
        <text fg={theme.textMuted}>{props.title}</text>
      </box>
      <Show when={props.description}>
        <box paddingLeft={1}>
          <text fg={theme.text}>{props.description}</text>
        </box>
      </Show>
    </>
  )
}

// Body for the refactor_apply permission prompt. The tool passes a
// metadata payload like { tool: "refactor_apply", planId, mode,
// preflight, files } via ctx.ask({ permission: "edit", metadata }).
// Rather than route through a new permission key, we detect the
// refactor_apply tool via metadata inside the existing "edit" branch
// so the underlying permission policy rules (allow/deny/ask for
// "edit") apply unchanged. See PRD-debug-refactor-engine.md Tier 1c.
function RefactorApplyBody(props: { request: PermissionRequest }) {
  const uiText = useLanguage().t

  const { t } = useLanguage()
  const { theme } = useTheme()
  const meta = props.request.metadata ?? {}
  const planId = typeof meta.planId === "string" ? meta.planId : "(unknown)"
  const mode = meta.mode === "aggressive" ? "aggressive" : "safe"
  const preflight = meta.preflight === true
  const filesRaw = Array.isArray(meta.files) ? meta.files : []
  const files = filesRaw.filter((f): f is string => typeof f === "string")
  const riskColor = mode === "aggressive" ? theme.warning : theme.success
  return (
    <box flexDirection="column" gap={1} paddingLeft={1}>
      {/* Row 1: mode + preflight distinction — these are the two facts
          users MUST see before approving. Aggressive mode is colored
          warning so approval-fatigue users notice it. */}
      <box flexDirection="row" gap={2}>
        <text fg={theme.textMuted}>{t("common.mode")}</text>
        <text fg={riskColor}>{mode}</text>
        <text fg={theme.textMuted}>·</text>
        <text fg={theme.textMuted}>{t("common.stage")}</text>
        <text fg={preflight ? theme.textMuted : theme.text}>
          {preflight ? t("permission.preflight") : t("permission.apply")}
        </text>
      </box>
      {/* Row 2: plan id. Referenced by the /plans slash command and
          by refactor_apply's abortReason on failure. */}
      <box flexDirection="row" gap={2}>
        <text fg={theme.textMuted}>{t("common.plan")}</text>
        <text fg={theme.text}>{planId}</text>
      </box>
      {/* Row 3+: affected files. Uses the patterns we pass alongside
          metadata so users see exactly what will change. */}
      <Show when={files.length > 0}>
        <box flexDirection="column" gap={0}>
          <text fg={theme.textMuted}>
            {uiText("ui.files")}
            {files.length})
          </text>
          <box>
            <For each={files.slice(0, 10)}>{(f) => <text fg={theme.text}>{"  " + normalizePath(f)}</text>}</For>
            <Show when={files.length > 10}>
              <text fg={theme.textMuted}>{`  ... and ${files.length - 10} more`}</text>
            </Show>
          </box>
        </box>
      </Show>
      <Show when={preflight}>
        <box paddingTop={1}>
          <text fg={theme.textMuted}>
            {uiText("ui.preFlightRunsTypecheckLintAndTestsInAScratchWorktreeOnlyNoRealFilesChange")}
          </text>
        </box>
      </Show>
    </box>
  )
}

export function PermissionPrompt(props: {
  request: PermissionRequest
  surface?: "full" | "footer"
  onDecision?: (id: string, decision: "once" | "always" | "reject", permission: string) => void
}) {
  const uiText = useLanguage().t

  const { t } = useLanguage()
  const [expanded, setExpanded] = createSignal(false)
  const sdk = useSDK()
  const sync = useSync()
  const toast = useToast()
  const [store, setStore] = createStore({
    stage: "permission" as PermissionStage,
    alwaysRequestID: undefined as string | undefined,
    allowlistRequestID: undefined as string | undefined,
    // Latch so repeated clicks/Enter while a reply is in flight cannot send
    // duplicate replies for the same request. Pure transitions live in
    // permission-submit-latch.ts (ADR-047 / runtime-stability). See #241.
    latch: createPermissionSubmitLatch(props.request.id) as PermissionSubmitLatch,
  })

  // This component instance is reused when the next queued request becomes
  // permissions()[0] without the list ever emptying (replied + asked events
  // land in one batched flush). Re-arm the latch and stage per request or
  // the previous reply's submitting swallows every input for the new one.
  createEffect(
    () => props.request.id,
    (id) =>
      setStore(() => ({
        stage: "permission",
        alwaysRequestID: undefined,
        allowlistRequestID: undefined,
        // Always re-arm from a clean latch for the new request id so a
        // mid-flight previous reply cannot leave submitting=true.
        latch: createPermissionSubmitLatch(id),
      })),
    { defer: true },
  )

  // A reply the server accepts for an already-dead ask (the awaiting turn
  // was aborted while the prompt was on screen) publishes no
  // permission.replied event on old servers, so nothing would ever unmount
  // this prompt. Remove the request locally once the reply succeeds; the
  // event-driven removal is a no-op when it also arrives. See
  // .internal/bugs BUG-005.
  function removeRequestLocally(sessionID: string, id: string) {
    sync.set(($store) => {
      const draft = $store.permission
      const list = draft[sessionID]
      if (!list) return
      const index = list.findIndex((x) => x.id === id)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) delete draft[sessionID]
    })
  }

  const session = createMemo(() => sync.data.session.find((s) => s.id === props.request.sessionID))

  const requestingAgent = createMemo(() => {
    const tool = props.request.tool
    if (!tool) return undefined
    const messages = sync.data.message[props.request.sessionID] ?? []
    const message = messages.find((m) => m.id === tool.messageID)
    if (!message || message.role !== "assistant") return undefined
    return message.agent
  })

  const input = createMemo(() => {
    const tool = props.request.tool
    if (!tool) return approvalInput(props.request.metadata ?? {}, {})
    const parts = sync.data.part[tool.messageID] ?? []
    for (const part of parts) {
      if (part.type === "tool" && part.callID === tool.callID && part.state.status !== "pending") {
        return approvalInput(props.request.metadata ?? {}, part.state.input ?? {})
      }
    }
    return approvalInput(props.request.metadata ?? {}, {})
  })

  const { theme } = useTheme()

  const allowlistAvailable = createMemo(() => canSaveWebMcpApproval(props.request))
  createEffect(
    () => ({
      stage: store.stage,
      available: canSaveWebMcpApproval(props.request, store.allowlistRequestID),
    }),
    ({ stage, available }) => {
      if (stage === "webmcp-allowlist" && !available) {
        setStore((draft) => {
          Object.assign(draft, { stage: "permission", allowlistRequestID: undefined })
        })
      }
    },
  )

  const allowAlwaysAvailable = createMemo(() => canPersistPermission(props.request))
  createEffect(
    () => ({ stage: store.stage, available: allowAlwaysAvailable() }),
    ({ stage, available }) => {
      if (stage === "always" && !available) {
        setStore((draft) => {
          Object.assign(draft, { stage: "permission", alwaysRequestID: undefined })
        })
      }
    },
  )

  // ADR-138 idle "Allow once": the server stamps autoOnceAt on asks that will
  // auto-reply "once" after a deadline (opt-in, full-access + autonomous,
  // allowlisted permission). Render the remaining seconds on the once option;
  // the server timer is authoritative — at zero it replies and the replied
  // event unmounts this prompt, so the client never submits itself.
  const [secondsLeft, setSecondsLeft] = createSignal<number | undefined>(undefined)
  createEffect(
    () => [props.request.id, props.request.autoOnceAt],
    () => {
      const at = props.request.autoOnceAt
      if (!at) {
        setSecondsLeft(undefined)
        return
      }
      const update = () => setSecondsLeft(Math.max(0, Math.ceil((at - Date.now()) / 1000)))
      update()
      const interval = setInterval(update, 1_000)
      return () => clearInterval(interval)
    },
  )

  const baseOptions = createMemo(() => {
    const seconds = secondsLeft()
    const opts: Record<string, string> = {
      once: seconds === undefined ? t("permission.once") : t("permission.onceCountdown", { seconds: String(seconds) }),
    }
    if (allowlistAvailable()) opts.allowlist = "Add to WebMCP allowlist"
    opts.reject = t("common.reject")
    if (allowAlwaysAvailable()) opts.always = t("permission.always")
    return opts
  })

  function submitPermissionReply(
    run: () => Promise<unknown>,
    failureLabel: string,
    failureMessage: string,
    decision: "once" | "always" | "reject" = "once",
  ) {
    // Idempotent guard: ignore further submissions once a reply for this
    // request is already in flight. See #241.
    const next = tryBeginPermissionSubmit(store.latch, props.request.id)
    if (!next) return
    setStore(storePath("latch", next))
    // Capture the reply target now: by the time the reply resolves,
    // props.request may already be the next queued request.
    const { sessionID, id, permission } = props.request
    void Promise.resolve()
      .then(() => withTimeout(run(), PERMISSION_REPLY_TIMEOUT_MS, t("permission.timeout")))
      .then((result) => {
        // The reply resolves to { error } rather than rejecting on
        // HTTP/network failure (see replyError). Running the success path
        // below would splice the request out and unmount the prompt while the
        // server-side ask stays pending. Route real failures into `.catch`.
        const error = (result as { error?: unknown } | undefined)?.error
        if (error) throw replyError(error, failureMessage)
        props.onDecision?.(id, decision, permission)
        removeRequestLocally(sessionID, id)
      })
      .catch((error) => {
        // Reset the in-flight guard on failure (including the timeout above)
        // so a transient API/network error does not permanently wedge the
        // prompt. The prompt stays mounted on failure, so the user can
        // retry. See #255, #341.
        setStore(storePath("latch", endPermissionSubmitFor(store.latch, id)))
        log.warn(failureLabel, { error, requestID: id })
        toast.show({
          message: error instanceof Error ? error.message : failureMessage,
          variant: "error",
        })
      })
  }

  const permissionInfo = createMemo(() => {
    const permission = props.request.permission
    const data = input()
    if (props.surface === "footer")
      return {
        icon: "?",
        title: t("permission.tool", { tool: permission }),
        body: null,
      }

    if (permission === "edit") {
      // DRE refactor_apply hijacks the "edit" policy key so it
      // inherits the project's existing edit rules, but the
      // renderer branches on metadata.tool to show plan
      // context (mode, planId, preflight vs real) instead of
      // a single-file diff. See PRD-debug-refactor-engine-ui.md
      // §Tier 1c.
      if (props.request.metadata?.tool === "refactor_apply") {
        const planId = typeof props.request.metadata?.planId === "string" ? props.request.metadata.planId : "(unknown)"
        const mode = props.request.metadata?.mode === "aggressive" ? "aggressive" : "safe"
        const preflight = props.request.metadata?.preflight === true
        const title = preflight
          ? `Refactor pre-flight · ${mode} · ${planId}`
          : `Apply refactor plan · ${mode} · ${planId}`
        return {
          icon: "♺",
          title,
          body: <RefactorApplyBody request={props.request} />,
        }
      }
      const raw = props.request.metadata?.filepath
      const filepath = typeof raw === "string" ? raw : ""
      return {
        icon: "→",
        title: `Edit ${normalizePath(filepath)}`,
        body: <EditBody request={props.request} expanded={expanded()} />,
      }
    }

    if (permission === "read") {
      const raw = data.filePath
      const filePath = typeof raw === "string" ? raw : ""
      return {
        icon: "→",
        title: `Read ${normalizePath(filePath)}`,
        body: (
          <Show when={filePath}>
            <box paddingLeft={1}>
              <text fg={theme.textMuted}>{"Path: " + normalizePath(filePath)}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "glob" || permission === "grep") {
      const pattern = typeof data.pattern === "string" ? data.pattern : ""
      return {
        icon: "✱",
        title: `${permission === "glob" ? "Glob" : "Grep"} "${pattern}"`,
        body: (
          <box paddingLeft={1} flexDirection="column">
            <For each={permissionSearchView(data)}>{(line) => <text fg={theme.textMuted}>{line}</text>}</For>
          </box>
        ),
      }
    }

    if (permission === "list") {
      const raw = data.path
      const dir = typeof raw === "string" ? raw : ""
      return {
        icon: "→",
        title: `List ${normalizePath(dir)}`,
        body: (
          <Show when={dir}>
            <box paddingLeft={1}>
              <text fg={theme.textMuted}>{"Path: " + normalizePath(dir)}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "bash") {
      const title = typeof data.description === "string" && data.description ? data.description : t("permission.shell")
      const { command } = permissionCommandView(props.request.metadata ?? {}, data)
      return {
        icon: "#",
        title,
        body: (
          <Show when={command}>
            <box paddingLeft={1}>
              <Show when={typeof data.workdir === "string" && data.workdir}>
                <text fg={theme.textMuted}>{"in " + normalizePath(data.workdir as string)}</text>
              </Show>
              <text fg={theme.text}>{"$ " + command}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "task") {
      const type = typeof data.subagent_type === "string" ? data.subagent_type : t("common.unknown")
      const desc = typeof data.description === "string" ? data.description : ""
      return {
        icon: "#",
        title: `${Locale.titlecase(type)} Task`,
        body: (
          <Show when={desc}>
            <box paddingLeft={1}>
              <text fg={theme.text}>{"◉ " + desc}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "webfetch") {
      const url = typeof data.url === "string" ? data.url : ""
      return {
        icon: "%",
        title: `WebFetch ${url}`,
        body: (
          <Show when={url}>
            <box paddingLeft={1}>
              <text fg={theme.textMuted}>{"URL: " + url}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "webmcp") {
      return {
        icon: "↗",
        title:
          props.request.metadata?.readGrant === true
            ? "Allow WebMCP read"
            : props.request.metadata?.interactGrant === true
              ? "Allow WebMCP interaction"
              : props.request.metadata?.interactAction === true
                ? "WebMCP page action"
                : props.request.metadata?.originGrant === true
                  ? "Allow WebMCP origin"
                  : uiText("ui.experimentalWebmcpBridgeCall"),
        body: (
          <box paddingLeft={1} flexDirection="column">
            <For each={webMcpApprovalLines(props.request.metadata ?? {})}>
              {(line) => <text fg={theme.textMuted}>{line}</text>}
            </For>
          </box>
        ),
      }
    }

    if (permission === "websearch") {
      const query = typeof data.query === "string" ? data.query : ""
      return {
        icon: "◈",
        title: `Web Search "${query}"`,
        body: (
          <Show when={query}>
            <box paddingLeft={1}>
              <text fg={theme.textMuted}>{"Query: " + query}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "codesearch") {
      const query = typeof data.query === "string" ? data.query : ""
      return {
        icon: "◇",
        title: `Code Search "${query}"`,
        body: (
          <Show when={query}>
            <box paddingLeft={1}>
              <text fg={theme.textMuted}>{"Query: " + query}</text>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "external_directory") {
      const meta = props.request.metadata ?? {}
      const patterns = (props.request.patterns ?? []).filter((p): p is string => typeof p === "string")

      // Dynamic shell paths (globs, variables, brace expansion) carry the
      // whole command as the pattern — present it as a command to confirm,
      // not as a directory. See ADR-098.
      if (meta["reason"] === "dynamic shell path") {
        return {
          icon: "←",
          title: t("permission.dynamicTitle"),
          body: (
            <box paddingLeft={1} flexDirection="column" gap={1}>
              <text fg={theme.textMuted}>{t("permission.dynamicWarning")}</text>
              <For each={patterns}>{(p) => <text fg={theme.text}>{"- " + p}</text>}</For>
            </box>
          ),
        }
      }

      const parent = typeof meta["parentDir"] === "string" ? meta["parentDir"] : undefined
      const filepath = typeof meta["filepath"] === "string" ? meta["filepath"] : undefined
      const pattern = props.request.patterns?.[0]
      const derived =
        typeof pattern === "string" ? (pattern.includes("*") ? path.dirname(pattern) : pattern) : undefined

      const raw = parent ?? filepath ?? derived
      const dir = normalizePath(raw)

      return {
        icon: "←",
        title: t("permission.external", { path: dir }),
        body: (
          <Show when={patterns.length > 0}>
            <box paddingLeft={1} gap={1}>
              <text fg={theme.textMuted}>{t("permission.patterns")}</text>
              <box>
                <For each={patterns}>{(p) => <text fg={theme.text}>{"- " + p}</text>}</For>
              </box>
            </box>
          </Show>
        ),
      }
    }

    if (permission === "doom_loop") {
      return {
        icon: "⟳",
        title: t("permission.repeatTitle"),
        body: (
          <box paddingLeft={1}>
            <text fg={theme.textMuted}>{t("permission.repeatWarning")}</text>
          </box>
        ),
      }
    }

    if (permission === "hook") {
      // A PreToolUse lifecycle hook answered `ask`. The pattern is the tool id
      // and the hook's own reason travels in metadata; both are plain text
      // from repository-controlled hook output.
      const reason = typeof props.request.metadata?.reason === "string" ? props.request.metadata.reason : ""
      const tool = typeof props.request.metadata?.tool === "string" ? props.request.metadata.tool : ""
      return {
        icon: "⚙",
        title: t("permission.tool", { tool: tool || permission }),
        body: (
          <box paddingLeft={1} flexDirection="column">
            <text fg={theme.textMuted}>{"PreToolUse hook requested confirmation"}</text>
            <Show when={reason}>
              <text fg={theme.text}>{reason}</text>
            </Show>
          </box>
        ),
      }
    }

    return {
      icon: "⚙",
      title: t("permission.tool", { tool: permission }),
      body: (
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>{"Tool: " + permission}</text>
        </box>
      ),
    }
  })

  const rewriteView = createMemo(() => permissionRewriteView(props.request.metadata ?? {}))

  return (
    <Switch>
      <Match when={store.stage === "webmcp-allowlist"}>
        <PermissionChoicePrompt
          surface={props.surface}
          title="Add to WebMCP allowlist"
          body={
            <box paddingLeft={1} flexDirection="column">
              <For
                each={
                  props.request.webmcpAllowlist
                    ? webMcpAllowlistPreview(props.request.webmcpAllowlist).slice(
                        0,
                        props.surface === "footer" ? 4 : undefined,
                      )
                    : []
                }
              >
                {(line) => <text fg={theme.textMuted}>{line}</text>}
              </For>
            </box>
          }
          options={{ cancel: t("common.cancel"), confirm: "Add and allow" }}
          dangerOption="confirm"
          escapeKey="cancel"
          onSelect={(option) => {
            if (option === "cancel") {
              setStore((draft) => {
                Object.assign(draft, { stage: "permission", allowlistRequestID: undefined })
              })
              return
            }
            if (!canSaveWebMcpApproval(props.request, store.allowlistRequestID)) return
            const requestID = props.request.id
            submitPermissionReply(
              () => sdk.client.permission.saveWebMcpApproval({ requestID }),
              "WebMCP allowlist save failed",
              "Could not save the WebMCP approval",
            )
          }}
        />
      </Match>
      <Match when={store.stage === "always"}>
        <PermissionChoicePrompt
          surface={props.surface}
          title={t("permission.alwaysTitle")}
          body={
            <Switch>
              <Match when={props.request.always.length === 1 && props.request.always[0] === "*"}>
                <TextBody title={t("permission.future", { permission: props.request.permission })} />
              </Match>
              <Match when={true}>
                <box paddingLeft={1} gap={1}>
                  <text fg={theme.textMuted}>{t("permission.patternsWarning")}</text>
                  <box>
                    <For each={props.surface === "footer" ? props.request.always.slice(0, 4) : props.request.always}>
                      {(pattern) => (
                        <text fg={theme.text}>
                          {"- "}
                          {pattern}
                        </text>
                      )}
                    </For>
                    <Show when={props.surface === "footer" && props.request.always.length > 4}>
                      <text fg={theme.textMuted}>
                        {t("ui.inlineMoreLines", { count: String(props.request.always.length - 4) })}
                      </text>
                    </Show>
                  </box>
                </box>
              </Match>
            </Switch>
          }
          options={{ cancel: t("common.cancel"), confirm: t("common.confirm") }}
          dangerOption="confirm"
          escapeKey="cancel"
          onSelect={(option) => {
            const canConfirm =
              option === "confirm" && canConfirmPersistentPermission(props.request, store.alwaysRequestID)
            setStore((draft) => {
              Object.assign(draft, { stage: "permission", alwaysRequestID: undefined })
            })
            if (!canConfirm) return
            submitPermissionReply(
              () =>
                sdk.client.permission.reply({
                  reply: "always",
                  requestID: props.request.id,
                }),
              "permission prompt always-reply failed",
              t("permission.failAlways"),
              "always",
            )
          }}
        />
      </Match>
      <Match when={store.stage === "reject"}>
        <RejectPrompt
          surface={props.surface}
          onConfirm={(message) => {
            submitPermissionReply(
              () =>
                sdk.client.permission.reply({
                  reply: "reject",
                  requestID: props.request.id,
                  message: message || undefined,
                }),
              "permission prompt reject failed",
              t("permission.failReject"),
              "reject",
            )
          }}
          onCancel={() => {
            setStore(storePath("stage", "permission"))
          }}
        />
      </Match>
      <Match when={store.stage === "permission"}>
        <PermissionChoicePrompt
          surface={props.surface}
          title={t("permission.required")}
          header={
            <box flexDirection="column" gap={0}>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text fg={theme.warning}>{"▲"}</text>
                <text fg={theme.text}>{t("permission.required")}</text>
              </box>
              <box flexDirection="row" gap={1} paddingLeft={2} flexShrink={0}>
                <text fg={theme.textMuted} flexShrink={0}>
                  {permissionInfo().icon}
                </text>
                <text fg={theme.text}>{permissionInfo().title}</text>
              </box>
              <Show when={requestingAgent()}>
                <box paddingLeft={2} flexShrink={0}>
                  <text fg={theme.textMuted}>
                    {uiText("ui.requestedBy")} {requestingAgent()} {uiText("ui.agent")}
                  </text>
                </box>
              </Show>
            </box>
          }
          body={
            <box flexDirection="column" gap={1}>
              <Show when={props.surface === "footer"} fallback={permissionInfo().body}>
                <text fg={theme.textMuted} height={5} wrapMode="none">
                  {compactDetail({ ...input(), ...props.request.metadata }, props.request.patterns, (count) =>
                    t("ui.inlineMoreLines", { count: String(count) }),
                  )}
                </text>
              </Show>
              <Show when={rewriteView()}>
                {(rewrite) => (
                  <box paddingLeft={1} flexDirection="column">
                    <text fg={theme.textMuted}>
                      {props.surface === "footer"
                        ? uiText("ui.toolRewrittenByHook")
                        : "Rewritten by hook: " + rewrite().changedFields.join(", ")}
                    </text>
                    <Show
                      when={props.surface === "footer"}
                      fallback={<For each={rewrite().values}>{(line) => <text fg={theme.text}>{line}</text>}</For>}
                    >
                      <text height={3} wrapMode="none" fg={theme.text}>
                        {truncateDetail(rewrite().values.join("\n"), 2, (count) =>
                          t("ui.inlineMoreLines", { count: String(count) }),
                        )}
                      </text>
                    </Show>
                  </box>
                )}
              </Show>
            </box>
          }
          options={baseOptions()}
          dangerOption="allowlist"
          escapeKey="reject"
          fullscreen={props.surface !== "footer"}
          onFullscreenChange={setExpanded}
          onSelect={(option) => {
            if (option === "allowlist") {
              if (!allowlistAvailable()) return
              setStore((draft) => {
                Object.assign(draft, { stage: "webmcp-allowlist", allowlistRequestID: props.request.id })
              })
              return
            }
            if (option === "always") {
              if (!allowAlwaysAvailable()) return
              setStore((draft) => {
                Object.assign(draft, { stage: "always", alwaysRequestID: props.request.id })
              })
              return
            }
            if (option === "reject") {
              if (session()?.parentID) {
                setStore(storePath("stage", "reject"))
                return
              }
              submitPermissionReply(
                () =>
                  sdk.client.permission.reply({
                    reply: "reject",
                    requestID: props.request.id,
                  }),
                "permission prompt reject failed",
                t("permission.failReject"),
                "reject",
              )
              return
            }
            submitPermissionReply(
              () =>
                sdk.client.permission.reply({
                  reply: "once",
                  requestID: props.request.id,
                }),
              "permission prompt once-reply failed",
              t("permission.failOnce"),
            )
          }}
        />
      </Match>
    </Switch>
  )
}

function RejectPrompt(props: {
  surface?: "full" | "footer"
  onConfirm: (message: string) => void
  onCancel: () => void
}) {
  const { t } = useLanguage()
  let input: TextareaRenderable
  const { theme } = useTheme()
  const keybind = useKeybind()
  const textareaKeybindings = useTextareaKeybindings()
  const dimensions = useContentDimensions()
  const narrow = createMemo(() => dimensions().width < 80)
  const dialog = useDialog()

  useKeyboard((evt) => {
    if (dialog.stack.length > 0) return

    if (evt.name === "escape" || keybind.match("app_exit", evt)) {
      evt.preventDefault()
      props.onCancel()
      return
    }
    if (CONFIRM_KEYS.has(evt.name)) {
      evt.preventDefault()
      if (!input || input.isDestroyed) return
      props.onConfirm(input.plainText)
    }
  })

  return (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.error}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box flexDirection="row" gap={1} paddingLeft={1}>
          <text fg={theme.error}>{"▲"}</text>
          <text fg={theme.text}>{t("permission.rejectTitle")}</text>
        </box>
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>{t("permission.rejectHint")}</text>
        </box>
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.backgroundElement}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
        gap={1}
      >
        <textarea
          ref={(val: TextareaRenderable) => (input = val)}
          focused
          maxHeight={props.surface === "footer" ? 2 : undefined}
          textColor={theme.text}
          focusedTextColor={theme.text}
          cursorColor={theme.primary}
          keyBindings={textareaKeybindings()}
        />
        <box flexDirection="row" gap={2} flexShrink={0}>
          <text fg={theme.text}>
            enter <span style={{ fg: theme.textMuted }}>{t("common.confirm")}</span>
          </text>
          <text fg={theme.text}>
            esc <span style={{ fg: theme.textMuted }}>{t("common.cancel")}</span>
          </text>
        </box>
      </box>
    </box>
  )
}

export function PermissionChoicePrompt<const T extends Record<string, string>>(props: {
  surface?: "full" | "footer"
  title: string
  header?: JSX.Element
  body: JSX.Element
  options: T
  escapeKey?: keyof T
  dangerOption?: keyof T
  fullscreen?: boolean
  onFullscreenChange?: (expanded: boolean) => void
  onSelect: (option: keyof T) => void
}) {
  const { t } = useLanguage()
  const { theme } = useTheme()
  const keybind = useKeybind()
  const dimensions = useContentDimensions()
  // A JSX prop builds fresh elements on every read; the Show condition and the
  // body would each build one header, and the condition's copy is never mounted.
  const header = children(() => props.header)
  // Reactive so a reused Prompt (queued requests flushed together) tracks the
  // current request's option set instead of freezing to the first one's.
  const keys = createMemo(() => Object.keys(props.options) as (keyof T)[])
  const [store, setStore] = createStore({
    selected: keys()[0],
    expanded: false,
  })
  createEffect(
    () => store.expanded,
    (expanded) => props.onFullscreenChange?.(expanded),
  )
  // Clamp the selection back into range whenever the option set changes, so it
  // never points at an option the new request removed.
  createEffect(
    () => ({ keys: keys(), selected: store.selected }),
    ({ keys, selected }) => {
      if (!keys.includes(selected)) setStore(storePath("selected", keys[0]))
    },
  )
  const narrow = createMemo(() => permissionOptionsStack(dimensions().width, Object.values(props.options)))
  const dialog = useDialog()

  useKeyboard((evt) => {
    if (dialog.stack.length > 0) return

    if (keybind.match("permission_option_previous", evt)) {
      evt.preventDefault()
      evt.stopPropagation()
      const current = keys()
      const idx = current.indexOf(store.selected)
      const next = current[(idx - 1 + current.length) % current.length]
      setStore(storePath("selected", next))
    }

    if (keybind.match("permission_option_next", evt)) {
      evt.preventDefault()
      evt.stopPropagation()
      const current = keys()
      const idx = current.indexOf(store.selected)
      const next = current[(idx + 1) % current.length]
      setStore(storePath("selected", next))
    }

    if (CONFIRM_KEYS.has(evt.name)) {
      evt.preventDefault()
      evt.stopPropagation()
      props.onSelect(store.selected)
    }

    if (props.escapeKey && (evt.name === "escape" || keybind.match("app_exit", evt))) {
      evt.preventDefault()
      evt.stopPropagation()
      props.onSelect(props.escapeKey)
    }

    if (props.fullscreen && keybind.match("permission_fullscreen_toggle", evt)) {
      evt.preventDefault()
      evt.stopPropagation()
      setStore(storePath("expanded", (v) => !v))
    }
  })

  const hint = createMemo(() => (store.expanded ? t("common.minimize") : t("common.fullscreen")))

  const content = () => (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.warning}
      customBorderChars={SplitBorder.customBorderChars}
      {...(store.expanded
        ? { top: dimensions().height * -1 + 1, bottom: 1, left: 2, right: 2, position: "absolute" }
        : {
            top: 0,
            maxHeight: props.surface === "footer" ? undefined : 15,
            bottom: 0,
            left: 0,
            right: 0,
            position: "relative",
          })}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1} flexGrow={1}>
        <Show
          when={header()}
          fallback={
            <box flexDirection="row" gap={1} paddingLeft={1} flexShrink={0}>
              <text fg={theme.warning}>{"▲"}</text>
              <text fg={theme.text}>{props.title}</text>
            </box>
          }
        >
          <box paddingLeft={1} flexShrink={0}>
            {header()}
          </box>
        </Show>
        {props.body}
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        gap={1}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.backgroundElement}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
      >
        <box flexDirection={narrow() ? "column" : "row"} gap={1} flexShrink={0}>
          <For each={keys()}>
            {(option) => (
              <box
                id={`permission-option-${String(option)}`}
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={
                  option === props.dangerOption
                    ? theme.error
                    : option === store.selected
                      ? theme.warning
                      : theme.backgroundMenu
                }
                onMouseOver={() => setStore(storePath("selected", option))}
                onMouseUp={() => {
                  setStore(storePath("selected", option))
                  props.onSelect(option)
                }}
              >
                <text
                  fg={
                    option === props.dangerOption
                      ? selectedForeground(theme, theme.error)
                      : option === store.selected
                        ? selectedForeground(theme, theme.warning)
                        : theme.textMuted
                  }
                >
                  {props.dangerOption !== undefined ? (option === store.selected ? "› " : "  ") : ""}
                  {props.options[option]}
                </text>
              </box>
            )}
          </For>
        </box>
        <box flexDirection="row" gap={2} flexShrink={0}>
          <Show when={props.fullscreen}>
            <text fg={theme.text}>
              {keybind.print("permission_fullscreen_toggle")} <span style={{ fg: theme.textMuted }}>{hint()}</span>
            </text>
          </Show>
          <text fg={theme.text}>
            {"⇆"} <span style={{ fg: theme.textMuted }}>{t("common.select")}</span>
          </text>
          <text fg={theme.text}>
            enter <span style={{ fg: theme.textMuted }}>{t("common.confirm")}</span>
          </text>
        </box>
      </box>
    </box>
  )

  return (
    <Show when={!store.expanded} fallback={<Portal>{content()}</Portal>}>
      {content()}
    </Show>
  )
}
