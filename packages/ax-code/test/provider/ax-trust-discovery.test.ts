import { afterEach, expect, test, vi } from "vitest"
import type { LanguageModelV3CallOptions } from "@ai-sdk/provider"
import http from "node:http"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import { ProviderID, ModelID } from "../../src/provider/schema"
import { Auth } from "../../src/auth"
import { Bus } from "../../src/bus"
import { CustomApiProvider } from "../../src/provider/custom-api-provider"
import { discoverAxTrustModels } from "../../src/provider/ax-trust-discovery"
import { exactCatalogFallbackModels, FIRST_PARTY_CATALOG_IDS } from "../../src/provider/ax-trust-catalog"
import { modelDisplayInfo } from "../../src/cli/tui/component/model-vision-label"
import { modelCapabilityEvidence } from "../../src/provider/capability-evidence"
import { ModelsDev } from "../../src/provider/models"
import { buildModelsDocument } from "../../src/cli/cmd/models"
import { modelSelectableForProvider } from "../../src/provider/model-selectability"
import { compileModelRequest } from "../../src/provider/request-compiler"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function endpoint(handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    async [Symbol.asyncDispose]() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    },
  }
}

const vision = {
  id: "fixture-vision",
  name: "Updated Flash Vision",
  limit: { context: 1_000_000, output: 384_000 },
  capabilities: { attachment: true, reasoning: true, toolcall: true, temperature: true, pdf: true },
}

function config(providerID: string, baseURL: string, management?: "ax-trust" | "custom-api") {
  return {
    enabled_providers: [providerID],
    provider: {
      [providerID]: {
        management,
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL },
        models: {
          retired: { name: "Retired", limit: { context: 8000, output: 2000 } },
          [vision.id]: { name: "Old Name", attachment: false, limit: { context: 8000, output: 2000 } },
        },
      },
    },
  }
}

test.each([
  ["managed-gateway", "ax-trust"],
  ["ax-trust-legacy", undefined],
] as const)("%s refreshes metadata in the background and notifies the TUI", async (id, management) => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  let respond!: () => void
  const requested = new Promise<void>((resolve) => {
    respond = resolve
  })
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  await using api = await endpoint(async (req, res) => {
    calls++
    expect(req.url).toBe("/v1/models")
    expect(req.headers.authorization).toBe("Bearer startup-test-token")
    respond()
    await pending
    res.setHeader("Content-Type", "application/json")
    res.end(
      JSON.stringify({
        data: [
          vision,
          { ...vision, id: "deepseek-flash", name: "DeepSeek Flash" },
          { id: "text-only", capabilities: { attachment: false } },
        ],
      }),
    )
  })
  await using tmp = await tmpdir({ config: config(id, api.url, management) })
  const before = await fs.readFile(path.join(tmp.path, "ax-code.json"), "utf8")
  await Auth.set(id, { type: "api", key: "startup-test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const updated = vi.fn()
        const unsubscribe = Bus.subscribe(Provider.Event.Updated, updated)
        try {
          const initial = await Provider.list()
          expect(initial[ProviderID.make(id)].models.retired).toBeDefined()
          await requested
          expect(updated).not.toHaveBeenCalled()
          release()
          await Provider.ready()
          const refreshed = (await Provider.list())[ProviderID.make(id)]
          expect(Object.keys(refreshed.models).sort()).toEqual([vision.id, "deepseek-flash", "text-only"].sort())
          const model = await Provider.getModel(ProviderID.make(id), ModelID.make(vision.id))
          expect(model.name).toBe(vision.name)
          expect(model.limit).toEqual(vision.limit)
          expect(model.capabilities).toMatchObject({
            reasoning: true,
            toolcall: true,
            input: { image: true, pdf: true },
          })
          expect(modelDisplayInfo(model.id, model).label).toBe("Updated Flash Vision 👀")
          expect(modelDisplayInfo("deepseek-flash", refreshed.models["deepseek-flash"]).label).toBe("DeepSeek Flash 👀")
          expect(refreshed.models["text-only"].capabilities.input.image).toBe(false)
          expect(refreshed.models["text-only"].capabilities.input.pdf).toBe(false)
          expect(modelCapabilityEvidence(refreshed.models["text-only"].capabilities).toolCalling).toEqual({
            state: "supported",
            source: "heuristic",
          })
          expect(modelCapabilityEvidence(refreshed.models["text-only"].capabilities).attachment).toEqual({
            state: "unsupported",
            source: "deployment",
          })
          expect(modelCapabilityEvidence(refreshed.models["deepseek-flash"].capabilities).toolCalling).toEqual({
            state: "supported",
            source: "deployment",
          })
          expect(modelCapabilityEvidence(model.capabilities).thinking).toEqual({
            state: "supported",
            source: "deployment",
          })
          expect(updated).toHaveBeenCalledOnce()
          expect(calls).toBe(1)
          expect(await Auth.get(id)).toEqual({ type: "api", key: "startup-test-token" })
          expect(await fs.readFile(path.join(tmp.path, "ax-code.json"), "utf8")).toBe(before)
        } finally {
          release()
          unsubscribe()
        }
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("new sparse AX Trust models reach the picker, CLI listing and tool request compiler", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  const modelID = "frontier-chat-1"
  await using api = await endpoint((_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(
      JSON.stringify({
        data: [
          { id: modelID, object: "model", owned_by: "ax-trust", name: modelID },
          { id: "no-tools", capabilities: { tool_call: false } },
          { id: "text-embedding-fixture" },
        ],
      }),
    )
  })
  const id = "ax-trust-sparse-model"
  await using tmp = await tmpdir({ config: config(id, api.url, "ax-trust") })
  await Auth.set(id, { type: "api", key: "sparse-test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const providers = await Provider.list()
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make(modelID))
        expect(modelSelectableForProvider(id, model)).toBe(true)
        expect(modelCapabilityEvidence(model.capabilities).toolCalling).toEqual({
          state: "supported",
          source: "heuristic",
        })
        expect(model.capabilities).toMatchObject({ reasoning: false, attachment: false, temperature: false })
        expect(model.limit).toEqual({ context: 128_000, output: 16_384 })
        expect(buildModelsDocument({ providers, connected: [id], provider: id })).toEqual({
          document: { models: [{ id: `${id}/${modelID}`, provider: id, model: modelID, connected: true }] },
        })
        const request: LanguageModelV3CallOptions = {
          prompt: [],
          tools: [{ type: "function", name: "read", inputSchema: { type: "object" } }],
          toolChoice: { type: "required" },
        }
        expect(compileModelRequest(model, request).params.tools).toEqual(request.tools)
        const restricted = await Provider.getModel(ProviderID.make(id), ModelID.make("no-tools"))
        expect(() => compileModelRequest(restricted, request)).toThrow("no declared tool-calling support")
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("preserves configured aliases and local options after authoritative discovery", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(
      JSON.stringify({
        data: [
          { id: "deepseek-flash", name: "DeepSeek Flash", capabilities: { attachment: true } },
          { id: "text-only", capabilities: { attachment: false } },
        ],
      }),
    )
  })
  const id = "ax-trust-alias"
  await using tmp = await tmpdir({
    config: {
      enabled_providers: [id],
      provider: {
        [id]: {
          management: "ax-trust",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: api.url },
          models: {
            "deepseek-v4-flash": {
              id: "deepseek-flash",
              name: "DeepSeek V4 Flash",
              options: { max_tokens: 128 },
              headers: { "X-Local-Alias": "keep" },
            },
            withdrawn: { id: "gone-model", name: "Gone" },
          },
        },
      },
    },
  })
  await Auth.set(id, { type: "api", key: "alias-test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const provider = (await Provider.list())[ProviderID.make(id)]
        expect(Object.keys(provider.models).sort()).toEqual(["deepseek-flash", "deepseek-v4-flash", "text-only"].sort())
        const alias = await Provider.getModel(ProviderID.make(id), ModelID.make("deepseek-v4-flash"))
        expect(alias.name).toBe("DeepSeek V4 Flash")
        expect(alias.api.id).toBe("deepseek-flash")
        expect(alias.options).toMatchObject({ max_tokens: 128 })
        expect(alias.headers).toMatchObject({ "X-Local-Alias": "keep" })
        const remote = await Provider.getModel(ProviderID.make(id), ModelID.make("deepseek-flash"))
        expect(remote.api.id).toBe("deepseek-flash")
        expect(remote.options).toMatchObject({ max_tokens: 128 })
        expect(remote.headers).toMatchObject({ "X-Local-Alias": "keep" })
        await expect(Provider.getModel(ProviderID.make(id), ModelID.make("withdrawn"))).rejects.toThrow()
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("discovery resolves configured model aliases against gateway rows only", async () => {
  await using api = await endpoint((_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ data: [{ id: "gateway-model" }, { id: "gateway-slot" }] }))
  })
  const savedModel = (target: string): ModelsDev.Model => ({
    id: target,
    name: target,
    release_date: "",
    attachment: false,
    reasoning: false,
    temperature: false,
    tool_call: true,
    limit: { context: 8_000, output: 2_000 },
  })
  const provider = Provider.fromModelsDevProvider({
    id: "test-gateway",
    name: "Test gateway",
    env: [],
    models: {
      "local-alias": savedModel("gateway-model"),
      "absent-gateway-target": savedModel("local-alias"),
      "gateway-slot": savedModel("gateway-model"),
      "alias-of-real-slot": savedModel("gateway-slot"),
    },
  })
  if (!provider) throw new Error("Missing provider fixture")

  const models = await discoverAxTrustModels(provider, {
    baseURL: api.url,
    apiKey: "test-token",
    npm: "@ai-sdk/openai-compatible",
  })
  expect(models["local-alias"]?.api.id).toBe("gateway-model")
  expect(models["absent-gateway-target"]).toBeUndefined()
  expect(models["gateway-slot"]?.api.id).toBe("gateway-model")
  expect(models["alias-of-real-slot"]?.api.id).toBe("gateway-slot")
})

test.each([
  [401, "unauthorized"],
  [200, "invalid JSON"],
  [200, JSON.stringify({ data: [] })],
  [200, JSON.stringify({ data: [{ id: "bad\u0000id" }] })],
] as const)("preserves saved models when discovery returns %s / %s", async (status, body) => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.statusCode = status
    res.end(body)
  })
  const id = "ax-trust-failure"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        expect((await Provider.list())[ProviderID.make(id)].models.retired).toBeDefined()
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test.each(["disabled", "unconnected", "custom-api"])("does not discover a %s provider", async (mode) => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  const discover = vi.spyOn(CustomApiProvider, "discoverModels")
  const id = mode === "custom-api" ? "ordinary-gateway" : "ax-trust-skipped"
  const settings = config(id, "http://127.0.0.1:1/v1", mode === "custom-api" ? "custom-api" : "ax-trust")
  await using tmp = await tmpdir({
    config: { ...settings, ...(mode === "disabled" ? { disabled_providers: [id] } : {}) },
  })
  if (mode !== "unconnected") await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
      },
    })
    expect(discover).not.toHaveBeenCalled()
  } finally {
    await Auth.remove(id)
  }
})

test("authoritative discovery does not truncate the model list at the editor limit", () => {
  const data = Array.from({ length: 150 }, (_, i) => ({ id: `model-${i}` }))
  expect(CustomApiProvider.parseDiscoveredModels({ data }, true)).toHaveLength(150)
  expect(CustomApiProvider.parseDiscoveredModels({ data })).toHaveLength(128)
  expect(() => CustomApiProvider.parseDiscoveredModels({ data: Array(4097).fill({ id: "model" }) }, true)).toThrow(
    "4096",
  )
})

test("refresh applies filters and loads an AX Trust provider with no saved models", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(JSON.stringify({ data: [vision, { id: "blocked" }] }))
  })
  const id = "ax-trust-empty"
  const settings = config(id, api.url)
  await using tmp = await tmpdir({
    config: {
      ...settings,
      provider: { [id]: { ...settings.provider[id], models: {}, whitelist: [vision.id] } },
    },
  })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make(vision.id))
        expect(model.capabilities.input.image).toBe(true)
        expect(Object.keys((await Provider.list())[ProviderID.make(id)].models)).toEqual([vision.id])
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("timeout retains saved metadata", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  vi.spyOn(CustomApiProvider, "discoverModels").mockRejectedValue(new DOMException("Timed out", "TimeoutError"))
  const id = "ax-trust-timeout"
  await using tmp = await tmpdir({ config: config(id, "http://127.0.0.1:1/v1") })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        expect((await Provider.getModel(ProviderID.make(id), ModelID.make(vision.id))).name).toBe("Old Name")
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test.each([undefined, false] as const)(
  "fills exact DeepSeek metadata and preserves advertised attachment=%s",
  async (attachment) => {
    vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
    await using api = await endpoint((_req, res) => {
      res.end(
        JSON.stringify({
          data: [
            {
              id: "deepseek-flash",
              ...(attachment === undefined
                ? {}
                : {
                    name: "Restricted Flash",
                    capabilities: { attachment, reasoning: false, toolcall: false },
                    limit: { context: 32000, output: 2000 },
                  }),
            },
            { id: "my-deepseek-flash" },
          ],
        }),
      )
    })
    const id = "ax-trust-deepseek-fallback"
    await using tmp = await tmpdir({ config: config(id, api.url) })
    await Auth.set(id, { type: "api", key: "test-token" })
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          await Provider.ready()
          const model = await Provider.getModel(ProviderID.make(id), ModelID.make("deepseek-flash"))
          if (attachment === undefined) {
            const catalogModel = (await ModelsDev.get()).deepseek.models["deepseek-flash"]
            expect(model.name).toBe(catalogModel.name)
            expect(model.limit).toEqual({ context: catalogModel.limit.context, output: catalogModel.limit.output })
            expect(model.capabilities).toMatchObject({
              reasoning: true,
              toolcall: true,
              interleaved: { field: "reasoning_content" },
            })
            expect(modelCapabilityEvidence(model.capabilities).toolCalling).toEqual({
              state: "supported",
              source: "catalog",
            })
            expect(modelDisplayInfo(model.id, model).label).toBe(`${catalogModel.name} 👀`)
          } else {
            expect(model.name).toBe("Restricted Flash")
            expect(model.limit).toEqual({ context: 32000, output: 2000 })
            expect(model.capabilities).toMatchObject({ reasoning: false, toolcall: false, attachment: false })
            expect(modelCapabilityEvidence(model.capabilities).toolCalling).toEqual({
              state: "unsupported",
              source: "deployment",
            })
            expect(modelDisplayInfo(model.id, model).vision).toBe(false)
          }
          const unknown = await Provider.getModel(ProviderID.make(id), ModelID.make("my-deepseek-flash"))
          expect(unknown.capabilities.input.image).toBe(false)
        },
      })
    } finally {
      await Auth.remove(id)
    }
  },
)

test("exact catalog fallbacks keep first-party IDs and ignore prefixes", () => {
  const fallbacks = exactCatalogFallbackModels({
    deepseek: {
      models: {
        "deepseek-flash": {
          id: "deepseek-flash",
          name: "DeepSeek V4.1 Flash",
          family: "deepseek-flash",
          reasoning: true,
          interleaved: { field: "reasoning_content" },
        } as any,
      },
    },
    zhipuai: {
      models: {
        "glm-5.3": {
          id: "glm-5.3",
          name: "GLM-5.3",
          family: "glm",
          reasoning: true,
          interleaved: { field: "reasoning_content" },
        } as any,
      },
    },
    xiaomi: {
      models: {
        "mimo-v2.6-pro": {
          id: "mimo-v2.6-pro",
          name: "MiMo-V2.6-Pro",
          family: "mimo",
          reasoning: true,
          interleaved: { field: "reasoning_content" },
          limit: { context: 1_048_576, output: 131_072 },
        } as any,
      },
    },
    "alibaba-token-plan": {
      models: {
        "qwen3.8-flash": {
          id: "qwen3.8-flash",
          name: "Qwen3.8 Flash",
          family: "qwen",
          reasoning: true,
        } as any,
      },
    },
    openrouter: {
      models: {
        "glm-5.3": {
          id: "glm-5.3",
          name: "Reseller GLM",
          family: "other",
          reasoning: false,
        } as any,
      },
    },
  })
  expect(fallbacks["glm-5.3"]).toMatchObject({ name: "GLM-5.3", family: "glm", reasoning: true })
  expect(fallbacks["deepseek-flash"]).toMatchObject({ family: "deepseek-flash" })
  expect(fallbacks["my-glm-5.3"]).toBeUndefined()
  // A gateway that serves the vendor's own row under the vendor's namespace is
  // the same SKU, so the namespaced spelling resolves to the same row.
  expect(fallbacks["xiaomi/mimo-v2.6-pro"]).toBe(fallbacks["mimo-v2.6-pro"])
  expect(fallbacks["xiaomi/mimo-v2.6-pro"]).toMatchObject({ family: "mimo", reasoning: true })
  // The row's own brand prefix is also the vendor's namespace: AX Trust serves
  // Alibaba's `qwen3.8-flash` as `qwen/qwen3.8-flash`, never under the
  // `alibaba-token-plan` catalog id (which is registered too, but unused).
  expect(fallbacks["qwen/qwen3.8-flash"]).toBe(fallbacks["qwen3.8-flash"])
  expect(fallbacks["alibaba-token-plan/qwen3.8-flash"]).toBe(fallbacks["qwen3.8-flash"])
  // A family that restates the model id is not a namespace.
  expect(fallbacks["deepseek-flash/deepseek-flash"]).toBeUndefined()
  // Another vendor's namespace must not inherit the row.
  expect(fallbacks["openrouter/mimo-v2.6-pro"]).toBeUndefined()
  expect(fallbacks["openrouter/qwen3.8-flash"]).toBeUndefined()
  expect(fallbacks["nano-gpt/mimo-v2.6-pro"]).toBeUndefined()
})

test("supplemental first-party rows fill documented ids without overriding the snapshot", () => {
  const snapshotRow = {
    id: "qwen4-max-preview",
    name: "Qwen4 Max Preview (snapshot)",
    family: "qwen",
    reasoning: false,
  } as any
  const published = exactCatalogFallbackModels({
    "alibaba-token-plan": { models: { "qwen4-max-preview": snapshotRow } },
  })
  // A real snapshot row wins over the supplemental table, under every key.
  expect(published["qwen4-max-preview"]).toBe(snapshotRow)
  expect(published["qwen/qwen4-max-preview"]).toBe(snapshotRow)

  const unpublished = exactCatalogFallbackModels({})
  expect(unpublished["qwen4-max-preview"]).toMatchObject({
    name: "Qwen4 Max Preview",
    family: "qwen",
    reasoning: true,
  })
  expect(unpublished["qwen/qwen4-max-preview"]).toBe(unpublished["qwen4-max-preview"])
})

test("the supplemental Qwen 4 row fills a sparse card's capabilities and limits", () => {
  const fallback = exactCatalogFallbackModels({})["qwen4-max-preview"]
  expect(fallback).toBeDefined()
  const model = CustomApiProvider.discoveredModel("qwen4-max-preview", undefined, { id: "qwen4-max-preview" }, fallback)
  expect(model).toMatchObject({
    reasoning: true,
    attachment: true,
    temperature: true,
    toolCall: true,
    contextWindow: 1_000_000,
    outputLimit: 393_216,
  })
})

test("fills a namespaced Xiaomi card from the vendor catalog", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(
      JSON.stringify({
        data: [
          // The AX Trust card as served today: the gateway's own registry has
          // no MiMo v2.6 row, so the card states nothing beyond its id.
          { id: "xiaomi/mimo-v2.6-pro" },
        ],
      }),
    )
  })
  const id = "ax-trust-xiaomi-fallback"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make("xiaomi/mimo-v2.6-pro"))
        const catalogModel = (await ModelsDev.get()).xiaomi.models["mimo-v2.6-pro"]
        expect(model.family).toBe(catalogModel.family)
        expect(model.limit).toEqual({ context: 1_048_576, output: 131_072 })
        expect(model.capabilities).toMatchObject({
          reasoning: true,
          toolcall: true,
          interleaved: { field: "reasoning_content" },
        })
        // Reasoning is what publishes the effort ladder; without it the
        // reasoning policy cannot express a depth for this model.
        expect(model.variants).toMatchObject({
          low: { reasoningEffort: "low" },
          medium: { reasoningEffort: "medium" },
          high: { reasoningEffort: "high" },
        })
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("fills a namespaced Qwen card from the vendor catalog", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(
      JSON.stringify({
        data: [
          // AX Trust serves Alibaba's own row under the qwen brand namespace;
          // the catalog id (`alibaba-token-plan`) is never the served prefix.
          { id: "qwen/qwen3.8-flash" },
        ],
      }),
    )
  })
  const id = "ax-trust-qwen-fallback"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make("qwen/qwen3.8-flash"))
        expect(model.family).toBe("qwen")
        expect(model.release_date).toBe("2026-08-26")
        expect(model.limit).toEqual({ context: 1_000_000, output: 131_072 })
        expect(model.capabilities).toMatchObject({ reasoning: true, toolcall: true, input: { image: true } })
        // The vendor catalog row declares DashScope's reasoning_content replay.
        expect(model.capabilities.interleaved).toEqual({ field: "reasoning_content" })
        expect(model.variants).toMatchObject({
          low: { reasoningEffort: "low" },
          medium: { reasoningEffort: "medium" },
          high: { reasoningEffort: "xhigh" },
          xhigh: { reasoningEffort: "xhigh" },
        })
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("fills a sparse Qwen 4 Max Preview card from the supplemental first-party row", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(JSON.stringify({ data: [{ id: "qwen4-max-preview" }] }))
  })
  const id = "ax-trust-qwen4-fallback"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make("qwen4-max-preview"))
        expect(model.family).toBe("qwen")
        expect(model.limit).toEqual({ context: 1_000_000, output: 393_216 })
        expect(model.capabilities).toMatchObject({ reasoning: true, toolcall: true, input: { image: true } })
        expect(model.variants).toMatchObject({
          low: { reasoningEffort: "low" },
          medium: { reasoningEffort: "medium" },
          high: { reasoningEffort: "xhigh" },
          xhigh: { reasoningEffort: "xhigh" },
        })
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("keeps the gateway's own declarations over the supplemental Qwen 4 row", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(
      JSON.stringify({
        data: [
          {
            id: "qwen4-max-preview",
            name: "Restricted Qwen 4",
            capabilities: { reasoning: false, toolcall: false, attachment: false },
            limit: { context: 32000, output: 2000 },
          },
        ],
      }),
    )
  })
  const id = "ax-trust-qwen4-declared"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make("qwen4-max-preview"))
        expect(model.name).toBe("Restricted Qwen 4")
        expect(model.limit).toEqual({ context: 32000, output: 2000 })
        expect(model.capabilities).toMatchObject({ reasoning: false, toolcall: false })
        expect(model.variants).toEqual({})
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("keeps the gateway's own declarations over the namespaced Xiaomi catalog row", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(
      JSON.stringify({
        data: [
          {
            id: "xiaomi/mimo-v2.6-pro",
            name: "Restricted MiMo",
            capabilities: { reasoning: false, toolcall: false, attachment: false },
            limit: { context: 32000, output: 2000 },
          },
        ],
      }),
    )
  })
  const id = "ax-trust-xiaomi-declared"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const model = await Provider.getModel(ProviderID.make(id), ModelID.make("xiaomi/mimo-v2.6-pro"))
        expect(model.name).toBe("Restricted MiMo")
        expect(model.limit).toEqual({ context: 32000, output: 2000 })
        expect(model.capabilities).toMatchObject({ reasoning: false, toolcall: false })
        expect(model.variants).toEqual({})
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

// A fallback catalog id that names no provider silently disables the fallback
// for every model it was meant to cover, which is how `qwen/qwen3.8-27b`
// advertised no image input. Pin each entry against the bundled snapshot.
test("every fallback catalog id names a provider carried by the bundled snapshot", async () => {
  const { ModelsDev } = await import("../../src/provider/models")
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const catalog = await ModelsDev.get()
      for (const providerID of FIRST_PARTY_CATALOG_IDS) {
        const rows = Object.keys(catalog[providerID]?.models ?? {})
        expect(rows.length, `${providerID} carries no models in the bundled snapshot`).toBeGreaterThan(0)
      }
    },
  })
})

test.each([undefined, false] as const)(
  "fills exact GLM metadata and preserves advertised attachment=%s",
  async (attachment) => {
    vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
    await using api = await endpoint((_req, res) => {
      res.end(
        JSON.stringify({
          data: [
            {
              id: "glm-5.3",
              ...(attachment === undefined
                ? {}
                : {
                    name: "Restricted GLM",
                    capabilities: { attachment, reasoning: false, toolcall: false },
                    limit: { context: 32000, output: 2000 },
                  }),
            },
            { id: "my-glm-5.3" },
          ],
        }),
      )
    })
    const id = "ax-trust-glm-fallback"
    await using tmp = await tmpdir({ config: config(id, api.url) })
    await Auth.set(id, { type: "api", key: "test-token" })
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          await Provider.ready()
          const model = await Provider.getModel(ProviderID.make(id), ModelID.make("glm-5.3"))
          if (attachment === undefined) {
            expect(model.name).toBe("GLM-5.3")
            expect(model.family).toBe("glm")
            expect(model.limit).toEqual({ context: 1_000_000, output: 131_072 })
            expect(model.capabilities).toMatchObject({
              reasoning: true,
              toolcall: true,
              interleaved: { field: "reasoning_content" },
            })
          } else {
            expect(model.name).toBe("Restricted GLM")
            expect(model.limit).toEqual({ context: 32000, output: 2000 })
            expect(model.capabilities).toMatchObject({ reasoning: false, toolcall: false, attachment: false })
          }
          const unknown = await Provider.getModel(ProviderID.make(id), ModelID.make("my-glm-5.3"))
          expect(unknown.family).toBe("")
          expect(unknown.capabilities.interleaved).toBe(false)
        },
      })
    } finally {
      await Auth.remove(id)
    }
  },
)

test("marks a gateway model whose card declares server-side web search", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(
      JSON.stringify({
        data: [
          {
            id: "glm-5.3",
            name: "GLM 5.3",
            limit: { context: 1_000_000, output: 131_072 },
            // The OpenAI-compatible discovery shape.
            capabilities: {
              reasoning: true,
              toolcall: true,
              temperature: true,
              attachment: false,
              web_search: true,
            },
          },
          // AX Trust emits the same statement under the top-level abilities
          // object; either placement must reach the TUI marker.
          { id: "deepseek-flash", name: "DeepSeek Flash", abilities: { web_search: true } },
          // A card that declares nothing must not be marked.
          { id: "grok-4.7", name: "grok-4.7" },
        ],
      }),
    )
  })
  const id = "ax-trust-websearch-flags"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const declared = await Provider.getModel(ProviderID.make(id), ModelID.make("glm-5.3"))
        expect(declared.capabilities.websearch).toBe(true)
        expect(modelDisplayInfo(declared.id, declared).label).toBe("GLM 5.3 🌐")
        expect(modelDisplayInfo(declared.id, declared).webSearch).toBe(true)
        const viaAbilities = await Provider.getModel(ProviderID.make(id), ModelID.make("deepseek-flash"))
        expect(viaAbilities.capabilities.websearch).toBe(true)
        // Exact label depends on catalog-inherited image support; only the
        // search marker is under test here.
        expect(modelDisplayInfo(viaAbilities.id, viaAbilities).label).toContain("🌐")
        const undeclared = await Provider.getModel(ProviderID.make(id), ModelID.make("grok-4.7"))
        expect(undeclared.capabilities.websearch).toBeUndefined()
        expect(modelDisplayInfo(undeclared.id, undeclared).webSearch).toBe(false)
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("carries a config-declared web search flag into the provider model", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  const id = "config-websearch-gateway"
  await using tmp = await tmpdir({
    config: {
      enabled_providers: [id],
      provider: {
        [id]: {
          management: "custom-api",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:18082/v1" },
          models: {
            "glm-5.3": { name: "GLM 5.3", limit: { context: 1_000_000, output: 131_072 }, websearch: true },
            plain: { name: "Plain", limit: { context: 128_000, output: 16_384 } },
          },
        },
      },
    },
  })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const declared = await Provider.getModel(ProviderID.make(id), ModelID.make("glm-5.3"))
        expect(declared.capabilities.websearch).toBe(true)
        expect(modelDisplayInfo(declared.id, declared).label).toContain("🌐")
        // A stored row that never declared search keeps the distinction between
        // "not declared" and "declared false".
        const plain = await Provider.getModel(ProviderID.make(id), ModelID.make("plain"))
        expect(plain.capabilities.websearch).toBeUndefined()
        expect(modelDisplayInfo(plain.id, plain).webSearch).toBe(false)
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("reads the gateway's vision and modality flags instead of its attachment flag", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.end(
      JSON.stringify({
        data: [
          // The real AX Trust card for a text-only deployment: the generic
          // attachment flag is true while vision and the modality list are not.
          {
            id: "glm-5.3-flash",
            name: "GLM-5.3-Flash",
            limit: { context: 1_000_000, output: 131_072 },
            capabilities: { attachment: true, vision: false, reasoning: true, toolcall: true, temperature: true },
            modalities: { input: ["text"], output: ["text"] },
          },
          // The real card for a multimodal deployment.
          {
            id: "gemini-3.8-flash",
            name: "Gemini 3.8 Flash",
            limit: { context: 1_048_576, output: 65_536 },
            capabilities: { attachment: true, vision: true, reasoning: true, toolcall: true, temperature: true },
            modalities: { input: ["text", "image", "audio", "video"], output: ["text", "audio"] },
          },
          // A sparse card states nothing, so nothing is claimed for it.
          { id: "grok-4.7", name: "grok-4.7" },
        ],
      }),
    )
  })
  const id = "ax-trust-vision-flags"
  await using tmp = await tmpdir({ config: config(id, api.url) })
  await Auth.set(id, { type: "api", key: "test-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        const textOnly = await Provider.getModel(ProviderID.make(id), ModelID.make("glm-5.3-flash"))
        expect(textOnly.capabilities.input.image).toBe(false)
        expect(modelDisplayInfo(textOnly.id, textOnly).vision).toBe(false)
        const multimodal = await Provider.getModel(ProviderID.make(id), ModelID.make("gemini-3.8-flash"))
        expect(multimodal.capabilities.input.image).toBe(true)
        expect(modelDisplayInfo(multimodal.id, multimodal).label).toBe("Gemini 3.8 Flash 👀")
        const sparse = await Provider.getModel(ProviderID.make(id), ModelID.make("grok-4.7"))
        expect(sparse.capabilities.input.image).toBe(false)
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("an authoritative refresh drops exclusions recorded against saved fallback rows", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ data: [vision] }))
  })
  const id = "managed-stale-exclusion"
  const base = config(id, api.url, "ax-trust")
  // The whitelist excludes the saved `retired` row before discovery runs.
  const settings = {
    ...base,
    provider: { [id]: { ...base.provider[id], whitelist: [vision.id] } },
  }
  await using tmp = await tmpdir({ config: settings })
  await Auth.set(id, { type: "api", key: "stale-exclusion-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        expect((await Provider.catalogHealth()).completed.has(id)).toBe(true)
        expect(Object.keys((await Provider.list())[ProviderID.make(id)].models)).toEqual([vision.id])
        // The live catalog no longer lists `retired`, so the whitelist reason
        // recorded against the saved row must not survive the replacement.
        const snapshot = await Provider.snapshot()
        expect(snapshot.exclusions.filter((entry) => entry.providerID === id)).toEqual([])
      },
    })
  } finally {
    await Auth.remove(id)
  }
})

test("an authoritative refresh keeps the whitelist exclusion of an alias the live catalog still serves", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using api = await endpoint((_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ data: [vision] }))
  })
  const id = "managed-alias-exclusion"
  const base = config(id, api.url, "ax-trust")
  const alias = "vision-alias"
  // The whitelist names only the upstream id, so before discovery it excludes
  // both the saved `retired` row and the alias, which the gateway serves
  // under `vision.id` rather than under its own key.
  const settings = {
    ...base,
    provider: {
      [id]: {
        ...base.provider[id],
        whitelist: [vision.id],
        models: { ...base.provider[id].models, [alias]: { id: vision.id, name: "Alias" } },
      },
    },
  }
  await using tmp = await tmpdir({ config: settings })
  await Auth.set(id, { type: "api", key: "alias-exclusion-token" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Provider.ready()
        expect((await Provider.catalogHealth()).completed.has(id)).toBe(true)
        expect(Object.keys((await Provider.list())[ProviderID.make(id)].models)).toEqual([vision.id])
        // The gateway dropped `retired`, so that exclusion goes with its row.
        // It still serves the alias's target, so the alias stays excluded by
        // the whitelist instead of reading as a model the catalog never had.
        const snapshot = await Provider.snapshot()
        expect(snapshot.exclusions.filter((entry) => entry.providerID === id)).toEqual([
          { providerID: id, modelID: alias, reason: "outside-configured-whitelist" },
        ])
      },
    })
  } finally {
    await Auth.remove(id)
  }
})
