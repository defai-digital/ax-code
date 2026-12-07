import { createCommandExecutor } from "./command-execution"
import { useLanguage } from "../context/language"
import { useDialog, type DialogContext } from "@tui/ui/dialog"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "@tui/ui/dialog-select"
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  useContext,
  type Accessor,
  type ParentProps,
} from "solid-js"
import { useKeyboard, useRenderer } from "ax-tui/solid"
import { type KeybindKey, useKeybind } from "@tui/context/keybind"
import { useToast } from "@tui/ui/toast"
import { useKV } from "@tui/context/kv"
import { recordSlashUse, topSlashRecents, type SlashFrecencyMap } from "./slash-frecency"
import { Log } from "@/util/log"

const SLASH_FRECENCY_KV_KEY = "slash_command_frecency"
const RECENT_MIN_ENTRIES = 2
const RECENT_LIMIT = 3

const log = Log.create({ service: "tui.dialog-command" })
const registrationOwner = Symbol("command-registration-owner")

type Context = ReturnType<typeof init>
const CommandDialogContext = createContext<Context>()

type Slash = {
  name: string
  aliases?: string[]
  /** Typeable via `/name`, but omitted from `/` autocomplete. */
  hidden?: boolean
  /** This slash command consumes inline arguments (`/name <args>`) locally
   *  instead of falling through to the server command route. */
  arguments?: boolean
}

export type CommandOption = DialogSelectOption<string> & {
  readonly [registrationOwner]?: object
  keybind?: KeybindKey
  keybindFilter?: (event: import("ax-tui").KeyEvent) => boolean
  suggested?: boolean
  slash?: Slash
  /** Handler for slash invocations that carry inline arguments; only reached
   *  when `slash.arguments` is set. The bare command still uses onSelect. */
  onSlashArguments?: (args: string, dialog: DialogContext) => void
  hidden?: boolean
  enabled?: boolean
}

function init() {
  const { t } = useLanguage()
  const [registrations, setRegistrations] = createSignal<{ read: Accessor<CommandOption[]>; owner: object }[]>([])
  const [suspendCount, setSuspendCount] = createSignal(0)
  const dialog = useDialog()
  const keybind = useKeybind()
  const toast = useToast()
  const kv = useKV()
  const renderer = useRenderer()
  let applicationScope = () => ""
  let alive = true
  onCleanup(() => {
    alive = false
  })

  const entries = createMemo(() => {
    return registrations().flatMap(({ read, owner }) =>
      read().map((option) => ({
        ...option,
        [registrationOwner]: owner,
        footer: option.keybind ? keybind.print(option.keybind) : undefined,
      })),
    )
  })

  const isEnabled = (option: CommandOption) => option.enabled !== false
  const isVisible = (option: CommandOption) => isEnabled(option) && !option.hidden

  // Picker rows use the same executor as shortcuts and slash invocations,
  // retaining canonical identity behind recent/suggested display copies.
  const visibleOptions = createMemo(() =>
    entries()
      .filter((option) => isVisible(option))
      .map((option) => {
        const original = option.onSelect
        if (!original) return option
        return {
          ...option,
          onSelect: () => runCommandAction(option, "trigger"),
        }
      }),
  )
  const suggestedOptions = createMemo(() =>
    visibleOptions()
      .filter((option) => option.suggested)
      .map((option) => ({
        ...option,
        value: `suggested:${option.value}`,
        category: t("common.suggested"),
      })),
  )
  // Real-usage-based "Recent" section. Only includes commands the user
  // has actually triggered via the picker — keybind invocations are not
  // recorded because they're already fast.
  const recentOptions = createMemo<CommandOption[]>(() => {
    const map = kv.get(SLASH_FRECENCY_KV_KEY) as SlashFrecencyMap | undefined
    if (!map) return []
    // Only options with a slash field are eligible — sidebar buttons and
    // other programmatic triggers (sidebar `dashboard`, `view all`) go
    // through the same trigger() path and would otherwise pollute the
    // Recent section with actions the user never invoked from the picker.
    const slashOptions = visibleOptions().filter((option) => option.slash)
    const available = new Set(slashOptions.map((option) => option.value))
    const top = topSlashRecents(map, available, RECENT_LIMIT)
    if (top.length < RECENT_MIN_ENTRIES) return []
    const byValue = new Map(slashOptions.map((option) => [option.value, option]))
    const out: CommandOption[] = []
    for (const value of top) {
      const option = byValue.get(value)
      if (!option) continue
      out.push({ ...option, value: `recent:${option.value}`, category: t("common.recent") } as CommandOption)
    }
    return out
  })
  const suspended = () => suspendCount() > 0

  function recordUsage(option: CommandOption) {
    // Only options surfaceable as slash commands count toward frecency —
    // sidebar buttons (e.g. session.quality "view all") also flow through
    // trigger() and would otherwise grow the map with non-pickable values.
    if (!option.slash) return
    try {
      const current = kv.get(SLASH_FRECENCY_KV_KEY) as SlashFrecencyMap | undefined
      kv.set(SLASH_FRECENCY_KV_KEY, recordSlashUse(current, option.value))
    } catch (error) {
      log.warn("failed to record slash command usage", { error, value: option.value })
    }
  }

  const executor = createCommandExecutor({
    renderer,
    entries,
    owner: (option) => option[registrationOwner],
    dialog,
    scope: () => applicationScope(),
    record: recordUsage,
  })
  createEffect(entries, () => executor.sync())
  onCleanup(() => executor.dispose())

  async function runCommandAction(option: CommandOption, route: "keybind" | "trigger" | "slash", args?: string) {
    const scope = applicationScope()
    const result = await executor
      .execute(option, route, args)
      .catch((error: unknown) => ({ status: "error" as const, error }))
    if (!alive || scope !== applicationScope()) return result
    if (result.status === "error") {
      log.warn("command action failed", { error: result.error, route, value: option.value })
      toast.show({
        message: result.error instanceof Error ? result.error.message : `Failed to run ${option.title}`,
        variant: "error",
      })
    } else if (result.status !== "executed") {
      toast.show({ message: t("mode.unavailable"), variant: "warning" })
    }
    return result
  }

  useKeyboard((evt) => {
    if (suspended()) return
    if (dialog.stack.length > 0) return
    for (const option of entries()) {
      if (!isEnabled(option)) continue
      if (option.keybind && keybind.match(option.keybind, evt) && option.keybindFilter?.(evt) !== false) {
        evt.preventDefault()
        runCommandAction(option, "keybind")
        return
      }
    }
  })

  const result = {
    setScope(scope: () => string) {
      applicationScope = scope
      onCleanup(() => {
        if (applicationScope === scope) applicationScope = () => ""
      })
    },
    trigger(name: string) {
      for (const option of entries()) {
        if (option.value === name) {
          if (!isEnabled(option)) return
          return runCommandAction(option, "trigger")
        }
      }
    },
    slashes() {
      return visibleOptions().flatMap((option) => {
        const slash = option.slash
        if (!slash || slash.hidden) return []
        return {
          display: "/" + slash.name,
          value: "/" + slash.name,
          description: option.description ?? option.title,
          aliases: slash.aliases?.map((alias) => "/" + alias),
          onSelect: () => result.trigger(option.value),
        }
      })
    },
    trySlash(name: string): boolean {
      for (const option of entries()) {
        if (!option.slash) continue
        if (!isEnabled(option)) continue
        if (option.slash.name === name || option.slash.aliases?.includes(name)) {
          runCommandAction(option, "slash")
          return true
        }
      }
      return false
    },
    /** Dispatch a local slash invocation that carries inline arguments.
     *  Returns false for names that are not argument-taking client commands
     *  so the caller can fall through to its default handling. */
    trySlashWithArguments(name: string, args: string): boolean {
      for (const option of entries()) {
        if (!option.slash?.arguments || !option.onSlashArguments) continue
        if (!isEnabled(option)) continue
        if (option.slash.name !== name && !option.slash.aliases?.includes(name)) continue
        void runCommandAction(option, "slash", args)
        return true
      }
      return false
    },
    keybinds(enabled: boolean) {
      // Floor at 0: an unmatched resume (a hide() without a matching show())
      // must not drive the count negative — a negative count reads as
      // "not suspended", so global keybinds would fire while a dropdown that
      // legitimately suspended them is still open.
      setSuspendCount((count) => Math.max(0, count + (enabled ? -1 : 1)))
    },
    suspended,
    show() {
      dialog.replace(
        () => (
          <DialogCommand
            options={visibleOptions()}
            suggestedOptions={suggestedOptions()}
            recentOptions={recentOptions()}
          />
        ),
        undefined,
        "command",
      )
    },
    register(cb: () => CommandOption[]) {
      const registration = { read: createMemo(cb), owner: {} }
      setRegistrations((arr) => [registration, ...arr])
      onCleanup(() => {
        setRegistrations((arr) => arr.filter((x) => x !== registration))
      })
    },
  }
  return result
}

export function useCommandDialog() {
  const value = useContext(CommandDialogContext)
  if (!value) {
    throw new Error("useCommandDialog must be used within a CommandProvider")
  }
  return value
}

export function CommandProvider(props: ParentProps) {
  const value = init()
  const dialog = useDialog()
  const keybind = useKeybind()

  useKeyboard((evt) => {
    if (value.suspended()) return
    if (dialog.stack.length > 0) return
    if (evt.defaultPrevented) return
    if (keybind.match("command_list", evt)) {
      evt.preventDefault()
      value.show()
      return
    }
  })

  return <CommandDialogContext value={value}>{props.children}</CommandDialogContext>
}

function DialogCommand(props: {
  options: CommandOption[]
  suggestedOptions: CommandOption[]
  recentOptions: CommandOption[]
}) {
  let ref: DialogSelectRef<string>
  const list = () => {
    // Once the user starts filtering, fall back to the full alphabetical
    // list — same behavior the existing Suggested section already has.
    if (ref?.filter) return props.options
    return [...props.recentOptions, ...props.suggestedOptions, ...props.options]
  }
  return <DialogSelect ref={(r) => (ref = r)} title={useLanguage().t("common.commands")} options={list()} />
}
