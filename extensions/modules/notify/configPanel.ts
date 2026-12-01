// notify's /config contribution — Interaction tab, Notifications section.
//
// Writes the GLOBAL agent-dir settings.json `notify` section. Both toggles are
// read PER EVENT by the module, so a save applies immediately (no /reload) —
// the row description says so, the warning does not need to.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { row, type PanelGroup } from "../../lib/panel.js";
import type { ModuleConfig } from "../../lib/registry.js";
import {
  DEFAULT_NOTIFY_SETTINGS,
  readNotifySettings,
  writeNotifySection,
  type NotifySettings,
} from "./lib/settings.js";

/** Build the notify panel groups over a working copy. Exported for tests. */
export function buildNotifyGroups(cfg: NotifySettings): PanelGroup[] {
  return [{
    key: "notify",
    label: "Notifications",
    tab: "Interaction",
    icon: "🔔",
    rows: [
      row("notify.onQuestion", "Notify when input is needed", "toggle", cfg.onQuestion, (v) => {
        cfg.onQuestion = v === true;
      }, {
        defaultValue: DEFAULT_NOTIFY_SETTINGS.onQuestion,
        description: "Desktop ping when the agent has been blocked on a prompt for more than 2 seconds. Static text only — no prompt titles, tool text, or paths.",
      }),
      row("notify.onComplete", "Notify when work finishes", "toggle", cfg.onComplete, (v) => {
        cfg.onComplete = v === true;
      }, {
        defaultValue: DEFAULT_NOTIFY_SETTINGS.onComplete,
        description: "Desktop ping after a run of 15 seconds or more ends, once nothing is queued behind it. Aborted and failed runs never ping.",
      }),
    ],
  }];
}

export function notifyConfig(_pi: ExtensionAPI): ModuleConfig {
  // Working copy: the panel's setters mutate this object, save() persists it —
  // NOT a fresh read at save time, which would discard the user's edits.
  const working: NotifySettings = readNotifySettings();
  return {
    groups: () => buildNotifyGroups(working),
    async save(edited: Set<string>, ctx: ExtensionContext) {
      if (![...edited].some((k) => k.startsWith("notify."))) return;
      const file = writeNotifySection({ onQuestion: working.onQuestion, onComplete: working.onComplete });
      ctx.ui.notify(
        `Notifications saved to ${file} — applies immediately (relevant next event).`,
        "info",
      );
    },
  };
}