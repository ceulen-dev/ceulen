## 0.36.0 — 2026-12-12

**Security hardening, standing-context reduction, startup speedups, and cleaner packaging across the bundle.**

- **Lower standing context & faster startup**:
  - `ux` is now opt-in (`defaultMode: "off"`) and non-core (disableable via `ceulen.disabled`), saving ~5.7K standing tokens/turn on non-UI sessions.
  - `web_screenshot` and `web_interact` moved to `deferredTools` (loaded on demand via `tool_search`).
  - Situational direct tools (`herdr`, `munin_search`/`munin_get`/`munin_store`, `write_plan`, `goal`) dynamically deactivate when idle/unconfigured and re-activate live when entered or configured.
  - `/config` panel contributions now load lazily on panel open (not at startup or in child sessions), so Esc discards uncommitted edits cleanly and startup skips 21 sync config loads.
  - Backgrounded `fff`'s 15s initial scan and `rtk`'s availability probe; replaced synchronous `gh`/`ast-grep` `--version` startup spawns with fast PATH file checks (with Linux `/usr/bin/sg` disambiguation).
  - Removed per-turn mutable budget lines from `/goal`'s system prompt to keep provider prompt caches warm.
- **Security & reliability hardening**:
  - Unified `extensions/lib/settings-io.ts` (symlink-safe fail-closed `isProjectTrusted`, `0o600` atomic writes, corrupt-JSON write refusal) and `extensions/lib/tool-tiers.ts` (closing `READ_ONLY_TOOLS` / `DENIED_CHILD_TOOLS` drift between `plan` and `subagent`).
  - Hardened `permission` (canonicalized symlink containment + macOS symlink-prefix matching, `apply_patch` / `str_replace_editor` / `shell` coverage, explicit `deny`/`external_directory` enforcement during plan mode), `plan` shell gate (chained redirects, case-sensitive `git -c` vs `-C`, `fd -x`/`rg --pre`/`tar --checkpoint-action` confirmation), `sg` workspace containment, `a2a` (redirect auth stripping, IPv6 `[::]` fix, principal-keyed rate limiting, secret-first saves), `web` (cloud metadata SSRF blocks, 10 MiB body caps, Google redirect pinning), `repair` (crash-safe rename ordering, bounded carry buffer), `env.ts` (`$&`/`$$` replacement fix, crash-safe secret migration), and subprocess flags/timeouts across `cron`, `notify`, `gh`, and `serena`.
  - Added `isChildSession` / `childFactoryDepth` guards across `plan`, `advisor`, `rtk`, `a2a`, `fff`, `zai`, `web`, and bundle `session_start`, and fixed timer/listener/process-group leaks across `router`, `usage`, `web`, `rules`, and `subagent`.
- **Architecture, CI, packaging & docs**:
  - Replaced shallow API spread wrappers with prototype-safe `Proxy` wrappers in `extensions/index.ts`; fixed `/ceulen` active/deferred counts for disabled or unknown modules.
  - Extracted `usage/lib/context-panel.ts`, `fff/lib/helpers.ts`, `subagent/commands/review.ts`, and `extensions/lib/router-endpoint.ts`; broke all circular imports of `registry.ts` from modules.
  - Added auto-discovering `scripts/run-tests.mjs` (180 test files), fixed strict-mode TS across all test suites (zero `tsconfig.json` excludes), hardened `ci.yml` & `publish.yml`, excluded tests/dev scripts/`UPSTREAM` from npm tarballs (618 → 425 files, 8.38 → 5.89 MiB unpacked), slimmed `AGENTS.md` (128 KB → 9.8 KB) with extended docs in `docs/`, and synced `README.md` and skills.

## 0.35.2 — 2026-12-05

- Support Pi 1.8.0 in both peer dependency ranges.
- `/config` panel and submenu search now accept encoded printable keys (such
  as shifted letters and punctuation in xterm) on Pi 1.8.0. Older Pi releases
  keep their existing key handling.
- Pi 1.8.0 saves new sessions, forks and clones to the cwd's default session
  directory even when the original transcript was opened by path. Use
  `--session-dir` if you want them saved to a specific folder.

## 0.35.0 — 2026-12-02

**The two tools no session actually called now load on demand.** `classify` and
`str_replace_editor` are deferred; `apply_patch` and internal classifier
routing are unchanged.

Live A/B on the exact `router/combo/deepseek-v4.1-flash` route at `high`
(28 fresh sessions, MCP off): the first request declares **34 tools instead of
36** and reports ~**880 fewer input tokens (3.3%)** on matched tasks. Both
versions completed 8/10 initial trials inside the same time limit, and the
deferred arm recovered a deliberately failed `edit` with `apply_patch` 2/2.
Searches for the exact name with `limit: 1` loaded and ran the requested tool
4/4, at the cost of one extra model request when it is needed. This is a
standing-context reduction — not a measured speed or accuracy gain.

- **`classify` deferred** (`classifier` module): the model-facing tool moves to
  the registry's `deferredTools`. Internal routing — subagent tier/thinking,
  jfind's judge, plan's `planGate`, the think gate, web backend selection — goes
  through `askJev`, so it is untouched. Plan mode still treats it as read-only.
- **`str_replace_editor` deferred** (`repair` module): the DSH-pair legacy
  editor loads on demand. `apply_patch` stays direct because the edit-mismatch
  escalation names it, and `/rewind` never journaled this tool anyway. Plan mode
  still hard-blocks it.
- **Deliberately NOT changed**: Serena's seven navigation tools, the browser
  pair (`web_screenshot`/`web_interact` — use was concentrated in one UI
  session), Munin's search/get/store trio, `github`, `ux_audit`, and the
  lifecycle tools. Evidence for each is a small sample, and the cost of getting
  a first-step or terminal tool wrong is a lost session, not a few tokens.
- `registry.test.ts` pins the new tier next to the existing promoted-tool
  guards, so a silent revert fails CI. README's tool-loading paragraph now
  describes the mechanism instead of listing every direct tool, which had
  drifted twice.

## 0.34.1 — 2026-12-01

**Test-placement fix; the 0.34.0 tarball was built from the pre-fix tag.**

The v0.34.0 release published successfully, but the F3 CDP test drove
`runInteraction` — which SPAWNS a browser — from the `CdpConnection` describe
block, whose `beforeEach` does not point `CHROME_PATH` at the stub. On CI it
launched the runner's real Chrome and raced the 15 s `DevToolsActivePort`
deadline (`Error: Chrome did not expose a DevTools websocket within 15s`),
failing the first publish attempt. The fix moved the test into the block that
stubs `CHROME_PATH` and deleted a verbatim duplicate of the `waitForLoad` test
that had been left in both blocks (33 tests → 32).

That fix landed on `main` AFTER the tag was cut, so **`ceulen@0.34.0` on npm
contains the pre-fix test file** (runtime code is byte-identical — the diff is
`extensions/modules/web/test/cdp.test.ts` and nothing else). The tag is not
retagged, because a moved tag is a different object than the one anyone may
already have fetched; 0.34.1 carries the same runtime with the correct test.

Verified by extracting the published tarball and diffing it against the
checkout — `smoke-install.sh --require/--forbid` proves path presence, never
content, which is why the stale file slipped past the first release check.
Against a hostile stub (a `CHROME_PATH` script that logs and sleeps without
writing `DevToolsActivePort`), the old placement spawns 1 browser and fails,
the new one spawns 0 and passes.

No production code changed. `lib/cdp.ts` is untouched and its 15 s deadline is
correct for a real launch.

## 0.34.0 — 2026-12-01

**Four daily-coding workflows.** `/diff` + `/review` on one shared Git scope,
opt-in desktop notifications, guarded file `/rewind`, and isolated `/btw` side
questions. No new dependencies, no new model-facing tools (the `notify` tool
stays as it was), no Pi core changes. Notifications and rewind capture are off
by default.

- **`/diff` and `/review` share ONE Git scope** (`subagent` module,
  `lib/review-scope.ts` + `lib/review-commands.ts` + `lib/diff-view.ts`).
  Scope = `HEAD → index` + `index → working tree` + non-ignored untracked;
  `--base <ref>` swaps the first comparison to that ref's merge base;
  `-- <path>` takes ONE literal path (spaced paths survive — the marker is
  located as a standalone `--` TOKEN, never `indexOf("--")`, which matches
  inside `--base`). Read-only by construction: argv-only git with
  `--literal-pathspecs`, `--no-ext-diff`, `--no-textconv`,
  `GIT_OPTIONAL_LOCKS=0`; no index/ref/worktree mutation; symlinks never
  followed; binaries, symlinks, oversized and credential-like paths named with
  a reason; 64 KiB per file / 256 KiB total with `partial` flagged.
  `--binary` is deliberately NOT passed — it makes git emit a full base85 copy
  of both sides of every changed binary into memory before any cap applies,
  while without it a binary change is one `Binary files … differ` marker line.
  The staleness fingerprint is `rev-parse HEAD` + `sha1(git status --porcelain
  -z)`, never `write-tree` (which writes tree objects into the ODB).
  `/diff` renders a scrollable overlay (esc/q, ↑↓/PgUp/PgDn/g/G) or
  host-visible text off TUI, and needs no model. `/review` runs the bundled
  `reviewer` as a LEAN SDK child with a HARDCODED `read,grep,find,ls` tool
  list (`loadExtensions:false`, no worktree merge — a local reviewer override
  cannot smuggle bash in), `runWithModelFallback` over the reviewer's role
  chain, `reviewer.md`'s timeout plus a 10-minute wall cap, cancellable. A
  malformed response or a failed child says **Review failed**, never "no
  findings"; a fingerprint that changed mid-run labels the report stale. It
  persists a `ceulen-review` custom ENTRY (not a message), so the verdict never
  enters model context. **`/review` sends the selected code to your reviewer
  model provider** — hygiene, not a data-loss-prevention boundary.
- **`extensions/lib/host-output.ts` — non-TUI output cannot use
  `process.stdout.write`.** pi calls `takeOverStdout()` for EVERY
  non-interactive mode and the takeover REPLACES `process.stdout.write` with a
  stderr forwarder, so `pi -p '/diff' > out.txt` produced an EMPTY file.
  `emitToHost` writes fd 1 directly in print mode (injectable `writeFd` seam),
  goes through `ctx.ui.notify` for RPC, and emits nothing in json mode;
  `reportToHost` is the status/error path (`ctx.ui.notify` is a no-op in print
  mode, so `pi -p '/diff --bogus'` used to exit 0 with empty output). Both
  REFUSE child sessions, and the handlers gate on `isChildSession` too: a
  subagent/a2a child shares this process at mode `"print"`, and pi's `prompt()`
  expands extension commands from task text by default, so a peer message of
  `/diff` would otherwise dump the HOST repository's diff into the host's
  stdout (or spend the host's reviewer model). Because `/diff` persists no
  entry, json mode appends a `ceulen-diff` entry instead.
- **`extensions/lib/real-path.ts` — path containment canonicalizes BOTH sides.**
  `git rev-parse --show-toplevel` prints the RESOLVED root while `ctx.cwd` can
  sit behind a symlinked ancestor (macOS `/var` → `/private/var`), which made
  every path look "outside the worktree" and silently disabled the feature.
  `canonicalPathLoose` resolves the deepest existing ancestor (a create has no
  leaf yet); `canonicalPathKeepLeaf` resolves the DIRECTORY only so a symlinked
  LEAF stays visible to the refusal check instead of being followed.
- **notify grew an automatic half** (`notify/lib/auto.ts`, a PURE state machine
  fed by `agent_start` / `agent_settled` / `ui_prompt_start` /
  `ui_prompt_end`, injected clock+timers so tests drive fake time). Two
  GLOBAL-only opt-in toggles in `/config` → Interaction → Notifications:
  `notify.onQuestion` (2 s while the agent is BLOCKED on a prompt) and
  `notify.onComplete` (runs ≥15 s, 1 s grace cancelled by a new `agent_start`
  so retries, queued follow-ups and goal continuations are one piece of work).
  Messages are STATIC — `Pi needs input` / `Pi finished`; prompt titles, tool
  text and paths never leave the process. Aborted and failed runs never ping
  (`failed` is not on pi's `AgentSettledEvent`, so the module tracks the last
  assistant `stopReason` on `message_end`). Delivery is fire-and-forget off the
  lifecycle barrier, one ping per kind per 10 s, gated on an interactive host
  TUI plus `isChildSession` (a child must not ring the HOST's desktop). Idle
  command dialogs are ignored by `kind === "custom"`, NOT by title — a prompt
  title is caller text (plan mode's `ask_user_question` passes the raw
  question), so a substring match on "diff" would silently suppress the ping
  for "Should I commit the diff?"; `PI_NOTIFY_IDLE_DIALOGS` remains the escape
  hatch.
- **`/rewind`** (opt-in `repair.rewind`, default false, NO capture while off) —
  file-only undo for THIS session's wrapped `write` / `edit` (including the
  trim-retry path) / single-file non-rename `apply_patch`. In memory only
  (newest 20 records, 256 KiB per before/after image), bound to
  `<sessionId>|<repoRoot>`, cleared on session_start/shutdown — a resumed
  session has no restore history, and a user's file bytes are never written
  anywhere. Capture is an injected optional seam on `wrapToolDefinition` (so
  every existing caller keeps working) and wraps only the FINAL operation (a
  failed first edit attempt wrote nothing). Refusals are silent skips:
  non-worktree, outside the worktree, `.git`, credential-like, gitignored,
  symlinked component or leaf, hard-linked, binary, over the image cap,
  non-regular, missing parent, unresolved conflict, unchanged bytes. A restore
  re-validates from scratch (same session+worktree, unchanged `HEAD`, unchanged
  index entry, contained, regular, unchanged mode, current bytes still equal
  the recorded post-edit image) and refuses with **zero changes** on any drift,
  pointing at `/diff`; the check runs twice, the second immediately before the
  write/unlink. Writes are same-directory temp (`O_EXCL`, same mode) + rename;
  the record is consumed only after success and repair's mtime baseline is
  refreshed. Refuses while plan mode is active, while the session is not idle,
  or for child sessions. Conversations are `/tree`; this is file-only.
- **`btw` module** — `/btw <question>` is ONE tool-free isolated call on the
  CURRENT model (no fallback chain, no model knob); bare `/btw` recalls the
  latest answer on the branch with NO model call; `/btw cancel` aborts. The
  excerpt is the branch projected through `buildSessionContext` at the captured
  leaf, keeping ONLY visible user/assistant text PLUS the compaction/branch
  summary — pi emits those as their OWN roles and only `convertToLlm` turns
  them into user text, so a `user|assistant` filter would drop the whole
  compacted history after a compaction. Clipping is ONE pass on the FINAL
  payload (16 KiB, `clipTail` walks by CODE POINT so a multibyte character is
  never split), so the framing, the omission marker and the question are all
  inside the budget and the newest turn survives. The excerpt is treated as
  DATA. Answers persist as a `ceulen-btw` custom ENTRY — never
  `sendMessage`/`sendUserMessage`, so they cannot enter the main model's
  context. At most one call in flight; completion is gated on a GENERATION
  counter (session_start/shutdown/`session_tree`), so a stale answer is
  discarded even though the main turn legitimately advances the leaf id.
  Non-TUI hosts await a bounded call and emit through `emitToHost`. A
  standalone `pi-plan` ships its own `/btw` — remove it, the conflict guard
  refuses the duplicate.
- **Print-mode epilogue, documented not "fixed".** `pi -p '/btw …'` prints the
  answer and then reprints the PREVIOUS turn's assistant message
  (`dist/modes/print-mode.js` reprints the last assistant message in session
  state after every prompt, even one that produced none). Proven by
  `/btw cancel` — no model call, same trailing line — and by `/repair`
  (pre-existing, untouched). `--mode json` is unaffected; `host-output.test.ts`
  pins "one chunk per call, no fallback emit" so a REAL duplicate cannot hide
  behind that epilogue.
- **Docs**: README sections for `/diff`+`/review`, notify, `/rewind`, `btw`;
  AGENTS.md carries the load-bearing invariants (read-only git flags, the
  standalone-`--` parser, `kind === "custom"` idle-dialog rule, the rewind
  refusal list, the btw summary-role trap).

Verified: `tsc --noEmit` clean, `npm test` **3259 tests / 3256 pass / 0 fail**
(baseline before the work: 3149), `npm pack --dry-run` ships 618 files. Live
against a real installation: `/diff` (three change classes matching `git
status`, `.env` excluded, spaced path, `--base`, unknown ref, outside-repo, json
`ceulen-diff` entry), `/review` (real model, evidence finding with file:line,
`git status` + `HEAD` identical afterwards), `/rewind` (dirty pre-state
restored, created-file removal leaving the neighbour intact, four refusals with
zero changes), `/btw` (real context recall, `type:"custom"` in the session
file), notify (real `osascript`, 2 s threshold, failed run silent, continuation
cancels the pending completion), `/diff` TUI (exact height, zero overflow at
20–120 columns, `G` reaching the last line of a 404-line diff).

Declared ceilings: `/rewind`'s pre-write recheck is not an OS compare-and-swap
(a process racing the final `rename`/`unlink` itself is undetectable); live
interactive TUI sessions were not exercised in this environment — renderers and
key handlers are unit-tested and the handlers are driven through a fake host.

## 0.33.0 — 2026-11-30

**Pi 1.7.0 compatibility.** Audited surface by surface by diffing the two
installed trees (1.6.1 against the managed 1.7.0 release).

- **Peer range** `>=0.99.1 <1.7.0` → `>=0.99.1 <1.8.0` for
  `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`; the lockfile
  now resolves both to 1.7.0.
- **One dead pi-settings row removed.** pi 1.7.0 deleted install telemetry
  entirely — the `/api/report-install` endpoint, the `enableInstallTelemetry`
  setting, and `getEnableInstallTelemetry()`/`setEnableInstallTelemetry()`.
  `/config` carried a `pi.enableInstallTelemetry` row whose getter ran at
  group-build time, so on 1.7.0 the whole pi-settings section threw and fell
  into the **Failed sections** tab. The row is gone; stock `/settings` dropped
  its own `install-telemetry` row in the same release, so this restores parity
  rather than losing a control. A stale `enableInstallTelemetry` key in a
  user's settings.json is ignored by pi.
- **Everything else verified unchanged.** `dist/core/extensions/` (types,
  runner, loader) is byte-identical, as are resource-loader, package-manager,
  theme-schema, trust-manager, agent-session, model-runtime, model-registry and
  RPC mode. Root exports have zero diff; all 44 `SettingsManager` getters and
  49 setters `/config` uses still exist (only the telemetry pair is gone).
  pi-tui 1.7.0 adds program-resume (OSC 7577) reporting — additive; every
  symbol ceulen imports is present, and so are the composer's duck-typed
  surfaces. The new `--agent-dir` flag is applied by `main()` before any
  extension loads, so ceulen's agent-dir reads are unaffected.

## 0.32.0 — 2026-11-26

**Pi 1.6.1 compatibility + the Munin server write gate.** Everything here was
found by running against the real packages, not by reading them.

- **Peer range** `>=0.99.1 <1.6.0` → `>=0.99.1 <1.7.0` for
  `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`; the lockfile
  now resolves both to 1.6.1 (peer auto-installs, not devDependencies).
- **One broken pi-settings row, one broken test cast.** pi 1.6.1 deleted
  `getShowCacheMissNotices`/`setShowCacheMissNotices` in favour of four
  independent notice toggles, so `/config` carried a row whose getter no longer
  existed; and pi-tui's `render()` now returns `readonly string[]`, which broke
  one `as` cast in `steering/test/think.test.ts` (runtime unchanged).
- **`/config` now renders the four notice toggles** — `pi.notices.cacheMisses`,
  `.cacheWarming`, `.compactionCosts`, `.reasoningDrops` on Model → Efficiency,
  labels/descriptions taken verbatim from stock, each writing ONLY its own key
  through `setNotice(key, …)`.
- **`/config` no longer dies with one broken section.** The build path is
  isolated per section (`safe(name, build)` in `assemble()`): a contribution
  whose `groups()` throws loses only its own rows and is disclosed in a trailing
  **Failed sections** tab, while the rest of the panel — pi settings, plugins,
  healthy modules — still renders. `rebuildOnCommit` inherits it. A contribution
  FACTORY that throws is guarded separately where the factories are built (it
  runs outside `assemble()`, so the per-section wrap alone would not catch it)
  and its message is seeded into the same **Failed sections** tab. The save path
  already isolated per module.
- **Munin SDK re-vendored 1.5.0 → 1.6.0 at `extensions/modules/munin/lib/sdk/`**
  (upstream dist/*.js + *.d.ts translated one file per JS/d.ts pair, zero deps),
  with five marked local deltas: a cache keyed `${baseUrl}|${apiKey}` (upstream
  cached ONE un-keyed global, so switching servers read the wrong server's
  capabilities), a `timeoutMs` on `fetchCapabilities` (upstream still has none),
  an exported `CLIENT_VERSION`, a new pre-write version gate, and the
  `ERR_CLIENT_OUTDATED`/`clients` type additions.
- **The server gates writes on the envelope client version** — measured:
  `/api/mcp/capabilities` advertises `clients["@kalera/munin-sdk"].minimum =
  1.6.0`, and a write whose envelope says `1.5.0` is rejected with
  `ERR_CLIENT_OUTDATED` ("This write was NOT saved") no matter how correct the
  rest of the request is. Reads are NOT gated, which is why only storing failed.
  The vendored constant is now `CLIENT_VERSION = "1.6.0"`, and `test/sdk.test.ts`
  parses the vendor header in `lib/sdk/index.ts` so the two can never drift
  again.
- **`ERR_CLIENT_OUTDATED` gets its own error path**: `callMunin` replaces the
  server's "install the npm package / update the Claude Code plugin" advice with
  "ceulen vendors the SDK — upgrade ceulen", preserving `cause` and `code`, and
  never routing it through `remediatedError` (a vendored SDK cannot be fixed by
  npm). The SDK also refuses such a write BEFORE the POST when capabilities
  advertise a higher minimum (missing/malformed minimum fails open — the server
  stays authoritative). The gate is keyed on `isWriteAction`, not on
  `ensureCapability`, so `delete` — a real write that skips the capability
  check — is gated too. `munin_capabilities` prints each client's minimum/latest
  so the gate is observable.
- **`writeQueue: false` is documented as a ceiling**, not an accident: a write
  during a maintenance window fails loudly instead of being saved to `~/.munin`
  and replayed. `maintenance.ts`/`writeQueue.ts`/`node/fileWriteQueue.ts` are
  vendored so flipping that one boolean turns the queue on.
- `classifyError` now names `client_outdated` and `maintenance` (so `withRetry`
  never retries a maintenance window, and the `tool_result` sanitizer — which
  re-classifies from TEXT alone — names the failure class instead of
  "Munin unknown error").

## 0.31.0 — 2026-11-23

DeepSeek V4 tool-selection guidance stops overriding a prerequisite read, and
the `bash`-first hint stops mis-firing on "after" clauses.

- **Selection guidance** (`steering.selectionGuidance`, DeepSeek V4 only) no
  longer pushes one `codemode` script for every batch. It now says "use a
  direct call for one simple step; batch independent calls in one round
  (parallel direct calls, **or** codemode with `Promise.allSettled` to filter
  or compute in place)". Live Herdr run on `router/combo/deepseek-v4.1-flash`:
  the four-file sum task dropped from 2 tool rounds to 1 (four parallel
  `read` calls, then one `bash`), which the previous codemode-first wording
  never produced.
- **`runTaskFirstToolHint`** used to fire on any execution verb anywhere in the
  prompt, so "Read `fixtures/runbook.txt`, then run its command" got a
  "FIRST tool call MUST be bash … Do NOT call read first" hint that directly
  contradicted the read the task requires (live-observed: Flash read the file,
  then re-read it because the reminder demanded compliance). Suppressed when a
  read/open/review/check precedes the first execution verb, and when an
  `after you read` / `after reading` clause makes the read a prerequisite.
- **Scoped to the first execution clause**: "Run the tests, then deploy after
  reviewing the results" keeps the `bash`-first hint — the review gates the
  deploy, not the tests. An earlier revision scanned the whole suffix and
  silently dropped the hint there.

## 0.30.0 — 2026-11-22

Three DeepSeek Harness enrichments in the **repair** module — all-model, all
handlers (no new tool, no new module), plus the hardening that live panes and
review forced out of the spill recovery hint.

- **`repair.spillMaxTokens`** (default 12500 = DSH's base-preset
  `maxInlineTokens`, `0` disables) — a tool result over the budget keeps its
  head and tail (DSH's half-budget-per-end retention, surrogate-pair-safe), the
  full text lands in a private per-process temp file, and the notice names the
  path. Estimation is DSH's fixed density (`ceil(chars/4) + 4` per text block),
  so there is no tokenizer dependency. **Scope is returned content**: pi's
  `read`/`bash` truncate inside the tool before `tool_result` fires, so their
  dropped bytes are unrecoverable at this seam and those results are excluded —
  keyed on `details.truncation.truncated` / `details.fullOutputPath` METADATA,
  never on notice text, so a wrapped read of a file that merely *contains*
  "Use offset=" still spills. The beneficiaries are the tools with no
  self-truncation (subagent reports, `github pr_diff`, `web_extract`, `munin_*`).
- **`repair.repeatReminder`** (default on) — an advisory footer on the
  3rd/5th/8th consecutive call with identical arguments (deep key-sorted
  canonicalization, so property order is irrelevant). It never blocks: the call
  runs and its real output survives, which is what distinguishes it from the two
  guards that refuse (permission's doom-loop on denied calls, munin's dampener —
  whose `munin_*` tools are excluded here). A new user message resets the chain;
  nested calls are skipped.
- **`repair.clock`** (default off) + `repair.clockRefreshMs` (default 600000) —
  pi injects no model-visible date/time anywhere (`system-prompt.js` renders with
  `timestamp: 0`), so a long goal/cron session cannot tell when "today" is. A
  `ceulen-clock` custom message carries an ISO stamp with numeric offset + IANA
  zone and the elapsed span, one injection per refresh window so the appended
  message stays out of the cache-churn path.

**Spill recovery is an executable hint, and it took four rounds of live-pane
findings to get right.** Each was measured, not theorised:

1. A hardcoded `head -c 50000` costs 12,504 estimated tokens — *over* the
   12,500 default — so the recovery re-spilled and the model looped. The page
   size is now derived from the ACTIVE budget.
2. `read` is never a safe recovery: the spill file exceeds the budget by
   definition, and pi's read has no byte-budget parameter. A 100-line read at
   budget 2000 cost 2,254 tokens and respilled live. The hint always pages by
   bytes through `bash`.
3. A raw `head -c` splits multibyte characters at the page boundary, and bash
   decodes each page independently, so a 3-byte character straddling the cut is
   lost in **both** pages. Pages now pass through `iconv -c` and print their own
   next offset, so a trimmed byte is re-read whole.
4. pi's bash caps at **both** 2000 lines and 50 KiB, truncating with
   `truncateTail` — it drops the page's HEAD while the offset has already
   advanced past it (measured: 2,083 lines → 83 lines / 247 bytes lost). Pages
   are now clamped on three axes (token budget, `minLine × 1900`, and 45,000
   bytes) and piped through `head -n`.

- **Tests** — `spill`, `repeat-reminder`, `clock`, `dsh-enrichments` and
  `spill-utf8` suites (66 new cases). The spill tests run the notice's OWN
  emitted command and reassemble, and every page is validated by passing its RAW
  output — offset marker included — through pi's real `truncateTail`, because a
  text assertion cannot see any of the four failures above.
- **AGENTS.md** — the repair section documents the three features, the
  returned-content scope, the metadata-only exclusions, and the binding
  thresholds of the page clamps (the 99,996-byte window requires `minLine ≥ 53`;
  the over-cap region starts at 27) so the documented blast radius cannot drift
  from the code.

# Changelog
## 0.29.2 — 2026-11-22

Verification tooling only — no module, setting, or tool behavior changed.

- **`scripts/audit-attestations.sh`** — audits the attestation endpoint for
  every published version, which is what a claim like "no earlier release has
  provenance" actually requires. Classification is three-way and only a **404**
  counts as absent: a 429/5xx, a transport failure, or a malformed 200 (non-JSON,
  missing/empty `attestations`, attestation without `predicateType`) is an
  ERROR, and any ERROR makes the script exit non-zero. It also verifies its own
  cover invariant, so a bucket that silently absorbs anomalies cannot make a
  broken audit look clean.
- **`scripts/verify-provenance.sh`** — one release; fails unless
  `https://slsa.dev/provenance/v1` is present. HTTP 200 is not the gate, and
  neither is a bare `publish/v0.1` attestation.
- **`scripts/check-provenance-fixtures.sh`** — extracts the fixture bodies from
  AGENTS.md's own grep-vs-parse table and re-runs both matchers on each, so the
  documented table cannot drift from the measurement.
- **Tests** — `audit-attestations.test.sh` (10 cases: clean history, 429, 500,
  non-JSON 200, missing `attestations`, empty array, missing `predicateType`,
  unreadable packument, truncated 404 body, SLSA URL outside `predicateType`)
  and `check-provenance-fixtures.test.sh` (7 cases, verifying the verifier).
  Both run under `npm test`.
- **AGENTS.md Release flow** corrected: provenance is the `--provenance` flag and
  not implied by `id-token: write`; read a tool's own exit status rather than a
  pipeline's; capture a response body before matching it; parse the JSON and
  require exact `attestations[].predicateType` equality (a substring match
  accepts the URL sitting in an `error` field or an unrelated `description`).

## 0.29.1 — 2026-11-22

- **npm provenance actually enabled.** `publish.yml` ran `npm publish --access
  public` and nothing else; `id-token: write` permits provenance but does not
  request it. Checked **all 31 published versions** against the registry
  (`dist.attestations` in the packument, plus the attestation endpoint for a
  sample): **none** carries an attestation except this one (0.29.1). The flag
  is now `--provenance` on the publish command, and AGENTS.md documents the
  check so a workflow permissions block is never mistaken for evidence again.
  The check itself is predicate-based, not status-based: two distinct
  attestations can appear — npm's own publish recording (`publish/v0.1`) and the
  SLSA build provenance — and only the latter is a build-provenance claim, so an
  HTTP 200 (or a `publish/v0.1` alone) does not establish it.
  `scripts/verify-provenance.sh <version>` fails unless
  `https://slsa.dev/provenance/v1` is present. Endpoint checked on all 31
  published versions: 0.29.1 is the only 200 (both predicates); the other 30
  return 404 with neither.
- Nothing else changed: no module, setting, or tool behavior differs from
  0.29.0.

## 0.29.0 — 2026-11-22

**The ds-anchor is gone; DeepSeek gets the composition DSH actually ships.**

- **`ds-anchor` DELETED** (steering). The first-request bootstrap — swap the
  wire prompt to the DSH minimal persona and the tool list to
  `bash`/`str_replace_editor` — was measured to make DeepSeek V4.1 Flash
  *worse*: 3/5 on cold tool fixtures with it on versus 5/5 with it off and 5/5
  with steering unloaded, because the pair-only request #1 hides `codemode` and
  `tool_search` and explicit requests for them ended without any tool call
  before promotion. DeepSeek Harness itself dropped that composition on
  2026-09-03 ("one file-mutation interface = the shell"); its benchmark scores
  belong to the persistent-shell whole-task composition, not a first-round
  bootstrap. Removed with it: `steering.dsAnchor`, `steering.weNeed`, both
  `/config` rows, the `/steering` anchor state and trace, and the anchor tests.
  Existing settings files need no migration — the reader ignores unknown keys.
  Everything else in steering (first-tool hints, selection guidance, strict
  Serena, reasoning strip, error recovery, apply_patch preference) is unchanged.
- **`repair.persistentBash` (new, default off)** brings the DSH
  `tool-bash-persistent` behavior: ONE long-lived `bash --noprofile --norc` per
  session over pi's own `BashOperations` seam, so working directory, exported
  variables, functions, and background jobs survive across bash calls. Framing
  is DSH's single physical line — `command builtin eval $'…'; command builtin
  printf '<marker>%s\n' "$?"` — so a syntactically incomplete command is a
  syntax error instead of a swallowed completion marker. `command builtin` (not
  bare, not `builtin` alone) is load-bearing: `printf()`, `eval()`, and even
  `builtin()` are shadowable by a function the model defined in an earlier call,
  and a suppressed marker makes a *successful* command hang until the timeout
  (`builtin` is itself resolved by name; `command` is what escapes that).
  Reset-never-repair: exit, timeout, abort, or shell death kills the process
  group and the next call starts fresh.
- **A default per-command deadline (300 s)** applies when the caller supplies no
  `timeout`. pi's bash timeout is optional, and without a floor one stuck command
  would wedge the shell *and every queued call behind it* forever with no reset
  to recover by. An explicit `timeout` still wins.
- **Plan mode always runs one-shot.** While plan mode is active the wrapper
  delegates to pi's stateless local shell: the plan gate auto-allows reads by
  command text, and a shell retaining a pre-plan `cd`, function, or alias could
  change what that text actually does. The persistent shell is left untouched —
  verified by process identity (same `$$` before and after, different per-call
  `$$` inside) — its pre-plan state resumes on exit, and plan-mode mutations are
  discarded. While `persistentBash` is on, `autoBg` is suspended: a
  backgrounded queued exec would park later foreground calls behind the job, and
  the shell's own `&` backgrounding is the taught model.

## 0.28.2 — 2026-11-20

- DeepSeek V4.1 Flash gets the same minimal-mode bootstrap as V4 Pro, including
  `router/combo/deepseek-v4.1-flash`. The full prompt now returns with the full
  tool catalog after the first assistant reply, even within the same turn.
  Both models get loadout-aware tool guidance for exact paths, file and symbol
  search, codemode batching, and targeted tool discovery.

## 0.28.1 — 2026-11-18

**Serena actually works, and models actually reach for it.** Two independent
faults sat behind "serena tools are never used": the module was never able to
run on serena-agent 2.x, and its tools were unreachable in practice.

- **serena-agent 2.x compatibility** (probed live against 2.1.0; the bridge was
  written for 1.2.x, so every path below failed). `LanguageBackend.from_str` is
  gone — resolution moved to `LanguageBackendRegistry.get_instance().resolve`;
  `resolve_language_backend` accepts both, and an invalid
  `SERENA_LANGUAGE_BACKEND` now reports the offending value plus the valid keys
  instead of an opaque `AttributeError`. New configs default to the **REPL**
  agent interface (one `serena_repl` tool), which broke every
  `get_tool_by_name(...).apply_ex(...)` call with "Tool 'x' is not active" —
  `load_bridge_config` now forces `AgentInterface.TOOLS`. The
  `LanguageServerSymbolRetriever` must be built inside `agent.execute_task` or
  it raises "language server manager is not initialized". And
  `check_onboarding_performed` was DELETED upstream, so that worker action
  derives the answer from the `memory_maintenance` memory instead.
  `serena_status`/`serena_list_tools` no longer crash on the missing enum
  `.value`.
- **Navigation tier promoted to direct.** The seven navigation tools
  (`get_symbols_overview`, `find_symbol`, `find_referencing_symbols`,
  `find_declaration`, `find_implementations`, `search_for_pattern`,
  `get_diagnostics_for_file`) are declared from request #1; the editing tail
  and ops helpers stay deferred. Across 56 recorded sessions the `tool_search`
  gate was crossed 8 times and `serena_*` invoked **once** — and Serena-first
  runs BEFORE read/grep, so the tools it replaces can never be the discovery
  trigger. `SERENA_FIRST_GUIDANCE` no longer tells the model to go load them
  (it claimed the tier was deferred long after that stopped being the
  workaround); a test pins the wording and `registry.test.ts` guards the tier
  split.

Verified in fresh sessions: 37 declared tools including exactly the 7, deferred
tail still loadable via `tool_search`, guidance injected without the
tool_search instruction, and unprompted behavior calling `serena_find_symbol`
then `serena_find_referencing_symbols`. Bridge actions 10/10 pass end-to-end
through the real `SerenaWorkerClient`; `tsc --noEmit` clean; `npm test`
**3020 pass / 0 fail / 3 env-gated skips**.

## 0.28.0 — 2026-11-18

**Rex is now a first-class subagent delegation backend.** ceulen's visible-pane
delegation knew the herdr TUI (`HERDR_ENV`) and the Herdr desktop app
(`HC_TERMINAL_ID`, herdr-app + `hc`) — inside **Rex** (the `rex` CLI + server,
`REX_SESSION`) every dispatch silently fell back to the in-process SDK runner
and the `herdr` control tool refused to run at all. New
`subagent/lib/rex.ts` plus a runner/control-tool rewire fixes that: one WINDOW
per agent type (`rex window new`, adopted when already labelled), one PANE per
instance (`rex split` beside the window's last tiled block), the child pi
started by the block's command with the same persona/model/thinking/tools
contract, and reports through the same file/inline delivery contract.

- **Auto-detection, no new settings.** `REX_SESSION` plus a `rex` binary that
  answers `rex version` (Rex has no `--version`) selects the backend.
  Resolution order is herdr TUI → rex → herdr-app → sdk, and an explicit
  `runner:"herdr"` still keeps its "not running inside herdr" error instead of
  silently re-routing. `subagent.herdr:"off"` and the `PI_SUBAGENT_HERDR=off`
  child guard disable delegation on all three backends.
- **No turn-following primitive, so the turn proof is a timestamp.** `rex wait`
  waits for a block to EXIT, which is useless for a long-lived pi, so
  `promptRexAndWait` is built from `program_status` polling (OSC 7501, which pi
  publishes): readiness gate → `block send` + `block send-key enter` → poll.
  With no turn counter, a settle is accepted only when the ROOT status record's
  `updated_at` moved past the pre-paste baseline (or the child was seen
  working), so a paste that never submitted reports "pasted but never
  submitted" instead of being collected as a success.
- **`format` answers a head slice.** Any reply carrying a blob `id` is re-read
  from `total - N` via `blob_read`; asking for the whole scrollback would park
  megabytes in the parent's context, and trusting the head silently returned
  boot chrome instead of the child's reply (found live while gating this
  release).
- **Rex children DO get environment variables** by way of a `/usr/bin/env`
  command wrapper — unlike herdr-app — so they carry the advisor review marker
  (the parent waits for the child's own advisor before collecting) *and* the
  `PI_SUBAGENT_HERDR=off` recursion guard plus `CEULEN_THINK_GATE_OFF=1`.
- **Echo is never a report.** A pane capture is cut to the text after the
  delivery contract (falling back to the task echo), and an echo-only pane
  yields no output, so the dispatch fails loudly.
- **Full control surface, scoped.** The `herdr` tool gained a rex branch for
  list/status/read/prompt/cancel/focus/close-tab/forget. Mutating actions only
  touch agents this session delegated, `close-tab` closes the rex WINDOW and
  refuses while a sibling is busy or its state is unverifiable, and adopted
  windows (label match) are never close-eligible. `RunnerKind`,
  `SubagentDetails.runner` and the widget's pane-label gate all carry `rex`.
- **CLI quirks encoded, each with a regression test:** `rex block call` takes
  SHORT method names (the fully-qualified name is rejected), and
  `rex session inspect` takes the session POSITIONALLY and rejects the global
  `-s` prefix (the prefixed form made every window adoption fail with "window
  has no block to split beside").

Verified: `tsc --noEmit` clean; full `npm test` **3019 pass / 0 fail / 3
env-gated skips** (32 of them in the new `test/rex.test.ts`); `npm pack
--dry-run` ships `lib/rex.ts` + its suite. Live-verified against a running Rex
server: single dispatch, window adoption, write-capable report-file agents,
parallel (multi-agent-type) and chain (`{previous}`) modes, read-only inline
collection, the full `herdr` control surface (including the busy-sibling
refusal and stale-entry `forget`), `runner:"sdk"` pinning, and
`background:true` correctly staying in-process with an honest receipt.

## 0.27.0 — 2026-11-17

**herdr-app is now a first-class subagent delegation backend.** ceulen's
visible-pane delegation only knew the herdr TUI (`herdr` CLI, `HERDR_ENV`), so
inside the Herdr desktop app (`HC_TERMINAL_ID`, `herdr-app` + herdr-core `hc`)
every dispatch silently fell back to the in-process SDK runner and the `herdr`
control tool refused to run at all. New `subagent/lib/herdr-app.ts` plus a
runner/control-tool rewire fixes that: one tab per agent type
(`herdr-app do tab.new`), one pane per instance, tasks via `hc send --wait`,
reports via the same file/inline contract, and the full
list/status/read/prompt/cancel/focus/close-tab/forget surface driven by `hc`.

- **Auto-detection, no new settings.** `HC_TERMINAL_ID` selects the app
  backend; `subagent.herdr:"off"` and the `PI_SUBAGENT_HERDR=off` child guard
  still disable delegation everywhere, and an explicit `runner:"herdr"`
  outside the TUI keeps its existing error.
- **Readiness gate + turn-advance proof (live incident).** `hc send` pastes
  into whatever is on screen; against a booting child the task sat unsent in
  its composer while `hc send --wait` still reported a settled turn, so the
  parent collected its own echoed task as success. The backend now waits for a
  live input-ready pi and refuses a "settled" reply whose turn never advanced.
- **No more echo collected as a report.** A pane capture is cut to the text
  after the delivery contract; an echo-only pane yields no output, so the
  dispatch fails loudly instead of returning a false success.
- **`done` counts as ready.** pi reports `done` for a turn that finished
  unwatched; accepting only `idle` made every follow-up `herdr prompt` to a
  settled agent wait 120 s and fail.
- **Pane-capture provenance is DATA, not a text prefix.** The
  `[best-effort pane capture]` prefix travelled into `{previous}` chain
  substitution, and the next child read the marker as a prompt-injection
  signal and derailed. It is now `SubAgentResult.bestEffort`, rendered where a
  human reads it (`⚠ best-effort pane capture`).
- **Chain results carry every step.** `formatChainReport` (lib/render.ts)
  appends a per-step section (status, report, worktree patch, provenance)
  after the final output — `{previous}` only ever forwards one step, so
  intermediate findings used to vanish from the result.

Also fixed (test hygiene, found while gating this release): the web settings
suites scrubbed a HAND-LISTED subset of the mapped env vars before asserting
"settings supply this value". Any machine whose `.env.local` carries a var
missing from that list (here `WEB_CHAT_API_BASE_URL`) saw red locally while CI
stayed green, because env legitimately wins over settings. Both suites now
scrub `ENV_TO_SETTINGS_KEY` in full, so the assertions hold on a developer
machine and in CI alike.

Verified: `tsc --noEmit` clean; full `npm test` **2987 pass / 0 fail / 3
env-gated skips** (a2a mDNS, web a11y Chrome); `npm pack --dry-run` clean.
Live-verified end-to-end inside a running Herdr app: all five bundled agents
(scout/tester/worker/planner/reviewer) delegated to real app panes across
single, parallel and chain modes, through both the read-only inline channel
and the report-file channel.

## 0.26.2 — 2026-11-15

Pi 1.5.2 support (pi 1.5.0 → 1.5.2 diffed surface by surface; the peer
range `>=0.99.1 <1.6.0` from 0.26.0 already covered it, so no range change).
**No breaking changes for ceulen.** Everything below the fold is stock-parity
plus one deferred feature finally landed.

- **`/config` Cache warming row no longer warns on a pristine config.** Pi
  1.5.1 flipped the setting's default from `streaming` to `idle`; ceulen's
  row still carried the old default and rendered warning-styled (the
  pi.tuiMode-1.0.0 failure mode). `CACHE_WARMING`'s option list and the
  setter are unchanged.
- **Subagent expand hints follow the user's keybinding.** The six
  `(Ctrl+O to expand)` hints were hardcoded; they now read
  `keyText("app.tools.expand")` from the render context (pi's
  `KeybindingHints`, added in 1.5.0), so a rebind shows up. `expandKeyLabel()`
  in `subagent/lib/render.ts` falls back to the literal `Ctrl+O` when the
  context has no hints (the above-editor widget and `/agent` thread viewer
  receive none) or a hint lookup throws — older pi keeps today's text.

Audited and left alone: tool argument validation (`prepareArguments` still
runs before `validateToolArguments` — repair's hook position is unchanged),
the new `MarkdownTransformerOptions` (ceulen registers no markdown
transformer), and `createReadStream` / the deprecated
`GrepOperations.readFile` (repair wraps read/grep by name through the host
factory with no custom `operations`, so 1.5.2's streaming read and
ripgrep-sourced context lines flow into the wrapped tools for free).
`settings-manager`, `settings-selector`, `theme-schema`, `jiti-loader`,
`trust-manager`, `custom-editor` and the root export map are byte-identical
across 1.5.0 → 1.5.2.

Verified: `tsc --noEmit` clean against 1.5.2 types; 2962 tests / 2959 pass /
0 fail / 3 known env-gated skips (a2a mDNS, web a11y Chrome); live rpc smoke
on 1.5.2 registers all 60 commands, runs `/ceulen`, zero stderr.

## 0.26.1 — 2026-11-04

**Fix: inbound A2A dispatches blanked the host TUI's status band (model ·
cwd · git · context) until restart.**

Root cause: each inbound dispatch runs a child pi session **in this
process** (`makeSessionRunner` → `bindExtensions({mode:"print"})` fires the
child's `session_start`; the dispose path emits `session_shutdown`). Pi
re-invokes ceulen's module factories for the child while ES-module scope
stays shared — so the child's lifecycle clobbered host module-scope state.
Worst hit: composer's `liveCtx` (child shutdown cleared it → the status
band renders blank; band shapes had replaced pi's native footer, so ALL
identity info vanished — the reported screenshot). Same family: the
child's shutdown cleared the classifier registry (host `classify`/
planGate/thinkGate stopped resolving), killed the host's background
subagent tasks and auto-bg bash jobs, stopped the shared serena worker,
reset the usage/rate band items, fed child turns into the host's tok/s +
cost totals, and re-armed cron's process timer + router's catalog interval
onto the disposed child.

Fix: `extensions/lib/child-session.ts` — a `markChildSession`
WeakSet (a2a's runner + subagent's extension-loading runner mark their
child session managers) + `beginChildFactory()/endChildFactory()` depth
window around the loaders' `reload()`. Handlers that write module-scope or
process-wide state gate on `isChildSession(ctx.sessionManager)`; factory-
time arms (cron's interval, router's catalog refresh) gate on
`childFactoryDepth()`. Gated modules: composer, classifier, usage,
subagent, cron, serena, router, permission, repair. Children keep their
tools and per-turn handlers (steering, fff, repair arg-fixing) — only
host-owned bookkeeping is protected.

Verified: unit + integration tests (`child-session.test.ts`, a2a
`child-contamination.test.ts` — drives the real composer handlers), and a
live SDK probe (`scripts/child-session-probe.ts`) that creates a real
child session through the exact a2a runner path and asserts the host's
`liveCtx` survives the full child lifecycle. Full suite 2956/0 fail.

## 0.26.0 — 2026-11-03

Pi 1.5.0 support (peer range was `<1.5.0`, which semver-excluded the new
release).

- **Peer deps widened** to `>=0.99.1 <1.6.0` (both pi packages) — pi 1.5.0
  + pi-tui 1.5.0 verified surface-by-surface: the pi-schema tool-argument
  validation change is inert to ceulen (repair's `prepareArguments` hook
  still runs before validation; repair reads only error paths, never
  messages; hidden `__mt*` markers stay non-enumerable; no exotic TypeBox
  features anywhere in the bundle).
- **`changelogPath` added** to the `pi` manifest — pi 1.5.0's new
  "Extension Updates" notice now shows ceulen's changes after
  `pi update --extensions`.
- Verified: tsc clean, 2951 tests pass / 0 fail, live rpc-mode smoke on
  pi 1.5.0 (60 commands, `/ceulen` handled, zero stderr).

## 0.25.0 — 2026-11-01

Goal module (`extensions/modules/goal/`): OMP/Codex-style **autonomous
self-continuation goal mode** — reverses the 2026-10-02 decision that
dropped pi-plan's `/goal` (all three peer harnesses ship the feature:
Codex v0.128+, Claude Code `/goal`, OMP core).

- **`/goal <objective> [--budget N]`** (+ `status|pause|resume|clear|
  budget <N|off>`): sets a session goal and fires the objective as the
  first work turn. After every settled turn (`agent_settled` — pi's
  "no retry/compaction/queued continuation will run" contract) a hidden
  continuation re-prompts (`triggerTurn:true, deliverAs:"followUp"` —
  cron's fire mechanism) with OMP's 6-point completion-audit prompt.
- **`goal` tool (DIRECT, never deferred)**: `get` reports state;
  `complete` ends the loop — accepted only from the agent, and only when
  repo state proves every deliverable (budget exhaustion ≠ completion).
  Plan mode blocks it via plan-tools.ts BLOCKED_TOOLS; goal mode never
  bypasses plan gates or bash approvals.
- **Token budget** = OMP `goalTokenDelta` (input+cacheWrite+output;
  cacheRead excluded) over rolling `message_end` snapshots: a goal set
  mid-run bills only post-goal deltas; a fresh-session goal bills from
  zero (live-test fix — the first turn of a fresh-session goal is goal
  work). Flip to `budget-limited` sends ONE wrap-up turn
  (`followUp+triggerTurn`, deliberately not OMP's mid-turn steer: at a
  pi turn boundary nothing can consume a steer). One wrap-up per budget
  episode; `/goal budget` set-below-usage re-limits immediately, raise
  above usage revives.
- **Boundaries**: turn cap `goal.maxTurns` (default 50) stops the loop;
  abort/plan-mode pauses; restart restores PAUSED — terminal tombstone
  entries (`complete`/`stopped`) prevent cleared-goal resurrection.
- **Settings**: GLOBAL `goal` section (`maxTurns`, `defaultBudget`,
  0 = unbounded); /config → Tasks → Goal mode 🎯; status segment
  `ceulen-goal`; registry position before rules/steering (append-only
  `before_agent_start` composer). Live-verified in a herdr pane
  (set/complete/continuation/budget/pause/resume + 16-entry jsonl trail).

## 0.24.0 — 2026-10-23

pi 1.4.0 compatibility pass (verified by diffing the 1.3.0 and 1.4.0
managed releases surface by surface): **no breaking changes**. The 1.4.0
delta is additive for the extension API — types.d.ts zero-diff,
SettingsManager/settings-selector/theme-schema byte-identical, pi-tui
editor internals unchanged.

- **Peer deps widened** `>=0.99.1 <1.4.0` → `>=0.99.1 <1.5.0` for both
  `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` (the old
  range semver-excluded pi 1.4.0). AGENTS.md inline range updated; lockfile
  refreshed to pi 1.4.0 + pi-tui 1.4.0.
- **Deferred tier verified against the #11062 resume rework**: pi 1.4.0
  activates never-mentioned extension tools on session resume, but only
  ones declarable on registration (`direct`/`model-only`) — deferred tools
  stay inactive, the session_start `tool_search` re-arm still composes.
- **Composer comment** updated to pi 1.4.0 compaction semantics
  (`reserveTokens` only controls when compaction STARTS; summaries use the
  model's full output limit).
- **Free wins from pi 1.4.0**: codemode worker queueing (parallel subagent
  dispatches queue up to 60s instead of failing), truncated-tool-call
  recovery (#11227), OpenAI Responses prompt-cache retention on deferred
  tool loads (#10940), dialog stacking (#11166 — /config + a2a prompts no
  longer orphan promises).

Verification: tsc clean against 1.4.0; 2931 tests / 0 fail (3 env skips);
rpc-mode live smoke on managed pi 1.4.0 — 29 modules, 59 commands (parity
with 1.3.0), 51 deferred tools, zero stderr.

## 0.23.0 — 2026-10-19

Thinking-mode gaps closed — GLM-5.3 gets its real effort ladder on the router,
and the main session's thinking level is classifier-routed per turn.

Research basis: GLM-5.3/5.3-Flash accept only `reasoning_effort: low|high|max`
(forced thinking — `none`/`off` are accepted but silently think at max depth;
live probe 2026-10-19), `high` ≈ 93% of `max` quality at ~⅔ the tokens
(Z.ai Code Bench), and overthinking hurts on easy tasks (arXiv 2601.21418,
2604.10739).

- **Router `zai53` map** (`router/lib/client.ts`): GLM-5.3 family split out of
the GLM-5.2-shaped `zai` map — `off` now OMITS the parameter (never sends
`"none"`, which would think at max depth), and the native `low` tier is
reachable (`low/medium→low`, `xhigh→max` via pi's clamp). `combo/` routes keep
the CC enum; glm-5.2 keeps the old map. Probe script shipped:
`extensions/scripts/probe-thinking.mjs` (value × route status matrix).
- **`classifier.thinkGate`** (new, `classifier/lib/think-gate.ts`): one Jev
score question per user turn sets the session thinking level; baseline
restored at settle. planGate pattern — default fully OFF, observe-first, 2.5s
budget, fail-open everywhere, every verdict audited to `classifier.log`
(`ceulen-think-gate` tag; missing-model fail-opens audit once per session).
Stands down for the session when the user touches the thinking dial; skips
plan mode, custom messages, and herdr children (`CEULEN_THINK_GATE_OFF=1`
injected by the subagent module — covers `thinking_level_select` too, so
child panes are fully inert). Live-verified in herdr: parent pane full
cycle (trivial → `off`(→minimal), architecture → `xhigh`), child panes zero
gate events.
- Pitfalls encoded as tests: pi emits `thinking_level_select` synchronously
off the set call site with CLAMPED values (ownership = pre-call timestamp
arm + effective-level re-read); level-capped models clamp DOWN (xhigh→high
regression case covered).

## 0.22.0 — 2026-10-17

Post-completion review gate — the research-backed practice (Codex Auto-review,
Anthropic verification guidance) shipped as a convention skill, not a hook:
after a plan finishes executing or a substantial task ends, capture the diff
scope + acceptance criteria and dispatch the bundled `reviewer` subagent
(fresh context, evidence-required findings) before claiming done.

- **`review` skill** (new, `skills/review/SKILL.md`): one reviewer pass per
gate (never parallel fans), review AGAINST plan acceptance criteria not
open-ended style, fix critical/high/blocking only, ONE revision loop, human
reviews last. Advisor owns per-turn review; this owns task-end — never
stacked on the same turn.
- **Registration**: subagent module contributes the skill via
`resources_discover` (munin/cron pattern) — the module kill-switch gates it,
since the skill dispatches that module's reviewer agent.
- **Tests**: skill-path existence list covers `cron` + `review`; new
subagent `extension.test.ts` asserts the registration (typo/dropped-handler
mutation-verified). AGENTS.md layout + subagent sections updated.

## 0.21.0 — 2026-10-17

Security-review pass — 18 findings (1 critical, 5 high, 7 medium, 5 low),
all verified against code and now fixed. Every finding carries a regression
test; the plan-mode shell gate also gained live-tested hardening after the
F1 exploit class was executed against a real session during the review
(the home-wipe incident — see the shell-gate entry).

- **plan/shell-gate (F1, critical)**: backslash handling in the quote
  scanners created a *phantom-quote* bypass — `ls \" ; rm …` classified
  `read` and **auto-ran in plan mode**. One shared bash-faithful helper
  (`quoteCloses`: single quotes close on any `'`; double quotes on an EVEN
  backslash run) now drives all four scanners; escaped quotes outside
  quotes never open spans; `$()`/backticks inside double quotes still scan
  as live; dangling quotes classify confirm, never read.
- **plan gating (F2/F3/F11/F13/F15)**: a session allow ("npm test") can no
  longer auto-run a RISKY command on the same first token ("npm publish");
  subagent auto-allow resolves at the scope the tool actually runs (a
  read-only project agent can no longer shadow a full-write bundled
  namesake); the planGate static pre-check also tests a de-quoted copy
  (`curl … | 'b''a''s''h'` never reaches Jev; `cargo publish`, `twine
  upload`, `gem push` join the classifier RISKY list); the textconv
  diff-driver probe is awaited before bash classification (kills the `git
  log -p` read race); `session_tree` resets the ask-loop dampener.
- **shell tool parity (F4)**: a `shell action:"start"` is a shell command —
  permission `bash` rules now apply to it (deny blocks, ask shows the
  command, session promotions key under bash) and the classifier risky hook
  annotates it like bash.
- **file modes (F5/F6/F12)**: permission allowlist persist, subagent
  settings, cron jobs.json + run logs, and a2a transcripts (dir 0700) write
  0600; subagent history switched to atomic tmp+rename 0600.
- **munin apiKey (F7)**: the API key never lands in the git-trackable
  project `.pi/settings.json` — the /config save diverts to
  `<agentDir>/.env.local` (0600, mirrored live into the session env), and
  the startup secret migration scrubs a plaintext key from a trusted
  project file.
- **jfind containment (F8)**: symlink entries are never followed
  (lstat + skip in both walk branches, single-file symlink scopes yield
  nothing) and the `path` scope must stay inside the workspace — file
  contents ship to the classifier, so the scope is a content boundary.
- **sg path validation (F9)**: flag-shaped paths (`paths:["-U"]` turned a
  dry-run into a silent write) and cwd escapes are rejected; a `--`
  separator guards every path list.
- **herdr evidence + resources (F10/F16)**: a pane echoing the submitted
  prompt back no longer counts as completion evidence (echo-stripped tails
  must carry a remainder); report reads cap before buffering (256 KB);
  evidence polls back off 1s→2s→5s; the herdr tool's prompt-wait timeout is
  clamped to the documented 60-min ceiling.
- **smaller fixes (F14/F17/F18)**: munin validation runs before the loop
  dampener (invalid calls return validation errors, not loop guidance);
  the ChatGPT OAuth refresh fetch gets a 15s timeout; the a2a gateway
  reverse-channel dispatch gets a 120s timeout.
- **test hygiene (home-wipe incident)**: shell-gate exploit fixtures now
  target sacrificial `/tmp` paths (never `~`/`$HOME`), a meta-test keeps the
  fixture file free of home-pointing `rm` lines, and the repair bash guard
  treats `~`, `$HOME`, `${HOME}` as absolute paths in its recursive-force
  delete refusal (live-verified: the pre-fix guard waved `rm -rf ~` through).

## 0.20.0 — 2026-10-16

pi 1.3.0 compatibility pass (verified by diffing the 1.2.0 and 1.3.0
releases surface by surface — ExtensionAPI types, root exports,
SettingsManager, settings schema, stock settings-selector, pi-tui,
agent-session tool restore): **no breaking changes**. The 1.3.0 delta is
additive for every ceulen-coupled surface; the resumed-session tool-restore
change runs before `session_start` and ceulen's append-only `tool_search`
re-arm composes with it; the overlay `done()` fix (#10648) removes a real
`/config`-overlay hazard when panels stack. Changes shipped:

- **peerDependencies** for both `@earendil-works/pi-*` packages widened
  `>=0.99.1 <1.3.0` → `>=0.99.1 <1.4.0` (the old range excluded pi 1.3.0,
  breaking fresh installs on the current release).
- **/config → Providers → Protocol** gains the `Session share destination`
  row (`pi.sessionShareDestination`, auto/gist/radius) — stock-`/settings`
  parity for pi 1.3.0's new `/share` destination setting (typed setter, so
  it rides the existing SettingsManager save path).
- AGENTS.md inline peer range updated to match.

## 0.19.0 — 2026-10-15

Plan-mode false-block rework — mined from two weeks of session history
(155 sessions: 54 hard-blocked read-only commands, 28 headless confirm-blocks,
15 user rejects; several reproduced live during the analysis itself):

- **plan/shell-gate**: `classifyCommand`'s redirect/substitution pre-check was
  quote-blind and substitution-hostile. Six false-positive classes fixed:
  `<`/`>` inside quoted strings (`jq 'select(.x > "1")'`, `grep -oE "[^<]"`)
  are data, not redirects; `$(…)`/backticks/`<(…)` classify their INNER command
  recursively (read inner → read, unknown → confirm, write inner → write)
  instead of blanket-hard-block; heredocs feeding an interpreter
  (`python3 - <<'EOF'`) demote from write-block to the confirm tier; bare
  `env` (`env | grep -i PI_`) reads instead of writing; sed's s-command flag
  scan no longer parses file PATHS (`…/modules/plan/index.ts` faked
  `s/modules/plan/index` with flags containing `e`), is anchored against
  word-char/`/`-preceded `s`, and treats a substitution AS the script as
  uninspectable → confirm. True writers (`echo x > f`, `rm`, `cat > f <<EOF`)
  stay hard-blocked. Regression fixture table pins 29 real commands from the
  logs.
- **plan/plan-tools**: `READ_ONLY_TOOLS` gains the research set —
  `web_search`, `web_extract`, `web_map`, `web_screenshot`, `web_pdf`,
  `tool_search`, `todo`. `web_interact`/`web_crawl`/`web_research`/
  `web_image`/`web_chat` stay at the confirm tier (external side effects).
- **classifier.planGate.observe**: recommended-first configuration step (a
  settings change, not code): observe mode logs safe/unsafe verdicts for
  confirm-tier commands to classifier.log under `ceulen-plan-gate`; review
  before flipping `classifier.planGate.enabled` to auto-run safe commands
  without prompting.
- **test**: fix the plan handoff test flake (two `write_plan` calls in the
  same millisecond shared a `<timestamp>-<slug>` filename; the test now
  sleeps 2ms — the module keeps overwrite semantics).

## 0.18.0 — 2026-10-14

pi 1.2.0 compatibility + the ask_user_question confirmation loop (incident
report 2026-10-14, session 01a12a6c: six consecutive permission dialogs, each
answered, with the dispatch they were asking about never sent):

- **Themes broke on pi 1.2.0 — all 104 shipped themes failed to load**
  (`Error: Failed to load theme "titanium": Theme not found: titanium` →
  system fallback). pi 1.2.0 validates themes at startup against a schema with
  `additionalProperties: false` at both the root object and `colors`; 100 of
  the 104 themes carried non-schema keys inherited from the pi-themes port
  (`statusLine*` ×14, `pythonMode`, `link`, `toolText`) that pi and ceulen both
  ignore. Validation threw, the resource loader swallowed it as a diagnostic,
  and the theme silently vanished. All 104 themes are now schema-clean (their
  255 orphaned `vars` pruned, `$schema` repointed to
  `https://pi.dev/schemas/theme.schema.json`), and `scripts/validate-themes.mjs`
  — which runs in `npm test` — gained ALLOWED/ROOT/EXPORT gates mirroring pi's
  closed schema, so a stray key fails the suite instead of vanishing at boot.
  Verified against pi 1.2.0's own validator: 4/104 → 104/104, all 104 also
  build a Theme instance.
- **Peer deps widened** to `>=0.99.1 <1.3.0` for both `@earendil-works/pi-coding-agent`
  and `@earendil-works/pi-tui` — the old range excluded 1.2.0 semver-wise. Dev
  lockfile refreshed; typecheck + full suite now run against 1.2.0 types.
- **steering**: pi 1.2.0 made `BeforeAgentStartEvent` a union on `messageType`
  (`prompt`/`images` only on the `"user"` variant) and now fires
  `before_agent_start` for `sendMessage({triggerTurn:true})` runs too (cron
  fires, repair auto-bg follow-ups, subagent receipts). The first-tool hints
  read `event.prompt` (3 type errors) and the ds-anchor bootstrap could be
  consumed by a machine-initiated run — running a cron task under the DSH
  minimal prompt with bash/str_replace_editor only. Custom runs now skip the
  bootstrap and the prompt-derived hints; the bootstrap stays pending for the
  next user turn. Tested as "not custom" (not `=== "user"`), since pi ≤1.1.0
  sends no `messageType`. 2 new tests.
- **plan**: `ask_user_question` gains a two-arm loop dampener. Either arm alone
  has a hole: an identical-args guard misses the incident's reworded repeats
  ("Ready to execute…dispatch…peer now?" → "Execute: dispatch to peer now?" →
  "Dispatch now?" → "Dispatch?"). Arm A refuses a near-duplicate of an
  already-answered question (stopword-filtered content-word containment, cut at
  0.8 — the incident's rewording scores 1.00 every time, the closest distinct
  pair 0.67; replaying the incident it fires at ask #2). Arm B is the
  wording-blind backstop: a 4th ask with no other tool call in between. The
  guard returns the earlier question + answer and an instruction to act instead
  of opening another dialog; any other tool call or a new session clears it.
  8 new tests.
- **advisor**: a whole-chain consult failure now wraps the raw provider error
  (`400 insufficient credits` is what spun the model into asking) with what it
  means and what to do — continue without guidance, do not stall the user.
  1 new test.
- **a2a**: the reply-timeout error now points at `a2a_status` and
  `async_dispatch: true` before re-sending, and notes a duplicate synchronous
  send can double-deliver.

## 0.17.0 — 2026-10-13

- **Munin loop fixed** (incident report 2026-10-12; two sessions on
  glm-5.3-flash looped 30/33 consecutive munin_search/munin_get calls while
  intending munin_store, losing both sessions' memories):
  - `munin_store` promoted DIRECT — a deferred store silently vanished from
    the live tool schema across plan-mode transitions / branch restores, and
    a model cannot emit a tool absent from its request's tool array, so it
    looped on the always-declared read neighbors instead. The protocol's
    terminal action is now declared in every configured session (plan mode
    still blocks it via BLOCKED_TOOLS). Guarded by the registry tier test.
  - Consecutive-call loop dampener on the munin read tools: the 3rd identical
    -args call or 6th same-tool call (any args — incident A's queries
    degenerated/varied) returns guidance ("call munin_store directly")
    instead of executing. Resets on a different munin tool, ANY non-munin
    tool_call (protocol-compliant search→work→search sessions never
    accumulate), session_start, and after guidance fires. 7 new tests.
  - Protocol header + skill text aligned: "munin_search/munin_get/
    munin_store are always declared".
  - Live-verified post-reload (4 probes: schema declaration, both dampener
    rules, non-munin reset).

## 0.16.1 — 2026-10-10

- **herdr stall recovery rewritten on output evidence** — live probing
  (2026-10-10) showed herdr 0.9.3's status watcher NEVER reports `working`
  for pi panes (`state_change_seq` frozen across live turns), so
  `agent prompt --wait` returned `agent_prompt_stalled` on healthy
  dispatches (every herdr delegation was affected; the child completed its
  work while the parent reported failure). The subagent module now snapshots
  an output-evidence baseline BEFORE submission (`captureEvidenceStamp`:
  report-file stamp + pane tail for read-only children) and, on a stall,
  waits on EVIDENCE for the remaining dispatch budget — a changed report-file
  stamp (delivery contract) or a changed-then-quiet pane tail (3 stable
  polls). Window exhaustion reports timeout semantics (pane interrupted,
  may-still-complete disclosure) — never a phantom hard stall. Verified live
  across all five agent types under 4-way concurrency, including a mid-turn
  Z.ai 429 recovery; 6 new regression tests (`test/herdr-stalled.test.ts`).

## 0.16.0 — 2026-10-09 (never released separately)

The v0.16.0 tag/release was not created (bump+changelog landed in commit
`901cc0e`, but the tag step was skipped), so publish.yml never ran for it and
npm jumped 0.15.2 → 0.16.1. Its full content ships inside **0.16.1** together
with the a474b… review wave (27 defect fixes) — do not create a v0.16.0
release retroactively: it would publish a pre-security-fix artifact.

- **RTK selective rewrite** — the prompt note states the policy honestly
  (RTK rewrites only what it models; chains, redirects, and inline scripts
  pass through unchanged, byte-identical every turn for prefix-cache
  stability), per-command truth moved to `[pi-rtk] passed through unchanged`
  notifies (deduped per consecutive identical command), and a new global
  `rtk` settings section (`mode: supported-only|off`, `chained:
  only-all-modeled|never`) read per bash call — `/config` → Shell → RTK.
  Measured on rtk 0.50.0: the rewrite fails open on every chain with an
  unmodeled segment (90% of this repo's real bash traffic), so `chained:
  never` also skips the wasted spawn per chain.
- **Web search backend router** — in auto mode with ≥2 backends configured,
  `web_search` asks the classifier (one Jev round-trip) to pick brave-first
  (precision/docs/error-strings) vs searxng-first (broad discovery); low
  confidence, timeout, or failure falls back to the unchanged heuristic.
  `SearchDiagnostics.router` + the diagnostics block expose which path ran.
- **planGate ported** — `classifier.planGate.{enabled,observe,threshold}`
  (default off) lets the plan module's confirm tier auto-run a command when
  Jev says it clearly won't mutate the filesystem and serves the task;
  writes stay hard-blocked, the static RISKY list skips the gate, and every
  verdict audits to classifier.log (`ceulen-plan-gate`). Run
  `observe: true` first to measure the false-auto rate.

## 0.15.2 — 2026-10-08

Deferred-tier re-evaluation from live session usage (211 transcripts, 13K tool
calls). Four tools promoted from `tool_search`-only back to always-declared:

- **munin_search / munin_get** — the Memory Protocol is injected into every
  configured session and its before-acting rule is a search; the old deferred
  tier forced a discovery round-trip in front of the protocol's own workflow.
- **github** — the top user among deferred tools (61 calls/17 sessions, all
  pre-dating the deferred pass). Since deferral, release verification did not
  discover it via tool_search and fell back to raw bash gh, forfeiting the
  wrapper's deadline, output cap, and read-only guardrails.
- **ux_audit** — every ux_* skill routes into it pre-code; the ux module is
  always loaded, so the deferred tier was a pure-latency detour.

52 tools stay discover-only (serena, a2a, web cold tools, sg, fff extras,
munin store/list/…, jfind, cron, shell, notify, rule_get). Declared block goes
~438 → ~507 tokens, still ~47% below the pre-deferral ~955. Docs swept
(AGENTS.md module-convention + module sections, README tool-loading, stale
defaultTools docstring); +registry tier guard test.

## 0.15.1 — 2026-10-08

pi 1.1.0 compatibility (audit found the API diff purely additive — SettingsManager,
ProviderConfig, jiti loader, composer/editor duck-typing, `defaultTools` semantics
and all root exports unchanged):

- **Peer deps widened** to `>=0.99.1 <1.2.0` for both `@earendil-works/pi-coding-agent`
  and `@earendil-works/pi-tui` — the old range excluded 1.1.0 semver-wise. Dev lockfile
  refreshed; typecheck + full suite now run against 1.1.0 types (2767 pass).
- **advisor**: the background review skips `agent_settled` events flagged `aborted`
  (pi 1.1.0; user hit Escape) — no isolated review of a half-finished transcript.
  Absent flag on older pi → unchanged behavior.
- **plan**: auto-approve never fires off an aborted settle; `planReadyForReview`
  stays set, so the plan still approves/executes on the next clean settle.

## 0.15.0 — 2026-10-08

Deferred-exposure pass + config kill-switch removal (net −660 lines):

- **Deferred tools**: 56 cold tools across 19 modules now register with
  `exposure: "deferred"` — pi declares only hot direct tools in the system
  prompt (fresh session: 23 tools ≈ 438 tokens, was ~79 ≈ 21K);
  `tool_search` loads them on demand and the bundle re-activates
  `tool_search` on `session_start` whenever a deferred tier exists.
  Registry `tools?: string[]` → `deferredTools?: string[]` tier lists;
  `ceulen.disabledTools` + `lib/tools.ts` deleted outright.
- **/config**: module Enable rows, synthesized Enable-only sections, and
  per-tool toggle rows REMOVED — `ceulen.disabled` remains the
  settings-only escape hatch (no UI); Built-in tools is 9 rows
  (tool_search removed — ceulen owns its activation).
- **usage report fix**: `computeContextBreakdown` counted ALL registered
  tool schemas as "System tools" — now counts ACTIVE tools only (what the
  model actually receives) and discloses the deferred tier separately
  (`Tools (N active · X tokens in prompt · M deferred not in prompt (Y))`).
  Fresh-session prompts were never carrying the 21K the old report showed.
- Prompt-guidance updated for on-demand loading (serena guidance matches
  `tool_search`, munin protocol + rules rulebook point at `tool_search`
  first); tests updated, +1 deferred-tier disclosure suite.

## 0.14.0 — 2026-10-08

Review-wave hardening across 7 modules (round-3 findings), 8 new regression
suites, tests now 2792 (was 2750):

- **gh**: the `/config` run_watch row passed its working value BY VALUE — the
  row setter rebound its parameter and every save wrote the original value
  back with a false "Saved" notify (the module's only setting was silently
  unwritable). Now the todo-module `{ value }` box pattern with a load-bearing
  NaN guard (a garbage inline edit can no longer write JSON `null`);
  round-trip tests drive row edit → save → settings.json.
- **fff**: in override mode a `guarded()` collision on `grep`/`find` (repair
  owns the wrapped builtins) aborted the whole registration loop — override
  mode lost resolve_file/fff_multi_grep/related_files along with the two
  colliding names. Registration now degrades PER TOOL with one dim notify
  naming the skipped tools; normal mode unchanged.
- **repair** (archive/sqlite/guard hardening): `pkg.tgz:src/x.ts:50-80` peels
  the trailing lines-selector BEFORE the member lookup (member+range reads
  were reporting "no member matching"); guard × archive-member reads resolve
  the real target path; tar option-injection gate (member names starting with
  `-` are refused); the auto-generated write guard handles relative paths
  correctly; ascii rename-arrow target paths in read notices.
- **shells**: `since:"last"` cursors moved to LIFETIME line counts — a
  ring-cap shrink could strand an index cursor and permanently black out
  output; per-stream cursors (one shared offset duplicated stderr when stdout
  was longer); `kill` refuses pid 0 (`kill(-0)` would SIGTERM pi's own
  process group); session-name resolution prefers LIVE matches over lingering
  exited ones; session_start clear via `store.clear()`.
- **jfind**: file reads respect `scanLimitBytes`/`maxBytes` byte caps with
  truncation flags (a 3 MB file was read whole); a single-file scope that
  lists zero eligible files surfaces the eligibility refusal instead of a
  silent "no hits".
- **a2a**: `A2A_MAX_CONCURRENT` is now read from process env (declared env
  parity) and a garbage/`0` value falls back to the default instead of
  zeroing the admission pool (which would reject every inbound task).
- **web/read_pdf**: the lazy pdf.js engine import goes through `pathToFileURL`
  — an unencoded `file://` string broke on spaces in the install path.
- Tests: +8 regression suites/files — gh config row round-trip, fff guarded-
  collision degrade, repair hardening (A1/A2/A4/A6/A9), repair auto-bg +
  settings, shells output/store wiring, web pdf pathToFileURL, a2a env parity,
  jfind caps.

## 0.13.0 — 2026-10-08

- **Tool-parity wave** (8h OMP/industry survey plan): 4 new modules + 4
  read/write upgrades, all live-verified end-to-end (real spawns, real
  classifier round-trips, real osascript):
  - **shells** (new module): one `shell` tool — start/list/output/stdin/kill
    over persistent background processes (dev servers, watchers, long
    builds). Own process group per session (group kill via `kill(-pid)`),
    256 KB line rings (head+tail + truncation marker), 10 live/5 exited
    caps, `since:"last"` output cursor, killAll on session_shutdown.
    Plan-blocked.
  - **read-sqlite** (repair): the wrapped read opens `db.sqlite` views —
    table list, `:users` schema+rows, `:users:42` rowid, `:users:name=alice`
    key lookup, `:?SELECT…` read-only query. `node:sqlite` READ-ONLY per
    call; db is genuinely un-writable.
  - **read-archive** (repair): `.tar`/`.tgz`/`.zip` member listing +
    content through the read path; exact-then-unique-suffix member match,
    1 MB cap, binary refusal; `pkg.tgz:src/x.ts:50-80` slices the member.
  - **auto-generated guard** (repair): writes/edits to lockfiles, minified
    bundles, build dirs and snapshots are refused with a regenerate hint
    (bash stays the deliberate override); `repair.autoGenGuard` setting,
    default on, /config row on Tools → Repair.
  - **read_pdf** (web, 13th tool): local PDF text via vendored pdf.js 4.10
    (Apache-2.0, lazy import, workerless) — no external binaries; pages
    grammar `"3"`, `"1-5"`, `"2,4,6-8"`, 10-page cap/call. Plan read-only.
  - **sg** (new module): `ast_grep` (structural search, `$VAR`/`$$$ALL`
    meta-variables, multi-pattern merge+dedupe) + `ast_edit` (pattern →
    rewrite across files; DRY-RUN by default, staleness re-check after
    apply warns on self-matching rewrites). Fail-open on a missing
    ast-grep binary. Pattern-parse failures render a hint on ast-grep 0.4x
    (exit 8 "Cannot parse query") as well as legacy sg. Plan read-only
    search, blocked rewrite.
  - **jfind** (new module): semantic code find — describe a behavior, get
    files + line ranges, strongest first. OMP cascade port (lexical IDF
    prior → filename judging → sketch routing → passage verification); the
    judge routes through the router's System One classifier models. Plan
    read-only.
  - **notify** (new module): one `notify` tool — desktop notification via
    osascript/notify-send, bell fallback, harmless by construction.
- Wiring: registry entries + per-tool kill-switches + plan-mode tiers, test
  globs, /config tool-section count 16→20, composer disabled-list, AGENTS.md
  sections, `@types/node` ^24 (node:sqlite types).
- Tests: 2750 (was 2661) — suites for shells sessions, readers, sg ops,
  jfind cascade (fake-judge), notify.
- Live-verified (2026-10-08 round): shells ring/group-kill/stdin,
  sqlite+archive views + guard refusal through real pi runs, pdf extraction,
  sg dry-run/apply/staleness, jfind cascade vs the real classifier, notify
  osascript delivery; one fix shipped (sg pattern-error detection, above).

## 0.12.0 — 2026-10-08

- **Secrets never land in settings.json** (user policy: URLs fine, credentials
  not): masked `/config` rows (web's 7 keys/cookies, a2a gateway
  token/upstreamToken) persist to `<agentDir>/.env.local` (0600, ingested into
  process.env at import — env already won at read time, so effective values
  are unchanged); `migrateSecretsFromSettings` (bundle session_start) moves
  any pre-fix plaintext secrets out of settings.json and scrubs them,
  idempotently (extensions/lib/env.ts: writeSecretEnvs/readSecretEnvs; a2a's
  loader gained per-gateway env fallbacks `A2A_GATEWAY_<KEY>_TOKEN` /
  `_UPSTREAM_TOKEN`).
- **Live-incident fixes (8h herdr hang)**: systemoneClassify carries a default
  30s deadline (pi passes no timeoutMs — a silent endpoint parked dispatches
  forever); subagent routing wraps the classify ask in a 45s race
  (`deadlineMs` injectable, fail-open to the static chain); the herdr
  wall-clock cap is the opt-in hard cap or 60 min — never the 3-min idle
  window, which killed healthy long-running panes; timed-out panes report
  that they may still complete their current write.
- **Review fixes (two subagent review waves, 13 findings)**:
  - repair: the read guard no longer blocks numeric path-selector reads
    (`f.ts:50-200` — it probed the raw path while the selector peels only in
    execute); a successful `edit` (direct or trim-retry) now refreshes the
    write-freshness baseline (read → edit → write no longer false-positives);
    selector reads record the baseline too.
  - rules: project RULES.md is trust-gated — an untrusted checkout's rules
    never reach the system prompt or rule_get (same gate as pi's AGENTS.md);
    creating a previously-missing @import target now invalidates the cache.
  - router: the systemone classify URL applies the same `/v1`-append
    convention as discovery (a bare-host baseUrl silently 404'd every
    classify); the repo-scope overlay resolves from the session cwd, not
    process.cwd().
  - classifier: the bash verdict hook is bounded to a 2.5s budget (verdicts
    are annotation-only in pi 1.0.0 — never park a tool call on Jev) and
    pauses after 3 consecutive classify failures for 5 minutes (audited;
    settings change or success re-arms).
  - subagent: the dispatch verdict gates on the CHOSEN label's own
    probability (a rival no longer clears the threshold for a low-confidence
    choice, matching the tier rule); removeWorktree locks on the resolved
    repo root (subdir-cwd dispatches no longer key the per-repo lock
    differently); the tool schema no longer promises upstream's removed
    20-min lifetime cap.
  - advisor: enabling the review via /config reseeds the cursor on FIRST
    activation — an enable-only save no longer reviews the entire transcript.
  - load order: rtk is a prompt rewriter and now loads BEFORE steering (its
    note must not break the ds-anchor byte-identity); a registration-level
    guard test (extensions/lib/order.test.ts) fails if any prompt rewriter
    lands after steering.
- Tests: 2661 (was 2647) — new suites for the secrets store + migration, the
  registration-order guard, the guard×selector interaction, edit/selector
  freshness, the classifier breaker + budget, and the dispatch/deadline
  routing paths.

## 0.11.0 — 2026-10-07

- **Worktree sandbox hardening + multi-session repo safety** (subagent module;
  OMP/Claude-Code mechanisms ported at ponytail scale — no new deps, no new
  settings):
  - **Per-repo lock** (`withRepoLock`, keyed by resolved repo root):
    serializes the parent-mutating git calls — `worktree add`, `worktree
    remove`, and the `git apply --3way` merge — which previously raced on
    git's no-waiter O_EXCL locks when parallel children finished together.
  - **Owner marker + GC sweep**: each sandbox records a sibling
    `<id>.owner.json` (`{pid, id, createdAt}`, 0600) OUTSIDE the sandbox dir
    so it can never leak into the captured diff (an in-sandbox marker made
    two parallel merges add/add-conflict — caught by the live race test);
    `sweepStaleWorktrees` runs fire-and-forget on `session_start` and removes
    dead-owner sandboxes (registration-aware: `worktree remove` for
    registered entries, `rm -rf` for CoW copies). `/subagent worktrees
    [clean]` lists or forces the sweep.
  - **`<repoRoot>/.pi-worktrees/.gitignore`** (content `*`) auto-created so
    sandboxes never pollute the parent's `git status` or the untracked
    baseline capture — no user-file edits.
  - **CoW backend (darwin)**: `createWorktree` prefers a per-top-level-entry
    `cp -cR` clone staged OUTSIDE the copied tree (sibling temp dir, skip
    `.pi-worktrees`), then atomic-renames into place — BSD cp lacks GNU's
    self-copy guard, and whole-tree copies would compound prior sandboxes.
    The copy IS the working tree (uncommitted state, node_modules, .env come
    free; the copied `.git` is fully independent). Any failure/EXDEV falls
    back to the detached `git worktree add`. Linux is deliberately
    worktree-only (`--reflink=auto` silently full-copies big trees).
  - **Baseline carry** (git-worktree fallback): `captureParentBaseline`
    composes the parent's WIP as PURE READS — `git diff --cached --binary` +
    `git diff --binary` + per-untracked-file `git diff --no-index --binary
    /dev/null <f>` — never `git add`/`stash create` on the parent (both
    mutate it). 256 MiB cap (constant; OMP #8939 lesson). The child's delta
    then 3-way-merges cleanly onto a parent holding the same baseline.
  - **`.worktreeinclude`**: repo-root gitignore-style lines; matching
    gitignored files (zero-dep glob matcher, 500-file cap) copied into
    git-worktree sandboxes. Fail-open per file.
- **repair module — multi-session guards** (always-on, deterministic):
  - **Conflict-marker footer**: full-file reads append a footer naming
    detected `<<<<<<<`/`=======`/`>>>>>>>` blocks (OMP conflict-detect
    workflow; zero extra I/O; `:conflicts` stays the explicit listing path).
  - **Write freshness guard**: reads record each file's mtime (capped map);
    a `write` to a file changed since this session last read it fails BEFORE
    writing with a re-read-first error — no more blind clobbering of a
    foreign session's edit. `apply_patch`/`str_replace_editor` refresh the
    baseline via a `refreshMtime` seam; `edit` needs no guard (its
    exact-match anchor already fails loudly).
- **README**: documents every module in the bundle (subagent, repair,
  steering, zai, a2a, todo, rules, gh, attachments, cron, permission were
  missing) — the subagent section leads with the multi-session safety work.
- Live-verified end to end on this machine: baseline carry through a real
  `sandbox:"worktree"` child, GC sweep in a fresh headless `pi -p` session,
  herdr-pane load, both repair guards through real wrapped tools, and a
  concurrent two-child `merge:"3way"` race (both patches landed, no
  conflicts, no lock leftovers). 23 new tests; suite at 2639 green.

## 0.10.1 — 2026-10-07

- **Windows fix**: extension load crashed with `ENOENT ... lstat 'D:\C:'` —
  the resources_discover skill path was built with `new URL(...).pathname`,
  which on Windows yields `/C:/...` (leading slash before the drive letter);
  realpathSync resolved it against the current drive. The bug existed in FIVE
  modules (web, munin, a2a, ponytail, ux). One shared helper
  `extensions/lib/skill-path.ts` (`fileURLToPath`) now serves all call sites,
  with a regression test.

- **Security & robustness review** (12 files): three settings writers (a2a
  `writeSettingsA2A`, repair settings, a2a session registry) now write
  `mode: 0o600` like every sibling writer — the files carry API keys/tokens;
  router `refreshModels` no longer throws on null entries in a hand-edited
  models-store.json; web `--virtual-time-budget` clamped non-negative;
  subagent worktree patch temp file gets a randomUUID name + exclusive
  (`wx`) write (shared-/tmp symlink hardening; cleanup already existed).

- **composer**: status layer aligned with OMP's actual rendering (source-level
  study of `packages/tui/src/components/composer/*` + `status-line/component.ts`):
  band/box embed OMP's POWERLINE row — bg-filled left group
  `π > ⬢ model · level > 📁 dir > ⑂ git` (thin `>` separators, model icon,
  dot-joined thinking level) over the context-reactive GAUGE (accent used-
  portion, rounded `N%` label riding the used cells, `┃` at pi's compaction
  threshold (window − 16384) when armed, window figure right-justified), with
  the session-title chip on box (`─ omp ─╮`); the band starts FLUSH (OMP's
  `sep.powerlineCapLeft` is empty outside the nerd set — no `╭─` cap). claude
  and rule dock the title chip on the top rule and render the left group +
  `◫ N%/window ⟲` context segment on a standalone BOTTOM status bar (after
  the closing rule for claude, after a spacer row for rule) — pi/borderless/
  field/rail render the full bar with the title right-justified. Context
  segment steps at OMP's thresholds (>50 warning, >90 error) and carries the
  `⟲` auto-compact icon; git indicators get OMP's per-indicator colors
  (`*n` warn, `+n` success, `?n` dim; branch warns only when dirty); token
  figures use OMP's formatNumber (`200K`, `1.0M`, trailing `.0` trimmed);
  thinking level rides the model segment as `⬢ model · level` (was
  `(provider) model (level)`). Session title sourced from
  `sessionManager.getSessionName()`; line 1 (rate · token stats · quota
  windows) unchanged.

## 0.10.0 — 2026-10-05

- **gh module**: new module — ONE read-only `github` tool over the `gh` CLI
  (port of oh-my-pi's github tool surface): `repo_view`, `file_read`,
  `pr_view`, `pr_diff`, the five `search_*` flavors (issues/prs/code/commits/
  repos, with repo:/org:/user: scope detection + since/until qualifiers), and
  `run_watch` (lean JSON poller with failed-job log tails; budget
  `gh.runWatchTimeoutSecs`, default 600s, on /config → Tools → GitHub).
  Zero npm deps (`node:child_process` spawn, non-interactive env, 5-min
  deadline, 8-MB output cap, one runner seam); fails open on a missing `gh`
  binary. Mutating flows (pr_create/checkout/push) deliberately deferred to
  bash `gh` — plan-mode auto-allow stays valid via READ_ONLY_TOOLS.

- **Read path selectors** (repair module): the wrapped `read` accepts OMP-style
  suffixes — `:50`, `:50-200`, `:50+150`, `:50-`, `:-60`, comma-joined
  multi-ranges (`:5-16,960-973`, `:19,59`), `:raw` compounds, and `:conflicts`
  (one block per unresolved merge conflict). Literal-path-wins resolution (OMP
  #4618); multi-range/conflicts slice in-memory with `[lines … of N]` headers.

- **think scratchpad tool** (steering module): OMP-parity private scratchpad,
  opt-in via `steering.thinkTool` (default off; binds at load — autoBg
  precedent). The call renders as one dim `· think (N chars)` marker so
  planning notes stay out of the visible transcript while remaining in context
  for later rounds. OMP's externalThinking reasoning-suppression is NOT ported
  (providers flag the request shape as abuse; pi's thinking levels are the
  honest off-switch).

- **web_a11y** (web module, 12th tool): real rendered-page accessibility audit
  — axe-core 4.13 vendored unmodified (`vendor/axe/`, MPL-2.0, lazy-loaded,
  zero new deps) injected into local headless Chrome over the existing
  web_interact CDP lifecycle. Returns OMP-format violation reports (impact,
  rule, helpUrl, node targets, `… and N more`); `tags`/`rules`/`selector`/
  `include_incomplete` params; same-origin iframes only (axe walks them
  in-page). The runtime complement to `ux_audit`'s static CSS checks. In-page
  failures ride back through the evaluate value (the CDP connection layer
  drops top-level exceptionDetails).

## 0.9.0 — 2026-10-04

- **todo HUD**: OMP-parity live UI for the todo module — an above-editor
  widget (same placement as the subagent HUD) rendering the board as a
  nested tree (` └─ Tasks · n/m` head over `    ├─/└─` checkbox rows),
  where every connector turns accent once its phase completes — the
  completed tree reads as one lit progress path. Done rows stay visible
  (success green + strikethrough), the current phase draws mdLink blue,
  blocked rows warning + `(blocked by …)`, notes collapse to `+n`.
  The transcript tool-result row draws the same colored board. When ALL
  phases complete the board lingers `todo.lingerSecs` seconds (global
  settings.json, default 60; 0 = instant, −1 = never; closed-set row on
  `/config` → Tasks → Todo), then auto-clears; any new mutation cancels
  the timer. The LLM-facing tool-result text stays the plain board.

- **a2a**: new module — the A2A Protocol v1.0 bidirectional peer ported from
  `@bacnh85/pi-a2a` 0.7.13: 7 outbound tools (`a2a_call` with
  `async_dispatch`, `a2a_status`, `a2a_discover`, `a2a_list`, `a2a_history`,
  `a2a_orchestrate`, `a2a_peers`), 8 commands, the opt-in inbound server
  (`/a2a-server start`, isolated child sessions, transcripts, audit log,
  anti-loop, per-peer tokens), and local/mDNS/gateway discovery. `bonjour-service`
  is vendored (flat `vendor/vendored_deps/`, no `node_modules` path) — zero new
  runtime deps. Settings live on the **Tasks** tab of the central `/config`
  panel (`A2A` + `A2A peers & discovery` sections); upstream's `/a2a-config`
  is dropped, and the project `.pi/settings.json` is read only when trusted
  (security keys stay global-only even then).
- **a2a fixes found against a live switchboard**: gateway-proxied peers
  (`gw/<key>/<name>`) are never card-fetched — the proxied card advertises the
  peer's DIRECT url, which routed dispatches around the gateway and tripped the
  SSRF guard; `a2a_call`/`a2a_status`/`a2a_orchestrate` now pin to the proxy
  URL. `a2a_discover` on a configured gateway origin is allowlisted and sends
  that gateway's token (the proxy 401s an anonymous card fetch).
  The `/config` add/remove action rows re-prompt with the reason on invalid
  input instead of returning silently.

## 0.8.0 — 2026-10-04

- **todo**: new module (OMP port) — phased task tracking: one `todo` tool
  (`init/start/done/rm/block/unblock/append/view`) over an ordered phase list.
  Blocked is derived from unmet `blockedBy` edges (finishing a blocker
  auto-unblocks dependents); the earliest pending unblocked phase auto-starts
  after every mutation; `start` errors while another phase is in progress
  unless `force`. Every mutation persists (`ceulen-todo` entries, rehydrated
  on session start) and updates a `▸ n/m done · in_progress: …` status
  segment. `/todo` prints the board, `/todo clear` resets.
- **rules**: new module (OMP port) — sticky RULES.md + rulebook. Sources:
  nearest-first walk from cwd to root for `.pi/RULES.md`, then
  `~/.pi/agent/RULES.md`; project names override user. One rule per
  `## name` section — a `description:` first line makes it a rulebook rule
  (listed in the prompt, body served on demand by the `rule_get` tool);
  otherwise the body is sticky (appended to every request inside
  `<user-rules>…</user-rules>`, 4000-char cap with a loud truncation marker).
  `@path` imports expand at load (cycle-guarded); files cached by mtime so
  edits apply without `/reload`. `/rules` = status, `/rules reload` = drop
  the cache. Zero footprint when no RULES.md exists anywhere.
- **subagent**: `subagent.idleTimeoutMins` now actually reaches the timeout
  resolver (it was dead config — children always died on the env default);
  a typo'd `@alias` fails the dispatch loud on BOTH runners instead of
  silently running the child on the parent model; the classifier tier gates
  on the chosen label's own probability, not the max across all labels.
- **router**: `/config` saves re-register the provider from the EFFECTIVE
  (trust-aware) snapshot — a trusted-project endpoint is no longer clobbered
  and the catalog refresh can no longer send the API key to a saved-but-
  shadowed URL; `combo/*` thinking `off` now OMITS `reasoning_effort`
  (the upstream 422s on the literal value — found by live-testing).
- **steering**: registry reorder — steering is now genuinely the LAST
  `before_agent_start` rewriter (serena/web loaded after it and appended to
  the ds-anchor bootstrap prompt, breaking byte-identity on request #1).
- **advisor**: the "paused after 3 consecutive failures" notice actually
  reaches the user (it was defeated by its own pause flag); the cursor
  reseed fires when enable + chain are saved in one `/config` write.
- **usage**: session cost / tok-s accumulators reset on `session_start` —
  "Session cost" no longer reports whole-process totals after `/new` or
  reload.
- **zai**: config panel baseline honors project trust; the 401 ladder clears
  its signed-request marker on success so unsigned 401s no longer count
  toward signing bypass.
- **web**: garbage input on a number row is skipped instead of persisted as
  `0`; nested-shaped project `web` entries are disclosed as save shadows.
- **munin**: config panel baseline honors project trust.
- **registry**: `isProjectTrusted` walks each agent dir from cwd (a mutated
  cursor made the second dir probe at `/`).

## 0.7.0 — 2026-10-04

- **web**: new module — the 11 unified web tools ported from `@bacnh85/pi-web`
  0.17.8: `web_search` (SearXNG → Brave → Firecrawl adaptive), `web_extract`
  (static JSDOM → Firecrawl → Crawl4AI → agy), `web_map`, `web_crawl`,
  `web_screenshot` / `web_pdf` (Crawl4AI daemon, local headless Chrome for
  localhost/LAN/file URLs), `web_interact` (trusted CDP click/type/evaluate
  with device-metrics emulation), `web_research` (Gemini web ask / Deep
  Research), `web_image` (Gemini web → ChatGPT web → Z.ai GLM-Image → custom),
  `web_chat`, `web_status`. Ships the `web` skill and injects the
  backend-routing guidance only while a `web_*` tool is active.
  - Config: `/config` → Tools → Web — 16 rows over the GLOBAL `web` settings
    section (SearXNG/Brave/Firecrawl/Crawl4AI endpoints, keys and timeouts,
    Gemini web cookie/proxy, image + chat providers), read per tool call so a
    save applies with no `/reload`; a trusted project `.pi/settings.json`
    `web` section shadows per field, env vars win over both. Secrets are masked
    rows. The two timeout rows are a closed set — pi-web's loaders reject
    anything below 1000 ms by throwing.
  - Per-tool kill-switch: all 11 tools appear as toggle rows (Tools tab).
  - Dependencies: `jsdom` + `gemini-reverse` (+ `axios`, which gemini-reverse
    hard-depends on) are the module's un-vendorable engines;
    `@mozilla/readability`, `turndown`, and `turndown-plugin-gfm` are vendored
    under `extensions/modules/web/vendor/`.
  - Remove the standalone `@bacnh85/pi-web` when enabling this module — the
    conflict guard refuses the duplicate `web_*` names.

- **plan**: new module — read-only plan mode ported from `@bacnh85/pi-plan`
  0.16.6, reduced to the permission + review gate. `/plan` (also `--plan`,
  `ctrl+alt+p`) toggles planning; `write_plan` records a reviewable Markdown
  plan (default `.pi/plans/<timestamp>-<slug>.md`) and `ask_user_question`
  resolves consequential ambiguities with 2–4 options, a ★-recommended
  default, and an "Other" free-form path. `/plan-approve current|new` executes
  the approved plan here or in a fresh session; `/plan-auto` arms autonomous
  approval (a written plan executes with no keypress).
  - **Save-plans policy** (`plan.savePlans`, /config → Tasks → Plan mode):
    `all` writes every draft, `approved` keeps drafts in memory and writes the
    file at approval, `none` never persists (the conversation is the copy;
    fresh-session execution is refused because it needs a file). Plans
    directory (`plan.plansDir`, default `.pi/plans`, `{yyyymm}` supported),
    plan-only model/thinking (restored on exit), and the auto-approve toggle
    are rows too.
  - **Tool gating**: mutators (`edit`/`write`/`apply_patch`/
    `str_replace_editor`/Serena-Munin mutations) hard-block; bash writers
    hard-block, read-only bash (incl. pipelines of reads, `cd &&` chains,
    `VAR=` prefixes, read-only git) auto-runs; unknown executables and non-read
    tools take an Allow-once / Allow-for-this-session / Deny prompt (headless
    blocks). A `subagent` dispatch auto-allows only when every named agent
    resolves `sandbox: read-only`.
  - **Dropped from upstream** (ceulen covers them elsewhere): the
    implement→verify→review flow, `/rewind`, `/goal`, `/specs`, `/handoff`,
    `/btw`, `/doctor`, the fallback chain, and the Jev plan gate. Vendored
    shell classifier with one hardening deviation: `xargs --null rm` no longer
    strips to an empty payload (upstream read it as "read").
  - Config: `plan` section (GLOBAL settings.json + trusted project overlay),
    read per event so /config saves apply live; Tasks tab → Plan mode.
  - Remove the standalone `@bacnh85/pi-plan` when enabling this module — the
    conflict guard refuses the duplicate commands/tools.

- **subagent**: two runner-level upgrades for herdr-mode delegation.
  - **Classifier-chosen dispatch**: the classify round-trip can now answer a
    third question — pane or detached background — for a single dispatch
    inside herdr whose caller named neither `runner` nor `background`
    (`subagent.routing.dispatch`, default `classify`, new /config row).
    Explicit params always win, the verdict is reused for tier/effort (one
    Jev call per dispatch), and a background verdict says so on the receipt.
    Verified live: a long, self-contained audit → background; a trivial
    one-liner → visible pane.
  - **Dead `wantTier` gate fixed** (surfaced by a live routing probe): the
    tier question is now actually suppressed for an unresolvable chain
    (typo'd `@alias`), matching its comment — previously the question was
    asked unconditionally and a confident tier verdict could silently swap
    in the role pools, hiding the typo. Tier answers are also only read when
    the question was asked (defensive parse, mirroring effort/dispatch).
  - **Advisor-aware collection**: a herdr child runs full pi, so its own
    advisor reviews the settled turn and can steer corrections after the
    parent had already collected the report (observed live: draft collected,
    advisor note 16s later, child revised — the parent never saw the fix).
    The child's advisor now publishes its review cycle
    (`reviewing` → `done` + `steered`) to a sidecar named by
    `CEULEN_ADVISOR_MARKER` (passed to the pane via `herdr --env`), and the
    parent waits for the verdict before collecting: a short grace poll when no
    review starts, the steered revision's settle when one does, ≤2 rounds,
    bounded by `subagent.advisorWaitSecs` (default 120s, 0 = off; new /config
    row). Write-capable children are told to update the report file when
    follow-up feedback arrives. Results, history, and the usage line record
    folded revisions (`advisor:N revision(s)`); the widget shows
    `herdr: advisor-review` / `advisor-revise` while waiting. SDK children get
    no advisor (the watch is TUI-gated) — nothing to wait for there.

- **subagent**: classifier routing now applies to herdr dispatches too — the
  herdr runner (`prepareHerdrOne`, used by foreground single/parallel
  dispatch) resolved the model chain straight from frontmatter/pins and never
  asked the classifier, so in a live herdr session every agent silently ran
  its frontmatter default (a trivial reviewer went to `@smart`/`high` instead
  of the routed `fast`/`off`). Both runners now share one `routedChain()`
  helper, so tier, effort, pins, and `solutionSpace` behave identically
  in-process and in panes. Verified live in herdr: reviewer trivial →
  `combo/deepseek-v4.1-flash` · `off`, planner trivial →
  `combo/deepseek-v4.1-flash` · `off`, worker deep-design →
  `cmd/deepseek/deepseek-v4-pro` · `xhigh`. Alongside:
  - history entries (`.pi/subagent-history.json`, `/subagent history`) now
    record the resolved `thinking` level next to `model`, so routing decisions
    stay auditable after the run;
  - the bundled `worker` agent gains `timeout: 10` (same as planner/reviewer).
    Herdr's prompt wait falls back to the 3-min inactivity constant when the
    agent declares no timeout, and that window is a TOTAL cap there (the pane
    is cancelled), unlike the SDK path where it resets on activity — a routed
    `xhigh` worker could otherwise die at 3 min.

- **subagent**: OMP-parity live-UI surface for running agents, covering SDK,
  background, and herdr threads alike (all store-driven; pure renderers
  unit-tested in `test/widget.test.ts`):
  - the live widget gains a `Subagents · N running · M ✓ · K ✗` header, a
    `/agent to inspect` tail, per-thread token counters (`↑12k, ↓1.4k`), and
    herdr panes now render their `herdr: <state>` lifecycle label where SDK
    threads show their latest tool call (raw SDK event labels like
    `message_end` never render); failed threads count as `✗`, never `✓`;
  - a new footer status item `ceulen-subagent` (`👥 N running · …`) shows
    while any thread runs and clears on idle/session change — the widget
    controller owns set + clear, and both pi's native footer and the
    composer footer pass it through;
  - `operation: status|wait` tool rows render the OMP-style job tree
    (`⏳ waiting on N of M jobs`, waited task first, settled rows with a
    `⎿` first-line output snippet);
  - chain/parallel call rows honor Ctrl+O expansion (full task list instead
    of the cap-3 preview, with a `(Ctrl+O to expand)` hint when truncated).

- **security hardening** across the bundle:
  - **serena**: the Python worker's env no longer merges an *untrusted*
    checkout's cwd `.env` (it could set `NODE_OPTIONS`/`PYTHONPATH` and reach
    the language servers the worker spawns — RCE class). Cwd dot-files load
    only for trusted projects now, same rule as the bundle's `.env`
    ingestion; global agent-dir dot-files always load.
  - **classifier**: the bash verdict hook is reframed honestly as
    audit/annotation only. pi 1.0.0 core has no per-call approval prompt
    for `tool_call` to skip, so the previous "auto-approve/enforce" framing
    described behavior that never existed — nothing was ever approved or
    denied. Behavior is unchanged (verdict + audit +, in enforce mode, a
    transcript annotation); `classifier.log` is now written `0600`.
  - **usage**: router settings resolve through `PI_CODING_AGENT_DIR`
    (was hardcoded `~/.pi/agent/settings.json`, so usage fetches could hit
    the wrong endpoint under an alternate agent dir).
  - **munin**: the vendored SDK's `capabilities` fetch now arms the same
    timeout as `invoke()` (a dead server could hang every
    `ensureCapability` tool call forever).

- **munin** (new module, ported from `@bacnh85/pi-munin` 0.5.12): Munin
  long-term memory — eight `munin_*` tools (search/get/store/list/recent/
  delete/capabilities/share, each per-tool toggleable in `/config`),
  `/munin-status`, the Munin Memory Protocol injected into the system prompt
  while Munin is configured, the `tool_result` error sanitizer, and the `munin`
  skill (kill-switch gated via `resources_discover`). The `@kalera/munin-sdk`
  client is vendored (152 lines, zero deps; capabilities cache now keyed by
  `baseUrl|apiKey`) and dotenv dropped (ceulen's trust-gated `.env` ingestion
  covers it) — no new runtime dependency. **Config is project-level**:
  `munin.project`/`munin.baseUrl`/`munin.apiKey` saved to
  `<repo>/.pi/settings.json` via `/config` (new **Memory** tab, masked key row
  with a gitignore warning), read only when the project is trusted; precedence
  per-call params > `MUNIN_*` env > project file > global file > default.
  Applies immediately — config resolves per tool call, no reload.
- **advisor** (new module, ported from `@bacnh85/pi-advisor` 0.3.8): a
  second-model reviewer — after each settled turn an isolated reviewer reads the
  transcript and may emit ONE severity-routed note (`nit` / `concern` /
  `blocker`), steered as a follow-up turn or deferred to the next turn as an
  LLM-visible aside during the post-steer calm-down window, under the ported
  emission guard (content-free drop, dedupe with escalation, one note per
  cycle). The ordered fallback chain (per-entry `:level` thinking) backs the
  on-demand `advisor` tool (per-tool toggleable). Config: `/config` → Model →
  Advisor — **Review settled turns** (the background watch; off = no review,
  the consult tool keeps working), **Primary model** (catalogue picker),
  **Thinking**, **Fallback chain** (inline model completions), min tool calls,
  immune turns, and **Consult tool** (register the on-demand `advisor` tool);
  saved to the GLOBAL **`advisor`** settings section and applied live through a
  module bridge (no `/reload`). The module is **core**: always loaded, no
  Enable row — its off-switch is an empty primary model (a stale
  `ceulen.disabled: ["advisor"]` entry is ignored). The standalone `pi-advisor`
  section is a read-only legacy alias (legacy `watch.enabled` folds into the new
  `enabled`, the legacy section is deleted on the first save); the pi-plan
  `advisorModel` migration is dropped (pi-plan's own port owns it). The
  pi-config-panel models editor and the `ModelSelectorComponent` picker are
  gone — `/config` is the editor. Isolated calls go through the public
  `modelRegistry.streamSimple`, so no `@earendil-works/pi-ai` dependency is
  added. Watch is TUI-only, fire-and-forget, pauses after 3 consecutive
  failures, self-disarms on session shutdown, and the `advisor` tool is
  re-synced on session_start/model_select while always honoring
  `ceulen.disabledTools`. OMP-parity hardening: the reviewer prompt bans the
  production noise classes (restating errors the agent already has, user-intent
  and ceremony advice, scope policing, unsolicited back-compat, second-guessing
  committed decisions, partial-work critique) and requires cited evidence;
  token/cost accounting accumulates into `/advisor status` and the consult
  tool's result; the review cursor and guard reset on `session_compact` /
  `session_before_switch` (a re-primed reviewer may re-raise against the
  rewritten transcript); the guard folds Unicode letters/digits (full-width
  filler dedupes) and carries omp's larger content-free phrase list.
- **classifier** (new module, ported from `@bacnh85/pi-classifier` 0.2.3,
  registry-backed): System One decision models (TypeSafe Jev) — the `classify`
  tool (same name/schema, per-tool toggleable) and the bash permission
  auto-approve hook (static RISKY list first, LRU verdict cache keyed by
  command+cwd+task, observe/enforce + threshold, never denies, audit lines in
  `classifier.log`). Every ask now goes through `modelRegistry.classify()`:
  the **router** module discovers decision models from
  `GET <router.baseUrl>/v1/systemone/models` (404-fail-open — plain OmniRoute
  keeps a chat-only catalog), registers them as `type: "classifier"` models
  with a vendored System One transport (`lib/systemone.ts`, ~130 lines), and
  the mixed chat+classifier catalog persists/restores in models-store.json.
  Chat `/models` stay clean; core consumers (codemode, extensions) can use
  `router/combo/jev` via the registry. Auth is the shared ROUTER credential —
  no separate `classifier.baseUrl`/`CLASSIFIER_API_KEY`. Config: `/config` →
  Model tab → Classifier (Jev) (model menu from live discovery, auto-approve
  toggle/mode/threshold). `planGate` is dropped (pi-plan removed; returns with
  the pi-plan port). Replaces the standalone pi-classifier package — remove it
  from `packages` to avoid a duplicate `classify` tool (first registration
  wins); `/router-status` now shows the classifier model count.

- **config**: new **Tools → Built-in tools** section — one toggle per pi
  built-in tool (`read`, `bash`, `powershell`, `edit`, `write`, `grep`,
  `find`, `ls`) plus the built-in extension tools `codemode` and
  `tool_search`; the stock four (`read`, `bash`, `edit`, `write`) default on.
  Toggling writes the `defaultTools` setting (global settings.json; a
  stock-equal selection deletes the key again) and applies to the current
  session immediately — enabling grep/codemode no longer needs a settings
  edit or a restart.
- **composer**: the line above the band is now a full usage line — token
  stats + provider quota windows flush LEFT (`↑1.9M ↓377k R69M W2.0k CH99.6%
  · (router) R:59%/2H3M`), Generation Rate justified RIGHT (`⚡ N tok/s`),
  split by the composer's stock left/right groups. `CH` (cache-hit share of
  the latest assistant prompt) joins the stats figures; cost stays `/usage`-
  only. Under width pressure the left group sheds whole segments (usage →
  stats) while the rate stands; rate alone still right-justifies. The band
  itself stays identity-only (π · model · dir · git + context%).
- **ux** (new module, ported from `@bacnh85/pi-ux` 0.6.6): anti-slop UI/UX
  design discipline — `/ux off|lite|strict` (session-persisted, `stop ux` /
  `normal mode` deactivates) injects the ux-design method into the system
  prompt each turn; strict blocks handoff until the `ux_audit` tool passes
  (deterministic APCA-contrast / token / state / slop-tell gates, no model).
  Ships the four `ux-*` skills (`ux-design`, `ux-presets`, `ux-routing`,
  `ux-capture`) through `resources_discover`, gated by the module kill-switch.
  Configured in `/config` (Appearance → UX discipline: default mode,
  quiet startup; per-tool toggle for `ux_audit`) — persists to
  `~/.config/pi-ux/config.json` with `PI_UX_*` env overrides, so standalone
  pi-ux settings carry over. **No status-bar footprint** (upstream's status
  segment, `hideStatus` setting and `PI_UX_HIDE_STATUS` are dropped), and
  bare `/ux` reports status instead of resetting (ponytail #99 precedent);
  `/ux default <mode>` is gone — the central panel owns defaults. The
  ponytail module's skill contribution was narrowed from the whole `skills/`
  root to its own six `ponytail*` dirs so the ux kill-switch actually gates
  the ux skills.
- **themes** (new package resource): 104 selectable themes ship with the bundle —
  the 4 from `@bacnh85/pi-themes` (`pi-dark`, `pi-mirage`, `pi-light`,
  `pi-catppuccin-mocha`) plus 100 from oh-my-pi's collection (`dark-*` /
  `light-*` families + stone/gem one-offs). Loaded by pi itself via the
  package manifest (`pi.themes`) — no module, no kill-switch; select in
  `/theme` or `/config` (Appearance → Theme, live preview). omp copies were
  re-pointed at pi's theme schema and their 8-digit RGBA `selectedBg`
  (poimandres pair) truncated to 6-digit hex (pi's `parseColor` rejects
  alpha). `scripts/validate-themes.mjs` (in `npm test`) enforces name
  uniqueness, no builtin collisions (`dark`/`light`/`system`), the full
  pi-required token set, and resolvable color values across all 104.
- **serena, fff, rtk** (new modules, ported from the pi-extensions monorepo):
  Serena semantic code tools (`serena_*`, Python worker), FFF fuzzy
  file/content search (`ffgrep`, `ffind`, `fff_multi_grep`, `resolve_file`,
  `related_files` + @-mention completions), and RTK bash-command rewriting
  (`/rtk`). Every tool they register gets a **per-tool toggle row in /config**
  (Tools · Serena / FFF search, Shell · RTK sections): toggling writes
  `ceulen.disabledTools` and applies to the running session immediately via
  `setActiveTools` (disabled tools re-register inactive on every load, so the
  setting survives restarts without a /reload). rtk has no tools — its surface
  is the module Enable row. No status-bar entries — the modules stay silent
  in the footer. First runtime dependency: `@ff-labs/fff-node`
  (native FFI engine, unvendorable); `typebox` joins the peer deps (pi aliases
  it at runtime). Serena/fff tests converted to the repo's `node:test` + tsx
  convention; rtk's were already `node:test`.
- **config**: stock-`/settings` parity — every pi setting with a typed
  `SettingsManager` setter is now a `/config` row. New: **per-model thinking
  overrides** (one row per model + an **Add model override** row whose menu
  lists catalog models; the clear option reverts to the default — rows appear
  and disappear on commit via the kernel's new `rebuildOnCommit`), **Fullscreen
  wheel scrolling**, and the extra-resource-dir lists (**Extension dirs**,
  **Skill dirs**, **Template dirs**, **Theme dirs**). Stock choice UX: HTTP idle
  timeout renders the labeled choices (`30 sec`…`disabled`), Default project
  trust `Ask`/`Always trust`/`Never trust`, editor padding / autocomplete /
  image width as stock choice sets, and thinking levels carry their per-level
  descriptions (`off` … `max`, ~token hints). OMP taxonomy: transport →
  **Providers · Protocol**, HTTP idle timeout → **Providers · Timeouts**,
  telemetry/analytics → **Providers · Privacy**, skill commands + skill dirs →
  **Tasks · Commands & Skills**, extension dirs → **Tools · Extensions**,
  template dirs → **Context · Prompt templates**; descriptions now match pi's
  own stock `/settings` copy. Kernel: `ConfigPanelOpts.rebuildOnCommit` +
  `ConfigPanelModel.rebuild` rebuild the row set after any committed edit
  (toggle, menu pick, inline submit) — used by the dynamic per-model rows.
- **composer** (new CORE module): Composer Shape for the input editor with
  OMP's full vocabulary and copy — **Status Band** (default) · **Rounded Box**
  · **Claude Code** · **Pi** · **Borderless** · **Top Rule Dock** · **Compact
  Field** · **Accent Rail**. Browsing the Shape row renders a live preview
  block in the panel through the same chrome builders the running editor
  uses (no drift); Enter applies to the running editor immediately
  (text/autocomplete/app keybindings preserved via `CustomEditor`
  duck-typing) and persists `composer.shape`. Side borders, prompt gutters
  and filled surfaces are composed by re-laying the editor out at the
  shape's content width and wrapping each row — the cursor marker survives,
  so wrapping and hardware-cursor placement stay exact. Status-bearing
  shapes show OMP's stock status split with icons on every segment — left
  group: `π` brand · `(provider) model (thinking level)` (level live via `thinking_level_select`; `off` hidden; the provider prefix is skipped when the display name already carries it) · `📁` cwd · `⑂` branch + working-tree counts
  (`*N`/`+N`/`?N`, warning when dirty) · provider quota windows (`(router)
  R:59%/2H3M`, fed by the usage module) · session token stats (`↑40k ↓44 R64
  CH0.2%`) · `⚡` Generation Rate; right group: the context window
  (`0.0%/1.0M (auto)`, stepped at 70%/90%). The band fills the
  status chip only, not the whole line. On status-bearing
  shapes the module replaces Pi's built-in footer with a narrowed one —
  the other extensions' statuses only, since cwd/branch/
  model/context%/token-stats/quota-windows are already in the band;
  non-embedding shapes keep the
  native footer. The working spinner stays visible in every shape. Always on:
  no kill-switch (a half-configured composer is worse than none).
- **config**: rows can carry a `previewLines` hook — a read-only preview
  block under the rows pane / selection menu that follows the highlighted
  option (OMP's settings-screen preview window).
- **registry**: modules are categorized — `ModuleEntry.category` (the OMP
  tab) is now the single source for /config tab placement, synthesized
  Enable-only sections, and `/ceulen` status grouping (now rendered per
  category: `Providers: router · Appearance: usage, composer · …`).
- **config**: multi-choice rows now open an **OMP-style selection menu**
  instead of cycling — press Enter on Theme, Default thinking level, Transport,
  Mermaid mode, ponytail mode, … and the panel swaps to a full option list:
  `↑↓` browse (clamped), typing filters options live, `Enter` selects and
  `Esc` backs out (clearing the filter first). The row's description/warning
  stays visible below the menu, options can carry their own one-line
  descriptions, the current value is marked `(current)`, and the footer
  switches to the menu's key hints. **Theme previews live while browsing** —
  moving through the theme list restyles the whole terminal (panel included)
  immediately, `Esc` restores the previous theme, and `Enter` persists it.
  The Default model row opens a `provider/id` picker built from the model
  catalogue (`ctx.modelRegistry`), writing provider + model as one pair.
  Everything goes through pi's public extension API (`ctx.ui.getAllThemes`/
  `getTheme`/`setTheme`, `ctx.modelRegistry.getAvailable`).
- **config**: `/config` now spans **pi core settings + ceulen modules** under
  OMP's taxonomy — tabs are Appearance · Model · Interaction · Context · Shell ·
  Tasks · Providers · Plugins (empty categories don't render). Pi-core rows are
  backed by Pi's own public `SettingsManager` (theme, thinking, transport/retry,
  steering, trust & telemetry, shell, images, fullscreen…), so they read the
  effective global ⊕ project value and save to the global `settings.json` via
  Pi's typed setters (apply after `/reload`). The standalone **Modules** kill-switch
  tab is gone: each module's **Enabled** row now sits at the top of its own
  section — Router → Providers, ponytail → Tasks, usage → Appearance, the config
  panel → Plugins — and stays visible (and togglable) even while the module is
  off.
- **config**: OMP-parity chrome pass — the frame is a closed box
  (`╭─┤│╰─╯`, every content row `│ … │`); section headings render underlined
  in-pane beside the sidebar (OMP shows both) with rows outside the active
  section dim-washed; the sidebar width is pinned across every tab so the `│`
  rail never jumps, and hides below a 60-column rows pane (headings remain);
  changed-from-default values render warning-colored on the label too (a
  selected+changed row keeps an accent label + warning value); the tab bar
  collapses inactive tabs to icons starting farthest from the active one (the
  active tab keeps its label); and the browse footer hint now derives from the
  active tab (`Enter toggle` for toggle/enum-only tabs, no Enter pair for
  read-only tabs, no section jump for single-section tabs).
- **config**: `/config` is now a fullscreen panel (OMP `/settings` parity): the
  frame fills the terminal as a 100%×100% overlay — title border, tab row, and a
  pinned key-hint footer as the last row (the hints follow the mode: browse,
  search, inline edit, action prompt), with the unsaved-changes marker
  right-aligned on that footer. The rows pane is height-driven (it grows with a
  taller terminal instead of the fixed 18-row window), and the chat underneath
  is untouched while the panel is open.
- **router/ponytail**: individual config commands removed now that `/config` is
  the single settings surface — `/router-config` and `/router-reasoning` are the
  Providers tab's Router section, `/ponytail default <mode>` is the Tasks tab's
  Default-mode row.
  `/router-status`, `/router-model`, and `/ponytail <mode>|status` are unchanged
  (status / model picking / session-mode switching, not persisted config).
- **config**: `/config` now follows OMP's tab → section → rows hierarchy, and tab
  navigation actually works in every terminal. Fixes: `←`/`→` used raw escape-byte
  comparisons, so application-cursor-mode (SS3 `\u001bOD`) and kitty-protocol
  terminals never moved backward — navigation now goes through pi-tui's `matchesKey`
  (CSI/SS3/CSI-u all match), and tab stepping WRAPS like OMP's TabBar instead of
  clamping. Structure: adjacent groups sharing a `tab` merge into one tab
  (Router's Endpoint + Models are now one Router section under the Providers tab), each group's label renders
  as a left-sidebar section beside its detail rows, `PageUp`/`PageDown` jump
  sections, and rows outside the active section get OMP's dim wash. Plugins splits
  into Project/Global sections under one 📦 tab.
- **config**: tab bar polish — per-group icons (`PanelGroup.icon`; the bundled
  groups use 🌐 Router / 🦥 Ponytail / 📦 Plugins),
  active tab inverse-highlighted (`selectedBg`, falls back to bold accent) with
  an icon-only fallback on narrow bars, a middle accent heading naming the
  category being configured (icon + label + setting count), and footer key
  hints that color each key glyph in accent with its meaning dimmed (OMP
  style). Also fixes the description area leaking a neighbor row's text while
  the active tab is empty, and enables `←/→` category jumps during search in
  the keybinding-less input path.
- **config**: `/config` is now TABBED — one tab per category (Modules, Endpoint, Models,
  Ponytail, Plugins…) with `←/→`/`Tab`/`Shift+Tab` switching, so each category renders
  in its own view instead of one long mixed list. Per-tab selection memory, ↑/↓ clamped
  to the active tab, active-tab highlighting (inverse/selectedBg), narrow-terminal tab
  windowing with `…` edge markers, and a single-group panel that renders no tab bar.
  Search still spans all tabs; `←/→` during a search jumps between matching categories,
  and clearing it snaps the panel to the selected row's tab.
- **config**: new **Plugins** group in the `/config` panel — every installed Pi package
  (`packages` in settings.json, project entries first when trusted) gets an on/off toggle.
  Off writes Pi's whole-off form (`{source, extensions: [], skills: [], prompts: [], themes: []}`
  — the load contract's "empty array disables all resources"), on restores the plain
  string; each row writes back to the file its entry lives in, atomically, refusing a
  corrupt file. Packages carrying granular `pi config` filters or `autoload: false`
  project deltas render as read-only "custom filters" rows. New kernel `info` row kind
  (display-only derived state); `/config show` lists plugins too.
- **config**: `/config` panel v2 — OMP-style split layout (module rail + rows pane with a dim wash outside the active group, selection-derived active section, fixed 3-row help area showing the selected row's description/warning), enum rows (`Enter` cycles a closed value set — ponytail default mode no longer accepts free text), changed-vs-default values rendered warning-styled, `←→`/`Tab` section jumps, type-to-search fuzzy filter (printable text; `Esc` clears, then closes), width-dependent flat fallback below 60 pane columns. Kernel `extensions/lib/panel.ts` is now a fork evolved in-repo (was: fixed vendor snapshot of `@bacnh85/pi-config-panel` 0.1.10). Rows gain optional `description`/`warning`/`values`/`defaultValue`; `ModuleEntry.describe` feeds each module's kill-switch help line; `/config show` appends help text.
- **config** (new module): `/config` — one central settings panel for every ceulen module, on top of the vendored panel kernel. Module kill-switches (writes `ceulen.disabled` to the effective settings layer — project when trusted and it carries the section, else agent dir; disclosed in the panel), router endpoint + thinking levels (save re-registers the provider, force-refreshes the catalog, revalidates the active model), ponytail default mode / quiet startup / status bar (own config file; next session). Non-TUI/multi-arg shells get `/config show` text. `/settings` is a Pi builtin and cannot be overridden by extensions — `/config` is the ceulen surface.
- **bundle**: `MODULES` registry + kill-switch settings I/O moved from `extensions/index.ts` to `extensions/lib/registry.ts` (the config module iterates it without a circular import). Modules may now declare `config?: (pi) => ModuleConfig` — a `{ groups(), save(editedKeys, ctx) }` contribution; the loader hands each module a `ModuleLoadDeps` map whose factories close over that module's own guarded `pi`.
- **router**: panel + save logic extracted to `modules/router/configPanel.ts` (`buildRouterGroups`/`saveRouterConfig`), the central panel's single save path; `writeRouterSection` moved from `commands/commands.ts` to `lib/config.ts`.
- **ponytail**: `writeConfigBools` helper added to `lib/config.ts`; central-panel contribution for `defaultMode`/`quietStartup`/`hideStatus`.

- **usage** (renamed from **sub**): the module and its command are now `/usage` (`/sub` survives only as the deprecated kill-switch key `"sub"` → treated as `"usage"`). Status-bar key is `ceulen-usage`; message customTypes are `ceulen-usage-status` / `ceulen-usage-context`; User-Agent is `ceulen/x.y.z`. Sessions recorded before this change replay the old `pi-sub-*` messages as raw text (the renderer was renamed with the module).
- **bundle**: new cross-module duplicate-registration guard — all ceulen modules share one extension object, where a repeated name silently overwrites; a claim by a DIFFERENT module now throws at load (same-module re-claims stay legal, e.g. router's runtime provider refresh). Env ingestion (`.env.local`/`.env`, trust-gated) moved to `extensions/lib/env.ts` — bundle infrastructure, no longer exported from a feature module.
- **bundle**: trusted cwd `.env` ingestion (`loadCwdEnvFilesIfTrusted`) is now also registered at the bundle entry, before every module's `session_start` — sub previously loaded it in its own handler, which runs after router's, so a trusted repo's `.env`-provided `ROUTER_BASE_URL`/`ROUTER_ENABLE_REASONING` was invisible to router for the entire first session.
- **sub**: backported the nightly-review security fix from pi-sub — cwd `.env.local`/`.env` are no longer ingested at import time (an untrusted checkout could inject `ROUTER_MGMT_TOKEN` etc.); they now load in `session_start` only behind `ctx.isProjectTrusted()`, with global agent-dir env files still injected at import and trusted-cwd files overriding only those. Also backported the expired-Codex-JWT fix: a plan label no longer renders from a token whose `exp` has passed (shows `expired`).

## 0.5.1 — 2026-09-30

- Widened pi peer range from `^0.99.1` to `>=0.99.1 <0.101.0`: caret on a
  0.x dependency is patch-only (≥0.99.1 <0.100.0), too narrow for pi's fast
  minor releases. No other changes.

## 0.5.0 — 2026-09-30

- **pi 0.99.1 compatibility**: peer dependencies widened from
  `>=0.80.8 <0.88.0` to `^0.99.1` for both
  `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` (range
  corrected to `>=0.99.1 <0.101.0` in 0.5.1). No code changes — all surfaces verified:
  registration API (guarded() claims), composer `CustomEditor` duck-typing,
  theme Proxy/`setTheme` semantics, `session_start` re-fire, trust.json
  gating, jiti extension loading (the 0.99 tsx→type-stripping switch affects
  pi's own build only). 306 tests + live `pi --mode rpc` smoke pass.

## 0.3.0 — 2026-09-28

Wave 2: ponytail merged into the bundle.

- **ponytail** (from pi-ponytail 0.1.17, fork of DietrichGebert/ponytail 4.9.0): lazy-senior-dev mode — `/ponytail off|lite|full|ultra|review` switcher (session-persisted), status-bar indicator, per-turn system-prompt injection, subagent instruction inheritance. The six `ponytail*` skills ship in-package and register through the module's `resources_discover` handler, so the kill-switch removes them along with the commands.
- Commands: `/ponytail [mode|status|default <mode>]`, plus `/ponytail-review|audit|gain|debt|help` skill aliases.
- Config unchanged (`~/.config/ponytail/config.json`, `PONYTAIL_*` envs) — existing pi-ponytail users keep everything; kill-switch via `"ceulen": { "disabled": ["ponytail"] }`.

## 0.2.0 — 2026-09-28

Wave 1: first two production modules merged into the bundle.

- **router** (from pi-router 1.2.3): generic `router` provider for any OpenAI-compatible router (`/v1/models` + `/v1/chat/completions`), commands `/router-status`, `/router-config`, `/router-reasoning`, `/router-model`.
- **sub** (from pi-sub 0.1.52): subscription-usage footer + `/sub` + `/context`, including the Yardmaster usage display (`GET <router.baseUrl>/usage?provider=<prefix>`).
- `@bacnh85/pi-config-panel` vendored into `extensions/lib/panel.ts` — ceulen ships with zero runtime dependencies.
- Kill-switch: `"ceulen": { "disabled": ["sub"] }` in settings.json skips modules.
- Research `docs/` removed (captured in git history and project memory).

## 0.1.0 — 2026-09-21

Name reservation + bundle scaffold.
## 0.35.1 — 2026-12-02

**The status band's thinking level no longer lags behind the transcript.** On
Windows, Shift+Tab printed `Thinking level: high` while the band still read
`medium`, correcting itself only after several seconds.

`composer` kept the level as a module-scope string, seeded once from
`session_start`'s ctx and refreshed by the `thinking_level_select` event. pi's
`ctx.thinkingLevel` is a **live getter** over the agent state, and pi awaits
extension handlers **sequentially in load order** — `classifier` (registry
index 3) before `composer` (index 6), with `think-gate`'s handler ending in an
fs-backed audit. The band's frame is scheduled on a 16 ms timer, so it painted
the stale string; because the handler only assigned the variable and never
requested a render, nothing repainted it until an unrelated frame. Two rapid
presses could also apply the assignments out of order.

Reading the getter per render removes the whole failure class: there is no
cached value to lag, reorder, or leave unpainted. The `thinking_level_select`
handler is deleted outright. `ctx.thinkingLevel` is already inside `shapeData`'s
existing try/catch, so a disposed ctx degrades to a blank segment rather than a
dead editor.

- **Removed** `liveThinkingLevel`, its `session_start` capture, and the
  `thinking_level_select` handler (`composer`). The module now registers only
  the session lifecycle events; other status data (branch/git/stats/name
  caches, `liveAutoCompact`) is deliberately still cached, and the header says
  so.
- **Regression test** renders the band from a live `thinkingLevel` getter and
  asserts the new level on the FIRST render after the state changes, with no
  event fired — the exact frame that used to be stale. Verified to fail against
  the pre-fix source.

Found by reasoning from pi's internals, not by a flake: the earlier hypothesis
that a clamp-absorbed cycle step suppresses the event was **wrong** — a clamp
that leaves the effective level unchanged also leaves agent state unchanged, so
no desync. Every real change does emit; the defect was latency and ordering in
delivery, which is why the wrong value was transient rather than permanent.

