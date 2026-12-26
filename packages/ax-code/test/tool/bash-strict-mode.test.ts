import { describe, expect, test } from "vitest"
import fs from "fs/promises"
import path from "path"
import { BashTool } from "../../src/tool/bash"
import { Instance } from "../../src/project/instance"
import { tmpdir } from "../fixture/fixture"
import { Permission } from "../../src/permission"
import { Config } from "../../src/config/config"
import { SessionID, MessageID } from "../../src/session/schema"
import { denyDestructiveInOpsStrict } from "../../src/tool/bash-strict"

type PermissionRequest = Omit<Permission.Request, "id" | "sessionID" | "tool">

function makeCtx(asks: PermissionRequest[]) {
  return {
    sessionID: SessionID.make("ses_strict_mode"),
    messageID: MessageID.make(""),
    callID: "",
    agent: "cloudops",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => {},
    ask: async (req?: PermissionRequest) => {
      if (req) asks.push(req)
    },
  }
}

async function withTrustedProjectConfig<T>(fn: () => Promise<T>): Promise<T> {
  const original = process.env.AX_CODE_TRUST_PROJECT_CONFIG
  process.env.AX_CODE_TRUST_PROJECT_CONFIG = "1"
  try {
    return await fn()
  } finally {
    if (original === undefined) delete process.env.AX_CODE_TRUST_PROJECT_CONFIG
    else process.env.AX_CODE_TRUST_PROJECT_CONFIG = original
  }
}

describe("denyDestructiveInOpsStrict", () => {
  const commands = new Map([
    ["aws ec2 terminate-instances --instance-ids i-0", "aws ec2 terminate-instances deletes cloud resources"],
    ["kubectl delete namespace staging", "kubectl delete removes cluster objects"],
  ])

  test("throws the typed permission DeniedError used by SafetyPolicy", () => {
    let caught: unknown
    try {
      denyDestructiveInOpsStrict(commands)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Permission.DeniedError)
    expect((caught as Error).name).toBe("PermissionDeniedError")
  })

  test("message lists the classified commands and reasons, and points to the ops workflow", () => {
    let message = ""
    try {
      denyDestructiveInOpsStrict(commands)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain("strict mode")
    for (const [command, reason] of commands) {
      expect(message).toContain(command)
      expect(message).toContain(reason)
    }
    expect(message).toContain("ops_plan")
    expect(message).toContain("ops_diff")
    expect(message).toContain("ops_approve")
    expect(message).toContain("ops_apply")
  })

  test("carries a bash_destructive deny ruleset like enforceSafetyPolicy", () => {
    let error: Permission.DeniedError | undefined
    try {
      denyDestructiveInOpsStrict(commands)
    } catch (caught) {
      error = caught as Permission.DeniedError
    }
    expect(error?.ruleset).toEqual([
      expect.objectContaining({ permission: "bash_destructive", action: "deny", pattern: "*" }),
    ])
  })
})

describe("ops.strict bash integration", () => {
  test("strict on + destructive command: hard deny before any ask, command not executed", async () => {
    await using tmp = await tmpdir({ git: true, config: { ops: { strict: true } } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          await expect(
            bash.execute(
              { command: "rm -rf ./strict-mode-target && touch ./should-not-exist", description: "Remove target" },
              makeCtx(asks),
            ),
          ).rejects.toBeInstanceOf(Permission.DeniedError)
          // The deny replaces the ask entirely — no permission request is made.
          expect(asks).toEqual([])
          await expect(fs.stat(path.join(tmp.path, "should-not-exist"))).rejects.toThrow()
        },
      }),
    )
  }, 30_000)

  test.each([`rm $'-rf' ./strict-mode-target`, `rm $'-r\\x66' ./strict-mode-target`])(
    "strict on + destructive command behind ANSI-C quoting (%s): hard deny",
    async (command) => {
      await using tmp = await tmpdir({ git: true, config: { ops: { strict: true } } })
      await fs.mkdir(path.join(tmp.path, "strict-mode-target"))
      await withTrustedProjectConfig(() =>
        Instance.provide({
          directory: tmp.path,
          fn: async () => {
            const bash = await BashTool.init()
            const asks: PermissionRequest[] = []
            await expect(
              bash.execute(
                { command: `${command} && touch ./should-not-exist`, description: "Remove target" },
                makeCtx(asks),
              ),
            ).rejects.toBeInstanceOf(Permission.DeniedError)
            await expect(fs.stat(path.join(tmp.path, "should-not-exist"))).rejects.toThrow()
            expect((await fs.stat(path.join(tmp.path, "strict-mode-target"))).isDirectory()).toBe(true)
          },
        }),
      )
    },
    30_000,
  )

  test("strict on + benign command: unaffected", async () => {
    await using tmp = await tmpdir({ git: true, config: { ops: { strict: true } } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          const result = await bash.execute({ command: "echo ok", description: "Echo ok" }, makeCtx(asks))
          expect(result.metadata.exit).toBe(0)
          expect(result.metadata.output).toContain("ok")
          expect(asks.filter((ask) => ask.permission === "bash_destructive")).toEqual([])
        },
      }),
    )
  })

  test("strict off + destructive command: existing ask flow is unchanged", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const bash = await BashTool.init()
        const asks: PermissionRequest[] = []
        const result = await bash.execute(
          { command: "rm -rf ./strict-mode-target", description: "Remove target" },
          makeCtx(asks),
        )
        expect(result.metadata.exit).toBe(0)
        const destructive = asks.filter((ask) => ask.permission === "bash_destructive")
        expect(destructive).toHaveLength(1)
        expect(destructive[0]!.always).toEqual([])
        expect(destructive[0]!.patterns).toContain("rm -rf ./strict-mode-target")
      },
    })
  })

  test("strict on + quoted wrapper flag before sh -c: nested destructive inner is still denied", async () => {
    // Quoted wrapper flags ("-u") defeat quote-sensitive wrapper skipping on
    // the raw-word view while the decoded view sees through to sh. The -c
    // argument must be located by decoded value in raw space (not by reusing
    // the decoded index), and view disagreement must fail closed, or the
    // nested destructive scan silently parses the wrong word.
    // username keeps this test hermetic where os.userInfo() is unavailable.
    await using tmp = await tmpdir({ git: true, config: { ops: { strict: true }, username: "test" } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          await expect(
            bash.execute(
              {
                command: `env "-u" AX_TEST_UNUSED_VAR sh -c "rm -rf ./nested-target && touch ./should-not-exist"`,
                description: "Remove nested target",
              },
              makeCtx(asks),
            ),
          ).rejects.toBeInstanceOf(Permission.DeniedError)
          expect(asks.map((ask) => ask.permission)).toEqual(["external_directory"])
          await expect(fs.stat(path.join(tmp.path, "should-not-exist"))).rejects.toThrow()
        },
      }),
    )
  }, 30_000)

  test.each([
    `env "-u" AX_TEST_UNUSED_VAR ionice -c 3 sh -ec -o noclobber "rm -rf ./wrapper-c-target && touch ./should-not-exist"`,
    `env "-u" sh sh -c "rm -rf ./wrapper-c-target && touch ./should-not-exist"`,
    `env "-u" ksh ksh -c "rm -rf ./wrapper-c-target && touch ./should-not-exist"`,
  ])(
    "strict on + wrapper argv: raw lookup anchors to the shell",
    async (command) => {
      await using tmp = await tmpdir({ git: true, config: { ops: { strict: true }, username: "test" } })
      await withTrustedProjectConfig(() =>
        Instance.provide({
          directory: tmp.path,
          fn: async () => {
            const bash = await BashTool.init()
            const asks: PermissionRequest[] = []
            await expect(
              bash.execute(
                {
                  command,
                  description: "Remove nested target",
                },
                makeCtx(asks),
              ),
            ).rejects.toBeInstanceOf(Permission.DeniedError)
            await expect(fs.stat(path.join(tmp.path, "should-not-exist"))).rejects.toThrow()
          },
        }),
      )
    },
    30_000,
  )

  test("unwrapped sh -c keeps parsing the -c word as the inner command", async () => {
    // Agreement-path guard for the raw/decoded -c lookup: with no wrapper,
    // both views split identically, so the nested destructive scan must see
    // the inner command exactly as before.
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          const result = await bash.execute(
            { command: `sh -c "rm -rf ./agree-target"`, description: "Remove target" },
            makeCtx(asks),
          )
          expect(result.metadata.exit).toBe(0)
          const destructive = asks.filter((ask) => ask.permission === "bash_destructive")
          expect(destructive).toHaveLength(1)
          expect(destructive[0]!.patterns.join(" ")).toContain("rm -rf ./agree-target")
        },
      }),
    )
  }, 30_000)

  test("classifies a destructive command nested in dash -c", async () => {
    // POSIX shells other than bash/sh/zsh also execute the string after -c;
    // choosing one must not bypass the interactive bash_destructive ask.
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          await bash.execute(
            { command: `dash -c "rm -rf ./dash-target"`, description: "Remove dash target" },
            makeCtx(asks),
          )
          const destructive = asks.filter((ask) => ask.permission === "bash_destructive")
          expect(destructive).toHaveLength(1)
          expect(destructive[0]!.patterns.join(" ")).toContain("rm -rf ./dash-target")
        },
      }),
    )
  }, 30_000)

  test("classifies a destructive command nested in a clustered -c shell flag", async () => {
    // POSIX shells accept clustered short options: `sh -ec '...'` executes the
    // next word exactly like `sh -c '...'`. Only matching the literal "-c"
    // word skipped the nested scan and the interactive bash_destructive ask.
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          const result = await bash.execute(
            { command: `sh -ec "rm -rf ./cluster-target"`, description: "Remove cluster target" },
            makeCtx(asks),
          )
          expect(result.metadata.exit).toBe(0)
          const destructive = asks.filter((ask) => ask.permission === "bash_destructive")
          expect(destructive).toHaveLength(1)
          expect(destructive[0]!.patterns.join(" ")).toContain("rm -rf ./cluster-target")
        },
      }),
    )
  }, 30_000)

  test.each([
    ["an option name in the same cluster", `sh -eco noclobber "rm -rf ./cluster-o-target"`],
    ["a reversed option cluster", `sh -oc noclobber "rm -rf ./cluster-o-target"`],
    ["an option name after the cluster", `sh -ec -o noclobber "rm -rf ./cluster-o-target"`],
    ["an option terminator after the cluster", `sh -ec -- "rm -rf ./cluster-o-target"`],
    ["a bare - option terminator", `sh -ec - "rm -rf ./cluster-o-target"`],
    ["a bare + option terminator", `sh -ec + "rm -rf ./cluster-o-target"`],
    ["repeated option values", `sh -ecoo noclobber errexit "rm -rf ./cluster-o-target"`],
    ["a dynamic option value", `OPT=noclobber; sh -eco "$OPT" "rm -rf ./cluster-o-target"`],
    ["a zsh long-option value", `zsh --emulate sh -c "rm -rf ./cluster-o-target"`],
    ["an attached zsh option name", `zsh -onoclobber -c "rm -rf ./cluster-o-target"`],
    ["an attached zsh option name after -c", `zsh -c -oerrexit "rm -rf ./cluster-o-target"`],
    ["an attached zsh option name in the -c cluster", `zsh -coerrexit "rm -rf ./cluster-o-target"`],
    ["a zsh uppercase O in the -c cluster", `zsh -Oc "rm -rf ./cluster-o-target"`],
    ["a separate zsh uppercase O before -c", `zsh -O -c "rm -rf ./cluster-o-target"`],
    ["a separate zsh uppercase O after -c", `zsh -c -O "rm -rf ./cluster-o-target"`],
    ["an attached ksh option name", `ksh -onoclobber -c "rm -rf ./cluster-o-target"`],
    ["a ksh cluster with an attached option name", `ksh -oc "rm -rf ./cluster-o-target"`],
    ["a ksh inline command without -c", `ksh "rm -rf ./cluster-o-target"`],
  ])(
    "classifies a destructive nested command with %s",
    async (_scenario, command) => {
      await using tmp = await tmpdir({ git: true, config: { username: "test" } })
      await withTrustedProjectConfig(() =>
        Instance.provide({
          directory: tmp.path,
          fn: async () => {
            const bash = await BashTool.init()
            const asks: PermissionRequest[] = []
            // Stop at the permission boundary. Classification must work even on
            // hosts without the requested shell installed.
            const denied = new Permission.DeniedError({ ruleset: [] })
            const ctx = makeCtx(asks)
            await expect(
              bash.execute(
                { command, description: "Remove cluster target" },
                {
                  ...ctx,
                  ask: async (request) => {
                    await ctx.ask(request)
                    if (request.permission === "bash_destructive") throw denied
                  },
                },
              ),
            ).rejects.toBe(denied)
            const destructive = asks.filter((ask) => ask.permission === "bash_destructive")
            expect(destructive).toHaveLength(1)
            expect(destructive[0]!.patterns.join(" ")).toContain("rm -rf ./cluster-o-target")
          },
        }),
      )
    },
    30_000,
  )

  test("classifies a destructive command nested in busybox sh -c", async () => {
    // BusyBox/ToyBox expose their shell as an applet; the wrapper must be
    // resolved before the -c inner scan or the destructive gate is skipped.
    await using tmp = await tmpdir({ git: true, config: { username: "test" } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const bash = await BashTool.init()
          const asks: PermissionRequest[] = []
          await bash.execute(
            { command: `busybox sh -c "rm -rf ./busybox-target"`, description: "Remove busybox target" },
            makeCtx(asks),
          )
          const destructive = asks.filter((ask) => ask.permission === "bash_destructive")
          expect(destructive).toHaveLength(1)
          expect(destructive[0]!.patterns.join(" ")).toContain("rm -rf ./busybox-target")
        },
      }),
    )
  }, 30_000)

  test("ops_apply does not consult the bash strict flag", async () => {
    const source = await fs.readFile(path.join(__dirname, "../../src/tool/ops_apply.ts"), "utf-8")
    expect(source).not.toContain("bash-strict")
    expect(source).not.toContain("denyDestructiveInOpsStrict")
    expect(source).not.toContain("ops.strict")
  })
})

describe("ops.strict trust scoping", () => {
  test("untrusted project config cannot enable strict mode", async () => {
    await using tmp = await tmpdir({ git: true, config: { ops: { strict: true } } })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const config = await Config.get()
        expect(config.ops?.strict).toBeUndefined()
      },
    })
  })

  test("trusted project config can enable strict mode", async () => {
    await using tmp = await tmpdir({ git: true, config: { ops: { strict: true } } })
    await withTrustedProjectConfig(() =>
      Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const config = await Config.get()
          expect(config.ops?.strict).toBe(true)
        },
      }),
    )
  })
})
