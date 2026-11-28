import type { Provider } from "./provider"
import { ProviderID, ModelID } from "./schema"
import { Ssrf } from "../util/ssrf"
import { CliLanguageModel } from "./cli/cli-language-model"
import { discoverAntigravityModels } from "./cli/antigravity"
import type { CliOutputParser } from "./cli/parser"
import { resolveCliBinary } from "./cli/resolve-binary"
import { normalizeKimiCodeModelID, resolveCliModel, resolveKimiConfigModels } from "./cli/resolve"
import { getCliProviderDefinition } from "./cli/config"
import { checkCliProviderAuth } from "./cli/connect"
import { readNativeCliModels, type NativeCliModel } from "./cli/native-models"
import { cliModelEfforts } from "./cli/effort"
import { URL } from "url"
import { Flag } from "@/flag/flag"
import { Log } from "@/util/log"
import { isLocalHostname } from "@/util/local-host"
import { toErrorMessage } from "../util/error-message"
import { axEngineLoader } from "./ax-engine/provider-loader"
import { PRIVATE_GPU_LOADERS } from "./private-gpu/loader"
import { isRecord } from "@/util/record"
import { ModelsDev } from "./models"
import {
  claudeDisplayName,
  claudeFamilyId,
  latestAnthropicFamilyModels,
  resolveClaudeAlias,
} from "./anthropic-families"
import { grokDisplayName, grokFallbackLatest, grokFamilyId, latestGrokFamilyModels } from "./grok-families"
import { kimiDisplayName, kimiFallbackModels, kimiFamilyId, latestKimiFamilyModels } from "./kimi-families"
import { museDisplayName, museFallbackLatest, museFamilyId, latestMuseFamilyModels } from "./muse-families"
import { codexDisplayName, codexFallbackModels, codexFamilyId, latestCodexFamilyModels } from "./codex-families"
import { LOCAL_LLM_RUNTIMES, normalizeLocalRuntimeBaseURL } from "./local-runtime"
import {
  declaredCapabilityEvidence,
  firstDeclaredBoolean,
  resolveCapabilityEvidence,
  withCapabilityEvidence,
} from "./capability-evidence"
import { requestModelList, type ModelListFetcher } from "./model-list-http"

const log = Log.create({ service: "provider.loaders" })

export interface CustomModelLoaderContext {
  signal?: AbortSignal
  /** The caller-owned metadata to refresh after runtime negotiation. */
  model?: Provider.Model
}

export type CustomModelLoader = (
  sdk: any,
  modelID: string,
  options?: Record<string, any>,
  context?: CustomModelLoaderContext,
) => Promise<any>
export type CustomVarsLoader = (options: Record<string, any>) => Record<string, string>
export type CustomDiscoverModels = (provider: Provider.Info) => Promise<Record<string, Provider.Model>>
export type CustomLoader = (provider: Provider.Info) => Promise<{
  autoload: boolean
  getModel?: CustomModelLoader
  vars?: CustomVarsLoader
  options?: Record<string, any>
  discoverModels?: CustomDiscoverModels
}>

type OpenAICompatibleModelItem = {
  id?: string
  owned_by?: string
  capability?: string
  supports_vision?: boolean
  max_model_len?: number
  capabilities?: Partial<Provider.Model["capabilities"]>
  limit?: Partial<Provider.Model["limit"]>
  context_length?: number
  max_context_length?: number
  max_output_tokens?: number
}

function asOpenAICompatibleModelList(input: unknown): { data: OpenAICompatibleModelItem[]; rawLength: number } | null {
  if (!input || typeof input !== "object") return null
  const data = (input as { data?: unknown }).data
  if (!Array.isArray(data)) return null
  return {
    data: data.filter((item): item is OpenAICompatibleModelItem => !!item && typeof item === "object"),
    // Raw length before dropping non-object items so discovery can tell a
    // genuinely empty catalog from one whose entries are all unusable.
    rawLength: data.length,
  }
}

function asOllamaTags(input: unknown): { models: { name: string }[]; rawLength: number } | null {
  if (!input || typeof input !== "object") return null
  const models = (input as { models?: unknown }).models
  if (!Array.isArray(models)) return null
  return {
    models: models.filter(
      (item): item is { name: string } =>
        !!item &&
        typeof item === "object" &&
        typeof (item as { name?: unknown }).name === "string" &&
        (item as { name: string }).name.trim().length > 0,
    ),
    rawLength: models.length,
  }
}

function booleanValue(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback
}

function numberValue(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
}

function interleavedValue(value: unknown): Provider.Model["capabilities"]["interleaved"] {
  if (typeof value === "boolean") return value
  if (isRecord(value) && (value.field === "reasoning_content" || value.field === "reasoning_details")) {
    return { field: value.field }
  }
  return false
}

function openAICompatibleCapabilities(
  item: OpenAICompatibleModelItem,
  nativeChat: boolean,
  saved?: Provider.Model["capabilities"],
): Provider.Model["capabilities"] {
  const capabilities: Record<string, unknown> = isRecord(item.capabilities) ? item.capabilities : {}
  const input: Record<string, unknown> = isRecord(capabilities.input) ? capabilities.input : {}
  const output: Record<string, unknown> = isRecord(capabilities.output) ? capabilities.output : {}
  const advertisedTools = firstDeclaredBoolean(capabilities.toolcall)
  // Native MTPLX chat supports tools even on sparse cards. Generic local
  // listings do not qualify tools. A saved local choice takes precedence.
  const toolcall = saved?.toolcall ?? (nativeChat && (advertisedTools ?? true))
  const evidence = resolveCapabilityEvidence(
    {
      thinking: capabilities.reasoning,
      temperature: capabilities.temperature,
      attachment: capabilities.attachment,
      webSearch: capabilities.web_search,
    },
    "deployment",
  )
  const savedTools = saved ? declaredCapabilityEvidence(saved)?.toolCalling : undefined
  const savedSource = savedTools?.state === (toolcall ? "supported" : "unsupported") ? savedTools.source : undefined
  const toolSource = savedSource ?? (!saved && advertisedTools === toolcall ? "deployment" : "heuristic")
  // Leave sparse, unqualified cards unknown. Capture even a conservative
  // override when the card explicitly advertised a different value.
  const declaredTools = saved || nativeChat || advertisedTools !== undefined ? toolcall : undefined
  return withCapabilityEvidence(
    {
      temperature: booleanValue(capabilities.temperature, true),
      reasoning: booleanValue(capabilities.reasoning, false),
      attachment: booleanValue(capabilities.attachment, false),
      toolcall,
      input: {
        text: booleanValue(input.text, true),
        audio: booleanValue(input.audio, false),
        image: firstDeclaredBoolean(nativeChat ? item.supports_vision : undefined, input.image) ?? false,
        video: booleanValue(input.video, false),
        pdf: booleanValue(input.pdf, false),
      },
      output: {
        text: booleanValue(output.text, true),
        audio: booleanValue(output.audio, false),
        image: booleanValue(output.image, false),
        video: booleanValue(output.video, false),
        pdf: booleanValue(output.pdf, false),
      },
      interleaved: interleavedValue(capabilities.interleaved),
      websearch: booleanValue(capabilities.web_search, false),
    },
    { toolCalling: declaredTools },
    toolSource,
    evidence,
  )
}

function openAICompatibleLimit(item: OpenAICompatibleModelItem): Provider.Model["limit"] {
  const limit: Record<string, unknown> = isRecord(item.limit) ? item.limit : {}
  return {
    context: numberValue(limit.context, numberValue(item.context_length, numberValue(item.max_context_length, 128000))),
    output: numberValue(limit.output, numberValue(item.max_output_tokens, 4096)),
  }
}

/**
 * Reachability probe for `autoload`: any failure (fetch error, timeout,
 * non-OK, invalid JSON/schema) is a miss, never a throw.
 */
async function fetchOpenAICompatibleModels(
  fetcher: ModelListFetcher,
  endpoint: LocalProviderEndpoint,
  headers?: Record<string, string>,
) {
  return requestModelList({
    url: `${endpoint.inferenceBaseURL}/models`,
    label: "OpenAI-compatible model list",
    timeoutMs: 5_000,
    headers,
    redirect: "follow",
    fetcher,
  })
    .then((payload) => {
      const parsed = asOpenAICompatibleModelList(payload)
      if (!parsed) log.debug("OpenAI-compatible model list returned invalid schema", { host: endpoint.discoveryHost })
      return parsed
    })
    .catch((error) => {
      log.debug("OpenAI-compatible model list fetch failed", { host: endpoint.discoveryHost, error })
      return null
    })
}

/**
 * Discovery path: failures THROW so provider-impl's `runDiscovery` records
 * them as a `discovery:<id>` diagnostic instead of silently dropping the
 * provider. A successful response listing zero models returns `{data: []}`.
 */
async function discoverOpenAICompatibleModels(
  providerID: string,
  fetcher: ModelListFetcher,
  endpoint: LocalProviderEndpoint,
  headers?: Record<string, string>,
): Promise<{ data: OpenAICompatibleModelItem[] }> {
  let payload: unknown
  try {
    payload = await requestModelList({
      url: `${endpoint.inferenceBaseURL}/models`,
      label: "OpenAI-compatible model list",
      timeoutMs: 5_000,
      headers,
      redirect: "follow",
      fetcher,
    })
  } catch (error) {
    log.debug("OpenAI-compatible model list fetch failed", { host: endpoint.discoveryHost, error })
    throw new Error(`${providerID} model discovery failed: ${toErrorMessage(error)}`, { cause: error })
  }
  const parsed = asOpenAICompatibleModelList(payload)
  if (!parsed) {
    log.debug("OpenAI-compatible model list returned invalid schema", { host: endpoint.discoveryHost })
    throw new Error(`${providerID} model discovery failed: invalid response schema`)
  }
  // A catalog with entries but no usable ids is a failed load, not an empty
  // catalog: the mapper would otherwise silently publish zero models and the
  // provider would look like it has no models at all.
  const usable = parsed.data.some((item) => typeof item.id === "string" && item.id.trim().length > 0)
  if (parsed.rawLength > 0 && !usable) {
    log.debug("OpenAI-compatible model list had no usable model ids", { host: endpoint.discoveryHost })
    throw new Error(`${providerID} model discovery failed: no usable model ids`)
  }
  return parsed
}

type LocalProviderEndpoint = {
  discoveryHost: string
  inferenceBaseURL: string
  local: boolean
}

function normalizeLocalProviderURL(input: string) {
  return new URL(normalizeLocalRuntimeBaseURL(input))
}

function trimTrailingSlash(input: string) {
  return input.replace(/\/+$/, "")
}

function isLocalProviderHost(hostname: string) {
  return isLocalHostname(hostname)
}

function resolveLocalProviderEndpoint(input: {
  provider: Provider.Info
  envKey: string
  defaultHost: string
}): LocalProviderEndpoint {
  const configured = typeof input.provider.options?.baseURL === "string" ? input.provider.options.baseURL : undefined
  const raw = configured || process.env[input.envKey] || input.defaultHost
  const url = normalizeLocalProviderURL(raw)
  const normalized = trimTrailingSlash(url.toString())
  const discoveryHost = normalized.endsWith("/v1") ? normalized.slice(0, -3) : normalized
  return {
    discoveryHost,
    inferenceBaseURL: normalized.endsWith("/v1") ? normalized : `${normalized}/v1`,
    local: isLocalProviderHost(url.hostname),
  }
}

function ollamaCompatibleLoader(providerID: string, envKey: string, defaultHost: string): CustomLoader {
  return async (provider) => {
    const initialEndpoint = resolveLocalProviderEndpoint({ provider, envKey, defaultHost })
    const initialFetcher = initialEndpoint.local ? fetch : Ssrf.pinnedFetch
    const reachable = await initialFetcher(`${initialEndpoint.discoveryHost}/api/tags`, {
      signal: AbortSignal.timeout(2000),
    })
      .then(async (r) => {
        const reachable = r.ok
        await r.arrayBuffer().catch(() => undefined)
        if (!r.ok)
          log.debug("Ollama-compatible reachability probe returned non-OK", {
            providerID,
            host: initialEndpoint.discoveryHost,
            status: r.status,
          })
        return reachable
      })
      .catch((error) => {
        log.debug("Ollama-compatible reachability probe failed", {
          providerID,
          host: initialEndpoint.discoveryHost,
          error,
        })
        return false
      })

    return {
      autoload: reachable,
      options: reachable ? { baseURL: initialEndpoint.inferenceBaseURL } : {},
      async discoverModels(provider) {
        const endpoint = resolveLocalProviderEndpoint({ provider, envKey, defaultHost })
        const fetcher = endpoint.local ? fetch : Ssrf.pinnedFetch
        // Discovery failures THROW so provider-impl's `runDiscovery` records
        // them as a `discovery:<id>` diagnostic instead of silently dropping
        // the provider. Only the reachability probe above stays non-throwing.
        let res: Response
        try {
          res = await fetcher(`${endpoint.discoveryHost}/api/tags`, { signal: AbortSignal.timeout(5000) })
        } catch (error) {
          log.debug("Ollama-compatible model discovery failed", { providerID, host: endpoint.discoveryHost, error })
          throw new Error(`${providerID} model discovery failed: ${toErrorMessage(error)}`, { cause: error })
        }
        if (!res.ok) {
          await res.arrayBuffer().catch(() => undefined)
          log.debug("Ollama-compatible model discovery returned non-OK", {
            providerID,
            host: endpoint.discoveryHost,
            status: res.status,
          })
          throw new Error(`${providerID} model discovery failed: HTTP ${res.status}`)
        }
        let data: { models: { name: string }[]; rawLength: number } | null = null
        try {
          data = asOllamaTags(await res.json())
        } catch (error) {
          log.debug("Ollama-compatible model discovery returned invalid JSON", {
            providerID,
            host: endpoint.discoveryHost,
            error,
          })
          throw new Error(`${providerID} model discovery failed: invalid JSON`, { cause: error })
        }
        if (!data) {
          log.debug("Ollama-compatible model discovery returned invalid schema", {
            providerID,
            host: endpoint.discoveryHost,
          })
          throw new Error(`${providerID} model discovery failed: invalid response schema`)
        }
        // Same rule as the OpenAI-compatible path: entries present but none
        // usable means a failed load, while `{"models":[]}` is a real empty
        // catalog that resolves to `{}`.
        if (data.rawLength > 0 && data.models.length === 0) {
          log.debug("Ollama-compatible model discovery had no usable model names", {
            providerID,
            host: endpoint.discoveryHost,
          })
          throw new Error(`${providerID} model discovery failed: no usable model names`)
        }
        const models: Record<string, Provider.Model> = {}
        for (const m of data.models) {
          const id = ModelID.make(m.name)
          models[id] = {
            id,
            providerID: ProviderID.make(providerID),
            name: m.name,
            api: { id: m.name, url: endpoint.inferenceBaseURL, npm: "@ai-sdk/openai-compatible" },
            capabilities: {
              temperature: true,
              reasoning: false,
              attachment: false,
              // Local inference models have inconsistent tool-calling support.
              // Default to false so they don't silently get selected for agent
              // workflows that depend on reliable tool execution.
              toolcall: false,
              input: { text: true, audio: false, image: false, video: false, pdf: false },
              output: { text: true, audio: false, image: false, video: false, pdf: false },
              interleaved: false,
            },
            limit: { context: 128000, output: 4096 },
            status: "active",
            options: {},
            headers: {},
            release_date: "",
            variants: {},
          }
        }
        return models
      },
    }
  }
}

function openAICompatibleLoader(providerID: string, envKey: string, defaultHost: string): CustomLoader {
  const nativeMlx = providerID === "mtplx" || providerID === "omlx"
  const discoveryHeaders = (provider: Provider.Info) => {
    const key = provider.options?.apiKey
    return nativeMlx && typeof key === "string" && key ? { Authorization: `Bearer ${key}` } : undefined
  }
  return async (provider) => {
    if (!provider.options?.baseURL && !process.env[envKey] && !defaultHost) return { autoload: false }
    const initialEndpoint = resolveLocalProviderEndpoint({ provider, envKey, defaultHost })
    const initialFetcher = initialEndpoint.local ? fetch : Ssrf.pinnedFetch
    const initial = await fetchOpenAICompatibleModels(initialFetcher, initialEndpoint, discoveryHeaders(provider))
    const reachable = !!initial

    return {
      autoload: reachable,
      options: reachable ? { baseURL: initialEndpoint.inferenceBaseURL } : {},
      async discoverModels(provider) {
        const endpoint = resolveLocalProviderEndpoint({ provider, envKey, defaultHost })
        const fetcher = endpoint.local ? fetch : Ssrf.pinnedFetch
        const discovered = await discoverOpenAICompatibleModels(
          providerID,
          fetcher,
          endpoint,
          discoveryHeaders(provider),
        )
        const models: Record<string, Provider.Model> = {}
        for (const item of discovered.data ?? []) {
          if (typeof item.id !== "string" || !item.id.trim()) continue
          const id = ModelID.make(item.id)
          const caps = openAICompatibleCapabilities(
            item,
            providerID === "mtplx" && item.owned_by === "mtplx" && item.capability === "chat",
            nativeMlx && Object.hasOwn(provider.models, id) ? provider.models[id].capabilities : undefined,
          )
          const limit = openAICompatibleLimit(item)
          if (providerID === "omlx" && item.owned_by === "omlx") {
            limit.context = numberValue(item.max_model_len, limit.context)
          }
          models[id] = {
            id,
            providerID: ProviderID.make(providerID),
            name: item.id,
            api: { id: item.id, url: endpoint.inferenceBaseURL, npm: "@ai-sdk/openai-compatible" },
            capabilities: caps,
            limit,
            status: "active",
            options: {},
            headers: {},
            release_date: "",
            variants: {},
          }
        }
        return models
      },
    }
  }
}

const CLI_DEFAULT_MODEL_NAMES: Record<string, string> = {
  "claude-code": "Claude Code default",
  "codex-cli": "Codex CLI default",
  "grok-build-cli": "Grok Build CLI default",
  "kimi-cli": "Kimi Code CLI default",
  "muse-cli": "Muse Code CLI default",
  "dsh-cli": "DeepSeek Harness default",
  "antigravity-cli": "Google Antigravity CLI default",
}

export { resolveCliBinary } from "./cli/resolve-binary"

function cliModels(providerID: string, provider: Provider.Info, resolved?: string): Record<string, Provider.Model> {
  const base = cliBase(provider)
  if (!base) return {}
  const name = CLI_DEFAULT_MODEL_NAMES[providerID] ?? "CLI default"
  const models: Record<string, Provider.Model> = {}
  const add = (modelID: string, modelName: string) => {
    const id = ModelID.make(modelID)
    models[id] = {
      ...base,
      id,
      providerID: ProviderID.make(providerID),
      api: { ...base.api, id: modelID },
      name: modelName,
    }
  }
  add(providerID, name)
  if (resolved && resolved !== providerID) {
    add(resolved, `${name} (${resolved})`)
  }
  return models
}

/**
 * Discovery derives `cliDefault` from the CLI's own configuration or native
 * catalog. Clear any mark a previous discovery left on the base model before a
 * builder spreads it into every result.
 */
function withoutCliDefault(model: Provider.Model): Provider.Model {
  if (model.options?.cliDefault === undefined) return model
  const options = Object.fromEntries(Object.entries(model.options).filter(([key]) => key !== "cliDefault"))
  return { ...model, options }
}

function cliBase(provider: Provider.Info): Provider.Model | undefined {
  const base = Object.values(provider.models)[0]
  return base ? withoutCliDefault(base) : undefined
}

/** Map a resolved CLI model id onto the id discovery publishes. */
function normalizeCliModelID(providerID: string, modelID: string): string {
  if (providerID === "kimi-cli") return normalizeKimiCodeModelID(modelID)
  return modelID
}

function catalogCliDefaultID(models: Record<string, Provider.Model>): string | undefined {
  for (const [id, model] of Object.entries(models)) {
    if (model.options?.cliDefault === true) return id
  }
  return undefined
}

/**
 * One rule for every CLI provider. Resolve at most one CLI default in priority
 * order: the model the CLI resolves from the user's own config/env (after the
 * provider's id normalization), then the CLI's native catalog default. Always
 * clear stale marks first. When a default exists, publish it and drop the
 * delegating sentinel; otherwise keep the sentinel so "Use CLI default" passes
 * no `--model` flag and the CLI keeps its own choice.
 */
function finalizeCliDiscovery(input: {
  current: Provider.Info
  providerID: string
  models: Record<string, Provider.Model>
  resolved?: string
}): Record<string, Provider.Model> {
  const { current, providerID, models } = input
  // Builders strip the base mark, so any remaining flag came from the CLI's own
  // catalog. Capture it before clearing the rest.
  const catalogDefault = catalogCliDefaultID(models)
  const resolved = input.resolved === undefined ? undefined : normalizeCliModelID(providerID, input.resolved)
  const resolvedDefault = resolved && resolved !== providerID && models[resolved] ? resolved : undefined
  const defaultID = resolvedDefault ?? catalogDefault

  for (const [id, model] of Object.entries(models)) {
    if (id !== defaultID) models[id] = withoutCliDefault(model)
  }
  if (defaultID) {
    const model = models[defaultID]!
    if (model.options?.cliDefault !== true) {
      models[defaultID] = { ...model, options: { ...model.options, cliDefault: true } }
    }
    // The CLI already chose this model, so selecting "Use CLI default" must
    // pass it explicitly instead of silently letting the CLI pick again.
    delete current.models[providerID]
    delete models[providerID]
    return models
  }
  // No CLI default is knowable. Keep (or restore) the sentinel so selecting
  // "Use CLI default" defers to the CLI without an explicit `--model`.
  if (!current.models[providerID]) {
    const sentinel = cliModel(providerID, current, providerID)
    if (sentinel) current.models[providerID] = sentinel
  }
  return models
}

function overlayCliCatalogModel(
  base: Provider.Model,
  catalog: ModelsDev.Model,
  providerID: string,
  displayName: string,
  family?: string,
  publishedID?: string,
): Provider.Model {
  const id = publishedID ?? catalog.id.split("/").pop() ?? catalog.id
  const input = catalog.modalities?.input ?? []
  return {
    ...base,
    id: ModelID.make(id),
    providerID: ProviderID.make(providerID),
    api: { ...base.api, id },
    name: displayName,
    family: family ?? catalog.family ?? base.family,
    limit: catalog.limit ?? base.limit,
    release_date: catalog.release_date || base.release_date,
    capabilities: {
      ...base.capabilities,
      reasoning: catalog.reasoning,
      attachment: catalog.attachment,
      toolcall: catalog.tool_call,
      input: {
        ...base.capabilities.input,
        image: input.includes("image") || base.capabilities.input.image,
        pdf: input.includes("pdf") || base.capabilities.input.pdf,
      },
    },
  }
}

// Build the picker list from the CLI's own model cache. Catalog metadata fills
// capabilities when the snapshot knows the model; the cache owns membership,
// names, and limits because it reflects what the vendor serves today.
function nativeCliModels(
  base: Provider.Model,
  native: NativeCliModel[],
  catalog: Record<string, ModelsDev.Model>,
  providerID: string,
  familyOf: (input: { id: string; family?: string }) => string | undefined,
): Record<string, Provider.Model> {
  const models: Record<string, Provider.Model> = {}
  for (const item of native) {
    const known = catalog[item.id]
    const model = known
      ? overlayCliCatalogModel(
          base,
          known,
          providerID,
          item.name,
          familyOf({ id: item.id, family: known.family }),
          item.id,
        )
      : {
          ...base,
          id: ModelID.make(item.id),
          providerID: ProviderID.make(providerID),
          api: { ...base.api, id: item.id },
          name: item.name,
          family: familyOf({ id: item.id }) ?? base.family,
        }
    models[item.id] = {
      ...model,
      limit: {
        ...model.limit,
        ...(item.context ? { context: item.context } : {}),
        ...(item.output ? { output: item.output } : {}),
      },
      capabilities: {
        ...model.capabilities,
        input: { ...model.capabilities.input, image: model.capabilities.input.image || item.image === true },
      },
      options: {
        ...model.options,
        ...(item.efforts ? { cliEfforts: item.efforts } : {}),
        ...(item.isDefault ? { cliDefault: true } : {}),
      },
    }
  }
  return models
}

async function claudeCodeFamilyModels(
  provider: Provider.Info,
  resolved?: string,
): Promise<{ models: Record<string, Provider.Model>; resolved?: string }> {
  const base = cliBase(provider)
  if (!base) return { models: {}, resolved }
  const catalog = (await ModelsDev.get()).anthropic?.models ?? {}
  const native = await readNativeCliModels("claude-code")
  const models: Record<string, Provider.Model> =
    native.length > 0 ? nativeCliModels(base, native, catalog, "claude-code", claudeFamilyId) : {}
  if (native.length === 0) {
    for (const item of latestAnthropicFamilyModels(catalog)) {
      models[item.id] = overlayCliCatalogModel(
        base,
        item,
        "claude-code",
        claudeDisplayName(item.name, item.id),
        claudeFamilyId({ id: item.id, family: item.family }),
      )
    }
  }
  // Claude Code's `model` setting accepts family aliases (`opus`, `fable`, ...).
  // Map them onto the newest listed model so discovery marks the real model
  // instead of publishing a duplicate alias entry; genuinely unknown full ids
  // still get their own row below.
  const mapped = resolveClaudeAlias(resolved, models)
  if (mapped && mapped !== "claude-code" && !models[mapped] && catalog[mapped]) {
    const item = catalog[mapped]!
    models[mapped] = overlayCliCatalogModel(
      base,
      item,
      "claude-code",
      claudeDisplayName(item.name, mapped),
      claudeFamilyId({ id: item.id, family: item.family }),
    )
  } else if (mapped && mapped !== "claude-code" && !models[mapped]) {
    const id = ModelID.make(mapped)
    models[id] = {
      ...base,
      id,
      providerID: ProviderID.make("claude-code"),
      api: { ...base.api, id: mapped },
      name: claudeDisplayName(undefined, mapped),
    }
  }
  return { models, resolved: mapped }
}

function collectGrokCatalog(snapshot: Record<string, ModelsDev.Provider>): Record<string, ModelsDev.Model> {
  const collected: Record<string, ModelsDev.Model> = {}
  for (const provider of Object.values(snapshot)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      if (!grokFamilyId({ id: model.id ?? id, family: model.family })) continue
      const key = (model.id ?? id).split("/").pop() ?? id
      if (!collected[key]) collected[key] = { ...model, id: key }
    }
  }
  const fallback = grokFallbackLatest()
  if (!collected[fallback.id]) {
    collected[fallback.id] = fallback as ModelsDev.Model
  }
  return collected
}

async function grokBuildFamilyModels(
  provider: Provider.Info,
  resolved?: string,
): Promise<Record<string, Provider.Model>> {
  const base = cliBase(provider)
  if (!base) return {}
  const catalog = collectGrokCatalog(await ModelsDev.get())
  const native = await readNativeCliModels("grok-build-cli")
  const models: Record<string, Provider.Model> =
    native.length > 0 ? nativeCliModels(base, native, catalog, "grok-build-cli", grokFamilyId) : {}
  if (native.length === 0) {
    for (const item of latestGrokFamilyModels(catalog)) {
      models[item.id] = overlayCliCatalogModel(
        base,
        item,
        "grok-build-cli",
        grokDisplayName(item.name, item.id),
        grokFamilyId({ id: item.id, family: item.family }),
      )
    }
  }
  if (resolved && resolved !== "grok-build-cli" && !models[resolved] && catalog[resolved]) {
    const item = catalog[resolved]!
    models[resolved] = overlayCliCatalogModel(
      base,
      item,
      "grok-build-cli",
      grokDisplayName(item.name, resolved),
      grokFamilyId({ id: item.id, family: item.family }),
    )
  } else if (resolved && resolved !== "grok-build-cli" && !models[resolved]) {
    const id = ModelID.make(resolved)
    models[id] = {
      ...base,
      id,
      providerID: ProviderID.make("grok-build-cli"),
      api: { ...base.api, id: resolved },
      name: grokDisplayName(undefined, resolved),
    }
  }
  return models
}

function collectCodexCatalog(snapshot: Record<string, ModelsDev.Provider>): Record<string, ModelsDev.Model> {
  const collected: Record<string, ModelsDev.Model> = {}
  const openai = snapshot.openai?.models ?? {}
  for (const [id, model] of Object.entries(openai)) {
    if (!codexFamilyId({ id: model.id ?? id, family: model.family })) continue
    const key = (model.id ?? id).split("/").pop() ?? id
    if (!collected[key]) collected[key] = { ...model, id: key }
  }
  for (const item of codexFallbackModels()) {
    if (!collected[item.id]) collected[item.id] = item as ModelsDev.Model
  }
  return collected
}

async function codexCliFamilyModels(
  provider: Provider.Info,
  resolved?: string,
): Promise<Record<string, Provider.Model>> {
  const base = cliBase(provider)
  if (!base) return {}
  const snapshot = await ModelsDev.get()
  const catalog = collectCodexCatalog(snapshot)
  const metadata = { ...snapshot.openai?.models, ...catalog }
  const native = await readNativeCliModels("codex-cli")
  const models: Record<string, Provider.Model> =
    native.length > 0 ? nativeCliModels(base, native, metadata, "codex-cli", codexFamilyId) : {}
  if (native.length === 0) {
    for (const item of latestCodexFamilyModels(catalog, Flag.AX_CODE_ENABLE_EXPERIMENTAL_MODELS)) {
      models[item.id] = overlayCliCatalogModel(
        base,
        item,
        "codex-cli",
        codexDisplayName(item.name, item.id),
        codexFamilyId({ id: item.id, family: item.family }),
      )
    }
  }
  if (resolved && resolved !== "codex-cli" && !models[resolved] && Object.hasOwn(metadata, resolved)) {
    const item = metadata[resolved]!
    models[resolved] = overlayCliCatalogModel(
      base,
      item,
      "codex-cli",
      codexDisplayName(item.name, resolved),
      codexFamilyId({ id: item.id, family: item.family }),
      resolved,
    )
  } else if (resolved && resolved !== "codex-cli" && !models[resolved]) {
    const id = ModelID.make(resolved)
    models[id] = {
      ...base,
      id,
      providerID: ProviderID.make("codex-cli"),
      api: { ...base.api, id: resolved },
      name: codexDisplayName(undefined, resolved),
    }
  }
  return models
}

function collectMuseCatalog(snapshot: Record<string, ModelsDev.Provider>): Record<string, ModelsDev.Model> {
  const collected: Record<string, ModelsDev.Model> = {}
  const meta = snapshot.meta?.models ?? {}
  for (const [id, model] of Object.entries(meta)) {
    if (!museFamilyId({ id: model.id ?? id, family: model.family })) continue
    const key = (model.id ?? id).split("/").pop() ?? id
    if (!collected[key]) collected[key] = { ...model, id: key }
  }
  const fallback = museFallbackLatest()
  if (!collected[fallback.id]) collected[fallback.id] = fallback as ModelsDev.Model
  return collected
}

async function museCliFamilyModels(
  provider: Provider.Info,
  resolved?: string,
): Promise<Record<string, Provider.Model>> {
  const base = cliBase(provider)
  if (!base) return {}
  const catalog = collectMuseCatalog(await ModelsDev.get())
  const native = await readNativeCliModels("muse-cli")
  const models: Record<string, Provider.Model> =
    native.length > 0 ? nativeCliModels(base, native, catalog, "muse-cli", museFamilyId) : {}
  if (native.length === 0) {
    for (const item of latestMuseFamilyModels(catalog)) {
      models[item.id] = overlayCliCatalogModel(
        base,
        item,
        "muse-cli",
        museDisplayName(item.name, item.id),
        museFamilyId({ id: item.id, family: item.family }),
      )
    }
  }
  if (resolved && resolved !== "muse-cli" && !models[resolved] && catalog[resolved]) {
    const item = catalog[resolved]!
    models[resolved] = overlayCliCatalogModel(
      base,
      item,
      "muse-cli",
      museDisplayName(item.name, resolved),
      museFamilyId({ id: item.id, family: item.family }),
    )
  } else if (resolved && resolved !== "muse-cli" && !models[resolved]) {
    const id = ModelID.make(resolved)
    models[id] = {
      ...base,
      id,
      providerID: ProviderID.make("muse-cli"),
      api: { ...base.api, id: resolved },
      name: museDisplayName(undefined, resolved),
    }
  }
  return models
}

async function kimiCliFamilyModels(
  provider: Provider.Info,
  resolved?: string,
): Promise<Record<string, Provider.Model>> {
  const base = cliBase(provider)
  if (!base) return {}
  const catalog: Record<string, ModelsDev.Model> = {}
  for (const item of kimiFallbackModels()) {
    catalog[item.id] = item as ModelsDev.Model
  }
  const models: Record<string, Provider.Model> = {}
  // Kimi's config.toml owns the model list: `[models."<alias>"]` tables plus
  // `default_model`. Only fall back to the bundled SKUs when the user has not
  // configured any aliases.
  const configured = await resolveKimiConfigModels()
  const aliases = configured?.aliases ?? []
  if (aliases.length > 0) {
    for (const id of aliases) {
      const item = catalog[id]
      if (item) {
        models[id] = overlayCliCatalogModel(
          base,
          item,
          "kimi-cli",
          kimiDisplayName(item.name, id),
          kimiFamilyId({ id: item.id, family: item.family }),
          id,
        )
        continue
      }
      models[id] = {
        ...base,
        id: ModelID.make(id),
        providerID: ProviderID.make("kimi-cli"),
        api: { ...base.api, id },
        name: kimiDisplayName(undefined, id),
      }
    }
  } else {
    for (const item of latestKimiFamilyModels(catalog)) {
      models[item.id] = overlayCliCatalogModel(
        base,
        item,
        "kimi-cli",
        kimiDisplayName(item.name, item.id),
        kimiFamilyId({ id: item.id, family: item.family }),
        item.id,
      )
    }
  }
  if (resolved && resolved !== "kimi-cli" && !models[resolved] && catalog[resolved]) {
    const item = catalog[resolved]!
    models[resolved] = overlayCliCatalogModel(
      base,
      item,
      "kimi-cli",
      kimiDisplayName(item.name, resolved),
      kimiFamilyId({ id: item.id, family: item.family }),
      resolved,
    )
  } else if (resolved && resolved !== "kimi-cli" && !models[resolved]) {
    const id = ModelID.make(resolved)
    models[id] = {
      ...base,
      id,
      providerID: ProviderID.make("kimi-cli"),
      api: { ...base.api, id: resolved },
      name: kimiDisplayName(undefined, resolved),
    }
  }
  return models
}

function cliModel(providerID: string, provider: Provider.Info, modelID: string): Provider.Model | undefined {
  const base = cliBase(provider)
  if (!base) return
  return {
    ...base,
    id: ModelID.make(modelID),
    providerID: ProviderID.make(providerID),
    api: { ...base.api, id: modelID },
    name: modelID === providerID ? (CLI_DEFAULT_MODEL_NAMES[providerID] ?? "CLI default") : modelID,
  }
}

interface CliLoaderOpts {
  providerID: string
  binary: string
  args: string[]
  optionalArgs?: string[]
  parser: CliOutputParser
  promptMode: "stdin" | "stream-json" | "arg" | "positional" | "file"
  promptFlag?: string
  workspaceArg?: string
}

function cliLoader(opts: CliLoaderOpts): CustomLoader {
  return async (provider) => {
    return {
      autoload: false,
      async getModel(_sdk: any, modelID: string, options?: Record<string, any>) {
        const path = await resolveCliBinary(opts.providerID, opts.binary)
        if (!path) throw new Error(`${opts.binary} CLI not found in PATH`)
        const authError = await checkCliProviderAuth(opts.providerID, path)
        if (authError) throw new Error(authError)
        const published = cliModel(opts.providerID, provider, modelID)
        if (!published) throw new Error(`Model not found: ${opts.providerID}/${modelID}`)
        return new CliLanguageModel({
          providerID: opts.providerID,
          modelID,
          binary: path,
          args: opts.args,
          optionalArgs: opts.optionalArgs,
          parser: opts.parser,
          providerEnvKeys: provider.env,
          promptMode: opts.promptMode,
          promptFlag: opts.promptFlag,
          workspaceArg: opts.workspaceArg,
          efforts: cliModelEfforts(options),
        })
      },
      async discoverModels(current) {
        const path = await resolveCliBinary(opts.providerID, opts.binary)
        if (!path) return {}
        const authError = await checkCliProviderAuth(opts.providerID, path)
        if (authError) return {}
        const resolved = await resolveCliModel(opts.providerID)
        // Every CLI family ends here so exactly one of {sentinel kept, one
        // `cliDefault` model} survives discovery, regardless of how the family
        // builder produced its models.
        const finish = (models: Record<string, Provider.Model>, resolvedID?: string) =>
          finalizeCliDiscovery({ current, providerID: opts.providerID, models, resolved: resolvedID })
        if (opts.providerID === "antigravity-cli") {
          const models = cliModels(opts.providerID, current)
          for (const item of await discoverAntigravityModels(path)) {
            const model = cliModel(opts.providerID, current, item.id)
            if (model) models[item.id] = { ...model, name: item.name }
          }
          return finish(models)
        }
        if (opts.providerID === "claude-code") {
          const found = await claudeCodeFamilyModels(current, resolved.model)
          return finish(found.models, found.resolved)
        }
        if (opts.providerID === "grok-build-cli")
          return finish(await grokBuildFamilyModels(current, resolved.model), resolved.model)
        if (opts.providerID === "kimi-cli")
          return finish(await kimiCliFamilyModels(current, resolved.model), resolved.model)
        if (opts.providerID === "codex-cli")
          return finish(await codexCliFamilyModels(current, resolved.model), resolved.model)
        if (opts.providerID === "muse-cli")
          return finish(await museCliFamilyModels(current, resolved.model), resolved.model)
        return finish(cliModels(opts.providerID, current, resolved.model), resolved.model)
      },
    }
  }
}

const claudeCode = getCliProviderDefinition("claude-code")!
const codexCli = getCliProviderDefinition("codex-cli")!
const grokBuildCli = getCliProviderDefinition("grok-build-cli")!
const kimiCli = getCliProviderDefinition("kimi-cli")!
const museCli = getCliProviderDefinition("muse-cli")!
const dshCli = getCliProviderDefinition("dsh-cli")!
const antigravityCli = getCliProviderDefinition("antigravity-cli")!

export const CUSTOM_LOADERS: Record<string, CustomLoader> = {
  "antigravity-cli": cliLoader({ providerID: "antigravity-cli", ...antigravityCli }),
  // Official DeepSeek cloud API — OpenAI-compatible (OpenCode: npm
  // @ai-sdk/openai-compatible + baseURL https://api.deepseek.com[/v1]).
  // Catalog already defines models + DEEPSEEK_API_KEY; pin baseURL so login
  // works without a user-authored provider block.
  deepseek: async () => ({
    autoload: false,
    options: {
      baseURL: "https://api.deepseek.com",
    },
  }),
  // Meta Model API (Muse Spark) — OpenCode recommends @ai-sdk/openai against
  // https://api.meta.ai/v1 so the Responses surface preserves encrypted
  // reasoning across tool turns. Accept both META_MODEL_API_KEY (models.dev)
  // and MODEL_API_KEY (Meta docs) via the catalog env list + process env merge.
  meta: async () => ({
    autoload: false,
    async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
      // Prefer Responses when the OpenAI SDK exposes it (matches OpenCode /
      // Meta Muse Spark guidance). Fall back to chat if unavailable.
      if (typeof sdk.responses === "function") return sdk.responses(modelID)
      if (typeof sdk.chat === "function") return sdk.chat(modelID)
      return sdk.languageModel(modelID)
    },
    options: {
      baseURL: "https://api.meta.ai/v1",
    },
  }),
  ...Object.fromEntries(
    Object.entries(LOCAL_LLM_RUNTIMES).map(([id, runtime]) => [
      id,
      runtime.discovery === "ollama"
        ? ollamaCompatibleLoader(id, runtime.envVar, runtime.defaultHost)
        : openAICompatibleLoader(id, runtime.envVar, runtime.defaultHost),
    ]),
  ),
  "ax-engine": axEngineLoader(),
  ...PRIVATE_GPU_LOADERS,
  "claude-code": cliLoader({
    providerID: "claude-code",
    binary: claudeCode.binary,
    args: claudeCode.args,
    parser: claudeCode.parser,
    promptMode: claudeCode.promptMode,
    promptFlag: claudeCode.promptFlag,
  }),
  "codex-cli": cliLoader({
    providerID: "codex-cli",
    binary: codexCli.binary,
    args: codexCli.args,
    parser: codexCli.parser,
    promptMode: codexCli.promptMode,
    promptFlag: codexCli.promptFlag,
  }),
  "grok-build-cli": cliLoader({
    providerID: "grok-build-cli",
    binary: grokBuildCli.binary,
    args: grokBuildCli.args,
    parser: grokBuildCli.parser,
    promptMode: grokBuildCli.promptMode,
    promptFlag: grokBuildCli.promptFlag,
  }),
  "kimi-cli": cliLoader({
    providerID: "kimi-cli",
    binary: kimiCli.binary,
    args: kimiCli.args,
    parser: kimiCli.parser,
    promptMode: kimiCli.promptMode,
    promptFlag: kimiCli.promptFlag,
  }),
  "muse-cli": cliLoader({
    providerID: "muse-cli",
    binary: museCli.binary,
    args: museCli.args,
    optionalArgs: museCli.optionalArgs,
    parser: museCli.parser,
    promptMode: museCli.promptMode,
    promptFlag: museCli.promptFlag,
    workspaceArg: museCli.workspaceArg,
  }),
  "dsh-cli": cliLoader({
    providerID: "dsh-cli",
    binary: dshCli.binary,
    args: dshCli.args,
    parser: dshCli.parser,
    promptMode: dshCli.promptMode,
    promptFlag: dshCli.promptFlag,
    workspaceArg: dshCli.workspaceArg,
  }),
}
