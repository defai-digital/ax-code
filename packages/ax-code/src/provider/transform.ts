import type { ModelMessage } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import type { JSONSchema } from "zod/v4/core"
import { mergeDeep } from "remeda"
import type { Provider } from "./provider"
import type { ModelsDev } from "./models"
import { Log } from "@/util/log"
import { Flag } from "@/flag/flag"
import { isRecord } from "@/util/record"
import { isQwen37MaxOrPlusModel } from "./model-capabilities"
import { modelIdFinalSegment, normalizeProviderModelId } from "./model-id"
import { isDedicatedPrivateGpuProviderID } from "./private-gpu/presets"
import { AX_ENGINE_PROVIDER_ID, AX_ENGINE_TIEL_CODER_35B_AXQ_MXFP4_MODEL_ID } from "./ax-engine/constants"
import { cliEffortVariants, cliModelEfforts } from "./cli/effort"
import { wrapThinkTagText, type ThinkTagName } from "./think-tags"
import { PromptCachePolicy } from "./prompt-cache-policy"
import { isKimiProtocol, isMiniMaxThinkingForcedOn, isOpenRouterGlm5, resolveProtocolProfile } from "./protocol-profile"

type Modality = NonNullable<ModelsDev.Model["modalities"]>["input"][number]

function mimeToModality(mime: string): Modality | undefined {
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("video/")) return "video"
  if (mime === "application/pdf") return "pdf"
  return undefined
}

function emptyFileData(data: unknown): boolean {
  if (data instanceof Uint8Array || data instanceof ArrayBuffer) return data.byteLength === 0
  if (typeof data !== "string") return false
  if (data.length === 0) return true
  // A data: URL whose base64 payload is empty.
  return /^data:[^,]*;base64,$/i.test(data)
}

export namespace ProviderTransform {
  const log = Log.create({ service: "provider.transform" })
  export const OUTPUT_TOKEN_MAX = Flag.AX_CODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX || 32_000
  // Qwen 3.7 Max's documented output limit is 65 536 tokens across all
  // non-Alibaba routes (TogetherAI, Vercel). We raise the cap
  // specifically for this model so callers get the full generation budget
  // without lifting OUTPUT_TOKEN_MAX for every other model.
  const QWEN37_MAX_OUTPUT_TOKENS = 65_536
  // DashScope and Token Plan both reserve `prompt + max_tokens` against a
  // sliding short-window quota *before* generation. Defaulting to 4k keeps
  // headroom for parallel agents and long-context requests while still letting
  // a single edit fit comfortably; users with tighter accounts can drop this
  // to 2048 / 1024 via AX_CODE_ALIBABA_OUTPUT_TOKEN_MAX.
  const ALIBABA_OUTPUT_TOKEN_MAX_DEFAULT = 4_096
  const ALIBABA_OUTPUT_TOKEN_MAX = Flag.AX_CODE_ALIBABA_OUTPUT_TOKEN_MAX || ALIBABA_OUTPUT_TOKEN_MAX_DEFAULT
  // Groq also rate-limits against the requested output reservation. The public
  // model ceiling is useful metadata, but using it as the default max_tokens
  // makes ordinary short prompts reserve 32k+ tokens and trip TPM limits.
  const GROQ_OUTPUT_TOKEN_MAX_DEFAULT = 4_096
  const GROQ_OUTPUT_TOKEN_MAX = Flag.AX_CODE_GROQ_OUTPUT_TOKEN_MAX || GROQ_OUTPUT_TOKEN_MAX_DEFAULT
  // Qwen 3.7 Max/Plus on Alibaba routes: the generic 4k cap is far too
  // conservative for models with 64k output capacity. Raise to 16k so
  // super-long runs get meaningful generation budget while still leaving
  // headroom for parallel agents on the DashScope short-window quota.
  const QWEN37_ALIBABA_OUTPUT_TOKEN_MAX = 16_384
  // Cap for `budgetTokens` (Token Plan) and `thinking_budget` (Coding Plan)
  // on Alibaba reasoning models. 8192 matches the value in the upstream
  // OpenCode example. The effective budget is clamped further by
  // maxOutputTokens (controlled by AX_CODE_ALIBABA_OUTPUT_TOKEN_MAX), so
  // there is no separate knob for this — adjusting output max already
  // covers throttling needs.
  const ALIBABA_THINKING_BUDGET_TOKENS = 8_192
  // Qwen 3.7 Max/Plus support up to 262k thinking budget per the snapshot's
  // reasoning_options. Raise the budget for these models so the reasoning
  // engine gets meaningful allocation on Alibaba routes.
  const QWEN37_ALIBABA_THINKING_BUDGET = 16_384

  // Maps npm package to the key the AI SDK expects for providerOptions.
  // The Vertex provider uses the same "google" key as the Gemini provider,
  // so variant options (thinkingConfig, reasoning effort) produced by
  // variants() land under the right namespace.
  export function providerOptionsKey(model: Provider.Model): string {
    return resolveProtocolProfile(model).providerOptionsKey
  }

  function normalizeMessages(
    msgs: ModelMessage[],
    model: Provider.Model,
    options: Record<string, unknown>,
  ): ModelMessage[] {
    // Anthropic thinking blocks (signatures, redacted data) must stay as
    // reasoning parts. Mapping them through openaiCompatible.reasoning_content
    // drops interleaved thinking on MiniMax Token Plan / minimax.io.
    //
    // providerOptions.openaiCompatible is an extension namespace only the
    // @ai-sdk/openai-compatible serializer reads. Native SDKs (OpenAI
    // Responses, OpenRouter/Together-style) must keep their native reasoning
    // parts, so the field conversion is gated on that SDK.
    const interleavedField =
      isAnthropicSdk(model.api.npm) ||
      model.api.npm !== "@ai-sdk/openai-compatible" ||
      typeof model.capabilities.interleaved !== "object"
        ? undefined
        : model.capabilities.interleaved.field

    // MiniMax on OpenAI-compat / private GPU emits <mm:think> in the text
    // stream. We parse those into reasoning parts for the UI, then fold them
    // back into tagged text on the next turn so vLLM does not see
    // `reasoning_content` (which MiniMax-M3 on PAI rejects). First-party
    // MiniMax uses Anthropic thinking blocks instead — do not fold those.
    // Return here so interleaved.field stripping cannot re-emit an empty
    // reasoning_content after the fold.
    const family = chatReasoningFamily(model)
    if (family === "minimax-m3" || family === "minimax-m2.7") {
      // Native Chat accepts reasoning_content. Explicit unsplit responses use
      // native <think> tags, never the private GPU <mm:think> format.
      if (options.reasoning_split === false) return foldThinkTagReasoning(msgs, "think")
    } else if (usesThinkTags(model)) return foldThinkTagReasoning(msgs)

    // DeepSeek requires a reasoning part on every assistant message, even when
    // empty. OpenCode injects one; without it some DeepSeek endpoints 400.
    if (isDeepSeekFamily(model)) msgs = padDeepSeekReasoning(msgs, model)

    // Whether we need to strip reasoning parts from assistant messages.
    //
    // Case 1 — interleaved.field declared (e.g. Kimi/Moonshot,
    // deepseek-reasoner, GLM on many providers): the model accepts reasoning on
    // input via a provider-specific top-level field. We strip the reasoning
    // PARTS and carry their text through providerOptions.openaiCompatible[field]
    // so the provider receives it in the expected position.
    //
    // Case 2 — the provider's API REJECTS `reasoning_content` on input assistant
    // messages. The @ai-sdk/openai-compatible serializer unconditionally emits
    // `reasoning_content` whenever a reasoning part is present, so for these
    // providers we must strip the parts before they reach the wire. Groq is the
    // known rejecter: "property 'reasoning_content' is unsupported" — even for
    // reasoning-capable models like gpt-oss and qwen3.6-27b. The same models
    // fail the same way when reached through AX Trust (or any other
    // openai-compatible gateway) because the SDK still emits reasoning_content.
    //
    // All other openai-compatible models are left untouched: many providers
    // (DeepSeek, Qwen, etc.) accept reasoning_content on input and benefit from
    // cross-turn reasoning carry-over. Stripping would silently degrade their
    // quality, so we do NOT strip by default.
    const mustStrip = Boolean(interleavedField) || rejectsReasoningContentOnInput(model)
    if (mustStrip) {
      const field = interleavedField
      msgs = msgs.map((msg) => {
        if (msg.role !== "assistant" || !Array.isArray(msg.content)) return msg

        // Single pass: collect reasoning text and the non-reasoning content
        // simultaneously. The previous impl ran two filter() passes over the
        // same array — visible on long assistant turns with many parts.
        let reasoningText = ""
        const filteredContent: typeof msg.content = []
        for (const part of msg.content as Array<{ type: string; text?: string }>) {
          if (part.type === "reasoning") {
            if (part.text) reasoningText += part.text
          } else {
            filteredContent.push(part as (typeof msg.content)[number])
          }
        }

        // When an interleaved field is declared, carry the reasoning text
        // through providerOptions so the provider receives it in its expected
        // top-level position. Otherwise the parts are simply dropped (the
        // provider rejects reasoning_content, so there is nothing to carry).
        if (field) {
          // Preserve already-normalized history when there are no new reasoning
          // bytes; a second normalization must not erase the original field.
          // Always set the interleaved field, including when empty. DeepSeek
          // (and some GLM/Kimi routes) reject a missing reasoning_content on
          // follow-up assistant turns even if this turn had no thinking.
          //
          // reasoning_details is a structured array on the wire, so the plain
          // string form is invalid there: emit `{ type: "reasoning.text", text }`
          // and keep an existing array when this pass added no reasoning bytes.
          const existing = (
            msg.providerOptions as
              | { openaiCompatible?: Record<string, string | Array<{ type: string; text: string }>> }
              | undefined
          )?.openaiCompatible
          const carried =
            field === "reasoning_details"
              ? reasoningText
                ? [{ type: "reasoning.text", text: reasoningText }]
                : Array.isArray(existing?.reasoning_details)
                  ? existing.reasoning_details
                  : []
              : reasoningText || (typeof existing?.[field] === "string" ? existing[field] : "")
          return {
            ...msg,
            content: filteredContent,
            providerOptions: {
              ...msg.providerOptions,
              openaiCompatible: {
                ...existing,
                [field]: carried,
              },
            },
          }
        }

        return {
          ...msg,
          content: filteredContent,
        }
      })
    }

    // Anthropic (and MiniMax's Anthropic-compatible API) reject empty
    // assistant content. OpenCode filters these before the wire.
    if (isAnthropicSdk(model.api.npm)) msgs = filterEmptyAnthropicContent(msgs)
    return msgs
  }

  // Providers whose API rejects `reasoning_content` on INPUT assistant messages.
  // The @ai-sdk/openai-compatible serializer emits this field unconditionally
  // whenever a reasoning part is present, so for these providers we strip the
  // reasoning parts in normalizeMessages before they reach the wire. This is an
  // explicit denylist rather than a broad default because hundreds of
  // openai-compatible reasoning models (DeepSeek-R1, Qwen, etc. on many
  // providers) accept and benefit from reasoning_content carry-over; stripping
  // by default would silently degrade their multi-turn reasoning quality.
  function rejectsReasoningContentOnInput(model: Provider.Model): boolean {
    if (model.api.npm !== "@ai-sdk/openai-compatible") return false
    // Ornith's Qwen-style chat template drops historical thinking on its own,
    // so carried-over reasoning_content is discarded server-side at best and
    // rejected by stricter local servers (ax-engine) at worst. Strip it
    // client-side: reasoning parsed out of prefilled think blocks (see
    // assumesPrefilledThinkBlock) must never reach the wire.
    if (isOrnithFamily(model)) return true
    if (model.providerID === "groq") return true
    // gpt-oss on Groq-compatible gateways (AX Trust groq-openai, custom
    // OpenAI-compatible Groq, etc.) rejects the same field. Do not key this
    // off the Trust provider ID: DeepSeek/Qwen on that gateway must keep
    // reasoning carry-over.
    return isGptOssFamily(model)
  }

  function isGptOssFamily(model: Provider.Model): boolean {
    const id = `${model.id} ${model.api.id}`.toLowerCase()
    return id.includes("gpt-oss")
  }

  function unsupportedParts(msgs: ModelMessage[], model: Provider.Model): ModelMessage[] {
    return msgs.map((msg) => {
      if (msg.role !== "user" || !Array.isArray(msg.content)) return msg

      const filtered = msg.content.map((part) => {
        if (part.type !== "file" && part.type !== "image") return part

        // Parse the image source once. For data: URLs the previous impl ran a
        // greedy regex `/^data:([^;]+);base64,(.*)$/` against the full string
        // and a separate `split(";")[0].replace("data:", "")` — both scan the
        // entire base64 payload (potentially megabytes). Use indexOf so we
        // never touch the payload bytes for header parsing.
        let mime: string
        if (part.type === "image") {
          const imageStr = part.image.toString()
          if (/^data:/i.test(imageStr)) {
            const semiIdx = imageStr.indexOf(";", 5)
            mime = semiIdx === -1 ? imageStr.slice(5) : imageStr.slice(5, semiIdx)
            // Empty `data:<mime>;base64,` — payload is empty.
            if (semiIdx !== -1) {
              const commaIdx = imageStr.indexOf(",", semiIdx + 1)
              if (
                commaIdx === imageStr.length - 1 &&
                imageStr.slice(semiIdx + 1, commaIdx).toLowerCase() === "base64"
              ) {
                return {
                  type: "text" as const,
                  text: "ERROR: Image file is empty or corrupted. Please provide a valid image.",
                }
              }
            }
          } else {
            // Non-data URLs (https://, etc.) are images by default — they
            // originated from image parts. Use an image mime so the modality
            // check below can verify the model supports image input instead
            // of silently passing through.
            mime = "image/unknown"
          }
        } else {
          mime = part.mediaType
          // In the request middleware the SDK has already converted image
          // parts to file parts with `data`, so an empty image arrives here.
          if (mime.toLowerCase().startsWith("image/") && emptyFileData(part.data)) {
            return {
              type: "text" as const,
              text: "ERROR: Image file is empty or corrupted. Please provide a valid image.",
            }
          }
        }
        const filename = part.type === "file" ? part.filename : undefined
        const modality = mimeToModality(mime)
        if (!modality) return part
        if (model.capabilities.input[modality]) return part

        const name = filename ? `"${filename}"` : modality
        return {
          type: "text" as const,
          text: `ERROR: Cannot read ${name} (this model does not support ${modality} input). Inform the user.`,
        }
      })

      return { ...msg, content: filtered }
    })
  }

  export function message(msgs: ModelMessage[], model: Provider.Model, options: Record<string, unknown>) {
    msgs = unsupportedParts(msgs, model)
    msgs = normalizeMessages(msgs, model, options)
    msgs = normalizeToolThoughtSignatures(msgs, model)
    // Official Qwen 3.x / Ornith / Holo3 / MiniMax jinja raise when system
    // turns are not a single leading message. MiniMax's chat template only
    // extracts messages[0] if it is system; extra system turns leak into
    // conversation and produce garbled tool markup / abnormal replies.
    // AX Code emits several system blocks (env, family prompt, craft, cache).
    if (requiresSingleLeadingSystem(model)) msgs = collapseToSingleLeadingSystem(msgs)
    if (shouldApplyCaching(model, options, msgs)) {
      msgs = applyCaching(msgs, model)
    }
    return msgs
  }

  function normalizeToolThoughtSignatures(msgs: ModelMessage[], model: Provider.Model): ModelMessage[] {
    if (model.api.npm !== "@ai-sdk/openai-compatible") return msgs
    // The compatible SDK reads response signatures under its configured
    // provider name, but serializes tool-call signatures only from google.
    // Bridge the active provider's metadata without changing stored history
    // or borrowing signatures from another provider after a model switch.
    const key = model.providerID.split(".")[0].trim()
    return msgs.map((msg) => {
      if (msg.role !== "assistant" || !Array.isArray(msg.content)) return msg
      return {
        ...msg,
        content: msg.content.map((part) => {
          if (part.type !== "tool-call") return part
          const signature = part.providerOptions?.[key]?.thoughtSignature
          if (typeof signature !== "string" || !signature || part.providerOptions?.google?.thoughtSignature != null) {
            return part
          }
          return {
            ...part,
            providerOptions: {
              ...part.providerOptions,
              google: { ...part.providerOptions?.google, thoughtSignature: signature },
            },
          }
        }),
      }
    })
  }

  function systemText(content: ModelMessage["content"]): string {
    if (typeof content === "string") return content
    if (!Array.isArray(content)) return ""
    return content
      .map((part) => {
        if (typeof part === "string") return part
        if (
          part &&
          typeof part === "object" &&
          "text" in part &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          return (part as { text: string }).text
        }
        return ""
      })
      .filter(Boolean)
      .join("\n")
  }

  function collapseToSingleLeadingSystem(msgs: ModelMessage[]): ModelMessage[] {
    const systems = msgs.filter((msg) => msg.role === "system")
    if (systems.length === 0) return msgs
    // MiniMax / Qwen / DeepSeek jinja only treat messages[0] as system.
    // A lone system that is not already first still has to move to the front.
    if (systems.length === 1 && msgs[0] === systems[0]) return msgs
    const merged = systems
      .map((msg) => systemText(msg.content).trim())
      .filter(Boolean)
      .join("\n\n")
    const [first] = systems
    return [{ ...first, role: "system", content: merged }, ...msgs.filter((msg) => msg.role !== "system")]
  }

  // Mirrors OpenCode: stamp cache_control on the first two system messages and
  // the last two non-system messages so the stable prefix can be reused.
  function applyCaching(msgs: ModelMessage[], model: Provider.Model): ModelMessage[] {
    const system = msgs.filter((msg) => msg.role === "system").slice(0, 2)
    const final = msgs.filter((msg) => msg.role !== "system").slice(-2)

    const providerOptions = {
      anthropic: {
        cacheControl: { type: "ephemeral" },
      },
      openrouter: {
        cacheControl: { type: "ephemeral" },
      },
      bedrock: {
        cachePoint: { type: "default" },
      },
      openaiCompatible: {
        cache_control: { type: "ephemeral" },
      },
      alibaba: {
        cacheControl: { type: "ephemeral" },
      },
    }

    const seen = new Set<ModelMessage>()
    for (const msg of [...system, ...final]) {
      if (seen.has(msg)) continue
      seen.add(msg)

      const useMessageLevelOptions =
        model.providerID === "anthropic" ||
        model.providerID.includes("bedrock") ||
        model.api.npm === "@ai-sdk/amazon-bedrock"
      const shouldUseContentOptions = !useMessageLevelOptions && Array.isArray(msg.content) && msg.content.length > 0

      if (shouldUseContentOptions) {
        const lastContent = msg.content[msg.content.length - 1] as { type?: string; providerOptions?: object }
        const attachable =
          lastContent &&
          typeof lastContent === "object" &&
          lastContent.type !== "tool-approval-request" &&
          lastContent.type !== "tool-approval-response" &&
          lastContent.type !== "tool-call" &&
          lastContent.type !== "tool-result"
        if (attachable) {
          lastContent.providerOptions = mergeDeep(lastContent.providerOptions ?? {}, providerOptions)
          continue
        }
      }

      msg.providerOptions = mergeDeep(msg.providerOptions ?? {}, providerOptions)
    }

    return msgs
  }

  function hasExplicitCacheControl(msg: ModelMessage): boolean {
    return Boolean(
      msg.providerOptions?.["openaiCompatible"]?.["cache_control"] ||
        msg.providerOptions?.["anthropic"]?.["cacheControl"] ||
        msg.providerOptions?.["alibaba"]?.["cacheControl"],
    )
  }

  function shouldApplyCaching(model: Provider.Model, options: Record<string, unknown>, msgs?: ModelMessage[]): boolean {
    // ADR-247: explicit compatibility.cache_format on the provider config.
    // Only one value is an early-out here: "none" disables cache_control
    // regardless of every other signal. "breakpoints" is the default-heuristic
    // path (it routes through the same `applyCaching` below); "auto" and
    // missing are byte-identical to today.
    const cacheFormat = readCacheFormat(options)
    if (cacheFormat === "none") return false
    // An explicit model policy owns stable-block annotations in the session
    // layer. Never add positional markers to dynamic messages or rescue an
    // unknown/off mode when that layer intentionally emitted no markers.
    if (model.options?.promptCacheMode !== undefined) return false
    const usesAnthropicAutomaticCaching =
      options.cacheControl !== undefined &&
      (model.api.npm === "@ai-sdk/anthropic" || model.api.npm === "@ai-sdk/google-vertex/anthropic")
    if (usesAnthropicAutomaticCaching) return false
    if (model.api.npm === "@ai-sdk/gateway") return false
    // If the caller already attached explicit cache-control annotations (e.g.
    // llm-impl.ts via PromptCachePolicy), do not overwrite them with the
    // position-based heuristic. This keeps dynamic blocks from being incorrectly
    // marked cacheable when the system prompt is collapsed.
    if (msgs?.some((m) => m.role === "system" && hasExplicitCacheControl(m))) return false
    if (PromptCachePolicy.honorsExplicitCache(model.providerID)) return true
    if (cacheFormat === "breakpoints") {
      // Force breakpoint placement even on models the default heuristic would
      // skip. We still avoid the early-out cases above (model promptCacheMode,
      // gateway, automatic anthropic caching).
      return true
    }
    return (
      model.providerID === "anthropic" ||
      model.providerID === "google-vertex-anthropic" ||
      model.api.id.includes("anthropic") ||
      model.api.id.includes("claude") ||
      model.id.includes("anthropic") ||
      model.id.includes("claude") ||
      model.api.npm === "@ai-sdk/anthropic" ||
      model.api.npm === "@ai-sdk/alibaba"
    )
  }

  // ADR-247: read compatibility.cache_format from the merged provider options
  // blob. The options object is a Record<string, unknown> in this layer so we
  // accept any nesting shape; invalid values are coerced to undefined (the
  // config layer already rejects unknowns, so a stray string can only arrive
  // from a programmatic caller that bypassed zod).
  function readCacheFormat(options: Record<string, unknown>): "auto" | "breakpoints" | "none" | undefined {
    const compatibility = options["compatibility"]
    if (!compatibility || typeof compatibility !== "object") return undefined
    const value = (compatibility as { cache_format?: unknown }).cache_format
    if (value === "auto" || value === "breakpoints" || value === "none") return value
    return undefined
  }

  export function isKimiFamily(model: {
    id?: string
    providerID: string
    api: { id: string; url?: string }
    family?: string
    name?: string
  }): boolean {
    return isKimiProtocol(model)
  }

  export function isMuseFamily(model: {
    id?: string
    providerID: string
    api: { id: string }
    family?: string
  }): boolean {
    if (model.providerID === "meta" || model.providerID === "muse-cli") return true
    const segment = model.id ? modelIdFinalSegment(model.id).toLowerCase() : ""
    const blob = `${segment} ${model.api.id} ${model.family ?? ""}`.toLowerCase()
    return blob.includes("muse")
  }

  export function isOrnithFamily(model: {
    id?: string
    providerID: string
    api: { id: string; url?: string }
    family?: string
  }): boolean {
    // Check the declared family first — fastest path and consistent with how
    // hasFamily() resolves other model families (qwen, gemini, etc.).
    if (model.family?.toLowerCase() === "ornith") return true

    if ([model.providerID, model.api.id, model.id].some((id) => id?.toLowerCase().includes("ornith"))) return true

    // Some OpenAI-compatible gateways expose an alias as the model id while
    // retaining the upstream family in the route URL. Keep this secondary
    // signal boundary-aware so a hostname such as `ornithology.example` or
    // `ornith-api.example` does not accidentally select Ornith-specific
    // request shaping. Only match `ornith` in the URL path or query string,
    // not in the hostname. Case-insensitive: aliased routes commonly keep
    // the upstream capitalization (`/models/Ornith-1.0-35B`).
    try {
      const parsed = new URL(model.api.url ?? "")
      return /\/ornith(?:[\.\-_]|$)/i.test(parsed.pathname) || /[?&]ornith=/i.test(parsed.search)
    } catch {
      return false
    }
  }

  // Ornith's chat template prefills `<think>` into the generation prompt when
  // thinking is enabled, so the response stream opens with bare reasoning
  // text and only the closing `</think>` is generated. Servers that do not
  // parse think blocks into reasoning_content (ax-engine today) deliver that
  // reasoning as ordinary text; the think-tag stream parser must start inside
  // a reasoning block for exactly these requests. Auxiliary calls
  // (smallOptions: enable_thinking=false) have no prefill and must not match.
  export function assumesPrefilledThinkBlock(model: Provider.Model, options: Record<string, any>): boolean {
    if (model.api.npm !== "@ai-sdk/openai-compatible") return false
    if (!isOrnithFamily(model)) return false
    const kwargs = options["chat_template_kwargs"]
    return isRecord(kwargs) && kwargs["enable_thinking"] === true
  }

  // Official Qwen 3.x ChatML (and Ornith / Holo3 fine-tunes) reject any
  // system turn that is not messages[0]. MiniMax's jinja does the same by
  // only extracting the first system message and treating the rest as
  // conversation. DeepSeek V3/V4 concatenates every system turn into one
  // prefix — collapsing client-side matches that encoder. Same 400
  // Ornith-397B hit on PAI.
  // Match the final model-id segment, api id, and declared family — not the
  // full `provider/model` path — so prefixes like `accounts/deepseek-tools/...`
  // cannot steal family-specific collapse. Dashed/dashless spellings still
  // match after separator normalization (`qwen-3-7-max` == `qwen3.7-max`).
  export function requiresSingleLeadingSystem(model: {
    id?: string
    providerID: string
    api: { id: string }
    family?: string
  }): boolean {
    // These audited managed aliases use a Qwen-derived template that merges
    // leading system messages. Keep transient context out of its KV prefix.
    if (model.providerID === AX_ENGINE_PROVIDER_ID && model.api.id === AX_ENGINE_TIEL_CODER_35B_AXQ_MXFP4_MODEL_ID)
      return true
    if (isOrnithFamily(model)) return true
    const segment = model.id ? modelIdFinalSegment(model.id).toLowerCase() : ""
    const blob = `${segment} ${model.api.id} ${model.family ?? ""}`.toLowerCase()
    const normalized = normalizeProviderModelId(blob)
    return (
      blob.includes("qwen3") ||
      blob.includes("holo3") ||
      blob.includes("holo-3") ||
      blob.includes("minimax") ||
      blob.includes("deepseek") ||
      normalized.includes("qwen3") ||
      normalized.includes("holo3") ||
      normalized.includes("minimax") ||
      normalized.includes("deepseek")
    )
  }

  function shouldSetPromptCacheKey(input: {
    model: Provider.Model
    providerOptions?: Record<string, any>
    longAgent?: boolean
  }): boolean {
    if (input.providerOptions?.setCacheKey === true) return true
    if (isKimiFamily(input.model)) return true
    if (input.model.providerID === "alibaba-pai") return true
    if (input.model.providerID === "venice") return true
    if (isAlibabaThinkingModel(input.model) && input.longAgent) return true
    return false
  }

  export function temperature(model: Provider.Model) {
    // Official Ornith serving recipes use 0.6 / 0.95. Check before the Qwen
    // family match so a declared qwen* family does not override it.
    if (isOrnithFamily(model)) return 0.6
    if (hasFamily(model, "qwen")) return 0.55
    if (hasFamily(model, "gemini")) return 1.0
    if (hasFamily(model, "glm")) return 1.0
    if (isMinimaxM2(model)) return 1.0
    if (isKimiFamily(model)) {
      const id = `${model.id} ${model.api.id}`.toLowerCase()
      // K2.5 / thinking / k2p follow OpenCode (1.0). Base K2 stays 0.6.
      if (["thinking", "k2.", "k2p", "k2-5"].some((token) => id.includes(token))) return 1.0
      if (id.includes("kimi-k2")) return 0.6
    }
    return undefined
  }

  export function topP(model: Provider.Model) {
    if (isOrnithFamily(model)) return 0.95
    if (hasFamily(model, "qwen")) return 1
    if (isMinimaxM2(model) || hasFamily(model, "gemini")) return 0.95
    const id = `${model.id} ${model.api.id}`.toLowerCase()
    if (["kimi-k2.5", "kimi-k2p5", "kimi-k2-5"].some((token) => id.includes(token))) return 0.95
    if (id.includes("deepseek-v4-flash")) return 0.95
    return undefined
  }

  export function topK(model: Provider.Model) {
    const id = model.id.toLowerCase()
    if (isMinimaxM2(model)) {
      // Versioned m2 models (m2.1/m2.5/m2.7 and their dashed/dashless
      // spellings) use a wider top-k than the base m2.
      return /m2[.-]?\d/.test(id) ? 40 : 20
    }
    if (hasFamily(model, "gemini")) return 64
    return undefined
  }

  const WIDELY_SUPPORTED_EFFORTS = ["low", "medium", "high"]
  const ANTHROPIC_EFFORTS = ["low", "medium", "high", "max"]

  // Anthropic thinking budget per effort tier. budgetTokens must stay below
  // the request's max_tokens, which maxOutputTokens caps at OUTPUT_TOKEN_MAX
  // (32k), so 16k always leaves room for actual output.
  const ANTHROPIC_THINKING_BUDGETS: Record<string, number> = {
    low: 2_048,
    medium: 8_192,
    high: 16_384,
  }

  // Match against the declared family when available, otherwise only the
  // final model-id segment. This avoids substring matches from provider or
  // account prefixes such as `accounts/qwen-tools/...` while still matching
  // ids like `google/gemini-3-flash` and family aliases such as
  // `gemini-flash`. A digit directly after the family name counts as a
  // boundary too: dashless catalog spellings like `qwen3.7-max` / `glm5.2`
  // carry the version where a separator would be and must not lose their
  // family-specific shaping (sampling, output caps, variant suppression).
  function hasFamily(model: Provider.Model, family: string): boolean {
    const matches = (value?: string) => {
      if (!value) return false
      if (!value.startsWith(family)) return false
      const next = value[family.length]
      return next === undefined || /[^a-z]/.test(next)
    }
    const segment = model.id ? modelIdFinalSegment(model.id).toLowerCase() : undefined
    const declared = model.family?.toLowerCase()
    return matches(segment) || matches(declared)
  }

  // "minimax-m2" family, including the dashless id spellings (minimax-m25 ==
  // minimax-m2.5) some providers use. hasFamily accepts those since digit
  // adjacency became a version boundary; the regex fallback keeps matching
  // explicit multi-digit forms regardless of how the family is declared.
  function isMinimaxM2(model: Provider.Model): boolean {
    if (hasFamily(model, "minimax-m2")) return true
    const segment = modelIdFinalSegment(model.id).toLowerCase()
    return /^minimax-m2\d/.test(segment)
  }

  function isMinimax(model: Provider.Model): boolean {
    if (hasFamily(model, "minimax")) return true
    const segment = modelIdFinalSegment(model.id).toLowerCase()
    const api = model.api.id.toLowerCase()
    return segment.includes("minimax") || api.includes("minimax")
  }

  // Broad on purpose: quantized private-GPU SKUs (`MiniMax-M3-MXFP8`) need
  // the M3 think-tag handling too. Native Chat contracts use the exact
  // protocol family instead.
  function isMinimaxM3(model: Provider.Model): boolean {
    const segment = modelIdFinalSegment(model.id).toLowerCase()
    const api = model.api.id.toLowerCase()
    return segment.includes("minimax-m3") || api.includes("minimax-m3")
  }

  // MiniMax-M4: thinking is always on (`thinking: {type: "disabled"}` 400s)
  // and depth is tuned with `output_config.effort` (low/medium/high/xhigh/max,
  // server default max) on the Anthropic-compatible route. Temperature and
  // top_p are ignored server-side. Only the first-party Anthropic route is
  // verified; gateway OpenAI-compatible deployments keep generic handling.
  function isMinimaxM4(model: Provider.Model): boolean {
    const segment = modelIdFinalSegment(model.id).toLowerCase()
    const api = model.api.id.toLowerCase()
    return segment.includes("minimax-m4") || api.includes("minimax-m4")
  }

  function minimaxThinkingForcedOn(model: Provider.Model): boolean {
    return isMiniMaxThinkingForcedOn(model.api.id) || isMiniMaxThinkingForcedOn(model.id)
  }

  // GLM 5.2 across every catalog spelling: `glm-5.2`, `glm-5-2`, `glm5.2`,
  // `glm52`, `glm_5_2`, and the p-form `glm-5p2`. A single boundary-aware
  // pattern replaces the old substring token list, which missed the
  // dashless/underscore spellings (silently dropping the documented
  // high/xhigh effort knobs) and false-matched longer versions such as
  // `glm-5.25`. Boundary before `glm` rejects unrelated tokens; the
  // (?!\d) lookahead rejects `glm-5.25`-style major.minor extensions while
  // still matching suffixed SKUs like `glm-5.2-fast` / `glm-5.2[1m]`.
  function isGlm52(model: Provider.Model): boolean {
    const blob = `${model.id} ${model.api.id}`.toLowerCase()
    return /(?:^|[^a-z0-9])glm[._\-]?5(?:[._\-]?2|p2)(?!\d)/.test(blob)
  }

  function isZaiProvider(providerID: string): boolean {
    return providerID.startsWith("zai") || providerID.startsWith("zhipuai")
  }

  function isPrivateGpuProvider(providerID: string): boolean {
    // Dedicated private-GPU vendors (PAI-EAS-style endpoints). The provider
    // list is owned by private-gpu/presets.ts so this shaping and the
    // capability registry's catch-all cannot drift apart.
    return isDedicatedPrivateGpuProviderID(providerID)
  }

  function isDeepSeekFamily(model: Provider.Model): boolean {
    if (hasFamily(model, "deepseek")) return true
    const segment = model.id ? modelIdFinalSegment(model.id).toLowerCase() : ""
    return `${segment} ${model.api.id}`.toLowerCase().includes("deepseek")
  }

  function padDeepSeekReasoning(msgs: ModelMessage[], model: Provider.Model): ModelMessage[] {
    return msgs.map((msg) => {
      if (msg.role !== "assistant") return msg
      const parts = Array.isArray(msg.content) ? msg.content : []
      const reasoning = parts.filter((part) => part.type === "reasoning")
      // The compatible SDK omits empty reasoning parts on the wire. Preserve
      // the explicit field even when gateway discovery omitted interleaved
      // metadata, and retain history already normalized into provider options.
      if (
        model.api.npm === "@ai-sdk/openai-compatible" &&
        !rejectsReasoningContentOnInput(model) &&
        !reasoning.some((part) => part.text.length > 0)
      ) {
        const existing = msg.providerOptions?.openaiCompatible
        msg = {
          ...msg,
          providerOptions: {
            ...msg.providerOptions,
            openaiCompatible: {
              ...existing,
              reasoning_content: typeof existing?.reasoning_content === "string" ? existing.reasoning_content : "",
            },
          },
        }
      }
      if (Array.isArray(msg.content)) {
        if (msg.content.some((part) => part.type === "reasoning")) return msg
        return { ...msg, content: [...msg.content, { type: "reasoning", text: "" }] }
      }
      return {
        ...msg,
        content: [
          ...(msg.content ? [{ type: "text" as const, text: msg.content }] : []),
          { type: "reasoning" as const, text: "" },
        ],
      }
    })
  }

  function isAnthropicSdk(npm: string): boolean {
    return npm === "@ai-sdk/anthropic" || npm === "@ai-sdk/google-vertex/anthropic"
  }

  // Tag-style thinking: MiniMax-M3 on dedicated GPU (PAI/vLLM) writes
  // `<mm:think>` into the text stream. MiniMax-M2.x gateways use native
  // `reasoning_content`; folding those into tags drops the interleaved
  // field and garbles follow-up turns. DashScope MiniMax uses
  // enable_thinking instead. First-party MiniMax (minimax.io / Token Plan)
  // uses Anthropic thinking blocks — folding those into tagged text drops
  // signatures and breaks interleaved thinking.
  function usesThinkTags(model: Provider.Model): boolean {
    if (isAlibabaPlanProvider(model.providerID)) return false
    if (isAnthropicSdk(model.api.npm)) return false
    if (model.api.npm !== "@ai-sdk/openai-compatible") return false
    return isMinimaxM3(model)
  }

  // Mirrors OpenCode: Anthropic-compatible APIs 400 on empty string content
  // and empty text/reasoning parts that have no signature to replay.
  function filterEmptyAnthropicContent(msgs: ModelMessage[]): ModelMessage[] {
    return msgs
      .map((msg) => {
        if (typeof msg.content === "string") {
          if (msg.content === "") return undefined
          return msg
        }
        if (!Array.isArray(msg.content)) return msg
        const filtered = msg.content.filter((part) => {
          if (part.type === "text") return part.text !== ""
          if (part.type === "reasoning") {
            return (
              part.text.trim().length > 0 ||
              part.providerOptions?.anthropic?.signature != null ||
              part.providerOptions?.anthropic?.redactedData != null
            )
          }
          return true
        })
        if (filtered.length === 0) return undefined
        return { ...msg, content: filtered }
      })
      .filter((msg): msg is ModelMessage => msg !== undefined && msg.content !== "")
  }

  function foldThinkTagReasoning(msgs: ModelMessage[], tag: ThinkTagName = "mm:think"): ModelMessage[] {
    return msgs.map((msg) => {
      if (msg.role !== "assistant" || !Array.isArray(msg.content)) return msg
      let reasoningText = ""
      let hadReasoning = false
      const rest: typeof msg.content = []
      for (const part of msg.content as Array<{ type: string; text?: string }>) {
        if (part.type === "reasoning") {
          hadReasoning = true
          if (part.text) reasoningText += part.text
        } else {
          rest.push(part as (typeof msg.content)[number])
        }
      }
      // Always drop reasoning parts. An empty leftover part still makes the
      // OpenAI-compat SDK emit `reasoning_content`, which MiniMax-M3 on PAI
      // rejects with 400.
      if (!hadReasoning) return msg
      if (reasoningText) {
        const tagged = wrapThinkTagText(reasoningText, tag)
        const firstText = rest.findIndex((part) => part.type === "text")
        if (firstText >= 0) {
          const part = rest[firstText] as { type: "text"; text: string }
          rest[firstText] = { ...part, text: `${tagged}\n${part.text}` }
        } else {
          rest.unshift({ type: "text", text: tagged } as (typeof msg.content)[number])
        }
      }
      return { ...msg, content: rest }
    })
  }

  // DashScope Coding Plan / Token Plan only. Dedicated PAI-EAS GPU services
  // use the same `alibaba-` prefix but are not subject to Model Studio
  // short-window reservation or DashScope thinking params.
  function isAlibabaPlanProvider(providerID: string) {
    return providerID.startsWith("alibaba-coding-plan") || providerID.startsWith("alibaba-token-plan")
  }

  // Any reasoning-capable Alibaba model on an OpenAI-compat endpoint goes
  // through DashScope's documented `enable_thinking` + `thinking_budget`
  // params. Capability-driven so newly added reasoning models pick up
  // thinking automatically. The npm guard keeps a future Anthropic-SDK
  // Alibaba endpoint from accidentally matching this path — that endpoint
  // would need the Anthropic `thinking` block instead.
  function isAlibabaThinkingModel(model: Provider.Model) {
    if (!isAlibabaPlanProvider(model.providerID)) return false
    if (model.api.npm !== "@ai-sdk/openai-compatible") return false
    return Boolean(model.capabilities.reasoning)
  }

  // Token Plan / Coding Plan (DashScope) short-window token reservation.
  // The cap applies regardless of model family because reservation is
  // computed by the platform, not the model. PAI-EAS is excluded.
  function isAlibabaShortWindowProvider(model: Provider.Model) {
    return isAlibabaPlanProvider(model.providerID)
  }

  function supportsAnthropicEffort(model: Provider.Model) {
    const id = `${model.id} ${model.api.id}`.toLowerCase().replaceAll(".", "-")
    return (
      /claude-opus-?4-[5-8](?:$|[^0-9])/.test(id) ||
      /claude-sonnet-?4-6(?:$|[^0-9])/.test(id) ||
      /claude-(?:fable|mythos|sonnet|opus)-?5(?:$|[^0-9])/.test(id) ||
      id.includes("claude-mythos-preview")
    )
  }

  function isAnthropicOpus45(model: Provider.Model) {
    const id = `${model.id} ${model.api.id}`.toLowerCase().replaceAll(".", "-")
    return /claude-opus-?4-5(?:$|[^0-9])/.test(id)
  }

  function usesAnthropicAdaptiveThinking(model: Provider.Model) {
    const id = `${model.id} ${model.api.id}`.toLowerCase().replaceAll(".", "-")
    return /claude-(?:opus-?4-[6-8]|sonnet-?4-6|opus-?5)(?:$|[^0-9])/.test(id)
  }

  function alibabaThinkingBudget(model: Provider.Model, requested?: unknown) {
    const max = maxOutputTokens(model)
    const value = typeof requested === "number" && Number.isFinite(requested) && requested > 0 ? requested : max
    const budgetCap = isQwen37MaxOrPlusModel(model.id ?? "")
      ? QWEN37_ALIBABA_THINKING_BUDGET
      : ALIBABA_THINKING_BUDGET_TOKENS
    return Math.min(Math.floor(value), max, budgetCap)
  }

  // Exact upstream IDs with documented Chat controls. Native SDKs have
  // independent serialization contracts; the installed DeepSeek SDK drops
  // reasoningEffort. Local/private deployments retain their own dialects.
  function chatReasoningFamily(model: Provider.Model) {
    return resolveProtocolProfile(model).reasoningFamily
  }

  function currentChatVariants(model: Provider.Model): Record<string, Record<string, any>> | undefined {
    const family = chatReasoningFamily(model)
    if (family === "qwen3.8")
      return {
        low: { reasoningEffort: "low" },
        medium: { reasoningEffort: "medium" },
        high: { reasoningEffort: "xhigh" }, // Keep the existing user-facing alias.
        xhigh: { reasoningEffort: "xhigh" },
      }
    if (family === "qwen4")
      return {
        low: { reasoningEffort: "low" },
        high: { reasoningEffort: "high" }, // A real GA level, not the 3.8 alias.
        xhigh: { reasoningEffort: "xhigh" },
        // The GA server default is high; autonomous/recovery deep must not
        // land below the top tier.
        deep: { reasoningEffort: "xhigh" },
      }
    if (family === "glm5" || family === "deepseek-v4")
      return {
        low: { reasoningEffort: "low" },
        high: { reasoningEffort: "high" },
        max: { reasoningEffort: "max" },
        // GLM defaults to max. Autonomous/recovery deep must not lower it.
        ...(family === "glm5" ? { deep: { reasoningEffort: "max" } } : {}),
      }
    return undefined
  }

  function glm52ReasoningVariants(model: Provider.Model): Record<string, Record<string, any>> | undefined {
    if (!isGlm52(model)) return undefined
    // z.ai wire shape is locked empty until ADR-040 M2. Private GPU / vLLM
    // rejects OpenAI reasoningEffort (think-tags or native reasoning_content).
    if (isZaiProvider(model.providerID) || isPrivateGpuProvider(model.providerID)) return undefined
    if (model.api.npm === "@openrouter/ai-sdk-provider") {
      return {
        high: { reasoning: { effort: "high" } },
        xhigh: { reasoning: { effort: "xhigh" } },
      }
    }
    if (model.api.npm === "@ai-sdk/openai-compatible") {
      return {
        high: { reasoningEffort: "high" },
        max: { reasoningEffort: "max" },
      }
    }
    if (model.api.npm === "@ai-sdk/anthropic") {
      return {
        high: { effort: "high" },
        max: { effort: "max" },
      }
    }
    return undefined
  }

  function minimaxM3ReasoningVariants(model: Provider.Model): Record<string, Record<string, any>> | undefined {
    if (!isMinimaxM3(model)) return undefined
    if (!["@ai-sdk/anthropic", "@ai-sdk/openai-compatible"].includes(model.api.npm)) return undefined
    // M3.1+ always thinks: a `none` variant would send the rejected disabled
    // shape, and `thinking` would only restate the default.
    if (minimaxThinkingForcedOn(model)) return {}
    // PAI / vLLM MiniMax uses <mm:think> tags, not Anthropic thinking blocks.
    if (isPrivateGpuProvider(model.providerID)) return undefined
    if (["nvidia", "lilac"].includes(model.providerID)) {
      return {
        none: { chat_template_kwargs: { thinking_mode: "disabled" } },
        thinking: { chat_template_kwargs: { thinking_mode: "enabled" } },
      }
    }
    return {
      none: { thinking: { type: "disabled" } },
      thinking: { thinking: { type: "adaptive" } },
    }
  }

  function minimaxM4ReasoningVariants(model: Provider.Model): Record<string, Record<string, any>> | undefined {
    if (!isMinimaxM4(model)) return undefined
    // Only the first-party Anthropic route documents output_config.effort;
    // gateway OpenAI-compatible deployments stay on generic handling.
    if (model.api.npm !== "@ai-sdk/anthropic") return undefined
    // M4 always thinks, so there is no `none` variant; effort tunes depth.
    // The AI SDK's anthropic effort enum stops at max (no xhigh), and the
    // server defaults to max when no effort is sent. `deep` mirrors glm5:
    // autonomous/recovery deep must not lower the effort.
    return {
      low: { effort: "low" },
      medium: { effort: "medium" },
      high: { effort: "high" },
      max: { effort: "max" },
      deep: { effort: "max" },
    }
  }

  function kimiAnthropicReasoningVariants(model: Provider.Model): Record<string, Record<string, any>> | undefined {
    if (!isKimiFamily(model)) return undefined
    if (!["@ai-sdk/anthropic", "@ai-sdk/google-vertex/anthropic"].includes(model.api.npm)) return undefined
    return Object.fromEntries(
      ["low", "medium", "high", "xhigh", "max"].map((effort) => [
        effort,
        { thinking: { type: "adaptive", display: "summarized" }, effort },
      ]),
    )
  }

  export function variants(model: Provider.Model): Record<string, Record<string, any>> {
    // CLI providers report reasoning=false because their output is opaque to
    // the AI SDK, but several CLIs expose a documented effort flag. Publish
    // those variants before the capability gate and translate them when the
    // subprocess command is built.
    if (model.api.npm === "cli") return cliEffortVariants(model.providerID, cliModelEfforts(model.options))

    if (!model.capabilities.reasoning) return {}

    // Ornith exposes a binary thinking switch through its chat template, not
    // OpenAI reasoning-effort levels. Avoid advertising low/medium/high
    // variants that an OpenAI-compatible vLLM/AX Engine endpoint may reject.
    if (isOrnithFamily(model)) return {}

    const current = currentChatVariants(model)
    if (current) return current
    if (isOpenRouterGlm5(model))
      return {
        low: { reasoning: { effort: "low" } },
        high: { reasoning: { effort: "high" } },
        max: { reasoning: { effort: "max" } },
        deep: { reasoning: { effort: "max" } },
      }

    const id = model.id.toLowerCase()

    // GLM 5.2 / MiniMax M3 / MiniMax M4 / Kimi-on-Anthropic have documented
    // effort knobs. Keep the older family-wide empty return below for
    // everything else.
    const glm52Variants = glm52ReasoningVariants(model)
    if (glm52Variants) return glm52Variants
    const minimaxM3Variants = minimaxM3ReasoningVariants(model)
    if (minimaxM3Variants) return minimaxM3Variants
    const minimaxM4Variants = minimaxM4ReasoningVariants(model)
    if (minimaxM4Variants) return minimaxM4Variants
    const kimiAnthropicVariants = kimiAnthropicReasoningVariants(model)
    if (kimiAnthropicVariants) return kimiAnthropicVariants

    if (
      hasFamily(model, "deepseek") ||
      isAlibabaThinkingModel(model) ||
      hasFamily(model, "minimax") ||
      hasFamily(model, "glm") ||
      hasFamily(model, "mistral")
    )
      return {}

    // Groq's API only accepts `reasoning_effort` values `none` or `default`
    // for reasoning-capable models (Qwen3.6-27B, GPT-OSS-120B). The generic
    // `low`/`medium`/`high` values cause a 400 error: "reasoning_effort must
    // be one of none or default". The same constraint applies when gpt-oss
    // is reached through AX Trust or another openai-compatible Groq gateway.
    // Do not auto-generate reasoning-effort variants; the model still
    // reasons by default without the parameter.
    if (model.providerID === "groq" || isGptOssFamily(model)) {
      return {}
    }

    // OpenRouter's public model metadata exposes `reasoning` /
    // `include_reasoning` broadly, but most current OpenRouter models do not
    // advertise the OpenAI-style `reasoning_effort` knob. Do not synthesize
    // generic reasoningEffort variants for this gateway; users can still pass
    // explicit OpenRouter request options in provider config when needed.
    if (model.providerID === "openrouter") {
      return {}
    }

    switch (model.api.npm) {
      case "venice-ai-sdk-provider":
      // https://docs.venice.ai/overview/guides/reasoning-models#reasoning-effort
      case "@ai-sdk/openai-compatible":
        return Object.fromEntries(WIDELY_SUPPORTED_EFFORTS.map((effort) => [effort, { reasoningEffort: effort }]))

      case "@ai-sdk/google-vertex":
      case "@ai-sdk/google": {
        // https://v5.ai-sdk.dev/providers/ai-sdk-providers/google-generative-ai
        let levels = ["low", "high"]
        if (id.includes("3.1")) levels = ["low", "medium", "high"]
        return Object.fromEntries(
          levels.map((effort) => [
            effort,
            {
              thinkingConfig: {
                includeThoughts: true,
                thinkingLevel: effort,
              },
            },
          ]),
        )
      }

      case "@ai-sdk/anthropic": {
        // First-party Anthropic only. Third-party Anthropic-compatible
        // endpoints (minimax, freemodel, ...) are not verified to accept
        // `thinking` blocks; they can opt in via config variants.
        if (model.providerID !== "anthropic") return {}
        if (supportsAnthropicEffort(model)) {
          const levels = isAnthropicOpus45(model) ? WIDELY_SUPPORTED_EFFORTS : ANTHROPIC_EFFORTS
          return Object.fromEntries(
            levels.map((effort) => [
              effort,
              {
                effort,
                ...(isAnthropicOpus45(model)
                  ? { thinking: { type: "enabled", budgetTokens: ANTHROPIC_THINKING_BUDGETS[effort] } }
                  : usesAnthropicAdaptiveThinking(model)
                    ? { thinking: { type: "adaptive" } }
                    : {}),
              },
            ]),
          )
        }
        return Object.fromEntries(
          WIDELY_SUPPORTED_EFFORTS.map((effort) => [
            effort,
            { thinking: { type: "enabled", budgetTokens: ANTHROPIC_THINKING_BUDGETS[effort] } },
          ]),
        )
      }

      case "@ai-sdk/openai": {
        // First-party OpenAI and Meta Model API (Muse Spark). Meta's Responses
        // surface accepts the same reasoningEffort levels as OpenAI; OpenCode
        // configures Muse with reasoningEffort high/xhigh for agentic coding.
        if (model.providerID === "openai") {
          return Object.fromEntries(WIDELY_SUPPORTED_EFFORTS.map((effort) => [effort, { reasoningEffort: effort }]))
        }
        if (isMuseFamily(model)) {
          const efforts = ["minimal", "low", "medium", "high", "xhigh"] as const
          return Object.fromEntries(
            efforts.map((effort) => [
              effort,
              {
                reasoningEffort: effort,
                // Encrypted reasoning must be requested so multi-turn tool
                // loops retain Muse Spark's prior chain-of-thought (Meta docs /
                // OpenCode Muse setup). Without include, each turn restarts
                // reasoning from scratch.
                reasoningSummary: "auto",
                include: ["reasoning.encrypted_content"],
              },
            ]),
          )
        }
        return {}
      }
    }
    return {}
  }

  export function options(input: {
    model: Provider.Model
    sessionID: string
    providerOptions?: Record<string, any>
    longAgent?: boolean
  }): Record<string, any> {
    const result: Record<string, any> = {}

    const family = chatReasoningFamily(input.model)
    if (
      family === "glm5" &&
      input.model.capabilities.reasoning &&
      input.longAgent &&
      input.providerOptions?.preserveThinking === true
    ) {
      // Preservation changes billed context and requires complete history.
      // Ordinary tool-turn reasoning is replayed without enabling it.
      result.thinking = { type: "enabled", clear_thinking: false }
    }
    if (family === "minimax-m3" || family === "minimax-m2.7") {
      // Persist native reasoning events verbatim instead of reconstructing tags.
      result.reasoning_split = true
    }

    // Session-scoped cache key. OpenCode defaults this on for OpenAI-family
    // SDKs; we keep the generic default off (unknown OpenAI-compat servers
    // 400 on extra fields) but turn it on for routes that document the
    // hint: Kimi/Moonshot (replica affinity), alibaba-pai, venice, explicit
    // setCacheKey, and Super-Long Alibaba thinking models below.
    if (input.providerOptions?.setCacheKey !== false && shouldSetPromptCacheKey(input)) {
      result["promptCacheKey"] = input.sessionID
    }

    if (input.model.api.npm === "@ai-sdk/google") {
      if (input.model.capabilities.reasoning) {
        result["thinkingConfig"] = {
          includeThoughts: true,
          thinkingLevel: "high",
        }
      }
    }

    // Alibaba reasoning models — both Token Plan and Coding Plan run on
    // DashScope's OpenAI-compat endpoint, so both take the documented
    // `enable_thinking` + `thinking_budget` params. The Anthropic-shaped
    // `thinking` block belongs to the separate `/apps/anthropic/v1`
    // endpoint, which this provider does not target.
    // MiniMax's Anthropic interface defaults thinking off, unlike Chat Completions.
    if (isMinimaxM3(input.model) && input.model.api.npm === "@ai-sdk/anthropic") {
      result["thinking"] = { type: "adaptive" }
    }

    // Moonshot's Anthropic-compatible API uses adaptive effort, not token budgets.
    if (
      ["@ai-sdk/anthropic", "@ai-sdk/google-vertex/anthropic"].includes(input.model.api.npm) &&
      isKimiFamily(input.model) &&
      input.model.capabilities.reasoning
    ) {
      result["thinking"] = { type: "adaptive", display: "summarized" }
      result["effort"] = "high"
    }

    if (isAlibabaThinkingModel(input.model)) {
      result["enable_thinking"] = true
      // No explicit `requested` — alibabaThinkingBudget picks the model-aware
      // default (QWEN37_ALIBABA_THINKING_BUDGET for Max/Plus, generic 8k
      // otherwise) when requested is undefined. The qwen3.8/qwen4 effort
      // contracts reject effort and budget together, so the budget is only
      // re-established in sanitizeOptions when no effort is selected.
      if (family !== "qwen3.8" && family !== "qwen4")
        result["thinking_budget"] = alibabaThinkingBudget(input.model)
      if (input.longAgent) {
        // preserve_thinking keeps reasoning state across turns for long-agent execution.
        // Opt-out: set preserveThinking: false in provider options to disable it
        // independently (e.g. when cost is a concern but Super-Long pacing/verification
        // are still desired).
        if (input.providerOptions?.preserveThinking !== false) {
          result["preserve_thinking"] = true
        }
      }
    }

    // Ornith hub jinja (35B local and 397B-FP8 on PAI/vLLM) defaults thinking
    // on via chat_template_kwargs. Send the switch explicitly so a generic
    // Qwen server default cannot close the think channel.
    //
    // No npm guard: chat_template_kwargs is harmless if the backend ignores it,
    // and most OpenAI-compatible servers accept it. Removing the guard ensures
    // thinking stays on even if Ornith is deployed through a non-standard SDK
    // (e.g., direct fetch, custom gateway). A future native transport can
    // override this by clearing chat_template_kwargs in its own transform.
    //
    // else-if (not a separate if): isAlibabaThinkingModel requires
    // isAlibabaPlanProvider (alibaba-coding-plan* / alibaba-token-plan*),
    // which excludes alibaba-pai where Ornith lives. Keeping them exclusive
    // here prevents a future provider from accidentally receiving both
    // DashScope enable_thinking and Ornith chat_template_kwargs.
    else if (isOrnithFamily(input.model)) {
      result["chat_template_kwargs"] = {
        enable_thinking: true,
        ...(input.longAgent && input.providerOptions?.preserveThinking !== false ? { preserve_thinking: true } : {}),
      }
    }

    // Alibaba DashScope internet search: Qwen models served through the
    // Alibaba coding-plan / token-plan endpoints accept `enable_search` plus
    // `search_options` as request body extras (DashScope's OpenAI-compat path
    // spreads providerOptions[<providerID>] into the body). DeepSeek / GLM /
    // MiniMax / Kimi served on the same plans don't honor this knob, so we
    // gate on the api.id family. Users can opt out by setting
    // `provider.<alibaba-id>.options.enable_search = false` in ax-code.json.
    if (isAlibabaQwenPlanModel(input.model)) {
      const userExplicit = input.providerOptions?.enable_search
      if (userExplicit !== false) {
        result["enable_search"] = true
        const userSearchOptions = input.providerOptions?.search_options as Record<string, unknown> | undefined
        result["search_options"] = {
          enable_source: true,
          enable_citation: true,
          ...(userSearchOptions ?? {}),
        }
      }
    }

    if (input.model.providerID === AX_ENGINE_PROVIDER_ID) {
      Object.assign(result, axEngineSamplingOptions(input.providerOptions))
    }

    return result
  }

  // AX Engine's OpenAI path injects repetition_penalty 1.1 for sampled Qwen,
  // which marks the request as using logits processors and forces MTP
  // DirectFallback. Identity penalty keeps exact MTP eligible at the existing
  // Qwen 0.55 / top_p 1 profile. Explicit provider options win.
  function axEngineSamplingOptions(providerOptions?: Record<string, any>) {
    const configured = providerOptions?.repetition_penalty
    return {
      repetition_penalty: typeof configured === "number" && Number.isFinite(configured) ? configured : 1.0,
    }
  }

  function isAlibabaQwenPlanModel(model: Provider.Model): boolean {
    if (model.api.npm !== "@ai-sdk/openai-compatible") return false
    const pid = model.providerID
    if (!pid.startsWith("alibaba-coding-plan") && !pid.startsWith("alibaba-token-plan")) return false
    if (model.capabilities.output?.text === false) return false
    return model.api.id.toLowerCase().startsWith("qwen")
  }

  export function sanitizeOptions(
    model: Provider.Model,
    options: Record<string, any>,
    toolChoice?: "auto" | "required" | "none",
  ): Record<string, any> {
    // Local deployment opt-out must never become an API body field.
    const { nativeReasoning: _nativeReasoning, ...wireOptions } = options
    let result = wireOptions
    // The installed SDK predates GPT-6. Its documented override enables
    // Responses reasoning serialization and removes unsupported sampling.
    // Restrict this to the first-party protocol, never infer gateway support.
    if (
      model.providerID === "openai" &&
      model.api.npm === "@ai-sdk/openai" &&
      /^gpt-6(?:$|-)/i.test(modelIdFinalSegment(model.api.id))
    ) {
      result = { ...result, forceReasoning: true }
    }
    const family = chatReasoningFamily(model)
    if (family) {
      // The SDK overwrites raw reasoning_effort with its camelCase option.
      // Normalize explicit snake-case input; camelCase wins when both exist.
      const { reasoning_effort: snakeEffort, ...rest } = result
      result = snakeEffort === undefined ? rest : { ...rest, reasoningEffort: rest.reasoningEffort ?? snakeEffort }
    }
    if (family === "qwen3.8" || family === "qwen4") {
      // Qwen rejects forced tools while thinking. Disable only this request;
      // keep required-tool semantics and resume thinking on the next request.
      const {
        thinking_budget: budget,
        preserve_thinking: preserve,
        reasoningEffort: requestedEffort,
        thinking: _thinking,
        reasoning: _reasoning,
        thinkingConfig: _thinkingConfig,
        ...rest
      } = result
      // 3.8 aliases `high` to xhigh; on the GA ladder `high` is a real level
      // and only `max` means the top tier.
      const effort =
        requestedEffort === "max" || (family === "qwen3.8" && requestedEffort === "high")
          ? "xhigh"
          : requestedEffort === "minimal"
            ? "low"
            : requestedEffort
      result =
        rest.enable_thinking === false || effort === "none" || toolChoice === "required"
          ? { ...rest, enable_thinking: false }
          : {
              ...rest,
              ...(effort !== undefined
                ? { reasoningEffort: effort }
                : budget !== undefined || isAlibabaThinkingModel(model)
                  ? { thinking_budget: isAlibabaThinkingModel(model) ? alibabaThinkingBudget(model, budget) : budget }
                  : {}),
              ...(preserve !== undefined ? { preserve_thinking: preserve } : {}),
            }
    }
    if (isAlibabaThinkingModel(model) && family !== "qwen3.8" && family !== "qwen4") {
      // Strip incompatible thinking shapes (Anthropic block, reasoning-effort
      // variants) that user config or other transforms may have layered in,
      // then re-establish the documented DashScope pair with a clamped
      // budget — covers the case where user config bumps `thinking_budget`
      // above the per-account ceiling.
      const {
        thinking: _thinking,
        reasoning: _reasoning,
        reasoningEffort: _reasoningEffort,
        reasoning_effort: _reasoning_effort,
        thinkingConfig: _thinkingConfig,
        thinking_budget: requestedBudget,
        enable_thinking: requestedEnable,
        preserve_thinking: requestedPreserve,
        ...rest
      } = result
      // Respect an explicit `enable_thinking: false` from smallOptions or
      // user config — auxiliary calls (summarization, titling) should not
      // pay for thinking. When thinking is off, preserve_thinking is also
      // stripped (no reasoning state to preserve).
      result =
        requestedEnable === false
          ? { ...rest, enable_thinking: false }
          : {
              ...rest,
              enable_thinking: true,
              thinking_budget: alibabaThinkingBudget(model, requestedBudget),
              // Carry through preserve_thinking only when it was explicitly requested
              ...(requestedPreserve ? { preserve_thinking: true } : {}),
            }
    }

    // M3.1+ and M4 reject disabled thinking on every route; drop a configured
    // or policy-supplied disable instead of sending a request that 400s.
    if ((isMinimaxM3(model) && minimaxThinkingForcedOn(model)) || isMinimaxM4(model)) {
      if (result.thinking?.type === "disabled") {
        const { thinking: _thinking, ...rest } = result
        result = rest
      }
      // `effort: "none"` is the same rejection on M4 (reasoning.effort=none
      // maps to disabled thinking); the documented floor is low.
      if (isMinimaxM4(model) && result.effort === "none") {
        const { effort: _effort, ...rest } = result
        result = rest
      }
    }

    if ((family === "deepseek-v4" || family === "minimax-m3") && result.thinking?.type === "disabled") {
      const { reasoningEffort: _effort, reasoning_effort: _snakeEffort, ...rest } = result
      result = rest
    }

    if (model.providerID === AX_ENGINE_PROVIDER_ID) {
      const {
        baseURL: _baseURL,
        binaryPath: _binaryPath,
        modelID: _modelID,
        modelPath: _modelPath,
        port: _port,
        quantization: _quantization,
        ...rest
      } = result
      return rest
    }

    if (model.providerID === "groq" || model.providerID === "openrouter" || isGptOssFamily(model)) {
      const { reasoningEffort: _reasoningEffort, reasoning_effort: _reasoning_effort, ...rest } = result
      return rest
    }
    // DeepSeek V4 / Flash reject forced tool choice in thinking mode (HTTP
    // 400). Keep the required-tool contract and disable thinking for this
    // request after all option merges. Match the upstream API id as well as
    // the display id so custom gateways retain the same behavior. Older R1
    // and unrelated OpenAI-compatible deployments do not share this switch.
    if (toolChoice === "required" && isDeepSeekV4ToolModel(model)) {
      return disableDeepSeekThinking(result)
    }
    return result
  }

  // Thinking mode plus tools returns HTTP 400 when an assistant message from the
  // current tool loop (everything after the last user message) reaches the wire
  // without a reasoning_content field. Measured against deepseek-flash: the
  // field only has to be present, so an empty string is accepted, and earlier
  // completed turns may omit it. DeepSeek often answers a tool-only step with
  // empty reasoning, so requiring nonblank text, or scanning the whole history,
  // would switch thinking off for the rest of the session. Disable thinking for
  // one request only when the current loop would send a message without the field.
  export function disableDeepSeekThinkingForToolHistory(
    model: Provider.Model,
    options: Record<string, any>,
    messages: ModelMessage[],
    hasTools: boolean,
  ): Record<string, any> {
    if (!hasTools || !isDeepSeekV4ToolModel(model)) return options
    const turnStart = messages.findLastIndex((message) => message.role === "user") + 1
    const missing = messages.flatMap((message, index) =>
      index >= turnStart && message.role === "assistant" && !assistantCarriesReasoningField(message) ? [index] : [],
    )
    if (missing.length === 0) return options
    // This transform runs once at request preparation, not once per message.
    log.info("DeepSeek thinking disabled for assistant history without reasoning", {
      modelID: model.id,
      missingReasoningCount: missing.length,
      firstMissingReasoningIndex: missing[0],
    })
    return disableDeepSeekThinking(options)
  }

  function isDeepSeekV4ToolModel(model: Provider.Model): boolean {
    if (model.api.npm !== "@ai-sdk/openai-compatible") return false
    if (model.providerID === "groq" || model.providerID === "openrouter" || isGptOssFamily(model)) return false
    return [model.id, model.api.id].some((id) =>
      /^deepseek-(?:flash|v4-(?:pro|flash))(?:$|[.-])/i.test(modelIdFinalSegment(id)),
    )
  }

  // Mirrors what the compatible SDK sends: a provider-metadata string is always
  // emitted, even when empty, while a reasoning part is emitted only when nonblank.
  function assistantCarriesReasoningField(message: ModelMessage): boolean {
    if (typeof message.providerOptions?.openaiCompatible?.reasoning_content === "string") return true
    if (!Array.isArray(message.content)) return false
    return message.content.some((part) => part.type === "reasoning" && part.text.trim().length > 0)
  }

  function disableDeepSeekThinking(options: Record<string, any>): Record<string, any> {
    const { reasoningEffort: _reasoningEffort, reasoning_effort: _reasoning_effort, ...rest } = options
    return { ...rest, thinking: { type: "disabled" } }
  }

  const GLM5_EFFORT_ORDER = ["low", "high", "max"] as const
  /** Most reasoning-effort levels a prompt can step down (max -> high -> low). */
  export const MAX_REASONING_EFFORT_STEP_DOWN = GLM5_EFFORT_ORDER.length - 1

  /**
   * GLM 5.x (5.3 and later) reasons at the server default `max` when no effort is sent, and
   * at max it routinely spends the whole OUTPUT_TOKEN_MAX budget on hidden
   * reasoning on agent-sized prompts: the turn ends `length` with no text or
   * tool call, or exceeds the stream duration limit on slower routes. This
   * holds on every route (Z.AI, Zhipu, or a router in front of them), so the
   * default is decided here rather than by the route.
   *
   * - Auto (no explicit choice): `low`; policy-selected `max` (deep) becomes `high`.
   * - An explicit user variant or configured effort is kept as chosen.
   * - `stepDown` (raised after each reasoning-dominated truncation) lowers the
   *   effort that would be sent by that many levels, treating an unset effort
   *   as the server default `max`. It is relative to the sent effort, so an
   *   explicit `high` drops to `low` on the first truncation instead of
   *   re-sending the request that was just truncated.
   */
  export function boundChatReasoningEffort(
    model: Provider.Model,
    options: Record<string, any>,
    input: { explicit: boolean; stepDown?: number },
  ): Record<string, any> {
    if (model.capabilities.reasoning === false) return options
    // Z.AI-style routes take top-level `reasoning_effort`; OpenRouter takes
    // `reasoning.effort` with the same level names.
    const nested = isOpenRouterGlm5(model)
    if (!nested && chatReasoningFamily(model) !== "glm5") return options
    const reasoning = isRecord(options.reasoning) ? options.reasoning : undefined
    const current = nested ? reasoning?.effort : options.reasoningEffort
    if (current !== undefined && !(GLM5_EFFORT_ORDER as readonly unknown[]).includes(current)) return options
    // An explicit `reasoning.enabled: false` / max_tokens budget on OpenRouter is the caller's shape.
    if (nested && reasoning && current === undefined && Object.keys(reasoning).length > 0) return options
    let effort: (typeof GLM5_EFFORT_ORDER)[number] | undefined = current
    if (!input.explicit) effort = effort === undefined ? "low" : effort === "max" ? "high" : effort
    if (input.stepDown && input.stepDown > 0) {
      const rank = GLM5_EFFORT_ORDER.indexOf(effort ?? "max")
      effort = GLM5_EFFORT_ORDER[Math.max(0, rank - input.stepDown)]
    }
    if (effort === current) return options
    return nested ? { ...options, reasoning: { ...reasoning, effort } } : { ...options, reasoningEffort: effort }
  }

  /** Next step-down after a turn spent its output budget on reasoning. */
  export function lowerReasoningEffortStepDown(stepDown?: number): number {
    return Math.min(MAX_REASONING_EFFORT_STEP_DOWN, (stepDown ?? 0) + 1)
  }

  export function smallOptions(model: Provider.Model, providerOptions?: Record<string, any>) {
    const family = chatReasoningFamily(model)
    if (family && model.capabilities.reasoning === false) return {}
    if (family === "glm5") return { reasoningEffort: "low", thinking: { type: "enabled" } }
    if (isOpenRouterGlm5(model) && model.capabilities.reasoning !== false) return { reasoning: { effort: "low" } }
    if (family === "deepseek-v4") return { thinking: { type: "disabled" } }
    if (family === "qwen3.8" || family === "qwen4") return { enable_thinking: false }
    if (family === "minimax-m3")
      return minimaxThinkingForcedOn(model)
        ? { reasoning_split: true }
        : { thinking: { type: "disabled" }, reasoning_split: true }
    if (family === "minimax-m2.7") return { reasoning_split: true }

    if (isOrnithFamily(model) || model.providerID === AX_ENGINE_PROVIDER_ID) {
      // AX Engine and Ornith (local 35B or PAI 397B) expose Qwen's
      // chat-template switch. Auxiliary and response-only turns do not
      // benefit from a long hidden reasoning pass, so prefill the closed
      // thinking block and generate the answer directly.
      return {
        chat_template_kwargs: { enable_thinking: false },
        ...(model.providerID === AX_ENGINE_PROVIDER_ID ? axEngineSamplingOptions(providerOptions) : {}),
      }
    }
    if (model.providerID === "google") {
      return { thinkingConfig: { thinkingLevel: "minimal" } }
    }
    if (model.providerID === "venice") {
      return { veniceParameters: { disableThinking: true } }
    }
    // Auxiliary calls (titles, summaries) don't need reasoning. Turn
    // thinking off explicitly so DashScope doesn't bill for thinking
    // tokens on these short requests. sanitizeOptions respects the
    // explicit `false` and skips re-establishing thinking_budget.
    if (isAlibabaThinkingModel(model)) {
      return { enable_thinking: false }
    }
    // MiniMax on vLLM / PAI still thinks for title/summary calls unless the
    // chat template is told not to. Harmless if the backend ignores it.
    if (isMinimax(model) && model.api.npm === "@ai-sdk/openai-compatible") {
      return { chat_template_kwargs: { enable_thinking: false } }
    }
    // MiniMax-M4 cannot stop thinking (disabled 400s), so auxiliary calls
    // take the cheapest depth instead. The server default is max, which
    // would bill a full reasoning pass for a title.
    if (isMinimaxM4(model) && model.api.npm === "@ai-sdk/anthropic") {
      return { effort: "low" }
    }

    return {}
  }

  /**
   * Re-apply small-request thinking-off after model/agent/plugin option merges.
   * Nested mergeDeep would otherwise keep `enable_thinking: true` or
   * `preserve_thinking` from those layers on compact conversation turns.
   */
  export function applySmallOverrides(
    model: Provider.Model,
    options: Record<string, any>,
    providerOptions?: Record<string, any>,
  ): Record<string, any> {
    const small: Record<string, any> = smallOptions(model, providerOptions)
    if (Object.keys(small).length === 0) return options
    const next: Record<string, any> = mergeDeep(options, small)
    if (isRecord(small.chat_template_kwargs)) {
      next.chat_template_kwargs = { ...small.chat_template_kwargs }
    }
    if (Object.prototype.hasOwnProperty.call(small, "enable_thinking")) {
      next.enable_thinking = small.enable_thinking
    }
    if (isRecord(small.thinking)) next.thinking = { ...small.thinking }
    if (isRecord(small.thinkingConfig)) {
      next.thinkingConfig = { ...small.thinkingConfig }
    }
    if (isRecord(small.veniceParameters)) {
      next.veniceParameters = {
        ...(isRecord(next.veniceParameters) ? next.veniceParameters : {}),
        ...small.veniceParameters,
      }
    }
    return next
  }

  export function providerOptions(model: Provider.Model, options: { [x: string]: any }) {
    const key = providerOptionsKey(model)
    return { [key]: options }
  }

  // Output ceiling for auxiliary calls that go straight to the AI SDK
  // (council, arena, complexity classifier, critic, guardian, planner, wiki,
  // computer-use). The prompt path always sends max_tokens; gateways such as
  // AX Trust reject a body that carries neither max_tokens nor
  // max_completion_tokens, and an unbounded aux call can run away on a
  // reasoning model. Falls back to the global cap when the model carries no
  // limit metadata.
  export function auxMaxOutputTokens(model: Provider.Model | undefined): number {
    if (!model || !model.limit || typeof model.providerID !== "string" || typeof model.id !== "string") {
      return OUTPUT_TOKEN_MAX
    }
    return maxOutputTokens(model)
  }

  export function maxOutputTokens(model: Provider.Model): number {
    // If the model declares no output capability (0) or a missing limit,
    // fall back to OUTPUT_TOKEN_MAX. Math.min never returns nullish, so
    // the old `?? OUTPUT_TOKEN_MAX` was dead code.
    if (isAlibabaShortWindowProvider(model)) {
      const limit = model.limit.output > 0 ? model.limit.output : OUTPUT_TOKEN_MAX
      // Qwen 3.7 Max/Plus on Alibaba: lift from the generic 4k cap to 16k
      // so these models' 64k output capacity is not crushed to 6%.
      const alibabaCap = isQwen37MaxOrPlusModel(model.id ?? "")
        ? QWEN37_ALIBABA_OUTPUT_TOKEN_MAX
        : ALIBABA_OUTPUT_TOKEN_MAX
      return Math.min(limit, OUTPUT_TOKEN_MAX, alibabaCap)
    }
    if (model.providerID === "groq") {
      const limit = model.limit.output > 0 ? model.limit.output : OUTPUT_TOKEN_MAX
      return Math.min(limit, OUTPUT_TOKEN_MAX, GROQ_OUTPUT_TOKEN_MAX)
    }
    const limit = model.limit.output
    const cap = isQwen37MaxOrPlusModel(model.id ?? "") ? QWEN37_MAX_OUTPUT_TOKENS : OUTPUT_TOKEN_MAX
    if (limit > 0) return Math.min(limit, cap)
    // Missing/zero output metadata falls back to the request cap. Model catalog
    // limits describe capability, not a sensible budget for every ordinary
    // turn; using GLM's 131k capability as the default allowed a malformed
    // reasoning stream to run for many minutes on a trivial prompt.
    if (isQwen37MaxOrPlusModel(model.id ?? "")) return QWEN37_MAX_OUTPUT_TOKENS
    return OUTPUT_TOKEN_MAX
  }

  // Data values must not be traversed as schemas. Schema maps instead contain
  // arbitrary names, including names such as "default" and "enum".
  const schemaDataKeywords = new Set(["default", "examples", "const", "enum"])
  const schemaMapKeywords = new Set(["properties", "patternProperties", "definitions", "$defs", "dependentSchemas"])

  export function schema(model: Provider.Model, schema: JSONSchema.BaseSchema | JSONSchema7): JSONSchema7 {
    // Function-calling APIs want an object root. A tool whose parameters are
    // a top-level discriminated union (`browser_workflow`, `computer_action`)
    // serializes as a bare `oneOf`/`anyOf` with no `type`; DeepSeek (direct
    // and through the AX Trust gateway) rejects that with an opaque 400
    // `upstream_invalid_request`, while MiniMax and Qwen accept it. Keep the
    // union for validation and add an object root whose properties are the
    // union of every variant's properties, so the model still sees each field.
    schema = objectRoot(schema)

    // Moonshot expands $ref before validation and rejects sibling keywords
    // (description on the same node) plus tuple-style `items` arrays.
    if (resolveProtocolProfile(model).schemaDialect === "moonshot") {
      const sanitizeMoonshot = (obj: unknown, schemaMap = false): unknown => {
        if (obj === null || typeof obj !== "object") return obj
        if (Array.isArray(obj)) return obj.map((item) => sanitizeMoonshot(item))
        const record = obj as Record<string, unknown>
        if (schemaMap) {
          return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, sanitizeMoonshot(value)]))
        }
        if ("$ref" in record && typeof record.$ref === "string") {
          // Sibling keywords are dropped, but the definitions the ref points
          // at must survive (sanitized) or the ref dangles at the provider.
          const ref: Record<string, unknown> = { $ref: record.$ref }
          for (const key of ["definitions", "$defs"]) {
            if (key in record) ref[key] = sanitizeMoonshot(record[key], true)
          }
          return ref
        }
        const result = Object.fromEntries(
          Object.entries(record).map(([key, value]) => [
            key,
            schemaDataKeywords.has(key) ? value : sanitizeMoonshot(value, schemaMapKeywords.has(key)),
          ]),
        ) as Record<string, unknown>
        if (Array.isArray(result.items)) result.items = result.items[0] ?? {}
        return result
      }
      const sanitized = sanitizeMoonshot(schema)
      if (typeof sanitized === "object" && sanitized !== null && !Array.isArray(sanitized)) {
        schema = sanitized as JSONSchema.BaseSchema | JSONSchema7
      }
    }

    // Convert integer enums to string enums for Google/Gemini
    if (resolveProtocolProfile(model).schemaDialect === "gemini") {
      const isPlainObject = (node: unknown): node is Record<string, any> => isRecord(node)
      const hasCombiner = (node: unknown) =>
        isPlainObject(node) && (Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.allOf))
      const hasSchemaIntent = (node: unknown) => {
        if (!isPlainObject(node)) return false
        if (hasCombiner(node)) return true
        return [
          "type",
          "properties",
          "items",
          "prefixItems",
          "enum",
          "const",
          "$ref",
          "additionalProperties",
          "patternProperties",
          "required",
          "not",
          "if",
          "then",
          "else",
        ].some((key) => key in node)
      }

      const active = new WeakSet<object>()
      const sanitizeGemini = (obj: any, schemaMap = false): any => {
        if (obj === null || typeof obj !== "object") {
          return obj
        }

        if (active.has(obj)) return {}
        active.add(obj)

        if (Array.isArray(obj)) {
          try {
            return obj.map((item) => sanitizeGemini(item))
          } finally {
            active.delete(obj)
          }
        }

        try {
          if (schemaMap) {
            return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, sanitizeGemini(value)]))
          }
          const result: any = {}
          // A nullable node carries type as an array (["object","null"]). Its
          // enum must not stringify the null literal (that would turn it into
          // the string "null"); nullability stays expressed by the type array.
          const nullable = Array.isArray(obj.type) && obj.type.includes("null")
          for (const [key, value] of Object.entries(obj)) {
            if (key === "enum" && Array.isArray(value)) {
              // Convert all enum values to strings
              result[key] = (nullable ? value.filter((v) => v !== null) : value).map((v) => String(v))
            } else if (schemaDataKeywords.has(key)) {
              result[key] = value
            } else if (isRecord(value) || Array.isArray(value)) {
              result[key] = sanitizeGemini(value, schemaMapKeywords.has(key))
            } else {
              result[key] = value
            }
          }
          // Post-process: if the schema has an enum and its type is integer or
          // number, promote the type to string. Done after the copy loop so the
          // conversion is independent of JSON key order — previously this lived
          // inside the loop and silently missed schemas where enum appeared
          // before type.
          if (Array.isArray(result.enum) && isNumberType(primaryTypeOf(result.type))) {
            result.type = nullable ? ["string", "null"] : "string"
          }
          // Gemini allows enum only on strings; a boolean already has just two
          // values, so drop the enum rather than turn the boolean into a string.
          if (Array.isArray(result.enum) && primaryTypeOf(result.type) === "boolean") delete result.enum
          // Type checks below reduce a nullable type array to its non-null
          // member so ["object","null"] still behaves like an object node.
          const primary = primaryTypeOf(result.type)

          // Filter required array to only include fields that exist in properties
          if (primary === "object" && result.properties && Array.isArray(result.required)) {
            result.required = result.required.filter((field: any) => field in result.properties)
          }

          if (primary === "array" && !hasCombiner(result)) {
            if (result.items == null) {
              result.items = {}
            }
            // Ensure items has a type only when it's still schema-empty.
            if (isPlainObject(result.items) && !hasSchemaIntent(result.items)) {
              result.items.type = "string"
            }
          }

          // Remove properties/required from non-object types (Gemini rejects these)
          if (primary && primary !== "object" && !hasCombiner(result)) {
            delete result.properties
            delete result.required
          }

          return result
        } finally {
          active.delete(obj)
        }
      }

      schema = sanitizeGemini(schema)
    }

    return schema as JSONSchema7
  }

  // JSON Schema allows `type` as an array, the nullable form being
  // ["object", "null"]. Reduce it to the first non-null member so
  // type-driven checks treat a nullable node like its base type; a
  // type that is only "null" stays "null".
  function primaryTypeOf(type: unknown): string | undefined {
    if (typeof type === "string") return type
    if (!Array.isArray(type)) return undefined
    const nonNull = type.filter((member) => member !== "null")
    const pick = nonNull.length > 0 ? nonNull : type
    return pick[0]
  }

  function isNumberType(type: string | undefined): boolean {
    return type === "integer" || type === "number"
  }

  function objectRoot(schema: JSONSchema.BaseSchema | JSONSchema7): JSONSchema.BaseSchema | JSONSchema7 {
    // Only a root without any declared type is a bare union; a declared
    // type (including a nullable array form) is left to the provider.
    if (!isRecord(schema) || schema.type !== undefined) return schema
    const variants = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : undefined
    if (!variants) return schema
    const members = variants.filter(
      (variant): variant is Record<string, unknown> => isRecord(variant) && isRecord(variant.properties),
    )
    // A union of scalars is not an object tool schema; leave it alone.
    if (members.length === 0) return schema
    const candidates = new Map<string, unknown[]>()
    for (const variant of members) {
      for (const [key, value] of Object.entries(variant.properties as Record<string, unknown>)) {
        const list = candidates.get(key) ?? []
        if (!list.some((seen) => JSON.stringify(seen) === JSON.stringify(value))) list.push(value)
        candidates.set(key, list)
      }
    }
    const properties: Record<string, unknown> = {}
    for (const [key, list] of candidates) properties[key] = mergeVariantProperty(list)
    if (isRecord(schema.properties)) Object.assign(properties, schema.properties)
    return { ...schema, type: "object", properties } as JSONSchema7
  }

  // One definition per key across the variants. The discriminator differs per
  // variant as a string literal, so it folds into one `enum`; anything else
  // that differs is offered as the set of alternatives rather than the first
  // variant's definition, which would contradict the union.
  function mergeVariantProperty(list: unknown[]): unknown {
    if (list.length === 1) return list[0]
    const literals = list.map((value) => {
      if (!isRecord(value) || value.type !== "string") return undefined
      if (value.const !== undefined) return [String(value.const)]
      if (Array.isArray(value.enum)) return value.enum.map(String)
      return undefined
    })
    if (literals.every((values): values is string[] => values !== undefined)) {
      const first = list[0] as Record<string, unknown>
      return {
        type: "string",
        enum: [...new Set(literals.flat())],
        ...(typeof first.description === "string" ? { description: first.description } : {}),
      }
    }
    return { anyOf: list }
  }
}
