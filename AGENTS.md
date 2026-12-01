# AGENTS.md — ceulen

Agent-facing guide to this repo.

## What ceulen is

One **Pi bundle extension** (npm: `ceulen`): a single install whose feature modules are loaded by one entry (the `ceulen.disabled` settings key is a settings-only escape hatch; cold tools are `deferred` — `tool_search` loads them on demand). Users install with `pi install npm:ceulen` — never `npm install -g`. Every module registers only through Pi's public extension API (peer dep `@earendil-works/pi-coding-agent >=0.99.1 <1.8.0`), so upstream Pi upgrades stay drop-in.

## Layout

```
extensions/
  index.ts               bundle entry: guarded() conflict guard, deferred-exposure injection, /ceulen command, module load loop
  lib/                   shared code (registry.ts — MODULES list + deferredTools tiers + kill-switch read; panel.ts —
                         config-panel kernel, forked in-repo from @bacnh85/pi-config-panel 0.1.10:
                         split layout + row descriptions/warnings + enum rows + type-to-search;
                         env.ts — trust-gated .env ingestion)
  modules/<name>/        one directory per module (self-contained: index.ts, lib/, commands/, test/)
skills/                  skill directories shipped with the package (each module contributes its OWN
                         skill dirs via resources_discover — ponytail the six `ponytail*`, ux the four
                         `ux-*`, munin `munin`, web `web`, subagent `review` — never the skills/ root,
                         so each kill-switch gates its own skills)
themes/                 theme JSONs shipped with the package (declared via the package.json
                         `pi.themes` manifest — loaded by pi itself, no module, no kill-switch;
                         scripts/validate-themes.mjs runs in `npm test`. pi 1.2.0 validates these
                         with `additionalProperties: false` at root AND `colors` — an unknown key
                         makes the theme silently vanish ("Theme not found: <name>" + system
                         fallback), so every key must be in pi's THEME_TOKENS set)
```

## Module convention

- A module default-exports a factory `(pi: ExtensionAPI, deps?: ModuleLoadDeps) => void` (deps is rarely used — the config module reads the contribution map); it registers commands/tools/handlers and returns. Public extension API only.
- No external runtime dependencies — vendor shared code under `extensions/lib/` (with a `// ponytail: vendored from <pkg> <version>` header) rather than adding `dependencies`.
  Two sanctioned exceptions, both un-vendorable: `@ff-labs/fff-node` (fff
  module, a native FFI engine) and the web module's `jsdom` + `gemini-reverse`
  (+ `axios`, which `gemini-reverse` hard-depends on) — see the Web module
  section for what is vendored instead. pi's managed install installs real
  `dependencies` for npm packages.
- Tool registrations that should be cold list their canonical names on the module's `deferredTools` registry entry; the bundle entry injects `exposure: "deferred"` (not declared to the model, loadable via `tool_search`, still callable from `ctx.executeTool`/codemode). Everything NOT listed stays `direct` (declared every request). 2026-10-08 usage re-eval moved `munin_search`, `munin_get`, `github`, and `ux_audit` from deferred to direct; the rest of the tier list is unchanged.
 Tool registrations that should be cold list their canonical names on the module's `deferredTools` registry entry; the bundle entry injects `exposure: "deferred"` (not declared to the model, loadable via `tool_search`, still callable from `ctx.executeTool`/codemode). Everything NOT listed stays `direct` (declared every request). 2026-10-08 usage re-eval moved `munin_search`, `munin_get`, `github`, and `ux_audit` from deferred to direct. 2026-11-18 re-eval promoted serena's SEVEN navigation tools (`get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, `find_declaration`, `find_implementations`, `search_for_pattern`, `get_diagnostics_for_file`) — 56 sessions crossed the `tool_search` gate 8 times and invoked `serena_*` ONCE, and Serena-first must run BEFORE read/grep, so the tools it replaces can never be the discovery trigger. Its editing tail stays deferred. `registry.test.ts` guards both tiers.
- Tests: `node:test` + tsx, in `extensions/modules/<name>/test/`. The bundle root `package.json` `test` script globs them. Test dirs are excluded from `tsc --noEmit` when they use loose harness stubs (usage, ponytail); they run under tsx.
- To add a module: create `extensions/modules/<name>/`, append one entry to `MODULES` in `extensions/lib/registry.ts` under its category banner (each entry's `category` field is the OMP tab — the single source for /config tab placement, synthesized Enable-only sections, and /ceulen status grouping; pretty section names live in the config module's `PRETTY_OF` map). Order matters — usage reads the `router` provider, so router loads first; config loads last, it reads the contribution map. Add its test files to the `test` glob if not covered. The conflict guard covers you: a name another module already claimed throws at load.

### Classifier module (classifier)

Ported from `@bacnh85/pi-classifier` 0.2.3, rewired to the MODEL REGISTRY: the
router module (`extensions/modules/router/lib/systemone.ts` — slim vendored
System One transport, `// ponytail: vendored from @earendil-works/pi-ai 0.99.1`
header) registers `classifiers: {"typesafe-system-one": …}` on the router
provider and merges `GET <router.baseUrl>/v1/systemone/models` (404-fail-open)
into the catalog as `type: "classifier"` entries; models-store.json persists the
MIXED list and the offline restore branches on `type === "classifier"` (chat
entries keep the vision/reasoning remap). The classifier module itself has no
endpoint and no key code: the `classify` tool and the bash verdict
(audit-only — pi 1.0.0 has no per-call approval prompt, so the hook annotates
and logs, never gates) resolve models via `modelRegistry.getAvailableOfType/findOfType`
and ask through `modelRegistry.classify()` (never rejects). Settings stay in the
GLOBAL `classifier` section (`model`, `permission.{enabled,mode,threshold}` —
same keys/values as pi-classifier, migration-free). `planGate` (pi-plan's
reserved key: `enabled`/`observe`/`threshold`, default all-off) is consumed by
the PLAN module's confirm tier — see the plan module section. `askJev`,
`getLastTask`, `isRisky`, `segments`, `noul`, and `audit` are exported for
consumers (the web module's backend router, the plan gate). Replaces the standalone package — if both are
installed, first tool registration wins.
The `systemoneClassify` transport carries a DEFAULT 30s deadline (pi's
model-runtime passes no timeoutMs — without one, a silent endpoint parks the
caller's turn forever; live incident 2026-10-06), and the bash-verdict hook
has a failure circuit-breaker (advisor precedent): 3 consecutive classify
failures pause verdicts for 5 minutes (instant fail-open, audited
`pause:true`); a changed settings reference or a successful verdict re-arms.

### Advisor module (advisor)

Ported from `@bacnh85/pi-advisor` 0.3.8 (see `extensions/modules/advisor/`): the
turn-end reviewer (`agent_settled` → one isolated model call → at most ONE
severity-routed note, steered as a follow-up turn or deferred to a next-turn
aside inside the `immuneTurns` calm-down window), the emission guard
(content-free/dedupe/rate-limit, Unicode-folded normalization + omp-parity
filler list), the ordered model fallback chain, and the on-demand `advisor`
tool. OMP-parity hardening (2026-10-01 delta analysis): the reviewer SYSTEM
bans the omp noise classes (restating seen errors, intent/ceremony, scope
policing, unsolicited back-compat, second-guessing, partial work) and demands
cited evidence; `WatcherStats.usage` accumulates token/cost from the serving
`streamSimple` result (shown in `/advisor status`, per-call in the consult
tool result); `session_compact`/`session_before_switch` reseed the cursor and
clear the guard (skipped when the event's session id differs from the live
runtime's). The standalone `@bacnh85/pi-config-panel` models
editor and the `ModelSelectorComponent` picker are DROPPED — `/config` → Model
→ Advisor is the editor (`/advisor models` prints the chain, `/advisor
<provider/model[, …]>` still sets it).

**Settings**: the `advisor` section of the agent-dir settings.json (`enabled`,
`models` chain with an optional `:level` per entry,
`watch.{minToolCalls,immuneTurns}`), with a trusted project `.pi/settings.json`
overriding per field. The standalone `pi-advisor` section is a READ-ONLY legacy
alias — the new name wins per field inside a file, and the legacy
`watch.enabled` folds into `enabled` at read time so the runtime has exactly ONE
switch; the first save deletes the legacy section plus the legacy `model` string
and `watch.enabled` key (nothing left to shadow the new state). The pi-plan
`advisorModel` migration is deliberately NOT ported — pi-plan owns it when that
port lands.

**`/config` rows** (`advisor.*`; the Enable + tool rows are auto-generated):
`Review settled turns` (the background review; off = no review, the consult
tool keeps working), `Primary model`
(catalogue menu), `Thinking` (closed set, saved as the primary's `:level`
suffix), `Fallback chain` (comma-separated, inline model completions),
`watch.minToolCalls`, `watch.immuneTurns`. Saving writes the agent-dir file and
applies to the LIVE session through the module bridge (`setAdvisorBridge`: models
swapped, master → the session watch flag, cursor reseeded on a 0 → N chain, tool
availability re-synced) — no `/reload`. A trusted project file setting `advisor`
or `pi-advisor` is disclosed as shadowing the global save.

**Tool availability** is resolved by the module's `sync()` (session_start,
model_select, `/advisor on|off`): the `advisor` tool follows the CHAIN — a
configured advisor is always consultable on demand, also while `Review settled
turns`/`/advisor watch-off` has the background review off (pi-advisor's
semantics) — no per-tool kill-switch (that surface is deleted; the tool is
always registered). The advisor
module is `core: true` (always loaded, `ceulen.disabled`
ignores it): its real off-switch is an empty `Primary model`.

**Isolated calls** go through the PUBLIC `ctx.modelRegistry.streamSimple`
(pi's own `prepareRequest` path: request-time auth + provider wiring) — no
`@earendil-works/pi-ai` import, so the bundle keeps zero runtime dependencies.
The entry/message customType is `ceulen-advisor`; the opencode session header
rides in the request options because the main loop's `transformHeaders` closure
is unreachable from an extension. The watch is TUI-only, fire-and-forget off the
settle barrier, pauses after 3 consecutive failures (`/advisor on` resumes), and
self-disarms on `session_shutdown` so an in-flight review never leaks into a
replaced session. omp's roster / per-advisor tool grants /
`maxNotesPerUpdate` / `syncBacklog` are NOT ported — an isolated advisor
`ToolSession` is not part of pi's public extension API.

## Munin module (munin)

Ported from `@bacnh85/pi-munin` 0.5.12 (see `extensions/modules/munin/`). Eight
`munin_*` tools (search/get DIRECT since 2026-10-08 re-eval — the Memory
Protocol's before-acting rule is a search, and the old deferred tier forced a
tool_search round-trip in front of it; store DIRECT since 2026-10-12 — it is the
protocol's terminal action, and a deferred store vanished from the live schema
across plan-mode/branch restores, looping the model on the read neighbors (the
munin-loop incident); the other five stay deferred), a consecutive-call loop
dampener (read tools: 3rd identical-args or 6th same-tool consecutive call
returns guidance instead of executing; ANY non-munin tool_call resets the run —
protocol-compliant sessions never dampen), `/munin-status`, the Munin Memory
Protocol injection (`before_agent_start`, only when configured), the `tool_result`
error sanitizer, and the `munin` skill (own `resources_discover` dir).

**The SDK is VENDORED to `lib/sdk/`** (`// ponytail: vendored from
@kalera/munin-sdk 1.6.0`, dist/*.js + *.d.ts translated one-file-per-pair;
zero deps). FIVE local deltas, each marked inline: (1) the capabilities cache is
keyed `${baseUrl}|${apiKey}` — upstream cached ONE un-keyed global, so a session
that switched munin servers read the other server's capabilities (and so its
write gate); single-slot on purpose, B's fetch evicts A's slot and A pays one
extra GET, which is cheaper than unbounded module-scope state. (2)
`fetchCapabilities` takes a `timeoutMs` and arms `AbortSignal.timeout` — upstream
had no signal and could hang forever on a dead capabilities endpoint. (3)
`CLIENT_VERSION` is exported and is `"1.6.0"`. (4) a NEW pre-write version gate
in `invoke()`: when capabilities advertise `clients["@kalera/munin-sdk"].minimum`
above `CLIENT_VERSION`, a write throws `ERR_CLIENT_OUTDATED` **before** the POST
(a missing/malformed minimum fails open — the server stays authoritative). The
gate is keyed on `isWriteAction`, NOT on `ensureCapability`: `callMunin`
dispatches `delete` with `ensureCapability: false` (the server does not
advertise it) and delete IS a write, so an unadvertised write is still gated —
and delta 1's keyed cache means that costs no extra GET once capabilities are
warm. `classifyError` also recognizes the rewritten message ("too old to write"),
because the `tool_result` sanitizer re-classifies from TEXT with no `code`. (5)
`ERR_CLIENT_OUTDATED` in `MuninError["code"]` + optional `clients` on
`MuninCapabilities`.

**The server write gate is real and version-keyed** (measured 2026-11-26):
`GET /api/mcp/capabilities` returns
`clients: {"@kalera/munin-sdk": {minimum: "1.6.0", latest: "1.6.0"}}`, and
`/api/mcp/action` rejects any write whose envelope `client.version` is below the
minimum. The envelope version comes from `CLIENT_VERSION`, so **bumping the
vendored SDK means bumping that constant in the same commit** — `test/sdk.test.ts`
case 1 parses the `lib/sdk/index.ts` vendor header and fails when the two drift
(the 1.5.0 era had no such check, which is how a live `munin_store` came to fail
with "client 1.5.0 is too old"). `callMunin` handles `ERR_CLIENT_OUTDATED` with
its OWN branch, deliberately NOT through `remediatedError`/`formatRemediation`:
the server's remediation says "install the npm package / update the Claude Code
plugin", which cannot fix a vendored SDK, so the message instead says ceulen
vendors the SDK and the write was NOT saved (the original error rides as `cause`,
`code` copied). `lib/helpers.ts` `classifyError` maps `ERR_CLIENT_OUTDATED →
client_outdated` and `MAINTENANCE_READ_ONLY → maintenance` (so `withRetry` never
retries a maintenance window and the `tool_result` hook prints a named error),
and `formatCapabilities` prints each `clients` entry's minimum/latest so the gate
is observable via `munin_capabilities`.

**`writeQueue: false` ceiling** (`withMuninClient`): every write fails loudly
("NOT saved") instead of being saved to `~/.munin` and replayed. `maintenance.ts`,
`writeQueue.ts` and `node/fileWriteQueue.ts` are vendored so flipping that ONE
boolean turns local queueing on with no other change; they are dormant
otherwise. dotenv was dropped: the bundle's `env.ts` already ingests trusted `.env`.

Config is PROJECT-level (unlike router's global writes): `munin.apiKey`,
`munin.project`, `munin.baseUrl` live in `<repo>/.pi/settings.json` under a
`munin` section, surfaced by `/config` on the **Memory** tab (`PRETTY_OF` icon
🪶 — fills the previously empty Memory slot in `PI_TAB_ORDER`). Precedence:
per-call params > `MUNIN_*` env > trusted project file > global agent-dir file >
default baseUrl. The project file is read ONLY when trusted (router's rule — an
untrusted checkout must not redirect where the API key is sent); the /config
save always targets `<ctx.cwd>/.pi/settings.json` and warns when the project is
untrusted (pi ignores the file until trusted). `/munin-status` discloses each
field's source without printing the key. Env contract is stable `MUNIN_*`
(same policy as `ponytail.*`).

### Subagent module (subagent)

Ported from `@bacnh85/pi-subagent` 0.23.2 (see `extensions/modules/subagent/`):
in-process SDK subagents — the `subagent` tool (single / parallel 8@4 / chain
`{previous}` / background + `operation: status|cancel|wait`), the `herdr`
tool (oversight of herdr-delegated panes), `/subagent` + `/agent` commands,
a live progress widget (`ceulen-subagent`), and `.pi/subagent-history.json`.

**Live-UI surface** (OMP parity; all store-driven, so it covers SDK and herdr
threads alike — pure renderers unit-tested in `test/widget.test.ts`):
the above-editor widget renders a `Subagents · N running · M ✓ · K ✗` header
plus one line per running thread (spinner · agent · elapsed · tool/token
counters · latest tool call; herdr panes show their `herdr: <state>` lifecycle
label instead) with a `/agent to inspect` tail; the FOOTER carries the
`ceulen-subagent` setStatus item (`👥 N running · …`) while any thread runs,
cleared on idle/session change (the widget controller owns set + clear, and
the composer footer passes the item through — it filters only `ceulen-usage`);
`operation: status|wait` tool rows render the job tree (`⏳ waiting on N of M
jobs`, waited task first, then ✓ settled rows with a `⎿` output snippet);
chain/parallel call rows honor the `app.tools.expand` keybinding's expansion
(full task list instead of the cap-3 preview). Expand hints are rendered from
the render context's `keyText("app.tools.expand")` (pi 1.5.x `KeybindingHints`,
so a user rebind shows up) via `expandKeyLabel()` in `lib/render.ts`; renderers
with no context (the above-editor widget, the `/agent` thread viewer) and pi
<1.5 keep the literal `Ctrl+O`. Raw SDK event labels (`message_end`…) never
render — only `herdr:`-prefixed lifecycle labels do.

- **Five bundled agents** (`agents/*.md`: scout, tester, worker, planner,
  reviewer); user `~/.pi/agent/agents/*.md` and trusted project
  `.pi/agents/*.md` override. Upstream's `general-purpose` is dropped (worker
  already inherits all parent tools). Project agents require interactive
  approval (headless fails closed; `allowUnconfirmedProjectAgents` opt-in).
- **Role-based model pools**: `subagent.roles.{fast,coder,smart}` — ordered
  fallback chains over the router catalogue, `*` = parent model; agents
  reference `@role` in frontmatter; `subagent.agentModels` /
  `subagent.agentThinking` pin individual agents (stable `subagent.*`
  settings contract — standalone pi-subagent settings carry over; REMOVE the
  standalone package or the conflict guard refuses the duplicate tool).
  /config → Tasks → Subagents edits roles + routing + timeouts; saves write
  the GLOBAL settings.json with roles diff-based (pristine defaults never
  frozen; clear-to-empty deletes the key = default restored) and apply live
  (settings are read per execute() call).
- **Classifier routing** (`subagent.routing.mode`, default `classify`): one
  Jev round-trip per task picks model tier (fast/coder/smart) + thinking
  (score ladder off…xhigh); `subagent.routing.threshold` (0.6) gates tier on
  the CHOSEN LABEL'S OWN probability (`probabilities[choice]` — a
  high-probability rival must not clear the threshold; a missing/out-of-range
  value fails open) and effort on the score answer's `confidence`; `solutionSpace`
  per task feeds the state. Precedence — pins beat dynamic, dynamic beats
  defaults: chain-entry `:level` > `agentModels` pin (disables both; no
  classify call) > `agentThinking` pin (disables effort only) > classifier >
  frontmatter defaults. An unresolvable chain (typo'd `@alias`) suppresses the
  tier question — the dispatch fails loud on the typo instead of a tier
  verdict silently swapping in the role pools: the shared `routedChain()`
  returns an error listing the unresolved roles when the chain resolves to
  NOTHING, and BOTH runners surface it (an empty candidate list would otherwise
  read as "use the parent model" in `resolveModel`). A resolvable chain plus an
  unknown extra role still dispatches — that is a diagnostic, not a failure.
  Fail-open: classifier off/error/below-threshold →
  static role chain. Both runners share ONE `routedChain()` (index.ts): the
  herdr path (`prepareHerdrOne`) used to resolve the chain straight from
  frontmatter, so routing only ever applied to in-process/SDK dispatches —
  don't reintroduce a second resolution path. Completed runs record the
  resolved `model` + `thinking` in `.pi/subagent-history.json` and
  `/subagent history`. The same round-trip can answer a third question:
  `subagent.routing.dispatch` (default `classify`) lets it pick pane vs
  detached background for a single dispatch inside herdr whose caller named
  neither `runner` nor `background` — explicit params always win, the verdict
  is reused for tier/effort (one Jev call per dispatch), and a background
  verdict prepends a note to the receipt.
- **Advisor-aware collection** (herdr panes only): a child pane runs full pi,
  so its OWN advisor reviews each settled turn and can steer corrections
  *after* the parent would otherwise collect (observed live: report collected
  at the draft, advisor note 16s later, child revised — the parent never saw
  it). The child's advisor publishes a review-cycle marker (`phase`
  `reviewing`/`done` + `steered`, shared contract in
  `extensions/lib/advisor-marker.ts`, path handed to the pane via
  `herdr --env CEULEN_ADVISOR_MARKER`); `executeHerdrTask` waits for `done`
  before collecting — a grace poll when no review starts (skip paths publish
  nothing), the steered revision's settle when one does, ≤2 rounds, all
  bounded by `subagent.advisorWaitSecs` (default 120, 0 = off). Write-capable
  children are told by the delivery contract to update the report file when
  follow-up feedback arrives. `SubAgentResult.advisorRounds` + history + the
  usage line (`advisor:N revision(s)`) record folded revisions; the widget
  shows `herdr: advisor-review` / `advisor-revise` while waiting. SDK children
  get no advisor at all (the watch is TUI-gated), so there is nothing to wait
  for there.
- **Liveness timeouts** (upstream's always-on 20-min hard cap is GONE):
  `subagent.hardTimeoutMins` defaults 0 = OFF — a child producing events is
  never hard-killed; the idle window (`subagent.idleTimeoutMins`, default 3,
  every SDK event resets it) is the hang detector. The setting reaches the
  resolver as `resolveChildTimeouts({ idleTimeoutMins })` — >0 replaces the
  env-derived default (`PI_SUBAGENT_INACTIVITY_TIMEOUT_MINS`); 0/undefined keeps
  it, and an explicit per-call `timeout` / frontmatter `timeout:` still wins.
  `operation:"wait"` blocks
  up to 600s on a background task and reports liveness age (STALLED flag)
  from the thread store.
- **`/diff` + `/review`** (2026-12) — ONE shared Git scope, two consumers, in
  `lib/review-scope.ts` (`parseReviewScope` / `collectReviewScope`) and
  `lib/review-commands.ts` (payload, report validation, views). `lib/diff-view.ts`
  holds the pure TUI frame/key renderers. Both register in THIS module because
  the reviewer contract, model pool and fallback chain are its — and the kill
  switch must gate both halves. Scope = `HEAD → index` + `index → working tree`
  + non-ignored untracked; `--base <ref>` swaps the first comparison to that
  ref's merge base. `-- <path>` takes ONE literal path (spaced paths survive;
  the marker is located as a standalone `--` TOKEN, never `indexOf("--")`,
  which matches inside `--base`). Invariants: argv-only git with
  `--literal-pathspecs`, `--no-ext-diff`, `--no-textconv`, `GIT_OPTIONAL_LOCKS=0`,
  and NO `--binary` (it makes git emit a full base85 copy of both sides of every
  changed binary into memory before any cap applies; without it a binary change
  is one `Binary files … differ` marker line, which is what the omission ledger
  needs); no index/ref/worktree mutation; symlinks never followed; binaries/symlinks/
  oversized/credential-like paths named with a reason; 64 KiB per file, 256 KiB
  total, `partial` flagged; staleness fingerprint is `rev-parse HEAD` +
  `sha1(git status --porcelain -z)` (NOT `write-tree` — that writes tree objects
  into the ODB, which a read command must never do). `/diff` = scrollable overlay
  (esc/q close, ↑↓/PgUp/PgDn/g/G) or host-visible text off TUI; `/review` = the
  bundled `reviewer` as a LEAN SDK child with a HARDCODED `read,grep,find,ls`
  tool list (a local reviewer override cannot smuggle bash in),
  `loadExtensions:false`, `runWithModelFallback` over the reviewer's role chain,
  `reviewer.md` frontmatter timeout + `REVIEW_WALL_MS` (10 min) as the hard cap.
  Failure is always worded "Review failed" — never "No findings"; a fingerprint
  that changed during the run labels the report stale. `/diff` needs no entry;
  `/review` persists a `ceulen-review` custom ENTRY (registerEntryRenderer —
  plural `registerEntryRenderer`, so it takes ONE customType per call), not a
  message, so the verdict never enters model context. In the TUI that entry is
  the ONLY rendering: the text channel is gated on `needsTextOutput(ctx)` or
  the whole report renders twice (once as the entry, once as a notify).
- **Non-TUI output must not use `process.stdout.write`** (`extensions/lib/host-output.ts`):
  pi calls `takeOverStdout()` for EVERY non-interactive mode and the takeover
  REPLACES `process.stdout.write` with a stderr forwarder — so `pi -p '/diff' >
  out.txt` produced an EMPTY file. `emitToHost` therefore writes fd 1 directly
  in print mode (an injectable `writeFd` seam; `fs.writeSync` cannot be faked
  in-process), goes through `ctx.ui.notify` for RPC, and emits nothing in json
  mode. Used by `/diff`, `/review` and `/btw` — and it REFUSES child sessions
  outright (`isChildSession`): an a2a inbound dispatch / subagent SDK child
  shares this process at mode `"print"`, and pi's `prompt()` expands extension
  commands from task text by default, so a peer message of `/diff` would
  otherwise dump the HOST repository's diff into the host's stdout (corrupting
  an RPC/json stream, or painting the TUI). The handlers ALSO gate on
  `isChildSession` — the emit guard protects the fd, the handler guard stops a
  child from spending the host's reviewer/answer model at all. Because `/diff`
  persists no entry, json mode would have been silent for it; that branch now
  appends a `ceulen-diff` entry (an `entry_appended` event) instead.
- **Path containment must canonicalize BOTH sides** (`extensions/lib/real-path.ts`):
  `git rev-parse --show-toplevel` prints the RESOLVED root while `ctx.cwd` can
  sit behind a symlinked ancestor (macOS `/var` → `/private/var`), which made
  every path look "outside the worktree" and silently disabled the feature.
  `canonicalPathLoose` resolves the deepest existing ancestor (a create has no
  leaf yet); `canonicalPathKeepLeaf` resolves the DIRECTORY only so a symlinked
  LEAF stays visible to the refusal check instead of being followed.
- herdr delegation (visible panes when pi runs inside herdr; `runner:"sdk"`
  forces in-process) and the git-worktree sandbox + `merge:"3way"` are
  vendored unchanged. Auto-review is NOT ported (advisor covers turn-end
  review; the task-end whole-diff pass is the `review` skill the module
  contributes via resources_discover).

**herdr-app backend (`lib/herdr-app.ts`, 2026-11)** — the desktop app
(`herdr-app` for layout + herdr-core `hc` for terminals) is a SECOND
visible-pane backend next to the herdr TUI. Detection is `HC_TERMINAL_ID`
(app-created terminals have `name: null`, so the hc ADDRESS `t7` is the
identity); `subagent.herdr:"off"` and the `PI_SUBAGENT_HERDR=off` child guard
disable both backends. `resolveRunner` (index.ts) keeps the TUI path exactly
as-is and falls back to the app ONLY in auto mode — an explicit
`runner:"herdr"` outside the TUI keeps its "not inside herdr" error. Topology
mirrors the TUI (`herdr-app do tab.new`/`pane.split`, one tab per agent type,
one pane per instance, adopted label-matched tabs never close-eligible);
prompting is `hc send --wait` (real OSC 7501 turns, so the TUI's
stalled-turn evidence machinery is unnecessary), collection reuses the same
report-file → pane-tail contract, cancel is `hc interrupt` (+`hc kill` while
still working). TWO app-only guards, each from a live incident: a
**readiness gate** (`hc get` until a live idle/done pi — `hc send` pastes
into whatever is on screen, so sending to a booting child left the task
unsubmitted and `--wait` still reported a settled turn) plus a
**turn-advance proof**, and a **reply filter** that cuts the pane capture to
the text after the delivery contract so an echo-only pane is never collected
as a success. Pane-capture provenance travels as the `SubAgentResult.bestEffort`
DATA flag — never a text prefix, which travelled into `{previous}` chain
substitution and derailed the next child (live 2026-11-17).
`formatChainReport` (lib/render.ts) now surfaces EVERY chain step after the
final output. The `herdr` control tool routes per backend (list/status/read/
prompt/cancel/focus/close-tab/forget). Deliberate ceiling: app children get no
`ADVISOR_MARKER_ENV` (herdr-core takes env only through its JSON API), so
collection happens at first settle.

**rex backend (`lib/rex.ts`, 2026-11)** — Rex (the `rex` CLI + server) is a
THIRD visible-pane backend. Detection is `REX_SESSION` plus a `rex` binary that
answers (`rex version` — Rex has no `--version`). Auto-resolution order is
herdr TUI → rex → herdr-app → sdk; an explicit `runner:"herdr"` still never
re-routes. Topology mirrors the others: one WINDOW per agent type (label =
agent name, adopted when present), one PANE per instance (`rex split` beside
the window's last tiled block), child = full `pi` with the `buildPiArgs`
contract. Divergences, all live-probed against rex 0.1.0-preview.20 / API
revision 16:

- `rex block call` takes SHORT method names (`format`, `program_status`,
  `process`, `blob_read`) — the fully-qualified name is rejected.
- No primitive follows a program's TURN (`rex wait` waits for a block to
  EXIT), so `promptRexAndWait` is built from `program_status` (OSC 7501, which
  pi publishes): readiness gate → `block send` + `block send-key enter` → poll.
  No turn counter exists, so the turn proof is a FRESH root-record
  `updated_at`: a paste that never submitted leaves state AND timestamp
  untouched (live-probed) and is reported "pasted but never submitted"
  (`rexTiming.unsentGraceMs`) instead of collected as success.
- `format` returns a HEAD slice (plus `id`/`total`) — a tail is fetched with
  `blob_read` at `total - N`; asking for the whole scrollback would park
  megabytes in the parent's context (`readRexBlock`).
- Env vars ARE reachable by wrapping the child in `/usr/bin/env VAR=…`, so rex
  children get BOTH the advisor marker (`ADVISOR_MARKER_ENV`, so
  `awaitAdvisorCycle` works — unlike herdr-app) and the `PI_SUBAGENT_HERDR=off`
  recursion guard.

The `herdr` control tool gained a `runRexControl` branch (same 8 actions;
`close-tab` closes the rex WINDOW and refuses while a sibling is busy or
unverifiable). `RunnerKind`/`SubagentDetails.runner` carry `"rex"`;
`herdrProgress(…, "rex")` labels the widget, whose pane-label gate accepts
`rex:` alongside `herdr:`. Tests: `extensions/modules/subagent/test/rex.test.ts`.

**Multi-session hardening (2026-10, OMP/Claude-Code port at ponytail scale)**
— `lib/runner.ts` gained a worktree-lifecycle layer (`withRepoLock`,
`sweepStaleWorktrees`, owner markers, baseline carry, CoW backend):

- **Per-repo lock** (`withRepoLock`, keyed by resolved repo root): serializes
  the parent-mutating git calls — `worktree add`, `worktree remove`, and the
  `git apply --3way` merge — because git's own `index.lock` is O_EXCL with no
  waiter (racing siblings fail instantly instead of queuing). In-process only;
  cross-process still relies on git failing loudly.
- **Owner marker + GC**: each sandbox records a SIBLING marker file
  `<base>/<id>.owner.json` (`{pid, id, createdAt}`, 0600) — deliberately
  OUTSIDE the sandbox dir so it can never leak into `captureWorktreeDiff`
  (`add -A` + diff) and add/add-conflict parallel merges (found by the
  concurrent-merge race test); `sweepStaleWorktrees` runs fire-and-forget on
  `session_start` and removes sandboxes whose owner pid is dead (no marker =
  legacy stale; live pid = kept — pid recycling can only false-KEEP, the
  safe direction; `/subagent worktrees [clean]` lists/forces). Removal is
  registration-aware: `worktree remove` for registered entries, plain
  `rm -rf` for unregistered (CoW) copies.
- **`<repoRoot>/.pi-worktrees/.gitignore`** (content `*`) is auto-created
  (base dir is mkdir'd first — the wx write fails silently on a missing
  parent otherwise) so sandboxes never pollute the parent's `git status` or
  the untracked baseline capture — no user-file edits.
- **CoW backend (darwin)**: `createWorktree` prefers a `cp -cR` clone of the
  working tree — clonefile(2) means near-zero time and marginal disk, and the
  copy IS the working tree (uncommitted state, node_modules, .env come for
  free; the copied `.git` is a fully independent repo, no shared ref
  namespace). Construction is self-copy-safe: per top-level entry into a
  STAGING DIR OUTSIDE the copied tree (sibling of repoRoot, same FS),
  skipping `.pi-worktrees` (no recursion, no compounding), then atomic
  rename. Any failure/EXDEV → falls back to a detached `git worktree add`.
  Linux is deliberately worktree-only (`--reflink=auto` would silently do a
  FULL copy of a big tree).
- **Baseline carry** (git-worktree fallback only — the CoW copy doesn't need
  it): `captureParentBaseline` composes the parent's WIP as PURE READS —
  `git diff --cached --binary` + `git diff --binary` + per-untracked-file
  `git diff --no-index --binary /dev/null <f>` — never `git add`/`stash` on
  the parent (both mutate it). `applyBaselineToWorktree` applies it inside
  the sandbox; failure → child runs on clean HEAD with a stderr note. The
  child's captured delta (diff vs HEAD) then carries baseline + edits, which
  3-way-merges cleanly onto a parent holding the same baseline; genuine
  mid-run parent changes surface as conflicts. Cap: 256 MiB (`BASELINE_MAX_BYTES`,
  constant — patches buffer as JS strings; OMP #8939 lesson).
- **`.worktreeinclude`**: repo-root file, gitignore-style lines; matching
  gitignored files (`ls-files --others --ignored --exclude-standard`, zero-dep
  glob matcher, 500-file cap) are copied into git-worktree sandboxes. CoW
  copies don't need it. Fail-open per file.

### Repair module (repair)

Ported from the tool-hardening half of `@bacnh85/pi-model-tools` 0.9.5 (see
`extensions/modules/repair/`). Wraps the 7 built-in tools (read, write, edit,
grep, find, ls, bash) EXACTLY ONCE each (pi lets an extension tool override a
built-in by name) and adds `apply_patch` (Codex-style V4D diff tool) and
`str_replace_editor` (byte-faithful DSH-pair editor — the schema text is
load-bearing for models that call the tool).

DELIBERATE DEVIATION from upstream: the deterministic half is MODEL-AGNOSTIC
here — schema argument repair, read-notice decontamination, and the tool_call
guards (destructive bash + read-on-guessed-path) run for ALL models (upstream
gated them on a detected deepseek/glm family; the family-gated steering half
lives in the steering module, a different file set). Edit mismatch repair
(strip read-notice contamination, trim-tolerant retry, nearest-region error,
apply_patch escalation) is gated on `repair.editRetry`.

Settings: the `repair` section (`arguments`, `editRetry`, `guards`,
`autoGenGuard` — read PER TOOL CALL; `autoBg`, `autoBgSecs`, `persistentBash` —
bind at module LOAD because the wrapped bash description sits in the cache-safe
request head, so those rows take effect next session; `/repair` status discloses
the load-bound values). Layering: defaults → global settings.json → trusted
project file. Per-command deadline: an explicit `timeout` argument wins,
otherwise `DEFAULT_COMMAND_TIMEOUT_SECS` (300 s, source constant — not a
settings row) bounds every command so a hung shell always recovers.

**`repair.persistentBash`** (default false) wraps the bash tool's
`BashOperations` seam with ONE long-lived `bash --noprofile --norc` per
`PI_SESSION_ID`, so cwd, exported variables, functions, and background jobs
survive across calls — the DeepSeek Harness `tool-bash-persistent` composition
(`lib/persistent-bash.ts`; DSH's 2026-09-03 minimal profile is persistent shell
+ read_image only). Framing is DSH's single physical line
`command builtin eval $'<ANSI-C-escaped>'; command builtin printf
'<marker>%s\n' "$?"`, so a syntactically incomplete command is a syntax error
rather than a swallowed marker. **`command builtin` on every framing step is
load-bearing**: the shell is persistent by design, so a function the model
defined in an earlier call is still live when the framing runs. Probed
shadowings, escalating: `printf() { :; }` suppressed the marker bare (a
SUCCESSFUL command then hung to the timeout — live-reproduced, the defining call
itself timed out at 5 s); `eval() { :; }` captured body dispatch; `builtin() {
:; }` ALSO broke it because `builtin` is resolved by NAME — `command` is what
rescues that one (with only `builtin` shadowed, the marker prints).
**REMAINING CEILING — `command() { :; }` ALONE**: `command` is resolved FIRST and
is itself shadowable, so no `builtin` shadowing is needed to skip the body and
suppress the marker. Escaping it needs a non-portable absolute path
(`/usr/bin/printf`). The ceiling is self-healing rather than silent: that call
times out, the timeout RESETS the shell (reset-never-repair), and the next call
runs on a fresh shell with the shadow gone (`type command` reports the builtin
again).

**`DEFAULT_COMMAND_TIMEOUT_SECS` = 300 is what makes that recovery BOUNDED** —
it is NOT optional. pi's bash `timeout` is optional and undefined means the
one-shot path runs with no timer at all; on a persistent shell that would let a
single never-settling command (a shadowed `command`, a foreground child reading
stdin, a runaway job) wedge the shell AND every queued call behind it FOREVER,
with no reset to recover by. The wrapper therefore applies the 300 s floor when
the caller supplies no timeout (DSH's `tool-bash-persistent` defaults
`timeoutMs: 300_000` for the same reason). An explicit `timeout` always wins.
The serialization queue is keyed by SESSION, not by the shell object, so a call
queued behind a reset re-resolves the shell and respawns instead of failing
against the dead child — that wedging bug was found by the queue test. Evidence
matters here: an injected low floor proves the MECHANISM, and a fake-clock test
pins the SHIPPED constant (at 299 s still pending, at 300 s `timeout:300`), so
neither claim rests on a probe that waits five minutes or on the outer harness
limit. Seven regression tests pin the framing + deadline contract
(`test/persistent-bash.test.ts` § framing): retained `printf`/`eval`/`builtin`,
all shadowed + non-zero exit, `command`-alone timeout-then-reset, the default
floor with no caller timeout, an explicit timeout overriding the floor, a
queued call surviving a hung head, and the shipped-constant fake-clock case.
ONE
permanent stdout/stderr listener pair per shell (per-command attach/detach
races a chunk landing mid-attach); line-holdback keeps the trailing partial
line so a marker split across chunks is never read as output, and bytes after
the marker go to a `pending` buffer that prepends the next call's stream
(background-job output is never dropped). Marker matched by `lastIndexOf`
within a complete-lines chunk — a cross-chunk echo is an accepted ceiling
(needs a settle timer; DSH's scrollback poll buys that) and unreachable in
practice since the nonce is generated AFTER the command text exists. Reset
never repair: exit/timeout/abort/spawn-failure/EOF kills the process GROUP and
forgets the shell; timeout rejects `timeout:<secs>`, abort rejects `aborted`
(both parsed by pi's bash tool). A per-shell promise queue serializes
concurrent execs without the tool's `executionMode:"sequential"`.
`session_shutdown` kills by session id (child sessions get their own, so no
`isChildSession` gate). **PLAN MODE always runs one-shot** (`isPlanActive()` →
`local.exec`): the plan gate auto-allows reads by COMMAND TEXT, and a retained
cwd/function/alias from before plan mode could change what that text does; the
shell keeps its pre-plan state and resumes on exit, plan-mode mutations are
discarded. While on, `autoBg` is SUSPENDED (a backgrounded queued exec would
park later foreground calls behind the job — the shell's own `&` backgrounding
is the taught model); `/repair` discloses both.

**`/rewind`** (2026-12, opt-in via `repair.rewind`, default false, NO capture
while off — `lib/rewind.ts` `RewindJournal` + `lib/rewind-view.ts` pure
renderers). File-only undo for THIS session's wrapped `write` / `edit`
(including the trim-retry path) / single-file non-rename `apply_patch` — NOT a
port of the Git-wide rewind the plan module deliberately dropped, and not a
replacement for `/tree` (conversations) or `git diff`/`git checkout` (everything
else). Contract, each item load-bearing:

- **In memory only**, newest `MAX_RECORDS` (20) records, `MAX_IMAGE_BYTES`
  (256 KiB) per before/after image. Cleared on session_start, session_shutdown,
  and any bound-key change; a RESUMED session has no restore history (said out
  loud in the empty state). Never persisted — a user's file bytes are not
  written anywhere behind their back.
- **Bound key = `<sessionId>|<repoRoot>`** (both canonical). A record from
  another session/worktree is refused, never restored cross-session.
- **Capture at the mutation boundary** via one seam
  `rewind?: (ctx, toolPath, tool) => ((execute) => Promise) | undefined` added
  to `wrapToolDefinition` (optional → every existing caller keeps working) and
  used directly by `apply_patch`. `RewindJournal.capture` wraps the FINAL
  operation (a failed first edit attempt wrote nothing, so the retry is the
  mutation that lands — `test/wrapper.test.ts` pins exactly one record).
  Capture is an OBSERVER: any capture-side failure re-runs/returns the plain
  result, so ordinary edits never suffer.
- **Refusals are silent skips**: non-worktree, outside the worktree, `.git`
  metadata, credential-like, gitignored, symlinked component or leaf,
  hard-linked, binary (NUL in the first 8 KiB), over the image cap,
  non-regular, missing parent directory, unresolved merge conflict (a path
  with >1 index stage), or unchanged bytes.
- **Restore re-validates from scratch** (same session+worktree, unchanged
  `HEAD`, unchanged index entry, contained, regular file, unchanged MODE and
  current bytes still equal the recorded post-edit image) and refuses with
  ZERO changes on any drift, pointing at `/diff`. The check runs twice (once
  before the mutation, once immediately before the write/unlink) — documented
  ceiling: this is not an OS compare-and-swap, so a process racing the final
  rename itself is undetectable.
- **Writes**: same-directory temp (`O_EXCL`, same mode) + `rename`, mode
  preserved; a created file is unlinked only after every check passes. Never
  stages, resets, deletes a parent directory, or recreates a directory tree.
  The record is consumed ONLY after a successful restore, and
  `refreshMtime` updates repair's freshness baseline so the next write compares
  against the restored bytes.
- `/rewind` refuses while plan mode is active, while the session is not idle,
  or with `repair.rewind` off; child sessions are excluded (they share this
  module scope). Lists the newest eligible record PER PATH (re-mutating one
  file five times shows five FILES, not five rows of one), then a bounded
  before/after preview and an explicit confirm.

**Three DeepSeek Harness enrichments (2026-11, all-model, all opt-in except
repeat-reminder)** — each a DIRECT port of a DSH package, each a `tool_result`
or `before_agent_start` handler, none of them a new tool:

- **`repair.spillMaxTokens`** (default 12500 = DSH's base-preset
  `maxInlineTokens`, 0 = off) — `lib/spill.ts` + `lib/spill-store.ts`, ported
  from DSH `packages/spill/{spill-policy,spill-local}`. A tool result over the
  budget keeps head+tail **within** budget (DSH `retainContent`: half budget per
  end, binary-searched text fit, surrogate-pair-safe) and the full text is
  written to a private per-process temp root; the notice names the path so the
  model can `read` it back. Estimation is DSH's fixed density
  (`ceil(chars/4) + 4` per text block) — no tokenizer dependency.
  **SCOPE IS RETURNED CONTENT**: pi's `read`/`bash` truncate INSIDE the tool
  before `tool_result` fires (`read.js:117` at 2000 lines/50 KB; `bash.js:261`
  sets `fullOutputPath`), so their dropped bytes are unrecoverable at this seam
  and those results are EXCLUDED. The beneficiaries are the tools with no
  self-truncation — subagent reports, `github pr_diff`, `web_extract`,
  `munin_*`. **EXCLUSION IS `details.fullOutputPath`, not a tool list**: any
  tool that spills itself reports it, and that is how `codemode` is covered —
  it truncates at 10,000 tokens (`execute.js:248 DEFAULT_MAX_OUTPUT_TOKENS`)
  and sets `fullOutputPath`, so at its default budget it lands at ~10,061
  estimated tokens, UNDER the 12,500 spill budget, and can never reach this
  seam (live herdr finding: a codemode probe "passing" the spill check was
  really measuring the density boundary; raise `// @options
  max_output_tokens` to exercise spill through codemode). **The read exclusion
  is METADATA-based, never
  text-based**: it keys on `details.truncation.truncated`, the typed field pi
  sets only on its truncation paths. A phrase match on `Use offset=` would
  wrongly suppress spilling a WRAPPED read of a file that merely CONTAINS the
  phrase (pi's own `read.js`, this repo's AGENTS.md), and the user-limit path
  prints the same phrase without truncation. The wrapped read views ceulen's
  own repair module builds — archive members ≤1 MiB and multi-range/`:raw`/
  `:conflicts` slices (`readWithSelector`) — are UNBOUNDED and already strip
  `details` (`index.ts:509,535`), so they spill. Image-bearing results are
  skipped (no image token calculator at this seam → fail-open). Any fs error is
  fail-open too: the model never loses its result to a spill problem.
  **The recovery hint ALWAYS pages by bytes — `read` is never recommended**,
  because the spill file exceeds the budget BY DEFINITION, so any read that
  returns enough of it re-spills and loops the model. Two independent proofs:
  pi's `read` REFUSES a single line over 50 KB (`read.js:250-255`, "Line 1 is
  146.5KB, exceeds 50.0KB limit") — a dead end measured against ceulen's own
  spill file; and for SHORT-line payloads `read` succeeds but has no
  byte-budget parameter, so at a lowered budget even a tiny page overflows
  (live: a 100-line read at budget 2000 cost 2,254 tokens and respilled,
  `RESPILLED_ON_READ = YES`). The notice therefore emits a **UTF-8-safe page
  command**: `iconv -c` drops the incomplete trailing sequence and the page
  PRINTS ITS OWN next offset (offset + bytes printed), which the caller feeds
  back in — a raw `head -c` would split a multibyte character at the boundary,
  and bash decodes each page independently, so that character is lost in BOTH
  pages (measured: a 3-byte `日` straddling byte 996 decoded to U+FFFD at page
  1's end AND page 2's start). OFFSET is a shell VARIABLE inside the emitted
  `bash -c` body, never a pasted literal — it appears twice (the `tail -c`
  argument and the next-offset arithmetic) and a naive substitution breaks on
   page 2. **Pages are capped on THREE axes** — token budget, bytes, lines. The byte window
  alone is not enough: pi's bash truncates with `truncateTail`, keeping the
  LAST 2000 lines and DROPPING THE HEAD (`bash.js:270`), so a 6,246-byte page
  of 3-byte lines is 2,083 lines and silently loses its first 83 lines (~247
  bytes) while our offset has already advanced past them. `maxRecoveryPageBytes`
   therefore takes the minimum of the token window, `minLine * PAGE_LINE_LIMIT`
   (1,900) and `PAGE_BYTE_LIMIT` (45,000). **The byte clamp is not implied by the
   budget**: pi's bash ALSO caps at 50 KiB with the same head loss
   (`truncate.js` DEFAULT_MAX_BYTES). A raised `repair.spillMaxTokens` of
   200,000 asks for up to a 99,996-byte page — nearly twice the cap (measured) —
   but the LINE window binds first for short lines: `byLines = minLine * 1900`,
   so the exact 99,996 figure requires **minLine ≥ 53** (52.629 rounded up) and
   the over-cap region starts at **minLine ≥ 27** (51,200/1,900 = 26.95). Below
   that the old window was already safe (minLine=1 → 1,900 bytes; minLine=26 →
   49,400), which is why the hole stayed invisible until a long-line,
   high-budget case was measured. The
   emitted command pipes through `head -n PAGE_LINE_LIMIT`, so a page can never
   overflow the line cap either. Verified by running every emitted page's RAW
   OUTPUT, offset marker included (the marker is part of what bash cap-checks),
   through pi's OWN `truncateTail`: zero pages truncated, byte-exact reassembly
   on 3-byte / 1-byte / bare-newline / multibyte / 400-char-line fixtures at
   budgets 12,500 / 50,000 / 200,000, with the old byte-only shape as the
   control (2,083 lines → 83 dropped, head confirmed) and an unclamped-formula
   control that fails both the arithmetic test and the end-to-end one.
  N = `maxRecoveryPageBytes(activeBudget, shortestLine)` ≤ budget/2 chars. **N must derive from the
  ACTIVE budget, never a constant**: a hardcoded `head -c 50000` costs 12,504
  estimated tokens with block overhead, i.e. OVER the 12,500 default, so the
  recovery would itself spill (advisor finding; measured). Executing the
  emitted command verbatim was verified live in herdr panes at both budgets:
  6,246 bytes → 1,566 tokens → no re-spill, and advancing by the
  named chunk size returns new content.
- **`repair.repeatReminder`** (default true) — `lib/repeat-reminder.ts`,
  ported from DSH `packages/guard/repeat-tool-reminder`. Consecutive EXACT
  repeats (tool name + deep-key-sorted canonical args, so property order is
  irrelevant) get an ADVISORY footer at the 3rd/5th/8th call — gentle first,
  then detailed with a 500-char args preview. It never blocks: the call runs
  and its real output survives, which is what distinguishes it from the two
  guards that REFUSE (permission's doom-loop on denied calls, munin's dampener,
  whose `munin_*` tools are excluded here). Chain state is per session id
  (persistent-bash pattern); a new user message (`before_agent_start`
  `messageType === "user"`) resets it — cron fires and follow-ups are not
  interjections; nested calls (`parentToolCallId`) are skipped.
- **`repair.clock`** (default false) + **`repair.clockRefreshMs`** (default
  600000) — `lib/clock.ts`, ported from DSH `packages/context/time-context`.
  pi injects NO model-visible date/time anywhere (`dist/core/system-prompt.js`
  renders with `timestamp: 0`), so a long goal/cron session has no idea when
  "today" is. `before_agent_start` returns a `ceulen-clock` custom message
  (`display:false`) carrying an ISO stamp with numeric offset + IANA zone and
  the elapsed span since the last activity. One injection per refresh window
  keeps the appended message out of the cache-churn path. DSH itself ships this
  only in its `sdk-app` bundle, not base/minimal — hence opt-in here.

### Plan module (plan)

Ported from `@bacnh85/pi-plan` 0.16.6 (see `extensions/modules/plan/`), reduced
to the **permission + review gate**: `/plan` toggle (+ `--plan` flag,
ctrl+alt+p), tool gating, `write_plan`, `ask_user_question`, plan
model/thinking, approval handoff, and the save-plans policy. Registration
surface: `/plan`, `/plan-approve current|new`, `/plan-model`, `/plan-thinking`,
`/plan-auto`, the two tools, the `ceulen-plan` state entry + status key.

DELIBERATE DROPS from upstream (enumerated, not accidental): the
implement→verify→review flow (`/flow`, [verification: pass] loop, workspace
leases, worktree `flowIsolation` — ceulen's subagent `sandbox:"worktree"` +
`merge:"3way"` and the advisor reviewer already cover it), `/rewind` +
checkpoints, `/goal`, `/specs`, `/handoff`, `/btw`, `/doctor`,
`/plan-fallback` (the advisor module's fallback chain covers overloads).

**planGate** (2026-10-08, the one upstream gate that DID port): in the
`tool_call` bash branch, AFTER `classifyCommand` returns `confirm` and before
the approval prompt, `planGateAutoRun` may auto-run the command when Jev says
`p(mutates_filesystem) < 0.2 && p(reversible) >= classifier.planGate.threshold`
(serves_task only when the classifier module has a current user task;
2.5s budget, any failure/low-verdict → the confirm tier unchanged). It can
never do the reverse: `write` stays a hard block, `read` stays auto, the
static RISKY list (whole command AND segments) skips the gate entirely, and
every verdict audits to classifier.log under the `ceulen-plan-gate` tag.
Settings: `classifier.planGate.{enabled,observe,threshold}` — default OFF;
run `observe: true` first and read the measured false-auto rate before
flipping `enabled`. No /config rows (nested key, settings.json only).

Originally dropped at port time (pi 1.0.0's `tool_call` can only block, never
approve, so the gate could only trim confirm prompts) — the trim IS the
feature and prompt fatigue justified it.

**Plan files**: `<repo>/.pi/plans/<timestamp>-<slug>.md` by default
(`plan.plansDir`, `{yyyymm}` expands to the UTC month). `plan.savePlans`
decides WHICH plans hit disk: `all` (every `write_plan`, default), `approved`
(drafts stay in the module's state, the file is written at approval), `none`
(never — the conversation is the only copy, and fresh-session execution is
refused because it needs a plan file). Refinements of the same draft reuse its
file, containment-checked against the resolved plans dir; an approved plan is
cleared on the next plan-mode entry.

**Tool gating** (`tool_call`): `BLOCKED_TOOLS` hard-error, bash writers
hard-block, bash reads + `READ_ONLY_TOOLS` auto-allow, everything else takes a
confirm tier (`Allow once` / `Allow for this session` / `Deny`, keyed by tool
name or `bash:<first token>`, full command for interpreter first tokens —
cleared on every mode toggle). Headless confirm-tier calls block. A `subagent`
call auto-allows only when EVERY named agent resolves `sandbox: read-only`
(via `discoverAgents`, the subagent module's loader). The bash classifier is
vendored from upstream (`lib/shell-gate.ts`) with ONE deviation: a valueless
xargs long option (`xargs --null rm`) no longer eats the payload — upstream
read it as "read" and auto-allowed a writer.

**Settings** (`plan` section, GLOBAL agent-dir settings.json, trusted project
overlay; read per event so /config saves are live): `/config` → Tasks → Plan
mode rows `plan.savePlans` (closed set), `plan.plansDir`, `plan.planModel`
(catalogue menu), `plan.planThinking` (closed set), `plan.autoApprove`. The
plan model/thinking apply only while planning and the pre-plan values are
restored on exit; `/plan-model` and `/plan-thinking` remain as command
surfaces. `plan.autoApprove` (or bare `/plan-auto`) approves a written plan
and executes it in the current session on settle, no keypress.

LOAD ORDER: the registry places plan AFTER subagent (its gating reads subagent
agent frontmatter) and BEFORE steering (so steering sees the plan loadout). Standalone
`@bacnh85/pi-plan` must be removed
when ceulen's plan module is enabled — the conflict guard refuses the
duplicate commands/tools.

### Steering module (steering)

Ported from the model-family half of `@bacnh85/pi-model-tools` 0.9.5 (see
`extensions/modules/steering/`): provider-agnostic family detection
(deepseek-v4 | glm — substring matching, works through the router proxy:
`combo/deepseek-v4.1-flash` matches), first-tool hints (bash-first / clone-
first / find-first — user-message tail ONLY, first provider round of the
turn), reasoning strip + leaked-content cleaning (the biggest prefix-cache-
stability factor), error categorization + recovery hints, and DeepSeek selection
guidance (exact paths, available search tools, codemode batching, deferred tool
discovery), superpower (off by default), and strict-Serena steering.

The **ds-anchor** (DSH minimal-mode bootstrap) was DELETED 2026-11. The A/B
evidence (48 isolated fixture sessions + herdr probes over
`router/combo/deepseek-v4.1-flash` and V4 Pro) showed it HURT Flash cold tool
use — 3/5 with the anchor, 5/5 with it off: the pair-only request #1 hid
codemode/tool_search, and explicit requests for them ended without a tool call
before promotion. DeepSeek Harness itself dropped that composition
(`str_replace_editor` removed from minimal on 2026-09-03: one file-mutation
interface = the shell); its benchmark score belongs to the persistent-shell
composition, not a first-round bootstrap. Do not reintroduce one. The useful
DSH work now lives in the repair module's `repair.persistentBash`.

Steering runs after the other `before_agent_start` composers (including
RTK) so it sees their prompt and tool selections. It always composes onto the
incoming prompt and never replaces it.

Settings: the `steering` section (`firstToolHints`, `selectionGuidance`,
`superpower`, `superpowerPrompt`, `strictSerena`, `stripReasoning`,
`thinkTool`), read per turn. The deleted `dsAnchor`/`weNeed` keys are ignored
by the reader if still present. `steering.thinkTool`
(default false) registers the OMP-parity `think` scratchpad tool at load
(repair autoBg precedent: the /config row warns it takes effect after
/reload); the tool's call renders as one dim marker so planning notes stay
out of the visible transcript. OMP's externalThinking reasoning-suppression
is deliberately NOT ported (providers flag the request shape as abuse; pi's
thinking levels are the honest off-switch). The steering reminder customType
is `ceulen-steering`. `/steering` = status (family, flags, cache stats,
errors). The zai-provider payload hooks (fast-mode body,
throttle, signing) are NOT here — the zai module owns them, gated on provider
id, not model family.

### Z.AI provider module (zai)

Ported from `@bacnh85/pi-model-tools` 0.9.5's provider plumbing (see
`extensions/modules/zai/`): the `zai-anthropic` provider — GLM-5.x through
Z.ai's Anthropic Messages endpoint (`https://api.z.ai/api/anthropic`),
giving explicit `cache_control` prompt caching, the `speed:"fast"` serving
tier, and effort-based reasoning that the OpenAI-compatible endpoint lacks.
Registered UNCONDITIONALLY (`apiKey: "$ZAI_ANTHROPIC_API_KEY"` keeps `/login
zai-anthropic` reachable). Includes the cross-process dispatch throttle
(file lock, default 1000 ms, Z.ai 429/1302 rate-limit guard, fail-open) and
**ZCode Client-Signing V4** (identity headers + X-Session-Id + per-request
Ed25519 signatures + PoW, ported from TriDefender/zcode-api, fail-open
everywhere: gate unreachable / handshake failure / legacy single-part key /
two consecutive 401s → unsigned bypass).

Settings: the `zai` section (`baseUrl` — menu over the 4 known endpoints;
`speed` fast|standard; `signing` on by default; `minIntervalMs`), layered
env `ZAI_ANTHROPIC_*` > trusted project > global. All values are read PER
REQUEST except the provider registration itself (a `baseUrl` save live-
re-registers the provider, router precedent). `/zai` = status, never prints
the key. ZCode signing only matters on the `zcode.z.ai/api/v1/ultra-zai`
route — `api.z.ai` ignores the `X-Client-*` headers.

### Web module (web)

Ported from `@bacnh85/pi-web` 0.17.8 (see `extensions/modules/web/`): the 11
unified web tools — `web_search` (SearXNG → Brave → Firecrawl adaptive),
`web_extract` (static JSDOM → Firecrawl → Crawl4AI → agy), `web_map`,
`web_crawl` (Firecrawl light / Crawl4AI full), `web_screenshot` + `web_pdf`
(Crawl4AI daemon, local headless Chrome for localhost/LAN/file URLs),
`web_interact` (CDP headless Chrome: trusted click/type/press, evaluate,
dialog answers, device-metrics emulation + overflow probe), `web_research`
(Gemini web ask / Deep Research), `web_image` (Gemini web → ChatGPT web →
Z.ai GLM-Image → custom endpoint, inline image blocks), `web_chat`
(ChatGPT web / OpenAI-compatible gateway), `web_status`, and ceulen's
addition `web_a11y` — a rendered-page accessibility audit (axe-core 4.13,
vendored unmodified under `vendor/axe/`, injected via the web_interact CDP
lifecycle; same-origin iframes only, cross-origin frames are the documented
ceiling; READ_ONLY in plan mode). Plus the
conditional `WEB_ROUTING_GUIDANCE` injection (`before_agent_start`, only when
a `web_*` tool is active — append-only, the fff precedent) and the `web`
skill via its own `resources_discover` dir (module-load gated). No slash
command — `web_status` covers status.

**Dependencies** — this module is ceulen's SECOND sanctioned dependency
exception (after `@ff-labs/fff-node`): `jsdom` and `gemini-reverse` cannot be
vendored (jsdom's transitive tree; a maintained reverse-engineering client),
and `axios` rides along because `gemini-reverse` hard-depends on it (its
proxy support backs `GEMINI_WEB_PROXY` in the cookie-rotation POST).
Everything else is VENDORED under `extensions/modules/web/vendor/`
(`// ponytail: vendored from ...` headers): `@mozilla/readability`,
`turndown`, `turndown-plugin-gfm` — all pure-JS — plus `vendor/axe/`
(axe-core 4.13.0, MPL-2.0, unmodified minified UMD for `web_a11y`; see that
dir's README). The vendored turndown carries
ONE local delta: its `createHTMLParser` falls back to `jsdom`'s `DOMParser`
instead of the un-vendored `@mixmark-io/domino`. `vendor/package.json`
(`{"type":"commonjs"}`) keeps the CJS vendor files CJS under the bundle's
`type: module`. All heavy imports stay lazy (`createRequire` in
`lib/content.ts`, dynamic `import()` for gemini-reverse), so the entry import
graph is unchanged.

**Config is `/config`-editable** (Tools tab, `Web` section 🌍): 16 provider
rows over the GLOBAL agent-dir `settings.json` `web` section, read PER TOOL
CALL (a save applies without `/reload`), with a trusted project
`.pi/settings.json` `web` section shadowing per field. Precedence: per-call
params > `process.env` (ceulen's bundle `env.ts` already ingests agent-dir +
trusted-cwd `.env*` into it — pi-web's own dotenv file-walking was DELETED,
see `lib/config.ts`) > trusted project > global > built-in default. Secrets
are masked rows; the save notify discloses env overrides and project shadows.
The env names are the stable contract (unchanged from pi-web): `SEARXNG_BASE_URL`,
`BRAVE_API_KEY`, `FIRECRAWL_API_URL`/`_API_KEY`/`_TIMEOUT_MS`,
`CRAWL4AI_API_URL`/`_API_TOKEN`/`_API_TIMEOUT_MS`, `GEMINI_WEB_SECURE_1PSID`,
`GEMINI_WEB_PROXY`, `ZAI_API_KEY`, `WEB_IMAGE_API_BASE_URL`/`_API_KEY`/`_DAILY_CAP`,
`WEB_CHAT_API_BASE_URL`/`_API_KEY`. Env-only (no row): `GEMINI_WEB_SECURE_1PSIDTS`,
`GEMINI_WEB_COOKIE_STORE`, `GEMINI_WEB_KEEPALIVE`, `GEMINI_WEB_ROTATE_INTERVAL_MS`,
`CHATGPT_WEB_*`, `WEB_IMAGE_API_LABEL`, `WEB_IMAGE_MIN_INTERVAL_MS`, `CHROME_PATH`.
The two timeout rows are a CLOSED SET (15s/30s/1m/2m/5m) because pi-web's
loaders reject a value < 1000 ms by throwing — a free-text row could brick
every Firecrawl/Crawl4AI-backed tool.

Cold tools (web_map, web_crawl, web_pdf, web_research, web_image, web_chat,
web_status, web_a11y, read_pdf) are deferred via the registry tier list — the
hot four (web_search, web_extract, web_screenshot, web_interact) stay direct
so WEB_ROUTING_GUIDANCE keeps its active-tool trigger. Standalone
`@bacnh85/pi-web` must be removed when this module is enabled
(the conflict guard refuses the duplicate `web_*` names).

**Classifier-routed backend order** (2026-10-08): in auto mode with no
`backend`/`engines` override and ≥2 backends configured, `web_search` asks
the classifier module's `askJev` (one round-trip, `backend_preference` choice
between brave-first = precision/site/docs/error-strings and searxng-first =
broad discovery, plus a `include_content` noul that influences ORDER only —
never turned into page fetches) and picks the order; `<0.6` confidence,
timeout (2.5s budget), no model, or any failure falls back to the untouched
`isPrecisionQuery` heuristic. Verdicts LRU-cache per query fingerprint
(lowercase, digits→`#`, whitespace-normalized, cap 200) so repeated queries
don't re-pay Jev. `SearchDiagnostics.router` (`explicit` |
`heuristic` | `classifier:jev`) and the `--- Search diagnostics ---` block
make every choice auditable. A wrong pick costs one probe + fallback, never
a wrong answer.

### A2A module (a2a)

Ported from `@bacnh85/pi-a2a` 0.7.13 (see `extensions/modules/a2a/`): the A2A
Protocol v1.0 bidirectional peer — 7 outbound tools (`a2a_call` with
`async_dispatch`/`returnImmediately`, `a2a_status`, `a2a_discover`, `a2a_list`,
`a2a_history`, `a2a_orchestrate` fan-out, `a2a_peers`), 8 commands
(`/a2a-discover`, `/a2a-agents`, `/a2a-send`, `/a2a-broadcast`, `/a2a-status`,
`/a2a-server`, `/a2a-peers`, `/a2a-help`), the opt-in inbound server
(isolated child sessions via `createAgentSession` + `bindExtensions`, child
transcripts at `<agentDir>/a2a_sessions/`, audit log, anti-loop, per-peer
tokens, asserted X-A2A-Identity), and discovery (local file registry, mDNS,
a2a-switchboard gateways incl. PATCH heartbeats). `/a2a-status` also prints
the config summary (headless disclosure, munin precedent).

**`/a2a-config` is DROPPED** — the central `/config` panel owns A2A settings
(**Tasks** tab, sections `A2A` 📡 + `A2A peers & discovery`):
server/identity/UI/discovery rows, per-peer URL rows and per-gateway blocks
(masked tokens) with add/remove ACTION rows driven through the panel kernel's
inline prompt (chained prompts verified by bridge.test.ts). Save reuses
upstream's pure `buildA2ASettingsPatch` + `writeSettingsA2A` (env-sourced
secrets are never copied to disk unless their exact row was edited; the write
always targets the GLOBAL agent-dir settings.json — never repo-controlled
files), applies live via `setConfigOverrides`, and restarts a running inbound
server through the module bridge (`a2aServerRunning`/`restartA2AServer`
exports, test seam `__setRestartBridgeForTests`). The save gate is diff-based
(action rows mutate structure without editing a row key).

**TWO config deviations from upstream** (both web-module precedents):
(1) the `.env.local` cwd→root walk is DELETED — `loadEnv` reads process.env
only, since the bundle's trust-gated `env.ts` ingestion IS the env chain
(untrusted repo `.env` files never load at all — stronger than upstream's
key-strip); (2) the project `.pi/settings.json` is read ONLY when the project
is trusted (`isProjectTrusted`), and `sanitizeRepoA2ASettings` still strips
security-relevant keys from it even when trusted — server.enabled/host/
tokens/gateway/limits/transcript-retention remain global-only.

**Renames per the conflict rules**: message-renderer customType + status key
`a2a-inbound` → `ceulen-a2a-inbound` (data paths `<agentDir>/a2a_registry| 
a2a_sessions|a2a_audit.jsonl|a2a_gateways` and the `a2a.*` settings key +
`A2A_*` env contract stay unchanged). The `a2a/dispatch` session custom entry
is data, not a renderer — unchanged.

**Dependencies**: ZERO new runtime deps. Upstream's optional `bonjour-service`
(mDNS, off by default, dynamic-imported, degrades to the file registry) is
VENDORED under `extensions/modules/a2a/vendor/vendored_deps/` — flat layout,
NEVER a `node_modules` path component (npm pack and the repo `.gitignore`
exclude that name at any depth): bonjour-service 1.4.4 dist + multicast-dns
+ dns-packet + @leichtgewicht/ip-codec + fast-deep-equal(es6) + thunky, all
pure JS, `vendor/package.json` = `{"type":"commonjs"}` (empty-namespace
gotcha), ~5 bare requires localized to relative paths (`ponytail:` markers),
loaded via lazy `createRequire`. Layout guarded by vendor.test.ts.

Standalone `@bacnh85/pi-a2a` must be removed when this module is enabled
(the conflict guard refuses the duplicate `a2a_*` tool names).

### Todo module (todo)

Ported from OMP's phased task tracking (see
`/Volumes/Dev/agents/omp/packages/coding-agent/src/tools/todo.ts`), reduced to
phase granularity (see `extensions/modules/todo/index.ts` header for the
enumerated deviations). One `todo` tool: `init/start/done/rm/block/unblock/
append/view` over an ordered list of phases `{title, status:
pending|in_progress|done, blockedBy?, notes?}`. Blocked is DERIVED from unmet
`blockedBy` edges (finishing a blocker auto-unblocks dependents); after every
successful mutation the earliest pending unblocked phase auto-starts;
`start` errors while another phase is `in_progress` (unless `force`). Every
mutation persists via `pi.appendEntry` (customType `ceulen-todo`, one entry
per mutation, session_start rehydrates the LAST via `getBranch()` — the plan
module's pattern) and updates the `ceulen-todo` status segment (`▸ 2/5 done ·
in_progress: …`), cleared on all-done/empty and on session_shutdown. The
result text is the rendered board + OMP's batch contract in promptGuidelines
(batch todo calls with real work, never call todo alone) — no
`before_agent_start` handler, so the module stays OUTSIDE the steering
load-order contract. `/todo` prints the board; `/todo clear` resets.

**Live UI (OMP-parity HUD)**: the TUI gets an above-editor widget (key
`ceulen-todo`, the subagent-widget `setWidget` pattern) rendering the themed
board in OMP's visual language (user-approved from a live omp screenshot):
header `TODO` (accent bold), then a tree spine — `└─ Tasks · done/total`
(mdLink blue, counts dim, `· blocked` chip when any) over checkbox rows
`☑/☐ title`: done = success green + `theme.strikethrough` (rows STAY visible,
the window keeps the row just above the active one), current = mdLink blue,
pending = dim, blocked = warning + `(blocked by …)` tail; `+ n more phases`
tail when the open window exceeds 5. Renderers + controller live in
`lib/render.ts` (pure, WidgetTheme shim, `truncateToWidth`; the controller's
render reads live state via `getPhases` — a captured array froze the board at
the install-time snapshot, caught live in a herdr pane). The tool's
`renderResult` draws the same colored board over the transcript row — the
LLM-facing text content stays the plain board. The tree is OMP's PROGRESS
PATH: rows nest one level under the head (` └─ Tasks` head, `    ├─`
children) and every connector turns accent once its phase is done — the
completed tree reads as one lit path (all-done view: fully accent); the
transcript renderResult board shares the geometry. When ALL phases are done
the completed board LINGERS `todo.lingerSecs`
seconds (global settings.json, default 60; 0 = instant, −1 = never; closed
set row on `/config` → Tasks → Todo ☑ via `configPanel.ts`), then the widget
clears; any new mutation cancels the timer, `/todo clear` clears at once,
and a resumed session with open work re-shows the HUD (an all-done snapshot
stays hidden). NOT ported: compact-terminal mode, OMP's
subagent-completion→todo auto-reconcile, dismiss/reveal persistence
(`todo_hud_state`), `/todo hide|show`.

### Serena module (serena)

Semantic code navigation over a persistent Python worker
(`extensions/modules/serena/`): `serena_*` tools speaking a line-delimited
JSON protocol to ONE long-lived `serena-agent` process
(`worker.ts`, `PYTHON_BRIDGE`), so language servers stay warm across calls.
Real venv behaviour is loaded from `serena-agent`'s own Python — resolved
from `SERENA_PYTHON`, then `uv tool dir`, then the AppData/`~/.local` uv tool
dirs; absent → a clear "Could not find Serena Python" error, never a silent
no-op.

**Tier (2026-11-18 re-eval):** the seven NAVIGATION tools are DIRECT —
`get_symbols_overview`, `find_symbol`, `find_referencing_symbols`,
`find_declaration`, `find_implementations`, `search_for_pattern`,
`get_diagnostics_for_file`. The editing tail (`replace_symbol_body`,
`insert_*`, `rename_symbol`, `safe_delete_symbol`, `replace_content`) plus
ops/react/session helpers (`status`, `list_tools`, `restart_*`,
`get_current_config`, `check_onboarding_performed`, `onboarding`) stay
DEFERRED. Rationale: 56 sessions crossed the `tool_search` gate 8 times and
invoked `serena_*` ONCE — and Serena-first must run BEFORE read/grep, so the
tools it replaces can never surface it. `SERENA_FIRST_GUIDANCE` is appended
by a `before_agent_start` composer only when the surface is live
(`isSerenaActive`: a navigation tool OR `tool_search` active), and the
guidance names the declared tools — it must never tell the model to go load
them (`test/index.test.ts` pins this).

**serena-agent 2.x compatibility** (live 2026-11-18 against 2.1.0; the bridge
was written for 1.2.x). Each delta is a hard failure otherwise:

- backend resolution moved from `LanguageBackend.from_str` to
  `LanguageBackendRegistry.get_instance().resolve` — `resolve_language_backend`
  accepts both; an invalid `SERENA_LANGUAGE_BACKEND` raises the registry's
  ValueError listing valid keys.
- NEW configs default to the **REPL** agent interface, exposing one
  `serena_repl` tool; the bridge drives `get_tool_by_name(...).apply_ex(...)`,
  so `load_bridge_config` forces `AgentInterface.TOOLS` (a `project.yml`
  choice still wins).
- `LanguageServerSymbolRetriever` must be constructed INSIDE
  `agent.execute_task` — building it directly raises "language server manager
  is not initialized".
- `check_onboarding_performed` is DELETED (in `ToolRegistry._deleted_tools`);
  the worker action derives it from the presence of the `memory_maintenance`
  memory instead.
- `get_language_backend()` returns a backend instance, not an enum — `.value`
  is gone; read `getattr(..., "value") or str(...)`.

`PYTHON_BRIDGE` is a `String.raw` template literal — a backtick in an inner
comment terminates it (found the hard way; keep inner comments backtick-free).

### Rules module (rules)

Ported from OMP's sticky context files + rulebook (see
`/Volumes/Dev/agents/omp/docs/context-files.md`), lean (format documented at
the top of `extensions/modules/rules/lib/rules.ts`). Sources, nearest-first:
`<dir>/.pi/RULES.md` walking cwd → root, then `~/.pi/agent/RULES.md`;
duplicate names resolve first-wins (project beats user). Format: one rule per
`## <name>` section; a body whose first line is `description: …` is a
RULEBOOK rule (the prompt carries only `- name: description`; the body is
served on demand by the `rule_get` tool); no description line = STICKY rule
whose body is appended to EVERY request inside `<user-rules>…</user-rules>`,
capped at 4000 chars (lowest-precedence dropped first under a loud truncation
marker). `@path` imports expand at load (relative to the importing file,
5-hop limit, cycle-guarded, missing → literal marker). The
`before_agent_start` handler is APPEND-ONLY (the fff precedent) and returns
`undefined` when no RULES.md exists anywhere — zero footprint by default; it
loads immediately BEFORE steering in the registry (it is a prompt composer,
so it must precede the last rewriter). Rule files are cached by mtime (the
ponytail config pattern) — edits apply without /reload; `/rules` = status,
`/rules reload` = drop the cache.

### GitHub module (gh)

Ported from oh-my-pi's github tool surface (see `extensions/modules/gh/`): ONE
`github` tool over the `gh` CLI — zero npm deps, `node:child_process` spawn with
the non-interactive env (GIT_TERMINAL_PROMPT=0, GH_PROMPT_DISABLED=1), a 5-min
deadline, and an 8-MB output cap (`lib/gh-cli.ts`, the single runner seam every
op goes through — tests inject a fake). Read-only ops only: `repo_view`,
`file_read`, `pr_view`, `pr_diff`, the five `search_*` flavors (issues/prs/
code/commits/repos, with repo:/org:/user: scope detection and since/until date
qualifiers), and `run_watch` (lean JSON poller, failed-job log tails, budget
`gh.runWatchTimeoutSecs` default 600s on the /config Tools → GitHub row).
Registration is FAIL-OPEN on a missing `gh` binary (no tool). The tool is
DIRECT (2026-10-08 re-eval: 61 calls/17 sessions — the top user among the
deferred tier, but all of them pre-date the deferred pass; since deferral,
release verification did not discover it via tool_search and fell back to raw
bash gh). Read-only scope is load-bearing: plan mode auto-allows the
tool via `READ_ONLY_TOOLS` (plan/lib/plan-tools.ts) — never add a mutating op
without re-checking that tier. Mutating flows (pr_create/checkout/push) are
deliberately deferred to bash `gh`.

### Attachments module (attachments)

Ported from `@bacnh85/pi-attachments` 0.3.10 (see `extensions/modules/attachments/`):
`onTerminalInput` intercepts bracketed path-pastes BEFORE the editor — existing
files become `[[attach:name]]` tokens plus a 📎 chip widget (key
`ceulen-attachments`), large text pastes (≥ `pasteCollapseLines`/`pasteCollapseChars`)
collapse to a paste file + token, and the `input` hook resolves tokens on
submit (images → real `ImageContent` parts + `📎 path` text; text files → path
chips, or `<file>` blocks when `inlineTextFiles`). `alt+shift+v` (configurable,
binds at LOAD — restart to change) pastes clipboard file references. Settings:
GLOBAL agent-dir `attachments` section (`inlineTextFiles`, `maxInlineBytes`,
`pasteFileShortcut`, `pasteCollapseLines`, `pasteCollapseChars`), re-read on
session_start; /config → Files → Attachments 📎 (5 rows). No tools, no
commands; token removal = delete the token from the prompt (tray prune-syncs
off `getEditorText`).

### Cron module (cron)

Ported from `@bacnh85/pi-cron` 0.3.10 (see `extensions/modules/cron/`): the
`cron` tool + `/cron` command manage jobs in `<agentDir>/cron/jobs.json`
(add/remove/list/run/enable/disable/test/logs/export). A module-scope 30s timer
(`armTimer` clears across /reload — the upstream double-tick fix) fires due
jobs as follow-up turns via `sendMessage` customType `ceulen-cron-fire`
(`triggerTurn: true, deliverAs: "followUp"`). Pinned jobs (`model`/`thinking`)
spawn headless `pi -p --no-session` children (PI_CRON_DISABLED=1 inside, so
fired turns can't schedule jobs; HERDR_ENV stripped so herdr panes never
auto-spawn); unpinned fires are cwd-guarded — a foreign-cwd session marks the
job FAIL instead of running the prompt against the wrong project. A 30s
time-window loop guard refuses mutations right after an armed fire.
`lib/schedule.ts` is a HAND-ROLLED 5-field vixie-cron matcher (ponytail:
minute-scan nextFire) — upstream shipped cron-parser, but it hard-depends on
luxon (~4.5MB); local-time semantics only, no TZ/L/#. Settings: GLOBAL `cron`
section (`enabled`, `tickMs` clamped 5s–10min, `timeoutMs` clamped 1min–24h),
trusted-project overlay honored at session_start; /config → Tasks → Cron ⏰.
The `cron` skill ships via the module's own resources_discover.

### Goal module (goal)

OMP/Codex self-continuation goal mode (2026-11-01; see `extensions/modules/goal/`;
ported from oh-my-pi `packages/coding-agent/src/goals` + pi-plan
`commands/goal.ts` lineage, reversing the 2026-10-02 port-time drop of `/goal`).
`/goal <objective> [--budget N]` (plus `status|pause|resume|clear|budget
<N|off>`) sets a session goal and fires the objective as the first work turn;
`/goal-model` and `/flow` interlocks from pi-plan are dropped (one model chain
owner: advisor). After EVERY settled turn (`agent_settled` — pi's contract
"no retry/compaction/queued continuation will run" makes OMP's 800ms editor
guard unnecessary) the module sends a hidden continuation
(`customType ceulen-goal-continue`, `triggerTurn:true, deliverAs:"followUp"` —
cron's fire mechanism) carrying OMP's 6-point completion-audit prompt. The agent
ends the loop itself via the `goal` tool (`get` | `complete` — DIRECT, never
deferred: munin-loop lesson; plan mode blocks it via plan-tools.ts
BLOCKED_TOOLS). Token budget uses OMP's `goalTokenDelta`
(input+cacheWrite+output; cacheRead excluded) over rolling `message_end`
assistant snapshots; the flip to `budget-limited` sends ONE wrap-up turn —
deliberately `followUp+triggerTurn`, NOT OMP's `deliverAs:"steer"` (OMP folds
usage mid-turn with the loop live; pi folds at turn boundaries where nothing
can consume a steer — advisor-found stranding bug). Turn cap
`goal.maxTurns` (default 50) stops the loop; abort/plan-mode pauses; restart
restores PAUSED (terminal tombstone entries — `complete`/`stopped` — prevent
cleared-goal resurrection). Settings: GLOBAL `goal` section (`maxTurns`,
`defaultBudget`, 0 = unbounded); /config → Tasks → Goal mode 🎯. No OMP
todo-coupling, no RPC/interactive continuation split, no `--goal` CLI flag
(cron/`pi -p` prompts can set goals via command text).

### Permission module (permission)

Ported from `@bacnh85/pi-permission` 0.2.10, rewritten plain JS → TS (see
`extensions/modules/permission/`): config-driven allow/ask/deny rules per tool
(`*`/`?` wildcards, last-match-wins, `external_directory` deny-only boundary,
doom-loop guard on the 3rd identical call) evaluated in a `tool_call` handler.
Opt-in and inert: NO `permission` section in settings.json → no opinion. The
settings reader walks trusted-project `.pi/settings.json` → agent-dir →
`~/.pi/agents`, first section wins; "Add to permanent allowlist" writes the
file that already carries the section (global scope when the project is
untrusted), atomic write, wildcard subjects refused. Flags `--yolo`/`--auto`
auto-approve asks (deny still enforced); headless ask = fail-closed block.
CEULEN DELTA — plan-mode deferral: while plan mode is active the handler
returns undefined (plan's confirm tiers own gating; otherwise both hooks
prompt on the same call). The state crosses modules via
`extensions/lib/plan-bridge.ts` (`setPlanActive`/`isPlanActive`, advisor-marker
pattern); the plan module publishes it inside `updateStatus` (reached after
EVERY `planModeEnabled` assignment site — keep that invariant if plan's toggle
paths change). No tools/commands/skills; NO /config contribution factory — the
synthesized Enable-only section lands on Shell (`Permissions` 🛡); rules are a
nested blob edited in settings.json by design (OpenCode convention).

### Tool-parity modules (shells, sg, jfind, notify)

Four OMP/industry-parity ports (2026-10-06 survey plan), all non-core, no
prompt rewriting (steering order contract untouched) — each tool registers
via the bundle entry's registry `deferredTools` tier:

- **shells** (`extensions/modules/shells/`) — ONE `shell` tool over
  persistent background processes (Claude Code BashOutput/KillShell + Codex
  unified_exec parity): `start/list/output/stdin/kill`, spawned
  `detached:true` so the process GROUP dies (kill `-pid`), per-stream 256 KB
  line rings (head+tail + `[… N bytes truncated …]` marker), 10 live / 5
  exited cap, `since:"last"` output cursor. `session_shutdown` fire-and-forget
  killAll; `session_start` clears. Plan mode: `shell` is in BLOCKED_TOOLS
  (arbitrary-exec escape hatch — never move it to the confirm tier).
- **sg** (`extensions/modules/sg/`) — `ast_grep` search + `ast_edit`
  multi-op rewrite over the ast-grep CLI (gh-module fail-open: `ast-grep`
  probe, `sg` fallback, registers NOTHING when absent; env pins
  NO_COLOR/CLICOLOR*). Runner seam `lib/sg-cli.ts`, CLI facts encoded in
  `lib/ops.ts`: `--json=compact` matches are 0-BASED (converted), exit 1 +
  `[]` = no match NOT an error, stderr "ERROR node" = pattern parse error,
  exit 9 = bad args, dry-run = no `-U`, apply = `-U` (silent) + post-rewrite
  staleness re-check. ast_edit is DRY-RUN by default (write:true applies);
  plan mode: `ast_grep` is READ_ONLY, `ast_edit` is BLOCKED.
- **jfind** (`extensions/modules/jfind/`) — OMP's semantic-find cascade
  (lexical keyword prior → filename judging → sketch routing → passage
  verification, budgets/constants preserved) ported to plain fs; the judge
  seam (`lib/judge.ts`) routes through `modelRegistry.classify` (classifier
  askJev pattern incl. the 60s cold-start refresh) and fails LOUD with a
  remediation hint when no classifier model resolves. `keywords`/`path`
  params; 45s wall-clock; judge failures degrade to `stats.failures`.
  READ_ONLY in plan mode. Skipped from OMP: native grep/glob/sketch engine
  (pi-natives), internal-URL filesystem, judgment caching.
- **notify** (`extensions/modules/notify/`) — ONE `notify` tool:
  darwin osascript / linux notify-send / terminal-bell fallback, always
  resolves, injectable spawn/probe/platform fakes for tests. Plus the 2026-12
  automatic half (`lib/auto.ts`, `AutoNotifier` — a PURE state machine fed by
  `agent_start` / `agent_settled` / `ui_prompt_start` / `ui_prompt_end`, with
  injected clock+timers so tests drive fake time): two GLOBAL-only opt-in
  toggles, `notify.onQuestion` (2 s delay while the agent is BLOCKED on a
  prompt) and `notify.onComplete` (runs ≥15 s, 1 s grace cancelled by a new
  `agent_start` so retries/queued follow-ups/goal continuations are one piece
  of work, never aborted/failed). Messages are STATIC (`Pi needs input`,
  `Pi finished`) — prompt titles, tool text and paths never leave the process.
  Delivery is fire-and-forget off the lifecycle barrier, one ping per kind per
  10 s, and the whole notifier is gated on an interactive host TUI
  (`ctx.mode === "tui" && ctx.hasUI`) plus `isChildSession` (a subagent/a2a
  child shares this module scope and must not ring the HOST's desktop).
  Idle command dialogs (the `/config` panel, the `/diff` and `/rewind` viewers,
  the `/agent` picker) are `kind: "custom"` and the state machine ignores that
  kind outright — no title list is kept, because a prompt TITLE is caller text
  (plan mode's `ask_user_question` passes the raw question): a substring match
  on "diff" would silently suppress the ping for "Should I commit the diff?".
  `PI_NOTIFY_IDLE_DIALOGS` (comma-separated substrings) stays as the escape
  hatch for a host that surfaces its own dialogs as select/confirm/input.
  `failed` is NOT on pi's `AgentSettledEvent` (it carries only `aborted`), so
  the module tracks the last assistant `stopReason` on `message_end` and passes
  `failed: lastStopReason === "error"` — without it a provider failure would
  ping "Pi finished". `/config` → Interaction → Notifications 🔔
  (`configPanel.ts`, a working-copy save — re-reading at save time would
  discard the panel's edits).

### btw module (btw)

Side questions that never touch the conversation (2026-12; `extensions/modules/btw/`).
`/btw <question>` = ONE tool-free `runIsolated(ctx, undefined, …)` call on the
CURRENT model (no fallback chain, no model knob); `/btw` bare = recall the
latest answer on the current branch with NO model call; `/btw cancel` = abort.
`buildBtwContext` projects the branch through `buildSessionContext` at the
captured leaf and keeps ONLY visible user/assistant text PLUS the compaction /
branch summary (tool calls/results, images, thinking/signatures, hidden custom
messages and earlier btw entries are excluded by block role). The summaries are
load-bearing: pi's projection emits them as their OWN roles
(`compactionSummary` / `branchSummary`, carrying `message.summary`) and only
`convertToLlm` turns them into user text — the projection never runs it, so a
`role === "user" | "assistant"` filter would drop the whole compacted history
after a compaction. Clipping is ONE pass on the FINAL payload (`MAX_PAYLOAD_BYTES` =
16 KiB, `clipTail` walks by CODE POINT so a multibyte character or surrogate
pair is never split) — never per-turn, so the framing, the omission marker and
the question are all inside the budget and the newest turn survives. The
excerpt is treated as DATA (the system prompt says so explicitly). Persistence
is `pi.appendEntry("ceulen-btw", {question, answer, model, createdAt})` +
`registerEntryRenderer` (plural — `registerEntryRenderer` takes ONE customType)
and NEVER `sendMessage`/`sendUserMessage`: the answer must not enter the main
model's context. That is the difference from `/advisor`, which exists to steer
the main session. At most one call in flight (a second ask is refused);
completion is gated on a GENERATION counter bumped by session_start /
session_shutdown / `session_tree`, so a stale answer is discarded even though
the main turn legitimately advances the leaf id. Non-TUI hosts await a bounded
call and emit through stdout (no status widget); TUI shows `ceulen-btw` in the
status line with the cancel hint. Independently disableable, category
Interaction, command-only (no tool, no prompt rewrite — no steering-order
constraint). A standalone `pi-plan` ships its own `/btw`: remove it, the
conflict guard refuses the duplicate.

### RTK module (rtk)

Ported from pi-rtk (see `extensions/modules/rtk/`): routes bash through
`rtk rewrite` for token savings — but SELECTIVELY (2026-10-08 empirical
pass, rtk 0.50.0 probed live): rtk's rewrite FAILS OPEN on anything it does
not model (`rtk rewrite` returns empty/exit 1 for chains with an unmodeled
segment, redirects, `$(...)`, inline scripts), so the only commands that ever
rewrite are single modeled commands and chains whose EVERY segment is
modeled. Measured on this repo: 90% of real bash calls are chains (top
repeats: `npm test 2>&1 | tail -8`, `npx tsc --noEmit | head`) — none of
them rewritable. Consequences baked in:

- The `before_agent_start` note is ONE STATIC sentence stating the policy
  ("rewritten through RTK where RTK supports them …; chains, redirects,
  inline scripts, and unsupported commands pass through unchanged") —
  byte-identical every turn (prefix-cache head). The old unconditional
  "transparently rewritten" claim was a phantom for chains: the model read
  rewrites that never executed. Per-command truth rides the `[pi-rtk]`
  notifies on the tool_call path instead: `rewrote: …` when applied,
  `passed through unchanged: …` when rtk was consulted but returned nothing
  (deduped per consecutive identical command, reset on session_start,
  ctx.hasUI-gated). `isSafeRewrite` stays as the second line of defense.
- Settings: GLOBAL `rtk` section read per bash call (`lib/settings.ts`, no
  /reload needed): `rtk.mode` `supported-only` (default) | `off` (kill
  switch; `RTK_DISABLED=1` stays the env-level bypass, `/rtk disable` the
  session toggle), `rtk.chained` `only-all-modeled` (default; rtk's own
  fail-open decides) | `never` (unquoted `| ; &` → return null BEFORE
  spawning rtk — no wasted process per chain, byte-identical execution
  guaranteed). /config → Shell → "RTK rewrite" (⚡, two closed-set rows).
  The availability gate is unchanged (rtk >= 0.23, find-passthrough via
  >= 0.46 version gate, 30s negative cache).

### Extended read views (repair module) + read_pdf (web module)

The repair module's wrapped `read` ALSO serves two special views parsed from
selector peels (before line-range parsing, literal-wins preserved):
**sqlite** — a path whose 16-byte header is `SQLite format 3\0` (plain
`db.sqlite` = table list; `:users` = schema + 10 preview rows; `:users:42` =
rowid row; `:users:name=alice` = key lookup; `:?SELECT …` = read-only query,
SELECT/WITH/PRAGMA heads only, 200-row cap) via `node:sqlite` opened
READ-ONLY per call; **archive** — `.tar/.tgz/.tar.gz/.zip` via `tar -tf`/`-xOf`
and `unzip -Z1`/`-p` shell-out (`pkg.tgz` = listing; `:src/x.ts` = member,
exact-then-unique-suffix match; `:src/x.ts:50-80` = member + line ranges;
1 MiB member cap, NUL-byte members refused). The repair module also carries
the **auto-generated write guard** (`repair.autoGenGuard`, default on, row on
Tools → Repair): write/edit/apply_patch/str_replace_editor refuse
lockfiles/`*.min.js`/`dist/**`-style paths with a regenerate-from-source
message; bash stays the override hatch.
The web module's `read_pdf` extracts a local PDF's TEXT in-process through
the vendored pdf.js (`vendor/pdfjs/`, Apache-2.0, lazy import, workerless —
`pdf.worker.mjs` MUST sit beside `pdf.min.mjs` or the fake-worker setup
fails); page-image rendering is deliberately out of scope (headless-Chrome
PDF viewer renders blank live-probed 2026-10-06), scanned pages come back as
"no extractable text". READ_ONLY in plan mode.

### Read path selectors (repair module)

The repair module's wrapped `read` accepts OMP-style path suffixes:
`:50` (from line 50), `:50-200` (inclusive), `:50+150` (count), `:50-`
(open-ended), `:-60` (last 60 lines), comma-joined ranges/lines
(`:5-16,960-973`, `:19,59`), `:raw` compounds, and `:conflicts` (one block per
unresolved merge conflict). Parser: `lib/read-selector.ts` (ported from oh-my-pi
read-selector.ts + the line-ranges grammar). Resolution order is the OMP issue
#4618 lesson: a LITERAL path that exists on disk always wins — the selector is
only peeled when the raw path does not exist and the remainder parses.
Single ranges translate to the built-in's offset/limit; multi-range and
conflicts slice in-memory with `[lines … of N]` headers (pi's read output has
no line-number prefixes). `:img` is dropped (pi read doesn't render SVGs).
Always-on (deterministic, like read-notice decontamination); the selector
grammar is appended to the wrapped read's description, which binds at load
(autoBg precedent — next session).

### Multi-session guards (repair module)

Two always-on, deterministic guards for repos worked by several sessions at
once (2026-10; see the subagent module's worktree hardening for the isolation
half):

- **Conflict-marker footer**: every full-file `read` result is scanned with
  the existing `:conflicts` block extractor (column-0 strict); completed
  `<<<<<<<`/`=======`/`>>>>>>>` blocks append a one-line footer naming the
  count and first line, pointing at `:conflicts` (which stays the explicit
  listing path; selector reads are excluded). Zero extra I/O — scans the
  text blocks the read already returned. OMP conflict-detect precedent.
- **Write freshness guard**: the wrapped `read` records each file's mtime in
  a module-scoped map (capped 2000); a wrapped `write` to a file the session
  has read whose mtime has since changed (another session/process wrote it)
  fails BEFORE writing with a re-read-first error — a blind full-file
  overwrite can no longer clobber a foreign edit. Never-read paths stay
  writable (intentional overwrite is legal); successful write/edit plus the
  separately-registered `apply_patch` and `str_replace_editor` (via the
  `refreshMtime` seam) refresh the recorded mtime so follow-up writes
  compare against the session's own last write. `edit` needs no guard (its
  exact-match anchor already fails loudly on foreign edits).

### In-process child sessions (a2a dispatch, subagent children) — the child-session guard

Two runners create child pi sessions IN THE HOST PROCESS: the a2a module's
`makeSessionRunner` (every inbound dispatch; `bindExtensions({mode:"print"})`
fires the child's `session_start`, the dispose path emits `session_shutdown`)
and the subagent SDK runner when the child's tool set needs extensions
(`getExtensionLoader` → factories re-run). Pi re-invokes ceulen's module
factories for each child, but **ES-module scope is shared by every factory
invocation** — a child's lifecycle events used to clobber host module-scope
state (live incident 2026-11: the first inbound dispatch blanked the host
TUI's entire status band until restart; the child's shutdown cleared
composer's `liveCtx` while the band shape had replaced pi's native footer).

The contract (`extensions/lib/child-session.ts`):

- Child runners `markChildSession(sessionManager)` (a WeakSet) and open a
  `beginChildFactory()/endChildFactory()` depth window around the child
  loader's `reload()` (factories run inside it).
- Handlers that write **module-scope or process-wide state** MUST gate on
  `isChildSession(ctx.sessionManager)` and return early for children
  (gated today: composer, classifier, usage, subagent, cron, serena, router,
  permission, repair).
- Factory-time arms (intervals created at module load — cron's tick timer,
  router's catalog refresh) gate on `childFactoryDepth() > 0`.
- Children KEEP their tools and per-turn handlers (steering hints, fff,
  repair arg-fixing) — only host-owned bookkeeping is protected. Factory-
  scope state (closures inside the factory function) is per-session and
  needs no gate.

When adding a module: module-scope `let`/`const` written from a session
lifecycle handler ⇒ add the `isChildSession` gate. Tests:
`extensions/lib/child-session.test.ts`, `extensions/modules/a2a/test/child-contamination.test.ts`
(drives the real composer handlers); live probe `scripts/child-session-probe.ts`.

### Conflict rules (all modules share ONE extension object — duplicates silently overwrite without the guard)

- The bundle entry wraps each module's `pi` in `guarded()` (extensions/index.ts, one shared ownership map for the whole load loop): a name claimed by a DIFFERENT module throws at load; same-module re-claims pass (router re-registers its provider at runtime — that's the supported update path). Contract tests: `extensions/modules/router/test/guard.test.ts`.
- Generic slash-command subcommands take the module prefix (`router-status`, not `status`); distinctive bare names are fine (`/usage`, `/context`, `/ponytail`).
- Message/entry-renderer customTypes and status-bar keys take the `ceulen-` prefix (`ceulen-usage-status`).
- Settings keys are namespaced by module (`router.baseUrl`, `ceulen.disabled`); cross-extension names (customTypes, User-Agent) use `ceulen`, never `pi-<module>`.

## Commands

- `npm install` — set up (dev deps only: tsx, typescript, @types/node, pi peer packages)
- `npm run typecheck` — `tsc --noEmit` over `extensions/**` (usage tests excluded: loose harness stubs don't typecheck; they run under tsx)
- `npm test` — router unit + guard suites, usage suites, ponytail suites, config suites, subagent suites (node --test via tsx)
- `npm pack --dry-run` — verify the shipped file list (extensions/, skills/, README, LICENSE, CHANGELOG; no docs/)

## Settings / kill-switch

`ceulen.disabled: string[]` in `~/.pi/agent/settings.json`, or `.pi/settings.json` in a **trusted** project (trust is read from `<agentDir>/trust.json`, walking up like pi; untrusted repos can't toggle modules). This is a SETTINGS-ONLY escape hatch for a broken module — `/config` carries no Enable rows. The deprecated `"sub"` key is still treated as `"usage"`. **CORE modules** (`ModuleEntry.core: true`, today `composer`, `advisor`, `router`, `classifier`, `usage`, `ux`, `config`) are always loaded: `readDisabled` filters them out (a stale entry can't disable one). The per-tool `ceulen.disabledTools` key + `extensions/lib/tools.ts` are DELETED (2026-10): cold tools are deferred (registry `deferredTools`) and cost ~0 until loaded, so per-tool toggles had nothing to save. Note: Pi's SDK `ExtensionAPI` has no `getSetting` — `extensions/lib/registry.ts` reads settings.json directly.

## Secrets policy

Credentials NEVER persist in settings.json. Non-secret config (URLs, toggles,
timeouts) lives in the module's settings section; secrets live in
`<agentDir>/.env.local` (0600; ingested into `process.env` at import by
`extensions/lib/env.ts`, mirrored live on panel saves via `writeSecretEnvs`).
Read-time precedence already puts env above settings everywhere, so diverting
the write side changes nothing effective. The bundle entry's session_start runs
`migrateSecretsFromSettings()` once per session — it moves any legacy
plaintext secret (web rows, a2a gateway tokens) into .env.local (onlyAbsent:
the first value wins) and scrubs it from settings.json, idempotently and
fail-open. Router's key has always been auth.json-only (pi's own credential
store, `/login router`). Masked panel rows are the write boundary: a secret
row's save goes to .env.local; URL rows keep writing settings.json.

## Yardmaster usage contract (usage module)

With `router.baseUrl` set to a yardmaster instance, the usage module polls `GET <baseUrl>/usage?provider=<prefix>` (Bearer = the router API key), falling back to aggregate `GET /usage` on per-provider 404, and to OmniRoute `GET <origin>/api/usage/om-usage` when no JSON usage endpoint exists. Response shape: `{windows: {session|weekly|monthly: {remaining_pct, reset_at}}, credits: {currency, balance}}`. The key needs yardmaster's usage permission. Renderer + parser live in `extensions/modules/usage/index.ts` (`parseGenericUsage`).

## Ponytail config (ponytail module)

Ponytail resolves its default mode from `PONYTAIL_DEFAULT_MODE`, then `~/.config/ponytail/config.json` (`{"defaultMode": "full", "quietStartup": false}`; XDG_CONFIG_HOME respected), then `full`. `PONYTAIL_QUIET_STARTUP`, `PONYTAIL_SUBAGENT_SCOPE=off` override the config booleans. The module renders NO status-bar segment (the mode is visible via `/ponytail status`), so upstream's `PONYTAIL_HIDE_STATUS` env and the `hideStatus` config key are dropped. Config surface is deliberately NOT namespaced to `ceulen.*` — the `ponytail.*`/`PONYTAIL_*` names are the module's stable contract.

## UX config (ux module)

Ported from `@bacnh85/pi-ux` 0.6.6 (see `extensions/modules/ux/UPSTREAM`).
`ux_audit` is DIRECT (2026-10-08 re-eval: the ux skills route into it and it
must run before code; the core module is always loaded, so registration alone
declares it). Resolves its default mode from `PI_UX_DEFAULT_MODE`, then `~/.config/pi-ux/config.json` (`{"defaultMode": "strict", "quietStartup": false}`; XDG_CONFIG_HOME respected), then `strict`. `PI_UX_QUIET_STARTUP` overrides the saved boolean — same stable-contract policy as ponytail (standalone pi-ux settings carry over). **No status-bar footprint**: the module never calls `setStatus`, and upstream's `hideStatus` setting / `PI_UX_HIDE_STATUS` env are dropped. Bare `/ux` reports status (not upstream's reset-to-default); the default mode is owned by `/config` (Appearance → UX discipline), not a `/ux default` subcommand.

## Release flow

Bump `version` in `package.json` → commit → `git tag vX.Y.Z` → push → `gh release create vX.Y.Z` — the GitHub **release** (not the tag push) triggers `publish.yml` (npm publish). CI (`ci.yml`) runs typecheck + tests on every push/PR.

Provenance is `--provenance` on the publish command, NOT implied by the
workflow's `id-token: write` (that only permits it). Every release before
0.29.1 shipped WITHOUT an attestation. ALL 31 published versions were checked
BOTH ways — `dist.attestations` in the packument, and the attestation endpoint
queried per version: exactly one returns 200 (0.29.1, with both predicates) and
the other 30 return 404 with neither. The flag was added to `publish.yml`; older
versions cannot be retro-signed. Verify a release with the attestation
endpoint, not with the workflow's permissions block — and not by HTTP status
alone. The endpoint can carry two DISTINCT attestations: npm's own publish
recording (`https://github.com/npm/attestation/.../publish/v0.1`) and the SLSA
build provenance. Only the latter is a build-provenance claim, and a 200 or a
`publish/v0.1` alone does not establish it, so require the
`https://slsa.dev/provenance/v1` predicate in the body.

Two scripts, different scopes:

- `scripts/verify-provenance.sh <version>` — ONE release; exits non-zero unless
  the SLSA predicate is present. `curl -w '%{http_code}'` is not the gate.
- `scripts/audit-attestations.sh` — the whole history, for a claim like "no
  earlier release has provenance". It classifies every version three ways:
  attested (well-formed 200), absent (404 ONLY), or ERROR
  (429/5xx/transport failure/malformed 200), and exits non-zero if any version
  is ERROR — a failed request establishes nothing about absence. Its contract
  is pinned by `extensions/lib/test/audit-attestations.test.sh`, which drives it
  against a local fake registry for each failure mode (it runs under `npm test`).
  A truncated response counts as ERROR even when it reports a usable status:
  curl exits non-zero on the transfer failure while still printing e.g. 404, so
  the wrapper must check curl's exit before the status — otherwise a cut-short
  404 body reads as "absent" and the audit looks clean.

For a checkout
OLD enough that the script predates it (it landed in c048d54, after the v0.29.1
tag), the equivalent is self-contained:

```sh
if ! body=$(curl -fsS "https://registry.npmjs.org/-/npm/v1/attestations/$PKG@$VER" 2>/dev/null); then
  exit 1   # HTTP error or transfer failure — nothing to trust
fi
printf '%s' "$body" | node -e '
let s = "";
process.stdin.on("data", (d) => { s += d; }).on("end", () => {
  let j;
  try { j = JSON.parse(s); } catch (e) { process.exit(1); }
  const list = j.attestations;
  if (!Array.isArray(list)) process.exit(1);
  process.exit(list.some((a) => a && a.predicateType === "https://slsa.dev/provenance/v1") ? 0 : 1);
});
'
```

Parse the JSON — do NOT substring-match the body. Require an exact
`attestations[].predicateType` equality.

What a raw `grep -q 'https://slsa.dev/provenance/v1'` gets wrong, measured on five
200 bodies (the false POSITIVES are the dangerous ones — they report provenance
that does not exist):

| # | body (exact fixture) | grep | correct |
|---|---|---|---|
| 1 | `{"attestations":[{"predicateType":"https://slsa.dev/provenance/v1"}]}` | match | pass |
| 2 | `{"error":"no https://slsa.dev/provenance/v1 here"}` | **match (false positive)** | fail |
| 3 | `{"attestations":[{"predicateType":"https://github.com/npm/attestation/x","description":"see https://slsa.dev/provenance/v1"}]}` | **match (false positive)** | fail |
| 4 | `{"attestations":[]}` | no match | fail |
| 5 | `{"ok":true}` | no match | fail |

Rows 4 and 5 happen to agree with grep, but only by accident (the URL is absent);
they are not evidence that substring matching is safe. Rows 1-5 are the literal
bodies `scripts/check-provenance-fixtures.sh` extracts from this table and
re-runs, so the table cannot drift from the measurement. Sanity-check the checker
against the two false-positive bodies before trusting a pass.

Capture the body FIRST and let curl's exit decide whether it is trustworthy;
`-f` makes an HTTP error (404 = no attestations) non-zero as well. A plain
`curl -sS ... | grep -q` can PASS on a TRUNCATED response — grep matches the
partial body before curl reports exit 18 (measured). And the `if !` form is
required: `if body=$(...); then match; fi` with no `else` yields the `if`'s own
status (0) when curl fails, so it silently passes.

The snippet's OWN exit status is the verdict (0 = present). Whatever form you
build from it, what may follow the final test depends on the operator —
verified against a version with NO provenance (a correct gate must exit
non-zero):

| form | exit | gates? |
|---|---|---|
| `grep -q …` alone | 1 | **yes** |
| `grep -q … && echo OK` | 1 | **yes** — `&&` SKIPS the echo on failure, so grep's status survives. This is the readable gate. |
| `grep -q …; echo "rc=$?"` | 0 | **no** — the echo runs unconditionally and its status replaces the result. |
| `grep -q … \|\| echo FAIL` | 0 | **no** — the `\|\|` runs on failure and its status replaces the result. |

So the maskers are `;` and `||`, not `&&`. To show the value rather than gate
on it, use the `;` form and read the printed rc (`provenance rc=1` on a version
without provenance) — never its exit status. Do not read `|| echo FAIL` as the
same thing: that echo fires only when the check FAILS, so silence means success
and its own status is always 0.

Registry propagation lags the publish job: `npm view` and even the version
metadata listing can report the OLD version for several minutes after the job
prints `+ ceulen@<ver>`, and the tarball can 404 for ~9 minutes past that. Do
not call a release shipped until
`curl -o /dev/null -w '%{http_code}' https://registry.npmjs.org/ceulen/-/ceulen-<ver>.tgz`
returns 200. Then run the install smoke test — `scripts/smoke-install.sh <ver>
[--require <path>]... [--forbid <path>]...` — which installs into a temporary
directory and makes EVERY assertion fatal: npm's own exit status (captured
without a pipe), the installed `package.json` version against the version you
asked for, each `--require` path present, and each `--forbid` path absent.
`--forbid` is the half that catches a deleted file coming back.

Do not hand-roll this check. Doing so has produced exit codes that meant
nothing more than once: `$?` captured after `npm install … | tail -2` reports
`tail`, and a `node -e` that prints results without calling `process.exit`
always exits 0 — so "PAYLOAD OK" appeared while missing files were only
printed.

Its contract test is `extensions/lib/test/smoke-install.test.sh` (7 cases:
real payload, missing `--require`, violated `--forbid`, install failure,
`--expect-version` mismatch, usage error, and that the report names the
version). That test is deliberately NOT in `npm test` — it needs the registry,
while the rest of the suite is offline (`audit-attestations.test.sh` points
`AUDIT_REGISTRY` at a local fake server; `check-provenance-fixtures.test.sh`
makes no network calls). Run it as part of the release flow, after the tarball
resolves.

When reporting any of those checks, read the tool's OWN exit status: `… | tail`
and `… | grep` report the LAST command's status, so `sh script.sh 2>&1 | tail -6`
followed by `$?` says nothing about the script. Redirect to a file and read it
(`sh script.sh > out 2>&1; rc=$?`), or use `set -o pipefail`. This repo has made
that mistake repeatedly; a success claim is only as good as the exit code behind
it. Sanity-check a pass against a known failure (the same script pointed at an
unreachable registry must exit non-zero), so "0" is not vacuous.

## Central config panel (config module)

The `config` module owns `/config` — a central settings panel rendered from
pi core settings + per-module contributions on top of `extensions/lib/panel.ts`,
categorized under OMP's settings taxonomy: **Appearance · Model · Interaction ·
Context · Files · Shell · Tools · Tasks · Providers · Plugins** (Memory is
omitted — pi exposes no writable memory settings; empty tabs don't render).
`/settings` is a Pi builtin; an extension command with that name is skipped in
autocomplete and renamed (`/settings:1`), never an override — `/config` is
unused by pi core.

Mechanism (registry + loader):

- `extensions/lib/registry.ts` owns `MODULES` (`{ name, load, config? }`);
  `extensions/index.ts` imports it and, for each enabled module, builds a
  `configContribs` map of `() => ModuleConfig` factories — each closing over
  THAT module's *guarded* `pi` (a save that re-registers a provider, e.g.
  router's, stays the owner's claim). The map is passed to every module factory
  as a second arg (`ModuleLoadDeps`); only the config module reads it.
- A contribution is `{ groups: () => PanelGroup[], save(editedKeys, ctx) }`.
  Row keys MUST be prefixed `<module>.` — `save()` receives the set of edited
  keys and no-ops unless one of its own is present.
- Row contract beyond `key/label/kind/value/set` (all optional, `row()` opts):
  `description` (one-liner in the panel's fixed 3-row footer), `warning`
  (caveat rendered warning-styled above the description + a ⚠ glyph on the
  row; reserve for real risk — reload requirements, env precedence), `values`
  (closed set: Enter opens the selection submenu, no free-text editing),
  `menu` (dynamic option provider — themes, models; overrides `values` for the
  submenu and is called LAZILY at open time), `preview` (live-preview hook
  fired per highlighted option while the submenu is open) + `previewCancel`
  (fired once on Esc so the row undoes its live preview — the row owns the
  restore; `set` owns the committed effect),
  `defaultValue` (values differing from it render warning-styled),
  `completions` (inline suggestion picker for comma-separated free text),
  `mask` (secret row: value renders `••••` in the panel AND the `/config show`
  summary (config/index.ts masks in summaryLines; panel.ts:369 only blanks it
  for search filterText) — edit starts EMPTY, never prefills the secret,
  empty submit is a no-op).
  `ModuleEntry.describe` gives the module one-liner used by `/ceulen` status.
- Panel layout (v4, fullscreen BOXED frame + OMP's tab → section → rows
  hierarchy):
  the panel opens as a 100%×100% top-left OVERLAY (`ctx.ui.custom` with
  `{ overlay: true, overlayOptions: … }`) and renders a fixed-chrome frame
  exactly `max(14, getHeight())` rows tall — rounded top border with the title
  inset (`╭─ Title ─╮`) → boxed tab row → tee divider (`├──┤`) → boxed body →
  boxed description area → tee divider → boxed pinned key-hint footer →
  rounded bottom border (`╰──╯`); every content row is `│ … │` (OMP's
  overlay-box). `ConfigPanelModel.getHeight` reads `process.stdout.rows`
  (40 fallback; tests inject a constant). The body absorbs the remaining height
  (window budget derives from it — no fixed row cap); `FRAME_ROWS = 7 +
  DESC_ROWS` chrome rows. Adjacent `PanelGroup`s sharing a `tab` key merge into
  ONE tab (the tab chip shows the tab name + first icon); each group's `label`
  renders BOTH as a left-sidebar SECTION entry and as an in-pane underlined
  heading above its rows (OMP renders both). The sidebar width is PINNED across
  every tab (`min(22, longest section label) + 4`) so the `│` rail never jumps
  between tabs; it shows on any tab with sections and hides when the rows pane
  falls below 60 columns (OMP's threshold) — headings remain. Tabs show
  per-tab icons (`PanelGroup.icon`).
  `←/→`/`Tab`/`Shift+Tab` switch tabs (WRAPPING ring, OMP's TabBar) and use
  `matchesKey` from pi-tui — never raw byte compares (SS3 `\u001bOD` and kitty
  CSI-u otherwise break `←`). `PageUp`/`PageDown` jump sections (wrap; with one
  section they page through rows). The ACTIVE tab renders ` icon Label ` in
  `selectedBg`/bold-accent; on overflow, inactive tabs collapse to icon-only
  starting with those FARTHEST from the active one (OMP's TabBar) — the active
  tab keeps its full label. Rows OUTSIDE the active section get a dim wash
  (headings included). Each
  tab remembers its own selection; ↑/↓ is clamped to the tab. Fixed-height
  description area (3 rows: ⚠ warning, then description; hidden while the
  active tab is empty), type-to-search fuzzy filter across ALL tabs (flat
  match list; `←/→` jumps between matching categories; `Esc` clears first,
  snapping the tab to the selected row, a second `Esc` closes). The footer
  hint is PINNED as the frame's last content row and follows the mode
  (browse / filter / prompt / completions-edit / menu), with the dirty marker
  right-aligned on the same line; hints render `key` in accent + meaning in
  dim. The BROWSE hint derives from the active tab's row kinds: `Enter toggle`
  for toggle-only tabs, `Enter choose` when every actionable row is a
  toggle/enum/menu, `Enter change` otherwise, no Enter pair for info-only
  tabs, and no section jump with fewer than 2 sections (OMP's plugins tab
  shows different guidance than its setting tabs for the same reason).
  Row colors (OMP's settings-list theme): selected → accent; changed vs
  `defaultValue` → `warning` (label and value; on a selected+changed row the
  label stays accent, the value warns).
- Selection submenu (OMP's select submenu): Enter on a row with `values` or
  `menu` opens an in-frame option list — the row's label as an accent-bold
  heading, the highlighted option (`›` + text), per-option `description` in
  dim, `(current)` on the row's value, a `Type to search` line (live query
  with match count while typing). ↑/↓ browse (CLAMPED, no wrap), PageUp/Dn
  page, printable text filters option labels/values, ⌫ edits the query, Enter
  commits (the normal set + dirty + editedKeys path), Esc clears the query
  first and backs out on the second press. `preview` fires per highlighted
  option and `previewCancel` once on Esc — never on commit. The menu
  consumes every key while open (tabs can't switch beneath it), and the row
  stays selected so the fixed description area keeps rendering its
  description/warning (OMP keeps the setting context visible). An empty
  `menu()` falls back to the inline editor (string/number rows) or no-ops.
  The panel's own chrome follows a live preview for free: pi's theme object is
  a Proxy over a globalThis slot (`theme.js`), so every `theme.fg()` call reads
  the CURRENT theme — no refresh hook needed, the preview's `requestRender()`
  repaints with the new colors.
- Theme and Default-model rows upgrade to menus when the /config command
  supplies a `PiMenuLookup` built from its live `ExtensionContext`
  (`ctx.ui.getAllThemes/getTheme/setTheme`, `ctx.modelRegistry.getAvailable`):
  Theme previews via the Theme-INSTANCE form of `ctx.ui.setTheme` (live, no
  settings.json write) and commits via the NAME form (live + persist; the row
  also persists through the panel's own SettingsManager so the normal flush
  path stays authoritative). Default model renders/commits `provider/id`
  (`setDefaultModelAndProvider`); malformed values are ignored. Headless
  contexts (empty theme list, no model registry) fall back to plain text rows.
- Pi core settings are rows too (`extensions/modules/config/piSettings.ts`),
  backed by pi's OWN public `SettingsManager` (`SettingsManager.create(cwd,
  agentDir)`): typed getters give effective values (global ⊕ project), typed
  setters persist to the GLOBAL settings.json with pi's locking/atomicity, and
  `flush()` drains the write queue on save. Only settings WITH a typed setter
  are surfaced (`externalEditor`, `sessionDir`, `branchSummary.*`,
  `httpProxy` have none — they stay config-file-only). THE ONE SANCTIONED
  EXCEPTION is `defaultTools` (extensions/modules/config/defaultTools.ts):
  SettingsManager exposes `getDefaultTools()` but no setter, so the Tools →
  "Built-in tools" section renders one toggle per built-in tool (read, bash,
  powershell, edit, write, grep, find, ls + the built-in extension tools
  codemode, tool_search; stock four default-on) over a working Set, and the
  save path hand-writes the resolved absolute list into the GLOBAL
  settings.json with the shared atomic-write pattern — stock-equal lists
  DELETE the key (pi's reset semantics; an empty array would mean NO tools).
  The same save applies the delta to the live session via
  `applyToolSwitches`, so a toggle needs no /reload. A plain defaultTools
  list only replaces the BUILT-IN startup selection — extension tools with
  `defaultActive: true` self-activate regardless, so ceulen's tools are
  never touched. `STOCK_DEFAULT_TOOLS` replicates pi's unexported
  DEFAULT_TOOL_NAMES.
  Coverage is full stock-`/settings` parity plus the setter-only extras:
  per-model thinking overrides (one row per override — `pi.modelThinkingLevels.
  <provider/id>` — plus an **Add model override** menu row; the clear option
  reverts to the default), Fullscreen wheel scrolling, the extra
  resource-dir lists (extensions/skills/prompts/themes), and pi 1.6.1's four
  transcript notice toggles — `pi.notices.{cacheMisses,cacheWarming,
  compactionCosts,reasoningDrops}`, Model → Efficiency, each writing ONLY its
  own key through `setNotice(key, …)` (they replace the deleted
  `pi.showCacheMissNotices` single row). Friendly choice forms
  mirror stock (`30 sec`…`disabled`, `Ask`/`Always trust`/`Never trust`, the
  padding/autocomplete/image-width sets, per-level thinking descriptions) —
  those constants are replicated locally because pi does not export them from
  its package root. OMP taxonomy holds: Providers · Protocol/Timeouts/Privacy,
  Tasks · Commands & Skills, Tools · Extensions, Context · Prompt templates.
- The panel kernel supports dynamic row sets via `ConfigPanelOpts
  .rebuildOnCommit` (`ConfigPanelModel.rebuild`): after any committed edit
  (toggle, menu pick, inline submit) the groups are rebuilt from `build` and
  swapped in — that is how per-model override rows appear/disappear on commit.
  `/config` turns it on; static row sets leave it off.
- `/config` builds the panel per open: pi-settings groups + every contributing
  module's groups (functional rows only — no Enable/tool toggle rows; modules
  without a contribution render nothing) + plugins, sorted by `PI_TAB_ORDER`.
  On save it flushes the pi SettingsManager, saves plugins, then runs each
  contribution's `save()` in its own try/catch — one failure never blocks the
  others. The BUILD path is isolated the same way: each contribution's
  `groups()`, the pi-settings build and the plugins build run inside a local
  `safe(name, build)` in `assemble()`, so one throwing section (a module reading
  settings it cannot parse, a pi API it has not caught up with) costs only its
  own rows instead of the whole panel; the failures are disclosed as one
  trailing `Failed sections` group (`config-error.<name>` info rows carrying the
  message label + error text — no `tab`, so it becomes its own tab sorted last).
  The contribution FACTORY call is guarded too, one scope up: a factory that
  throws builds no contribution and its message is collected in a
  `factoryFailures` array seeded into `assemble()`'s `failed` list — a factory
  runs outside `assemble()` (and `assemble()` must stay rebuildable), so a
  plain `safe()` call cannot cover it. `rebuildOnCommit` rebuilds inherit both
  guards. Failed sections render no rows, so their keys can never be edited and
  the save path needs no change.

Plugins group (`extensions/modules/config/plugins.ts`) — Pi-package on/off,
the "whole PI plugins" tab. Pi stores installed packages in the `packages`
array of settings.json; the load contract (Pi's `package-manager.js`
RESOURCE_TYPES / applyPackageFilter) is: string entry = load everything;
object with ALL FOUR resource arrays empty = "Empty array explicitly disables
all resources of this type" (the off form); patterns or partial empty arrays =
granular `pi config` setup; `autoload: false` = project filter delta. The
group renders one toggle row per package (project entries first, then global
— each row writes back to the file it came from), classifies filtered/delta
entries as read-only `info` rows ("custom filters"), and `/config show` lists
the same set. `flipPackage` encodes the string ⇄ all-empty-array forms.
Scope: global agent-dir file always; project `.pi/settings.json` only when
trusted (untrusted packages never load, so they must not show as active).
- `writeDisabled`/`readDisabled` resolve through ONE `disabledSource()`
  (trusted project `.pi/settings.json` when it carries a `ceulen` section,
  else the agent-dir file) so a toggle can never be shadowed by a higher-
  precedence layer. The project-file case is disclosed in the group label and
  the save notify.

Contributions today: **router** (`router.baseUrl`, `router.enableReasoning` —
save re-registers the provider, force-refreshes the catalog, revalidates the
active model; **Providers** tab, `Router` section) and **ponytail**
(`ponytail.defaultMode`, `ponytail.quietStartup` —
writes its own `~/.config/ponytail/config.json`; applies next session;
**Tasks** tab, `Ponytail` section) and **munin** (`munin.project`,
`munin.baseUrl`, `munin.apiKey` (masked, gitignore warning) — writes the
PROJECT `.pi/settings.json` `munin` section, effective immediately (config is
read per tool call, no reload); **Memory** tab, `Munin` section) and
**advisor** (`advisor.enabled`, `advisor.model`, `advisor.thinking`,
`advisor.fallbacks`, `advisor.watch.{minToolCalls,immuneTurns}` — writes the
GLOBAL `advisor` section (legacy `pi-advisor` migrated on first save), applied
live through the module bridge; **Model** tab, `Advisor` section) and
**classifier** (`classifier.model`, `classifier.permission.*`; **Model** tab,
`Classifier (Jev)` section) and **subagent** (`subagent.routing.{mode,model,
threshold}`, `subagent.roles.{fast,coder,smart}` (diff-based — pristine
defaults never written; clear-to-empty deletes = default restored),
`subagent.{idle,hard}TimeoutMins` — writes the GLOBAL `subagent` section,
applied live (settings read per execute()); **Tasks** tab, `Subagents`
section) and **steering** (`steering.{firstToolHints,selectionGuidance,
superpower,superpowerPrompt,strictSerena,stripReasoning,thinkTool}` —
writes the GLOBAL `steering` section, read per turn so saves apply live;
**Model** tab, `Steering` section) and **repair** (`repair.{arguments,
editRetry,guards,autoGenGuard,autoBg,autoBgSecs,persistentBash}` — writes the
GLOBAL `repair` section;
first three apply next turn, the bash pair binds at load = next session,
disclosed by row warning + save notify; **Tools** tab, `Repair` section) and
**zai** (`zai.{baseUrl,speed,signing,minIntervalMs}` — writes the GLOBAL
`zai` section; baseUrl save live-re-registers the provider, the rest read
per request; **Providers** tab, `Z.AI (Anthropic)` section) and
**plan** (`plan.{savePlans,plansDir,planModel,planThinking,autoApprove}` —
writes the GLOBAL `plan` section, read per event so saves apply live;
**Tasks** tab, `Plan mode` section) and **web** (`web.{searxng.baseUrl,
brave.apiKey, firecrawl.*, crawl4ai.*, gemini.cookie, gemini.proxy,
image.zaiKey, image.customUrl, image.customKey, image.dailyCap, chat.baseUrl,
chat.apiKey}` — NON-SECRET rows (URLs, timeouts, caps) write the GLOBAL `web`
section, read per tool call so saves apply live; the two timeout rows are a
closed set; **Tools** tab, `Web` section 🌍). **SECRETS NEVER LAND IN
settings.json**: secret rows (brave/firecrawl/crawl4ai/gemini/zai/custom/chat
keys + cookies) persist to `<agentDir>/.env.local` (0600, `writeSecretEnvs` in
extensions/lib/env.ts) and resolve through the env layer, which already wins
over settings at read time — the effective value is unchanged. a2a gateway
tokens follow the same rule (`A2A_GATEWAY_TOKEN`, `A2A_GATEWAY_<KEY>_TOKEN` /
`_UPSTREAM_TOKEN` per gateway; the loader falls back to those env names).
`migrateSecretsFromSettings` (bundle session_start) moves any pre-fix
plaintext secrets out of settings.json into .env.local once, idempotently.
Router's API key already lived only in auth.json — that contract is now repo-
wide: settings.json carries URLs and switches, never credentials). A module
without a contribution factory (serena, fff, rtk, usage, …) has NO /config
presence — there are no synthesized Enable-only sections and no per-module
kill-switch rows (the `ceulen.disabled` settings key is the only off-switch).
The Built-in tools section (defaultTools.ts) offers 9 rows — `tool_search` is
deliberately ABSENT: the bundle entry re-activates it every session_start
whenever a deferred tier exists (ceulen owns the switch, the
MCP-activates-codemode precedent), so a toggle would be silently overridden.
**composer** (bundle-level, not a module contribution): Pi-package
enable/disable, see above.

Adding a contribution (the ONLY supported mechanism — there is no
`describeConfig()`; the loader wires this one):

1. Export a factory from the module: `export function myConfig(pi: ExtensionAPI): ModuleConfig`
   returning `{ groups: () => PanelGroup[]; save: (edited: Set<string>, ctx) => Promise<void> }`.
2. List it on the module's MODULES entry in `extensions/lib/registry.ts`:
   `{ name: "mymod", load: myModule, config: myConfig }`.

The loader calls the factory per `/config` open with the module's OWN guarded
`pi`, and only when the module is enabled. `save()` must no-op unless one of
its `<module>.`-prefixed keys is in `edited`. No config-module change is needed.
Usage has no writable settings and contributes nothing.
