import { describe, test, expect, vi } from "vitest"
import fs from "node:fs/promises"
import { Truncate } from "../../src/tool/truncate"
import { Identifier } from "../../src/id/id"
import { Process } from "../../src/util/process"
import { Filesystem } from "../../src/util/filesystem"
import path from "path"

// Node freezes builtin module namespaces; re-export through a vi.mock factory so
// vi.spyOn(fs, "rm") can install a spy without mutating the real builtin.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return { ...actual, default: { ...(actual as any).default } }
})

const FIXTURES_DIR = path.join(import.meta.dirname, "fixtures")
const ROOT = path.resolve(import.meta.dirname, "..", "..")

describe("Truncate", () => {
  describe("output", () => {
    test("truncates large json file by bytes", async () => {
      const content = await Filesystem.readText(path.join(FIXTURES_DIR, "models-api.json"))
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("truncated...")
      if (result.truncated) expect(result.outputPath).toBeDefined()
    })

    test("returns content unchanged when under limits", async () => {
      const content = "line1\nline2\nline3"
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(false)
      expect(result.content).toBe(content)
    })

    test("does not treat a trailing newline as an extra line", async () => {
      const content = "only-one-line\n"
      const result = await Truncate.output(content, { maxLines: 1 })

      expect(result.truncated).toBe(false)
      expect(result.content).toBe(content)
    })

    test("does not report a trailing newline one byte over the budget as truncated", async () => {
      // Every line fits; only the newline that ends the last line exceeds the
      // budget. This was reported as "...0 lines truncated..." and replaced by
      // a longer marker that also pointed at a spill file holding the same text.
      const content = "a".repeat(2048) + "\n"
      for (const direction of ["head", "tail"] as const) {
        const result = await Truncate.output(content, { maxBytes: 2048, direction })

        expect(result.truncated).toBe(false)
        expect(result.content).toBe(content)
      }
    })

    test("does not count a trailing CRLF against the byte budget", async () => {
      // A body that exactly fills the budget: the same text ending in LF was
      // returned whole, the CRLF spelling was spilled to a file and cut.
      const content = "a".repeat(2048) + "\r\n"
      for (const direction of ["head", "tail"] as const) {
        const result = await Truncate.output(content, { maxBytes: 2048, direction })

        expect(result.truncated).toBe(false)
        expect(result.content).toBe(content)
      }
    })

    test("does not spend preview budget on the CR of a CRLF ending", async () => {
      // The last line alone fills the budget. Its CR belongs to the dropped
      // line ending and used to push one real character out of the preview.
      const result = await Truncate.output("first\r\nlast\r\n", { maxBytes: 4, direction: "tail" })

      expect(result.truncated).toBe(true)
      expect(result.content.endsWith("last")).toBe(true)
    })

    test("truncates by line count", async () => {
      const lines = Array.from({ length: 100 }, (_, i) => `line${i}`).join("\n")
      const result = await Truncate.output(lines, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("...90 lines truncated...")
    })

    test("truncates by byte count", async () => {
      const content = "a".repeat(1000)
      const result = await Truncate.output(content, { maxBytes: 100 })

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("truncated...")
    })

    test("keeps the preview within maxBytes after leading or trailing blank lines", async () => {
      for (const [content, direction] of [
        ["\n\n\nabcdef", "head"],
        ["abcdef\n\n\n\n", "tail"],
      ] as const) {
        const result = await Truncate.output(content, { maxBytes: 1, maxLines: 5, direction })
        expect(result.truncated).toBe(true)
        if (result.truncated) expect(result.truncatedTo).toBeLessThanOrEqual(1)
      }
    })

    test("truncates from head by default", async () => {
      const lines = Array.from({ length: 10 }, (_, i) => `line${i}`).join("\n")
      const result = await Truncate.output(lines, { maxLines: 3 })

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("line0")
      expect(result.content).toContain("line1")
      expect(result.content).toContain("line2")
      expect(result.content).not.toContain("line9")
    })

    test("truncates from tail when direction is tail", async () => {
      const lines = Array.from({ length: 10 }, (_, i) => `line${i}`).join("\n")
      const result = await Truncate.output(lines, { maxLines: 3, direction: "tail" })

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("line7")
      expect(result.content).toContain("line8")
      expect(result.content).toContain("line9")
      expect(result.content).not.toContain("line0")
    })

    test("previews a byte-capped prefix when a single line exceeds the byte budget", async () => {
      const content = '{"a":"' + "y".repeat(60000) + '"}\n'
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      const marker = result.content.indexOf("\n\n...")
      // The preview must not be empty: the offending line alone exceeds the
      // budget, so a byte-capped slice of it is shown instead.
      expect(marker).toBeGreaterThan(0)
      const preview = result.content.slice(0, marker)
      expect(preview.startsWith('{"a":"')).toBe(true)
      expect(Buffer.byteLength(preview, "utf-8")).toBe(Truncate.MAX_BYTES)
      expect(result.truncatedTo).toBe(Truncate.MAX_BYTES)
      const total = Buffer.byteLength(content, "utf-8")
      expect(result.content).toContain(`...${total - Truncate.MAX_BYTES} bytes truncated...`)
    })

    test("previews a byte-capped suffix of the last line in tail direction", async () => {
      const content = "short\n" + "y".repeat(60000) + "\n"
      const result = await Truncate.output(content, { direction: "tail" })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.truncatedTo).toBe(Truncate.MAX_BYTES)
      const total = Buffer.byteLength(content, "utf-8")
      expect(result.content).toContain(`...${total - Truncate.MAX_BYTES} bytes truncated...`)
      // The tail preview is the last line's suffix, byte-capped.
      const preview = result.content.slice(result.content.lastIndexOf("\n\n") + 2)
      expect(preview).toBe("y".repeat(Truncate.MAX_BYTES))
    })

    test("previews the oversized line even when blank lines follow it in tail direction", async () => {
      const result = await Truncate.output("y".repeat(60000) + "\n\n\n", { direction: "tail" })
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.content).toContain("y".repeat(1000))
    })

    test("cuts the previewed prefix on a UTF-8 character boundary", async () => {
      // "€" is 3 bytes, so the byte budget does not land on a character edge.
      const content = "€".repeat(30000)
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      const preview = result.content.slice(0, result.content.indexOf("\n\n..."))
      expect(Buffer.byteLength(preview, "utf-8")).toBe(51198)
      expect(preview).not.toContain("\uFFFD")
      expect([...preview].every((char) => char === "€")).toBe(true)
    })

    test("cuts the previewed suffix on a UTF-8 character boundary", async () => {
      const content = "short\n" + "€".repeat(30000) + "\n"
      const result = await Truncate.output(content, { direction: "tail" })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      const preview = result.content.slice(result.content.lastIndexOf("\n\n") + 2)
      expect(Buffer.byteLength(preview, "utf-8")).toBe(51198)
      expect(preview).not.toContain("\uFFFD")
      expect([...preview].every((char) => char === "€")).toBe(true)
    })

    test("keeps normal multi-line previews unchanged when a later line is oversized", async () => {
      const content = "short\n" + "y".repeat(60000)
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      const preview = result.content.slice(0, result.content.indexOf("\n\n..."))
      expect(preview).toBe("short")
    })

    test("uses default MAX_LINES and MAX_BYTES", () => {
      expect(Truncate.MAX_LINES).toBe(2000)
      expect(Truncate.MAX_BYTES).toBe(50 * 1024)
    })

    test("large single-line file truncates with byte message", async () => {
      // Construct a truly single-line large string (> MAX_BYTES = 50KB, < MAX_LINES = 2000 lines)
      const content = "x".repeat(Truncate.MAX_BYTES + 1)
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("bytes truncated...")
      expect(Buffer.byteLength(content, "utf-8")).toBeGreaterThan(Truncate.MAX_BYTES)
    })

    test("writes full output to file when truncated", async () => {
      const lines = Array.from({ length: 100 }, (_, i) => `line${i}`).join("\n")
      const result = await Truncate.output(lines, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("The tool call succeeded but the output was truncated")
      expect(result.content).toContain("Grep")
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.outputPath).toBeDefined()
      expect(result.outputPath).toContain("tool_")

      const written = await Filesystem.readText(result.outputPath!)
      expect(written).toBe(lines)
    })

    test("suggests Task tool when agent has task permission", async () => {
      const lines = Array.from({ length: 100 }, (_, i) => `line${i}`).join("\n")
      const agent = { permission: [{ permission: "task", pattern: "*", action: "allow" as const }] }
      const result = await Truncate.output(lines, { maxLines: 10 }, agent as any)

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("Grep")
      expect(result.content).toContain("Task tool")
    })

    test("omits Task tool hint when agent lacks task permission", async () => {
      const lines = Array.from({ length: 100 }, (_, i) => `line${i}`).join("\n")
      const agent = { permission: [{ permission: "task", pattern: "*", action: "deny" as const }] }
      const result = await Truncate.output(lines, { maxLines: 10 }, agent as any)

      expect(result.truncated).toBe(true)
      expect(result.content).toContain("Grep")
      expect(result.content).not.toContain("Task tool")
    })

    test("does not write file when not truncated", async () => {
      const content = "short content"
      const result = await Truncate.output(content)

      expect(result.truncated).toBe(false)
      if (result.truncated) throw new Error("expected not truncated")
      expect("outputPath" in result).toBe(false)
    })

    test("includes originalSize and contentHint when truncated", async () => {
      const content = Array.from({ length: 100 }, (_, i) => `line${i}`).join("\n")
      const result = await Truncate.output(content, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.originalSize).toBeGreaterThan(0)
      expect(result.originalSize).toBe(Buffer.byteLength(content, "utf-8"))
      expect(result.truncatedTo).toBeGreaterThan(0)
      expect(result.truncatedTo).toBeLessThan(result.originalSize)
      expect(result.fullOutputPath).toBe(result.outputPath)
      expect(result.contentHint).toBeDefined()
      expect(typeof result.contentHint).toBe("string")
    })

    test("contentHint classifies JSON output", async () => {
      const content = `{ "key": "value" }\n` + "x\n".repeat(200)
      const result = await Truncate.output(content, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.contentHint).toBe("JSON output")
    })

    test("contentHint classifies test output", async () => {
      const content = `PASS src/foo.test.ts\nFAIL src/bar.test.ts\n` + "x\n".repeat(200)
      const result = await Truncate.output(content, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.contentHint).toBe("test output")
    })

    test("contentHint classifies error output", async () => {
      const content = `Error: something went wrong\n  at foo.ts:10\n` + "x\n".repeat(200)
      const result = await Truncate.output(content, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.contentHint).toBe("error output")
    })

    test("contentHint classifies code output", async () => {
      const content = `function hello() {\n  return "world"\n}\n` + "x\n".repeat(200)
      const result = await Truncate.output(content, { maxLines: 10 })

      expect(result.truncated).toBe(true)
      if (!result.truncated) throw new Error("expected truncated")
      expect(result.contentHint).toBe("code output")
    })

    test("loads truncate module in a fresh process", async () => {
      // Run a TS file in a fresh process: `bun run <file>` under Bun, but Node
      // has no `run` subcommand and can't strip namespaces natively, so use tsx.
      const truncateFile = path.join(ROOT, "src", "tool", "truncate.ts")
      const cmd = process.versions.bun
        ? [process.execPath, "run", truncateFile]
        : [process.execPath, "--import", "tsx", truncateFile]
      const out = await Process.run(cmd, {
        cwd: ROOT,
      })

      expect(out.code).toBe(0)
    }, 20000)
  })

  describe("cleanup", () => {
    const DAY_MS = 24 * 60 * 60 * 1000

    test("deletes files older than 7 days and preserves recent files", async () => {
      const now = Date.now()
      await fs.mkdir(Truncate.DIR, { recursive: true })
      // Keep rollover-prone embedded timestamps in the names: cleanup must use
      // filesystem age, not lexicographic/decoded ID time.
      const old = path.join(Truncate.DIR, Identifier.create("tool", false, now - 10 * DAY_MS))
      const recent = path.join(Truncate.DIR, Identifier.create("tool", false, now - 3 * DAY_MS))
      try {
        await fs.writeFile(old, "old content")
        await fs.writeFile(recent, "recent content")
        await fs.utimes(old, new Date(now - 10 * DAY_MS), new Date(now - 10 * DAY_MS))
        await fs.utimes(recent, new Date(now - 3 * DAY_MS), new Date(now - 3 * DAY_MS))
        await Truncate.cleanup(now)

        expect(await exists(old)).toBe(false)
        expect(await exists(recent)).toBe(true)
      } finally {
        await fs.rm(old, { force: true }).catch(() => undefined)
        await fs.rm(recent, { force: true }).catch(() => undefined)
      }
    })

    test("does not count a failed deletion as freed space", async () => {
      const now = Date.now()
      await fs.mkdir(Truncate.DIR, { recursive: true })
      const names = [
        Identifier.create("tool", false, now - 3 * DAY_MS),
        Identifier.create("tool", false, now - 2 * DAY_MS),
        Identifier.create("tool", false, now - 1 * DAY_MS),
      ]
      const files = names.map((name) => path.join(Truncate.DIR, name))
      const SIZE = 100 * 1024 * 1024 // 3 x 100 MiB exceeds the 200 MiB cap
      try {
        // Sparse truncation gives realistic sizes without writing 300 MiB.
        for (const [index, file] of files.entries()) {
          await fs.writeFile(file, "")
          await fs.truncate(file, SIZE)
          const time = new Date(now - (3 - index) * DAY_MS)
          await fs.utimes(file, time, time)
        }

        const realRm = fs.rm
        const rmSpy = vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
          if (String(target) === files[0]) throw new Error("rm blocked")
          return realRm(target as any, options as any)
        })

        try {
          await Truncate.cleanup(now)
        } finally {
          rmSpy.mockRestore()
        }

        // The failed removal must not be credited. Crediting it would put the
        // directory at 200 MiB after the second entry and stop there; refusing
        // to credit it keeps the pass going until the third entry is gone too.
        // Spill files left by earlier tests in this worker only add a little
        // to the total and cannot flip that outcome.
        expect(await exists(files[0])).toBe(true)
        expect(await exists(files[1])).toBe(false)
        expect(await exists(files[2])).toBe(false)
      } finally {
        for (const file of files) await fs.rm(file, { force: true }).catch(() => undefined)
      }
    })
  })
})

async function exists(filepath: string) {
  return fs
    .access(filepath)
    .then(() => true)
    .catch(() => false)
}
