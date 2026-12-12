/**
 * Shared settings I/O, agent-dir resolution, and project trust checks.
 *
 * Zero-import leaf (Node stdlib only) so every module — including env.ts and
 * registry.ts — can share one canonical implementation without circular imports.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Candidate Pi agent directories in precedence order.
 *  When PI_CODING_AGENT_DIR is set (non-empty after trim), ONLY that directory
 *  is returned so isolated environments/tests never leak into ~/.pi/agent(s). */
export function agentDirs(): string[] {
  const override = process.env.PI_CODING_AGENT_DIR?.trim();
  if (override) return [override];
  return [path.join(os.homedir(), ".pi", "agent"), path.join(os.homedir(), ".pi", "agents")];
}

/** Primary agent directory (first candidate — target for global writes). */
export function primaryAgentDir(): string {
  return agentDirs()[0]!;
}

/** Canonicalize a path via realpathSync when it exists; otherwise resolve
 *  lexically (resolving the deepest existing ancestor if possible). */
function canonicalizePath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return realpathSync(resolved);
  } catch {
    // Walk up until an existing ancestor can be resolved (handles non-existent leaf under /var -> /private/var).
    let cur = resolved;
    const tail: string[] = [];
    for (;;) {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(realpathSync(cur), ...tail);
      } catch {
        // continue walking up
      }
    }
  }
}

interface CacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  data: Record<string, unknown>;
}

const MAX_JSON_CACHE = 64;
const jsonCache = new Map<string, CacheEntry>();

function invalidateCache(file: string): void {
  jsonCache.delete(path.resolve(file));
}

/** Read a JSON object file with mtime/size/inode caching.
 *  Returns null if absent, unreadable, corrupt, or non-object.
 *  Files modified within the last 50ms bypass the cache to avoid same-tick
 *  granularity races (e.g. rapid test writes). */
export function readJsonObject(file: string): Record<string, unknown> | null {
  const key = path.resolve(file);
  try {
    const st = statSync(key);
    const recent = Math.abs(Date.now() - st.mtimeMs) < 50;
    const cached = !recent ? jsonCache.get(key) : undefined;
    if (
      cached &&
      cached.mtimeMs === st.mtimeMs &&
      cached.ctimeMs === st.ctimeMs &&
      cached.size === st.size &&
      cached.ino === st.ino
    ) {
      return structuredClone(cached.data);
    }
    const parsed: unknown = JSON.parse(readFileSync(key, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (jsonCache.size >= MAX_JSON_CACHE) {
      const oldest = jsonCache.keys().next().value;
      if (oldest !== undefined) jsonCache.delete(oldest);
    }
    jsonCache.set(key, {
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      ino: st.ino,
      data: structuredClone(obj),
    });
    return obj;
  } catch {
    jsonCache.delete(key);
    return null;
  }
}

/** Project trust: read <agentDir>/trust.json ({ "<path>": true|false }),
 *  canonicalizing cwd (preventing symlink escape under a trusted parent and
 *  normalizing /var <-> /private/var) and walking up the tree like pi's
 *  ProjectTrustStore. Unreadable/corrupt/absent -> false (fail closed). */
export function isProjectTrusted(cwd: string, dirs: string[] = agentDirs()): boolean {
  const canonicalCwd = canonicalizePath(cwd);
  for (const dir of dirs) {
    const file = path.join(dir, "trust.json");
    if (!existsSync(file)) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return false; // corrupt trust.json -> fail closed
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const data = raw as Record<string, unknown>;
    // Build canonicalized lookup map: apply non-canonical/symlink aliases first
    // (deny wins on alias collision), then exact canonical keys so an explicit
    // canonical entry always takes precedence over a symlink alias.
    const normalized = new Map<string, boolean>();
    const canonicalEntries: Array<[string, boolean]> = [];
    for (const [k, v] of Object.entries(data)) {
      if (typeof v !== "boolean") continue;
      const resolved = path.resolve(k);
      const canonical = canonicalizePath(k);
      if (resolved === canonical) {
        canonicalEntries.push([canonical, v]);
      } else {
        const prevR = normalized.get(resolved);
        normalized.set(resolved, prevR === false ? false : v);
        const prevC = normalized.get(canonical);
        normalized.set(canonical, prevC === false ? false : v);
      }
    }
    for (const [canonical, v] of canonicalEntries) {
      normalized.set(canonical, v);
    }
    let current = canonicalCwd;
    for (;;) {
      const v = normalized.get(current);
      if (typeof v === "boolean") return v;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return false;
}

/** Atomically write a UTF-8 file with a PID+random temp sibling, mkdirSync,
 *  explicit mode (default 0600), and best-effort temp cleanup on failure. */
export function atomicWriteFile(file: string, content: string, mode = 0o600): void {
  const resolved = path.resolve(file);
  mkdirSync(path.dirname(resolved), { recursive: true });
  const tmp = `${resolved}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, content, { mode });
    renameSync(tmp, resolved);
    invalidateCache(resolved);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

/** Atomically write formatted JSON (2-space indent + trailing newline) at mode 0600. */
export function atomicWriteJson(file: string, data: unknown, mode = 0o600): void {
  atomicWriteFile(file, `${JSON.stringify(data, null, 2)}\n`, mode);
}

/** Read-modify-write a settings.json file atomically (0600, unique tmp).
 *  Refuses to clobber a corrupt or non-object JSON file. */
export function mutateSettingsFile(
  file: string,
  updater: (settings: Record<string, unknown>) => Record<string, unknown> | void,
  mode = 0o600,
): string {
  let settings: Record<string, unknown>;
  if (existsSync(file)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new Error(`${file} is not valid JSON (corrupt, refusing to write)`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${file} is not valid JSON (corrupt, refusing to write)`);
    }
    settings = parsed as Record<string, unknown>;
  } else {
    settings = {};
  }
  const result = updater(settings);
  const next = result ?? settings;
  atomicWriteJson(file, next, mode);
  return file;
}
