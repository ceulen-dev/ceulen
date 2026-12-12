/**
 * Shared router endpoint resolver — resolves env > trusted project
 * `.pi/settings.json` > global settings.json `router.baseUrl` using the same
 * precedence rules as the `router` module (consumed by `usage` so `/usage`
 * honors trusted project overrides).
 */

import path from "node:path";
import { agentDirs, isProjectTrusted, readJsonObject } from "./settings-io.js";

/** Resolve effective router baseUrl: env > trusted project .pi/settings.json >
 *  global agent-dir settings.json. Returns null when unconfigured. */
export function resolveRouterBaseUrl(opts: { cwd?: string; trusted?: boolean } = {}): string | null {
  const fromEnv = (process.env.ROUTER_BASE_URL || process.env.NINE_ROUTER_BASE_URL || "").trim();
  if (fromEnv) return fromEnv;

  const cwd = opts.cwd || process.cwd();
  const trusted = opts.trusted ?? isProjectTrusted(cwd);
  const candidates = [
    ...(trusted ? [path.join(cwd, ".pi", "settings.json")] : []),
    ...agentDirs().map((d) => path.join(d, "settings.json")),
  ];
  for (const file of candidates) {
    const parsed = readJsonObject(file);
    const router = parsed?.router;
    if (router && typeof router === "object" && !Array.isArray(router)) {
      const baseUrl = (router as { baseUrl?: unknown }).baseUrl;
      if (typeof baseUrl === "string" && baseUrl.trim()) return baseUrl.trim();
    }
  }
  return null;
}

/** Strip trailing `/v1` so management/usage endpoints derive cleanly from baseUrl. */
export function routerOriginFromBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1\/?$/, "");
}
