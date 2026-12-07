import { useLanguage } from "@tui/context/language"
import {
  TextareaRenderable,
  applyEditorAutocomplete,
  getEditorAutocompleteRequest,
  type BoxRenderable,
  type KeyEvent,
  type ScrollBoxRenderable,
} from "ax-tui"
import { pathToFileURL } from "url"
import fuzzysort from "fuzzysort"
import { firstBy } from "remeda"
import { storePath } from "@solidjs/signals"
import {
  createMemo,
  createEffect,
  flush,
  isPending,
  latest,
  onSettled,
  onCleanup,
  For,
  Show,
  createSignal,
  untrack,
} from "solid-js"
import { createStore } from "solid-js"
import { useSDK } from "@tui/context/sdk"
import { useSync } from "@tui/context/sync"
import { useTheme, selectedForeground } from "@tui/context/theme"
import { SplitBorder } from "@tui/component/border"
import { useCommandDialog } from "@tui/component/dialog-command"
import { scheduleMicrotaskTask } from "@tui/util/microtask"
import { findRenderableChild, isRenderableAlive } from "@tui/util/renderable-safety"
import { useTerminalDimensions } from "ax-tui/solid"
import { Agent } from "@/agent/agent"
import { Locale } from "@/util/locale"
import type { PromptInfo } from "./history"
import { useFrecency } from "./frecency"
import { createAbortableAsyncComputation } from "@tui/util/abortable-resource"
import {
  autocompleteOptionID,
  autocompletePopupPlacement,
  autocompleteSelectionScrollDelta,
} from "./autocomplete-scroll"
import {
  commandAutocompleteSuffix,
  MERGE_AND_SYNC_GITHUB,
  mergeTargetArgumentPrefix,
  mergeTargetBranchMatches,
} from "./autocomplete-command"
import { useKV } from "@tui/context/kv"
import { buildGlyphSet, detectNerdFontTerminal, NERD_FONT_KV_KEY, resolveNerdFontEnabled } from "@tui/ui/glyphs"
import { Flag } from "@/flag/flag"
import { stringWidth } from "@/bun/node-compat"
import {
  displayOffsetFromStringIndex,
  stringIndexFromDisplayOffset,
  stringIndicesFromDisplayOffsets,
} from "./prompt-helpers"

export type AutocompleteGroupEntry =
  | { type: "header"; label: string }
  | { type: "option"; option: AutocompleteOption; flatIndex: number }

export function insertGroupHeaders(opts: AutocompleteOption[]): AutocompleteGroupEntry[] {
  if (!opts.length) return []

  const entries: AutocompleteGroupEntry[] = []
  let lastGroup: string | undefined
  let flatIndex = 0
  for (const opt of opts) {
    if (opt.group && opt.group !== lastGroup) {
      entries.push({ type: "header", label: opt.group })
      lastGroup = opt.group
    }
    entries.push({ type: "option", option: opt, flatIndex })
    flatIndex++
  }
  return entries
}

export function removeLineRange(input: string) {
  const hashIndex = input.lastIndexOf("#")
  if (hashIndex === -1) return input
  const linePart = input.substring(hashIndex + 1)
  return /^(\d+)(?:-(\d*))?$/.test(linePart) ? input.substring(0, hashIndex) : input
}

export function extractLineRange(input: string) {
  const hashIndex = input.lastIndexOf("#")
  if (hashIndex === -1) {
    return { baseQuery: input }
  }

  const baseName = input.substring(0, hashIndex)
  const linePart = input.substring(hashIndex + 1)
  const lineMatch = linePart.match(/^(\d+)(?:-(\d*))?$/)

  if (!lineMatch) {
    return { baseQuery: input }
  }

  const startLine = Number(lineMatch[1])
  const endLine = lineMatch[2] && startLine < Number(lineMatch[2]) ? Number(lineMatch[2]) : undefined

  return {
    lineRange: {
      baseName,
      startLine,
      endLine,
    },
    baseQuery: baseName,
  }
}

export type AutocompleteRef = {
  onInput: (value: string) => void
  onKeyDown: (e: KeyEvent) => boolean
  hide: () => void
  visible: false | "@" | "/"
}

export type AutocompleteOption = {
  display: string
  value?: string
  aliases?: string[]
  disabled?: boolean
  description?: string
  isDirectory?: boolean
  onSelect?: () => void
  path?: string
  group?: string
  /** Client-side slash actions execute immediately and must not stay in the prompt draft. */
  clearPromptOnSelect?: boolean
}

const normalizeSlashAutocompleteQuery = (value: string): string =>
  removeLineRange(value).trim().replace(/^\//, "").toLowerCase()

// Ranking re-runs on every keystroke while the slash dropdown is open, but the
// option objects only change when the command registry is rebuilt, so their
// tokens are memoized per object. A WeakMap holds no strong references.
const slashTokenCache = new WeakMap<AutocompleteOption, string[]>()

const slashAutocompleteTokens = (option: AutocompleteOption): string[] => {
  const cached = slashTokenCache.get(option)
  if (cached) return cached
  const tokens = new Set<string>()
  const add = (value?: string) => {
    if (!value) return
    const token = value.trim().split(/\s+/)[0]?.replace(/^\//, "").toLowerCase()
    if (token) tokens.add(token)
  }

  add(option.value)
  add(option.display)
  for (const alias of option.aliases ?? []) add(alias)
  const result = [...tokens]
  slashTokenCache.set(option, result) // @scan-suppress lifecycle_scan - WeakMap does not retain discarded options.
  return result
}

export function rankSlashAutocompleteOptions(options: AutocompleteOption[], query: string): AutocompleteOption[] {
  const normalizedQuery = normalizeSlashAutocompleteQuery(query)
  if (!normalizedQuery) return options

  const ranked = options
    .map((option) => {
      const tokens = slashAutocompleteTokens(option)
      const description = option.description?.toLowerCase() ?? ""
      let rank = Number.POSITIVE_INFINITY

      if (tokens.some((token) => token === normalizedQuery)) rank = 0
      else if (tokens.some((token) => token.startsWith(normalizedQuery))) rank = 1
      else if (tokens.some((token) => token.includes(normalizedQuery))) rank = 2
      else if (description.includes(normalizedQuery)) rank = 3

      return { option, rank }
    })
    .filter((entry) => Number.isFinite(entry.rank))

  return ranked
    .sort((a, b) => a.rank - b.rank || a.option.display.trim().localeCompare(b.option.display.trim()))
    .map((entry) => entry.option)
}

export function shouldHideAutocompleteOnInput(input: {
  mode: "@" | "/"
  value: string
  triggerIndex: number
  cursorOffset: number
}): boolean {
  const { mode, value, triggerIndex, cursorOffset } = input

  // triggerIndex/cursorOffset are display-width offsets (buffer units);
  // convert before indexing the UTF-16 string so preceding wide (CJK/emoji)
  // characters don't shift the inspected range.
  if (cursorOffset <= triggerIndex) {
    // Textarea cursor state can lag the text mutation by one tick after
    // typing the trigger key. Keep the dropdown open if the trigger is now
    // present at the expected index; a later cursor refresh will settle it.
    const triggerStringIndex = stringIndexFromDisplayOffset(value, triggerIndex)
    return !(cursorOffset === triggerIndex && value.at(triggerStringIndex) === mode)
  }

  // This runs per keystroke while the dropdown is open; one walk yields both
  // indices instead of re-scanning the prefix up to the trigger.
  const [triggerStringIndex, cursorStringIndex] = stringIndicesFromDisplayOffsets(value, triggerIndex, cursorOffset)
  if (
    mode === "/" &&
    triggerStringIndex === 0 &&
    cursorStringIndex === value.length &&
    (mergeTargetArgumentPrefix(value)?.length ?? 0) > 0
  ) {
    return false
  }
  if (value.slice(triggerStringIndex, cursorStringIndex).match(/\s/)) return true
  if (mode === "/" && value.match(/^\S+\s+\S+\s*$/)) return true
  return false
}

export function shouldClearPromptForAutocompleteSelection(input: {
  visible: AutocompleteRef["visible"]
  option: Pick<AutocompleteOption, "clearPromptOnSelect"> | undefined
}): boolean {
  return input.visible === "/" && input.option?.clearPromptOnSelect === true
}

export function Autocomplete(props: {
  value: string
  sessionID?: string
  setPrompt: (input: (prompt: PromptInfo) => void) => void
  clearPrompt: () => void
  setExtmark: (partIndex: number, extmarkId: number) => void
  anchor: () => BoxRenderable
  input: () => TextareaRenderable
  ref: (ref: AutocompleteRef) => void
  fileStyleId: number
  agentStyleId: number
  promptPartTypeId: () => number
}) {
  const uiText = useLanguage().t

  const sdk = useSDK()
  const sync = useSync()
  const command = useCommandDialog()
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()
  const frecency = useFrecency()
  const kv = useKV()
  const glyphs = createMemo(() =>
    buildGlyphSet(
      resolveNerdFontEnabled({
        env: Flag.AX_CODE_NERD_FONT_ENV,
        kv: kv.get(NERD_FONT_KV_KEY),
        detected: detectNerdFontTerminal({
          termProgram: process.env["TERM_PROGRAM"],
          term: process.env["TERM"],
        }),
      }),
    ),
  )

  const [store, setStore] = createStore({
    index: 0,
    selected: 0,
    visible: false as AutocompleteRef["visible"],
    input: "keyboard" as "keyboard" | "mouse",
  })

  const [cursorTick, setCursorTick] = createSignal(0)

  // Arrow keys move the caret without closing the popup, so the token being
  // completed can continue past the caret. Replace through the token end, not
  // just to the caret, or its tail survives as a stray argument.
  function logicalCursorAtTokenEnd() {
    const input = props.input()
    const value = props.value
    let end = stringIndexFromDisplayOffset(value, input.cursorOffset)
    while (end < value.length && !/\s/.test(value[end]!)) end++
    input.cursorOffset = stringWidth(value.slice(0, end))
    return input.logicalCursor
  }

  const anchorMetrics = createMemo(() => {
    if (!store.visible) return { x: 0, y: 0, width: 0, globalY: 0, height: 1 }
    props.value
    cursorTick()
    dimensions()
    const anchor = props.anchor()
    const parent = anchor.parent
    const parentX = parent?.x ?? 0
    const parentY = parent?.y ?? 0

    return {
      x: anchor.x - parentX,
      y: anchor.y - parentY,
      width: anchor.width,
      globalY: anchor.y,
      height: anchor.height ?? 1,
    }
  })

  const filter = createMemo(() => {
    if (!store.visible) return
    // Track props.value to make memo reactive to text changes
    props.value // <- there surely is a better way to do this, like making .input() reactive
    cursorTick()

    const input = props.input()
    if (!isRenderableAlive(input)) return
    return input.getTextRange(store.index + 1, input.cursorOffset)
  })

  // filter() reads reactive props.value plus non-reactive cursor/text state.
  // On keypress those can be briefly out of sync, so filter() may return an empty/partial string.
  // Copy it into search in an effect because effects run after reactive updates have been rendered and painted
  // so the input has settled and all consumers read the same stable value.
  const [search, setSearch] = createSignal("", { ownedWrite: true })
  createEffect(filter, (next) => {
    setSearch(next ? next : "")
  })

  const fetchMergeTargetBranches = createAbortableAsyncComputation(async (_directory: string, signal) => {
    const result = await sdk.client.vcs.branches({}, { signal })
    return result.error ? [] : (result.data ?? [])
  })
  const mergeTargetBranches = createMemo<string[] | undefined>(
    (previous) => {
      const directory =
        store.visible === "/" && (mergeTargetArgumentPrefix(`/${search()}`)?.length ?? 0) > 0
          ? (sync.data.path.directory ?? ".")
          : false
      return directory === false ? [] : fetchMergeTargetBranches(directory, previous)
    },
    { loadingValue: undefined },
  )

  // When the filter changes due to how TUI works, the mousemove might still be triggered
  // via a synthetic event as the layout moves underneath the cursor. This is a workaround to make sure the input mode remains keyboard so
  // that the mouseover event doesn't trigger when filtering.
  createEffect(
    filter,
    () => {
      setStore(storePath("input", "keyboard"))
    },
    { defer: true },
  )

  function insertPart(text: string, part: PromptInfo["parts"][number]) {
    const input = props.input()
    const currentCursorOffset = input.cursorOffset

    // The native adapter replaces the completion token as one undoable edit
    // using AX's own Unicode width rules. Test doubles and any non-native
    // editor keep the manual range edit below.
    const request = input instanceof TextareaRenderable ? getEditorAutocompleteRequest(input) : undefined
    const charAfterCursor = request
      ? request.text.at(request.cursor)
      : props.value.at(stringIndexFromDisplayOffset(props.value, currentCursorOffset))
    const needsSpace = charAfterCursor !== " "
    const append = "@" + text + (needsSpace ? " " : "")

    const item = { label: text, insertText: append }
    if (request !== undefined) {
      const applied = applyEditorAutocomplete(
        input,
        {
          request,
          start: stringIndexFromDisplayOffset(request.text, store.index),
          end: request.cursor,
          items: [item],
        },
        item,
      )
      // A selected range or a stale snapshot is declined by the adapter; do
      // not fall back to a manual edit that would bypass that guard.
      if (!applied) return
    } else {
      input.cursorOffset = store.index
      const startCursor = input.logicalCursor
      input.cursorOffset = currentCursorOffset
      const endCursor = input.logicalCursor

      input.deleteRange(startCursor.row, startCursor.col, endCursor.row, endCursor.col)
      input.insertText(append)
    }

    const virtualText = "@" + text
    const extmarkStart = store.index
    const extmarkEnd = extmarkStart + stringWidth(virtualText)

    const styleId = part.type === "file" ? props.fileStyleId : part.type === "agent" ? props.agentStyleId : undefined

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId,
      typeId: props.promptPartTypeId(),
    })

    props.setPrompt((draft) => {
      if (part.type === "file") {
        const existingIndex = draft.parts.findIndex((p) => p.type === "file" && "url" in p && p.url === part.url)
        if (existingIndex !== -1) {
          const existing = draft.parts[existingIndex]
          if (
            part.source?.text &&
            existing &&
            "source" in existing &&
            existing.source &&
            "text" in existing.source &&
            existing.source.text
          ) {
            existing.source.text.start = extmarkStart
            existing.source.text.end = extmarkEnd
            existing.source.text.value = virtualText
          }
          return
        }
      }

      if (part.type === "file" && part.source?.text) {
        part.source.text.start = extmarkStart
        part.source.text.end = extmarkEnd
        part.source.text.value = virtualText
      } else if (part.type === "agent" && part.source) {
        part.source.start = extmarkStart
        part.source.end = extmarkEnd
        part.source.value = virtualText
      }
      const partIndex = draft.parts.length
      draft.parts.push(part)
      props.setExtmark(partIndex, extmarkId)
    })

    if (part.type === "file" && part.source && part.source.type === "file") {
      frecency.updateFrecency(part.source.path)
    }
  }

  const fetchFiles = createAbortableAsyncComputation(async (query: string, signal) => {
    if (!store.visible || store.visible === "/") return []

    const { lineRange, baseQuery } = extractLineRange(query ?? "")

    // Snapshot the search directory before the request goes out: sync.data
    // is a live, app-wide signal that a workspace/session switch mid-flight
    // would mutate. The results below came from *this* directory (baked
    // into the request), so path/url construction must anchor on the same
    // value — reading the signal fresh after the await could resolve
    // against a directory the user has already navigated away from.
    const baseDir = (sync.data.path.directory || process.cwd()).replace(/\/+$/, "")
    const glyphState = glyphs()
    const anchor = props.anchor()

    // Get files from SDK
    const result = await sdk.client.find.files(
      {
        query: baseQuery,
        limit: 100,
      },
      { signal },
    )

    const options: AutocompleteOption[] = []

    // Add file options
    if (!result.error && result.data) {
      const sortedFiles = untrack(() =>
        result.data.sort((a, b) => {
          const aScore = frecency.getFrecency(a)
          const bScore = frecency.getFrecency(b)
          if (aScore !== bScore) return bScore - aScore
          const aDepth = a.split("/").length
          const bDepth = b.split("/").length
          if (aDepth !== bDepth) return aDepth - bDepth
          return a.localeCompare(b)
        }),
      )

      // When nerd-font glyphs are prepended (icon + 2 spaces = 3 cols)
      // shrink the truncation budget to keep rows from overflowing the
      // popup width.
      const glyphReserve = glyphState.enabled ? 3 : 0
      const width = anchor.width - 4 - glyphReserve
      options.push(
        ...sortedFiles.map((item): AutocompleteOption => {
          const fullPath = `${baseDir}/${item}`
          const urlObj = pathToFileURL(fullPath)
          let filename = item
          if (lineRange && !item.endsWith("/")) {
            filename = `${item}#${lineRange.startLine}${lineRange.endLine ? `-${lineRange.endLine}` : ""}`
            urlObj.searchParams.set("start", String(lineRange.startLine))
            if (lineRange.endLine !== undefined) {
              urlObj.searchParams.set("end", String(lineRange.endLine))
            }
          }
          const url = urlObj.href

          const isDir = item.endsWith("/")
          const glyph = glyphState.enabled ? (isDir ? glyphState.folder() : glyphState.fileType(item)) : ""
          const displayPath = Locale.truncateMiddle(filename, width)
          return {
            display: glyph ? `${glyph}  ${displayPath}` : displayPath,
            value: filename,
            isDirectory: isDir,
            path: item,
            group: "Files",
            onSelect: () => {
              insertPart(filename, {
                type: "file",
                mime: "text/plain",
                filename,
                url,
                source: {
                  type: "file",
                  text: {
                    start: 0,
                    end: 0,
                    value: "",
                  },
                  path: item,
                },
              })
            },
          }
        }),
      )
    }

    return options
  })
  // Opening `@` with an empty query must fetch the file list even though
  // `search()` stays ""; include visibility in the source so `false` -> "@"
  // triggers a load.
  const files = createMemo<AutocompleteOption[] | undefined>(
    (previous) => (store.visible === "@" ? fetchFiles(search(), previous) : []),
    { loadingValue: [] },
  )

  const mcpResources = createMemo(() => {
    if (!store.visible || store.visible === "/") return []

    const options: AutocompleteOption[] = []
    const width = props.anchor().width - 4

    for (const res of Object.values(sync.data.mcp_resource)) {
      const text = `${res.name} (${res.uri})`
      options.push({
        display: Locale.truncateMiddle(text, width),
        value: text,
        description: res.description,
        group: "Resources",
        onSelect: () => {
          insertPart(res.name, {
            type: "file",
            mime: res.mimeType ?? "text/plain",
            filename: res.name,
            url: res.uri,
            source: {
              type: "resource",
              text: {
                start: 0,
                end: 0,
                value: "",
              },
              clientName: res.client,
              uri: res.uri,
            },
          })
        },
      })
    }

    return options
  })

  const agents = createMemo(() => {
    const agents = sync.data.agent
    return agents
      .filter((agent) => {
        const tier = Agent.resolveTier(agent)
        return tier === "subagent" || tier === "specialist"
      })
      .map(
        (agent): AutocompleteOption => ({
          display: "@" + (agent.displayName ?? agent.name),
          description: uiText("ui.invokeSubagent"),
          group: "Subagents",
          onSelect: () => {
            insertPart(agent.name, {
              type: "agent",
              name: agent.name,
              source: {
                start: 0,
                end: 0,
                value: "",
              },
            })
          },
        }),
      )
  })

  const commands = createMemo((): AutocompleteOption[] => {
    const clientSlashes = command.slashes().map((slash) => ({
      ...slash,
      clearPromptOnSelect: true,
    }))
    const results: AutocompleteOption[] = [...clientSlashes]
    // Builtin server-side prompt commands that should appear in "/" autocomplete.
    // Keep in sync with Command.Default in packages/ax-code/src/command/index.ts.
    // Client-only slashes (e.g. /model, /sessions) are registered separately via command.slashes().
    const defaultCommandSlashAllowlist = new Set([
      "init",
      "review",
      "plan",
      "debug",
      "goal",
      "council",
      "arena",
      "mode",
      "verified-fix",
      MERGE_AND_SYNC_GITHUB,
    ])

    // Collect slash names already registered client-side so we skip duplicates
    // from the server list. A duplicate would show two identical suggestions
    // with different onSelect behaviour: the client-side one triggers the
    // command action directly (e.g. open provider dialog), while the
    // server-side one only inserts text — and the trailing space it adds
    // causes slashHasArguments to be true, bypassing the client-side slash
    // dispatch and sending the command to the server instead.
    const clientSlashNames = new Set(
      clientSlashes.flatMap((s) => {
        const name = s.display.trim().replace(/^\//, "").split(/\s/)[0]
        return name ? [name] : []
      }),
    )

    for (const serverCommand of sync.data.command) {
      if (serverCommand.source === "command" && !defaultCommandSlashAllowlist.has(serverCommand.name)) continue
      if (clientSlashNames.has(serverCommand.name)) continue
      const label = commandAutocompleteSuffix(serverCommand)
      results.push({
        display: "/" + serverCommand.name + label,
        description: serverCommand.argumentHint
          ? `${serverCommand.argumentHint} — ${serverCommand.description ?? ""}`.trim()
          : serverCommand.description,
        onSelect: () => {
          const newText = "/" + serverCommand.name + " "
          const cursor = logicalCursorAtTokenEnd()
          props.input().deleteRange(0, 0, cursor.row, cursor.col)
          props.input().insertText(newText)
          props.input().cursorOffset = stringWidth(newText)
        },
      })
    }

    results.sort((a, b) => a.display.localeCompare(b.display))

    const max = firstBy(results, [(x) => x.display.length, "desc"])?.display.length
    if (!max) return results
    return results.map((item) => ({
      ...item,
      display: item.display.padEnd(max + 4),
    }))
  })

  // ADR-236: static autocomplete entries for the new prompt reference forms.
  // Each option inserts a prefix into the prompt; the user fills in the rest
  // (path, range, URL, …) and the parser in prompt-reference-parser.ts picks
  // it up on submit. No new search round-trip is needed because the list is
  // small and constant.
  const referenceOptions = createMemo<AutocompleteOption[]>(() => {
    // The parent assigns the anchor ref after this component is created.
    if (store.visible !== "@") return []
    const width = anchorMetrics().width - 4
    const insertPrefix = (prefix: string) => () => {
      const input = props.input()
      const currentCursorOffset = input.cursorOffset

      // `@` may be triggered mid-line, so replace only the token between the
      // trigger and the cursor — not everything from the buffer start.
      input.cursorOffset = store.index
      const startCursor = input.logicalCursor
      input.cursorOffset = currentCursorOffset
      const endCursor = input.logicalCursor

      input.deleteRange(startCursor.row, startCursor.col, endCursor.row, endCursor.col)
      input.insertText(prefix)
      input.cursorOffset = store.index + stringWidth(prefix)
    }
    const options: AutocompleteOption[] = [
      {
        display: Locale.truncateMiddle("@diff", width),
        description: "Unstaged working-tree diff",
        group: "References",
        onSelect: insertPrefix("@diff "),
      },
      {
        display: Locale.truncateMiddle("@staged", width),
        description: "Staged (index) diff",
        group: "References",
        onSelect: insertPrefix("@staged "),
      },
      {
        display: Locale.truncateMiddle("@git:N", width),
        description: "Last N commit patches (N at most 10)",
        group: "References",
        onSelect: insertPrefix("@git:"),
      },
      {
        display: Locale.truncateMiddle("@file:…:start-end", width),
        description: "Lines start–end of a file",
        group: "References",
        onSelect: insertPrefix("@file:"),
      },
      {
        display: Locale.truncateMiddle("@url:https://…", width),
        description: "Fetch a URL (SSRF-pinned)",
        group: "References",
        onSelect: insertPrefix("@url:"),
      },
    ]
    return options
  })

  const options = createMemo((prev: AutocompleteOption[] | undefined) => {
    // Hidden, the search still tracks every prompt keystroke; nothing reads
    // the result until the popup opens.
    if (!store.visible) return []
    const filesValue = latest(files)
    const agentsValue = agents()
    const commandsValue = commands()
    const refsValue = referenceOptions()

    const mixed: AutocompleteOption[] =
      store.visible === "@"
        ? [...(filesValue || []), ...mcpResources(), ...agentsValue, ...refsValue]
        : [...commandsValue]

    const searchValue = search()

    if (store.visible === "/") {
      const branchPrefix = mergeTargetArgumentPrefix(`/${searchValue}`)
      if (branchPrefix !== undefined && branchPrefix.length > 0) {
        return mergeTargetBranchMatches(latest(mergeTargetBranches) ?? [], branchPrefix).map(
          (branch): AutocompleteOption => ({
            display: branch,
            description: "Local Git branch",
            onSelect: () => {
              const input = props.input()
              const cursor = logicalCursorAtTokenEnd()
              input.deleteRange(0, 0, cursor.row, cursor.col)
              const text = `/${MERGE_AND_SYNC_GITHUB} ${branch} `
              input.insertText(text)
              input.cursorOffset = stringWidth(text)
            },
          }),
        )
      }
    }

    if (!searchValue) {
      return mixed
    }

    if (isPending(files) && prev && prev.length > 0) {
      return prev
    }

    if (store.visible === "/") {
      return rankSlashAutocompleteOptions(mixed, searchValue).slice(0, 10)
    }

    const result = fuzzysort.go(removeLineRange(searchValue), mixed, {
      keys: [
        (obj) => removeLineRange((obj.value ?? obj.display).trimEnd()),
        "description",
        (obj) => obj.aliases?.join(" ") ?? "",
      ],
      limit: 10,
      scoreFn: (objResults) => {
        const displayResult = objResults[0]
        let score = objResults.score
        if (displayResult && displayResult.target.startsWith(store.visible + searchValue)) {
          score *= 2
        }
        const frecencyScore = objResults.obj.path ? frecency.getFrecency(objResults.obj.path) : 0
        return score * (1 + frecencyScore)
      },
    })

    return result.map((arr) => arr.obj)
  })

  createEffect(
    () => ({ query: filter(), options: options() }),
    () => {
      // File requests can replace the visible results without changing the query.
      // A position from the old list must not select a different or missing result.
      setStore(storePath("selected", 0))
    },
    { defer: true },
  )

  function move(direction: -1 | 1) {
    if (!store.visible) return
    if (!options().length) return
    let next = store.selected + direction
    if (next < 0) next = options().length - 1
    if (next >= options().length) next = 0
    moveTo(next)
  }

  function moveTo(next: number) {
    setStore(storePath("selected", next))
    if (!scroll) return
    const target = findRenderableChild<{ id?: string; y: number }>(
      scroll,
      (child) => child.id === autocompleteOptionID(next),
      {
        name: "autocomplete-option-target",
      },
    )
    const scrollDelta = autocompleteSelectionScrollDelta({
      selectedIndex: next,
      viewportY: scroll.y,
      viewportHeight: scroll.height,
      targetY: target?.y,
      scrollOffset,
    })
    if (scrollDelta !== 0) {
      scroll.scrollBy(scrollDelta)
      scrollOffset = Math.max(0, scrollOffset + scrollDelta)
      if (next === 0) scroll.scrollTo(0)
    }
    if (next === 0) scrollOffset = 0
  }

  function select() {
    const selected = options()[store.selected]
    if (!selected) {
      hide()
      return false
    }
    const visible = store.visible
    hide()
    if (shouldClearPromptForAutocompleteSelection({ visible, option: selected })) props.clearPrompt()
    selected.onSelect?.()
    return true
  }

  function expandDirectory() {
    const selected = options()[store.selected]
    if (!selected) return

    const input = props.input()
    const currentCursorOffset = input.cursorOffset

    const rawPath = selected.path ?? selected.value ?? selected.display
    const path = rawPath.trimEnd().replace(/^@/, "")

    input.cursorOffset = store.index
    const startCursor = input.logicalCursor
    input.cursorOffset = currentCursorOffset
    const endCursor = input.logicalCursor

    input.deleteRange(startCursor.row, startCursor.col, endCursor.row, endCursor.col)
    input.insertText("@" + path)

    setStore(storePath("selected", 0))
  }

  function show(mode: "@" | "/") {
    // Transition-guard: keybinds() suspends global keybinds on every show and
    // resumes on every hide, so both must be no-ops unless visibility actually
    // changes — otherwise the suspend count in dialog-command drifts.
    if (store.visible) return
    command.keybinds(false)
    scrollOffset = 0
    scroll?.scrollTo(0)
    setStore((draft) => {
      Object.assign(draft, {
        visible: mode,
        index: props.input().cursorOffset,
      })
    })
    flush()
  }

  function refreshCursorAfterKey() {
    scheduleMicrotaskTask(
      () => {
        setCursorTick((tick) => tick + 1)
      },
      {
        name: "autocomplete-cursor-refresh",
      },
    )
  }

  function hide() {
    // Hiding autocomplete must not mutate prompt text. Slash command input can
    // become temporarily non-autocompleteable while the user is typing
    // arguments, and clearing here made "/" look broken when event ordering
    // caused an early hide.
    // Transition-guard mirrors show(): hide() also runs when the dropdown was
    // never visible (paste/image insert sync calls it unconditionally), and an
    // unmatched resume would push the keybind suspend count negative.
    if (!store.visible) return
    command.keybinds(true)
    setStore(storePath("visible", false))
    flush()
  }

  // If the Prompt unmounts while the dropdown is still open (route change
  // mid-autocomplete), release the keybind suspension show() took out —
  // otherwise every global keybind stays dead for the rest of the session.
  onCleanup(() => {
    if (store.visible) command.keybinds(true)
  })

  onSettled(() => {
    props.ref({
      get visible() {
        return store.visible
      },
      hide,
      onInput(value) {
        if (store.visible) {
          if (
            shouldHideAutocompleteOnInput({
              mode: store.visible,
              value,
              triggerIndex: store.index,
              cursorOffset: props.input().cursorOffset,
            })
          ) {
            hide()
          }
          flush()
          return
        }

        // Check if autocomplete should reopen (e.g., after backspace deleted a space)
        const offset = props.input().cursorOffset
        if (offset === 0) return
        // No trigger can exist unless the buffer starts with "/" or contains
        // an "@" somewhere before the cursor. One native scan replaces the
        // per-keystroke display-offset walk, slices, and regex passes below
        // for ordinary typing; when either byte is present the checks run
        // exactly as before.
        if (!value.startsWith("/") && !value.includes("@")) return
        // cursorOffset is a display-width offset; convert before slicing the
        // UTF-16 string so preceding wide (CJK/emoji) characters don't shift
        // the range.
        const cursorStringIndex = stringIndexFromDisplayOffset(value, offset)

        // Check for "/" at position 0 - reopen slash commands
        if (
          value.startsWith("/") &&
          (!value.slice(0, cursorStringIndex).match(/\s/) ||
            (cursorStringIndex === value.length && (mergeTargetArgumentPrefix(value)?.length ?? 0) > 0))
        ) {
          show("/")
          setStore(storePath("index", 0))
          return
        }

        // Check for "@" trigger - find the nearest "@" before cursor with no whitespace between
        const text = value.slice(0, cursorStringIndex)
        const idx = text.lastIndexOf("@")
        if (idx === -1) return

        const between = text.slice(idx)
        const before = idx === 0 ? undefined : value[idx - 1]
        if ((before === undefined || /\s/.test(before)) && !between.match(/\s/)) {
          show("@")
          // store.index is consumed as a display-width offset (filter(),
          // insertPart's deleteRange) — convert the UTF-16 index back.
          setStore(storePath("index", displayOffsetFromStringIndex(value, idx)))
        }
      },
      onKeyDown(e: KeyEvent) {
        if (store.visible) {
          const name = e.name?.toLowerCase()
          const ctrlOnly = e.ctrl && !e.meta && !e.shift
          const isNavUp = name === "up" || (ctrlOnly && name === "p")
          const isNavDown = name === "down" || (ctrlOnly && name === "n")

          if (isNavUp) {
            setStore(storePath("input", "keyboard"))
            move(-1)
            e.preventDefault()
            return true
          }
          if (isNavDown) {
            setStore(storePath("input", "keyboard"))
            move(1)
            e.preventDefault()
            return true
          }
          if (name === "escape") {
            hide()
            e.preventDefault()
            return true
          }
          if (name === "return" || name === "enter" || name === "linefeed" || name === "kpenter") {
            if (!select()) return false
            e.preventDefault()
            return true
          }
          if (name === "tab") {
            const selected = options()[store.selected]
            if (selected?.isDirectory) {
              expandDirectory()
            } else {
              select()
            }
            e.preventDefault()
            return true
          }
          refreshCursorAfterKey()
        }
        if (!store.visible) {
          if (e.name === "@") {
            const cursorOffset = props.input().cursorOffset
            const charBeforeCursor =
              cursorOffset === 0 ? undefined : props.input().getTextRange(cursorOffset - 1, cursorOffset)
            const canTrigger = charBeforeCursor === undefined || charBeforeCursor === "" || /\s/.test(charBeforeCursor)
            if (canTrigger) {
              show("@")
              refreshCursorAfterKey()
              return false
            }
          }

          if (e.name === "/") {
            if (props.input().cursorOffset === 0) {
              show("/")
              refreshCursorAfterKey()
              return false
            }
          }
        }
        return false
      },
    })
  })

  // Rows render only while the popup is open: hidden, `options()` is the whole
  // command list and is rebuilt whenever a command registration changes, and
  // every rebuild would recreate (and, in a hidden subtree, never lay out) one
  // renderable per command.
  const optionsWithGroupHeaders = createMemo(() => (store.visible ? insertGroupHeaders(options()) : []))

  const desired = createMemo(() => {
    const count = optionsWithGroupHeaders().length || 1
    return Math.min(14, count)
  })

  const placement = createMemo(() => {
    const metrics = anchorMetrics()
    return autocompletePopupPlacement({
      desiredHeight: desired(),
      anchorLocalY: metrics.y,
      anchorGlobalY: metrics.globalY,
      anchorHeight: metrics.height,
      terminalHeight: dimensions().height,
    })
  })

  let scroll: ScrollBoxRenderable
  let scrollOffset = 0

  return (
    <box
      visible={store.visible !== false && placement().height > 0}
      position="absolute"
      top={placement().top}
      left={anchorMetrics().x}
      width={anchorMetrics().width}
      zIndex={100}
      {...SplitBorder}
      borderColor={theme.border}
    >
      <scrollbox
        ref={(r: ScrollBoxRenderable) => (scroll = r)}
        backgroundColor={theme.backgroundMenu}
        height={placement().height}
        scrollbarOptions={{ visible: false }}
      >
        <For
          each={optionsWithGroupHeaders()}
          fallback={
            <box paddingLeft={1} paddingRight={1}>
              <text fg={theme.textMuted}>{uiText("ui.noMatchingItems")}</text>
            </box>
          }
        >
          {(entry, index) => {
            if (entry.type === "header") {
              return (
                <box paddingLeft={1} paddingRight={1} paddingTop={index() > 0 ? 1 : 0} flexShrink={0}>
                  <text fg={theme.textMuted}>{entry.label}</text>
                </box>
              )
            }
            const option = entry.option
            const optIndex = entry.flatIndex
            return (
              <box
                id={autocompleteOptionID(optIndex)}
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={optIndex === store.selected ? theme.primary : undefined}
                flexDirection="row"
                width="100%"
                flexShrink={0}
                onMouseMove={() => {
                  setStore(storePath("input", "mouse"))
                }}
                onMouseOver={() => {
                  if (store.input !== "mouse") return
                  moveTo(optIndex)
                }}
                onMouseDown={() => {
                  setStore(storePath("input", "mouse"))
                  moveTo(optIndex)
                }}
                onMouseUp={() => select()}
              >
                <text fg={optIndex === store.selected ? selectedForeground(theme) : theme.text} flexShrink={0}>
                  {option.display}
                </text>
                <Show when={option.description}>
                  <text
                    fg={optIndex === store.selected ? selectedForeground(theme) : theme.textMuted}
                    wrapMode="none"
                    flexGrow={1}
                  >
                    {option.description}
                  </text>
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
    </box>
  )
}
