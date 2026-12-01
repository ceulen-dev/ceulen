// host-output — the non-TUI text channel.
//
// The regression this pins: pi calls takeOverStdout() for EVERY non-interactive
// mode and its replacement forwards process.stdout.write to STDERR, so any
// feature that printed via process.stdout.write produced NOTHING on stdout in
// print mode. The contract is per mode (fd 1 for print, ui.notify for rpc,
// nothing for json where the persisted entry already ships).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emitToHost, reportToHost } from "../host-output.js";

function host(mode: string) {
  const notifies: string[] = [];
  return {
    notifies,
    ctx: {
      mode,
      ui: { notify(message: string) { notifies.push(message); } },
    },
  };
}

describe("emitToHost", () => {
  it("print mode writes the file descriptor, not process.stdout", () => {
    const h = host("print");
    const writes: string[] = [];
    const handled = emitToHost(h.ctx, "diff text", (text: string) => { writes.push(text); });
    assert.equal(handled, true);
    assert.deepEqual(writes, ["diff text\n"]);
    assert.deepEqual(h.notifies, [], "print mode bypasses the notify channel");
  });

  it("rpc mode goes through ctx.ui.notify (an extension_ui_request)", () => {
    const h = host("rpc");
    const writes: string[] = [];
    assert.equal(emitToHost(h.ctx, "review text", (t: string) => { writes.push(t); }), true);
    assert.deepEqual(writes, [], "no raw fd write in rpc mode");
    assert.deepEqual(h.notifies, ["review text"]);
  });

  it("json mode emits nothing — the persisted entry is already the event", () => {
    const h = host("json");
    const writes: string[] = [];
    assert.equal(emitToHost(h.ctx, "x", (t: string) => { writes.push(t); }), false);
    assert.deepEqual(writes, []);
    assert.deepEqual(h.notifies, []);
  });

  it("a failing fd write falls back to the notify channel", () => {
    const h = host("print");
    const handled = emitToHost(h.ctx, "text", () => { throw new Error("EPIPE"); });
    assert.equal(handled, true);
    assert.deepEqual(h.notifies, ["text"]);
  });

  it("a throwing notify reports failure instead of escaping", () => {
    const ctx = { mode: "rpc", ui: { notify() { throw new Error("no ui"); } } };
    assert.equal(emitToHost(ctx, "text"), false);
  });

describe("emitToHost — child-session guard", () => {
  it("never writes fd 1 from an in-process child session", async () => {
    // An a2a/subagent child shares this process at mode "print" and pi expands
    // extension commands from prompt text — an unguarded fd-1 write would dump
    // the HOST repo's diff into the host's stdout (corrupting an RPC/json
    // stream, or painting the TUI).
    const { markChildSession } = await import("../child-session.js");
    const manager: any = { getSessionId: () => "child" };
    markChildSession(manager);
    const writes: string[] = [];
    const notifies: string[] = [];
    const ctx = { mode: "print", sessionManager: manager, ui: { notify(m: string) { notifies.push(m); } } };
    assert.equal(emitToHost(ctx, "secret diff", (t: string) => { writes.push(t); }), false);
    assert.deepEqual(writes, [], "no fd write from a child");
    assert.deepEqual(notifies, [], "and no notify either");
  });

  it("a host session still writes normally", () => {
    const writes: string[] = [];
    const ctx = { mode: "print", sessionManager: { getSessionId: () => "host" }, ui: { notify() {} } };
    assert.equal(emitToHost(ctx, "ok", (t: string) => { writes.push(t); }), true);
    assert.deepEqual(writes, ["ok\n"]);
  });
});

describe("reportToHost — status and error lines", () => {
  it("print mode writes the message to fd 1 with a severity prefix", () => {
    // Found LIVE: ctx.ui.notify is a no-op in print mode, so `pi -p '/diff
    // --bogus'` produced an EMPTY file and exit 0 with no hint of the error.
    const writes: string[] = [];
    const ctx = { mode: "print", ui: { notify() {} } };
    assert.equal(reportToHost(ctx, "Unknown ref: nope", "error", (t: string) => { writes.push(t); }), true);
    assert.deepEqual(writes, ["Error: Unknown ref: nope\n"]);
    assert.equal(reportToHost(ctx, "Rewind is off.", "warning", (t: string) => { writes.push(t); }), true);
    assert.equal(reportToHost(ctx, "No side answer yet.", "info", (t: string) => { writes.push(t); }), true);
    assert.deepEqual(writes.slice(1), ["Warning: Rewind is off.\n", "No side answer yet.\n"]);
  });

  it("tui/rpc keep the severity for the toast", () => {
    const notifies: Array<[string, string | undefined]> = [];
    const ctx = { mode: "rpc", ui: { notify(m: string, t?: string) { notifies.push([m, t]); } } };
    assert.equal(reportToHost(ctx, "boom", "error"), true);
    assert.deepEqual(notifies, [["boom", "error"]]);
  });

  it("json mode stays silent", () => {
    const writes: string[] = [];
    const ctx = { mode: "json", ui: { notify() {} } };
    assert.equal(reportToHost(ctx, "x", "error", (t: string) => { writes.push(t); }), false);
    assert.deepEqual(writes, []);
  });

  it("child sessions stay silent", async () => {
    const { markChildSession } = await import("../child-session.js");
    const manager: any = { getSessionId: () => "child" };
    markChildSession(manager);
    const writes: string[] = [];
    const ctx = { mode: "print", sessionManager: manager, ui: { notify() {} } };
    assert.equal(reportToHost(ctx, "secret", "error", (t: string) => { writes.push(t); }), false);
    assert.deepEqual(writes, []);
  });
});

describe("print-mode epilogue contract (pi core, documented not fixed)", () => {
  // LIVE FINDING (advisor-flagged): `pi -p '/btw cancel'` prints our notice AND
  // the PREVIOUS turn's assistant answer. That second line is pi's print-mode
  // epilogue (dist/modes/print-mode.js reprints the last assistant message
  // after every prompt), NOT a duplicate emit from these helpers. Verified
  // against the pre-existing /repair command, which behaves identically.
  //
  // Consequence for callers: an extension must emit its payload EXACTLY ONCE
  // per invocation — any extra write would compound with the epilogue and look
  // like a double answer. These tests pin "once".
  it("emitToHost writes exactly one chunk per call (never a duplicate)", () => {
    const writes: string[] = [];
    const ctx = { mode: "print", ui: { notify() {} } };
    emitToHost(ctx, "single payload", (t: string) => { writes.push(t); });
    assert.equal(writes.length, 1);
    assert.equal(writes[0], "single payload\n");
  });

  it("reportToHost writes exactly one chunk per call", () => {
    const writes: string[] = [];
    const ctx = { mode: "print", ui: { notify() {} } };
    reportToHost(ctx, "notice", "warning", (t: string) => { writes.push(t); });
    assert.equal(writes.length, 1);
  });

  it("does not fall back to the notify channel after a successful fd write", () => {
    // A fallback emit would be the ONE way this module could produce a second
    // line — assert it never happens on the success path.
    const writes: string[] = [];
    const notifies: string[] = [];
    const ctx = { mode: "print", ui: { notify(m: string) { notifies.push(m); } } };
    emitToHost(ctx, "payload", (t: string) => { writes.push(t); });
    assert.equal(writes.length, 1);
    assert.deepEqual(notifies, [], "no notify after a successful fd write");
  });
});
});
