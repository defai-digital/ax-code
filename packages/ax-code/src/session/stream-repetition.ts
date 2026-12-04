/**
 * In-stream repetition guard.
 *
 * The existing loop guards (doom-loop cycle detection, repeated-failure
 * trace, tool-only turn caps) all operate on *completed* turns. A model that
 * falls into a repetition loop inside a single streaming response — local
 * quantized models do this readily on repetitive edit tasks — produces none
 * of those signals: tokens keep flowing, the heartbeat stays fresh, and the
 * TUI spins forever with no error.
 *
 * This guard watches the raw text/reasoning deltas of one stream and detects
 * two repetition shapes over sliding windows:
 *
 * - `segment`: the same prose line (>= MIN_SEGMENT_CHARS) appears
 *   MAX_SEGMENT_REPEATS+ times in the prose segment window. Catches the common
 *   "same plan sentence re-emitted between re-reads of the same code" loop.
 *   Complete fenced blocks count as single units: distinct tests often share
 *   lines.
 * - `tail`: the larger raw tail window ends with the same unit repeated
 *   back-to-back. Catches single-line streams with no paragraph breaks
 *   ("foo foo foo ...") and whole fenced blocks repeated verbatim.
 *
 * Checks are throttled (every CHECK_INTERVAL_CHARS appended, only after
 * MIN_TOTAL_CHARS total) so the per-delta cost stays negligible.
 */

import { sliceCodeUnits } from "@/util/format"

export namespace StreamRepetition {
  /** Don't evaluate anything until this much text has streamed. */
  export const MIN_TOTAL_CHARS = 4096
  /** Sliding window kept for prose segment analysis. */
  export const WINDOW_CHARS = 6144
  /** Sliding window kept for the raw back-to-back tail check. */
  export const TAIL_WINDOW_CHARS = 12288
  /** Run the checks at most once per this many appended chars. */
  export const CHECK_INTERVAL_CHARS = 512
  /** Prose lines shorter than this are ignored by the segment check. */
  export const MIN_SEGMENT_CHARS = 40
  /** A prose line appearing more than this many times in the window is a loop. */
  export const MAX_SEGMENT_REPEATS = 3
  /** Shortest / longest unit considered by the back-to-back tail check. */
  export const MIN_TAIL_UNIT_CHARS = 30
  /** Consecutive repeats of the unit required at the tail. */
  export const MIN_TAIL_REPEATS = 3
  // Cover multiline code loops too: shared lines are excluded from the prose
  // check, but three copies of an entire code block can fit in the raw tail
  // window. Derived from the tail window, not the (smaller) segment window.
  export const MAX_TAIL_UNIT_CHARS = Math.floor(TAIL_WINDOW_CHARS / MIN_TAIL_REPEATS)
  /** Cap on anchor occurrences scanned per tail check (cost bound). */
  const MAX_ANCHOR_OCCURRENCES = 64
  /** Cap unique paragraph keys counted per window (cost bound). */
  const MAX_SEGMENT_KEYS = 256
  /**
   * A structural Markdown row: a thematic break (three or more of one symbol,
   * `-`, `_` or `*`, with optional spaces between them) or a GFM table
   * delimiter row (cells of dashes and colons between optional pipes). Each
   * alternative has a single way to consume a run, so a long non-matching line
   * cannot backtrack. A line that mixes the symbols is content, not a break.
   */
  const STRUCTURAL_ROW =
    /^ {0,3}(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,}|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?)$/
  /**
   * Block-quote markers are layout, not content: `> ---` is the same
   * structural row as `---`. One marker per nesting level, each followed by
   * at most one blank. What follows keeps its own indentation, so the
   * indented-code rule applies inside a quote as well.
   */
  const BLOCK_QUOTE_PREFIX = /^(?: {0,3}>[ \t]?)+/

  export type Detection = {
    kind: "segment" | "tail"
    /** The repeated unit, truncated for display. */
    unit: string
    count: number
  }

  /**
   * Evict the expired prefix of the lazily compacted tail window: whole
   * chunks that fit in `excess` are dropped and the next chunk is clipped by
   * what remains. The expired chunks leave with a single `splice`: evicting
   * one chunk at a time with `shift()` moved every remaining chunk on each
   * step, and a character stream keeps one chunk per unit, so each
   * compaction did about 12,000 shifts over a 24,000-element array (a
   * ~25 ms stall on the event loop). Exported so a test can pin that.
   */
  export function evictWindowPrefix(chunks: string[], excess: number): { dropped: number; clipped: number } {
    let count = 0
    while (count < chunks.length && chunks[count]!.length <= excess) {
      excess -= chunks[count]!.length
      count++
    }
    const dropped = count > 0 ? chunks.splice(0, count).reduce((sum, chunk) => sum + chunk.length, 0) : 0
    let clipped = 0
    if (chunks.length > 0 && excess > 0) {
      chunks[0] = chunks[0]!.slice(excess)
      clipped = excess
    }
    return { dropped, clipped }
  }

  export type Options = {
    minTotalChars?: number
    windowChars?: number
    checkIntervalChars?: number
    minSegmentChars?: number
    maxSegmentRepeats?: number
    minTailUnitChars?: number
    maxTailUnitChars?: number
    minTailRepeats?: number
  }

  function normalizeSegment(raw: string): string {
    return raw.trim().replace(/\s+/g, " ")
  }

  type Segment = { start: number; text: string; kind: "prose" | "code" }

  function detectSegmentRepeat(segments: Segment[], maxRepeats: number): Detection | undefined {
    const counts = new Map<string, number>()
    for (const segment of segments) {
      const key = `${segment.kind}:${segment.text}`
      const count = (counts.get(key) ?? 0) + 1
      if (count > maxRepeats) {
        return { kind: "segment", unit: segment.text.slice(0, 200), count }
      }
      if (counts.size >= MAX_SEGMENT_KEYS && !counts.has(key)) continue
      counts.set(key, count)
    }
    return undefined
  }

  function detectTailRepeat(
    window: string,
    minUnitChars: number,
    maxUnitChars: number,
    minRepeats: number,
  ): Detection | undefined {
    const anchor = window.slice(-minUnitChars)
    if (anchor.length < minUnitChars) return undefined
    const anchorStart = window.length - minUnitChars
    // Scan anchor occurrences backwards from the tail: the closest one yields
    // the smallest candidate period, which is the loop's true unit. Scanning
    // forwards would hit far-away occurrences first whose periods exceed
    // maxUnitChars and exhaust the scan budget before reaching the real one.
    let from = anchorStart - 1
    let scanned = 0
    while (scanned < MAX_ANCHOR_OCCURRENCES) {
      const p = window.lastIndexOf(anchor, from)
      if (p === -1) break
      scanned++
      from = p - 1
      // In a periodic string the anchor recurs exactly at the period, so the
      // distance from this occurrence to the tail anchor is a candidate period.
      const period = anchorStart - p
      if (period > maxUnitChars) break // periods only grow from here backwards
      if (period < minUnitChars) continue
      const unit = window.slice(window.length - period)
      // Verify the window ends with >= minRepeats consecutive copies of the unit.
      const runLength = period * minRepeats
      if (runLength > window.length) continue
      const tail = window.slice(window.length - runLength)
      if (tail === unit.repeat(minRepeats)) {
        let count = minRepeats
        while (window.length - (count + 1) * period >= 0) {
          const prev = window.slice(window.length - (count + 1) * period, window.length - count * period)
          if (prev !== unit) break
          count++
        }
        return { kind: "tail", unit: unit.slice(0, 200), count }
      }
    }
    return undefined
  }

  export function create(options: Options = {}) {
    const minTotalChars = options.minTotalChars ?? MIN_TOTAL_CHARS
    const windowChars = options.windowChars ?? WINDOW_CHARS
    // An explicit windowChars keeps its old meaning for both checks; otherwise
    // the raw tail check gets a larger default so whole code blocks fit.
    const tailWindowChars = options.windowChars ?? TAIL_WINDOW_CHARS
    const checkIntervalChars = options.checkIntervalChars ?? CHECK_INTERVAL_CHARS
    const minSegmentChars = options.minSegmentChars ?? MIN_SEGMENT_CHARS
    const maxSegmentRepeats = options.maxSegmentRepeats ?? MAX_SEGMENT_REPEATS
    const minTailUnitChars = options.minTailUnitChars ?? MIN_TAIL_UNIT_CHARS
    const maxTailUnitChars = options.maxTailUnitChars ?? MAX_TAIL_UNIT_CHARS
    const minTailRepeats = options.minTailRepeats ?? MIN_TAIL_REPEATS

    let total = 0
    let sinceCheck = 0
    let segments: Segment[] = []
    let pendingLine = ""
    let lineLength = 0
    let lineStart = 0
    let fence:
      | { marker: string; length: number; start: number; body: string; overflow: boolean; quoteDepth: number }
      | undefined

    // The raw tail window is accumulated lazily: appending chunk strings to a
    // list and compacting it only past twice the window size avoids copying
    // the whole (up to TAIL_WINDOW_CHARS) window on every delta. The window
    // string is materialized only when a check actually fires; the result is
    // byte-identical to eagerly keeping `text.slice(-tailWindowChars)`.
    let windowChunks: string[] = []
    let windowLength = 0
    const appendWindow = (chunk: string) => {
      windowChunks.push(chunk)
      windowLength += chunk.length
      if (windowLength <= tailWindowChars * 2) return
      const evicted = evictWindowPrefix(windowChunks, windowLength - tailWindowChars)
      windowLength -= evicted.dropped + evicted.clipped
    }
    // The last min(total, tailWindowChars) characters of everything appended.
    const materializeWindow = (): string => {
      if (windowLength <= tailWindowChars) return windowChunks.join("")
      const parts: string[] = []
      let keep = tailWindowChars
      for (let i = windowChunks.length - 1; i >= 0 && keep > 0; i--) {
        const chunk = windowChunks[i]
        if (chunk.length <= keep) {
          parts.push(chunk)
          keep -= chunk.length
        } else {
          parts.push(chunk.slice(chunk.length - keep))
          keep = 0
        }
      }
      return parts.reverse().join("")
    }

    const pruneSegments = (end: number) => {
      while (segments.length && segments[0].start < end - windowChars) segments.shift()
    }
    const recordSegment = (raw: string, start: number, kind: Segment["kind"]) => {
      // Block-quote markers are layout, not content: `> ---` is the same
      // structural row as `---`.
      const content = raw.replace(BLOCK_QUOTE_PREFIX, "")
      // CommonMark indented code is not prose, inside a quote or not.
      // Generated examples often share an identical setup line, which must not
      // count toward prose repetition.
      if (kind === "prose" && /^(?: {4}|\t)/.test(content)) return
      // Structural rows are the same text in every table and section of a long
      // answer. Counted as a repeated paragraph, they stopped answers that
      // merely document many tables. Trailing blanks are dropped first: lines
      // are split on LF, so a CRLF row still ends with CR.
      if (kind === "prose" && STRUCTURAL_ROW.test(content.trimEnd())) return
      // Whitespace inside code can be data (for example a string literal).
      const text = kind === "code" ? raw.trim() : normalizeSegment(raw)
      if (text.length >= minSegmentChars) segments.push({ start, text, kind })
    }

    // Parse only complete lines, independently of delta/window boundaries.
    // Raw offsets expire entire units; a clipped or unfinished line cannot
    // spuriously match an earlier line. Fence bodies are bounded too, and only
    // complete blocks wholly inside the window participate in segment counts.
    const appendSegments = (delta: string) => {
      let offset = 0
      while (offset < delta.length) {
        const newline = delta.indexOf("\n", offset)
        const end = newline === -1 ? delta.length : newline
        const length = end - offset
        pendingLine += delta.slice(offset, offset + Math.min(length, windowChars - pendingLine.length))
        lineLength += length
        if (newline === -1) break

        const lineEnd = lineStart + lineLength + 1
        pruneSegments(lineEnd)
        const quotePrefix = BLOCK_QUOTE_PREFIX.exec(pendingLine)?.[0] ?? ""
        const quoteDepth = quotePrefix ? quotePrefix.split(">").length - 1 : 0
        // Fenced code cannot continue lazily outside its block quote.
        if (fence && quoteDepth < fence.quoteDepth) {
          if (!fence.overflow && lineStart - fence.start <= windowChars) {
            recordSegment(fence.body, fence.start, "code")
          }
          fence = undefined
        }
        const delimiter =
          lineLength <= windowChars && (!fence || quoteDepth === fence.quoteDepth)
            ? /^ {0,3}(`{3,}|~{3,})(.*)\r?$/.exec(pendingLine.slice(quotePrefix.length))
            : null
        if (fence) {
          if (lineEnd - fence.start > windowChars) {
            fence.body = ""
            fence.overflow = true
          }
          if (
            delimiter &&
            delimiter[1][0] === fence.marker &&
            delimiter[1].length >= fence.length &&
            !delimiter[2].trim()
          ) {
            if (!fence.overflow) recordSegment(fence.body, fence.start, "code")
            fence = undefined
          } else if (!fence.overflow) {
            fence.body += pendingLine + "\n"
          }
        } else if (delimiter && (delimiter[1][0] !== "`" || !delimiter[2].includes("`"))) {
          fence = {
            marker: delimiter[1][0],
            length: delimiter[1].length,
            start: lineStart,
            body: "",
            overflow: false,
            quoteDepth,
          }
        } else if (lineLength <= windowChars) {
          recordSegment(pendingLine, lineStart, "prose")
        }
        pendingLine = ""
        lineLength = 0
        lineStart = lineEnd
        offset = newline + 1
      }
    }

    return {
      /** Feed one streamed delta. Returns a Detection the first time a loop trips. */
      push(delta: string): Detection | undefined {
        // Check at fixed character boundaries, not provider delta boundaries.
        // A large delta must not evict a real loop before it is examined.
        for (let offset = 0; offset < delta.length; ) {
          const untilCheck = Math.max(1, minTotalChars - total, checkIntervalChars - sinceCheck)
          const chunk = delta.slice(offset, offset + untilCheck)
          offset += chunk.length
          total += chunk.length
          appendWindow(chunk)
          appendSegments(chunk)
          pruneSegments(total)
          sinceCheck += chunk.length
          if (total < minTotalChars || sinceCheck < checkIntervalChars) continue
          sinceCheck = 0
          const detection =
            detectSegmentRepeat(segments, maxSegmentRepeats) ??
            detectTailRepeat(materializeWindow(), minTailUnitChars, maxTailUnitChars, minTailRepeats)
          if (detection) return detection
        }
        return undefined
      },
      /** Reset accumulated state (e.g. at a new step within the same stream). */
      reset() {
        total = 0
        windowChunks = []
        windowLength = 0
        sinceCheck = 0
        segments = []
        pendingLine = ""
        lineLength = 0
        lineStart = 0
        fence = undefined
      },
    }
  }

  /** Characters of a looped part kept when persisting the aborted turn. */
  export const TRUNCATED_LOOP_HEAD_CHARS = 2000

  /**
   * Truncate text captured from a looped stream before it is persisted.
   * Keeping the full repetition would re-induce the same pattern when the
   * aborted message is fed back on retry, and bloats storage — the head
   * (usually the model's actual plan) is the only part worth keeping.
   */
  export function truncateLoopedText(text: string, headChars = TRUNCATED_LOOP_HEAD_CHARS): string {
    if (text.length <= headChars) return text
    const head = sliceCodeUnits(text, headChars)
    const omitted = text.length - head.length
    return head + `\n\n[${omitted} characters omitted: repetitive output removed by the output-loop guard]`
  }
}
