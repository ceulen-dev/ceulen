import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentDirs,
  atomicWriteJson,
  isProjectTrusted,
  mutateSettingsFile,
  primaryAgentDir,
  readJsonObject,
} from "./settings-io.js";

describe("settings-io", () => {
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ceulen-settings-io-"));
    process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  });

  afterEach(() => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(root, { recursive: true, force: true });
  });

  it("agentDirs isolates to trimmed PI_CODING_AGENT_DIR when set", () => {
    process.env.PI_CODING_AGENT_DIR = `  ${join(root, "agent")}  `;
    assert.deepEqual(agentDirs(), [join(root, "agent")]);
    assert.equal(primaryAgentDir(), join(root, "agent"));
  });

  it("isProjectTrusted blocks symlink escape under a trusted parent and fails closed on corrupt trust.json", () => {
    const agent = join(root, "agent");
    const trustedParent = join(root, "trusted");
    const untrustedRepo = join(root, "untrusted");
    mkdirSync(agent, { recursive: true });
    mkdirSync(trustedParent, { recursive: true });
    mkdirSync(untrustedRepo, { recursive: true });
    symlinkSync(untrustedRepo, join(trustedParent, "linked-untrusted"));

    writeFileSync(join(agent, "trust.json"), JSON.stringify({ [trustedParent]: true }));
    assert.equal(isProjectTrusted(trustedParent, [agent]), true);
    assert.equal(
      isProjectTrusted(join(trustedParent, "linked-untrusted"), [agent]),
      false,
      "symlinked child pointing outside trusted parent must not inherit trust",
    );

    writeFileSync(join(agent, "trust.json"), "{corrupt");
    assert.equal(isProjectTrusted(trustedParent, [agent]), false, "corrupt trust.json fails closed");
  });

  it("atomicWriteJson creates parent dirs at mode 0600 and mutateSettingsFile refuses corrupt JSON", () => {
    const file = join(root, "nested", "dir", "settings.json");
    atomicWriteJson(file, { a: 1 });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readJsonObject(file), { a: 1 });

    mutateSettingsFile(file, (s) => {
      s.b = 2;
    });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { a: 1, b: 2 });

    writeFileSync(file, "{not valid json");
    assert.throws(
      () => mutateSettingsFile(file, (s) => { s.c = 3; }),
      /not valid JSON/,
    );
  });
});
