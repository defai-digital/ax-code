import { footerDialogPolicy } from "../inline/footer-dialogs"
import { useKeyboard, useRenderer, useTerminalDimensions } from "ax-tui/solid"
import { storePath } from "@solidjs/signals"
import type { JSX } from "ax-tui/solid"
import { createContext, onCleanup, Show, useContext, type ParentProps } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { MouseButton, Renderable, RGBA, type MouseEvent } from "ax-tui"
import { createStore } from "solid-js"
import { useToast } from "./toast"
import { RoundedBorder } from "./primitives/card"
import { scheduleMicrotaskTask } from "@tui/util/microtask"
import { Flag } from "@/flag/flag"
import { Selection } from "@tui/util/selection"
import { blurRenderable, focusRenderable, isRenderableAlive, renderableChildren } from "@tui/util/renderable-safety"
import {
  DIALOG_OVERLAY_TOP_MARGIN,
  dialogOverlayBottomMargin,
  dialogOverlayMaxHeight,
  dialogOverlayWidth,
} from "./dialog-overlay"
import {
  ContextMenuOverlay,
  ContextMenuProvider,
  contextMenuMouseDown,
  createContextMenu,
  useContextMenu,
} from "./context-menu"

function Dialog(
  props: ParentProps<{
    size?: "medium" | "large"
    onClose: () => void
  }>,
) {
  const dimensions = useTerminalDimensions()
  const { theme } = useTheme()
  const renderer = useRenderer()
  const contextMenu = useContextMenu()

  // Only arm dismissal when a press actually begins on the backdrop and no
  // selection is in progress. A drag that starts inside the dialog never
  // delivers a mousedown to the backdrop, so AX Code TUI routing the terminating
  // mouseup here (to whatever is under the cursor at release) won't dismiss it.
  let armed = false

  return (
    <box
      onMouseDown={() => {
        armed = !renderer.getSelection()
      }}
      onMouseUp={() => {
        if (!armed) return
        armed = false
        // Re-check at release time like the keyboard-escape guard (line 83):
        // don't dismiss if the press turned into a text selection.
        if (renderer.getSelection()?.getSelectedText()) return
        props.onClose?.()
      }}
      width={dimensions().width}
      height={dimensions().height}
      alignItems="center"
      justifyContent="center"
      position="absolute"
      paddingTop={DIALOG_OVERLAY_TOP_MARGIN}
      paddingBottom={dialogOverlayBottomMargin(dimensions().height)}
      left={0}
      top={0}
      backgroundColor={RGBA.fromInts(0, 0, 0, 150)}
    >
      <box
        onMouseDown={(e: MouseEvent) => {
          armed = false
          // Right-clicks inside the panel never reach the overlay bubble
          // point, so the context menu is triggered from here directly.
          if (e.button === MouseButton.RIGHT) contextMenuMouseDown(e, contextMenu, renderer)
          e.stopPropagation()
        }}
        onMouseUp={(e: MouseEvent) => {
          armed = false
          e.stopPropagation()
        }}
        width={dialogOverlayWidth(props.size === "large" ? 80 : 60, dimensions().width)}
        maxHeight={dialogOverlayMaxHeight(dimensions().height)}
        backgroundColor={theme.backgroundPanel}
        paddingTop={1}
        border={["top", "right", "bottom", "left"]}
        customBorderChars={RoundedBorder}
        borderColor={theme.borderActive}
      >
        {props.children}
      </box>
    </box>
  )
}

function init(onUnavailable?: () => void) {
  const [store, setStore] = createStore({
    stack: [] as {
      element: JSX.Element
      onClose?: () => void
    }[],
    size: "medium" as "medium" | "large",
  })

  const renderer = useRenderer()
  const contextMenu = createContextMenu()

  const escapeHandlers = new WeakMap<(typeof store.stack)[number], () => boolean>()
  // Solid batches view disposal. Invalidate queued actions at the transition itself.
  let stackRevision = 0

  useKeyboard((evt) => {
    if (evt.defaultPrevented) return
    // An open context menu closes on any key. Escape is swallowed so the
    // dialog behind the menu stays open; other keys continue to their target.
    if (contextMenu.current) {
      contextMenu.close()
      if (evt.name === "escape") {
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
    }
    if (store.stack.length === 0) return
    if ((evt.name === "escape" || (evt.ctrl && evt.name === "c")) && renderer.getSelection()?.getSelectedText()) return
    if (evt.name === "escape" || (evt.ctrl && evt.name === "c")) {
      const current = store.stack.at(-1)
      if (!current) return
      // Global dismissal runs before a picker can handle the key itself.
      // Let only the current dialog consume Escape (for example, to clear
      // search first); Ctrl+C remains an unconditional dismissal.
      if (evt.name === "escape" && escapeHandlers.get(current)?.()) {
        evt.preventDefault()
        evt.stopPropagation()
        return
      }
      const closed: Array<(() => void) | undefined> = []
      setStore((draft) => {
        const pending = draft.stack.pop()
        if (pending) closed.push(pending.onClose)
      })
      evt.preventDefault()
      evt.stopPropagation()
      if (closed.length === 0) return
      stackRevision++
      refocus()
      closeItems(closed)
    }
  })

  let focus: Renderable | null
  let cancelRefocus: (() => void) | undefined
  function changeStack(next: (typeof store.stack)[number][]) {
    stackRevision++
    let previous: Array<(() => void) | undefined> = []
    setStore((draft) => {
      // The draft includes dialogs queued earlier in the same input turn.
      previous = draft.stack.map((item) => item.onClose)
      draft.size = "medium"
      draft.stack = next
    })
    return previous
  }
  function closeItems(callbacks: ReturnType<typeof changeStack>) {
    for (const onClose of callbacks) {
      try {
        onClose?.()
      } catch {
        // Keep the dialog stack consistent even if a close callback throws.
      }
    }
  }
  function refocus() {
    cancelRefocus?.()
    cancelRefocus = scheduleMicrotaskTask(
      () => {
        cancelRefocus = undefined
        if (!isRenderableAlive(focus)) return
        function find(item: Renderable) {
          for (const child of renderableChildren<Renderable>(item, { name: "dialog-refocus-tree" })) {
            if (child === focus) return true
            if (find(child)) return true
          }
          return false
        }
        const found = find(renderer.root)
        if (!found) return
        focusRenderable(focus, { name: "dialog-refocus" })
      },
      {
        name: "dialog-refocus",
      },
    )
  }
  onCleanup(() => cancelRefocus?.())

  return {
    captureCurrent() {
      const revision = stackRevision
      return () => stackRevision === revision
    },
    registerEscapeHandler(handler: () => boolean) {
      const item = store.stack.at(-1)
      if (!item) return () => {}
      escapeHandlers.set(item, handler)
      return () => {
        if (escapeHandlers.get(item) === handler) escapeHandlers.delete(item)
      }
    },
    clear() {
      contextMenu.close()
      const previous = changeStack([])
      if (previous.length > 0) refocus()
      closeItems(previous)
    },
    replace(input: any, onClose?: () => void, footerKind?: string) {
      if (onUnavailable && footerDialogPolicy(footerKind) === "hint") {
        onUnavailable()
        onClose?.()
        return
      }
      contextMenu.close()
      const previous = changeStack([{ element: input, onClose }])
      if (previous.length === 0 && !cancelRefocus) {
        focus = renderer.currentFocusedRenderable
        blurRenderable(focus, { name: "dialog-open-blur-current-focus" })
      }
      // Reopening before a dismissal restores focus keeps the original target.
      cancelRefocus?.()
      cancelRefocus = undefined
      closeItems(previous)
    },
    get stack() {
      return store.stack
    },
    get size() {
      return store.size
    },
    setSize(size: "medium" | "large") {
      setStore(storePath("size", size))
    },
    contextMenu,
  }
}

export type DialogContext = ReturnType<typeof init>

const DialogSolidContext = createContext<DialogContext>()

export function DialogProvider(props: ParentProps<{ onUnavailable?: () => void }>) {
  const value = init(props.onUnavailable)
  return (
    <DialogSolidContext value={value}>
      <ContextMenuProvider value={value.contextMenu}>{props.children}</ContextMenuProvider>
    </DialogSolidContext>
  )
}

// Renders the active dialog stack plus the screen-level context-menu overlay.
// Mount this inside CommandProvider, sibling to the app content: DialogProvider
// only provides context, so mounting the stack in its own JSX would render
// dialogs outside CommandProvider and useCommandDialog() would throw on open
// (first-run setup crashed this way, defai-digital/ax-code#470).
export function DialogStack() {
  const value = useDialog()
  const renderer = useRenderer()
  const toast = useToast()
  return (
    <>
      <box
        position="absolute"
        onMouseDown={(evt: MouseEvent) => contextMenuMouseDown(evt, value.contextMenu, renderer)}
        onMouseUp={
          !Flag.AX_CODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT ? () => Selection.copy(renderer, toast) : undefined
        }
        onMouseScroll={() => value.contextMenu.close()}
      >
        <Show when={value.stack.at(-1)}>
          {(item) => (
            <Dialog onClose={() => value.clear()} size={value.size}>
              {item().element}
            </Dialog>
          )}
        </Show>
      </box>
      <ContextMenuOverlay menu={value.contextMenu} />
    </>
  )
}

export function useDialog() {
  const value = useContext(DialogSolidContext)
  if (!value) {
    throw new Error("useDialog must be used within a DialogProvider")
  }
  return value
}
