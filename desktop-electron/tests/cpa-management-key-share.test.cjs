"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { shareManagementKey } = require("../electron/cpa-managed.cjs");

// SHA and Shadow SHA sign in to CPA's management center with the key managed CPA leaves in its state folder.
test("managed CPA shares its management key in its private state folder, written only when it changes", (t) => {
  const state = fs.mkdtempSync(path.join(__dirname, "../../aiTemp/cpa-management-key-"));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const file = path.join(state, "management-key.json");
  assert.equal(shareManagementKey(state, "first-key"), "written");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, managementKey: "first-key" });
  const written = fs.statSync(file).mtimeMs;
  assert.equal(shareManagementKey(state, "first-key"), "unchanged", "an unchanged key is not written again");
  assert.equal(fs.statSync(file).mtimeMs, written);
  assert.equal(shareManagementKey(state, "second-key"), "written", "a new key replaces the old one");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).managementKey, "second-key");
});

test("run and refresh both share the key, beside the config they write", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "electron", "cpa-managed.cjs"), "utf8");
  const run = source.slice(source.indexOf("function run(homeValue, stateValue)"), source.indexOf("if (require.main === module)"));
  const refresh = source.slice(source.indexOf("function refresh(stateValue)"), source.indexOf("function run(homeValue, stateValue)"));
  assert.match(run, /writePrivateFileAtomic\(configPath, runtimeConfiguration\([^]*?shareManagementKey\(state, managementKey\);/);
  assert.match(refresh, /refreshConfiguration\([^]*?shareManagementKey\(state, managementKey\);/);
});
