import type * as Solid from "solid-js";
export declare const $PROXY: symbol, $TRACK: symbol, action: typeof Solid.action, affects: typeof Solid.affects, children: typeof Solid.children, createComponent: typeof Solid.createComponent, createContext: typeof Solid.createContext, createDeferred: {
    <T>(compute: Solid.ComputeFunction<Solid.NoInfer<T>, T>, options: Solid.MemoOptions<T> & {
        loadingValue: T;
    }): Solid.SourceAccessor<T>;
    <T>(compute: Solid.ComputeFunction<undefined | Solid.NoInfer<T>, T>, options?: Solid.MemoOptions<T>): Solid.SourceAccessor<T>;
}, createEffect: typeof import("@solidjs/signals").createEffect, createMemo: {
    <T>(compute: Solid.ComputeFunction<Solid.NoInfer<T>, T>, options: Solid.MemoOptions<T> & {
        loadingValue: T;
    }): Solid.SourceAccessor<T>;
    <T>(compute: Solid.ComputeFunction<undefined | Solid.NoInfer<T>, T>, options?: Solid.MemoOptions<T>): Solid.SourceAccessor<T>;
}, createOptimistic: {
    <T>(): Solid.Signal<T | undefined>;
    <T>(value: Exclude<T, Function>, options?: Solid.SignalOptions<T>): Solid.Signal<T>;
    <T>(fn: Solid.ComputeFunction<Solid.NoInfer<T>, T>, options: (Solid.SignalOptions<T> & Solid.MemoOptions<T>) & {
        loadingValue: T;
    }): Solid.Signal<T>;
    <T>(fn: Solid.ComputeFunction<undefined | Solid.NoInfer<T>, T>, options?: Solid.SignalOptions<T> & Solid.MemoOptions<T>): Solid.Signal<T>;
}, createOptimisticStore: {
    <T extends object = {}>(initialValue: Solid.NoFn<T> | Solid.Store<Solid.NoFn<T>>, options?: Solid.StoreOptions): [get: Solid.Store<T>, set: Solid.StoreSetter<T>];
    <T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & (Extract<T, readonly unknown[]> extends never ? unknown : never), seed?: null, options?: Omit<Solid.ProjectionOptions, "seedLoadingValue">): [get: Solid.Refreshable<Solid.Store<T>>, set: Solid.StoreSetter<T>];
    <T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: Solid.NoFn<T> | Solid.Store<Solid.NoFn<T>>, options?: Solid.ProjectionOptions): [get: Solid.Refreshable<Solid.Store<T>>, set: Solid.StoreSetter<T>];
}, createOwner: (options?: {
    id?: string;
    transparent?: boolean;
}) => Solid.Owner & {
    dispose(self?: boolean): void;
}, createProjection: {
    <T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & (Extract<T, readonly unknown[]> extends never ? unknown : never), seed?: null, options?: Omit<Solid.ProjectionOptions, "seedLoadingValue">): Solid.Refreshable<Solid.Store<T>>;
    <T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: Solid.NoFn<T> | Solid.Store<Solid.NoFn<T>>, options?: Solid.ProjectionOptions): Solid.Refreshable<Solid.Store<T>>;
}, createReaction: typeof Solid.createReaction, createRenderEffect: typeof import("@solidjs/signals").createRenderEffect, createRoot: typeof import("@solidjs/signals").createRoot, createSignal: {
    <T>(): Solid.Signal<T | undefined>;
    <T>(value: Exclude<T, Function>, options?: Solid.SignalOptions<T>): Solid.Signal<T>;
    <T>(fn: Solid.ComputeFunction<Solid.NoInfer<T>, T>, options: (Solid.SignalOptions<T> & Solid.MemoOptions<T>) & {
        loadingValue: T;
    }): Solid.Signal<T>;
    <T>(fn: Solid.ComputeFunction<undefined | Solid.NoInfer<T>, T>, options?: Solid.SignalOptions<T> & Solid.MemoOptions<T>): Solid.Signal<T>;
}, createStore: {
    <T extends object = {}>(initialValue: Solid.NoFn<T> | Solid.Store<Solid.NoFn<T>>, options?: Solid.StoreOptions): [get: Solid.Store<T>, set: Solid.StoreSetter<T>];
    <T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & (Extract<T, readonly unknown[]> extends never ? unknown : never), seed?: null, options?: Omit<Solid.ProjectionOptions, "seedLoadingValue">): [get: Solid.Refreshable<Solid.Store<T>>, set: Solid.StoreSetter<T>];
    <T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: Solid.NoFn<T> | Solid.Store<Solid.NoFn<T>>, options?: Solid.ProjectionOptions): [get: Solid.Refreshable<Solid.Store<T>>, set: Solid.StoreSetter<T>];
}, createTrackedEffect: typeof Solid.createTrackedEffect, createUniqueId: typeof Solid.createUniqueId, deep: typeof Solid.deep, DEV: Solid.Dev | undefined, dynamicComponent: <C extends Solid.Component<any>>(source: () => C | Promise<C> | AsyncIterable<C> | null | undefined | false, options?: Solid.DynamicOptions) => Solid.Component<Solid.ComponentProps<C>>, enableExternalSource: typeof Solid.enableExternalSource, enableHydration: typeof Solid.enableHydration, enforceLoadingBoundary: typeof Solid.enforceLoadingBoundary, Errored: typeof Solid.Errored, flatten: typeof Solid.flatten, flush: typeof Solid.flush, For: typeof Solid.For, from: typeof Solid.from, getNextChildId: typeof Solid.getNextChildId, getObserver: typeof Solid.getObserver, getOwner: typeof Solid.getOwner, Hydration: typeof Solid.Hydration, isDisposed: typeof Solid.isDisposed, isEqual: typeof Solid.isEqual, isHydrating: typeof Solid.isHydrating, isPending: typeof Solid.isPending, isStatic: typeof Solid.isStatic, isWrappable: typeof Solid.isWrappable, latest: typeof Solid.latest, lazy: typeof Solid.lazy, lazyModule: typeof Solid.lazyModule, Loading: typeof Solid.Loading, mapArray: typeof Solid.mapArray, markRaw: typeof Solid.markRaw, Match: typeof Solid.Match, merge: typeof Solid.merge, NoHydration: typeof Solid.NoHydration, OBSERVE: Solid.Observe | undefined, omit: typeof Solid.omit, onCleanup: typeof Solid.onCleanup, onFlush: typeof Solid.onFlush, onHydrationEnd: typeof Solid.onHydrationEnd, onSettled: typeof Solid.onSettled, reconcile: typeof Solid.reconcile, refresh: typeof Solid.refresh, Repeat: typeof Solid.Repeat, repeat: typeof Solid.repeat, resetErrorHalt: typeof Solid.resetErrorHalt, resolve: typeof Solid.resolve, Reveal: typeof Solid.Reveal, runRefCallback: (fn: () => void) => void, runWithOwner: typeof Solid.runWithOwner, Show: typeof Solid.Show, snapshot: typeof Solid.snapshot, Switch: typeof Solid.Switch, untrack: typeof Solid.untrack, useContext: typeof Solid.useContext;
export type * from "solid-js";
