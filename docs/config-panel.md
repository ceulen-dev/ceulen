# Central Config Panel (`/config`)

Architecture, rendering contract, and contribution registry for the `config` module (`extensions/modules/config/` + `extensions/lib/panel.ts`).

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

