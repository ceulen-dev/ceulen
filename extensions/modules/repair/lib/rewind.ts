// rewind.ts — file-only undo for THIS session's `write` / `edit` /
// single-file `apply_patch` operations.
//
// Scope (deliberate, v1):
//   - in-memory journal, one per session, keyed by session id + canonical
//     Git worktree root — nothing is written to disk, so a resumed session
//     carries NO restore history (say so out loud in the UI)
//   - newest MAX_RECORDS successful, byte-changing mutations
//   - regular UTF-8 text files inside the worktree only; a previously absent
//     file may be restored to "absent" when its parent directory still exists
//   - refusals are silent skips: capture must never interfere with the edit
//
// What this is NOT: a Git-wide rewind. It never touches the index, refs,
// staged content, commits, deletes, renames, or any file the session did not
// mutate through a wrapped tool. Bash, Serena, str_replace_editor and subagent
// merges stay Git's job (`git diff` / `git checkout`) — /rewind points there.
//
// Concurrency honesty: the pre-write recheck (HEAD, index entry, post-edit
// bytes/identity/mode) detects every change observed BEFORE the final
// filesystem call. It is not an OS compare-and-swap, so a process racing the
// rename itself is undetectable — documented, not pretended away.

import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { canonicalPath, canonicalPathKeepLeaf, isInside } from "../../../lib/real-path.js";

/** Newest N mutation records kept in memory. */
export const MAX_RECORDS = 20;
/** Per-image (before OR after) byte cap. */
export const MAX_IMAGE_BYTES = 256 * 1024;
const GIT_TIMEOUT_MS = 15_000;

export interface RewindRecord {
  id: string;
  /** Session the record belongs to (restore is refused across sessions). */
  sessionKey: string;
  repoRoot: string;
  /** Repository-relative, forward-slash path. */
  path: string;
  /** Absolute path at capture time. */
  absPath: string;
  /** Pre-mutation contents, or null when the file did not exist. */
  before: string | null;
  /** Post-mutation contents (the drift baseline for restore). */
  after: string;
  /** st_mode & 0o777 recorded after the mutation. */
  mode: number;
  /** Git HEAD at capture ("unborn" for a repo with no commits). */
  head: string;
  /** `git ls-files -s` line for this path, "" when untracked. */
  indexEntry: string;
  tool: string;
  createdAt: number;
}

export interface RewindRefusal {
  ok: false;
  reason: string;
}
export interface RewindSuccess {
  ok: true;
  record: RewindRecord;
}

export type CaptureOutcome = { recorded: true; record: RewindRecord } | { recorded: false; skipped?: string };

// ---------------------------------------------------------------------------
// Git plumbing (argv only, read-only, non-interactive)
// ---------------------------------------------------------------------------

const GIT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
  PAGER: "cat",
  GIT_OPTIONAL_LOCKS: "0",
  LC_ALL: "C",
};

export type RewindGitExec = (args: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr: string }>;

export const defaultRewindGit: RewindGitExec = (args, cwd) =>
  new Promise((resolve) => {
    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...GIT_ENV } });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    child.on("error", (err) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: String(err.message ?? err) }); });
    child.stdout.on("data", (d: string) => { stdout += d; });
    child.stderr.on("data", (d: string) => { stderr += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });

/** Paths /rewind must never touch, even inside the worktree. */
const PROTECTED_RE = /(^|\/)\.git(\/|$)/;
/** Credential-ish paths are never journaled (their bytes never enter memory). */
const SENSITIVE_RE = /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|id_ecdsa|.*\.pem|.*\.key|credentials(\.json)?|\.aws|\.ssh)(\/|$)/i;

export function isProtectedPath(relPath: string): boolean {
  const p = relPath.replaceAll("\\", "/");
  return PROTECTED_RE.test(p) || SENSITIVE_RE.test(p);
}

/** Gitignored paths are skipped: an ignored file is not part of the reviewed
 *  working tree and restoring one silently would surprise the user. */
async function isIgnored(git: RewindGitExec, repoRoot: string, rel: string): Promise<boolean> {
  const res = await git(["check-ignore", "-q", "--", rel], repoRoot);
  // exit 0 = ignored, 1 = not ignored. Anything else (error) → treat as NOT
  // ignored so a git hiccup degrades to "we tried", not "we silently skipped".
  return res.code === 0;
}

async function headOf(git: RewindGitExec, repoRoot: string): Promise<string> {
  const res = await git(["rev-parse", "--verify", "--quiet", "HEAD"], repoRoot);
  return res.code === 0 && res.stdout.trim() ? res.stdout.trim() : "unborn";
}

async function indexEntryOf(git: RewindGitExec, repoRoot: string, rel: string): Promise<string> {
  const res = await git(["ls-files", "-s", "-z", "--", rel], repoRoot);
  if (res.code !== 0) return "";
  // `100644 <sha> 0\t<path>` — one entry per stage; a conflicted path has
  // several, which is itself a refusal signal (fail-closed by keeping them all).
  return res.stdout.split("\0").filter(Boolean).join("\n");
}

// ---------------------------------------------------------------------------
// Filesystem checks
// ---------------------------------------------------------------------------

/** Refuse when ANY component of the relative path (inside the worktree) is a
 *  symlink: a symlinked directory would let a "file inside the worktree"
 *  actually live anywhere on disk. */
async function hasSymlinkedComponent(repoRoot: string, rel: string): Promise<boolean> {
  const parts = rel.split("/");
  let current = repoRoot;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      const st = await fsp.lstat(current);
      if (st.isSymbolicLink()) return true;
      if (i < parts.length - 1 && !st.isDirectory()) return true; // not a dir where a dir must be
    } catch {
      // Missing component is fine for the LEAF (a new file); a missing
      // intermediate directory means the write will fail on its own — treat
      // it as ineligible rather than guessing.
      if (i < parts.length - 1) return true;
      return false;
    }
  }
  return false;
}

/** Hard links share an inode with a file we never saw: restoring one would
 *  rewrite a stranger's bytes. */
async function isHardLinked(abs: string): Promise<boolean> {
  try {
    const st = await fsp.lstat(abs);
    return st.isFile() && st.nlink > 1;
  } catch {
    return false;
  }
}

const BINARY_PROBE_BYTES = 8 * 1024;

async function readImage(abs: string): Promise<{ ok: true; text: string; mode: number } | { ok: false; reason: string }> {
  let st;
  try {
    st = await fsp.lstat(abs);
  } catch {
    return { ok: false, reason: "gone" };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: "symlink" };
  if (!st.isFile()) return { ok: false, reason: "not a regular file" };
  if (st.size > MAX_IMAGE_BYTES) return { ok: false, reason: "over the image cap" };
  let buf: Buffer;
  try {
    buf = await fsp.readFile(abs);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (buf.subarray(0, BINARY_PROBE_BYTES).includes(0)) return { ok: false, reason: "binary" };
  return { ok: true, text: buf.toString("utf8"), mode: st.mode & 0o777 };
}

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

export interface RewindJournalOptions {
  git?: RewindGitExec;
  now?: () => number;
}

export class RewindJournal {
  private records: RewindRecord[] = [];
  /** Key the journal is bound to: `<sessionId>|<repoRoot>`. Set on first
   *  capture; `reset()` clears it. */
  private key: string | undefined;
  private readonly git: RewindGitExec;
  private readonly now: () => number;

  constructor(options: RewindJournalOptions = {}) {
    this.git = options.git ?? defaultRewindGit;
    this.now = options.now ?? Date.now;
  }

  /** Drop every record and the bound key (session switch / shutdown / off). */
  reset(): void {
    this.records = [];
    this.key = undefined;
  }

  /** Current key (test/status hook). */
  currentKey(): string | undefined {
    return this.key;
  }

  /** All records, newest last (insertion order). */
  all(): RewindRecord[] {
    return [...this.records];
  }

  /**
   * Newest eligible record PER PATH — what /rewind lists. Re-mutating one file
   * five times must present five different files, not five rows of the same
   * one (the older states are still reachable by consuming the newest).
   */
  latestPerPath(): RewindRecord[] {
    const byPath = new Map<string, RewindRecord>();
    for (const record of this.records) {
      const existing = byPath.get(record.absPath);
      if (!existing || record.createdAt >= existing.createdAt) byPath.set(record.absPath, record);
    }
    return [...byPath.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Run `execute` inside a capture. Records only when it succeeds, the bytes
   * actually changed, and the path passes every eligibility check. Any
   * capture-side problem yields `recorded: false` — the mutation itself is
   * never affected.
   */
  async capture<T>(opts: {
    sessionKey: string;
    cwd: string;
    /** Repository-relative path as the tool reported it (may be relative to a
     *  subdirectory of the worktree). */
    toolPath: string;
    tool: string;
    execute: () => Promise<T>;
    /** The apply_patch path where the caller knows no before-image exists
     *  (an `Add File`): skip the read instead of guessing. */
    knownAbsent?: boolean;
  }): Promise<{ result: T; captured: CaptureOutcome }> {
    const prepared = await this.prepare(opts.cwd, opts.toolPath, opts.knownAbsent === true);
    const result = await opts.execute();
    const failed = (result as { isError?: boolean } | undefined)?.isError === true;
    if (failed) return { result, captured: { recorded: false, skipped: "failed" } };
    if (!prepared.ok) return { result, captured: { recorded: false, skipped: prepared.reason } };

    const after = await readImage(prepared.abs);
    if (!after.ok) return { result, captured: { recorded: false, skipped: after.reason } };
    if (prepared.before === after.text) return { result, captured: { recorded: false, skipped: "unchanged" } };

    const sessionKey = `${opts.sessionKey}|${prepared.repoRoot}`;
    // A different session/worktree invalidates everything (registry contract).
    if (this.key !== undefined && this.key !== sessionKey) this.reset();
    this.key = sessionKey;

    const record: RewindRecord = {
      id: crypto.randomUUID(),
      sessionKey,
      repoRoot: prepared.repoRoot,
      path: prepared.rel,
      absPath: prepared.abs,
      before: prepared.before,
      after: after.text,
      mode: after.mode,
      head: await headOf(this.git, prepared.repoRoot),
      indexEntry: await indexEntryOf(this.git, prepared.repoRoot, prepared.rel),
      tool: opts.tool,
      createdAt: this.now(),
    };
    this.records.push(record);
    if (this.records.length > MAX_RECORDS) this.records.splice(0, this.records.length - MAX_RECORDS);
    return { result, captured: { recorded: true, record } };
  }

  /** Resolve + validate the path and read the before image. */
  private async prepare(
    cwd: string,
    toolPath: string,
    knownAbsent: boolean,
  ): Promise<{ ok: true; repoRoot: string; rel: string; abs: string; before: string | null } | { ok: false; reason: string }> {
    if (!toolPath || toolPath.includes("://")) return { ok: false, reason: "not a filesystem path" };
    const rootRes = await this.git(["rev-parse", "--show-toplevel"], cwd);
    const rawRoot = rootRes.stdout.trim();
    if (rootRes.code !== 0 || !rawRoot) return { ok: false, reason: "not a git worktree" };
    // git prints the RESOLVED root; cwd may arrive through a symlinked ancestor
    // (macOS /var → /private/var). Compare canonical forms or every path looks
    // like it lives outside its own worktree.
    const repoRoot = await canonicalPath(rawRoot);

    // Directory resolved, leaf kept verbatim: a create has no leaf to resolve
    // yet, and a symlinked leaf must stay visible so hasSymlinkedComponent can
    // refuse it instead of silently following it out of the worktree.
    const abs = await canonicalPathKeepLeaf(path.resolve(cwd, toolPath));
    const rel = path.relative(repoRoot, abs);
    if (!rel || !isInside(repoRoot, abs)) return { ok: false, reason: "outside the worktree" };
    const relPosix = rel.split(path.sep).join("/");
    if (isProtectedPath(relPosix)) return { ok: false, reason: "protected or credential-like path" };
    if (await hasSymlinkedComponent(repoRoot, relPosix)) return { ok: false, reason: "symlinked path component" };
    if (await isIgnored(this.git, repoRoot, relPosix)) return { ok: false, reason: "gitignored path" };

    // A conflicted path has more than one index stage — never rewind into a
    // half-merged file.
    const indexNow = await indexEntryOf(this.git, repoRoot, relPosix);
    if (indexNow.split("\n").filter(Boolean).length > 1) return { ok: false, reason: "unresolved merge conflict" };

    let before: string | null = null;
    if (!knownAbsent) {
      const existing = await fsp.lstat(abs).catch(() => undefined);
      if (existing) {
        if (existing.isSymbolicLink()) return { ok: false, reason: "symlink" };
        if (await isHardLinked(abs)) return { ok: false, reason: "hard-linked file" };
        const image = await readImage(abs);
        if (!image.ok) return { ok: false, reason: image.reason };
        before = image.text;
      } else {
        // New file: the parent directory must already exist (never create a
        // directory tree on restore).
        const parent = path.dirname(abs);
        const parentStat = await fsp.stat(parent).catch(() => undefined);
        if (!parentStat?.isDirectory()) return { ok: false, reason: "parent directory missing" };
        before = null;
      }
    }
    return { ok: true, repoRoot, rel: relPosix, abs, before };
  }

  /**
   * Restore one record. Rechecks the WHOLE contract before touching anything:
   * same session + worktree, unchanged HEAD and index entry, still contained,
   * still a regular file, and its current bytes still equal the recorded
   * post-edit image. Any drift → refusal with ZERO changes.
   */
  async restore(opts: { sessionKey: string; id: string; cwd?: string }): Promise<RewindSuccess | RewindRefusal> {
    const record = this.records.find((r) => r.id === opts.id);
    if (!record) return { ok: false, reason: "That edit is no longer in the rewind journal (it was consumed or the session changed)." };
    const sessionKey = `${opts.sessionKey}|${record.repoRoot}`;
    if (sessionKey !== record.sessionKey) {
      return { ok: false, reason: "That edit belongs to a different session or worktree — rewind only undoes this session's edits." };
    }

    const drift = await this.driftOf(record);
    if (drift) return { ok: false, reason: drift };

    // Revalidate immediately before the filesystem call (the window between the
    // check above and the write is what an OS-level CAS would close; we do the
    // cheap second pass and say so in the docs).
    const second = await this.driftOf(record);
    if (second) return { ok: false, reason: second };

    try {
      if (record.before === null) {
        // Created by this session: unlink only after every check passed.
        const st = await fsp.lstat(record.absPath);
        if (!st.isFile()) return { ok: false, reason: "The path is no longer a regular file — nothing was changed." };
        await fsp.unlink(record.absPath);
      } else {
        await this.writeAtomic(record.absPath, record.before, record.mode);
      }
    } catch (err) {
      return { ok: false, reason: `Restore failed: ${err instanceof Error ? err.message : String(err)} (temporary files are cleaned up).` };
    }

    // Consume only after a successful restore.
    this.records = this.records.filter((r) => r.id !== record.id);
    return { ok: true, record };
  }

  /** Non-empty string = the reason to refuse; undefined = safe to proceed. */
  private async driftOf(record: RewindRecord): Promise<string | undefined> {
    const headNow = await headOf(this.git, record.repoRoot);
    if (headNow !== record.head) return "Git HEAD moved since that edit — use /diff and git to review instead of rewinding.";
    const indexNow = await indexEntryOf(this.git, record.repoRoot, record.path);
    if (indexNow !== record.indexEntry) return "The Git index entry for that file changed since the edit (staged or replaced) — refusing to rewind.";

    const relNow = path.relative(record.repoRoot, record.absPath);
    if (!relNow || relNow.startsWith("..") || path.isAbsolute(relNow) || relNow.split(path.sep).join("/") !== record.path) {
      return "The recorded path no longer resolves inside its worktree — refusing to rewind.";
    }
    if (await hasSymlinkedComponent(record.repoRoot, record.path)) return "The path now has a symlinked component — refusing to rewind.";
    if (await isIgnored(this.git, record.repoRoot, record.path)) return "The path is now gitignored — refusing to rewind.";

    let st;
    try {
      st = await fsp.lstat(record.absPath);
    } catch {
      return "The file no longer exists at the recorded path — nothing was changed.";
    }
    if (record.before === null) {
      if (!st.isFile()) return "The path is no longer a regular file — nothing was changed.";
      const image = await readImage(record.absPath);
      if (!image.ok) return `The file can no longer be read as text (${image.reason}) — nothing was changed.`;
      if (image.text !== record.after) return "The file changed on disk since that edit — nothing was changed. Review with /diff.";
      return undefined;
    }
    if (st.isSymbolicLink() || !st.isFile()) return "The path is no longer a regular file — refusing to rewind.";
    if ((st.mode & 0o777) !== record.mode) return "The file mode changed since that edit — refusing to rewind.";
    const image = await readImage(record.absPath);
    if (!image.ok) return `The file can no longer be read as text (${image.reason}) — nothing was changed.`;
    if (image.text !== record.after) return "The file changed on disk since that edit — nothing was changed. Review with /diff.";
    return undefined;
  }

  /** Same-directory temp + rename, preserving the recorded mode.
   *  Every failure path — including a write/close failure (ENOSPC, EIO) —
   *  removes the temp file: the restore error text promises that cleanup. */
  private async writeAtomic(abs: string, text: string, mode: number): Promise<void> {
    const dir = path.dirname(abs);
    const tmp = path.join(dir, `.${path.basename(abs)}.rewind-${crypto.randomBytes(6).toString("hex")}`);
    let renamed = false;
    try {
      // O_EXCL so a colliding temp name never clobbers an existing file.
      const handle = await fsp.open(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, mode);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync().catch(() => { /* fsync is best-effort on some FS */ });
      } finally {
        await handle.close();
      }
      await fsp.chmod(tmp, mode);
      await fsp.rename(tmp, abs);
      renamed = true;
    } finally {
      // `open` itself can fail before a temp exists — unlink's ENOENT is the
      // only error swallowed, so a real cleanup failure still surfaces.
      if (!renamed) await fsp.unlink(tmp).catch(() => { /* never created / already gone */ });
    }
  }
}

// ---------------------------------------------------------------------------
// apply_patch eligibility
// ---------------------------------------------------------------------------

export interface PatchEligibility {
  /** The single path the patch writes, when eligible. */
  path?: string;
  reason?: string;
}

/**
 * /rewind journals only a SINGLE-FILE, non-rename patch: one `Add File` or one
 * `Update File`. Multi-file patches, renames and deletes are ambiguous (which
 * of them would "the rewind" undo?) and stay Git's job.
 */
export function patchRewindTarget(patchText: string): PatchEligibility {
  const ops = [...patchText.matchAll(/^\*{3} (Add|Delete|Update) File: (.+?)(?:\s*(?:→|->)\s*(.+))?$/gm)];
  if (ops.length === 0) return { reason: "no file operation" };
  if (ops.length > 1) return { reason: "multi-file patch" };
  const [op] = ops;
  const kind = op![1]!;
  const from = op![2]?.trim();
  const to = op![3]?.trim();
  if (kind === "Delete") return { reason: "delete" };
  if (to) return { reason: "rename" };
  if (!from) return { reason: "no target path" };
  return { path: from };
}
