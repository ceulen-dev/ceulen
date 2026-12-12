# Ceulen

**The Pi coding agent, fully dressed.**

One extension bundle that turns [Pi](https://github.com/earendil-works/pi) into a fully equipped coding agent: a router provider, a second-model reviewer, long-term memory, subagent delegation with multi-session repo safety, usage display, themes, and a central settings panel — one install, one command surface, most modules individually switchable.

Named for Ludolph van Ceulen, who computed π to 35 digits — they're carved on his tombstone.

## Install

```sh
pi install npm:ceulen
```

Add `-l` to install into the current project instead of your user scope. Update with `pi update --extensions`. Then start Pi in your project — the modules load automatically.

## Quick start

```sh
/config                  # one panel for pi core + every ceulen module
/ceulen                  # which modules are active
```

Most modules work out of the box. Two need credentials; one is optionally configured:

- **router** — set `router.baseUrl` (via `/config` → Providers, or `ROUTER_BASE_URL` env), then `/login router`.
- **munin** — set project + API key via `/config` → Memory (saved to `<repo>/.pi/settings.json`).
- **web** — optional: set search/extract backends via `/config` → Tools → Web (SearXNG/Brave/Firecrawl/Crawl4AI). Works with only one backend configured; `web_status` reports what is ready.

## Modules

### router — any OpenAI-compatible router as a Pi provider

Use 9router, OmniRoute, yardmaster, or any OpenAI-compatible endpoint as a normal Pi provider: models appear in `/model`, chat goes through `/v1/chat/completions`.

- Config: `/config` → Providers (base URL + thinking levels; a save re-registers and refreshes live)
- Auth: `/login router` or `ROUTER_API_KEY` env
- Commands: `/router-status`, `/router-model`

If the router serves System One decision models (yardmaster's `GET /v1/systemone/models`), they're listed as classifier models for the `classify` tool — never mixed into the chat picker.

### classifier — decision models (Jev) for typed answers

The `classify` tool (deferred — load via `tool_search`) asks a System One decision model typed questions (yes-probability, multiple choice with confidence, scored position) and gets calibrated answers instead of prose — useful for routing, verification, and gating decisions inside scripts and codemode.

It also audits bash commands (reversible? serves the task?) to `~/.pi/agent/classifier.log`. This is **observation only** — it never blocks or approves anything.

- Config: `/config` → Model → Classifier (Jev)
- Needs the router module configured

### advisor — a second pair of eyes

After each turn with real work, a separate reviewer model reads the transcript and may raise **one** note — `nit` (consider), `concern` (address or justify), `blocker` (fix first) — or stay silent. A dedupe/rate-limit guard keeps it quiet; the reviewer never uses your primary model.

- Tool: `advisor` — consult the reviewer on demand
- Config: `/config` → Model → Advisor (reviewer model, fallback chain, watch knobs — applies live)
- Commands: `/advisor [model[, model…]|models|on|off|status]`
- Turn it off: clear the Primary model row

### usage — subscription usage in the footer

A status footer with provider usage: 5-hour / weekly / monthly windows, credits, and a generation-rate indicator. `/usage` for detail, `/context` for a context-window breakdown. Supports openai-codex, opencode-go, z.ai, Command Code, and router/yardmaster (needs a key with usage permission).

### composer — a proper input editor

Pick the input editor's look from `/config` → Appearance → Composer Shape: Status Band (default), Rounded Box, Claude Code, Pi, Borderless, and more — with live preview while you browse. Status-bearing shapes show model, directory, git branch + working-tree state, generation rate, and context usage in one strip. Always on.

### munin — long-term memory

`munin_search` / `munin_get` / `munin_store` (active when configured) plus `munin_list` / `munin_recent` / `munin_share` / `munin_delete` / `munin_capabilities` (deferred), along with a memory protocol that teaches the agent when to search and what's worth storing. `/munin-status` shows where each config field comes from (never the key itself).

- Config: `/config` → Memory — **project-level** (`<repo>/.pi/settings.json`; add it to `.gitignore`). Read only when the project is trusted; `MUNIN_*` env vars override.

### ponytail — lazy-senior-dev mode

`/ponytail off|lite|full|ultra` switches an over-engineering discipline: simplest solution that works, stdlib first, no speculative abstraction. Ships the `ponytail`, `ponytail-help`, `ponytail-review`, `ponytail-audit`, `ponytail-debt`, and `ponytail-gain` skills. Deactivate with `stop ponytail`.

### subagent — delegate work, safely

One `subagent` tool fans work out to specialized agents — `scout` (recon), `tester`, `worker`, `planner`, `reviewer` — in three modes: single, parallel (up to 8 tasks), or chained pipelines. Background tasks report liveness (`operation:"status"/"wait"/"cancel"`); when Pi runs inside herdr or rex, tasks can delegate to visible interactive panes (monitored via the `herdr` tool, active only inside multiplexers). Model tier and thinking effort are routed per task by the classifier module; `/subagent` manages roles, `/agent` inspects threads.

Two commands share ONE Git scope (`/diff [--base <ref>] [-- <path>]`):

- `/diff` — a scrollable view of the working tree (staged / unstaged / untracked), no model involved. Binary, symlinked, oversized and credential-like entries are named with the reason instead of inlined; `--base <ref>` compares against the ref's merge base instead of HEAD.
- `/review` — the same scope handed to the bundled `reviewer` agent as a lean read-only SDK child (`read`/`grep`/`find`/`ls` only, no inherited extensions, no worktree merge, no bash even if a local reviewer override asks). Findings come back severity-sorted (critical → high → medium → low) with file:line evidence. A malformed response or a failed child says **Review failed**, never "no findings"; a scope that changed mid-review is labelled stale. 10-minute wall deadline, cancellable, honoured at the existing inactivity settings. **`/review` sends the selected code to your reviewer model provider** — it is not a data-loss-prevention boundary (credential-like paths are withheld, everything else is sent).

Both are read-only: they never touch the index, refs, or working tree. Not a replacement for the standalone `pi-review` extension — remove that one when this module is enabled (the conflict guard refuses duplicate commands).

Multi-session repo safety (isolated children never clobber you or each other):

- **Worktree sandbox** — `sandbox:"worktree"` runs the child in a copy-on-write clone of your working tree (macOS `clonefile` — near-zero time and disk; carries your uncommitted changes, `node_modules`, and `.env` for free), falling back to a detached git worktree elsewhere. The child's changes come back as a patch; `merge:"3way"` applies it to your checkout with conflicts **reported, never silently resolved**.
- **Baseline carry** — on the worktree fallback the parent's uncommitted state is composed as pure reads (`git diff`/`--no-index`) and seeded into the sandbox, so children never work a stale tree and patches merge cleanly.
- **`.worktreeinclude`** — gitignore-style file listing copied into fresh worktrees (env files, configs).
- **Repo lock + GC** — parent-mutating git operations serialize per repo (no `index.lock` races between parallel children); crashed runs' sandboxes are swept on session start. `/subagent worktrees [clean]` lists or forces the sweep.
- **Write freshness guard** (repair module) — a `write` to a file another session changed since you last read it fails with a re-read-first error instead of clobbering.
- **Conflict footer** (repair module) — full-file reads surface unresolved `<<<<<<<` conflict markers automatically.

Config: `/config` → Tasks → Subagents (model pools, routing, timeouts).

### repair — tool-call hardening

Wraps the built-in read/write/edit/grep/find/ls/bash once each: schema argument repair, edit-mismatch trim-tolerant retry with `apply_patch` escalation, destructive-bash + guessed-path guards, and read path suffixes — `file.ts:50`, `:50-200`, `:50+150`, `:-60` (tail), comma-joined ranges, `:raw`, and `:conflicts` (list merge-conflict blocks). Registers `apply_patch` (Codex-style V4D diffs) and `str_replace_editor` (deferred) as standalone tools. `/repair` reports live status; config in `/config` → Tools → Repair.

`/rewind` (opt-in: **Rewind journal**, off by default) restores ONE file from this session's `write` / `edit` / single-file `apply_patch` history. It journals the newest 20 eligible mutations **in memory only** — a resumed session has no restore history. Every restore re-validates from scratch (same session + worktree, unchanged `HEAD` and index entry, still a regular non-symlinked file whose bytes still match what the edit left behind) and refuses with **zero changes** on any drift, pointing you at `/diff`. It never stages, resets, or creates directories; it never journals `.git`, gitignored, credential-like, symlinked, hard-linked, binary or oversized paths. Bash, Serena, `str_replace_editor`, multi-file patches, deletes and renames stay Git's job. Conversations are `/tree`; this is file-only.

### steering — model-family guidance

Provider-agnostic deepseek/glm family detection with first-tool hints, reasoning stripping, error categorization + recovery hints, and the ds-anchor two-phase bootstrap for DeepSeek minimal mode. `/steering` shows status; config in `/config` → Model → Steering.

### zai — Z.AI provider (GLM)

Registers a `zai-anthropic` provider serving GLM through Z.ai's Anthropic endpoint: explicit prompt caching, `speed:"fast"` serving tier, effort-based reasoning, a cross-process rate-limit throttle, and optional ZCode request signing. `/zai` = status; config in `/config` → Providers.

### ux — anti-slop UI discipline

`/ux off|lite|strict` (default `off` — opt-in via `/ux` or `/config` → Appearance → UX discipline) injects a UI design method (tokens only, full interaction states, no AI-slop tells) for UI work; `strict` blocks handoff until the deterministic `ux_audit` tool passes (APCA contrast, token, and state gates — no model needed). Ships the `ux-design`, `ux-capture`, `ux-presets`, and `ux-routing` skills. Deactivate with `stop ux`.

### plan — read-only plan mode

`/plan` (or `--plan`, `ctrl+alt+p`) switches a read-only planning mode: research tools and read-only bash run untouched, file mutators hard-block, unknown commands ask first. The agent produces a reviewable plan via `write_plan` (active only while in plan mode) and can resolve ambiguities with `ask_user_question`; `/plan-approve current|new` executes it in this session or a fresh one. Commands: `/plan`, `/plan-approve`, `/plan-auto`, `/plan-model`, `/plan-thinking`. Plans land in `.pi/plans/` by default — **Save plans** in `/config` → Tasks → Plan mode decides which ones hit disk (`all` drafts, `approved` only finalized ones, `none` conversation-only).

### goal — autonomous goal loop

`/goal <objective>` starts a persistent multi-turn loop with configurable max-turn and token budgets, stalled-progress detection, and a live `goal` tool (active only while a goal is running) for recording milestones, checkpoints, and completion criteria. `/goal status|stop|pause|resume` controls the active goal; config in `/config` → Tasks → Goal.

### web — unified web tools

Direct tools: `web_search` (adaptive SearXNG → Brave → Firecrawl) and `web_extract`. Deferred tools (loaded on demand via `tool_search`): `web_map`, `web_crawl`, `web_screenshot`, `web_pdf`, `web_a11y` (rendered-page axe-core accessibility audit in local headless Chrome), `web_interact` (real headless-Chrome click/type/evaluate for verifying UI behaviour), `web_research` (Gemini web + Deep Research), `web_image`, `web_chat`, `read_pdf`, `web_status`. Backend-routing guidance is injected only while a web tool is active.

- Config: `/config` → Tools → **Web** — endpoints, keys, timeouts, Gemini cookie, image/chat providers. Non-secret config writes to the global `web` settings section; secrets persist to `~/.pi/agent/.env.local` (`0600`). `BRAVE_API_KEY`, `SEARXNG_BASE_URL`, `FIRECRAWL_*`, `CRAWL4AI_*`, `GEMINI_WEB_*`, `ZAI_API_KEY`, `WEB_IMAGE_*`, `WEB_CHAT_*` env vars win at read time.
- Static extraction uses vendored readability/turndown (no extra install); `jsdom` and `gemini-reverse` are the module's runtime dependencies.

### a2a — Agent2Agent protocol

Talk to remote agents (Hermes, ADK, LangChain, CrewAI, any A2A peer): 7 outbound tools (`a2a_call` with async dispatch, `a2a_status`, `a2a_discover`, `a2a_list`, `a2a_history`, `a2a_orchestrate` fan-out, `a2a_peers`) and an opt-in inbound server that serves isolated child sessions. Discovery spans a local registry, mDNS, and a2a-switchboard gateways.

- Commands: `/a2a-help`, `/a2a-discover`, `/a2a-agents`, `/a2a-send`, `/a2a-broadcast`, `/a2a-status`, `/a2a-server`, `/a2a-peers`
- Config: `/config` → Tasks → A2A

### todo — phased task board

One `todo` tool tracks an ordered phase list with `blockedBy` edges, auto-start, and a live TUI HUD; `/todo` prints the board. Follows the batch contract (call it alongside real work, never alone).

### rules — sticky rules + rulebook

`<dir>/.pi/RULES.md` files (walking to repo root, plus a user-level file) inject sticky rules into every request; `## name` sections with a `description:` line become an on-demand rulebook served by the `rule_get` tool. Edits apply without `/reload`; `/rules` = status.

### gh — GitHub (read-only)

One `github` tool over the `gh` CLI: `repo_view`, `file_read`, `pr_view`, `pr_diff`, issue/PR/code/commit/repo search with date qualifiers, and `run_watch` for Actions runs with failed-job log tails. Zero npm deps; fails open when `gh` is absent. Mutating flows stay with bash `gh` — which keeps the tool auto-allowed in plan mode.

### sg — AST structural search & rewrite (ast-grep)

Deferred `ast_grep` and `ast_edit` tools wrapping the `ast-grep` / `sg` CLI for syntax-aware structural search and workspace-contained dry-run/apply rewrites across supported languages. Fails open when `ast-grep` is not installed.

### jfind — semantic code search

Deferred `jfind` tool combining a fast lexical prior with a System One judge cascade to answer conceptual code-search queries ("where is X handled?", "how does Y flow?") when exact symbol names aren't known.

### shells — managed background shells

Deferred `shell` tool for starting, reading output from, sending input to, listing, and stopping long-running background processes (dev servers, file watchers, test daemons) cleanly scoped to the session lifecycle.

### attachments — paste files into prompts

Pasting file paths (or big text) collapses to `[[attach:name]]` tokens with a tray widget; on submit they become real image parts, path chips, or inline file blocks. `alt+shift+v` pastes clipboard file references. Config: `/config` → Files → Attachments.

### cron — scheduled jobs

The `cron` tool + `/cron` manage recurring prompts in `<agentDir>/cron/jobs.json` (vixie-cron schedules, hand-rolled matcher — zero deps). Jobs fire as follow-up turns; pinned jobs run headless in their own Pi process. `/cron test` previews fire times; config in `/config` → Tasks → Cron.

### permission — config-driven tool permissions

Opt-in `permission` settings section: allow/ask/deny rules per tool with wildcards (covering built-in tools plus `apply_patch`, `str_replace_editor`, and `shell`), an `external_directory` deny boundary (symlink-canonicalized), and a doom-loop guard on repeated identical calls. No section = no opinion. Headless asks fail closed; `--yolo`/`--auto` auto-approve.

### serena / fff / rtk — code navigation & search (bundled tools)

- **serena** — semantic code tools (find symbol, references, rename, diagnostics) via a persistent language-server worker; `/serena-dashboard`, `/serena-restart`
- **fff** — fast fuzzy file/content search (`ffgrep`, `fffind`, `resolve_file`) feeding the built-in grep/find experience and `@`-mention completions; `/fff-mode`, `/fff-health`, `/fff-rescan`
- **rtk** — rewrites shell commands through RTK only where RTK supports them (git, ls, rg, test runners); chains, redirects, and inline scripts pass through byte-identical (`/rtk status`, `/config` → Shell → RTK, `RTK_DISABLED=1` to bypass)

### notify — desktop pings

The `notify` tool (manual ping, osascript / notify-send / terminal bell) plus two opt-in automatic signals in `/config` → Interaction → Notifications: **Notify when input is needed** (the agent has been blocked on a prompt for more than 2 s) and **Notify when work finishes** (a run of 15 s or more ends and nothing is queued behind it). Both are off by default, read per event (no `/reload`), and carry **static text only** — never prompt titles, tool text, or paths. Aborted and failed runs never ping, and command dialogs you opened yourself (`/config`, `/diff`, `/rewind`) are ignored.

### btw — side questions that don't touch the conversation

`/btw <question>` asks the current model one tool-free question about the conversation so far; the answer prints as a `ceulen-btw` entry and **never enters the main model's context**. (In `pi -p` text mode pi also reprints the previous turn's answer after every command — that trailing line is pi's own print-mode epilogue, not a second `/btw` answer; `--mode json` is the clean channel.) Bare `/btw` recalls the last answer on the branch (no model call), `/btw cancel` aborts the in-flight one. The transcript excerpt keeps only visible user/assistant text (no tool calls/results, images, thinking, or earlier btw answers) and is clipped to 16 KiB from the end. The excerpt goes to your current model provider — not private from it or from a session export. Unlike `/advisor` (which exists to steer the main session), `/btw` is direct Q&A for you. Remove a standalone `pi-plan` (it ships its own `/btw`) when this module is enabled.

### config — the settings panel

`/config` opens one fullscreen panel covering **pi core settings and every ceulen module**, organized in 11 tabs (`Appearance · Model · Interaction · Memory · Context · Files · Shell · Tools · Tasks · Providers · Plugins`).

- Theme and composer changes preview live while you browse; pi built-in tool toggles apply immediately
- Pressing `Esc` discards uncommitted edits cleanly; pressing `Ctrl+S` (or confirming save) persists changes
- Type any text to fuzzy-search every tab
- Non-TUI contexts get a text summary: `/config show`

## Themes

104 themes ship with the package — select them in Pi's `/theme` picker or `/config` (Appearance → Theme; previews live). Includes the Ayu/Catppuccin ports and the 100-theme oh-my-pi collection.

## Turning modules off

```json
{ "ceulen": { "disabled": ["munin", "ponytail", "ux"] } }
```

In `~/.pi/agent/settings.json` or a trusted project's `.pi/settings.json` — a settings-only escape hatch for a broken module (no UI). `/ceulen` lists what's active. Disabled modules register nothing.

The core set — `router`, `usage`, `classifier`, `composer`, `advisor`, and the `/config` panel itself — is always on and never appears in the kill-switch list.

**Tool loading:** Ceulen activates `tool_search` so the model can load deferred tools on demand. For a known tool such as `classify`, `str_replace_editor`, `web_screenshot`, or `web_interact`, search its exact name with `limit: 1`. Core workflow tools such as `apply_patch`, `subagent`, `github`, `ux_audit`, and Serena navigation stay direct when enabled; situational tools (`herdr`, `munin_search`/`munin_get`/`munin_store`, `write_plan`, `goal`) activate automatically when their feature is configured or active. Deferring `classify` does not affect internal classifier routing. See [`extensions/lib/registry.ts`](extensions/lib/registry.ts) for the full deferred list.

## License

MIT
