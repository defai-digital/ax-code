import { describe, expect, test } from "vitest"
import { createRequire } from "node:module"
import { readFile, realpath } from "fs/promises"
import path from "path"

function extractWorkspaceGlobs(pnpmWorkspaceYaml: string) {
  // Only the `packages:` list is workspace globs. Other list settings
  // (onlyBuiltDependencies, etc.) also use `  - item` lines and must be ignored.
  const packagesBlock = pnpmWorkspaceYaml.match(/^packages:\r?\n((?:[ \t]+- .+\r?\n?)*)/m)?.[1] ?? ""
  return [...packagesBlock.matchAll(/^[ \t]+- (.+)$/gm)].map((match) => match[1].replace(/^(["'])(.*)\1$/, "$2"))
}

describe("script.workspace-metadata", () => {
  test("root package.json workspaces stay aligned with pnpm-workspace.yaml", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../")
    const packageJson = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"))
    const pnpmWorkspaceYaml = await readFile(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8")

    expect(packageJson.workspaces).toEqual(extractWorkspaceGlobs(pnpmWorkspaceYaml))
  })

  test("legacy renderer package peer exceptions are absent", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../")
    const packageJson = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"))
    const allowedVersions = packageJson.pnpm?.peerDependencyRules?.allowedVersions ?? {}
    const legacyRules = Object.fromEntries(
      Object.entries(allowedVersions).filter(([selector]) => selector.includes("@ax-code/opentui")),
    )

    expect(legacyRules).toEqual({})
  })

  test("TUI dependencies use the in-repo framework package", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../")
    const packageJson = JSON.parse(await readFile(path.join(repoRoot, "packages/ax-code/package.json"), "utf8"))
    const tsconfig = JSON.parse(await readFile(path.join(repoRoot, "packages/ax-code/tsconfig.json"), "utf8"))
    const dependencies = packageJson.dependencies ?? {}
    const devDependencies = packageJson.devDependencies ?? {}

    // pnpm rejects workspace: specifiers inside the catalog, so the alias is a direct dependency.
    const workspace = await readFile(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8")
    const lockfile = await readFile(path.join(repoRoot, "pnpm-lock.yaml"), "utf8")
    expect(dependencies["ax-tui"]).toBe("workspace:@defai-digital/ax-tui@*")
    expect(workspace).not.toMatch(/^\s+"ax-tui":/m)
    expect(lockfile).not.toMatch(/npm:@defai-digital\/ax-tui@/)
    expect(lockfile).not.toMatch(/npm\.pkg\.github\.com\/download\/@defai-digital\/ax-tui/)
    expect(lockfile).not.toMatch(/npm\.jsr\.io|@jsr\/|jsr:/)
    expect(dependencies["ax-tui/solid"]).toBeUndefined()
    expect(dependencies["@ax-code/opentui-keymap"]).toBeUndefined()
    expect(dependencies["ax-tui/spinner"]).toBeUndefined()
    expect(dependencies["@ax-code/render"]).toBeUndefined()
    expect(devDependencies["@ax-code/render"]).toBeUndefined()
    expect(tsconfig.compilerOptions?.jsxImportSource).toBe("ax-tui/solid")
  })

  test("Turbo does not cache in-repository TUI framework build output", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../")
    const turbo = JSON.parse(await readFile(path.join(repoRoot, "turbo.json"), "utf8"))

    // Renderer regeneration stays on the package's own build script.
    expect(turbo.tasks?.["ax-tui#build"]).toBeUndefined()
  })

  test("the application and installed renderer share one Solid client runtime", async () => {
    const requireApp = createRequire(path.resolve(import.meta.dirname, "../../package.json"))
    const requireTui = createRequire(requireApp.resolve("ax-tui/solid"))
    // Separate copies lose reactive ownership when dialogs cross the renderer boundary.
    const appRuntime = await realpath(path.join(path.dirname(requireApp.resolve("solid-js/package.json")), "dist/solid.js"))
    const tuiRuntime = await realpath(path.join(path.dirname(requireTui.resolve("solid-js/package.json")), "dist/solid.js"))
    expect(appRuntime).toBe(tuiRuntime)
  })

  test("Turbo has no in-repository Desktop build tasks", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../")
    const turbo = JSON.parse(await readFile(path.join(repoRoot, "turbo.json"), "utf8"))

    expect(Object.keys(turbo.tasks ?? {}).filter((name) => /desktop|electron|openchamber/i.test(name))).toEqual([])
  })

  test("AX Code TUI JSX runtime resolves through the installed framework package", async () => {
    await expect(import("ax-tui/solid/jsx-runtime")).resolves.toMatchObject({
      jsx: expect.any(Function),
    })
  })

  test("AX Code TUI transform is a stable exported build API", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../")
    // Resolve through node_modules so a local sibling cannot hide registry defects.
    const tuiDir = await realpath(path.join(repoRoot, "packages/ax-code/node_modules/ax-tui"))
    expect(tuiDir).toBe(await realpath(path.join(repoRoot, "packages/ax-tui")))
    const tuiPackage = JSON.parse(await readFile(path.join(tuiDir, "package.json"), "utf8"))
    expect(tuiPackage.name).toBe("@defai-digital/ax-tui")
    expect(tuiPackage.dependencies?.["ax-tui"]).toBeUndefined()

    expect(tuiPackage.exports["./solid/transform"]).toMatchObject({
      types: "./solid/scripts/solid-transform.d.ts",
      default: "./solid/scripts/solid-transform.js",
    })
    // The native Zig libraries are vendored under vendor/, not resolved from
    // upstream @opentui/core-<platform> optional dependencies.
    expect(tuiPackage.optionalDependencies ?? {}).toEqual({})
    const vendorManifest = JSON.parse(await readFile(path.join(tuiDir, "vendor/manifest.json"), "utf8"))
    expect(Object.keys(vendorManifest.targets ?? {}).sort()).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64",
      "linux-arm64-musl",
      "linux-x64",
      "linux-x64-musl",
      "win32-arm64",
      "win32-x64",
    ])

    const { transformSolidSource } = await import("ax-tui/solid/transform")
    const output = await transformSolidSource("export const View = () => <text>Hello</text>", {
      filename: "/tmp/ax-code-tui-view.tsx",
      moduleName: "ax-tui/solid",
    })

    expect(output).toContain('from "ax-tui/solid"')
    expect(output).toContain('createElement("text")')
    expect(output).not.toContain("<text>")
  })
})
