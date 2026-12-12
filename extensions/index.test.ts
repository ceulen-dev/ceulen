import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import ceulen, { guarded, withDeferred } from "./index.js";
import { markChildSession } from "./lib/child-session.js";
import { MODULES } from "./lib/registry.js";

describe("withDeferred & guarded wrappers", () => {
  it("withDeferred injects exposure: 'deferred' only onto listed tools", () => {
    const registered: Array<{ name: string; exposure?: string }> = [];
    const pi = {
      registerTool(tool: { name: string; exposure?: string }) {
        registered.push(tool);
      },
    } as never;
    const wrapped = withDeferred(pi, ["cold_tool"]);
    wrapped.registerTool({ name: "hot_tool" } as never);
    wrapped.registerTool({ name: "cold_tool" } as never);
    assert.deepEqual(registered, [
      { name: "hot_tool" },
      { name: "cold_tool", exposure: "deferred" },
    ]);
  });

  it("guarded preserves prototype methods on class-based ExtensionAPI", () => {
    class FakePi {
      #tag = "ok";
      calls: string[] = [];
      registerCommand(name: string) {
        this.calls.push(`${this.#tag}:${name}`);
      }
      registerTool() {}
      registerFlag() {}
      registerShortcut() {}
      registerMessageRenderer() {}
      registerEntryRenderer() {}
      registerProvider() {}
      ping() {
        return this.#tag;
      }
    }
    const inst = new FakePi();
    const g = guarded(inst as never, "modA", new Map()) as unknown as FakePi;
    g.registerCommand("hello");
    assert.deepEqual(inst.calls, ["ok:hello"]);
    assert.equal(g.ping(), "ok");
  });
});

describe("ceulen bundle entry", () => {
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "ceulen-entry-test-"));
    process.env.PI_CODING_AGENT_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("/ceulen counts only real active modules even when ceulen.disabled contains unknown names", async () => {
    writeFileSync(
      join(tmpDir, "settings.json"),
      JSON.stringify({ ceulen: { disabled: ["ponytail", "nonexistent_ghost_module", "another_ghost"] } }),
    );
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
    const events = new Map<string, Array<(...args: any[]) => unknown>>();
    let activeTools = ["read", "edit"];
    const pi = new Proxy(
      {
        registerCommand: (name: string, opts: any) => { commands.set(name, opts); },
        on: (ev: string, fn: any) => {
          const list = events.get(ev) ?? [];
          list.push(fn);
          events.set(ev, list);
        },
        getAllTools: () => [{ name: "read" }, { name: "tool_search" }],
        getActiveTools: () => activeTools,
        setActiveTools: (next: string[]) => { activeTools = next; },
      } as Record<string, unknown>,
      {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          return () => undefined;
        },
      },
    );

    ceulen(pi as never);

    const notes: string[] = [];
    const handler = commands.get("ceulen")?.handler;
    assert.ok(handler, "/ceulen command registered");
    await handler("", { ui: { notify: (m: string) => notes.push(m) } });
    const expectedActive = MODULES.length - 1; // only "ponytail" is a real disabled module
    assert.match(notes[0] ?? "", new RegExp(`Ceulen ${expectedActive} module\\(s\\) active:`));

    // session_start activates tool_search for host sessions, skips child sessions.
    const bundleStart = events.get("session_start")?.[0];
    assert.ok(bundleStart);
    const childSm = {};
    markChildSession(childSm);
    await bundleStart({}, { cwd: tmpDir, sessionManager: childSm, isProjectTrusted: () => false });
    assert.equal(activeTools.includes("tool_search"), false, "child session skips bundle session_start");

    await bundleStart({}, { cwd: tmpDir, sessionManager: {}, isProjectTrusted: () => false });
    assert.equal(activeTools.includes("tool_search"), true, "host session activates tool_search");
  });
});
