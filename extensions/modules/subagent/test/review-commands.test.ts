// /diff + /review command handlers — wiring-level, through a fake pi/ctx.
//
// These pin the behaviours pure-function tests cannot reach: the host-only
// child gate, the json-mode entry (both commands persist nothing in the TUI),
// the TUI/off-TUI output split for /review, and that BOTH entry types have a
// registered renderer (an entry with no renderer is silently invisible on a
// later TUI resume).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { markChildSession } from "../../../lib/child-session.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

/** Repo with one unstaged change. */
function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "cmd-harness-"));
  dirs.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "one\n");
  git(root, "add", "a.txt");
  git(root, "commit", "-q", "-m", "base");
  writeFileSync(join(root, "a.txt"), "one\ntwo\n");
  return root;
}

interface Harness {
  handlers: Map<string, (args: string, ctx: any) => Promise<void>>;
  renderers: Map<string, (entry: any, opts: any, theme: any) => unknown>;
  entries: Array<{ type: string; data: unknown }>;
  notifies: string[];
  ctx: any;
}

async function loadSubagent(opts: { cwd: string; mode: string; hasUI?: boolean; child?: boolean }): Promise<Harness> {
  // __dirname is only defined inside pi's loader; the factory reads it.
  (globalThis as any).__dirname = join(process.cwd(), "extensions", "modules", "subagent");
  const mod = await import("../index.js?harness=" + Math.random());
  const handlers = new Map<string, (args: string, ctx: any) => Promise<void>>();
  const renderers = new Map<string, (entry: any, opts: any, theme: any) => unknown>();
  const entries: Array<{ type: string; data: unknown }> = [];
  const notifies: string[] = [];
  const tools: string[] = [];
  const pi: any = {
    registerTool(def: any) {
      tools.push(def.name);
    },
    registerCommand(name: string, def: any) {
      handlers.set(name, def.handler);
    },
    registerMessageRenderer() {},
    registerEntryRenderer(type: string, fn: any) {
      renderers.set(type, fn);
    },
    appendEntry(type: string, data: unknown) {
      entries.push({ type, data });
    },
    sendMessage() {},
    sendUserMessage() {},
    on() {},
    getAllTools: () => [],
    getActiveTools: () => [],
    setActiveTools() {},
  };
  (mod.default as (p: any) => void)(pi);
  const sessionManager: any = { getSessionId: () => "s1", getBranch: () => [], getEntries: () => [], getLeafId: () => null };
  if (opts.child) markChildSession(sessionManager);
  const ctx: any = {
    mode: opts.mode,
    hasUI: opts.hasUI ?? opts.mode === "tui",
    cwd: opts.cwd,
    model: { provider: "test", id: "m" },
    modelRegistry: { find: () => undefined, getAvailable: () => [], refresh: async () => {} },
    sessionManager,
    ui: {
      notify(message: string) { notifies.push(message); },
      custom: async () => { throw new Error("overlay must not open in these tests"); },
      setStatus() {},
    },
    isIdle: () => true,
    isProjectTrusted: () => true,
    signal: undefined,
  };
  return { handlers, renderers, entries, notifies, ctx };
}

const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t, strikethrough: (t: string) => t };

describe("/diff handler", () => {
  it("json mode persists a ceulen-diff entry (the command has no TUI entry of its own)", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "json", hasUI: false });
    await h.handlers.get("diff")!("", h.ctx);
    assert.equal(h.entries.length, 1);
    assert.equal(h.entries[0]!.type, "ceulen-diff");
    assert.match(String((h.entries[0]!.data as { text: string }).text), /a\.txt/);
  });

  it("print mode does not append an entry (text goes to the fd channel)", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "print", hasUI: false });
    await h.handlers.get("diff")!("", h.ctx);
    assert.deepEqual(h.entries, []);
  });

  it("TUI mode opens the overlay and appends nothing", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "tui" });
    let overlays = 0;
    h.ctx.ui.custom = async (_f: any) => { overlays++; return undefined; };
    await h.handlers.get("diff")!("", h.ctx);
    assert.equal(overlays, 1);
    assert.deepEqual(h.entries, []);
  });

  it("a bad argument is a notify, not a crash", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "tui" });
    await h.handlers.get("diff")!("--staged", h.ctx);
    assert.match(h.notifies.at(-1)!, /Unrecognized argument/);
  });

  it("refuses to run in a child session", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "print", hasUI: false, child: true });
    await h.handlers.get("diff")!("", h.ctx);
    assert.deepEqual(h.entries, [], "no entry from a child");
    assert.deepEqual(h.notifies, [], "no notify from a child");
  });
});

describe("/review handler", () => {
  it("refuses to run in a child session (never spends the host's reviewer model)", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "print", hasUI: false, child: true });
    await h.handlers.get("review")!("", h.ctx);
    assert.deepEqual(h.entries, []);
  });

  it("empty scope appends a visible entry (not silence) in the TUI", async () => {
    const root = mkdtempSync(join(tmpdir(), "cmd-clean-"));
    dirs.push(root);
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "T");
    writeFileSync(join(root, "a.txt"), "clean\n");
    git(root, "add", "a.txt");
    git(root, "commit", "-q", "-m", "base");
    const h = await loadSubagent({ cwd: root, mode: "tui" });
    await h.handlers.get("review")!("", h.ctx);
    assert.equal(h.entries.length, 1, "the empty result is persisted so the TUI shows it");
    const data = h.entries[0]!.data as { report: { summary: string; findings: unknown[] } };
    assert.match(data.report.summary, /Nothing to review/);
    assert.deepEqual(data.report.findings, []);
  });

  it("a scope with no reviewer model reports the setup failure as an entry", async () => {
    const cwd = makeRepo();
    const h = await loadSubagent({ cwd, mode: "tui" });
    // The fake registry resolves nothing, so the model-resolution failure path
    // runs before any child dispatch.
    await h.handlers.get("review")!("", h.ctx);
    assert.equal(h.entries.length, 1);
    const data = h.entries[0]!.data as { failure?: string };
    assert.ok(data.failure, "a setup failure is disclosed, never a silent clean");
    assert.match(data.failure!, /reviewer model|Configure/);
  });
});

describe("entry renderers", () => {
  it("has a renderer for every entry the commands persist", async () => {
    const h = await loadSubagent({ cwd: makeRepo(), mode: "tui" });
    for (const type of ["ceulen-review", "ceulen-diff"]) {
      assert.ok(h.renderers.has(type), `missing renderer for ${type}`);
    }
  });

  it("the ceulen-diff renderer draws the stored text without throwing", async () => {
    const h = await loadSubagent({ cwd: makeRepo(), mode: "tui" });
    const render = h.renderers.get("ceulen-diff")!;
    const component = render({ data: { text: "Scope: x\n+added" } }, {}, theme) as any;
    assert.ok(component);
    const lines = component.render(80) as string[];
    assert.ok(lines.some((l: string) => l.includes("Diff")));
    assert.ok(lines.some((l: string) => l.includes("+added")));
  });

  it("the ceulen-review renderer handles a report-less failure view", async () => {
    const h = await loadSubagent({ cwd: makeRepo(), mode: "tui" });
    const render = h.renderers.get("ceulen-review")!;
    const component = render({ data: { scopeLabel: "s", failure: "boom" } }, {}, theme) as any;
    const lines = (component.render(80) as string[]).join("\n");
    assert.match(lines, /Review failed: boom/);
  });
});
