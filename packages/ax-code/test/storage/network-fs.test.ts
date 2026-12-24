import { afterEach, describe, expect, test, vi } from "vitest"
import fs from "node:fs/promises"
import path from "node:path"
import { isNetworkFilesystem } from "../../src/storage/network-fs"
import { tmpdir } from "../fixture/fixture"
import {
  describeDurableStoragePolicy,
  resolveSqliteJournalMode,
  resolveSqliteSynchronous,
} from "../../src/storage/policy"

const mountSpawn = vi.hoisted(() => ({
  command: "mount",
  output: undefined as string | undefined,
  fail: false,
}))

// The default reader reaches `mount` through execFileSync, which Node does not
// let vi.spyOn replace. Wrap it instead: a test that supplies a table or a
// failure short-circuits the spawn, everything else reaches the real binary.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>()
  return {
    ...actual,
    execFileSync: vi.fn((...args: Parameters<typeof actual.execFileSync>) => {
      if (args[0] !== mountSpawn.command) return actual.execFileSync(...args)
      if (mountSpawn.fail) throw new Error("spawn mount ETIMEDOUT")
      return mountSpawn.output === undefined ? actual.execFileSync(...args) : mountSpawn.output
    }),
  }
})

// Linux statfs magic numbers (see network-fs.ts for the full set).
const NFS = 0x6969
const SMB = 0x517b
const CIFS = 0xff534d42
const SMB2 = 0xfe534d42
const AFS = 0x5346414f
const CEPH = 0x00c36400
const FUSE = 0x65735546
const EXT4 = 0xef53

function statfsByPath(table: Record<string, number>) {
  return (target: string) => {
    const type = table[target]
    if (type === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    return { type }
  }
}

describe("isNetworkFilesystem (linux)", () => {
  test.each([
    ["nfs", NFS],
    ["smb", SMB],
    ["cifs", CIFS],
    ["smb2", SMB2],
    ["afs", AFS],
    ["ceph", CEPH],
  ])("reports %s mounts as network", (_label, magic) => {
    expect(
      isNetworkFilesystem("/home/enterprise/ax-code/ax-code.db", {
        platform: "linux",
        statfs: statfsByPath({ "/home/enterprise/ax-code/ax-code.db": magic }),
      }),
    ).toBe(true)
  })

  test("reports local and FUSE mounts as not network", () => {
    for (const magic of [EXT4, FUSE]) {
      expect(
        isNetworkFilesystem("/home/user/ax-code/ax-code.db", {
          platform: "linux",
          statfs: statfsByPath({ "/home/user/ax-code/ax-code.db": magic }),
        }),
      ).toBe(false)
    }
  })

  test("walks up to the deepest existing ancestor for a fresh database file", () => {
    expect(
      isNetworkFilesystem("/mnt/nfs/ax-code/ax-code.db", {
        platform: "linux",
        statfs: statfsByPath({ "/mnt/nfs": NFS }),
      }),
    ).toBe(true)
    expect(
      isNetworkFilesystem("/mnt/local/ax-code/ax-code.db", {
        platform: "linux",
        statfs: statfsByPath({ "/mnt/local": EXT4 }),
      }),
    ).toBe(false)
  })

  test("detection failure (every probe throws) keeps the local answer", () => {
    expect(
      isNetworkFilesystem("/mnt/whatever/ax-code.db", {
        platform: "linux",
        statfs: () => {
          throw new Error("EPERM")
        },
      }),
    ).toBe(false)
  })
})

const DARWIN_LOCAL_ROOT = `/dev/disk1s1 on / (apfs, local, journaled)`
const DARWIN_SMB = `//user@fileserver/share on /Volumes/share (smbfs, nodev, noowners, nosuid, mounted by user)`
const DARWIN_NFS = `fileserver:/export on /mnt/nfs (nfs, nodev, nosuid, mounted by user)`
const DARWIN_AUTOFS = `map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)`

describe("isNetworkFilesystem (darwin)", () => {
  test("reports paths under an smbfs mount as network", () => {
    expect(
      isNetworkFilesystem("/Volumes/share/ax-code/ax-code.db", {
        platform: "darwin",
        readMountTable: () => [DARWIN_LOCAL_ROOT, DARWIN_SMB].join("\n"),
      }),
    ).toBe(true)
  })

  test("reports paths under an nfs mount as network", () => {
    expect(
      isNetworkFilesystem("/mnt/nfs/data/ax-code.db", {
        platform: "darwin",
        readMountTable: () => [DARWIN_LOCAL_ROOT, DARWIN_NFS].join("\n"),
      }),
    ).toBe(true)
  })

  test("prefers the longest matching mount point", () => {
    // The local root `/` also matches; the nested smbfs entry must win.
    const table = [DARWIN_LOCAL_ROOT, DARWIN_SMB].join("\n")
    expect(
      isNetworkFilesystem("/Volumes/share/sub/ax-code.db", { platform: "darwin", readMountTable: () => table }),
    ).toBe(true)
    expect(
      isNetworkFilesystem("/Users/me/ax-code/ax-code.db", { platform: "darwin", readMountTable: () => table }),
    ).toBe(false)
  })

  test("follows a symlinked data directory onto a network mount", async () => {
    await using tmp = await tmpdir()
    const share = path.join(tmp.path, "volumes", "share")
    await fs.mkdir(share, { recursive: true })
    await fs.symlink(share, path.join(tmp.path, "ax-data"))
    const mount = `//user@fileserver/share on ${share} (smbfs, nodev, noowners, nosuid, mounted by user)`

    // The lexical path sits on the local root; only the realpath lands on the
    // smbfs entry. Missing it would select WAL on a network volume.
    expect(
      isNetworkFilesystem(path.join(tmp.path, "ax-data", "ax-code.db"), {
        platform: "darwin",
        readMountTable: () => [DARWIN_LOCAL_ROOT, mount].join("\n"),
      }),
    ).toBe(true)
  })

  test("does not treat a sibling directory with a longer name as a match", () => {
    expect(
      isNetworkFilesystem("/Volumes/share2/ax-code.db", {
        platform: "darwin",
        readMountTable: () => [DARWIN_LOCAL_ROOT, DARWIN_SMB].join("\n"),
      }),
    ).toBe(false)
  })

  test("local mounts and autofs triggers are not network", () => {
    expect(
      isNetworkFilesystem("/System/Volumes/Data/home/me/ax-code.db", {
        platform: "darwin",
        readMountTable: () => [DARWIN_LOCAL_ROOT, DARWIN_AUTOFS].join("\n"),
      }),
    ).toBe(false)
  })

  test("unparseable output or a failing mount probe is not network", () => {
    expect(
      isNetworkFilesystem("/Volumes/share/ax-code.db", {
        platform: "darwin",
        readMountTable: () => "complete garbage with no mount lines",
      }),
    ).toBe(false)
    expect(
      isNetworkFilesystem("/Volumes/share/ax-code.db", {
        platform: "darwin",
        readMountTable: () => {
          throw new Error("spawn mount ETIMEDOUT")
        },
      }),
    ).toBe(false)
  })
})

describe("default mount table reader", () => {
  const share = "/Volumes/share/ax-code/ax-code.db"

  afterEach(() => {
    mountSpawn.output = undefined
    mountSpawn.fail = false
  })

  test("notices a mount added between checks", async () => {
    vi.resetModules()
    const fresh = await import("../../src/storage/network-fs")
    mountSpawn.output = DARWIN_LOCAL_ROOT
    expect(fresh.isNetworkFilesystem(share, { platform: "darwin" })).toBe(false)
    mountSpawn.output = [DARWIN_LOCAL_ROOT, DARWIN_SMB].join("\n")
    expect(fresh.isNetworkFilesystem(share, { platform: "darwin" })).toBe(true)
  })

  test("retries a failed or empty probe", async () => {
    vi.resetModules()
    const fresh = await import("../../src/storage/network-fs")
    mountSpawn.fail = true
    expect(fresh.isNetworkFilesystem(share, { platform: "darwin" })).toBe(false)
    mountSpawn.fail = false
    mountSpawn.output = "complete garbage with no mount lines"
    expect(fresh.isNetworkFilesystem(share, { platform: "darwin" })).toBe(false)
    mountSpawn.output = [DARWIN_LOCAL_ROOT, DARWIN_SMB].join("\n")
    expect(fresh.isNetworkFilesystem(share, { platform: "darwin" })).toBe(true)
  })
})

describe("isNetworkFilesystem (win32)", () => {
  test("reports UNC paths as network", () => {
    expect(isNetworkFilesystem("\\\\fileserver\\share\\ax-code\\ax-code.db", { platform: "win32" })).toBe(true)
    expect(isNetworkFilesystem("//fileserver/share/ax-code/ax-code.db", { platform: "win32" })).toBe(true)
    expect(isNetworkFilesystem("\\\\?\\UNC\\fileserver\\share\\ax-code.db", { platform: "win32" })).toBe(true)
  })

  test("reports local paths as not network", () => {
    expect(isNetworkFilesystem("C:\\Users\\me\\ax-code\\ax-code.db", { platform: "win32" })).toBe(false)
    expect(isNetworkFilesystem("\\\\.\\PhysicalDrive0", { platform: "win32" })).toBe(false)
    // Long-path and Volume-GUID spellings of local disks are still local;
    // only the \\?\UNC\ form of the prefix is a network share.
    expect(isNetworkFilesystem("\\\\?\\C:\\Users\\me\\ax-code\\ax-code.db", { platform: "win32" })).toBe(false)
    expect(
      isNetworkFilesystem("\\\\?\\Volume{12345678-0000-0000-0000-000000000000}\\ax-code\\ax-code.db", {
        platform: "win32",
      }),
    ).toBe(false)
  })
})

describe("resolveSqliteJournalMode", () => {
  test("defaults to WAL without a path", () => {
    expect(resolveSqliteJournalMode({ env: {} })).toBe("WAL")
  })

  test("selects DELETE on a network filesystem", () => {
    expect(resolveSqliteJournalMode({ path: "/mnt/nfs/ax-code.db", env: {}, isNetworkFilesystem: () => true })).toBe(
      "DELETE",
    )
  })

  test("keeps WAL on a local filesystem and on detection failure", () => {
    expect(resolveSqliteJournalMode({ path: "/tmp/ax-code.db", env: {}, isNetworkFilesystem: () => false })).toBe("WAL")
    expect(
      resolveSqliteJournalMode({
        path: "/tmp/ax-code.db",
        env: {},
        isNetworkFilesystem: () => {
          throw new Error("EPERM")
        },
      }),
    ).toBe("WAL")
  })

  test("AX_CODE_SQLITE_JOURNAL overrides detection in both directions", () => {
    expect(
      resolveSqliteJournalMode({
        path: "/tmp/ax-code.db",
        env: { AX_CODE_SQLITE_JOURNAL: "wal" },
        isNetworkFilesystem: () => true,
      }),
    ).toBe("WAL")
    expect(
      resolveSqliteJournalMode({
        path: "/tmp/ax-code.db",
        env: { AX_CODE_SQLITE_JOURNAL: " truncate " },
        isNetworkFilesystem: () => true,
      }),
    ).toBe("TRUNCATE")
    expect(resolveSqliteJournalMode({ env: { AX_CODE_SQLITE_JOURNAL: "delete" } })).toBe("DELETE")
  })

  test("an unrecognized override value is ignored", () => {
    expect(
      resolveSqliteJournalMode({
        path: "/mnt/nfs/ax-code.db",
        env: { AX_CODE_SQLITE_JOURNAL: "banana" },
        isNetworkFilesystem: () => true,
      }),
    ).toBe("DELETE")
    expect(resolveSqliteJournalMode({ env: { AX_CODE_SQLITE_JOURNAL: "banana" } })).toBe("WAL")
  })
})

describe("resolveSqliteSynchronous", () => {
  test("NORMAL in WAL, FULL in rollback-journal modes", () => {
    // NORMAL's no-corruption guarantee on power loss is WAL-only; in DELETE
    // or TRUNCATE an unsynced journal page can corrupt the database.
    expect(resolveSqliteSynchronous("WAL")).toBe("NORMAL")
    expect(resolveSqliteSynchronous("DELETE")).toBe("FULL")
    expect(resolveSqliteSynchronous("TRUNCATE")).toBe("FULL")
  })
})

describe("describeDurableStoragePolicy", () => {
  test("reports the resolved journal mode when given one", () => {
    expect(describeDurableStoragePolicy({ journalMode: "DELETE" })).toContain("journal DELETE")
    expect(describeDurableStoragePolicy()).toContain("journal WAL")
  })
})
