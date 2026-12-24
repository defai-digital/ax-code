import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"
import { execFileSync } from "child_process"
// Count `scutil` spawns without running one; every other command reaches the
// real implementation.
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>()
  return {
    ...actual,
    execFileSync: vi.fn((...args: Parameters<typeof actual.execFileSync>) =>
      args[0] === "scutil" ? "other-host\n" : actual.execFileSync(...args),
    ),
  }
})

// The vitest setup file loads the auth layer before vi.mock applies, so the
// tests use a fresh module instance bound to the wrapped spawn.
let encryption: typeof import("../../src/auth/encryption")

beforeAll(async () => {
  vi.resetModules()
  encryption = await import("../../src/auth/encryption")
})

const scutilSpawns = (): number => vi.mocked(execFileSync).mock.calls.filter(([file]) => file === "scutil").length

beforeEach(() => {
  encryption.__resetDecryptCacheForTests()
  encryption.__resetHostnameVariantsCacheForTests()
  vi.mocked(execFileSync).mockClear()
})

afterEach(() => {
  encryption.__resetDecryptCacheForTests()
  encryption.__resetHostnameVariantsCacheForTests()
})

test("decrypting with the current machine id never looks up hostname variants", () => {
  const value = encryption.encrypt("secret-value")
  encryption.__resetDecryptCacheForTests()
  expect(encryption.decrypt(value)).toBe("secret-value")
  expect(scutilSpawns()).toBe(0)
})

test.skipIf(process.platform !== "darwin")(
  "hostname variants are looked up once when the current machine id fails",
  () => {
    const value = encryption.encrypt("secret-value")
    // Corrupt the tag so every candidate fails and both passes walk the full list.
    const tampered = { ...value, tag: Buffer.alloc(Buffer.from(value.tag, "base64").length, 1).toString("base64") }
    encryption.__resetDecryptCacheForTests()
    expect(() => encryption.decrypt(tampered)).toThrow()
    expect(scutilSpawns()).toBe(1)
  },
)
