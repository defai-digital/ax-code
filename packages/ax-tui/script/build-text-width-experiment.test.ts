import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { expect, test, vi } from "vitest"
import { buildTextWidthExperiment } from "./build-text-width-experiment.js"

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }))

const nativeFile =
  process.platform === "win32"
    ? "bin/ax-tui-text-width.dll"
    : `lib/libax-tui-text-width.${process.platform === "darwin" ? "dylib" : "so"}`
const wasmFile = "bin/ax-tui-text-width.wasm"

test.each(["kernel.zig", "build.zig"])("refuses changed %s and keeps the prior artifacts", (changedFile) => {
  const root = mkdtempSync(join(tmpdir(), "ax-tui-width-build-"))
  const output = join(root, "output")
  const reference = join(root, "experiments/text-width")
  function write(path: string, contents: string): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
  try {
    write(join(root, ".zig-version"), "0.15.2\n")
    write(join(root, "native/renderer/build.zig"), '.fields = @as([]const []const u8, &.{"grapheme_break"})')
    write(join(root, "native/renderer/build.zig.zon"), '.uucode = .{ .url = "test-url", .hash = "test-hash" }')
    write(join(root, "native/renderer/utf8.zig"), "// utf8")
    write(join(reference, "build.zig"), "// reference builder")
    write(join(reference, "kernel.zig"), "// reference kernel")
    let editSource = false
    vi.mocked(spawnSync).mockImplementation((_, args) => {
      const argv = args as string[]
      if (argv[0] === "build") {
        const prefix = argv[argv.indexOf("--prefix") + 1]
        const kernel = argv.find((arg) => arg.startsWith("-Dkernel="))!.slice("-Dkernel=".length)
        expect(kernel).toBe(join(prefix, "kernel.zig"))
        const contents = readFileSync(kernel, "utf8")
        if (editSource) write(join(reference, changedFile), "// changed during compiler invocation")
        write(join(prefix, nativeFile), contents)
        write(join(prefix, wasmFile), contents)
      }
      return { status: 0, stdout: "0.15.2\n", stderr: "" } as unknown as ReturnType<typeof spawnSync>
    })

    const first = buildTextWidthExperiment(output, root)
    const original = readFileSync(join(output, wasmFile))
    expect(first.kernelSha256).toBe(createHash("sha256").update(original).digest("hex"))
    const published = [nativeFile, wasmFile, "manifest.json"].map((file) => readFileSync(join(output, file)))

    editSource = true
    expect(() => buildTextWidthExperiment(output, root)).toThrow("Reference source changed during experiment build")
    expect([nativeFile, wasmFile, "manifest.json"].map((file) => readFileSync(join(output, file)))).toEqual(published)
    expect(readdirSync(output).filter((file) => file.startsWith("build-"))).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
