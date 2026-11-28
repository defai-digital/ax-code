import { createRoot } from "solid-js"
import os from "node:os"
import { afterEach, expect, test, vi } from "vitest"
import { DialogModel } from "../../../src/cli/tui/component/dialog-model"
import type { AxEngineDownloadOffer } from "../../../src/cli/tui/component/dialog-ax-engine-download"
import type { DialogSelectProps } from "../../../src/cli/tui/ui/dialog-select"

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  replace: vi.fn(),
  set: vi.fn(),
  offer: vi.fn<(sdk: unknown, modelID: string) => Promise<AxEngineDownloadOffer | undefined>>(),
  favorites: [] as { providerID: string; modelID: string }[],
  recents: [] as { providerID: string; modelID: string }[],
  options: [] as DialogSelectProps<{ providerID: string; modelID: string }>["options"],
}))

vi.mock("@tui/context/language", () => ({ useLanguage: () => ({ t: (key: string) => key }) }))
vi.mock("@tui/context/local", () => ({
  useLocal: () => ({
    model: { favorite: () => mocks.favorites, recent: () => mocks.recents, current: () => undefined, set: mocks.set },
  }),
}))
vi.mock("@tui/context/sync", () => ({
  useSync: () => ({
    data: {
      provider: [
        {
          id: "ax-engine",
          name: "AX Engine",
          models: {
            local: { id: "local", name: "Local" },
            large: { id: "large", name: "Large", options: { minMemoryBytes: 192 * 1024 ** 3 } },
          },
        },
        {
          id: "openai",
          name: "OpenAI",
          models: {
            cloud: { id: "cloud", name: "Cloud" },
            retired: { id: "retired", name: "Retired", status: "deprecated" },
          },
        },
      ],
    },
  }),
}))
vi.mock("@tui/context/keybind", () => ({ useKeybind: () => ({ all: {} }) }))
vi.mock("@tui/context/theme", () => ({ useTheme: () => ({ theme: {} }) }))
vi.mock("@tui/context/sdk", () => ({ useSDK: () => ({}) }))
vi.mock("@tui/ui/toast", () => ({ useToast: () => ({}) }))
vi.mock("@tui/ui/dialog", () => ({ useDialog: () => ({ clear: mocks.clear, replace: mocks.replace }) }))
vi.mock("@tui/ui/dialog-select", () => ({
  DialogSelect: (props: DialogSelectProps<{ providerID: string; modelID: string }>) => {
    mocks.options = props.options
  },
}))
vi.mock("@tui/component/provider-state", () => ({ useConnected: () => () => true }))
vi.mock("@tui/component/dialog-provider", () => ({ createDialogProviderOptions: () => () => [] }))
vi.mock("@tui/component/dialog-ax-engine-download", () => ({
  DialogAxEngineDownload: () => undefined,
  fetchAxEngineDownloadOffer: mocks.offer,
  fetchAxEngineModelAnnotations: async () => new Map(),
}))

const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  mocks.favorites = []
  mocks.recents = []
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

function mount() {
  vi.stubGlobal("React", {
    createElement: (component: (props: unknown) => unknown, props: unknown) => component(props),
  })
  return createRoot((dispose) => {
    disposers.push(dispose)
    DialogModel({})
    return {
      dispose,
      select(modelID: string) {
        const option = mocks.options.find((option) => option.value.modelID === modelID)!
        option.onSelect!({} as Parameters<NonNullable<typeof option.onSelect>>[0])
      },
    }
  })
}

test("ignores an AX Engine download offer after the model picker closes", async () => {
  const pending = Promise.withResolvers<AxEngineDownloadOffer | undefined>()
  mocks.offer.mockReturnValue(pending.promise)
  const picker = mount()

  picker.select("local")
  picker.dispose()
  pending.resolve({ modelID: "local", name: "Local", quantization: "4-bit", hfRepo: "test/local", requiredGiB: 4 })

  await Promise.resolve()
  await Promise.resolve()
  expect(mocks.replace).not.toHaveBeenCalled()
  expect(mocks.set).not.toHaveBeenCalled()
})

test("keeps a newer model selection when an earlier AX Engine lookup fails", async () => {
  const pending = Promise.withResolvers<AxEngineDownloadOffer | undefined>()
  mocks.offer.mockReturnValue(pending.promise)
  const picker = mount()

  picker.select("local")
  picker.select("cloud")
  pending.reject(new Error("catalog unavailable"))

  await Promise.resolve()
  await Promise.resolve()
  expect(mocks.clear).toHaveBeenCalledOnce()
  expect(mocks.set).toHaveBeenCalledExactlyOnceWith({ providerID: "openai", modelID: "cloud" }, { recent: true })
})

test("shows a disabled AX Engine model with its memory requirement", () => {
  const memory = vi.spyOn(os, "totalmem").mockReturnValue(64 * 1024 ** 3)
  try {
    mount()
  } finally {
    memory.mockRestore()
  }
  expect(mocks.options.find((option) => option.value.modelID === "large")).toMatchObject({
    description: "requires 192GB unified memory",
    disabled: true,
  })
})

test.each(["favorites", "recents"] as const)("omits a retired model from the catalog and %s", (shortcut) => {
  mocks[shortcut] = [{ providerID: "openai", modelID: "retired" }]
  mount()
  expect(mocks.options.map((option) => option.value.modelID)).not.toContain("retired")
})
