import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  canonicalPath,
  canonicalPathKeepLeaf,
  canonicalPathLoose,
  canonicalPathLooseSync,
  isInside,
} from "./real-path.js";

describe("real-path helpers", () => {
  let root: string;
  let realRoot: string;
  let outside: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "ceulen-realpath-"));
    realRoot = realpathSync(root);
    outside = mkdtempSync(join(tmpdir(), "ceulen-outside-"));
    mkdirSync(join(root, "sub"), { recursive: true });
    writeFileSync(join(root, "sub", "file.txt"), "ok");
    writeFileSync(join(outside, "secret.txt"), "top-secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "sub", "link.txt"));
    symlinkSync(outside, join(root, "escape-dir"));
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("canonicalPath resolves symlinks and falls back on missing paths", async () => {
    const resolved = await canonicalPath(join(root, "sub", "link.txt"));
    assert.equal(resolved, realpathSync(join(outside, "secret.txt")));
    const missing = await canonicalPath(join(root, "does-not-exist", "x"));
    assert.ok(missing.endsWith(join("does-not-exist", "x")));
  });

  it("canonicalPathKeepLeaf resolves parent dir without following leaf symlink", async () => {
    const kept = await canonicalPathKeepLeaf(join(root, "sub", "link.txt"));
    assert.equal(kept, join(realRoot, "sub", "link.txt"));
  });

  it("canonicalPathLoose & canonicalPathLooseSync resolve deepest existing ancestor for new files", async () => {
    const target = join(root, "escape-dir", "future", "new.txt");
    const expected = join(realpathSync(outside), "future", "new.txt");
    assert.equal(await canonicalPathLoose(target), expected);
    assert.equal(canonicalPathLooseSync(target), expected);
  });

  it("isInside distinguishes descendants, exact root, ..env legal names, and symlink escapes", () => {
    assert.equal(isInside(realRoot, realRoot), true);
    assert.equal(isInside(realRoot, join(realRoot, "sub", "file.txt")), true);
    assert.equal(isInside(realRoot, join(realRoot, "..env")), true, "..env is inside root");
    assert.equal(isInside(realRoot, join(realRoot, "..", "other")), false);
    const escaped = canonicalPathLooseSync(join(root, "escape-dir", "secret.txt"));
    assert.equal(isInside(realRoot, escaped), false, "symlink pointing outside root is not inside");
  });
});
