import assert from "node:assert/strict"
import { createRequire } from "node:module"

const requireCore = createRequire(new URL("../packages/ax-code/package.json", import.meta.url))
const requireDrizzle = createRequire(requireCore.resolve("drizzle-orm"))
const semver = requireCore("semver")

// Check both installed peer paths. The old driver pulled in sprintf-js and
// required a local precision patch. Reintroducing it needs a fresh review.
for (const parent of ["mssql", "@types/mssql/package.json"]) {
  const requireParent = createRequire(requireDrizzle.resolve(parent))
  const driver = requireParent("tedious/package.json")
  assert.ok(semver.gte(driver.version, "20.4.1"), `${parent} uses tedious ${driver.version}`)
  assert.equal(driver.dependencies["sprintf-js"], undefined, `${parent} restored sprintf-js`)
}
const { ConnectionPool } = requireDrizzle("mssql")
const pool = new ConnectionPool({ server: "localhost" })
assert.equal(pool.connected, false)
assert.equal(typeof pool.request().query, "function")
