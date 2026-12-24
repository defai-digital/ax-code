import { scheduleTuiTimeout } from "../util/timer"

// Another process (AX Code Desktop, a second CLI) can run a turn on a session this TUI has open.
// Its runtime writes the turn to the shared store, but publishes it only on its own event stream,
// so the TUI keeps rendering the old transcript until the session is reopened (issue #52).
//
// While a session is open, poll its newest message and resync when it differs from what the TUI
// holds. Turns this TUI's own runtime runs arrive through its event stream, so the poll is skipped
// while that runtime is working on the session.

export const EXTERNAL_SESSION_POLL_INTERVAL_MS = 3000
// A lookup that never settles would otherwise stop the poll loop: every later poll waits for it.
export const EXTERNAL_SESSION_POLL_TIMEOUT_MS = 20_000
// An idle session is polled less often after this many unchanged lookups; the first change restores the base interval.
export const EXTERNAL_SESSION_POLL_BACKOFF_AFTER = 5
export const EXTERNAL_SESSION_POLL_MAX_INTERVAL_MS = 15_000
const EXTERNAL_SESSION_POLL_BACKOFF_FACTOR = 2

export interface LatestMessageInfo {
  id: string
  // User messages carry only `created`; assistant messages add `completed` when the turn ends.
  time?: { created?: number; completed?: number } | undefined
}

export interface LatestMessagePart {
  id: string
  state?: { status?: string } | undefined
  // Other part kinds carry different timestamps (for example, retry parts use `created`).
  time?: { end?: number; [key: string]: unknown } | undefined
}

/**
 * Identifies the newest message closely enough to notice another writer: a new message, a new or
 * finished part, or the turn completing. Text deltas inside a part are left out; the part's own
 * completion or the next part still triggers the resync.
 */
export function latestMessageFingerprint(
  info: LatestMessageInfo | undefined,
  parts: readonly LatestMessagePart[] | undefined,
): string {
  if (!info) return "none"
  const last = parts?.at(-1)
  return [
    info.id,
    info.time?.completed ?? "-",
    parts?.length ?? 0,
    last?.id ?? "-",
    last?.state?.status ?? "-",
    last?.time?.end ?? "-",
  ].join(":")
}

export interface ExternalSessionWatchInput {
  /** The newest message and its parts as the shared store has them now. */
  fetchLatest: (
    sessionID: string,
    options?: { signal?: AbortSignal },
  ) => Promise<{ info: LatestMessageInfo; parts: LatestMessagePart[] } | undefined>
  /** The same fingerprint for what this TUI currently renders. */
  localFingerprint: (sessionID: string) => string
  /** True while this TUI's runtime is running a turn on the session, or its event stream is down. */
  isLocallyCovered: (sessionID: string) => boolean
  resync: (sessionID: string) => Promise<void>
  /** Reported once per run of failures, so an unreachable backend does not log every interval. */
  onError?: (sessionID: string, error: unknown) => void
  intervalMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export interface ExternalSessionWatch {
  watch: (sessionID: string) => () => void
}

export function createExternalSessionWatch(input: ExternalSessionWatchInput): ExternalSessionWatch {
  const intervalMs = input.intervalMs ?? EXTERNAL_SESSION_POLL_INTERVAL_MS
  // Never let the backoff cap pull a deliberately long base interval back down.
  const maxIntervalMs = Math.max(intervalMs, EXTERNAL_SESSION_POLL_MAX_INTERVAL_MS)
  const setTimer =
    input.setTimer ??
    ((run: () => void, ms: number) => scheduleTuiTimeout(run, { name: "sync.external-session-poll", delayMs: ms }))
  const clearTimer =
    input.clearTimer ??
    ((handle: unknown) => {
      if (typeof handle === "function") handle()
      else clearTimeout(handle as ReturnType<typeof setTimeout>)
    })

  /** Starts watching one session. Returns the function that stops it. */
  function watch(sessionID: string): () => void {
    let stopped = false
    let timer: unknown
    // The last newest-message state seen in the store. A resync happens once per change there, so a
    // fingerprint that never matches the local view (a part the TUI does not keep) cannot loop.
    let lastSeen: string | undefined
    let failing = false
    let delayMs = intervalMs
    let consecutiveUnchanged = 0
    let pollDeadline: ReturnType<typeof setTimeout> | undefined
    let cancelActivePoll: (() => void) | undefined

    /**
     * Runs a single lookup under the poll deadline. A lookup that hangs (or ignores the abort)
     * resolves as a failure at the deadline so the watch keeps scheduling, and any result arriving
     * after that deadline is discarded.
     */
    function fetchLatestWithDeadline(): Promise<{ info: LatestMessageInfo; parts: LatestMessagePart[] } | undefined> {
      return new Promise((resolve, reject) => {
        let settled = false
        const controller = new AbortController()
        const settle = (finish: () => void) => {
          if (settled) return
          settled = true
          if (pollDeadline !== undefined) {
            clearTimeout(pollDeadline)
            pollDeadline = undefined
          }
          cancelActivePoll = undefined
          finish()
        }
        pollDeadline = setTimeout(() => {
          settle(() => reject(new Error(`external session poll timed out after ${EXTERNAL_SESSION_POLL_TIMEOUT_MS}ms`)))
          controller.abort()
        }, EXTERNAL_SESSION_POLL_TIMEOUT_MS)
        // The deadline must never hold the process open at exit.
        pollDeadline.unref?.()
        cancelActivePoll = () => {
          settle(() => reject(new Error("external session watch stopped")))
          controller.abort()
        }
        try {
          Promise.resolve(input.fetchLatest(sessionID, { signal: controller.signal })).then(
            (latest) => settle(() => resolve(latest)),
            (error) => settle(() => reject(error)),
          )
        } catch (error) {
          settle(() => reject(error))
        }
      })
    }

    async function tick(): Promise<"changed" | "unchanged" | "covered" | "stopped"> {
      if (stopped) return "stopped"
      if (input.isLocallyCovered(sessionID)) {
        // Local events are authoritative now; compare afresh once the runtime goes idle.
        lastSeen = undefined
        return "covered"
      }
      const latest = await fetchLatestWithDeadline()
      if (stopped) return "stopped"
      // A local turn or disconnection may have taken over while the lookup was pending.
      if (input.isLocallyCovered(sessionID)) {
        lastSeen = undefined
        return "covered"
      }
      const remote = latestMessageFingerprint(latest?.info, latest?.parts)
      if (remote === lastSeen) return "unchanged"
      lastSeen = remote
      if (remote === input.localFingerprint(sessionID)) return "changed"
      await input.resync(sessionID)
      return "changed"
    }

    function schedule(): void {
      if (stopped) return
      timer = setTimer(
        () =>
          tick()
            .then((outcome) => {
              failing = false
              // A local turn ("covered") also restores the base interval, so the first
              // lookup after it is not left waiting on a backed-off timer.
              if (outcome === "changed" || outcome === "covered") {
                consecutiveUnchanged = 0
                delayMs = intervalMs
                return
              }
              if (outcome !== "unchanged") return
              consecutiveUnchanged += 1
              if (consecutiveUnchanged >= EXTERNAL_SESSION_POLL_BACKOFF_AFTER) {
                delayMs = Math.min(delayMs * EXTERNAL_SESSION_POLL_BACKOFF_FACTOR, maxIntervalMs)
              }
            })
            .catch((error) => {
              if (stopped) return
              // A failed resync must be retried on the next change, not skipped as already seen.
              lastSeen = undefined
              if (failing) return
              failing = true
              input.onError?.(sessionID, error)
            })
            .finally(schedule),
        delayMs,
      )
    }

    schedule()
    return () => {
      stopped = true
      cancelActivePoll?.()
      if (timer !== undefined) clearTimer(timer)
    }
  }

  return { watch }
}
