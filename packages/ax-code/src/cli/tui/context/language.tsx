import { createContext, getOwner, useContext, type ParentProps } from "solid-js"
import { useKV } from "./kv"
import { useTuiConfig } from "./tui-config"
import { createLanguagePreferences } from "../i18n/preferences"

const fallback = createLanguagePreferences({ get: () => undefined, set: () => {} }, {})
const LanguageContext = createContext<ReturnType<typeof createLanguagePreferences>>(fallback)

export function LanguageProvider(props: ParentProps) {
  const value = createLanguagePreferences(useKV(), useTuiConfig())
  return <LanguageContext value={value}>{props.children}</LanguageContext>
}

// English fallback also supports standalone dialogs and the crash boundary.
export function useLanguage() {
  if (!getOwner()) return fallback
  return useContext(LanguageContext)
}
