import { beforeEach, describe, expect, test, vi } from "vitest"
import { createEffect, createRoot } from "solid-js"

// Deferred initial read so tests control exactly when kv.json "loads".
let resolveLoad: (value: unknown) => void
const readOptionalJsonState = vi.fn(
  () =>
    new Promise((resolve) => {
      resolveLoad = resolve
    }),
)

const writeJson = vi.fn((_path: string, _value: unknown) => Promise.resolve())

vi.mock("@tui/util/optional-json-state", () => ({
  readOptionalJsonState: (...args: unknown[]) => readOptionalJsonState(...(args as [])),
}))
// Only override writeJson: other modules in the import graph (and the shared
// preload teardown) rely on the real Filesystem namespace.
vi.mock("@/util/filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/util/filesystem")>()
  return {
    ...actual,
    Filesystem: {
      ...actual.Filesystem,
      writeJson: (path: string, value: unknown) => writeJson(path, value),
    },
  }
})

import { createKVStore } from "../../../src/cli/tui/context/kv"
import {
  DIGITAL_CODE_ON_START_DEFAULT,
  decideDigitalCodeOnStart,
} from "../../../src/cli/tui/component/digital-code-view-model"

function flush() {
  // Drain the microtask queue a few times so promise chains settle.
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeKV() {
  return createRoot((dispose) => {
    const kv = createKVStore()
    return { kv, dispose }
  })
}

beforeEach(() => {
  readOptionalJsonState.mockClear()
  writeJson.mockClear()
})

describe("tui kv store initial-load race", () => {
  test.each([false, true])(
    "migrates legacy animation preferences (%s) and theme before becoming ready",
    async (enabled) => {
      const { kv, dispose } = makeKV()
      try {
        resolveLoad({
          status: "found",
          value: { matrix_rain_on_start: enabled, matrix_rain_on_task_complete: enabled, theme: "matrix" },
        })
        await flush()
        expect(kv.ready).toBe(true)
        expect(kv.get("digital_code_on_start")).toBe(enabled)
        expect(kv.get("digital_code_on_task_complete")).toBe(enabled)
        expect(kv.get("theme")).toBe("digital-code")
        expect(writeJson).toHaveBeenCalledTimes(1)
        expect(writeJson.mock.calls[0]?.[1]).toEqual({
          digital_code_on_start: enabled,
          digital_code_on_task_complete: enabled,
          theme: "digital-code",
        })
      } finally {
        dispose()
      }
    },
  )

  test("current and buffered preferences take precedence during migration", async () => {
    const { kv, dispose } = makeKV()
    try {
      kv.set("digital_code_on_start", false)
      resolveLoad({
        status: "found",
        value: {
          matrix_rain_on_start: true,
          digital_code_on_start: true,
          matrix_rain_on_task_complete: true,
          digital_code_on_task_complete: false,
          theme: "tokyonight",
        },
      })
      await flush()
      expect(kv.get("digital_code_on_start")).toBe(false)
      expect(kv.get("digital_code_on_task_complete")).toBe(false)
      expect(writeJson).toHaveBeenCalledTimes(1)
      expect(writeJson.mock.calls[0]?.[1]).toEqual({
        digital_code_on_start: false,
        digital_code_on_task_complete: false,
        theme: "tokyonight",
      })
    } finally {
      dispose()
    }
  })

  test("a set() before the initial read resolves does not persist a near-empty snapshot", async () => {
    const { kv, dispose } = makeKV()
    try {
      kv.set("theme_mode", "dark")
      await flush()
      // Nothing must be written while kv.json is still loading — a write here
      // would snapshot the near-empty store and wipe persisted settings.
      expect(writeJson).not.toHaveBeenCalled()
      expect(kv.get("theme_mode")).toBe("dark")
      expect(kv.ready).toBe(false)
    } finally {
      dispose()
    }
  })

  test("early writes win over loaded values and persist merged with them", async () => {
    const { kv, dispose } = makeKV()
    try {
      kv.set("theme_mode", "dark")
      resolveLoad({ status: "found", value: { theme: "tokyonight", theme_mode: "light", skipped_version: "1.2.3" } })
      await flush()
      expect(kv.ready).toBe(true)
      // The late read must not revert the fresh in-memory value...
      expect(kv.get("theme_mode")).toBe("dark")
      // ...while untouched persisted keys survive.
      expect(kv.get("theme")).toBe("tokyonight")
      expect(kv.get("skipped_version")).toBe("1.2.3")
      // Exactly one write, containing loaded values merged with the early set.
      expect(writeJson).toHaveBeenCalledTimes(1)
      expect(writeJson.mock.calls[0]?.[1]).toEqual({
        theme: "tokyonight",
        theme_mode: "dark",
        skipped_version: "1.2.3",
      })
    } finally {
      dispose()
    }
  })

  test("no write is issued when nothing was set before or during load", async () => {
    const { kv, dispose } = makeKV()
    try {
      resolveLoad({ status: "found", value: { theme: "tokyonight" } })
      await flush()
      expect(kv.ready).toBe(true)
      expect(kv.get("theme")).toBe("tokyonight")
      expect(writeJson).not.toHaveBeenCalled()
    } finally {
      dispose()
    }
  })

  test("signal defaults survive an initial load that omits the key", async () => {
    const { kv, dispose } = makeKV()
    try {
      const [visible] = kv.signal("assistant_stats_visibility", true)
      expect(visible()).toBe(true)
      resolveLoad({ status: "found", value: { theme: "tokyonight" } })
      await flush()
      expect(kv.ready).toBe(true)
      expect(visible()).toBe(true)
    } finally {
      dispose()
    }
  })

  test("retains the result of multiple toggles made before the initial read", async () => {
    const { kv, dispose } = makeKV()
    try {
      const [visible, toggle] = kv.signal("assistant_stats_visibility", true)
      toggle((previous) => !previous)
      expect(visible()).toBe(false)
      toggle((previous) => !previous)
      expect(visible()).toBe(true)

      resolveLoad({ status: "found", value: { theme: "tokyonight", assistant_stats_visibility: true } })
      await flush()
      expect(visible()).toBe(true)
      expect(writeJson).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        theme: "tokyonight",
        assistant_stats_visibility: true,
      })
    } finally {
      dispose()
    }
  })

  test("uses the displayed signal default when toggling a key missing from disk", async () => {
    const { kv, dispose } = makeKV()
    try {
      const [visible, toggle] = kv.signal("assistant_stats_visibility", true)
      resolveLoad({ status: "found", value: { theme: "tokyonight" } })
      await flush()
      expect(visible()).toBe(true)

      toggle((previous) => !previous)
      expect(visible()).toBe(false)
    } finally {
      dispose()
    }
  })

  test("keeps a re-entrant startup preference write ahead of the initial read", async () => {
    const { kv, dispose } = makeKV()
    let normalize = true
    const disposeEffect = createRoot((dispose) => {
      createEffect(
        () => kv.get("shortcut_enabled"),
        (enabled) => {
          if (enabled === false && normalize) kv.set("shortcut_enabled", true)
        },
      )
      return dispose
    })
    try {
      kv.set("shortcut_enabled", false)
      expect(kv.get("shortcut_enabled")).toBe(true)
      normalize = false

      resolveLoad({ status: "found", value: { theme: "tokyonight" } })
      await flush()
      expect(writeJson).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        theme: "tokyonight",
        shortcut_enabled: true,
      })
    } finally {
      disposeEffect()
      dispose()
    }
  })

  test("post-load set() persists a full snapshot", async () => {
    const { kv, dispose } = makeKV()
    try {
      resolveLoad({ status: "found", value: { theme: "tokyonight" } })
      await flush()
      kv.set("theme_mode", "light")
      await flush()
      expect(writeJson).toHaveBeenCalledTimes(1)
      expect(writeJson.mock.calls[0]?.[1]).toEqual({
        theme: "tokyonight",
        theme_mode: "light",
      })
    } finally {
      dispose()
    }
  })

  test("persists a preference written from the ready effect after Solid applies it", async () => {
    const { kv, dispose } = makeKV()
    const disposeEffect = createRoot((dispose) => {
      // Startup handlers write preferences from effects once the store becomes ready.
      createEffect(
        () => kv.ready,
        (ready) => {
          if (ready) kv.set("setup_seen_v1", true)
        },
      )
      return dispose
    })
    try {
      resolveLoad({ status: "found", value: { theme: "tokyonight" } })
      await flush()
      expect(kv.get("setup_seen_v1")).toBe(true)
      expect(writeJson).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        theme: "tokyonight",
        setup_seen_v1: true,
      })
    } finally {
      disposeEffect()
      dispose()
    }
  })

  test("early writes stay in memory but never persist when the load is invalid", async () => {
    const { kv, dispose } = makeKV()
    try {
      kv.set("theme_mode", "dark")
      resolveLoad({ status: "invalid", error: new Error("corrupt") })
      await flush()
      expect(kv.ready).toBe(true)
      expect(kv.get("theme_mode")).toBe("dark")
      // persistenceBlocked must hold for buffered writes too — the corrupt
      // file must not be overwritten.
      expect(writeJson).not.toHaveBeenCalled()
      kv.set("theme", "everforest")
      await flush()
      expect(writeJson).not.toHaveBeenCalled()
    } finally {
      dispose()
    }
  })

  test("startup rain stays off across a deferred load that persisted digital_code_on_start false", async () => {
    const { kv, dispose } = makeKV()
    try {
      expect(kv.ready).toBe(false)
      expect(
        decideDigitalCodeOnStart({
          ready: kv.ready,
          enabled: kv.get("digital_code_on_start", DIGITAL_CODE_ON_START_DEFAULT),
          animationsEnabled: kv.get("animations_enabled", true),
          runtime: "source",
        }),
      ).toBe(false)
      resolveLoad({ status: "found", value: { digital_code_on_start: false } })
      await flush()
      expect(kv.ready).toBe(true)
      expect(kv.get("digital_code_on_start", DIGITAL_CODE_ON_START_DEFAULT)).toBe(false)
      expect(
        decideDigitalCodeOnStart({
          ready: kv.ready,
          enabled: kv.get("digital_code_on_start", DIGITAL_CODE_ON_START_DEFAULT),
          animationsEnabled: kv.get("animations_enabled", true),
          runtime: "source",
        }),
      ).toBe(false)
    } finally {
      dispose()
    }
  })

  test("missing kv.json behaves as a clean first run", async () => {
    const { kv, dispose } = makeKV()
    try {
      kv.set("theme_mode", "dark")
      resolveLoad({ status: "missing" })
      await flush()
      expect(kv.ready).toBe(true)
      expect(kv.get("theme_mode")).toBe("dark")
      expect(writeJson).toHaveBeenCalledTimes(1)
      expect(writeJson.mock.calls[0]?.[1]).toEqual({ theme_mode: "dark" })
    } finally {
      dispose()
    }
  })
})
