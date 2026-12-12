// The `sg`/`ast-grep` CLI runner — the single seam every op goes through
// (gh-module pattern: injected fake in tests). Zero deps.
//
// Env contract: NO_COLOR/CLICOLOR/CLICOLOR_FORCE pinned OFF — the user's
// CLICOLOR_FORCE=1 otherwise colorizes piped JSON and breaks parsing (the
// live gh bug, same fix).

import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

/** Deadline for one sg invocation. */
export const SG_TIMEOUT_MS = 30_000;
/** Captured-output cap per stream. */
export const SG_OUTPUT_LIMIT_BYTES = 2 * 1024 * 1024;
const TRUNCATION_MARKER = "\n[sg output truncated after 2 MiB]\n";

/** sg / ast-grep with color forced OFF. */
export function sgEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NO_COLOR: "1",
    CLICOLOR: "0",
    CLICOLOR_FORCE: "0",
  };
}

export interface SgCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** The seam every op goes through — swapped for a fake in tests. */
export interface SgRunner {
  /** Run sg; does NOT throw on non-zero exit. */
  run(cwd: string, args: string[], signal?: AbortSignal): Promise<SgCommandResult>;
}

let availableCache: string | null | undefined;

function binaryOnPath(bin: string): boolean {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32"
    ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
    : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

/**
 * Resolve the sg binary: `ast-grep` first (fast zero-spawn PATH check), falling
 * back to `sg` only if `sg --version` confirms it is ast-grep (avoids matching
 * Linux shadow-utils `/usr/bin/sg` switch-group).
 */
export function sgBinary(): string | null {
  if (availableCache !== undefined) return availableCache;
  availableCache = null;
  if (binaryOnPath("ast-grep")) {
    availableCache = "ast-grep";
    return availableCache;
  }
  if (binaryOnPath("sg")) {
    const res = spawnSync("sg", ["--version"], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "pipe"] });
    if (res.status === 0 && /ast-grep/i.test(`${res.stdout || ""}${res.stderr || ""}`)) {
      availableCache = "sg";
    }
  }
  return availableCache;
}

/** Test hook: forget the probed binary (module state outlives a test). */
export function resetSgBinaryCache(): void {
  availableCache = undefined;
}

/** True when an sg CLI is installed (cached after the first probe). */
export function sgAvailable(): boolean {
  return sgBinary() !== null;
}

export const realSg: SgRunner = {
  run(cwd, args, signal) {
    const bin = sgBinary();
    if (!bin) {
      return Promise.reject(new Error("ast-grep CLI is not installed — install with `brew install ast-grep` or `npm i -g @ast-grep/cli`."));
    }
    return new Promise<SgCommandResult>((resolveP, rejectP) => {
      const timeout = AbortSignal.timeout(SG_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const child = spawn(bin, args, { cwd, env: sgEnv(), stdio: ["ignore", "pipe", "pipe"], signal: combined });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let outTotal = 0;
      let errTotal = 0;
      child.stdout!.on("data", (chunk: Buffer) => {
        outTotal += chunk.length;
        if (outTotal <= SG_OUTPUT_LIMIT_BYTES) out.push(chunk);
      });
      child.stderr!.on("data", (chunk: Buffer) => {
        errTotal += chunk.length;
        if (errTotal <= SG_OUTPUT_LIMIT_BYTES) err.push(chunk);
      });
      child.on("error", rejectP);
      child.on("close", (code) => {
        let stdout = Buffer.concat(out).toString("utf8");
        if (outTotal > SG_OUTPUT_LIMIT_BYTES) stdout += TRUNCATION_MARKER;
        let stderr = Buffer.concat(err).toString("utf8");
        if (errTotal > SG_OUTPUT_LIMIT_BYTES) stderr += TRUNCATION_MARKER;
        resolveP({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  },
};
