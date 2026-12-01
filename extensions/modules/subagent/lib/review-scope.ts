// Shared Git review scope for /diff and /review.
//
// One scope model, two consumers: /diff renders it, /review feeds it to the
// bundled reviewer. The scope is the working tree against HEAD (staged +
// unstaged) plus non-ignored untracked files — the same three change classes
// `git status` reports — optionally rebased on a `--base <ref>` merge base.
//
// Safety contract (never violated by this module):
//   - argv-based git only (spawn, no shell), non-interactive env
//   - never writes: no `git add`/`stash`/`reset`/`checkout`, no index or ref
//     mutation; `--no-ext-diff`, `--no-textconv`, `diff.noprefix` neutralized
//   - literal pathspecs (`--literal-pathspecs`), so a path is a path
//   - bounded output (per-file + total caps) with an explicit omission ledger
//   - symlinks are never followed (shown by name with a reason)
//
// ponytail: caps are constants, not settings — a review scope is a bounded
// artifact by definition, and a knob nobody tunes is dead code with a name.

import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { canonicalPath, canonicalPathLoose, isInside } from "../../../lib/real-path.js";

/** Per-file text cap (bytes) in the rendered/reviewed patch. */
export const PER_FILE_MAX_BYTES = 64 * 1024;
/** Whole-scope patch cap (bytes) — the reviewer payload budget. */
export const TOTAL_MAX_BYTES = 256 * 1024;
/** Git command deadline. */
const GIT_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Scope parsing
// ---------------------------------------------------------------------------

export interface ReviewScope {
  /** Explicit `--base` ref (as typed), or undefined for the default scope. */
  base?: string;
  /** Repository-relative path to limit the scope to, or undefined for all. */
  path?: string;
}

export type ParseScopeResult = { ok: true; scope: ReviewScope } | { ok: false; error: string };

/**
 * Parse `[--base <ref>] [-- <path>]` for /diff and /review.
 *
 * Exactly two option shapes are accepted: an optional `--base <ref>` (or
 * `--base=<ref>`) and an optional trailing `-- <path>`. Everything after `--`
 * is ONE literal path (spaces preserved, no globbing). Anything else is an
 * error rather than a silent reinterpretation — a mistyped flag must not
 * quietly narrow or widen what gets reviewed.
 */
export function parseReviewScope(args: string): ParseScopeResult {
  const text = (args ?? "").trim();
  if (!text) return { ok: true, scope: {} };

  // Split at the FIRST standalone `--`: before it, options; after it, the
  // single literal path. Splitting on whitespace gives us the token view;
  // the path itself is sliced from the RAW text so its spacing survives.
  const tokens = text.split(/\s+/);
  const dashdash = tokens.indexOf("--");
  const optionTokens = dashdash === -1 ? tokens : tokens.slice(0, dashdash);
  const pathTokens = dashdash === -1 ? [] : tokens.slice(dashdash + 1);

  const scope: ReviewScope = {};
  for (let i = 0; i < optionTokens.length; i++) {
    const token = optionTokens[i]!;
    if (token === "--base") {
      const value = optionTokens[++i];
      if (!value) return { ok: false, error: "--base needs a ref, e.g. `/diff --base main`." };
      if (scope.base !== undefined) return { ok: false, error: "--base may be given only once." };
      scope.base = value;
      continue;
    }
    if (token.startsWith("--base=")) {
      const value = token.slice("--base=".length);
      if (!value) return { ok: false, error: "--base needs a ref, e.g. `/diff --base=main`." };
      if (scope.base !== undefined) return { ok: false, error: "--base may be given only once." };
      scope.base = value;
      continue;
    }
    return {
      ok: false,
      error: `Unrecognized argument: ${token}. Usage: [--base <ref>] [-- <path>] — put a path after a standalone \`--\`.`,
    };
  }

  if (dashdash !== -1) {
    if (pathTokens.length === 0) return { ok: false, error: "-- needs a path, e.g. `/diff -- src/app.ts`." };
    // Slice from the standalone `--` TOKEN, not from indexOf("--") — the
    // latter matches inside `--base` and would swallow the options.
    const marker = /(^|\s)--(?=\s|$)/.exec(text);
    scope.path = marker ? text.slice(marker.index + marker[0].length).trim() : pathTokens.join(" ");
    if (!scope.path) return { ok: false, error: "-- needs a path, e.g. `/diff -- src/app.ts`." };
  }
  return { ok: true, scope };
}

// ---------------------------------------------------------------------------
// Git plumbing
// ---------------------------------------------------------------------------

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Injectable git runner seam — tests drive a fake, production spawns. */
export type GitExec = (args: string[], cwd: string) => Promise<GitResult>;

/** Non-interactive git: no prompts, no pager, no external diff/textconv. */
const GIT_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
  PAGER: "cat",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_EXTERNAL_DIFF: "",
  LC_ALL: "C",
};

export const defaultGitExec: GitExec = (args, cwd) =>
  new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...GIT_ENV },
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    child.stdout.on("data", (d: string) => { stdout += d; });
    child.stderr.on("data", (d: string) => { stderr += d; });
    child.on("error", (err) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: String(err.message ?? err) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });

/** Every git call in this module goes through here: argv, literal pathspecs,
 *  no external diff, no textconv, no colour, no prefix rewriting. */
async function git(exec: GitExec, cwd: string, args: string[]): Promise<GitResult> {
  return exec(
    [
      "--no-pager",
      "--literal-pathspecs",
      "-c", "color.ui=false",
      "-c", "diff.noprefix=false",
      "-c", "diff.external=",
      "-c", "core.quotepath=false",
      "-c", "diff.mnemonicPrefix=false",
      ...args,
    ],
    cwd,
  );
}

// ---------------------------------------------------------------------------
// Scope collection
// ---------------------------------------------------------------------------

export type ChangeClass = "staged" | "unstaged" | "untracked";

export interface ScopeFile {
  /** Repository-relative path, forward slashes. */
  path: string;
  changeClass: ChangeClass;
  /** Unified diff hunk for tracked changes; whole-file text for untracked. */
  patch: string;
  /** Set when the file's content is represented by name only. */
  omitted?: string;
}

export interface ScopeOmission {
  path: string;
  reason: string;
}

export interface CollectedScope {
  /** Repo root the scope was resolved against. */
  repoRoot: string;
  /** Human-readable scope line (base ref + resolved commit, or HEAD/index). */
  scopeLabel: string;
  /** Resolved base commit SHA when --base was given. */
  baseCommit?: string;
  /** Files with their patches, capped and ordered staged → unstaged → untracked. */
  files: ScopeFile[];
  /** Entries included by name only (binaries, symlinks, oversized, sensitive). */
  omitted: ScopeOmission[];
  /** True when a cap forced truncation (partial result). */
  partial: boolean;
  /** Total patch characters retained. */
  totalChars: number;
  /** Fingerprint of the scope (see scopeFingerprint). */
  fingerprint: string;
}

export type CollectResult =
  | { ok: true; scope: CollectedScope }
  | { ok: false; error: string };

/** Repo-root probe: `git rev-parse --show-toplevel`, or the git error. */
async function repoRootOf(exec: GitExec, cwd: string): Promise<{ ok: true; root: string } | { ok: false; error: string }> {
  const res = await git(exec, cwd, ["rev-parse", "--show-toplevel"]);
  if (res.code !== 0) {
    const detail = res.stderr.trim() || res.stdout.trim();
    return { ok: false, error: detail ? `Not a Git repository (${detail}).` : "Not a Git repository." };
  }
  const root = res.stdout.trim();
  if (!root) return { ok: false, error: "Not a Git repository." };
  // git prints the RESOLVED root while cwd can sit behind a symlinked ancestor
  // (macOS /var → /private/var) — canonicalize so containment checks agree.
  return { ok: true, root: await canonicalPath(root) };
}

/** Credential-ish paths are named, never inlined, in the reviewer payload. */
const SENSITIVE_RE = /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|id_ecdsa|.*\.pem|.*\.key|credentials(\.json)?|\.aws|\.ssh)(\/|$)/i;

export function isSensitivePath(relPath: string): boolean {
  return SENSITIVE_RE.test(relPath.replaceAll("\\", "/"));
}

/** Path component check that refuses symlinked components (never follow). */
async function isSymlink(abs: string): Promise<boolean> {
  try {
    return (await fsp.lstat(abs)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Read a regular text file, bounded; null when not a readable regular file. */
async function readBoundedText(abs: string, cap: number): Promise<{ text: string; truncated: boolean } | { reason: string }> {
  let st;
  try {
    st = await fsp.lstat(abs);
  } catch {
    return { reason: "missing" };
  }
  if (st.isSymbolicLink()) return { reason: "symlink" };
  if (!st.isFile()) return { reason: "not a regular file" };
  if (st.size > cap) return { reason: `over the ${formatBytes(cap)} per-file limit` };
  let buf: Buffer;
  try {
    buf = await fsp.readFile(abs);
  } catch {
    return { reason: "unreadable" };
  }
  // NUL byte in the first 8 KiB ⇒ binary; never inline binary bytes.
  if (buf.subarray(0, 8192).includes(0)) return { reason: "binary" };
  const text = buf.toString("utf8");
  return { text, truncated: false };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Split a whole-ref patch stream into per-file sections. */
export function splitPatchByFile(diffText: string): Array<{ path: string; patch: string }> {
  if (!diffText.trim()) return [];
  const out: Array<{ path: string; patch: string }> = [];
  // `diff --git a/x b/x` starts a section; the following `+++ b/path` (or
  // `--- a/path`) names it reliably for renames/deletes too.
  const lines = diffText.split("\n");
  let current: { path: string; lines: string[] } | undefined;
  const push = () => {
    if (current) out.push({ path: current.path, patch: current.lines.join("\n") });
  };
  for (const line of lines) {
    const header = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
    if (header) {
      push();
      current = { path: header[2] || header[1]!, lines: [line] };
      continue;
    }
    if (!current) continue;
    const plus = /^\+\+\+ b\/(.*)$/.exec(line);
    if (plus) { current.path = plus[1]!; }
    const minus = /^--- a\/(.*)$/.exec(line);
    // `/dev/null` marks a create/delete — keep the +++/diff-git name.
    if (minus && !current.path) current.path = minus[1]!;
    current.lines.push(line);
  }
  push();
  return out;
}

/** Stable fingerprint: repo root + HEAD + index tree id. Cheap drift check —
 *  it does NOT hash file contents (that would cost a full read per call).
 *  `git status --porcelain -z` is read-only under GIT_OPTIONAL_LOCKS=0 — the
 *  earlier `git write-tree` idea WOULD write tree objects into the ODB, which
 *  a read-only command must never do. */
export async function scopeFingerprint(exec: GitExec, repoRoot: string): Promise<string> {
  const head = await git(exec, repoRoot, ["rev-parse", "HEAD"]);
  const status = await git(exec, repoRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
  const headId = head.code === 0 ? head.stdout.trim() : "unborn";
  const statusId = crypto.createHash("sha1").update(status.stdout).digest("hex").slice(0, 16);
  return `${headId}:${statusId}`;
}

/** Resolve a ref to a commit SHA; error text on failure (unknown ref). */
async function resolveRef(exec: GitExec, repoRoot: string, ref: string): Promise<{ ok: true; sha: string } | { ok: false; error: string }> {
  // `^{commit}` peels to a commit and fails on trees/blobs/unknown refs.
  const res = await git(exec, repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const sha = res.stdout.trim();
  if (res.code !== 0 || !sha) return { ok: false, error: `Unknown ref: ${ref}` };
  return { ok: true, sha };
}

/** Merge base of <ref> and HEAD; `--base` on a divergent history errors. */
async function mergeBase(exec: GitExec, repoRoot: string, sha: string): Promise<{ ok: true; sha: string } | { ok: false; error: string }> {
  const res = await git(exec, repoRoot, ["merge-base", sha, "HEAD"]);
  const base = res.stdout.trim();
  if (res.code !== 0 || !base) return { ok: false, error: `No merge base between ${sha.slice(0, 12)} and HEAD` };
  return { ok: true, sha: base };
}

/** Untracked, non-ignored files (`-z` NUL-delimited, never a shell). */
async function listUntracked(exec: GitExec, repoRoot: string, scopedPath?: string): Promise<string[]> {
  const args = ["ls-files", "-z", "--others", "--exclude-standard"];
  if (scopedPath) args.push("--", scopedPath);
  const res = await git(exec, repoRoot, args);
  if (res.code !== 0) return [];
  return res.stdout.split("\0").filter(Boolean);
}

/** Tracked changes split into staged/unstaged, NUL-delimited so a path with a
 *  newline or quote is still one entry. */
async function listChanged(exec: GitExec, repoRoot: string, staged: boolean, scopedPath?: string): Promise<string[]> {
  const args = ["diff", "--name-only", "-z", "--no-ext-diff", "--no-textconv"];
  if (staged) args.push("--cached");
  // Base-relative diff: when staged, compare index against <base>; the caller
  // passes the base via a separate call, so this stays the classic form.
  if (scopedPath) args.push("--", scopedPath);
  const res = await git(exec, repoRoot, args);
  if (res.code !== 0) return [];
  return res.stdout.split("\0").filter(Boolean);
}

export interface CollectOptions {
  /** Cap overrides (tests). */
  perFileMaxBytes?: number;
  totalMaxBytes?: number;
  exec?: GitExec;
  signal?: AbortSignal;
}

/**
 * Collect the review scope. Default: `HEAD → index` (staged) + `index → working
 * tree` (unstaged) + untracked, exactly as `git status` reports. With
 * `scope.base`: merge base of `<ref>` and HEAD against the index for the
 * first comparison, then the same unstaged comparison.
 */
export async function collectReviewScope(
  cwd: string,
  scope: ReviewScope,
  options: CollectOptions = {},
): Promise<CollectResult> {
  const exec = options.exec ?? defaultGitExec;
  const perFileCap = options.perFileMaxBytes ?? PER_FILE_MAX_BYTES;
  const totalCap = options.totalMaxBytes ?? TOTAL_MAX_BYTES;
  const signal = options.signal;

  const rootRes = await repoRootOf(exec, cwd);
  if (!rootRes.ok) return { ok: false, error: rootRes.error };
  const repoRoot = rootRes.root;

  // Resolve the base ref first — an unknown ref must not produce a half scope.
  let baseCommit: string | undefined;
  if (scope.base) {
    const ref = await resolveRef(exec, repoRoot, scope.base);
    if (!ref.ok) return { ok: false, error: ref.error };
    const mb = await mergeBase(exec, repoRoot, ref.sha);
    if (!mb.ok) return { ok: false, error: mb.error };
    baseCommit = mb.sha;
  }

  // Path containment: the literal path must resolve inside the repo root.
  let scopedPath: string | undefined;
  if (scope.path) {
    // Loose: a `-- <path>` may name a file that does not exist yet (a fresh
    // untracked target), and realpath() would then fall back to the symlinked
    // form for no reason.
    const abs = await canonicalPathLoose(path.resolve(repoRoot, scope.path));
    const rel = path.relative(repoRoot, abs);
    if (!rel || !isInside(repoRoot, abs)) {
      return { ok: false, error: `Path is outside the repository: ${scope.path}` };
    }
    scopedPath = rel.split(path.sep).join("/");
    if (await isSymlink(abs)) return { ok: false, error: `Refusing a symlinked path: ${scope.path}` };
  }

  if (signal?.aborted) return { ok: false, error: "Aborted." };

  // NO `--binary`: it makes git emit a full base85-encoded copy of both sides
  // of every changed binary into MEMORY before we can cap it. Without the flag
  // a binary change is one `Binary files … differ` marker line — which is
  // exactly what `splitPatchByFile`/`/^Binary files /m` needs to name and omit.
  const diffArgs = (extra: string[]): string[] => [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    ...extra,
  ];

  // Staged: base-or-HEAD → index. Unstaged: index → working tree.
  const stagedArgs = diffArgs(baseCommit ? [baseCommit, "--cached"] : ["--cached"]);
  const unstagedArgs = diffArgs([]);
  if (scopedPath) { stagedArgs.push("--", scopedPath); unstagedArgs.push("--", scopedPath); }

  const [stagedRes, unstagedRes] = await Promise.all([
    git(exec, repoRoot, stagedArgs),
    git(exec, repoRoot, unstagedArgs),
  ]);
  if (stagedRes.code !== 0 && stagedRes.stderr && !stagedRes.stdout) {
    return { ok: false, error: `git diff failed: ${stagedRes.stderr.trim()}` };
  }
  if (unstagedRes.code !== 0 && unstagedRes.stderr && !unstagedRes.stdout) {
    return { ok: false, error: `git diff failed: ${unstagedRes.stderr.trim()}` };
  }
  const files: ScopeFile[] = [];
  const omitted: ScopeOmission[] = [];
  let totalChars = 0;
  let partial = false;

  const budgetLeft = (): number => totalCap - totalChars;
  const accept = (file: ScopeFile, patch: string): boolean => {
    if (patch.length > budgetLeft()) { partial = true; return false; }
    file.patch = patch;
    totalChars += patch.length;
    return true;
  };

  const stagedSections = splitPatchByFile(stagedRes.stdout);
  const unstagedSections = splitPatchByFile(unstagedRes.stdout);
  for (const [changeClass, sections] of [["staged", stagedSections], ["unstaged", unstagedSections]] as const) {
    for (const section of sections) {
      if (signal?.aborted) return { ok: false, error: "Aborted." };
      if (isSensitivePath(section.path)) {
        omitted.push({ path: section.path, reason: "credential-like path — content withheld" });
        continue;
      }
      const entry: ScopeFile = { path: section.path, changeClass, patch: "" };
      // Binary diffs carry no hunks (only "Binary files … differ"); name them.
      if (/^Binary files /m.test(section.patch) || /^GIT binary patch$/m.test(section.patch)) {
        omitted.push({ path: section.path, reason: "binary" });
        continue;
      }
      if (section.patch.length > perFileCap) {
        const head = section.patch.slice(0, perFileCap);
        if (!accept(entry, head)) { partial = true; omitted.push({ path: section.path, reason: "scope budget exhausted" }); continue; }
        entry.omitted = `truncated at ${formatBytes(perFileCap)} of ${formatBytes(section.patch.length)}`;
        omitted.push({ path: section.path, reason: `diff truncated (${formatBytes(section.patch.length)} total)` });
        files.push(entry);
        continue;
      }
      if (!accept(entry, section.patch)) { omitted.push({ path: section.path, reason: "scope budget exhausted" }); continue; }
      files.push(entry);
    }
  }

  // Untracked: bounded contents for regular text files only.
  const untracked = await listUntracked(exec, repoRoot, scopedPath);
  for (const rel of untracked) {
    if (signal?.aborted) return { ok: false, error: "Aborted." };
    const abs = path.join(repoRoot, rel);
    if (isSensitivePath(rel)) {
      omitted.push({ path: rel, reason: "credential-like path — content withheld" });
      continue;
    }
    const read = await readBoundedText(abs, perFileCap);
    if ("reason" in read) {
      omitted.push({ path: rel, reason: read.reason });
      continue;
    }
    const entry: ScopeFile = { path: rel, changeClass: "untracked", patch: "" };
    // Whole-file body, labelled so the reviewer knows it is a new file.
    const body = `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n${read.text
      .split("\n")
      .map((l) => `+${l}`)
      .join("\n")}`;
    if (!accept(entry, body)) { omitted.push({ path: rel, reason: "scope budget exhausted" }); continue; }
    files.push(entry);
  }

  const scopeLabel = baseCommit
    ? `merge-base(${scope.base}, HEAD) ${baseCommit.slice(0, 12)} → index, plus index → working tree`
    : "HEAD → index (staged), plus index → working tree (unstaged)";
  const fingerprint = `${await scopeFingerprint(exec, repoRoot)}|${files.map((f) => `${f.changeClass}:${f.path}`).join(",")}`;

  return {
    ok: true,
    scope: {
      repoRoot,
      scopeLabel: scopedPath ? `${scopeLabel} · path ${scopedPath}` : scopeLabel,
      baseCommit,
      files,
      omitted,
      partial,
      totalChars,
      fingerprint,
    },
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const CLASS_TITLES: Record<ChangeClass, string> = {
  staged: "Staged (index vs HEAD)",
  unstaged: "Unstaged (working tree vs index)",
  untracked: "Untracked (new files)",
};

/** Group files by change class for rendering; empty groups are dropped. */
export function groupByClass(files: readonly ScopeFile[]): Array<{ changeClass: ChangeClass; title: string; files: ScopeFile[] }> {
  return (["staged", "unstaged", "untracked"] as const)
    .map((changeClass) => ({ changeClass, title: CLASS_TITLES[changeClass], files: files.filter((f) => f.changeClass === changeClass) }))
    .filter((group) => group.files.length > 0);
}

export interface RenderOptions {
  /** Include file bodies (true for /diff, true for the review payload). */
  bodies: boolean;
  /** Extra lines appended after the body (review instructions, etc.). */
  footer?: string[];
}

/** Render a collected scope as bounded text (the /diff view + review payload). */
export function renderScope(scope: CollectedScope, options: RenderOptions): string {
  const lines: string[] = [];
  lines.push(`Scope: ${scope.scopeLabel}`);
  if (scope.baseCommit) lines.push(`Base commit: ${scope.baseCommit}`);
  const counts = groupByClass(scope.files).map((g) => `${g.files.length} ${g.changeClass}`);
  lines.push(`Files: ${counts.length > 0 ? counts.join(" · ") : "none"}`);
  if (scope.omitted.length > 0) {
    lines.push(`Omitted: ${scope.omitted.length} entr${scope.omitted.length === 1 ? "y" : "ies"} (listed at the end)`);
  }
  if (scope.partial) lines.push("PARTIAL: the scope exceeded its size budget; later entries are omitted.");

  for (const group of groupByClass(scope.files)) {
    lines.push("");
    lines.push(`### ${group.title}`);
    for (const file of group.files) {
      lines.push("");
      lines.push(`#### ${file.path}`);
      if (file.omitted) lines.push(`(${file.omitted})`);
      if (options.bodies) lines.push(file.patch);
    }
  }

  if (scope.omitted.length > 0) {
    lines.push("");
    lines.push("### Omitted");
    for (const entry of scope.omitted) lines.push(`- ${entry.path}: ${entry.reason}`);
  }
  for (const line of options.footer ?? []) { lines.push(""); lines.push(line); }

  if (scope.files.length === 0) {
    lines.push("");
    lines.push("No changes in scope.");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Diff view (TUI) — pure renderer, unit-tested
// ---------------------------------------------------------------------------

export interface DiffViewState {
  /** 0-based LINE offset into the flattened view (heading + patch lines). */
  top: number;
  /** 0-based selected file index (0..files.length-1); becomes the row the
   *  `--- path ---` heading of that file starts on when scrolling stops. */
  selected: number;
}

/** Every renderable line of the view, in order (headings included). */
export function flattenDiffLines(scope: CollectedScope): string[] {
  const lines: string[] = [];
  for (const file of scope.files) {
    lines.push(`--- ${file.changeClass} · ${file.path} ---`);
    if (file.omitted) lines.push(`(${file.omitted})`);
    for (const line of file.patch.split("\n")) lines.push(line);
  }
  return lines;
}

/** Flatten the scope into the visible body of the /diff view (no frame).
 *  `top` is a LINE offset — NOT a file index: a single changed file whose patch
 *  is longer than the screen must still be fully readable, which a per-file
 *  scroll window cannot do. */
export function buildDiffBody(scope: CollectedScope, state: DiffViewState, bodyHeight: number): { lines: string[]; maxTop: number } {
  const all = flattenDiffLines(scope);
  if (all.length === 0) return { lines: ["No changes in scope."], maxTop: 0 };
  const maxTop = Math.max(0, all.length - bodyHeight);
  const clamped = Math.min(Math.max(0, state.top), maxTop);
  return { lines: all.slice(clamped, clamped + bodyHeight), maxTop };
}
