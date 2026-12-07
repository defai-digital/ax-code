import { storePath } from "@solidjs/signals"
import { createStore, reconcile } from "solid-js"
import { toggleMcpServer } from "./mcp-toggle"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import path from "path"
import { Global } from "@/global"
import { iife } from "@/util/iife"
import { createSimpleContext } from "./helper"
import { useToast } from "../ui/toast"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import {
  providerModelEquals,
  providerModelKey,
  providerModelList,
  type ProviderModelKeyInput,
} from "@/provider/model-key"
import { useArgs } from "./args"
import { useSDK } from "./sdk"
import { useRoute } from "./route"
import { RGBA } from "ax-tui"
import { Filesystem } from "@/util/filesystem"
import { optionalStateErrorMessage, shouldSurfaceOptionalStateError } from "@tui/util/optional-state"
import {
  agentIcon,
  AGENT_COLOR_THEME_KEYS,
  applyExplicitModelPreference,
  cycleRecentModel,
  hasSessionModelPreference,
  modelIdentity,
  modelPreferenceStatus as resolveModelPreferenceStatus,
  normalizeModelOverrides,
  normalizeSessionModelPreferences,
  normalizeModelVariantStore,
  normalizeRecentModels,
  pruneModelPreferences,
  pruneSessionModelPreferences,
  rememberSessionModelPreference,
  resolveCurrentModelPreference,
  resolvePinnedModelPreference,
  sessionModelPreference,
  solidStoreRecordPatch,
  rememberRecentModel as rememberRecentModelEntry,
  resolveCurrentAgent,
  defaultVisibleAgentName,
  parseConfiguredModel,
  type ModelPreferenceStatus,
  type SessionModelPreferenceStore,
} from "./local-util"
import { Log } from "@/util/log"
import { modelDisplayInfo } from "@tui/component/model-vision-label"
import { pickImplicitDefaultModel } from "@/provider/implicit-default"
import { readOptionalJsonState } from "@tui/util/optional-json-state"

const log = Log.create({ service: "tui.local" })

export const { use: useLocal, provider: LocalProvider } = createSimpleContext({
  name: "Local",
  init: () => {
    const sync = useSync()
    const sdk = useSDK()
    const toast = useToast()

    function modelPreferenceStatus(model: { providerID: string; modelID: string }): ModelPreferenceStatus {
      return resolveModelPreferenceStatus(sync.data.provider, model)
    }

    function isModelValid(model: { providerID: string; modelID: string }) {
      return modelPreferenceStatus(model) === "valid"
    }

    // Check availability without relocating the selected provider/model pair.
    function resolvePin(model: { providerID: string; modelID: string } | undefined) {
      if (!model) return undefined
      return resolvePinnedModelPreference(sync.data.provider, model)
    }

    const agent = iife(() => {
      const coreAgents = createMemo(() => sync.data.agent.filter((x) => Agent.resolveTier(x) === "core"))
      const agents = createMemo(() =>
        sync.data.agent.filter((x) => {
          const t = Agent.resolveTier(x)
          return t === "core" || t === "specialist"
        }),
      )
      const visibleAgents = createMemo(() => sync.data.agent.filter((x) => Agent.resolveTier(x) !== "internal"))
      const [agentStore, setAgentStore] = createStore<{
        current: string
      }>({
        current: agents()[0]?.name ?? "",
      })
      const { theme } = useTheme()
      const colors = createMemo(() => AGENT_COLOR_THEME_KEYS.map((key) => theme[key]))
      return {
        list() {
          return agents()
        },
        current() {
          return resolveCurrentAgent(agents(), agentStore.current)
        },
        set(name: string) {
          if (agents().length === 0) {
            setAgentStore(storePath("current", name))
            return
          }
          if (!agents().some((x) => x.name === name))
            return toast.show({
              variant: "warning",
              message: `Agent not found: ${name}`,
              duration: 3000,
            })
          setAgentStore(storePath("current", name))
        },
        resetToDefault() {
          const name = defaultVisibleAgentName(agents(), sync.data.config.default_agent)
          if (!name) return
          setAgentStore(storePath("current", name))
        },
        move(direction: 1 | -1) {
          ;(() => {
            const list = coreAgents()
            if (list.length === 0) return
            // Use the resolved current name so cycling stays in sync with what
            // the user sees — `agentStore.current` may be empty before sync data
            // loads, or hold a specialist name (not in `list`).
            const currentName = resolveCurrentAgent(agents(), agentStore.current).name
            const idx = list.findIndex((x) => x.name === currentName)
            let next = idx === -1 ? (direction === 1 ? 0 : list.length - 1) : idx + direction
            if (next < 0) next = list.length - 1
            if (next >= list.length) next = 0
            const value = list[next]
            setAgentStore(storePath("current", value.name))
          })()
        },
        color(name: string) {
          const index = visibleAgents().findIndex((x) => x.name === name)
          if (index === -1) return colors()[0]
          const agent = visibleAgents()[index]

          if (agent?.color) {
            const color = agent.color
            if (color.startsWith("#")) return RGBA.fromHex(color)
            // already validated by config, just satisfying TS here
            return theme[color as keyof typeof theme] as RGBA
          }
          return colors()[index % colors().length]
        },
        icon(name: string) {
          return agentIcon(name)
        },
      }
    })

    const model = iife(() => {
      const [modelStore, setModelStore] = createStore<{
        ready: boolean
        model: Record<
          string,
          {
            providerID: string
            modelID: string
          }
        >
        recent: {
          providerID: string
          modelID: string
        }[]
        favorite: {
          providerID: string
          modelID: string
        }[]
        variant: Record<string, string | undefined>
      }>({
        ready: false,
        model: {},
        recent: [],
        favorite: [],
        variant: {},
      })
      const [sessionModels, setSessionModels] = createSignal<SessionModelPreferenceStore>({})
      const route = useRoute()

      const filePath = path.join(Global.Path.state, "model.json")
      const state = {
        pending: false,
        saveWarningShown: false,
        persistenceBlocked: false,
      }

      function rememberRecentModel(model: ProviderModelKeyInput) {
        setModelStore(storePath("recent", rememberRecentModelEntry(modelStore.recent, model)))
      }

      function activeSessionID() {
        return route.data.type === "session" ? route.data.sessionID : undefined
      }

      function rememberSessionModel(sessionID: string, model: ProviderModelKeyInput, agentName?: string) {
        const current = sessionModels()
        const next = rememberSessionModelPreference(current, sessionID, agentName, model)
        if (next === current) return false
        setSessionModels(next)
        return true
      }

      function setUserModel(agentName: string, model: ProviderModelKeyInput) {
        // A user pick (dialog, cycle, favorite) outranks the CLI startup pin.
        setStartupModel(undefined)
        const applied = applyExplicitModelPreference(
          sessionModels(),
          modelStore.model,
          activeSessionID(),
          agentName,
          model,
        )
        if (applied.sessions !== sessionModels()) setSessionModels(applied.sessions)
        if (applied.global !== modelStore.model) {
          setModelStore(storePath("model", solidStoreRecordPatch(modelStore.model, applied.global)))
        }
      }

      function variantPreferenceStatus(
        model: ProviderModelKeyInput,
        variant: string | undefined,
      ): ModelPreferenceStatus {
        const status = modelPreferenceStatus(model)
        if (status !== "valid") return status
        if (variant === undefined) return "valid"
        const provider = sync.data.provider.find((x) => x.id === model.providerID)
        const variants = provider?.models[model.modelID]?.variants
        return variants && Object.hasOwn(variants, variant) ? "valid" : "invalid"
      }

      function isVariantValid(model: ProviderModelKeyInput, variant: string | undefined) {
        return variantPreferenceStatus(model, variant) === "valid"
      }

      function save() {
        if (state.persistenceBlocked) {
          state.pending = true
          return
        }
        if (!modelStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void Filesystem.writeJson(filePath, {
          model: modelStore.model,
          session: sessionModels(),
          recent: modelStore.recent,
          favorite: modelStore.favorite,
          variant: modelStore.variant,
        })
          .then(() => {
            state.saveWarningShown = false
          })
          .catch((error) => {
            state.pending = true
            if (state.saveWarningShown) return
            state.saveWarningShown = true
            log.warn("failed to persist local model preferences", { filePath, error })
            if (!shouldSurfaceOptionalStateError(error)) return
            toast.show({
              message: optionalStateErrorMessage(error, "Failed to save model preferences"),
              variant: "warning",
              duration: 3000,
            })
          })
      }

      readOptionalJsonState<any>(filePath)
        .then((result) => {
          if (result.status === "missing") return
          if (result.status === "invalid") {
            state.persistenceBlocked = true
            log.warn("failed to load local model preferences; persistence disabled to avoid overwriting state", {
              filePath,
              error: result.error,
            })
            if (shouldSurfaceOptionalStateError(result.error)) {
              toast.show({
                message: optionalStateErrorMessage(result.error, "Failed to load model preferences"),
                variant: "warning",
                duration: 3000,
              })
            }
            return
          }
          setModelStore(storePath("model", normalizeModelOverrides(result.value?.model)))
          setSessionModels(normalizeSessionModelPreferences(result.value?.session))
          setModelStore(storePath("recent", normalizeRecentModels(result.value?.recent)))
          setModelStore(storePath("favorite", providerModelList(result.value?.favorite)))
          setModelStore(storePath("variant", normalizeModelVariantStore(result.value?.variant)))
        })
        .finally(() => {
          setModelStore(storePath("ready", true))
          if (state.pending) save()
        })

      const args = useArgs()

      // `--model` is a startup pin for this run. Parse it exactly once: a
      // malformed value reports one warning and leaves no override behind.
      function parseStartupModel(): ProviderModelKeyInput | undefined {
        if (!args.model) return undefined
        try {
          return Provider.parseModel(args.model)
        } catch {
          toast.show({ variant: "warning", message: `Invalid model format: ${args.model}`, duration: 3000 })
          return undefined
        }
      }

      const [startupModel, setStartupModel] = createSignal(parseStartupModel())

      // Remember the startup pin in recents once the persisted store is ready.
      // This is not a preference: it never writes a session, global, or agent
      // entry and does not wait for provider/agent/session readiness. If the
      // user already changed the model, `setUserModel` cleared the signal and
      // there is nothing to record.
      let startupModelRemembered = false
      createEffect(
        () => modelStore.ready,
        (ready) => {
          if (startupModelRemembered || !ready) return
          startupModelRemembered = true
          untrack(() => {
            const startup = startupModel()
            if (!startup) return
            rememberRecentModel(startup)
            save()
          })
        },
      )

      const fallbackModel = createMemo(() => {
        const configured = parseConfiguredModel(sync.data.config.model, Provider.parseModel)
        if (configured) return configured
        // Persisted preferences load asynchronously. Resolving the implicit
        // catalog default before they arrive would briefly show — and, on an
        // early submit, send with — a provider the user never chose.
        if (!modelStore.ready) return undefined
        if (modelStore.recent[0]) return modelStore.recent[0]

        const implicit = pickImplicitDefaultModel(sync.data.provider)
        if (!implicit) return undefined
        return {
          providerID: implicit.providerID,
          modelID: implicit.modelID,
        }
      })

      const currentModel = createMemo(() => {
        const a = agent.current()
        const sessionID = activeSessionID()
        return resolveCurrentModelPreference({
          session: sessionModelPreference(sessionModels(), sessionID, a.name),
          override: modelStore.model[a.name],
          agent: a.model,
          startup: startupModel(),
          fallback: fallbackModel(),
        })
      })

      // Re-validate stored model preferences when providers finish loading.
      // Non-valid preferences are mapped to "unknown", which keepOrMigrate
      // retains: a provider that is temporarily absent (still discovering,
      // briefly disconnected) must not eat the user's pick. Only structurally
      // malformed entries, duplicates, and variants that resolve invalid are
      // pruned here.
      createEffect(
        () => ({
          loaded: sync.data.provider_loaded,
          providers: sync.data.provider,
          model: modelStore.model,
          recent: modelStore.recent,
          favorite: modelStore.favorite,
          variant: modelStore.variant,
          sessions: sessionModels(),
        }),
        ({ loaded, model, recent, favorite, variant, sessions }) => {
          if (!loaded) return
          const pruned = pruneModelPreferences(
            { model, recent, favorite, variant },
            (model) => (modelPreferenceStatus(model) === "valid" ? "valid" : "unknown"),
            variantPreferenceStatus,
          )
          const prunedSessions = pruneSessionModelPreferences(sessions, (model) =>
            modelPreferenceStatus(model) === "valid" ? "valid" : "unknown",
          )
          if (pruned.changed || prunedSessions.changed) {
            for (const agentName of Object.keys(model)) {
              if (Object.hasOwn(pruned.model, agentName)) continue
              const storedModel = model[agentName]
              log.info("dropping unusable model override after providers loaded", {
                agentName,
                providerID: storedModel?.providerID,
                modelID: storedModel?.modelID,
              })
            }
            log.info("pruned stored model preferences after providers loaded", {
              modelBefore: Object.keys(model).length,
              modelAfter: Object.keys(pruned.model).length,
              recentBefore: recent.length,
              recentAfter: pruned.recent.length,
              favoriteBefore: favorite.length,
              favoriteAfter: pruned.favorite.length,
              sessionBefore: Object.keys(sessions).length,
              sessionAfter: Object.keys(prunedSessions.value).length,
            })
            setModelStore(storePath("model", solidStoreRecordPatch(model, pruned.model)))
            setSessionModels(prunedSessions.value)
            setModelStore(storePath("recent", pruned.recent))
            setModelStore(storePath("favorite", pruned.favorite))
            setModelStore(storePath("variant", solidStoreRecordPatch(variant, pruned.variant)))
            save()
          }
        },
      )

      return {
        current: currentModel,
        hasOverride(name: string) {
          return !!modelStore.model[name]
        },
        get ready() {
          return modelStore.ready
        },
        recent() {
          return modelStore.recent
        },
        favorite() {
          return modelStore.favorite
        },
        parsed: createMemo(() => {
          const value = currentModel()
          if (!value) {
            return {
              provider: "Connect a provider",
              model: "No provider selected",
              reasoning: false,
              vision: false,
            }
          }
          const provider = sync.data.provider.find((x) => x.id === value.providerID)
          const info = provider?.models[value.modelID]
          const display = modelDisplayInfo(value.modelID, info)
          return {
            provider: provider?.name ?? value.providerID,
            model: display.label,
            reasoning: info?.capabilities?.reasoning ?? false,
            vision: display.vision,
          }
        }),
        cycle(direction: 1 | -1) {
          const current = currentModel()
          if (!current) return
          const recent = modelStore.recent.filter((item) => isModelValid(item))
          const next = cycleRecentModel(recent, current, direction)
          if (!next) return
          setUserModel(agent.current().name, next)
          save()
        },
        cycleFavorite(direction: 1 | -1) {
          const favorites = modelStore.favorite.filter((item) => isModelValid(item))
          if (!favorites.length) {
            toast.show({
              variant: "info",
              message: "Add a favorite model to use this shortcut",
              duration: 3000,
            })
            return
          }
          const current = currentModel()
          let index = -1
          if (current) {
            index = favorites.findIndex((x) => providerModelEquals(x, current))
          }
          if (index === -1) {
            index = direction === 1 ? 0 : favorites.length - 1
          } else {
            index += direction
            if (index < 0) index = favorites.length - 1
            if (index >= favorites.length) index = 0
          }
          const next = favorites[index]
          if (!next) return
          setUserModel(agent.current().name, next)
          rememberRecentModel(next)
          save()
        },
        set(model: { providerID: string; modelID: string }, options?: { recent?: boolean }) {
          ;(() => {
            const currentAgentName = agent.current().name
            // When providers haven't loaded yet, skip validation but still persist
            // the selection so the user's choice is remembered after startup.
            if (!sync.data.provider_loaded) {
              setUserModel(currentAgentName, model)
              if (options?.recent) {
                rememberRecentModel(model)
              }
              save()
              return
            }
            // Model recovery is exact-only here: unlike `ax-code run --model`,
            // a stored pin is not relocated onto a same-SKU gateway (the
            // d519ded01 policy; test/cli/tui/local.test.ts pins it).
            const resolved = isModelValid(model) ? model : resolvePin(model)
            if (!resolved) {
              toast.show({
                message: `Model ${providerModelKey(model)} is not valid`,
                variant: "warning",
                duration: 3000,
              })
              return
            }
            setUserModel(currentAgentName, resolved)
            if (options?.recent) {
              rememberRecentModel(resolved)
            }
            save()
          })()
        },
        session: {
          set(sessionID: string, model: ProviderModelKeyInput, agentName?: string) {
            if (!rememberSessionModel(sessionID, model, agentName)) return
            save()
          },
          has(sessionID: string) {
            return hasSessionModelPreference(sessionModels(), sessionID)
          },
        },
        toggleFavorite(model: { providerID: string; modelID: string }) {
          ;(() => {
            if (!isModelValid(model)) {
              toast.show({
                message: `Model ${providerModelKey(model)} is not valid`,
                variant: "warning",
                duration: 3000,
              })
              return
            }
            const exists = modelStore.favorite.some((x) => providerModelEquals(x, model))
            const next = exists
              ? modelStore.favorite.filter((x) => !providerModelEquals(x, model))
              : [model, ...modelStore.favorite]
            setModelStore(storePath("favorite", next.map(modelIdentity)))
            save()
          })()
        },
        variant: {
          current() {
            const m = currentModel()
            if (!m) return undefined
            const key = providerModelKey(m)
            const value = modelStore.variant[key]
            return isVariantValid(m, value) ? value : undefined
          },
          list() {
            const m = currentModel()
            if (!m) return []
            const provider = sync.data.provider.find((x) => x.id === m.providerID)
            const info = provider?.models[m.modelID]
            if (!info?.variants) return []
            return Object.keys(info.variants)
          },
          set(value: string | undefined) {
            const m = currentModel()
            if (!m) return
            const key = providerModelKey(m)
            setModelStore(storePath("variant", key, value))
            save()
          },
          cycle(): string | undefined {
            const variants = this.list()
            if (variants.length === 0) return this.current()
            const current = this.current()
            if (!current) {
              const next = variants[0]
              this.set(next)
              return next
            }
            const index = variants.indexOf(current)
            if (index === -1 || index === variants.length - 1) {
              this.set(undefined)
              return undefined
            }
            const next = variants[index + 1]
            this.set(next)
            return next
          },
        },
      }
    })

    const mcp = {
      isEnabled(name: string) {
        const status = sync.data.mcp[name]
        return status?.status === "connected"
      },
      async toggle(name: string) {
        // Disconnect when connected; otherwise connect (handles disabled,
        // failed, and other states). Refresh afterwards: neither call emits an
        // event the TUI listens to.
        await toggleMcpServer({
          connected: sync.data.mcp[name]?.status === "connected",
          connect: () => sdk.client.mcp.connect({ name }),
          disconnect: () => sdk.client.mcp.disconnect({ name }),
          refresh: async () => {
            const result = await sdk.client.mcp.status()
            if (result.data)
              sync.set(($store) => {
                reconcile(result.data as typeof sync.data.mcp)($store["mcp"])
              })
          },
        })
      },
    }

    const session = iife(() => {
      const filePath = path.join(Global.Path.state, "session.json")
      const [sessionStore, setSessionStore] = createStore<{ ready: boolean; pinned: string[] }>({
        ready: false,
        pinned: [],
      })
      const state = { pending: false, saveWarningShown: false, disposed: false, persistenceBlocked: false }

      onCleanup(() => {
        state.disposed = true
      })

      function save() {
        if (state.disposed) return
        if (state.persistenceBlocked) {
          state.pending = true
          return
        }
        if (!sessionStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void Filesystem.writeJson(filePath, { pinned: sessionStore.pinned })
          .then(() => {
            state.saveWarningShown = false
          })
          .catch((error) => {
            state.pending = true
            if (state.saveWarningShown) return
            state.saveWarningShown = true
            log.warn("failed to persist session pin state", { filePath, error })
          })
      }

      readOptionalJsonState<any>(filePath)
        .then((result) => {
          if (result.status === "missing") return
          if (result.status === "invalid") {
            state.persistenceBlocked = true
            log.warn("failed to load session pin state; persistence disabled to avoid overwriting state", {
              filePath,
              error: result.error,
            })
            return
          }
          if (Array.isArray(result.value?.pinned)) setSessionStore(storePath("pinned", result.value.pinned))
        })
        .finally(() => {
          setSessionStore(storePath("ready", true))
          if (state.pending) save()
        })

      const slots = createMemo(() => {
        const existing = new Set(sync.data.session.filter((x) => x.parentID === undefined).map((x) => x.id))
        return sessionStore.pinned.filter((id) => existing.has(id)).slice(0, 9)
      })

      const route = useRoute()

      return {
        pinned() {
          return sessionStore.pinned
        },
        slots() {
          return slots()
        },
        isPinned(id: string) {
          return sessionStore.pinned.includes(id)
        },
        togglePin(sessionID: string) {
          ;(() => {
            const exists = sessionStore.pinned.includes(sessionID)
            const next = exists
              ? sessionStore.pinned.filter((x) => x !== sessionID)
              : [...sessionStore.pinned, sessionID]
            setSessionStore(storePath("pinned", next))
            save()
          })()
        },
        quickSwitch(slot: number) {
          const target = slots()[slot - 1]
          if (!target) return
          if (route.data.type === "session" && route.data.sessionID === target) return
          route.navigate({ type: "session", sessionID: target })
        },
      }
    })

    // Warn once when the current agent's configured model cannot be used,
    // not even as the same SKU on a connected provider. `currentModel`
    // already resolves the pin for display and submission, so the per-agent
    // override slot is left to explicit user picks: a seeded copy of the pin
    // would keep shadowing the config after the pin changes.
    let warnedAgentModel: string | undefined
    createEffect(
      () => {
        const value = agent.current()
        return {
          value,
          loaded: sync.data.provider_loaded,
          status: value.model ? modelPreferenceStatus(value.model) : undefined,
          pin: value.model ? resolvePin(value.model) : undefined,
        }
      },
      ({ value, loaded, status, pin }) => {
        if (!value.model || !loaded || status === "unknown" || status === "valid" || pin) return
        // Dedupe: the provider store rewrites re-run this effect; only warn
        // once per agent+model combination.
        const warnKey = `${value.name}:${value.model.providerID}/${value.model.modelID}`
        if (warnedAgentModel === warnKey) return
        warnedAgentModel = warnKey
        toast.show({
          variant: "warning",
          message: `Agent ${value.name}'s configured model ${value.model.providerID}/${value.model.modelID} is not valid`,
          duration: 3000,
        })
      },
    )

    const result = {
      model,
      agent,
      mcp,
      session,
    }
    return result
  },
})
