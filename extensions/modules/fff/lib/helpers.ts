import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
  type TruncationResult,
} from "@earendil-works/pi-coding-agent";
import type {
  AutocompleteItem,
  AutocompleteProvider,
} from "@earendil-works/pi-tui";
import type {
  GrepCursor,
  GrepMatch,
  GrepMode,
  GrepResult,
  SearchResult,
} from "@ff-labs/fff-node";
import path from "node:path";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DEFAULT_GREP_LIMIT = 20;
export const DEFAULT_FIND_LIMIT = 30;
export const GREP_MAX_LINE_LENGTH = 500;
export const GREP_MAX_FILE_SIZE = 10 * 1024 * 1024;
export const FIND_WEAK_SAMPLE_SIZE = 5;
export const DEFAULT_RESOLVE_LIMIT = 8;

export const VALID_MODES = ["tools-and-ui", "tools-only", "override"] as const;
export type FffMode = (typeof VALID_MODES)[number];
export type GrepOutputMode = "content" | "files_with_matches" | "count";

// ---------------------------------------------------------------------------
// Cursor store — simple bounded LRU Map for pagination cursors
// ---------------------------------------------------------------------------

export class BoundedMap<V> {
  private map = new Map<string, V>();
  private counter = 0;
  constructor(private maxSize: number, private prefix: string) {}
  store(value: V): string {
    const id = `${this.prefix}:${++this.counter}`;
    this.map.set(id, value);
    if (this.map.size > this.maxSize) {
      const first = this.map.keys().next().value;
      if (first) this.map.delete(first);
    }
    return id;
  }
  get(id: string): V | undefined {
    const value = this.map.get(id);
    // LRU: re-insert so a live cursor never becomes the eviction candidate.
    if (value !== undefined) {
      this.map.delete(id);
      this.map.set(id, value);
    }
    return value;
  }
}

export interface GrepCursorState {
  tool: "grep";
  cwd: string;
  cursor: GrepCursor;
  query: string;
  scope?: string;
  hiddenFile?: boolean;
  exclude?: string | string[];
  glob?: string;
  mode: GrepMode;
  smartCase: boolean;
  context?: number;
  outputMode: GrepOutputMode;
  pageSize: number;
}

export interface MultiGrepCursorState {
  tool: "multi";
  cwd: string;
  cursor: GrepCursor;
  patterns: string[];
  scope?: string;
  hiddenFile?: boolean;
  exclude?: string | string[];
  constraints?: string;
  smartCase: boolean;
  context?: number;
  outputMode: GrepOutputMode;
  pageSize: number;
}

export type StoredGrepCursor = GrepCursorState | MultiGrepCursorState;
export const cursorStore = new BoundedMap<StoredGrepCursor>(200, "grep");

export interface FindCursor {
  cwd: string;
  query: string;
  pattern: string;
  pageSize: number;
  nextPageIndex: number;
  scope?: string;
  exclude?: string | string[];
}

export const findCursorStore = new BoundedMap<FindCursor>(200, "find");

// ---------------------------------------------------------------------------
// Output formatting helpers
// ---------------------------------------------------------------------------

export function truncateLine(line: string, max = GREP_MAX_LINE_LENGTH): string {
  const trimmed = line.trimEnd();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}...`;
}

export function stripLeadingAt(value: string): string {
  return value.trim().replace(/^@/, "");
}

export function companionStem(filePath: string): string {
  return path.posix.basename(filePath)
    .replace(/\.(test|spec|story|stories|type|types|style|styles|d|module)\./g, ".")
    .replace(/\.[^.]+$/, "");
}

export function boundedText(text: string): { text: string; truncation?: TruncationResult } {
  const truncation = truncateHead(text, {
    maxLines: DEFAULT_MAX_LINES,
    maxBytes: DEFAULT_MAX_BYTES,
  });
  if (!truncation.truncated) return { text };
  const cursorNotice = text.match(/\[[^\]]*cursor="[^"]+"[^\]]*\]$/)?.[0];
  return {
    text: `${truncation.content}\n\n[Output truncated: ${truncation.outputLines} of ${truncation.totalLines} lines (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).]${cursorNotice ? `\n\n${cursorNotice}` : ""}`,
    truncation,
  };
}

const HOT_FRECENCY = 25;
const WARM_FRECENCY = 20;

export function fffFileAnnotation(item: {
  gitStatus?: string;
  totalFrecencyScore?: number;
  accessFrecencyScore?: number;
}): string {
  const git = item.gitStatus;
  if (git && git !== "clean" && git !== "unknown" && git !== "") {
    return `  [${git} in git]`;
  }

  const frecency = item.totalFrecencyScore ?? item.accessFrecencyScore ?? 0;
  if (frecency >= HOT_FRECENCY) return "  [VERY often touched file]";
  if (frecency >= WARM_FRECENCY) return "  [often touched file]";

  return "";
}

function appendDefContext(lines: string[], match: GrepMatch, prefix: string): void {
  if (!match.isDefinition) return;
  const after = match.contextAfter?.slice(0, 3) ?? [];
  for (let i = 0; i < after.length; i++) {
    lines.push(` ${match.lineNumber + 1 + i}${prefix} ${truncateLine(after[i])}`);
  }
}

export function formatGrepOutput(
  result: GrepResult,
  options?: { outputMode?: GrepOutputMode; explicitContext?: number },
): string {
  if (result.items.length === 0) return "No matches found";
  const outputMode = options?.outputMode ?? "content";

  if (outputMode === "count") {
    const counts = new Map<string, number>();
    const order: string[] = [];
    for (const item of result.items) {
      if (!counts.has(item.relativePath)) order.push(item.relativePath);
      counts.set(item.relativePath, (counts.get(item.relativePath) ?? 0) + 1);
    }
    return order.map((p) => `${p}: ${counts.get(p)}`).join("\n");
  }

  if (outputMode === "files_with_matches") {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const match of result.items) {
      if (!seen.has(match.relativePath)) {
        seen.add(match.relativePath);
        lines.push(`${match.relativePath}${fffFileAnnotation(match)}`);
        lines.push(` ${match.lineNumber}: ${truncateLine(match.lineContent)}`);
        if (options?.explicitContext !== undefined) {
          match.contextAfter
            ?.slice(0, options.explicitContext)
            .forEach((line: string, i: number) =>
              lines.push(` ${match.lineNumber + 1 + i}| ${truncateLine(line)}`),
            );
        } else appendDefContext(lines, match, "|");
      }
    }
    return lines.join("\n");
  }

  const hasExplicitContext = options?.explicitContext !== undefined;
  const explicitContext = options?.explicitContext ?? 0;
  const lines: string[] = [];
  let currentFile = "";

  for (const match of result.items) {
    if (match.relativePath !== currentFile) {
      if (lines.length > 0) lines.push("");
      currentFile = match.relativePath;
      lines.push(`${currentFile}${fffFileAnnotation(match)}`);
    }

    const before = match.contextBefore?.slice(-explicitContext) ?? [];
    before.forEach((line: string, i: number) => {
      const lineNum = match.lineNumber - before.length + i;
      lines.push(` ${lineNum}- ${truncateLine(line)}`);
    });

    lines.push(` ${match.lineNumber}: ${truncateLine(match.lineContent)}`);

    if (hasExplicitContext) {
      match.contextAfter?.slice(0, explicitContext).forEach((line: string, i: number) => {
        const lineNum = match.lineNumber + 1 + i;
        lines.push(` ${lineNum}- ${truncateLine(line)}`);
      });
    } else appendDefContext(lines, match, "-");
  }

  return lines.join("\n");
}

export function weakScoreThreshold(pattern: string): number {
  const perfect = pattern.length * 16;
  return Math.floor((perfect * 50) / 100);
}

export function scoreDominates(
  top?: { matchType?: string; exactMatch?: boolean; total?: number } | null,
  second?: { total?: number } | null,
): boolean {
  if (!top) return false;
  return top.matchType === "exact" || top.exactMatch === true || !second || (top.total ?? 0) > (second.total ?? 0) * 2;
}

export type GrepResultFormat = { content: { type: "text"; text: string }[]; details: { totalMatched: number; totalFiles: number } };

export function formatGrepResult(
  result: GrepResult,
  outputMode: GrepOutputMode | undefined,
  explicitContext: number | undefined,
  extras?: {
    regexFallbackError?: string;
    fuzzyNotice?: string | null;
    cursorState?:
      | Omit<GrepCursorState, "cursor">
      | Omit<MultiGrepCursorState, "cursor">;
  },
): GrepResultFormat {
  let output = formatGrepOutput(result, { outputMode, explicitContext });
  const notices: string[] = [];
  if (extras?.regexFallbackError) notices.push(`Invalid regex: ${extras.regexFallbackError}, used literal match`);
  if (result.nextCursor && extras?.cursorState) {
    notices.push(
      `Continue with cursor="${cursorStore.store({ ...extras.cursorState, cursor: result.nextCursor } as StoredGrepCursor)}"`,
    );
  }
  if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
  if (extras?.fuzzyNotice) output = `[${extras.fuzzyNotice}]\n${output}`;
  return { content: [{ type: "text", text: output }], details: { totalMatched: result.totalMatched, totalFiles: result.totalFiles } };
}

export interface FormattedFind {
  output: string;
  weak: boolean;
  shownCount: number;
}

export function formatFindOutput(
  result: SearchResult,
  limit: number,
  pattern: string,
  pageIndex = 0,
): FormattedFind {
  if (result.items.length === 0) {
    return {
      output: "No files found matching pattern",
      weak: false,
      shownCount: 0,
    };
  }

  const topScore = result.scores[0]?.total ?? 0;
  const weak = topScore < weakScoreThreshold(pattern);
  const effective = weak ? Math.min(FIND_WEAK_SAMPLE_SIZE, limit) : limit;
  const shown = result.items.slice(0, effective);

  const items: string[] = [];

  if (pageIndex === 0 && shown.length > 0 && scoreDominates(result.scores[0], result.scores[1])) {
    const label = result.scores[0]?.matchType === "exact" || result.scores[0]?.exactMatch ? "exact match!" : "best match";
    items.push(`→ Read ${shown[0].relativePath} (${label})`);
  }

  items.push(...shown.map((item) => `${item.relativePath}${fffFileAnnotation(item)}`));

  return {
    output: items.join("\n"),
    weak,
    shownCount: shown.length,
  };
}

// ---------------------------------------------------------------------------
// Mention autocomplete helpers
// ---------------------------------------------------------------------------

export function extractAtPrefix(textBeforeCursor: string): string | null {
  const match = textBeforeCursor.match(/(?:^|[ \t])(@(?:"[^"]*|[^\s]*))$/);
  return match?.[1] ?? null;
}

export function buildAtCompletionValue(filePath: string): string {
  return filePath.includes(" ") ? `@"${filePath}"` : `@${filePath}`;
}

export function createFffMentionProvider(
  getItems: (query: string, signal: AbortSignal) => Promise<AutocompleteItem[]>,
): AutocompleteProvider {
  return {
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      const currentLine = lines[cursorLine] || "";
      const prefix = extractAtPrefix(currentLine.slice(0, cursorCol));
      if (!prefix || options.signal.aborted) return null;

      const query = prefix.startsWith('@"') ? prefix.slice(2) : prefix.slice(1);
      const items = await getItems(query, options.signal);
      return options.signal.aborted || items.length === 0 ? null : { items, prefix };
    },
    applyCompletion(_lines, cursorLine, cursorCol, item, prefix) {
      const currentLine = _lines[cursorLine] || "";
      const before = currentLine.slice(0, cursorCol - prefix.length);
      const after = currentLine.slice(cursorCol);
      const newLine = before + item.value + after;
      const newCursorCol = cursorCol - prefix.length + item.value.length;
      return {
        lines: [..._lines.slice(0, cursorLine), newLine, ..._lines.slice(cursorLine + 1)],
        cursorLine,
        cursorCol: newCursorCol,
      };
    },
  };
}
