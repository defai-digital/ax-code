import type { Renderable } from "ax-tui"
import { useFocusManager } from "ax-tui/solid"
import { createEffect, type Accessor } from "solid-js"
import { useDialog } from "./dialog"

/** Opt in only dialogs whose controls use native focus, not custom Tab state. */
export function useDialogFocus(root: Accessor<Renderable | undefined>) {
  const dialog = useDialog()
  const owner = dialog.stack.at(-1)
  const focus = useFocusManager()
  createEffect(
    () => ({
      target: root(),
      active: dialog.stack.at(-1) === owner,
      contextMenu: dialog.contextMenu.current,
    }),
    ({ target, active, contextMenu }) => {
      if (!target || !owner || !active || contextMenu) return
      return focus.registerScope(target, { modal: true })
    },
  )
}
