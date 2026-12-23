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

test("run and refresh both share the key, beside the config they write, and never fail because of it", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "electron", "cpa-managed.cjs"), "utf8");
  const run = source.slice(source.indexOf("function run(homeValue, stateValue)"), source.indexOf("if (require.main === module)"));
  const refresh = source.slice(source.indexOf("function refresh(stateValue)"), source.indexOf("function run(homeValue, stateValue)"));
  const guarded = /try \{ shareManagementKey\(state, managementKey\); \}\s*catch \(error\) \{ console\.error\(`CPA management key not shared: \$\{error\.message\}`\); \}/;
  assert.match(run, /writePrivateFileAtomic\(configPath, runtimeConfiguration\([^]*?try \{ shareManagementKey/);
  assert.match(run, guarded);
  assert.match(refresh, /refreshConfiguration\([^]*?try \{ shareManagementKey/);
  assert.match(refresh, guarded);
});

// G:\AppData lets the Users group (Codex's sandbox accounts too) read everything below it; this is CPA's admin key.
test("on Windows the key file keeps only this user's and SYSTEM's access, nothing inherited", { skip: process.platform !== "win32" }, (t) => {
  const state = fs.mkdtempSync(path.join(__dirname, "../../aiTemp/cpa-management-key-acl-"));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  shareManagementKey(state, "acl-check-key");
  const system32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const listed = require("node:child_process").spawnSync(path.join(system32, "icacls.exe"), [path.join(state, "management-key.json")], { encoding: "utf8", windowsHide: true }).stdout;
  assert.doesNotMatch(listed, /BUILTIN\\Users|Everyone|Authenticated Users/);
  assert.doesNotMatch(listed, /\(I\)/, "no inherited entry is left");
  assert.match(listed, /NT AUTHORITY\\SYSTEM:\(F\)/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "management-key.json"), "utf8")).managementKey, "acl-check-key", "the owner can still read it");
});

test("a key file whose access cannot be narrowed is removed, not left readable", (t) => {
  const state = fs.mkdtempSync(path.join(__dirname, "../../aiTemp/cpa-management-key-fail-"));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const runSync = (file) => /whoami/i.test(file) ? { status: 0, stdout: '"pc\\user","S-1-5-21-1-2-3-1001"\r\n' } : { status: 5, stdout: "" };
  assert.throws(() => shareManagementKey(state, "will-be-removed", { platform: "win32", runSync }), /icacls could not narrow/);
  assert.equal(fs.existsSync(path.join(state, "management-key.json")), false);
});
