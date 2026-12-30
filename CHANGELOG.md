# AX Code Changelog

All notable changes to the AX Code runtime, CLI, TUI, server, and SDK are documented in this file. Entries before the
2026-09-02 source-ownership cutover may also describe the former in-repository Desktop application; current Desktop
changes belong to AX Coder.

## [Unreleased]

### Added

- Add Qwen 4 Max GA (`qwen4-max`) on the Alibaba Token Plan routes with its own `qwen4` reasoning profile: low/high/xhigh effort variants (deep aliases xhigh), `max` normalizing to xhigh, `none` disabling thinking, and effort mutually exclusive with `thinking_budget`. The 3.8 `high`→xhigh alias is unchanged.
- Add MiniMax-M4 reasoning effort levels (low, medium, high, max; deep aliases max) on MiniMax's Anthropic-compatible route. Thinking stays always-on as the API requires: disabled-thinking and `effort: none` options are stripped instead of sending a rejected request, and auxiliary requests use low effort.

### Changed

- Refresh the bundled model catalog from the upstream snapshot, adding MiniMax-M4 on the first-party MiniMax providers and token plans, and GLM-5.4 on the Z.AI / Zhipu providers and coding plans (including the `glm-5.4[1m]` long-context variant).
- Keep `glm-5` visible on the Alibaba coding plans after its upstream deprecation flag; Alibaba still lists it as a featured plan model.

## [7.33.2] - 2026-12-26

### Changed

- Idle maintenance updates existing Wikis by default. Set `wiki.auto` to `true` to create a missing Wiki automatically or `false` to use manual refresh only.

### Fixed

- Retry a manual Wiki refresh promptly when an earlier idle check fails.
- Ignore late Wiki policy errors after the project closes.

## [7.33.1] - 2026-12-26

### Fixed

- Recalculate context estimates after edits to message parts and tool results.
- Honor long process and RPC timeouts without terminating work immediately.
- Preserve output while slow readers drain child processes and flag truncated file searches.
- Check nested shell commands more consistently and refresh incomplete platform probes.
- Restore normal polling after local turns and keep changed-file summaries on the latest assistant message.

## [7.33.0] - 2026-12-23

### Fixed

- Keep repeated Enter presses and context menu dismissal from accepting a follow-up terminal confirmation.
- Preserve background shell output during shutdown and keep process ownership until termination completes.
- Keep buffered IPC events during connection setup and cancellation, and route streamed text by part ID.
- Handle failed language server writes once.

### Changed

- Return the terminal interface to SolidJS 1.9 and retain the dialog input safeguards.
- Update Hono, Vite, semver, es-toolkit, parse5 and the SQL driver.
- Start opening and ending scene rasters at the frame size, up to 1920x1080, and still lower resolution when frames run slow.

## [7.31.12] - 2026-12-07

### Fixed

- Ignore stale terminal confirmation input and preserve follow-up dialogs opened by confirmation actions.

### Changed

- Pin native and Wasm builds to Rust 1.100.1 and harden the experimental Rust text-width kernel.

## [7.31.11] - 2026-12-07

### Changed

- Upgrade the terminal UI to SolidJS 2.0.5 and update the bundled model catalog and download guide.

### Fixed

- Preserve session search, prompt history and attachments, and dialog focus under batched terminal updates.
- Cancel queued confirmations when a prompt closes or is replaced, and place the caret at the end of prefilled text.
- Persist preference writes after rendering and keep toggles made before startup loading completes.
- Keep terminal renderable IDs, optional refs, and styles consistent as JSX props change.
- Isolate streaming repetition checks per output part and preserve valid output when delta delivery fails.

### Security

- Upgrade process, WebSocket, glob, matching, and XML parser dependencies to patched versions.

## [7.31.10] - 2026-11-28

### Fixed

- Keep supported Codex CLI fallbacks available when the upstream catalog includes retired, unsupported, or disabled experimental models.
- Preserve the current model when dismissing an AX Engine download and handle refreshed model lists in the picker.
- Decode HTML entities correctly in webfetch, including decimal references and invalid Unicode scalars.

## [7.31.9] - 2026-11-28

### Changed

- Refresh the bundled model catalog and reorganize the installation, provider, and SDK documentation.

### Fixed

- Keep the general-purpose Codex CLI flagship selectable when upstream adds specialized API models, and retain the Spark fallback when its catalog entry is missing.
- Keep validated MiniMax and Kimi plan models visible after upstream deprecation while applying the exception only to the model the provider actually serves.

## [7.31.8] - 2026-11-24

### Fixed

- Keep `ax-code debug routing` usable with a malformed configured primary model and show the configuration warning even when `--model` overrides it.

## [7.31.7] - 2026-11-23

### Changed

- Refresh the bundled model catalog from the upstream snapshot.

### Fixed

- Distinguish unavailable provider endpoints, broken catalogs, and excluded or unloadable models in model pin diagnostics.
- Escape markup characters and Unicode line separators in generated tree-sitter import paths.

## [7.31.6] - 2026-11-21

### Changed

- `ax-code doctor` now identifies configured model pins that cannot be resolved.
- Update the SDK source to 2.6.92 with the revised `small_model` configuration description.

### Fixed

- Use the session model for compaction when the dedicated compaction model is unavailable. A stale `small_model` setting can no longer block the next turn.
- Let title and recap generation use the session model when an auxiliary model is unavailable, and skip optional complexity routing when its model cannot be resolved.
- Show auxiliary model warnings once per project so each affected workspace receives the diagnostic.

## [7.31.5] - 2026-11-21

### Changed

- Refresh the bundled model catalog and model download documentation.

### Fixed

- Scope AX TUI scroll listeners to active gestures and stop auto-scroll when a drag selection is cleared.
- Keep Node listener warnings from overwriting the active terminal display.
- Fail the language server handshake immediately when the server exits.
- Keep the diff worker available after rejected requests and reduce memory use for large diffs.

## [7.31.4] - 2026-11-20

### Fixed

- Bundle the updated AX TUI renderer with input, widget, terminal, and parser lifecycle fixes.
- Honor dialog-specific Enter bindings when the terminal supplies keypad aliases.
- Keep transcript rows stable while a finished reply is waiting for syntax highlighting.
- Exclude native and Solid development sources from the CLI archives while retaining their compiled runtime modules.
- Bundle Node.js 26.9.0 to preserve partial output when an AX Trust stream ends in a timeout.

## [7.31.3] - 2026-11-20

### Changed

- Refresh the bundled model catalog and prepare SDK source version 2.6.91.

### Fixed

- Bound stdio backend shutdown when the final RPC frame has no newline and its handler is still pending.

## [7.31.2] - 2026-11-19

### Changed

- Refresh the bundled model catalog and publish the paired SDK 2.6.90.

### Fixed

- Drain piped CLI output before shutdown so large JSONL responses arrive intact.
- Release TUI backend resources after startup errors and allow the worker to shut down cleanly.
- Keep stdio RPC writes ordered under backpressure, enforce the byte limit from the first frame, and cancel active calls when the pipe breaks.
- Fetch the final assistant message directly when a headless run needs it.

## [7.31.1] - 2026-11-18

### Changed

- Publish the paired SDK 2.6.89.

### Fixed

- Keep scheduled runs tied to the correct workspace, occurrence, and queue attempt across retries and restarts.
- Keep workflow completion authoritative when queue updates arrive out of order. Reject damaged phase order and kind before execution.
- Skip unreadable automation records where possible and allow operators to stop or delete damaged schedules and workflows.
- Preserve worktree ownership and reuse prepared sessions and worktrees when workflow setup is retried.
- Handle AX Trust timeouts after streaming starts and verify remote parser queries before writing them.

## [7.31.0] - 2026-11-18

### Changed

- Publish the paired SDK 2.6.88.

### Fixed

- Register workflow phases and reserve child budgets atomically across linked worktrees. Resume dispatch after an interrupted start.
- Enforce workflow concurrency and pacing when claiming queue items. Hold the slot while a timed-out child stops.
- Tie queue updates, retries, and cancellation to the execution attempt they observed.
- Settle active workflow and queue dispatches before deleting a schedule. Preserve a schedule when a replacement occurrence is active.
- Validate inline workflow dispatch before it starts and preserve cancellation against late results.
- Keep nested subagent work and background handoffs visible when unrelated task history fills the queue.

## [7.30.33] - 2026-11-18

### Changed

- Prepare AX Code 7.30.33 and SDK 2.6.87.

### Fixed

- Preserve the previous private GPU credential when reconnecting fails, without overwriting a concurrent replacement.
- Preserve provider reconnects across concurrent disconnects and restore editor-owned config after failed deletions.
- Re-encrypt plaintext provider credentials beside a valid encryption canary and remove stale inline private GPU keys.
- Keep dismissed message-fork requests from replacing newer routes or dialogs, and preserve prompt attachments while caches are pruned.
- Retain gateway request IDs and nested socket diagnostics when streams fail, preserving partial output without automatic replay.
- Keep project initialization, maintenance, shutdown and configuration refresh from waiting on their own lifecycle work.
- Reject incomplete authoritative verification evidence and retain original evidence sets across reruns.
- Keep virtualized model picker rows stable during mouse hover and selection.
- Preserve separate model input limits when calibrating context budgets.
- Verify rendered request prefixes before reusing measured token counts, avoiding duplicate tool-output estimates and stale measurements.
- Backport Picomatch repeated-extglob protections for runtime glob and watcher dependencies, with bounded-process regression checks.
- Resume unanswered background handoffs after a restart, preserve the active turn's fallback route, and wake parent and child sessions in their own workspaces.
- Keep pending follow-up message identities through queue edits, retries, and history trimming. Find background tasks even when unrelated queue rows fill the page.
- Keep explicit local model pins and managed model choices on their intended providers, and preserve the original provider error when recovery fails.
- Preserve UTF-8 shell output when a timed-out command moves to the background, and share refreshed LSP diagnostics across waiting requests.

## [7.30.32] - 2026-11-17

### Changed

- Prepare AX Code 7.30.32 and SDK 2.6.86.

### Fixed

- Keep native CLI run consumption separate from current context estimates so follow-up turns avoid false overflow.
- Report unavailable compaction model settings with a recovery action while preserving session history.

## [7.30.31] - 2026-11-16

### Changed

- Publish the paired SDK 2.6.85 maintenance release.

### Fixed

- Keep tool-output pruning working after a turn ends so long sessions actually shed context instead of growing until
  large requests time out upstream.
- Preserve current tool data during delayed pruning and never restore removed transcript parts.

## [7.30.30] - 2026-11-16

### Changed

- Publish the paired SDK 2.6.84 maintenance release.

### Fixed

- Keep project configuration and upward searches inside their worktree boundary, including differently cased Windows paths.
- Enforce cumulative UTF-8 byte limits on monitor notifications and report dropped lines accurately.
- Mask indexed secret keys such as `apiKey2` and `sessionKey2` in WebMCP approval previews.

## [7.30.29] - 2026-11-15

### Changed

- Publish the paired SDK 2.6.83 maintenance release.

### Fixed

- Preserve text and JSON diagnostics from running processes when pruning older logs.
- Retain ownership markers and diagnostics when a temporary filesystem error prevents reading the owner.

## [7.30.28] - 2026-11-14

### Added

- Restore Google Antigravity CLI support through the installed `agy` command, native model discovery, and existing login.
- Accept `ax-code update` as an alias for `upgrade`, including target versions, options, and `check`.

### Changed

- Refresh the upstream model catalog and publish the paired SDK 2.6.82 with Antigravity provider connection support.

### Fixed

- Keep the root Antigravity conversation and streamed fallback responses intact, and bound discovered model catalogs.
- Prevent plain upgrades from downgrading a newer installed version when release metadata is stale.
- Reject invalid discovered versions before running an installer while preserving explicitly requested target versions.

## [7.30.27] - 2026-11-14

### Changed

- Group CLI command implementations by concern and enforce boundaries across every workspace package.
- Centralize pnpm dependency policy without changing resolved dependency versions.
- Publish the paired SDK 2.6.81 maintenance release and include runtime artifact verification improvements.

### Fixed

- Bound URL credential fingerprint retention and surface credential hashing failures without downgrading the identity hash.
- Validate grammar download URLs before cache access and logging, including previously cached HTTP or credential-bearing URLs.
- Reject unexpected browser-worker message origins and verify native artifact reads through a single file descriptor.
- Reject substituted native-artifact symlinks on Windows and detect file replacement between inspection and opening.
- Preserve workspace dependency patches in standalone runtime archives, including Windows PTY build compatibility.

## [7.30.26] - 2026-11-12

### Changed

- Publish the paired SDK 2.6.80 maintenance release and refresh the upstream model catalog.

### Fixed

- Explicit Wiki refreshes resume after foreground work, including projects outside Git or with automatic maintenance disabled.
- Paused explicit Wiki refreshes report denied write access accurately and continue to respect disabled or read-only policy.
- Wiki generation falls back to plain-text JSON when a provider rejects structured output and reports incomplete maintenance accurately.

## [7.30.25] - 2026-11-11

### Changed

- Publish the paired SDK 2.6.79 maintenance release.

### Fixed

- Local and server slash commands accept tab-separated arguments while preserving multiline content and indentation.
- Council and arena reject CLI-provider models with an actionable API-model warning before submission or execution.

## [7.30.24] - 2026-11-11

### Changed

- Publish the paired SDK 2.6.78 maintenance release.

### Fixed

- Open TUI sessions follow turns written by another CLI or AX Code Desktop without requiring the session to be reopened.
- External-session polls recheck local turn ownership after a lookup, refresh completed text and reasoning parts,
  and stop queued work after navigation. Poll timers use the shared TUI lifecycle scheduler.

## [7.30.23] - 2026-11-11

### Changed

- Refresh the upstream model catalog and publish the paired SDK 2.6.77 maintenance release.

### Removed

- Retire the MiniMax Code CLI provider (`minimax-cli`). Use the `minimax-coding-plan` or `minimax-cn-coding-plan` API
  provider with a Token Plan key instead: the CLI bridge added no access path, could not be sandboxed headlessly, and
  could silently substitute its default model. The SDK's `CLI_PROVIDER_IDS` and `CliProviderID` no longer include
  `minimax-cli`.

### Fixed

- Kimi Code and DeepSeek Harness republish their cached control files atomically with owner-only permissions before
  each launch, replacing matching symlinks and repairing permissive file modes without changing external targets.
- Claude Code model aliases in `settings.json` or `ANTHROPIC_MODEL` (`opus`, `sonnet`, `haiku`, `fable`) select the
  matching listed model as the CLI default instead of adding a duplicate alias entry to the model list.
- CLI providers in `read-only` isolation restrict Muse Code (writes and shell disabled) and Kimi Code (a
  Read/Glob/Grep-only agent) instead of refusing to start them. Only Kimi Code in `workspace-write` still fails before
  starting, because it has no sandbox and writes outside the workspace.

## [7.30.22] - 2026-11-11

### Added

- Restore the Claude Code CLI and Muse CLI providers.

### Changed

- CLI providers honor AX Code's isolation mode: read-only and workspace-write sessions pass the matching restriction to
  Claude Code, Codex, Grok Build, and DeepSeek Harness, and fail before starting Kimi Code, MiniMax Code, or (read-only)
  Muse Code, which cannot enforce them. full-access is unchanged.
- Publish the paired SDK 2.6.76 maintenance release.
- Update fast-xml-parser to 5.12.0 to address GHSA-474x-hrwr-fgx4.
- Claude Code CLI responses stream incrementally (`--include-partial-messages`), and Grok Build CLI uses its
  structured `streaming-json` output.
- CLI providers report the token usage their CLI returns (Claude Code, Codex, Grok Build, MiniMax Code) instead of an
  estimate.
- Claude Code and Codex sign-in checks use their free status commands (`claude auth status`, `codex login status`);
  model discovery never sends a paid request, and the TUI no longer shows a CLI provider as connected before sign-in
  is verified.
- Kimi Code lists the models configured in its `config.toml`, honors only the explicit Kimi home when one is set, and
  forwards `KIMI_MODEL_API_KEY`.
- "Use CLI default" keeps the CLI's own default model instead of an AX Code recommendation.

### Fixed

- Qwen 4 Max Preview is recognised (1M context, reasoning, image input, effort levels) on AX Trust/custom gateways
  and Alibaba plan routes.
- The grep tool clamps out-of-range `context` and `limit` values instead of rejecting them, so models that ask for more
  context no longer loop on validation errors.
- `run --add-dir` grants access to added directories again: prompt-time tool toggles no longer replace the session's
  path-scoped permission rules, so the `external_directory` allow survives the first turn. A new tool-toggle map still
  replaces the previous one, and the read-only sandbox still denies writes and bash.
- Optional CLI flags retry after early stdin closure and recognize argparse and Go flag errors.
- A Muse completion event emitted during cancellation preserves the caller's abort instead of reporting a successful turn.
- Custom gateway models with sparse capability cards retain tool-call support unless explicitly disabled.
- Muse CLI turns end as soon as the answer is complete: AX Code disables Muse's background reminder agents
  (`--disable-reminders`), which held each turn open for several seconds after the reply. Older Muse CLIs that do not
  support the flag fall back to running without it.
- Grok Build replies containing a line of JSON are no longer dropped while streaming.
- MiniMax Code fails clearly when it substitutes a different model for the requested one, and unknown MiniMax model ids
  are no longer offered.
- Kimi Code streams separate assistant messages with a blank line between them.
- Long-running CLI generations are no longer cut off by a fixed five-minute limit; an idle timeout applies instead.
- Muse Code streams finish when Muse reports completion instead of waiting for the process to exit.

## [7.30.21] - 2026-11-10

### Changed

- Publish the paired SDK 2.6.75 maintenance release without changing the server API contract.

### Fixed

- Empty base64 file attachments are preserved instead of silently omitted. Malformed base64 padding is rejected
  consistently instead of being silently accepted by the Node decoder.
- Codex CLI discovery prefers a successfully versioned executable when an earlier PATH launcher fails its version
  probe or prints an unrecognized version. If every probe is unavailable, PATH order remains the fallback.
- TUI, headless, and ACP model selection no longer accept unadvertised inherited names such as `constructor` or
  `toString`. Model relocation, stored TUI choices, ACP defaults, and variant selection use listed catalog entries,
  so invalid names cannot bypass early validation or redirect a turn to a provider that does not serve the model.
  Runtime registry lookups return the normal missing-provider/model result instead of throwing an unrelated `TypeError`.
- ACP session replay preserves non-UTF-8 binary data URL attachments and normalizes declared or fallback media
  types, so uppercase image types replay as images. Filename parameters containing `/` no longer replace the media
  type with a parameter value.
- CLI attachments preserve arbitrary bytes in percent-encoded data URLs instead of silently dropping non-UTF-8
  images and files. CLI and text attachments share decoding for escaped base64 payloads and case-insensitive
  `;base64` markers, without mistaking MIME parameters such as `;base64=disabled` for an encoding flag.
- MiniMax CLI model discovery parses the top-level YAML `defaultModel` instead of matching text in nested mappings
  or block strings. Empty, non-string, duplicate, and malformed settings fall back to the CLI default; quoted keys,
  escaped strings, and block scalars resolve correctly.
- CLI model resolution, native model-cache reads, reasoning effort selection, and credential forwarding reject
  inherited provider names such as `constructor` and `toString` without invoking object prototype methods or throwing.
- Codex and Kimi CLI model settings use TOML parsing, so examples inside multiline strings and nested table keys
  cannot override the top-level model. Quoted keys and escaped strings work; malformed settings are ignored during
  model discovery. Codex config and model-cache reads now consistently honor `CODEX_HOME`.
- The Codex CLI bridge reads only the top-level `model` in `~/.codex/config.toml`. A `model` under a `[profiles.*]` or
  other table was taken as the Codex default, added to the `codex-cli` model list, and sent with `--model` by the
  login probe. Single-quoted and indented values are also accepted.

## [7.30.20] - 2026-11-10

### Changed

- Publish the paired SDK 2.6.74 maintenance release without changing the server API contract.
- Include the provider, model-catalog, and bounded Wasm diff improvements recorded for 7.30.19.

### Fixed

- A GLM 5.x turn truncated after spending its output budget on reasoning now lowers the effort one level below the
  effort that was sent. An explicit `high` effort previously re-sent the same truncated request once before dropping
  to `low`.
- `ax-code providers login` no longer treats an inherited object key such as `constructor` as a CLI provider, which
  failed with "Sign in with the undefined CLI"; it is handled as any other unknown provider.
- MiniMax M3.1 spelled `minimax-m3-1-flash` or `minimax-m3p1-flash` by a gateway no longer offers a `none` variant
  or sends `thinking: { type: "disabled" }`, which M3.1 rejects.
- MiniMax M3.1 spelled `minimax-m3-1-flash` or `minimax-m3p1-flash`, and `MiniMax-M3.1-Flash-Preview`, now default to
  the vendor 512k context window like other M3-family SKUs instead of the 1M catalog window, and a bare
  `minimax-m3-1-flash` gets the M3 request settings on OpenAI-compatible routes.

- Keep concurrent DeepSeek Harness launches reliable when they repair the privacy overlay, using independent atomic writes instead of a shared per-process temporary file.
- Exclude Codex reasoning, tool, and warning items from assistant replies, and stream assistant text content blocks consistently with completed answers.

## [7.30.19] - 2026-11-10

### Changed

- Publish the paired SDK 2.6.72 release, whose provider-connect catalog follows the provider changes below.
- The Worker-hosted diff engine (`@ax-code/diff-wasm`) returns a coarser preview marked `approximate: true` instead of
  rejecting when a large rewrite exhausts the edit-distance work budget. The common prefix and suffix stay exact,
  unique-line anchors keep sparse edits as separate hunks, and the hunks still apply exactly. Previews within budget
  are unchanged, byte, line, output and cancellation limits still reject, and the native CLI preview is unchanged.

### Added

- Restore Kimi Code CLI (`kimi-cli`) and MiniMax Code CLI (`minimax-cli`) as bundled CLI providers, including their
  parsers, model resolution, login and connect surfaces, and catalog defaults.
- Add DeepSeek Harness (`dsh-cli`) as a bundled CLI provider. AX Code runs `dsh --profile headless --json` with the
  `workspace-write` permission preset and disables dsh's default session-log upload and OTel session telemetry on
  every bridged run.
- List Anthropic (`anthropic`) among the suggested API providers in `/connect` and `ax-code providers login`, so
  Claude can be used with an Anthropic API key without `enabled_providers` opt-in.

### Fixed

- GLM 5.x models (GLM 5.3 and every later 5.x release, including Flash and FlashX) no longer reason at the
  server-default `max` effort on every agent turn. On agent-sized prompts that spent the whole 32k output budget on
  hidden reasoning, ending the turn with no answer or exceeding the stream duration limit on slower routes. AX Code
  now sends `low` in Auto mode on every route (Z.AI, Zhipu, OpenRouter, and routers in front of them), lowers
  policy-selected `max` to `high`, and keeps an explicit effort as chosen. OpenRouter GLM 5.x gains
  `low`/`high`/`max` effort variants through `reasoning.effort`. A `protocolProfile: "glm5.3"` override keeps working
  as an alias of the new `glm5` family.
- MiniMax Code CLI (`minimax-cli`) works with mcode 0.7.6, whose renamed stream-json fields left AX Code with no
  assistant text, so login and every bridged run reported an empty answer. Selecting a non-default model no longer
  fails with "--model must use provider/model": AX Code now sends `minimax/<id>`. The model list drops the duplicate
  `minimax/`-prefixed entry and offers only the M3 family, because MiniMax Code silently runs its default model when
  asked for an M2 id.
- `ax-code providers login <cli-provider>` works without an interactive terminal. CLI providers need no credential
  prompt, so login runs the bridge probe directly; a failing probe exits non-zero and says to sign in with that CLI.
- MiniMax M3.1 and later M3.x models (including M3.1-Flash) no longer get a `none` reasoning variant or a
  disabled-thinking request, which the API rejects because thinking is always on from M3.1. M3.1-Flash on
  OpenAI-compatible routes such as AX Trust now gets the M3 family's chat settings (`reasoning_split`), not a generic
  template switch. M3 keeps its switchable thinking.
- MiniMax M3-family models default to the vendor's 512k context window on every route instead of the 1M catalog
  window, matching MiniMax Code. Compaction now happens before sessions reach the higher-usage tier. A hand-written
  `limit.context` in provider config still opts into 1M.
- A hosted request that returns nothing at all is now treated as stuck after a window sized to the prompt (60s plus
  0.5ms per prompt token, at most the 300s idle window) instead of always waiting 300s. A 120k-token request is
  retried after about 2 minutes; normal first-response latency there is under 40s. Local engines, private GPUs, and
  CLI providers keep their full windows, an explicit idle timeout applies to both phases, and
  `AX_CODE_STREAM_FIRST_DATA_TIMEOUT_MS` overrides the new window.
- A turn truncated after spending its budget on reasoning is retried at a lower effort (`max` → `high` → `low`)
  instead of re-sending the same request.
- `ax-code run --model <cli-provider>/<model>` no longer moves the turn onto another connected provider that serves
  the same model ID. The model was validated against the provider list taken before CLI discovery finished, so a
  model pinned to a CLI such as `minimax-cli` was served, and billed, by a gateway with only a warning. A CLI provider
  that is not connected, or that does not list the model, now fails with an error naming the fix. The ACP adapter
  keeps a CLI provider pin as the default model in the same way. Other providers still follow the model ID.
- Permanent Z.AI/Zhipu account errors (exhausted balance or plan quota) are no longer retried, the 1261
  "Prompt too long" rejection triggers compaction, and `glm-5.3-flashx` and gateway tier suffixes get the GLM 5.x
  request settings.

### Removed

- Retire the closed-source Claude Code (`claude-code`), Muse Code (`muse-cli`), and Qoder CLI (`qoder-cli`) CLI
  providers. AX Code now bridges only coding-agent CLIs whose source is public. Use the `anthropic` API provider for
  Claude and the `meta` API provider for Muse Spark; see Supported Providers for the rationale.
- Retire the Kilo Gateway (`kilo`) provider.

## [7.30.18] - 2026-11-09

### Changed

- Publish the paired SDK 2.6.71 maintenance release without changing the server API contract.
- Refresh the upstream model catalog and include the AX TUI styled-text and Yoga layout improvements.

### Added

- Releases attach the Worker-hosted diff engine as a signed library tarball (`ax-code-diff-wasm.tgz`, with
  `.minisig` and `.sha256`) so AX Code Desktop can pin it by release tag and digest. The release workflow builds it,
  verifies an offline install, and checks its digest and signature before publishing.

### Fixed

- Abort routed IPC requests when their client disconnects or the server shuts down, allowing provider discovery and
  installs to stop promptly.
- Linux bubblewrap isolation binds the host temp roots writable instead of masking them with an empty tmpfs, so
  sandboxed commands see existing temp files and keep what they write there, matching the macOS Seatbelt backend.
- Linux bubblewrap denials that surface as `Read-only file system` (for example a `git config` write to a protected
  `.git/config`) now offer the one-time sandbox escalation retry, as Seatbelt `Operation not permitted` denials already
  did.

## [7.30.17] - 2026-11-05

### Changed

- Publish the paired SDK 2.6.70 with bounded SSE parsing, cancellation, and reconnect recovery.
- Centralize provider model identity, capability evidence, request compilation, and discovery contracts.

### Fixed

- Recover disconnected and stalled event streams across the TUI, SDK, workspace synchronization, and IPC while preserving delivered replay cursors.
- Reject stale runtime state and preserve refresh requests during reconnects.
- Keep prompt history ordered and isolated from request, plugin, and composer mutations.
- Deliver CR-terminated IPC events immediately, preserve split CRLF framing, and bound complete and partial upstream SSE frames without limiting aggregate replay chunks.
- Bound cached provider SDK configurations when endpoints or routing headers change repeatedly.

## [7.30.16] - 2026-11-03

### Changed

- Publish the paired SDK 2.6.69 maintenance release without changing the server API contract.

### Fixed

- Keep opening and ending animations visible in Ghostty while each replacement frame uploads, including after resize and scene changes.
- Cancel TUI interval callbacks that were queued just before an overlay or component was disposed.
- Clear partially emitted Sixel splash images when terminal output fails.
- Preserve nested input and metadata objects in replay hint queries across SQLite versions, retaining validation failure and verification policy signals.

## [7.30.15] - 2026-11-03

### Changed

- Share bounded Rust diff preview, patch content and duplicate-comparison kernels between the existing native workers and an opt-in Wasm workspace package; retain the native CLI backend.
- Add worker-hosted Node/browser diff and strict hunk application with exact CRLF and final-newline preservation, cancellation, deadlines and stale-response protection. The private Wasm package is not bundled in CLI installers.
- Add native/Wasm parity regressions and Chromium, Firefox and WebKit CI qualification.
- Preserve the existing braces input/depth guards as a registry-identifiable pnpm patch, allowing security scanning without an advisory exception.
- Publish the paired SDK 2.6.68 maintenance release without changing the server API contract.

## [7.30.14] - 2026-11-01

### Changed

- Read native CLI model catalogs and per-model reasoning efforts from each CLI cache.
- Reserve an in-process provider slot for interactive work and check remote state before repeating interrupted outside actions.
- Publish the paired TypeScript SDK 2.6.67.

- The TUI model picker annotates a downloading AX Engine model with its percent and the engine's current file or retry notice instead of a bare "Downloading...".
- Install AX Engine 8.0.4 as the managed engine. From 7.10.0 the engine's `download` command fetches public AutomatosX packs natively, so model downloads no longer depend on a Python `huggingface_hub` environment; `nativeDownloads` in the dependency status and the behind-pin warning say which path the resolved engine uses.

### Fixed

- Wake eligible provider requests when a restrictive queue head is cancelled, without waiting for another request to finish.
- Keep priority-zero CLI models first in the picker ordering.

- Treat stepped cron wildcards as unrestricted when combining day-of-month and day-of-week matching.
- Stop polling the Hugging Face cache for download progress when the engine streams byte progress itself, so native downloads no longer show a 0.0 GiB reading over the engine's per-file progress.
- Keep the progress bar and show the engine's retry notice while a native download waits on a rate limit, instead of dropping the sizeless event.
- Accept the pinned snapshot when the native downloader reports its canonical path for a Hugging Face cache reached through a symlink.

## [7.30.13] - 2026-11-01

### Changed

- Prepare AX Code 7.30.13 and SDK 2.6.66.
- Refresh the documented model download revisions and their verified mirror availability.

### Fixed

- Keep background process timeouts from pinning the CLI, report aborted commands as failed, and preserve complete output when draining closed or backpressured pipes.
- Validate model catalog fallbacks with deterministic fixtures so upstream metadata refreshes do not fail scheduled validation.
- Keep evaluation totals partial when an inherited output pipe requires a forced EOF after its parent exits.
- Preserve cancellation when PDF text extraction is aborted.
- Preserve a managed model's PDF input capability when an older client re-saves it without the optional field.

## [7.30.12] - 2026-11-01

### Added

- Read a PDF as extracted text (poppler `pdftotext`) when the active model cannot take PDF input, in the same envelope as Office documents; the attachment is kept for models that accept PDFs.
- Read the gateway's `pdf` card statement (`capabilities.pdf`, `abilities.pdf` or "pdf" in `modalities.input`) into the PDF input capability of AX Trust and managed custom API models, so a route the gateway attests receives the document itself instead of extracted text.

### Changed

- Prepare AX Code 7.30.12 and SDK 2.6.65.
- Tell the agent to hand off a WebMCP sign-in only when a credential field is visible; a sign-in-looking landing means take a snapshot first.

### Fixed

- Preserve complete UTF-8 characters when PDF text extraction reaches its output limit.
- Download AX TUI native fallback assets from versioned releases in the AX Code monorepo after retiring the standalone repository.
- Guard every WebMCP page-id read against a missing tool input, and let the opt-in live Chrome lanes grant the reviewed trust a project config needs.

## [7.30.11] - 2026-11-01

### Changed

- Hand WebMCP sign-in steps to the user and publish the paired SDK 2.6.64.

### Fixed

- Require proof that WebMCP opened a page before allowing Auto mode to close it without a prompt.
- Reject navigation landings on non-loopback plain HTTP and explain uncertain bridge timeouts.
- Keep truncated snapshots and their sign-in and dialog notes within the read budget.
- Recheck cancellation and remaining WebMCP deadlines after idle health probes; refund waits that were never dispatched.

## [7.30.10] - 2026-10-31

### Changed

- Name terminal tabs after the project, activity and session; publish the paired SDK 2.6.63.

### Fixed

- Keep truncated terminal titles printable ASCII under GNU Screen, including the truncation marker.

## [7.30.9] - 2026-10-31

### Changed

- Reduce repeated streaming, event forwarding, snapshot, instruction discovery, and request preparation work.
- Load AkiTTY animation frames on first use and publish the paired TypeScript SDK 2.6.62.

### Fixed

- Preserve own prototype-named fields when fingerprinting model requests.
- Handle null GitHub release responses, mixed checksum manifests, and filesystem-root containment.
- Keep decision hints within the event window and memory usage counts within each prompt.
- Re-arm rescheduled one-time tasks, record dispatch failures, reconcile orphaned runs, and route deletion events by project.
- Deliver the complete resize storm in PTY qualification even when polling is delayed.

## [7.30.8] - 2026-10-31

### Changed

- Add a silver-and-white husky to the AkiTTY activity animations.
- Publish the paired TypeScript SDK 2.6.61.

### Fixed

- Preserve the current animal pose and animation timing when the working status or language changes.
- Stop playback after a failed status write and allow the same update to retry.

## [7.30.7] - 2026-10-30

### Changed

- Add animated cat, chick, red panda, and dragon activity marks for AkiTTY busy sessions.
- Publish the paired TypeScript SDK 2.6.60.

### Fixed

- Upgrade glob and minimatch to address filesystem traversal cancellation and pattern amplification advisories.

- Ignore cancelled animation callbacks after idle, status changes, and teardown so stale ticks cannot advance replacement playback.

## [7.30.6] - 2026-10-30

### Changed

- Add source-pinned AkiTTY terminal SDK integration for localized title-bar status, progress, and an animated A/X pixel mark while the displayed session is working. Honor title and animation preferences and clear the indicators on teardown.
- Publish the paired TypeScript SDK 2.6.58.

### Fixed

- Pause AkiTTY pixel animation while an external editor owns the terminal, restore the latest status afterward, and prevent idle or disposed sessions from restarting it.
- Preserve the prompt draft when an external editor exits with an error instead of accepting partially written edits.

## [7.30.5] - 2026-10-30

### Added

- Show a localized New activity and Back to bottom control while reading earlier transcript output, with click and Escape navigation and compact labels for narrow terminals.

### Fixed

- Preserve reading position during streaming and resume following output after returning to the bottom; prevent a pending history load from undoing that navigation.
- Let transcript navigation own plain Escape while scrolled up without aborting the running turn; retain dialog, autocomplete, permission, selection, and explicit interrupt behavior.
- Respect explicit host identity when an inherited Ghostty TERM marker conflicts with AkiTTY or another nested terminal.

### Changed

- Verify AkiTTY 0.12.0 host detection and document its PNG/file graphics support and separate program-status protocol.
- Publish the paired SDK 2.6.57.

## [7.30.4] - 2026-10-30

### Fixed

- Give explicit terminal identity precedence over inherited progress and notification markers, preventing unsupported OSC sequences in nested terminals.
- Include AX TUI chart and spinner distributions in clean checkouts.

### Security

- Require Seroval 1.6.11 or newer to fix unsafe typed-array constructor and RegExp serialization.

### Changed

- Integrate the MIT-licensed AX TUI framework into the workspace while preserving its public package exports.
- Recognize AkiTTY as an advanced terminal and keep unsupported notification and progress features disabled.
- Make idle Wiki local embeddings opt-in and allow MiniMax M3.1 Flash page generation up to 300 seconds.
- Add opt-in harness prompt and context experiments, with SDK 2.6.56 configuration types.

## [7.30.3] - 2026-10-28

### Fixed

- Keep file-lock holders exclusive during stale recovery and after the legacy age limit; release the process guard on exit without removing its permanent sidecar.
- Stop delivering buffered SSE events after a handler cancels the stream.
- Preserve config credentials through redacted partial updates, reject unsafe credential-bearing edits, and retain Unicode boundaries in prompts and notifications.
- Correct session undo previews, workflow cancellation, headless error reporting, worktree cleanup, and provider stream recovery.

### Security

- Pin qs to 6.16.1 and include the reviewed configuration, command-template, and network-policy boundary fixes.

### Changed

- Publish the integrated runtime fixes with SDK 2.6.55 and unchanged generated API contracts.

## [7.30.2] - 2026-10-27

### Fixed

- Preserve pre-existing empty working directories during undo and keep snapshot exclusions bound to immutable capture identities.
- Report MCP, ACP and headless runtime failures accurately; recover bounded provider and Wiki stream interruptions without replaying completed work.
- Preserve uncertain parallel worktrees, canonicalize project paths consistently, and harden snapshot file/directory restoration.
- Correct native parser inventory, visual comparison and retention, context reporting, and targeted QA command handling.

### Changed

- Synchronize SDK 2.6.54 and OpenAPI risk-check command schemas with the runtime.
- Include the reviewed provider/model/Wiki quickstarts and the integrated runtime regression fixes.

### Security

- Pin OTLP connections to validated public DNS results and update the Azure authentication dependency override.

## [7.30.1] - 2026-10-26

### Fixed

- Preserve the full disposal grace period when syntax styles are reused, cancel delayed disposals on cleanup, and finish remaining cleanup after one native destroy fails.
- Keep notification queues bounded, avoid keeping the process alive for audio gaps, and keep redirected terminal output free of control sequences.
- Release session-owned browser pages and transports when sessions are deleted, including delayed opens.
- Consume the upstream AX TUI hidden-child and empty-slot lifecycle fixes through a pinned dependency patch.
- Correct Wiki timeout backoff and build reports; improve targeted Wiki evidence, module exploration and dependency metrics.
- Keep cinema finish motion deterministic and bounded with authored camera moves and static dither.

### Changed

- Publish SDK 2.6.53 with the current server contract.

## [7.30.0] - 2026-10-25

### Added

- Rank optional idle Wiki evidence using pinned local embeddings on eligible macOS ARM64 hosts with an already installed AX Engine, with bounded worker admission and reusable content-bound ordering receipts.

### Fixed

- Honor provider allowlists before probing Engine or reusing local Wiki embedding receipts.
- Register Wiki embedding workers for identity-verified orphan recovery and order registry cleanup after pending registration.
- Require supported low or disabled reasoning for native Wiki generation while preserving foreground reasoning behavior.
- Preserve MCP project import precedence, target paths and legacy URL-only servers; omit unsupported Codex startup timeouts.

### Changed

- Publish SDK 2.6.52 with the optional Wiki local-embedding configuration contract.

## [7.29.4] - 2026-10-25

### Fixed

- Bound retries for provider streams that end without a terminal finish event, and count truncated streams toward network circuit protection.
- Clear the provider network circuit after a successful stream and prevent replay once tool input starts.
- Remove empty text and reasoning parts before safe retries, including blocks that already received their end event.
- Preserve reusable system instruction prefixes while refreshing environment, memory, skill and reasoning context.

### Changed

- Publish SDK 2.6.51 with the current server contract.

## [7.29.3] - 2026-10-25

### Fixed

- Drain every subscriber in a streaming delta batch before delivering later batches, including when a subscriber fails.
- Reject overlapping patch sources and move destinations before any write or approval prompt.
- Preserve delta flush ordering, include tool errors in step budgets, and improve repeated streaming output detection.
- Protect existing move destinations, preserve Unicode in long file lines, and report ripgrep execution failures.

### Changed

- Publish SDK 2.6.50 with the current server contract.

## [7.29.2] - 2026-10-25

### Fixed

- Preserve provider reasoning replay and model selection across startup and restored sessions; sort model names naturally within providers.
- Preserve rollback coverage for forked and imported sessions, and route imported history into active storage shards.
- Wait for nested background subagent work and distinguish progress updates from completion.
- Enforce session permissions for MCP resources and external home references; preserve subtask prompt text and dotted provider options.
- Validate textual and binary attachments consistently, reject unsupported image formats, and bound MCP resource text and attachment counts.
- Read file ranges with bounded memory and preserve UTF-8 characters when truncating prompt references.

### Changed

- Publish SDK 2.6.49 with the current server contract.

## [7.29.1] - 2026-10-24

### Fixed

- Keep upgrade commands responsive without a TTY when the install method is unknown, and leave desktop-owned bundles to the desktop updater.
- Return failing exit statuses for version-probe and installer errors, including rejections without an error value.
- Preserve installer diagnostics written to stdout and report the exit code for silent failures.
- Preserve existing minute-precision UTC review, debug, and model observation timestamps while upgrading to the patched Zod 4.6.6 release.

### Changed

- Publish SDK 2.6.48 with regenerated OpenAPI schemas and unchanged timestamp acceptance.
- Refresh model download observations while keeping new models pending review.

## [7.29.0] - 2026-10-24

### Fixed

- Preserve WebMCP stop instructions and surface provider failure reasons with a consistent next action.
- Detect repeated tool calls across model steps while allowing polls whose results are changing.
- Limit transient read ID normalization to Desktop WebMCP and apply it before hashing long results.
- Keep oversized browser snapshots usable with explicit truncation notes and bindings limited to visible controls.
- Patch the ip-address IPv6 validation denial of service dependency.

### Changed

- Publish SDK 2.6.47 with the current server contract and verified GitHub Packages distribution.
- Upgrade the remaining CI setup-node action to v7.

## [7.28.5] - 2026-10-23

### Fixed

- Clean archived history from retired project directories without deleting active children or bootstrapping project code.
- Release process-owned cleanup state and background shells even when a historical project's runtime is absent, and notify existing owning instances without duplicate global events.
- Keep completed Codex turns from failing on recoverable stream errors and non-terminal diagnostic items.

### Changed

- Publish SDK 2.6.46 with the archived-history maintenance operation and the current generated server contract.

## [7.28.4] - 2026-10-22

### Changed

- Publish SDK 2.6.45 with the current server contract and verified GitHub Packages distribution.

### Fixed

- Keep stale workflow outcomes from changing a newer occurrence's summary, retry policy, or paused state while preserving historical outcomes.
- Sanitize copied content envelopes with hidden Unicode or extra attributes before accepting their wrapped form.
- Reject tracked MCP calls immediately when their client closes.
- Keep interruption state scoped to the steering receipt's own generation.
- Bound shard orphan-sweep parameters for projects with long session histories.

## [7.28.3] - 2026-10-21

### Changed

- Publish SDK 2.6.44 with the current server contract and verified GitHub Packages distribution.

### Fixed

- Require fresh rollback snapshots before file undo and unrevert while keeping transcript-only undo available when capture fails.
- Preserve transcript history when an undo boundary part is missing.
- Stop cancelled queue executions, preserve settled outcomes, and keep later timeout cleanup scoped to the cancelled task.
- Preserve blanket permission prompts across configuration merges and honor current denies when promoting pending requests.
- Recheck patch write and rollback symlink containment inside file locks.

## [7.28.2] - 2026-10-21

### Changed

- Publish SDK 2.6.43 with the current server contract.
- Show redacted WebMCP invocation previews, stable failure reasons, and schema-based invocation templates.

### Fixed

- Reject page-schema regular expressions hidden behind local references or schema dependencies before compilation and approval.
- Verify browser enrollment against an existing session and its project boundary, including moved sessions and sandboxes.
- Archive historical sessions without bootstrapping an unavailable project directory.

## [7.28.1] - 2026-10-21

### Changed

- Publish SDK 2.6.42 with the current server contract and verified GitHub Packages distribution.
- Animate the volcano, Borobudur, torii, domes, steppe, Brandenburg, Great Wall, and taegeuk TUI scenes.
- Add an opt-in SQLite write-stall performance harness for runtime diagnosis.

### Fixed

- Update the Vite development dependency to 8.1.6 to include the patched editor launcher.
- Share idle MCP recovery across concurrent calls, fail before dispatch when reconnecting fails, and prevent late calls from closing a replacement client.
- Reject writing option abbreviations, Git trace output, ripgrep helper execution, and Git execution overrides in read-only command paths.
- Apply configured shell denies to monitor commands and detect destructive commands inside clustered shell flags.
- Restore moved files and symlinks faithfully during patch rollback.
- Keep sessions idle after cancellation during a busy-state write, retain interrupted steering markers, and clear both stream watchdogs on timeout.
- Guard operator stop against concurrent terminal settlement and account for the full truncation notice before spilling tool output.
- Preserve DeepSeek thinking after empty reasoning steps, recognize qualified Qwen/GLM and Kimi model identities, and normalize MiniMax M3 split reasoning streams.
- Give actionable unavailable-tool suggestions without substituting tools or arguments, and clarify WebMCP validation and approval feedback.

## [7.28.0] - 2026-10-20

### Changed

- Publish SDK 2.6.41 as the public `@defai-digital/ax-code-sdk` package on GitHub Packages, with signed provenance and independently verified registry consumers.
- Consume AX TUI 2.1.5 from GitHub Packages with authenticated CI installs.

### Fixed

- Preload the ESM-only TUI renderer before installing the source-mode Bun compatibility shim.
- Preserve external edits during patch rollback and refuse multiedit rollback through symlinks that escape the project.
- Stop cancelled multiedit writes and WebMCP TUI input before dispatch.
- Apply shell deny rules to monitor subcommands, classify destructive commands inside shell `-c` wrappers, and recognize BusyBox and ToyBox shell entrypoints.
- Reject magic-database writes in plan mode and close the `task_parallel` no-fan-out permission bypass.
- Cancel swarm members at the whole-call deadline and avoid nudging queued or paused background tasks.
- Bound unterminated monitor lines and avoid spilling tool results when the truncation notice would increase their size.
- Reject non-decimal cron fields and keep member identities out of blinded chairman briefs.
- Reject unsupported prerelease SDK compatibility ranges instead of treating them as exact stable versions.
- Authenticate native Linux qualification installs with scoped, read-only GitHub Packages access.

## [7.27.8] - 2026-10-20

### Changed

- Publish SDK 2.6.39 with the TUI debug client and current server contract.
- Upgrade ax-tui to 2.1.4: the inline TUI now writes fewer bytes per streamed token than the full-screen renderer, including during resize storms.

### Added

- Add opt-in native TUI screen and input debugging through the private MCP endpoint and loopback WebMCP inspector.
- Add an opt-in inline terminal frontend with permission and question prompts in its footer.

### Fixed

- Bound TUI inspector browser requests, including stalled response bodies, without automatically replaying uncertain input.
- Preserve newer stream connection and backend-exit states when an older startup status reply arrives late.
- Wait for worktree readiness before the sandbox reset regression commits, avoiding a Windows bootstrap race.
- Allow slow JSR processing to finish before the SDK publisher's job deadline interrupts provenance attachment.
- Edit and write tools update a symlink's target instead of replacing the link (for example `CLAUDE.md -> AGENTS.md`).
- Close a Parcel watcher subscription that resolves after the polling fallback started, and stop polling after disposal.
- Load the Parcel watcher binding on Linux when running from source; a missing build-time libc define made it fall back to polling.
- Keep `$&`-style sequences in formatter filenames literal, keep a built-in formatter's availability check when an override only adds extensions, survive a failed formatter probe spawn, and find ruff configuration in ancestor `pyproject.toml` files and `[tool.ruff.*]` subtables.
- Patch parsing keeps hunks after a context line that reads `*** End Patch` and Markdown `***` lines in added files; `*** End of File` chunks prefer the file tail across every match pass.
- Back up the database before migrations whenever an unapplied migration name exists, not only a newer timestamp.
- Worktree reset from inside a sandbox targets the primary checkout's branch, cleanup does not follow symlinks, and unexpected start failures emit `worktree.failed`.
- File status tolerates untracked symlinks to directories, `.s`/`.wat`/`.ll` files read as text, and nested `.gitignore` negations re-include files unless a parent directory is excluded.
- Bus `once` subscribers fire once, and unsubscribing one registration no longer removes another registration of the same callback.
- Slash commands named like `Object.prototype` members (`/toString`, `/constructor`) resolve only to real commands.
- The `block-force-push` hook pack recognises clustered flags, `+refspec`, git global options, quoting, and nested shells; out-of-range hook timeouts fall back to the default.
- Claude session import encodes project paths with dots, underscores, and spaces the way Claude Code does.
- Memory curation serializes applied records, rolls back when a record cannot be written, makes undo claim-based and retryable, escapes the memory wrapper tag in scanned sections, and matches non-ASCII recall terms.
- Skill packs resolve URLs with a query or fragment against the pack path, skip malformed URLs, and keep query credentials out of logs; skill creation is atomic and exclusive.
- ACP slash commands keep the selected model variant, and resource links keep declared image and PDF media types.
- Process timeouts terminate the whole process tree, `run()` forwards `detached`, unref'd timers clamp oversized delays, and a reader queued behind a timed-out writer gets the shared read lock.
- Pseudo-terminal replay never splits a surrogate pair, and shard `use()` rejects async callbacks.

## [7.27.7] - 2026-10-19

### Changed

- Publish SDK 2.6.38 with the client worktree creation inputs.

### Added

- Load earlier transcript history in the TUI from the truncated-history banner or the `Load earlier messages` command, up to 300 messages per session, keeping the scroll position.
- `worktree.create` accepts a branch name, a start ref, an existing branch to check out (never deleted or reset by AX Code), and an operation ID that makes a repeated create return the first worktree.

### Fixed

- Keep TUI slash commands such as `/update` available when the reactive command catalog refreshes during dispatch.
- Read the source runtime version correctly in Node ESM so update checks can compare it with published releases.

## [7.27.6] - 2026-10-19

### Changed

- Refresh the upstream model snapshot and publish SDK 2.6.37 with optional Git branch state.

### Fixed

- Resolve unborn Git branches and preserve branch names shared with tags.
- Capture branch changes during initialization and suppress stale refresh events after disposal.
- Replace complete autocomplete tokens, rank exact branch matches first, and retain known branches on transient Git failures.
- Preserve unterminated bracketed pastes and SS3 cursor keys in terminal input.
- Keep calibration bins tie-stable and pool rate violations by sample count.
- Enforce packaged archive containment, promotion identity, signed governance packet binding, and rollback cooldown reporting.

## [7.27.5] - 2026-10-19

### Changed

- Ship the built-in analysis-output skill with static artifact guidance and optional AX BI MCP integration.
- Add `/merge-and-sync-github` with local branch completion that preserves case and handles branch/tag name collisions.
- Integrate runtime reliability fixes for background tasks, structured output retries, MCP reconnection, memory recall, worktrees, file edits, and terminal input.
- Harden promotion and rollback artifact identity, export containment, policy validation, and reporting.
- Publish SDK 2.6.36 with the local Git branch listing endpoint.

## [7.27.4] - 2026-10-18

### Changed

- Upgrade ax-tui to 2.1.2 for terminal input, native resource cleanup, and rendering fixes.
- Publish SDK 2.6.35 with the matching release metadata.

### Fixed

- Bound clipboard image helper execution and reject failed or non-PNG output before falling back to another backend or text.

## [7.27.3] - 2026-10-18

### Changed

- Update the upstream model catalog and pin ax-tui 2.1.1.
- Publish SDK 2.6.34 with verified provenance, duplicate Rekor entry recovery, and exact workflow identity checks. SDK 2.6.32 and 2.6.33 have incomplete provenance; use 2.6.34.

### Fixed

- Finish stdin reads on premature close or previously emitted EOF instead of hanging.
- Preserve split UTF-8 shell output and quote shell commands as a single eval argument.
- Harden snapshot capture recovery, retention, file-lock cleanup, and database backup handling.
- Prevent deleted session shards from reappearing during backfill and bound large shard queries.
- Restore prompt history reliably after Escape and asynchronous loads.
- Tighten destructive-command classification, environment sanitization, nested instructions, and worktree-isolated swarm admission.
- Verify discovered model metadata against the current catalog instead of a stale display name.

## [7.27.2] - 2026-10-18

### Added

- Preview session PNG attachments on demand through attachment links or `/images`, with bounded decoding and terminal graphics fallback.
- Search keyboard shortcut help by action, category, configured keys, or localized description; Escape clears the query before closing.

### Changed

- Align Node.js 26 types and publish SDK 2.6.31 with the matching HTTP/2 compatibility adjustment.
- Apply prompt mentions through undo-preserving completion and use positioned context-menu overlays.
- Upgrade ax-tui to 2.1.0 with matching ABI 3 native libraries. Use modal focus scopes for connection forms and shortcut help, and share command registry execution across pickers, shortcuts, and slash commands.
- Virtualize large text-based pickers while preserving their layout, keyboard selection, and mouse actions.

### Fixed

- Skip disabled edge rows during Home/End navigation in ordinary and virtualized pickers.
- Select the current value when picker options arrive asynchronously, without resetting manual navigation on unrelated updates.
- Reset autocomplete selection when asynchronous file results replace the visible list.
- Retry snapshot staging lock collisions instead of dropping undo coverage.
- Reject instruction symlink escapes, write-capable time wrappers in plan mode, and oversized attachments before reading.
- Bound write approval diffs, honor cancellation before writes, clear superseded abort timers, and tolerate unreadable TUI migration candidates.

## [7.27.1] - 2026-10-18

### Changed

- Adopt compatible dependency updates, including ax-tui 1.0.6, and publish SDK 2.6.30.
- Run impact graph walks on native workers with cancellation and bounded work.

### Fixed

- Read Office ZIP entries written with data descriptors and ignore false end markers inside archive comments.
- Preserve complete UTF-8 characters at the Office extraction byte limit.
- Preserve line breaks in Office text and harden MCP elicitation, OAuth reconnects, and unknown-server route errors.
- Honor explicit Wiki refresh requests during build settlement and preserve locks owned by a successor.
- Correct webfetch response and redirect edge cases and doctor worktree detection.
- Reject Office archives that under-report their central-directory sizes instead of inflating unbounded output.
- Disconnect a live MCP client when untrust completes after its server was removed or disabled from config.
- Do not report a stray `.git` directory or unrelated file as a Git repository in `doctor`.
- Treat `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` as a failed Git inventory in Wiki discovery instead of walking gitignored files.

## [7.27.0] - 2026-10-17

### Fixed

- Bound per-query file explanation caching without dropping results from large repository queries.
- Preserve undo patch records when snapshot staging falls back to the previous tree, and recheck changes at turn finalization.
- Retain extra and existing TLS trust roots when system certificates load asynchronously.
- Cancel certificate waits promptly with provider and webfetch requests, bound worker lifetime, and keep active requests alive until their wait settles.
- Ignore stale certificate loaders after initializer reset.

### Changed

- Load system certificates off the startup thread and retain snapshot-path and code-index lookup caches.
- Publish the matching SDK 2.6.29.

## [7.26.6] - 2026-10-17

### Fixed

- Preserve complete before/after context for adjacent and overlapping native text-search matches, including searches stopped at a result limit.
- Cap every returned search context line at 16 KiB on a UTF-8 boundary, matching the existing matching-line bound.
- Keep Wiki build-lock heartbeats alive across briefly missing or incomplete restored files without touching successor tokens.
- Open Windows heartbeat descriptors with write access so file timestamps refresh instead of failing with EPERM.

### Changed

- Prune ignored directories before traversal and search candidate files in bounded parallel batches while preserving result order.
- Refresh the reviewed upstream model snapshot.
- Publish companion SDK 2.6.28 with unchanged server API contracts.

## [7.26.5] - 2026-10-17

### Fixed

- Cancel MCP form and URL elicitation when a tool aborts before prompting or races a resolved answer, preventing late browser opens and returned form values.
- Preserve cancellation while browser opening or prompt rejection settles, and decline empty URL answers without throwing.
- Include committed fixes for path-rule symlink containment, serialized OSV cache writes, and write-capable arguments in the plan-agent shell classifier.
- Preserve reviewed MCP trust fingerprints and redacted elicitation resolution events.

### Changed

- Publish SDK 2.6.27 with project MCP trust/untrust routes and typed elicitation-resolution events.
- Clarify independent Desktop and CLI installation and update paths in public operator documentation.

## [7.26.4] - 2026-10-17

### Fixed

- Honor Azure token cancellation on cache hits and during shared lookup startup, preserve abort reasons, and stop canceled requests before transport dispatch.
- Match fetch signal and header overrides and snapshot request options before waiting for Azure credentials.
- Bound cached path-rule bodies under file churn without omitting matching rules.
- Recheck OSV advisories when an MCP package version changes and finish cache persistence before releasing lookup ownership.
- Include fixes for prompt reference containment and byte limits, autocomplete initialization and insertion, and Code Mode variable/function scoping.

### Changed

- Publish SDK 2.6.26 with the accumulated server routes, configuration fields, and permission and question contracts.
- Include the committed Code Mode interpreter, cloud credential references, hook and MCP interoperability, path-scoped rules, session compaction and worktree improvements.
- Refresh reviewed static-scan findings and recognize the host mount probe in dependency checks.

## [7.26.3] - 2026-10-16

### Fixed

- Keep each Wiki page's unverified source indicators scoped to its own recorded evidence, including when graph limits omit source nodes and edges.
- Preserve bounded per-page unverified source identities in graph snapshots, validate their consistency, and retain compatibility with older snapshots.
- Account for citations beyond the page source-list cap when displaying page freshness and changed-source totals.

### Changed

- Publish SDK 2.6.25 with the updated Wiki visualization page fields.
- Refresh the upstream model snapshot.

## [7.26.2] - 2026-10-16

### Fixed

- Stage and verify managed AX Engine repairs before replacing the installed payload, restoring the previous payload if state publication fails.
- Hold the server lock through version replacement and old-version cleanup, and honor cancellation while waiting for locks, downloading, and checking server state.
- Expose the AX Engine status schema to SDK consumers, including the pinned version and managed update availability.
- Correct Wiki graph projection, label truncation, match cycling, pan release, edge trimming, and per-file freshness.
- Inspect the matched path call in the security scanner when a line contains multiple path operations.

### Changed

- Publish SDK 2.6.24 with typed AX Engine status responses.
- Include Racing and Dinosaur animation themes and the revised racing highway and car artwork.

## [7.26.1] - 2026-10-16

### Changed

- Publish SDK 2.6.23 with the update-check API used by the TUI.
- Include the manual TUI update dialog and completed-check background scheduling.

### Fixed

- Preserve exclusive upgrade ownership during installations lasting longer than 15 minutes.
- Retain automatic recovery for terminated same-host owners while requiring inspection of uncertain or foreign locks.

## [7.26.0] - 2026-10-15

### Changed

- Publish SDK 2.6.22 with the Wiki visualization page, overview, and module data types.
- Integrate the validated upstream model catalog update.
- Include the Wiki reading workspace, expanded overview charts, and accumulated runtime and native-index improvements.

### Fixed

- Consume the standard Node option separator before constructing TUI preload options, preventing startup exit 9.
- Detach output-drain listeners after normal completion, early pipe close, or stream failure.
- Refresh the embedded Wiki viewer bundle and isolate real mouse movement from synthetic hover checks.
- Include the renderer missing-part recovery and quoted cache-path launcher fixes already integrated into main.

## [7.25.10] - 2026-10-15

### Changed

- Publish SDK 2.6.21 with matching v1/v2 server-sent-event retry fixes.

### Fixed

- Refuse queued work and results after their deadlines even when a blocked event loop delays timeout callbacks.
- Preserve long work deadlines without Node timer overflow while retaining cancellation and cleanup ownership.
- Bound SDK reconnections after empty, metadata-only or idle HTTP 200 streams; reset retries only after delivering a data event.

## [7.25.9] - 2026-10-15

### Changed

- Publish paired SDK 2.6.20 with the updated desktop WebMCP page interaction contract.
- Integrate shared filesystem, timer, SSRF and logging helpers across runtime packages.

### Fixed

- Preserve exact file permissions during atomic and streamed overwrites, including restrictive umasks and explicit zero modes.
- Treat negative-infinite delays as elapsed and retain cleanup failures even when JavaScript throws `undefined`.
- Keep dialogs and footer hints inside small terminals, stabilize finished code rendering and preserve worker preload paths.
- Bound outbound fetches and command-file scans, and check database migration drift in CI.

## [7.25.8] - 2026-10-15

### Changed

- Publish paired SDK 2.6.19 with the desktop WebMCP navigation request contract.
- Refine TUI contrast, status chips, list selection and animation discovery.

### Fixed

- Keep fan-out timeout timers alive in standalone CLI processes and reject successes that arrive after a blocked event loop exceeds the deadline.
- Preserve snapshot coverage when an ignored nested Git checkout would otherwise make staging fail.
- Restrict desktop WebMCP navigation to approved origins and regenerate matching SDK contracts.
- Keep reconnect bootstrap failures from closing the TUI, confirm accidental Ctrl+C exits, and default persistent permission grants to Cancel.
- Keep file edits and successful steps of multi-step turns visible.
- Count generated image artifacts toward goal source scope and recognize split-quoted protected shell redirects.
- Return actionable HTTP 400 responses for incomplete undo coverage and unsupported workflow merge strategies.

## [7.25.7] - 2026-10-14

### Changed

- Publish paired SDK 2.6.18 with the AX Code 7.25.7 release.

### Fixed

- Reject oversized response bodies immediately even when transport cancellation stalls.
- Preserve trust-scoped configuration and permission denies across configuration sources.
- Fence LSP cache writes against file changes and scope server concurrency to each project.
- Preserve task, goal, plugin and shard ownership through asynchronous cleanup and recovery.
- Redact credentials in audit storage, reports and exports, and retain writable audit rows after a row failure.
- Enforce file permission patterns and validate destructive commands, patch boundaries and operation receipts.
- Align LSP unit fixtures with project scopes and verify cache hashes again before writing.

## [7.25.6] - 2026-10-14

### Changed

- Publish paired SDK 2.6.17 with stable generated documentation formatting.

### Fixed

- Retain admitted keyed-queue work across registry resets so draining cannot release resources while detached jobs still run.
- Capture the admitted-work snapshot when draining starts so later submissions cannot indefinitely extend the wait.
- Keep regenerated SDK JSDoc blank lines identical to formatted sources, preventing false release drift.
- Enforce visual file boundaries across symlinks and redact diagnostic reasons and Windows user paths.
- Preserve lowercase WebMCP page routes while redacting Windows home paths, and check visual screenshot fallbacks before attachment.
- Cancel never-started scheduled workflow runs even when their specification is disabled.
- Report the current ACP context window from the latest step and count CRLF bytes in SDK SSE frame limits.
- Recognize Windows-cased browser bridges and incomplete validation exits in runtime guards.

## [7.25.5] - 2026-10-14

### Changed

- Prepare AX Code 7.25.5 and SDK 2.6.16.

## [7.25.4] - 2026-10-13

### Changed

- Publish paired SDK 2.6.15 and retain the latest stable AX Engine 7.7.0.

### Fixed

- Refresh CLI lookups when PATH, executable suffixes, home directories or working directories change, and reject cached binaries that lose execution eligibility.
- Prefer branded AX Engine version banners over unrelated bare toolchain versions.
- Recover compact doctor JSON after malformed diagnostic braces or quotes.
- Sign Windows payloads before ConPTY loading; deferred builds require the real PTY probe after signing.
- Preserve signed AX Engine payloads through Homebrew linkage repair.
- Apply the integrated full-access Auto-mode WebMCP approval fixes.

## [7.25.3] - 2026-10-13

### Changed

- Bundle and require AX Engine 7.7.0, with the signed macOS ARM64 archive pinned by SHA-256.
- Reject version results observed while an AX Engine executable is being replaced.
- Validate doctor semantic versions and parse doctor JSON surrounded by brace-containing diagnostics.
- Publish SDK 2.6.14 with the integrated browser entrypoint routing contract.

## [7.25.2] - 2026-10-13

### Changed

- Preserve snapshot stores when metadata is missing or retention, activity, or worktree availability changes after inspection.
- Keep stale pack-file cleanup inside validated snapshot directories and reject symlinked ancestors.
- Parse quoted and relative Git worktree configuration correctly.
- Publish SDK 2.6.13 with bounded incremental SSE framing and abortable retry waits.

## [7.25.1] - 2026-10-13

### Changed

- Publish AX Code 7.25.1 with SDK 2.6.12.

### Fixed

- Bound fragmented IPC frame copying, reject truncated frames, and preserve complete replies before a later malformed frame in both the runtime and SDK.
- Reject oversized IPC frames before buffering, bound refusal replies, and sanitize provider errors and nested tool credentials before persistence.
- Preserve redacted provider array settings and resolve local MCP launcher paths before spawning.
- Cap snapshot staging file sizes, prune stranded snapshot objects, and preserve cleanup when retained objects are already missing.
- Use bounded native workers for glob scans, large diff previews, and patch matching; propagate case-only rename errors and count active background tasks from durable queue state.
- Keep the restart-recovery test heartbeat aligned with its simulated clock.

## [7.25.0] - 2026-10-12

### Changed

- Publish AX Code 7.25.0 with SDK 2.6.11.
- Support Windows packaged runtimes on AMD64 (x64) only; retain historical signed ARM64 releases.

### Fixed

- Wait for the worker majority when a successful critic completes first in critic-confirmation workflows.
- Preserve settled sibling outcomes during queue-stop races and avoid reporting cancellation after a real stop failure.
- Preserve explicit workflow cancellation and budget-failed child outcomes across late queue notifications, and stop remaining queued children after budget failure.
- Serialize task queue claims and MCP trust-store updates across processes, and record scheduled workflow outcomes once.
- Propagate filesystem errors during migration and path resolution instead of silently losing data or reusing stale security checks.
- Preserve UTF-8 hook output across chunk boundaries and harden search cancellation, pattern validation, and Git metadata exclusions.

## [7.24.5] - 2026-10-11

### Changed

- Publish AX Code 7.24.5 with SDK 2.6.10.
- Move admitted CPU hot paths to bounded, cancellable Rust workers while retaining permission checks and fallback behavior.
- Keep public installation and operator documentation available independently of private source access, and include license notices in sealed runtime archives.
- Download pinned minisign bootstrap archives from download.ax-code.com and verify the extracted executable before caching it.

### Fixed

- Match native grep case sensitivity with ripgrep, retain explicit case-insensitive patterns, and reject missing search roots before backend execution.
- Authenticate root license files in Windows runtime manifests and preserve licenses and notices through installation and rollback.
- Preserve graph rows belonging to case-distinct sibling worktrees during orphan pruning in both native and TypeScript storage paths.
- Accept foreign thenables during lazy initialization and retain cache recovery after failed initialization or subscription.
- Preserve complete grep line text and hidden-file parity, reject invalid include globs, exclude Git metadata, and bound deeply nested parser traversal.
- Re-read the clock after native identifier counter exhaustion and retain completed indexing when optional planner maintenance is canceled.
- Harden session queue failures, shell timeout outcomes, permission path accounting, migration locking, and debug evidence regressions.

## [7.24.4] - 2026-10-10

### Changed

- Publish AX Code 7.24.4 with SDK 2.6.7.
- Improve WebMCP approval continuity, bounded probes, listing invalidation, and Chrome status diagnostics.

### Fixed

- Redact secret query parameter values even when their names use percent encoding in WebMCP network and console output.
- Preserve per-action approval after an interaction grant and fail closed on stale browser bindings or unreadable approval storage.

## [7.24.3] - 2026-10-10

### Changed

- Enforce MCP trust and managed WebMCP policy before advisory Chrome executable probes.
- Fix structured reasoning usage double-counting that inflated session totals and could trigger compaction early.
- Improve automatic compaction diagnostics and usage-less provider recovery.
- Normalize union tool schemas for providers requiring an object root.
- Improve WebMCP discovery, Chrome checks, and browser workflow guidance.
- Refresh the validated upstream model catalog.
- Publish AX Code 7.24.3 with SDK 2.6.6.

## [7.24.2] - 2026-10-10

### Changed

- Publish SDK 2.6.5 alongside AX Code 7.24.2.
- Preserve exact model selections and use only user-configured, ordered recovery targets after safe transient failures.
- Add a WebMCP allowlist link with explicit origin grants and require a second activation to revoke approvals.
- Share scoped-policy storage, ACP reattach handling, token parsing, and TUI helpers; remove unused helpers and exports.
- Check the core package with Knip in the repo-structure workflow and split deterministic CI across eight named shards.

### Fixed

- Recognize IPv4-mapped IPv6 loopback endpoints so automatic recovery cannot send local prompts to a remote provider; reject remote DNS names that start with `127.` and non-HTTP endpoints as loopback.
- Allow pending child stdout and stderr to drain after process exit so complete output and harness usage remain intact, while bounding descendant-held pipes.
- Register the built-in `multiedit` tool, which permissions, hooks, and prompts already treated as a file-editing tool.
- Disable DeepSeek thinking when tool history lacks reasoning and preserve accurate averages in stats.
- Tell the performance agent to call debug-engine tools only when those tools are in the active tool list.

## [7.24.1] - 2026-10-10

### Changed

- **Breaking:** rename the DRE graph web report to Run Report. The CLI command is now `ax-code run-report`, the HTTP routes are `/run-report` and `/run-report/session/{sessionID}[/fingerprint]` (the `/dre-graph` routes are removed), the TUI command ids are `session.report.web` and `session.execution.graph`, and the SDK operations are regenerated accordingly. Consumers that proxy or call `/dre-graph` must switch to `/run-report`.
- Share one event-log decode across the run report loaders (about 2.5x faster on large sessions).
- Publish SDK 2.6.4 alongside AX Code 7.24.1.
- Update the AX TUI consumer to 1.0.4 and improve WebMCP prompts and debugging guidance.
- Share pinned HTTP transport, workflow options, signed-archive evidence, and decision promotion guards.
- Remove unused core dependencies and break import cycles through shared leaf modules.

### Fixed

- Return null bodies for HEAD, 204, 205, and 304 responses, release completed HTTP abort listeners, and cancel refused redirect bodies.
- Preserve HTTP methods across redirects and reject GET or HEAD request bodies before opening a connection.
- Recover download progress after malformed JSON, preserve UTF-8 across output chunks, and bound download lines, summaries, and diagnostic transcripts.
- Avoid lost updates in concurrent download size measurements and recheck managed copies under the reclaim lock.
- Add a fast path for the CLI version flag and aggregate stats usage in SQLite without full CLI bootstrap.
- Decode each session event log once across the Run Report page projections within a request.

## [7.24.0] - 2026-10-09

### Changed

- Publish SDK 2.6.3 alongside AX Code 7.24.0.
- Follow live Auto and Sandbox modes for server-owned Allow Once countdowns, with queue promotion and WebMCP connection checks.
- Add reproducible WebMCP browser development and debugging workflows.
- Improve Singapore pixel scenes and use a shared 1920x1080 animation limit, with cached foliage backgrounds.

### Fixed

- Reject displaced permission requests and keep their cancellation handlers from removing replacement requests with the same ID.

## [7.23.3] - 2026-10-09

### Changed

- Publish SDK 2.6.2 alongside AX Code 7.23.3.
- Load model metadata and HTML conversion on demand, and probe configuration files and global skill roots concurrently.

### Fixed

- Reap subprocess descendants on timeout even when their parent exits on SIGTERM, and wait for tree cleanup before reporting process completion.
- Preserve the requested detached process group when running commands through the process helper.

## [7.23.2] - 2026-10-09

### Changed

- Publish SDK 2.6.1 alongside AX Code 7.23.2.

### Fixed

- Cancel both cache-progress timers when an AX Engine download ends, and discard in-flight samples after completion, cancellation, or the transition to verification.
- Keep failed cache-progress samples from producing unhandled promise rejections while allowing later samples to recover.

## [7.23.1] - 2026-10-09

### Changed

- Publish SDK 2.6.0 with generation-bound steering, task-queue steering, request cancellation and deadlines, structured HTTP errors, and runtime capability checks.
- Register WebMCP as a disabled sidebar entry with origin-bound read and interact tiers, validated launch arguments, and explicit session grants.
- Enable idle "Allow once" for eligible interactive permissions in autonomous full-access sessions; caller-marked interactive requests still require a human decision.
- Add experimental POSIX-only `--tui-mcp` navigation for live TUI sessions and isolated SDK consumer validation in CI.

### Fixed

- Route headless HTTP and IPC permission/question replies through the request-ID endpoint and omit the request ID from the JSON body.
- Keep interactive permissions pending in autonomous SDK projections, including WebMCP, hooks, operations approvals, and requests marked `requireInteractive`.
- Remove pending IPC requests and abort listeners when frame encoding fails synchronously, while preserving the shared connection.
- Keep WebMCP circuit breakers attached to their live turn so late calls cannot reset a stopped turn, and release completed turns from memory.
- Complete TUIMCP endpoint cleanup even when the close callback throws, and make concurrent closes await the same cleanup.
- Align all runtime and SDK CI lanes with the Node.js 26+ support floor, reject older Node versions during installation, and retain bounded TUIMCP subprocess diagnostics on failures.
- Harden WebMCP grants, page-failure handling, dispatch bindings, and read-tool output schemas; add opt-in live qualification fixtures.
- Respect transcript concealment in completed session renders and refresh upstream model metadata.

## [7.23.0] - 2026-10-08

### Changed

- Publish SDK 2.5.62 with managed WebMCP policy and the default-off read-tier configuration contract. Read-tool dispatch remains unavailable until origin preflight and output handling are qualified.
- Add session-scoped WebMCP origin grants, including reviewed apex/www pairs, and managed opt-ins for a persistent AX-owned browser profile and an integrity-verified vendored bridge.

### Fixed

- Keep WebMCP redirect recovery within the original dispatch deadline and discard responses received after cancellation or timeout.
- Escalate surviving descendant processes even when signaling their direct parent throws.
- Bound process snapshots by time and record count, reject invalid PIDs, and traverse deep process trees without recursion.
- Reject unqualified WebMCP read calls before they reach the bridge.
- Raise seroval and source-map-js security floors and patch sprintf-js numeric precision bounds, with installed-consumer checks before the vulnerability scan.
- Bind WebMCP execution to the approved origin and tool definition, cap untrusted descriptors and results, and reject unsupported Chrome versions.
- Fill AX Trust model cards from first-party catalog metadata in both background discovery and the provider editor.

## [7.22.4] - 2026-10-04

### Changed

- Publish SDK 2.5.61 and bound CI job runtimes and artifact retention.

### Fixed

- Filter mixed-case process startup overrides and credential helper/file variables before forwarding child environments.
- Reject duplicate protected Wiki section IDs before merging echoed placeholders, preserving maintainer notes and existing published files.
- Harden Wiki staged-result validation and permission callbacks; serialize staged-result removal with pending writes.
- Keep preempted Wiki builds out of durable failure memory.
- Derive activity group expansion state from rendered rows and invalidate the Sixel splash when pixel resolution changes.
- Close credential redaction gaps for process loader overrides, password aliases, connection strings and repeated joined headers.

## [7.22.3] - 2026-10-03

### Changed

- Resume interrupted Wiki builds from validated staged page results, with bounded generation concurrency, page deadlines and per-page build outcomes.
- Publish SDK 2.5.60 with the Wiki generation concurrency configuration.

### Fixed

- Retry failed existing Wiki pages after a changed page plan, keeping their fingerprints stale until generation succeeds.
- Honor cancellation during Wiki retry backoff before sending another model request.
- Accept the default `.ax-wiki/` output directory in repository structure checks.

## [7.22.2] - 2026-10-03

### Changed

- Default repository Wiki output to `.ax-wiki/` from v7.22.2, with consistent generation, background maintenance, status, visualization and agent pointers. Explicit `wiki.dir` and `--dir` remain authoritative.
- Publish SDK 2.5.59 with the updated Wiki configuration description.
- Update native SQLite/RocksDB bindings and runtime/development dependency pins; retain the bounded brace-expansion guard in the vendored dependency.

### Fixed

- Bound chart tick generation for extreme numeric domains and invalid target counts, and honor empty label budgets.
- Release the one-shot Sixel splash on terminal resize and resume ASCII rendering immediately.
- Redact complete structured credential values, extensible Authorization headers and Digest parameters, prefixed/compound key names, URL userinfo and decoded query/fragment credentials while preserving public fields and command boundaries.
- Keep malformed private-key and URI scans bounded; strip additional credential environment aliases and detect hyphenated provider keys, GitHub PATs and private-key headers in the staged secret scan.

## [7.22.1] - 2026-10-03

### Fixed

- Render large execution waterfalls without overflowing the JavaScript argument limit and treat unusable durations as untimed.
- Reject invalid or oversized Sixel raster geometry, handle non-finite terminal resolutions, and stop encoding when the 256 KiB payload budget is reached.
- Bound temporary Sixel palette maps explicitly.

### Changed

- Add a static Sixel startup/exit splash and optional Nerd Font guidance for Windows Terminal.
- Keep sidebar popup links consistently blue and underlined across ChromeAction surfaces.
- Publish SDK 2.5.58.

## [7.22.0] - 2026-10-03

### Fixed

- Redact credentials before clipping activity titles and errors, and cover activity descriptions, detail overviews, related records, and clipboard copies.
- Enforce both line and character limits on activity detail output and place omission markers between the retained head and tail.
- Align DRE waterfall bars and axis ticks to the same time scale.
- Find the bundled node-gyp in Homebrew Node installations when rebuilding the terminal backend.
- Bound brace-pattern and AST nesting in the installed braces dependency to prevent stack exhaustion (GHSA-vfj7-8cjw-p6xm).

### Changed

- Add an activity history browser with grouped views, filters, full entry details, and conversation navigation.
- Lead DRE dashboards with an evidence chain, workspace ledger, and execution waterfall.
- Expand the offline Wiki viewer with Arc and Treemap views, an Explore tree, view explanations, and an opt-in idle tour.
- Improve opening and ending scene rendering and South Korean flag geometry.
- Refresh the upstream model catalog and publish SDK 2.5.57.

## [7.21.4] - 2026-10-01

### Fixed

- Redact complete curl cookie arguments, including attached short options, concatenated shell quotes, escaped quotes, and complex expansions, before persisting tool inputs and logs.
- Keep wiki map drags from selecting text, sticking after cancellation, or clearing an existing node pin on an outside drop.
- Track the newly dispatched installation smoke workflow instead of accepting an older successful run.
- Propose validated model catalog updates through one reviewable pull request instead of failing scheduled CI on ordinary upstream data changes.

### Changed

- Refresh the upstream model catalog snapshot.
- Publish SDK 2.5.56.

## [7.21.3] - 2026-10-01

### Fixed

- Redact repeated, nested-quote, folded, and flag-form cookie credentials without leaking later values.
- Detect destructive commands passed through `env -S` and keep saved bash permissions scoped to approved subcommands.
- Decode concatenated shell quotes and escaped paths before static path checks.
- Prevent wiki build-lock races and sanitize generated manifest text and symbol collections.
- Report wiki graph snapshot failures separately from background maintenance failures.

### Changed

- Improve wiki map zooming, resting edges, page labels, and source colors.
- Publish SDK 2.5.55.

## [7.21.2] - 2026-10-01

### Fixed

- Redact every Cookie and combined Set-Cookie credential value in persisted tool inputs, logs, and evidence, including quoted and malformed values.
- Recover interrupted foreground sessions and pending steering safely after backend restarts.
- Enforce goal budgets after accepted tool requests settle, allowing only the terminal wrap-up request.
- Update Hono to a patched security release.

### Changed

- Publish SDK 2.5.54 with the refreshed session event contract.

## [7.21.1] - 2026-09-30

### Fixed

- Count distinct parent follow-up turns while waiting for background tasks, so multiple assistant messages in one tool loop do not hit the ten-turn limit prematurely.
- Preserve immediate explicit Wiki refreshes when foreground activity invalidates a queued check.

## [7.21.0] - 2026-09-29

### Fixed

- Keep scheduled-task outcomes idempotent so late callbacks cannot cancel a failed one-time task's retry or overwrite a successful result.
- Restore symbol-node layout and multiline detail rendering in the Wiki evidence viewer.
- Harden scheduled-task deadlines, restart recovery, overlap handling, and one-time retry behavior.
- Fix Windows ARM PTY rebuilding on Visual Studio 2026 and Wiki generation timeouts on reasoning models.
- Update IP address classification and HTTP client dependencies to patched security releases.

### Added

- Add a reusable Wiki evidence viewer with source-backed symbol and import relationships, search navigation, and idle maintenance from the TUI.
- Show durable recap previews in the session picker with one bounded automatic retry.
- Add workflow routine deletion and scheduled-task bulk cleanup.

### Changed

- Improve graph-context coverage and terminal scene rendering.
- Publish SDK 2.5.52 alongside AX Code 7.21.0.

## [7.20.9] - 2026-09-26

### Fixed

- Stabilize transcript streaming and completed-message rendering.
- Improve file-edit previews and keep live shell output showing the newest text.

### Changed

- Prepare AX Code 7.20.9 and SDK 2.5.51.

## [7.20.8] - 2026-09-25

### Changed

- Prepare AX Code 7.20.8 and SDK 2.5.50.

## [7.20.7] - 2026-09-25

### Fixed

- Preserve a goal's assurance setting when replacing it while its old plan artifacts are being removed.
- Redact credential-named Error fields in text and JSON logs, even when the error message has no recognizable credential pattern.
- Report partial parallel-task results when a member fails before creating its session, and enforce the bounded swarm deadline for queued work.
- Keep goal assurance state and artifact cleanup consistent across creation, replacement, and resume.

### Changed

- Make goal assurance opt-in and show its state in goal responses.
- Bound and redact log entries at the writer boundary.
- Publish SDK 2.5.49 alongside AX Code 7.20.7.

## [7.20.6] - 2026-09-25

### Changed

- Prepare AX Code 7.20.6 and SDK 2.5.48.

## [7.20.5] - 2026-09-24

### Fixed

- Discard expired or catalog-invalidated context-window evidence before updating calibration, including its obsolete success floor.
- Ignore missing, negative, or non-finite overflow token measurements instead of disabling automatic compaction or recording invalid window bounds.
- Keep completion clamps within the effective observed window, preserve the compaction sentinel below the output floor, and align token anchors with rendered request messages.
- Allow valid small model output limits without entering an unavoidable compaction loop, and reject invalid non-finite output ceilings.
- Prevent token-ledger drift feedback and stale calibration refresh from inflating or pinning token budgets.

### Changed

- Allow users to supersede a session goal explicitly with `/goal replace`, including recovery from failed goal-plan creation.
- Show the full API-cloud provider catalog in `/connect`, ordered with suggested providers first.
- Publish SDK 2.5.47 alongside AX Code 7.20.5.

## [7.20.4] - 2026-09-24

### Fixed

- Keep measured token anchors isolated to the active provider/model route after switching models.
- Clear observed-window success floors when resetting calibration, and persist boundary estimates only after two overflow confirmations.
- Harden queued follow-ups, scheduled tasks, restart recovery, and upstream stream-error retry classification.
- Record cancelled compaction as aborted and resolve retired DeepSeek Flash IDs for small-model calls.

### Added

- Add a headless goal CLI with resume support and wall-clock time budgets.
- Track provider-reported input tokens alongside estimates, calibrate observed context windows, and clamp completion budgets against remaining capacity.
- Add an idle countdown for interactive one-time permission approval.

### Changed

- Publish SDK 2.5.46 alongside AX Code 7.20.4.
- Bundle signed AX Engine 7.5.7 on Apple Silicon Macs and require verified 7.5.7 or newer runtimes, rejecting prereleases below that floor.

- Refresh the Fuji Mountain TUI animation with a sunset day scene, reflective water, deterministic falling petals, and a new left-facing shinkansen. Timing, layout, and text/pixel fallback contracts are unchanged.
- Render Fuji Mountain HD frames with freeform painting driven by the shared scene model instead of glyph rasterization. Bench and Mahjong keep the stroke-glyph path.

## [7.20.3] - 2026-09-22

### Changed

- Prepare AX Code 7.20.3 and SDK 2.5.45.
- Bundle signed AX Engine 7.5.6 on Apple Silicon Macs and require a verified 7.5.6 or newer runtime for configured, PATH, managed, and bundled selection.

- Add provider concurrency admission and extended retries for shared gateway limits.
- Improve scheduled-session navigation and busy-session follow-up visibility.

### Fixed

- Reject cancelled provider admission even with custom abort reasons or a cancellation racing FIFO handoff, releasing any acquired slots and leases.
- Prevent a late heartbeat from recreating a released provider lease and delaying subsequent requests.
- Keep release-side engine downloads and smoke checks aligned with the managed engine version and archive hash.
- Wait for provider concurrency retries without premature slot disposal or infinite retry loops.

## [7.20.2] - 2026-09-22

### Changed

- Prepare AX Code 7.20.2 and SDK 2.5.44.

### Added

- Provide structured terminal results, bounded execution, steering flags, and additional machine-readable commands for headless callers.

### Fixed

- Preserve completed run outcomes when shutdown signals arrive during cleanup, and avoid duplicate server aborts or incorrect exit codes when cancellation races a timeout.
- Enforce shell write-target and network permissions, monitor command deny rules, and MCP grant boundaries.
- Handle headless subagent permission denials, deduplicate tool accounting, and keep interactive-only tools disabled on resumed runs.
- Share session tree indexes and avoid repeatedly serializing streaming transcript parts.

## [7.20.1] - 2026-09-22

### Changed

- Prepare AX Code 7.20.1 and SDK 2.5.43.
- Bundle signed AX Engine 7.5.5 on Apple Silicon Macs and require a verified 7.5.5 or newer runtime for configured, PATH, managed, and bundled selection.

### Fixed

- Bound cached session subtrees by both entry count and total retained node references.

- Parse explicit AX Engine version lines from stdout or stderr without treating startup diagnostics or unrelated tool versions as the engine version.
- Preserve case-only patch renames, count overwritten destination lines, and keep coding and verification requests out of compact response-only turns.
- Preserve interrupted follow-ups as paused, guard queue retry races, and keep retry jitter above enforced delay floors.
- Maintain transcript byte totals and reduce repeated TUI transcript, sidebar, footer, and navigation work.
- Preserve todo cancellation reasons and improve session top-bar and goal-plan display.

## [7.20.0] - 2026-09-21

### Changed

- Prepare AX Code 7.20.0 and SDK 2.5.42.
- Bundle signed AX Engine 7.5.4 on Apple Silicon Macs and use the same verified archive for managed installs.

### Fixed

- Verify managed AX Engine installs with the native doctor identity when `--version` is unsupported, and reject mismatched runtime versions.
- Read an AX Engine `doctor --json` install version even when doctor exits non-zero, and let `mtpPolicy: disabled` turn MTP off when the binary version cannot be established.
- Advertise tool calling on the Tiel and Cyber-Tiel catalogs so a missing live model card does not drop every tool. A live `/v1/models` card still overrides the catalog.
- Accept `provider.ax-engine.options.contextTokens` / `maxOutputTokens` and `AX_ENGINE_CONTEXT_TOKENS` / `AX_ENGINE_MAX_OUTPUT_TOKENS`. Overrides only narrow the catalog window, stay on the 1,024-token prefix grid, and cannot be raised by a larger live model card. Warn when configured options shadow `AX_ENGINE_BIN` or `AX_ENGINE_HOST`.
- Attach the AX Engine server log excerpt and process status when a local stream closes with `terminated`.
- Add the GitHub issue forms linked from `CONTRIBUTING.md`.

## [7.19.6] - 2026-09-21

### Changed

- Prepare AX Code 7.19.6 and SDK 2.5.41.

### Added

- Add a right-click Copy/Paste menu and turn preview cards on the transcript timeline.

### Fixed

- Recognize Git exit-status assertions by their actual subcommand and option tokens. Accept quiet ref verification
  while rejecting assertion-like filter/path arguments and Git failures masked by observation-only shell chains.
- Discard pending context-menu clipboard pastes and deferred submission when the prompt loses focus.
- Prepare verified TUI native dependencies before CI smoke tests, with bounded retries for transient downloads.

## [7.19.5] - 2026-09-21

### Changed

- Prepare AX Code 7.19.5 and SDK 2.5.40.

### Changed

- Bundle signed AX Engine 7.5.3 on Apple Silicon Macs. Automatic runtime selection requires the Tiel-compatible
  7.5.0 floor and skips stale or unverified PATH engines and stale managed overlays.
- Group CLI commands by purpose and unify machine-readable status and report flags.

### Fixed

- Preserve AX Engine resident identity and prefix-cache geometry, cache successful version probes, and cancel
  abandoned model streams before recovery requests.
- Bound local read-only synthesis and tool-protocol recovery while preserving the engine tool schema contract.
- Reject lossy validation pipelines inside subshells and command groups, including Rust and Go lint checks.
- Resolve event-log symlinks and missing parent paths before enforcing workspace containment; refuse dangling
  symlinks and avoid following a substituted leaf when opening the log.

## [7.19.4] - 2026-09-20

### Changed

- Prepare AX Code 7.19.4 and SDK 2.5.39.

### Changed

- Retire Qoder CLI (`qoder-cli`), Kimi Code CLI (`kimi-cli`), and MiniMax Code CLI (`minimax-cli`) as bundled CLI providers. MiniMax Token Plan API providers are unchanged.
- Darwin-arm64 releases include a self-contained AX Engine sidecar. Homebrew is no longer required for local inference
  on a clean Mac; `ax-code providers ax-engine install` is the overlay/updater.

### Fixed

- Verify Developer ID signatures when staging the bundled AX Engine runtime, and strip Gatekeeper quarantine from the
  sidecar so the first local serve is not killed.

## [7.19.3] - 2026-09-19

### Changed

- Publish the paired SDK 2.5.38.
- Managed AX Engine defaults to `required` MTP, uses model-aware Qwen speculation, preserves project instructions on
  compact turns, and restores prefix reuse across tool turns.
- Bump `google/osv-scanner-action` to 2.6.0 and `actions/setup-dotnet` to v6.

### Fixed

- Reject two exact `edit` matches on the same line instead of replacing the first after native ambiguity.
- Resolve AX Engine speculation and exact-MTP fingerprints from `apiModelID`, matching spawn args and prefix geometry.
- Observe managed AX Engine status and capability with the same saved API key used at launch, and refuse
  non-loopback `/metrics` URLs.

## [7.19.2] - 2026-09-18

### Changed

- Publish the paired SDK 2.5.37.
- Consume AX TUI 1.0.1 and 1.0.2.
- Open a draft GitHub release after Release validate so maintainers can see the new tag on the Releases page before
  signed assets are published. Public Latest still changes only after publish.

### Fixed

- Patch and edit: preserve trailing blank lines and CRLF on update and Add-File, keep unprefixed Add-File lines, key
  move+update by source path, append chunks at the correct position, and tighten replace ambiguity, JSX, and
  brace-depth handling.
- Config and commands: honor `ax-code.jsonc` vs `.json` precedence, nested `.ax-code` directories, `{env:}`/`{file:}`
  substitution, and stop `.ax-code/commands/*.md` from overriding protected builtins.
- Shell, glob, and browser tools: keep backslashes inside quotes, fix glob truncation ordering, and treat falsy-zero
  scroll/`waitFor` values as valid.
- Telemetry and ACP: pair OTLP steps across provider retries, keep gRPC `message.part.updated` subscriptions, fix SSE
  reconnect backoff, and page ACP results correctly.
- Planner, memory, and headless: stop `maxParallelPhases <= 0` from hanging, keep nested replan failure counts
  accurate, raise the session floor when a projected message is removed, and deliver `server.resync_required` to
  session-scoped gRPC subscribers.
- Point generated GitHub Action workflows at `packages/integration-github@main` instead of a nonexistent `github`
  path and an invalid `@latest` ref.
- Hash hyphenated MCP `X-Api-Key` headers as presence-only in the trust fingerprint, and delete native-index
  `code_file` rows on `deleteFile` so list/get cannot return removed paths.

## [7.19.1] - 2026-09-18

### Changed

- Publish the paired SDK 2.5.35.
- Ignore `ax-code.json` and `session-ses_*.md` dumps in any directory, and fail pre-commit plus repo-structure if they
  are force-added. Historical SessionID false positives stay in git history; they are not credentials.

### Fixed

- Localize the fixed-file question command title and AX Trust category so TUI locale checks pass.
- Refresh the bundled models snapshot.
- Escape all regex metacharacters when building the goal-bughunt forbidden-path list.
- Prefer a nonempty `cmd` alias when bash `command` is blank, both at execute parse and persistence redaction.
- Redact inline credentials in persisted `monitor` commands and `bash_input` stdin, including quoted `KEY="value"`
  assignments and assignments after `&&`, `|`, or `(`.
- Map invalid fixed-context file paths (`ENOTDIR`, `ENAMETOOLONG`, null bytes) to 400-class errors instead of 500.

## [7.19.0] - 2026-09-18

### Added

- Add `ax-code ask` for AX Trust fixed-context questions over selected files, with cache status and no retry or model
  fallback.
- Accept `cmd` as a compatibility alias for the `bash` tool `command` parameter without advertising it in the schema.
- Fill Fuji day/night sky as a vertical gradient in pixel output, and fill mountain, snow, and blossom interiors.

### Changed

- Publish the paired SDK 2.5.34.
- Hide `/ov`, `/ev`, and animation preview slash names from the command palette while keeping the commands available.
- Store Windows signing audit records as `PSCustomObject` items in a `List` so PowerShell 5.1 still reports
  `node/bin/node.exe`.

### Fixed

- Derive Windows signing relative paths from `GetFullPath` instead of `$Root.Length + 1`.
- Reject non-AX-Trust providers and in-flight cancellation for `ax-code ask` before opening transport.
- Report a fixed-context error when a selected file does not exist, instead of an unwrapped `ENOENT`.
- Convert Ctrl+C during fixed-context file reads into the same cancelled/timed-out error as transport abort.
- Redact and canonicalize bash `cmd` aliases before persisting tool input, so credentials are not stored unredacted.

## [7.18.9] - 2026-09-18

### Added

- Guard against launching ax-code in an overly broad directory (home, Desktop, Downloads, Documents, filesystem root,
  or a very large top-level listing). Interactive sessions can confirm once; non-interactive runs refuse unless
  `AX_CODE_ALLOW_BROAD_DIR` is set.
- Opt-in structured output schema on `task` and `task_parallel`. Invalid schemas fail at the tool boundary before a
  child session starts; captured values are returned as `structured` and echoed in a `<task_structured_output>` block.
- Opt-in `tui.mouse` setting to keep terminal mouse capture for selection.

### Changed

- Publish the paired SDK 2.5.33.
- Deduplicate identical bounded `read` / `grep` / `glob` tool evidence in a single model request, keeping the first
  full copy and a pointer to it.
- Strip `reasoning_content` for gpt-oss on any Groq-compatible openai-compatible gateway, not only the first-party
  Groq provider ID.
- Unify local-only path guards so every agent-instruction filename is covered.

### Fixed

- Directory-scope trust cache errors no longer crash CLI startup; malformed global `directoryScope` values are
  sanitized instead of flagging every directory.
- Empty `extraDenylist` strings no longer treat the current directory as denylisted.
- Headless `--event-log` paths must stay inside the caller's working directory, using `Filesystem.contains` instead of
  a prefix `startsWith` check, and realpath the parent so a symlink directory cannot smuggle the file out.
- Skip LSP prewarm on a filesystem root, matching File.scan and auto-index.
- Directory-scope trust write failures no longer crash CLI startup after the user confirms a broad directory.
- Honor comments and trailing commas in global `ax-code.jsonc` when reading `directoryScope`.
- Escape `<` in structured subagent output so a child cannot close the parent delimiter.

## [7.18.8] - 2026-09-17

### Changed

- Publish the paired SDK 2.5.32.
- Skip snapshot staging when the workspace is the home directory, so launching from `$HOME` no longer walks nested
  incomplete git repos and abort the prompt.
- Harden Windows release signing and installed-runtime integrity verification.
- Give Windows ARM PowerShell installer tests a 60s spawn budget and a 120s Vitest timeout.

### Fixed

- Forward POSIX `file://` attachment paths to the goal writer on Windows instead of dropping them as unavailable.
- Do not treat `file://` URLs with a remote host as local attachment paths.
- Keep PostToolUse hook feedback, including truncation markers, within the 8,000-character budget.
- Do not abort a turn after a steering correction is already committed if a later notification fails.
- Inject `steerSafely` into the revert-history keyboard-handler source-slice test so the steer branch is actually
  evaluated.
- Compute Windows installer SHA-256 with .NET so integrity checks work when `Get-FileHash` is not loaded.
- Keep Windows runtime-integrity fixtures and Authenticode test doubles visible to `sign-windows-runtime.ps1`.
- Build integrity-fixture relative paths without `$Source.Length + 1`, which truncated `source bundle` paths.

## [7.18.7] - 2026-09-17

### Added

- `PostToolUse` lifecycle hooks can hand bounded feedback back to the model: legacy stdout, Claude Code
  `additionalContext`, block reasons, and exit-2 stderr are appended to the tool result in a `<hook_feedback>` block.
- `PreToolUse` hooks that answer `permissionDecision: "ask"` now open an interactive-only `hook` permission prompt
  instead of blocking; the nested Claude Code `hookSpecificOutput` decision shape is accepted.
- New observation-only `PostToolUseFailure` lifecycle event.
- Send-now steering from the TUI composer (`ctrl+s`, keybind `input_submit_steer`): a text draft is admitted into the
  running turn at its next step boundary while plain submits keep using the durable follow-up queue.
- Subagent status rows show `Waiting for approval` and sort first while a child is parked on a permission or question
  prompt, instead of reading as stale.

### Changed

- Publish the paired SDK 2.5.31.
- Parallel tool calls emitted in one assistant message run through a session-scoped reader/writer gate: read-only
  tools overlap, while file edits, `bash`, MCP tools, and batches with non-concurrency-safe children run alone in
  arrival order.
- A steering correction admitted while a generation is completing extends the run by one iteration instead of being
  rejected as `generation_ended_before_application`.
- `task_parallel` fires `SubagentStop` for every child and cancels already-started siblings when a child fails before
  its session exists, instead of leaving them running as orphans.

### Fixed

- `multiedit` now appends LSP errors for the changed files to the model-visible result, matching `edit`, `write`, and
  `apply_patch`.
- Aborting a tool after it acquired the session write gate no longer leaks the exclusive lane.
- `task_parallel` cancels started siblings as soon as a child fails before its session exists, and still fires
  `SubagentStop` for every child that started.
- Put `task` and `task_parallel` on the exclusive write-gate lane so parallel subagents cannot interleave with parent
  file edits.

## [7.18.6] - 2026-09-17

### Changed

- Publish the paired SDK 2.5.30.
- Skip native evidence rebuilds on main and dev pushes that do not touch crates or addon inputs, matching pull requests.

### Fixed

- Keep TodoWrite status live during delegated tasks for every prompt family.
- Point oversized CLI argv errors at MiniMax Code CLI and Qoder CLI as stdin-capable alternatives.

## [7.18.5] - 2026-09-17

### Added

- Index Go, Python, Rust, Java, and Ruby symbols through the native tree-sitter parser when LSP returns none.
- Add a Ruby on Rails skill for Zeitwerk, tests, and bundle conventions without booting the Rails process.
- Add Muse Code CLI (`muse-cli`) as a bundled CLI provider.
- Add MiniMax Code CLI (`minimax-cli`) as a bundled CLI provider.
- Restore Qoder CLI (`qoder-cli`) as a bundled CLI provider.
- Add Italian language support for the TUI and conversation preferences.

### Changed

- Publish the paired SDK 2.5.29.
- Consume AX TUI 0.1.6, including the longer stdin escape-sequence timeout that stops mid-sequence terminal replies from being typed into the prompt.
- Group CJK languages first in the language picker and sort remaining locales by English names.

### Fixed

- Spawn Shopify `ruby-lsp` for Ruby instead of RuboCop, and keep it out of startup prewarm.
- Recover reasoning-only completions and expire loop checkpoints.
- Pass each CLI provider's workspace flag through the connect probe so Muse `--trust-workspace` is paired with `--workspace`.
- Stream MiniMax Code CLI assistant deltas without replaying the consolidated `item.completed` text.
- Treat Qoder nested authentication errors as login failures and ignore non-JSON stream banners.
- Wait past AX TUI 0.1.6's 100ms Escape timeout before asserting locale-picker dismiss.
- Keep plugin auth hooks from treating restored Qoder CLI as a retired provider.
- Refresh the bundled models snapshot.

## [7.18.4] - 2026-09-17

### Changed

- Publish signed installation and update downloads at `download.ax-code.com`, independent of source repository visibility.
- Move Homebrew and Winget package downloads to the verified R2 release mirror.
- Publish the paired SDK 2.5.28.
- Reduce bundled runtime payload and bound native scan and LSP work.
- Enable advanced rendering for direct Windows Terminal and VTE sessions.
- Stabilize source-runner compile caching and probe identity.

- Move `/navigation` and width controls onto the session rail, and tighten chrome width presets.

## [7.18.3] - 2026-09-16

### Changed

- Publish the paired SDK 2.5.27.
- Ship index-core, diff, and parser native addons in the curl runtime instead of empty package shells that fell back to TypeScript.

### Fixed

- Auto-switch from plan mode to Dev when the user approves or asks to start implementing, and always expose `plan_exit` so the plan agent can request that handoff.
- Restore Node 26 TUI startup by initializing subagent footer status before the layout memo that reads it.
- Keep the busy prompt interrupt hint on one line when the footer is crowded.
- Activate Windows runtime upgrades into isolated generation directories so file locks from running sessions no longer block installation.
- Serialize snapshot operations across directory instances, retain session-referenced snapshot trees during cleanup, and mark TUI bootstrap incomplete when core requests fail.
- Reject Windows POSIX-shell redirects to reserved names such as `nul` before they create snapshot-incompatible files.
- Keep goal receipts current after multi-file edits and complete remaining goal-mode verification gaps.
- Clear the Fuji train's left-edge trail before the cycle wraps.
- Resolve shell in AX Engine registry tool descriptions.

## [7.18.2] - 2026-09-15

### Changed

- Publish the paired SDK 2.5.26.
- Auto-enable the advanced TUI profile on Ghostty unless `AX_CODE_TUI_ADVANCED_TERMINAL` is set. Explicit `0`/`false` still opts out.
- Render Digital Code pixel rain with the neon purple/blue palette, a 1280×720 transfer cap, and image deletion before the overlay returns the working screen.

### Fixed

- Recover snapshot initialization after an interrupted attempt leaves an empty store directory, report Git initialization failures directly, and retain SHA-1 snapshot identifiers when Git defaults to SHA-256.
- Enable exact-byte undo and redo in non-Git projects while preserving explicit snapshot disablement and ignore rules.
- Rebuild the pixel rain when only the travel direction changes, keep the left-facing Fuji train moving nose-first, and render a frame instead of throwing when a rain cell is blank.
- Stop the ending/exit animation when a dialog opens during its playback, so an asynchronously opened dialog is no longer left hidden behind the input-capturing overlay.
- Refuse a manual animation preview while another overlay is already playing, instead of stacking two full-screen overlays.

## [7.18.1] - 2026-09-15

### Changed

- Publish the paired SDK 2.5.25.
- Add reactive localization for eight more languages and improve session navigation, actions, and transcript timelines.
- Rename the TUI animation and its theme to Digital Code, preserving existing preferences. Render the rain and startup logo in randomly selected neon purple and blue.
- Restrict managed AX Engine model selection to Qwen3.8 27B AXQ 6-bit MTP.

### Fixed

- Reject failed snapshot content reads instead of displaying empty contents, enforce content limits for literal Git pathspec filenames, and drain active parallel reads before releasing operation ownership.
- Preserve gateway tool thought signatures when replaying compatible-provider messages.
- Preserve grep result fidelity, cancellation, context attribution, and bounded output.
- Avoid false output-loop detection for generated code while checking large stream chunks consistently.

## [7.18.0] - 2026-09-15

### Changed

- Publish the paired SDK 2.5.24.
- Upgrade the TypeScript compiler and language service to native v7, and consume AX TUI 0.1.5.
- Offer 20/24/28/30/32/36/40-column session chrome widths, default the left navigation rail to 28 columns and the right sidebar to 32, and place the navigation Width action beside `/navigation`.
- Restrict managed AX Engine model selection to Qwen3.8 27B AXQ.

### Fixed

- Reuse child verification results within each signed archive operation to prevent exponential repeated validation while still detecting later content changes.
- Reject FIFO inputs promptly when fingerprinting source, reading runtime records or model metadata, and retiring promoted skills.
- Preserve fresh TypeScript diagnostics across serialized snapshot replacements, propagate queued failures, and reclaim idle language servers.
- Improve goal planning, recovery, revision checks, and headless completion; preserve accurate read-to-write timestamps.
- Preserve DeepSeek reasoning history and required-tool compatibility, improve current model family defaults, and retain AX Trust aliases after authoritative discovery.
- Close scheduled execution and queue ownership races, and prevent shell permission prefix over-grants.
- Keep TUI bootstrap incomplete when every core request fails, load the Windows console guard through Node FFI, and pin Windows self-upgrades to versioned installer digests.

## [7.17.10] - 2026-09-14

### Changed

- Publish the paired SDK 2.5.23.

### Fixed

- Keep MCP server removal within the selected project or global configuration, reject malformed configuration, and report missing server names accurately.
- Preserve retained JSON diagnostics when their empty text logs have been pruned, honor zero log retention, and count only successful file deletions.

## [7.17.9] - 2026-09-14

### Changed

- Publish the paired SDK 2.5.22.
- Add a randomized falling wordmark after opening rain, tune the rain animation, and play a reverse rain animation for explicit exits.
- List `/exit` in the slash menu and show a clickable `/sidebar` entry when the session sidebar is collapsed.

### Fixed

- Interrupt exit animations on shutdown signals, failures, or component removal, and bound stalled animation waits so terminal and backend cleanup can finish.
- Keep renderer and backend cleanup single-use under reentrant exit requests, release the backend after terminal cleanup failures, and preserve unsuccessful exit status.
- Capture ending-video keyboard, key-release, and paste events before existing shortcuts and focused inputs, including when a selection is present.
- Cancel startup rain and logo playback when exiting so late startup readiness and task completion cannot start another opening overlay.

## [7.17.8] - 2026-09-14

### Changed

- Publish the paired SDK 2.5.21.
- Reduce repeated read, grep, and glob output in model requests while preserving complete evidence and tool execution.

### Fixed

- Resolve native glob results against the requested search directory so existing files remain visible when searching another project or a nested directory.
- Make native filesystem tests compare Windows paths correctly and keep evidence-cache test fixtures compatible with the Node caller's path format.
- Preserve per-request isolation, network and tool restrictions across autonomous continuations, compaction replay, command summaries, shell turns, and background result handoffs. Retain system instructions, structured output, and reasoning settings when continuing the same request.
- Carry parent isolation, disabled tools, and session-level permission denials into foreground, background, parallel, and resumed subagents without inheriting tool grants or overwriting persistent child restrictions.
- Reject subagent results that arrive after cancellation and prevent cancelled tasks from starting finalization calls.
- Preserve response settings on in-flight steering and background task control messages, skip compaction markers when recovering handoff settings, and hide unusable background controls from parallel subagents.
- Keep primary-agent-only tools denied in persistent child permissions, require an unambiguous Yes before leaving plan mode, and give debug tool runs a valid user-message parent.
- Keep synthetic agent-loop wrap-up prompts out of the visible transcript.
- Populate AX Trust GLM model cards from their first-party catalog identities.

## [7.16.6] - 2026-09-14

### Changed

- Prepare AX Code 7.16.6 and SDK 2.5.19.

- Align the left session navigation rail and compact Sessions bar with the right sidebar: carded Project and Across workspaces sections, subtler dividers, padded pending chips, and muted cached-state copy.
- Default the left navigation rail to 30 columns (24/30/36 still selectable), slim the right session sidebar by four columns, and use `/navigation` and `/sidebar` for the same hide action. The sidebar footer shows `/sidebar` without a Sidebar prefix.
- Make `/sidebar` hide the right session sidebar on click, and highlight Details, Width, Clear, `/navigation`, and `/sidebar` on hover.
- Hide the default Agent work-mode chip. Choose Council or Arena from `/work-mode`; the footer chip appears only while armed and click returns to Agent.
- Update the multi-model routing example so the session default is DeepSeek Flash when that SKU exists, with DeepSeek V4 Pro on reasoning agents, and pin connected provider IDs instead of Qwen 3.8 Max on a disabled plan provider.
- Prefer DeepSeek Flash as a connected custom/AX Trust provider's default model when that SKU is listed.
- Reorder the implicit session default SKU chain to deepseek-flash, glm-5.3-flash, qwen3.8-flash, MiniMax-M3, grok-4.6, claude-sonnet-5, gpt-6, gemini-3.8-flash, then qwen3.8-27b.
- Give the right session sidebar a Width control matching the left rail, with shared 20/24/30/36/40-column presets. Navigation defaults to 30 columns and the sidebar defaults to 36.
- Add Clear on the left session navigation rail (`/navigation-clear`) to hide historical rows from that list without deleting sessions; `/sessions` still resumes them. Clearing asks for confirmation first.

## [7.16.5] - 2026-09-13

### Changed

- Prepare AX Code 7.16.5 and SDK 2.5.18.

### Fixed

- Keep weekly schedules active across missing daylight-saving occurrences and preserve local daily/weekly wall-clock times instead of normalizing them into a different hour.
- Release scheduled-task admission locks before awaiting the full run so successor requests can observe pending timeout cancellation instead of hanging.

## [7.16.4] - 2026-09-13

### Added

- Play the Digital Code overlay once when the TUI starts, on by default and disabled with the "Digital Code on startup" command toggle; it still honors `animations_enabled` and the compiled-runtime policy.

### Changed

- Require Node.js 26 across the repo, SDK, and JSR publish manifests (was Node 24).
- Publish the paired SDK 2.5.17 runtime contracts.
- Add project-scoped persistent runtimes and durable follow-up queue controls, with unified session navigation.

### Fixed

- Isolate branded Node executable copies from the installed runtime to prevent hardlink aliasing and cache edits from affecting it.
- Preserve main-module identity, script arguments, and child/worker isolation when the Node FFI runner launches generic scripts.
- Keep historical AX Engine artifact metadata readable offline after provider catalog changes, without allowing excluded models to activate.
- Prevent parser workers from reinitializing the Node TUI CLI through inherited preloads.
- Correct scheduled-task timeout completion, bash path preflight, and Council cancellation handling.

- Build the workspace SDK before `pnpm dev` and `pnpm cli` so a fresh checkout can run the TUI from source without a manual `pnpm --dir packages/sdk/js run build`.
- Launch the source-mode TUI on Windows by gating the in-place `process.execve` on the platform instead of feature detection: Node 26 defines `process.execve` on Windows but calling it throws `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`.
- Pass the TUI backend's solid-loader `--import` as a `file://` URL so Windows source mode can spawn the backend; Node's ESM loader rejects a bare `C:\…` path with `ERR_UNSUPPORTED_ESM_URL_SCHEME`.
- Give Node source (`node-source`) TUI backends a 90s readiness budget so a slow cold tsx transpile does not trip the packaged-runtime 10s handshake timeout.

## [7.16.3] - 2026-09-12

### Fixed

- Keep provider error bodies out of the local ensemble ledger, and enforce its retention cap in UTF-8 bytes while discarding incomplete oversized records.

- Keep POSIX TUI process argv at `AX-Code /dev/null [user args]` by moving Node flags and the entry into `NODE_OPTIONS`, so Apple Terminal inactive-tab job titles stay short. Restore the caller's `NODE_OPTIONS` before the CLI graph loads, and record the real entry path for the TUI backend spawn.
- Bound chairman failure labels with the shared fan-out error description so nested SDK messages do not land in the council transcript.
- Pause idle recap when the user types after opening a settled session: the prompt ref is a Solid signal so first-observation recap can subscribe before Prompt mounts.
- Report wiki graph completeness as partial when snippets, relationships, or truncated file reads were omitted, instead of claiming complete coverage.
- Parse ensemble eval fixtures through the shared JSON helper, and keep FanOut `durationMs` in the timeout and concurrency tests.

## [7.16.2] - 2026-09-12

### Added

- Opt-in Digital Code overlay when a scheduled task completes, plus a manual Play Digital Code command.

### Changed

- Auto-approve `external_directory` in autonomous full-access mode so unanalyzable dynamic shell paths no longer prompt on every call when the sandbox is off.

### Fixed

- Arm idle recap on first observation of a settled session and when switching to one, so resume and session navigation get an automatic recap instead of waiting for another idle edge.
- Dismiss the Digital Code overlay if a dialog opens while it is playing.

## [7.16.1] - 2026-09-12

### Changed

- Make scheduled task runs visible: toasts on fire/success/failure/skip, a `/schedule` dialog for status and history, and a notice when an automation run needs approval in another session. A one-time task stays active until a successful run, then retries under the existing backoff instead of vanishing on the first failure.
- Show live Council/Arena availability on the mode chip and block submit when the mode cannot run, instead of silently falling back to a single agent.
- Pregenerate idle recaps during the quiet window, keep the banner while typing, and wait until the whole session tree has settled.
- Tighten TUI chrome to theme tokens, a shared 100ms pulse, CJK-safe ASCII gauges, a copyable sidebar session id, and a cycling AX-CODE busy indicator.

### Fixed

- Stop scheduled automation from creating a session and starting a prompt after the queue item has already timed out or been cancelled.

## [7.16.0] - 2026-09-12

### Changed

- Upgrade ax-tui to 0.1.4.
- Compact the goal planner rail: a single active child stays on one row, and the chip says Planning goal while the plan writer runs instead of Goal paused.
- Bound alternating failed-mutation loops with `autonomy.stall.failed_mutation_attempts` (default 30) and expose `autonomy.stall.max_consecutive_errors` (default 3) through `/limits` and the autonomous guide.

### Fixed

- Expand bash `~` paths against the spawn `HOME` (including plugin `shell.env` overrides) so tilde admission matches the shell that will run.
- Canonicalize new-file destinations through the closest existing ancestor so a workspace symlink that points outside the project requires an external-directory prompt instead of writing silently.
- Locate nested `sh -c` payloads by decoded value in raw argument space so quote-sensitive wrappers cannot scan the wrapper instead of the inner command.
- Decode static POSIX shell words before nested command admission, including concatenated quotes and quoted `-c`.
- Require interactive admission for unresolved Git config destinations (`--global`, `--system`, inherited `GIT_CONFIG`, gitfiles) and honor `metadata.requireInteractive` on every approval path.
- Guard executable Git configuration families and quoted inner-shell config writes.
- Parse attached `-f` destinations, modern `git config set`, section mutation, and global location flags without treating flag-like values as scopes.
- Align TUI persistent permission choices with backend interaction policy so Always is not offered for interactive-only requests.
- Wait for timeout settlement before admitting queued successors, and keep workflow cleanup in one parallel slot.
- Fix synchronous Windows bash process-tree cleanup.
- Preserve UTF-8 across foreground stream chunks and mark exact-cap overflow.
- Strip MiniMax `<mm:think>` reasoning from Council JSON fallback before parsing.

## [7.15.12] - 2026-09-11

### Fixed

- Record git `-C` and `--git-dir` relocations for `git config` writes so a benign-key write relocated outside the workspace (`git -C <outside> config user.email x`, `git --git-dir=<outside>/.git config ...`) is denied by workspace isolation and the external-directory prompt instead of running silently. Relative `--file` targets now resolve against the `-C` directory, and unresolvable relocation values fall back to the interactive prompt. Workspace-internal config writes are unchanged.

- Record explicit `git config --file` write targets for benign keys so an out-of-workspace write hits workspace isolation and the external-directory prompt instead of running silently. Ordinary `git config user.email` writes to the workspace-internal `.git/config` are unchanged.

## [7.15.11] - 2026-09-11

### Changed

- Give managed AX Engine cold starts 600 seconds to become ready, and keep the setup envelope and lifecycle lock above that so a slow SMB/NFS model load is not cancelled by a shorter sibling deadline.

- Refresh the supported model catalog and keep CLI, TUI and HTTP default-model selection aligned. Preserve explicit model choices and require explicit AX Engine selection.

### Fixed

- Remove real backoff waits from deliberately permanent-failure PowerShell fixtures while asserting the exact delay sequence, ten-attempt limit and preserved recovery files. Native sharing-error tests retain their real delays, preventing the simulated denial case from consuming the Windows ARM64 process deadline.

## [7.15.10] - 2026-09-11

### Added

- Show Council agreement, member status and Arena rankings directly in tool transcripts using their recorded metadata.

### Fixed

- Preserve distinct Council and Arena members whose names become identical after removing provider prefixes or truncating labels. Count unique full identities before limiting displayed rankings.
- Reset the active agent when starting a new chat or deleting the current session, preventing an automatically selected specialist's model from carrying over.
- Preserve explicitly assigned agents in foreground and parallel subtasks, including retry continuations.
- Cover AX Trust Claude cache markers through the OpenAI-compatible request transport with regression tests.

## [7.15.9] - 2026-09-11

### Changed

- Replace the managed local Ornith 1.5 9B selection with Ornith 1.5 35B A3B AXQ 6-bit MTP, keeping the two existing Qwen choices and pinned artifact identities. Historical records remain readable for status and cleanup.

### Fixed

- Apply the Qwen3.8 exact-MTP launch profile consistently to both the stable alias and pinned references to the same repository. Respect environment overrides and restart managed servers when the profile changes.

## [7.15.8] - 2026-09-10

### Fixed

- Preserve literal quotes and Unix backslashes throughout snapshot change detection, undo previews, and batch restoration, preventing existing files from being mistaken for newly added files and deleted.
- Recover older undo boundaries from stored history, preserve streamed state while loading history, and keep unaffected message parts visible after a partial revert. Restore file state when sending after undo.
- Batch snapshot restoration by baseline and limit undo previews to the requested files while retaining failure recovery.
- Preserve MTP sampling defaults and admit long prefixes within the managed AX Engine context contract.
- Account for additional native Windows sharing failures in installer rollback tests without weakening restoration checks.
- Document the exact AX Trust DeepSeek Flash model mapping for custom providers.
- Keep undo-history guard tests aligned with recoverable pagination and prevent AX Engine observation fixtures from terminating their own test workers.

## [7.15.6] - 2026-09-10

### Fixed

- Download public release assets in bounded, retried ranges, verify their complete SHA-256 digests, and reuse verified files. Preserve existing files until replacements pass verification and retain authenticated downloads for private repositories.
- Reserve AX Engine output capacity when enforcing the context limit, distinguish the early compaction threshold from the hard input limit, and omit tool schemas for models without tool-call support.
- Refresh connected AX Trust model catalogs in the background, reject incomplete discovery responses, and retain saved models on discovery failure. Use exact model metadata to fill missing capabilities and limits.
- Remove managed provider configuration and credentials together on disconnect, including orphaned configurations. Keep disabling a provider reversible and fit all five provider actions in short terminal windows.
- Route standalone story requests directly and clarify requested Chinese language variants without rewriting quoted titles, names, or stored user messages.

## [7.15.5] - 2026-09-10

### Fixed

- Retry transient release archive, signature, and signature-tool downloads up to three times on Unix and Windows. Reject HTTP error responses before verification or extraction, and retain signature failures as terminal errors.
- Preserve literal brackets in download paths under Windows PowerShell 5.1 while retaining PowerShell 7 compatibility.
- Restore standard Windows PowerShell modules during self-upgrade and ZIP extraction when AX Code was launched from PowerShell 7 through an intermediate process.
- Enforce AX Engine readiness and overall setup deadlines, cancel abandoned setup, and reject processes that exit during the final readiness handoff.
- Preserve user-selected Hugging Face storage paths in startup diagnostics instead of suggesting an unsolicited model relocation.

## [7.15.4] - 2026-09-10

### Changed

- Limit managed AX Engine local selection to Ornith 1.5 9B AXQ 6-bit MTP, Qwen3.8 27B AXQ 6-bit MTP, and Qwen3-Coder-Next AXQ 6-bit. Keep the existing Qwen aliases and expose Ornith through its pinned Hub artifact.

### Fixed

- Prevent excluded models, configured aliases, and duplicate cached revisions from reappearing in local model selection or bypassing the restriction through prepare, download, or activation commands.
- Keep newly selected bundled model metadata discoverable and resolvable offline when an older cached catalog does not contain the repository.
- Keep a healthy managed AX Engine process resident across session turns, reap failed or cancelled startup processes, and prevent automatic retries from repeating exhausted model startup.
- Update the model-route regression contract and observe concurrent snapshot failures immediately, then verify that completed writes are fully captured.
- Bind release workflow monitoring to the remote tag's commit and exclude earlier runs when creating a candidate, so an older cancelled workflow cannot be mistaken for the new release.

## [7.15.3] - 2026-09-10

### Fixed

- Check that the branded Unix Node runtime starts before executing application work, and fall back to the original runtime if code-signing or dynamic-library admission fails. The bounded probe does not run preload hooks or replay failed application commands.
- Preserve literal shell metacharacters in source checkout paths and caller directories. Windows source launchers disable delayed expansion, escape literal percent signs, initialize UTF-8 before reading paths, and preserve application exit codes.
- Regenerate SDK configuration types for the AX Trust session affinity option.

### Changed

- Send the session affinity header automatically for AX Trust connections, preserving the explicit opt-out and untrusted-project configuration boundaries.

## [7.15.2] - 2026-09-09

### Fixed

- Restore Windows PTY builds with modern SDKs and Node 26 by keeping private ConPTY function types available, overriding inherited LLVM LTO options, and fixing cleanup scopes rejected by MSVC.
- Release ConPTY exit notifications and pipe resources after output drains, allowing Windows PTY clients to terminate naturally.
- Execute the PTY WebSocket upgrade handler so existing terminal sessions can connect, receive output, and send input.
- Require real PTY input, output, resize, and successful exit during release packaging and after installation on every supported platform.
- Use ASCII alternatives for ambiguous-width TUI glyphs and update truncation budgets to prevent layout drift in CJK terminals.
- Preserve failed test-shard exits when no JUnit error was recorded, even if output mentions a harmless interruption.

### Changed

- Report the first complete main CI result without automatically repeating every deterministic test shard.
- Prepare and verify the pinned native TUI dependency before CI workers start, use the isolated cache offline, and retain accurate per-shard diagnostics.

## [7.15.1] - 2026-09-09

### Fixed

- Restore files correctly across partial and full redo, including additions and deletions, while preserving unrelated manual edits.
- Treat snapshot filenames literally during undo and redo. Bracketed route paths and other Git wildcard characters can no longer overwrite matching neighboring files or prevent newly added files from being removed.
- Report each test shard's actual status instead of marking successful shards as failed, and retain process errors even when test assertions pass.

### Changed

- Prepare manifest-verified TUI native dependencies before CI tests and use the verified cache offline during testing.
- Preserve per-shard output, process exit details, and both initial and final test results for release diagnostics.
- Verify file restoration and session state on native Windows x64 and ARM64, including Unicode filenames, CRLF content, and recovery after metadata failures.

## [7.15.0] - 2026-09-09

### Fixed

- Preserve conversation history and coding tools when a continuation is ambiguous or a story request refers to earlier context.
- Prevent intermittent missing-library failures when multiple macOS sessions start together. Runtime caches now keep Node versions separate and publish replacement files atomically; Homebrew uses the shared release launcher.
- Restore UTF-8 input and output code pages when a Windows console is reused, even when an inherited launcher marker claims it is already configured.
- Preserve large session RPC responses split across stdout chunks, with limits applied to each complete frame.

### Changed

- Make AX Engine model readiness cancellable and reduce overhead for explicit, self-contained creative requests.
- Preserve partial creative responses when the model reaches its output limit.
- Combine Windows snapshot path scans while retaining unsupported-path and recovery checks.

## [7.14.11] - 2026-09-09

### Fixed

- Reject deletion of unmanaged directories when Git no longer lists the requested worktree.
- Keep sandbox ownership records until filesystem cleanup succeeds, allowing retries after file locks or partial Git removal.
- Remove sandbox records using their original path spelling so macOS and Windows cleanup does not leave stale entries.
- Reject oversized Council evidence and preflight complete prompts against member limits before inference.
- Verify Wiki freshness against current source hashes and effective discovery configuration; treat unverified sources as navigation only.

### Added

- Add explicit AX Trust session cache affinity and configurable prompt-cache annotations for verified provider routes.
- Exercise worktree cleanup recovery alongside reserved-path snapshot checks in native Windows CI.

## [7.14.10] - 2026-09-09

### Added

- Add independent, default-off controls for context recovery, MCP tool discovery, tail reminders, and read-only tool recipes.
- Add generation-scoped session steering through the runtime and SDK 2.5.12, verified skill candidates, and matched harness evaluation.

### Fixed

- Preserve the current project directory in headless runs and report failed HTTP submissions instead of returning success.
- Use atomic Windows runtime renames to avoid partial replacements, retry short-lived file locks and access-denied errors, and preserve rollback on persistent failures.
- Keep Windows installation checks consistent across candidate and release workflows, accepting native warnings while rejecting failed probes and invalid runtime output.
- Verify the installed Windows backend with a real stdio health request, matching the response identity, version, and bundled runtime mode.
- Keep terminal title and progress control sequences out of redirected output so JSON commands and backend pipes remain parseable.
- Return an empty JSON array when listing sessions in a new or empty project.
- Match skill candidate verification to current source contents and the clean Git revision, rejecting stale or legacy fingerprints.
- Classify experimental harness permissions to avoid unexpected autonomous-mode prompts while preserving explicit denials.
- Make doctor distinguish unavailable process enumeration from zero running instances, recognize Windows runtime command lines, and avoid counting launcher children twice.
- Load effective runtime configuration in doctor and report configured credential presence separately from live authentication.
- Scan all recent log files, recognize structured severity levels, and avoid duplicate or unrelated TUI error reports.

## [7.14.9] - 2026-09-08

### Fixed

- Keep automatic compaction on compatible models when using Codex with a ChatGPT account, and fall back to the session model after an explicit model-compatibility rejection.
- Reset connection-failure tracking after a successful provider step so recovered sessions do not stop prematurely.
- Bound snapshot Git commands and reduce repeated diff work when generating session summaries.
- Restrict Markdown frontmatter to data-only parsing and reject executable language tags.
- Isolate cached skills by source and manifest revision, limit streamed downloads, and prevent remote paths or duplicate destinations from escaping skill boundaries.
- Download skill files containing literal percent signs or fragment characters from the correct URL.
- Retry short-lived Windows file locks when activating or restoring the installed runtime.
- Verify published SDK files and provenance after publication, including recovery from a dropped provenance request.
- Update Hono, js-yaml, and Vitest to address dependency security advisories, and require dependency scanning before CLI or SDK publication.

### Changed

- Honor skill invocation policies consistently across model discovery, direct loading, and explicit user commands; expose the optional policy fields through SDK 2.5.11.
- Remove rotating footer tips from the terminal prompt.
- Improve release notes with clearer descriptions of user-facing changes.

## [7.14.8] - 2026-09-08

### Fixed

- Bound consecutive failing tool turns with recovery checkpoints and an explicit stop.
- Restore the previous Windows runtime when launcher, version, or environment validation fails.
- Preserve Windows launcher exit codes and keep native warnings out of version detection.
- Isolate Unix launcher test branding from the user's runtime cache.

## [7.14.7] - 2026-09-08

### Changed

- Require executed evidence for goal acceptance checks.

### Fixed

- Fix source scope verification and update vulnerable provider utilities.

## [7.14.6] - 2026-09-08

### Changed

- Support explicitly trusted loopback HTTP MCP servers.
- Expose session creation lock contention through the HTTP contract.
- Centralize Figma MCP endpoint constants for repository self-scan.
- Explain AX Trust upstream permission denials with request context.
- Hide the footer gauge during auto-compaction and use ASCII glyphs.

### Fixed

- Fix release scan and Homebrew token fallback.
- Fix oversized prompts in CLI providers.
- Confine loopback MCP OAuth browser redirects to the configured origin.
- Retry session creation through SQLite writer contention.

## [7.14.5] - 2026-09-08

### Changed

- Harden auto-compaction continue marker, decision, and tier reason.
- Harden the DRE graph widget, SSE, and directory validation.
- Harden OAuth pending flows and server error classification.
- Serialize permission rejects and classify all tool permission names.

### Fixed

- Fix DRE graph polling and SDK contract drift.
- Guard the DRE graph poll loop and surface non-OK responses.
- Preserve non-media file parts during compaction overflow replay.
- Fix session durability: shard-route compaction, stamp part updates, and honor terminal retry classification.
- Close bash network-policy bypasses and pin sandbox binary resolution.

## [7.14.4] - 2026-09-08

### Changed

- Update the provider model catalog snapshot.

### Fixed

- Preserve user images during oversized request recovery.

## [7.14.3] - 2026-09-07

### Added

- Add an optional timeout and abort signal to the headless runtime.

### Changed

- Bound runtime caches and scanner findings.
- Improve conversation recap quality and the request lifecycle.
- Scope provider cache generation per directory.
- Bound LLM think-tag parsing and cap pacing cache growth.
- Harden skill discovery fetches and authoring containment.
- Harden provider fetch and CLI subprocess handling.
- Harden ax-wiki manifest, lock, and atomic-write handling.
- Reduce workflow queue queries and harden status recovery.

### Fixed

- Fix macOS terminal title handling.
- Fix private GPU capability discovery.
- Cancel the shell-env child on CLI teardown and drop dead code.
- Guard concurrent AX Engine connection updates.

## [7.14.2] - 2026-09-07

### Changed

- Upgrade ax-tui to 0.1.3.
- Improve runtime stability and speed across subsystems.

### Fixed

- Fix incomplete runtime installations on Unix and Windows.
- Allow slow Windows PowerShell cold starts.
- Keep awaited timeout boundaries alive.
- Retry Windows installer fixture cleanup.

## [7.14.1] - 2026-09-07

### Changed

- Rework the busy terminal-tab indicator (title glyph and animation).
- Skip Node runtime relocation on non-macOS platforms.

### Fixed

- Preserve source TUI PTY ownership.

## [7.14.0] - 2026-09-07

### Changed

- Feed AX Wiki with typed graph evidence and page-scoped semantic fingerprints so updates regenerate only pages whose stable evidence changed.
- Read and hash AX Wiki repository sources through a bounded, deterministic worker pool.

### Fixed

- Preserve legacy AX Wiki generator compatibility while reporting truthful LSP, tree-sitter, empty, and failed evidence states.
- Restore Linux Node 26 source-mode TUI startup by delegating branded-runtime verification and fallback to the shared Node FFI runner.

## [7.13.3] - 2026-09-07

### Fixed

- Preserve the branded Node runtime during cache-version cleanup so TUI backend processes can start reliably.
- Report accurate provider counts in TUI connection categories.

### Changed

- Reduce snapshot overhead and add opt-in coding performance controls, request timing diagnostics, and tool profiles.

## [7.13.2] - 2026-09-06

### Changed

- Refine provider connection setup.

### Fixed

- Fix branded Node runtime detection.
- Repair legacy Node launcher hardlinks.
- Fix AX-Code branding for Homebrew rpath Node.
- Fix terminal tab titles showing `node` and use a static AX-Code label.
- Fix the npm-run-dev terminal job name.

## [7.13.1] - 2026-09-06

### Changed

- Harden release workflow prerequisites.
- Improve autonomous task scope and timing feedback.

### Fixed

- Fix task queue outcomes for stopped sessions.

## [7.13.0] - 2026-09-06

### Added

- Add an opt-in WebMCP bridge with explicit approval for every browser-initiated tool call.

### Changed

- Load the extracted `ax-tui` framework from JSR and keep CI automation independent of Bun.
- Stabilize provider catalog regeneration so upstream object-key ordering does not create snapshot churn.

### Fixed

- Keep AX Engine bearer credentials inside the configured endpoint and reject escaped request targets.
- Validate Hugging Face repository IDs, revisions, and resolved snapshot destinations before AX Engine uses cached models.
- Allow explicitly attached AX Engine endpoints on hosts that cannot run AX Code's managed engine lifecycle.
- Remove release-validation races around task-queue restart recovery.

## [7.12.2] - 2026-09-05

### Changed

- Refactor session writes and reuse batch statements.
- Centralize event streams and optimize queue storage.

### Fixed

- Prevent session write ownership reassignment.

## [7.12.1] - 2026-09-05

### Changed

- Align bus and plugin callback deadlines.
- Type TUI prompt submission controller boundaries.
- Bound plugin lifetimes and harden runtime validation.
- Speed up read-only CLI commands with a slim bootstrap.

### Fixed

- Clear TUI picker search before dismissing dialogs.
- Preserve generated TUI artifacts during formatting.
- Clarify provider fallback output and that `run --format json` emits NDJSON.
- Fix unknown subcommands being treated as a TUI directory argument and add a `--fork` exit-code regression test.

## [7.12.0] - 2026-09-05

### Added

- Add Cloud Operations Mode: six provider-agnostic tools (`ops_plan`, `ops_diff`, `ops_approve`, `ops_apply`, `ops_verify`, `ops_journal`) implementing a plan → approve → apply → verify → audit workflow. Approvals are INTERACTIVE_ONLY and issue a single-use, TTL-bound, plan-hash-bound token that `ops_apply` redeems before executing; `ops_apply` supports read-only before/after snapshot commands, and every step lands in an append-only, hash-chained operation journal that survives session deletion.
- Add the `cloudops` specialist agent for cloud and network-device operations, with an operator guide at `docs/guides/cloud-operations.md`.
- Add seven builtin cloud/network skill packs (AWS, GCP, Cloudflare, DigitalOcean, RunPod, VyOS firewall, Juniper Junos firewall) enforcing read-only-first inventory, plan-before-mutate, rollback recipes, and mandatory commit-confirm discipline for network devices.
- Add MCP server templates for AWS (AWS Labs), GCP (cloud-run-mcp), and DigitalOcean.
- Add cloud-ops strict mode (`ops.strict`, trusted config only): destructive bash commands are hard-denied and mutations must go through the token-gated `ops_apply` path.

### Changed

- Extend the destructive-command classifier to cloud and network mutations: aws/gcloud/az/doctl delete/terminate/remove, `kubectl delete` and `apply --prune`, wrangler delete/rollback, `terraform apply` without a reviewed plan file, SSH remote device commits without commit-confirm, and curl mutations against cloud control-plane APIs.
- Record every approved destructive bash command in the operation journal, chained to the session's active plan or to a per-project unplanned-mutations sentinel plan.
- Redact inline credential assignments (for example `AWS_SECRET_ACCESS_KEY=...`) from persisted bash tool inputs in the event log and message parts.

### Fixed

- Bind Cloud Operations approval tokens to the exact apply command, snapshot command, and working directory; reject command drift and cross-project plan access before consuming a token.
- Fail closed on mutating `ops_verify` and snapshot commands, preserve tokens on pre-aborted applies, and avoid recording canceled approval prompts as user rejections.

## [7.11.2] - 2026-09-04

### Fixed

- Give each headless IPC subscriber an independent bounded event queue, drain queued events on disconnect, and request an authoritative resync after overflow.
- Reconcile independently coalesced part snapshots and deltas without losing streamed text or blocking legitimate terminal trimming and rollback.
- Reject oversized goal plans before writer completion and preserve the structured plan artifact without generic output truncation, preventing paused goal-plan loops.
- Make model snapshot drift checks detect retired providers, ignore object-key ordering, fail on fetch errors, and keep the compatibility entry point executable.
- Pin bash installer smoke tests to the release tag, select the exact GitHub Actions runs created by a release or dispatch, and require every supported archive and detached signature before publication.

### Changed

- Move model catalog freshness enforcement to a scheduled, read-only GitHub Actions drift check.

## [7.11.1] - 2026-09-04

### Fixed

- Fix runtime lifecycle cleanup and headless event projection across success, retry, abort, and failure paths.
- Harden provider loading, PTY cleanup, shell execution, and destructive-command classification.
- Update the generated SDK contract for the corrected headless event stream.

## [7.11.0] - 2026-09-04

### Changed

- Add a typed dependency seam for session processor stream, retry, and delay effects.

## [7.10.3] - 2026-09-03

### Removed

- Remove the in-repository Desktop application source; Desktop GUI development continues in AX Coder (ADR-067/ADR-068).

### Added

- Add JSR distribution for the TypeScript SDK, including provenance publishing.
- Expose Desktop-facing work-mode and provider-connect contracts through the SDK.

### Changed

- Consolidate Desktop work-mode and provider-category definitions into the SDK contracts.
- Harden Desktop package integrity with ASAR runtime verification.
- Regenerate the provider catalog data.

### Fixed

- Fix the JSR publish provenance invocation.
- Fix stale Desktop handoff and release entrypoints after the Desktop source cutover.

## [7.10.2] - 2026-09-02

### Changed

- Accept two false-positive lifecycle findings.

### Fixed

- Fix packaged Desktop config and network regressions.

## [7.10.1] - 2026-08-30

### Fixed

- Fix TUI stringWidth emoji ranges to match the native OpenTUI renderer.
- Fix unvalidated release tag reaching the published Homebrew formula.
- Fix the same GitHub Actions script-injection pattern in install-matrix-smoke.yml.
- Fix GitHub Actions script injection via inlined workflow_dispatch input.
- Fix crash on corrupted coverage baseline and a dormant prefix bug in CI scripts.
- Fix build-node-tui.ts hardcoding the "latest" update channel.

## [7.10.0] - 2026-08-30

### Added

- Add regression test for ACP fork/resume mode restoration.

### Fixed

- Fix three path-traversal/arbitrary-write vulnerabilities in the desktop web API.
- Fix login rate-limit bypass from a lock that released before its own critical section.
- Fix arbitrary recursive directory deletion in the worktree-removal API.
- Fix ClawdHub skill install failing on Linux when tmp and target differ in filesystem.
- Fix scheduled-task pause failures dropping a created task's retry tracking.
- Fix wrong file paths in @-mention autocomplete after a workspace switch.
- Fix crash on malformed well-known response and hardcoded version in CLI.
- Fix stale deferred-bootstrap responses reverting store after a workspace switch.
- Fix stale sessionID in TUI session route context after switching sessions.
- Fix seven correctness bugs in the desktop chat components.
- Fix stale-directory race in AxCodeService.sendMessage/sendCommand.
- Fix stale-response races across a project/directory switch in settings sections.
- Fix stale-response races and a stuck spinner in the git views.
- Fix uncaught exception on malformed PTY replay frame in SDK WebSocket bridge.
- Fix ACP fork/resume silently dropping the session's actual agent mode.
- Fix misleading "AGENTS.md already exists" log printed on a fresh init.
- Fix stack-overflow crash in aspect-ratio GCD on non-finite/invalid dimensions.
- Fix cross-session error leakage and a session-entry leak in the SDK.
- Fix duplicate reply/reject racing on the same question requestID.
- Fix Bun.\$ shim re-running commands on repeated Promise consumption.
- Fix MCP prompts bypassing command-override precedence.
- Fix headless JSONL event sink crashing the whole process on a write error.
- Fix extmark desync on non-ASCII paste placeholder text.
- Fix out-of-order terminal-palette resolution setting a stale theme mode.
- Fix out-of-order provider-refresh responses clobbering fresher data.
- Fix cross-workspace runtime state leak from out-of-order sync responses.
- Fix undo/rollback/export targeting the wrong session after a mid-flight switch.
- Fix bug-report URL always appending a truncation marker.
- Fix stale margin persisting on tool rows after the state that caused it changes.
- Fix ax-code run falsely rejecting equivalent --output-file/--output-last-message paths.
- Fix GitHub Action crashing with TypeError instead of reporting real errors.
- Fix QA failure detection misclassifying mixed-signal test output as passing.
- Fix throwing plugin hook crashing the caller instead of being isolated.
- Fix workflow phase/run stuck in "running" forever on mixed terminal states.
- Fix prior-reporting-chain-context gate falsely blocking valid reentry approvals.
- Fix double HTML-escaping of validation commands in DRE verdict panel.
- Fix signed-archive linkage gate always passing when signedArchiveID is null.
- Fix log retention potentially deleting newest logs instead of oldest.

## [7.9.16] - 2026-08-30

### Added

- Add regression tests for the atomic-write, fingerprint, and $-pattern fixes.

### Changed

- Apply Prettier formatting to a previous fix's test file.
- Apply Prettier formatting to two previous fixes.
- Apply Prettier formatting to two previous fixes.
- Clamp negative durations in audit report formatting.

### Fixed

- Fix unused queued auto-send variable.
- Fix streaming-text throttle reinstating stale text within the same commit.
- Fix leaked pending-scroll-request promise and missing hook dependency.
- Fix chat send targeting the wrong session and cross-session composer clobber.
- Fix multi-file patch splitting on any "---"-prefixed body line.
- Fix diff-hunk parsing: wrong line numbers and content bleeding across files.
- Fix deeply-nested sessions failing to render and folder-membership invariant.
- Fix stale connection-error banner surviving a terminal session switch.
- Fix stale commit draft and remote data surviving a directory switch.
- Fix stale staged-diff cache surviving a directory switch.
- Fix FilesView save clobbering a different file's content after a fast switch.
- Fix dangling defaultGitIdentityId reference after deleting the default profile.
- Fix concurrent git-mutating commands racing across expanded commit rows.
- Fix unsaved skill edits clobbered by an unrelated global config reload.
- Fix cross-project AX_CODE_SMART_LLM leak into complexity-classification gating.
- Fix protected-section restore corrupting content with $-patterns.
- Fix wiki pages not regenerating when config/generator/model changes.
- Fix writeWikiCards not using atomic writes like every other wiki write path.
- Fix spurious observation supersession when act() rejects a stale target.
- Fix terminal close/restart tearing down transport before server confirms.
- Fix unreachable Files-tab shortcut colliding with search-mode default.
- Fix worktree validation/canonicalization hitting the wrong origin in Electron.
- Fix spurious re-renders from reference-equality check on session.permission.
- Fix unbounded file-content cache growth when protected paths outnumber cache.
- Fix persisted "restore last session" pointer wiped for archived sessions.
- Fix sorted-invariant break and stale-directory closure in session actions.
- Fix session.deleted event routing reading a nonexistent payload field.
- Fix bootstrap/reconnect question-permission resync clobbering fresher SSE state.
- Fix ax-engine download toast tracker only polling one project's jobs.
- Fix ReferenceError crash in plugin publish script's stale-tarball cleanup.
- Fix disk hydration wiping a session folder created during startup.
- Fix new/updated session disappearing when a background reload fails.
- Fix create_symbol refactor edits losing file attribution.
- Fix wrong intermediate symbol in cross-file root-cause chain.
- Fix path-prefix collision misclassifying external LSP tool installs.
- Fix LSP incremental-sync out-of-bounds range on newline-less EOF edits.
- Fix orphaned ax-code subprocess when shutdown races initial bootstrap.
- Fix same TTL cache directory-leak in skills/commands, plus missing cache invalidation on mutation.
- Fix TTL cache serving wrong project directory's plugins/MCP config.
- Fix two color-math bugs in theme CSS generation.
- Fix worktree integration silently discarding uncommitted work.
- Fix agent-mention routing picking wrong "first" mention.
- Fix double-decoded diff-file path in route parsing.
- Fix stranded queued-message auto-send when a session's drain is held.
- Fix panic-crash in diff indentation-matching on multi-byte indentation.
- Fix cross-project AX_CODE_AUTONOMOUS leak into Super-Long availability.
- Fix GET /global/event crashing on every real client connection.
- Fix Mistral-only overflow guard being skipped when providerID is unknown.
- Fix ax-engine download subprocess inheriting unsanitized parent env.
- Fix CLI-bridge subprocess tree leak on abort/timeout.
- Fix two stale-prompt bugs: autonomous-toggle cache and plan-switch reminder.
- Fix missing-provider errors being misclassified as generic init failures.
- Fix orphaned CLI provider subprocess on early stdin/stdout setup failure.
- Fix browser_evaluate always crashing on 2+ element arguments.
- Fix git-config hooksPath protection bypass via leading global flags.
- Fix task-queue claimForExecution not stamping executorOwner on running rows.
- Fix autonomy budget precedence: profile presets wrongly beat session/caps overrides.
- Fix lost write atomicity in processor-impl when session sharding is on.
- Fix stale tool-error guidance surviving a success on the paired tool name.
- Fix OTLP session export using export-time instead of recorded event timestamps.
- Fix cross-project data corruption and lost atomicity in shard context.
- Fix code-intelligence prefix-boundary and extensioned-import bugs.
- Fix snapshot add/diff scoping to session directory instead of the git worktree.
- Fix two config precedence bugs allowing lower-trust sources to override protections.
- Fix risk scorer missing Go/Rust/Deno/Swift/.NET test failures.
- Fix lost transaction atomicity when Database.transaction is nested in use().
- Fix zombie subprocess on local MCP server connect failure.
- Fix computer_watch overwriting the last real observation with an unchanged stub.
- Fix residual subagent row width-budget under-count.
- Fix subagent status panel width truncation and spinner prefix regressions.

## [7.9.15] - 2026-08-30

### Added

- Add goal indicator chip to the session sidebar.

### Changed

- Make the subagent status panel noticeable and width-aware.
- Show footer progress while subagents run in child sessions.
- Sanitize bundled Desktop runtime symlinks.
- Refresh baseline line anchors for v7.9.14.

### Fixed

- Fix lost TUI upgrade notifications on cross-directory sessions.
- Fix desktop auto-update resolving CLI releases instead of desktop ones.
- Fix ctrl+c exiting TUI on parts-only prompt draft.
- Fix stale provider generation label for in-flight init.
- Fix bundled Desktop runtime packaging.
- Fix Desktop release asset staging.

## [7.9.14] - 2026-08-30

### Added

- Add visible placeholder for tool attachments dropped by stripMedia.
- Add unified desktop supervision FSM for process recovery.

### Changed

- Default ax-code run to concise tool output behind an opt-in --full flag.
- Harden desktop state convergence against review findings.
- Converge desktop connection state on a transport-owned store.
- Converge desktop config domains onto their stores/ homes.
- Retire the global sessions mutation-maintained contract.
- Feed the global sessions store from the unified event stream.
- Delete near-dead global sync state copies.
- Enforce desktop store boundaries structurally.
- Converge desktop scheduled tasks onto the runtime scheduler.
- Harden main-process runtime supervision against review findings.
- Mark patch-part files no file-writing tool claimed as external.
- Resume after tool-calling backstop wrap-ups instead of completing.
- Make main-process runtime supervision the desktop default.
- Let Electron main supervise the ax-code runtime behind a flag.
- Harden desktop API routing auth boundary and restart semantics.
- Resolve bash preflight paths against a preceding top-level cd.
- Coalesce cumulative reasoning snapshots, annotate DSML markup in text.
- Mirror the API prefix routing in the Vite dev server.
- Route packaged renderer API calls by longest-prefix to the runtime.
- Make Electron main the sole desktop settings.json writer.
- Move desktop runtime auth password ownership to Electron main.

### Fixed

- Fix desktop boundary violation in router coverage test.

## [7.9.13] - 2026-08-29

### Added

- Add per-agent streamIdleTimeoutMs override.

### Changed

- Add knip config and hoist @clack/prompts to static imports.
- Bundle and pin the ax-code runtime in the desktop installer.

### Fixed

- Warn CLI agents about one-shot background task lifecycle.
- Suppress footer Finished while subagents are active.

## [7.9.12] - 2026-08-29

### Changed

- Unify desktop event transport behind one client.

### Fixed

- Fix session task queue handling.

## [7.9.11] - 2026-08-29

### Changed

- Extract shared useSidebarResize hook from sidebar components.
- Cut re-render and re-highlight costs in chat rendering.
- Remove dead desktop UI components, hooks, and stores.
- Keep Error fields out of the JSON log's {} black hole.
- Stop classifying a mid-turn cancel as a consecutive provider error.

### Fixed

- Fix runaway model streams.
- Fix optimistic send status rollback and shadow-map leak.
- Fix goal plan writer killed mid-submission by miscalibrated timeout.

## [7.9.10] - 2026-08-29

### Fixed

- Fix apply_patch overwrite guard and bash wrapper/curl -O scan gaps.
- Fix eight confirmed bugs from DeepSeek/MiniMax bug hunt.

## [7.9.9] - 2026-08-28

### Changed

- Keep TUI model selection scoped to the current session.
- Keep routed model selections scoped to TUI sessions.

### Fixed

- Fix TUI model picks leaking across sessions and reverting on revisit.

## [7.9.8] - 2026-08-28

### Fixed

- Fix MiniMax-M2 think-tag folding and family path false-positives.
- Fix remaining family templates for Muse and DeepSeek.
- Fix Kimi prompt language conflict and official short-id matching.
- Fix MiniMax Anthropic thinking and system-message template handling.

## [7.9.7] - 2026-08-28

### Changed

- Harden MCP connect reliability and tool result handling.

### Fixed

- Fix overflow, lock, MCP OAuth, and path-approval closed loops.

## [7.9.6] - 2026-08-28

### Added

- Add Qwen 3.8 Flash to Alibaba Token Plan catalogs.

### Fixed

- Fix council unknown-provider resolution for disabled native SKUs.

## [7.9.5] - 2026-08-28

### Changed

- Follow TUI --model pins to a connected same-SKU provider.
- Keep restart recovery from failing queue tasks owned by a live peer backend.
- Collapse embedded newlines in goal plan contract fields.
- Fix provider table gaps, mcp discover flag, and stale examples.

## [7.9.4] - 2026-08-28

### Changed

- Ignore empty MiniMax tool wrappers in the completion gate.

### Fixed

- Fix truncated tool call completion detection.
- Fix completion gate tool wrapper detection.

## [7.9.3] - 2026-08-27

### Changed

- Do not forward upstream SSE subscription acks to desktop clients.
- Make event streams resumable across disconnects.

## [7.9.2] - 2026-08-27

### Changed

- Publish the goal-plan digest before the plan file.
- Ignore shell-prefixed ordinary EPERM failures.
- Write a fail-closed goal contract before autonomous implementation starts.

### Fixed

- Fix explicit model routing and nested runs.
- Fix goal contract persistence edge cases.

## [7.9.1] - 2026-08-27

### Changed

- Do not treat ordinary kill EPERM as an OS-sandbox denial.
- Pass wiki maxOutputTokens and keep a saved custom API key on reconnect.

## [7.9.0] - 2026-08-27

### Changed

- Follow remaining recent, guardian, and ACP model pins to a connected SKU.
- Resolve command and wiki model pins with the shared fallback.
- Resolve planner_architect_model like every other pin.
- Desktop: update the provider that already serves an endpoint and add Refresh models.
- Reuse an existing custom provider for the same endpoint and migrate stale model preferences.
- Follow small_model across providers and keep non-chat lanes out of ensembles.
- Send a bounded output limit on every auxiliary AI SDK call.
- Refresh self-scan baseline for the custom API placeholder URL.

## [7.8.12] - 2026-08-27

### Added

- Add in-place model refresh for managed custom API providers.

### Changed

- Resolve agent pins consistently across routing, aux calls, and the TUI.
- Follow a pinned model to the connected provider serving the same SKU.
- Fall back when a pinned model's provider is disabled.
- Filter disabled providers from the session sidebar.
- Parse nested limit and capabilities from custom API /models rows.
- Replace the sticky compaction banner with an auto-dismiss toast.

### Fixed

- Fix compaction fallback test and warn on unavailable subtask pins.
- Fix custom API catalog limits and non-chat model lanes.
- Fix custom API gateways for OneAPI-style URL, token, and context limits.

## [7.8.11] - 2026-08-26

### Fixed

- Fix sandboxed preload crash blocking renderer first paint.

### Fixed

- Stop importing Node path into the sandboxed Desktop preload so startup paint diagnostics still record.

## [7.8.10] - 2026-08-26

### Fixed

- Fix packaged renderer scripts broken by Chromium argv switches.

### Fixed

- Keep Chromium renderer argv free of API-origin switches so packaged module scripts still run on app://.

## [7.8.9] - 2026-08-26

### Changed

- Stop rewriting packaged renderer HTML on app protocol.

### Fixed

- Serve packaged renderer HTML unchanged so Vite module scripts still execute on app://.

## [7.8.8] - 2026-08-26

### Fixed

- Fix packaged renderer module scripts after API origin injection.

### Fixed

- Keep the packaged renderer charset meta first so module scripts still execute after injecting the loopback API origin.

## [7.8.7] - 2026-08-26

### Fixed

- Fix packaged Desktop UI session check over app protocol.

### Fixed

- Fix packaged Desktop failing UI session verification over `app://ax-code` by proxying `/auth` and API paths to the local server.

## [7.8.6] - 2026-08-26

### Added

- Add managed custom API providers.

### Changed

- Avoid shadowing Homebrew CLI installs.
- Strangle Desktop file reads onto core and serve packaged renderer over app://.

### Fixed

- Fix packaged Desktop startup over the app protocol and preserve startup smoke diagnostics.

## [7.8.5] - 2026-08-25

### Changed

- Clarify autonomous run limits and progress.
- Prevent rollback paths from escaping worktree.
- Update vulnerable Rust dependencies.

### Fixed

- Fix autonomous line cap treating binary copies as text.

## [7.8.4] - 2026-08-25

### Fixed

- Fix Desktop rollback preview fixture.
- Fix rollback boundary and snapshot recovery.
- Fix rollback across delegated sessions.

## [7.8.3] - 2026-08-24

### Changed

- Stabilize OpenAPI schema key order for SDK generation.
- Document Homebrew tap trust requirement.
- Clarify macOS install options.
- Make background result delivery idempotent.
- Pin the current session input under the subagent rail.
- Unwrap global events in SDK IPC transport.
- Normalize non-standard provider overflow errors.

### Fixed

- Fix computer_watch polls invalidating snapshot element ids.
- Fix pinned-input wrap dropping a word that already fits.
- Fix Bash installer startup file selection.
- Fix stream delta coalescer dropping text on out-of-order offsets.
- Fix curl installer version lookup on minified GitHub JSON.

## [7.8.2] - 2026-08-24

### Changed

- Stop using turn-cumulative token totals where per-step usage is meant.

### Fixed

- Fix queued-message drain stranding after abort/hold.

## [7.8.1] - 2026-08-24

### Changed

- Invalidate coalesced auth reads after credential writes.
- Make Desktop UI build wait for generated SDK types.
- Speed CI with pnpm cache, cancel-in-progress, and Desktop split.
- Treat --rerun-on-fail as last-run-wins.
- Drop V8 coverage from the required deterministic CI job.
- Persist per-agent model overrides across TUI restarts.
- Skip V8 coverage on GitHub Actions unless AX_TEST_COVERAGE=1.
- Overlap deterministic shards when coverage is off.

### Fixed

- Fix prompt-cache token waste by separating stable/dynamic system blocks.

## [7.8.0] - 2026-08-24

### Changed

- Stop tracking .internal files in the public repository.

### Fixed

- Fix CLI version resolution, sandbox toggle, and wait/move routing.
- Fix TUI spinner dist drift and self-scan lifecycle finding.
- Fix list tool only skipping top-level noise directories.
- Fix session pagination ties, question reply race, and global SSE control frames.
- Fix TUI subagent rail hiding a follow-up queue row behind a completed tool part.
- Fix winget shared release tag, resign prompt, and release-notes JSON merge.
- Fix superseded workflow children keeping their session alive after cancel.
- Fix TaskQueue.stop clobbering a terminal status settled during the interrupt.
- Fix upgrade route dropping prerelease targets via semver.coerce.
- Fix desktop manual update check gated by auto-update flag.

## [7.7.9] - 2026-08-22

### Added

- Harness parity phase 2 — bash_input, background-task control tools, sandbox-denial escalation.
- Harness parity phase 1 — context_status, batch concurrency classes, compaction fallback, claude-code hook decoder, guardian hardening.
- RuleId and audit-scope labeling on scanner outputs.
- Lifecycle state machines, incremental equivalence, plan rigor.
- Capture and enforce envelope freshness on authoritative citation.
- Envelope provenance fields + freshness classifier with stable IDs.
- Modularize compiler into injectable core with neutral evidence contracts.
- Attach browser\_\* tools to a real browser via browser.cdpUrl.

### Changed

- Commit in-flight parallel-session work ahead of v7.7.9.
- Regenerate contract from committed source.
- Refresh models snapshot.
- Track completed ax-code-reason stabilization PRD.
- Narrow plan/embedding repositories + injected env concerns.
- Update repository-policy allowlist count for tracked PRDs.
- Track completed ax-code-intel stabilization PRD.
- Regenerate after envelope schema extension.
- Style(ax-code-reason): prettier formatting for freshness test.
- Close internal export seams with public log facades.
- Refactor(packages)!: replace wildcard exports with explicit subpath maps.
- Add gate tests for purity, injected build, fingerprint, UTF-8, and locking.
- Drop prd/planning references after relocation to .internal.
- Relocate PRDs and planning/audit working trees to .internal.
- Complete tool integrity acceptance audit.
- Ci: bump google/osv-scanner-action/osv-scanner-action.

### Fixed

- Harness parity follow-ups from MiniMax-M3/GLM-5.3 adversarial review.
- Correct porcelain parsing in shadow-worktree precheck and orphan branch cleanup.
- Restore test scripts and vitest to extracted packages.
- Key tool cache by agent policy.
- Harden tool execution integrity.
- Drop the fake userControlled field from security findings.
- Harden refactor apply path and drop dead engine code.

## [7.7.8] - 2026-08-21

### Fixed

- Make migration locking crash-safe.
- Serialize schema migrations across concurrent processes.

## [7.7.7] - 2026-08-21

### Added

- Harden scheduled-task engine with run history and safe concurrency.
- Configurable reasoning scale and per-member timeout overrides.

### Changed

- Restore the exact safety-contract wording in the README.
- Assert the auth lock poll keeps its timer referenced.
- Seed the scoped cache key and enable the LSP cache flag.
- Distinguish integration from derivation in provenance.
- Reposition README and docs around execution evidence.
- Remove deprecated legacy entry point.
- Rename ax-codeintel/ax-codereason to ax-code-intel/ax-code-reason.
- Drop dead createOpencode aliases from v1 internals.
- Note OpenCode provenance in verbatim-derived files.
- Correct action usage path in README.
- Extract src/debug-engine into reusable @ax-code/ax-codereason package.
- Remove opencode leftovers and harden contracts.
- Clean opencode leftovers and harden contracts.
- Extract src/lsp into reusable @ax-code/ax-codeintel package.
- Remove dead opencode leftovers and add package tests.
- Keep package publishable ahead of planned extraction.
- Mark package private and add path-containment tests.
- Add v7.7.6 CLI/TUI release notes.
- Move pure bash/search unit tests into deterministic CI.

### Fixed

- Harden protocol handling and package gates.
- Share one file-watcher subscriber and refresh self-scan baseline.
- Keep sleep timers referenced so awaited lock polls settle.
- Correct LSP cache key scoping and sync capability negotiation.
- Complete AxCodeClient codegen migration.
- Regenerate client class under the AxCodeClient name.
- Lazy shard rollout flag, abortable service tasks, and reason log routing.
- Harden extracted engine integration.
- Cover extracted engine tables in drizzle schema glob.
- Correct workflow run-row transition, coalesce timestamp, and once-skip zombie.
- Harden release metadata derivation.
- Harden terminal teardown with stdin drain and protocol-first reset.
- Drop unreleased workspace importers from lockfile.
- Correct bash-flake root cause record and relax ax-engine readiness races.
- Preserve stack and cause in formatTuiLogError.
- Deflake LSP client handshake and tighten test groups.

## [7.7.6] - 2026-08-20

### Added

- Move home mode chips into prompt footer.
- Waitfor tool, lifecycle hook events, fan-out gate fix (ADR-057).

### Changed

- Ci: allow approved TUI architecture records.
- Remove retired hostname references.
- Consolidate AX-owned renderer package.
- Remove dead Babel strip helper after devDeps migration.
- Move Babel transform deps to devDependencies.
- Reproducible build + typecheck, fix display width.

### Fixed

- Harden terminal input and VS Code workflows.
- Stabilize Kimi headless runs.
- Harden standalone runtime packaging.
- Prefer MiniMax Token Plan aux models.
- Restore package contracts and harden checks.
- Fix set-name width regression and native handle leak.
- Filter kimi-k2.7-code, qwen3.6-plus, qwen3.7-max from Alibaba Token Plan.
- Rename MiniMax Token Plan entries to match documented convention.
- Scan vue/svelte by default and report CLI scan failures cleanly.

## [7.7.5] - 2026-08-20

### Added

- Show mode chips on the start screen.

### Fixed

- Harden provider loading and native scans.
- Pin runtime SDK installs and harden council fan-out.

## [7.7.4] - 2026-08-20

### Fixed

- Harden release-critical edge cases.
- Harden scheduled tasks against stringified params and edge cases.
- Reconcile streamed text deltas against snapshots.
- Surface provider fallback as a transcript notice (#394).
- Survive canary failure and guard non-TTY login (#392, #393).
- Scan project root when no source dir is detected (#404).
- Validate run model before creating the session (#405).
- Skip sessions without model context in ax-code context (#402).
- Require confirmation or --force for session delete/prune (#403).
- Annotate doctor native flags when addon is missing (#401).
- Readable errors and non-zero exits for command failures (#398, #399, #400).

## [7.7.3] - 2026-08-19

### Fixed

- Correct small-model routing and catalogs.
- Prevent doctor health false positives.
- Persist isolation and settings through JSONC comments.
- Simplify stale tool footer status.

## [7.7.2] - 2026-08-19

### Added

- Catalog family filters, dialog polish, and install fixes.
- Shard-aware session/project lifecycle cleanup (Phase 2 slice 5).
- Shard task_queue, scheduled_task, workflow tables (Phase 2 slice 4).
- Shard todo + session_goal, close message routing gaps (Phase 2 slice 3).
- Shard the replay event log with allSince fan-out (Phase 2 slice 2).
- Route message/part tables to per-project shards (Phase 2 slice 1).
- Per-project shard foundation (Phase 2 slice 0).

### Changed

- Add multi-model routing best practices.
- Add example multi-model setup for DeepSeek V4 Pro + Qwen3.8 Max.

### Fixed

- Drop MiniMax Token Plan SKUs older than M2.7.
- Resolve SDK package entry before import().
- Harden SQLite writes for concurrent agent workloads.

## [7.7.1] - 2026-08-19

### Added

- MiniMax Token Plan rename, Z.AI general API, GLM-4.7-Flash free SKU.
- Symbol relevance signals, DRE auto-notes, warm-up hints.
- Generate GitHub release notes from changelog sections.
- Add symbol-anchored cross-session notes.
- Ship Scout WebFetch path and /verified-fix command.
- Add backend reliability skills and verified-fix workflow.

### Fixed

- Bound warmup signal accumulator.
- Tool-calling backstop resets streak and fires at the cap (#390).
- Survive SQLITE_BUSY on bootstrap project persist (#391).
- Strip inherited AX*CODE*\* host-session flags before the suite runs.
- Measure footer context gauge against the compaction budget.

## [7.7.0] - 2026-08-19

Scout subagent, an optional risk guardian, a usage-focused dashboard, and safer autonomous mode.

### Added

- Improve CLI provider alias resolution and model ranking.
- Add a scout subagent plus backend verification skills.
- Add a dedicated guardian model with fail-closed tests.
- Add an opt-in semantic pre-approval guardian for RISK actions.
- Rework the web dashboard around usage, activity, and provider management.
- Add temporary provider disable/enable controls.
- Log server launch parameters and detect relaunch mismatches.

### Changed

- Remove unverified provider capability overrides.
- Lock model-specific context-window policy.
- Document safe upgrade temporary paths.
- Isolate the auto-update flag in release CI.

### Fixed

- Register verified Kimi and DeepSeek capabilities.
- Harden connected CLI model selection and regenerate the scout agent schema.
- Block dangerous git config keys from autonomous writes.
- Harden autonomous mode against self-escalation and config bypass.
- Preserve active sessions when dashboard toggles change.
- Refresh Groq and Zhipu catalogs and align Alibaba / Z.ai plan allowlists.
- Trim compaction history so it fits small model windows.
- Stop crash loops when the terminal dies mid-session.
- Stop in-stream output loops and recover with guidance instead of blind retries.
- Never fall back off local providers after a stream loop.
- Resume signed releases and post-publish jobs from the requested tag.

## [7.6.4] - 2026-08-18

Local models are 6-bit only, Windows can self-upgrade, and upgrade verification is complete.

### Fixed

- Finish upgrade verification and catalog documentation.
- Drop 4-bit packs so the local lineup is 6-bit only.
- Add Windows self-upgrade and post-update verification.

## [7.6.3] - 2026-08-17

Configurable request concurrency and per-model token budgets.

### Fixed

- Make request concurrency configurable.
- Tune per-model context and output token budgets.

## [7.6.2] - 2026-08-17

Status, notifications, progress, and rewind controls, plus Windows/PTY/SQLite hardening. Direct xAI cloud integration is retired.

### Added

- Add status, notifications, progress, and rewind controls.
- Enable the kitty keyboard protocol by default.

### Changed

- Retire the direct xAI cloud integration.

### Fixed

- Harden Windows, PTY, SQLite, and CLI setup.
- Set the process title and ignore tui-backend in the doctor instance check.
- Retry draft release visibility.

## [7.6.1] - 2026-08-17

Legacy-terminal newline handling, resumable signed releases, and OpenTUI Node fallbacks.

### Fixed

- Let Ctrl+J insert a newline instead of submitting in legacy terminals.
- Make signed release publication resumable after transient GitHub API failures.
- Restore valid Node.js fallback modules for Bun-only OpenTUI entrypoints.
- Make unexecutable tool-text recovery budget consecutive.
- Report the actual coverage runtime and merge sharded coverage reports.
- Preserve harmless merge interrupts.
- Repair performance-workflow dependencies and execution.
- Resolve repository self-scan regressions.

## [7.6.0] - 2026-08-17

Local AX Engine catalog, background task queue, private GPU providers, and TUI streaming performance.

### Added

- Watch ax-engine downloads — progress chip, completion toasts, submit guard.
- Idle recap — auto post-turn summary banner in TUI.
- Similarity-merge paraphrased council findings into agreement tiers.
- Add ax-code task list, show, cancel, and retry.
- Cascade stop, cap background fan-out, resume after restart.
- Push background subagent results to the parent.
- Spawn background subagents onto TaskQueue.
- Show running subagents on a TaskQueue-backed rail.
- Add dedicated alibaba-pai Ornith 397B-FP8 capability entry.
- Remove npm guard from Ornith thinking control.
- Register local 35B in AX Engine and tighten family detection.
- Vendor native Zig libraries in-repo, drop upstream npm coupling.
- Phase 1–2 ratatui dogfood skeleton (ADR-054 TUI revamp 2).
- Add a shared craft prompt so every model acts as an orchestrator.
- Add Work-session wiring and session-scoped browser snapshots.
- Add AX Work Phase 1 contract, Work agent, and planning docs.
- Add type-first provider connect pickers on Desktop and TUI.
- Add Nebius Token Factory to Private GPU cloud catalogs.
- Add private GPU cloud providers to TUI and Desktop.

### Changed

- Ax-engine: memory-constrained hot-swap, split output flag, durable prefix cache.
- Ax-engine: launch server with the model's declared output budget.
- Tui: show per-message tok/s and cache-hit in assistant footer.
- Keep the system prompt stable for prompt-cache hits.
- Feat(ax-engine)!: six-model AXQuant catalog with TUI download offer.
- Update env forwarding test for retired gemini-cli.
- Feat(provider)!: retire gemini-cli and antigravity-cli providers.
- Harden GLM selectability for no-separator IDs and future vision SKUs.
- Recover pasted tool XML after a forced wrap-up and bind council aliases.
- Rework the tool-only stall breaker around progress, not finish reason.
- Make Ornith thinking control explicitly exclusive with DashScope path.
- Slim shipped vendor tree and extract reviewable patches.
- Persist private GPU models, fix provider type select, and proxy desktop API websockets.
- Perf(tui): coalesce deltas before the RPC boundary; surface backend stream health.
- Remove experimental Ratatui sidecar.
- Perf(tui): paint streaming text as plain text, mount rich renderer once at finalize.
- Perf(tui): keep streaming rows mounted, batch event windows, calm chrome paints.
- Align GPT, Claude, Gemini, and Trinity prompts with craft.
- Remove the Work surface and relocate computer use to ax-work.
- Align Kimi, GLM, Qwen, DeepSeek, and MiniMax with OpenCode.
- Shrink the default slash menu to high-value commands.
- Keep MiniMax PAI thinking out of visible text and session titles.
- Harden ax-engine truncated-turn recovery to stop multi-minute re-pastes.
- Defer ax-engine force-text after large tool results and harden recovery.

### Fixed

- Tolerate first-launch executable scanning.
- Recover credentials and stale model state.
- Stop think-tag metadata from breaking prompt validation.
- Make ax-engine download state visible and stop dead model selections.
- Accept mlx4bit in ax-engine model action schema.
- Raise ax-engine output cap and parse prefilled think blocks.
- Surface silent failures in the UI.
- Bound window loadURL, reap orphan processes, escalate stuck kills.
- Close loopback security gaps, stop silent project loss, retry failed backend starts.
- Unblock deterministic tests hidden behind earlier gates.
- Typecheck task/TUI gates and bump osv-scanner-action.
- Restore main GitHub Actions gates.
- Preserve newlines for plain-text CLI providers.
- Clear busy status after resume joins an active prompt loop.
- Ten correctness fixes from TUI code review.
- Resolve prompt contradictions, enrich thin tool descriptions.
- Make CLI providers honor generateObject responseFormat json.
- Stop cleanly on terminal autonomy caps, exempt generated files.
- Let providers logout remove undecryptable credentials.
- Surface undecryptable credentials, harden council/arena fan-out.
- Make GLM/Qwen family matching separator- and case-insensitive.
- Dedupe model-support capability sources, add MiniMax registry.
- Tighten Ornith family detection.
- Shorten Autonomous labels to Auto.
- Make bash_output wait abort-safe and ignore consumed backlog.
- Wait on bash_output so idle polls cannot burn the tool-only breaker.
- Collapse Qwen 3.x system turns and strip MiniMax empty reasoning.
- Collapse system messages and add 35B/397B family support.
- Type Token Plan Qwen fallback as RawModel via assertion.
- Long-lived SSE subscribe and fail-closed smoke (ADR-054).
- Fix ax-engine force-text trap that kills pure read-only tasks.

## [7.5.1] - 2026-08-11

### Added

- Autonomy: adds `autonomy.budget` configuration for token limits, stall detection, burst control, and a `/limits` command that explains the active budget.

### Changed

- Quality: completes a module-by-module runtime and Desktop audit with reproducible reviewer evidence and focused regression coverage.

### Fixed

- Autonomy: reports specialist step caps honestly and keeps configured token, stall, and burst limits aligned across execution and the TUI.
- Authentication: prevents migration races from overwriting newer credentials, preserves newly-created lock files, and surfaces encryption fallback conditions.
- Desktop: shuts down the backend cleanly after fatal errors, prevents orphaned child processes, and reports terminal cleanup failures that were previously silent.
- Installation: selects the Minisign bootstrap executable for the host CPU, fixing verified installs on Linux ARM64.

## [7.5.0] - 2026-08-11

### Added

- Desktop: adds a Work | Code surface switch, a task-focused Work home, and a project home with pinning, recency, and Codex/Kimi workspace import.
- Providers: adds native DeepSeek and Meta Muse Spark cloud integrations, including setup discovery and reasoning variants.
- Distribution: adds Ubuntu 24.04+ CLI and Desktop releases for amd64 and arm64, with `.deb`, AppImage, and node-bundled archive install paths.

### Changed

- AX Engine: speeds local response-only inference, improves model download progress and recovery, and applies accurate full-agent context-budget checks before selection.
- Security: updates Hono and dependency override floors for current upstream advisories.
- Release: minisigns every downloadable asset, Apple Developer ID-signs and notarizes macOS builds, and Authenticode-signs Windows Desktop installers for x64 and ARM64 as DEFAI Private Limited.

### Fixed

- Sessions: serializes forced part writes, keeps text-only preflight estimates aligned with requests, forces a final response after completed goals, and surfaces recoverable network pauses.
- TUI and tools: preserves model selection during discovery, coalesces high-frequency stream updates, gates thinking state on live activity, and prevents duplicate LSP prewarm work.
- Reliability: hardens local AX Engine tool loops, download parsing, provider invalidation, arena eligibility, CLI stream-idle handling, Desktop endpoint contracts, and release validation.

## [7.4.1] - 2026-07-29

### Added

- Sessions: adds durable scheduled-task execution with restart recovery, catch-up policies, execution deadlines, and visible task outcomes.
- Desktop: adds assistant-message feedback plus edit-and-rerun actions, and exposes workflow-runtime status guidance.

### Fixed

- Reliability: prevents scheduled-task failures from being erased by a fast detached execution race and preserves the scheduler's short-lived caller behavior.
- Providers: refreshes access tokens proactively with single-flight protection for rotating refresh tokens.

## [7.4.0] - 2026-07-27

### Added

- Tools: adds image generation, durable process monitoring, and structured Jupyter notebook editing.
- Skills: adds built-in loop, run, simplify, and verify workflows.
- AX Engine: adds managed and attach connection modes plus model-management APIs.
- TUI: generates the help dialog from the keybinding schema and adds clearer connection-state reporting.

### Changed

- Desktop: extracts chat-input, tool-formatting, file-view, context-panel, and synchronization logic into focused tested modules.
- Performance: scales TUI streaming repaints with document length and loads Desktop file-type icons as a static asset.
- Sessions: moves child-session navigation away from plain arrow keys and caps expanded tool output.

### Fixed

- Reliability: keeps TUI sessions alive across unhandled rejections, surfaces backend death and truncated sessions, and prevents toast storms.
- Desktop: recovers from renderer crashes, reports startup and session-action failures, sanitizes Mermaid SVG, and standardizes loading states.
- Tools: hardens image generation, background process cleanup, monitor polling, and notebook editing against malformed or unsafe input.
- Release: fixes Desktop release finalization and explicitly trusts the shared Homebrew tap during install smoke tests.

## [7.3.0] - 2026-07-26

### Added

- Tools: adds durable background shell execution with output polling and explicit process termination.
- Hooks: adds `UserPromptSubmit`, `PreCompact`, and `SubagentStop` lifecycle events.
- Commands: adds built-in `/commit` and `/pr` workflows while preserving user-defined command overrides.
- Providers: adds Hugging Face and UnoRouter to the default setup experience.

### Changed

- Skills: parses full frontmatter and surfaces declared `allowed-tools` to the runtime.
- AX Engine: raises the minimum supported local-engine version to 6.11.0.
- Distribution: consolidates new Homebrew installs in `defai-digital/tap` while dual-publishing legacy taps for upgrade compatibility.

### Fixed

- Providers: aligns Hugging Face and UnoRouter setup, small-model routing, login handling, and OpenRouter attribution.
- Sessions and storage: improves automatic titles, hook ordering, queue metadata cleanup, and migration-marker parsing.
- Tools: hardens background shell cleanup against process leaks, corrupt output, and orphaned children.
- Release: signs and verifies the Desktop disk image with the Apple Developer ID before notarization, uses the correct Gatekeeper disk-image assessment, and refreshes update metadata after stapling.

## [7.2.0] - 2026-07-25

### Added

- Sessions: adds conversational `/loop` scheduled tasks, super-long run controls, and visible run engagement state.
- Code intelligence: adds the native AX Wiki compiler, tree-sitter syntactic fallback, graph highlights, and OpenWiki interoperability.
- Providers: adds Grok 4.5, provider-aware effort levels, and AX Engine MTP Auto with Direct fallback.
- Distribution: generates CLI and Desktop Winget manifests and presents platform-native install commands in Desktop onboarding.

### Changed

- Release: rotates CLI and Desktop minisign verification to key `CF42FC69BEEF0EA5` and uses the shared `~/signkey/ax.minisign.key` plus `ax.pub` local key layout.
- Runtime: bounds outbound concurrency, coalesces high-frequency writes, and improves SSE backpressure and error observability.
- Desktop: refines navigation, retry behavior, typography, accessibility, and platform-specific deployment guidance.

### Fixed

- Sessions: preserves long-run goal ceilings, prevents repeated truncated-output retries, and hardens pause and convergence behavior.
- Code intelligence: prevents accidental home-directory indexing, purges legacy home graphs, and caps LSP clients with LRU eviction.
- Desktop: fixes reliability issues across the Electron shell, UI state and synchronization, terminals, permissions, and session recovery.
- Providers and TUI: hardens CLI model resolution, stream handling, effort restoration, backend loading, and native FFI pointer lifetimes.
- Security and release: patches dependency advisories and strengthens Minisign, Apple, Windows, Homebrew, and install-matrix verification.

## [7.1.0] - 2026-07-18

### Added

- Providers: adds the Kimi Code CLI membership bridge.
- Desktop: adds a searchable project switcher in the composer.
- TUI: adds the standalone Rust native engine.

### Changed

- AX Engine: exposes the shared local-engine lifecycle in status and doctor output.

### Fixed

- Desktop: preserves session routes during hydration and keeps draft decision state isolated.
- Providers: hardens Kimi CLI stream parsing, configuration resolution, and empty-response handling.
- TUI: hardens native runtime state, provider workflows, model selection, streaming, and terminal rendering.
- Release: refreshes CI and release checks for portable native builds and tracked reports.

## [7.0.1] - 2026-07-14

### Added

- Wiki: adds the semantic repository layer with generation, status, lint, path-safety, cards, and related-link support.

### Changed

- Models: refreshes the bundled provider snapshot used by the CLI and Desktop runtime.
- Release: moves Windows Desktop Authenticode signing to the DEFAI certificate in Azure Key Vault and verifies the certificate thumbprint and RFC 3161 timestamp during packaging.

### Fixed

- Desktop: keeps Arena and Council work-mode routing consistent across the native shell and web server, including Qwen JSON fan-out.
- Providers: restores disconnect and change-key actions after a provider has connected.
- Server: returns validated route errors for malformed requests instead of surfacing internal parsing failures.
- TUI: hardens abort handling, timeout cleanup, and permission-submit latching.
- TUI: preserves the selected Unicode-width method during terminal rendering.
- Self-scan: refreshes repository policy coverage and baseline fingerprints for the current source tree.

## [7.0.0] - 2026-07-13

### Changed

- Desktop: refreshes the signed Desktop release line and aligns the application version with AX Code 7.0.0.
- Work mode: uses the Arena purple treatment consistently in Desktop and the terminal UI.

### Fixed

- Release: runs deterministic CLI tests in bounded sequential shards to avoid memory exhaustion before signed release builds.

## [6.11.4] - 2026-07-12

### Fixed

- Release: bounds deterministic CLI test worker concurrency with a Vitest-supported option.

## [6.11.3] - 2026-07-12

### Fixed

- Release: raises the deterministic CLI test heap limit so signed release builds can complete on GitHub-hosted runners.

### Fixed

- Desktop: prevents the integrated terminal's shared session from being closed during renderer lifecycle races and restores stale terminal tabs as fresh shells.
- Desktop: isolates concurrent terminal transports, deduplicates multi-view and replayed output, and prevents stale action/session events from replacing live PTYs.

## [6.11.2] - 2026-07-12

### Fixed

- Release: increases CI test capacity and strengthens SDK generation, repository policy, and Desktop-boundary verification.

## [6.11.1] - 2026-07-12

### Fixed

- Desktop: stabilizes integrated terminal sessions and multi-view transport.

## [6.11.0] - 2026-07-12

### Added

- Desktop: adds a centered application-icon source and repeatable icon generator for macOS and Windows packaging.
- Desktop: adds session-pulse and shared empty-surface UI components, with workspace-focus coverage.

### Changed

- TUI: coalesces high-frequency text stream deltas to reduce projection and RPC churn while preserving event ordering.

### Fixed

- Security: includes the latest local-only access hardening and regression fixes.

## [6.10.3] - 2026-07-08

### Changed

- **Homebrew**: the Desktop cask is published as `ax-code-desktop` again. The `ax-code` cask token (introduced 2026-06-21) collided with the `ax-code` CLI formula: Homebrew refuses to link a formula while an installed cask shares its token, so CLI formula upgrades removed the `ax-code` command from PATH entirely (#342). Existing installs of the `ax-code` cask migrate to `ax-code-desktop` automatically on their next `brew upgrade` via the tap's `cask_renames.json`.

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.10.2] - 2026-07-08

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.10.1] - 2026-07-07

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.10.0] - 2026-07-07

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.8] - 2026-07-07

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.7] - 2026-07-07

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.6] - 2026-07-07

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.5] - 2026-07-07

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.4] - 2026-07-06

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.3] - 2026-07-06

### Fixed

- CLI: refreshes the current stable release line with accumulated runtime and release workflow fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.2] - 2026-07-06

### Fixed

- CLI: refreshes the current stable release line with runtime and native addon compatibility fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.1] - 2026-07-04

### Fixed

- CLI: stabilizes TUI slash-command autocomplete so typing `/` keeps the menu open while textarea cursor state settles.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.9.0] - 2026-07-04

### Changed

- CLI: enables the ADR-046 Rust native render core by default. The render pipeline (renderer, buffer, text/edit/editor, terminal, plus yoga/audio) routes to the in-house `@ax-code/render` addon, which is byte-parity with the bundled Zig backend across the golden-frame gate; `AX_CODE_NATIVE_RENDER=0` forces the previous library and `AX_CODE_NATIVE_RENDER_SCOPE=yoga` routes only yoga/audio. The addon ships per platform (macOS arm64, Windows x64/arm64).
- Desktop: aligns the app version with the ax-code CLI v6.9.0 release.

## [6.8.5] - 2026-07-01

### Added

- CLI: installs the pinned AX Engine v6.6.0 binary on eligible macOS hosts and documents the `AX_ENGINE_INSTALL_URL` override for managed installs.
- Desktop: lets the Models settings flow trigger the managed AX Engine install path when the bundled engine is missing.

### Changed

- CLI: aligns the AX Engine managed-install trust model with the ad-hoc minisign release artifacts used by the engine release.

### Fixed

- Desktop: reverting the latest user message no longer hides the assistant responses of earlier, non-reverted turns. Client-generated user-message ids now match the server id ordering used by assistant messages.

## [6.8.4] - 2026-07-01

### Added

- CLI: adds `ax-code webui` and a `/webui` TUI command that reuse or start the AX Code Desktop browser UI.
- Desktop: changes the browser web UI preferred port to `3100` and scans upward for the next safe free port instead of using an OS-random fallback.

### Changed

- Desktop: reduces session sync render churn with session-scoped subscriptions and streaming fast paths.

### Added

- Desktop: added a guarded `ax-code-desktop tunnel` Cloudflare quick tunnel MVP for temporary trusted browser access with UI password enforcement.

## [6.8.3] - 2026-06-30

### Changed

- Desktop: moves AX Engine server start/stop controls to the Models settings header and keeps model switching on the provider model picker hot-swap path.
- Desktop: simplifies the Models settings table status labels and reduces row text density.
- Desktop: expands the built-in Skills Catalog sources with additional curated engineering catalogs ordered by popularity.

## [6.8.2] - 2026-06-30

### Fixed

- CLI: republishes the current stable release line with accumulated startup, licensing, and Desktop integration fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: switches Windows Desktop Authenticode packaging to Azure Trusted Signing and refreshes Homebrew formula and cask updates.

## [6.8.1] - 2026-06-30

### Fixed

- CLI: republishes the current stable release line with the supported security-policy table aligned to the 6.8 minor line.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.8.0] - 2026-06-29

### Fixed

- CLI: publishes the current stable release line with accumulated TUI, provider, and local model management fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.20] - 2026-06-29

### Fixed

- CLI: publishes the current stable release line with accumulated TUI and provider fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.19] - 2026-06-29

### Fixed

- CLI: publishes the current stable release line with accumulated provider, TUI, and Desktop integration fixes.
- Desktop: refreshes signed Desktop release assets from the current monorepo release line.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.18] - 2026-06-28

### Fixed

- CLI: publishes the current stable release line with accumulated Desktop reliability fixes.
- Desktop: stabilizes update checks, event stream retries, SSH status refreshes, browser navigation, and open-in-app metadata handling.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.17] - 2026-06-28

### Fixed

- CLI: publishes Groq output reservation and Qwen 3.7 capability updates.
- Desktop: hardens host IPC token handling, tray actions, canvas saves, and release minisign tests.
- Release: refreshes signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.16] - 2026-06-28

### Fixed

- CLI: excludes Groq OpenAI-compatible models from unsupported reasoning-effort variants.
- CLI: improves tool-only turn convergence with a nudge before hard limits.
- Desktop: republished signed Desktop assets from the current monorepo release line.

## [6.7.15] - 2026-06-28

### Fixed

- CLI: strips provider-specific reasoning content from Groq assistant history before sending OpenAI-compatible requests.
- CLI: publishes Groq Qwen 3.6 27B and GPT-OSS 120B message-shape compatibility fixes.
- Desktop: republished signed Desktop assets from the current monorepo release line.

## [6.7.14] - 2026-06-28

### Fixed

- CLI: published the current GLM 5.x model capability registry updates.
- CLI: hardened Super-Long pacing lock recovery and z.ai wire-shape handling.
- Desktop: republished signed Desktop assets from the current monorepo release line.

## [6.7.13] - 2026-06-28

### Fixed

- CLI: published the current provider setup and supported-provider documentation updates.
- Desktop: republished signed Desktop assets from the current monorepo release line.
- Release: refreshed signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.12] - 2026-06-28

### Fixed

- CLI: refreshed provider catalog filtering and TUI command aliases for the current release line.
- Desktop: aligned provider connection UX and remote install defaults with the Node runtime release path.
- Release: republished signed CLI and Desktop assets with Homebrew formula and cask updates.

## [6.7.11] - 2026-06-28

### Fixed

- CLI: hardened TUI event stream connection timeout handling.
- Desktop: hardened tool state finalization and packaged release smoke recovery and timeout parsing.
- Release: refreshed signed Desktop asset publication and Homebrew cask update paths.

## [6.7.10] - 2026-06-28

### Fixed

- TUI: hardened background task, listener, timer, terminal cleanup, and renderable safety paths.
- Desktop: added stricter stability checks for IPC, endpoint contracts, package test scripts, and packaged app smoke coverage.
- Release: refreshed bundled provider model metadata and dependency patch updates.

## [6.7.9] - 2026-06-27

### Fixed

- TUI: improved leader-key feedback, slash-command filtering, permission prompt Enter handling, and deleted-session exit text.
- Desktop: fixed browser address navigation and prevented the terminal dock from opening as a blank unusable panel.
- Windows: switches the CLI launcher to UTF-8 code page before rendering the TUI.

## [6.7.7] - 2026-06-27

### Fixed

- Model picker navigation now skips unavailable memory-blocked models in Desktop.
- Favorite-model shortcuts no longer select unavailable models in Desktop.

## [6.7.6] - 2026-06-25

### Fixed

- Runtime: replaced direct `Bun.*` API usage in shared CLI paths with Node-native compatibility helpers so bundled Node runtime surfaces stay Bun-free.

## [6.7.5] - 2026-06-25

### Fixed

- Prompt: clarified `@` autocomplete grouping for files, resources, and subagents, and hardened subagent instruction generation for malformed permission rulesets.
- Session: restored the `/diff` baseline snapshot so `/diff` reports file changes made during the agent step.
- Providers: hid Grok Cloud API from the default provider connection lists while preserving explicit configuration support.

## [6.7.4] - 2026-06-24

### Fixed

- Release: align the Desktop release with the AX Code 6.7.4 issue-fix build, including minisign-signed GitHub assets and the Homebrew cask refresh.

## [1.4.3] - 2026-06-23

### Fixed

- **Sync**: tool parts no longer revert from a final state (`completed`/`error`) to a stale `pending`/`running` state when `message.part.updated` events arrive out of order. The event-pipeline coalescer now preserves the finalized state, so finished tools stop showing a perpetual spinner. Pairs with the ax-code 6.7.3 server-side guard that breaks read-only tool-calling loops.

## [1.4.0] - 2026-06-20

### Changed

- Release: publish the current desktop line as v1.4.0 from the ax-code monorepo release path.

## [1.3.0] - 2026-06-19

### Changed

- **Infrastructure**: migrated from Bun to Node.js + pnpm for better ecosystem compatibility and native module support. All scripts, CI workflows, and contributor documentation updated. Bun lockfile removed, pnpm workspace and lockfile added.
- **Performance**: optimized startup and shutdown paths to reduce latency. Server shutdown now uses structured lifecycle hooks with configurable timeouts.

### Fixed

- **Sync**: resolved persistent "no assistant response" errors on second+ prompts through multiple fixes:
  - Increased watchdog timeout from 12s to 60s and grace window from 30s to 60s (v1.2.9)
  - Added grace-window re-arm to prevent false errors from transient SSE idle events (v1.2.8)
  - Cancelled stale watchdog timers from previous prompts (v1.2.7)
  - Guarded async recovery against cross-turn clobbering (v1.2.7)
- **Tests**: stubbed WebSocket in event-pipeline tests for vitest/jsdom compatibility. Fixed test runner to use vitest instead of bun test.
- **Electron**: renamed app from "AX Code Desktop" to "AX Code" for consistency. Fixed electron-builder configuration to pass resolved electronVersion.
- **Docker**: kept vendored @ax-code/sdk dist in build context to prevent missing dependencies.
- **Dependencies**: overrode node-gyp to ^11 so native builds work on Python 3.12.

### Added

- **Testing**: added comprehensive vitest configuration with coverage reporting. Migrated all test files from bun test to vitest.

## [1.2.9] - 2026-06-19

### Fixed

- Sync: increased watchdog timeout from 12s to 60s and grace window from 30s to 60s to prevent false "no assistant response" errors on slower models or network conditions. The watchdog now waits longer before fabricating an error, giving the assistant more time to respond. This addresses persistent reports of the error appearing on second+ prompts even after previous fixes.

## [1.2.8] - 2026-06-18

### Fixed

- Sync: the accepted-prompt watchdog no longer fabricates a false "no assistant response" error when an SSE `session.idle` / `session.status:idle` event transiently clobbers busy→idle during the 30s prompt-accepted grace window. The grace window (`wasPromptRecentlyAccepted`) previously only guarded the status-poll/reconnect path (`resolveResyncedSessionStatus`), not the event-reducer's direct status writes. The watchdog's fabrication branch now checks `wasPromptRecentlyAccepted` and re-arms itself to fire again after the grace window expires, so transient grace-window clobbers do not produce false errors while genuinely dead turns (idle + no response after grace expires) are still caught. This fixes the "first prompt works, second prompt fails" pattern in v1.2.7.

## [1.2.7] - 2026-06-18

### Fixed

- Sync: stale accepted-prompt watchdog from a previous prompt no longer fires during the next prompt's turn and clobbers the busy status to idle. The watchdog timer is now cancelled when a new prompt is sent for the same session (`scheduleAcceptedPromptWatchdog` tracks and clears the previous timer via `acceptedPromptWatchdogTimers`). A defense-in-depth guard also prevents the idle-forcing branch from running when a newer user message exists without its own assistant reply. This was the root cause of the "The request was accepted, but no assistant response or error was produced" error appearing on every 2nd+ prompt in v1.2.6.
- Sync: the watchdog's async server-refetch recovery path (`recoverAcceptedPromptFromServer`) no longer clobbers a newer prompt's busy status. The `await` during recovery created a timing window where a new prompt could start; when recovery completed, it found the old prompt's completed response and forced idle based on `isSessionWorking()` alone — without checking whether a newer unanswered user message existed. Extracted `hasNewerUnansweredUserMessage` as a shared guard applied to both the initial-match and recovery branches.

## [1.2.6] - 2026-06-18

- Sync: the session watchdog (12s busy-to-idle timeout) no longer fires on 2nd+ prompts. `markPromptAccepted` now runs synchronously before the async `input.send()` call, closing the ~50-200ms race window where the periodic status poll could clobber the optimistic busy state to idle. Once clobbered, the watchdog's guard treated the existing idle status as a no-op, so it always timed out on every subsequent prompt. A regression test exercises the exact race across 4 consecutive prompts.

## [1.2.5] - 2026-06-18

- Origins (loopback): the request-security same-origin/CSRF check now treats `localhost`, `127.0.0.1`, and `[::1]` as interchangeable loopback addresses, so accessing the app via one when it is bound to another no longer fails the origin check. Host parsing now uses `new URL()` instead of a naive `host.split(':')`, which previously broke on bracketed IPv6 hosts (e.g. `[::1]:3000`).
- Passkeys: `getCurrentRequestOrigin` now derives the WebAuthn relying-party origin via `new URL().origin` (with a safe fallback) for consistent, IPv6-safe origin derivation across registration and authentication.
- Skills catalog (SSH parsing): the server-side `parseSkillRepoSource` and the client-side catalog label guesser now handle bracketed IPv6 SSH hosts (e.g. `git@[2001:db8::1]:group/repo.git`) and nested groups (`group/subgroup/repo`), instead of mis-splitting the host or dropping path segments. The UI label logic was extracted from `AddCatalogDialog` into a testable `catalogSourceLabels` module.
- Plugins: `isExactSemver` now correctly accepts combined pre-release + build metadata (e.g. `1.2.3-beta.1+build.5`) using proper semver character classes, instead of the overly loose previous pattern.

## [1.2.4] - 2026-06-18

- Terminal: when a backpressured SSE client disconnected before its socket drained, cleanup ended the response so the one-shot `drain` listener never fired, leaving the session's shared pty paused indefinitely. Because the pty is shared across all clients of the session and also feeds the output replay buffer, this froze terminal output for every remaining client and any later reconnect. Teardown now tracks whether this client left the pty paused and resumes it, mirroring the close/error/abort-aware drain handling already used by the ax-code SSE proxy.
- Event stream: when a client reconnected with a `Last-Event-ID` whose anchor had been evicted from the replay buffer (instead of merely being behind it), the bridge failed to recover. Both the server-side event-stream bridge and the browser-side event-stream layer now replay the full buffer when the anchor is missing/evicted, restoring a complete view after a gap.
- Sync: resolved reconnect, streaming, and watchdog correctness bugs in the UI sync layer.
- Electron: handle the reveal-path and open-file-in-app IPC messages; normalize fetched app-icon payloads before rendering; detect packaged Windows Terminal installs (in addition to portable) when resolving the default terminal.
- Build/tooling: TypeScript path aliases are now baseUrl-free; the desktop smoke workflow defaults to the current repo; the release smoke step honors the no-bundle flag; the About dialog's upstream link now points at the correct repo.

## [1.2.3] - 2026-06-17

- Server (critical): the dedicated `/api/session/:id/prompt_async` and `/command` proxy handlers now forward the real request body verbatim instead of `JSON.stringify(req.body ?? {})`. The `/api/session/*` routes intentionally bypass `express.json()` so the generic streaming proxy can forward raw bodies, which left `req.body` undefined and caused the handler to send `{}` to ax-code — no model, no parts — producing an opaque `InvalidRequestError` (400) for **every** prompt. The handler now reads the raw stream and forwards it as-is, parsing locally only to recover the message/command id for dedup. This was the root cause behind the prompt-send 400s that the earlier client-side model-guard work could not fix.
- Client: `sendMessage` now guards against an empty/undefined `providerID` or `modelID` and throws a clear, actionable error before sending, protecting every caller (assistant-fork, new-worktree, GitHub-issue, multi-run-fusion) — not just the ChatInput path. On a terminal non-OK response it also logs the rejected payload shape (provider/model/agent/variant + summarized parts) for diagnosis.
- Client: the stale-model error message now detects the real backend envelope (`details.resource === 'providerModel'` / "Provider model not found") instead of a `ProviderModelNotFoundError` name the backend never emits.
- Client: `sendMessage` now drops a file part `id` unless it is a valid `prt_` part id and regenerates a non-`msg`-prefixed message id when needed, since either bad prefix makes the backend reject the whole prompt with the same opaque 400.

## [1.2.2] - 2026-06-17

- Client: `sendMessage` now parses structured backend error bodies and maps `ProviderModelNotFoundError` (returned by `prompt_async` when the provider/model pair is stale) to a clear "The selected model is no longer available" message instead of surfacing the raw 400 JSON. Fixes #40.
- Client: `sendMessage` now omits the `agent` and `variant` fields from the prompt payload when they are unset, instead of serializing them as `null`. The AX Code backend rejects `null` for these fields with `InvalidRequestError` (400). The payload now uses conditional spread matching the `sendCommand` pattern.
- Client: removed dead `readFile`/`listFiles` methods that were never called and used `POST` against `GET`-only `/api/fs/read` and `/api/fs/list` endpoints. The actual implementations in `RuntimeAPIs` (`packages/web/src/api/files.ts`) are unaffected and use the correct verbs.
- Electron: support/help links now point at the AX Code monorepo (`defai-digital/ax-code`) rather than a separate desktop source repo.

## [1.2.1] - 2026-06-17

- Security: the `/api/fs/reveal` endpoint (reveal in Finder / Explorer) now resolves the requested path through the shared `resolveWorkspaceOrApprovedPathFromContext` authorization helper, rejecting paths outside the project workspace and the user's approved directories with HTTP 400. Previously it called `path.resolve()` directly, which allowed arbitrary filesystem paths to be opened in the host file explorer. This closes the last authorization gap among the filesystem endpoints, which otherwise already enforced workspace/approved-directory containment.

## [1.2.0] - 2026-06-17

- Release: minor version bump. No application changes since 1.1.9.

## [1.1.9] - 2026-06-17

- Provider: centralized provider fetch logic into a shared `providerApi` module with retry, parsing, and three read functions; refactored ProvidersPage and ProvidersSidebar to use it. Added SDK base URL normalization to prevent stale `/api/config` suffixes from breaking provider endpoints. Added proxy compatibility rewrite counters for diagnostic visibility.
- Desktop: prevented data loss in `moveDirectoryContents` and removed stale `useEffect` dependencies.

## [1.1.8] - 2026-06-16

- Proxy: the SSE forwarder (`/api/event`, `/api/global/event`) now signals `restarting: true` on its 503 when the AX Code upstream is unreachable, matching the established transient-unreachability contract from the generic API proxy error handler and the readiness gate. Previously it emitted a bare 503 (no `restarting`), which could dead-end EventSource clients instead of letting them reconnect/poll until ax-code recovers.

## [1.1.7] - 2026-06-16

- Tooling: ported the hardened minisign signer feature set from ax-engine_v5 into `scripts/minisign-artifacts.sh` and `scripts/minisign-keygen.sh`, while keeping the desktop-specific release key (`5B7AB63CD6D674BE`). The signing script now supports `--public-key-string` (verify with a raw key string, no `.pub` file), `--signature-dir`, `--keychain-service`/`--keychain-account` flags, `--pinned-public-key` override, and verify-with-string-or-file, with robust passphrase resolution (env > macOS Keychain > prompt), up-front path validation for accurate dry-runs, and a pinned-key fail-closed check. This is release tooling only; it does not change the shipped app or how released artifacts verify.

## [1.1.6] - 2026-06-16

- CI: enabled automatic release-asset signing in GitHub Actions by configuring the `AX_CODE_DESKTOP_MINISIGN_SECRET_KEY_B64` and `AX_CODE_DESKTOP_MINISIGN_PASSWORD` secrets and pinning the new desktop minisign public key in the verify workflows. Releases cut from this point forward are signed in CI directly, and the Homebrew cask is bumped automatically — no manual recovery signing or cask edit required.

## [1.1.5] - 2026-06-16

- Release: rotated the AX Code Desktop minisign release-signing key to a desktop-specific keypair (public key id `5B7AB63CD6D674BE`). The pinned public key in the signing script, verify workflows, README, and docs, plus the pinning tests, now reference the new key. Releases before this change were signed with the previous shared key (`8138FAD32CAD95BA`).

## [1.1.4] - 2026-06-16

- Security: hardened the desktop IPC origin guard, session IDs, and HTTP headers.
- Proxy: report `restarting` state when the AX Code upstream is unreachable so the UI surfaces the reconnect attempt instead of an opaque failure.
- UI: corrected a "below" typo in the multirun fork prompt template.

## [1.1.3] - 2026-06-14

- UI: fixed the first-run and cold-start provider load path so setup no longer dead-ends while provider configuration is still loading.
- CI: retried dependency installs to absorb transient GitHub tarball download failures during the main verification workflow.

## [1.1.2] - 2026-06-14

- Desktop: fixed Electron desktop update detection so the local desktop shell uses the native updater instead of the web update path.
- Desktop: normalized OS open-project paths before matching existing projects, preventing duplicate handling for equivalent dropped folder paths.

## [1.1.1] - 2026-06-14

- Desktop: added macOS and Windows OS shell handling so dropping a folder onto AX Code Desktop can add or activate that project.
- UI: fixed first-run provider loading and improved project knowledge detection for AGENTS.md files.
- Tests: kept the Electron open-path coverage compatible with the repository's Bun/Vitest test runner split.

## [1.1.0] - 2026-06-14

- Desktop: made the Electron shell the default desktop runtime and removed the legacy Tauri shell.
- Desktop: added VS Code-style zoom controls to the Electron View menu.
- UI: added the AutomatosX theme defaults and aligned add-provider and scrollbar highlights with the active theme color.
- Runtime: fixed desktop event delivery, SSH cleanup, and mini-chat hand-off reliability.

## [1.0.1] - 2026-06-12

- UI: added session activity badges, permission notifications, done-not-committed prompts, diff comment summaries, and loading/error polish for desktop workflows.
- Security: hardened AX Code integration startup/proxy handling and desktop-native path boundaries.
- Windows: corrected session sorting and async file reads in the desktop server proxy.

## [1.0.0] - 2026-06-11

- Desktop: hardened updater error handling, sidecar shutdown, resource path validation, and packaged search paths for the first stable AX Code Desktop release.
- Server: preserved leading slashes in file-search requests so desktop search endpoints resolve correctly in packaged builds.

## [0.12.1] - 2026-06-11

- Desktop: restored the leading slash in the packaged health-check URL so the desktop boot probe calls `/api/global/health` correctly.

## [0.12.0] - 2026-06-10

- Desktop: tightened the AX Code runtime boundary with shared endpoint contracts, SDK version gates, and runtime readiness forwarding.
- Server: tracked SDK handle exits and surfaced runtime readiness state through the desktop server health path.
- Performance: reduced desktop runtime overhead and moved integration paths toward the public AX Code UI/API surface.
- Internal: added boundary-hardening checks and planning docs for search index ownership and desktop runtime consolidation.

## [0.11.1] - 2026-06-08

- Config: reload providers, agents, commands, and skills in the background so settings changes no longer block the UI.
- Config: added shared background reload handling and route coverage for non-blocking AX Code config refreshes.

## [0.11.0] - 2026-06-08

- Desktop: isolated the managed AX Code runtime behind desktop-only bridge headers and hardened server access against browser-origin requests.
- Desktop: added startup diagnostics for packaged server failures, including manifest checks, executable checks, port checks, and log tailing.
- Release: added a packaged Electron smoke test gate so desktop release builds verify app startup before publishing.

## [0.10.2] - 2026-06-08

- UI: removed the remaining CSS mask rendering paths from scroll-shadow and reveal surfaces to avoid masked rendering artifacts.

## [0.10.1] - 2026-06-08

- Desktop: isolated the bundled web server into an Electron `utilityProcess` and moved renderer hot paths off unbounded synchronous work.
- Desktop: packaged the Electron server process explicitly and waits for graceful server shutdown before quit.
- Git/Remote SSH: hardened remote command probing by shell-quoting command names before execution.
- Sync/UI: kept sessions with pending questions visible while trimming event windows and bounded long-running in-memory Maps.
- CI: split Windows release builds by architecture to avoid cross-architecture native module reuse.

## [0.10.0] - 2026-06-08

- Security: removed browser/server voice, TTS, STT, and microphone permission surfaces from AX Code Desktop.
- Security: removed built-in Cloudflare/ngrok public tunnel provisioning and related CLI, settings, docs, and server routes.
- SDK: refreshed the vendored AX Code JavaScript SDK from `defai-digital/ax-code` and kept desktop integration on the current v2 app API.
- Desktop: completed the AX Code Desktop naming cleanup, English-only UI cleanup, and canonical AX Code package usage for remote SSH installs.
- Release: added Windows arm64 packaging support and per-architecture update manifest merging.

## [0.9.2] - 2026-06-07

- Release: moved minisign signing into the GitHub release workflow, pinned the release public key, and requires signature coverage before publishing release drafts.
- Desktop: refreshed the Windows icon asset used by Electron packaging.
- Docs: consolidated desktop documentation around the maintained web and Electron surfaces, including release, install, proxy, tunnel, and security guidance.

## [0.9.0] - 2026-06-06

- Release: added a guarded GitHub release publishing script with local validation, tag creation, workflow watching, and optional minisign signature upload.
- Release: documented minisign key generation, artifact signing, and the GitHub publishing workflow.
- Branding: refreshed web favicon and logo assets, including a 512px touch icon.

## [0.8.0] - 2026-06-06

- Git: surface fetch errors when resolving an existing remote branch instead of silently swallowing them.
- Settings: align settings copy with desktop support status.
- Cleanup: remove unused mobile context usage view, unused git sync translations, and redundant code paths.

## [0.7.0] - 2026-06-06

- Runtimes: removed the unsupported VS Code extension and mobile/PWA runtimes — the app now targets the desktop and web experiences only, dropping the associated dead code, layouts, and update branches.
- Git: clarified push behavior and removed the implicit auto-push of commits and branches.
- Docs: rewrote the README around desktop downloads and added direct release download links.
- Internal: centralized viewer-mode, browser-voice, and git-conflict preferences, moved legacy settings resources, and removed unused exports/parameters and stale comments.

## [0.6.6] - 2026-06-06

- Release: macOS desktop artifacts are now Apple Silicon only; release, smoke, Electron updater, and legacy Tauri updater manifest paths no longer build or require macOS x64 artifacts.
- Desktop/Windows: rebuilt the Windows app icon as a 256x256 ICO so electron-builder can produce the unsigned Windows installer and portable zip.

## [0.6.5] - 2026-06-06

- Branding: aligned the settings source namespace, notification fallbacks, issue template text, About dialog title, and theme metadata with AX Code Desktop while preserving legacy compatibility paths.

## [0.6.4] - 2026-06-06

- Release: fixed the desktop packaging pipeline — macOS and Windows builds now package correctly (electron-builder config and Windows binary resolution), and npm registry publishing is opt-in and non-fatal so it no longer blocks releases.

## [0.6.3] - 2026-06-06

- Release: the release workflow now skips signing, notarization, and npm publish gracefully when their secrets aren't configured, so a release still publishes unsigned desktop artifacts and the npm tarball instead of failing.

## [0.6.2] - 2026-06-05

- Chat: added an execution-mode selector (Manual / Autonomous / Supervised long-run) to the composer toolbar.
- Desktop: the in-app updater now uses AX Code's own release channel instead of surfacing inherited package metadata and release notes.
- Updates: the web/CLI update source is now configurable via env and no longer defaults to inherited upstream endpoints; with nothing configured it reports no update without phoning home.
- Desktop/Windows: added a portable zip build alongside the installer, and renamed the published npm tarball to ax-code-web.
- Chat: fixed a scroll-spy bookkeeping leak that retained detached nodes.

## [0.6.1] - 2026-06-05

- Desktop: renamed the packaged app to AX Code Desktop and removed the startup splash window.
- Desktop: fixed packaged startup failures caused by missing bundled server assets and JSONC parser internals.
- Chat: reduced send latency by lowering the upstream SSE reconnect delay.
- Sync: fixed relative changed-file path matching and an upstream SSE reader leak.

## Pre-Rebrand History

Earlier upstream history is intentionally omitted from this AX Code Desktop changelog. Current release notes should describe AX Code Desktop only; legacy implementation names belong in compatibility notes when they are required for paths, environment variables, or endpoint names.
