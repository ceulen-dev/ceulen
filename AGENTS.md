# AGENTS.md — ceulen

Agent-facing guide to this repo. Detailed per-module design notes live in [`docs/modules.md`](docs/modules.md) and [`docs/config-panel.md`](docs/config-panel.md) (excluded from npm publishes) so this root guide stays compact and loads without truncation.

## What ceulen is

One **Pi bundle extension** (npm: `ceulen`): a single install whose feature modules are loaded by one entry (`ceulen.disabled` is a settings-only escape hatch; cold tools are `deferred` so `tool_search` loads them on demand). Users install with `pi install npm:ceulen` — never `npm install -g`. Every module registers only through Pi's public extension API (peer dep `@earendil-works/pi-coding-agent >=0.99.1 <1.9.0`), so upstream Pi upgrades stay drop-in.

## Layout

```
extensions/
  index.ts               bundle entry: prototype-safe Proxy conflict guard, deferred-exposure
                         injection, /ceulen command, module load loop
  lib/                   shared core primitives (zero-dep):
                         - settings-io.ts: agentDirs/primaryAgentDir, mtime-cached readJsonObject,
                           canonical fail-closed isProjectTrusted, atomicWriteFile/atomicWriteJson,
                           mutateSettingsFile (refuses to clobber corrupt JSON)
                         - registry.ts: MODULES list + deferredTools tiers + kill-switch read +
                           lazy dynamic configPanel loaders
                         - tool-tiers.ts: shared READ_ONLY / MUTATOR / DELEGATION tool sets
                           (consumed by both plan and subagent)
                         - child-session.ts: isChildSession + in-process childFactoryDepth guard
                         - real-path.ts: async/sync canonicalPathLoose + isInside containment check
                         - router-endpoint.ts: trust-gated router baseUrl resolver (mirrors router precedence for usage)
                         - env.ts: trust-gated .env ingestion + secret migration to .env.local
                         - panel.ts: fullscreen boxed /config panel kernel
  modules/<name>/        self-contained feature modules (index.ts, lib/, commands/, test/)
skills/                  skill directories shipped with the package (each module contributes ONLY
                         its own skill dirs via resources_discover so kill-switches gate skills)
themes/                  104 theme JSONs (declared via package.json pi.themes; validated by
                         scripts/validate-themes.mjs against pi's strict THEME_TOKENS schema)
scripts/                 test runner (run-tests.mjs), theme validator, provenance/smoke scripts
docs/                    extended developer docs (modules.md, config-panel.md; not published)
```

## Module conventions & invariants

- **Factory signature**: default-export `(pi: ExtensionAPI, deps?: ModuleLoadDeps) => void`. Public Pi extension API only.
- **Zero new runtime dependencies**: vendor small shared helpers under `extensions/lib/` (with `// ponytail: vendored from <pkg> <version>`). Sanctioned runtime dependency exceptions: `@ff-labs/fff-node` (`fff` native FFI engine) and `jsdom` + `gemini-reverse` + `axios` (`web`).
- **Load order matters** (`extensions/lib/registry.ts`): `router` loads before `usage`; `steering` stays the final `before_agent_start` composer; `config` loads last so it receives all enabled modules' config contribution factories.
- **Conflict guard**: all modules share one Pi extension host; `extensions/index.ts` wraps `pi` in a prototype-safe `Proxy` (`guarded()`) that rejects cross-module collisions on tools, commands, flags, shortcuts, providers, and renderers while allowing same-module re-registration (e.g., `router` live refresh). Settings keys are namespaced by module (`<module>.*`); cross-extension customTypes and User-Agent strings use `ceulen`.
- **Child-session guard**: in-process child sessions (`subagent` SDK children, `a2a` inbound dispatches) share the parent's Node process. Every module's `session_start`, `session_shutdown`, `model_select`, and module-scope timers/registries MUST check `isChildSession(ctx.sessionManager)` (and `isChildFactory` for factory-level timers) so children never clobber host state or leak timers.
- **Settings I/O & trust boundaries**:
  - Import `agentDirs`, `isProjectTrusted`, `readJsonObject`, `atomicWriteJson`, and `mutateSettingsFile` from `extensions/lib/settings-io.ts` (never import `registry.ts` from a module — breaks circular imports).
  - Never read `<cwd>/.pi/settings.json` or repo `.env*` unless `isProjectTrusted(cwd)` is true.
  - All JSON writes must use `atomicWriteJson` / `mutateSettingsFile` (`0o600`, PID+random temp file, refuses to overwrite corrupt JSON).
  - Workspace containment checks must use `canonicalPathLooseSync` + `isInside` from `extensions/lib/real-path.ts` (handles symlinks and legal `..foo` filenames).
- **Deferred & situational tools**:
  - Cold tools are listed in `ModuleEntry.deferredTools` (`extensions/lib/registry.ts`); the bundle injects `exposure: "deferred"` and activates `tool_search`. Keep first-step navigation, workflow completion, and `apply_patch` recovery direct (`registry.test.ts` and `order.test.ts` enforce tier parity).
  - Situational direct tools (`herdr`, `munin_search`/`munin_get`/`munin_store`, `write_plan`, `goal`) dynamically gate themselves via `pi.setActiveTools` when their feature is inactive/unconfigured and re-activate live when configured/entered.
- **Frozen `rtk` sibling exports**: `extensions/modules/rtk/{findFallback,version-gate,safe-rewrite}.js` have intentionally frozen export surfaces pinned by `rtk/test/index.test.js` (jiti reload staleness guard) — do not alter their exports.
- **Prompt-cache stability**: never inject per-turn mutable counters, timestamps, or budgets into `before_agent_start` system prompts (breaks provider prompt caching).

## Settings, core modules & secrets policy

- **Kill-switch**: `ceulen.disabled: string[]` in `~/.pi/agent/settings.json` (or trusted `<cwd>/.pi/settings.json`). Settings-only escape hatch; no Enable rows in `/config`. Legacy `"sub"` maps to `"usage"`.
- **Core modules** (`core: true`, cannot be disabled): `composer`, `advisor`, `router`, `classifier`, `usage`, `config`. (`ux` is non-core and defaults to `off`, opt-in via `/ux lite|strict` or `/config`.)
- **Secrets policy**: credentials NEVER persist in `settings.json`. Masked `/config` rows write to `<agentDir>/.env.local` (`0o600`, via `writeSecretEnvs` in `extensions/lib/env.ts`). `migrateSecretsFromSettings()` migrates legacy plaintext secrets on `session_start` (crash-safe: writes `.env.local` BEFORE scrubbing `settings.json`). `router`'s API key lives solely in `auth.json` (`/login router`).
- **`/config` contributions**: registered lazily in `extensions/lib/registry.ts` via async `config: async (pi) => (await import(...)).myConfig(pi)`. Factories run per `/config` open (never at startup or in child sessions), so Esc cleanly discards edits and failed sections isolate cleanly. See [`docs/config-panel.md`](docs/config-panel.md).

## Commands

- `npm install` — install dependencies
- `npm run typecheck` — `tsc --noEmit` across the entire repo (including all test suites)
- `npm test` — auto-discovers and runs all `extensions/**/*.test.{ts,js}` via `scripts/run-tests.mjs`, plus `scripts/validate-themes.mjs`, `extensions/lib/test/audit-attestations.test.sh`, `scripts/check-provenance-fixtures.sh`, and `extensions/lib/test/check-provenance-fixtures.test.sh`
- `npm run test:release` — registry smoke-install contract test (`extensions/lib/test/smoke-install.test.sh`, requires network)
- `npm pack --dry-run` — verify shipped files (excludes tests, `docs/`, `UPSTREAM`, and module dev scripts)

## Release & provenance flow

Bump `version` in `package.json` → commit → `git tag vX.Y.Z` → push → `gh release create vX.Y.Z`. The GitHub release triggers `.github/workflows/publish.yml` (which validates tag↔version parity, tarball cleanliness, publishes with `--provenance`, then verifies SLSA provenance and runs `scripts/smoke-install.sh`). CI (`.github/workflows/ci.yml`) runs typecheck, full tests, and pack check on Linux (Node 22 & 24) and macOS.

Provenance requires checking `attestations[].predicateType === "https://slsa.dev/provenance/v1"` on parsed JSON from `https://registry.npmjs.org/-/npm/v1/attestations/$PKG@$VER` (`scripts/verify-provenance.sh <ver>` for one release, `scripts/audit-attestations.sh` for history). Never substring-match with `grep` and never pipe before capturing exit status.

What a raw `grep -q 'https://slsa.dev/provenance/v1'` gets wrong, measured on five 200 bodies (rows 1-5 are extracted verbatim by `scripts/check-provenance-fixtures.sh`):

| # | body (exact fixture) | grep | correct |
|---|---|---|---|
| 1 | `{"attestations":[{"predicateType":"https://slsa.dev/provenance/v1"}]}` | match | pass |
| 2 | `{"error":"no https://slsa.dev/provenance/v1 here"}` | **match (false positive)** | fail |
| 3 | `{"attestations":[{"predicateType":"https://github.com/npm/attestation/x","description":"see https://slsa.dev/provenance/v1"}]}` | **match (false positive)** | fail |
| 4 | `{"attestations":[]}` | no match | fail |
| 5 | `{"ok":true}` | no match | fail |

## Deep-dive documentation

- [`docs/modules.md`](docs/modules.md) — detailed notes for every module (`classifier`, `advisor`, `munin`, `subagent`, `repair`, `plan`, `steering`, `zai`, `web`, `a2a`, `todo`, `serena`, `rules`, `gh`, `attachments`, `cron`, `goal`, `permission`, `shells`, `sg`, `jfind`, `notify`, `btw`, `rtk`, `usage`, `ponytail`, `ux`)
- [`docs/config-panel.md`](docs/config-panel.md) — `/config` panel kernel, tab taxonomy, pi-core settings bridge, plugin toggles, and contribution API
