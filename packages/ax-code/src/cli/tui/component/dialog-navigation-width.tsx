import { useLanguage } from "@tui/context/language"
import { flush, onSettled } from "solid-js"
import { useKV } from "@tui/context/kv"
import { useDialog } from "@tui/ui/dialog"
import { DialogSelect } from "@tui/ui/dialog-select"
import {
  CHROME_WIDTHS,
  NAVIGATION_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_DEFAULT,
  chromeWidth,
  type ChromeWidth,
} from "../chrome-width"

function DialogChromeWidth(props: { title: string; kvKey: string; fallback: ChromeWidth }) {
  const uiText = useLanguage().t

  const kv = useKV()
  const dialog = useDialog()
  onSettled(() => dialog.setSize("medium"))
  return (
    <DialogSelect
      title={props.title}
      placeholder={uiText("ui.widthShrinksAutomaticallyToPreserveTheMainContent")}
      current={chromeWidth(kv.get(props.kvKey), props.fallback)}
      options={CHROME_WIDTHS.map((value) => ({ title: `${value} columns`, value }))}
      onSelect={(option) => {
        kv.set(props.kvKey, chromeWidth(option.value, props.fallback))
        dialog.clear()
        flush()
      }}
    />
  )
}

export function DialogNavigationWidth() {
  const uiText = useLanguage().t

  return DialogChromeWidth({
    title: uiText("ui.navigationWidth"),
    kvKey: "navigation_width",
    fallback: NAVIGATION_WIDTH_DEFAULT,
  })
}

export function DialogSidebarWidth() {
  const uiText = useLanguage().t

  return DialogChromeWidth({
    title: uiText("ui.sidebarWidth"),
    kvKey: "sidebar_width",
    fallback: SIDEBAR_WIDTH_DEFAULT,
  })
}
