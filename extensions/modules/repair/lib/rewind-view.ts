// /rewind TUI surface — pure renderers (selection list + bounded diff) so the
// layout and key handling are unit-tested without a terminal.
//
// Colors come from pi's theme tokens only: the heading is accent, the
// action/meta lines are dim or warning, diff lines reuse the same
// success/error roles as /diff. Narrow terminals degrade by truncation, never
// by wrapping (a wrapped list row breaks the selection geometry).

import { visibleWidth } from "@earendil-works/pi-tui";
import type { RewindRecord } from "./rewind.js";

export interface RewindTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/** One-line description of what restoring a record does. */
export function rewindAction(record: RewindRecord): string {
  return record.before === null ? "remove file created by this edit" : "restore previous contents";
}

/** `edit · src/app.ts · restore previous contents` */
export function rewindRowLabel(record: RewindRecord): string {
  return `${record.tool} · ${record.path} · ${rewindAction(record)}`;
}

export interface RewindListInput {
  records: readonly RewindRecord[];
  selected: number;
  height: number;
  width: number;
  theme: RewindTheme;
  /** Shown above the list (scope/explanation, or an empty-state message). */
  header?: string;
}

/** Render the selection list. Returns exactly `height` lines. */
export function renderRewindList(input: RewindListInput): string[] {
  const { records, selected, height, width, theme } = input;
  const lines: string[] = [];
  // EVERY line is fitted: an unfitted heading overflows a narrow terminal and
  // wraps, which breaks the fixed row geometry the selection math relies on.
  lines.push(fit(theme.fg("accent", theme.bold("Rewind")) + theme.fg("dim", " — restore one file from this session"), width));
  if (input.header) lines.push(theme.fg("dim", fit(input.header, width)));

  const reserved = lines.length + 2; // header rows + hint + blank
  const visible = Math.max(1, height - reserved);
  // Scroll window keeps the selection on screen.
  const start = Math.max(0, Math.min(selected - Math.floor(visible / 2), Math.max(0, records.length - visible)));

  if (records.length === 0) {
    lines.push("");
    lines.push(theme.fg("warning", "Nothing to rewind."));
  } else {
    lines.push("");
    for (let i = start; i < Math.min(records.length, start + visible); i++) {
      const record = records[i]!;
      const marker = i === selected ? "› " : "  ";
      const text = `${marker}${rewindRowLabel(record)}`;
      const colored = i === selected
        ? theme.fg("accent", fit(text, width))
        : theme.fg("text", fit(text, width));
      lines.push(colored);
    }
  }
  lines.push("");
  lines.push(theme.fg("dim", fit("↑↓ select · enter preview · esc cancel · /tree restores conversations", width)));

  // Pad/trim to exactly `height` so the frame never jumps between renders.
  while (lines.length < height) lines.push("");
  return lines.slice(0, height);
}

export interface RewindDiffInput {
  record: RewindRecord;
  height: number;
  width: number;
  theme: RewindTheme;
  top?: number;
}

/** Bounded before/after preview. Returns `{ lines, maxTop }`. */
export function renderRewindDiff(input: RewindDiffInput): { lines: string[]; maxTop: number } {
  const { record, height, width, theme } = input;
  const body: string[] = [];
  body.push(fit(theme.fg("accent", theme.bold(`Rewind · ${record.path}`)), width));
  body.push(theme.fg("dim", fit(`${record.tool} · ${rewindAction(record)}`, width)));
  body.push("");
  if (record.before === null) {
    body.push(theme.fg("warning", fit("This file did not exist before the edit — rewinding deletes it.", width)));
    for (const line of record.after.split("\n").slice(0, 40)) body.push(theme.fg("success", `+${line}`));
  } else {
    for (const line of record.before.split("\n").slice(0, 60)) body.push(theme.fg("error", `-${line}`));
    for (const line of record.after.split("\n").slice(0, 60)) body.push(theme.fg("success", `+${line}`));
  }
  const reserved = 2;
  const visible = Math.max(1, height - reserved);
  const maxTop = Math.max(0, body.length - visible);
  const top = Math.min(Math.max(0, input.top ?? 0), maxTop);
  const lines = body.slice(top, top + visible).map((l) => fit(l, width));
  lines.push("");
  const confirmHint = theme.fg("warning", fit("enter restore · esc back (no changes until you confirm)", width));
  while (lines.length < height) lines.push("");
  lines[lines.length - 1] = confirmHint;
  return { lines, maxTop };
}

/** Truncate to a display width without a wrap (ANSI-aware). */
function fit(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  // Truncate raw first (cheap), then measure: strip trailing escape clutter so
  // a cut never leaves a dangling color run open.
  const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
  let out = "";
  for (const char of plain) {
    if (visibleWidth(out + char) > Math.max(0, width - 1)) break;
    out += char;
  }
  return `${out}…`;
}