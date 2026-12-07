import type { LspStatus, McpStatus } from "@ax-code/sdk/v2"
import { storePath } from "@solidjs/signals"
import { reconcile, type StoreSetter } from "solid-js"
import {
  createRuntimeSyncActions,
  type RuntimeSyncActions,
  type RuntimeSyncClient,
  type RuntimeSyncFetchResponse,
  type RuntimeSyncLazy,
} from "./sync-runtime-sync"
import { type SyncStoreState } from "./sync-state"

type RuntimeStoreState = Pick<
  SyncStoreState,
  | "workspaceList"
  | "mcp"
  | "lsp"
  | "debugEngine"
  | "workflowDashboard"
  | "autonomous"
  | "smartLlm"
  | "superLong"
  | "isolation"
>

export function createStoreBackedRuntimeSyncActions<TStore extends RuntimeStoreState>(input: {
  url: string
  directory?: RuntimeSyncLazy<string | undefined>
  fetch: (url: string, init?: RequestInit) => Promise<RuntimeSyncFetchResponse>
  client: RuntimeSyncLazy<RuntimeSyncClient>
  debugEngineEnabled: boolean
  workflowRuntimeEnabled?: boolean
  setStore: StoreSetter<TStore>
}): RuntimeSyncActions {
  const setStore = input.setStore as unknown as StoreSetter<RuntimeStoreState>
  const applyBooleanFeature = (key: "autonomous" | "smartLlm" | "superLong") => (value: boolean) => {
    setStore(storePath(key, value))
  }

  return createRuntimeSyncActions({
    url: input.url,
    directory: input.directory,
    fetch: input.fetch,
    client: input.client,
    debugEngineEnabled: input.debugEngineEnabled,
    workflowRuntimeEnabled: input.workflowRuntimeEnabled,
    applyWorkspaceList(value) {
      setStore(($store) => {
        reconcile(value)($store["workspaceList"])
      })
    },
    applyMcp(value: Record<string, McpStatus>) {
      setStore(($store) => {
        reconcile(value)($store["mcp"])
      })
    },
    applyLsp(value: LspStatus[]) {
      setStore(storePath("lsp", value))
    },
    applyDebugEngine(value: RuntimeStoreState["debugEngine"]) {
      setStore(($store) => {
        reconcile(value)($store["debugEngine"])
      })
    },
    applyWorkflowDashboard(value: RuntimeStoreState["workflowDashboard"]) {
      setStore(($store) => {
        reconcile(value)($store["workflowDashboard"])
      })
    },
    applyAutonomous: applyBooleanFeature("autonomous"),
    applySmartLlm: applyBooleanFeature("smartLlm"),
    applySuperLong: applyBooleanFeature("superLong"),
    applyIsolation(value: RuntimeStoreState["isolation"]) {
      setStore(($store) => {
        reconcile(value)($store["isolation"])
      })
    },
  })
}
