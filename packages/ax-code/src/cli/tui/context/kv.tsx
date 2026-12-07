import { Global } from "@/global"
import { Log } from "@/util/log"
import { Filesystem } from "@/util/filesystem"
import { storePath } from "@solidjs/signals"
import { createSignal, flush, type Setter } from "solid-js"
import { createStore, snapshot } from "solid-js"
import { createSimpleContext } from "./helper"
import { readOptionalJsonState } from "@tui/util/optional-json-state"
import path from "path"

const log = Log.create({ service: "tui.kv" })

function isKVStore(input: unknown): input is Record<string, any> {
  return !!input && typeof input === "object" && !Array.isArray(input)
}

// Context init body, exported so tests can exercise the load/write ordering
// without rendering the provider.
export function createKVStore() {
  const [ready, setReady] = createSignal(false)
  const [store, setStore] = createStore<Record<string, any>>({})
  const filePath = path.join(Global.Path.state, "kv.json")
  let writeFailureShown = false
  let persistenceBlocked = false
  let migrated = false
  // Writes issued before the initial read resolves are buffered here and
  // re-applied on top of the loaded values: persisting immediately would
  // snapshot a near-empty store (wiping kv.json), and the late read would
  // then revert the fresh value in memory.
  let pendingWrites: Record<string, any> | undefined = {}

  const loaded = readOptionalJsonState<Record<string, any>>(filePath)
    .then((result) => {
      if (result.status === "missing") return
      if (result.status === "invalid") {
        persistenceBlocked = true
        log.warn("failed to load kv store; persistence disabled to avoid overwriting state", {
          filePath,
          error: result.error,
        })
        return
      }
      if (!isKVStore(result.value)) {
        persistenceBlocked = true
        log.warn("failed to load kv store; persistence disabled to avoid overwriting invalid state", {
          filePath,
        })
        return
      }
      const values = { ...result.value }
      // Legacy persisted names are read only during migration. New preferences
      // win when both versions exist; buffered user changes are applied below.
      for (const [previous, current] of [
        ["matrix_rain_on_start", "digital_code_on_start"],
        ["matrix_rain_on_task_complete", "digital_code_on_task_complete"],
      ]) {
        if (!Object.hasOwn(values, previous)) continue
        if (values[current] === undefined && typeof values[previous] === "boolean") values[current] = values[previous]
        delete values[previous]
        migrated = true
      }
      if (values.theme === "matrix") {
        values.theme = "digital-code"
        migrated = true
      }
      setStore(() => values)
      flush()
    })
    .finally(() => {
      const buffered = pendingWrites
      pendingWrites = undefined
      if (buffered && Object.keys(buffered).length > 0) {
        for (const [key, value] of Object.entries(buffered)) setStore(storePath(key, value))
        flush()
      }
      if (migrated || (buffered && Object.keys(buffered).length > 0)) persist()
      setReady(true)
    })

  // Chain all persistence behind the initial load so no write can ever
  // snapshot the store before kv.json has been read.
  let writeQueue: Promise<unknown> = loaded

  function persist() {
    if (persistenceBlocked) return
    const value = structuredClone(snapshot(store))
    writeQueue = writeQueue.finally(() =>
      Filesystem.writeJson(filePath, value)
        .then(() => {
          writeFailureShown = false
        })
        .catch((error) => {
          if (writeFailureShown) return
          writeFailureShown = true
          log.warn("failed to persist kv store", { filePath, error })
        }),
    )
  }

  const result = {
    get ready() {
      return ready()
    },
    get store() {
      return store
    },
    signal<T>(name: string, defaultValue: T) {
      if (store[name] === undefined) setStore(storePath(name, defaultValue))
      return [
        function () {
          return result.get(name, defaultValue)
        },
        function setter(next: Setter<T>) {
          result.set(name, next)
        },
      ] as const
    },
    get(key: string, defaultValue?: any) {
      return store[key] ?? defaultValue
    },
    set(key: string, value: any) {
      setStore(storePath(key, value))
      flush()
      if (pendingWrites) {
        pendingWrites[key] = value
        return
      }
      persist()
    },
  }
  return result
}

export const { use: useKV, provider: KVProvider } = createSimpleContext({
  name: "KV",
  init: createKVStore,
})
