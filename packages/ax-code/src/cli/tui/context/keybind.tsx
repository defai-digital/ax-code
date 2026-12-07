import { storePath } from "@solidjs/signals"
import { createMemo, onCleanup } from "solid-js"
import { Keybind } from "@/util/keybind"
import { pipe, mapValues } from "remeda"
import type { TuiConfig } from "@/config/tui"
import type { ParsedKey, Renderable } from "ax-tui"
import { createStore } from "solid-js"
import { useKeyboard, useRenderer } from "ax-tui/solid"
import { createSimpleContext } from "./helper"
import { useTuiConfig } from "./tui-config"
import { scheduleTuiTimeout } from "@tui/util/timer"
import { normalizeKeyEventForKeybind } from "@tui/util/keys"
import { blurRenderable, focusRenderable } from "@tui/util/renderable-safety"

export type KeybindKey = keyof NonNullable<TuiConfig.Info["keybinds"]> & string

export const { use: useKeybind, provider: KeybindProvider } = createSimpleContext({
  name: "Keybind",
  init: () => {
    const config = useTuiConfig()
    const keybinds = createMemo<Record<string, Keybind.Info[]>>(() => {
      return pipe(
        (config.keybinds ?? {}) as Record<string, string>,
        mapValues((value) => Keybind.parse(value)),
      )
    })
    const [store, setStore] = createStore({
      leader: false,
    })
    const renderer = useRenderer()

    let focus: Renderable | null = null
    let cancelLeaderTimeout: (() => void) | undefined
    let disposed = false
    function leader(active: boolean) {
      if (disposed) return
      if (active) {
        setStore(storePath("leader", true))
        focus = renderer.currentFocusedRenderable
        blurRenderable(focus, { name: "keybind-leader-blur-focus" })
        cancelLeaderTimeout?.()
        cancelLeaderTimeout = scheduleTuiTimeout(
          () => {
            cancelLeaderTimeout = undefined
            if (!store.leader) return
            leader(false)
            focusRenderable(focus, { name: "keybind-leader-timeout-focus" })
          },
          {
            name: "keybind-leader-timeout",
            delayMs: 2000,
          },
        )
        return
      }

      if (focus && !renderer.currentFocusedRenderable) {
        focusRenderable(focus, { name: "keybind-leader-restore-focus" })
      }
      setStore(storePath("leader", false))
    }

    function parse(evt: ParsedKey): Keybind.Info {
      // Terminal-encoding normalization (ctrl+- as "_", Ctrl+J as
      // "linefeed"/"\n") lives in normalizeKeyEventForKeybind so config
      // bindings match the byte-level names the parser emits.
      return Keybind.fromParsedKey(normalizeKeyEventForKeybind(evt), store.leader)
    }

    function match(key: KeybindKey, evt: ParsedKey) {
      const keybind = keybinds()[key]
      if (!keybind) return false
      const parsed: Keybind.Info = parse(evt)
      for (const key of keybind) {
        if (Keybind.match(key, parsed)) {
          return true
        }
      }
      return false
    }

    function print(key: KeybindKey) {
      const first = keybinds()[key]?.at(0)
      if (!first) return ""
      return Keybind.toDisplayString(first, keybinds().leader?.at(0))
    }

    useKeyboard(async (evt) => {
      if (disposed) return
      if (!store.leader && match("leader", evt)) {
        leader(true)
        return
      }

      if (store.leader && evt.name) {
        setImmediate(() => {
          if (disposed) return
          if (focus && renderer.currentFocusedRenderable === focus) {
            focusRenderable(focus, { name: "keybind-leader-key-focus" })
          }
          leader(false)
        })
      }
    })

    onCleanup(() => {
      disposed = true
      cancelLeaderTimeout?.()
    })

    const result = {
      get all() {
        return keybinds()
      },
      get leader() {
        return store.leader
      },
      parse,
      match,
      print,
    }
    return result
  },
})
