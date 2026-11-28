import { describe, expect, test, vi } from "vitest"
import type { Permission } from "../../src/permission"
import path from "path"
import { Instance } from "../../src/project/instance"
import { WebFetchTool } from "../../src/tool/webfetch"
import { SessionID, MessageID } from "../../src/session/schema"
import { Ssrf } from "../../src/util/ssrf"

const projectRoot = path.join(import.meta.dirname, "../..")

const ctx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("message"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => {},
  ask: async () => {},
}

async function withFetch(
  mockFetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<void>,
) {
  const pinnedFetch = vi.spyOn(Ssrf, "pinnedFetch").mockImplementation((input, init) => mockFetch(input, init))
  try {
    await fn()
  } finally {
    pinnedFetch.mockRestore()
  }
}

describe("tool.webfetch", () => {
  test("returns image responses as file attachments", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    await withFetch(
      async () => new Response(bytes, { status: 200, headers: { "content-type": "IMAGE/PNG; charset=binary" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/image.png", format: "markdown" }, ctx)
            expect(result.output).toBe("Image fetched successfully")
            expect(result.attachments).toBeDefined()
            expect(result.attachments?.length).toBe(1)
            expect(result.attachments?.[0].type).toBe("file")
            expect(result.attachments?.[0].mime).toBe("image/png")
            expect(result.attachments?.[0].url.startsWith("data:image/png;base64,")).toBe(true)
            expect(result.attachments?.[0]).not.toHaveProperty("id")
            expect(result.attachments?.[0]).not.toHaveProperty("sessionID")
            expect(result.attachments?.[0]).not.toHaveProperty("messageID")
          },
        })
      },
    )
  })

  test("rejects unsupported image content types instead of returning an attachment", async () => {
    const bytes = new Uint8Array([0x42, 0x4d, 0x00, 0x00, 0x00, 0x00])
    await withFetch(
      async () => new Response(bytes, { status: 200, headers: { "content-type": "image/bmp" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            await expect(
              webfetch.execute({ url: "https://93.184.216.34/image.bmp", format: "markdown" }, ctx),
            ).rejects.toThrow("Unsupported fetched image content type: image/bmp")
          },
        })
      },
    )
  })

  test("keeps svg as text output", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>hello</text></svg>'
    await withFetch(
      async () =>
        new Response(svg, {
          status: 200,
          headers: { "content-type": "image/svg+xml; charset=UTF-8" },
        }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/image.svg", format: "html" }, ctx)
            expect(result.output).toContain("<svg")
            expect(result.attachments).toBeUndefined()
          },
        })
      },
    )
  })

  test("keeps text responses as text output", async () => {
    await withFetch(
      async () =>
        new Response("hello from webfetch", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            let timeoutMetadata: unknown
            const result = await webfetch.execute(
              { url: "https://93.184.216.34/file.txt", format: "text", timeout: "2" } as any,
              {
                ...ctx,
                ask: async (request: { metadata?: { timeout?: unknown } }) => {
                  timeoutMetadata = request.metadata?.timeout
                },
              } as any,
            )
            expect(result.output).toBe("hello from webfetch")
            expect(result.attachments).toBeUndefined()
            expect(timeoutMetadata).toBe(2)
          },
        })
      },
    )
  })

  test("scopes persistent permission to the URL origin", async () => {
    await withFetch(
      async () =>
        new Response("permission ok", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
            const webfetch = await WebFetchTool.init()
            await webfetch.execute(
              { url: "https://93.184.216.34:8443/docs/page.html?x=1", format: "text" },
              {
                ...ctx,
                ask: async (request: Omit<Permission.Request, "id" | "sessionID" | "tool">) => {
                  requests.push(request)
                },
              },
            )
            expect(requests).toHaveLength(1)
            expect(requests[0]).toMatchObject({
              permission: "webfetch",
              patterns: ["https://93.184.216.34:8443/docs/page.html?x=1"],
              always: ["https://93.184.216.34:8443", "https://93.184.216.34:8443/*"],
            })
          },
        })
      },
    )
  })

  test("ignores non-decimal content-length headers and enforces the streamed size", async () => {
    await withFetch(
      async () =>
        new Response("small body", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8", "content-length": "0x100000000" },
        }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/file.txt", format: "text" }, ctx)
            expect(result.output).toBe("small body")
          },
        })
      },
    )
  })

  test("extracts visible text from HTML, dropping scripts/styles and decoding entities", async () => {
    const html =
      "<body><style>.x{color:red}</style><!-- note -->" +
      "<h1>Heading</h1><script>alert('x')</script>" +
      "<p>Hello &amp; welcome &#9999999999; world</p></body>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            // script/style/comment removed; `&amp;` decoded; the out-of-range
            // numeric entity is left literal rather than throwing RangeError.
            // ADR-206: the 45-char extracted text crosses the envelope
            // threshold, so it comes back inside the untrusted-content wrap.
            expect(result.output).toBe(
              `<untrusted_content source="webfetch">\nHeading Hello & welcome &#9999999999; world\n</untrusted_content>`,
            )
          },
        })
      },
    )
  })

  test("decodes an uppercase hex entity", async () => {
    // `&#X41;` is the uppercase-hex spelling of "A".
    const html = "<p>&#88; &#X41;</p>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            expect(result.output).toContain("X A")
            expect(result.output).not.toContain("&#X41;")
          },
        })
      },
    )
  })

  test("leaves prototype-named entities literal instead of decoding Object.prototype members", async () => {
    // `&constructor;` is not a named entity. A plain-object lookup resolves it
    // to Object.prototype.constructor, which String.replace then stringifies
    // into the extracted text ("function Object() { [native code] }").
    // Unknown entities must stay literal, like `&#9999999999;`.
    const html = "<p>&constructor; &CONSTRUCTOR; &amp;</p>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            expect(result.output).toBe("&constructor; &CONSTRUCTOR; &")
          },
        })
      },
    )
  })

  test("does not swallow trailing text when a decimal entity contains hex digits", async () => {
    // `&#12ab;` is not a valid decimal reference: only `12` is numeric. The
    // decimal branch must not accept hex digits, or parseInt("12ab", 10) = 12
    // replaces the whole match and silently drops `ab;` from the page text.
    const html = "<p>&#12ab; &#12AB; tail</p>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            expect(result.output).toBe("&#12ab; &#12AB; tail")
          },
        })
      },
    )
  })

  test("remaps a NUL numeric reference to U+FFFD instead of emitting a NUL byte", async () => {
    // HTML5 numeric character reference end state: &#0; is a parse error and
    // must become U+FFFD. Emitting a raw NUL into extracted page text corrupts
    // downstream JSON/encoding consumers of the untrusted-content envelope.
    const html = "<p>&#0; null</p>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            expect(result.output).toBe("\uFFFD null")
          },
        })
      },
    )
  })

  test("remaps surrogate numeric references to U+FFFD in hex and decimal spellings", async () => {
    // HTML5: code points 0xD800-0xDFFF are surrogates and must become U+FFFD.
    // String.fromCodePoint does not throw for them, so the range guard alone
    // lets lone surrogates into the extracted text.
    const html = "<p>&#xD800; &#55296; tail</p>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            expect(result.output).toBe("\uFFFD \uFFFD tail")
          },
        })
      },
    )
  })

  test("remaps only the inclusive surrogate range and NUL, keeping adjacent scalars verbatim", async () => {
    // Boundary pins: U+D7FF (just below the surrogate range) and U+E000 (just
    // above) are valid scalars and decode verbatim; U+DFFF remaps; hex-form
    // NUL &#x0; remaps like decimal &#0;.
    const html = "<p>&#xD7FF; &#xDFFF; &#xE000; &#x0;</p>"
    await withFetch(
      async () => new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "text" }, ctx)
            expect(result.output).toBe("\uD7FF \uFFFD \uE000 \uFFFD")
          },
        })
      },
    )
  })

  test("honors a quoted charset parameter", async () => {
    // "café" in Latin-1: 0xE9 is é. A quoted charset label used to fail
    // TextDecoder construction and fall back to UTF-8 (mojibake).
    const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9])
    await withFetch(
      async () => new Response(bytes, { status: 200, headers: { "content-type": 'text/plain; charset="iso-8859-1"' } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/file.txt", format: "text" }, ctx)
            expect(result.output).toContain("café")
          },
        })
      },
    )
  })

  test("converts HTML for a case-variant content type", async () => {
    await withFetch(
      async () =>
        new Response("<h1>Title</h1>", { status: 200, headers: { "content-type": "TEXT/HTML; CHARSET=UTF-8" } }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/page.html", format: "markdown" }, ctx)
            expect(result.output).toContain("# Title")
          },
        })
      },
    )
  })

  test("follows a chain of exactly ten redirects", async () => {
    let calls = 0
    await withFetch(
      async () => {
        calls++
        if (calls <= 10) {
          return new Response(null, { status: 302, headers: { location: `https://93.184.216.34/hop-${calls}.txt` } })
        }
        return new Response("landed", { status: 200, headers: { "content-type": "text/plain" } })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/start.txt", format: "text" }, ctx)
            expect(result.output).toContain("landed")
            expect(calls).toBe(11)
          },
        })
      },
    )
  })

  test("accepts URL schemes case-insensitively", async () => {
    await withFetch(
      async () =>
        new Response("uppercase scheme ok", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "HTTPS://93.184.216.34/file.txt", format: "text" }, ctx)
            expect(result.output).toBe("uppercase scheme ok")
          },
        })
      },
    )
  })

  test("fetches an http URL without rewriting the scheme", async () => {
    let requested: string | undefined
    await withFetch(
      async (input) => {
        requested = String(input)
        return new Response("plain http ok", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "http://93.184.216.34/file.txt", format: "text" }, ctx)
            expect(result.output).toBe("plain http ok")
            // The tool description used to promise an https upgrade that the
            // implementation never performed; http is used verbatim.
            expect(requested).toBe("http://93.184.216.34/file.txt")
          },
        })
      },
    )
  })

  test("description does not promise an https upgrade the tool never performs", async () => {
    const webfetch = await WebFetchTool.init()
    expect(webfetch.description).not.toContain("upgraded to HTTPS")
  })

  test("cancels the first response body before Cloudflare retry", async () => {
    let calls = 0
    let cancelled = 0
    const body = new ReadableStream({
      cancel() {
        cancelled++
      },
    })

    await withFetch(
      async () => {
        calls++
        if (calls === 1) {
          return new Response(body, {
            status: 403,
            headers: { "cf-mitigated": "challenge" },
          })
        }
        return new Response("retry ok", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute({ url: "https://93.184.216.34/file.txt", format: "text" }, ctx)
            expect(result.output).toBe("retry ok")
            expect(calls).toBe(2)
            expect(cancelled).toBe(1)
          },
        })
      },
    )
  })

  test("re-validates redirect targets before the next hop", async () => {
    let calls = 0

    await withFetch(
      async () => {
        calls++
        if (calls === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1/private" },
          })
        }
        return new Response("should not happen", { status: 200 })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            await expect(
              webfetch.execute({ url: "https://93.184.216.34/file.txt", format: "text" }, ctx),
            ).rejects.toThrow()
            expect(calls).toBe(1)
          },
        })
      },
    )
  })

  test("a 304 without Location is a final response, not a redirect to follow", async () => {
    let calls = 0
    await withFetch(
      async () => {
        calls++
        return new Response(null, { status: 304 })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const failure = await webfetch.execute({ url: "https://93.184.216.34/file.txt", format: "text" }, ctx).then(
              () => undefined,
              (error: unknown) => error,
            )
            expect(String(failure)).not.toContain("missing Location")
            expect(calls).toBe(1)
          },
        })
      },
    )
  })

  test("asks permission again when a redirect changes origin", async () => {
    let calls = 0
    const permissions: string[][] = []

    await withFetch(
      async () => {
        calls++
        if (calls === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://93.184.216.35/final.txt" },
          })
        }
        return new Response("redirected", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            const result = await webfetch.execute(
              { url: "https://93.184.216.34/start.txt", format: "text" },
              {
                ...ctx,
                ask: async (request: Omit<Permission.Request, "id" | "sessionID" | "tool">) => {
                  permissions.push(request.patterns)
                },
              },
            )

            expect(result.output).toBe("redirected")
            expect(permissions).toEqual([["https://93.184.216.34/start.txt"], ["https://93.184.216.35/final.txt"]])
          },
        })
      },
    )
  })

  test("the request timeout does not run while a redirect prompt waits for the user", async () => {
    let calls = 0
    await withFetch(
      async (_input, init) => {
        init?.signal?.throwIfAborted()
        calls++
        if (calls === 1) {
          return new Response(null, { status: 302, headers: { location: "https://93.184.216.35/final.txt" } })
        }
        return new Response("redirected", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } })
      },
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            let asks = 0
            const result = await webfetch.execute(
              { url: "https://93.184.216.34/start.txt", format: "text", timeout: 1 },
              {
                ...ctx,
                ask: async () => {
                  // The user takes longer than the whole request budget to
                  // approve the cross-origin redirect.
                  if (asks++ === 1) await new Promise((resolve) => setTimeout(resolve, 1_300))
                },
              },
            )
            expect(result.output).toBe("redirected")
          },
        })
      },
    )
  })

  test("cancels non-ok response bodies before throwing", async () => {
    let cancelled = 0
    const body = new ReadableStream({
      cancel() {
        cancelled++
      },
    })

    await withFetch(
      async () =>
        new Response(body, {
          status: 500,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      async () => {
        await Instance.provide({
          directory: projectRoot,
          fn: async () => {
            const webfetch = await WebFetchTool.init()
            await expect(
              webfetch.execute({ url: "https://93.184.216.34/file.txt", format: "text" }, ctx),
            ).rejects.toThrow("Request failed with status code: 500")
            expect(cancelled).toBe(1)
          },
        })
      },
    )
  })
})
