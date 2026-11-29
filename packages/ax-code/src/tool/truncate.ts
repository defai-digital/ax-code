import fs from "node:fs/promises"
import path from "path"
import type { Agent } from "../agent/agent"
import { evaluate } from "@/permission/evaluate"
import { Log } from "../util/log"
import { ToolID } from "./schema"
import { TRUNCATION_DIR } from "./truncation-dir"
import { MAX_LINES as _MAX_LINES, MAX_BYTES as _MAX_BYTES } from "@/constants/tool"

export namespace Truncate {
  const log = Log.create({ service: "truncation" })
  const RETENTION_MS = 7 * 24 * 60 * 60 * 1000
  const CLEANUP_INTERVAL_MS = 60 * 60 * 1000
  const MAX_DIR_BYTES = 200 * 1024 * 1024 // 200 MB disk cap

  export const MAX_LINES = _MAX_LINES
  export const MAX_BYTES = _MAX_BYTES
  export const DIR = TRUNCATION_DIR
  export const GLOB = path.join(TRUNCATION_DIR, "*")

  let cleanupStarted = false

  /** Short description of what kind of content was truncated, derived from
   *  the first few lines of the original output. Helps the LLM decide whether
   *  to re-read the full file or proceed with the truncated preview. */
  function contentHint(text: string): string {
    const first3Lines = text.split("\n").slice(0, 3).join("\n").slice(0, 200)
    if (!first3Lines) return "empty output"
    // Try to classify the content type heuristically
    const trimmed = first3Lines.trimStart()
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "JSON output"
    if (trimmed.startsWith("PASS") || trimmed.startsWith("FAIL") || trimmed.includes("test")) return "test output"
    if (trimmed.startsWith("error") || trimmed.startsWith("Error") || trimmed.includes("error:")) return "error output"
    if (trimmed.startsWith("<!DOCTYPE") || trimmed.startsWith("<html")) return "HTML output"
    if (
      trimmed.startsWith("```") ||
      trimmed.includes("function ") ||
      trimmed.includes("const ") ||
      trimmed.includes("import ")
    )
      return "code output"
    return first3Lines.length >= 200 ? `${first3Lines.slice(0, 180)}…` : first3Lines
  }

  export type Result =
    | { content: string; truncated: false }
    | {
        content: string
        truncated: true
        outputPath: string
        fullOutputPath: string
        originalSize: number
        truncatedTo: number
        contentHint: string
      }

  export interface Options {
    maxLines?: number
    maxBytes?: number
    direction?: "head" | "tail"
  }

  function hasTaskTool(agent?: Agent.Info) {
    if (!agent?.permission) return false
    return evaluate("task", "*", agent.permission).action !== "deny"
  }

  type Entry = { name: string; path: string; size: number; mtimeMs: number }

  /** UTF-8 byte length of a code point. */
  function codePointBytes(code: number): number {
    if (code < 0x80) return 1
    if (code < 0x800) return 2
    if (code < 0x10000) return 3
    return 4
  }

  /**
   * The longest prefix of `text` that fits in `maxBytes` UTF-8 bytes. The cut
   * lands on a character boundary, so a multi-byte character is never split.
   */
  function utf8Prefix(text: string, maxBytes: number): string {
    let bytes = 0
    let index = 0
    while (index < text.length) {
      const code = text.codePointAt(index)
      if (code === undefined) break
      const size = codePointBytes(code)
      if (bytes + size > maxBytes) break
      bytes += size
      index += code > 0xffff ? 2 : 1
    }
    return text.slice(0, index)
  }

  /**
   * The longest suffix of `text` that fits in `maxBytes` UTF-8 bytes. The cut
   * lands on a character boundary, so a multi-byte character is never split.
   */
  function utf8Suffix(text: string, maxBytes: number): string {
    const total = Buffer.byteLength(text, "utf-8")
    if (total <= maxBytes) return text
    // The suffix starts at the first character boundary at or after the byte
    // offset that the budget leaves behind.
    const budget = total - maxBytes
    let bytes = 0
    let index = 0
    while (index < text.length) {
      if (bytes >= budget) return text.slice(index)
      const code = text.codePointAt(index)
      if (code === undefined) break
      bytes += codePointBytes(code)
      index += code > 0xffff ? 2 : 1
    }
    return text.slice(index)
  }

  async function readEntries(): Promise<Entry[]> {
    const names = await fs
      .readdir(TRUNCATION_DIR)
      .then((all) => all.filter((name) => name.startsWith("tool_")).sort())
      .catch(() => [] as string[])
    const entries = await Promise.all(
      names.map(async (name): Promise<Entry | undefined> => {
        const entryPath = path.join(TRUNCATION_DIR, name)
        const stat = await fs.stat(entryPath).catch(() => undefined)
        if (!stat) return undefined
        return { name, path: entryPath, size: Number(stat.size), mtimeMs: stat.mtimeMs }
      }),
    )
    return entries
      .filter((entry): entry is Entry => entry !== undefined)
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
  }

  /** Remove a file, never throwing into the tool call. Returns true on success. */
  async function removeQuietly(filepath: string): Promise<boolean> {
    return fs.rm(filepath, { force: true }).then(
      () => true,
      (error) => {
        log.warn("failed to remove truncated output", { file: filepath, error })
        return false
      },
    )
  }

  export async function cleanup(now = Date.now()) {
    const cutoff = now - RETENTION_MS
    const entries = await readEntries()

    // Time-based cleanup
    for (const entry of entries) {
      if (entry.mtimeMs >= cutoff) continue
      await removeQuietly(entry.path)
    }

    // Size-based cleanup: filesystem mtimes preserve chronological order even
    // when the 36-bit timestamp embedded in tool IDs crosses its ~795-day wrap.
    const remaining = await readEntries()
    let totalSize = remaining.reduce((sum, entry) => sum + entry.size, 0)
    if (totalSize <= MAX_DIR_BYTES) return

    for (const entry of remaining) {
      if (totalSize <= MAX_DIR_BYTES) break
      // Only credit the freed space when the removal actually succeeded;
      // otherwise a failed delete would let the cap stay exceeded while
      // cleanup reports progress.
      const removed = await removeQuietly(entry.path)
      if (removed) totalSize -= entry.size
    }
  }

  function startCleanup() {
    if (cleanupStarted) return
    cleanupStarted = true
    cleanup().catch((error) => log.error("truncation cleanup failed", { error }))
    const timer = setInterval(() => {
      cleanup().catch((error) => log.error("truncation cleanup failed", { error }))
    }, CLEANUP_INTERVAL_MS)
    timer.unref()
  }

  export async function output(text: string, options: Options = {}, agent?: Agent.Info): Promise<Result> {
    startCleanup()

    const maxLines = options.maxLines ?? MAX_LINES
    const maxBytes = options.maxBytes ?? MAX_BYTES
    const direction = options.direction ?? "head"
    const lines = text.split("\n")
    // A trailing newline produces a phantom "" element that counts as a line
    // in the budget below. In tail direction it displaces a real line from
    // the preview; in both directions it can mark single-line text as
    // needing truncation. Drop it — the full text is preserved on disk.
    const droppedNewline = lines.length > 1 && lines[lines.length - 1] === ""
    if (droppedNewline) lines.pop()
    if (droppedNewline && text.endsWith("\r\n")) {
      // The CR of a CRLF ending is part of the dropped line ending as well.
      // Left on the last line it spent one byte of the preview budget there.
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1)
    }
    const totalBytes = Buffer.byteLength(text, "utf-8")

    // The budget is judged on what the lines hold. The dropped line ending is
    // immaterial content: counting it reported an output of maxBytes + 1
    // bytes as "...0 lines truncated..." and replaced it with a longer
    // marker that pointed at a spill file holding the same text.
    const linesBytes = droppedNewline ? totalBytes - (text.endsWith("\r\n") ? 2 : 1) : totalBytes
    if (lines.length <= maxLines && linesBytes <= maxBytes) {
      return { content: text, truncated: false } as const
    }

    const out: string[] = []
    let i = 0
    let bytes = 0
    let hitBytes = false

    if (direction === "head") {
      for (i = 0; i < lines.length && i < maxLines; i++) {
        const size = Buffer.byteLength(lines[i], "utf-8") + (i > 0 ? 1 : 0)
        if (bytes + size > maxBytes) {
          hitBytes = true
          // The line alone exceeds the budget, so no complete line fits.
          // Preview a byte-capped prefix of it instead of showing nothing.
          // Only blank lines so far counts as nothing shown.
          // Skip it when the blank lines already used the budget: the
          // separator alone would push the preview past maxBytes.
          const separator = i > 0 ? 1 : 0
          const room = maxBytes - bytes - separator
          if (room > 0 && !out.some((line) => line !== "")) {
            const prefix = utf8Prefix(lines[i], room)
            out.push(prefix)
            bytes += Buffer.byteLength(prefix, "utf-8") + separator
          }
          break
        }
        out.push(lines[i])
        bytes += size
      }
    } else {
      for (i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
        const size = Buffer.byteLength(lines[i], "utf-8") + (out.length > 0 ? 1 : 0)
        if (bytes + size > maxBytes) {
          hitBytes = true
          // The line alone exceeds the budget, so no complete line fits.
          // Preview a byte-capped suffix of it instead of showing nothing.
          // Trailing blank lines can precede the oversized line in `out`, so
          // test for content rather than the line count.
          const separator = out.length > 0 ? 1 : 0
          const room = maxBytes - bytes - separator
          if (room > 0 && !out.some((line) => line !== "")) {
            const suffix = utf8Suffix(lines[i], room)
            out.unshift(suffix)
            bytes += Buffer.byteLength(suffix, "utf-8") + separator
          }
          break
        }
        out.unshift(lines[i])
        bytes += size
      }
    }

    const removed = hitBytes ? totalBytes - bytes : lines.length - out.length
    const unit = hitBytes ? "bytes" : "lines"
    const preview = out.join("\n")
    const file = path.join(TRUNCATION_DIR, ToolID.ascending())

    await fs.mkdir(TRUNCATION_DIR, { recursive: true })
    await fs.writeFile(file, text)

    const hint = hasTaskTool(agent)
      ? `The tool call succeeded but the output was truncated. Full output saved to: ${file}\nUse the Task tool to have explore agent process this file with Grep and Read (with offset/limit). Do NOT read the full file yourself - delegate to save context.`
      : `The tool call succeeded but the output was truncated. Full output saved to: ${file}\nUse Grep to search the full content or Read with offset/limit to view specific sections.`

    return {
      content:
        direction === "head"
          ? `${preview}\n\n...${removed} ${unit} truncated...\n\n${hint}`
          : `...${removed} ${unit} truncated...\n\n${hint}\n\n${preview}`,
      truncated: true,
      outputPath: file,
      fullOutputPath: file,
      originalSize: totalBytes,
      truncatedTo: bytes,
      contentHint: contentHint(text),
    } as const
  }
}
