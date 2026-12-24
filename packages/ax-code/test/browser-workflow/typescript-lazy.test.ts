import { expect, test, vi } from "vitest"
import fs from "node:fs/promises"
import path from "node:path"
import { BrowserInventory } from "../../src/browser-workflow/inventory"
import { BrowserAuthoring } from "../../src/browser-workflow/authoring"
import { tmpdir } from "../fixture/fixture"

// Any request for the compiler fails loudly. The two modules above (and the
// tool graph that imports them) must load without it, so a static
// `import ts from "typescript"` creeping back in breaks this file at import.
const COMPILER_LOADED = "TypeScript compiler was loaded"
vi.mock("typescript", () => {
  throw new Error(COMPILER_LOADED)
})

const descriptor = { name: "lookup", description: "Look up an item", inputSchema: { type: "object" } }

test("inventories without script files never request the compiler", async () => {
  await using tmp = await tmpdir()
  await fs.writeFile(path.join(tmp.path, "page.html"), '<form toolname="lookup"></form>')
  const allow = async () => {}
  const empty = await BrowserInventory.sources(tmp.path, [], [descriptor], allow)
  expect(empty.mappings).toEqual([{ name: "lookup", confidence: "unresolved", candidates: [] }])
  const result = await BrowserInventory.sources(tmp.path, ["page.html"], [descriptor], allow)
  expect(result.mappings[0]!.confidence).toBe("name_only_candidate")
  expect(result.mappings[0]!.candidates[0]!.kind).toBe("declarative")
})

test("script inventories and export checks load the compiler on first use", async () => {
  await using tmp = await tmpdir()
  await fs.writeFile(path.join(tmp.path, "app.ts"), "export const lookup = () => 1\n")
  // A failed load is not remembered: the second request asks for the module again.
  // vitest wraps an error thrown by a mock factory, so only the rejection is asserted.
  await expect(BrowserInventory.sources(tmp.path, ["app.ts"], [descriptor], async () => {})).rejects.toThrow()
  await expect(BrowserAuthoring.hasExport("export const lookup = () => 1", "lookup")).rejects.toThrow()
})
