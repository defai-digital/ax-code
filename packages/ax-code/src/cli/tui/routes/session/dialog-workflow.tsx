import { useLanguage } from "@tui/context/language"
// Workflow dialog component (ADR-035).
//
// This dialog is owned by the workflow runtime / AX Code Desktop, not by the
// default TUI startup path. It is triggered on demand when the user explicitly
// opens the workflow view or when desktop requests it.

import { createMemo, createSignal, isPending, latest, onSettled } from "solid-js"
import { DialogSelect, type DialogSelectOption } from "@tui/ui/dialog-select"
import { useDialog, type DialogContext } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { useSDK } from "@tui/context/sdk"
import { isAbortError } from "@/util/abort"
import { createAbortableAsyncComputation } from "../../util/abortable-resource"
import {
  workflowArtifactDetailItems,
  workflowArtifactIDFromDetailValue,
  workflowDashboardItems,
  workflowEvalSummaryItems,
  workflowRunControlItems,
  workflowRunDetailItems,
  workflowTemplateSaveItems,
  normalizeWorkflowDashboardRuns,
  normalizeWorkflowRunArtifacts,
  type WorkflowTemplateSaveScope,
  type WorkflowEvalSummary,
  type WorkflowRunArtifact,
  type WorkflowRunControlAction,
  type WorkflowDashboardRun,
  type WorkflowRunDetail,
} from "./workflow-dashboard"

// Closing or navigating away from a dialog aborts its in-flight fetch; the
// v2 SDK client resolves that as `{error: AbortError}` instead of rejecting,
// so the fetchers below must recognize aborts to avoid toasting "The
// operation was aborted." after a deliberate user action.

export function DialogWorkflow() {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const toast = useToast()
  const sdk = useSDK()
  const [refreshTick, setRefreshTick] = createSignal(0)

  onSettled(() => {
    dialog.setSize("large")
  })

  const fetchRuns = createAbortableAsyncComputation<number, WorkflowDashboardRun[]>(async (_tick, signal, previous) => {
    try {
      const result = await sdk.client.workflowRun.dashboard({ limit: 30, now: Date.now() }, { signal })
      if (result.error) {
        if (signal.aborted || isAbortError(result.error)) return previous ?? []
        toast.show({ message: workflowErrorMessage(result.error, "Failed to load workflow runs"), variant: "error" })
        return previous ?? []
      }
      return normalizeWorkflowDashboardRuns(result.data)
    } catch (error) {
      if (signal.aborted || isAbortError(error)) return previous ?? []
      toast.show({
        message: error instanceof Error ? error.message : "Failed to load workflow runs",
        variant: "error",
      })
      return previous ?? []
    }
  })
  const runs = createMemo<Awaited<ReturnType<typeof fetchRuns>>>((previous) => fetchRuns(refreshTick(), previous), {
    loadingValue: undefined,
  })

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const result: DialogSelectOption<string>[] = [
      {
        title: latest(runs) === undefined || isPending(runs) ? "Refreshing workflow runs" : "Refresh workflow runs",
        value: "workflow.refresh",
        description: uiText("ui.reloadRecentProjectWorkflowRunsFromTheServer"),
        category: "Actions",
        disabled: latest(runs) === undefined || isPending(runs),
        onSelect: () => {
          setRefreshTick((tick) => tick + 1)
        },
      },
    ]

    const items = workflowDashboardItems(latest(runs) ?? [])
    return [
      ...result,
      ...items.map((item) => ({
        ...item,
        onSelect: item.disabled
          ? undefined
          : (ctx: DialogContext) => {
              ctx.replace(() => <DialogWorkflowDetail runID={item.value} />)
            },
      })),
    ]
  })

  return <DialogSelect title={uiText("ui.workflowRuns")} options={options()} skipFilter={false} />
}

function DialogWorkflowDetail(props: { runID: string }) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const toast = useToast()
  const sdk = useSDK()
  const [refreshTick, setRefreshTick] = createSignal(0)

  onSettled(() => {
    dialog.setSize("large")
  })

  const fetchDetail = createAbortableAsyncComputation<number, WorkflowRunDetail | undefined>(
    async (_tick, signal, previous) => {
      try {
        const result = await sdk.client.workflowRun.get({ runID: props.runID }, { signal })
        if (result.error) {
          if (signal.aborted || isAbortError(result.error)) return previous
          toast.show({ message: workflowErrorMessage(result.error, "Failed to load workflow run"), variant: "error" })
          return previous
        }
        return result.data
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return previous
        toast.show({
          message: error instanceof Error ? error.message : "Failed to load workflow run",
          variant: "error",
        })
        return previous
      }
    },
  )
  const detail = createMemo<Awaited<ReturnType<typeof fetchDetail>>>(
    (previous) => fetchDetail(refreshTick(), previous),
    { loadingValue: undefined },
  )

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const current = latest(detail)
    const actions: DialogSelectOption<string>[] = [
      {
        title: uiText("ui.backToWorkflowRuns"),
        value: "workflow.detail.back",
        description: uiText("ui.returnToTheProjectWorkflowRunList"),
        category: "Actions",
        onSelect: (ctx) => {
          ctx.replace(() => <DialogWorkflow />)
        },
      },
      {
        title: latest(detail) === undefined || isPending(detail) ? "Refreshing workflow run" : "Refresh workflow run",
        value: "workflow.detail.refresh",
        description: uiText("ui.reloadThisWorkflowRunDetailFromTheServer"),
        category: "Actions",
        disabled: latest(detail) === undefined || isPending(detail),
        onSelect: () => {
          setRefreshTick((tick) => tick + 1)
        },
      },
      {
        title: uiText("ui.viewWorkflowEvalSummary"),
        value: "workflow.detail.eval-summary",
        description: uiText("ui.inspectPromotionGateBudgetVerificationTokenUsageAndFindingOutcomeMetrics"),
        category: "Actions",
        onSelect: (ctx) => {
          ctx.replace(() => <DialogWorkflowEvalSummary runID={props.runID} />)
        },
      },
    ]

    if (!current) {
      return [
        ...actions,
        {
          title: uiText("ui.workflowRunUnavailable"),
          value: "workflow.detail.empty",
          description: uiText("ui.theRunDetailCouldNotBeLoadedYet"),
          category: "Overview",
          disabled: true,
        },
      ]
    }

    const controls = workflowRunControlItems(current).map((item) => ({
      ...item,
      onSelect: () => {
        void executeWorkflowRunControl(item)
      },
    }))
    const templateActions = workflowTemplateSaveItems(current).map((item) => ({
      ...item,
      onSelect: () => {
        void executeWorkflowTemplateSave(item.scope)
      },
    }))

    return [
      ...actions,
      ...controls,
      ...templateActions,
      ...workflowRunDetailItems(current).map((item) => {
        const artifactID = workflowArtifactIDFromDetailValue(item.value)
        if (!artifactID) return item
        return {
          ...item,
          onSelect: (ctx: DialogContext) => {
            ctx.replace(() => <DialogWorkflowArtifact runID={props.runID} artifactID={artifactID} />)
          },
        }
      }),
    ]
  })

  async function executeWorkflowRunControl(control: { action: WorkflowRunControlAction; phaseID?: string }) {
    const action = control.action
    try {
      const result =
        action === "pause"
          ? await sdk.client.workflowRun.pause({ runID: props.runID })
          : action === "resume"
            ? await sdk.client.workflowRun.resume({ runID: props.runID })
            : action === "cancel"
              ? await sdk.client.workflowRun.cancel({ runID: props.runID })
              : await sdk.client.workflowRun.retry({
                  runID: props.runID,
                  ...(control.phaseID ? { phaseID: control.phaseID } : {}),
                })

      if (result.error) {
        toast.show({
          message: workflowErrorMessage(result.error, `Failed to ${action} workflow run`),
          variant: "error",
        })
        return
      }

      toast.show({ message: `Workflow run ${workflowControlPastTense(action)}`, variant: "success" })
      setRefreshTick((tick) => tick + 1)
    } catch (error) {
      toast.show({
        message: error instanceof Error ? error.message : `Failed to ${action} workflow run`,
        variant: "error",
      })
    }
  }

  async function executeWorkflowTemplateSave(scope: WorkflowTemplateSaveScope) {
    try {
      const result = await sdk.client.workflowRun.saveTemplate({ runID: props.runID, scope })
      if (result.error) {
        toast.show({
          message: workflowErrorMessage(result.error, `Failed to save ${scope} workflow template`),
          variant: "error",
        })
        return
      }

      toast.show({
        message: `Saved ${scope} workflow template candidate${result.data?.id ? ` ${result.data.id}` : ""}`,
        variant: "success",
      })
    } catch (error) {
      toast.show({
        message: error instanceof Error ? error.message : `Failed to save ${scope} workflow template`,
        variant: "error",
      })
    }
  }

  return <DialogSelect title={uiText("ui.workflowRunDetail")} options={options()} skipFilter={false} />
}

function DialogWorkflowEvalSummary(props: { runID: string }) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const toast = useToast()
  const sdk = useSDK()
  const [refreshTick, setRefreshTick] = createSignal(0)

  onSettled(() => {
    dialog.setSize("large")
  })

  const fetchSummary = createAbortableAsyncComputation<number, WorkflowEvalSummary | undefined>(
    async (_tick, signal, previous) => {
      try {
        const result = await sdk.client.workflowRun.evalSummary({ runID: props.runID, now: Date.now() }, { signal })
        if (result.error) {
          if (signal.aborted || isAbortError(result.error)) return previous
          toast.show({
            message: workflowErrorMessage(result.error, "Failed to load workflow eval summary"),
            variant: "error",
          })
          return previous
        }
        return result.data
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return previous
        toast.show({
          message: error instanceof Error ? error.message : "Failed to load workflow eval summary",
          variant: "error",
        })
        return previous
      }
    },
  )
  const summary = createMemo<Awaited<ReturnType<typeof fetchSummary>>>(
    (previous) => fetchSummary(refreshTick(), previous),
    { loadingValue: undefined },
  )

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const current = latest(summary)
    const actions: DialogSelectOption<string>[] = [
      {
        title: uiText("ui.backToWorkflowRun"),
        value: "workflow.eval.back",
        description: uiText("ui.returnToTheWorkflowRunDetail"),
        category: "Actions",
        onSelect: (ctx) => {
          ctx.replace(() => <DialogWorkflowDetail runID={props.runID} />)
        },
      },
      {
        title:
          latest(summary) === undefined || isPending(summary)
            ? "Refreshing workflow eval summary"
            : "Refresh workflow eval summary",
        value: "workflow.eval.refresh",
        description: uiText("ui.reloadThisWorkflowRunSEvaluationMetrics"),
        category: "Actions",
        disabled: latest(summary) === undefined || isPending(summary),
        onSelect: () => {
          setRefreshTick((tick) => tick + 1)
        },
      },
    ]

    if (!current) {
      return [
        ...actions,
        {
          title: uiText("ui.workflowEvalSummaryUnavailable"),
          value: "workflow.eval.empty",
          description: uiText("ui.theWorkflowEvaluationSummaryCouldNotBeLoadedYet"),
          category: "Overview",
          disabled: true,
        },
      ]
    }

    return [...actions, ...workflowEvalSummaryItems(current)]
  })

  return <DialogSelect title={uiText("ui.workflowEvalSummary")} options={options()} skipFilter={false} />
}

function DialogWorkflowArtifact(props: { runID: string; artifactID: string }) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const toast = useToast()
  const sdk = useSDK()
  const [refreshTick, setRefreshTick] = createSignal(0)

  onSettled(() => {
    dialog.setSize("large")
  })

  const fetchArtifacts = createAbortableAsyncComputation<number, WorkflowRunArtifact[]>(
    async (_tick, signal, previous) => {
      try {
        const result = await sdk.client.workflowRun.artifacts({ runID: props.runID, includePayload: true }, { signal })
        if (result.error) {
          if (signal.aborted || isAbortError(result.error)) return previous ?? []
          toast.show({
            message: workflowErrorMessage(result.error, "Failed to load workflow artifact"),
            variant: "error",
          })
          return previous ?? []
        }
        return normalizeWorkflowRunArtifacts(result.data)
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return previous ?? []
        toast.show({
          message: error instanceof Error ? error.message : "Failed to load workflow artifact",
          variant: "error",
        })
        return previous ?? []
      }
    },
  )
  const artifacts = createMemo<Awaited<ReturnType<typeof fetchArtifacts>>>(
    (previous) => fetchArtifacts(refreshTick(), previous),
    { loadingValue: undefined },
  )

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const artifact = latest(artifacts)?.find((item) => item.id === props.artifactID)
    const actions: DialogSelectOption<string>[] = [
      {
        title: uiText("ui.backToWorkflowRun"),
        value: "workflow.artifact.back",
        description: uiText("ui.returnToTheWorkflowRunDetail"),
        category: "Actions",
        onSelect: (ctx) => {
          ctx.replace(() => <DialogWorkflowDetail runID={props.runID} />)
        },
      },
      {
        title:
          latest(artifacts) === undefined || isPending(artifacts)
            ? "Refreshing workflow artifact"
            : "Refresh workflow artifact",
        value: "workflow.artifact.refresh",
        description: uiText("ui.reloadThisWorkflowArtifactWithItsDetailedPayload"),
        category: "Actions",
        disabled: latest(artifacts) === undefined || isPending(artifacts),
        onSelect: () => {
          setRefreshTick((tick) => tick + 1)
        },
      },
    ]

    if (!artifact) {
      return [
        ...actions,
        {
          title: uiText("ui.workflowArtifactUnavailable"),
          value: "workflow.artifact.empty",
          description: uiText("ui.theArtifactPayloadCouldNotBeLoadedYet"),
          category: "Overview",
          disabled: true,
        },
      ]
    }

    return [...actions, ...workflowArtifactDetailItems(artifact)]
  })

  return <DialogSelect title={uiText("ui.workflowArtifact")} options={options()} skipFilter={false} />
}

function workflowControlPastTense(action: WorkflowRunControlAction) {
  switch (action) {
    case "pause":
      return "paused"
    case "resume":
      return "resumed"
    case "cancel":
      return "cancelled"
    case "retry":
      return "retried"
  }
}

function workflowErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error) {
    const candidate = error as { data?: { message?: string }; message?: string }
    return candidate.data?.message ?? candidate.message ?? fallback
  }
  return fallback
}
