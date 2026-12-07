import { onCleanup } from "solid-js"
import { isAbortError } from "@/util/abort"

export function createAbortableAsyncComputation<S, T>(
  fetcher: (source: S, signal: AbortSignal, previous: T | undefined) => Promise<T | undefined>,
): (source: S, previous: T | undefined) => Promise<T | undefined> {
  let controller: AbortController | undefined

  onCleanup(() => controller?.abort())

  return async (source, previous) => {
    controller?.abort()
    const current = new AbortController()
    controller = current

    try {
      const result = await fetcher(source, current.signal, previous)
      return current.signal.aborted ? previous : result
    } catch (error) {
      if (current.signal.aborted || isAbortError(error)) return previous
      throw error
    } finally {
      if (controller === current) controller = undefined
    }
  }
}
