# AX Wiki

Status: Active
Scope: current-state
Last reviewed: 2026-11-28
Owner: AX Code runtime

AX Wiki is AX Code's native repository-wiki compiler. It turns tracked source, configuration, tests, workflows, and existing documentation into a small source-backed Markdown knowledge base under `.ax-wiki/`. It uses the same provider configuration and model routing as AX Code; there is no separate executable or credential store.

Plain-text `.txt` sources, including agent prompts and tool descriptions, are eligible for discovery and freshness checks. Normal exclusions, permissions, file size limits and binary-file checks still apply.

`ax-code wiki viz` draws the compiled pages and the files they cite. Screenshots of that map are in [Wiki evidence visualization](../guides/wiki-visualization.md).

## Where it fits

| Need                                                            | Source                                        |
| --------------------------------------------------------------- | --------------------------------------------- |
| Architecture, module responsibilities, workflows, design intent | `.ax-wiki/`, starting at `quickstart.md`      |
| Exact symbols, callers, callees, references, refactor impact    | `ax-code index`, `code_intelligence`, and LSP |
| Repository rules, commands, and safety constraints              | `AGENTS.md`                                   |
| Personal preferences and durable decisions                      | `.ax-code/memory.json`                        |

Wiki prose is a compiled navigation layer, not structural proof. If the wiki disagrees with code, trust the code and run `ax-code wiki update`.

## Quick start

Connect an AX Code provider, then run:

```bash
ax-code wiki plan
ax-code wiki generate
ax-code wiki doctor
```

`ax-code init --wiki` generates `AGENTS.md`, inserts the AX Wiki pointer block, and compiles the wiki in one workflow. Use `--wiki-only-agents` to add pointers without model calls.

## Commands

| Command                         | Purpose                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `ax-code wiki plan`             | Preview the deterministic page plan; no model call                           |
| `ax-code wiki generate`         | Compile every planned page                                                   |
| `ax-code wiki update`           | Regenerate only pages affected by source or plan changes                     |
| `ax-code wiki status`           | Show directory, quickstart, manifest, and freshness status                   |
| `ax-code wiki doctor`           | Run status, validation, and knowledge-routing checks                         |
| `ax-code wiki lint`             | Validate metadata, citations, links, protected markers, and source freshness |
| `ax-code wiki ensure-agents`    | Add or update the `AX-WIKI` block in `AGENTS.md` and an existing `CLAUDE.md` |
| `ax-code wiki cards`            | Write the compact `.ax-code/wiki-cards.md` index                             |
| `ax-code wiki related <symbol>` | Find pages by exact frontmatter symbol or body mention                       |

Generation options include `--model provider/model`, `--dir <relative>`, `--quiet`, `--skip-agents`, and `--force`. `--force` is intentionally required to replace generated content manually edited outside protected sections.

## Repository directory

From v7.22.2, the default output directory is `.ax-wiki/`. The hidden prefix
identifies repository knowledge maintained by AX Code. It does not make files
Git-ignored: choose whether to commit this knowledge or add `/.ax-wiki/` to your
repository's `.gitignore`.

Use `wiki.dir` in `ax-code.json` or `--dir docs/knowledge` to choose another
relative directory; the CLI flag takes precedence. All generation, status,
agent pointers, background maintenance and visualization use that selection.
The compiler does not automatically detect, move or merge an older `ax-wiki/`
directory. Package and generator names, `ax-wiki.config.json` and
`ax-wiki.instructions.md` are unchanged.

## Generated contract

AX Wiki writes Markdown pages and `.ax-wiki/.manifest.json`. Each page has frontmatter containing:

- `generated_by: ax-wiki`
- a concise `summary`
- exact `symbols` returned from evidence-backed generation
- the repository-relative `sources` used to compile the page

The manifest stores the deterministic plan hash, repository source hashes, page hashes, generation model, git revision, and generation time. Pages are written atomically; the manifest is written last and only after the complete in-memory candidate passes validation.

Source discovery prefers Git's tracked and unignored file list, excludes generated/build/vendor directories and the wiki itself, skips binary or oversized files, and refuses paths or symlinks outside the repository.

## Subsystem navigation

The default plan keeps quickstart, architecture, and development pages. A module
that exceeds one page's source-count or evidence-byte budget can also receive
focused pages such as `modules/core/src/session.md`. These pages cover direct
subdirectories under the module's `src`, `lib`, or `app` directory, with at least
three code files per subsystem and two eligible subsystems in the module.

Subsystem pages include their implementation subtree and matching files under
the module's `test` or `tests` directory. Their generation instructions request
entry points, runtime flow, boundaries, concrete change locations, and relevant
tests. Module pages place up to two test files immediately after the highest-ranked
source so tests can participate in bounded evidence selection.

The total default budget stays at 12 pages, including the three overview pages.
Module overviews and subsystem pages compete for remaining slots by source count;
a subsystem is included only after its parent overview. Larger subsystems can
therefore displace smaller package pages. Preview the result with `ax-code wiki plan`.
Increase `maxPages` (up to 40 for automatic plans), or configure explicit `pages`
when a particular subsystem needs guaranteed coverage. Explicit plans remain
authoritative and do not receive automatic subsystem pages.

This improves navigation and evidence focus; it does not verify generated prose or
guarantee that an agent reads the wiki. Follow citations back to current source
before relying on implementation details.

## How agents use the wiki

Agents reach the wiki in three ways, from cheapest to most specific:

1. **Prompt index.** When a healthy wiki exists, the session prompt carries a short `<repo_wiki>` block: the wiki location, a freshness label, and one line per page (path and a trimmed summary, about 750 tokens for the default 12 pages). The summaries only locate where to read; they are not proof.
2. **`repo_wiki` tool.** A read-only tool with four operations: `index` (page cards with per-page freshness), `read` (one page plus its cited sources, which cited sources changed, and any frontmatter symbols not found in those sources), `related` (pages for a symbol, body mention, or source path), and `insights` (current-source dependency evidence and verification checks for explicit target files). It is available in the full, coding and AX Engine core tool profiles and uses the `read` permission.
3. **Generic file tools.** `read`, `glob`, and `grep` on `.ax-wiki/` still work.

Prompt freshness is judged per page: a page is fresh while every source it cites still matches the manifest hash. An added or edited file that no page cites leaves the prompt label `fresh` and adds a note that the wiki does not cover it yet. A changed cited source marks the label `stale` and the prompt asks the agent to treat the wiki as navigation only. `ax-code wiki status` and `wiki lint` keep the stricter repo-wide verdict, where any added, removed, or edited eligible file is stale.

The wiki never replaces source: every `read` result lists the files to verify against, and if a page and the code disagree the code wins.

### Coding insights

Before changing dependencies or shared interfaces, the agent can call:

```json
{ "operation": "insights", "targets": ["src/service.ts", "src/client.ts"] }
```

The query accepts up to five repository-relative files and reads current bytes in
the active worktree, with separate read permission checks for source and resolver
configuration. It returns bounded import/dependent candidates, concrete file-level
cycle witnesses when available, related page locators, content hashes, and separate
inspection/verification checks. The pure analysis contract lives in AX Wiki; the
runtime does not depend on the viewer.

The agent uses these observations to inspect affected interfaces, find existing
relevant tests through code intelligence/LSP, and propose improvements relevant to
the user's task. Checks do not assert bugs or authorize unrelated refactors. Verify
the actual source before acting and rerun the query after edits. A lower dependency
count is not evidence that a change is correct. Every query includes a coverage
verification check, even for a fully read, cited file with zero observed importers:
use available LSP/code intelligence or focused source search to inspect references
outside the cited set. Uncited targets also route back to index/related for module
context. Missing or disabled Wiki falls back to current source; a query never
triggers generation.

Analysis covers cited files plus explicit targets, with bounded reads and syntactic
resolution. It always declares partial repository coverage; missing edges do not
prove independence. Full-file and prefix hashes are distinguished, and page
freshness here describes only the target citation, not the entire page. Output is
bounded to 24,000 UTF-8 bytes, with omitted counts and whole-witness omission rather
than truncated JSON. No report is injected wholesale into the system prompt.

Git co-change, runtime hot paths and defect probabilities are explicitly unavailable.
This query does not generate Wiki pages, persist model-written advice, install an
analytics runtime, or execute suggested changes. The Modules viewer does not yet
display this coding-insights payload.

### Debugging and performance workflow

The existing `debug-only` and `debug-n-fix` skills use targeted insights for failures
crossing module boundaries, then verify source/callers and the original reproduction.
Read-only diagnosis stays read-only. Simple edits do not require a Wiki lookup.

The performance agent distinguishes measured bottlenecks, static candidates and
insufficient evidence. A measured result needs a workload, source revision/dirty
state, environment and baseline; a claimed improvement also needs a comparable
candidate measurement. With no profile, it asks for the smallest useful measurement
and labels impact unmeasured. Missing measurement means unknown, not 0% improvement.
Import counts never establish runtime hotpaths.

Source-only explanations and impact assessments can finish from verified source
and references without executing project tests. After changes, the normal project
verification requirements still apply. Denied execution must not be retried through
another execution tool.

### Live consumption checks

Maintainers can run the opt-in source-CLI evaluation against configured providers:

```bash
pnpm --dir packages/ax-code exec tsx script/wiki-consumption-eval.ts \
  --model provider/model --out /tmp/wiki-consumption-run --repeats 2
```

The output directory must not exist. Repeat `--model` to compare models; at most
two model workers run concurrently. Each request has a finite timeout and uses a
disposable synthetic repository with execution and edits disabled. The five cases
cover architecture, stale documentation, an importer outside the cited set, absent
profiling evidence, and a supplied synthetic CPU summary. `--scenario` selects a
case. Requests use the caller's provider credentials and consume provider quota.

Receipts retain tool traces, concrete answer checks, requested model metadata,
source hashes and fixture immutability checks. Direct Wiki-page reads count as
consumption; the impact case additionally requires `insights` and an independent
caller search. Inspect the recorded answers as well as pass/fail checks. These
samples do not establish general model reliability, production performance, or
which model weights the upstream provider actually served. No benchmark or R
runtime is required by the Wiki consumer; existing profiling artifacts can be read
through ordinary file tools.

## Incremental updates and manual content

### Optional local evidence ranking

On macOS arm64, idle Wiki maintenance can use an already-installed AX Engine
7.9.0 or later to rank optional source evidence before page generation. This is
off by default because its quality benefit has not been measured; set
`wiki.localEmbeddings` to `true` to opt in. Normal CLI generation, startup and
status reads do not provision an embedding model.

When enabled and eligible work exists, AX Code downloads the pinned
`AutomatosX/AX-Qwen3-Embedding-0.6B-MLX-AXQ-MXFP8` revision through AX Engine if
the verified artifact is absent from the standard Hugging Face cache. The pack
is approximately 0.63 GB. It is a development artifact, not a certified model.
AX Code does not install AX Engine automatically or substitute MXFP4/GGUF.

Ranking requires AC power, at least 8 GiB total memory and 2 GiB reported free
memory. Only one idle embedding worker runs across AX Code projects. A separate
authenticated loopback worker leaves the user's chat service untouched and
stops before Wiki prose generation. Foreground activity cancels the idle job.
Other platforms and hosts without a compatible installed Engine always use
ordinary deterministic source selection, even when an old ranking receipt exists.
On eligible hosts, unavailable resources, verification failure or an embedding
timeout retains a matching cached order, or ordinary deterministic source selection
when no matching receipt exists.

The worker uses last-token pooling and normalized 1,024-dimensional vectors to
rank already-selected files against each page's topic. The first source and
module pages' first three sources (including the early test sample) stay fixed.
Source membership, permissions and evidence byte limits remain unchanged. A
build shares a budget of at most 128 distinct optional files across pages,
reads at most 1,024 bytes per file for ranking, and reuses vectors within that build.
Pages whose evidence already fits, or whose protected prefix fills the budget,
skip ranking. The optional stage
has a two-minute budget, including download and loading. Changed source order
and ranking profile participate in page fingerprints.

Completed rankings are stored atomically under `.ax-wiki/.embedding-cache` as
bounded receipts containing source paths and digests, without source text or
vectors. Receipts bind the complete source inventory, page, model profile and
evidence budget. Unchanged pages reuse their order without starting Engine,
which preserves incremental fingerprints when the installed Engine worker is temporarily unavailable.
Changing these inputs invalidates the receipt. Cache access respects repository
permissions; unreadable or malformed receipts are treated as misses.

This can change which optional evidence survives the page byte budget. It does
not add semantic search, replace the generation model, or establish a measured
speed or answer-quality improvement.

`wiki update` compares current source hashes with the manifest and maps changes through each page's selectors. A plan change regenerates all planned pages; otherwise unrelated pages remain untouched.

Generated prose is compiler-owned. Put durable maintainer text inside a protected block:

```markdown
<!-- AX-WIKI:PROTECTED:START deployment-warning -->

Production migrations require an operator-approved maintenance window.

<!-- AX-WIKI:PROTECTED:END -->
```

Protected bodies survive regeneration. AX Wiki refuses to overwrite other manual edits unless `--force` is supplied. Obsolete generated pages are removed only when their managed content is unchanged and they contain no protected section.

## Configuration

Configure the integration in project `ax-code.json`:

```json
{
  "wiki": {
    "enabled": true,
    "auto": true,
    "dir": ".ax-wiki",
    "model": "openai/gpt-5-mini",
    "autoInjectAgents": true,
    "touchClaudeMd": true,
    "maxPages": 12,
    "generationConcurrency": 2,
    "maxSourcesPerPage": 80,
    "exclude": ["fixtures/**"]
  }
}
```

`include`, `exclude`, `maxSourceBytes`, and `maxPageSourceBytes` control evidence discovery and budgets. `instructions` adds project-specific compiler guidance. For a fully curated plan, configure `pages` entries with `path`, `title`, `purpose`, and `selectors`; an explicit plan must include `quickstart.md`.

`generationConcurrency` accepts `1` or `2`. Native cloud generation defaults to two simultaneous page calls; local engines and CLI providers default to one. Set it to `1` when a provider queues or throttles overlapping requests. Scheduling does not invalidate existing page content. The reusable package stays serial unless this setting is supplied.

Each model page gets at most two classified attempts sharing one page deadline: 180 seconds, or 300 seconds for MiniMax M3.1 Flash, which reasons for about 90 to 130 seconds before its first page text even at low effort. Relative Wiki links are checked against the page plan before the page is accepted; a broken-link response may use the remaining attempt to repair that page. Final validation and manual-content guards still run before publication.

Wiki page generation requests disabled reasoning where supported, otherwise the lowest supported effort (`minimal` or `low`). It does not inherit the foreground session's reasoning variant. Provider-specific controls use their SDK namespaces; native Google uses the model's supported thinking budget or level, native Anthropic uses disabled thinking or low effort, and CLI providers receive their lowest effort argument. Explicit model variants named `none`, `off`, `minimal`, or `low` are eligible only when their actual options request disabled or low reasoning; hiding reasoning text alone does not qualify.

MiniMax M3.1 Flash uses low effort because its hosted API always reasons and defaults to maximum effort. Local template switches are not treated as effective controls for hosted MiniMax APIs. See the [MiniMax API parameter contract](https://platform.minimax.io/docs/api-reference/text-openai-api).

A reasoning model without a recognized off/low control is refused before generation dispatch. Configure a supported low-effort model variant or select another `wiki.model`; Wiki does not silently use an uncontrolled provider default. Non-reasoning models need no control. `.build-report.json` records `reasoningMode` as `off`, `low`, `not-required`, or `uncontrolled`; this describes the requested policy, not a measurement of provider compute. Existing output budgets and page deadlines are unchanged by this policy. This policy applies only to native Wiki page generation, not interactive chat or external consumers of the reusable Wiki package.

Wiki requests identify themselves with `ax-code/<version> ax-wiki` in the HTTP User-Agent. Operators can use this to distinguish background page generation from foreground chat when investigating timeouts or cancellations; it contains no repository path or page content.

Interrupted builds retain validated results in `.ax-wiki/.page-cache/` (or the configured Wiki directory). A later build reuses matching results only after checking current source evidence, plan, generator, model and previous content. Initial generation remains unpublished until the complete candidate passes validation. Successful publication removes consumed staging entries; subsequent explicit `wiki generate` still regenerates all pages. Cache entries are bounded and permission-gated; corrupt or inaccessible entries are ignored.

`.build-report.json` distinguishes model-generated and cached pages from `written` pages, which were actually published. Its optional `pages` array records each page's attempts, duration, prompt/source byte sizes and exact token usage when supplied by the provider. Failed or cancelled builds report no published pages.

You can also place compiler guidance in `ax-wiki.instructions.md` and core engine configuration in `ax-wiki.config.json`. Explicit AX Code runtime settings override the core config where both are supplied.

## Default interactive maintenance

Opening a project in the AX Code TUI maintains an existing published Wiki by default but
does not create the first Wiki automatically. After 30 seconds of project idle, an
existing `.ax-wiki/` (or configured directory) with a `.manifest.json` is updated
incrementally when stale. A missing Wiki is generated only after an explicit
`/wiki-viz` request, `ax-code wiki generate` or `ax-code wiki update`, or when
`wiki.auto` is explicitly `true`. Busy/retrying
sessions, queued work and a nonempty draft take priority and cancel background
generation. The current agent's read/write permissions apply; read-only agents do not
generate. No agent instruction files are rewritten by this background workflow.

`wiki.auto` has three effective states without writing configuration: unset (default)
maintains an existing Wiki only; `true` also allows automatic creation of a missing
Wiki; `false` disables background maintenance while retaining explicit refreshes.
`wiki.enabled` remains true by default to keep existing Wiki prompt and `repo_wiki`
consumption. Maintenance uses the configured Wiki model or the AX Code default model,
with a 10-minute job deadline and up to three automatic attempts with backoff. An
explicit graph request or a source/configuration change allows another attempt.
Headless runs and CI do not enable the interactive scheduler. Non-Git directories
require an explicit request. In Git projects, Wiki generation and consumption use the
nearest worktree root, so opening AX Code in a package does not create a separate
package Wiki.

Build deadlines are recorded in `.build-report.json` and enter the saved failure
cooldown (5 minutes, 15 minutes, 1 hour, then 6 hours), including across restarts.
Foreground interruptions do not count as failures. An explicit refresh bypasses
the cooldown; `ax-code wiki status` and `ax-code wiki doctor` show the last build
to help distinguish a timeout from a model or validation failure.

The session sidebar and `/wiki-viz` open a local progress page immediately and request
maintenance. Once a snapshot is ready, that page shows recorded Wiki page/source
relationships. See [Wiki visualization](../guides/wiki-visualization.md).

## Agent routing

When a healthy wiki exists and `wiki.enabled` is not `false`, session prompts receive a compact `<repo_wiki>` protocol. It tells agents to start at quickstart, load only relevant pages, verify important claims through cited files, and use graph/LSP tools for structural questions.

`healthy` describes the presence of the wiki directory, index, and manifest. The separate `freshness` field is
`fresh`, `stale`, or `unknown`. Status and session routing compare current source hashes using the effective
include/exclude and size settings, so uncommitted edits, additions, and deletions are detected. Checks do not reuse
a cached fresh verdict; they scan eligible sources with bounded read concurrency. Missing or disabled wikis avoid
the source scan. Freshness is a point-in-time source check, not validation of every generated claim or page; use lint
for artifact validation.

Stale or unverified wikis remain available for navigation, with an explicit instruction to verify current original
source before relying on implementation claims. Verification errors produce `unknown`. `wiki status` exits 0 when no
wiki directory exists (the missing wiki is the report). When a wiki is present, it exits unsuccessfully if the wiki is
unhealthy or freshness is not `fresh`.

Wiki evidence is bounded: each selected source contributes at most its first 32,000 bytes within the page budget,
with truncation marked for the generator. GraphContext can add selected snippets, but each snippet is limited to
80 lines. These navigation aids do not guarantee preservation of every changed function or required guard; provide
the necessary original code separately for a scoped review.

The managed `<!-- AX-WIKI:START -->` block in `AGENTS.md` carries the same routing policy without copying wiki content into repository instructions.

## CI

Run `ax-code wiki update` followed by `ax-code wiki lint` in a provider-authenticated job, then open a documentation PR. See [`examples/ax-wiki-update.yml`](../examples/ax-wiki-update.yml). Treat generated wiki changes like other documentation: review source citations and avoid auto-merging model output.

## Troubleshooting

| Symptom                                    | Action                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| No model or authentication error           | Connect/configure an AX Code provider or pass `--model provider/model`       |
| `manually modified generated pages`        | Move durable text into protected markers, or review and rerun with `--force` |
| Wiki is stale                              | Run `ax-code wiki update`, then `ax-code wiki lint`                          |
| Missing/broken page or citation            | Run `ax-code wiki generate`; inspect custom page selectors if configured     |
| Architecture answer needs exact references | Use `code_intelligence` or LSP; the wiki is conceptual navigation            |

## Related

- [View Wiki evidence in a browser](../guides/wiki-visualization.md)
- [Semantic Layer](../architecture/semantic-layer.md)
