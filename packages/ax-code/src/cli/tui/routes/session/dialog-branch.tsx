import { useLanguage } from "@tui/context/language"
import { createMemo, onSettled } from "solid-js"
import { DialogSelect, type DialogSelectOption } from "@tui/ui/dialog-select"
import { useSync } from "@tui/context/sync"
import { type DialogContext, useDialog } from "../../ui/dialog"
import { SessionBranch } from "./branch"
import { DialogCompareDetail } from "./dialog-compare"
import { SessionSemanticDiff } from "@/session/semantic-diff"

export function DialogBranch(props: {
  currentID: string
  sessions: SessionBranch.Session[]
  onSelect: (sessionID: string) => void
  onContinue?: (sessionID: string) => void
}) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const sync = useSync()
  const go = (sessionID: string) => (props.onContinue ?? props.onSelect)(sessionID)

  onSettled(() => {
    dialog.setSize("large")
  })

  const options = createMemo((): DialogSelectOption<string>[] => {
    const semantic = Object.fromEntries(
      props.sessions.map((item) => [
        item.id,
        SessionSemanticDiff.summarize(sync.data.session_diff[item.id] ?? []) ?? null,
      ]),
    )
    const detail = SessionBranch.detail({ currentID: props.currentID, sessions: props.sessions, semantic })
    if (!detail || detail.items.length <= 1) {
      return [
        {
          title: uiText("ui.noBranchFamilyRecorded"),
          value: "empty",
          description: uiText("ui.createAForkFromThisSessionToCompareAlternatives"),
          category: "Overview",
        },
      ]
    }

    return [
      ...SessionBranch.continueEntries(detail).map((item) => ({
        title: item.title,
        value: item.id,
        description: item.description,
        footer: item.footer,
        category: item.category,
        onSelect: item.sessionID
          ? (dialog: DialogContext) => {
              go(item.sessionID!)
              dialog.clear()
            }
          : undefined,
      })),
      ...SessionBranch.entries(detail).map((item) => ({
        title: item.title,
        value: item.sessionID ?? item.id,
        description: item.description,
        footer: item.footer,
        category: item.category,
        onSelect: item.sessionID
          ? (dialog: DialogContext) => {
              props.onSelect(item.sessionID!)
              dialog.clear()
            }
          : undefined,
      })),
      ...SessionBranch.compareEntries(detail).map((item) => ({
        title: item.title,
        value: item.id,
        description: item.description,
        footer: item.footer,
        category: item.category,
        onSelect: item.sessionID
          ? (dialog: DialogContext) =>
              dialog.replace(() => (
                <DialogCompareDetail currentID={props.currentID} otherID={item.sessionID!} sessions={props.sessions} />
              ))
          : undefined,
      })),
    ]
  })

  return (
    <DialogSelect current={props.currentID} title={uiText("ui.branchRanking")} options={options()} skipFilter={false} />
  )
}
