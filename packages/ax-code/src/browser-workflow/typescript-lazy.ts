import type ts from "typescript"

// The compiler is a 9 MB module that only two WebMCP code paths need (the
// source inventory and the exported-function check), yet both of them sit in
// the statically imported tool graph. Loading it here, on first use, keeps
// every `run`, TUI and server start from evaluating it.
let compiler: Promise<typeof ts> | undefined

/** Resolve the TypeScript compiler, loading it at most once per process. */
export function loadTypeScript(): Promise<typeof ts> {
  if (!compiler) {
    compiler = import("typescript")
      // `import ts from "typescript"` resolves to module.exports under Node and
      // to the namespace itself under bundlers; mirror whichever shape arrives.
      .then((mod) => (mod.default ?? mod) as typeof ts)
      // A failed load is not remembered, so a transient failure is retried.
      .catch((error: unknown) => {
        compiler = undefined
        throw error
      })
  }
  return compiler
}
