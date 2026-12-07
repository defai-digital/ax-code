export interface RendererOptions<NodeType> {
  createElement(tag: string, staticProps?: Record<string, unknown>): NodeType
  createTextNode(value: string): NodeType
  createSlotNode(): NodeType
  replaceText(textNode: NodeType, value: string): void
  isTextNode(node: NodeType): boolean
  setProperty<T>(node: NodeType, name: string, value: T, prev?: T): void
  insertNode(parent: NodeType, node: NodeType, anchor?: NodeType): void
  removeNode(parent: NodeType, node: NodeType): void
  getParentNode(node: NodeType): NodeType | undefined
  getFirstChild(node: NodeType): NodeType | undefined
  getNextSibling(node: NodeType): NodeType | undefined
}

export interface Renderer<NodeType> {
  render(code: () => unknown, node: NodeType): () => void
  effect: typeof createRenderEffect
  memo<T>(fn: () => T, equal: boolean): () => T
  createComponent: typeof createComponent
  createElement(tag: string, staticProps?: Record<string, unknown>): NodeType
  createTextNode(value: string): NodeType
  insertNode(parent: NodeType, node: NodeType, anchor?: NodeType): void
  insert<T>(
    parent: any,
    accessor: (() => T) | T,
    marker?: any | null,
    initial?: any,
    options?: RendererEffectOptions,
  ): NodeType
  spread<T>(node: any, accessor: (() => T) | T, skipChildren?: boolean, options?: RendererEffectOptions): void
  setProp<T>(node: NodeType, name: string, value: T, prev?: T): T
  mergeProps(...sources: unknown[]): unknown
  applyRef(ref: Ref<NodeType>, element: NodeType): void
  ref(fn: () => Ref<NodeType>, element: NodeType): void
  use<A, T>(fn: (element: NodeType, arg: A) => T, element: NodeType, arg: A): T
}

import {
  createRoot,
  createRenderEffect,
  createMemo,
  createComponent,
  flatten,
  flush,
  getOwner,
  untrack,
  merge,
  type EffectOptions,
  type Ref,
} from "solid-js"
import { runRefCallback } from "@solidjs/signals"

export interface RendererEffectOptions {
  name?: string
}

type InternalRendererEffectOptions = EffectOptions & {
  scope?: boolean
  onUpdate?: (value: any) => void
}

const INNER_OWNED = {}
const effect: typeof createRenderEffect = (compute, apply, options) =>
  createRenderEffect(compute, apply, {
    sync: true,
    ...options,
    transparent: !(options as InternalRendererEffectOptions | undefined)?.scope,
  })
const memo = <T>(fn: () => T) => (getOwner() ? createMemo(() => fn(), { sync: true }) : fn)

export function createRenderer<NodeType>({
  createElement: createElementNode,
  createTextNode,
  createSlotNode,
  isTextNode,
  replaceText,
  insertNode,
  removeNode,
  setProperty,
  getParentNode,
  getFirstChild,
  getNextSibling,
}: RendererOptions<NodeType>): Renderer<NodeType> {
  function createElement(tag: string, staticProps?: Record<string, unknown>): NodeType {
    const element = createElementNode(tag)
    for (const [name, value] of Object.entries(staticProps ?? {})) setProperty(element, name, value)
    return element
  }
  function insert(
    parent: any,
    accessor: any,
    marker: any = undefined,
    initial: any = undefined,
    options?: InternalRendererEffectOptions,
  ): any {
    const multi = marker !== undefined
    if (multi && !initial) initial = []
    if (typeof accessor !== "function") {
      accessor = normalize(accessor, multi, true)
      if (typeof accessor !== "function") return insertExpression(parent, accessor, initial, marker)
    }
    if (multi && initial.length === 0) {
      const sentinel = createSlotNode()
      insertNode(parent, sentinel, marker)
      initial = [sentinel]
    }
    let current = initial
    let ran = false
    const { onUpdate, ...effectOptions } = options ?? {}
    effect(
      () => {
        const value = normalize(accessor(), multi, true)
        const again = ran
        ran = true
        if (typeof value !== "function") return value
        effect(
          () => normalize(value, multi),
          (inner) => {
            current = insertExpression(parent, inner, current, marker)
            onUpdate?.(current)
          },
          again && !options?.schedule ? { ...effectOptions, schedule: true } : effectOptions,
        )
        return INNER_OWNED
      },
      (value) => {
        if (value === INNER_OWNED) return
        current = insertExpression(parent, value, current, marker)
        onUpdate?.(current)
      },
      effectOptions,
    )
  }
  function normalize(value: any, multi: boolean, doNotUnwrap?: boolean): any {
    value = flatten(value, { skipNonRendered: true, doNotUnwrap })
    if (doNotUnwrap && typeof value === "function") return value
    if (multi && !Array.isArray(value)) value = [value != null ? value : ""]
    else if (multi && !value.length) value = [createSlotNode()]
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i]
        if (typeof item === "string" || typeof item === "number") {
          value[i] = item === "" ? createSlotNode() : createTextNode(String(item))
        }
      }
    }
    return value
  }
  function insertExpression(parent: any, value: any, current: any, marker: any = undefined): any {
    while (typeof current === "function") current = current()
    if (value === current) return current
    const t = typeof value,
      multi = marker !== undefined
    if (t === "string" || t === "number") {
      if (t === "number") value = value.toString()
      if (multi) {
        let node = current[0]
        if (node && isTextNode(node)) {
          replaceText(node, value)
        } else node = createTextNode(value)
        current = cleanChildren(parent, current, marker, node)
      } else {
        if (current !== "" && typeof current === "string") {
          replaceText(getFirstChild(parent)!, (current = value))
        } else {
          cleanChildren(parent, current, marker, createTextNode(value))
          current = value
        }
      }
    } else if (value == null || t === "boolean") {
      current = cleanChildren(parent, current, marker)
    } else if (Array.isArray(value)) {
      const array = value
      if (array.length === 0) {
        const replacement = cleanChildren(parent, current, marker)
        if (multi) return (current = replacement)
      } else {
        if (Array.isArray(current)) {
          if (current.length === 0) {
            appendNodes(parent, array, marker)
          } else reconcileArrays(parent, current, array)
        } else if (current == null || !getFirstChild(parent)) {
          appendNodes(parent, array)
        } else {
          reconcileArrays(parent, (multi && current) || [getFirstChild(parent)], array)
        }
      }
      current = array
    } else {
      if (Array.isArray(current)) {
        if (multi) return (current = cleanChildren(parent, current, marker, value))
        cleanChildren(parent, current, null, value)
      } else if (current == null || !getFirstChild(parent)) {
        insertNode(parent, value)
      } else replaceNode(parent, value, getFirstChild(parent))
      current = value
    }
    return current
  }
  function reconcileArrays(parentNode: any, a: any, b: any): any {
    let bLength = b.length,
      aEnd = a.length,
      bEnd = bLength,
      aStart = 0,
      bStart = 0,
      after = getNextSibling(a[aEnd - 1]),
      map = null
    while (aStart < aEnd || bStart < bEnd) {
      if (a[aStart] === b[bStart]) {
        aStart++
        bStart++
        continue
      }
      while (a[aEnd - 1] === b[bEnd - 1]) {
        aEnd--
        bEnd--
      }
      if (aEnd === aStart) {
        const node = bEnd < bLength ? (bStart ? getNextSibling(b[bStart - 1]) : b[bEnd - bStart]) : after
        while (bStart < bEnd) insertNode(parentNode, b[bStart++], node)
      } else if (bEnd === bStart) {
        while (aStart < aEnd) {
          if (!map || !map.has(a[aStart])) removeNode(parentNode, a[aStart])
          aStart++
        }
      } else if (a[aStart] === b[bEnd - 1] && b[bStart] === a[aEnd - 1]) {
        const node = getNextSibling(a[--aEnd])
        insertNode(parentNode, b[bStart++], getNextSibling(a[aStart++]))
        insertNode(parentNode, b[--bEnd], node)
        a[aEnd] = b[bEnd]
      } else {
        if (!map) {
          map = new Map()
          let i = bStart
          while (i < bEnd) map.set(b[i], i++)
        }
        const index = map.get(a[aStart])
        if (index != null) {
          if (bStart < index && index < bEnd) {
            let i = aStart,
              sequence = 1,
              t
            while (++i < aEnd && i < bEnd) {
              if ((t = map.get(a[i])) == null || t !== index + sequence) break
              sequence++
            }
            if (sequence > index - bStart) {
              const node = a[aStart]
              while (bStart < index) insertNode(parentNode, b[bStart++], node)
            } else replaceNode(parentNode, b[bStart++], a[aStart++])
          } else aStart++
        } else removeNode(parentNode, a[aStart++])
      }
    }
  }
  function cleanChildren(parent: any, current: any, marker: any = undefined, replacement: any = undefined): any {
    if (marker === undefined) {
      let removed
      while ((removed = getFirstChild(parent))) removeNode(parent, removed)
      replacement && insertNode(parent, replacement)
      return replacement ?? ""
    }
    const node = replacement || createSlotNode()
    if (current.length) {
      let inserted = false
      for (let i = current.length - 1; i >= 0; i--) {
        const el = current[i]
        if (node !== el) {
          const isParent = getParentNode(el) === parent
          if (!inserted && !i) isParent ? replaceNode(parent, node, el) : insertNode(parent, node, marker)
          else isParent && removeNode(parent, el)
        } else inserted = true
      }
    } else insertNode(parent, node, marker)
    return [node]
  }
  function appendNodes(parent: any, array: any, marker: any = undefined): any {
    for (let i = 0, len = array.length; i < len; i++) insertNode(parent, array[i], marker)
  }
  function replaceNode(parent: any, newNode: any, oldNode: any): any {
    insertNode(parent, newNode, oldNode)
    removeNode(parent, oldNode)
  }
  function applyRef(ref: unknown, element: NodeType): void {
    if (Array.isArray(ref)) {
      for (const entry of ref) applyRef(entry, element)
      return
    }
    if (typeof ref === "function") ref(element)
  }
  function ref(read: () => Ref<NodeType>, element: NodeType): void {
    const resolved = untrack(read)
    runRefCallback(() => applyRef(resolved, element))
  }
  return {
    render(code, element) {
      let disposer: (() => void) | undefined
      // createRoot does not clean the owner when the callback throws: dispose
      // explicitly so onCleanup callbacks and effects registered before the
      // throw do not leak (callers like createScrollbackWriter only tear down
      // when they receive the disposer, which a throw would otherwise deny).
      try {
        createRoot((dispose) => {
          disposer = dispose
          const tree = code()
          insert(element, () => tree, undefined, undefined, { schedule: true })
        })
        flush()
      } catch (error) {
        // A cleanup that throws during dispose must not mask the original
        // render error.
        try {
          disposer?.()
        } catch {
          // Preserve the original error; the dispose failure is secondary.
        }
        throw error
      }
      return disposer!
    },
    insert,
    spread<T>(node: any, accessor: (() => T) | T, skipChildren?: boolean, options?: RendererEffectOptions) {
      const resolveSource = (source: unknown): any => (typeof source === "function" ? source() : source)
      const resolve = () => {
        const value = resolveSource(accessor) as Record<string, any> | Record<string, any>[] | undefined
        return Array.isArray(value) ? (merge(...value) as Record<string, any>) : value
      }
      if (!skipChildren) {
        if (Array.isArray(accessor)) {
          insert(
            node,
            () => {
              for (let index = accessor.length - 1; index >= 0; index--) {
                const source = resolveSource(accessor[index])
                if (source != null && "children" in source) return source.children
              }
            },
            undefined,
            undefined,
            options,
          )
        } else {
          insert(node, () => resolve()?.children, undefined, undefined, options)
        }
      }
      effect(
        () => resolve()?.ref,
        (currentRef) => ref(() => currentRef, node),
        options,
      )
      const prevProps: Record<string, any> = {}
      effect(
        () => {
          const props = resolve() ?? {}
          const next: Record<string, any> = {}
          for (const prop in props) {
            if (prop === "children" || prop === "ref") continue
            const value = props[prop]
            // Style stores keep their identity as keys change. Read their
            // shallow values while tracking so apply can diff both snapshots.
            next[prop] = prop === "style" && value != null && typeof value === "object" ? { ...value } : value
          }
          return next
        },
        (props) => {
          for (const prop in prevProps) {
            if (prop in props) continue
            setProperty(node, prop, undefined, prevProps[prop])
            delete prevProps[prop]
          }
          for (const prop in props) {
            const value = props[prop]
            if (value === prevProps[prop]) continue
            setProperty(node, prop, value, prevProps[prop])
            prevProps[prop] = value
          }
        },
        options,
      )
    },
    createElement,
    createTextNode,
    insertNode,
    setProp(node, name, value, prev) {
      setProperty(node, name, value, prev)
      return value
    },
    mergeProps: merge,
    effect,
    memo,
    createComponent,
    applyRef,
    ref,
    use(fn, element, arg) {
      return untrack(() => fn(element, arg))
    },
  }
}
