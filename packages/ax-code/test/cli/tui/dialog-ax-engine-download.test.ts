import { createRoot } from "solid-js"
import { afterEach, expect, test, vi, type Mock } from "vitest"
import { DialogAxEngineDownload } from "../../../src/cli/tui/component/dialog-ax-engine-download"
import type { DialogSelectProps } from "../../../src/cli/tui/ui/dialog-select"

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), select: undefined as DialogSelectProps<string> | undefined }))

vi.mock("@tui/context/language", () => ({ useLanguage: () => ({ t: (key: string) => key }) }))
vi.mock("@tui/context/ax-engine-downloads", () => ({ useAxEngineDownloads: () => ({ refresh: mocks.refresh }) }))
vi.mock("@tui/ui/dialog-select", () => ({
  DialogSelect: (props: DialogSelectProps<string>) => {
    mocks.select = props
  },
}))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function withOffer(
  run: (offer: {
    dismiss: () => void
    clear: Mock<() => void>
    apply: Mock
    fetch: Mock<typeof globalThis.fetch>
    show: Mock
    start: () => Promise<void>
  }) => Promise<void>,
) {
  vi.stubGlobal("React", {
    createElement: (component: (props: unknown) => unknown, props: unknown) => component(props),
  })
  const fetch = vi.fn<typeof globalThis.fetch>()
  const apply = vi.fn()
  const show = vi.fn()
  await createRoot(async (dispose) => {
    const clear = vi.fn(dispose)
    try {
      type Props = Parameters<typeof DialogAxEngineDownload>[0]
      DialogAxEngineDownload({
        offer: { modelID: "local", name: "Local", quantization: "4-bit", hfRepo: "test/local", requiredGiB: 4 },
        sdk: { url: "http://127.0.0.1:4096", directory: "/project", fetch } as unknown as Props["sdk"],
        toast: { show } as unknown as Props["toast"],
        onApplySelection: apply,
      })
      const select = mocks.select!.options.find((option) => option.value === "download")!.onSelect!
      const start = () => Promise.resolve(select({ clear } as unknown as Parameters<typeof select>[0]))
      await run({ dismiss: dispose, clear, apply, fetch, show, start })
    } finally {
      dispose()
    }
  })
}

test("finishes the download without applying the model after dismissal", async () => {
  await withOffer(async ({ dismiss, clear, apply, fetch, start }) => {
    const pending = Promise.withResolvers<Response>()
    fetch.mockReturnValue(pending.promise)
    const request = start()
    dismiss()
    pending.resolve(new Response(null, { status: 202 }))

    await request
    expect(apply).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })
})

test("applies the model and closes the current offer when the download starts", async () => {
  await withOffer(async ({ clear, apply, fetch, start }) => {
    const pending = Promise.withResolvers<Response>()
    fetch.mockReturnValue(pending.promise)
    const request = start()
    expect(clear).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    pending.resolve(new Response(null, { status: 202 }))

    await request
    expect(apply).toHaveBeenCalledOnce()
    expect(clear).toHaveBeenCalledOnce()
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })
})

test.each([false, true])("reports a failed start without applying the model (dismissed: %s)", async (dismissed) => {
  await withOffer(async ({ dismiss, clear, apply, fetch, show, start }) => {
    const pending = Promise.withResolvers<Response>()
    fetch.mockReturnValue(pending.promise)
    const request = start()
    if (dismissed) dismiss()
    pending.resolve(new Response("Download could not start", { status: 503 }))

    await request
    expect(apply).not.toHaveBeenCalled()
    expect(clear).toHaveBeenCalledTimes(dismissed ? 0 : 1)
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(show).toHaveBeenCalledExactlyOnceWith({ variant: "error", message: "Download could not start" })
  })
})
