// Node turns larger delays into a 1 ms timer. Keep only the current slice
// armed so cancellation and unref also apply after a rollover.
const MAX_TIMER_DELAY_MS = 2_147_483_647

export function scheduleTimeout(callback: () => void, delayMs: number, unref = false): () => void {
  let timer: ReturnType<typeof setTimeout>
  function arm(remaining: number): void {
    timer =
      remaining > MAX_TIMER_DELAY_MS
        ? setTimeout(() => arm(remaining - MAX_TIMER_DELAY_MS), MAX_TIMER_DELAY_MS)
        : setTimeout(callback, remaining)
    if (unref) timer.unref()
  }
  arm(delayMs)
  return () => clearTimeout(timer)
}
