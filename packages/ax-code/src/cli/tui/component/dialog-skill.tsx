import { useLanguage } from "@tui/context/language"
import { DialogSelect, type DialogSelectOption } from "@tui/ui/dialog-select"
import { createMemo } from "solid-js"
import { useDialog } from "@tui/ui/dialog"
import { useSDK } from "@tui/context/sdk"
import { createAbortableAsyncComputation } from "../util/abortable-resource"
import { normalizeDialogSkills } from "./skill-list-data"

export type DialogSkillProps = {
  onSelect: (skill: string) => void
}

export function DialogSkill(props: DialogSkillProps) {
  const uiText = useLanguage().t

  const dialog = useDialog()
  const sdk = useSDK()
  dialog.setSize("large")

  const fetchSkills = createAbortableAsyncComputation(async (_ready: true, signal) => {
    const result = await sdk.client.app.skills(undefined, { signal })
    return normalizeDialogSkills(result.data)
  })
  const skills = createMemo<Awaited<ReturnType<typeof fetchSkills>>>((previous) => fetchSkills(true, previous), {
    loadingValue: undefined,
  })

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const list = skills() ?? []
    const maxWidth = Math.max(0, ...list.map((s) => s.name.length))
    return list.map((skill) => ({
      title: skill.name.padEnd(maxWidth),
      description: skill.description?.replace(/\s+/g, " ").trim(),
      value: skill.name,
      category: uiText("ui.skills"),
      onSelect: () => {
        props.onSelect(skill.name)
        dialog.clear()
      },
    }))
  })

  return <DialogSelect title={uiText("ui.skills")} placeholder={uiText("ui.searchSkills")} options={options()} />
}
