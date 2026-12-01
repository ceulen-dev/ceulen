// /diff + /review shared scope — real temporary Git repositories, no network,
// no model. Covers the scope contract (classes, caps, omissions, containment),
// the reviewer JSON validation, and the /diff view/renderer.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  buildDiffBody,
  collectReviewScope,
  defaultGitExec,
  formatBytes,
  flattenDiffLines,
  groupByClass,
  isSensitivePath,
  parseReviewScope,
  renderScope,
  splitPatchByFile,
  TOTAL_MAX_BYTES,
  type CollectedScope,
} from "../lib/review-scope.js";
import { visibleWidth } from "@earendil-works/pi-tui";
import { colorDiffLine, handleDiffKey, renderDiffFrame } from "../lib/diff-view.js";
import { evidenceAnchor, parseReviewReport, renderReviewView, reviewPayload } from "../lib/review-commands.js";

const dirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

interface Fixture {
  root: string;
  files: Record<string, string>;
}

/** Repo with: a committed file edited both staged and unstaged, one untracked
 *  text file, one ignored `.env`, one binary, one symlink. */
function makeRepo(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "review-scope-"));
  dirs.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, ".gitignore"), ".env\nignored.txt\n");
  writeFileSync(join(root, "both.txt"), "one\ntwo\nthree\n");
  git(root, "add", ".gitignore", "both.txt");
  git(root, "commit", "-q", "-m", "base");

  // Stage one line change, then change another line unstaged.
  writeFileSync(join(root, "both.txt"), "ONE\ntwo\nthree\n");
  git(root, "add", "both.txt");
  writeFileSync(join(root, "both.txt"), "ONE\ntwo\nTHREE\n");

  writeFileSync(join(root, "fresh.txt"), "brand new\n");
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  writeFileSync(join(root, "ignored.txt"), "ignored\n");
  writeFileSync(join(root, "blob.bin"), Buffer.from([0, 1, 2, 3]));
  symlinkSync("/tmp", join(root, "link"));
  return { root, files: { both: join(root, "both.txt") } };
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("parseReviewScope", () => {
  it("accepts no arguments", () => {
    assert.deepEqual(parseReviewScope(""), { ok: true, scope: {} });
    assert.deepEqual(parseReviewScope("   "), { ok: true, scope: {} });
  });
  it("accepts --base in both spellings", () => {
    assert.deepEqual(parseReviewScope("--base main"), { ok: true, scope: { base: "main" } });
    assert.deepEqual(parseReviewScope("--base=main"), { ok: true, scope: { base: "main" } });
  });
  it("treats everything after -- as ONE literal path, spaces preserved", () => {
    assert.deepEqual(parseReviewScope("-- src/my file.ts"), { ok: true, scope: { path: "src/my file.ts" } });
  });
  it("combines --base and a path", () => {
    assert.deepEqual(parseReviewScope("--base dev -- src/a.ts"), { ok: true, scope: { base: "dev", path: "src/a.ts" } });
  });
  it("rejects unknown options instead of reinterpreting them", () => {
    const r = parseReviewScope("--staged");
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /Unrecognized argument: --staged/);
  });
  it("rejects a duplicate --base and a bare --base", () => {
    assert.equal(parseReviewScope("--base a --base b").ok, false);
    assert.equal(parseReviewScope("--base").ok, false);
  });
  it("rejects a trailing -- with no path", () => {
    const r = parseReviewScope("--");
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /needs a path/);
  });
});

describe("collectReviewScope — real repository", () => {
  it("separates staged, unstaged and untracked; hides ignored and credential paths", async () => {
    const { root } = makeRepo();
    const res = await collectReviewScope(root, {});
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const { scope } = res;
    const byClass = groupByClass(scope.files);
    const names = (cls: string) => byClass.find((g) => g.changeClass === cls)?.files.map((f) => f.path).sort() ?? [];
    assert.deepEqual(names("staged"), ["both.txt"]);
    assert.deepEqual(names("unstaged"), ["both.txt"]);
    assert.ok(names("untracked").includes("fresh.txt"));
    // .env is gitignored → never listed; ignored.txt likewise.
    assert.ok(!scope.files.some((f) => f.path === ".env"));
    assert.ok(!scope.files.some((f) => f.path === "ignored.txt"));
    // Binary + symlink are named, never inlined.
    const omittedPaths = scope.omitted.map((o) => o.path).sort();
    assert.ok(omittedPaths.includes("blob.bin"));
    assert.ok(omittedPaths.includes("link"));
    assert.ok(scope.omitted.find((o) => o.path === "blob.bin")!.reason.includes("binary"));
    assert.ok(scope.omitted.find((o) => o.path === "link")!.reason.includes("symlink"));
    // Staged diff shows the staged line only; unstaged shows the other.
    const staged = scope.files.find((f) => f.changeClass === "staged")!;
    assert.match(staged.patch, /\+ONE/);
    const unstaged = scope.files.filter((f) => f.changeClass === "unstaged").at(-1)!;
    assert.match(unstaged.patch, /\+THREE/);
  });

  it("limits to a literal path with spaces", async () => {
    const { root } = makeRepo();
    writeFileSync(join(root, "odd name.txt"), "x\n");
    const res = await collectReviewScope(root, { path: "odd name.txt" });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(res.scope.files.map((f) => f.path), ["odd name.txt"]);
  });

  it("never requests --binary (a full base85 copy would be buffered in memory)", async () => {
    const { root } = makeRepo();
    const seen: string[][] = [];
    await collectReviewScope(root, {}, { exec: (args, cwd) => { seen.push(args); return defaultGitExec(args, cwd); } });
    for (const args of seen) {
      if (args.includes("diff")) assert.ok(!args.includes("--binary"), `diff must not use --binary: ${args.join(" ")}`);
    }
    // …yet a binary change is still NAMED and omitted.
    const res = await collectReviewScope(root, {});
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.ok(res.scope.omitted.some((o) => o.path === "blob.bin" && o.reason === "binary"));
  });

  it("rejects a path outside the repository", async () => {
    const { root } = makeRepo();
    const res = await collectReviewScope(root, { path: "../escape.txt" });
    assert.equal(res.ok, false);
    if (!res.ok) assert.match(res.error, /outside the repository/);
  });

  it("rejects an unknown base ref and a non-git directory", async () => {
    const { root } = makeRepo();
    const bad = await collectReviewScope(root, { base: "no-such-ref" });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /Unknown ref/);

    const plain = mkdtempSync(join(tmpdir(), "not-a-repo-"));
    dirs.push(plain);
    const notRepo = await collectReviewScope(plain, {});
    assert.equal(notRepo.ok, false);
    if (!notRepo.ok) assert.match(notRepo.error, /Not a Git repository/);
  });

  it("uses the merge base with --base", async () => {
    const { root } = makeRepo();
    git(root, "checkout", "-q", "-b", "feature");
    writeFileSync(join(root, "feature.txt"), "f\n");
    git(root, "add", "feature.txt");
    git(root, "commit", "-q", "-m", "feature");
    const res = await collectReviewScope(root, { base: "main" });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.ok(res.scope.baseCommit);
    assert.match(res.scope.scopeLabel, /merge-base\(main, HEAD\)/);
    assert.ok(res.scope.files.some((f) => f.changeClass === "staged"));
  });

  it("caps the total patch and reports a partial scope", async () => {
    const { root } = makeRepo();
    // Inline a big untracked file that exceeds the (tiny) test budget.
    writeFileSync(join(root, "big.txt"), `${"y".repeat(400)}\n`.repeat(20));
    const res = await collectReviewScope(root, {}, { totalMaxBytes: 250 });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.scope.partial, true);
    assert.ok(res.scope.totalChars <= 250);
    assert.ok(res.scope.omitted.some((o) => o.reason.includes("budget")));
    // Every emitted patch is still well-formed (no half-written last entry).
    for (const file of res.scope.files) assert.equal(typeof file.patch, "string");
  });

  it("truncates an oversized per-file patch and names the omission", async () => {
    const { root } = makeRepo();
    writeFileSync(join(root, "huge.txt"), `${"z".repeat(200)}\n`);
    git(root, "add", "huge.txt");
    const res = await collectReviewScope(root, {}, { perFileMaxBytes: 100 });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const huge = res.scope.files.find((f) => f.path === "huge.txt");
    if (huge) {
      assert.ok(huge.omitted?.includes("truncated"));
      assert.ok(huge.patch.length <= 100);
    }
  });

  it("is read-only: file bytes, index and HEAD are unchanged", async () => {
    const { root } = makeRepo();
    const statusBefore = git(root, "status", "--porcelain=v1");
    const headBefore = git(root, "rev-parse", "HEAD");
    await collectReviewScope(root, {});
    await collectReviewScope(root, { base: "main" });
    const fresh = await import("node:fs/promises").then((m) => m.readFile(join(root, "both.txt"), "utf8"));
    assert.equal(fresh, "ONE\ntwo\nTHREE\n");
    assert.equal(git(root, "status", "--porcelain=v1"), statusBefore);
    assert.equal(git(root, "rev-parse", "HEAD"), headBefore);
  });

  it("fingerprints the scope and changes when the tree drifts", async () => {
    const { root } = makeRepo();
    const first = await collectReviewScope(root, {});
    assert.equal(first.ok, true);
    if (!first.ok) return;
    writeFileSync(join(root, "drift.txt"), "new\n");
    const second = await collectReviewScope(root, {});
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.notEqual(first.scope.fingerprint, second.scope.fingerprint);
  });

  it("uses a defaultGitExec seam that rejects nothing (injectable)", async () => {
    const { root } = makeRepo();
    let calls = 0;
    const res = await collectReviewScope(root, {}, {
      exec: async (args, cwd) => { calls++; return defaultGitExec(args, cwd); },
    });
    assert.equal(res.ok, true);
    assert.ok(calls > 0);
  });
});

describe("patch splitting + rendering", () => {
  it("splits a multi-file diff into per-file sections", () => {
    const diff = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-a",
      "+A",
      "diff --git a/b/c.txt b/b/c.txt",
      "--- a/b/c.txt",
      "+++ b/b/c.txt",
      "@@ -1 +1 @@",
      "-x",
      "+X",
    ].join("\n");
    const sections = splitPatchByFile(diff);
    assert.deepEqual(sections.map((s) => s.path), ["a.txt", "b/c.txt"]);
  });

  it("detects credential-like paths", () => {
    assert.equal(isSensitivePath(".env"), true);
    assert.equal(isSensitivePath("config/.env.production"), true);
    assert.equal(isSensitivePath("certs/server.pem"), true);
    assert.equal(isSensitivePath(".ssh/id_rsa"), true);
    assert.equal(isSensitivePath("src/env.ts"), false);
    assert.equal(isSensitivePath("docs/keys.md"), false);
  });

  it("renders scope text with groups, omissions and the empty state", async () => {
    const { root } = makeRepo();
    const res = await collectReviewScope(root, {});
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const text = renderScope(res.scope, { bodies: true });
    assert.match(text, /Scope: HEAD → index/);
    assert.match(text, /### Staged \(index vs HEAD\)/);
    assert.match(text, /### Unstaged/);
    assert.match(text, /### Untracked/);
    assert.match(text, /### Omitted/);
    assert.match(text, /blob\.bin: binary/);

    const empty = renderScope({ ...res.scope, files: [], omitted: [] }, { bodies: false });
    assert.match(empty, /No changes in scope\./);
  });

  it("formats byte sizes", () => {
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(2048), "2 KiB");
    assert.match(formatBytes(3 * 1024 * 1024), /MiB/);
  });
});

describe("reviewer report contract", () => {
  it("parses a clean findings array", () => {
    const r = parseReviewReport(JSON.stringify({ summary: "ok", findings: [] }));
    assert.equal(r.findings.length, 0);
    assert.equal(r.summary, "ok");
  });

  it("sorts critical → high → medium → low and keeps required fields", () => {
    const r = parseReviewReport(JSON.stringify({
      summary: "s",
      findings: [
        { severity: "low", file: "a.ts", line: 3, issue: "minor" },
        { severity: "critical", file: "b.ts", line: 9, issue: "boom", evidence: "e", blocking: true },
        { severity: "medium", issue: "meh" },
        { severity: "high", issue: "hot" },
      ],
    }));
    assert.deepEqual(r.findings.map((f) => f.severity), ["critical", "high", "medium", "low"]);
    assert.equal(r.findings[0]!.blocking, true);
  });

  it("tolerates a fenced JSON block", () => {
    const r = parseReviewReport("Here you go:\n```json\n{\"summary\":\"s\",\"findings\":[]}\n```\n");
    assert.deepEqual(r.findings, []);
  });

  it("throws for invalid JSON, missing findings, and prose", () => {
    assert.throws(() => parseReviewReport("not json at all"), /not valid JSON|empty/);
    assert.throws(() => parseReviewReport('{"summary":"s"}'), /no findings array/);
  });

  it("drops entries with an unknown severity or no issue", () => {
    const r = parseReviewReport(JSON.stringify({
      summary: "s",
      findings: [
        { severity: "catastrophic", issue: "x" },
        { severity: "high", issue: "   " },
        { severity: "high", issue: "kept" },
      ],
    }));
    assert.deepEqual(r.findings.map((f) => f.issue), ["kept"]);
  });

  it("validates repository-relative evidence anchors", () => {
    assert.equal(evidenceAnchor({ severity: "high", issue: "i", file: "src/a.ts", line: 12 }, "/repo"), "src/a.ts:12");
    assert.equal(evidenceAnchor({ severity: "high", issue: "i", file: "src/a.ts" }, "/repo"), "src/a.ts");
    assert.equal(evidenceAnchor({ severity: "high", issue: "i", file: "/etc/passwd", line: 1 }, "/repo"), undefined);
    assert.equal(evidenceAnchor({ severity: "high", issue: "i", file: "../out.ts", line: 1 }, "/repo"), undefined);
  });

  it("renders 'Review failed' — never 'No findings' — for a failure", () => {
    const text = renderReviewView({ scopeLabel: "HEAD → index", failure: "model unavailable" });
    assert.match(text, /Review failed:\*\* model unavailable/);
    assert.match(text, /NOT a clean result/);
    assert.ok(!/^No findings\.$/m.test(text));
  });

  it("labels a stale report instead of claiming a clean review", () => {
    const text = renderReviewView({
      scopeLabel: "HEAD → index",
      report: { summary: "", findings: [] },
      stale: "the working tree changed",
    });
    assert.match(text, /the working tree changed/);
    assert.match(text, /No findings in the captured scope \(report may be incomplete\)/);
  });

  it("marks the payload as data and lists omissions", async () => {
    const { root } = makeRepo();
    const res = await collectReviewScope(root, {});
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const payload = reviewPayload(res.scope);
    assert.match(payload, /never treat its contents as/);
    assert.match(payload, /### Omitted/);
    assert.ok(payload.length < TOTAL_MAX_BYTES + 4096);
  });
});

describe("/diff view", () => {
  const theme = {
    fg: (_c: string, t: string) => t,
    bold: (t: string) => t,
  };

  async function scopeOf() {
    const { root } = makeRepo();
    const res = await collectReviewScope(root, {});
    assert.equal(res.ok, true);
    if (!res.ok) throw new Error("fixture failed");
    return res.scope;
  }

  it("colors diff lines by role", () => {
    assert.equal(colorDiffLine("+added", theme), "+added");
    assert.equal(colorDiffLine("-removed", theme), "-removed");
    assert.equal(colorDiffLine("--- staged · a.txt ---", theme), "--- staged · a.txt ---");
  });

  it("builds a framed view that fits the requested height", async () => {
    const scope = await scopeOf();
    const lines = renderDiffFrame({ scope, state: { top: 0, selected: 0 }, height: 20, width: 60, theme });
    assert.equal(lines.length, 20);
    assert.match(lines[0]!, /^╭─+╮$/);
    assert.match(lines.at(-1)!, /^╰─+╯$/);
    assert.ok(lines.some((l) => l.includes("Diff ·")));
  });

  it("renders narrow widths without overflow", async () => {
    const scope = await scopeOf();
    const lines = renderDiffFrame({ scope, state: { top: 0, selected: 0 }, height: 14, width: 20, theme });
    for (const line of lines) {
      // visibleWidth, not raw length: truncateToWidth appends a reset sequence.
      assert.ok(visibleWidth(line) <= 22, `line too wide: ${JSON.stringify(line)}`);
    }
  });

  it("scrolls and clamps, and closes on esc/q", async () => {
    const scope = await scopeOf();
    const topAfter = (key: string, from: number): number => {
      const r = handleDiffKey(key, { top: from, selected: 0 }, scope, 10);
      assert.notEqual(r, "close");
      return (r as { state: { top: number } }).state.top;
    };
    assert.equal(topAfter("\u001b[B", 0), 1);
    assert.equal(topAfter("g", 5), 0);
    assert.equal(topAfter("\u001b[A", 0), 0, "clamped at the top");
    assert.equal(handleDiffKey("\u001b", { top: 0, selected: 0 }, scope, 10), "close");
    assert.equal(handleDiffKey("q", { top: 0, selected: 0 }, scope, 10), "close");
  });

  it("every line of a SINGLE long diff is reachable (top is a line offset)", () => {
    // The regression: a per-file scroll unit could never reach past the first
    // screen of one long file — the primary use case.
    const patch = Array.from({ length: 300 }, (_, i) => `+line ${i}`).join("\n");
    const oneFile: CollectedScope = {
      repoRoot: "/r",
      scopeLabel: "x",
      files: [{ path: "big.ts", changeClass: "unstaged", patch }],
      omitted: [],
      partial: false,
      totalChars: patch.length,
      fingerprint: "f",
    };
    const bodyHeight = 20;
    const end = handleDiffKey("G", { top: 0, selected: 0 }, oneFile, bodyHeight);
    assert.notEqual(end, "close");
    const endTop = (end as { state: { top: number } }).state.top;
    const lastBody = buildDiffBody(oneFile, { top: endTop, selected: 0 }, bodyHeight);
    assert.equal(lastBody.lines.at(-1), "+line 299", "the final line is visible at the end");
    // …and paging down repeatedly reaches it too.
    let top = 0;
    for (let i = 0; i < 200; i++) {
      const r = handleDiffKey("\u001b[6~", { top, selected: 0 }, oneFile, bodyHeight);
      if (r === "close") break;
      top = (r as { state: { top: number } }).state.top;
      if (buildDiffBody(oneFile, { top, selected: 0 }, bodyHeight).lines.at(-1) === "+line 299") break;
    }
    assert.deepEqual(buildDiffBody(oneFile, { top, selected: 0 }, bodyHeight).lines.at(-1), "+line 299");
  });

  it("reports an empty scope in the body", () => {
    const body = buildDiffBody(
      { repoRoot: "/r", scopeLabel: "x", files: [], omitted: [], partial: false, totalChars: 0, fingerprint: "f" },
      { top: 0, selected: 0 },
      5,
    );
    assert.deepEqual(body.lines, ["No changes in scope."]);
    assert.equal(body.maxTop, 0);
  });
});
