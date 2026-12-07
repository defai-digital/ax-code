import { createSignal, getOwner, onCleanup, type Accessor } from "solid-js"

type DebouncedSetter<T> = ((value: T) => void) & { clear(): void }

export function createDebouncedSignal<T>(value: T, ms: number): [Accessor<T>, DebouncedSetter<T>] {
  const [get, set] = createSignal<T>(() => value)
  let timer: ReturnType<typeof setTimeout> | undefined

  const clear = () => {
    clearTimeout(timer)
    timer = undefined
  }
  if (getOwner()) onCleanup(clear)

  const schedule = (next: T) => {
    clear()
    timer = setTimeout(() => {
      timer = undefined
      set(() => next)
    }, ms)
  }

  return [get, Object.assign(schedule, { clear })]
}
