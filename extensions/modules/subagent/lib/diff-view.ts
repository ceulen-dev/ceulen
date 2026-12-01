// /diff TUI view — a scrollable, dismissible overlay built from pi's theme
// tokens. Renderer here is pure (frame + body) so the layout is unit-tested;
// the module supplies the component wrapper (keyboard + done()).
//
// Colors stay neutral: diff lines use pi's own success/error/syntax tokens
// (additions green, removals red, hunk headers muted, file headings accent).
// No new palette, no borders beyond the standard DynamicBorder.

import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { buildDiffBody, flattenDiffLines, type CollectedScope, type DiffViewState } from "./review-scope.js";

/** Minimal theme surface this view needs (pi's Theme satisfies it). */
export interface DiffTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/** Fixed chrome rows: top border, title, divider, divider, key hint, bottom
 *  border. Everything above the body must be counted here or the frame grows
 *  past the height it was given (a live overflow at every terminal size). */
export const DIFF_FRAME_ROWS = 6;

export interface DiffFrameInput {
  scope: CollectedScope;
  state: DiffViewState;
  /** Total overlay height available. */
  height: number;
  /** Inner width available (frame excluded). */
  width: number;
  theme: DiffTheme;
}

/** Color one patch line by its diff role. */
export function colorDiffLine(line: string, theme: DiffTheme): string {
  if (line.startsWith("+++") || line.startsWith("---")) {
    // `--- path ---` in this view is a file heading; a real `--- a/x` keeps muted.
    if (/^--- .+ · .+ ---$/.test(line)) return theme.fg("accent", theme.bold(line));
    return theme.fg("muted", line);
  }
  if (line.startsWith("@@")) return theme.fg("syntaxFunction", line);
  if (line.startsWith("+")) return theme.fg("success", line);
  if (line.startsWith("-")) return theme.fg("error", line);
  if (line.startsWith("diff --git")) return theme.fg("muted", line);
  return theme.fg("text", line);
}

/** Render the whole /diff frame. Pure: same input ⇒ same lines. */
export function renderDiffFrame(input: DiffFrameInput): string[] {
  const { scope, state, height, width, theme } = input;
  const total = Math.max(DIFF_FRAME_ROWS + 3, height);
  const bodyHeight = Math.max(1, total - DIFF_FRAME_ROWS);
  const body = buildDiffBody(scope, state, bodyHeight);
  const topBorder = theme.fg("accent", `╭${"─".repeat(Math.max(0, width))}╮`);
  const bottomBorder = theme.fg("accent", `╰${"─".repeat(Math.max(0, width))}╯`);
  const divider = theme.fg("accent", `├${"─".repeat(Math.max(0, width))}┤`);

  const counts = summarize(scope);
  const titleText = ` Diff · ${counts}${scope.partial ? " · PARTIAL" : ""} `;
  const title = frameLine(titleText, width, theme);

  const hint = frameLine(
    theme.fg("dim", "↑↓/PgUp/PgDn scroll · g/G top/end · esc close"),
    width,
    theme,
  );

  const lines: string[] = [topBorder, title, divider];
  const visible = body.lines;
  for (let i = 0; i < bodyHeight; i++) {
    const raw = visible[i] ?? "";
    const colored = raw ? colorDiffLine(raw, theme) : "";
    lines.push(pipe(colored, width));
  }
  lines.push(divider);
  lines.push(hint);
  lines.push(bottomBorder);
  return lines;
}

function summarize(scope: CollectedScope): string {
  const staged = scope.files.filter((f) => f.changeClass === "staged").length;
  const unstaged = scope.files.filter((f) => f.changeClass === "unstaged").length;
  const untracked = scope.files.filter((f) => f.changeClass === "untracked").length;
  const parts = [
    staged > 0 ? `${staged} staged` : undefined,
    unstaged > 0 ? `${unstaged} unstaged` : undefined,
    untracked > 0 ? `${untracked} untracked` : undefined,
  ].filter(Boolean);
  const omitted = scope.omitted.length > 0 ? ` · ${scope.omitted.length} omitted` : "";
  return `${parts.length > 0 ? parts.join(" · ") : "no changes"}${omitted}`;
}

/** A framed content row: `│ … │`, padded/truncated to the inner width. */
function pipe(content: string, width: number): string {
  const inner = Math.max(0, width);
  // Truncate at the inner width MINUS the two border columns, otherwise the
  // `│` pair pushes the row wider than requested at narrow widths.
  const budget = Math.max(0, inner - 2);
  const cut = visibleWidth(content) > budget ? truncateToWidth(content, budget, "") : content;
  const pad = Math.max(0, inner - visibleWidth(cut));
  return `│${cut}${" ".repeat(pad)}│`;
}

function frameLine(content: string, width: number, theme: DiffTheme): string {
  // Title/hint rows are inside the frame but carry no side pipes (OMP's
  // overlay-box leaves the title inset in the top border; the body rows get
  // the pipes). Keep them bare so narrow widths never break the frame.
  const inner = Math.max(0, width);
  const cut = visibleWidth(content) > inner ? truncateToWidth(content, inner, "") : content;
  return theme.fg("dim", cut);
}

/** Key handling for the /diff view; returns the next state or "close". */
export function handleDiffKey(
  data: string,
  state: DiffViewState,
  scope: CollectedScope,
  bodyHeight: number,
): { state: DiffViewState } | "close" {
  if (matchesKey(data, "escape") || matchesKey(data, "esc") || matchesKey(data, "q")) return "close";
  // `top` is a LINE offset; clamping against the real content length is what
  // lets the LAST line of the LAST file be reached.
  const totalLines = flattenDiffLines(scope).length;
  const maxTop = Math.max(0, totalLines - Math.max(1, bodyHeight));
  const page = Math.max(1, bodyHeight - 1);
  let top = state.top;
  if (matchesKey(data, "up")) top -= 1;
  else if (matchesKey(data, "down")) top += 1;
  else if (matchesKey(data, "pageUp")) top -= page;
  else if (matchesKey(data, "pageDown")) top += page;
  else if (data === "g" || matchesKey(data, "home")) top = 0;
  else if (data === "G" || matchesKey(data, "end")) top = maxTop;
  else return { state };
  return { state: { top: Math.min(Math.max(0, top), maxTop), selected: state.selected } };
}
