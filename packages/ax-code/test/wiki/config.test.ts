import { afterEach, expect, test } from "vitest"
import { Instance } from "../../src/project/instance"
import { resolveWikiRuntimeConfig, wikiAutomaticEnabled } from "../../src/wiki/config"
import { tmpdir } from "../fixture/fixture"

afterEach(() => Instance.disposeAll())

test("runtime Wiki defaults to the hidden repository directory", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      expect(await resolveWikiRuntimeConfig()).toMatchObject({
        dir: ".ax-wiki",
        localEmbeddings: false,
        auto: false,
        autoMaintainExisting: true,
      })
    },
  })
})

test("explicit auto true opts into automatic creation and maintenance", async () => {
  await using tmp = await tmpdir({ git: true, config: { wiki: { auto: true } } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      expect(await resolveWikiRuntimeConfig()).toMatchObject({ auto: true, autoMaintainExisting: true })
    },
  })
})

test("explicit auto false disables automatic maintenance", async () => {
  await using tmp = await tmpdir({ git: true, config: { wiki: { auto: false } } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      expect(await resolveWikiRuntimeConfig()).toMatchObject({ auto: false, autoMaintainExisting: false })
    },
  })
})

test("local embeddings are opt-in independently of automatic maintenance", async () => {
  await using tmp = await tmpdir({ git: true, config: { wiki: { localEmbeddings: true } } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      expect(await resolveWikiRuntimeConfig()).toMatchObject({ autoMaintainExisting: true, localEmbeddings: true })
    },
  })
})

test("local embeddings stay off when explicitly disabled", async () => {
  await using tmp = await tmpdir({ git: true, config: { wiki: { localEmbeddings: false } } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      expect(await resolveWikiRuntimeConfig()).toMatchObject({ autoMaintainExisting: true, localEmbeddings: false })
    },
  })
})

test("automatic maintenance is limited to existing Wikis unless auto is explicitly true", () => {
  expect(wikiAutomaticEnabled({ auto: true, autoMaintainExisting: true }, false)).toBe(true)
  expect(wikiAutomaticEnabled({ auto: false, autoMaintainExisting: true }, false)).toBe(false)
  expect(wikiAutomaticEnabled({ auto: false, autoMaintainExisting: true }, true)).toBe(true)
  expect(wikiAutomaticEnabled({ auto: false, autoMaintainExisting: false }, true)).toBe(false)
})

test("project config selects a custom directory and CLI overrides take precedence", async () => {
  await using tmp = await tmpdir({ git: true, config: { wiki: { dir: "docs/knowledge" } } })
  await Instance.provide({
    directory: tmp.path,
    fn: async () => {
      expect(await resolveWikiRuntimeConfig()).toMatchObject({ dir: "docs/knowledge" })
      expect(await resolveWikiRuntimeConfig({ dir: "other-wiki" })).toMatchObject({ dir: "other-wiki" })
    },
  })
})
