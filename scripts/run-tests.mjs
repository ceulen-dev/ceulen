#!/usr/bin/env node
// Auto-discovers and runs every test suite in ceulen so new *.test.{ts,js}
// files are never silently orphaned from `npm test`.

import { readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function discoverTests(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "vendor") continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      discoverTests(full, acc);
    } else if (/\.test\.(?:ts|js)$/.test(entry)) {
      acc.push(path.relative(root, full));
    }
  }
  return acc;
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (res.error) {
    console.error(`Failed to spawn ${cmd}:`, res.error.message);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

run(process.execPath, ["scripts/validate-themes.mjs"]);

const testFiles = discoverTests(path.join(root, "extensions")).sort();
if (testFiles.length === 0) {
  console.error("No test files discovered under extensions/");
  process.exit(1);
}
console.log(`Discovered ${testFiles.length} test files under extensions/`);
run(process.execPath, ["--import", "tsx", "--test", ...testFiles]);

for (const shTest of [
  "extensions/lib/test/audit-attestations.test.sh",
  "scripts/check-provenance-fixtures.sh",
  "extensions/lib/test/check-provenance-fixtures.test.sh",
]) {
  run("sh", [shTest]);
}
