"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createProviderExecutionPlan } = require("../electron/provider-execution-router.cjs");

const account = (id, providerId, more = {}) => ({
  id, label: id, providerId, auth: "api_key", hasCredential: true, status: "connected",
  models: ["shared"], ...more,
});
const enabled = account("alternative", "openai-api");
const primary = account("selected", "anthropic-api");
const plan = (accounts, input = {}) => createProviderExecutionPlan({ accounts }, {
  workload: "anneal", model: "shared", accountId: "deleted", allowFallback: false, ...input,
});

for (const workload of ["anneal", "paseo", "subagent"]) {
  test(workload + ": missing strict account without a provider cannot route to another account", () => {
    assert.throws(() => plan([enabled], { workload }), /account/i);
  });
}
test("existing strict account with no provider is used rather than higher-priority account", () => {
  const p = plan([enabled, primary], { accountId: primary.id });
  assert.equal(p.account.id, primary.id);
  assert.equal(p.fallbackUsed, false);
});
test("strict selected account must be usable even when another account can run the model", () => {
  for (const override of [{ enabled: false }, { archivedAt: "fixture" }, { status: "offline" }, { hasCredential: false }, { models: ["different"] }]) {
    assert.throws(() => plan([enabled, { ...primary, ...override }], { accountId: primary.id }));
  }
});
test("missing strict account with explicit provider still cannot use its sibling", () => {
  assert.throws(() => plan([enabled], { providerId: enabled.providerId }));
});
test("strict provider/account mismatch still rejects", () => {
  assert.throws(() => plan([enabled, primary], { providerId: enabled.providerId, accountId: primary.id }));
});
test("allowFallback explicitly true or unspecified permits fallback to a usable account", () => {
  for (const allowFallback of [true, undefined]) {
    const p = plan([enabled], { allowFallback });
    assert.equal(p.account.id, enabled.id);
    assert.equal(p.fallbackUsed, true);
  }
});
test("no requested account preserves automatic selection", () => {
  const p = plan([enabled], { accountId: undefined });
  assert.equal(p.account.id, enabled.id);
  assert.equal(p.fallbackUsed, false);
});
