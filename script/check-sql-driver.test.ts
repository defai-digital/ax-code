import { expect, test } from "vitest"

test("the installed SQL Server peers use the updated driver without sprintf-js", async () => {
  await expect(import("./check-sql-driver.mjs")).resolves.toBeDefined()
})
