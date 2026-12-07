import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type * as Solid from "solid-js"

type ClientRuntime = typeof Solid & {
  createOwner: (options?: {
    id?: string
    transparent?: boolean
  }) => Solid.Owner & { dispose(self?: boolean): void }
  runRefCallback: (fn: () => void) => void
}

const require = createRequire(import.meta.url)
const clientEntry = path.join(path.dirname(require.resolve("solid-js/package.json")), "dist/solid.js")
const runtime = (await import(pathToFileURL(clientEntry).href)) as ClientRuntime

export const {
  $PROXY,
  $TRACK,
  action,
  affects,
  children,
  createComponent,
  createContext,
  createDeferred,
  createEffect,
  createMemo,
  createOptimistic,
  createOptimisticStore,
  createOwner,
  createProjection,
  createReaction,
  createRenderEffect,
  createRoot,
  createSignal,
  createStore,
  createTrackedEffect,
  createUniqueId,
  deep,
  DEV,
  dynamicComponent,
  enableExternalSource,
  enableHydration,
  enforceLoadingBoundary,
  Errored,
  flatten,
  flush,
  For,
  from,
  getNextChildId,
  getObserver,
  getOwner,
  Hydration,
  isDisposed,
  isEqual,
  isHydrating,
  isPending,
  isStatic,
  isWrappable,
  latest,
  lazy,
  lazyModule,
  Loading,
  mapArray,
  markRaw,
  Match,
  merge,
  NoHydration,
  OBSERVE,
  omit,
  onCleanup,
  onFlush,
  onHydrationEnd,
  onSettled,
  reconcile,
  refresh,
  Repeat,
  repeat,
  resetErrorHalt,
  resolve,
  Reveal,
  runRefCallback,
  runWithOwner,
  Show,
  snapshot,
  Switch,
  untrack,
  useContext,
} = runtime

export type * from "solid-js"
