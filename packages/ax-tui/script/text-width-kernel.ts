import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { types } from "node:util"
import type { Pointer } from "../src/platform/ffi.js"
import { defaultExperimentDirectory, tuiRoot } from "./build-text-width-experiment.js"
import { nativeSourceDigest } from "./native-source.js"

export const textWidthByteCapacity = 1024 * 1024
export const textWidthItemCapacity = 4096
const referenceKernelAbi = 1
const leasedKernelAbi = 3
const rangeSize = 2 * Uint32Array.BYTES_PER_ELEMENT
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!
const typedArrayAt = Uint8Array.prototype.at
export const widthMethods = ["unicode", "wcwidth", "no_zwj"] as const
export type WidthMethod = (typeof widthMethods)[number]
export interface TextWidthBatch {
  bytes: Uint8Array
  ranges: Uint32Array
}

export function encodeTextWidthBatch(texts: readonly string[]): TextWidthBatch {
  const count = texts.length
  assert.ok(Number.isInteger(count) && count >= 0 && count <= textWidthItemCapacity, "Text batch exceeds item capacity")
  const encoder = new TextEncoder()
  const ranges = new Uint32Array(count * 2)
  const parts: Uint8Array[] = []
  let size = 0
  for (let index = 0; index < count; index++) {
    const text = texts[index]
    assert.equal(typeof text, "string", "Text batch must contain strings")
    assert.ok(text.length <= textWidthByteCapacity - size, "Text batch exceeds byte capacity")
    const bytes = encoder.encode(text)
    assert.ok(bytes.length <= textWidthByteCapacity - size, "Text batch exceeds byte capacity")
    ranges[index * 2] = size
    ranges[index * 2 + 1] = bytes.length
    parts.push(bytes)
    size += bytes.length
  }
  const bytes = new Uint8Array(size)
  for (let index = 0; index < parts.length; index++) bytes.set(parts[index], ranges[index * 2])
  return { bytes, ranges }
}

interface KernelExports {
  kernelAbiVersion(): number
  kernelByteCapacity(): number
  kernelItemCapacity(): number
  kernelInput(token?: number): number | Pointer
  kernelRanges(token?: number): number | Pointer
  kernelWidths(token?: number): number | Pointer
  kernelMeasure(count: number, byteLength: number, tabWidth: number, method: number, token?: number): number
  kernelAcquire?(): number
  kernelRelease?(token: number): number
}

export interface TextWidthKernel {
  backend: "native" | "wasm"
  memoryBytes?: number
  write(batch: TextWidthBatch): void
  run(method?: WidthMethod, tabWidth?: number): void
  read(): Uint32Array
  measure(texts: readonly string[], method?: WidthMethod, tabWidth?: number): Uint32Array
  close(): void
}

function byteView(array: Uint8Array | Uint32Array): Uint8Array {
  // Use the built-in metadata and a fixed-length view. Subclasses may override
  // the public properties, and a shared backing buffer can grow independently.
  const length = typedArrayByteLength.call(array)
  // Detached and out-of-bounds views also report zero bytes. This intrinsic
  // validates the view without reading an element at the out-of-range index.
  if (length === 0) typedArrayAt.call(array, Infinity)
  return new Uint8Array(typedArrayBuffer.call(array), typedArrayByteOffset.call(array), length)
}

function bindKernel(
  backend: TextWidthKernel["backend"],
  exports: KernelExports,
  view: (pointer: number | Pointer, length: number) => Uint8Array,
  close: () => void,
  memoryBytes?: number,
  requireLease = false,
): TextWidthKernel {
  assert.equal(
    exports.kernelAbiVersion(),
    requireLease ? leasedKernelAbi : referenceKernelAbi,
    "Unsupported text width kernel ABI",
  )
  assert.equal(exports.kernelByteCapacity(), textWidthByteCapacity)
  assert.equal(exports.kernelItemCapacity(), textWidthItemCapacity)
  const release = requireLease ? exports.kernelRelease : undefined
  let token = 0
  if (requireLease) {
    assert.equal(typeof release, "function", "Missing text width kernel lease release")
    // Wasm i32 results reach JavaScript as signed numbers.
    const acquired = exports.kernelAcquire?.()
    assert.ok(typeof acquired === "number", "Missing text width kernel lease acquire")
    token = acquired >>> 0
    assert.ok(token !== 0, "Text width kernel is already leased or cannot be acquired")
  }
  const leaseArgs: [token?: number] = requireLease ? [token] : []
  const bufferView = (getPointer: KernelExports["kernelInput"], length: number) => {
    const pointer = getPointer(...leaseArgs)
    assert.ok(pointer, "Text width kernel denied buffer access")
    return view(pointer, length)
  }
  let closed = false
  let preparing = false
  let count = 0
  let byteLength = 0
  let ready = false
  let hasBatch = false
  const guard = () => {
    assert.ok(!closed, "Text width kernel is closed")
    assert.ok(!preparing, "Text width kernel is preparing a batch")
  }
  const prepare = (operation: () => void): void => {
    guard()
    ready = false
    hasBatch = false
    preparing = true
    try {
      operation()
    } finally {
      preparing = false
    }
  }
  const writeBatch = (batch: TextWidthBatch): void => {
    const { bytes, ranges } = batch
    assert.ok(types.isUint8Array(bytes) && types.isUint32Array(ranges), "Invalid batch buffers")
    const input = byteView(bytes)
    const packedRanges = byteView(ranges)
    assert.ok(input.length <= textWidthByteCapacity, "Text batch exceeds byte capacity")
    assert.ok(
      packedRanges.length % rangeSize === 0 && packedRanges.length <= textWidthItemCapacity * rangeSize,
      "Text batch exceeds item capacity or has incomplete ranges",
    )
    bufferView(exports.kernelInput, input.length).set(input)
    bufferView(exports.kernelRanges, packedRanges.length).set(packedRanges)
    count = packedRanges.length / rangeSize
    byteLength = input.length
    hasBatch = true
  }
  const kernel: TextWidthKernel = {
    backend,
    memoryBytes,
    write(batch) {
      prepare(() => writeBatch(batch))
    },
    run(method = "unicode", tabWidth = 4) {
      guard()
      ready = false
      assert.ok(hasBatch, "No prepared text width batch")
      const methodIndex = widthMethods.indexOf(method)
      assert.ok(
        methodIndex >= 0 && Number.isInteger(tabWidth) && tabWidth >= 1 && tabWidth <= 255,
        "Invalid width method or tab width",
      )
      const status = exports.kernelMeasure(count, byteLength, tabWidth, methodIndex, ...leaseArgs)
      assert.equal(status, 0, `Text width kernel rejected batch (status ${status})`)
      ready = true
    },
    read() {
      guard()
      assert.ok(ready, "No successful text width result")
      // Always return owned results, never a view into a later batch or closed library.
      const bytes = bufferView(exports.kernelWidths, count * Uint32Array.BYTES_PER_ELEMENT).slice()
      return new Uint32Array(bytes.buffer)
    },
    measure(texts, method, tabWidth) {
      prepare(() => writeBatch(encodeTextWidthBatch(texts)))
      kernel.run(method, tabWidth)
      return kernel.read()
    },
    close() {
      if (closed) return
      guard()
      closed = true
      try {
        if (release) assert.equal(release(token), 1, "Text width kernel rejected its active lease")
      } finally {
        close()
      }
    },
  }
  return kernel
}

export async function createWasmTextWidthKernel(
  bytes: Uint8Array<ArrayBuffer>,
  requireLease = false,
): Promise<TextWidthKernel> {
  const module = await WebAssembly.compile(bytes)
  assert.deepEqual(WebAssembly.Module.imports(module), [], "Text width kernel must be freestanding")
  const instance = await WebAssembly.instantiate(module)
  const memory = instance.exports.memory as WebAssembly.Memory
  assert.ok(memory instanceof WebAssembly.Memory)
  return bindKernel(
    "wasm",
    instance.exports as unknown as KernelExports,
    (pointer, length) => new Uint8Array(memory.buffer, Number(pointer), length),
    () => {},
    memory.buffer.byteLength,
    requireLease,
  )
}

class StaleTextWidthExperimentError extends Error {}

export function hasCurrentTextWidthExperiment(directory = defaultExperimentDirectory): boolean {
  if (!existsSync(join(directory, "manifest.json"))) return false
  try {
    verifyTextWidthExperiment(directory)
    return true
  } catch (error) {
    if (error instanceof StaleTextWidthExperimentError) return false
    throw error
  }
}

export function verifyTextWidthExperiment(directory = defaultExperimentDirectory) {
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"))
  const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex")
  assert.equal(manifest.schemaVersion, 1)
  if (
    manifest.nativeSourceSha256 !== nativeSourceDigest() ||
    manifest.kernelSha256 !== hash(join(tuiRoot, "experiments/text-width/kernel.zig")) ||
    manifest.buildSha256 !== hash(join(tuiRoot, "experiments/text-width/build.zig")) ||
    manifest.nativeTarget !== `${process.platform}-${process.arch}`
  ) {
    throw new StaleTextWidthExperimentError("Rebuild stale text width experiment for the current source and host")
  }
  const nativeFile =
    process.platform === "win32"
      ? "bin/ax-tui-text-width.dll"
      : `lib/libax-tui-text-width.${process.platform === "darwin" ? "dylib" : "so"}`
  for (const file of [nativeFile, "bin/ax-tui-text-width.wasm"]) {
    assert.equal(hash(join(directory, file)), manifest.artifacts[file]?.sha256, `Artifact hash mismatch: ${file}`)
  }
  return { manifest, nativeFile }
}

export async function loadTextWidthKernel(backend: TextWidthKernel["backend"], directory = defaultExperimentDirectory) {
  const { nativeFile } = verifyTextWidthExperiment(directory)
  if (backend === "wasm") return createWasmTextWidthKernel(readFileSync(join(directory, "bin/ax-tui-text-width.wasm")))
  assert.equal(backend, "native")
  return loadNativeTextWidthKernel(join(directory, nativeFile))
}

export async function loadNativeTextWidthKernel(path: string, requireLease = false): Promise<TextWidthKernel> {
  // Only the native arm loads FFI. The WASM arm runs without --experimental-ffi.
  const { dlopen, toArrayBuffer } = await import("../src/platform/ffi.js")
  const leaseParameter = requireLease ? (["u32"] as const) : []
  const library = dlopen(path, {
    kernelAbiVersion: { args: [], returns: "u32" },
    kernelByteCapacity: { args: [], returns: "u32" },
    kernelItemCapacity: { args: [], returns: "u32" },
    kernelInput: { args: [...leaseParameter], returns: "ptr" },
    kernelRanges: { args: [...leaseParameter], returns: "ptr" },
    kernelWidths: { args: [...leaseParameter], returns: "ptr" },
    kernelMeasure: { args: ["u32", "u32", "u32", "u32", ...leaseParameter], returns: "u32" },
    ...(requireLease
      ? {
          kernelAcquire: { args: [], returns: "u32" },
          kernelRelease: { args: ["u32"], returns: "u32" },
        }
      : {}),
  })
  try {
    return bindKernel(
      "native",
      library.symbols as KernelExports,
      (pointer, length) =>
        length === 0 ? new Uint8Array(0) : new Uint8Array(toArrayBuffer(pointer as Pointer, 0, length)),
      () => library.close(),
      undefined,
      requireLease,
    )
  } catch (error) {
    library.close()
    throw error
  }
}

export function rustTextWidthArtifacts(targetDirectory: string): { native: string; wasm: string } {
  const nativeFile =
    process.platform === "win32"
      ? "ax_tui_text_width.dll"
      : `libax_tui_text_width.${process.platform === "darwin" ? "dylib" : "so"}`
  return {
    native: join(targetDirectory, "release", nativeFile),
    wasm: join(targetDirectory, "wasm32-unknown-unknown/release/ax_tui_text_width.wasm"),
  }
}
