import { useLanguage } from "@tui/context/language"
import { TextAttributes } from "ax-tui"
import { useTheme } from "../context/theme"
import { useDialog, type DialogContext } from "./dialog"
import { createStore } from "solid-js/store"
import { For, onCleanup } from "solid-js"
import { useKeyboard } from "ax-tui/solid"
import { scheduleMicrotaskTask } from "@tui/util/microtask"
import { useToast } from "./toast"
import { Log } from "@/util/log"

const log = Log.create({ service: "tui.dialog-confirm" })

export type DialogConfirmProps = {
  title: string
  message: string
  onConfirm?: () => void
  onCancel?: () => void
  label?: string
}

export type DialogConfirmResult = boolean | undefined

export function DialogConfirm(props: DialogConfirmProps) {
  const { t } = useLanguage()
  const dialog = useDialog()
  const isCurrent = dialog.captureCurrent()
  const toast = useToast()
  const { theme } = useTheme()
  const [store, setStore] = createStore({
    active: "confirm" as "confirm" | "cancel",
  })
  let submitted = false
  // Solid can mount a follow-up confirmation inside the first Enter handler.
  // Consume repeated input from that turn before the new choice is actionable.
  let ready = false
  onCleanup(
    scheduleMicrotaskTask(
      () => {
        ready = true
      },
      { name: "dialog-confirm-ready" },
    ),
  )

  function runDialogConfirmAction(action: () => unknown, failureMessage: string) {
    const fail = (error: unknown) => {
      log.warn("dialog confirm action failed", { error, title: props.title })
      toast.show({
        message: error instanceof Error ? error.message : failureMessage,
        variant: "error",
      })
    }
    // Invoke the handler synchronously: the callers run dialog.clear() right
    // after this, and clear() synchronously fires the item's onClose, so a
    // deferred onConfirm/onCancel would lose the DialogConfirm.show race and
    // the promise would always resolve undefined. Async follow-ups returned by
    // the handler still surface failures via toast.
    try {
      void Promise.resolve(action()).catch(fail)
    } catch (error) {
      fail(error)
    }
  }

  function submit(choice: "confirm" | "cancel"): void {
    if (!isCurrent() || submitted) return
    submitted = true
    if (choice === "confirm") {
      runDialogConfirmAction(() => props.onConfirm?.(), t("error.confirm", { title: props.title }))
    } else {
      runDialogConfirmAction(() => props.onCancel?.(), t("error.cancel", { title: props.title }))
    }
    if (isCurrent()) dialog.clear()
  }

  useKeyboard((evt) => {
    if (evt.defaultPrevented || !isCurrent()) return
    if (evt.name === "return") {
      // Consume Enter before clearing the modal can refocus the prompt.
      evt.preventDefault()
      evt.stopPropagation()
      if (ready && evt.eventType !== "repeat" && !evt.repeated) submit(store.active)
    }

    if (evt.name === "left" || evt.name === "right") {
      setStore("active", store.active === "confirm" ? "cancel" : "confirm")
    }
  })
  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          {props.title}
        </text>
        <text fg={theme.textMuted} onMouseUp={() => isCurrent() && dialog.clear()}>
          esc
        </text>
      </box>
      <box paddingBottom={1}>
        <text fg={theme.textMuted}>{props.message}</text>
      </box>
      <box flexDirection="row" justifyContent="flex-end" paddingBottom={1}>
        <For each={["cancel", "confirm"] as const}>
          {(key) => (
            <box
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={key === store.active ? theme.primary : theme.backgroundElement}
              onMouseOver={() => setStore("active", key)}
              onMouseDown={() => setStore("active", key)}
              onMouseUp={() => submit(key)}
            >
              <text fg={key === store.active ? theme.selectedListItemText : theme.textMuted}>
                {key === "cancel" ? (props.label ?? t("common.cancel")) : t("common.confirm")}
              </text>
            </box>
          )}
        </For>
      </box>
    </box>
  )
}

DialogConfirm.show = (dialog: DialogContext, title: string, message: string, label?: string) => {
  return new Promise<DialogConfirmResult>((resolve) => {
    dialog.replace(
      () => (
        <DialogConfirm
          title={title}
          message={message}
          onConfirm={() => resolve(true)}
          onCancel={() => resolve(false)}
          label={label}
        />
      ),
      () => resolve(undefined),
      "confirm",
    )
  })
}
