import { afterEach, test, expect, vi } from "vitest"
import path from "path"
import fs from "fs/promises"
import { pathToFileURL } from "url"
import { createServer } from "node:http"
import { once } from "node:events"
import type { Socket } from "node:net"

import { tmpdir } from "../fixture/fixture"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import { ModelsDev } from "../../src/provider/models"
import type { Config } from "../../src/config/config"
import { ProviderID, ModelID } from "../../src/provider/schema"
import { Env } from "../../src/env"
import { Auth } from "../../src/auth"
import bundledSnapshot from "../../src/provider/models-snapshot.json"
import { latestAnthropicFamilyModels } from "../../src/provider/anthropic-families"
import { CUSTOM_LOADERS, type CustomLoader } from "../../src/provider/loaders"
import { Global } from "../../src/global"
import { Filesystem } from "../../src/util/filesystem"
import { MessageV2 } from "../../src/session/message-v2"

afterEach(() => vi.unstubAllEnvs())

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function errorCauseMessages(error: unknown) {
  const messages: string[] = []
  let current = error
  while (current instanceof Error) {
    messages.push(current.message)
    current = current.cause
  }
  return messages
}

test("provider loaded from env variable", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      // Provider should retain its connection source even if custom loaders
      // merge additional options.
      expect(providers[ProviderID.make("groq")].source).toBe("env")
    },
  })
})

test("GroqCloud provider exposes allowed Qwen and GPT-OSS models with bundled limits", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-groq")
    },
    fn: async () => {
      const providers = await Provider.list()
      const groq = providers[ProviderID.make("groq")]

      expect(groq?.name).toBe("GroqCloud")
      expect(groq?.models[ModelID.make("qwen/qwen3.8-27b")]?.api.url).toBe("https://api.groq.com/openai/v1")
      // The generator preserves upstream limits and supplies fallbacks only
      // for missing models. Provider loading must retain the bundled values.
      for (const id of ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"] as const) {
        expect(groq?.models[ModelID.make(id)]?.limit).toEqual(bundledSnapshot.groq.models[id].limit)
      }
      expect(groq?.models[ModelID.make("qwen/qwen3.6-27b")]).toBeUndefined()
      expect(groq?.models[ModelID.make("openai/gpt-oss-safeguard-20b")]).toBeUndefined()
      // Non-chat and non-allowlisted SKUs never reach the provider catalog.
      expect(groq?.models[ModelID.make("whisper-large-v3")]).toBeUndefined()
      expect(groq?.models[ModelID.make("groq/compound")]).toBeUndefined()
      expect(groq?.models[ModelID.make("llama-3.3-70b-versatile")]).toBeUndefined()
    },
  })
})

test("Zhipu general API exposes current GLM flagships and hides legacy SKUs", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ZHIPU_API_KEY", "test-zhipu")
    },
    fn: async () => {
      const providers = await Provider.list()
      const zhipuai = providers[ProviderID.make("zhipuai")]

      expect(zhipuai?.name).toBeDefined()
      expect(zhipuai?.models[ModelID.make("glm-5.3")]?.api.url).toBe("https://open.bigmodel.cn/api/paas/v4")
      expect(zhipuai?.models[ModelID.make("glm-5.3")]?.limit).toEqual({ context: 1_000_000, output: 131_072 })
      expect(zhipuai?.models[ModelID.make("glm-5.2")]).toBeUndefined()
      // glm-5.1 is hidden by the global GLM filters; other 4.x SKUs drop.
      expect(zhipuai?.models[ModelID.make("glm-5.1")]).toBeUndefined()
      expect(zhipuai?.models[ModelID.make("glm-4.7")]).toBeUndefined()
      expect(zhipuai?.models[ModelID.make("glm-4.7-flash")]).toBeUndefined()
      // [1m] variants stay scoped to the coding endpoints.
      expect(zhipuai?.models[ModelID.make("glm-5.2[1m]")]).toBeUndefined()
    },
  })
})

test("Z.AI general API exposes GLM-5.3 and hides older GLM SKUs", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ZHIPU_API_KEY", "test-zhipu")
    },
    fn: async () => {
      const providers = await Provider.list()
      const zai = providers[ProviderID.make("zai")]

      expect(zai?.name).toBe("Z.AI")
      expect(zai?.models[ModelID.make("glm-5.3")]?.api.url).toBe("https://api.z.ai/api/paas/v4")
      expect(zai?.models[ModelID.make("glm-4.7-flash")]).toBeUndefined()
      expect(zai?.models[ModelID.make("glm-4.7")]).toBeUndefined()
      expect(zai?.models[ModelID.make("glm-5.2")]).toBeUndefined()
      expect(zai?.models[ModelID.make("glm-4.5-flash")]).toBeUndefined()
    },
  })
})

test("Anthropic provider lists the latest model in each Claude family", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ANTHROPIC_API_KEY", "test-anthropic")
    },
    fn: async () => {
      const providers = await Provider.list()
      const anthropic = providers[ProviderID.make("anthropic")]
      const catalog = (
        bundledSnapshot as {
          anthropic?: {
            models?: Record<string, { id: string; name?: string; family?: string; release_date?: string }>
          }
        }
      ).anthropic?.models
      expect(catalog).toBeDefined()
      const expected = latestAnthropicFamilyModels(catalog!)
        .map((model) => model.id)
        .sort()
      expect(expected.length).toBeGreaterThan(0)
      expect(Object.keys(anthropic.models).sort()).toEqual(expected)
      for (const id of Object.keys(catalog!)) {
        if (!expected.includes(id)) expect(anthropic.models[ModelID.make(id)]).toBeUndefined()
      }
    },
  })
})

test("MiniMax Token Plan providers use the Anthropic endpoint and expose M3", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("MINIMAX_TOKEN_PLAN_API_KEY", "sk-cp-test-intl")
      Env.set("MINIMAX_TOKEN_PLAN_CN_API_KEY", "sk-cp-test-cn")
    },
    fn: async () => {
      const providers = await Provider.list()
      const intl = providers[ProviderID.make("minimax-coding-plan")]
      const cn = providers[ProviderID.make("minimax-cn-coding-plan")]

      expect(intl?.name).toBe("MiniMax Token Plan")
      expect(intl?.key).toBe("sk-cp-test-intl")
      expect(intl?.models[ModelID.make("MiniMax-M3")]?.api.url).toBe("https://api.minimax.io/anthropic/v1")
      expect(intl?.models[ModelID.make("MiniMax-M3")]?.api.npm).toBe("@ai-sdk/anthropic")
      expect(intl?.models[ModelID.make("MiniMax-M3.1-Flash")]).toBeDefined()
      expect(intl?.models[ModelID.make("MiniMax-M2.7")]).toBeUndefined()
      expect(intl?.models[ModelID.make("MiniMax-M3.1-Flash-Preview")]).toBeUndefined()
      expect(intl?.models[ModelID.make("MiniMax-M2.7-highspeed")]).toBeUndefined()
      expect(intl?.models[ModelID.make("MiniMax-M2")]).toBeUndefined()
      expect(intl?.models[ModelID.make("MiniMax-M2.1")]).toBeUndefined()
      expect(intl?.models[ModelID.make("MiniMax-M2.5")]).toBeUndefined()
      expect(intl?.models[ModelID.make("MiniMax-M2.5-highspeed")]).toBeUndefined()

      expect(cn?.name).toBe("MiniMax Token Plan (China)")
      expect(cn?.key).toBe("sk-cp-test-cn")
      expect(cn?.models[ModelID.make("MiniMax-M3")]?.api.url).toBe("https://api.minimaxi.com/anthropic/v1")
      expect(cn?.models[ModelID.make("MiniMax-M3.1-Flash")]).toBeDefined()
      expect(cn?.models[ModelID.make("MiniMax-M2.7")]).toBeUndefined()
      expect(cn?.models[ModelID.make("MiniMax-M3.1-Flash-Preview")]).toBeUndefined()
      expect(cn?.models[ModelID.make("MiniMax-M2.5")]).toBeUndefined()
    },
  })
})

test("OpenRouter provider preserves OpenAI-compatible options and curated tool models", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENROUTER_API_KEY", "test-openrouter")
    },
    fn: async () => {
      const providers = await Provider.list()
      const openrouter = providers[ProviderID.make("openrouter")]

      expect(openrouter?.name).toBe("OpenRouter")
      expect(openrouter?.key).toBe("test-openrouter")
      expect(openrouter?.options?.headers).toEqual({
        "HTTP-Referer": "https://github.com/defai-digital/ax-code",
        "X-Title": "AX Code",
      })
      expect(openrouter?.models[ModelID.make("qwen/qwen3.7-plus")]?.api.url).toBe("https://openrouter.ai/api/v1")
      expect(openrouter?.models[ModelID.make("qwen/qwen3.7-plus")]?.capabilities.toolcall).toBe(true)
      expect(openrouter?.models[ModelID.make("openai/gpt-5.2")]).toBeUndefined()
      expect(openrouter?.models[ModelID.make("z-ai/glm-5.2")]).toBeUndefined()
    },
  })
})

test("Provider.invalidate drops cached state and bumps the cache generation", async () => {
  const src = await fs.readFile(path.join(import.meta.dirname, "../../src/provider/provider-impl.ts"), "utf-8")
  const start = src.indexOf("export async function invalidate()")
  const end = src.indexOf("async function getSDK", start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const body = src.slice(start, end)

  // invalidate() must NOT await state() (that would re-run the full provider
  // init pipeline just to discard it). It bumps the per-directory generation
  // (invalidating the language-model cache via getLanguage's generation check)
  // and drops the cached state entry (so the next state() re-inits fresh
  // SDK/pending maps).
  expect(body).toContain("bumpModelCacheGeneration(Instance.directory)")
  expect(body).toContain("await state.invalidate()")
  expect(body).not.toContain("const currentState = await state()")
})

test("Auth.set invalidates provider cache after key replacement", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      try {
        await Auth.set("groq", { type: "api", key: "wrong-key" })
        expect((await Provider.list())[ProviderID.make("groq")]?.key).toBe("wrong-key")

        await Auth.set("groq", { type: "api", key: "correct-key" })
        expect((await Provider.list())[ProviderID.make("groq")]?.key).toBe("correct-key")
      } finally {
        await Auth.remove("groq")
      }
    },
  })
})

test("Auth.set in one project makes the key visible in another without reconnect", async () => {
  // Auth credentials are global; provider state is cached per Instance directory.
  // Connecting a key while project A is active must not leave project B stuck on
  // a pre-auth empty provider list until the user reconnects there.
  await using projectA = await tmpdir()
  await using projectB = await tmpdir()

  try {
    // Warm both project instances without credentials.
    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        await Provider.list()
      },
    })
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        expect((await Provider.list())[ProviderID.make("groq")]).toBeUndefined()
      },
    })

    // Connect from project A only.
    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        await Auth.set("groq", { type: "api", key: "shared-key" })
        expect((await Provider.list())[ProviderID.make("groq")]?.key).toBe("shared-key")
      },
    })

    // Project B must see the same global credential without a second Auth.set.
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        expect((await Provider.list())[ProviderID.make("groq")]?.key).toBe("shared-key")
      },
    })
  } finally {
    await Auth.remove("groq")
  }
})

test("Auth.set during Instance boot init does not deadlock invalidateAll", async () => {
  // Regression: invalidateAll used to Instance.provide() every listed directory,
  // including the one still booting, which awaited its own boot promise forever.
  await using tmp = await tmpdir()
  try {
    await Instance.provide({
      directory: tmp.path,
      init: async () => {
        await Auth.set("groq", { type: "api", key: "boot-init-key" })
      },
      fn: async () => {
        expect((await Provider.list())[ProviderID.make("groq")]?.key).toBe("boot-init-key")
      },
    })
  } finally {
    await Auth.remove("groq")
  }
})

test("concurrent getLanguage calls share one model loader invocation", async () => {
  const providerID = ProviderID.make("single-flight-provider")
  const originalLoader = CUSTOM_LOADERS[providerID]
  const started = deferred()
  const release = deferred()
  const language = { id: "shared-language" } as any
  let calls = 0

  CUSTOM_LOADERS[providerID] = (async () => ({
    autoload: false,
    async getModel() {
      calls++
      started.resolve()
      await release.promise
      return language
    },
  })) satisfies CustomLoader

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          [providerID]: {
            name: "Single Flight Provider",
            npm: "cli",
            env: [],
            models: {
              "shared-model": {
                name: "Shared Model",
                limit: { context: 8192, output: 1024 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(providerID, ModelID.make("shared-model"))
        const pending = Array.from({ length: 20 }, () => Provider.getLanguage(model))

        await started.promise
        expect(calls).toBe(1)
        release.resolve()

        const languages = await Promise.all(pending)
        expect(languages).toEqual(Array.from({ length: 20 }, () => language))
        expect(calls).toBe(1)
      },
    })
  } finally {
    if (originalLoader) CUSTOM_LOADERS[providerID] = originalLoader
    else delete CUSTOM_LOADERS[providerID]
  }
})

test("getLanguage passes caller cancellation to custom model loaders", async () => {
  const providerID = ProviderID.make("signal-provider")
  const originalLoader = CUSTOM_LOADERS[providerID]
  let receivedSignal: AbortSignal | undefined

  CUSTOM_LOADERS[providerID] = (async () => ({
    autoload: false,
    async getModel(_sdk, _modelID, _options, context) {
      receivedSignal = context?.signal
      return await new Promise((_resolve, reject) => {
        context?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        })
      })
    },
  })) satisfies CustomLoader

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          [providerID]: {
            name: "Signal Provider",
            npm: "cli",
            env: [],
            models: {
              "signal-model": {
                name: "Signal Model",
                limit: { context: 8192, output: 1024 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(providerID, ModelID.make("signal-model"))
        const controller = new AbortController()
        const pending = Provider.getLanguage(model, { signal: controller.signal })
        await vi.waitFor(() => expect(receivedSignal).toBe(controller.signal))
        controller.abort()
        await expect(pending).rejects.toMatchObject({ name: "AbortError" })
      },
    })
  } finally {
    if (originalLoader) CUSTOM_LOADERS[providerID] = originalLoader
    else delete CUSTOM_LOADERS[providerID]
  }
})

test("getLanguage retries model load when provider cache invalidates before the loader resolves", async () => {
  const providerID = ProviderID.make("race-provider")
  const originalLoader = CUSTOM_LOADERS[providerID]
  const firstStarted = deferred()
  const releaseFirst = deferred()
  const staleLanguage = { id: "stale-language" } as any
  const freshLanguage = { id: "fresh-language" } as any
  let calls = 0

  CUSTOM_LOADERS[providerID] = (async () => ({
    autoload: false,
    async getModel() {
      calls++
      if (calls === 1) {
        firstStarted.resolve()
        await releaseFirst.promise
        return staleLanguage
      }
      return freshLanguage
    },
  })) satisfies CustomLoader

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          [providerID]: {
            name: "Race Provider",
            npm: "cli",
            env: [],
            models: {
              "race-model": {
                name: "Race Model",
                limit: { context: 8192, output: 1024 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(providerID, ModelID.make("race-model"))
        const pending = Provider.getLanguage(model)

        await firstStarted.promise
        await Provider.invalidate()
        releaseFirst.resolve()

        await expect(pending).resolves.toBe(freshLanguage)
        expect(calls).toBe(2)
        await expect(Provider.getLanguage(model)).resolves.toBe(freshLanguage)
      },
    })
  } finally {
    if (originalLoader) CUSTOM_LOADERS[providerID] = originalLoader
    else delete CUSTOM_LOADERS[providerID]
  }
})

test("getLanguage bounds retries when provider cache keeps invalidating during model load", async () => {
  const providerID = ProviderID.make("retry-loop-provider")
  const originalLoader = CUSTOM_LOADERS[providerID]
  let calls = 0

  CUSTOM_LOADERS[providerID] = (async () => ({
    autoload: false,
    async getModel() {
      calls++
      await Provider.invalidate()
      return { id: `language-${calls}` } as any
    },
  })) satisfies CustomLoader

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          [providerID]: {
            name: "Retry Loop Provider",
            npm: "cli",
            env: [],
            models: {
              "retry-loop-model": {
                name: "Retry Loop Model",
                limit: { context: 8192, output: 1024 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.getModel(providerID, ModelID.make("retry-loop-model"))
        await expect(Provider.getLanguage(model)).rejects.toThrow("Provider model cache repeatedly invalidated")
        expect(calls).toBeGreaterThan(1)
      },
    })
  } finally {
    if (originalLoader) CUSTOM_LOADERS[providerID] = originalLoader
    else delete CUSTOM_LOADERS[providerID]
  }
})

test("wrapSSE cancels the underlying reader when the outer abort signal fires", async () => {
  let cancelReason: unknown
  let cancelResolve!: () => void
  const cancelPromise = new Promise<void>((resolve) => {
    cancelResolve = resolve
  })
  const body = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {})
    },
    cancel(reason) {
      cancelReason = reason
      cancelResolve()
    },
  })
  const response = new Response(body, {
    headers: {
      "content-type": "text/event-stream",
    },
  })
  const chunkAbort = new AbortController()
  const outerAbort = new AbortController()
  const wrapped = Provider.wrapSSE(response, 60_000, chunkAbort, outerAbort.signal)

  const reader = wrapped.body!.getReader()
  const pendingRead = reader.read().catch(() => undefined)
  const reason = new Error("session aborted")
  outerAbort.abort(reason)

  await cancelPromise
  await pendingRead

  expect(chunkAbort.signal.aborted).toBe(true)
  expect(cancelReason).toBe(reason)
})

test("wrapSSE fails the consumer's read when the outer abort signal fires mid-stream", async () => {
  const body = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {})
    },
  })
  const response = new Response(body, { headers: { "content-type": "text/event-stream" } })
  const outerAbort = new AbortController()
  const wrapped = Provider.wrapSSE(response, 60_000, new AbortController(), outerAbort.signal)
  const reader = wrapped.body!.getReader()
  const pendingRead = reader.read()
  const reason = new Error("session aborted")
  outerAbort.abort(reason)
  // An aborted stream must not look like a complete response.
  await expect(pendingRead).rejects.toBe(reason)
})

test("wrapSSE removes the outer abort listener when the chunk timeout fires", async () => {
  let removed = 0
  const requestID = "01a1ecd2-739b-77cc-a8bf-8738dd876a1b"
  const body = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {})
    },
  })
  const response = new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "x-request-id": requestID,
    },
  })
  const chunkAbort = new AbortController()
  const outerAbort = new AbortController()
  const originalRemove = outerAbort.signal.removeEventListener.bind(outerAbort.signal)
  outerAbort.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
    if (args[0] === "abort") removed += 1
    return originalRemove(...args)
  }) as AbortSignal["removeEventListener"]

  const wrapped = Provider.wrapSSE(response, 1, chunkAbort, outerAbort.signal)
  const error = await wrapped
    .body!.getReader()
    .read()
    .catch((error: unknown) => error)
  expect(error).toMatchObject({ message: "SSE read timed out" })
  expect(MessageV2.fromError(error, { providerID: ProviderID.make("stream-regression") })).toMatchObject({
    name: "APIError",
    data: { isRetryable: true, metadata: { requestID } },
  })

  expect(chunkAbort.signal.aborted).toBe(true)
  expect(removed).toBe(1)
})

test("wrapSSE removes the outer abort listener when the underlying reader fails", async () => {
  let removed = 0
  const body = new ReadableStream<Uint8Array>({
    pull() {
      throw new Error("upstream stream failed")
    },
  })
  const response = new Response(body, {
    headers: {
      "content-type": "text/event-stream",
    },
  })
  const chunkAbort = new AbortController()
  const outerAbort = new AbortController()
  const originalRemove = outerAbort.signal.removeEventListener.bind(outerAbort.signal)
  outerAbort.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
    if (args[0] === "abort") removed += 1
    return originalRemove(...args)
  }) as AbortSignal["removeEventListener"]

  const wrapped = Provider.wrapSSE(response, 60_000, chunkAbort, outerAbort.signal)
  await expect(wrapped.body!.getReader().read()).rejects.toThrow("upstream stream failed")

  expect(chunkAbort.signal.aborted).toBe(false)
  expect(removed).toBe(1)
})

test.each([60_000, 0])(
  "wrapSSE retains the gateway request ID on a real mid-stream socket reset (timeout %s)",
  async (timeout) => {
    const requestID = "01a1ecd2-739b-77cc-a8bf-8738dd876a1b"
    let socket: Socket | undefined
    const server = createServer((req, res) => {
      socket = req.socket
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "X-Request-Id": requestID,
        "X-Private-Header": "must-not-be-retained",
      })
      res.write("data: partial\n\n")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing test listener")
      const response = await fetch(`http://127.0.0.1:${address.port}`)
      const wrapped = Provider.wrapSSE(response, timeout, new AbortController())
      const reader = wrapped.body!.getReader()
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: partial\n\n")
      socket!.resetAndDestroy()
      const error = await reader.read().catch((error: unknown) => error)
      expect(error).toBeInstanceOf(TypeError)
      const normalized = MessageV2.fromError(error, { providerID: ProviderID.make("stream-regression") })
      expect(normalized).toMatchObject({ name: "APIError", data: { isRetryable: true, metadata: { requestID } } })
      expect(["ECONNRESET", "UND_ERR_SOCKET"]).toContain((normalized as MessageV2.APIError).data.metadata?.code)
      expect(JSON.stringify(normalized)).not.toContain("must-not-be-retained")
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  },
)

test("provider loaded from config with apiKey option", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              options: {
                apiKey: "config-api-key",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
    },
  })
})

test("provider api keys are stripped of pasted newlines before SDK use", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              options: {
                apiKey: " config-key\n ",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      await Auth.set("zai-coding-plan", { type: "api", key: "\rzai-test-key\n" })
    },
    fn: async () => {
      try {
        const providers = await Provider.list()
        expect(providers[ProviderID.make("groq")].options.apiKey).toBe("config-key")
        expect(providers[ProviderID.make("zai-coding-plan")].key).toBe("zai-test-key")
      } finally {
        await Auth.remove("zai-coding-plan")
      }
    },
  })
})

test("disabled_providers excludes provider", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          disabled_providers: ["groq"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeUndefined()
    },
  })
})

test("enabled_providers restricts to only listed providers", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["groq"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-openai-key")
      Env.set("GOOGLE_GENERATIVE_AI_API_KEY", "test-google-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      expect(providers[ProviderID.google]).toBeUndefined()
    },
  })
})

test("model whitelist filters models for provider", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              whitelist: ["qwen/qwen3.8-27b"],
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      const models = Object.keys(providers[ProviderID.make("groq")].models)
      expect(models).toContain("qwen/qwen3.8-27b")
      expect(models.length).toBe(1)
    },
  })
})

test("model blacklist excludes specific models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              // Blacklisting every curated Groq model drops the provider.
              blacklist: [
                "qwen/qwen3.8-27b",
                "openai/gpt-oss-120b",
                "openai/gpt-oss-20b",
                "openai/gpt-oss-safeguard-20b",
              ],
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeUndefined()
      expect((await Provider.snapshot()).exclusions).toContainEqual({
        providerID: "groq",
        modelID: "qwen/qwen3.8-27b",
        reason: "configured-blacklist",
      })
    },
  })
})

test("custom model alias via config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              models: {
                "my-alias": {
                  id: "qwen/qwen3.8-27b",
                  name: "My Custom Alias",
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      expect(providers[ProviderID.make("groq")].models["my-alias"]).toBeDefined()
      expect(providers[ProviderID.make("groq")].models["my-alias"].name).toBe("My Custom Alias")
    },
  })
})

test("custom provider with npm package", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "custom-provider": {
              name: "Custom Provider",
              npm: "@ai-sdk/openai-compatible",
              api: "https://api.custom.com/v1",
              env: ["CUSTOM_API_KEY"],
              models: {
                "custom-model": {
                  name: "Custom Model",
                  tool_call: true,
                  limit: {
                    context: 128000,
                    output: 4096,
                  },
                },
              },
              options: {
                apiKey: "custom-key",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("custom-provider")]).toBeDefined()
      expect(providers[ProviderID.make("custom-provider")].name).toBe("Custom Provider")
      expect(providers[ProviderID.make("custom-provider")].models["custom-model"]).toBeDefined()
    },
  })
})

test("env variable takes precedence, config merges options", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              options: {
                timeout: 60000,
                chunkTimeout: 15000,
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "env-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      // Config options should be merged
      expect(providers[ProviderID.make("groq")].options.timeout).toBe(60000)
      expect(providers[ProviderID.make("groq")].options.chunkTimeout).toBe(15000)
    },
  })
})

test("getModel returns model for valid provider/model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const model = await Provider.getModel(ProviderID.make("groq"), ModelID.make("qwen/qwen3.8-27b"))
      expect(model).toBeDefined()
      expect(String(model.providerID)).toBe("groq")
      expect(String(model.id)).toBe("qwen/qwen3.8-27b")
      const language = await Provider.getLanguage(model)
      expect(language).toBeDefined()
    },
  })
})

test.each(["constructor", "toString", "hasOwnProperty", "__proto__"])(
  "runtime registry ignores an inherited provider named %s",
  async (name) => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const providerID = ProviderID.make(name)
        const modelID = ModelID.make("missing-model")
        await expect(Provider.getProvider(providerID)).resolves.toBeUndefined()
        await expect(Provider.getModel(providerID, modelID)).rejects.toBeInstanceOf(Provider.ModelNotFoundError)
        await expect(Provider.getLanguage({ id: modelID, providerID } as any)).rejects.toBeInstanceOf(
          Provider.ModelNotFoundError,
        )
        await expect(Provider.closest(providerID, ["model"])).resolves.toBeUndefined()
      },
    })
  },
)

test.each(["constructor", "toString", "hasOwnProperty", "__proto__"])(
  "runtime registry reports an inherited model named %s as missing",
  async (name) => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      init: async () => {
        Env.set("GROQ_API_KEY", "test-api-key")
      },
      fn: async () => {
        await expect(Provider.getModel(ProviderID.make("groq"), ModelID.make(name))).rejects.toBeInstanceOf(
          Provider.ModelNotFoundError,
        )
      },
    })
  },
)

test("getModel throws ModelNotFoundError for invalid model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      await expect(Provider.getModel(ProviderID.make("groq"), ModelID.make("nonexistent-model"))).rejects.toThrow()
    },
  })
})

test("getModel throws ModelNotFoundError for invalid provider", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(
        Provider.getModel(ProviderID.make("nonexistent-provider"), ModelID.make("some-model")),
      ).rejects.toThrow()
    },
  })
})

test("getLanguage throws ModelNotFoundError when the model provider is missing", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })

  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(
        Provider.getLanguage({
          id: ModelID.make("missing-model"),
          providerID: ProviderID.make("missing-provider"),
        } as any),
      ).rejects.toThrow()
    },
  })
})

test("parseModel correctly parses provider/model string", () => {
  const result = Provider.parseModel("groq/qwen/qwen3.8-27b")
  expect(String(result.providerID)).toBe("groq")
  expect(String(result.modelID)).toBe("qwen/qwen3.8-27b")
})

test("parseModel handles model IDs with slashes", () => {
  const result = Provider.parseModel("ax-studio/openai/gpt-oss-20b")
  expect(String(result.providerID)).toBe("ax-studio")
  expect(String(result.modelID)).toBe("openai/gpt-oss-20b")
})

test("parseModel preserves dotted custom provider IDs", () => {
  expect(Provider.parseModel("127.0.0.1/glm-5.3")).toEqual({
    providerID: "127.0.0.1",
    modelID: "glm-5.3",
  })
})

test.each([
  ["deepseek", "deepseek", "deepseek-flash"],
  ["glm", "zai", "glm-5.3-flash"],
  ["qwen", "alibaba-token-plan", "qwen3.8-flash"],
  [" GLM ", "zai", "glm-5.3-flash"],
  ["gateway/deepseek", "gateway", "deepseek-flash"],
  ["gateway/GLM", "gateway", "glm-5.3-flash"],
  ["gateway:qwen", "gateway", "qwen3.8-flash"],
])("parseModel expands the unversioned family %s", (input, providerID, modelID) => {
  expect(Provider.parseModel(input)).toEqual({ providerID, modelID })
})

test.each(["deepseek-v4-pro", "glm-5.3", "qwen3.8-max", "vendor/glm", "qwen3.8-flash-next"])(
  "parseModel preserves the explicit model ID %s",
  (modelID) => {
    expect(Provider.parseModel(`gateway/${modelID}`)).toEqual({ providerID: "gateway", modelID })
  },
)

test("parseModel preserves structured model identities", () => {
  expect(Provider.parseModel({ providerID: "local-llm", modelID: "glm" })).toEqual({
    providerID: "local-llm",
    modelID: "glm",
  })
})

test("parseModel rejects a bare provider without a model id", () => {
  expect(() => Provider.parseModel("openai")).toThrow('expected "provider/model"')
})

test("parseModel rejects a versioned SKU without a provider", () => {
  expect(() => Provider.parseModel("qwen3.8-max")).toThrow(/ax-code models/)
  expect(() => Provider.parseModel("qwen3.8-max")).toThrow(/deepseek, glm, qwen/)
})

test("parseModel rejects a trailing slash without a model id", () => {
  expect(() => Provider.parseModel("openai/")).toThrow('expected "provider/model"')
})

test("parseModel rejects object input without a model id", () => {
  expect(() => Provider.parseModel({ providerID: "openai" })).toThrow('expected "provider/model"')
})

test("parseModel rejects object input with non-string fields", () => {
  expect(() => Provider.parseModel({ providerID: 123, modelID: "gpt-5" })).toThrow('expected "provider/model"')
  expect(() => Provider.parseModel({ providerID: "openai", modelID: 123 })).toThrow('expected "provider/model"')
  expect(() => Provider.parseModel(null as unknown as string)).toThrow('expected "provider/model"')
})

test("parseModel accepts object input with id alias", () => {
  const result = Provider.parseModel({ providerID: "openai", id: "gpt-5" })
  expect(String(result.providerID)).toBe("openai")
  expect(String(result.modelID)).toBe("gpt-5")
})

test("defaultModel returns first available model when no config set", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("DEEPSEEK_API_KEY", "test-deepseek")
    },
    fn: async () => {
      await expect(Provider.defaultModel()).rejects.toThrow("No model selected")
    },
  })
})

test("defaultModel respects config model setting", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          model: "groq/qwen/qwen3.8-27b",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const model = await Provider.defaultModel()
      expect(String(model.providerID)).toBe("groq")
      expect(String(model.modelID)).toBe("qwen/qwen3.8-27b")
    },
  })
})

test("defaultModel preserves the most recent exact selection even when unavailable", async () => {
  const statePath = path.join(Global.Path.state, "model.json")
  const previousState = await fs.readFile(statePath, "utf-8").catch(() => undefined)

  await fs.writeFile(
    statePath,
    JSON.stringify({
      recent: [
        { providerID: "custom-openai", modelID: "text-only" },
        { providerID: "custom-openai", modelID: "tool-model" },
      ],
    }),
  )

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          "custom-openai": {
            name: "Custom OpenAI",
            npm: "@ai-sdk/openai-compatible",
            options: {
              apiKey: "test-key",
              baseURL: "https://custom.openai.com/v1",
            },
            models: {
              "text-only": {
                name: "Text Only",
                tool_call: false,
                limit: { context: 128000, output: 4096 },
              },
              "tool-model": {
                name: "Tool Model",
                tool_call: true,
                limit: { context: 128000, output: 4096 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.defaultModel()
        expect(String(model.providerID)).toBe("custom-openai")
        expect(String(model.modelID)).toBe("text-only")
      },
    })
  } finally {
    if (previousState === undefined) await fs.rm(statePath, { force: true })
    else await fs.writeFile(statePath, previousState)
  }
})

test("defaultModel skips configured providers with no selectable models", async () => {
  const statePath = path.join(Global.Path.state, "model.json")
  const previousState = await fs.readFile(statePath, "utf-8").catch(() => undefined)

  await fs.writeFile(statePath, JSON.stringify({ recent: [] }))

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          "text-only-provider": {
            name: "Text Only Provider",
            npm: "@ai-sdk/openai-compatible",
            options: {
              apiKey: "test-key",
              baseURL: "https://text-only.example/v1",
            },
            models: {
              "text-only": {
                name: "Text Only",
                tool_call: false,
                limit: { context: 128000, output: 4096 },
              },
            },
          },
          "tool-provider": {
            name: "Tool Provider",
            npm: "@ai-sdk/openai-compatible",
            options: {
              apiKey: "test-key",
              baseURL: "https://tool.example/v1",
            },
            models: {
              "glm-5.3-flash": {
                name: "GLM-5.3-Flash",
                tool_call: true,
                limit: { context: 128000, output: 4096 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await expect(Provider.defaultModel()).rejects.toThrow("No model selected")
      },
    })
  } finally {
    if (previousState === undefined) await fs.rm(statePath, { force: true })
    else await fs.writeFile(statePath, previousState)
  }
})

test("defaultModel treats a missing recent-model store as empty state", async () => {
  const statePath = path.join(Global.Path.state, "model.json")
  const readJson = Filesystem.readJson
  const readJsonSpy = vi.spyOn(Filesystem, "readJson").mockImplementation(async (file: string) => {
    if (file === statePath) {
      throw Object.assign(new Error("missing model state"), { code: "ENOENT" })
    }
    return readJson(file)
  })

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          "custom-openai": {
            name: "Custom OpenAI",
            npm: "@ai-sdk/openai-compatible",
            options: {
              apiKey: "test-key",
              baseURL: "https://custom.openai.com/v1",
            },
            models: {
              "deepseek-flash": {
                name: "DeepSeek V4.1 Flash",
                tool_call: true,
                limit: { context: 128000, output: 4096 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await expect(Provider.defaultModel()).rejects.toThrow("No model selected")
      },
    })
  } finally {
    readJsonSpy.mockRestore()
  }
})

test.each(["{", "null"])("defaultModel treats an unparseable recent-model store (%s) as no selection", async (text) => {
  const statePath = path.join(Global.Path.state, "model.json")
  await fs.mkdir(path.dirname(statePath), { recursive: true })
  const original = await fs.readFile(statePath, "utf8").catch(() => undefined)
  await fs.writeFile(statePath, text)
  try {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await expect(Provider.defaultModel()).rejects.toThrow("No model selected")
      },
    })
  } finally {
    if (original === undefined) await fs.rm(statePath, { force: true })
    else await fs.writeFile(statePath, original)
  }
})

test("defaultModel surfaces unreadable recent-model store errors", async () => {
  const statePath = path.join(Global.Path.state, "model.json")
  const readJson = Filesystem.readJson
  const readJsonSpy = vi.spyOn(Filesystem, "readJson").mockImplementation(async (file: string) => {
    if (file === statePath) {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" })
    }
    return readJson(file)
  })

  try {
    await using tmp = await tmpdir({
      config: {
        provider: {
          "custom-openai": {
            name: "Custom OpenAI",
            npm: "@ai-sdk/openai-compatible",
            options: {
              apiKey: "test-key",
              baseURL: "https://custom.openai.com/v1",
            },
            models: {
              "tool-model": {
                name: "Tool Model",
                tool_call: true,
                limit: { context: 128000, output: 4096 },
              },
            },
          },
        },
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await expect(Provider.defaultModel()).rejects.toMatchObject({ code: "EACCES" })
      },
    })
  } finally {
    readJsonSpy.mockRestore()
  }
})

test("provider with baseURL from config", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "custom-openai": {
              name: "Custom OpenAI",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                "gpt-4": {
                  name: "GPT-4",
                  tool_call: true,
                  limit: { context: 128000, output: 4096 },
                },
              },
              options: {
                apiKey: "test-key",
                baseURL: "https://custom.openai.com/v1",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("custom-openai")]).toBeDefined()
      expect(providers[ProviderID.make("custom-openai")].options.baseURL).toBe("https://custom.openai.com/v1")
    },
  })
})

test("local provider file URLs reject symlinks that escape allowed directories", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  if (process.platform === "win32") return

  await using outside = await tmpdir()
  await using tmp = await tmpdir({
    init: async (dir) => {
      const outsideProvider = path.join(outside.path, "provider.mjs")
      const linkedProvider = path.join(dir, "provider-link.mjs")
      await fs.writeFile(
        outsideProvider,
        `export function createEscapedProvider() {
  return {
    languageModel() {
      return { id: "escaped-language-model" }
    }
  }
}
`,
      )
      await fs.symlink(outsideProvider, linkedProvider)
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "local-file-provider": {
              name: "Local File Provider",
              npm: pathToFileURL(linkedProvider).href,
              env: [],
              models: {
                "local-model": {
                  name: "Local Model",
                  tool_call: true,
                  limit: { context: 1000, output: 100 },
                },
              },
            },
          },
        }),
      )
    },
  })

  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const model = await Provider.getModel(ProviderID.make("local-file-provider"), ModelID.make("local-model"))
      try {
        await Provider.getLanguage(model)
        throw new Error("expected local provider symlink escape to be rejected")
      } catch (error) {
        expect(error).toBeInstanceOf(Error)
        expect(errorCauseMessages(error).some((message) => message.includes("outside allowed directories"))).toBe(true)
      }
    },
  })
})

test("local provider file URLs are detected case-insensitively", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      const providerFile = path.join(dir, "local-provider.mjs")
      await fs.writeFile(
        providerFile,
        `export function createLocalProvider() {
  return {
    languageModel(modelID) {
      return { id: modelID }
    }
  }
}
`,
      )
      const providerUrl = pathToFileURL(providerFile).href.replace(/^file:/, "FILE:")
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "local-file-provider": {
              name: "Local File Provider",
              npm: providerUrl,
              env: [],
              models: {
                "local-model": {
                  name: "Local Model",
                  tool_call: true,
                  limit: { context: 1000, output: 100 },
                },
              },
            },
          },
        }),
      )
    },
  })

  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const model = await Provider.getModel(ProviderID.make("local-file-provider"), ModelID.make("local-model"))
      const language = await Provider.getLanguage(model)
      expect((language as { id?: string }).id).toBe("local-model")
    },
  })
})

test("local provider file URLs that point at a package directory import the entry file", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      const pkg = path.join(dir, "local-sdk")
      await fs.mkdir(path.join(pkg, "dist"), { recursive: true })
      await fs.writeFile(
        path.join(pkg, "dist/index.js"),
        `export function createLocalProvider() {
  return {
    languageModel(modelID) {
      return { id: modelID }
    }
  }
}
`,
      )
      await fs.writeFile(
        path.join(pkg, "package.json"),
        JSON.stringify({
          name: "local-sdk",
          type: "module",
          exports: {
            ".": {
              import: "./dist/index.js",
              default: "./dist/index.js",
            },
          },
        }),
      )
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "local-file-provider": {
              name: "Local File Provider",
              npm: pathToFileURL(pkg).href,
              env: [],
              models: {
                "local-model": {
                  name: "Local Model",
                  tool_call: true,
                  limit: { context: 1000, output: 100 },
                },
              },
            },
          },
        }),
      )
    },
  })

  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const model = await Provider.getModel(ProviderID.make("local-file-provider"), ModelID.make("local-model"))
      const language = await Provider.getLanguage(model)
      expect((language as { id?: string }).id).toBe("local-model")
    },
  })
})

test("model options are merged from existing model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              models: {
                "qwen/qwen3.8-27b": {
                  options: {
                    customOption: "custom-value",
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("groq")].models["qwen/qwen3.8-27b"]
      expect(model.options.customOption).toBe("custom-value")
    },
  })
})

test("provider removed when all models filtered out", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              whitelist: ["nonexistent-model"],
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeUndefined()
    },
  })
})

test("closest finds model by partial match", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const result = await Provider.closest(ProviderID.make("groq"), ["qwen/qwen3.8-27b"])
      expect(result).toBeDefined()
      expect(String(result?.providerID)).toBe("groq")
      expect(String(result?.modelID)).toContain("qwen/qwen3.8-27b")
    },
  })
})

test("closest returns undefined for nonexistent provider", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const result = await Provider.closest(ProviderID.make("nonexistent"), ["model"])
      expect(result).toBeUndefined()
    },
  })
})

test("getModel uses realIdByKey for aliased models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              models: {
                "my-gpt4o": {
                  id: "qwen/qwen3.8-27b",
                  name: "My GPT-4o Alias",
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")].models["my-gpt4o"]).toBeDefined()

      const model = await Provider.getModel(ProviderID.make("groq"), ModelID.make("my-gpt4o"))
      expect(model).toBeDefined()
      expect(String(model.id)).toBe("my-gpt4o")
      expect(model.name).toBe("My GPT-4o Alias")
    },
  })
})

test("provider api field sets model api.url", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "custom-api": {
              name: "Custom API",
              npm: "@ai-sdk/openai-compatible",
              api: "https://api.example.com/v1",
              env: [],
              models: {
                "model-1": {
                  name: "Model 1",
                  tool_call: true,
                  limit: { context: 8000, output: 2000 },
                },
              },
              options: {
                apiKey: "test-key",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      // api field is stored on model.api.url, used by getSDK to set baseURL
      expect(providers[ProviderID.make("custom-api")].models["model-1"].api.url).toBe("https://api.example.com/v1")
    },
  })
})

test.each(["custom-api", "ax-trust"] as const)(
  "%s discovery defaults inherit catalog limits at runtime",
  async (management) => {
    vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            provider: {
              "127-0-0-1": {
                management,
                name: "127.0.0.1",
                npm: "@ai-sdk/openai-compatible",
                api: "http://127.0.0.1:8080/v1",
                env: [],
                models: {
                  "glm-5.3": {
                    id: "glm-5.3",
                    name: "GLM 5.3",
                    tool_call: true,
                    limit: { context: 128_000, output: 16_384 },
                  },
                  coding: {
                    id: "coding",
                    name: "coding",
                    tool_call: true,
                    limit: { context: 128_000, output: 16_384 },
                  },
                },
                options: { baseURL: "http://127.0.0.1:8080/v1" },
              },
              "manual-gateway": {
                name: "Manual Gateway",
                npm: "@ai-sdk/openai-compatible",
                api: "https://api.example.com/v1",
                env: [],
                models: {
                  "glm-5.3": {
                    id: "glm-5.3",
                    name: "Pinned GLM",
                    tool_call: true,
                    limit: { context: 200_000, output: 32_000 },
                  },
                },
              },
            },
          }),
        )
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const providers = await Provider.list()
        const customGlm = providers[ProviderID.make("127-0-0-1")].models[ModelID.make("glm-5.3")].limit
        expect(customGlm.context).toBe(1_000_000)
        expect(customGlm.output).toBe(131_072)
        const customUnknown = providers[ProviderID.make("127-0-0-1")].models[ModelID.make("coding")].limit
        expect(customUnknown.context).toBe(128_000)
        expect(customUnknown.output).toBe(16_384)
        const manualGlm = providers[ProviderID.make("manual-gateway")].models[ModelID.make("glm-5.3")].limit
        expect(manualGlm.context).toBe(200_000)
        expect(manualGlm.output).toBe(32_000)
      },
    })
  },
)

test("explicit baseURL overrides api field", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "custom-api": {
              name: "Custom API",
              npm: "@ai-sdk/openai-compatible",
              api: "https://api.example.com/v1",
              env: [],
              models: {
                "model-1": {
                  name: "Model 1",
                  tool_call: true,
                  limit: { context: 8000, output: 2000 },
                },
              },
              options: {
                apiKey: "test-key",
                baseURL: "https://custom.override.com/v1",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("custom-api")].options.baseURL).toBe("https://custom.override.com/v1")
    },
  })
})

test("model inherits properties from existing database model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              models: {
                "qwen/qwen3.8-27b": {
                  name: "Custom Name for GPT-4o",
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("groq")].models["qwen/qwen3.8-27b"]
      expect(model.name).toBe("Custom Name for GPT-4o")
      expect(model.capabilities.toolcall).toBe(true)
      expect(model.limit.context).toBeGreaterThan(0)
    },
  })
})

test("disabled_providers prevents loading even with env var", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          disabled_providers: ["groq"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-openai-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeUndefined()
    },
  })
})

test("enabled_providers with empty array allows no providers", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: [],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-openai-key")
      Env.set("GOOGLE_GENERATIVE_AI_API_KEY", "test-google-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(Object.keys(providers).length).toBe(0)
    },
  })
})

test("whitelist and blacklist can be combined", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              whitelist: ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"],
              blacklist: ["openai/gpt-oss-120b"],
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      const models = Object.keys(providers[ProviderID.make("groq")].models)
      expect(models).toContain("qwen/qwen3.8-27b")
      expect(models).not.toContain("openai/gpt-oss-120b")
      expect(models.length).toBe(1)
    },
  })
})

test("model modalities default correctly", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "test-provider": {
              name: "Test",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                "test-model": {
                  name: "Test Model",
                  tool_call: true,
                  limit: { context: 8000, output: 2000 },
                },
              },
              options: { apiKey: "test" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("test-provider")].models["test-model"]
      expect(model.capabilities.input.text).toBe(true)
      expect(model.capabilities.output.text).toBe(true)
    },
  })
})

test("getSmallModel requires explicit configuration: returns appropriate small model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GOOGLE_GENERATIVE_AI_API_KEY", "test-api-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.google)).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel requires explicit configuration: uses MiniMax Token Plan M2.7 after the highspeed SKU was filtered", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("MINIMAX_TOKEN_PLAN_API_KEY", "sk-cp-test-intl")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("minimax-coding-plan"))).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel requires explicit configuration: uses a supported Alibaba plan model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ALIBABA_TOKEN_PLAN_API_KEY", "test-api-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("alibaba-token-plan"))).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel requires explicit configuration: uses OpenRouter's Qwen coder flash model", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENROUTER_API_KEY", "test-openrouter-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("openrouter"))).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel respects config small_model override", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          small_model: "groq/qwen/qwen3.8-27b",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const model = await Provider.getSmallModel(ProviderID.make("groq"))
      expect(model).toBeDefined()
      expect(String(model?.providerID)).toBe("groq")
      expect(String(model?.id)).toBe("qwen/qwen3.8-27b")
    },
  })
})

test("getSmallModel requires explicit configuration: uses the model id when the catalog family is blank", async () => {
  const providerID = "gateway-blank-family"
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              name: "Gateway",
              models: {
                "lane-flash": {
                  name: "Lane Flash",
                  tool_call: true,
                  limit: { context: 1_000_000, output: 8192 },
                },
                "lane-flash-lite": {
                  name: "Lane Flash Lite",
                  tool_call: true,
                  limit: { context: 1_000_000, output: 8192 },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Auth.set(providerID, { type: "api", key: "test-gateway-key" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await expect(Provider.getSmallModel(ProviderID.make(providerID))).resolves.toBeUndefined()
      },
    })
  } finally {
    await Auth.remove(providerID)
  }
})

test("getSmallModel rejects unavailable explicit configuration: follows a retired flash id on the current gateway", async () => {
  const providerID = "gateway-retired-flash"
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          small_model: "deepseek/deepseek-v4-flash",
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              npm: "@ai-sdk/openai-compatible",
              name: "Gateway",
              models: {
                "glm-5.3-flash": {
                  name: "GLM 5.3 Flash",
                  tool_call: true,
                  limit: { context: 1_000_000, output: 8192 },
                },
                "qwen3.8-flash": {
                  name: "Qwen 3.8 Flash",
                  tool_call: true,
                  limit: { context: 1_000_000, output: 8192 },
                },
                "deepseek-flash": {
                  name: "DeepSeek Flash",
                  tool_call: true,
                  limit: { context: 128_000, output: 8192 },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Auth.set(providerID, { type: "api", key: "test-gateway-key" })
  try {
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await expect(Provider.getSmallModel(ProviderID.make(providerID))).rejects.toThrow()
      },
    })
  } finally {
    await Auth.remove(providerID)
  }
})

test("getSmallModel rejects unavailable explicit configuration: falls back when configured small_model is disconnected", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          small_model: "deepseek/deepseek-v4-flash",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("groq"))).rejects.toThrow()
    },
  })
})

test("getSmallModel requires explicit configuration: derives from family metadata when no hardcoded list matches", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["deepseek"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("DEEPSEEK_API_KEY", "test-deepseek-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("deepseek"))).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel does not rank flash-lite or flash without an explicit pin", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["venice"],
          provider: {
            venice: {
              models: {
                "gemini-3.8-flash": {
                  family: "gemini-flash",
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 1_048_576, output: 65_536 },
                },
                "gemini-3.8-flash-lite": {
                  family: "gemini-flash-lite",
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 1_048_576, output: 65_536 },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("VENICE_API_KEY", "test-venice-key")
    },
    fn: async () => {
      const model = await Provider.getSmallModel(ProviderID.make("venice"))
      expect(model).toBeUndefined()
    },
  })
})

test("getSmallModel requires explicit configuration: excludes family matches that cannot drive the agent loop", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["helicone"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("HELICONE_API_KEY", "test-helicone-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("helicone"))).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel requires explicit configuration: picks glm-5.3-flash for zai", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["zai"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ZHIPU_API_KEY", "test-zhipu-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("zai"))).resolves.toBeUndefined()
    },
  })
})

test("getSmallModel requires explicit configuration: picks glm-5.3-flash for zhipuai-coding-plan", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["zhipuai-coding-plan"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ZHIPU_API_KEY", "test-zhipu-key")
    },
    fn: async () => {
      // No tier-suffixed family in this catalog, so the hardcoded zhipuai
      // priority list must match — "zhipuai" does not start with "zai".
      await expect(Provider.getSmallModel(ProviderID.make("zhipuai-coding-plan"))).resolves.toBeUndefined()
    },
  })
})

test("config-defined Z.AI Coding Plan models filter unsupported GLM variants", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["zai-coding-plan"],
          provider: {
            "zai-coding-plan": {
              models: {
                "glm-4-plus": {
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 128000, output: 4096 },
                },
                "glm-4.5-flash": {
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 128000, output: 4096 },
                },
                "glm-5-turbo": {
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 200000, output: 131072 },
                },
                "glm-5.1": {
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 200000, output: 131072 },
                },
                "glm-5": {
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 200000, output: 131072 },
                },
                "glm-5.3": {
                  provider: { npm: "@ai-sdk/openai-compatible", api: "https://example.com" },
                  limit: { context: 1000000, output: 131072 },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      const zai = providers[ProviderID.make("zai-coding-plan")]
      // Pre-5 SKUs are filtered.
      expect(zai.models["glm-4-plus"]).toBeUndefined()
      expect(zai.models["glm-4.5-flash"]).toBeUndefined()
      // Selected GLM 5 SKUs are hidden from the picker.
      expect(zai.models["glm-5-turbo"]).toBeUndefined()
      expect(zai.models["glm-5.1"]).toBeUndefined()
      expect(zai.models["glm-5"]).toBeUndefined()
      expect(zai.models["glm-5.3"]).toBeDefined()
    },
  })
})

test("bundled Z.AI coding plan providers expose GLM flagship and long-context variants", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["zai-coding-plan", "zhipuai-coding-plan"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ZHIPU_API_KEY", "test-zhipu-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const expected = ["glm-5.3", "glm-5.3[1m]"]
      // The "[1m]" suffix is a client-side context-window selector; the z.ai API
      // only accepts the bare model name, so api.id must drop the suffix while
      // the lookup id keeps it.
      const expectedApiID: Record<string, string> = {
        "glm-5.3": "glm-5.3",
        "glm-5.3[1m]": "glm-5.3",
      }

      for (const providerID of ["zai-coding-plan", "zhipuai-coding-plan"]) {
        const provider = providers[ProviderID.make(providerID)]
        expect(provider).toBeDefined()
        for (const modelID of expected) {
          const model = provider.models[modelID]
          expect(model).toBeDefined()
          expect(String(model.id)).toBe(modelID)
          expect(String(model.api.id)).toBe(expectedApiID[modelID])
        }
      }
    },
  })
})

test("google provider only exposes Gemini 3.8 or later models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["google"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GOOGLE_GENERATIVE_AI_API_KEY", "test-google-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const google = providers[ProviderID.google]
      expect(google).toBeDefined()
      const ids = Object.keys(google.models)
      expect(ids.length).toBeGreaterThan(0)
      expect(ids.some((id) => id.includes("gemini-2"))).toBe(false)
      expect(ids.some((id) => id.includes("gemini-1"))).toBe(false)
      expect(ids.some((id) => /gemini-3(?:[.-][0-7]\b|[.-]flash\b|$)/.test(id))).toBe(false)
      expect(ids.some((id) => id.includes("gemini-3.8"))).toBe(true)
    },
  })
})

test("getSmallModel requires explicit configuration: prefers a Gemini 3.8 model for google", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["google"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GOOGLE_GENERATIVE_AI_API_KEY", "test-google-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.google)).resolves.toBeUndefined()
    },
  })
})

test("openai provider only exposes GPT-4 or later models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          enabled_providers: ["openai"],
          provider: {
            openai: {
              options: {
                apiKey: "test-openai-key",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      const openai = providers[ProviderID.make("openai")]
      expect(openai).toBeDefined()
      const ids = Object.keys(openai.models)
      expect(ids.length).toBeGreaterThan(0)
      expect(ids.some((id) => id.includes("gpt-3"))).toBe(false)
      expect(ids.some((id) => id.includes("gpt-5.5"))).toBe(false)
    },
  })
})

test("provider list filters GPT-5.5 from configured provider models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              options: {
                apiKey: "test-openai-key",
              },
              models: {
                "gpt-5.5": {
                  id: "gpt-5.5",
                  name: "GPT-5.5",
                },
                "my-gpt-alias": {
                  id: "my-gpt-alias",
                  name: "GPT-5.5",
                },
                "my-spaced-gpt-alias": {
                  id: "my-spaced-gpt-alias",
                  name: "GPT 5.5",
                },
                "my-separated-gpt-alias": {
                  id: "my-separated-gpt-alias",
                  name: "GPT 5 5",
                },
                "gpt-5.4": {
                  id: "gpt-5.4",
                  name: "GPT-5.4",
                },
              },
            },
            "zai-coding-plan": {
              options: {
                apiKey: "test-zai-key",
              },
              models: {
                "glm-5v-turbo": {
                  id: "glm-5v-turbo",
                  name: "GLM-5V Turbo",
                },
                "my-glm-vision-alias": {
                  id: "my-glm-vision-alias",
                  name: "GLM 5V Turbo",
                },
                "my-spaced-glm-vision-alias": {
                  id: "my-spaced-glm-vision-alias",
                  name: "GLM 5 V Turbo",
                },
                "glm-5.3": {
                  id: "glm-5.3",
                  name: "GLM-5.3",
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("openai")]?.models["gpt-5.5"]).toBeUndefined()
      expect(providers[ProviderID.make("openai")]?.models["my-gpt-alias"]).toBeUndefined()
      expect(providers[ProviderID.make("openai")]?.models["my-spaced-gpt-alias"]).toBeUndefined()
      expect(providers[ProviderID.make("openai")]?.models["my-separated-gpt-alias"]).toBeUndefined()
      expect(providers[ProviderID.make("openai")]?.models["gpt-5.4"]).toBeDefined()
      expect(providers[ProviderID.make("zai-coding-plan")]?.models["glm-5v-turbo"]).toBeUndefined()
      expect(providers[ProviderID.make("zai-coding-plan")]?.models["my-glm-vision-alias"]).toBeUndefined()
      expect(providers[ProviderID.make("zai-coding-plan")]?.models["my-spaced-glm-vision-alias"]).toBeUndefined()
      expect(providers[ProviderID.make("zai-coding-plan")]?.models["glm-5.3"]).toBeDefined()
    },
  })
})

test("retired xai provider cannot be re-enabled by config or credentials", async () => {
  await using tmp = await tmpdir({
    config: {
      enabled_providers: ["xai"],
      provider: {
        xai: {
          name: "Retired xAI",
          npm: "@ai-sdk/openai-compatible",
          api: "https://api.x.ai/v1",
          env: ["XAI_API_KEY"],
          models: {
            "grok-4.5": {
              name: "Grok 4.5",
              tool_call: true,
              limit: { context: 500_000, output: 32_000 },
            },
          },
        },
      },
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("XAI_API_KEY", "test-xai-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("xai")]).toBeUndefined()
    },
  })
})

test("provider.sort is stable display ordering without brand priorities", () => {
  const models = [
    { id: "random-model", name: "Random" },
    { id: "claude-sonnet-4-latest", name: "Claude Sonnet 4" },
    { id: "gpt-5-turbo", name: "GPT-5 Turbo" },
    { id: "other-model", name: "Other" },
  ] as any[]

  const sorted = Provider.sort(models)
  expect(sorted.map((model) => model.id)).toEqual(
    models
      .map((model) => model.id)
      .sort()
      .reverse(),
  )
})

test("provider.sort does not prioritize removed model families", () => {
  const models = [
    { id: "big-pickle", name: "Big Pickle" },
    { id: "gemini-3-pro", name: "Gemini 3 Pro" },
    { id: "z-current-model", name: "Current" },
  ] as any[]

  expect(Provider.sort(models).map((model) => model.id)).toEqual(["z-current-model", "gemini-3-pro", "big-pickle"])
})

test.each([
  ["grok-build-cli", "grok-4.5"],
  ["kimi-cli", "kimi-code/k3"],
])("provider.sort prefers the resolved %s model over its generic CLI fallback", (providerID, resolvedModelID) => {
  const models = [
    { id: providerID, providerID, name: "CLI fallback" },
    { id: resolvedModelID, providerID, name: "CLI configured model" },
  ]

  expect(Provider.sort(models).map((model) => model.id)).toEqual([resolvedModelID, providerID])
})

test("multiple providers can be configured simultaneously", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              options: { timeout: 30000 },
            },
            "alibaba-coding-plan": {
              options: { timeout: 60000 },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-openai-key")
      Env.set("ALIBABA_CODING_PLAN_API_KEY", "test-coding-plan-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")]).toBeDefined()
      expect(providers[ProviderID.make("alibaba-coding-plan")]).toBeDefined()
      expect(providers[ProviderID.make("groq")].options.timeout).toBe(30000)
      expect(providers[ProviderID.make("alibaba-coding-plan")].options.timeout).toBe(60000)
    },
  })
})

test("Alibaba providers keep coding plan and token plan endpoints separate", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("ALIBABA_CODING_PLAN_API_KEY", "test-coding-plan-key")
      Env.set("ALIBABA_CODING_PLAN_CN_API_KEY", "test-coding-plan-cn-key")
      Env.set("ALIBABA_TOKEN_PLAN_API_KEY", "test-token-plan-key")
      Env.set("ALIBABA_TOKEN_PLAN_CN_API_KEY", "test-token-plan-cn-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const codingPlan = providers[ProviderID.make("alibaba-coding-plan")]
      const codingPlanCn = providers[ProviderID.make("alibaba-coding-plan-cn")]
      const tokenPlan = providers[ProviderID.make("alibaba-token-plan")]
      const tokenPlanCn = providers[ProviderID.make("alibaba-token-plan-cn")]

      expect(providers[ProviderID.make("alibaba")]).toBeUndefined()
      expect(providers[ProviderID.make("alibaba-cn")]).toBeUndefined()
      expect(codingPlan.name).toBe("Alibaba Coding Plan")
      expect(codingPlanCn.name).toBe("Alibaba Coding Plan (China)")
      expect(tokenPlan.name).toBe("Alibaba Token Plan")
      expect(tokenPlanCn.name).toBe("Alibaba Token Plan (China)")
      expect(codingPlan.key).toBe("test-coding-plan-key")
      expect(codingPlanCn.key).toBe("test-coding-plan-cn-key")
      expect(tokenPlan.key).toBe("test-token-plan-key")
      expect(tokenPlanCn.key).toBe("test-token-plan-cn-key")
      // Catalogs follow Alibaba's official exact-string allowlists, which
      // differ per plan (verified 2026-08-18, see script/update-models.ts):
      // coding plans carry qwen3.7-plus and glm-5; retired coder SKUs
      // remain in the snapshot but are excluded from the runtime picker,
      // token plans carry curated Qwen + image models (DeepSeek/GLM/MiniMax/
      // Kimi, qwen3.6-plus/qwen3.7-max, and preview SKUs are hidden).
      const expectedCodingPlanModels = ["glm-5", "qwen3.7-plus"]
      const expectedTokenPlanModels = [
        "qwen-image-2.0",
        "qwen-image-2.0-pro",
        "qwen3.7-plus",
        "qwen3.8-flash",
        "qwen3.8-max",
        "qwen4-max",
        "wan2.7-image",
        "wan2.7-image-pro",
      ]
      expect(Object.keys(codingPlan.models).sort()).toEqual(expectedCodingPlanModels)
      expect(Object.keys(codingPlanCn.models).sort()).toEqual(expectedCodingPlanModels)
      for (const provider of [codingPlan, codingPlanCn]) {
        expect(provider.models["qwen3-coder-next"]).toBeUndefined()
        expect(provider.models["qwen3-coder-plus"]).toBeUndefined()
      }
      expect(Object.keys(tokenPlan.models).sort()).toEqual(expectedTokenPlanModels)
      expect(Object.keys(tokenPlanCn.models).sort()).toEqual(expectedTokenPlanModels)
      expect(tokenPlan.models["qwen3.8-max"].capabilities.input.image).toBe(true)
      expect(tokenPlan.models["qwen3.8-max"].capabilities.toolcall).toBe(true)
      expect(tokenPlan.models["qwen3.8-flash"].capabilities.input.image).toBe(true)
      expect(tokenPlan.models["qwen3.8-flash"].capabilities.toolcall).toBe(true)
      expect(tokenPlan.models["qwen4-max"].capabilities.input.image).toBe(true)
      expect(tokenPlan.models["qwen4-max"].capabilities.toolcall).toBe(true)
      expect(tokenPlan.models["qwen4-max"].capabilities.reasoning).toBe(true)
      expect(tokenPlan.models["qwen4-max"].limit.context).toBe(1_000_000)
      expect(codingPlan.models["qwen4-max"]).toBeUndefined()
      expect(tokenPlan.models["qwen3.8-max-preview"]).toBeUndefined()
      expect(codingPlan.models["qwen3.8-flash"]).toBeUndefined()
      expect(codingPlan.models["qwen3.8-max"]).toBeUndefined()
      expect(codingPlan.models["qwen3.7-plus"].api.url).toBe("https://coding-intl.dashscope.aliyuncs.com/v1")
      expect(codingPlanCn.models["qwen3.7-plus"].api.url).toBe("https://coding.dashscope.aliyuncs.com/v1")
      expect(tokenPlan.models["qwen3.7-plus"].api.url).toBe(
        "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
      )
      expect(tokenPlanCn.models["qwen3.7-plus"].api.url).toBe(
        "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      )
      const snapshot = bundledSnapshot as Record<string, { doc?: string }>
      expect(snapshot["alibaba-coding-plan"]?.doc).toBe("https://www.alibabacloud.com/help/en/model-studio/coding-plan")
      expect(snapshot["alibaba-coding-plan-cn"]?.doc).toBe("https://help.aliyun.com/zh/model-studio/coding-plan")
      expect(snapshot["alibaba-token-plan"]?.doc).toBe(
        "https://www.alibabacloud.com/help/en/model-studio/opencode-token-plan",
      )
      expect(snapshot["alibaba-token-plan-cn"]?.doc).toBe("https://help.aliyun.com/zh/model-studio/opencode-token-plan")
    },
  })
})

test("Kimi Cloud Plan exposes only the current validated Kimi coding model", async () => {
  await using tmp = await tmpdir()
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("KIMI_CLOUD_PLAN_API_KEY", "test-kimi-cloud-plan-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const kimiCloudPlan = providers[ProviderID.make("kimi-cloud-plan")]

      expect(kimiCloudPlan).toBeDefined()
      expect(kimiCloudPlan.name).toBe("Kimi Cloud Plan")
      expect(kimiCloudPlan.key).toBe("test-kimi-cloud-plan-key")
      expect(Object.keys(kimiCloudPlan.models).sort()).toEqual(["kimi-k2.7-code"])
      expect(kimiCloudPlan.models["kimi-k2.7-code"].api.url).toBe("https://api.moonshot.ai/v1")
    },
  })
})

test("provider with custom npm package", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "local-llm": {
              name: "Local LLM",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                "llama-3": {
                  name: "Llama 3",
                  tool_call: true,
                  limit: { context: 8192, output: 2048 },
                },
              },
              options: {
                apiKey: "not-needed",
                baseURL: "http://localhost:11434/v1",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("local-llm")]).toBeDefined()
      expect(providers[ProviderID.make("local-llm")].models["llama-3"].api.npm).toBe("@ai-sdk/openai-compatible")
      expect(providers[ProviderID.make("local-llm")].options.baseURL).toBe("http://localhost:11434/v1")
    },
  })
})

// Edge cases for model configuration

test("model alias name defaults to alias key when id differs", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              models: {
                gpt4: {
                  id: "qwen/qwen3.8-27b",
                  // no name specified - should default to "gpt4" (the key)
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("groq")].models["gpt4"].name).toBe("gpt4")
    },
  })
})

test("provider with multiple env var options only includes apiKey when single env", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "multi-env": {
              name: "Multi Env Provider",
              npm: "@ai-sdk/openai-compatible",
              env: ["MULTI_ENV_KEY_1", "MULTI_ENV_KEY_2"],
              models: {
                "model-1": {
                  name: "Model 1",
                  tool_call: true,
                  limit: { context: 8000, output: 2000 },
                },
              },
              options: {
                baseURL: "https://api.example.com/v1",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("MULTI_ENV_KEY_1", "test-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("multi-env")]).toBeDefined()
      // When multiple env options exist, key should be set to the first found value
      expect(providers[ProviderID.make("multi-env")].key).toBe("test-key")
    },
  })
})

test("provider with single env var includes apiKey automatically", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "single-env": {
              name: "Single Env Provider",
              npm: "@ai-sdk/openai-compatible",
              env: ["SINGLE_ENV_KEY"],
              models: {
                "model-1": {
                  name: "Model 1",
                  tool_call: true,
                  limit: { context: 8000, output: 2000 },
                },
              },
              options: {
                baseURL: "https://api.example.com/v1",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("SINGLE_ENV_KEY", "my-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("single-env")]).toBeDefined()
      // Single env option should auto-set key
      expect(providers[ProviderID.make("single-env")].key).toBe("my-api-key")
    },
  })
})

test("completely new provider not in database can be configured", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "brand-new-provider": {
              name: "Brand New",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              api: "https://new-api.com/v1",
              models: {
                "new-model": {
                  name: "New Model",
                  tool_call: true,
                  reasoning: true,
                  attachment: true,
                  temperature: true,
                  limit: { context: 32000, output: 8000 },
                  modalities: {
                    input: ["text", "image"],
                    output: ["text"],
                  },
                },
              },
              options: {
                apiKey: "new-key",
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("brand-new-provider")]).toBeDefined()
      expect(providers[ProviderID.make("brand-new-provider")].name).toBe("Brand New")
      const model = providers[ProviderID.make("brand-new-provider")].models["new-model"]
      expect(model.capabilities.reasoning).toBe(true)
      expect(model.capabilities.attachment).toBe(true)
      expect(model.capabilities.input.image).toBe(true)
    },
  })
})

test("disabled_providers and enabled_providers interaction", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          // enabled_providers takes precedence - only these are considered
          enabled_providers: ["google", "groq"],
          // Then disabled_providers filters from the enabled set
          disabled_providers: ["groq"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-groq")
      Env.set("GOOGLE_GENERATIVE_AI_API_KEY", "test-google")
    },
    fn: async () => {
      const providers = await Provider.list()
      // google: in enabled, not in disabled = allowed
      expect(providers[ProviderID.google]).toBeDefined()
      // groq: in enabled, but also in disabled = NOT allowed
      expect(providers[ProviderID.make("groq")]).toBeUndefined()
    },
  })
})

test("model with tool_call false", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "no-tools": {
              name: "No Tools Provider",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                "basic-model": {
                  name: "Basic Model",
                  tool_call: false,
                  limit: { context: 4000, output: 1000 },
                },
              },
              options: { apiKey: "test" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("no-tools")].models["basic-model"].capabilities.toolcall).toBe(false)
    },
  })
})

test("undeclared tool calling is not silently advertised as supported", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "default-tools": {
              name: "Default Tools Provider",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                model: {
                  name: "Model",
                  // tool_call not specified
                  limit: { context: 4000, output: 1000 },
                },
              },
              options: { apiKey: "test" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("default-tools")].models["model"].capabilities.toolcall).toBe(false)
    },
  })
})

test("model headers are preserved", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "headers-provider": {
              name: "Headers Provider",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                model: {
                  name: "Model",
                  tool_call: true,
                  limit: { context: 4000, output: 1000 },
                  headers: {
                    "X-Custom-Header": "custom-value",
                    Authorization: "Bearer special-token",
                  },
                },
              },
              options: { apiKey: "test" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("headers-provider")].models["model"]
      expect(model.headers).toEqual({
        "X-Custom-Header": "custom-value",
        Authorization: "Bearer special-token",
      })
    },
  })
})

test("provider env fallback - second env var used if first missing", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "fallback-env": {
              name: "Fallback Env Provider",
              npm: "@ai-sdk/openai-compatible",
              env: ["PRIMARY_KEY", "FALLBACK_KEY"],
              models: {
                model: {
                  name: "Model",
                  tool_call: true,
                  limit: { context: 4000, output: 1000 },
                },
              },
              options: { baseURL: "https://api.example.com" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      // Only set fallback, not primary
      Env.set("FALLBACK_KEY", "fallback-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      // Provider should load because fallback env var is set
      expect(providers[ProviderID.make("fallback-env")]).toBeDefined()
    },
  })
})

test("getModel returns consistent results", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const model1 = await Provider.getModel(ProviderID.make("groq"), ModelID.make("qwen/qwen3.8-27b"))
      const model2 = await Provider.getModel(ProviderID.make("groq"), ModelID.make("qwen/qwen3.8-27b"))
      expect(model1.providerID).toEqual(model2.providerID)
      expect(model1.id).toEqual(model2.id)
      expect(model1).toEqual(model2)
    },
  })
})

test("provider name defaults to id when not in database", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "my-custom-id": {
              // no name specified
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                model: {
                  name: "Model",
                  tool_call: true,
                  limit: { context: 4000, output: 1000 },
                },
              },
              options: { apiKey: "test" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("my-custom-id")].name).toBe("my-custom-id")
    },
  })
})

test("ModelNotFoundError includes suggestions for typos", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      try {
        await Provider.getModel(ProviderID.make("groq"), ModelID.make("qwen/qwen3.8-27")) // incomplete model id
        expect(true).toBe(false) // Should not reach here
      } catch (e: any) {
        expect(e.data.suggestions).toBeDefined()
        expect(e.data.suggestions.length).toBeGreaterThan(0)
      }
    },
  })
})

test("ModelNotFoundError for provider includes suggestions", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      try {
        await Provider.getModel(ProviderID.make("grq"), ModelID.make("qwen/qwen3.8-27b")) // typo: grq → groq
        expect(true).toBe(false) // Should not reach here
      } catch (e: any) {
        expect(e.data.suggestions).toBeDefined()
        expect(e.data.suggestions).toContain("groq")
      }
    },
  })
})

test("getProvider returns undefined for nonexistent provider", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const provider = await Provider.getProvider(ProviderID.make("nonexistent"))
      expect(provider).toBeUndefined()
    },
  })
})

test("getProvider returns provider info", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const provider = await Provider.getProvider(ProviderID.make("groq"))
      expect(provider).toBeDefined()
      expect(String(provider?.id)).toBe("groq")
    },
  })
})

test("closest returns undefined when no partial match found", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const result = await Provider.closest(ProviderID.make("groq"), ["nonexistent-xyz-model"])
      expect(result).toBeUndefined()
    },
  })
})

test("closest checks multiple query terms in order", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      // First term won't match, second will
      const result = await Provider.closest(ProviderID.make("groq"), ["nonexistent", "qwen/qwen3.8-27b"])
      expect(result).toBeDefined()
      expect(result?.modelID).toContain("qwen/qwen3.8-27b")
    },
  })
})

test("model limit defaults to zero when not specified", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "no-limit": {
              name: "No Limit Provider",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                model: {
                  name: "Model",
                  tool_call: true,
                  // no limit specified
                },
              },
              options: { apiKey: "test" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("no-limit")].models["model"]
      expect(model.limit.context).toBe(0)
      expect(model.limit.output).toBe(0)
    },
  })
})

test("provider options are deeply merged", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              options: {
                headers: {
                  "X-Custom": "custom-value",
                },
                timeout: 30000,
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      // Custom options should be merged
      expect(providers[ProviderID.make("groq")].options.timeout).toBe(30000)
      expect(providers[ProviderID.make("groq")].options.headers["X-Custom"]).toBe("custom-value")
    },
  })
})

test("custom model inherits npm package from models.dev provider config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            groq: {
              models: {
                "my-custom-model": {
                  name: "My Custom Model",
                  tool_call: true,
                  limit: { context: 8000, output: 2000 },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("groq")].models["my-custom-model"]
      expect(model).toBeDefined()
      expect(model.api.npm).toBe("@ai-sdk/openai-compatible")
    },
  })
})

test("custom model inherits api.url from models.dev provider", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "ax-studio": {
              models: {
                "my-custom-model": {},
                "another-custom-model": {
                  name: "Custom Model",
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("AX_STUDIO_HOST", "http://localhost:18080")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("ax-studio")]).toBeDefined()

      // New model not in database should inherit api.url from provider
      const custom = providers[ProviderID.make("ax-studio")].models["my-custom-model"]
      expect(custom).toBeDefined()
      expect(custom.api.url).toBe("http://localhost:18080/v1")

      // Another new model should also inherit api.url
      const another = providers[ProviderID.make("ax-studio")].models["another-custom-model"]
      expect(another).toBeDefined()
      expect(another.api.url).toBe("http://localhost:18080/v1")
      expect(another.name).toBe("Custom Model")
    },
  })
})

test("OpenAI reasoning models expose supported reasoningEffort variants", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      // GPT-5.4 has reasoning capability
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.capabilities.reasoning).toBe(true)
      expect(model.variants).toBeDefined()
      expect(model.variants).toEqual({
        low: { reasoningEffort: "low" },
        medium: { reasoningEffort: "medium" },
        high: { reasoningEffort: "high" },
      })
    },
  })
})

test("model variants can be disabled via config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              models: {
                "gpt-5.4": {
                  variants: {
                    high: { disabled: true },
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.variants).toBeDefined()
      expect(model.variants!["high"]).toBeUndefined()
      expect(model.variants!["medium"]).toEqual({ reasoningEffort: "medium" })
    },
  })
})

test("model variants can be customized via config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              models: {
                "gpt-5.4": {
                  variants: {
                    high: {
                      reasoningEffort: "high",
                      budgetTokens: 20000,
                    },
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.variants!["high"]).toBeDefined()
      expect(model.variants!["high"].budgetTokens).toBe(20000)
    },
  })
})

test("disabled key is stripped from variant config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              models: {
                "gpt-5.4": {
                  variants: {
                    max: {
                      disabled: false,
                      customField: "test",
                    },
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.variants!["max"]).toBeDefined()
      expect(model.variants!["max"].disabled).toBeUndefined()
      expect(model.variants!["max"].customField).toBe("test")
    },
  })
})

test("all variants can be disabled via config", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              models: {
                "gpt-5.4": {
                  variants: {
                    low: { disabled: true },
                    high: { disabled: true },
                    medium: { disabled: true },
                    max: { disabled: true },
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.variants).toBeDefined()
      expect(Object.keys(model.variants!).length).toBe(0)
    },
  })
})

test("OpenAI variant config merges with generated reasoningEffort", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              models: {
                "gpt-5.4": {
                  variants: {
                    high: {
                      extraOption: "custom-value",
                    },
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.variants!["high"]).toBeDefined()
      expect(model.variants!["high"].reasoningEffort).toBe("high")
      expect(model.variants!["high"].extraOption).toBe("custom-value")
    },
  })
})

test("variants filtered in second pass for database models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            openai: {
              models: {
                "gpt-5.4": {
                  variants: {
                    high: { disabled: true },
                  },
                },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("OPENAI_API_KEY", "test-api-key")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("openai")].models["gpt-5.4"]
      expect(model.variants).toBeDefined()
      expect(model.variants!["high"]).toBeUndefined()
      expect(model.variants!["medium"]).toEqual({ reasoningEffort: "medium" })
    },
  })
})

test("custom model with variants enabled and disabled", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "custom-reasoning": {
              name: "Custom Reasoning Provider",
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: {
                "reasoning-model": {
                  name: "Reasoning Model",
                  tool_call: true,
                  reasoning: true,
                  limit: { context: 128000, output: 16000 },
                  variants: {
                    low: { reasoningEffort: "low" },
                    medium: { reasoningEffort: "medium" },
                    high: { reasoningEffort: "high", disabled: true },
                    custom: { reasoningEffort: "custom", budgetTokens: 5000 },
                  },
                },
              },
              options: { apiKey: "test-key" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("custom-reasoning")].models["reasoning-model"]
      expect(model.variants).toBeDefined()
      // Enabled variants should exist
      expect(model.variants!["low"]).toBeDefined()
      expect(model.variants!["low"].reasoningEffort).toBe("low")
      expect(model.variants!["medium"]).toBeDefined()
      expect(model.variants!["medium"].reasoningEffort).toBe("medium")
      expect(model.variants!["custom"]).toBeDefined()
      expect(model.variants!["custom"].reasoningEffort).toBe("custom")
      expect(model.variants!["custom"].budgetTokens).toBe(5000)
      // Disabled variant should not exist
      expect(model.variants!["high"]).toBeUndefined()
      // disabled key should be stripped from all variants
      expect(model.variants!["low"].disabled).toBeUndefined()
      expect(model.variants!["medium"].disabled).toBeUndefined()
      expect(model.variants!["custom"].disabled).toBeUndefined()
    },
  })
})

test("Google Vertex: retains baseURL for custom proxy", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "vertex-proxy": {
              name: "Vertex Proxy",
              npm: "@ai-sdk/google-vertex",
              api: "https://my-proxy.com/v1",
              env: ["GOOGLE_APPLICATION_CREDENTIALS"], // Mock env var requirement
              models: {
                "gemini-3.8-flash": {
                  name: "Gemini 3.8 Flash",
                  tool_call: true,
                },
              },
              options: {
                project: "test-project",
                location: "us-central1",
                baseURL: "https://my-proxy.com/v1", // Should be retained
              },
            },
          },
        }),
      )
    },
  })

  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GOOGLE_APPLICATION_CREDENTIALS", "test-creds")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("vertex-proxy")]).toBeDefined()
      expect(providers[ProviderID.make("vertex-proxy")].options.baseURL).toBe("https://my-proxy.com/v1")
    },
  })
})

test("Google Vertex: supports OpenAI compatible models", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "vertex-openai": {
              name: "Vertex OpenAI",
              npm: "@ai-sdk/google-vertex",
              env: ["GOOGLE_APPLICATION_CREDENTIALS"],
              models: {
                "gpt-4": {
                  name: "GPT-4",
                  provider: {
                    npm: "@ai-sdk/openai-compatible",
                    api: "https://api.openai.com/v1",
                  },
                },
              },
              options: {
                project: "test-project",
                location: "us-central1",
              },
            },
          },
        }),
      )
    },
  })

  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GOOGLE_APPLICATION_CREDENTIALS", "test-creds")
    },
    fn: async () => {
      const providers = await Provider.list()
      const model = providers[ProviderID.make("vertex-openai")].models["gpt-4"]

      expect(model).toBeDefined()
      expect(model.api.npm).toBe("@ai-sdk/openai-compatible")
    },
  })
})

test("cloudflare-ai-gateway loads with env variables", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("CLOUDFLARE_ACCOUNT_ID", "test-account")
      Env.set("CLOUDFLARE_GATEWAY_ID", "test-gateway")
      Env.set("CLOUDFLARE_API_TOKEN", "test-token")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("cloudflare-ai-gateway")]).toBeDefined()
    },
  })
})

test("cloudflare-ai-gateway forwards config metadata options", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "cloudflare-ai-gateway": {
              options: {
                metadata: { invoked_by: "test", project: "opencode" },
              },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("CLOUDFLARE_ACCOUNT_ID", "test-account")
      Env.set("CLOUDFLARE_GATEWAY_ID", "test-gateway")
      Env.set("CLOUDFLARE_API_TOKEN", "test-token")
    },
    fn: async () => {
      const providers = await Provider.list()
      expect(providers[ProviderID.make("cloudflare-ai-gateway")]).toBeDefined()
      expect(providers[ProviderID.make("cloudflare-ai-gateway")].options.metadata).toEqual({
        invoked_by: "test",
        project: "opencode",
      })
    },
  })
})

test("getSmallModel requires explicit configuration: skips embedding lanes on a custom-api gateway", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          provider: {
            "127-0-0-1": {
              management: "custom-api",
              name: "127.0.0.1",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:8080/v1",
              env: [],
              models: {
                "text-embedding-3-small": {
                  id: "text-embedding-3-small",
                  name: "text-embedding-3-small",
                  tool_call: true,
                  limit: { context: 8_192, output: 8_192 },
                },
                "deepseek-v4-pro": {
                  id: "deepseek-v4-pro",
                  name: "DeepSeek V4 Pro",
                  tool_call: true,
                  limit: { context: 128_000, output: 16_384 },
                },
              },
              options: { baseURL: "http://127.0.0.1:8080/v1" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("127-0-0-1"))).resolves.toBeUndefined()
    },
  })
})

test("defaultModel preserves the exact pin when the configured model's provider is disabled", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          model: "alibaba-token-plan/qwen3.8-max",
          disabled_providers: ["alibaba-token-plan"],
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      const model = await Provider.defaultModel()
      expect(String(model.providerID)).toBe("alibaba-token-plan")
      expect(String(model.modelID)).toBe("qwen3.8-max")
    },
  })
})

test("defaultModel does not relocate a recent model to another provider", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  const statePath = path.join(Global.Path.state, "model.json")
  const previousState = await fs.readFile(statePath, "utf-8").catch(() => undefined)
  await fs.writeFile(
    statePath,
    JSON.stringify({
      recent: [{ providerID: "deepseek", modelID: "deepseek-v4-pro" }],
    }),
  )
  try {
    await using tmp = await tmpdir({
      init: async (dir) => {
        await fs.writeFile(
          path.join(dir, "ax-code.json"),
          JSON.stringify({
            $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
            disabled_providers: ["deepseek"],
            provider: {
              "127-0-0-1": {
                management: "custom-api",
                name: "127.0.0.1",
                npm: "@ai-sdk/openai-compatible",
                api: "http://127.0.0.1:8080/v1",
                env: [],
                models: {
                  "glm-5.3": {
                    id: "glm-5.3",
                    name: "GLM 5.3",
                    tool_call: true,
                    limit: { context: 128_000, output: 16_384 },
                  },
                  "deepseek-v4-pro": {
                    id: "deepseek-v4-pro",
                    name: "DeepSeek V4 Pro",
                    tool_call: true,
                    limit: { context: 128_000, output: 16_384 },
                  },
                },
                options: { baseURL: "http://127.0.0.1:8080/v1" },
              },
            },
          }),
        )
      },
    })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const model = await Provider.defaultModel()
        expect(String(model.providerID)).toBe("deepseek")
        expect(String(model.modelID)).toBe("deepseek-v4-pro")
      },
    })
  } finally {
    if (previousState === undefined) await fs.rm(statePath, { force: true })
    else await fs.writeFile(statePath, previousState)
  }
})

test("defaultModel does not relocate a configured model to another provider", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          model: "deepseek/deepseek-v4-pro",
          disabled_providers: ["deepseek"],
          provider: {
            "127-0-0-1": {
              management: "custom-api",
              name: "127.0.0.1",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:8080/v1",
              env: [],
              models: {
                "glm-5.3": {
                  id: "glm-5.3",
                  name: "GLM 5.3",
                  tool_call: true,
                  limit: { context: 128_000, output: 16_384 },
                },
                "deepseek-v4-pro": {
                  id: "deepseek-v4-pro",
                  name: "DeepSeek V4 Pro",
                  tool_call: true,
                  limit: { context: 128_000, output: 16_384 },
                },
              },
              options: { baseURL: "http://127.0.0.1:8080/v1" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      const model = await Provider.defaultModel()
      expect(String(model.providerID)).toBe("deepseek")
      expect(String(model.modelID)).toBe("deepseek-v4-pro")

      await expect(Provider.getModel(model.providerID, model.modelID)).rejects.toBeInstanceOf(
        Provider.ModelNotFoundError,
      )
    },
  })
})

test("getSmallModel rejects unavailable explicit configuration: skips a same-ID model on the current provider that cannot drive the agent loop", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          small_model: "openai/text-only",
          disabled_providers: ["openai"],
          provider: {
            gateway: {
              management: "custom-api",
              name: "Gateway",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:8080/v1",
              env: [],
              models: {
                "text-only": {
                  id: "text-only",
                  name: "Text Only",
                  tool_call: false,
                  limit: { context: 128_000, output: 16_384 },
                },
                "tool-model": {
                  id: "tool-model",
                  name: "Tool Model",
                  tool_call: true,
                  limit: { context: 128_000, output: 16_384 },
                },
              },
              options: { baseURL: "http://127.0.0.1:8080/v1" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("gateway"))).rejects.toThrow()
    },
  })
})

test("getSmallModel rejects unavailable explicit configuration: follows small_model to the connected provider serving the same SKU", async () => {
  vi.stubEnv("AX_CODE_TRUST_PROJECT_CONFIG", "1")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await fs.writeFile(
        path.join(dir, "ax-code.json"),
        JSON.stringify({
          $schema: "https://raw.githubusercontent.com/defai-digital/ax-code/main/packages/ax-code/config.schema.json",
          small_model: "deepseek/deepseek-v4-pro",
          disabled_providers: ["deepseek"],
          provider: {
            "127-0-0-1": {
              management: "custom-api",
              name: "127.0.0.1",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:8080/v1",
              env: [],
              models: {
                "deepseek-v4-pro": {
                  id: "deepseek-v4-pro",
                  name: "DeepSeek V4 Pro",
                  tool_call: true,
                  limit: { context: 128_000, output: 16_384 },
                },
              },
              options: { baseURL: "http://127.0.0.1:8080/v1" },
            },
          },
        }),
      )
    },
  })
  await Instance.provide({
    directory: tmp.path,
    init: async () => {
      Env.set("GROQ_API_KEY", "test-api-key")
    },
    fn: async () => {
      await expect(Provider.getSmallModel(ProviderID.make("groq"))).rejects.toThrow()
    },
  })
})

test.each([false, true])(
  "getSmallModel only selects a Codex mini with an explicit override (override=%s)",
  async (override) => {
    const loader = vi.spyOn(CUSTOM_LOADERS, "codex-cli").mockResolvedValue({ autoload: true })
    try {
      await using tmp = await tmpdir({
        config: {
          enabled_providers: ["codex-cli"],
          ...(override ? { small_model: "codex-cli/gpt-5.4-mini" } : {}),
          provider: {
            "codex-cli": {
              models: {
                "gpt-5.4-mini": {
                  name: "GPT Mini",
                  family: "gpt-mini",
                  tool_call: true,
                  limit: { context: 100000, output: 16000 },
                },
              },
            },
          },
        },
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          expect(await Provider.getModel(ProviderID.make("codex-cli"), ModelID.make("gpt-5.4-mini"))).toBeDefined()
          expect((await Provider.getSmallModel(ProviderID.make("codex-cli")))?.id).toBe(
            override ? "gpt-5.4-mini" : undefined,
          )
        },
      })
    } finally {
      loader.mockRestore()
    }
  },
)

// --- Validated deprecated-model override -----------------------------------
//
// models.dev can mark an ax-code-validated plan model as deprecated. The
// runtime keeps a small explicit allow-list visible (see model-support.ts) and
// everything else still follows the upstream status. These fixtures exercise
// that decision without depending on today's upstream data.

type ProviderList = Awaited<ReturnType<typeof Provider.list>>
type ProviderSnapshot = Awaited<ReturnType<typeof Provider.snapshot>>

function deprecatedCatalogModel(id: string, status: "active" | "deprecated" = "deprecated") {
  return {
    id,
    name: id,
    release_date: "2026-01-01",
    attachment: false,
    reasoning: false,
    tool_call: true,
    limit: { context: 200_000, output: 8_192 },
    modalities: { input: ["text"], output: ["text"] },
    status,
  }
}

async function withModelsCatalog(
  fixture: Record<string, unknown>,
  init: () => Promise<void>,
  fn: (providers: ProviderList, snapshot: ProviderSnapshot) => Promise<void>,
  config?: Partial<Config.Info>,
) {
  await using tmp = await tmpdir({
    config,
    init: async (dir) => {
      await fs.writeFile(path.join(dir, "models-fixture.json"), JSON.stringify(fixture))
    },
  })
  vi.stubEnv("AX_CODE_MODELS_PATH", path.join(tmp.path, "models-fixture.json"))
  ModelsDev.Data.reset()
  try {
    await Instance.provide({
      directory: tmp.path,
      init,
      fn: async () => {
        const providers = await Provider.list()
        const snapshot = await Provider.snapshot()
        await fn(providers, snapshot)
      },
    })
  } finally {
    ModelsDev.Data.reset()
  }
}

test.each([
  {
    providerID: "minimax-coding-plan",
    name: "MiniMax Token Plan",
    envKey: "MINIMAX_TOKEN_PLAN_API_KEY",
    api: "https://api.minimax.io/anthropic/v1",
  },
  {
    providerID: "minimax-cn-coding-plan",
    name: "MiniMax Token Plan (China)",
    envKey: "MINIMAX_TOKEN_PLAN_CN_API_KEY",
    api: "https://api.minimaxi.com/anthropic/v1",
  },
])(
  "keeps validated $providerID/MiniMax-M3 visible when upstream marks it deprecated",
  async ({ providerID, name, envKey, api }) => {
    await withModelsCatalog(
      {
        [providerID]: {
          id: providerID,
          name,
          env: [envKey],
          npm: "@ai-sdk/anthropic",
          api,
          models: { "MiniMax-M3": deprecatedCatalogModel("MiniMax-M3") },
        },
      },
      async () => Env.set(envKey, `test-${providerID}`),
      async (providers) => {
        const model = providers[ProviderID.make(providerID)]?.models[ModelID.make("MiniMax-M3")]
        expect(model).toBeDefined()
        expect(model?.api.url).toBe(api)
        expect(model?.api.npm).toBe("@ai-sdk/anthropic")
        // The TUI picker keeps models whose status is not "deprecated"
        // (src/cli/tui/component/dialog-model.tsx:143), so an override that
        // stays deprecated would still be hidden there.
        expect(model?.status).toBe("active")
        expect(model?.status !== "deprecated").toBe(true)
      },
    )
  },
)

test("keeps validated kimi-cloud-plan/kimi-k2.7-code visible when upstream marks it deprecated", async () => {
  await withModelsCatalog(
    {
      "kimi-cloud-plan": {
        id: "kimi-cloud-plan",
        name: "Kimi Cloud Plan",
        env: ["KIMI_CLOUD_PLAN_API_KEY"],
        npm: "@ai-sdk/openai-compatible",
        api: "https://api.moonshot.ai/v1",
        models: { "kimi-k2.7-code": deprecatedCatalogModel("kimi-k2.7-code") },
      },
    },
    async () => Env.set("KIMI_CLOUD_PLAN_API_KEY", "test-kimi-cloud-plan"),
    async (providers) => {
      const model = providers[ProviderID.make("kimi-cloud-plan")]?.models[ModelID.make("kimi-k2.7-code")]
      expect(model).toBeDefined()
      expect(model?.api.url).toBe("https://api.moonshot.ai/v1")
      // Kept by the TUI picker's `status !== "deprecated"` filter
      // (src/cli/tui/component/dialog-model.tsx:143).
      expect(model?.status).toBe("active")
    },
  )
})

test("still excludes deprecated models outside the validated set", async () => {
  await withModelsCatalog(
    {
      openai: {
        id: "openai",
        name: "OpenAI",
        env: ["OPENAI_API_KEY"],
        npm: "@ai-sdk/openai",
        models: {
          "gpt-5.1": deprecatedCatalogModel("gpt-5.1"),
          "gpt-5.4": deprecatedCatalogModel("gpt-5.4", "active"),
        },
      },
    },
    async () => Env.set("OPENAI_API_KEY", "test-openai"),
    async (providers, snapshot) => {
      expect(providers[ProviderID.make("openai")]?.models[ModelID.make("gpt-5.1")]).toBeUndefined()
      const active = providers[ProviderID.make("openai")]?.models[ModelID.make("gpt-5.4")]
      expect(active).toBeDefined()
      // Models outside the override set keep their upstream status untouched.
      expect(active?.status).toBe("active")
      expect(snapshot.exclusions).toContainEqual({
        providerID: "openai",
        modelID: "gpt-5.1",
        reason: "deprecated-model",
      })
    },
  )
})

test("deprecated-model override does not bypass the configured blacklist", async () => {
  await withModelsCatalog(
    {
      "minimax-coding-plan": {
        id: "minimax-coding-plan",
        name: "MiniMax Token Plan",
        env: ["MINIMAX_TOKEN_PLAN_API_KEY"],
        npm: "@ai-sdk/anthropic",
        api: "https://api.minimax.io/anthropic/v1",
        models: { "MiniMax-M3": deprecatedCatalogModel("MiniMax-M3") },
      },
    },
    async () => Env.set("MINIMAX_TOKEN_PLAN_API_KEY", "test-minimax-blacklist"),
    async (providers, snapshot) => {
      expect(providers[ProviderID.make("minimax-coding-plan")]?.models[ModelID.make("MiniMax-M3")]).toBeUndefined()
      expect(snapshot.exclusions).toContainEqual({
        providerID: "minimax-coding-plan",
        modelID: "MiniMax-M3",
        reason: "configured-blacklist",
      })
    },
    {
      provider: {
        "minimax-coding-plan": {
          options: { apiKey: "test-minimax-blacklist" },
          blacklist: ["MiniMax-M3"],
        },
      },
    },
  )
})

test.each([
  {
    providerID: "minimax-coding-plan",
    upstreamID: "MiniMax-M3",
    name: "MiniMax Token Plan",
    envKey: "MINIMAX_TOKEN_PLAN_API_KEY",
    api: "https://api.minimax.io/anthropic/v1",
  },
  {
    providerID: "kimi-cloud-plan",
    upstreamID: "kimi-k2.7-code",
    name: "Kimi Cloud Plan",
    envKey: "KIMI_CLOUD_PLAN_API_KEY",
    api: "https://api.moonshot.ai/v1",
  },
])(
  "keeps a deprecated alias of a validated $providerID model selectable",
  async ({ providerID, upstreamID, name, envKey, api }) => {
    await withModelsCatalog(
      {
        [providerID]: {
          id: providerID,
          name,
          env: [envKey],
          npm: "@ai-sdk/openai-compatible",
          api,
          models: { [upstreamID]: deprecatedCatalogModel(upstreamID) },
        },
      },
      async () => Env.set(envKey, `test-${providerID}-alias`),
      async (providers) => {
        const alias = providers[ProviderID.make(providerID)]?.models[ModelID.make("fast")]
        expect(alias).toBeDefined()
        // The alias inherits the upstream `deprecated` row; the override must
        // match its canonical id and expose it as active, exactly like the
        // picker's `status !== "deprecated"` filter expects.
        expect(alias?.status).toBe("active")
        expect(alias?.api.id).toBe(upstreamID)
        const resolved = await Provider.getModel(ProviderID.make(providerID), ModelID.make("fast"))
        expect(resolved.id).toBe("fast")
        expect(resolved.api.id).toBe(upstreamID)
      },
      {
        provider: {
          [providerID]: {
            options: { apiKey: `test-${providerID}-alias` },
            models: { fast: { id: upstreamID } },
          },
        },
      },
    )
  },
)

test("a configured alias cannot transfer the deprecation exception to another model", async () => {
  const providerID = "minimax-coding-plan"
  const aliasID = "MiniMax-M3"
  const targetID = "MiniMax-M2.7"
  await withModelsCatalog(
    {
      [providerID]: {
        id: providerID,
        name: "MiniMax Token Plan",
        env: ["MINIMAX_TOKEN_PLAN_API_KEY"],
        npm: "@ai-sdk/anthropic",
        api: "https://api.minimax.io/anthropic/v1",
        models: {
          [aliasID]: deprecatedCatalogModel(aliasID),
          [targetID]: deprecatedCatalogModel(targetID),
        },
      },
    },
    async () => Env.set("MINIMAX_TOKEN_PLAN_API_KEY", "test-minimax-remap"),
    async (providers, snapshot) => {
      expect(providers[ProviderID.make(providerID)]?.models[ModelID.make(aliasID)]).toBeUndefined()
      expect(snapshot.exclusions).toContainEqual(
        expect.objectContaining({
          providerID,
          modelID: aliasID,
          reason: "deprecated-model",
        }),
      )
    },
    {
      provider: {
        [providerID]: {
          models: { [aliasID]: { id: targetID } },
        },
      },
    },
  )
})

test("blacklisting a validated deprecated alias still excludes it", async () => {
  await withModelsCatalog(
    {
      "minimax-coding-plan": {
        id: "minimax-coding-plan",
        name: "MiniMax Token Plan",
        env: ["MINIMAX_TOKEN_PLAN_API_KEY"],
        npm: "@ai-sdk/anthropic",
        api: "https://api.minimax.io/anthropic/v1",
        models: { "MiniMax-M3": deprecatedCatalogModel("MiniMax-M3") },
      },
    },
    async () => Env.set("MINIMAX_TOKEN_PLAN_API_KEY", "test-minimax-alias-blacklist"),
    async (providers, snapshot) => {
      expect(providers[ProviderID.make("minimax-coding-plan")]?.models[ModelID.make("fast")]).toBeUndefined()
      // The alias key, not the upstream id, is what the blacklist matches.
      expect(snapshot.exclusions).toContainEqual({
        providerID: "minimax-coding-plan",
        modelID: "fast",
        reason: "configured-blacklist",
      })
    },
    {
      provider: {
        "minimax-coding-plan": {
          options: { apiKey: "test-minimax-alias-blacklist" },
          blacklist: ["fast"],
          models: { fast: { id: "MiniMax-M3" } },
        },
      },
    },
  )
})
