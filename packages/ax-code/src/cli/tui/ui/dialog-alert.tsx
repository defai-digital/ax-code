import { useLanguage } from "@tui/context/language"
import { TextAttributes } from "ax-tui"
import { useTheme } from "../context/theme"
import { useDialog, type DialogContext } from "./dialog"
import { useKeyboard } from "ax-tui/solid"

export type DialogAlertProps = {
  title: string
  message: string
  onConfirm?: () => void
}

export function DialogAlert(props: DialogAlertProps) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const isCurrent = dialog.captureCurrent()
  const { theme } = useTheme()

  function confirm() {
    if (!isCurrent()) return
    props.onConfirm?.()
    if (isCurrent()) dialog.clear()
  }

  useKeyboard((evt) => {
    if (evt.defaultPrevented || evt.name !== "return" || !isCurrent()) return
    evt.preventDefault()
    evt.stopPropagation()
    confirm()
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
        <box paddingLeft={3} paddingRight={3} backgroundColor={theme.primary} onMouseUp={confirm}>
          <text fg={theme.selectedListItemText}>{uiText("ui.ok")}</text>
        </box>
      </box>
    </box>
  )
}

DialogAlert.show = (dialog: DialogContext, title: string, message: string) => {
  return new Promise<void>((resolve) => {
    dialog.replace(
      () => <DialogAlert title={title} message={message} onConfirm={() => resolve()} />,
      () => resolve(),
      "alert",
    )
  })
}
