import { truncateDetail } from "../../inline/prompt-detail"
import { useLanguage } from "@tui/context/language"
import { storePath } from "@solidjs/signals"
import { createStore } from "solid-js"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { useKeyboard } from "ax-tui/solid"
import type { TextareaRenderable } from "ax-tui"
import { useKeybind } from "../../context/keybind"
import { selectedForeground, tint, useTheme } from "../../context/theme"
import type { QuestionAnswer, QuestionRequest } from "@ax-code/sdk/v2"
import { useSDK } from "../../context/sdk"
import { useSync } from "../../context/sync"
import { withTimeout } from "@/util/timeout"
import { SplitBorder } from "../../component/border"
import { useTextareaKeybindings } from "../../component/textarea-keybindings"
import { useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { Log } from "@/util/log"
import { replyError } from "../../util/error-message"
import { focusRenderable, isRenderableAlive } from "@tui/util/renderable-safety"

const log = Log.create({ service: "tui.question" })

// Bound so a dropped/stalled reply cannot latch `submitting` forever. Mirrors
// permission.tsx (see #341).
const QUESTION_REPLY_TIMEOUT_MS = 20_000

export function QuestionPrompt(props: {
  request: QuestionRequest
  surface?: "full" | "footer"
  onDecision?: (id: string, rejected: boolean) => void
}) {
  const uiText = useLanguage().t

  const sdk = useSDK()
  const sync = useSync()
  const { theme } = useTheme()
  const keybind = useKeybind()
  const bindings = useTextareaKeybindings()
  const toast = useToast()

  const questions = createMemo(() => props.request.questions)
  const single = createMemo(() => questions().length === 1 && questions()[0]?.multiple !== true)
  const tabs = createMemo(() => (single() ? 1 : questions().length + 1)) // questions + confirm tab (no confirm for single select)
  const [tabHover, setTabHover] = createSignal<number | "confirm" | null>(null)
  const [store, setStore] = createStore({
    tab: 0,
    answers: [] as QuestionAnswer[],
    custom: [] as string[],
    selected: 0,
    editing: false,
    // Latch so repeated submits/clicks while a reply is in flight cannot send
    // duplicate replies for the same request. See #241.
    submitting: false,
  })

  // This component instance is reused when the next queued request becomes
  // questions()[0] without the list ever emptying (replied + asked events land
  // in one batched flush). Re-arm the latch and reset the transient answer
  // state per request, or the previous reply's `submitting` swallows every
  // input for the new one (and stale answers show). Mirrors permission.tsx.
  createEffect(
    () => props.request.id,
    () => setStore(() => ({ tab: 0, answers: [], custom: [], selected: 0, editing: false, submitting: false })),
    { defer: true },
  )

  // A reply the server accepts for an already-dead ask (the awaiting turn was
  // aborted while the prompt was on screen) publishes no question.replied
  // event, so nothing would ever unmount this prompt. Remove the request
  // locally once the reply succeeds; the event-driven removal is a no-op when
  // it also arrives. Mirrors permission.tsx / BUG-005.
  function removeRequestLocally(sessionID: string, id: string) {
    sync.set(($store) => {
      const draft = $store.question
      const list = draft[sessionID]
      if (!list) return
      const index = list.findIndex((x) => x.id === id)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) delete draft[sessionID]
    })
  }

  let textarea: TextareaRenderable | undefined

  const question = createMemo(() => questions()[store.tab])
  const confirm = createMemo(() => !single() && store.tab === questions().length)
  const options = createMemo(() => question()?.options ?? [])
  const custom = createMemo(() => question()?.custom !== false)
  const other = createMemo(() => custom() && store.selected === options().length)
  const input = createMemo(() => store.custom[store.tab] ?? "")
  const multi = createMemo(() => question()?.multiple === true)
  const customPicked = createMemo(() => {
    const value = input()
    if (!value) return false
    return store.answers[store.tab]?.includes(value) ?? false
  })

  function submitQuestionRequest(
    run: () => Promise<unknown>,
    failureLabel: string,
    failureMessage: string,
    rejected = false,
  ) {
    // Idempotent guard: ignore further submissions once a reply for this
    // request is already in flight. See #241.
    if (store.submitting) return
    setStore(storePath("submitting", true))
    // Capture the reply target now: by the time the reply resolves,
    // props.request may already be the next queued request.
    const { sessionID, id } = props.request
    void Promise.resolve()
      .then(() =>
        withTimeout(run(), QUESTION_REPLY_TIMEOUT_MS, "Question reply timed out — the server did not respond"),
      )
      .then((result) => {
        // The reply resolves to { error } rather than rejecting on
        // HTTP/network failure (see replyError). Running the success path
        // below would splice the request out and unmount the prompt while the
        // server-side ask stays pending. Route real failures into `.catch`.
        const error = (result as { error?: unknown } | undefined)?.error
        if (error) throw replyError(error, failureMessage)
        props.onDecision?.(id, rejected)
        removeRequestLocally(sessionID, id)
      })
      .catch((error) => {
        // Reset the in-flight guard on failure (including the timeout above) so
        // a transient API/network error does not permanently wedge the prompt.
        // The prompt stays mounted on failure, so the user can retry. See
        // #255, #341. A late failure for a request that was already replaced
        // by the next queued one must not clear that request's guard.
        if (props.request.id === id) setStore(storePath("submitting", false))
        log.warn(failureLabel, { error, requestID: id })
        toast.show({
          message: error instanceof Error ? error.message : failureMessage,
          variant: "error",
        })
      })
  }

  function submit() {
    const answers = questions().map((_, i) => store.answers[i] ?? [])
    submitQuestionRequest(
      () =>
        sdk.client.question.reply({
          requestID: props.request.id,
          answers,
        }),
      "question prompt reply failed",
      "Failed to submit question response",
    )
  }

  function reject() {
    submitQuestionRequest(
      () =>
        sdk.client.question.reject({
          requestID: props.request.id,
        }),
      "question prompt reject failed",
      "Failed to reject question",
      true,
    )
  }

  function pick(answer: string, custom: boolean = false) {
    const answers = [...store.answers]
    answers[store.tab] = [answer]
    setStore(storePath("answers", answers))
    if (custom) {
      const inputs = [...store.custom]
      inputs[store.tab] = answer
      setStore(storePath("custom", inputs))
    }
    if (single()) {
      submitQuestionRequest(
        () =>
          sdk.client.question.reply({
            requestID: props.request.id,
            answers: [[answer]],
          }),
        "question prompt reply failed",
        "Failed to submit question response",
      )
      return
    }
    setStore(storePath("tab", store.tab + 1))
    setStore(storePath("selected", 0))
  }

  function toggle(answer: string) {
    const existing = store.answers[store.tab] ?? []
    const next = [...existing]
    const index = next.indexOf(answer)
    if (index === -1) next.push(answer)
    if (index !== -1) next.splice(index, 1)
    const answers = [...store.answers]
    answers[store.tab] = next
    setStore(storePath("answers", answers))
  }

  function moveTo(index: number) {
    setStore(storePath("selected", index))
  }

  function selectTab(index: number) {
    setStore(storePath("tab", index))
    setStore(storePath("selected", 0))
  }

  function selectOption() {
    if (other()) {
      if (!multi()) {
        setStore(storePath("editing", true))
        return
      }
      const value = input()
      if (value && customPicked()) {
        toggle(value)
        return
      }
      setStore(storePath("editing", true))
      return
    }
    const opt = options()[store.selected]
    if (!opt) return
    if (multi()) {
      toggle(opt.label)
      return
    }
    pick(opt.label)
  }

  const dialog = useDialog()

  useKeyboard((evt) => {
    // Skip processing if a dialog (e.g., command palette) is open
    if (dialog.stack.length > 0) return
    const consume = () => {
      evt.preventDefault()
      evt.stopPropagation()
    }

    // When editing custom answer textarea
    if (store.editing && !confirm()) {
      if (evt.name === "escape") {
        consume()
        setStore(storePath("editing", false))
        return
      }
      if (keybind.match("input_clear", evt)) {
        consume()
        const text = textarea?.plainText ?? ""
        if (!text) {
          setStore(storePath("editing", false))
          return
        }
        textarea?.setText("")
        return
      }
      if (evt.name === "return") {
        consume()
        const text = textarea?.plainText?.trim() ?? ""
        const prev = store.custom[store.tab]

        if (!text) {
          if (prev) {
            const inputs = [...store.custom]
            inputs[store.tab] = ""
            setStore(storePath("custom", inputs))

            const answers = [...store.answers]
            answers[store.tab] = (answers[store.tab] ?? []).filter((x) => x !== prev)
            setStore(storePath("answers", answers))
          }
          setStore(storePath("editing", false))
          return
        }

        if (multi()) {
          const inputs = [...store.custom]
          inputs[store.tab] = text
          setStore(storePath("custom", inputs))

          const existing = store.answers[store.tab] ?? []
          const next = [...existing]
          if (prev) {
            const index = next.indexOf(prev)
            if (index !== -1) next.splice(index, 1)
          }
          if (!next.includes(text)) next.push(text)
          const answers = [...store.answers]
          answers[store.tab] = next
          setStore(storePath("answers", answers))
          setStore(storePath("editing", false))
          return
        }

        pick(text, true)
        setStore(storePath("editing", false))
        return
      }
      // Let textarea handle all other keys
      return
    }

    if (evt.name === "left" || evt.name === "h") {
      consume()
      selectTab((store.tab - 1 + tabs()) % tabs())
    }

    if (evt.name === "right" || evt.name === "l") {
      consume()
      selectTab((store.tab + 1) % tabs())
    }

    if (evt.name === "tab") {
      consume()
      const direction = evt.shift ? -1 : 1
      selectTab((store.tab + direction + tabs()) % tabs())
    }

    if (confirm()) {
      if (evt.name === "return") {
        consume()
        submit()
      }
      if (evt.name === "escape" || keybind.match("app_exit", evt)) {
        consume()
        reject()
      }
    } else {
      const opts = options()
      const total = opts.length + (custom() ? 1 : 0)
      const max = Math.min(total, 9)
      const digit = Number(evt.name)

      if (total === 0) {
        if (evt.name === "escape" || keybind.match("app_exit", evt)) {
          consume()
          reject()
          return
        }
        if (evt.name === "return" || evt.name === "up" || evt.name === "down" || evt.name === "j" || evt.name === "k") {
          consume()
        }
        return
      }

      if (!Number.isNaN(digit) && digit >= 1 && digit <= max) {
        consume()
        const index = digit - 1
        moveTo(index)
        selectOption()
        return
      }

      if (evt.name === "up" || evt.name === "k") {
        consume()
        moveTo((store.selected - 1 + total) % total)
      }

      if (evt.name === "down" || evt.name === "j") {
        consume()
        moveTo((store.selected + 1) % total)
      }

      if (evt.name === "return") {
        consume()
        selectOption()
      }

      if (evt.name === "escape" || keybind.match("app_exit", evt)) {
        consume()
        reject()
      }
    }
  })

  const detail = (value: string) =>
    props.surface === "footer"
      ? truncateDetail(value, 3, (count) => uiText("ui.inlineMoreLines", { count: String(count) }))
      : value
  const optionStart = createMemo(() => (props.surface === "footer" ? Math.max(0, store.selected - 2) : 0))
  const visibleOptions = createMemo(() =>
    props.surface === "footer" ? options().slice(optionStart(), optionStart() + 4) : options(),
  )
  return (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.accent}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <Show when={!single()}>
          <box flexDirection="row" gap={1} paddingLeft={1}>
            <For each={questions()}>
              {(q, index) => {
                const isActive = () => index() === store.tab
                const isAnswered = () => {
                  return (store.answers[index()]?.length ?? 0) > 0
                }
                return (
                  <box
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={
                      isActive()
                        ? theme.accent
                        : tabHover() === index()
                          ? theme.backgroundElement
                          : theme.backgroundPanel
                    }
                    onMouseOver={() => setTabHover(index())}
                    onMouseOut={() => setTabHover(null)}
                    onMouseUp={() => selectTab(index())}
                  >
                    <text
                      fg={
                        isActive()
                          ? selectedForeground(theme, theme.accent)
                          : isAnswered()
                            ? theme.text
                            : theme.textMuted
                      }
                    >
                      {isAnswered() ? "✓ " : ""}
                      {q.header}
                    </text>
                  </box>
                )
              }}
            </For>
            <box
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={
                confirm() ? theme.accent : tabHover() === "confirm" ? theme.backgroundElement : theme.backgroundPanel
              }
              onMouseOver={() => setTabHover("confirm")}
              onMouseOut={() => setTabHover(null)}
              onMouseUp={() => selectTab(questions().length)}
            >
              <text fg={confirm() ? selectedForeground(theme, theme.accent) : theme.textMuted}>
                {uiText("common.confirm")}
              </text>
            </box>
          </box>
        </Show>

        <Show when={!confirm()}>
          <box paddingLeft={1} gap={1}>
            <box>
              <text fg={theme.text} wrapMode={props.surface === "footer" ? "none" : "word"}>
                {detail(question()?.question ?? "")}
                {multi() ? " (select all that apply)" : ""}
              </text>
            </box>
            <box>
              <For each={visibleOptions()}>
                {(opt, i) => {
                  const index = () => i() + optionStart()
                  const active = () => index() === store.selected
                  const picked = () => store.answers[store.tab]?.includes(opt.label) ?? false
                  return (
                    <box
                      onMouseOver={() => moveTo(index())}
                      onMouseDown={() => moveTo(index())}
                      onMouseUp={() => selectOption()}
                    >
                      <box flexDirection="row">
                        <box backgroundColor={active() ? theme.backgroundElement : undefined} paddingRight={1}>
                          <text fg={active() ? tint(theme.textMuted, theme.secondary, 0.6) : theme.textMuted}>
                            {`${index() + 1}.`}
                          </text>
                        </box>
                        <box backgroundColor={active() ? theme.backgroundElement : undefined}>
                          <text fg={active() ? theme.secondary : picked() ? theme.success : theme.text}>
                            {multi() ? `[${picked() ? "✓" : " "}] ${opt.label}` : opt.label}
                          </text>
                        </box>
                        <Show when={!multi()}>
                          <text fg={theme.success}>{picked() ? "✓" : ""}</text>
                        </Show>
                      </box>

                      <box paddingLeft={3}>
                        <text fg={theme.textMuted} wrapMode={props.surface === "footer" ? "none" : "word"}>
                          {props.surface === "footer"
                            ? truncateDetail(opt.description, 1, (count) =>
                                uiText("ui.inlineMoreLines", { count: String(count) }),
                              )
                            : opt.description}
                        </text>
                      </box>
                    </box>
                  )
                }}
              </For>
              <Show when={props.surface === "footer" && options().length > visibleOptions().length}>
                <text fg={theme.textMuted}>
                  {uiText("ui.inlineMoreLines", { count: String(options().length - visibleOptions().length) })}
                </text>
              </Show>
              <Show when={custom()}>
                <box
                  onMouseOver={() => moveTo(options().length)}
                  onMouseDown={() => moveTo(options().length)}
                  onMouseUp={() => selectOption()}
                >
                  <box flexDirection="row">
                    <box backgroundColor={other() ? theme.backgroundElement : undefined} paddingRight={1}>
                      <text fg={other() ? tint(theme.textMuted, theme.secondary, 0.6) : theme.textMuted}>
                        {`${options().length + 1}.`}
                      </text>
                    </box>
                    <box backgroundColor={other() ? theme.backgroundElement : undefined}>
                      <text fg={other() ? theme.secondary : customPicked() ? theme.success : theme.text}>
                        {multi()
                          ? `[${customPicked() ? "✓" : " "}] Type your own answer`
                          : uiText("ui.typeYourOwnAnswer")}
                      </text>
                    </box>

                    <Show when={!multi()}>
                      <text fg={theme.success}>{customPicked() ? "✓" : ""}</text>
                    </Show>
                  </box>
                  <Show when={store.editing}>
                    <box paddingLeft={3}>
                      <textarea
                        ref={(val: TextareaRenderable) => {
                          textarea = val
                          queueMicrotask(() => {
                            if (!isRenderableAlive(val)) return
                            focusRenderable(val, { name: "question-textarea-focus" })
                            val.gotoLineEnd()
                          })
                        }}
                        initialValue={input()}
                        placeholder={uiText("ui.typeYourOwnAnswer")}
                        minHeight={1}
                        maxHeight={props.surface === "footer" ? 2 : 6}
                        textColor={theme.text}
                        focusedTextColor={theme.text}
                        cursorColor={theme.primary}
                        keyBindings={bindings()}
                      />
                    </box>
                  </Show>
                  <Show when={!store.editing && input()}>
                    <box paddingLeft={3}>
                      <text fg={theme.textMuted}>{input()}</text>
                    </box>
                  </Show>
                </box>
              </Show>
            </box>
          </box>
        </Show>

        <Show when={confirm() && !single()}>
          <box paddingLeft={1}>
            <text fg={theme.text}>{uiText("ui.review")}</text>
          </box>
          <For each={questions()}>
            {(q, index) => {
              const value = () => store.answers[index()]?.join(", ") ?? ""
              const answered = () => Boolean(value())
              return (
                <box paddingLeft={1}>
                  <text>
                    <span style={{ fg: theme.textMuted }}>{q.header}:</span>{" "}
                    <span style={{ fg: answered() ? theme.text : theme.error }}>
                      {answered() ? value() : "(not answered)"}
                    </span>
                  </text>
                </box>
              )
            }}
          </For>
        </Show>
      </box>
      <box
        flexDirection="row"
        flexShrink={0}
        gap={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        justifyContent="space-between"
      >
        <box flexDirection="row" gap={2}>
          <Show when={!single()}>
            <text fg={theme.text}>
              {"⇆"} <span style={{ fg: theme.textMuted }}>tab</span>
            </text>
          </Show>
          <Show when={!confirm()}>
            <text fg={theme.text}>
              {"Up/Down"} <span style={{ fg: theme.textMuted }}>{uiText("common.select")}</span>
            </text>
          </Show>
          <text fg={theme.text}>
            enter{" "}
            <span style={{ fg: theme.textMuted }}>
              {confirm()
                ? uiText("ui.submit")
                : multi()
                  ? uiText("ui.toggle")
                  : single()
                    ? uiText("ui.submit")
                    : "confirm"}
            </span>
          </text>

          <text fg={theme.text}>
            esc <span style={{ fg: theme.textMuted }}>{uiText("ui.dismiss")}</span>
          </text>
        </box>
      </box>
    </box>
  )
}
