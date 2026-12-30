import { describe, expect, test } from "vitest"
import { z } from "zod"
import { ProviderTransform } from "../../src/provider/transform"
import { ModelID, ProviderID } from "../../src/provider/schema"

const OUTPUT_TOKEN_MAX = 32000

describe("ProviderTransform.options - setCacheKey", () => {
  const sessionID = "test-session-123"

  const mockModel = {
    id: "anthropic/claude-3-5-sonnet",
    providerID: "anthropic",
    api: {
      id: "claude-3-5-sonnet-20241022",
      url: "https://api.anthropic.com",
      npm: "@ai-sdk/google-vertex/anthropic",
    },
    name: "Claude 3.5 Sonnet",
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    limit: {
      context: 200000,
      output: 8192,
    },
    status: "active",
    options: {},
    headers: {},
  } as any

  test("should set promptCacheKey when providerOptions.setCacheKey is true", () => {
    const result = ProviderTransform.options({
      model: mockModel,
      sessionID,
      providerOptions: { setCacheKey: true },
    })
    expect(result.promptCacheKey).toBe(sessionID)
  })

  test("should not set promptCacheKey when providerOptions.setCacheKey is false", () => {
    const result = ProviderTransform.options({
      model: mockModel,
      sessionID,
      providerOptions: { setCacheKey: false },
    })
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("should not set promptCacheKey when providerOptions is undefined", () => {
    const result = ProviderTransform.options({
      model: mockModel,
      sessionID,
      providerOptions: undefined,
    })
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("should not set promptCacheKey when providerOptions does not have setCacheKey", () => {
    const result = ProviderTransform.options({ model: mockModel, sessionID, providerOptions: {} })
    expect(result.promptCacheKey).toBeUndefined()
  })
})

describe("ProviderTransform.options - Kimi / alibaba-pai promptCacheKey", () => {
  const sessionID = "ses_kimi_cache"

  function mkModel(overrides: { providerID: string; id: string; apiID?: string; url?: string }) {
    return {
      id: overrides.id,
      providerID: ProviderID.make(overrides.providerID),
      api: {
        id: overrides.apiID ?? overrides.id.split("/").pop() ?? overrides.id,
        url: overrides.url ?? "https://example.com/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: { reasoning: true },
      limit: { output: 8192 },
    } as any
  }

  test("sets promptCacheKey for Kimi on alibaba-pai without setCacheKey or longAgent", () => {
    const result = ProviderTransform.options({
      model: mkModel({ providerID: "alibaba-pai", id: "alibaba-pai/Kimi-K2.7-Code", apiID: "Kimi-K2.7-Code" }),
      sessionID,
      providerOptions: {},
    })
    expect(result.promptCacheKey).toBe(sessionID)
  })

  test("sets promptCacheKey for moonshot-hosted Kimi", () => {
    const result = ProviderTransform.options({
      model: mkModel({
        providerID: "moonshotai",
        id: "moonshotai/kimi-k2.7-code",
        apiID: "kimi-k2.7-code",
        url: "https://api.moonshot.ai/v1",
      }),
      sessionID,
      providerOptions: {},
    })
    expect(result.promptCacheKey).toBe(sessionID)
  })

  test("sets promptCacheKey for alibaba-pai even when the model id is not Kimi", () => {
    const result = ProviderTransform.options({
      model: mkModel({ providerID: "alibaba-pai", id: "alibaba-pai/GLM-5.2-FP8", apiID: "GLM-5.2-FP8" }),
      sessionID,
      providerOptions: {},
    })
    expect(result.promptCacheKey).toBe(sessionID)
  })

  test("enables Ornith chat-template thinking on local 35B and PAI 397B", () => {
    const sessionID = "ses_ornith"
    const local = ProviderTransform.options({
      model: mkModel({ providerID: "ax-engine", id: "ax-engine/ornith-35b-axq-6bit", apiID: "ornith-35b-axq-6bit" }),
      sessionID,
      providerOptions: {},
    })
    expect(local.chat_template_kwargs).toEqual({ enable_thinking: true })

    const cloud = ProviderTransform.options({
      model: mkModel({
        providerID: "alibaba-pai",
        id: "alibaba-pai/Ornith-1.0-397B-FP8",
        apiID: "Ornith-1.0-397B-FP8",
      }),
      sessionID,
      providerOptions: {},
      longAgent: true,
    })
    expect(cloud.promptCacheKey).toBe(sessionID)
    expect(cloud.chat_template_kwargs).toEqual({ enable_thinking: true, preserve_thinking: true })

    const optedOut = ProviderTransform.options({
      model: mkModel({
        providerID: "alibaba-pai",
        id: "alibaba-pai/Ornith-1.0-397B-FP8",
        apiID: "Ornith-1.0-397B-FP8",
      }),
      sessionID,
      providerOptions: { preserveThinking: false },
      longAgent: true,
    })
    expect(optedOut.chat_template_kwargs).toEqual({ enable_thinking: true })
  })

  test("setCacheKey: false opts out for Kimi on alibaba-pai", () => {
    const result = ProviderTransform.options({
      model: mkModel({ providerID: "alibaba-pai", id: "alibaba-pai/Kimi-K2.7-Code", apiID: "Kimi-K2.7-Code" }),
      sessionID,
      providerOptions: { setCacheKey: false },
    })
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("Kimi on Anthropic defaults to adaptive thinking + high effort", () => {
    const result = ProviderTransform.options({
      model: {
        id: "moonshotai/kimi-k2.7-code",
        providerID: ProviderID.make("moonshotai"),
        api: { id: "kimi-k2.7-code", url: "https://api.moonshot.ai", npm: "@ai-sdk/anthropic" },
        capabilities: { reasoning: true },
        limit: { output: 8192 },
      } as any,
      sessionID,
      providerOptions: {},
    })
    expect(result.thinking).toEqual({ type: "adaptive", display: "summarized" })
    expect(result.effort).toBe("high")
  })
})

describe("ProviderTransform sampling - Kimi / DeepSeek", () => {
  test("Kimi K2.5 uses temperature 1.0 and topP 0.95", () => {
    const model = {
      id: "moonshotai/kimi-k2.5",
      providerID: ProviderID.make("moonshotai"),
      api: { id: "kimi-k2.5", url: "https://api.moonshot.ai/v1", npm: "@ai-sdk/openai-compatible" },
    } as any
    expect(ProviderTransform.temperature(model)).toBe(1.0)
    expect(ProviderTransform.topP(model)).toBe(0.95)
  })

  test("base Kimi K2 uses temperature 0.6", () => {
    const model = {
      id: "moonshotai/kimi-k2",
      providerID: ProviderID.make("moonshotai"),
      api: { id: "kimi-k2", url: "https://api.moonshot.ai/v1", npm: "@ai-sdk/openai-compatible" },
    } as any
    expect(ProviderTransform.temperature(model)).toBe(0.6)
  })

  test("official Kimi coding providers match on short catalog ids", () => {
    for (const [providerID, apiID] of [
      ["kimi-for-coding", "k3"],
      ["kimi-for-coding", "k2p7"],
      ["kimi-cloud-plan", "k3"],
      ["moonshotai-cn", "k2p5"],
    ] as const) {
      const model = {
        id: `${providerID}/${apiID}`,
        providerID: ProviderID.make(providerID),
        api: { id: apiID, url: "https://api.kimi.com/coding/v1", npm: "@ai-sdk/anthropic" },
      } as any
      expect(ProviderTransform.isKimiFamily(model), `${providerID}/${apiID}`).toBe(true)
    }
  })

  test("Kimi family match ignores kimi tokens in the provider path", () => {
    const model = {
      id: "accounts/kimi-tools/models/custom-model",
      providerID: ProviderID.make("togetherai"),
      api: { id: "custom-model", url: "https://api.together.xyz/v1", npm: "@ai-sdk/openai-compatible" },
    } as any
    expect(ProviderTransform.isKimiFamily(model)).toBe(false)
  })

  test("DeepSeek V4 Flash uses topP 0.95", () => {
    const model = {
      id: "deepseek/deepseek-v4-flash",
      providerID: ProviderID.make("deepseek"),
      api: { id: "deepseek-v4-flash", url: "https://api.deepseek.com", npm: "@ai-sdk/openai-compatible" },
    } as any
    expect(ProviderTransform.topP(model)).toBe(0.95)
  })

  test("keeps only exact managed Tiel aliases on the single-system contract", () => {
    const id = "tiel-coder-35b-axq-mxfp4"
    const model = { providerID: "ax-engine", id, api: { id }, family: id }
    expect(ProviderTransform.requiresSingleLeadingSystem(model)).toBe(true)
    expect(ProviderTransform.requiresSingleLeadingSystem({ ...model, providerID: "custom" })).toBe(false)
    expect(ProviderTransform.requiresSingleLeadingSystem({ ...model, api: { id: `${id}-other` } })).toBe(false)
  })

  test("the managed Swift Qwen3.8 alias follows the Qwen single-system rule", () => {
    const id = "swift-1.5-qwen3.8-27b-axq-mxfp4"
    expect(
      ProviderTransform.requiresSingleLeadingSystem({ providerID: "ax-engine", id, api: { id }, family: id }),
    ).toBe(true)
  })

  test("collapses multiple Ornith system messages into one leading system turn", () => {
    const model = {
      id: "alibaba-pai/Ornith-1.0-397B-FP8",
      providerID: ProviderID.make("alibaba-pai"),
      api: { id: "Ornith-1.0-397B-FP8", url: "https://pai-eas.example/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: {
        reasoning: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
      },
    } as any
    const result = ProviderTransform.message(
      [
        { role: "system", content: "You are powered by Ornith-1.0-397B-FP8" },
        { role: "system", content: "You are AX Code, a software-engineering agent." },
        { role: "system", content: "# Craft\nHow you work on every turn." },
        { role: "user", content: "please review the ax-code support to ornith" },
      ],
      model,
      {},
    )
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({
      role: "system",
      content: [
        "You are powered by Ornith-1.0-397B-FP8",
        "You are AX Code, a software-engineering agent.",
        "# Craft\nHow you work on every turn.",
      ].join("\n\n"),
    })
    expect(result[1]).toMatchObject({ role: "user", content: "please review the ax-code support to ornith" })
    expect(result.filter((msg) => msg.role === "system")).toHaveLength(1)
  })

  test("collapses Qwen 3.x and Holo3 system messages the same way as Ornith", () => {
    const prompt = [
      { role: "system" as const, content: "env block" },
      { role: "system" as const, content: "family prompt" },
      { role: "user" as const, content: "hello" },
    ]
    for (const [id, apiID] of [
      ["alibaba-pai/Qwen3.6-35B-A3B-4bit", "Qwen3.6-35B-A3B-4bit"],
      ["alibaba-pai/qwen3.5-plus", "qwen3.5-plus"],
      ["togetherai/qwen-3-7-max", "qwen-3-7-max"],
      ["venice/qwen_3_5_max", "qwen_3_5_max"],
      ["ax-engine/holo3-35b", "holo3-35b"],
      ["ax-engine/holo-3-35b", "holo-3-35b"],
    ]) {
      const result = ProviderTransform.message(
        prompt,
        {
          id,
          providerID: ProviderID.make(id.split("/")[0]!),
          api: { id: apiID, url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
          capabilities: {
            reasoning: true,
            input: { text: true, audio: false, image: false, video: false, pdf: false },
          },
        } as any,
        {},
      )
      expect(result, id).toHaveLength(2)
      expect(result[0], id).toMatchObject({ role: "system", content: "env block\n\nfamily prompt" })
      expect(result[1], id).toMatchObject({ role: "user", content: "hello" })
    }
  })

  test("collapses MiniMax and DeepSeek system messages the same way as Qwen/Ornith", () => {
    const prompt = [
      { role: "system" as const, content: "env block" },
      { role: "system" as const, content: "family prompt" },
      { role: "user" as const, content: "hello" },
    ]
    for (const [id, providerID, apiID, npm] of [
      ["alibaba-pai/MiniMax-M3-MXFP8", "alibaba-pai", "MiniMax-M3-MXFP8", "@ai-sdk/openai-compatible"],
      ["minimax-coding-plan/MiniMax-M3", "minimax-coding-plan", "MiniMax-M3", "@ai-sdk/anthropic"],
      ["minimax/MiniMax-M2.7", "minimax", "MiniMax-M2.7", "@ai-sdk/anthropic"],
      ["alibaba-pai/DeepSeek-V3", "alibaba-pai", "DeepSeek-V3", "@ai-sdk/openai-compatible"],
      ["deepseek/deepseek-v4-pro", "deepseek", "deepseek-v4-pro", "@ai-sdk/openai-compatible"],
    ] as const) {
      const result = ProviderTransform.message(
        prompt,
        {
          id,
          providerID: ProviderID.make(providerID),
          api: { id: apiID, url: "https://api.minimax.io/anthropic/v1", npm },
          capabilities: {
            reasoning: true,
            input: { text: true, audio: false, image: false, video: false, pdf: false },
          },
        } as any,
        {},
      )
      expect(result, id).toHaveLength(2)
      expect(result[0], id).toMatchObject({ role: "system", content: "env block\n\nfamily prompt" })
      expect(result[1], id).toMatchObject({ role: "user", content: "hello" })
    }
  })

  test("does not collapse when family tokens only appear in the provider path", () => {
    const prompt = [
      { role: "system" as const, content: "env block" },
      { role: "system" as const, content: "family prompt" },
      { role: "user" as const, content: "hello" },
    ]
    const result = ProviderTransform.message(
      prompt,
      {
        id: "accounts/deepseek-tools/models/custom-model",
        providerID: ProviderID.make("togetherai"),
        api: { id: "custom-model", url: "https://api.together.xyz/v1", npm: "@ai-sdk/openai-compatible" },
        capabilities: {
          reasoning: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
        },
      } as any,
      {},
    )
    expect(result.filter((msg) => msg.role === "system")).toHaveLength(2)
  })

  test("moves a lone system message to the front for single-leading-system families", () => {
    const result = ProviderTransform.message(
      [
        { role: "user" as const, content: "hello" },
        { role: "system" as const, content: "family prompt" },
      ],
      {
        id: "minimax-coding-plan/MiniMax-M3",
        providerID: ProviderID.make("minimax-coding-plan"),
        api: { id: "MiniMax-M3", url: "https://api.minimax.io/anthropic/v1", npm: "@ai-sdk/anthropic" },
        capabilities: {
          reasoning: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
        },
      } as any,
      {},
    )
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ role: "system", content: "family prompt" })
    expect(result[1]).toMatchObject({ role: "user", content: "hello" })
  })

  test("does not collapse GLM system messages", () => {
    const prompt = [
      { role: "system" as const, content: "env block" },
      { role: "system" as const, content: "family prompt" },
      { role: "user" as const, content: "hello" },
    ]
    for (const [id, apiID] of [["alibaba-pai/GLM-5.2-FP8", "GLM-5.2-FP8"]]) {
      const result = ProviderTransform.message(
        prompt,
        {
          id,
          providerID: ProviderID.make("alibaba-pai"),
          api: { id: apiID, url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
          capabilities: {
            reasoning: true,
            input: { text: true, audio: false, image: false, video: false, pdf: false },
          },
        } as any,
        {},
      )
      expect(
        result.filter((msg) => msg.role === "system"),
        id,
      ).toHaveLength(2)
    }
  })

  test("Ornith uses official 0.6 / 0.95 sampling even when family is qwen", () => {
    const local = {
      id: "ax-engine/ornith-35b-axq-6bit",
      providerID: ProviderID.make("ax-engine"),
      family: "qwen",
      api: { id: "ornith-35b-axq-6bit", url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
    } as any
    const cloud = {
      id: "alibaba-pai/Ornith-1.0-397B-FP8",
      providerID: ProviderID.make("alibaba-pai"),
      family: "qwen",
      api: { id: "Ornith-1.0-397B-FP8", url: "https://pai-eas.example/v1", npm: "@ai-sdk/openai-compatible" },
    } as any
    for (const model of [local, cloud]) {
      expect(ProviderTransform.isOrnithFamily(model)).toBe(true)
      expect(ProviderTransform.temperature(model)).toBe(0.6)
      expect(ProviderTransform.topP(model)).toBe(0.95)
    }
  })

  test("detects Ornith from an aliased endpoint URL without matching ornithology hostnames", () => {
    const aliased = {
      id: "custom/coding-model",
      providerID: ProviderID.make("custom"),
      api: {
        id: "coding-model",
        url: "https://gateway.example/v1/models/Ornith-1.0-35B",
        npm: "@ai-sdk/openai-compatible",
      },
    } as any
    const unrelated = {
      ...aliased,
      api: { ...aliased.api, url: "https://ornithology.example/v1" },
    }

    expect(ProviderTransform.isOrnithFamily(aliased)).toBe(true)
    expect(ProviderTransform.isOrnithFamily(unrelated)).toBe(false)
  })

  test("does not advertise unsupported reasoning-effort variants for Ornith", () => {
    const model = {
      id: "ax-engine/ornith-35b-axq-6bit",
      providerID: ProviderID.make("ax-engine"),
      api: { id: "ornith-35b-axq-6bit", url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: { reasoning: true },
    } as any

    expect(ProviderTransform.variants(model)).toEqual({})
  })

  test("detects Ornith from declared family field", () => {
    const model = {
      id: "custom/some-alias",
      providerID: ProviderID.make("custom"),
      api: { id: "some-alias", url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
      family: "ornith",
    } as any

    expect(ProviderTransform.isOrnithFamily(model)).toBe(true)
  })

  test("does not match hostname with ornith prefix (e.g. ornith-api.example)", () => {
    const model = {
      id: "custom/coding-model",
      providerID: ProviderID.make("custom"),
      api: {
        id: "coding-model",
        url: "https://ornith-api.example.com/v1",
        npm: "@ai-sdk/openai-compatible",
      },
    } as any

    expect(ProviderTransform.isOrnithFamily(model)).toBe(false)
  })

  test("does not match ornithology hostname", () => {
    const model = {
      id: "custom/coding-model",
      providerID: ProviderID.make("custom"),
      api: {
        id: "coding-model",
        url: "https://ornithology.example/v1",
        npm: "@ai-sdk/openai-compatible",
      },
    } as any

    expect(ProviderTransform.isOrnithFamily(model)).toBe(false)
  })

  test("matches ornith as a path segment in URL", () => {
    const model = {
      id: "custom/coding-model",
      providerID: ProviderID.make("custom"),
      api: {
        id: "coding-model",
        url: "https://gateway.example/v1/models/ornith-35b-axq-6bit",
        npm: "@ai-sdk/openai-compatible",
      },
    } as any

    expect(ProviderTransform.isOrnithFamily(model)).toBe(true)
  })
})

describe("ProviderTransform.message - applyCaching", () => {
  function mkClaude() {
    return {
      id: "anthropic/claude-sonnet-4-6",
      providerID: ProviderID.make("anthropic"),
      api: { id: "claude-sonnet-4-6", url: "https://api.anthropic.com", npm: "@ai-sdk/anthropic" },
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: true, video: false, pdf: true },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: { context: 200000, output: 8192 },
      status: "active",
      options: {},
      headers: {},
    } as any
  }

  function mkPaiKimi() {
    return {
      id: "alibaba-pai/Kimi-K2.7-Code",
      providerID: ProviderID.make("alibaba-pai"),
      api: { id: "Kimi-K2.7-Code", url: "http://127.0.0.1:8000/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: false,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: { context: 128000, output: 8192 },
      status: "active",
      options: {},
      headers: {},
    } as any
  }

  test("stamps cacheControl on Claude system and last user messages", () => {
    const result = ProviderTransform.message(
      [
        { role: "system", content: "You are a coding agent." },
        { role: "user", content: "count loc" },
      ] as any,
      mkClaude(),
      {},
    )
    expect(result[0].providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
    expect(result[1].providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
  })

  test("stamps openaiCompatible cache_control on AX Trust Claude routes", () => {
    const result = ProviderTransform.message(
      [
        { role: "system", content: "You are a coding agent." },
        { role: "user", content: "count loc" },
      ] as any,
      {
        id: "anthropic/claude-opus-5",
        providerID: ProviderID.make("defai-01-ax-trust-com"),
        api: {
          id: "anthropic/claude-opus-5",
          url: "https://defai-01.ax-trust.com/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        capabilities: mkClaude().capabilities,
        limit: mkClaude().limit,
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )
    expect(result[0].providerOptions?.openaiCompatible?.cache_control).toEqual({ type: "ephemeral" })
    expect(result[1].providerOptions?.openaiCompatible?.cache_control).toEqual({ type: "ephemeral" })
    expect(result[0].providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
  })

  test("stamps openaiCompatible cache_control on alibaba-pai messages", () => {
    const result = ProviderTransform.message(
      [
        { role: "system", content: "You are a coding agent." },
        { role: "user", content: "count loc" },
      ] as any,
      mkPaiKimi(),
      {},
    )
    expect(result[0].providerOptions?.openaiCompatible?.cache_control).toEqual({ type: "ephemeral" })
    expect(result[1].providerOptions?.openaiCompatible?.cache_control).toEqual({ type: "ephemeral" })
  })

  test("does not stamp cache_control on groq", () => {
    const result = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      {
        id: ModelID.make("groq/llama-3.1-8b"),
        providerID: ProviderID.make("groq"),
        api: { id: "llama-3.1-8b-instant", url: "https://api.groq.com", npm: "@ai-sdk/groq" },
        name: "Llama",
        capabilities: {
          temperature: true,
          reasoning: false,
          attachment: true,
          toolcall: true,
          input: { text: true, audio: false, image: true, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        limit: { context: 128000, output: 4096 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )
    expect(result[0].providerOptions?.openaiCompatible?.cache_control).toBeUndefined()
    expect(result[0].providerOptions?.anthropic?.cacheControl).toBeUndefined()
  })

  test("skips applyCaching when Anthropic automatic cacheControl is already set", () => {
    const result = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      mkClaude(),
      { cacheControl: { type: "ephemeral" } },
    )
    expect(result[0].providerOptions?.anthropic?.cacheControl).toBeUndefined()
  })

  // ADR-247: compatibility.cache_format
  function mkGroqLikeClaude() {
    return {
      id: "anthropic/claude-sonnet-4-6",
      providerID: ProviderID.make("groq"),
      api: { id: "claude-sonnet-4-6", url: "https://api.groq.com", npm: "@ai-sdk/groq" },
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: true, video: false, pdf: true },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: { context: 200000, output: 8192 },
      status: "active",
      options: {},
      headers: {},
    } as any
  }

  test("cache_format 'none' disables cache_control on a Claude model", () => {
    const result = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      mkClaude(),
      { compatibility: { cache_format: "none" } },
    )
    expect(result[0].providerOptions?.anthropic?.cacheControl).toBeUndefined()
    expect(result[1].providerOptions?.anthropic?.cacheControl).toBeUndefined()
  })

  test("cache_format 'breakpoints' forces cache_control on a non-Claude provider", () => {
    // A `groq` model id with `claude` in the name — the default heuristic
    // would NOT add cache_control (no `anthropic` family match). With
    // "breakpoints", the transform should force it.
    const result = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      mkGroqLikeClaude(),
      { compatibility: { cache_format: "breakpoints" } },
    )
    expect(result[0].providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
    expect(result[1].providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
  })

  test("cache_format 'auto' is byte-identical to the unset default for Claude", () => {
    // The Claude path stamps cache_control by default. "auto" must reproduce
    // the exact same providerOptions shape as the unset path.
    const baseline = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      mkClaude(),
      {},
    )
    const withAuto = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      mkClaude(),
      { compatibility: { cache_format: "auto" } },
    )
    expect(JSON.stringify(withAuto)).toBe(JSON.stringify(baseline))
  })

  test("cache_format 'none' overrides the explicit cacheControl path", () => {
    // Even when the caller attached their own cacheControl, "none" should
    // strip the heuristic output. This guards against accidental re-introduction
    // when the transform grows more code paths.
    const result = ProviderTransform.message(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ] as any,
      mkClaude(),
      { compatibility: { cache_format: "none" } },
    )
    expect(result[0].providerOptions?.anthropic?.cacheControl).toBeUndefined()
  })
})

describe("ProviderTransform.options - google thinkingConfig gating", () => {
  const sessionID = "test-session-123"

  const createGoogleModel = (reasoning: boolean, npm: "@ai-sdk/google" | "@ai-sdk/google-vertex") =>
    ({
      id: `${npm === "@ai-sdk/google" ? "google" : "google-vertex"}/gemini-3-flash`,
      providerID: npm === "@ai-sdk/google" ? "google" : "google-vertex",
      api: {
        id: "gemini-3-flash",
        url: npm === "@ai-sdk/google" ? "https://generativelanguage.googleapis.com" : "https://vertexai.googleapis.com",
        npm,
      },
      name: "Gemini 2.0 Flash",
      capabilities: {
        temperature: true,
        reasoning,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: true, video: false, pdf: true },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: {
        context: 1_000_000,
        output: 8192,
      },
      status: "active",
      options: {},
      headers: {},
    }) as any

  test("does not set thinkingConfig for google models without reasoning capability", () => {
    const result = ProviderTransform.options({
      model: createGoogleModel(false, "@ai-sdk/google"),
      sessionID,
      providerOptions: {},
    })
    expect(result.thinkingConfig).toBeUndefined()
  })

  test("sets thinkingConfig for google models with reasoning capability", () => {
    const result = ProviderTransform.options({
      model: createGoogleModel(true, "@ai-sdk/google"),
      sessionID,
      providerOptions: {},
    })
    expect(result.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: "high",
    })
  })

  test("does not set thinkingConfig for vertex models without reasoning capability", () => {
    const result = ProviderTransform.options({
      model: createGoogleModel(false, "@ai-sdk/google-vertex"),
      sessionID,
      providerOptions: {},
    })
    expect(result.thinkingConfig).toBeUndefined()
  })
})

describe("ProviderTransform.providerOptions", () => {
  const createModel = (overrides: Partial<any> = {}) =>
    ({
      id: "test/test-model",
      providerID: "test",
      api: {
        id: "test-model",
        url: "https://api.test.com",
        npm: "@ai-sdk/openai",
      },
      name: "Test Model",
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: true, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: {
        context: 200_000,
        output: 64_000,
      },
      status: "active",
      options: {},
      headers: {},
      release_date: "2024-01-01",
      ...overrides,
    }) as any

  test("strips ax-engine runtime metadata before provider request options are built", () => {
    const model = createModel({
      providerID: "ax-engine",
      api: {
        id: "qwen3",
        url: "http://127.0.0.1:31418/v1",
        npm: "@ai-sdk/openai-compatible",
      },
    })
    const sanitized = ProviderTransform.sanitizeOptions(model, {
      modelID: "qwen3-coder-next",
      quantization: "mlx6bit",
      modelPath: "/models/qwen",
      binaryPath: "/bin/ax-engine",
      baseURL: "http://127.0.0.1:31418/v1",
      port: 31418,
      temperature: 0.2,
    })

    expect(sanitized).toEqual({ temperature: 0.2 })
    expect(ProviderTransform.providerOptions(model, sanitized)).toEqual({
      "ax-engine": { temperature: 0.2 },
    })
  })

  test("uses the OpenAI SDK namespace for Meta Model API options", () => {
    const model = createModel({ providerID: "meta" })
    const options = {
      reasoningEffort: "high",
      reasoningSummary: "auto",
      include: ["reasoning.encrypted_content"],
    }

    expect(ProviderTransform.providerOptions(model, options)).toEqual({
      openai: options,
    })
  })
  test("uses the SDK provider-name namespace for a dotted provider ID", () => {
    const model = createModel({
      providerID: "wafer.ai",
      api: {
        id: "glm5.2-fast",
        url: "https://pass.wafer.ai/v1",
        npm: "@ai-sdk/openai-compatible",
      },
    })

    expect(ProviderTransform.providerOptions(model, { reasoningEffort: "high" })).toEqual({
      wafer: { reasoningEffort: "high" },
    })
  })
})

describe("ProviderTransform.schema - Moonshot / Kimi", () => {
  const kimiModel = {
    id: "moonshotai/kimi-k2.7-code",
    providerID: "moonshotai",
    api: { id: "kimi-k2.7-code", url: "https://api.moonshot.ai/v1", npm: "@ai-sdk/openai-compatible" },
  } as any

  test("drops sibling keywords on $ref nodes", () => {
    const result = ProviderTransform.schema(kimiModel, {
      type: "object",
      properties: {
        file: { $ref: "#/$defs/path", description: "file to edit" },
      },
      $defs: { path: { type: "string" } },
    } as any) as any
    expect(result.properties.file).toEqual({ $ref: "#/$defs/path" })
  })

  test("collapses tuple-style items to a single schema", () => {
    const result = ProviderTransform.schema(kimiModel, {
      type: "object",
      properties: {
        pair: { type: "array", items: [{ type: "string" }, { type: "number" }] },
      },
    } as any) as any
    expect(result.properties.pair.items).toEqual({ type: "string" })
  })

  test("keeps definitions on a root $ref node", () => {
    const result = ProviderTransform.schema(kimiModel, {
      $ref: "#/definitions/Args",
      definitions: {
        Args: {
          type: "object",
          properties: { pair: { type: "array", items: [{ type: "string" }, { type: "number" }] } },
        },
      },
      $schema: "http://json-schema.org/draft-07/schema#",
    } as any) as any
    expect(result.$ref).toBe("#/definitions/Args")
    // Definitions survive the ref-node sibling strip and are still sanitized
    // as schemas, so the ref does not dangle at the provider.
    expect(result.definitions).toEqual({
      Args: {
        type: "object",
        properties: { pair: { type: "array", items: { type: "string" } } },
      },
    })
  })

  test("keeps $defs on a root $ref node", () => {
    const result = ProviderTransform.schema(kimiModel, {
      $ref: "#/$defs/Args",
      $defs: { Args: { type: "object", properties: { name: { type: "string" } } } },
    } as any) as any
    expect(result.$ref).toBe("#/$defs/Args")
    expect(result.$defs).toEqual({ Args: { type: "object", properties: { name: { type: "string" } } } })
  })

  test("does not rewrite values of data-valued keywords", () => {
    const result = ProviderTransform.schema(kimiModel, {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["a", "b"],
          const: "a",
          default: { items: ["x", "y"] },
          examples: [{ items: ["x", "y"] }],
        },
      },
    } as any) as any
    // default/examples hold literal data, not schemas: a tuple-looking array
    // inside them must not be collapsed.
    expect(result.properties.mode.default).toEqual({ items: ["x", "y"] })
    expect(result.properties.mode.examples).toEqual([{ items: ["x", "y"] }])
    expect(result.properties.mode.enum).toEqual(["a", "b"])
    expect(result.properties.mode.const).toBe("a")
  })

  test("still sanitizes properties whose names match data keywords", () => {
    const result = ProviderTransform.schema(kimiModel, {
      type: "object",
      properties: {
        default: { $ref: "#/definitions/Mode", description: "dropped sibling" },
        enum: { type: "array", items: [{ type: "string" }, { type: "number" }] },
      },
      definitions: { Mode: { type: "string" } },
    } as any) as any
    expect(result.properties.default).toEqual({ $ref: "#/definitions/Mode" })
    expect(result.properties.enum.items).toEqual({ type: "string" })
  })
})

describe("ProviderTransform.schema - gemini literal data", () => {
  const model = { providerID: "google", api: { id: "gemini-3.8-flash" } } as any

  test("preserves schema-shaped objects in default, examples, and const", () => {
    const literal = { type: "array", enum: [1, 2], properties: { label: "value" }, required: ["label"] }
    const schema = {
      type: "object",
      properties: {
        payload: { type: "object", default: literal, examples: [literal], const: literal },
        level: { type: "integer", enum: [1, 2] },
      },
    }
    const original = structuredClone(schema)
    const result = ProviderTransform.schema(model, schema as any) as any
    expect(result.properties.payload).toEqual(original.properties.payload)
    expect(result.properties.level).toEqual({ type: "string", enum: ["1", "2"] })
    expect(schema).toEqual(original)
  })

  test("sanitizes schemas whose property and definition names match data keywords", () => {
    const schema = {
      type: "object",
      properties: {
        default: { type: "integer", enum: [1, 2] },
        examples: { type: "array" },
        const: { type: "boolean", enum: [true, false] },
        enum: { type: "array" },
      },
      $defs: { default: { type: "integer", enum: [3, 4] } },
    }
    const result = ProviderTransform.schema(model, schema as any) as any
    expect(result.properties).toEqual({
      default: { type: "string", enum: ["1", "2"] },
      examples: { type: "array", items: { type: "string" } },
      const: { type: "boolean" },
      enum: { type: "array", items: { type: "string" } },
    })
    expect(result.$defs.default).toEqual({ type: "string", enum: ["3", "4"] })
  })
})

describe("ProviderTransform.schema - gemini array items", () => {
  test("adds missing items for array properties", () => {
    const geminiModel = {
      providerID: "google",
      api: {
        id: "gemini-3-pro",
      },
    } as any

    const schema = {
      type: "object",
      properties: {
        nodes: { type: "array" },
        edges: { type: "array", items: { type: "string" } },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.nodes.items).toBeDefined()
    expect(result.properties.edges.items.type).toBe("string")
  })
})

describe("ProviderTransform.schema - gemini nested array items", () => {
  const geminiModel = {
    providerID: "google",
    api: {
      id: "gemini-3-pro",
    },
  } as any

  test("adds type to 2D array with empty inner items", () => {
    const schema = {
      type: "object",
      properties: {
        values: {
          type: "array",
          items: {
            type: "array",
            items: {}, // Empty items object
          },
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    // Inner items should have a default type
    expect(result.properties.values.items.items.type).toBe("string")
  })

  test("adds items and type to 2D array with missing inner items", () => {
    const schema = {
      type: "object",
      properties: {
        data: {
          type: "array",
          items: { type: "array" }, // No items at all
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.data.items.items).toBeDefined()
    expect(result.properties.data.items.items.type).toBe("string")
  })

  test("handles deeply nested arrays (3D)", () => {
    const schema = {
      type: "object",
      properties: {
        matrix: {
          type: "array",
          items: {
            type: "array",
            items: {
              type: "array",
              // No items
            },
          },
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.matrix.items.items.items).toBeDefined()
    expect(result.properties.matrix.items.items.items.type).toBe("string")
  })

  test("preserves existing item types in nested arrays", () => {
    const schema = {
      type: "object",
      properties: {
        numbers: {
          type: "array",
          items: {
            type: "array",
            items: { type: "number" }, // Has explicit type
          },
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    // Should preserve the explicit type
    expect(result.properties.numbers.items.items.type).toBe("number")
  })

  test("handles mixed nested structures with objects and arrays", () => {
    const schema = {
      type: "object",
      properties: {
        spreadsheetData: {
          type: "object",
          properties: {
            rows: {
              type: "array",
              items: {
                type: "array",
                items: {}, // Empty items
              },
            },
          },
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.spreadsheetData.properties.rows.items.items.type).toBe("string")
  })
})

describe("ProviderTransform.schema - gemini combiner nodes", () => {
  const geminiModel = {
    providerID: "google",
    api: {
      id: "gemini-3-pro",
    },
  } as any

  const walk = (node: any, cb: (node: any, path: (string | number)[]) => void, path: (string | number)[] = []) => {
    if (node === null || typeof node !== "object") {
      return
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, cb, [...path, i]))
      return
    }
    cb(node, path)
    Object.entries(node).forEach(([key, value]) => walk(value, cb, [...path, key]))
  }

  test("keeps edits.items.anyOf without adding type", () => {
    const schema = {
      type: "object",
      properties: {
        edits: {
          type: "array",
          items: {
            anyOf: [
              {
                type: "object",
                properties: {
                  old_string: { type: "string" },
                  new_string: { type: "string" },
                },
                required: ["old_string", "new_string"],
              },
              {
                type: "object",
                properties: {
                  old_string: { type: "string" },
                  new_string: { type: "string" },
                  replace_all: { type: "boolean" },
                },
                required: ["old_string", "new_string"],
              },
            ],
          },
        },
      },
      required: ["edits"],
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(Array.isArray(result.properties.edits.items.anyOf)).toBe(true)
    expect(result.properties.edits.items.type).toBeUndefined()
  })

  test("does not add sibling keys to combiner nodes during sanitize", () => {
    const schema = {
      type: "object",
      properties: {
        edits: {
          type: "array",
          items: {
            anyOf: [{ type: "string" }, { type: "number" }],
          },
        },
        value: {
          oneOf: [{ type: "string" }, { type: "boolean" }],
        },
        meta: {
          allOf: [
            {
              type: "object",
              properties: { a: { type: "string" } },
            },
            {
              type: "object",
              properties: { b: { type: "string" } },
            },
          ],
        },
      },
    } as any
    const input = JSON.parse(JSON.stringify(schema))
    const result = ProviderTransform.schema(geminiModel, schema) as any

    walk(result, (node, path) => {
      const hasCombiner = Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.allOf)
      if (!hasCombiner) {
        return
      }
      const before = path.reduce((acc: any, key) => acc?.[key], input)
      const added = Object.keys(node).filter((key) => !(key in before))
      expect(added).toEqual([])
    })
  })
})

describe("ProviderTransform.schema - gemini non-object properties removal", () => {
  const geminiModel = {
    providerID: "google",
    api: {
      id: "gemini-3-pro",
    },
  } as any

  test("removes properties from non-object types", () => {
    const schema = {
      type: "object",
      properties: {
        data: {
          type: "string",
          properties: { invalid: { type: "string" } },
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.data.type).toBe("string")
    expect(result.properties.data.properties).toBeUndefined()
  })

  test("removes required from non-object types", () => {
    const schema = {
      type: "object",
      properties: {
        data: {
          type: "array",
          items: { type: "string" },
          required: ["invalid"],
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.data.type).toBe("array")
    expect(result.properties.data.required).toBeUndefined()
  })

  test("removes properties and required from nested non-object types", () => {
    const schema = {
      type: "object",
      properties: {
        outer: {
          type: "object",
          properties: {
            inner: {
              type: "number",
              properties: { bad: { type: "string" } },
              required: ["bad"],
            },
          },
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.outer.properties.inner.type).toBe("number")
    expect(result.properties.outer.properties.inner.properties).toBeUndefined()
    expect(result.properties.outer.properties.inner.required).toBeUndefined()
  })

  test("keeps properties and required on object types", () => {
    const schema = {
      type: "object",
      properties: {
        data: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.data.type).toBe("object")
    expect(result.properties.data.properties).toBeDefined()
    expect(result.properties.data.required).toEqual(["name"])
  })

  test("does not affect non-gemini providers", () => {
    const openaiModel = {
      providerID: "openai",
      api: {
        id: "gpt-4",
      },
    } as any

    const schema = {
      type: "object",
      properties: {
        data: {
          type: "string",
          properties: { invalid: { type: "string" } },
        },
      },
    } as any

    const result = ProviderTransform.schema(openaiModel, schema) as any

    expect(result.properties.data.properties).toBeDefined()
  })
})

describe("ProviderTransform.schema - gemini nullable type arrays", () => {
  const geminiModel = {
    providerID: "google",
    api: {
      id: "gemini-3-pro",
    },
  } as any

  test("keeps properties and required on nullable object nodes", () => {
    const schema = {
      type: "object",
      properties: {
        filter: {
          type: ["object", "null"],
          properties: { field: { type: "string" } },
          required: ["field"],
        },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.filter.type).toEqual(["object", "null"])
    expect(result.properties.filter.properties).toEqual({ field: { type: "string" } })
    expect(result.properties.filter.required).toEqual(["field"])
  })

  test("adds default items to nullable array nodes", () => {
    const schema = {
      type: "object",
      properties: {
        tags: { type: ["array", "null"] },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.tags.type).toEqual(["array", "null"])
    expect(result.properties.tags.items).toEqual({ type: "string" })
  })

  test("converts nullable integer enums to strings without a stringified null", () => {
    const schema = {
      type: "object",
      properties: {
        level: { type: ["integer", "null"], enum: [1, 2, null] },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    // Follows the integer-enum-to-string path while keeping nullability in
    // the type array; null itself must never become the string "null".
    expect(result.properties.level.type).toEqual(["string", "null"])
    expect(result.properties.level.enum).toEqual(["1", "2"])
  })

  test("drops null from nullable string enums", () => {
    const schema = {
      type: "object",
      properties: {
        mode: { type: ["string", "null"], enum: ["a", "b", null] },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.mode.type).toEqual(["string", "null"])
    expect(result.properties.mode.enum).toEqual(["a", "b"])
  })

  test("drops a boolean enum instead of stringifying it under a boolean type", () => {
    const schema = {
      type: "object",
      properties: {
        flag: { type: "boolean", enum: [true, false] },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.flag).toEqual({ type: "boolean" })
  })

  test("leaves plain integer enums byte-identical", () => {
    const schema = {
      type: "object",
      properties: {
        level: { type: "integer", enum: [1, 2] },
      },
    } as any

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.level).toEqual({ type: "string", enum: ["1", "2"] })
  })
})

describe("ProviderTransform.schema - gemini circular schemas", () => {
  const geminiModel = {
    providerID: "google",
    api: {
      id: "gemini-3-pro",
    },
  } as any

  test("does not recurse forever on circular schema objects", () => {
    const schema = {
      type: "object",
      properties: {},
    } as any
    schema.properties.self = schema

    const result = ProviderTransform.schema(geminiModel, schema) as any

    expect(result.properties.self).toEqual({})
    expect(() => JSON.stringify(result)).not.toThrow()
  })
})

describe("ProviderTransform.schema - object root for union parameters", () => {
  const deepseekModel = {
    id: "deepseek-flash",
    providerID: "defai-01-ax-trust-com",
    api: { id: "deepseek-flash", npm: "@ai-sdk/openai-compatible" },
  } as any

  test("wraps a top-level discriminated union in an object root and keeps the union", () => {
    const schema = z.toJSONSchema(
      z.discriminatedUnion("action", [
        z.object({ action: z.literal("freeze"), manifest: z.object({ name: z.string() }) }),
        z.object({ action: z.literal("run"), hash: z.string() }),
      ]),
    ) as any
    expect(schema.type).toBeUndefined()

    const result = ProviderTransform.schema(deepseekModel, schema) as any

    expect(result.type).toBe("object")
    expect(Object.keys(result.properties)).toEqual(["action", "manifest", "hash"])
    // The discriminator folds into one enum instead of the first literal.
    expect(result.properties.action).toEqual({ type: "string", enum: ["freeze", "run"] })
    expect(result.properties.hash).toEqual({ type: "string" })
    expect(result.oneOf ?? result.anyOf).toHaveLength(2)
    expect(result.required).toBeUndefined()
  })

  test("offers alternatives when a shared key differs by shape", () => {
    const schema = {
      oneOf: [
        { type: "object", properties: { kind: { type: "string", const: "a" }, value: { type: "string" } } },
        { type: "object", properties: { kind: { type: "string", const: "b" }, value: { type: "number" } } },
      ],
    } as any

    const result = ProviderTransform.schema(deepseekModel, schema) as any

    expect(result.properties.value).toEqual({ anyOf: [{ type: "string" }, { type: "number" }] })
  })

  test("leaves a scalar union and a typed root alone", () => {
    const scalar = { oneOf: [{ type: "string" }, { type: "number" }] } as any
    expect(ProviderTransform.schema(deepseekModel, scalar)).toEqual(scalar)
    const nullable = {
      type: ["object", "null"],
      oneOf: [{ type: "object", properties: { a: { type: "string" } } }],
    } as any
    expect(ProviderTransform.schema(deepseekModel, nullable)).toEqual(nullable)
  })

  test("leaves an object root with nested unions untouched", () => {
    const schema = {
      type: "object",
      properties: { x: { oneOf: [{ type: "string" }, { type: "number" }] } },
    } as any

    const result = ProviderTransform.schema(deepseekModel, schema) as any

    expect(result).toEqual(schema)
  })
})

describe("ProviderTransform.message - DeepSeek reasoning content", () => {
  test("DeepSeek with tool calls includes reasoning_content in providerOptions", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Let me think about this..." },
          {
            type: "tool-call",
            toolCallId: "test",
            toolName: "bash",
            input: { command: "echo hello" },
          },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("deepseek/deepseek-chat"),
        providerID: ProviderID.make("deepseek"),
        api: {
          id: "deepseek-chat",
          url: "https://api.deepseek.com",
          npm: "@ai-sdk/openai-compatible",
        },
        name: "DeepSeek Chat",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: {
            field: "reasoning_content",
          },
        },
        limit: {
          context: 128000,
          output: 8192,
        },
        status: "active",
        options: {},
        headers: {},
        release_date: "2023-04-01",
      },
      {},
    )

    expect(result).toHaveLength(1)
    expect(result[0].content).toEqual([
      {
        type: "tool-call",
        toolCallId: "test",
        toolName: "bash",
        input: { command: "echo hello" },
      },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBe("Let me think about this...")
  })

  test("MiniMax on PAI folds reasoning back into <mm:think> text", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "plan the edit" },
          { type: "text", text: "Now call bash" },
          {
            type: "tool-call",
            toolCallId: "test",
            toolName: "bash",
            input: { command: "echo hello" },
          },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("alibaba-pai/MiniMax-M3-MXFP8"),
        providerID: ProviderID.make("alibaba-pai"),
        api: {
          id: "MiniMax-M3-MXFP8",
          url: "http://127.0.0.1:18099/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        name: "MiniMax-M3-MXFP8",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: { field: "reasoning_content" },
        },
        limit: { context: 128000, output: 8192 },
        status: "active",
        options: {},
        headers: {},
        release_date: "",
      },
      {},
    )

    expect(result[0].content).toEqual([
      { type: "text", text: "<mm:think>plan the edit</mm:think>\nNow call bash" },
      {
        type: "tool-call",
        toolCallId: "test",
        toolName: "bash",
        input: { command: "echo hello" },
      },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("MiniMax-M2 on OpenAI-compat keeps reasoning_content instead of folding <mm:think> text", () => {
    const result = ProviderTransform.message(
      [
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "plan the edit" },
            { type: "text", text: "Now call bash" },
          ],
        },
      ] as any[],
      {
        id: ModelID.make("cortecs/minimax-m2.5"),
        providerID: ProviderID.make("cortecs"),
        api: {
          id: "minimax-m2.5",
          url: "https://api.cortecs.ai/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        capabilities: {
          reasoning: true,
          interleaved: { field: "reasoning_content" },
          input: { text: true, audio: false, image: false, video: false, pdf: false },
        },
        limit: { context: 128000, output: 8192 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )

    expect(result[0].content).toEqual([{ type: "text", text: "Now call bash" }])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBe("plan the edit")
  })

  test("MiniMax on PAI strips empty reasoning parts so reasoning_content is not emitted", () => {
    const result = ProviderTransform.message(
      [
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "" },
            { type: "text", text: "Done." },
          ],
        },
      ] as any[],
      {
        id: ModelID.make("alibaba-pai/MiniMax-M3-MXFP8"),
        providerID: ProviderID.make("alibaba-pai"),
        api: {
          id: "MiniMax-M3-MXFP8",
          url: "http://127.0.0.1:18099/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        capabilities: {
          reasoning: true,
          interleaved: { field: "reasoning_content" },
          input: { text: true, audio: false, image: false, video: false, pdf: false },
        },
        limit: { context: 128000, output: 8192 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )

    expect(result[0].content).toHaveLength(1)
    expect(result[0].content[0]).toMatchObject({ type: "text", text: "Done." })
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("MiniMax on Anthropic keeps thinking blocks instead of folding <mm:think> text", () => {
    const reasoning = {
      type: "reasoning" as const,
      text: "plan the edit",
      providerOptions: { anthropic: { signature: "sig-1" } },
    }
    const result = ProviderTransform.message(
      [
        {
          role: "assistant",
          content: [
            reasoning,
            { type: "text", text: "Now call bash" },
            {
              type: "tool-call",
              toolCallId: "test",
              toolName: "bash",
              input: { command: "echo hello" },
            },
          ],
        },
      ] as any[],
      {
        id: ModelID.make("minimax-coding-plan/MiniMax-M3"),
        providerID: ProviderID.make("minimax-coding-plan"),
        api: {
          id: "MiniMax-M3",
          url: "https://api.minimax.io/anthropic/v1",
          npm: "@ai-sdk/anthropic",
        },
        capabilities: {
          reasoning: true,
          interleaved: { field: "reasoning_content" },
          input: { text: true, audio: false, image: true, video: true, pdf: false },
        },
        limit: { context: 1_000_000, output: 128_000 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )

    expect(result[0].content).toEqual([
      reasoning,
      { type: "text", text: "Now call bash" },
      {
        type: "tool-call",
        toolCallId: "test",
        toolName: "bash",
        input: { command: "echo hello" },
      },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("Anthropic-compatible MiniMax drops empty reasoning parts without signatures", () => {
    const result = ProviderTransform.message(
      [
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "" },
            { type: "text", text: "Done." },
            { type: "text", text: "" },
          ],
        },
      ] as any[],
      {
        id: ModelID.make("minimax/MiniMax-M2.7"),
        providerID: ProviderID.make("minimax"),
        api: {
          id: "MiniMax-M2.7",
          url: "https://api.minimax.io/anthropic/v1",
          npm: "@ai-sdk/anthropic",
        },
        capabilities: {
          reasoning: true,
          interleaved: false,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
        },
        limit: { context: 204_800, output: 131_072 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )

    expect(result[0].content).toHaveLength(1)
    expect(result[0].content[0]).toMatchObject({ type: "text", text: "Done." })
  })

  test("Non-DeepSeek providers leave reasoning content unchanged", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Should not be processed" },
          { type: "text", text: "Answer" },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("groq/llama-3.1-8b"),
        providerID: ProviderID.make("groq"),
        api: {
          id: "llama-3.1-8b-instant",
          url: "https://api.groq.com",
          npm: "@ai-sdk/groq",
        },
        name: "Llama 3.1 8B",
        capabilities: {
          temperature: true,
          reasoning: false,
          attachment: true,
          toolcall: true,
          input: { text: true, audio: false, image: true, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        limit: {
          context: 128000,
          output: 4096,
        },
        status: "active",
        options: {},
        headers: {},
        release_date: "2023-04-01",
      },
      {},
    )

    expect(result[0].content).toEqual([
      { type: "reasoning", text: "Should not be processed" },
      { type: "text", text: "Answer" },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("Groq gpt-oss via @ai-sdk/openai-compatible strips reasoning parts from assistant messages", () => {
    // Groq rejects `reasoning_content` on INPUT assistant messages:
    // "property 'reasoning_content' is unsupported" — even for reasoning-
    // capable models like gpt-oss and qwen3.6-27b. The
    // @ai-sdk/openai-compatible serializer unconditionally emits
    // reasoning_content whenever a reasoning part is present, so we must
    // strip those parts before they reach the wire.
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Let me think about this..." },
          { type: "text", text: "Here is my answer." },
          {
            type: "tool-call",
            toolCallId: "call_1",
            toolName: "bash",
            input: { command: "echo hi" },
          },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("groq/openai/gpt-oss-120b"),
        providerID: ProviderID.make("groq"),
        api: {
          id: "openai/gpt-oss-120b",
          url: "https://api.groq.com/openai/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        name: "GPT OSS 120B",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        limit: { context: 131072, output: 65536 },
        status: "active",
        options: {},
        headers: {},
        release_date: "2025-08-05",
      },
      {},
    )

    // Reasoning part must be gone so the SDK does not emit reasoning_content.
    expect(result[0].content).toEqual([
      { type: "text", text: "Here is my answer." },
      { type: "tool-call", toolCallId: "call_1", toolName: "bash", input: { command: "echo hi" } },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("Groq qwen3.6-27b via @ai-sdk/openai-compatible strips reasoning parts", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Thinking step..." },
          { type: "text", text: "Response." },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("groq/qwen/qwen3.6-27b"),
        providerID: ProviderID.make("groq"),
        api: {
          id: "qwen/qwen3.6-27b",
          url: "https://api.groq.com/openai/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        name: "Qwen3.6-27B",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: true,
          toolcall: true,
          input: { text: true, audio: false, image: true, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        limit: { context: 131072, output: 32768 },
        status: "active",
        options: {},
        headers: {},
        release_date: "2026-04-27",
      },
      {},
    )

    expect(result[0].content).toEqual([{ type: "text", text: "Response." }])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("AX Trust gpt-oss via @ai-sdk/openai-compatible strips reasoning parts from assistant messages", () => {
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "The user wants a line count." },
          { type: "text", text: "" },
          {
            type: "tool-call",
            toolCallId: "fc_1",
            toolName: "bash",
            input: { command: "git ls-files | xargs wc -l" },
          },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("defai-01-ax-trust-com/openai/gpt-oss-120b"),
        providerID: ProviderID.make("defai-01-ax-trust-com"),
        api: {
          id: "openai/gpt-oss-120b",
          url: "https://defai-01.ax-trust.com/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        name: "gpt-oss-120b",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        limit: { context: 128000, output: 8192 },
        status: "active",
        options: {},
        headers: {},
        release_date: "2025-08-05",
      },
      {},
    )

    expect(result[0].content).toEqual([
      { type: "text", text: "" },
      {
        type: "tool-call",
        toolCallId: "fc_1",
        toolName: "bash",
        input: { command: "git ls-files | xargs wc -l" },
      },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("non-Groq openai-compatible reasoning models keep reasoning parts (regression guard)", () => {
    // DeepSeek-R1 / Qwen / GLM on many openai-compatible providers accept
    // reasoning_content on input and benefit from cross-turn reasoning
    // carry-over. Stripping would silently degrade their quality, so only
    // known rejecters (Groq, and gpt-oss on any openai-compatible gateway)
    // should have reasoning stripped.
    const msgs = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Important prior reasoning." },
          { type: "text", text: "Response." },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(
      msgs,
      {
        id: ModelID.make("huggingface/deepseek-ai/DeepSeek-R1"),
        providerID: ProviderID.make("huggingface"),
        api: {
          id: "deepseek-ai/DeepSeek-R1",
          url: "https://router.huggingface.co/v1",
          npm: "@ai-sdk/openai-compatible",
        },
        name: "DeepSeek R1",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        limit: { context: 131072, output: 32768 },
        status: "active",
        options: {},
        headers: {},
        release_date: "2025-01-01",
      },
      {},
    )

    // Reasoning parts must be preserved so the SDK can emit reasoning_content.
    expect(result[0].content).toEqual([
      { type: "reasoning", text: "Important prior reasoning." },
      { type: "text", text: "Response." },
    ])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
  })

  test("DeepSeek assistant messages without reasoning get an empty reasoning part", () => {
    const result = ProviderTransform.message(
      [{ role: "assistant", content: [{ type: "text", text: "ok" }] }] as any,
      {
        id: ModelID.make("deepseek/deepseek-chat"),
        providerID: ProviderID.make("deepseek"),
        api: { id: "deepseek-chat", url: "https://api.deepseek.com", npm: "@ai-sdk/openai-compatible" },
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: { field: "reasoning_content" },
        },
        limit: { context: 128000, output: 8192 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )
    expect(result[0].content).toEqual([{ type: "text", text: "ok" }])
    expect(result[0].providerOptions?.openaiCompatible?.reasoning_content).toBe("")
  })

  test("does not pad DeepSeek reasoning when family tokens only appear in the provider path", () => {
    const result = ProviderTransform.message(
      [{ role: "assistant", content: [{ type: "text", text: "ok" }] }] as any,
      {
        id: ModelID.make("accounts/deepseek-tools/models/custom-model"),
        providerID: ProviderID.make("togetherai"),
        api: { id: "custom-model", url: "https://api.together.xyz/v1", npm: "@ai-sdk/openai-compatible" },
        capabilities: {
          reasoning: true,
          interleaved: false,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
        },
        limit: { context: 128000, output: 8192 },
        status: "active",
        options: {},
        headers: {},
      } as any,
      {},
    )
    expect(result[0].content).toEqual([{ type: "text", text: "ok" }])
  })
})

describe("ProviderTransform.message - empty image handling", () => {
  const mockModel = {
    id: "groq/llama-3.1-70b",
    providerID: "groq",
    api: {
      id: "llama-3.1-70b-versatile",
      url: "https://api.groq.com",
      npm: "@ai-sdk/groq",
    },
    name: "Llama 3.1 70B",
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    limit: {
      context: 200000,
      output: 8192,
    },
    status: "active",
    options: {},
    headers: {},
  } as any

  test("should replace empty base64 image with error text", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "What is in this image?" },
          { type: "image", image: "data:image/png;base64," },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(msgs, mockModel, {})

    expect(result).toHaveLength(1)
    expect(result[0].content).toHaveLength(2)
    expect(result[0].content[0]).toEqual({ type: "text", text: "What is in this image?" })
    expect(result[0].content[1]).toEqual({
      type: "text",
      text: "ERROR: Image file is empty or corrupted. Please provide a valid image.",
    })
  })

  test("should replace an empty image file part as the request middleware sees it", () => {
    for (const data of [new Uint8Array(0), "", "data:image/png;base64,"]) {
      const msgs = [
        {
          role: "user",
          content: [
            { type: "text", text: "What is in this image?" },
            { type: "file", mediaType: "image/png", data },
          ],
        },
      ] as any[]

      const result = ProviderTransform.message(msgs, mockModel, {})

      expect(result[0].content[1]).toEqual({
        type: "text",
        text: "ERROR: Image file is empty or corrupted. Please provide a valid image.",
      })
    }
  })

  test("should replace empty base64 image with case-insensitive data URL scheme", () => {
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "What is in this image?" },
          { type: "image", image: "DATA:image/png;base64," },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(msgs, mockModel, {})

    expect(result).toHaveLength(1)
    expect(result[0].content).toHaveLength(2)
    expect(result[0].content[1]).toEqual({
      type: "text",
      text: "ERROR: Image file is empty or corrupted. Please provide a valid image.",
    })
  })

  test("should keep valid base64 images unchanged", () => {
    const validBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "What is in this image?" },
          { type: "image", image: `data:image/png;base64,${validBase64}` },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(msgs, mockModel, {})

    expect(result).toHaveLength(1)
    expect(result[0].content).toHaveLength(2)
    expect(result[0].content[0]).toEqual({ type: "text", text: "What is in this image?" })
    expect(result[0].content[1]).toEqual({ type: "image", image: `data:image/png;base64,${validBase64}` })
  })

  test("should keep file image parts unchanged when model supports image input", () => {
    const filePart = {
      type: "file" as const,
      data: "data:image/png;base64,AA==",
      mediaType: "image/png",
      filename: "screenshot.png",
    }
    const msgs = [
      {
        role: "user",
        content: [{ type: "text", text: "What is in this screenshot?" }, filePart],
      },
    ] as any[]

    const result = ProviderTransform.message(msgs, mockModel, {})

    expect(result).toHaveLength(1)
    expect(result[0].content).toHaveLength(2)
    expect(result[0].content[0]).toEqual({ type: "text", text: "What is in this screenshot?" })
    expect(result[0].content[1]).toEqual(filePart)
  })

  test("should handle mixed valid and empty images", () => {
    const validBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    const msgs = [
      {
        role: "user",
        content: [
          { type: "text", text: "Compare these images" },
          { type: "image", image: `data:image/png;base64,${validBase64}` },
          { type: "image", image: "data:image/jpeg;base64," },
        ],
      },
    ] as any[]

    const result = ProviderTransform.message(msgs, mockModel, {})

    expect(result).toHaveLength(1)
    expect(result[0].content).toHaveLength(3)
    expect(result[0].content[0]).toEqual({ type: "text", text: "Compare these images" })
    expect(result[0].content[1]).toEqual({ type: "image", image: `data:image/png;base64,${validBase64}` })
    expect(result[0].content[2]).toEqual({
      type: "text",
      text: "ERROR: Image file is empty or corrupted. Please provide a valid image.",
    })
  })
})

describe("ProviderTransform.variants", () => {
  const createMockModel = (overrides: Partial<any> = {}): any => ({
    id: "test/test-model",
    providerID: "test",
    api: {
      id: "test-model",
      url: "https://api.test.com",
      npm: "@ai-sdk/openai",
    },
    name: "Test Model",
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    limit: {
      context: 200_000,
      output: 64_000,
    },
    status: "active",
    options: {},
    headers: {},
    release_date: "2024-01-01",
    ...overrides,
  })

  test("returns empty object when model has no reasoning capabilities", () => {
    const model = createMockModel({
      capabilities: { reasoning: false },
    })
    const result = ProviderTransform.variants(model)
    expect(result).toEqual({})
  })

  test("deepseek returns empty object", () => {
    const model = createMockModel({
      id: "deepseek/deepseek-chat",
      providerID: "deepseek",
      api: {
        id: "deepseek-chat",
        url: "https://api.deepseek.com",
        npm: "@ai-sdk/openai-compatible",
      },
    })
    const result = ProviderTransform.variants(model)
    expect(result).toEqual({})
  })

  test("Alibaba reasoning models (coding-plan + token-plan) return empty variants", () => {
    for (const providerID of ["alibaba-coding-plan", "alibaba-token-plan"]) {
      const model = createMockModel({
        id: `${providerID}/qwen3.7-max`,
        providerID,
        api: {
          id: "qwen3.7-max",
          url: "https://dashscope.aliyuncs.com",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    }
  })

  test("minimax returns empty object", () => {
    const model = createMockModel({
      id: "minimax/minimax-model",
      providerID: "minimax",
      api: {
        id: "minimax-model",
        url: "https://api.minimax.com",
        npm: "@ai-sdk/openai-compatible",
      },
    })
    const result = ProviderTransform.variants(model)
    expect(result).toEqual({})
  })

  test("glm returns empty object", () => {
    const model = createMockModel({
      id: "glm/glm-5",
      providerID: "glm",
      api: {
        id: "glm-5",
        url: "https://api.glm.com",
        npm: "@ai-sdk/openai-compatible",
      },
    })
    const result = ProviderTransform.variants(model)
    expect(result).toEqual({})
  })

  test("GLM 5.2 on openai-compatible publishes high/max reasoningEffort", () => {
    const model = createMockModel({
      id: "togetherai/glm-5.2",
      providerID: "togetherai",
      api: { id: "glm-5.2", url: "https://api.together.xyz", npm: "@ai-sdk/openai-compatible" },
    })
    expect(ProviderTransform.variants(model)).toEqual({
      high: { reasoningEffort: "high" },
      max: { reasoningEffort: "max" },
    })
  })

  test("Qwen 4 Max Preview inherits the qwen3.8 effort variants", () => {
    const model = createMockModel({
      id: "gateway/qwen4-max-preview",
      providerID: "gateway",
      api: { id: "qwen4-max-preview", url: "https://gateway.example/v1", npm: "@ai-sdk/openai-compatible" },
    })
    expect(ProviderTransform.variants(model)).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "xhigh" },
      xhigh: { reasoningEffort: "xhigh" },
    })
  })

  test("Qwen 4 Max GA publishes its own low/high/xhigh effort ladder", () => {
    const model = createMockModel({
      id: "gateway/qwen4-max",
      providerID: "gateway",
      api: { id: "qwen4-max", url: "https://gateway.example/v1", npm: "@ai-sdk/openai-compatible" },
    })
    expect(ProviderTransform.variants(model)).toEqual({
      low: { reasoningEffort: "low" },
      high: { reasoningEffort: "high" },
      xhigh: { reasoningEffort: "xhigh" },
      // The GA server default is high; deep must reach the top tier.
      deep: { reasoningEffort: "xhigh" },
    })
  })

  test("GLM 5.2 effort variants apply across every catalog spelling", () => {
    // Dotted, dashed, dashless, underscore, p-form, and suffixed SKUs all
    // denote GLM 5.2; none of them may silently lose the documented
    // high/max effort knobs.
    for (const id of [
      "glm-5.2",
      "glm-5-2",
      "glm5.2",
      "glm52",
      "glm_5_2",
      "glm-5p2",
      "glm5p2",
      "glm-5.2[1m]",
      "glm-5.2-fast",
      "glm-5.2:free",
    ]) {
      const model = createMockModel({
        id: `togetherai/${id}`,
        providerID: "togetherai",
        api: { id, url: "https://api.together.xyz", npm: "@ai-sdk/openai-compatible" },
      })
      expect(ProviderTransform.variants(model), id).toEqual({
        high: { reasoningEffort: "high" },
        max: { reasoningEffort: "max" },
      })
    }
  })

  test("Unqualified GLM versions keep the family-wide empty variants", () => {
    // glm-5.25 / glm-5.30 are later GLM 5.x releases (see "GLM 5.x reasoning effort bounds").
    for (const id of ["glm-4.9", "glm-6.0", "glm-5"]) {
      const model = createMockModel({
        id: `togetherai/${id}`,
        providerID: "togetherai",
        api: { id, url: "https://api.together.xyz", npm: "@ai-sdk/openai-compatible" },
      })
      expect(ProviderTransform.variants(model), id).toEqual({})
    }
  })

  test("GLM 5.2 on z.ai and alibaba-pai stay variant-empty", () => {
    for (const [providerID, npm] of [
      ["zai-coding-plan", "@ai-sdk/openai-compatible"],
      ["alibaba-pai", "@ai-sdk/openai-compatible"],
    ] as const) {
      const model = createMockModel({
        id: `${providerID}/glm-5.2`,
        providerID,
        api: { id: "glm-5.2", url: "https://example.com", npm },
      })
      expect(ProviderTransform.variants(model)).toEqual({})
    }
  })

  test("MiniMax M3 on Anthropic publishes none/thinking variants", () => {
    const model = createMockModel({
      id: "minimax/minimax-m3",
      providerID: "minimax",
      api: { id: "minimax-m3", url: "https://api.minimax.io/anthropic", npm: "@ai-sdk/anthropic" },
    })
    expect(ProviderTransform.variants(model)).toEqual({
      none: { thinking: { type: "disabled" } },
      thinking: { thinking: { type: "adaptive" } },
    })
  })

  test("MiniMax M3 on alibaba-pai stays variant-empty (think tags)", () => {
    const model = createMockModel({
      id: "alibaba-pai/MiniMax-M3-MXFP8",
      providerID: "alibaba-pai",
      api: { id: "MiniMax-M3-MXFP8", url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
    })
    expect(ProviderTransform.variants(model)).toEqual({})
  })

  test("Kimi on Anthropic publishes adaptive effort variants", () => {
    const model = createMockModel({
      id: "moonshotai/kimi-k2.7-code",
      providerID: "moonshotai",
      api: { id: "kimi-k2.7-code", url: "https://api.moonshot.ai", npm: "@ai-sdk/anthropic" },
    })
    const result = ProviderTransform.variants(model)
    expect(Object.keys(result)).toEqual(["low", "medium", "high", "xhigh", "max"])
    expect(result.high).toEqual({ thinking: { type: "adaptive", display: "summarized" }, effort: "high" })
  })

  test("mistral returns empty object", () => {
    const model = createMockModel({
      id: "mistral/mistral-large",
      providerID: "mistral",
      api: {
        id: "mistral-large-latest",
        url: "https://api.mistral.com",
        npm: "@ai-sdk/mistral",
      },
    })
    const result = ProviderTransform.variants(model)
    expect(result).toEqual({})
  })

  describe("Groq", () => {
    test("qwen3.6-27b does not auto-generate reasoningEffort variants", () => {
      const model = createMockModel({
        id: "groq/qwen/qwen3.6-27b",
        providerID: "groq",
        api: {
          id: "qwen/qwen3.6-27b",
          url: "https://api.groq.com/openai/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })

    test("gpt-oss-120b does not auto-generate reasoningEffort variants", () => {
      const model = createMockModel({
        id: "groq/openai/gpt-oss-120b",
        providerID: "groq",
        api: {
          id: "openai/gpt-oss-120b",
          url: "https://api.groq.com/openai/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })

    test("sanitizes unsupported reasoningEffort from merged options", () => {
      const model = createMockModel({
        id: "groq/qwen/qwen3.6-27b",
        providerID: "groq",
        api: {
          id: "qwen/qwen3.6-27b",
          url: "https://api.groq.com/openai/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.sanitizeOptions(model, {
        reasoningEffort: "high",
        reasoning_effort: "high",
        temperature: 0.7,
      })
      expect(result).toEqual({ temperature: 0.7 })
    })
  })

  describe("OpenRouter", () => {
    test("does not auto-generate generic reasoningEffort variants", () => {
      const model = createMockModel({
        id: "openrouter/openai/gpt-5.2",
        providerID: "openrouter",
        api: {
          id: "openai/gpt-5.2",
          url: "https://openrouter.ai/api/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })

    test("sanitizes unsupported generic reasoningEffort request options", () => {
      const model = createMockModel({
        id: "openrouter/openai/gpt-5.2",
        providerID: "openrouter",
        api: {
          id: "openai/gpt-5.2",
          url: "https://openrouter.ai/api/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.sanitizeOptions(model, {
        reasoningEffort: "high",
        reasoning_effort: "high",
        reasoning: { effort: "high" },
        temperature: 0.7,
      })
      expect(result).toEqual({ reasoning: { effort: "high" }, temperature: 0.7 })
    })
  })

  describe("Alibaba DashScope internet search", () => {
    const mkQwen = (providerID: string, apiId = "qwen3.6-plus") =>
      createMockModel({
        id: `${providerID}/${apiId}`,
        providerID,
        api: { id: apiId, url: "https://dashscope.aliyuncs.com", npm: "@ai-sdk/openai-compatible" },
      })

    test("options() enables enable_search for Qwen on alibaba-coding-plan", () => {
      const result = ProviderTransform.options({
        model: mkQwen("alibaba-coding-plan"),
        sessionID: "s1",
        providerOptions: {},
      })
      expect(result.enable_search).toBe(true)
      expect(result.search_options).toEqual({ enable_source: true, enable_citation: true })
    })

    test("options() enables enable_search for Qwen on alibaba-token-plan-cn", () => {
      const result = ProviderTransform.options({
        model: mkQwen("alibaba-token-plan-cn", "qwen3.7-max"),
        sessionID: "s1",
        providerOptions: {},
      })
      expect(result.enable_search).toBe(true)
    })

    test("options() skips enable_search for non-Qwen models on Alibaba plans", () => {
      const result = ProviderTransform.options({
        model: mkQwen("alibaba-coding-plan", "deepseek-v4-pro"),
        sessionID: "s1",
        providerOptions: {},
      })
      expect(result.enable_search).toBeUndefined()
      expect(result.search_options).toBeUndefined()
    })

    test("options() skips enable_search for image-only Qwen models on Alibaba plans", () => {
      const result = ProviderTransform.options({
        model: createMockModel({
          id: "alibaba-coding-plan/qwen-image-2.0",
          providerID: "alibaba-coding-plan",
          api: { id: "qwen-image-2.0", url: "https://dashscope.aliyuncs.com", npm: "@ai-sdk/openai-compatible" },
          capabilities: {
            input: { text: true, audio: false, image: false, video: false, pdf: false },
            output: { text: false, audio: false, image: true, video: false, pdf: false },
          },
        }),
        sessionID: "s1",
        providerOptions: {},
      })
      expect(result.enable_search).toBeUndefined()
      expect(result.search_options).toBeUndefined()
    })

    test("options() skips enable_search for Qwen on non-Alibaba providers", () => {
      const model = createMockModel({
        id: "together/qwen3.6-plus",
        providerID: "togetherai",
        api: { id: "qwen3.6-plus", url: "https://api.together.xyz/v1", npm: "@ai-sdk/openai-compatible" },
      })
      const result = ProviderTransform.options({ model, sessionID: "s1", providerOptions: {} })
      expect(result.enable_search).toBeUndefined()
    })

    test("options() honours explicit enable_search:false opt-out", () => {
      const result = ProviderTransform.options({
        model: mkQwen("alibaba-coding-plan"),
        sessionID: "s1",
        providerOptions: { enable_search: false },
      })
      expect(result.enable_search).toBeUndefined()
      expect(result.search_options).toBeUndefined()
    })

    test("options() merges user search_options over defaults", () => {
      const result = ProviderTransform.options({
        model: mkQwen("alibaba-coding-plan"),
        sessionID: "s1",
        providerOptions: { search_options: { forced_search: true, search_strategy: "pro" } },
      })
      expect(result.search_options).toEqual({
        enable_source: true,
        enable_citation: true,
        forced_search: true,
        search_strategy: "pro",
      })
    })
  })

  describe("@ai-sdk/openai-compatible", () => {
    test("returns WIDELY_SUPPORTED_EFFORTS with reasoningEffort", () => {
      const model = createMockModel({
        id: "custom-provider/custom-model",
        providerID: "custom-provider",
        api: {
          id: "custom-model",
          url: "https://api.custom.com",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
      expect(result.low).toEqual({ reasoningEffort: "low" })
      expect(result.high).toEqual({ reasoningEffort: "high" })
    })

    test("does not apply generic reasoningEffort variants to Alibaba plans", () => {
      const model = createMockModel({
        id: "alibaba-token-plan/qwen3.6-plus",
        providerID: "alibaba-token-plan",
        api: {
          id: "qwen3.6-plus",
          url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })

    test("does not apply generic reasoningEffort variants to Alibaba coding plan", () => {
      const model = createMockModel({
        id: "alibaba-coding-plan/qwen3.6-plus",
        providerID: "alibaba-coding-plan",
        api: {
          id: "qwen3.6-plus",
          url: "https://coding-intl.dashscope.aliyuncs.com/v1",
          npm: "@ai-sdk/openai-compatible",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })
  })

  describe("@ai-sdk/google", () => {
    test("gemini-3 returns low and high with thinkingLevel", () => {
      const model = createMockModel({
        id: "google/gemini-3-pro",
        providerID: "google",
        api: {
          id: "gemini-3-pro",
          url: "https://generativelanguage.googleapis.com",
          npm: "@ai-sdk/google",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "high"])
      expect(result.low).toEqual({
        thinkingConfig: {
          includeThoughts: true,
          thinkingLevel: "low",
        },
      })
      expect(result.high).toEqual({
        thinkingConfig: {
          includeThoughts: true,
          thinkingLevel: "high",
        },
      })
    })

    test("gemini-3.1 adds medium thinking level", () => {
      const model = createMockModel({
        id: "google/gemini-3.1-pro",
        providerID: "google",
        api: {
          id: "gemini-3.1-pro",
          url: "https://generativelanguage.googleapis.com",
          npm: "@ai-sdk/google",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
    })
  })

  describe("@ai-sdk/google-vertex", () => {
    test("gemini-3 returns low and high with thinkingLevel", () => {
      const model = createMockModel({
        id: "google-vertex/gemini-3-pro",
        providerID: "google-vertex",
        api: {
          id: "gemini-3-pro",
          url: "https://vertexai.googleapis.com",
          npm: "@ai-sdk/google-vertex",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "high"])
    })

    test("gemini-3.1 vertex adds medium thinking level", () => {
      const model = createMockModel({
        id: "google-vertex/gemini-3.1-pro",
        providerID: "google-vertex",
        api: {
          id: "gemini-3.1-pro",
          url: "https://vertexai.googleapis.com",
          npm: "@ai-sdk/google-vertex",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
    })
  })

  describe("@ai-sdk/anthropic", () => {
    test("current Anthropic models use effort with adaptive thinking", () => {
      const model = createMockModel({
        id: "anthropic/claude-sonnet-4-6",
        providerID: "anthropic",
        api: {
          id: "claude-sonnet-4-6",
          url: "https://api.anthropic.com",
          npm: "@ai-sdk/anthropic",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high", "max"])
      expect(result.low).toEqual({ effort: "low", thinking: { type: "adaptive" } })
      expect(result.max).toEqual({ effort: "max", thinking: { type: "adaptive" } })
    })

    test("Anthropic Opus 4.5 combines effort with supported manual thinking", () => {
      const model = createMockModel({
        id: "anthropic/claude-opus-4-5",
        providerID: "anthropic",
        api: {
          id: "claude-opus-4-5",
          url: "https://api.anthropic.com",
          npm: "@ai-sdk/anthropic",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
      expect(result.high).toEqual({
        effort: "high",
        thinking: { type: "enabled", budgetTokens: 16_384 },
      })
    })

    test("legacy Anthropic reasoning models retain thinking budget variants", () => {
      const model = createMockModel({
        id: "anthropic/claude-haiku-4-5",
        providerID: "anthropic",
        api: {
          id: "claude-haiku-4-5",
          url: "https://api.anthropic.com",
          npm: "@ai-sdk/anthropic",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
      expect(result.low).toEqual({ thinking: { type: "enabled", budgetTokens: 2_048 } })
    })

    test("third-party anthropic-compatible providers stay empty", () => {
      const model = createMockModel({
        id: "minimax/MiniMax-M2.7",
        providerID: "minimax",
        api: {
          id: "MiniMax-M2.7",
          url: "https://api.minimax.io/anthropic",
          npm: "@ai-sdk/anthropic",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })
  })

  describe("@ai-sdk/openai", () => {
    test("first-party openai returns low/medium/high reasoningEffort", () => {
      const model = createMockModel({
        id: "openai/gpt-5.4",
        providerID: "openai",
        api: {
          id: "gpt-5.4",
          url: "https://api.openai.com",
          npm: "@ai-sdk/openai",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
      expect(result.low).toEqual({ reasoningEffort: "low" })
      expect(result.medium).toEqual({ reasoningEffort: "medium" })
      expect(result.high).toEqual({ reasoningEffort: "high" })
    })

    test("Muse Code CLI is a Muse family provider", () => {
      const model = createMockModel({
        id: "muse-spark-1.3",
        providerID: "muse-cli",
        family: "muse",
        api: { id: "muse-spark-1.3", npm: "cli" },
      })
      expect(ProviderTransform.isMuseFamily(model)).toBe(true)
    })

    test("Muse family match ignores muse tokens in the provider path", () => {
      const gateway = createMockModel({
        id: "accounts/muse-tools/models/custom-model",
        providerID: "togetherai",
        api: { id: "custom-model", url: "https://api.together.xyz/v1", npm: "@ai-sdk/openai" },
      })
      expect(ProviderTransform.isMuseFamily(gateway)).toBe(false)
      expect(ProviderTransform.variants(gateway)).toEqual({})
    })

    test("Meta Muse returns reasoning variants with encrypted reasoning continuity", () => {
      const model = createMockModel({
        id: "meta/muse-spark-1.2",
        providerID: "meta",
        family: "muse",
        api: {
          id: "muse-spark-1.2",
          url: "https://api.meta.ai/v1",
          npm: "@ai-sdk/openai",
        },
      })
      const result = ProviderTransform.variants(model)

      expect(Object.keys(result)).toEqual(["minimal", "low", "medium", "high", "xhigh"])
      expect(result.high).toEqual({
        reasoningEffort: "high",
        reasoningSummary: "auto",
        include: ["reasoning.encrypted_content"],
      })
    })

    test("third-party openai-compatible gateways stay empty", () => {
      const model = createMockModel({
        id: "vivgrid/gpt-5.4",
        providerID: "vivgrid",
        api: {
          id: "gpt-5.4",
          url: "https://api.vivgrid.com",
          npm: "@ai-sdk/openai",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })
  })

  describe("CLI effort variants", () => {
    test.each([
      ["claude-code", ["low", "medium", "high", "max"]],
      ["codex-cli", ["minimal", "low", "medium", "high", "xhigh"]],
      ["grok-build-cli", ["low", "medium", "high"]],
    ])("%s exposes documented levels despite opaque reasoning output", (providerID, levels) => {
      const model = createMockModel({
        id: `${providerID}/${providerID}`,
        providerID,
        api: {
          id: providerID,
          url: "cli://local",
          npm: "cli",
        },
        capabilities: {
          ...createMockModel().capabilities,
          reasoning: false,
        },
      })
      expect(Object.keys(ProviderTransform.variants(model))).toEqual(levels)
    })

    test("unsupported CLI providers do not advertise inert variants", () => {
      const model = createMockModel({
        id: "kimi-cli/kimi-cli",
        providerID: "kimi-cli",
        api: { id: "kimi-cli", url: "cli://local", npm: "cli" },
      })
      expect(ProviderTransform.variants(model)).toEqual({})
    })
  })

  // @ai-sdk/groq provider was removed in v2.23.3
})

describe("ProviderTransform family matching", () => {
  const createModel = (overrides: Partial<any> = {}) =>
    ({
      id: "test/test-model",
      providerID: "test",
      api: {
        id: "test-model",
        url: "https://api.test.com",
        npm: "@ai-sdk/openai-compatible",
      },
      name: "Test Model",
      family: undefined,
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: {
        context: 200_000,
        output: 64_000,
      },
      status: "active",
      options: {},
      headers: {},
      ...overrides,
    }) as any

  test("ignores family tokens that only appear in provider path segments", () => {
    const model = createModel({
      id: "accounts/qwen-tools/models/custom-model",
    })

    expect(ProviderTransform.temperature(model)).toBeUndefined()
    expect(ProviderTransform.topP(model)).toBeUndefined()
    expect(ProviderTransform.topK(model)).toBeUndefined()
    expect(Object.keys(ProviderTransform.variants(model))).toEqual(["low", "medium", "high"])
  })

  test("applies minimax-m2 tuning to dotted, dashed and dashless id spellings", () => {
    // These all denote the minimax-m2 family; some providers spell the version
    // without a separator (minimax-m25 == minimax-m2.5), which the family
    // boundary check would otherwise reject.
    for (const id of ["minimax-m2.5", "minimax-m2-7", "minimax-m25", "minimax-m27", "minimax/minimax-m25"]) {
      const model = createModel({ id, family: "minimax" })
      expect(ProviderTransform.temperature(model)).toBe(1.0)
      expect(ProviderTransform.topP(model)).toBe(0.95)
      expect(ProviderTransform.topK(model)).toBe(40)
    }
  })

  test("base minimax-m2 uses the narrower top-k", () => {
    const model = createModel({ id: "minimax-m2", family: "minimax" })
    expect(ProviderTransform.temperature(model)).toBe(1.0)
    expect(ProviderTransform.topP(model)).toBe(0.95)
    expect(ProviderTransform.topK(model)).toBe(20)
  })

  test("non-m2 minimax models receive no m2 sampling tuning", () => {
    const model = createModel({ id: "minimax-m1", family: "minimax" })
    expect(ProviderTransform.temperature(model)).toBeUndefined()
    expect(ProviderTransform.topP(model)).toBeUndefined()
    expect(ProviderTransform.topK(model)).toBeUndefined()
  })

  test("matches model families from the final id segment", () => {
    const qwen = createModel({
      id: "accounts/fireworks/models/qwen3-next",
      family: "qwen",
      capabilities: { reasoning: false },
    })
    const gemini = createModel({
      id: "google/gemini-3-flash",
      family: "gemini-flash",
      capabilities: { reasoning: false },
    })

    expect(ProviderTransform.temperature(qwen)).toBe(0.55)
    expect(ProviderTransform.topP(qwen)).toBe(1)
    expect(ProviderTransform.topK(gemini)).toBe(64)
  })

  test("digit-adjacent version spellings still match their family without a declared family", () => {
    // Dashless catalogs spell the version where a separator would be:
    // qwen3.7-max, glm5.2, gemini2.5pro. The family boundary must treat a
    // digit after the family name as a version, not a different token.
    for (const [id, expectedTemperature, expectedTopP, expectedTopK] of [
      ["qwen3.7-max", 0.55, 1, undefined],
      ["qwen-3-7-max", 0.55, 1, undefined],
      ["glm5.2", 1.0, undefined, undefined],
      ["glm-5-2", 1.0, undefined, undefined],
      ["gemini2.5pro", 1.0, 0.95, 64],
    ] as const) {
      const model = createModel({ id, family: undefined, capabilities: { reasoning: false } })
      expect(ProviderTransform.temperature(model), id).toBe(expectedTemperature)
      expect(ProviderTransform.topP(model), id).toBe(expectedTopP)
      expect(ProviderTransform.topK(model), id).toBe(expectedTopK)
    }
  })

  test("letter-adjacent tokens are still not family matches", () => {
    for (const id of ["qwencode", "glmzero", "geminiflash"]) {
      const model = createModel({ id, family: undefined, capabilities: { reasoning: false } })
      expect(ProviderTransform.temperature(model), id).toBeUndefined()
      expect(ProviderTransform.topP(model), id).toBeUndefined()
    }
  })
})

describe("ProviderTransform.options - AX Engine MTP sampling", () => {
  function createAxEngineModel() {
    return {
      id: "qwen3.8-27b-axq-6bit",
      providerID: ProviderID.make("ax-engine"),
      api: {
        id: "qwen3.8-27b-axq-6bit",
        url: "http://127.0.0.1:31418/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      family: "qwen",
      capabilities: { temperature: true, reasoning: false },
      limit: { context: 65_536, output: 16_384 },
    } as any
  }

  function createCloudQwenModel() {
    return {
      id: "qwen3.8-max",
      providerID: ProviderID.make("alibaba-token-plan"),
      api: {
        id: "qwen3.8-max",
        url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      family: "qwen",
      capabilities: { temperature: true, reasoning: true },
      limit: { context: 200_000, output: 65_536 },
    } as any
  }

  test("keeps Qwen 0.55/1 sampling and sends identity repetition penalty", () => {
    const model = createAxEngineModel()
    expect(ProviderTransform.temperature(model)).toBe(0.55)
    expect(ProviderTransform.topP(model)).toBe(1)
    expect(ProviderTransform.options({ model, sessionID: "ses_test", providerOptions: {} })).toMatchObject({
      repetition_penalty: 1.0,
    })
  })

  test("lets an explicit AX Engine repetition penalty win", () => {
    const model = createAxEngineModel()
    expect(
      ProviderTransform.options({
        model,
        sessionID: "ses_test",
        providerOptions: { repetition_penalty: 1.03 },
      }).repetition_penalty,
    ).toBe(1.03)
    expect(ProviderTransform.smallOptions(model, { repetition_penalty: 1.03 })).toMatchObject({
      repetition_penalty: 1.03,
    })
  })

  test("does not send a repetition-penalty extension on cloud Qwen", () => {
    const model = createCloudQwenModel()
    expect(ProviderTransform.temperature(model)).toBe(0.55)
    expect(
      ProviderTransform.options({ model, sessionID: "ses_test", providerOptions: {} }).repetition_penalty,
    ).toBeUndefined()
    expect(ProviderTransform.smallOptions(model)).not.toHaveProperty("repetition_penalty")
  })
})

describe("ProviderTransform.maxOutputTokens", () => {
  test("caps Alibaba Token Plan requests to avoid over-allocating short-window quota", () => {
    const model = {
      id: "alibaba-token-plan/qwen3.6-plus",
      providerID: ProviderID.make("alibaba-token-plan"),
      api: {
        id: "qwen3.6-plus",
      },
      limit: {
        output: 65_536,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })

  test("caps Alibaba Coding Plan (DashScope) requests at the same short-window ceiling", () => {
    const model = {
      id: "alibaba-coding-plan/qwen3.6-plus",
      providerID: ProviderID.make("alibaba-coding-plan"),
      api: {
        id: "qwen3.6-plus",
      },
      limit: {
        output: 65_536,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })

  test("honors lower Alibaba model output limits below the short-window cap", () => {
    const model = {
      id: "alibaba-token-plan/qwen3.6-plus",
      providerID: ProviderID.make("alibaba-token-plan"),
      api: {
        id: "qwen3.6-plus",
      },
      limit: {
        output: 512,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(512)
  })

  test("caps every Alibaba-backed model regardless of family — reservation is platform-level", () => {
    const model = {
      id: "alibaba-token-plan/deepseek-v3.2",
      providerID: ProviderID.make("alibaba-token-plan"),
      api: {
        id: "deepseek-v3.2",
      },
      limit: {
        output: 65_536,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })

  test("keeps the global output cap for other providers", () => {
    const model = {
      providerID: ProviderID.make("custom-provider"),
      limit: {
        output: 65_536,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(OUTPUT_TOKEN_MAX)
  })

  test("caps Groq requests below model output limit to avoid token-reservation rate limits", () => {
    const model = {
      id: "groq/qwen/qwen3.6-27b",
      providerID: ProviderID.make("groq"),
      limit: {
        output: 32_768,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })

  test("honors lower Groq model output limits below the reservation cap", () => {
    const model = {
      id: "groq/small",
      providerID: ProviderID.make("groq"),
      limit: {
        output: 512,
      },
    } as any

    expect(ProviderTransform.maxOutputTokens(model)).toBe(512)
  })

  test("raises output cap to 65 536 for qwen3.7-max on non-Alibaba routes", () => {
    const model = {
      id: "qwen3.7-max",
      providerID: ProviderID.make("togetherai"),
      limit: { output: 65_536 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(65_536)
  })

  test("raises output cap to 65 536 for qwen3.7-plus on non-Alibaba routes", () => {
    const model = {
      id: "qwen3.7-plus",
      providerID: ProviderID.make("togetherai"),
      limit: { output: 65_536 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(65_536)
  })

  test("raises Alibaba quota cap to 16 384 for qwen3.7-max on Alibaba routes", () => {
    const model = {
      id: "qwen3.7-max",
      providerID: ProviderID.make("alibaba-coding-plan"),
      limit: { output: 65_536 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(16_384)
  })

  test("raises Alibaba quota cap to 16 384 for qwen3.7-plus on Alibaba routes", () => {
    const model = {
      id: "qwen3.7-plus",
      providerID: ProviderID.make("alibaba-token-plan"),
      limit: { output: 64_000 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(16_384)
  })

  // qwen3.8-max ships on alibaba-token-plan (snapshot: 1M ctx / 131 072 out)
  // and is part of the 3.7–3.9 capability family — it must inherit the same
  // elevated ceilings as 3.7 instead of the generic 4k Alibaba cap.
  test("raises Alibaba quota cap to 16 384 for qwen3.8-max on Alibaba routes", () => {
    for (const providerID of ["alibaba-token-plan", "alibaba-token-plan-cn", "alibaba-coding-plan"]) {
      const model = {
        id: "qwen3.8-max",
        providerID: ProviderID.make(providerID),
        limit: { output: 131_072 },
      } as any
      expect(ProviderTransform.maxOutputTokens(model), providerID).toBe(16_384)
    }
  })

  test("raises Alibaba quota cap to 16 384 for qwen3.8-flash on Alibaba routes", () => {
    for (const providerID of ["alibaba-token-plan", "alibaba-token-plan-cn"]) {
      const model = {
        id: "qwen3.8-flash",
        providerID: ProviderID.make(providerID),
        limit: { output: 131_072 },
      } as any
      expect(ProviderTransform.maxOutputTokens(model), providerID).toBe(16_384)
    }
  })

  // Qwen 4 Max Preview relies on the same elevated Alibaba ceiling as
  // qwen3.8-max; the identity predicate must cover it too.
  test("gives qwen4-max-preview the same Alibaba cap as qwen3.8-max", () => {
    const valueFor = (id: string) =>
      ProviderTransform.maxOutputTokens({
        id,
        providerID: ProviderID.make("alibaba-token-plan"),
        limit: { output: 393_216 },
      } as any)
    expect(valueFor("qwen4-max-preview")).toBe(valueFor("qwen3.8-max"))
  })

  test("raises output cap to 65 536 for qwen3.8-max on non-Alibaba routes", () => {
    const model = {
      id: "qwen3.8-max",
      providerID: ProviderID.make("togetherai"),
      limit: { output: 131_072 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(65_536)
  })

  test("keeps generic 4 096 Alibaba cap for non-Qwen3.7 models", () => {
    const model = {
      id: "qwen3.6-plus",
      providerID: ProviderID.make("alibaba-coding-plan"),
      limit: { output: 64_000 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })

  test("uses the generic request cap for GLM 5.x despite the larger model capability", () => {
    for (const [providerID, id] of [
      ["zai-coding-plan", "glm-5.2"],
      ["zai-coding-plan", "glm-5.2[1m]"],
      ["zhipuai-coding-plan", "glm-5.1[1m]"],
      ["zhipuai", "glm-5.1"],
      ["zhipuai", "glm-5-turbo"],
    ] as const) {
      const model = {
        id,
        family: "glm",
        providerID: ProviderID.make(providerID),
        limit: { output: 131_072 },
      } as any
      expect(ProviderTransform.maxOutputTokens(model)).toBe(OUTPUT_TOKEN_MAX)
    }
  })

  test("keeps GLM 4.x at the generic cap when output metadata is missing", () => {
    const model = {
      id: "glm-4.7-flash",
      family: "glm",
      providerID: ProviderID.make("ax-engine"),
      api: { id: "glm-4.7-flash", npm: "@ai-sdk/openai-compatible" },
      limit: { output: 0 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(OUTPUT_TOKEN_MAX)
  })

  test("uses the generic request cap for GLM 5 when output metadata is missing", () => {
    const model = {
      id: "glm-5.2",
      family: "glm",
      providerID: ProviderID.make("some-gateway"),
      api: { id: "glm-5.2", npm: "@ai-sdk/openai-compatible" },
      limit: { output: 0 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(OUTPUT_TOKEN_MAX)
  })

  test("dashless and dashed GLM 5 spellings use the generic request cap", () => {
    for (const id of ["glm5.2", "glm-5-2", "glm52", "glm_5_2"]) {
      const model = {
        id,
        providerID: ProviderID.make("some-gateway"),
        api: { id, npm: "@ai-sdk/openai-compatible" },
        limit: { output: 131_072 },
      } as any
      expect(ProviderTransform.maxOutputTokens(model), id).toBe(OUTPUT_TOKEN_MAX)
      const missingMeta = { ...model, limit: { output: 0 } } as any
      expect(ProviderTransform.maxOutputTokens(missingMeta), id).toBe(OUTPUT_TOKEN_MAX)
    }
  })

  test("versionless glm aliases fall back to the generic cap without output metadata", () => {
    const model = {
      id: "my-glm-endpoint",
      family: "glm",
      providerID: ProviderID.make("custom"),
      api: { id: "my-glm-endpoint", npm: "@ai-sdk/openai-compatible" },
      limit: { output: 0 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(OUTPUT_TOKEN_MAX)
    // A snapshot-declared capability is still bounded by the request cap.
    const withLimit = { ...model, limit: { output: 131_072 } } as any
    expect(ProviderTransform.maxOutputTokens(withLimit)).toBe(OUTPUT_TOKEN_MAX)
  })

  test("does not apply DashScope short-window cap to dedicated PAI-EAS GPUs", () => {
    const model = {
      id: "GLM-5.2-FP8",
      family: "glm",
      providerID: ProviderID.make("alibaba-pai"),
      api: { id: "GLM-5.2-FP8", npm: "@ai-sdk/openai-compatible" },
      capabilities: { reasoning: true },
      limit: { output: 32_000 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(32_000)
  })

  test("keeps Alibaba quota cap for GLM routed through a DashScope plan", () => {
    const model = {
      id: "glm-5.1",
      family: "glm",
      providerID: ProviderID.make("alibaba-coding-plan"),
      limit: { output: 131_072 },
    } as any
    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })
})

describe("ProviderTransform.options - Alibaba Token Plan Team Edition", () => {
  function createModel(modelID: string, reasoning = true, providerID = "alibaba-token-plan") {
    return {
      id: `${providerID}/${modelID}`,
      providerID: ProviderID.make(providerID),
      api: {
        id: modelID,
        url: providerID.endsWith("-cn")
          ? "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
          : "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: {
        reasoning,
      },
      limit: {
        output: 65_536,
      },
    } as any
  }

  test("pairs enable_thinking with a bounded thinking_budget for qwen3.6-plus", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.6-plus"),
      sessionID: "session-test",
      providerOptions: {},
    })

    // thinking_budget is clamped to maxOutputTokens (4096 — the Alibaba
    // short-window cap), which is below the 8192 documented ceiling.
    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
    expect(result.thinking).toBeUndefined()
  })

  test("raises thinking_budget to 16 384 for qwen3.7-max on Alibaba Token Plan", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.7-max"),
      sessionID: "session-test",
      providerOptions: {},
    })

    // Qwen 3.7 Max gets the elevated 16k Alibaba cap, so thinking_budget
    // is clamped to min(16384, 16384) = 16384.
    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(16_384)
  })

  test("raises thinking_budget to 16 384 for qwen3.7-plus on Alibaba Token Plan", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.7-plus"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(16_384)
  })

  test("leaves qwen3.8-max thinking budget unset for effort selection on Alibaba Token Plan", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.8-max"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBeUndefined()
  })

  test("leaves qwen3.8-flash thinking budget unset for effort selection on Alibaba Token Plan", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.8-flash"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBeUndefined()
  })

  test("leaves qwen4-max thinking budget unset for effort selection on Alibaba Token Plan", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen4-max"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBeUndefined()
  })

  test("qwen4-max keeps the GA high effort and maps only max to xhigh", () => {
    const model = createModel("qwen4-max")
    expect(ProviderTransform.sanitizeOptions(model, { reasoningEffort: "high" })).toEqual({
      reasoningEffort: "high",
    })
    expect(ProviderTransform.sanitizeOptions(model, { reasoningEffort: "max" })).toEqual({
      reasoningEffort: "xhigh",
    })
    expect(ProviderTransform.sanitizeOptions(model, { reasoningEffort: "minimal" })).toEqual({
      reasoningEffort: "low",
    })
    // Effort wins over a configured budget; `none` disables thinking.
    expect(ProviderTransform.sanitizeOptions(model, { reasoningEffort: "low", thinking_budget: 8192 })).toEqual({
      reasoningEffort: "low",
    })
    expect(ProviderTransform.sanitizeOptions(model, { reasoningEffort: "none" })).toEqual({
      enable_thinking: false,
    })
    // The 3.8 ladder keeps its high→xhigh alias.
    expect(ProviderTransform.sanitizeOptions(createModel("qwen3.8-max"), { reasoningEffort: "high" })).toEqual({
      reasoningEffort: "xhigh",
    })
  })

  test("qwen4-max auxiliary requests disable thinking", () => {
    expect(ProviderTransform.smallOptions(createModel("qwen4-max"))).toEqual({ enable_thinking: false })
  })

  test("keeps thinking_budget at or below a lower configured output limit", () => {
    const model = createModel("qwen3.6-plus")
    model.limit.output = 512
    const result = ProviderTransform.options({
      model,
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(512)
    expect(ProviderTransform.maxOutputTokens(model)).toBe(512)
  })

  test("sanitizes merged options that would reintroduce unsupported Token Plan fields", () => {
    const model = createModel("qwen3.6-plus")
    const result = ProviderTransform.sanitizeOptions(model, {
      thinking: { type: "enabled", budgetTokens: 8192 },
      thinking_budget: 8192,
      reasoning: { effort: "high" },
      reasoningEffort: "high",
      reasoning_effort: "high",
      thinkingConfig: { thinkingLevel: "high" },
      custom: "keep",
    })

    // The Anthropic-shaped `thinking` block and reasoning-effort variants
    // are stripped; the user-supplied `thinking_budget: 8192` is clamped
    // down to maxOutputTokens (4096).
    expect(result).toEqual({
      enable_thinking: true,
      thinking_budget: 4096,
      custom: "keep",
    })
  })

  test("fills missing Token Plan thinking_budget after config merges", () => {
    const model = createModel("qwen3.6-plus")
    const result = ProviderTransform.sanitizeOptions(model, {})

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
  })

  test("rebuilds invalid Token Plan thinking_budget after config merges", () => {
    const model = createModel("qwen3.6-plus")
    for (const budget of [undefined, null, false, -1, NaN, "bad"]) {
      const result = ProviderTransform.sanitizeOptions(model, {
        thinking_budget: budget as any,
      })

      expect(result.enable_thinking).toBe(true)
      expect(result.thinking_budget).toBe(4096)
    }
  })

  test("floors fractional Token Plan thinking_budget", () => {
    const model = createModel("qwen3.6-plus")
    const result = ProviderTransform.sanitizeOptions(model, {
      thinking_budget: 511.9,
    })

    expect(result.thinking_budget).toBe(511)
  })

  test("pairs enable_thinking with a bounded thinking_budget for glm-5", () => {
    const result = ProviderTransform.options({
      model: createModel("glm-5"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
    expect(result.thinking).toBeUndefined()
  })

  test("pairs enable_thinking with a bounded thinking_budget for China Token Plan MiniMax-M2.5", () => {
    const model = createModel("MiniMax-M2.5", true, "alibaba-token-plan-cn")
    const result = ProviderTransform.options({
      model,
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
    // alibaba-token-plan-cn is subject to the same short-window cap as every
    // other Alibaba-backed provider.
    expect(ProviderTransform.maxOutputTokens(model)).toBe(4_096)
  })

  test("pairs enable_thinking for international Token Plan MiniMax-M2.5", () => {
    // Capability-driven: any reasoning model on Token Plan picks up
    // thinking, including MiniMax-M2.5 on the international plan which
    // used to be excluded by a hand-kept whitelist.
    const result = ProviderTransform.options({
      model: createModel("MiniMax-M2.5"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
  })

  test("does not enable thinking for non-reasoning Token Plan models", () => {
    const result = ProviderTransform.options({
      model: createModel("deepseek-v3.2", false),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.thinking).toBeUndefined()
    expect(result.enable_thinking).toBeUndefined()
    expect(result.thinking_budget).toBeUndefined()
  })
})

describe("ProviderTransform.options - Alibaba Coding Plan (DashScope)", () => {
  function createModel(modelID: string, reasoning = true, providerID = "alibaba-coding-plan") {
    return {
      id: `${providerID}/${modelID}`,
      providerID: ProviderID.make(providerID),
      api: {
        id: modelID,
        url: providerID.endsWith("-cn")
          ? "https://coding.dashscope.aliyuncs.com/v1"
          : "https://coding-intl.dashscope.aliyuncs.com/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: {
        reasoning,
      },
      limit: {
        output: 65_536,
      },
    } as any
  }

  test("pairs enable_thinking with a bounded thinking_budget for qwen3.6-plus", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.6-plus"),
      sessionID: "session-test",
      providerOptions: {},
    })

    // thinking_budget is clamped to maxOutputTokens (4096 — the Alibaba
    // short-window cap), which is below the 8192 documented ceiling.
    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
    expect(result.thinking).toBeUndefined()
  })

  test("pairs enable_thinking with a bounded thinking_budget for glm-5", () => {
    const result = ProviderTransform.options({
      model: createModel("glm-5"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
    expect(result.thinking).toBeUndefined()
  })

  test("pairs enable_thinking with a bounded thinking_budget on the China Coding Plan", () => {
    const result = ProviderTransform.options({
      model: createModel("qwen3.6-plus", true, "alibaba-coding-plan-cn"),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBe(true)
    expect(result.thinking_budget).toBe(4096)
  })

  test("does not enable thinking for non-reasoning Coding Plan models", () => {
    const result = ProviderTransform.options({
      model: createModel("deepseek-v3.2", false),
      sessionID: "session-test",
      providerOptions: {},
    })

    expect(result.enable_thinking).toBeUndefined()
    expect(result.thinking_budget).toBeUndefined()
    expect(result.thinking).toBeUndefined()
  })
})

describe("ProviderTransform.smallOptions - Alibaba thinking models", () => {
  function createModel(providerID: string, modelID = "qwen3.6-plus", reasoning = true) {
    return {
      id: `${providerID}/${modelID}`,
      providerID: ProviderID.make(providerID),
      api: {
        id: modelID,
        url: "https://example.invalid/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: {
        reasoning,
      },
      limit: {
        output: 65_536,
      },
    } as any
  }

  test("disables thinking for auxiliary calls on Token Plan", () => {
    const result = ProviderTransform.smallOptions(createModel("alibaba-token-plan"))
    expect(result).toEqual({ enable_thinking: false })
  })

  test("disables thinking for auxiliary calls on Coding Plan", () => {
    const result = ProviderTransform.smallOptions(createModel("alibaba-coding-plan"))
    expect(result).toEqual({ enable_thinking: false })
  })

  test("returns no thinking override for non-reasoning Alibaba models", () => {
    const result = ProviderTransform.smallOptions(createModel("alibaba-token-plan", "deepseek-v3.2", false))
    expect(result).toEqual({})
  })

  test("disables AX Engine chat-template thinking for small response-only turns", () => {
    const result = ProviderTransform.smallOptions(createModel("ax-engine", "qwen3.8-27b-axq-6bit", true))
    expect(result).toEqual({
      chat_template_kwargs: { enable_thinking: false },
      repetition_penalty: 1.0,
    })
  })

  test("applySmallOverrides wins over merged thinking-on kwargs", () => {
    const model = createModel("ax-engine", "qwen3.8-27b-axq-6bit", true)
    const result = ProviderTransform.applySmallOverrides(model, {
      chat_template_kwargs: { enable_thinking: true, preserve_thinking: true },
      enable_thinking: true,
    })
    expect(result.chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(result).not.toHaveProperty("preserve_thinking")
    expect(result.repetition_penalty).toBe(1.0)
  })

  test("applySmallOverrides forces DashScope enable_thinking off after agent merges", () => {
    const model = createModel("alibaba-token-plan")
    const result = ProviderTransform.applySmallOverrides(model, {
      enable_thinking: true,
      thinking_budget: 8192,
    })
    expect(result.enable_thinking).toBe(false)
    expect(result.thinking_budget).toBe(8192)
  })

  test("disables Ornith chat-template thinking on local and PAI title calls", () => {
    expect(ProviderTransform.smallOptions(createModel("ax-engine", "ornith-35b-axq-6bit", true))).toEqual({
      chat_template_kwargs: { enable_thinking: false },
      repetition_penalty: 1.0,
    })
    expect(ProviderTransform.smallOptions(createModel("alibaba-pai", "Ornith-1.0-397B-FP8", true))).toEqual({
      chat_template_kwargs: { enable_thinking: false },
    })
  })

  test("disables MiniMax chat-template thinking on dedicated GPU title calls", () => {
    const result = ProviderTransform.smallOptions(createModel("alibaba-pai", "MiniMax-M3-MXFP8", true))
    expect(result).toEqual({ chat_template_kwargs: { enable_thinking: false } })
  })

  test("sanitizeOptions preserves an explicit enable_thinking=false and drops budget", () => {
    const model = createModel("alibaba-coding-plan")
    const result = ProviderTransform.sanitizeOptions(model, {
      enable_thinking: false,
      thinking_budget: 8192,
      thinking: { type: "enabled", budgetTokens: 8192 },
      custom: "keep",
    })

    expect(result).toEqual({
      enable_thinking: false,
      custom: "keep",
    })
  })
})

describe("ProviderTransform.options - preserve_thinking (Phase 2)", () => {
  function mkAlibabaThinking(providerID: string, modelID = "qwen3.7-max") {
    return {
      id: `${providerID}/${modelID}`,
      providerID: ProviderID.make(providerID),
      api: {
        id: modelID,
        url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: { reasoning: true },
      limit: { output: 65_536 },
    } as any
  }

  function mkNonAlibaba(modelID = "claude-3-5-sonnet") {
    return {
      id: `anthropic/${modelID}`,
      providerID: ProviderID.make("anthropic"),
      api: { id: modelID, url: "https://api.anthropic.com", npm: "@ai-sdk/anthropic" },
      capabilities: { reasoning: true },
      limit: { output: 32_000 },
    } as any
  }

  test("options() emits preserve_thinking when longAgent=true on Alibaba thinking model", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan"),
      sessionID: "s1",
      providerOptions: {},
      longAgent: true,
    })
    expect(result.preserve_thinking).toBe(true)
    expect(result.enable_thinking).toBe(true)
  })

  test("options() omits preserve_thinking when longAgent=false", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-token-plan"),
      sessionID: "s1",
      providerOptions: {},
      longAgent: false,
    })
    expect(result.preserve_thinking).toBeUndefined()
    expect(result.enable_thinking).toBe(true)
  })

  test("options() omits preserve_thinking when longAgent is absent", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan-cn"),
      sessionID: "s1",
      providerOptions: {},
    })
    expect(result.preserve_thinking).toBeUndefined()
  })

  test("options() never emits preserve_thinking for non-Alibaba models", () => {
    const result = ProviderTransform.options({
      model: mkNonAlibaba(),
      sessionID: "s1",
      providerOptions: {},
      longAgent: true,
    })
    expect(result.preserve_thinking).toBeUndefined()
  })

  test("sanitizeOptions carries preserve_thinking through when enable_thinking is true", () => {
    const model = mkAlibabaThinking("alibaba-coding-plan")
    const result = ProviderTransform.sanitizeOptions(model, {
      enable_thinking: true,
      thinking_budget: 8192,
      preserve_thinking: true,
      custom: "keep",
    })
    expect(result.preserve_thinking).toBe(true)
    expect(result.enable_thinking).toBe(true)
    expect(result.custom).toBe("keep")
  })

  test("sanitizeOptions strips preserve_thinking when enable_thinking=false (smallOptions path)", () => {
    const model = mkAlibabaThinking("alibaba-token-plan")
    const result = ProviderTransform.sanitizeOptions(model, {
      enable_thinking: false,
      thinking_budget: 8192,
      preserve_thinking: true,
    })
    expect(result.preserve_thinking).toBeUndefined()
    expect(result.enable_thinking).toBe(false)
  })

  test("sanitizeOptions omits preserve_thinking when not set (normal thinking path)", () => {
    const model = mkAlibabaThinking("alibaba-coding-plan")
    const result = ProviderTransform.sanitizeOptions(model, {
      enable_thinking: true,
      thinking_budget: 8192,
    })
    expect(result.preserve_thinking).toBeUndefined()
  })

  test("options() omits preserve_thinking when providerOptions.preserveThinking=false (opt-out)", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan"),
      sessionID: "s-opt-out",
      providerOptions: { preserveThinking: false },
      longAgent: true,
    })
    expect(result.preserve_thinking).toBeUndefined()
    // promptCacheKey is still set — opt-out is independent of session caching
    expect(result.promptCacheKey).toBe("s-opt-out")
  })

  test("options() still emits preserve_thinking when providerOptions.preserveThinking=true (explicit enable)", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan"),
      sessionID: "s-explicit",
      providerOptions: { preserveThinking: true },
      longAgent: true,
    })
    expect(result.preserve_thinking).toBe(true)
  })

  test("options() emits preserve_thinking when providerOptions.preserveThinking is absent (default on)", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan"),
      sessionID: "s-default",
      providerOptions: {},
      longAgent: true,
    })
    expect(result.preserve_thinking).toBe(true)
  })
})

describe("ProviderTransform.options - promptCacheKey for Alibaba longAgent (Phase 3)", () => {
  function mkAlibabaThinking(providerID: string, modelID = "qwen3.7-max") {
    return {
      id: `${providerID}/${modelID}`,
      providerID: ProviderID.make(providerID),
      api: {
        id: modelID,
        url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: { reasoning: true },
      limit: { output: 65_536 },
    } as any
  }

  test("options() sets promptCacheKey for Alibaba thinking model when longAgent=true", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan"),
      sessionID: "sess-abc",
      providerOptions: {},
      longAgent: true,
    })
    expect(result.promptCacheKey).toBe("sess-abc")
  })

  test("options() omits promptCacheKey for Alibaba thinking model when longAgent=false", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-token-plan"),
      sessionID: "sess-abc",
      providerOptions: {},
      longAgent: false,
    })
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("options() omits promptCacheKey when longAgent is absent", () => {
    const result = ProviderTransform.options({
      model: mkAlibabaThinking("alibaba-coding-plan-cn"),
      sessionID: "sess-abc",
      providerOptions: {},
    })
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("sanitizeOptions preserves promptCacheKey through the Alibaba sanitize pass", () => {
    const model = mkAlibabaThinking("alibaba-coding-plan")
    const result = ProviderTransform.sanitizeOptions(model, {
      enable_thinking: true,
      thinking_budget: 8192,
      preserve_thinking: true,
      promptCacheKey: "sess-xyz",
    })
    expect(result.promptCacheKey).toBe("sess-xyz")
  })

  test("options() respects explicit setCacheKey for any provider", () => {
    const model = mkAlibabaThinking("alibaba-token-plan")
    const result = ProviderTransform.options({
      model,
      sessionID: "sess-set-cache",
      providerOptions: { setCacheKey: true },
    })
    expect(result.promptCacheKey).toBe("sess-set-cache")
  })
})

// Snapshot guard for z.ai / Zhipu-served GLM 5.x. transform.ts deliberately
// sends NO provider-specific options for z.ai (see the v3.1.0->v3.1.2 revert
// note at the z.ai branch): thinking enablement is gated on a live wire probe
// (ADR-040 M2). This test locks the current output shape so a future @ai-sdk
// bump that silently reintroduces a `thinking`/`reasoning_effort` field — the
// exact churn documented in the codebase — fails at PR time instead of
// silently changing wire behavior.
describe("ProviderTransform.options - z.ai / Zhipu GLM snapshot guard", () => {
  function createZaiModel(providerID: string, modelID = "glm-5.2") {
    return {
      id: `${providerID}/${modelID}`,
      family: "glm",
      providerID: ProviderID.make(providerID),
      api: {
        id: modelID,
        url: "https://api.z.ai/api/paas/v4/",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: {
        reasoning: true,
      },
      limit: {
        output: 131_072,
      },
    } as any
  }

  test("z.ai-coding-plan glm-5.2 sends NO thinking/reasoning/cache params by default", () => {
    const model = createZaiModel("zai-coding-plan")
    const result = ProviderTransform.options({
      model,
      sessionID: "sess-zai",
      providerOptions: {},
    })

    // The locked shape: z.ai intentionally gets no provider options.
    // If any of these become defined, a wire-param change slipped in —
    // confirm it was intended (ADR-040 M2 probe result) before updating.
    expect(result).toEqual({})
    expect(result.thinking).toBeUndefined()
    expect(result.enable_thinking).toBeUndefined()
    expect(result.thinking_budget).toBeUndefined()
    expect(result.reasoning_effort).toBeUndefined()
    expect(result.reasoningEffort).toBeUndefined()
    expect(result.preserve_thinking).toBeUndefined()
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("z.ai glm-5.2[1m] variant and Zhipu providers share the no-op shape", () => {
    for (const [providerID, id] of [
      ["zai", "glm-5.2[1m]"],
      ["zhipuai-coding-plan", "glm-5.2"],
      ["zhipuai", "glm-5"],
    ] as const) {
      const result = ProviderTransform.options({
        model: createZaiModel(providerID, id),
        sessionID: "sess-zai",
        providerOptions: {},
      })
      expect(result).toEqual({})
    }
  })

  test("longAgent does NOT add z.ai preserve_thinking/promptCacheKey (deferred to ADR-040 M2)", () => {
    const result = ProviderTransform.options({
      model: createZaiModel("zai-coding-plan"),
      sessionID: "sess-zai-long",
      providerOptions: {},
      longAgent: true,
    })
    // Unlike Alibaba, the z.ai longAgent path is intentionally a no-op until
    // a wire probe confirms the accepted param shape. This guards against
    // accidentally wiring the Alibaba branch onto z.ai.
    expect(result).toEqual({})
    expect(result.preserve_thinking).toBeUndefined()
    expect(result.promptCacheKey).toBeUndefined()
  })

  test("smallOptions does not add z.ai-specific thinking opt-out", () => {
    const result = ProviderTransform.smallOptions(createZaiModel("zai-coding-plan"))
    expect(result).toEqual({})
  })
})

describe("ProviderTransform.assumesPrefilledThinkBlock", () => {
  function ornithModel(npm = "@ai-sdk/openai-compatible") {
    return {
      id: "ax-engine/ornith-35b-axq-6bit",
      providerID: "ax-engine",
      api: { id: "ornith-35b-axq-6bit", url: "http://127.0.0.1/v1", npm },
    } as any
  }

  test("true for Ornith on openai-compatible with template thinking enabled", () => {
    expect(
      ProviderTransform.assumesPrefilledThinkBlock(ornithModel(), {
        chat_template_kwargs: { enable_thinking: true },
      }),
    ).toBe(true)
  })

  test("false when thinking is disabled (smallOptions) or unspecified", () => {
    expect(
      ProviderTransform.assumesPrefilledThinkBlock(ornithModel(), {
        chat_template_kwargs: { enable_thinking: false },
      }),
    ).toBe(false)
    expect(ProviderTransform.assumesPrefilledThinkBlock(ornithModel(), {})).toBe(false)
  })

  test("false for non-Ornith models and non-openai-compatible SDKs", () => {
    const qwen = {
      id: "ax-engine/qwen3.8-27b-axq-6bit",
      providerID: "ax-engine",
      api: { id: "qwen3.8-27b-axq-6bit", url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
    } as any
    const options = { chat_template_kwargs: { enable_thinking: true } }
    expect(ProviderTransform.assumesPrefilledThinkBlock(qwen, options)).toBe(false)
    expect(ProviderTransform.assumesPrefilledThinkBlock(ornithModel("@ai-sdk/anthropic"), options)).toBe(false)
  })
})

describe("ProviderTransform.message - Ornith reasoning history", () => {
  test("strips reasoning parts from Ornith assistant messages on input", () => {
    const model = {
      id: "ax-engine/ornith-35b-axq-6bit",
      providerID: "ax-engine",
      api: { id: "ornith-35b-axq-6bit", url: "http://127.0.0.1/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: { interleaved: false },
    } as any
    const result = ProviderTransform.message(
      [
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "plan the count" },
            { type: "text", text: "Here is the count" },
          ],
        } as any,
      ],
      model,
      {},
    )
    // The Qwen-style template drops historical thinking server-side anyway;
    // reasoning parsed from prefilled think blocks must not reach the wire.
    expect(result[0].content).toEqual([{ type: "text", text: "Here is the count" }])
  })
})

describe("ProviderTransform.auxMaxOutputTokens", () => {
  const model = (limit: { output: number } | undefined) =>
    ({
      id: "gateway/deepseek-v4-pro",
      providerID: ProviderID.make("gateway"),
      api: { id: "deepseek-v4-pro", url: "http://127.0.0.1:38080/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: { reasoning: true },
      limit,
    }) as any

  test("bounds auxiliary calls by the model output limit and the global cap", () => {
    expect(ProviderTransform.auxMaxOutputTokens(model({ output: 16_384 }))).toBe(16_384)
    expect(ProviderTransform.auxMaxOutputTokens(model({ output: 500_000 }))).toBe(OUTPUT_TOKEN_MAX)
  })

  test("falls back to the global cap when limit metadata is missing", () => {
    expect(ProviderTransform.auxMaxOutputTokens(undefined)).toBe(OUTPUT_TOKEN_MAX)
    expect(ProviderTransform.auxMaxOutputTokens({} as any)).toBe(OUTPUT_TOKEN_MAX)
    expect(ProviderTransform.auxMaxOutputTokens(model(undefined))).toBe(OUTPUT_TOKEN_MAX)
  })
})

describe("ProviderTransform.message - unsupported modality gate", () => {
  const mkModel = (image: boolean) =>
    ({
      id: "test/test-model",
      providerID: ProviderID.make("test"),
      api: { id: "test-model", url: "https://api.test.com", npm: "@ai-sdk/openai-compatible" },
      name: "Test Model",
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: { context: 200_000, output: 8192 },
      status: "active",
      options: {},
      headers: {},
    }) as any

  const imageFilePart = {
    type: "file",
    data: "data:image/png;base64,aW1hZ2U=",
    mediaType: "image/png",
    filename: "shot.png",
  } as any

  test("replaces an image file part with an error text part when the model lacks image input", () => {
    const result = ProviderTransform.message(
      [{ role: "user", content: [{ type: "text", text: "look at this" }, imageFilePart] } as any],
      mkModel(false),
      {},
    )
    expect(result).toHaveLength(1)
    const content = (result[0] as any).content
    expect(content[0]).toEqual({ type: "text", text: "look at this" })
    expect(content[1].type).toBe("text")
    expect(content[1].text).toContain("ERROR: Cannot read")
    expect(content[1].text).toContain('"shot.png"')
    expect(content[1].text).toContain("does not support image input")
  })

  test("passes an image file part through unchanged when the model supports image input", () => {
    const result = ProviderTransform.message(
      [{ role: "user", content: [{ type: "text", text: "look at this" }, imageFilePart] } as any],
      mkModel(true),
      {},
    )
    expect(result).toHaveLength(1)
    const content = (result[0] as any).content
    expect(content[1]).toEqual(imageFilePart)
  })
})

describe("Explicit prompt cache policy owns annotations", () => {
  test.each(["off", "unknown", "alibaba-explicit"])("does not restore positional caching for %s", (mode) => {
    const model = {
      id: ModelID.make("qwen3.8-max"),
      providerID: ProviderID.make("alibaba-token-plan"),
      api: { id: "qwen3.8-max", url: "https://example.test/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: { input: { text: true }, output: { text: true }, interleaved: false },
      options: { promptCacheMode: mode },
    } as any
    const messages = [
      { role: "system", content: "Unclassified context" },
      { role: "user", content: "Changing task" },
    ] as any[]
    const result = ProviderTransform.message(messages, model, {})
    expect(JSON.stringify(result)).not.toContain("cache_control")
    expect(JSON.stringify(result)).not.toContain("cacheControl")
  })
})

describe("GLM 5.x reasoning effort bounds", () => {
  const glm = (providerID: string, id: string, url: string, npm = "@ai-sdk/openai-compatible"): any => ({
    id: `${providerID}/${id}`,
    providerID,
    api: { id, url, npm },
    name: id,
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    limit: { context: 200_000, output: 131_072 },
    status: "active",
    options: {},
    headers: {},
    release_date: "",
  })
  const zai = glm("zai", "glm-5.3-flash", "https://api.z.ai/api/paas/v4")
  const router = glm("defai-01-ax-trust-com", "glm-5.3-flash", "https://defai-01.ax-trust.com/v1")
  const openrouter = glm("openrouter", "z-ai/glm-5.3-flash", "https://openrouter.ai/api/v1")
  const bound = ProviderTransform.boundChatReasoningEffort

  test("Auto defaults to low on every Z.AI-style route instead of the server-default max", () => {
    for (const model of [zai, router]) {
      expect(bound(model, {}, { explicit: false })).toEqual({ reasoningEffort: "low" })
      // Policy-selected deep (max) becomes high.
      expect(bound(model, { reasoningEffort: "max" }, { explicit: false })).toEqual({ reasoningEffort: "high" })
      expect(bound(model, { reasoningEffort: "high" }, { explicit: false })).toEqual({ reasoningEffort: "high" })
    }
  })

  test("keeps an explicit effort, but a truncation step-down still lowers it", () => {
    expect(bound(zai, { reasoningEffort: "max" }, { explicit: true })).toEqual({ reasoningEffort: "max" })
    expect(bound(zai, {}, { explicit: true })).toEqual({})
    expect(bound(zai, { reasoningEffort: "max" }, { explicit: true, stepDown: 1 })).toEqual({
      reasoningEffort: "high",
    })
    // Unset explicit effort means the server default max.
    expect(bound(zai, {}, { explicit: true, stepDown: 1 })).toEqual({ reasoningEffort: "high" })
    expect(bound(zai, {}, { explicit: true, stepDown: 2 })).toEqual({ reasoningEffort: "low" })
    expect(bound(zai, { reasoningEffort: "low" }, { explicit: true, stepDown: 1 })).toEqual({ reasoningEffort: "low" })
  })

  test("the first truncation step-down changes an explicit high effort", () => {
    // Regression: an absolute "high" cap re-sent the explicit-high request
    // that had just been truncated.
    expect(bound(zai, { reasoningEffort: "high" }, { explicit: true, stepDown: 1 })).toEqual({
      reasoningEffort: "low",
    })
    // Auto max is sent as high, so one step lowers it to low.
    expect(bound(zai, { reasoningEffort: "max" }, { explicit: false, stepDown: 1 })).toEqual({
      reasoningEffort: "low",
    })
  })

  test("OpenRouter GLM 5.3 gets effort variants and bounds through reasoning.effort", () => {
    expect(ProviderTransform.variants(openrouter)).toEqual({
      low: { reasoning: { effort: "low" } },
      high: { reasoning: { effort: "high" } },
      max: { reasoning: { effort: "max" } },
      deep: { reasoning: { effort: "max" } },
    })
    expect(bound(openrouter, {}, { explicit: false })).toEqual({ reasoning: { effort: "low" } })
    expect(bound(openrouter, { reasoning: { effort: "max" } }, { explicit: false })).toEqual({
      reasoning: { effort: "high" },
    })
    expect(bound(openrouter, { reasoning: { effort: "max" } }, { explicit: true, stepDown: 2 })).toEqual({
      reasoning: { effort: "low" },
    })
    // A caller-supplied OpenRouter shape without an effort level is left alone.
    expect(bound(openrouter, { reasoning: { enabled: false } }, { explicit: false })).toEqual({
      reasoning: { enabled: false },
    })
    // Other OpenRouter models keep the existing empty-variant policy.
    expect(
      ProviderTransform.variants(glm("openrouter", "qwen/qwen3-coder-plus", "https://openrouter.ai/api/v1")),
    ).toEqual({})
  })

  test("applies to later GLM 5.x releases on every route", () => {
    for (const model of [
      glm("zai", "glm-5.4", "https://api.z.ai/api/paas/v4"),
      glm("zai", "glm-5.4-flash", "https://api.z.ai/api/paas/v4"),
      glm("defai-01-ax-trust-com", "glm-5.5-flash", "https://defai-01.ax-trust.com/v1"),
    ]) {
      expect(ProviderTransform.variants(model).max, model.api.id).toEqual({ reasoningEffort: "max" })
      expect(bound(model, {}, { explicit: false }), model.api.id).toEqual({ reasoningEffort: "low" })
      expect(ProviderTransform.smallOptions(model).reasoningEffort, model.api.id).toBe("low")
    }
    const openrouter54 = glm("openrouter", "z-ai/glm-5.4", "https://openrouter.ai/api/v1")
    expect(ProviderTransform.variants(openrouter54).low).toEqual({ reasoning: { effort: "low" } })
    expect(bound(openrouter54, {}, { explicit: false })).toEqual({ reasoning: { effort: "low" } })
  })

  test("leaves GLM 5.2 and older, and reasoning-disabled GLM, untouched", () => {
    const other = glm("zai", "glm-5.2", "https://api.z.ai/api/paas/v4")
    expect(bound(other, {}, { explicit: false })).toEqual({})
    expect(bound({ ...zai, capabilities: { ...zai.capabilities, reasoning: false } }, {}, { explicit: false })).toEqual(
      {},
    )
  })

  test("each reasoning-dominated truncation lowers the effort one more level", () => {
    expect(ProviderTransform.lowerReasoningEffortStepDown(undefined)).toBe(1)
    expect(ProviderTransform.lowerReasoningEffortStepDown(1)).toBe(2)
    expect(ProviderTransform.lowerReasoningEffortStepDown(2)).toBe(2)
  })
})
