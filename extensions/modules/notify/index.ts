// notify module — one `notify` tool (manual desktop ping) plus opt-in
// lifecycle notifications (`notify.onQuestion` / `notify.onComplete`).
//
// Both halves share the same backend (lib/notify.ts: osascript / notify-send /
// terminal bell) and are harmless by construction: no fs writes, no network,
// and every failure falls back to the bell, so a notification can never break
// a turn or lose work.
//
// The automatic half is gated on: an interactive host TUI, a non-child
// session, and the per-kind toggle — see lib/auto.ts for the timing rules.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { notify } from "./lib/notify.js";
import { AutoNotifier } from "./lib/auto.js";
import { readNotifySettings } from "./lib/settings.js";
import { isChildSession } from "../../lib/child-session.js";


export default function notifyModule(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "notify",
    label: "Notify",
    description:
      "Send a desktop notification — for long-running work (announce completion) or when you need user input while the user is away. macOS uses osascript, Linux notify-send, else the terminal bell. Harmless: no fs/network access, and delivery failures fall back to a bell.",
    promptSnippet: "Send a desktop notification",
    parameters: Type.Object({
      message: Type.String({ description: "Notification body." }),
      title: Type.Optional(Type.String({ description: 'Notification title (default "pi").' })),
      sound: Type.Optional(Type.Boolean({ description: "Play a sound with the notification (macOS only, default false)." })),
    }),
    async execute(_toolCallId, params) {
      const p = params as { message: string; title?: string; sound?: boolean };
      const r = await notify(p);
      let text = `notified (via ${r.via}): ${p.title ?? "pi"} — ${p.message}`;
      if (r.note) text += `\n${r.note}`;
      return { content: [{ type: "text", text }], details: { via: r.via } };
    },
  });

  // ── Automatic notifications ──
  // One instance per module load (per session in practice); state is the
  // session's, so a child session's events are dropped before they reach it.
  const auto = new AutoNotifier({
    hooks: {
      // Fire-and-forget: a banner must never sit on the lifecycle barrier.
      send(message) {
        void notify({ title: "pi", message }).catch(() => { /* notify() never rejects; belt and braces */ });
      },
      now: () => Date.now(),
      setTimeout: (fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      },
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    enabled: (kind) => {
      const settings = readNotifySettings();
      return kind === "question" ? settings.onQuestion : settings.onComplete;
    },
  });

  // Host-owned bookkeeping: a child session (a2a dispatch / subagent child)
  // shares this module scope and must not ring the host user's desktop.
  const hostOwned = (ctx: { sessionManager?: unknown } | undefined): boolean =>
    !ctx?.sessionManager || !isChildSession(ctx.sessionManager as never);

  // pi's AgentSettledEvent carries only `aborted` — an ERROR run settles with
  // aborted:false. Without tracking the last assistant stopReason, a provider
  // failure would ping "Pi finished", which is a lie. Per-session state, reset
  // on each run start.
  let lastStopReason: string | undefined;

  pi.on("agent_start", (_event, ctx) => {
    if (!hostOwned(ctx)) return;
    lastStopReason = undefined;
    auto.onRunStart();
  });

  pi.on("message_end", (event, ctx) => {
    if (!hostOwned(ctx)) return;
    const message = (event as { message?: { role?: string; stopReason?: string } }).message;
    if (message?.role === "assistant" && typeof message.stopReason === "string") {
      lastStopReason = message.stopReason;
    }
  });

  pi.on("agent_settled", (event, ctx) => {
    if (!hostOwned(ctx)) return;
    auto.onRunSettled({ aborted: event.aborted, failed: lastStopReason === "error" });
  });

  // A command dialog the USER opened (config panel, diff/rewind viewers,
  // agent picker) is `kind: "custom"` — `AutoNotifier` already ignores that
  // kind, so no title list is needed and none is kept: a title is CALLER TEXT
  // (plan mode's ask_user_question uses the raw question), and a substring
  // match would silently suppress real pings ("Should I commit the diff?").
  // PI_NOTIFY_IDLE_DIALOGS (comma-separated substrings) is the escape hatch
  // for a host that surfaces its own dialogs as select/confirm/input.
  const idleDialogTitles = (): string[] => {
    const override = process.env.PI_NOTIFY_IDLE_DIALOGS;
    if (!override) return [];
    return override.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  };

  pi.on("ui_prompt_start", (event, ctx) => {
    if (!hostOwned(ctx)) return;
    const interactive = ctx.mode === "tui" && ctx.hasUI === true;
    const kind = event.kind as string;
    const title = (event.title ?? "").toLowerCase();
    const idleDialog = idleDialogTitles().some((t) => title.includes(t));
    auto.onPromptStart({
      activeRun: !ctx.isIdle(),
      interactive,
      idleDialog,
      kind,
    });
  });

  pi.on("ui_prompt_end", (_event, ctx) => {
    if (!hostOwned(ctx)) return;
    auto.onPromptEnd();
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (!hostOwned(ctx)) return;
    auto.reset();
  });
}
