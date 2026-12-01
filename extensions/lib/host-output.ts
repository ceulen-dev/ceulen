// Host-visible text for non-TUI clients.
//
// WHY NOT process.stdout.write: pi calls takeOverStdout() for EVERY
// non-interactive mode (main.js: shouldTakeOverStdout = appMode !==
// "interactive") and the takeover REPLACES process.stdout.write with a
// function that forwards to STDERR (core/output-guard.js). A command that
// writes its output through process.stdout.write therefore prints nothing on
// stdout in print mode — `pi -p '/diff' > out.txt` yields an empty file.
//
// So the contract is per mode:
//   tui   — the caller renders a component (this helper is not used)
//   rpc   — ctx.ui.notify emits an extension_ui_request to the RPC client
//   print — write to file descriptor 1 directly (fs.writeSync bypasses the
//           swapped write; the fd is untouched by the guard)
//   json  — emit nothing: the persisted custom entry already ships as an
//           `entry_appended` event, so a raw write would duplicate it
//
// KNOWN pi EPILOGUE (not fixable here): after EVERY prompt, print mode's text
// output reprints the LAST ASSISTANT MESSAGE in session state — even when this
// prompt produced none (dist/modes/print-mode.js: "const lastMessage =
// state.messages[...]; if (lastMessage?.role === 'assistant') writeRawStdout").
// So `pi -p '/btw cancel'` prints our notice AND the previous turn's answer, and
// a bare `pi -p '/diff'` in a continued session prints the diff AND the old
// answer. It affects every extension command that persists no assistant
// message (/repair, /diff, /review, /rewind, /btw alike) — verified against
// /repair, which predates this module. `--mode json` is unaffected, and
// `--mode json` / `--mode rpc` are the clean machine channels.

import { writeSync } from "node:fs";
import { isChildSession } from "./child-session.js";

export interface HostOutputCtx {
  mode: string;
  ui: { notify(message: string, type?: "info" | "warning" | "error"): void };
  sessionManager?: unknown;
}

/** Injectable fd writer (test seam: fs.writeSync cannot be faked in-process). */
export type FdWriter = (text: string) => void;

const writeFd1: FdWriter = (text) => writeSync(1, text);

/** Returns true when the text was handed to a visible channel. */
export function emitToHost(ctx: HostOutputCtx, text: string, writeFd: FdWriter = writeFd1): boolean {
  // CHILD SESSIONS MUST NEVER REACH fd 1. In-process children (a2a inbound
  // dispatch, subagent SDK children with extensions) share THIS process and
  // run at mode "print"; their prompts can expand a `/diff`-style extension
  // command (pi's prompt() does that by default), so an unguarded fd-1 write
  // would dump the HOST repository's diff into the host's stdout — corrupting
  // an RPC/json stream or painting a TUI. Children get nothing (the same shape
  // as the json branch): their answer travels through their own result channel.
  if (ctx.sessionManager && isChildSession(ctx.sessionManager)) return false;
  if (ctx.mode === "print") {
    try {
      writeFd(`${text}\n`);
      return true;
    } catch {
      // Closed/redirected fd — fall through to the notify channel.
    }
  }
  if (ctx.mode === "json") return false;
  try {
    ctx.ui.notify(text, "info");
    return true;
  } catch {
    return false;
  }
}
/**
 * A user-facing STATUS or ERROR line (usage error, refusal, empty result).
 *
 * Same routing as emitToHost, but keeps the severity for the TUI toast — and
 * crucially reaches print mode's fd 1. `ctx.ui.notify` alone is a NO-OP in
 * print mode (pi binds no UI context there), so a piped `pi -p '/diff --bogus'`
 * used to produce an empty file and exit 0 with no indication that anything
 * went wrong. Found live, not by a test.
 */
export function reportToHost(
  ctx: HostOutputCtx,
  message: string,
  type: "info" | "warning" | "error" = "info",
  writeFd: FdWriter = writeFd1,
): boolean {
  // Children stay silent here too (see emitToHost).
  if (ctx.sessionManager && isChildSession(ctx.sessionManager)) return false;
  if (ctx.mode === "print") {
    try {
      const prefix = type === "error" ? "Error: " : type === "warning" ? "Warning: " : "";
      writeFd(`${prefix}${message}\n`);
      return true;
    } catch {
      // Fall through to the notify channel.
    }
  }
  if (ctx.mode === "json") return false;
  try {
    ctx.ui.notify(message, type);
    return true;
  } catch {
    return false;
  }
}
