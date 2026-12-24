import { describe, expect, test } from "vitest"
import os from "os"
import {
  absolutePathLiterals,
  assertStaticRedirectTarget,
  assertSupportedWindowsRedirect,
  decodeAnsiCQuoted,
  decodeShellLiteral,
  expandLeadingTilde,
  spawnHomeDirectory,
  hasDynamicRedirection,
  hasDynamicShellExpansion,
  isStaticPathArg,
  refProcessIfAvailable,
  safeUtf8PrefixLength,
  safeUtf8SuffixLength,
  staticallyCheckablePathArgs,
  stripShellQuotes,
  wgetHostDirectory,
  tailBashMetadata,
  truncateBashMetadata,
  truncateUtf8Bytes,
} from "../../src/tool/bash-helpers"

describe("decodeShellLiteral", () => {
  test.each(["plain", "", "a'b", 'a"b', "a\\b", "$HOME", "`uname`", "line\nbreak", "[x] {y} ~z"])(
    "decodes shell-quoted literal %j without evaluating it",
    (value) => {
      const quoted = `'${value.replaceAll("'", "'\\''")}'`
      expect(decodeShellLiteral(quoted)).toBe(value)
    },
  )

  test("preserves double-quoted backslashes except shell escapes", () => {
    expect(decodeShellLiteral('"a\\qb\\$c\\`d\\"e\\\\f"')).toBe('a\\qb$c`d"e\\f')
    expect(decodeShellLiteral("ab\\\ncd")).toBe("abcd")
    expect(decodeShellLiteral("a\"b c\"'d'")).toBe("ab cd")
  })

  test.each(["$HOME", '"$HOME"', "`uname`", "$(uname)", "$'ansi'", "*.ts", "~/x", "a b", "a;b", "'open", "trailing\\"])(
    "rejects unsupported or dynamic word %j",
    (value) => expect(decodeShellLiteral(value)).toBeUndefined(),
  )
})

describe("tool.bash helpers", () => {
  test.each(["nul", "NUL", "'nul'", '"nul"', "./nul", "'logs/NUL.txt'", "'n'ul", "n\\ul", "'CON.log'", "'out. '"])(
    "rejects Windows-unsupported POSIX redirection target %s",
    (target) =>
      expect(() => assertSupportedWindowsRedirect(target, "C:\\Program Files\\Git\\bin\\bash.exe", "win32")).toThrow(
        /Unsupported Windows redirect target/,
      ),
  )

  test.each(["/dev/null", "normal.txt", "null", "console.txt", "'notes/nul-example.txt'"])(
    "allows supported redirect target %s",
    (target) => {
      expect(() => assertSupportedWindowsRedirect(target, "bash.exe", "win32")).not.toThrow()
    },
  )

  test("preserves native CMD device handling and non-Windows filenames", () => {
    expect(() => assertSupportedWindowsRedirect("nul", "C:\\Windows\\System32\\cmd.exe", "win32")).not.toThrow()
    expect(() => assertSupportedWindowsRedirect("nul", "/bin/bash", "linux")).not.toThrow()
  })
  test("detects dynamic shell expansion", () => {
    expect(hasDynamicShellExpansion("plain.txt")).toBe(false)
    expect(hasDynamicShellExpansion("$(pwd)/out.txt")).toBe(true)
    expect(hasDynamicShellExpansion("${HOME}/out.txt")).toBe(true)
    expect(hasDynamicShellExpansion("`pwd`/out.txt")).toBe(true)
  })

  test("rejects dynamic redirection targets", () => {
    expect(() => assertStaticRedirectTarget("out.txt")).not.toThrow()
    expect(() => assertStaticRedirectTarget("$(pwd)/out.txt")).toThrow(/Dynamic redirection targets/)
  })

  test("strips simple shell quotes for static path checks", () => {
    expect(stripShellQuotes('"file name.txt"')).toBe("file name.txt")
    expect(stripShellQuotes("'file name.txt'")).toBe("file name.txt")
    expect(stripShellQuotes("file.txt")).toBe("file.txt")
  })

  test("expands current-user tilde paths and rejects other-user shorthands", () => {
    expect(expandLeadingTilde("~", "/home/alice")).toBe("/home/alice")
    expect(expandLeadingTilde("~/outside.txt", "/home/alice")).toBe("/home/alice/outside.txt")
    expect(expandLeadingTilde("~bob/outside.txt", "/home/alice")).toBeUndefined()
    expect(expandLeadingTilde("relative.txt", "/home/alice")).toBe("relative.txt")
  })

  test("prefers spawn HOME then USERPROFILE for tilde expansion", () => {
    expect(spawnHomeDirectory({ HOME: "/tmp/plugin-home", USERPROFILE: "C:\\Users\\alice" })).toBe("/tmp/plugin-home")
    expect(spawnHomeDirectory({ USERPROFILE: "C:\\Users\\alice" })).toBe("C:\\Users\\alice")
    expect(spawnHomeDirectory({ HOME: "", USERPROFILE: "" })).toBe(os.homedir())
  })

  test("treats globs and brace expansion as dynamic shell paths", () => {
    for (const value of ["../*", "file?.txt", "[ab].txt", "{../outside,inside}"]) {
      expect(hasDynamicShellExpansion(value)).toBe(true)
    }
  })

  test("returns undefined for empty or dynamic path args", () => {
    expect(isStaticPathArg("'file name.txt'")).toBe("file name.txt")
    expect(isStaticPathArg("")).toBeUndefined()
    expect(isStaticPathArg("$(pwd)/file.txt")).toBeUndefined()
  })

  test("decodes partial and escaped quotes before the static-path check", () => {
    // `"/tmp/"x` denotes the literal path /tmp/x; stripping only a fully
    // wrapping quote pair left the quote characters in the word and the
    // existence preflight checked a bogus path.
    expect(isStaticPathArg('"/tmp/"x')).toBe("/tmp/x")
    expect(isStaticPathArg('"/tmp/foo""/bar"')).toBe("/tmp/foo/bar")
    // An escaped space is a literal path character, not a separator.
    expect(isStaticPathArg("a\\ b")).toBe("a b")
    // Unquoted metacharacters make the word a command, not a static path.
    expect(isStaticPathArg("a;b")).toBeUndefined()
    expect(isStaticPathArg("a<b")).toBeUndefined()
  })

  test("does not treat shell variable references or globs as static paths", () => {
    // A bare variable reference (e.g. `cat $f` inside a `for f ...` loop) must not
    // be statically path-checked — it would resolve to a literal "$f" and trigger
    // a false "Path does not exist". Regression for the reported session error.
    expect(isStaticPathArg("$f")).toBeUndefined()
    expect(isStaticPathArg(".internal/prd/$f")).toBeUndefined()
    expect(isStaticPathArg('"$f"')).toBeUndefined()
    expect(isStaticPathArg("${file}")).toBeUndefined()
    // Globs and brace expansion are resolved by the shell, not statically.
    expect(isStaticPathArg("*.ts")).toBeUndefined()
    expect(isStaticPathArg("src/**/*.tsx")).toBeUndefined()
    expect(isStaticPathArg(".internal/prd/prd-*.md")).toBeUndefined()
    expect(isStaticPathArg("file?.txt")).toBeUndefined()
    expect(isStaticPathArg("{a,b}.txt")).toBeUndefined()
    expect(isStaticPathArg("~/notes.txt")).toBeUndefined()
    // Plain literal paths are still checkable.
    expect(isStaticPathArg("src/index.ts")).toBe("src/index.ts")
    expect(isStaticPathArg(".internal/prd/spec.md")).toBe(".internal/prd/spec.md")
  })

  test("selects read-side path args for statically checkable commands", () => {
    expect(staticallyCheckablePathArgs("cd", ["one", "two"])).toEqual(["one"])
    expect(staticallyCheckablePathArgs("cat", ["a.txt", "b.txt"])).toEqual(["a.txt", "b.txt"])
    expect(staticallyCheckablePathArgs("cat", ["-n", "file.txt", "--", "-literal"])).toEqual(["file.txt", "-literal"])
    expect(staticallyCheckablePathArgs("mv", ["source.txt", "dest.txt"])).toEqual(["source.txt"])
    expect(staticallyCheckablePathArgs("cp", ["source.txt", "dest.txt"])).toEqual(["source.txt"])
  })

  test("skips force remove path checks", () => {
    expect(staticallyCheckablePathArgs("rm", ["missing.txt"])).toEqual(["missing.txt"])
    expect(staticallyCheckablePathArgs("rm", ["-f", "missing.txt"])).toEqual([])
    expect(staticallyCheckablePathArgs("rm", ["-rf", "missing-dir"])).toEqual([])
    expect(staticallyCheckablePathArgs("rm", ["--force", "missing.txt"])).toEqual([])
    expect(staticallyCheckablePathArgs("rm", ["--", "-f"])).toEqual(["-f"])
  })

  test("detects dynamic redirection commands", () => {
    expect(hasDynamicRedirection("echo ok > out.txt")).toBe(false)
    expect(hasDynamicRedirection("echo ok > $(pwd)/out.txt")).toBe(true)
    expect(hasDynamicRedirection("echo ok 2>> ${LOG_FILE}")).toBe(true)
    expect(hasDynamicRedirection("echo ok|>$OUTPUT_FILE")).toBe(true)
    expect(hasDynamicRedirection("echo ok |2>>`log-path`")).toBe(true)
    // No delimiter before the `>` — still a redirect into an expansion.
    expect(hasDynamicRedirection("echo pwned>$F")).toBe(true)
    expect(hasDynamicRedirection("echo x>$(cmd)")).toBe(true)
    expect(hasDynamicRedirection("echo x >>$F")).toBe(true)
    // Static words and fd duplication stay undetected.
    expect(hasDynamicRedirection("echo a>b")).toBe(false)
    expect(hasDynamicRedirection("cmd 2>&1")).toBe(false)
  })

  test("extracts quoted absolute path literals", () => {
    expect(absolutePathLiterals(`cat "/tmp/a file.txt" '/var/log/app.log' relative.txt`)).toEqual([
      "/tmp/a file.txt",
      "/var/log/app.log",
    ])
  })

  test("truncates metadata by UTF-8 byte length without splitting characters", () => {
    const result = truncateBashMetadata("你你", 5)

    expect(result).toBe("你\n\n...")
    expect(result).not.toContain("\uFFFD")
  })

  test("tails metadata by UTF-8 byte length without splitting characters", () => {
    // The live progress snapshot keeps the newest output, so the transcript's
    // running window shows the tail rather than a frozen head.
    expect(tailBashMetadata("hello", 5)).toBe("hello")
    expect(tailBashMetadata("0123456789", 4)).toBe("...\n\n6789")
    expect(tailBashMetadata("你你", 5)).toBe("...\n\n你")
    expect(tailBashMetadata("你你", 5)).not.toContain("\uFFFD")
  })

  test("truncateUtf8Bytes never invents U+FFFD when the cap cuts an astral pair", () => {
    // "a😀" is 3 UTF-16 units / 5 UTF-8 bytes, so a 4-byte cap keeps only "a"
    // and must not leave a decoder-invented replacement character behind.
    const result = truncateUtf8Bytes("a\u{1F600}", 4)
    expect(result).toBe("a")
    expect(result).not.toContain("\uFFFD")
    expect(truncateUtf8Bytes("a\u{1F600}", 5)).toBe("a\u{1F600}")
    expect(truncateUtf8Bytes("\u{1F600}\u{1F600}", 4)).toBe("\u{1F600}")
    expect(truncateUtf8Bytes("plain", 100)).toBe("plain")
  })

  test("counts the longest UTF-8 suffix without splitting a character", () => {
    expect(safeUtf8SuffixLength(Buffer.from("abc", "utf8"), 2)).toBe(2)
    expect(safeUtf8SuffixLength(Buffer.from("你你", "utf8"), 5)).toBe(3)
    // Windows landing inside a character drop the whole character.
    expect(safeUtf8SuffixLength(Buffer.from("a你", "utf8"), 2)).toBe(0)
  })

  test("keeps a valid leading byte when checking the next UTF-8 byte would overrun", () => {
    const chunk = Buffer.from([0x61, 0x80])

    expect(safeUtf8PrefixLength(chunk, 1)).toBe(1)
  })

  test("drops a partial multibyte lead byte at the truncation boundary", () => {
    const chunk = Buffer.from("你", "utf8")

    expect(safeUtf8PrefixLength(chunk, 1)).toBe(0)
  })

  test("drops a partial multibyte lead byte when the stream chunk ends at the boundary", () => {
    const chunk = Buffer.from("你", "utf8").subarray(0, 1)

    expect(safeUtf8PrefixLength(chunk, 1)).toBe(0)
  })

  test("refs child processes only when the runtime exposes ref()", () => {
    let calls = 0

    expect(refProcessIfAvailable({ ref: () => calls++ })).toBe(true)
    expect(refProcessIfAvailable({})).toBe(false)
    expect(calls).toBe(1)
  })
})

// Full-buffer reference implementation copied from the pre-fast-path
// tailBashMetadata, so the bounded-suffix path is proven byte-identical.
function referenceSafeUtf8SuffixLength(chunk: Buffer, maxBytes: number): number {
  const bounded = Math.min(Math.max(0, maxBytes), chunk.length)
  let start = chunk.length - bounded
  while (start < chunk.length && (chunk[start]! & 0xc0) === 0x80) start++
  return chunk.length - start
}

function referenceTailBashMetadata(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, "utf8") <= maxBytes) return input
  const bytes = Buffer.from(input, "utf8")
  if (bytes.byteLength <= maxBytes) return "...\n\n" + input
  const start = bytes.byteLength - referenceSafeUtf8SuffixLength(bytes, maxBytes)
  return "...\n\n" + bytes.subarray(start).toString("utf8")
}

describe("tailBashMetadata bounded-suffix fast path", () => {
  const CAP = 30_000

  function sized(unit: string, codeUnits: number): string {
    return unit.repeat(Math.ceil(codeUnits / unit.length)).slice(0, codeUnits)
  }

  test.each([
    ["ASCII", "a"],
    ["CJK", "你"],
    ["emoji surrogate pairs", "\u{1F600}"],
    ["mixed", "a你\u{1F600}"],
  ])("matches the full-buffer reference for %s around and far above the cap", (_name, unit) => {
    for (const size of [CAP - 1, CAP, CAP + 1, CAP * 2 + 1, CAP * 25 + 3]) {
      const input = sized(unit, size)
      expect(tailBashMetadata(input, CAP)).toBe(referenceTailBashMetadata(input, CAP))
    }
  })

  test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 16])(
    "matches the full-buffer reference when the suffix slice starts on a lone low surrogate (cap %i)",
    (cap) => {
      // Odd-indexed slice boundaries land inside a surrogate pair, so the
      // bounded suffix starts with a lone low surrogate (U+FFFD = 3 bytes).
      const input = "a" + "\u{1F600}".repeat(12)
      expect(tailBashMetadata(input, cap)).toBe(referenceTailBashMetadata(input, cap))
    },
  )

  test("matches the reference when the input ends on a lone high surrogate", () => {
    const input = "x".repeat(CAP + 50) + "\u{1F600}".slice(0, 1)
    expect(tailBashMetadata(input, CAP)).toBe(referenceTailBashMetadata(input, CAP))
  })
})

describe("wgetHostDirectory", () => {
  test("lowercases the host and drops userinfo and the scheme default port", () => {
    expect(wgetHostDirectory("http://User:pw@Example.COM:80/a/b.txt")).toBe("example.com")
    expect(wgetHostDirectory("https://Example.com:443/")).toBe("example.com")
    expect(wgetHostDirectory("ftp://host:21/f")).toBe("host")
    expect(wgetHostDirectory("example.com/no-scheme")).toBe("example.com")
    expect(wgetHostDirectory("Example.com/f?next=http://other.example/x")).toBe("example.com")
    expect(wgetHostDirectory("example.com/f#http://x")).toBe("example.com")
  })

  test("keeps a non-default port and drops IPv6 brackets", () => {
    expect(wgetHostDirectory("http://127.0.0.1:8080/x?y#z")).toBe("127.0.0.1:8080")
    expect(wgetHostDirectory("http://[::1]:8080/a")).toBe("::1:8080")
    expect(wgetHostDirectory("http://[::1]/a")).toBe("::1")
    expect(wgetHostDirectory("https://example.com:80/a")).toBe("example.com:80")
  })
})

describe("decodeAnsiCQuoted", () => {
  test("decodes plain escapes and leaves anything else undecoded", () => {
    expect(decodeAnsiCQuoted("$'-rf'")).toBe("-rf")
    expect(decodeAnsiCQuoted("$'a\\tb'")).toBe("a\tb")
    expect(decodeAnsiCQuoted("$'it\\'s'")).toBe("it's")
    expect(decodeAnsiCQuoted("$'-r\\x66'")).toBe("-rf")
    expect(decodeAnsiCQuoted("$'-r\\146'")).toBe("-rf")
    expect(decodeAnsiCQuoted("$'\\u00e9'")).toBe("é")
    expect(decodeAnsiCQuoted("$'\\cA'")).toBeUndefined()
    expect(decodeAnsiCQuoted("'plain'")).toBeUndefined()
    expect(decodeAnsiCQuoted("$'open")).toBeUndefined()
  })
})
