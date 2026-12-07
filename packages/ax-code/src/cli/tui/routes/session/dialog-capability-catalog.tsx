import { useLanguage } from "@tui/context/language"
import { createMemo, onSettled } from "solid-js"
import { DialogSelect, type DialogSelectOption } from "@tui/ui/dialog-select"
import { useDialog } from "@tui/ui/dialog"
import { useSDK } from "@tui/context/sdk"
import { directoryRequestHeaders } from "@tui/util/request-headers"
import { urlAllowlistServerRoute } from "@tui/util/server-url"
import { createAbortableAsyncComputation } from "../../util/abortable-resource"
import {
  capabilityCatalogOptions,
  normalizeCapabilityCatalogItems,
  type CapabilityCatalogItem,
} from "./capability-catalog"

type CapabilityClient = {
  capability?: {
    list: (
      parameters?: { directory?: string },
      options?: { signal?: AbortSignal },
    ) => Promise<{ data?: CapabilityCatalogItem[] }>
  }
}

async function loadCapabilityCatalog(sdk: ReturnType<typeof useSDK>, signal: AbortSignal) {
  const client = sdk.client as typeof sdk.client & CapabilityClient
  if (client.capability) {
    const result = await client.capability.list(undefined, { signal })
    return normalizeCapabilityCatalogItems(result.data)
  }

  const url = urlAllowlistServerRoute(sdk.url, "/capability")
  const response = await sdk.fetch(url, {
    signal,
    headers: directoryRequestHeaders({ directory: sdk.directory, accept: "application/json" }),
  })
  if (!response.ok) throw new Error(`Failed to load capability catalog: ${response.status}`)
  return normalizeCapabilityCatalogItems(await response.json())
}

export function DialogCapabilityCatalog() {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const sdk = useSDK()

  onSettled(() => {
    dialog.setSize("large")
  })

  const fetchCapabilities = createAbortableAsyncComputation(async (_ready: true, signal) => {
    return loadCapabilityCatalog(sdk, signal)
  })
  const capabilities = createMemo<Awaited<ReturnType<typeof fetchCapabilities>>>(
    (previous) => fetchCapabilities(true, previous),
    { loadingValue: undefined },
  )

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    capabilityCatalogOptions(capabilities() ?? []).map((option) => ({
      ...option,
      onSelect: () => undefined,
    })),
  )

  return (
    <DialogSelect
      title={uiText("ui.capabilityCatalog")}
      placeholder={uiText("ui.searchCapabilities")}
      options={options()}
    />
  )
}
