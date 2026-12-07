import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { storePath } from "@solidjs/signals"
import { createRoot, createSignal, flush } from "solid-js"
import { createStore } from "solid-js"
import { PromptHistoryProvider, type usePromptHistory } from "../../../src/cli/tui/component/prompt/history"
import type { PromptInfo } from "../../../src/cli/tui/component/prompt/prompt-info"

vi.mock("solid-js", async () => await import("ax-tui/solid/runtime"))
vi.mock("../../../src/cli/tui/context/helper", () => ({
  createSimpleContext: (input: { init: () => unknown }) => ({ provider: input.init }),
}))

const mocked = vi.hoisted(() => ({
  directory: (): string => "/project-a",
  fetch: vi.fn<typeof fetch>(),
  startup: undefined as (() => void | Promise<void>) | undefined,
}))
vi.mock("@tui/context/sdk", () => ({
  useSDK: () => ({
    url: "http://localhost:4096",
    get directory() {
      return mocked.directory()
    },
    fetch: mocked.fetch,
  }),
}))
vi.mock("../../../src/cli/tui/ui/toast", () => ({ useToast: () => ({ show: vi.fn() }) }))
vi.mock("@tui/util/startup-task", () => ({
  scheduleDeferredStartupTask: (task: () => void | Promise<void>) => {
    mocked.startup = task
    return () => {}
  },
}))

const disposals: (() => void)[] = []
const entry = (input: string): PromptInfo => ({ input, parts: [], mode: "normal" })

beforeEach(() => {
  mocked.fetch.mockReset().mockResolvedValue(Response.json([]))
  mocked.startup = undefined
})
afterEach(async () => {
  for (const dispose of disposals.splice(0)) dispose()
  // Drain completed POST queues before the next test replaces the fetch mock.
  await new Promise<void>((resolve) => setImmediate(resolve))
})

function setup() {
  return createRoot((dispose) => {
    disposals.push(dispose)
    const [directory, setDirectory] = createSignal("/project-a")
    mocked.directory = directory
    const history = PromptHistoryProvider({}) as unknown as ReturnType<typeof usePromptHistory>
    flush()
    return {
      history,
      setDirectory: (value: string) => {
        setDirectory(value)
        flush()
        flush()
      },
    }
  })
}

describe("prompt history recall", () => {
  test("starts at the latest prompt after a recalled draft is cleared with Escape", () => {
    const { history } = setup()
    history.append(entry("older prompt"))
    history.append(entry("latest prompt"))
    expect(history.move(-1, "")?.input).toBe("latest prompt")
    // Double Escape clears the composer without submitting another entry.
    expect(history.move(-1, "")?.input).toBe("latest prompt")
  })

  test("keeps ordinary Up/Down traversal and protects edited drafts", () => {
    const { history } = setup()
    history.append(entry("older prompt"))
    history.append(entry("latest prompt"))
    expect(history.move(-1, "")?.input).toBe("latest prompt")
    expect(history.move(-1, "edited prompt")).toBeUndefined()
    expect(history.move(-1, "latest prompt")?.input).toBe("older prompt")
    expect(history.move(1, "older prompt")?.input).toBe("latest prompt")
    expect(history.move(1, "latest prompt")?.input).toBe("")
  })

  test("editing a recalled prompt cannot change the saved input or nested parts", () => {
    const { history } = setup()
    const original: PromptInfo = {
      input: "original prompt",
      mode: "normal",
      parts: [{ type: "text", text: "original attachment", source: { text: { start: 0, end: 8, value: "original" } } }],
    }
    history.append(original)
    const [composer, setComposer] = createStore({ prompt: history.move(-1, "")! })
    setComposer(storePath("prompt", "input", "edited prompt"))
    flush()
    setComposer(storePath("prompt", "parts", 0, { type: "text", text: "edited attachment" }))
    flush()
    expect(composer.prompt.input).toBe("edited prompt")
    expect(history.move(-1, "")).toEqual(original)
  })

  test("saves submitted parts from a Solid store before clearing the composer", () => {
    const { history } = setup()
    const original: PromptInfo = {
      input: "draft with attachment",
      mode: "normal",
      parts: [{ type: "text", text: "attachment" }],
    }
    const [composer, setComposer] = createStore({ prompt: original })

    history.append({ ...composer.prompt, mode: "normal" })
    setComposer(storePath("prompt", { input: "", parts: [] }))
    flush()

    expect(history.move(-1, "")).toEqual(original)
  })

  test("consecutive duplicate submissions are recalled once, matching persisted history", () => {
    const { history } = setup()
    history.append(entry("older prompt"))
    history.append(entry("latest prompt"))
    history.append(entry("latest prompt"))
    expect(history.move(-1, "")?.input).toBe("latest prompt")
    expect(history.move(-1, "latest prompt")?.input).toBe("older prompt")
  })

  test("duplicate detection preserves prompts with different modes or attachment parts", () => {
    const { history } = setup()
    history.append(entry("same prompt"))
    history.append({ ...entry("same prompt"), mode: "shell" })
    history.append({ ...entry("same prompt"), parts: [{ type: "text", text: "attachment" }] })
    expect(history.move(-1, "")?.parts).toEqual([{ type: "text", text: "attachment" }])
    expect(history.move(-1, "same prompt")?.mode).toBe("shell")
    expect(history.move(-1, "same prompt")?.mode).toBe("normal")
  })

  test.each([false, true])("saves prompts in submission order even if the first write fails=%s", async (fails) => {
    const { history } = setup()
    const first = Promise.withResolvers<Response>()
    const writes: string[] = []
    mocked.fetch.mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return Response.json([])
      const input = JSON.parse(String(init.body)).input as string
      writes.push(input)
      return input === "first" ? first.promise : Response.json(true)
    })
    history.append(entry("first"))
    history.append(entry("second"))
    try {
      await vi.waitFor(() => expect(writes.length).toBeGreaterThan(0))
      expect(writes).toEqual(["first"])
    } finally {
      first.resolve(fails ? new Response("failed", { status: 500 }) : Response.json(true))
    }
    await vi.waitFor(() => expect(writes).toEqual(["first", "second"]))
  })

  test("a blocked write in one workspace cannot block saves in another workspace", async () => {
    const { history, setDirectory } = setup()
    const first = Promise.withResolvers<Response>()
    const writes: { input: string; directory: string | null }[] = []
    mocked.fetch.mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return Response.json([])
      const input = JSON.parse(String(init.body)).input as string
      writes.push({ input, directory: new Headers(init.headers).get("x-opencode-directory") })
      return input === "project A first" ? first.promise : Response.json(true)
    })
    history.append(entry("project A first"))
    history.append(entry("project A second"))
    setDirectory("/project-b")
    history.append(entry("project B first"))
    try {
      await vi.waitFor(() => expect(writes.some((row) => row.input === "project B first")).toBe(true))
      expect(writes).toEqual([
        { input: "project A first", directory: "/project-a" },
        { input: "project B first", directory: "/project-b" },
      ])
    } finally {
      first.resolve(Response.json(true))
    }
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ input: "project A second", directory: "/project-a" }))
  })

  test("deferred startup does not reload an already loaded workspace or repeat old prompts", async () => {
    const { history, setDirectory } = setup()
    mocked.fetch.mockResolvedValue(Response.json([entry("older"), entry("newer")]))
    setDirectory("/project-b")
    await vi.waitFor(() => expect(history.move(-1, "")?.input).toBe("newer"))
    mocked.fetch.mockResolvedValue(Response.json([entry("older"), entry("newer"), entry("external")]))
    await mocked.startup!()
    expect(history.move(-1, "newer")?.input).toBe("older")
    expect(history.move(-1, "older")?.input).toBe("older")
    expect(mocked.fetch.mock.calls).toHaveLength(1)
  })

  test("retains prompts submitted while workspace history is loading", async () => {
    const { history, setDirectory } = setup()
    const loaded = Promise.withResolvers<Response>()
    mocked.fetch.mockImplementation(async (_url, init) =>
      init?.method === "POST" ? Response.json(true) : loaded.promise,
    )
    setDirectory("/project-b")
    history.append(entry("latest prompt"))
    loaded.resolve(Response.json([entry("older prompt")]))
    await vi.waitFor(() => {
      expect(history.move(-1, "")?.input).toBe("latest prompt")
      expect(history.move(-1, "latest prompt")?.input).toBe("older prompt")
    })
  })

  test("does not reset active navigation when deferred startup history arrives", async () => {
    const { history } = setup()
    const loaded = Promise.withResolvers<Response>()
    mocked.fetch.mockImplementation(async (_url, init) =>
      init?.method === "POST" ? Response.json(true) : loaded.promise,
    )
    const loading = mocked.startup!()
    history.append(entry("latest prompt"))
    expect(history.move(-1, "")?.input).toBe("latest prompt")
    loaded.resolve(Response.json([entry("older prompt")]))
    await loading
    expect(history.move(-1, "latest prompt")?.input).toBe("older prompt")
  })

  test("merges overlapping persisted and local entries without repeated recall", async () => {
    const { history } = setup()
    history.append(entry("latest prompt"))
    mocked.fetch.mockResolvedValue(Response.json([entry("older prompt"), entry("latest prompt")]))
    await mocked.startup!()
    expect(history.move(-1, "")?.input).toBe("latest prompt")
    expect(history.move(-1, "latest prompt")?.input).toBe("older prompt")
  })

  test("ignores a previous workspace's late history response", async () => {
    const { history, setDirectory } = setup()
    const loaded = Promise.withResolvers<Response>()
    mocked.fetch.mockImplementation(async (_url, init) => {
      if (init?.method === "POST") return Response.json(true)
      if (new Headers(init?.headers).get("x-opencode-directory") === "/project-a") return loaded.promise
      return Response.json([entry("project B older prompt")])
    })
    const loading = mocked.startup!()
    setDirectory("/project-b")
    history.append(entry("project B latest prompt"))
    loaded.resolve(Response.json([entry("project A prompt")]))
    await loading
    await vi.waitFor(() => {
      expect(history.move(-1, "")?.input).toBe("project B latest prompt")
      expect(history.move(-1, "project B latest prompt")?.input).toBe("project B older prompt")
    })
    expect(history.move(-1, "project B older prompt")?.input).toBe("project B older prompt")
  })

  test("keeps the newest 50 entries when merging persisted and local history", async () => {
    const { history } = setup()
    mocked.fetch.mockResolvedValue(Response.json(Array.from({ length: 50 }, (_, index) => entry(`prompt ${index}`))))
    history.append(entry("prompt 50"))
    await mocked.startup!()
    let recalled = history.move(-1, "")!
    expect(recalled.input).toBe("prompt 50")
    for (let index = 49; index >= 1; index--) {
      recalled = history.move(-1, recalled.input)!
      expect(recalled.input).toBe(`prompt ${index}`)
    }
    expect(history.move(-1, recalled.input)?.input).toBe("prompt 1")
  })

  test("keeps the just-submitted prompt when a workspace reload races the pending save", async () => {
    const { history, setDirectory } = setup()
    // One project store behind both directory strings: pinning the session
    // workspace changes sdk.directory without changing the underlying project.
    const committed: PromptInfo[] = []
    const post = Promise.withResolvers<Response>()
    mocked.fetch.mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        const entry = JSON.parse(String(init.body)) as PromptInfo
        await post.promise
        committed.push(entry)
        return Response.json(entry)
      }
      return Response.json([...committed])
    })
    history.append(entry("just submitted"))
    // The session route pins the workspace right after submit, clearing the
    // local store and reloading while the POST is still in flight.
    setDirectory("/project-b")
    // Let the reload GET run before the POST commits (the observed race).
    await new Promise<void>((resolve) => setImmediate(resolve))
    post.resolve(Response.json(true))
    await vi.waitFor(() => expect(history.move(-1, "")?.input).toBe("just submitted"))
  })
})
