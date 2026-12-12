import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_COMPACTION_SETTINGS, estimateTokens } from "@earendil-works/pi-coding-agent";

// ============================================================================
// /context — context-window breakdown (Claude Code / OMP style panel)
// ============================================================================

/** Formatting helpers for the /context panel (OMP house style: 5.3K, 21K, 1m). */
export function formatCtxTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/** OMP-style percentage: `<0.1%` for non-zero slivers, one decimal otherwise. */
export function formatCtxPercent(tokens: number, contextWindow: number): string {
  if (!(contextWindow > 0)) return "?";
  const pct = (tokens / contextWindow) * 100;
  if (pct > 0 && pct < 0.1) return "<0.1%";
  return `${pct.toFixed(1)}%`;
}

/** Waffle-chart glyphs, matching OMP's vocabulary. */
const WAFFLE_FILLED = "⛁";
const WAFFLE_MESSAGES = "⛃";
const WAFFLE_FREE = "⛶";
const WAFFLE_BUFFER = "⛝";

/** OMP grid geometry: 20×10 = 200 space-joined cells beside the legend. */
export const CTX_GRID_COLS = 20;
export const CTX_GRID_ROWS = 10;
export const CTX_GUTTER = "   ";

/** One planned cell: glyph + the ThemeColor (or "strong") to paint it with. */
export interface CtxCell {
  glyph: string;
  color: "accent" | "warning" | "success" | "userMessageText" | "customMessageLabel" | "dim";
}

/** OMP's category→color map (all tokens exist in pi's ThemeColor). */
const CTX_CATEGORY_STYLE: Record<string, { glyph: string; color: CtxCell["color"] }> = {
  "System prompt": { glyph: WAFFLE_FILLED, color: "accent" },
  "System tools": { glyph: WAFFLE_FILLED, color: "warning" },
  "System context": { glyph: WAFFLE_FILLED, color: "customMessageLabel" },
  Skills: { glyph: WAFFLE_FILLED, color: "success" },
  Messages: { glyph: WAFFLE_MESSAGES, color: "userMessageText" },
  "Free space": { glyph: WAFFLE_FREE, color: "dim" },
  "Autocompact buffer": { glyph: WAFFLE_BUFFER, color: "warning" },
};

/** OMP's cell planner over the disjoint categories: cells are allocated by
 *  share of the window, every nonzero category keeps at least one visible cell
 *  (visibility scaling — OMP's ratioCells has no lower share gate). Overflow
 *  trims from the largest category first, never below one cell; the remainder
 *  is painted free, then the autocompact buffer hatches the tail. Always
 *  exactly cols × rows cells. */
export function planCtxCells(
  categories: { label: string; tokens: number }[],
  contextWindow: number,
  cols = CTX_GRID_COLS,
  rows = CTX_GRID_ROWS,
): CtxCell[] {
  const cells = cols * rows;
  if (!(contextWindow > 0)) {
    return Array.from({ length: cells }, () => ({ glyph: WAFFLE_FREE, color: "dim" as const }));
  }
  const tokensPerCell = contextWindow / cells;
  const count = (tokens: number) => (tokens > 0 ? Math.max(1, Math.round(tokens / tokensPerCell)) : 0);
  const planned = categories.map((c) => ({ style: CTX_CATEGORY_STYLE[c.label] ?? { glyph: WAFFLE_FILLED, color: "accent" as const }, n: count(c.tokens) }));
  let used = planned.reduce((a, p) => a + p.n, 0);
  if (used > cells) {
    // Trim from the largest allocations first, preserving visibility for small ones.
    const order = [...planned].sort((a, b) => b.n - a.n);
    let overflow = used - cells;
    for (const p of order) {
      while (overflow > 0 && p.n > 1) {
        p.n -= 1;
        overflow -= 1;
      }
    }
    used = planned.reduce((a, p) => a + p.n, 0);
  }
  const freeCount = Math.max(0, cells - used);
  const out: CtxCell[] = [];
  for (const p of planned) for (let i = 0; i < p.n; i++) out.push({ glyph: p.style.glyph, color: p.style.color });
  for (let i = 0; i < freeCount; i++) out.push({ glyph: WAFFLE_FREE, color: "dim" });
  while (out.length < cells) out.push({ glyph: WAFFLE_FREE, color: "dim" });
  return out.slice(0, cells);
}

/** Styled legend runs (OMP's LegendPart shape): `s` is a ThemeColor, "strong"
 *  (bold), or undefined (plain). Plain data — the renderer applies the live
 *  theme at display time. */
export type CtxLegendPart = { t: string; s?: CtxCell["color"] | "muted" | "strong" };

/** Legend lines for the /context panel, mirroring OMP's buildLegendParts:
 *  model header, totals, then the per-category block and free/buffer rows. */
export function buildCtxLegend(b: ContextBreakdown): CtxLegendPart[][] {
  const k = formatCtxTokens;
  const pct = (n: number) => formatCtxPercent(n, b.contextWindow);
  const windowLabel = b.contextWindow > 0 ? k(b.contextWindow) : "?";
  const lines: CtxLegendPart[][] = [];
  if (b.modelName) lines.push([{ t: b.modelName, s: "strong" }, ...(b.contextWindow > 0 ? [{ t: ` (${windowLabel} context)`, s: "dim" as const }] : [])]);
  if (b.modelLabel) lines.push([{ t: `${b.modelLabel.split("/").pop()}${b.contextWindow > 0 ? `[${windowLabel}]` : ""}`, s: "muted" as const }]);
  const used = b.usedTokens ?? b.systemPrompt.total + b.tools.total + b.messages.total;
  lines.push([
    { t: k(used), s: "strong" },
    { t: `/${windowLabel} tokens`, s: "dim" },
    { t: ` (${formatCtxPercent(used, b.contextWindow)})`, s: "muted" as const },
  ]);
  lines.push([]);
  lines.push([{ t: "Estimated usage by category", s: "muted" as const }]);
  for (const c of b.categories) {
    const style = CTX_CATEGORY_STYLE[c.label];
    lines.push([
      { t: c.glyph, s: style?.color ?? "accent" },
      { t: ` ${c.label}: ` },
      { t: k(c.tokens), s: "strong" },
      { t: c.tokens === 1 ? " token " : " tokens ", s: "dim" },
      { t: `(${pct(c.tokens)})`, s: "dim" },
    ]);
  }
  return lines;
}

/** Token cost of one tool as the prompt carries it: description + JSON
 *  parameter schema + guidelines, chars/4 (same heuristic as estimateTokens). */
function toolTokens(t: { description: string; parameters: unknown; promptGuidelines?: string[] }): number {
  let chars = t.description.length + JSON.stringify(t.parameters ?? {}).length;
  if (t.promptGuidelines) chars += t.promptGuidelines.join("\n").length;
  return Math.ceil(chars / 4);
}

/** Short, readable source label: `sourceInfo.source` is a filesystem path for
 *  locally-linked packages and a package spec for installed ones — both reduce
 *  to the last segment (`../../pi-web` and `@bacnh85/pi-web` → `pi-web`),
 *  leaving built-in single-segment names untouched. */
export function shortSource(source: string): string {
  const parts = source.split("/").filter((p) => p && p !== "." && p !== "..");
  return parts[parts.length - 1] ?? source;
}

/** Parse `<name>…</name>` skill entries out of the skills prompt section. */
function countSkills(skillsSection: string): number {
  const matches = skillsSection.match(/<skill>[\s\S]*?<\/skill>/g);
  return matches ? matches.length : 0;
}

/** Effective compaction reserve for the active model: pi resolves
 *  `compaction.modelOverrides["provider/id"].reserveTokens` → `compaction.reserveTokens`
 *  → default 16384 (settings-manager getCompactionReserveTokens). Mirrors that
 *  order so the panel shows the number pi will actually use. */
export function resolveReserveTokens(settings: unknown, model?: { provider?: string; id?: string }): number {
  const compaction = (settings as { compaction?: { reserveTokens?: unknown; modelOverrides?: Record<string, unknown> } } | undefined)?.compaction;
  const override = model?.provider && model?.id
    ? (compaction?.modelOverrides?.[`${model.provider}/${model.id}`] as { reserveTokens?: unknown } | undefined)?.reserveTokens
    : undefined;
  for (const candidate of [override, compaction?.reserveTokens]) {
    if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0) return candidate;
  }
  return DEFAULT_COMPACTION_SETTINGS.reserveTokens;
}

export function readCompactionSettings(): unknown {
  try {
    const dir = process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), ".pi", "agent");
    return JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
  } catch {
    return undefined; // no settings file → defaults
  }
}

export interface ContextBreakdownInput {
  ctx: {
    getContextUsage(): { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
    getSystemPrompt(): string;
    sessionManager: { buildSessionProjection(): { messages: unknown[] } };
  };
  /** From pi.getAllTools() — command contexts do not expose it; the closure does. */
  allTools: { name: string; description: string; parameters: unknown; promptGuidelines?: string[]; sourceInfo: { source: string } }[];
  /** From pi.getActiveTools(). */
  activeTools: string[];
  model?: { provider?: string; id?: string; name?: string; maxTokens?: number; contextWindow?: number };
  /** Parsed ~/.pi/agent/settings.json — resolves the effective compaction reserve. */
  settings?: unknown;
}

export interface ContextBreakdown {
  contextWindow: number;
  usedTokens: number | null;
  percent: number | null;
  /** `provider/id` of the active model, for the header line. */
  modelLabel?: string;
  /** Human-readable model name, e.g. "GLM-5.3". */
  modelName?: string;
  systemPrompt: { total: number; sections: Record<string, number> };
  tools: { total: number; activeCount: number; registeredCount: number; deferred: { count: number; tokens: number }; bySource: Record<string, { tokens: number; count: number }> };
  /** Per-tool costs, descending — powers the "top tools" list. */
  toolCosts: { name: string; tokens: number; source: string }[];
  skills: { total: number; count: number };
  memoryFiles: { total: number; files: { name: string; tokens: number }[] };
  messages: { total: number; count: number };
  /** Disjoint category totals for the panel (no overlap, sum ≤ window):
   *  system prompt/context split out of the sections, plus tools, messages,
   *  autocompact buffer, free space. */
  categories: { label: string; tokens: number; glyph: string }[];
  /** Compaction reserve — pi triggers at `tokens > window - compaction`. A hard
   *  slice of the window (the "autocompact buffer" in Claude/OMP terms), NOT
   *  additive with free space. */
  reserved: { compaction: number };
  /** Window left before compaction triggers: `window - used - reserve`. */
  freeSpace: number;
  /** True when compaction is disabled in settings (reserve is not enforced). */
  compactionDisabled: boolean;
}

/** Build the full context-window breakdown for /context. Pure over ctx getters.
 *  Exported for tests. Token figures are chars/4 estimates except usedTokens,
 *  which is the authoritative ctx.getContextUsage() total when known. */
export function computeContextBreakdown(input: ContextBreakdownInput): ContextBreakdown {
  const { ctx, allTools, activeTools, model } = input;
  const usage = ctx.getContextUsage();
  const contextWindow = model?.contextWindow ?? usage?.contextWindow ?? 0;
  const usedTokens = usage?.tokens ?? null;
  const percent = usage?.percent ?? null;

  // System prompt: prefer the structured sections replayed on the transcript's
  // leading system message (exactly what the model sees); fall back to the
  // whole-prompt blob before the first turn records sections.
  const sections: Record<string, number> = {};
  let systemTotal = 0;
  let haveSections = false;
  let sysRawSkills = "";
  try {
    const messages = ctx.sessionManager.buildSessionProjection().messages as Array<{ role?: string; sections?: Record<string, string | null> }>;
    const sys = messages.find((m) => m.role === "system");
    if (sys?.sections) {
      haveSections = true;
      for (const [name, content] of Object.entries(sys.sections)) {
        if (!content) continue;
        if (name === "skills") sysRawSkills = content;
        const tokens = Math.ceil(content.length / 4);
        sections[name] = (sections[name] ?? 0) + tokens;
        systemTotal += tokens;
      }
    }
  } catch { /* projection unavailable — fall back to blob */ }
  if (!haveSections) {
    // No transcript system message yet (nothing has been sent). The rendered
    // prompt is the only source; keep it as one bucket and let the tool/skill
    // figures below still populate, so a first-turn /context is still useful.
    systemTotal = Math.ceil(ctx.getSystemPrompt().length / 4);
  }

  const tools = allTools;
  const activeSet = new Set(activeTools);
  const bySource: Record<string, { tokens: number; count: number }> = {};
  const toolCosts: { name: string; tokens: number; source: string }[] = [];
  let toolsTotal = 0;
  // Deferred/inactive tools are NOT in the prompt (pi only declares active
  // `direct` tools); count their schemas separately so the report reflects
  // what the model actually receives.
  let deferredCount = 0;
  let deferredTokens = 0;
  for (const t of tools) {
    const cost = toolTokens(t);
    if (activeSet.has(t.name)) {
      toolsTotal += cost;
      const src = t.sourceInfo?.source ?? "unknown";
      const bucket = (bySource[src] ??= { tokens: 0, count: 0 });
      bucket.tokens += cost;
      bucket.count += 1;
      toolCosts.push({ name: t.name, tokens: cost, source: src });
    } else {
      deferredCount += 1;
      deferredTokens += cost;
    }
  }
  toolCosts.sort((a, b) => b.tokens - a.tokens);

  const skillsRaw = sysRawSkills;
  const memorySectionTokens = (sections.project_context ?? 0) + (sections.addendum ?? 0);

  let messagesTotal = 0;
  let messagesCount = 0;
  try {
    for (const m of ctx.sessionManager.buildSessionProjection().messages as Array<{ role?: string }>) {
      if (m.role === "system") continue; // counted above as systemPrompt
      messagesTotal += estimateTokens(m as Parameters<typeof estimateTokens>[0]);
      messagesCount += 1;
    }
  } catch { /* no projection */ }

  // pi's trigger: shouldCompact → tokens > contextWindow - reserveTokens. The
  // reserve is a hard slice of the window, not a cost added on top; model output
  // is NOT reserved (pi only caps it inside summarization).
  const compactionDisabled = (input.settings as { compaction?: { enabled?: unknown } } | undefined)?.compaction?.enabled === false;
  const reserved = { compaction: resolveReserveTokens(input.settings, model) };
  const withheld = compactionDisabled ? 0 : reserved.compaction;

  // Disjoint partition for the waffle + category lines (OMP model). Sections
  // count each once: context files and skills leave the system-prompt bucket so
  // nothing is double-counted against the window.
  const contextTokens = memorySectionTokens;
  const skillsTokens = sections.skills ?? 0;
  const corePromptTokens = Math.max(0, systemTotal - contextTokens - skillsTokens);
  const promptTokens = corePromptTokens + toolsTotal + contextTokens + skillsTokens;
  const messagesRow = usedTokens !== null
    // Capped so a stale figure reporting more tokens than the window can hold
    // still yields a partition that fits.
    ? Math.min(Math.max(0, usedTokens - promptTokens), Math.max(0, contextWindow - withheld - promptTokens))
    : messagesTotal;
  const occupied = Math.max(usedTokens ?? 0, promptTokens + messagesRow);
  const freeSpace = Math.max(0, contextWindow - Math.min(occupied, contextWindow - withheld) - withheld);
  const categories = [
    { label: "System prompt", tokens: corePromptTokens, glyph: "⛁" },
    { label: "System tools", tokens: toolsTotal, glyph: "⛁" },
    { label: "System context", tokens: contextTokens, glyph: "⛁" },
    { label: "Skills", tokens: skillsTokens, glyph: "⛁" },
    { label: "Messages", tokens: messagesRow, glyph: WAFFLE_MESSAGES },
    { label: "Free space", tokens: freeSpace, glyph: WAFFLE_FREE },
    // The reserve is the LAST slice of the window (pi compacts at
    // `tokens > window - reserve`), so it renders after free space.
    ...(compactionDisabled ? [] : [{ label: "Autocompact buffer", tokens: reserved.compaction, glyph: WAFFLE_BUFFER }]),
  ];

  return {
    contextWindow,
    usedTokens,
    percent,
    modelLabel: model && "provider" in model && model.provider ? `${model.provider}/${model.id ?? "?"}` : undefined,
    modelName: model && "name" in model ? model.name : undefined,
    systemPrompt: { total: systemTotal, sections },
    tools: { total: toolsTotal, activeCount: activeSet.size, registeredCount: tools.length, deferred: { count: deferredCount, tokens: deferredTokens }, bySource },
    toolCosts,
    skills: { total: sections.skills ?? 0, count: countSkills(skillsRaw) },
    memoryFiles: {
      total: memorySectionTokens,
      files: Object.entries(sections)
        .filter(([name]) => name === "project_context" || name === "addendum")
        .map(([name, tokens]) => ({ name, tokens })),
    },
    messages: { total: messagesTotal, count: messagesCount },
    categories,
    reserved,
    freeSpace,
    compactionDisabled,
  };
}

/** Render the /context panel in OMP's layout: 20×10 cell grid paired with the
 *  legend beside it (3-space gutter), then detail lists and pruning
 *  recommendations. Returns plain lines for the transcript fallback; the
 *  structured grid+legend for the themed renderer rides in `details`. */
export function renderContextPanel(b: ContextBreakdown): string[] {
  const k = formatCtxTokens;
  const pct = (n: number) => ` (${formatCtxPercent(n, b.contextWindow)})`;
  const lines: string[] = ["Context Usage", ""];

  if (b.usedTokens === null) {
    lines.push(
      "Context usage: exact totals unknown (right after compaction or before the first model response).",
      "Run /context again after the next reply for authoritative numbers. Category splits are estimates.",
      "",
    );
  }
  const used = b.usedTokens ?? b.systemPrompt.total + b.tools.total + b.messages.total;

  // ── Header: 20×10 cell grid on the left, legend on the right ──
  const cells = planCtxCells(b.categories, b.contextWindow);
  const gridRows: string[] = [];
  for (let r = 0; r < CTX_GRID_ROWS; r++) {
    gridRows.push(cells.slice(r * CTX_GRID_COLS, (r + 1) * CTX_GRID_COLS).map((c) => c.glyph).join(" "));
  }
  // Legend lines share the per-category color map; build them as plain text here.
  const legend: string[] = [];
  if (b.modelName) legend.push(`${b.modelName}${b.contextWindow > 0 ? ` (${k(b.contextWindow)} context)` : ""}`);
  // OMP shows the bare model id with the window bracketed: `glm-5.3[1m]`.
  if (b.modelLabel) legend.push(`${b.modelLabel.split("/").pop()}${b.contextWindow > 0 ? `[${k(b.contextWindow)}]` : ""}`);
  legend.push(`${k(used)}/${k(b.contextWindow)} tokens (${formatCtxPercent(used, b.contextWindow)})`);
  legend.push("");
  legend.push("Estimated usage by category");
  for (const c of b.categories) {
    legend.push(`${c.glyph} ${c.label}: ${k(c.tokens)} token${c.tokens === 1 ? "" : "s"}${pct(c.tokens)}`);
  }

  const bodyLines = Math.max(CTX_GRID_ROWS, legend.length);
  const blankGrid = " ".repeat(gridRows[0]?.length ?? 0);
  for (let r = 0; r < bodyLines; r++) {
    const g = r < gridRows.length ? gridRows[r] : blankGrid;
    const l = legend[r] ?? "";
    lines.push(l.length > 0 ? `${g}${CTX_GUTTER}${l}` : g);
  }
  lines.push("");

  // The autocompact row lives in the legend; a disabled compaction still needs its note.
  if (b.compactionDisabled) lines.push(" ⛶ Autocompact buffer: disabled (compaction.enabled=false)");

  // ── Detail: system-prompt sections, top tools, per-package attribution ──
  const sectionNames = Object.keys(b.systemPrompt.sections).sort((x, y) => b.systemPrompt.sections[y] - b.systemPrompt.sections[x]);
  if (sectionNames.length > 1) {
    lines.push("", `Prompt sections (${k(b.systemPrompt.total)}):`);
    for (const name of sectionNames) lines.push(`  ${name}: ${k(b.systemPrompt.sections[name])}`);
  }
  if (b.toolCosts.length > 0) {
    lines.push("", `Tools (${b.tools.activeCount} active · ${k(b.tools.total)} tokens in prompt${b.tools.deferred.count > 0 ? ` · ${b.tools.deferred.count} deferred not in prompt (${k(b.tools.deferred.tokens)})` : ""}):`);
    for (const t of b.toolCosts.slice(0, 5)) lines.push(`  ${t.name}: ${k(t.tokens)}`);
    const top = Object.entries(b.tools.bySource).sort((x, y) => y[1].tokens - x[1].tokens).slice(0, 3);
    for (const [src, s] of top) lines.push(`  ${shortSource(src)}: ${k(s.tokens)} · ${s.count} tool${s.count === 1 ? "" : "s"}`);
  }

  const recs: string[] = [];
  if (b.tools.total > b.contextWindow * 0.4) {
    recs.push(`Tool schemas are ${k(b.tools.total)} tokens (${formatCtxPercent(b.tools.total, b.contextWindow)} of window) — consider setActiveTools pruning.`);
  }
  if (b.memoryFiles.total > 3000) {
    recs.push(`Context files are ${k(b.memoryFiles.total)} tokens — consider trimming AGENTS.md.`);
  }
  if (b.skills.total > 2000) {
    recs.push(`Skills section is ${k(b.skills.total)} tokens — disable-model-invocation on reference-only skills.`);
  }
  if (recs.length > 0) lines.push("", "Recommendations:", ...recs.map((r) => `- ${r}`));
  return lines;
}
