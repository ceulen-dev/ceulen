// Canonical path helper for features that compare a user-supplied path
// against a git/workspace root (/diff, /review, /rewind, permission, sg).
//
// WHY THIS EXISTS: `git rev-parse --show-toplevel` prints the RESOLVED path,
// but `ctx.cwd` may be reached through a symlinked ancestor — on macOS every
// `/var/...` temp dir is really `/private/var/...`. Comparing the two forms
// makes `path.relative` report the file as outside its own repository, which
// silently disables a feature. Canonicalize BOTH sides; a failure falls back
// to the input so a missing path degrades instead of throwing.

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

/** realpath() that falls back to the (resolved) input on any error. */
export async function canonicalPath(target: string): Promise<string> {
  const absolute = path.resolve(target);
  try {
    return await fsp.realpath(absolute);
  } catch {
    return absolute;
  }
}

/**
 * Canonicalize the DIRECTORY part of a path and re-attach the leaf VERBATIM.
 *
 * The leaf is deliberately not resolved: a caller that wants to detect (and
 * refuse) a symlinked file must still see the symlink. Resolving it would
 * quietly follow the link out of the worktree and change the refusal reason.
 */
export async function canonicalPathKeepLeaf(target: string): Promise<string> {
  const absolute = path.resolve(target);
  const parent = await canonicalPath(path.dirname(absolute));
  return path.join(parent, path.basename(absolute));
}

/**
 * Canonicalize a path that may not exist yet (a file about to be created).
 *
 * Resolves the DEEPEST EXISTING ancestor and appends the missing tail — a bare
 * realpath() would fail on the leaf and silently fall back to the symlinked
 * form, which is exactly the mismatch this module exists to prevent.
 */
export async function canonicalPathLoose(target: string): Promise<string> {
  const absolute = path.resolve(target);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const resolved = await fsp.realpath(current);
      return missing.length === 0 ? resolved : path.join(resolved, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute; // filesystem root unreachable
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** Synchronous sibling of canonicalPathLoose for sync gates (permission, sg). */
export function canonicalPathLooseSync(target: string): string {
  const absolute = path.resolve(target);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const resolved = fs.realpathSync(current);
      return missing.length === 0 ? resolved : path.join(resolved, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** True when `child` is `parent` or lives inside it. Both must already be
 *  canonical (see canonicalPath). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}
