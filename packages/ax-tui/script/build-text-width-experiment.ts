import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { nativeSourceDigest } from "./native-source.js"

export const tuiRoot = fileURLToPath(new URL("../", import.meta.url))
export const defaultExperimentDirectory = resolve(
  process.env.AX_CODE_TUI_TEXT_WIDTH_DIR || join(tuiRoot, ".internal/text-width"),
)

export function buildTextWidthExperiment(directory = defaultExperimentDirectory, sourceRoot = tuiRoot) {
  directory = resolve(directory)
  const zig = process.env.AX_CODE_TUI_ZIG || "zig"
  const run = (args: string[]) => {
    const child = spawnSync(zig, args, { cwd: sourceRoot, encoding: "utf8", timeout: 180_000 })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr)
    return child.stdout.trim()
  }
  const version = readFileSync(join(sourceRoot, ".zig-version"), "utf8").trim()
  assert.equal(run(["version"]), version, `Install Zig ${version} or set AX_CODE_TUI_ZIG`)
  const rendererRoot = join(sourceRoot, "native/renderer")
  const referenceRoot = join(sourceRoot, "experiments/text-width")
  const sourceSha256 = nativeSourceDigest(rendererRoot)
  const kernelSource = readFileSync(join(referenceRoot, "kernel.zig"))
  const buildSource = readFileSync(join(referenceRoot, "build.zig"))
  const utf8Source = readFileSync(join(rendererRoot, "utf8.zig"))
  // Read the production dependency pin rather than maintaining a second version.
  const zon = readFileSync(join(rendererRoot, "build.zig.zon"), "utf8")
  const dependency = /\.uucode\s*=\s*\.\{\s*\.url\s*=\s*"([^"]+)"\s*,\s*\.hash\s*=\s*"([^"]+)"/.exec(zon)
  assert.ok(dependency, "Missing production uucode pin")
  const nativeBuild = readFileSync(join(rendererRoot, "build.zig"), "utf8")
  const fieldSelection = /\.fields\s*=\s*@as\(\[\]const \[\]const u8,\s*&\.\{([\s\S]*?)\}\)/.exec(nativeBuild)
  assert.ok(fieldSelection, "Missing production Unicode field selection")
  const unicodeFields = [...fieldSelection[1].matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
  assert.ok(unicodeFields.length > 0, "Empty production Unicode field selection")
  const globalCache = join(directory, "cache/global")
  mkdirSync(directory, { recursive: true })
  const staging = mkdtempSync(join(directory, "build-"))
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
  try {
    // Build from captured inputs and hash only the products of this invocation.
    writeFileSync(join(staging, "build.zig"), buildSource)
    writeFileSync(join(staging, "kernel.zig"), kernelSource)
    writeFileSync(join(staging, "utf8.zig"), utf8Source)
    writeFileSync(
      join(staging, "build.zig.zon"),
      `.{
    .name = .ax_tui, .version = "1.0.0", .fingerprint = 0x1d785d6553f08b3a,
    .dependencies = .{ .uucode = .{ .url = "${dependency[1]}", .hash = "${dependency[2]}" } },
    .paths = .{ "." },
  }\n`,
    )
    run([
      "build",
      "--build-file",
      join(staging, "build.zig"),
      "--prefix",
      staging,
      "--cache-dir",
      join(directory, "cache/local"),
      "--global-cache-dir",
      globalCache,
      `-Dkernel=${join(staging, "kernel.zig")}`,
      `-Dutf8=${join(staging, "utf8.zig")}`,
      ...unicodeFields.map((field) => `-Dfields=${field}`),
      "-j4",
    ])
    assert.equal(nativeSourceDigest(rendererRoot), sourceSha256, "Native source changed during experiment build")
    assert.ok(
      kernelSource.equals(readFileSync(join(referenceRoot, "kernel.zig"))) &&
        buildSource.equals(readFileSync(join(referenceRoot, "build.zig"))),
      "Reference source changed during experiment build",
    )
    const nativeFile =
      process.platform === "win32"
        ? "bin/ax-tui-text-width.dll"
        : `lib/libax-tui-text-width.${process.platform === "darwin" ? "dylib" : "so"}`
    const files = [nativeFile, "bin/ax-tui-text-width.wasm"]
    const artifacts = Object.fromEntries(
      files.map((file) => {
        const bytes = readFileSync(join(staging, file))
        return [file, { sha256: digest(bytes), bytes: bytes.byteLength }]
      }),
    )
    const manifest = {
      schemaVersion: 1,
      zigVersion: version,
      optimize: "ReleaseFast",
      nativeTarget: `${process.platform}-${process.arch}`,
      nativeSourceSha256: sourceSha256,
      uucodeHash: dependency[2],
      unicodeFields,
      kernelSha256: digest(kernelSource),
      buildSha256: digest(buildSource),
      wasmFeatures: ["simd128"],
      artifacts,
    }
    writeFileSync(join(staging, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n")
    for (const file of [...files, "manifest.json"]) {
      const destination = join(directory, file)
      mkdirSync(dirname(destination), { recursive: true })
      renameSync(join(staging, file), destination)
    }
    return manifest
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv.length <= 3, "Usage: build-text-width-experiment.ts [output-directory]")
  console.log(JSON.stringify(buildTextWidthExperiment(process.argv[2]), null, 2))
}
