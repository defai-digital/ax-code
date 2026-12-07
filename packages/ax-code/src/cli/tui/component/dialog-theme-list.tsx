import { useLanguage } from "@tui/context/language"
import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { useTheme } from "../context/theme"
import { useDialog } from "../ui/dialog"
import { createMemo, onCleanup, onSettled } from "solid-js"

export function DialogThemeList() {
  const { t } = useLanguage()
  const theme = useTheme()
  const options = createMemo(() =>
    Object.keys(theme.all())
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .map((value) => ({
        title: value === "digital-code" ? "Digital Code" : value,
        value: value,
      })),
  )
  const dialog = useDialog()
  let confirmed = false
  let ref: DialogSelectRef<string>
  const initial = theme.selected

  onSettled(() => {
    void theme.ensureCustomThemesLoaded()
  })

  onCleanup(() => {
    if (!confirmed) theme.set(initial)
  })

  return (
    <DialogSelect
      title={t("common.theme")}
      options={options()}
      current={initial}
      onMove={(opt) => {
        theme.set(opt.value)
      }}
      onSelect={(opt) => {
        theme.set(opt.value)
        confirmed = true
        dialog.clear()
      }}
      ref={(r) => {
        ref = r
      }}
      onFilter={(query) => {
        if (query.length === 0) {
          theme.set(initial)
          return
        }

        const first = ref.filtered[0]
        if (first) theme.set(first.value)
      }}
    />
  )
}
