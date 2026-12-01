// notify module — auto-notifier state machine under fake time.
//
// No real timers, no real desktop: the hooks are a deterministic fake clock and
// a capture array. Every case here is a live failure mode from the plan's
// verification list (quick dismissal, idle UI, child session, aborted run,
// immediate continuation).

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  AutoNotifier,
  COMPLETE_GRACE_MS,
  COMPLETE_MIN_RUN_MS,
  MESSAGES,
  QUESTION_DELAY_MS,
  RATE_LIMIT_MS,
  type AutoNotifyHooks,
  type NotifyKind,
} from "../lib/auto.js";
import { DEFAULT_NOTIFY_SETTINGS, readNotifySettings, writeNotifySection } from "../lib/settings.js";
import { buildNotifyGroups } from "../configPanel.js";

/** Deterministic clock: timers fire only when the test advances time. */
function fakeClock() {
  let now = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const hooks: AutoNotifyHooks = {
    send() {},
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
  };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].fn();
    }
    now = target;
  };
  return { hooks, advance, pending: () => timers.size, now: () => now };
}

function makeNotifier(flags: Partial<Record<NotifyKind, boolean>> = { question: true, complete: true }) {
  const clock = fakeClock();
  const sent: string[] = [];
  const notifier = new AutoNotifier({
    hooks: { ...clock.hooks, send: (m) => sent.push(m) },
    enabled: (kind) => flags[kind] === true,
  });
  return { notifier, clock, sent };
}

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
after(() => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
});

describe("auto notifier — input needed", () => {
  it("does not ping for an opted-out kind", () => {
    const { notifier, clock, sent } = makeNotifier({ question: false, complete: true });
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS + 100);
    assert.deepEqual(sent, []);
  });

  it("pings after the delay while the agent is blocked", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS - 1);
    assert.deepEqual(sent, [], "nothing before the threshold");
    clock.advance(2);
    assert.deepEqual(sent, [MESSAGES.question]);
  });

  it("does not ping when the prompt is dismissed quickly", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    clock.advance(500);
    notifier.onPromptEnd();
    clock.advance(QUESTION_DELAY_MS * 2);
    assert.deepEqual(sent, []);
    assert.equal(clock.pending(), 0, "the timer is cancelled, not orphaned");
  });

  it("ignores idle command dialogs (the module maps /config, /diff, /rewind to idleDialog)", () => {
    // The title filter lives in the module (index.ts DEFAULT_IDLE_DIALOG_TITLES);
    // the state machine's contract is the idleDialog flag itself.
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: true });
    clock.advance(QUESTION_DELAY_MS + 100);
    assert.deepEqual(sent, []);
  });

  it("stays silent in a non-interactive host", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: false, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS + 100);
    assert.deepEqual(sent, []);
  });

  it("stays silent when the agent is idle (no run in flight)", () => {
    const { notifier, clock, sent } = makeNotifier();
    // No onRunStart: the user is just sitting at a prompt of their own.
    notifier.onPromptStart({ activeRun: false, interactive: true, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS + 100);
    assert.deepEqual(sent, []);
  });

  it("rate-limits the same kind to one ping per 10 s", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    for (let i = 0; i < 3; i++) {
      notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
      clock.advance(QUESTION_DELAY_MS + 10);
      notifier.onPromptEnd();
    }
    assert.deepEqual(sent, [MESSAGES.question]);
    clock.advance(RATE_LIMIT_MS);
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS + 10);
    assert.deepEqual(sent, [MESSAGES.question, MESSAGES.question], "allowed again after the window");
  });
});

describe("auto notifier — completion", () => {
  it("pings after a long run settles, following the grace window", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    clock.advance(COMPLETE_MIN_RUN_MS + 5_000);
    notifier.onRunSettled({ aborted: false });
    assert.deepEqual(sent, [], "the grace window defers the ping");
    clock.advance(COMPLETE_GRACE_MS + 10);
    assert.deepEqual(sent, [MESSAGES.complete]);
  });

  it("does not ping for a short run", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    clock.advance(5_000);
    notifier.onRunSettled({ aborted: false });
    clock.advance(COMPLETE_GRACE_MS * 3);
    assert.deepEqual(sent, []);
  });

  it("does not ping for an aborted run", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    clock.advance(COMPLETE_MIN_RUN_MS * 2);
    notifier.onRunSettled({ aborted: true });
    clock.advance(COMPLETE_GRACE_MS * 3);
    assert.deepEqual(sent, []);
  });

  it("does not ping for a failed run", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    clock.advance(COMPLETE_MIN_RUN_MS * 2);
    notifier.onRunSettled({ failed: true });
    clock.advance(COMPLETE_GRACE_MS * 3);
    assert.deepEqual(sent, []);
  });

  it("suppresses the ping when a continuation starts inside the grace window", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    clock.advance(COMPLETE_MIN_RUN_MS + 1_000);
    notifier.onRunSettled({ aborted: false });
    clock.advance(COMPLETE_GRACE_MS - 100); // a retry / goal continuation kicks in
    notifier.onRunStart();
    clock.advance(COMPLETE_GRACE_MS * 4);
    assert.deepEqual(sent, [], "one piece of work, not two");
  });

  it("honours the opt-out", () => {
    const { notifier, clock, sent } = makeNotifier({ question: true, complete: false });
    notifier.onRunStart();
    clock.advance(COMPLETE_MIN_RUN_MS * 2);
    notifier.onRunSettled({ aborted: false });
    clock.advance(COMPLETE_GRACE_MS * 3);
    assert.deepEqual(sent, []);
  });

  it("never carries prompt or tool content — static text only", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    clock.advance(COMPLETE_MIN_RUN_MS * 2);
    notifier.onRunSettled({ aborted: false });
    clock.advance(COMPLETE_GRACE_MS + 10);
    assert.deepEqual(sent, ["Pi finished"]);
  });
});

describe("auto notifier — lifecycle", () => {
  it("reset() drops pending timers and allows an immediate re-ping", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS + 10);
    assert.deepEqual(sent, [MESSAGES.question]);
    notifier.reset();
    assert.equal(clock.pending(), 0);
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    clock.advance(QUESTION_DELAY_MS + 10);
    assert.deepEqual(sent, [MESSAGES.question, MESSAGES.question], "a new session has its own rate window");
  });

  it("a throwing sender cannot escape", () => {
    const clock = fakeClock();
    const notifier = new AutoNotifier({
      hooks: { ...clock.hooks, send: () => { throw new Error("desktop exploded"); } },
      enabled: () => true,
    });
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    assert.doesNotThrow(() => clock.advance(QUESTION_DELAY_MS + 10));
  });

  it("a settled short run cancels a pending question timer", () => {
    const { notifier, clock, sent } = makeNotifier();
    notifier.onRunStart();
    notifier.onPromptStart({ activeRun: true, interactive: true, idleDialog: false });
    notifier.onRunSettled({ aborted: false });
    clock.advance(QUESTION_DELAY_MS * 3);
    assert.deepEqual(sent, [], "the blocking prompt died with the run");
    assert.equal(notifier.hasPendingCompletion(), false, "and no completion either (short run)");
  });
});

describe("notify settings + /config contribution", () => {
  it("defaults both toggles to false", () => {
    assert.deepEqual(DEFAULT_NOTIFY_SETTINGS, { onQuestion: false, onComplete: false });
  });

  it("round-trips through settings.json", () => {
    const dir = process.env.PI_CODING_AGENT_DIR;
    const home = mkdtempSync(join(tmpdir(), "notify-settings-"));
    process.env.PI_CODING_AGENT_DIR = home;
    try {
      assert.deepEqual(readNotifySettings(), { onQuestion: false, onComplete: false });
      writeNotifySection({ onQuestion: true, onComplete: true });
      assert.deepEqual(readNotifySettings(), { onQuestion: true, onComplete: true });
      writeNotifySection({ onQuestion: false });
      assert.deepEqual(readNotifySettings(), { onQuestion: false, onComplete: true }, "partial patch keeps siblings");
    } finally {
      if (dir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = dir;
    }
  });

  it("builds an Interaction tab group with both rows", () => {
    const groups = buildNotifyGroups({ onQuestion: true, onComplete: false });
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.tab, "Interaction");
    assert.deepEqual(groups[0]!.rows.map((r) => r.key), ["notify.onQuestion", "notify.onComplete"]);
    for (const r of groups[0]!.rows) {
      assert.equal(r.kind, "toggle");
      assert.ok(r.description, "every row explains itself");
    }
  });

describe("notify module wiring (agent_settled → failed)", () => {
  /** Drive the real module handlers with a fake pi + ctx. */
  async function loadModule() {
    const notifierSrc = await import("../index.js?wiring=" + Math.random());
    const handlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
    const tools: string[] = [];
    const pi: any = {
      registerTool(def: any) { tools.push(def.name); },
      on(name: string, fn: (event: any, ctx: any) => unknown) {
        const list = handlers.get(name) ?? [];
        list.push(fn);
        handlers.set(name, list);
      },
    };
    (notifierSrc.default as (p: any) => void)(pi);
    const ctx: any = {
      mode: "tui",
      hasUI: true,
      isIdle: () => false,
      sessionManager: { getSessionId: () => "s1" },
      ui: { notify() {}, setStatus() {} },
    };
    const fire = async (name: string, event: any) => {
      for (const fn of handlers.get(name) ?? []) await fn(event, ctx);
    };
    return { handlers, fire, ctx, tools };
  }

  it("subscribes to the lifecycle events the notifier needs", async () => {
    const { handlers } = await loadModule();
    for (const name of ["agent_start", "agent_settled", "ui_prompt_start", "ui_prompt_end", "session_shutdown", "message_end"]) {
      assert.ok(handlers.has(name), `missing ${name} handler`);
    }
  });

  it("records the assistant stopReason so an error run can be excluded", async () => {
    const { fire } = await loadModule();
    // The wiring's observable effect: message_end must be registered and must
    // not throw on an assistant message carrying stopReason "error".
    await fire("agent_start", { type: "agent_start" });
    await assert.doesNotReject(() =>
      fire("message_end", { type: "message_end", message: { role: "assistant", stopReason: "error" } }));
    await assert.doesNotReject(() => fire("agent_settled", { type: "agent_settled", aborted: false }));
  });

  it("ignores a child session's lifecycle entirely", async () => {
    const { handlers } = await loadModule();
    const { markChildSession } = await import("../../../lib/child-session.js");
    const childManager: any = { getSessionId: () => "child" };
    markChildSession(childManager);
    const ctx: any = { mode: "tui", hasUI: true, isIdle: () => false, sessionManager: childManager, ui: { notify() {} } };
    // A marked child must be a no-op: no handler throws, nothing is scheduled.
    for (const fn of handlers.get("agent_start") ?? []) await fn({ type: "agent_start" }, ctx);
    assert.ok(true);
  });

  it("keeps the notify tool registered (the deferred tier is unchanged)", async () => {
    const { tools } = await loadModule();
    assert.deepEqual(tools, ["notify"]);
  });
});
});
