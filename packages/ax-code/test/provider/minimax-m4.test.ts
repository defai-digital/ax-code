import { describe, expect, test } from "vitest"
import { defaultContextWindow } from "../../src/provider/context-defaults"
import { isModelSupportedForProvider } from "../../src/provider/model-support"
import { Provider } from "../../src/provider/provider"
import { ProviderTransform as T } from "../../src/provider/transform"
import { ProviderID } from "../../src/provider/schema"
import { Instance } from "../../src/project/instance"
import { Env } from "../../src/env"
import { tmpdir } from "../fixture/fixture"

const model = (providerID: string, id: string, url: string, npm: string): any => ({
  id,
  providerID,
  name: id,
  api: { id, url, npm },
  capabilities: {
    reasoning: true,
    toolcall: true,
    temperature: false,
    attachment: true,
    input: { text: true, audio: false, image: true, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
  limit: { context: 1_000_000, output: 262_144 },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-03",
  family: "minimax-m",
})
const official = (id: string) => model("minimax", id, "https://api.minimax.io/anthropic/v1", "@ai-sdk/anthropic")
const router = (id: string) =>
  model("defai-01-ax-trust-com", id, "https://defai-01.ax-trust.com/v1", "@ai-sdk/openai-compatible")

describe("MiniMax M4", () => {
  test("is selectable on the first-party providers and token plans", () => {
    for (const providerID of ["minimax", "minimax-cn", "minimax-coding-plan", "minimax-cn-coding-plan"])
      expect(isModelSupportedForProvider(providerID, "MiniMax-M4"), providerID).toBe(true)
  })

  test("exposes effort variants on the Anthropic route, with no disabled-thinking variant", () => {
    // output_config.effort accepts low/medium/high/xhigh/max; the AI SDK's
    // anthropic effort enum stops at max, so xhigh is not offered.
    expect(T.variants(official("MiniMax-M4"))).toEqual({
      low: { effort: "low" },
      medium: { effort: "medium" },
      high: { effort: "high" },
      max: { effort: "max" },
      deep: { effort: "max" },
    })
  })

  test("keeps gateway OpenAI-compatible deployments on generic handling", () => {
    // Only the first-party Anthropic route documents output_config.effort.
    expect(T.variants(router("MiniMax-M4"))).toEqual({})
  })

  test("auxiliary calls take the cheapest thinking depth", () => {
    // Thinking cannot be disabled on M4 and the server default is max, so
    // title/summary calls would otherwise pay for a full reasoning pass.
    expect(T.smallOptions(official("MiniMax-M4"))).toEqual({ effort: "low" })
  })

  test("never sends the rejected disabled-thinking shape", () => {
    const m = official("MiniMax-M4")
    expect(T.sanitizeOptions(m, { thinking: { type: "disabled" } })).toEqual({})
    // reasoning.effort=none maps to disabled thinking and 400s the same way.
    expect(T.sanitizeOptions(m, { effort: "none" })).toEqual({})
    // Configured efforts pass through untouched.
    expect(T.sanitizeOptions(m, { effort: "high" })).toEqual({ effort: "high" })
  })

  test("sends no thinking field by default (always-on server side)", () => {
    expect(T.options({ model: official("MiniMax-M4"), sessionID: "s" })).toEqual({})
  })

  test("keeps the catalog 1M window instead of the M3 vendor clamp", () => {
    // The 512k default is MiniMax Code's M3-family shipping default; M4
    // documents a 1M window with no smaller vendor default.
    expect(defaultContextWindow(official("MiniMax-M4"))).toBeUndefined()
    expect(defaultContextWindow(router("minimax-m4"))).toBeUndefined()
  })

  test("lists MiniMax-M4 with effort variants on the first-party provider", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      init: async () => {
        Env.set("MINIMAX_API_KEY", "test-minimax-key")
      },
      fn: async () => {
        const providers = await Provider.list()
        const m4 = providers[ProviderID.make("minimax")]?.models["MiniMax-M4"]
        expect(m4).toBeDefined()
        expect(m4.limit.context).toBe(1_000_000)
        expect(m4.variants).toEqual({
          low: { effort: "low" },
          medium: { effort: "medium" },
          high: { effort: "high" },
          max: { effort: "max" },
          deep: { effort: "max" },
        })
      },
    })
  })
})
