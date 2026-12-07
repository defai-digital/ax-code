import { useLanguage } from "@tui/context/language"
import { storePath } from "@solidjs/signals"
import { createMemo, createSignal } from "solid-js"
import { useLocal } from "@tui/context/local"
import { useSync } from "@tui/context/sync"
import { map, pipe, entries, sortBy } from "remeda"
import { DialogSelect, type DialogSelectRef, type DialogSelectOption } from "@tui/ui/dialog-select"
import { useTheme } from "../context/theme"
import { Keybind } from "@/util/keybind"
import { TextAttributes } from "ax-tui"
import { useSDK } from "@tui/context/sdk"
import { normalizeMcpStatusState } from "@tui/context/sync-runtime-store"
import { useDialog } from "@tui/ui/dialog"
import { DialogWebMcpAllowlist } from "./dialog-webmcp-allowlist"
import { Log } from "@/util/log"

const log = Log.create({ service: "tui.dialog-mcp" })

function Status(props: { enabled: boolean; loading: boolean }) {
  const uiText = useLanguage().t

  const { theme } = useTheme()
  if (props.loading) {
    return <span style={{ fg: theme.textMuted }}>{uiText("ui.loading")}</span>
  }
  if (props.enabled) {
    return <span style={{ fg: theme.success, attributes: TextAttributes.BOLD }}>{uiText("ui.enabled")}</span>
  }
  return <span style={{ fg: theme.textMuted }}>{uiText("ui.disabled")}</span>
}

export function DialogMcp() {
  const uiText = useLanguage().t

  const local = useLocal()
  const sync = useSync()
  const sdk = useSDK()
  const dialog = useDialog()
  const [, setRef] = createSignal<DialogSelectRef<unknown>>()
  const [loading, setLoading] = createSignal<string | null>(null)

  const options = createMemo(() => {
    // Track sync data and loading state to trigger re-render when they change
    const mcpData = sync.data.mcp
    const loadingMcp = loading()

    return pipe(
      mcpData ?? {},
      entries(),
      sortBy(([name]) => name),
      map(([name, status]) => ({
        value: name,
        title: name,
        description: status.status === "failed" ? "failed" : status.status,
        footer: <Status enabled={local.mcp.isEnabled(name)} loading={loadingMcp === name} />,
        category: undefined,
      })),
    )
  })

  const keybinds = createMemo(() => [
    {
      keybind: Keybind.parse("ctrl+g")[0],
      title: "Manage WebMCP allowlist",
      onTrigger: (option: DialogSelectOption<string>) => {
        const entry = sync.data.config.mcp?.[option.value]
        if (!entry || !("type" in entry) || entry.type !== "local" || !entry.webmcp) return
        dialog.replace(() => <DialogWebMcpAllowlist server={option.value} />)
      },
    },
    {
      keybind: Keybind.parse("space")[0],
      title: uiText("ui.toggle"),
      onTrigger: async (option: DialogSelectOption<string>) => {
        // Prevent toggling while an operation is already in progress
        if (loading() !== null) return

        setLoading(option.value)
        try {
          await local.mcp.toggle(option.value)
          // Refresh MCP status from server
          const status = await sdk.client.mcp.status()
          if (status.data) {
            sync.set(storePath("mcp", normalizeMcpStatusState(status.data) as (typeof sync.data)["mcp"]))
          } else {
            log.warn("failed to refresh MCP status: no data returned")
          }
        } catch (error) {
          log.warn("failed to toggle MCP", { error })
        } finally {
          setLoading(null)
        }
      },
    },
  ])

  return (
    <DialogSelect
      ref={setRef}
      title={uiText("ui.mcps")}
      options={options()}
      keybind={keybinds()}
      onSelect={() => {
        // Don't close on select, only on escape
      }}
    />
  )
}
