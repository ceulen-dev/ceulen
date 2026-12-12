// goal settings — the `goal` section of the GLOBAL agent-dir settings.json.
// Read per event so a /config save needs no /reload.
//
//   "goal": {
//     "maxTurns": 50,        // hard cap on autonomous continuation turns
//     "defaultBudget": 0     // 0 = unbounded; default token budget for new goals
//   }

import path from "node:path";
import { mutateSettingsFile, primaryAgentDir, readJsonObject } from "../../../lib/settings-io.js";

export interface GoalSettings {
  maxTurns: number;
  /** 0 = unbounded (no default token budget). */
  defaultBudget: number;
}

export const DEFAULT_GOAL_SETTINGS: GoalSettings = { maxTurns: 50, defaultBudget: 0 };

function globalSettingsPath(): string {
  return path.join(primaryAgentDir(), "settings.json");
}

function section(json: Record<string, unknown> | null): Record<string, unknown> {
  const raw = json?.goal;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** Read-modify-write `goal` fields into the GLOBAL settings.json (merge, never
 *  clobber; atomic tmp+rename at 0600 with mkdirSync; a corrupt file refuses
 *  to clobber). Returns the written path. Exported for tests. */
export function writeGoalSection(patch: Partial<GoalSettings>): string {
  const file = globalSettingsPath();
  return mutateSettingsFile(file, (settings) => {
    const prev = settings.goal && typeof settings.goal === "object" && !Array.isArray(settings.goal)
      ? (settings.goal as Record<string, unknown>)
      : undefined;
    return { ...settings, goal: { ...prev, ...patch } };
  }, 0o600);
}

/** Effective goal settings: defaults ← global settings.json. */
export function readGoalSettings(): GoalSettings {
  const out: GoalSettings = { ...DEFAULT_GOAL_SETTINGS };
  const s = section(readJsonObject(globalSettingsPath()));
  if (typeof s.maxTurns === "number" && Number.isInteger(s.maxTurns) && s.maxTurns > 0) out.maxTurns = s.maxTurns;
  if (typeof s.defaultBudget === "number" && Number.isInteger(s.defaultBudget) && s.defaultBudget >= 0) {
    out.defaultBudget = s.defaultBudget;
  }
  return out;
}
