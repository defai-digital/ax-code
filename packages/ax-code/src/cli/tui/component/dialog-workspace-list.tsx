import { useLanguage } from "@tui/context/language"
import { useDialog } from "@tui/ui/dialog"
import { DialogSelect } from "@tui/ui/dialog-select"
import { useRoute } from "@tui/context/route"
import { useSync } from "@tui/context/sync"
import { storePath } from "@solidjs/signals"
import { createEffect, createMemo, createSignal, onSettled } from "solid-js"
import type { Session } from "@ax-code/sdk/v2"
import { useSDK } from "../context/sdk"
import { useToast } from "../ui/toast"
import { useKeybind } from "../context/keybind"
import { DialogSessionList } from "./workspace/dialog-session-list"
import { createAxCodeClient } from "@ax-code/sdk/v2"
import { setTimeout as sleep } from "node:timers/promises"
import path from "path"
import { normalizeDialogSessions } from "./session-list-data"

async function openWorkspace(input: {
  dialog: ReturnType<typeof useDialog>
  route: ReturnType<typeof useRoute>
  sdk: ReturnType<typeof useSDK>
  sync: ReturnType<typeof useSync>
  toast: ReturnType<typeof useToast>
  workspaceID: string
  forceCreate?: boolean
}) {
  const MAX_CREATE_RETRIES = 5
  const cacheSession = (session: Session) => {
    input.sync.set(
      storePath(
        "session",
        [...input.sync.data.session.filter((item) => item.id !== session.id), session].toSorted((a, b) =>
          a.id.localeCompare(b.id),
        ),
      ),
    )
  }

  const client = createAxCodeClient({
    baseUrl: input.sdk.url,
    fetch: input.sdk.fetch,
    directory: input.workspaceID,
  })
  const listed = input.forceCreate
    ? undefined
    : await client.session.list({ roots: true, limit: 1 }).catch(() => undefined)
  // The v2 client resolves { error } instead of rejecting, so the .catch above is
  // dead for HTTP/network failures; inspect listed.error to surface the failure.
  if (!input.forceCreate && (!listed || listed.error)) {
    input.toast.show({
      message: "Failed to open workspace",
      variant: "error",
    })
    return
  }
  const session = normalizeDialogSessions(listed?.data)[0]
  if (session?.id) {
    cacheSession(session)
    input.route.navigate({
      type: "session",
      sessionID: session.id,
    })
    input.dialog.clear()
    return
  }
  let created: Session | undefined
  let createAttempts = 0
  while (!created && createAttempts < MAX_CREATE_RETRIES) {
    createAttempts++
    const result = await client.session.create({}).catch(() => undefined)
    if (!result) {
      input.toast.show({
        message: "Failed to open workspace",
        variant: "error",
      })
      return
    }
    if (result.response && result.response.status >= 500 && result.response.status < 600) {
      await sleep(1000)
      continue
    }
    // { error } resolutions leave data undefined; treat any error as a failure.
    if (result.error || !result.data) {
      input.toast.show({
        message: "Failed to open workspace",
        variant: "error",
      })
      return
    }
    created = result.data
  }
  if (!created) {
    input.toast.show({
      message: "Failed to open workspace after multiple retries",
      variant: "error",
    })
    return
  }
  cacheSession(created)
  input.route.navigate({
    type: "session",
    sessionID: created.id,
  })
  input.dialog.clear()
}

function DialogWorkspaceCreate(props: { onSelect: (workspaceID: string) => Promise<void> }) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const sync = useSync()
  const sdk = useSDK()
  const toast = useToast()
  const [creating, setCreating] = createSignal<string>()

  onSettled(() => {
    dialog.setSize("medium")
  })

  const options = createMemo(() => {
    const type = creating()
    if (type) {
      return [
        {
          title: `Creating ${type} workspace...`,
          value: "creating" as const,
          description: uiText("ui.thisCanTakeAWhileForRemoteEnvironments"),
        },
      ]
    }
    return [
      {
        title: uiText("ui.worktree"),
        value: "worktree" as const,
        description: uiText("ui.createALocalGitWorktree"),
      },
    ]
  })

  const createWorkspace = async (type: string) => {
    if (creating()) return
    setCreating(type)

    try {
      const result = await sdk.client.worktree.create({ worktreeCreateInput: {} }).catch(() => undefined)
      const workspace = result?.data
      if (!workspace) {
        toast.show({
          message: uiText("ui.failedToCreateWorkspace"),
          variant: "error",
        })
        return
      }
      await sync.workspace.sync()
      await props.onSelect(workspace.directory)
    } catch (error) {
      toast.show({
        message: error instanceof Error ? error.message : "Failed to open workspace",
        variant: "error",
      })
    } finally {
      setCreating(undefined)
    }
  }

  return (
    <DialogSelect
      title={creating() ? "Creating Workspace" : "New Workspace"}
      skipFilter={true}
      options={options()}
      onSelect={(option) => {
        if (option.value === "creating") return
        void createWorkspace(option.value)
      }}
    />
  )
}

export function DialogWorkspaceList() {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const route = useRoute()
  const sync = useSync()
  const sdk = useSDK()
  const toast = useToast()
  const keybind = useKeybind()
  const [toDelete, setToDelete] = createSignal<string>()
  const [counts, setCounts] = createSignal<Record<string, number | null | undefined>>({})

  const open = (workspaceID: string, forceCreate?: boolean) =>
    openWorkspace({
      dialog,
      route,
      sdk,
      sync,
      toast,
      workspaceID,
      forceCreate,
    })

  async function selectWorkspace(workspaceID: string) {
    if (workspaceID === "__local__") {
      if (localCount() > 0) {
        dialog.replace(() => <DialogSessionList localOnly={true} />)
        return
      }
      route.navigate({
        type: "home",
      })
      dialog.clear()
      return
    }
    const count = counts()[workspaceID]
    if (count && count > 0) {
      dialog.replace(() => <DialogSessionList workspaceID={workspaceID} />)
      return
    }

    if (count === 0) {
      await open(workspaceID)
      return
    }
    const client = createAxCodeClient({
      baseUrl: sdk.url,
      fetch: sdk.fetch,
      directory: workspaceID,
    })
    let listed: Awaited<ReturnType<typeof client.session.list>>
    try {
      listed = await client.session.list({ roots: true, limit: 1 })
    } catch (error) {
      toast.show({
        message: error instanceof Error ? error.message : "Failed to open workspace",
        variant: "error",
      })
      return
    }
    // The v2 client resolves { error } rather than rejecting, so the catch above
    // is dead for HTTP failures; check listed.error before treating it as empty.
    if (listed?.error) {
      toast.show({
        message: uiText("ui.failedToOpenWorkspace"),
        variant: "error",
      })
      return
    }
    if (normalizeDialogSessions(listed?.data).length) {
      dialog.replace(() => <DialogSessionList workspaceID={workspaceID} />)
      return
    }
    await open(workspaceID)
  }

  const currentWorkspaceID = createMemo(() => {
    if (route.data.type === "session") {
      const current = sync.session.get(route.data.sessionID)?.directory
      const local = sync.data.path.directory || sdk.directory
      if (!current || current === local) return "__local__"
      return current
    }
    return "__local__"
  })

  const localCount = createMemo(
    () =>
      sync.data.session.filter(
        (session) => session.directory === (sync.data.path.directory || sdk.directory) && !session.parentID,
      ).length,
  )

  let run = 0
  createEffect(
    () => sync.data.workspaceList,
    (workspaces) => {
      const next = ++run
      if (!workspaces.length) {
        setCounts({})
        return
      }
      setCounts(Object.fromEntries(workspaces.map((workspace) => [workspace, undefined])))
      void Promise.all(
        workspaces.map(async (workspace) => {
          const client = createAxCodeClient({
            baseUrl: sdk.url,
            fetch: sdk.fetch,
            directory: workspace,
          })
          const result = await client.session.list({ roots: true }).catch(() => undefined)
          // { error } resolutions are truthy but carry no data; render the count as
          // unavailable (null) on error instead of a misleading "0 sessions".
          return [workspace, result && !result.error ? normalizeDialogSessions(result.data).length : null] as const
        }),
      ).then((entries) => {
        if (run !== next) return
        setCounts(Object.fromEntries(entries))
      })
    },
  )

  const options = createMemo(() => [
    {
      title: uiText("ui.local"),
      value: "__local__",
      category: uiText("category.workspace"),
      description: uiText("ui.useTheLocalMachine"),
      footer: `${localCount()} session${localCount() === 1 ? "" : "s"}`,
    },
    ...sync.data.workspaceList.map((workspace) => {
      const count = counts()[workspace]
      const name = path.basename(workspace) || workspace
      return {
        title: toDelete() === workspace ? `Delete ${name}? Press ${keybind.print("session_delete")} again` : name,
        value: workspace,
        category: uiText("category.workspace"),
        description: workspace,
        footer:
          count === undefined
            ? "Loading sessions..."
            : count === null
              ? "Sessions unavailable"
              : `${count} session${count === 1 ? "" : "s"}`,
      }
    }),
    {
      title: uiText("ui.newWorkspace"),
      value: "__create__",
      category: "Actions",
      description: uiText("ui.createANewWorkspace"),
    },
  ])

  onSettled(() => {
    dialog.setSize("large")
    void sync.workspace.sync()
  })

  return (
    <DialogSelect
      title={uiText("ui.workspaces")}
      skipFilter={true}
      options={options()}
      current={currentWorkspaceID()}
      onMove={() => {
        setToDelete(undefined)
      }}
      onSelect={(option) => {
        setToDelete(undefined)
        if (option.value === "__create__") {
          dialog.replace(() => <DialogWorkspaceCreate onSelect={(workspaceID) => open(workspaceID, true)} />)
          return
        }
        void selectWorkspace(option.value)
      }}
      keybind={[
        {
          keybind: keybind.all.session_delete?.[0],
          title: uiText("ui.delete"),
          onTrigger: async (option) => {
            if (option.value === "__create__" || option.value === "__local__") return
            if (toDelete() !== option.value) {
              setToDelete(option.value)
              return
            }
            const deleted = await sdk.client.worktree
              .remove({ worktreeRemoveInput: { directory: option.value } })
              .then((result) => !result.error)
              .catch(() => false)
            setToDelete(undefined)
            if (!deleted) {
              toast.show({
                message: uiText("ui.failedToDeleteWorkspace"),
                variant: "error",
              })
              return
            }
            if (currentWorkspaceID() === option.value) {
              route.navigate({
                type: "home",
              })
            }
            await sync.workspace.sync()
          },
        },
      ]}
    />
  )
}
