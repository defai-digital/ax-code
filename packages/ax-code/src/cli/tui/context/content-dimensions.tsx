import { createContext, useContext, type Accessor } from "solid-js"
import { useTerminalDimensions } from "ax-tui/solid"

const ContentDimensions = createContext<Accessor<{ width: number; height: number }> | null>(null)
export const ContentDimensionsProvider = ContentDimensions

/** Content measures the viewport after docking; dialogs still use the terminal. */
export function useContentDimensions() {
  return useContext(ContentDimensions) ?? useTerminalDimensions()
}
