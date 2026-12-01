// /rewind — real temporary Git repositories, no model, no timers.
//
// Every case here maps to a verification step in the plan: restore existing
// dirty content exactly, remove a created file without touching neighbours,
// refuse a committed/staged/replaced file, skip symlinks and ignored paths,
// make no writes when the checks fail, and cap/reset the journal.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  defaultRewindGit,
  MAX_IMAGE_BYTES,
  MAX_RECORDS,
  patchRewindTarget,
  RewindJournal,
  type RewindGitExec,
} from "../lib/rewind.js";
import { renderRewindDiff, renderRewindList, rewindRowLabel } from "../lib/rewind-view.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo(opts: { commit?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "rewind-"));
  dirs.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(root, "app.ts"), "const a = 1;\nconst b = 2;\n");
  git(root, "add", ".gitignore", "app.ts");
  if (opts.commit !== false) git(root, "commit", "-q", "-m", "base");
  return root;
}

const read = (p: string): string => readFileSync(p, "utf8");

describe("patchRewindTarget", () => {
  it("accepts a single Add File and a single non-rename Update", () => {
    assert.deepEqual(patchRewindTarget("*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch"), { path: "a.ts" });
    assert.deepEqual(patchRewindTarget("*** Begin Patch\n*** Update File: src/b.ts\n@@ x\n-y\n+z\n*** End Patch"), { path: "src/b.ts" });
  });
  it("rejects multi-file patches, renames and deletes", () => {
    const multi = "*** Begin Patch\n*** Update File: a.ts\n-x\n+y\n*** Update File: b.ts\n-x\n+y\n*** End Patch";
    assert.equal(patchRewindTarget(multi).reason, "multi-file patch");
    assert.equal(patchRewindTarget("*** Begin Patch\n*** Update File: a.ts -> b.ts\n@@ x\n-y\n+z\n*** End Patch").reason, "rename");
    assert.equal(patchRewindTarget("*** Begin Patch\n*** Update File: a.ts \u2192 b.ts\n@@ x\n-y\n+z\n*** End Patch").reason, "rename");
    assert.equal(patchRewindTarget("*** Begin Patch\n*** Delete File: a.ts\n*** End Patch").reason, "delete");
  });
});

describe("RewindJournal — capture", () => {
  it("records an edit over existing dirty content and restores it exactly", async () => {
    const root = makeRepo();
    const file = join(root, "app.ts");
    // Dirty the working tree first: rewind must restore the DIRTY state, not HEAD.
    writeFileSync(file, "const a = 1;\nconst b = 2; // dirty\n");
    const journal = new RewindJournal();

    const { captured } = await journal.capture({
      sessionKey: "s1",
      cwd: root,
      toolPath: "app.ts",
      tool: "edit",
      execute: async () => {
        writeFileSync(file, "const a = 1;\nconst b = 99;\n");
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    assert.equal(captured.recorded, true);
    if (!captured.recorded) return;
    assert.equal(captured.record.before, "const a = 1;\nconst b = 2; // dirty\n");
    assert.equal(captured.record.after, "const a = 1;\nconst b = 99;\n");

    const outcome = await journal.restore({ sessionKey: "s1", id: captured.record.id });
    assert.equal(outcome.ok, true);
    assert.equal(read(file), "const a = 1;\nconst b = 2; // dirty\n", "the dirty state returns, not HEAD");
    // Consumed: a second attempt is refused.
    const again = await journal.restore({ sessionKey: "s1", id: captured.record.id });
    assert.equal(again.ok, false);
  });

  it("removes a file the session created, leaving neighbours intact", async () => {
    const root = makeRepo();
    const dir = join(root, "src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "keep.ts"), "keep\n");
    const created = join(dir, "new.ts");
    const journal = new RewindJournal();

    const { captured } = await journal.capture({
      sessionKey: "s1",
      cwd: root,
      toolPath: "src/new.ts",
      tool: "write",
      execute: async () => {
        writeFileSync(created, "brand new\n");
        return {};
      },
    });
    assert.equal(captured.recorded, true);
    if (!captured.recorded) return;
    assert.equal(captured.record.before, null);

    const outcome = await journal.restore({ sessionKey: "s1", id: captured.record.id });
    assert.equal(outcome.ok, true);
    assert.equal(statSync(dir).isDirectory(), true, "the parent directory stays");
    assert.equal(read(join(dir, "keep.ts")), "keep\n", "the neighbour is untouched");
    assert.throws(() => statSync(created), /ENOENT/);
  });

  it("skips an unchanged write and a failed tool call", async () => {
    const root = makeRepo();
    const file = join(root, "app.ts");
    const journal = new RewindJournal();
    const unchanged = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "write",
      execute: async () => { writeFileSync(file, read(file)); return {}; },
    });
    assert.deepEqual(unchanged.captured, { recorded: false, skipped: "unchanged" });
    const failed = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "write",
      execute: async () => ({ isError: true }),
    });
    assert.deepEqual(failed.captured, { recorded: false, skipped: "failed" });
    assert.equal(journal.all().length, 0);
  });

  it("skips symlinked, gitignored, binary and oversized paths without failing the edit", async () => {
    const root = makeRepo();
    symlinkSync("/tmp", join(root, "link"));
    const journal = new RewindJournal();
    const cases: Array<[string, string]> = [
      ["link", "symlinked path component"],
      ["ignored.txt", "gitignored path"],
      [".git/config", "protected or credential-like path"],
      [".env", "protected or credential-like path"],
    ];
    for (const [toolPath, expected] of cases) {
      const out = await journal.capture({
        sessionKey: "s1", cwd: root, toolPath, tool: "write",
        execute: async () => ({ content: [{ type: "text", text: "edited anyway" }] }),
      });
      assert.equal(out.captured.recorded, false, toolPath);
      if (!out.captured.recorded) assert.match(out.captured.skipped ?? "", new RegExp(expected));
      assert.deepEqual(out.result, { content: [{ type: "text", text: "edited anyway" }] }, "the edit still reports its result");
    }

    // Binary: NUL bytes in the first 8 KiB.
    writeFileSync(join(root, "bin.dat"), Buffer.from([0, 1, 2]));
    const bin = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "bin.dat", tool: "write",
      execute: async () => ({}),
    });
    assert.equal(bin.captured.recorded, false);

    // Oversized.
    writeFileSync(join(root, "big.txt"), "x".repeat(MAX_IMAGE_BYTES + 10));
    const big = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "big.txt", tool: "write",
      execute: async () => ({}),
    });
    assert.equal(big.captured.recorded, false);
    if (!big.captured.recorded) assert.match(big.captured.skipped ?? "", /image cap/);
  });

  it("refuses a path outside the worktree and a non-git directory", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const outside = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "../escape.ts", tool: "write",
      execute: async () => ({}),
    });
    assert.equal(outside.captured.recorded, false);
    if (!outside.captured.recorded) assert.match(outside.captured.skipped ?? "", /outside the worktree/);

    const plain = mkdtempSync(join(tmpdir(), "rewind-nogit-"));
    dirs.push(plain);
    const notGit = await journal.capture({
      sessionKey: "s1", cwd: plain, toolPath: "a.txt", tool: "write",
      execute: async () => ({}),
    });
    assert.equal(notGit.captured.recorded, false);
  });

  it("keeps only the newest MAX_RECORDS and reports one row per path", async () => {
    const root = makeRepo();
    const journal = new RewindJournal({ now: (() => { let t = 0; return () => ++t; })() });
    for (let i = 0; i < MAX_RECORDS + 5; i++) {
      writeFileSync(join(root, "app.ts"), `const a = ${i};\n`);
      await journal.capture({
        sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "write",
        execute: async () => { writeFileSync(join(root, "app.ts"), `const a = ${i + 100};\n`); return {}; },
      });
    }
    assert.equal(journal.all().length, MAX_RECORDS);
    assert.equal(journal.latestPerPath().length, 1, "one row per path");
  });

  it("binds to the session key and resets on a different session", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "write",
      execute: async () => { writeFileSync(join(root, "app.ts"), "one\n"); return {}; },
    });
    assert.equal(journal.all().length, 1);
    await journal.capture({
      sessionKey: "s2", cwd: root, toolPath: "app.ts", tool: "write",
      execute: async () => { writeFileSync(join(root, "app.ts"), "two\n"); return {}; },
    });
    assert.equal(journal.all().length, 1, "s2's journal replaced s1's");
    journal.reset();
    assert.equal(journal.all().length, 0);
    assert.equal(journal.currentKey(), undefined);
  });
});

describe("RewindJournal — restore guards (zero changes on drift)", () => {
  async function captureOne(journal: RewindJournal, root: string) {
    const file = join(root, "app.ts");
    const { captured } = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "edit",
      execute: async () => { writeFileSync(file, "edited\n"); return {}; },
    });
    assert.equal(captured.recorded, true);
    if (!captured.recorded) throw new Error("fixture failed");
    return { record: captured.record, file };
  }

  it("refuses when the file changed on disk after the edit", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const { record, file } = await captureOne(journal, root);
    writeFileSync(file, "someone else wrote this\n");
    const outcome = await journal.restore({ sessionKey: "s1", id: record.id });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.match(outcome.reason, /changed on disk/);
    assert.equal(read(file), "someone else wrote this\n", "zero changes");
    assert.equal(journal.all().length, 1, "the record is not consumed");
  });

  it("refuses when the file was staged", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const { record, file } = await captureOne(journal, root);
    git(root, "add", "app.ts");
    const outcome = await journal.restore({ sessionKey: "s1", id: record.id });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.match(outcome.reason, /index entry/);
    assert.equal(read(file), "edited\n", "zero changes");
  });

  it("refuses when HEAD moved (a commit landed)", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const { record, file } = await captureOne(journal, root);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "later");
    const outcome = await journal.restore({ sessionKey: "s1", id: record.id });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.match(outcome.reason, /HEAD moved/);
    assert.equal(read(file), "edited\n");
  });

  it("refuses a record from a different session", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const { record, file } = await captureOne(journal, root);
    const outcome = await journal.restore({ sessionKey: "other", id: record.id });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.match(outcome.reason, /different session or worktree/);
    assert.equal(read(file), "edited\n");
  });

  it("refuses when the file was replaced by a symlink", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const { record, file } = await captureOne(journal, root);
    rmSync(file);
    symlinkSync("/etc/hosts", file);
    const outcome = await journal.restore({ sessionKey: "s1", id: record.id });
    assert.equal(outcome.ok, false);
    // lstat, not stat: stat follows the link and would always report a file.
    assert.equal(lstatSync(file).isSymbolicLink(), true, "zero changes: the symlink stays");
  });

  it("refuses when the file was deleted", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const { record, file } = await captureOne(journal, root);
    rmSync(file);
    const outcome = await journal.restore({ sessionKey: "s1", id: record.id });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.match(outcome.reason, /no longer exists/);
  });

  it("preserves the recorded mode on restore", async () => {
    const root = makeRepo();
    const journal = new RewindJournal();
    const file = join(root, "app.ts");
    const { captured } = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "edit",
      execute: async () => {
        writeFileSync(file, "edited\n");
        execFileSync("chmod", ["755", file]);
        return {};
      },
    });
    assert.equal(captured.recorded, true);
    if (!captured.recorded) return;
    assert.equal(captured.record.mode, 0o755);
    const outcome = await journal.restore({ sessionKey: "s1", id: captured.record.id });
    assert.equal(outcome.ok, true);
    assert.equal(statSync(file).mode & 0o777, 0o755, "mode preserved through the temp+rename");
  });
});

describe("RewindJournal — failure hygiene", () => {
  it("leaves no temp file when the write itself fails", async () => {
    // The restore error text promises "(temporary files are cleaned up)" — a
    // failing write (ENOSPC, EIO) must not leave .file.rewind-<hex> behind.
    const root = makeRepo();
    const file = join(root, "app.ts");
    const journal = new RewindJournal();
    const { captured } = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "edit",
      execute: async () => { writeFileSync(file, "edited\n"); return {}; },
    });
    assert.equal(captured.recorded, true);
    if (!captured.recorded) return;
    // Make the DIRECTORY read-only so creating/writing the temp file fails,
    // while the target file itself is untouched. On macOS a read-only dir makes
    // open(O_CREAT) fail with EACCES.
    execFileSync("chmod", ["555", root]);
    try {
      const outcome = await journal.restore({ sessionKey: "s1", id: captured.record.id });
      assert.equal(outcome.ok, false, "the restore reports failure");
      const leftovers = readdirSync(root).filter((e) => e.includes(".rewind-"));
      assert.deepEqual(leftovers, [], "no temp file survives a failed write");
      assert.equal(read(file), "edited\n", "and the target is unchanged");
    } finally {
      execFileSync("chmod", ["755", root]);
    }
  });
});

describe("RewindJournal — plumbing", () => {
  it("accepts an injected git exec (read-only commands only)", async () => {
    const root = makeRepo();
    const seen: string[][] = [];
    const exec: RewindGitExec = (args, cwd) => { seen.push(args); return defaultRewindGit(args, cwd); };
    const journal = new RewindJournal({ git: exec });
    await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "write",
      execute: async () => { writeFileSync(join(root, "app.ts"), "x\n"); return {}; },
    });
    assert.ok(seen.length > 0);
    // Nothing may write: no add/commit/reset/checkout/stash/update-index.
    for (const args of seen) {
      for (const forbidden of ["add", "commit", "reset", "checkout", "stash", "update-index", "rm", "mv"]) {
        assert.ok(!args.includes(forbidden), `rewind must never run git ${forbidden}`);
      }
    }
  });

  it("leaves the Git state untouched across capture + restore", async () => {
    const root = makeRepo();
    const before = git(root, "status", "--porcelain=v1");
    const headBefore = git(root, "rev-parse", "HEAD");
    const journal = new RewindJournal();
    const { captured } = await journal.capture({
      sessionKey: "s1", cwd: root, toolPath: "app.ts", tool: "write",
      execute: async () => { writeFileSync(join(root, "app.ts"), "changed\n"); return {}; },
    });
    assert.equal(captured.recorded, true);
    if (!captured.recorded) return;
    await journal.restore({ sessionKey: "s1", id: captured.record.id });
    assert.equal(git(root, "rev-parse", "HEAD"), headBefore);
    // The file content is back, so the working-tree status matches the original.
    assert.equal(git(root, "status", "--porcelain=v1"), before);
  });
});

describe("/rewind view renderers", () => {
  const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };

  function record(over: Partial<{ before: string | null; tool: string; path: string }> = {}) {
    return {
      id: "r1",
      sessionKey: "s|/r",
      repoRoot: "/r",
      path: over.path ?? "src/app.ts",
      absPath: `/r/${over.path ?? "src/app.ts"}`,
      before: over.before === undefined ? "old\n" : over.before,
      after: "new\n",
      mode: 0o644,
      head: "abc",
      indexEntry: "100644 def 0\tsrc/app.ts",
      tool: over.tool ?? "edit",
      createdAt: 1,
    };
  }

  it("labels the action per before-state", () => {
    assert.equal(rewindRowLabel(record() as never), "edit · src/app.ts · restore previous contents");
    assert.equal(rewindRowLabel(record({ before: null }) as never), "edit · src/app.ts · remove file created by this edit");
  });

  it("renders exactly `height` lines and marks the selection", () => {
    const lines = renderRewindList({ records: [record(), record({ path: "b.ts" })] as never, selected: 1, height: 12, width: 80, theme });
    assert.equal(lines.length, 12);
    assert.ok(lines.some((l) => l.startsWith("› ") && l.includes("b.ts")));
  });

  it("shows an empty state instead of a blank box", () => {
    const lines = renderRewindList({ records: [], selected: 0, height: 10, width: 60, theme });
    assert.ok(lines.some((l) => l.includes("Nothing to rewind.")));
    assert.equal(lines.length, 10);
  });

  it("truncates narrow rows without wrapping", () => {
    const lines = renderRewindList({ records: [record({ path: "a/very/long/path/that/keeps/going.ts" })] as never, selected: 0, height: 10, width: 24, theme });
    for (const line of lines) assert.ok(line.length <= 30, `too wide: ${line}`);
  });

  it("previews a create as a warning + additions, an edit as -/+", () => {
    const created = renderRewindDiff({ record: record({ before: null }) as never, height: 12, width: 90, theme });
    assert.ok(created.lines.some((l) => l.includes("rewinding deletes it")));
    assert.ok(created.lines.some((l) => l.startsWith("+new")));
    const edited = renderRewindDiff({ record: record() as never, height: 12, width: 90, theme });
    assert.ok(edited.lines.some((l) => l.startsWith("-old")));
    assert.ok(edited.lines.some((l) => l.startsWith("+new")));
    assert.match(edited.lines.at(-1)!, /enter restore/);
  });

describe("/rewind command gates (no writes on any refusal)", () => {
  async function loadRepair(settings: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "rewind-cmd-"));
    dirs.push(dir);
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ repair: settings }));
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    (globalThis as any).__dirname = join(process.cwd(), "extensions", "modules", "repair");
    const mod = await import("../index.js?cmd=" + Math.random());
    const handlers = new Map<string, (args: string, ctx: any) => Promise<void>>();
    const notifies: string[] = [];
    const pi: any = {
      registerTool() {},
      registerCommand(name: string, def: any) { handlers.set(name, def.handler); },
      registerMessageRenderer() {},
      registerEntryRenderer() {},
      appendEntry() {},
      sendMessage() {},
      on() {},
      getAllTools: () => [],
      getActiveTools: () => [],
      setActiveTools() {},
    };
    (mod.default as (p: any) => void)(pi);
    const restore = () => {
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous;
    };
    return { handlers, notifies, restore };
  }

  it("refuses when repair.rewind is off, and says how to enable it", async () => {
    const cwd = makeRepo();
    const { handlers, notifies, restore } = await loadRepair({ rewind: false });
    try {
      const ctx: any = { cwd, isIdle: () => true, ui: { notify(m: string) { notifies.push(m); }, custom: async () => { throw new Error("must not open"); } }, sessionManager: { getSessionId: () => "s" } };
      await handlers.get("rewind")!("", ctx);
      assert.match(notifies.at(-1)!, /Rewind is off/);
      assert.match(notifies.at(-1)!, /Tools → Repair/);
    } finally { restore(); }
  });

  it("refuses while the session is not idle", async () => {
    const cwd = makeRepo();
    const { handlers, notifies, restore } = await loadRepair({ rewind: true });
    try {
      const ctx: any = { cwd, isIdle: () => false, ui: { notify(m: string) { notifies.push(m); }, custom: async () => { throw new Error("must not open"); } }, sessionManager: { getSessionId: () => "s" } };
      await handlers.get("rewind")!("", ctx);
      assert.match(notifies.at(-1)!, /needs an idle session/);
    } finally { restore(); }
  });

  it("refuses in plan mode with zero changes", async () => {
    const { setPlanActive } = await import("../../../lib/plan-bridge.js");
    const cwd = makeRepo();
    const { handlers, notifies, restore } = await loadRepair({ rewind: true });
    try {
      setPlanActive(true);
      const ctx: any = { cwd, isIdle: () => true, ui: { notify(m: string) { notifies.push(m); }, custom: async () => { throw new Error("must not open"); } }, sessionManager: { getSessionId: () => "s" } };
      await handlers.get("rewind")!("", ctx);
      assert.match(notifies.at(-1)!, /plan mode/);
    } finally { setPlanActive(false); restore(); }
  });

  it("an empty journal explains the memory-only ceiling instead of guessing", async () => {
    const cwd = makeRepo();
    const { handlers, notifies, restore } = await loadRepair({ rewind: true });
    try {
      const ctx: any = { cwd, isIdle: () => true, ui: { notify(m: string) { notifies.push(m); }, custom: async () => { throw new Error("must not open"); } }, sessionManager: { getSessionId: () => "s" } };
      await handlers.get("rewind")!("", ctx);
      assert.match(notifies.at(-1)!, /No eligible edits/);
      assert.match(notifies.at(-1)!, /Git's job/);
    } finally { restore(); }
  });
});
});
