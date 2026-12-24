// Ripgrep utility functions
import path from "path"
import { createHash } from "crypto"
import { Global } from "../global"
import fs from "fs/promises"
import z from "zod"
import { NamedError } from "@ax-code/util/error"
import { lazy } from "../util/lazy"

import { Filesystem } from "../util/filesystem"
import { Process } from "../util/process"
import { which } from "../util/which"
import { StringDecoder } from "node:string_decoder"

import { ZipReader, BlobReader, BlobWriter } from "@zip.js/zip.js"
import { Log } from "@/util/log"
import { NativePerf } from "../perf/native"
import { NativeAddon } from "../native/addon"
import { runNativeScan } from "../native/scan"
import { Ssrf } from "@/util/ssrf"
import { Env } from "@/util/env"
import { parseJsonPayload } from "@/util/json-value"
export namespace Ripgrep {
  const log = Log.create({ service: "ripgrep" })
  const Stats = z.object({
    elapsed: z.object({
      secs: z.number(),
      nanos: z.number(),
      human: z.string(),
    }),
    searches: z.number(),
    searches_with_match: z.number(),
    bytes_searched: z.number(),
    bytes_printed: z.number(),
    matched_lines: z.number(),
    matches: z.number(),
  })

  const Begin = z.object({
    type: z.literal("begin"),
    data: z.object({
      path: z.object({
        text: z.string(),
      }),
    }),
  })

  export const Match = z.object({
    type: z.literal("match"),
    data: z.object({
      path: z.object({
        text: z.string(),
      }),
      lines: z.object({
        text: z.string(),
      }),
      line_number: z.number(),
      absolute_offset: z.number(),
      submatches: z.array(
        z.object({
          match: z.object({
            text: z.string(),
          }),
          start: z.number(),
          end: z.number(),
        }),
      ),
    }),
  })

  const End = z.object({
    type: z.literal("end"),
    data: z.object({
      path: z.object({
        text: z.string(),
      }),
      binary_offset: z.number().nullable(),
      stats: Stats,
    }),
  })

  const Summary = z.object({
    type: z.literal("summary"),
    data: z.object({
      elapsed_total: z.object({
        human: z.string(),
        nanos: z.number(),
        secs: z.number(),
      }),
      stats: Stats,
    }),
  })

  const Result = z.union([Begin, Match, End, Summary])

  export type Result = z.infer<typeof Result>
  export type Match = z.infer<typeof Match>
  export type Begin = z.infer<typeof Begin>
  export type End = z.infer<typeof End>
  export type Summary = z.infer<typeof Summary>

  export function decodeJsonResult(value: unknown): Result | undefined {
    const decoded = Result.safeParse(value)
    return decoded.success ? decoded.data : undefined
  }

  export function parseJsonLine(line: string): Result | undefined {
    const parsed = parseJsonPayload(line)
    if (parsed === undefined) return undefined
    return decodeJsonResult(parsed)
  }

  const PLATFORM = {
    "arm64-darwin": { platform: "aarch64-apple-darwin", extension: "tar.gz" },
    "arm64-linux": {
      platform: "aarch64-unknown-linux-gnu",
      extension: "tar.gz",
    },
    "x64-darwin": { platform: "x86_64-apple-darwin", extension: "tar.gz" },
    "x64-linux": { platform: "x86_64-unknown-linux-musl", extension: "tar.gz" },
    "arm64-win32": { platform: "aarch64-pc-windows-msvc", extension: "zip" },
    "x64-win32": { platform: "x86_64-pc-windows-msvc", extension: "zip" },
  } as const

  // A pattern ripgrep cannot compile is the caller's input, not a server fault.
  export const InvalidPatternError = NamedError.create(
    "RipgrepInvalidPatternError",
    z.object({
      message: z.string(),
    }),
  )

  export const ExtractionFailedError = NamedError.create(
    "RipgrepExtractionFailedError",
    z.object({
      filepath: z.string(),
      stderr: z.string(),
    }),
  )

  export const UnsupportedPlatformError = NamedError.create(
    "RipgrepUnsupportedPlatformError",
    z.object({
      platform: z.string(),
    }),
  )

  export const DownloadFailedError = NamedError.create(
    "RipgrepDownloadFailedError",
    z.object({
      url: z.string(),
      status: z.number(),
    }),
  )

  export const IntegrityError = NamedError.create(
    "RipgrepIntegrityError",
    z.object({
      url: z.string(),
      expected: z.string(),
      actual: z.string(),
    }),
  )

  export const ChecksumParseError = NamedError.create(
    "RipgrepChecksumParseError",
    z.object({
      url: z.string(),
    }),
  )

  async function fetchReleaseAsset(url: string) {
    // Bounded like the tar extraction below: a stalled GitHub connection must
    // not wedge the lazy filepath singleton for the process lifetime.
    const response = await Ssrf.pinnedFetch(url, { label: "ripgrep", signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new DownloadFailedError({ url, status: response.status })
    return Buffer.from(await response.arrayBuffer())
  }

  async function fetchExpectedSha256(url: string) {
    const checksumUrl = `${url}.sha256`
    const body = await fetchReleaseAsset(checksumUrl).then((buffer) => buffer.toString("utf8"))
    const match = body.match(/\b[a-f0-9]{64}\b/i)
    if (!match) throw new ChecksumParseError({ url: checksumUrl })
    return match[0].toLowerCase()
  }

  const state = lazy(async () => {
    const system = which("rg")
    if (system) {
      const stat = await fs.stat(system).catch(() => undefined)
      if (stat?.isFile()) return { filepath: system }
      log.warn("bun.which returned invalid rg path", { filepath: system })
    }
    const filepath = path.join(Global.Path.bin, "rg" + (process.platform === "win32" ? ".exe" : ""))

    if (!(await Filesystem.exists(filepath))) {
      const platformKey = `${process.arch}-${process.platform}` as keyof typeof PLATFORM
      const config = PLATFORM[platformKey]
      if (!config) throw new UnsupportedPlatformError({ platform: platformKey })

      const version = "14.1.1"
      const filename = `ripgrep-${version}-${config.platform}.${config.extension}`
      const url = `https://github.com/BurntSushi/ripgrep/releases/download/${version}/${filename}`

      const expectedHash = await fetchExpectedSha256(url)
      const archive = await fetchReleaseAsset(url)
      const actualHash = createHash("sha256").update(archive).digest("hex")
      if (actualHash !== expectedHash) {
        throw new IntegrityError({ url, expected: expectedHash, actual: actualHash })
      }

      const archivePath = path.join(Global.Path.bin, filename)
      await Filesystem.write(archivePath, archive)
      if (config.extension === "tar.gz") {
        try {
          const args = ["tar", "-xzf", archivePath, "--strip-components=1"]

          if (platformKey.endsWith("-darwin")) args.push("--include=*/rg")
          if (platformKey.endsWith("-linux")) args.push("--wildcards", "*/rg")

          const commandTimeoutMs = 30_000
          const proc = Process.spawn(args, {
            cwd: Global.Path.bin,
            timeout: commandTimeoutMs,
            stderr: "pipe",
            stdout: "ignore",
          })
          const hasExited = () => proc.exitCode !== null || proc.signalCode !== null
          try {
            const [stderr, exit] = await Promise.all([
              proc.stderr ? Process.drain(proc.stderr).then((buffer) => buffer.toString("utf8")) : Promise.resolve(""),
              proc.exited,
            ])
            if (exit === 124) {
              throw new Error(`ripgrep extraction timed out after ${commandTimeoutMs / 1000}s`)
            }
            if (exit !== 0) {
              throw new ExtractionFailedError({
                filepath,
                stderr,
              })
            }
          } catch (error) {
            if (!hasExited()) {
              await Process.killProcessTree(proc).catch(() => {})
            }
            throw error
          }
        } finally {
          await fs.unlink(archivePath).catch(() => {})
        }
      }
      if (config.extension === "zip") {
        const zipFileReader = new ZipReader(new BlobReader(new Blob([archive])))
        try {
          const entries = await zipFileReader.getEntries()
          let rgEntry: any
          for (const entry of entries) {
            if (entry.filename.endsWith("rg.exe")) {
              rgEntry = entry
              break
            }
          }

          if (!rgEntry) {
            throw new ExtractionFailedError({
              filepath: archivePath,
              stderr: "rg.exe not found in zip archive",
            })
          }

          const rgBlob = await rgEntry.getData(new BlobWriter())
          if (!rgBlob) {
            throw new ExtractionFailedError({
              filepath: archivePath,
              stderr: "Failed to extract rg.exe from zip archive",
            })
          }
          await Filesystem.write(filepath, Buffer.from(await rgBlob.arrayBuffer()))
        } finally {
          // Always close the reader — error paths previously leaked file
          // handles by throwing before reaching the close() call.
          try {
            await zipFileReader.close()
          } catch {}
          // Remove the downloaded archive on every outcome, like the tar path.
          await fs.unlink(archivePath).catch(() => {})
        }
      }
      if (!platformKey.endsWith("-win32")) await fs.chmod(filepath, 0o755)
    }

    return {
      filepath,
    }
  })

  export async function filepath() {
    const { filepath } = await state()
    return filepath
  }

  export async function* files(input: {
    cwd: string
    glob?: string[]
    hidden?: boolean
    follow?: boolean
    maxDepth?: number
    /**
     * Stop after yielding this many files. Bounded callers (a preview tree, LSP
     * language probing) should always set this: the native walker collects its
     * whole result set before yielding, so without a limit a huge directory
     * forces a full synchronous walk even when the consumer `break`s early.
     */
    limit?: number
    signal?: AbortSignal
  }) {
    input.signal?.throwIfAborted()

    // A non-positive limit means "no limit" so callers can pass a computed value
    // through without a sentinel.
    const limit = typeof input.limit === "number" && input.limit > 0 ? Math.trunc(input.limit) : undefined

    // Use asynchronous native scans only; older addons use the subprocess path.
    const native = NativeAddon.fs()
    if (native?.walkFilesAsync && native.ScanCancellation) {
      try {
        const results = await NativePerf.runAsync(
          "fs.walkFiles",
          {
            cwd: input.cwd,
            glob: input.glob?.length ?? 0,
            hidden: input.hidden ?? true,
            maxDepth: input.maxDepth,
          },
          () =>
            runNativeScan(
              () => new native.ScanCancellation(),
              (cancellation) =>
                native.walkFilesAsync(
                  input.cwd,
                  JSON.stringify({
                    glob: input.glob,
                    hidden: input.hidden,
                    maxDepth: input.maxDepth,
                    limit,
                  }),
                  cancellation,
                ),
              input.signal,
            ),
        )
        for (const file of results) {
          input.signal?.throwIfAborted()
          yield file
        }
        return
      } catch (e: any) {
        if (e?.code !== "MODULE_NOT_FOUND" && e?.code !== "ERR_MODULE_NOT_FOUND") throw e
      }
    }

    const args = [await filepath(), "--files"]
    if (input.follow) args.push("--follow")
    if (input.hidden !== false) args.push("--hidden")
    if (input.maxDepth !== undefined) args.push(`--max-depth=${input.maxDepth}`)
    if (input.glob) {
      for (const g of input.glob) {
        args.push(`--glob=${g}`)
      }
    }
    // Appended after caller globs: ripgrep's last matching glob wins, so an
    // earlier exclusion could be re-included by a broad caller pattern.
    args.push("--glob=!.git")

    // Guard against invalid cwd to provide a consistent ENOENT error.
    const cwdStat = await fs.stat(input.cwd).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
      throw error
    })
    if (!cwdStat?.isDirectory()) {
      throw Object.assign(new Error(`No such file or directory: '${input.cwd}'`), {
        code: "ENOENT",
        errno: -2,
        path: input.cwd,
      })
    }

    const proc = Process.spawn(args, {
      cwd: input.cwd,
      stdout: "pipe",
      stderr: "ignore",
      abort: input.signal,
      env: Env.sanitize(),
    })

    if (!proc.stdout) {
      throw new Error("Process output not available")
    }
    const stop = () => {
      if (proc.exitCode !== null || proc.signalCode !== null) return
      return Process.killProcessTree(proc).catch(() => {})
    }

    try {
      let buffer = ""
      let yielded = 0
      // Pipe chunks can split a multi-byte UTF-8 filename; a StringDecoder
      // carries the partial sequence instead of emitting U+FFFD garbage.
      const decoder = new StringDecoder("utf8")
      const stream = proc.stdout as AsyncIterable<Buffer | string>
      for await (const chunk of stream) {
        input.signal?.throwIfAborted()

        buffer += typeof chunk === "string" ? chunk : decoder.write(chunk)
        // Handle both Unix (\n) and Windows (\r\n) line endings
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ""

        for (const line of lines) {
          if (!line) continue
          yield line
          // Match the native walker's early-stop so both backends honor `limit`.
          // Returning kills the subprocess via the `finally` block below.
          if (limit !== undefined && ++yielded >= limit) return
        }
      }

      if (proc.outputTruncated) {
        // Process.spawn forced EOF on the pipe after ripgrep exited, so paths
        // still unread at that point were dropped.
        log.warn("file list may be incomplete because the ripgrep output pipe was truncated", {
          cwd: input.cwd,
        })
      }

      buffer += decoder.end()
      if (buffer && !(limit !== undefined && yielded >= limit)) yield buffer
      await proc.exited

      input.signal?.throwIfAborted()
    } finally {
      await stop()
    }
  }

  export async function tree(input: { cwd: string; limit?: number; signal?: AbortSignal }) {
    log.info("tree", input)
    const files = await Array.fromAsync(Ripgrep.files({ cwd: input.cwd, limit: input.limit, signal: input.signal }))
    interface Node {
      name: string
      children: Map<string, Node>
    }

    function dir(node: Node, name: string) {
      const existing = node.children.get(name)
      if (existing) return existing
      const next = { name, children: new Map() }
      node.children.set(name, next)
      return next
    }

    const root: Node = { name: "", children: new Map() }
    for (const file of files) {
      const parts = file.split(path.sep)
      // Only the tool-state directory itself is excluded; a substring test would
      // also drop legitimate paths like `docs/x.ax-code.json`.
      if (parts.includes(".ax-code")) continue
      if (parts.length < 2) continue
      let node = root
      for (const part of parts.slice(0, -1)) {
        node = dir(node, part)
      }
    }

    function count(node: Node): number {
      let total = 0
      for (const child of node.children.values()) {
        total += 1 + count(child)
      }
      return total
    }

    const total = count(root)
    const limit = input.limit ?? total
    const lines: string[] = []
    const queue: { node: Node; path: string }[] = []
    for (const child of Array.from(root.children.values()).sort((a, b) => a.name.localeCompare(b.name))) {
      queue.push({ node: child, path: child.name })
    }

    let used = 0
    for (let i = 0; i < queue.length && used < limit; i++) {
      const { node, path } = queue[i]
      lines.push(path)
      used++
      for (const child of Array.from(node.children.values()).sort((a, b) => a.name.localeCompare(b.name))) {
        queue.push({ node: child, path: `${path}/${child.name}` })
      }
    }

    if (total > used) lines.push(`[${total - used} truncated]`)

    return lines.join("\n")
  }

  export async function search(input: {
    cwd: string
    pattern: string
    glob?: string[]
    limit?: number
    follow?: boolean
  }) {
    const limit = normalizeLimit(input.limit)
    if (limit === 0) return []
    // A NUL cannot travel in a process argument; spawn would throw a TypeError.
    if (input.pattern.includes("\0")) throw new InvalidPatternError({ message: "Search pattern contains a NUL byte" })
    const args = [`${await filepath()}`, "--json", "--hidden"]
    if (input.follow) args.push("--follow")

    if (input.glob) {
      for (const g of input.glob) {
        args.push(`--glob=${g}`)
      }
    }
    // Appended after caller globs: ripgrep's last matching glob wins.
    args.push("--glob=!.git")

    if (limit !== undefined) {
      args.push(`--max-count=${limit}`)
    }

    args.push("--")
    args.push(input.pattern)

    const result = await Process.text(args, {
      cwd: input.cwd,
      nothrow: true,
    })
    if (result.code === 2) {
      if (!result.text.trim()) {
        const message = `ripgrep failed: ${result.stderr}`
        if (/regex parse error/i.test(String(result.stderr))) throw new InvalidPatternError({ message })
        throw new Error(message)
      }
      // Exit 2 marks partial errors (an unreadable file, a vanished directory);
      // stdout still carries every match already found, so keep parsing it.
      log.warn("ripgrep error", { code: result.code, stderr: result.stderr })
    } else if (result.code !== 0) {
      return []
    }

    // Handle both Unix (\n) and Windows (\r\n) line endings
    const lines = result.text.trim().split(/\r?\n/).filter(Boolean)
    // Parse JSON lines from ripgrep output

    const matches = []
    for (const line of lines) {
      const parsed = parseJsonLine(line)
      if (parsed?.type === "match") matches.push(parsed.data)
    }
    return limit === undefined ? matches : matches.slice(0, limit)
  }

  function normalizeLimit(limit: number | undefined) {
    if (limit === undefined) return undefined
    if (!Number.isFinite(limit)) return 0
    return Math.max(0, Math.floor(limit))
  }
}
