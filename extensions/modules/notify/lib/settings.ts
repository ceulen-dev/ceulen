// notify settings — the `notify` section of the agent-dir settings.json.
//
// Two opt-in toggles, both default false:
//   notify.onQuestion — ping when Pi has been waiting on a blocking prompt for
//                      longer than QUESTION_DELAY_MS during agent work
//   notify.onComplete — ping when a long run finishes (≥ COMPLETE_MIN_RUN_MS
//                      of work) and nothing else is queued behind it
//
// GLOBAL-only on purpose: a repository must never be able to make a checkout
// ring the user's desktop. Values are read PER EVENT, so a /config save applies
// without /reload (repair/subagent precedent).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface NotifySettings {
  onQuestion: boolean;
  onComplete: boolean;
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  onQuestion: false,
  onComplete: false,
};

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

export function settingsPath(): string {
  return path.join(agentDir(), "settings.json");
}

export function readNotifySettings(): NotifySettings {
  const out: NotifySettings = { ...DEFAULT_NOTIFY_SETTINGS };
  const file = settingsPath();
  if (!existsSync(file)) return out;
  try {
    const json = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const section = json?.notify;
    if (!section || typeof section !== "object" || Array.isArray(section)) return out;
    const s = section as Record<string, unknown>;
    if (typeof s.onQuestion === "boolean") out.onQuestion = s.onQuestion;
    if (typeof s.onComplete === "boolean") out.onComplete = s.onComplete;
  } catch {
    /* malformed settings → defaults (never block a notification path) */
  }
  return out;
}

/** Write the given keys into the GLOBAL settings.json `notify` section. */
export function writeNotifySection(patch: Partial<NotifySettings>): string {
  const file = settingsPath();
  let settings: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      throw new Error(`${file} is not valid JSON — fix or remove it before saving.`);
    }
  }
  const section = (settings.notify && typeof settings.notify === "object" && !Array.isArray(settings.notify))
    ? settings.notify as Record<string, unknown>
    : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) section[key] = value;
  }
  settings.notify = section;
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  return file;
}
