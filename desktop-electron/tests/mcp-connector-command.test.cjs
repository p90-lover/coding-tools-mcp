const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
// main.cjs's write handlers first wait a moment for a late focus event (assertFocusedMainWindowSettled):
// in a sandbox that is its own focus check.
const settledFocus = (context) => Object.assign(context, { assertFocusedMainWindowSettled: context.assertFocusedMainWindowSettled
  ?? (async (...args) => context.assertFocusedMainWindow(...args)) });
const { EventEmitter } = require("node:events");
const { isMcpConnectorCommand, mcpConnectorCommandAction, createMcpConnectorCommand, mcpConnectorCommandFailure, mcpConnectorFailureCause } = require("../electron/mcp-connector-command.cjs");

test("workspace-owner refusal stays actionable across command and UI error boundaries", () => {
  const { WORKSPACE_OWNER_REQUIRED } = require("../electron/mcp-connector-setup.cjs");
  const { PUBLISH_REQUIRED } = require("../electron/chatgpt-workspace.cjs");
  assert.deepEqual(mcpConnectorCommandFailure(new Error(WORKSPACE_OWNER_REQUIRED)), {
    code: "workspace_owner_required", message: WORKSPACE_OWNER_REQUIRED,
  });
  assert.deepEqual(mcpConnectorCommandFailure(new Error(PUBLISH_REQUIRED)), {
    code: "workspace_publish_required", message: PUBLISH_REQUIRED,
  });
});

function reconnectFixture(options = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const startupStart = source.indexOf("function startManagedRuntime(");
  const startup = source.slice(startupStart, source.indexOf("\n// Browser-tab accounts", startupStart));
  const handlerStart = source.indexOf('  handle("launcher:mcp-tunnel-reconnect",');
  const handlerSource = source.slice(handlerStart, source.indexOf('  handle("launcher:mcp-tunnel-settings",', handlerStart));
  assert(startupStart > 0 && handlerStart > 0);
  const tunnel = { id: "abc12345", accountId: "account-1", tunnelId: `tunnel_${"b".repeat(32)}`, state: "stopped" };
  const config = { mode: "full", browserHost: "launcher", browserInteractionMode: "automatic", releaseVersion: options.current ? "6.1.17" : "5.0.6",
    tunnel: { tunnelId: `tunnel_${"a".repeat(32)}`, runtimeKeyFile: "G:/fixture/saved.key" }, useSavedChats: true };
  const state = { codexRoute: false, browserInteractionMode: "automatic", useSavedChats: true, coreSetupComplete: false };
  const events = [], world = { ready: options.ready === true, configured: true, owner: "launcher", config, entries: [tunnel], partition: "persist:account-1", failure: null };
  let handler, release, healthReads = 0;
  const barrier = options.wait ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
  const manager = { config: options.managerStarted ? structuredClone(config) : null,
    status: () => world.entries,
    reconnect: async id => {
      if (!manager.config) throw new Error("Start the MCP runtime before reconnecting a tunnel.");
      events.push(`reconnect:${id}`);
      const target = world.entries.find(entry => entry.id === id);
      if (!target) throw new Error("That tunnel is not configured.");
      return { ...target, state: "ready" };
    } };
  const host = { partition: "persist:account-1", activeTraceId: null, currentOperation: () => null,
    snapshot: () => ({ authenticated: true }) };
  const snapshot = () => ({ configured: world.configured, owner: world.owner, mode: config.mode, config: structuredClone(config) });
  const runtime = { currentOperation: () => null, runtimeConfigSnapshot: snapshot,
    mcpCredentialsConfigured: () => !options.noCredentials,
    managedRuntimeUpgradeRequired: () => config.releaseVersion !== "6.1.17",
    upgradeManagedRuntime: async () => {
      events.push("upgrade");
      await barrier;
      options.duringStartup?.({ world, host, manager, context, state });
      if (options.upgradeFailure) throw new Error("The saved runtime upgrade was blocked by ChatGPT verification.");
      const fromVersion = config.releaseVersion;
      config.releaseVersion = "6.1.17";
      return { updated: fromVersion !== config.releaseVersion, mode: "full", fromVersion, toVersion: config.releaseVersion };
    } };
  const supervisor = { extraTunnels: manager, readConfig: () => structuredClone(config),
    readState: () => ({ status: world.ready ? options.degraded ? "degraded" : "ready" : "failed", detail: world.failure }),
    ownedRuntimeCheck: async () => {
      const read = ++healthReads;
      // A function fails only the reads it picks.
      const failing = typeof options.healthFailure === "function" ? options.healthFailure(read) : options.healthFailure;
      const health = world.ready && !failing
        ? options.degraded ? { ready: false, failed: "tunnel_health" } : { ready: true }
        : { ready: false, failed: "daemon_missing" };
      await options.duringHealth?.({ world, host, manager, context, state, read });
      return health;
    },
    startIfConfigured: async () => {
      events.push("start");
      if (config.releaseVersion !== "6.1.17") return { status: "needs-setup", detail: "Config requires bridge 5.0.6; bundled bridge is 6.1.17" };
      if (options.startFailure) throw new Error("The saved runtime could not start its daemon.");
      world.ready = true; manager.config = structuredClone(config);
      return { status: options.degraded ? "degraded" : "ready" };
    } };
  const logger = { info() {}, warn() {}, error() {} };
  const stateStore = { read: () => ({ ...state }), update: patch => Object.assign(state, patch) };
  const context = { Error, Promise, JSON, Boolean, IS_DEV_PROFILE: false, quitting: false, shutdownInProgress: false,
    runtimeStartupInFlight: null, runtimeStartups: 0, lastOperation: null,
    runtimeHost: runtime, runtimeSupervisor: supervisor, browserHost: host,
    browserAccounts: { has: id => world.entries.some(entry => entry.accountId === id),
      partitionOf: id => id === "account-1" ? world.partition : "persist:account-2" },
    browserAccountsStatus: () => ({ switching: false }), stateStore, logger,
    assertFocusedMainWindow: () => { if (options.unfocused) throw new Error("Coding Tools must be focused"); },
    handle: (_name, callback) => { handler = callback; },
    whenRuntimeHostIdle: (_logger, _step, run) => run(),
    connectCodexBridgeAfterAuthentication: async () => ({ connected: false, changed: false }),
    restoreCodexRouteAfterRuntimeFailure: async () => ({ restored: false }),
    applyReadyRuntimeAfterBridge: () => { state.coreSetupComplete = true; }, send() {},
    publishOperation: operation => { context.lastOperation = operation; if (operation.status === "failed") world.failure = operation.message; },
    delay: () => new Promise(() => {}), STARTUP_AUTH_WAIT_MS: 20_000 };
  vm.runInNewContext(`${startup}\n${handlerSource}`, settledFocus(context));
  return { context, world, events, manager, state, tunnel, host, release,
    run: (id = tunnel.id) => handler({}, id),
    startPending: () => context.trackRuntimeStartup(context.startManagedRuntime({ logger, stateStore,
      startupAuthenticationRefresh: Promise.resolve(host.snapshot()) })) };
}

test("saved tunnel reconnect runs the real managed upgrade before reconnecting a stopped account", async () => {
  const f = reconnectFixture();
  const result = await f.run();
  assert.equal(result.id, f.tunnel.id);
  assert.deepEqual(f.events, ["upgrade", "start", `reconnect:${f.tunnel.id}`]);
  assert.equal(f.world.config.releaseVersion, "6.1.17");
  assert.equal(f.state.codexRoute, false, "startup preserves the existing route preference");
  assert.equal(f.world.config.tunnel.runtimeKeyFile, "G:/fixture/saved.key");
});

test("saved tunnel reconnect preserves a ready runtime and accepts a degraded primary tunnel", async () => {
  const ready = reconnectFixture({ current: true, ready: true, managerStarted: true });
  assert.equal((await ready.run()).state, "ready");
  assert.deepEqual(ready.events, [`reconnect:${ready.tunnel.id}`]);
  const degraded = reconnectFixture({ degraded: true });
  assert.equal((await degraded.run()).state, "ready");
  assert.deepEqual(degraded.events, ["upgrade", "start", `reconnect:${degraded.tunnel.id}`]);
});

test("saved tunnel reconnect validates IDs and saved full ownership before any startup side effect", async t => {
  for (const scenario of [
    { name: "unknown ID", id: "deadbeef" },
    { name: "malformed ID", id: { id: "abc12345" } },
    { name: "missing setup", change: f => { f.world.configured = false; } },
    { name: "external setup", change: f => { f.world.owner = "external"; } },
    { name: "browser-only setup", change: f => { f.world.config.mode = "browser-only"; } },
    { name: "missing saved credentials", options: { noCredentials: true } },
    { name: "unfocused window", options: { unfocused: true } },
    { name: "DEV profile", change: f => { f.context.IS_DEV_PROFILE = true; } },
  ]) await t.test(scenario.name, async () => {
    const f = reconnectFixture(scenario.options);
    scenario.change?.(f);
    await assert.rejects(f.run(scenario.id));
    assert.deepEqual(f.events, []);
    assert.equal(f.world.config.releaseVersion, "5.0.6");
  });
});

test("saved tunnel reconnect does not use stale manager config after a failed upgrade or startup", async () => {
  for (const options of [{ upgradeFailure: true, managerStarted: true, ready: true }, { startFailure: true, managerStarted: true }]) {
    const f = reconnectFixture(options);
    await assert.rejects(f.run(), options.upgradeFailure ? /saved runtime upgrade was blocked/ : /saved runtime could not start its daemon/);
    assert.equal(f.manager.config.releaseVersion, "5.0.6", "an old non-null manager must not bypass failed startup");
    assert.equal(f.events.filter(value => value.startsWith("reconnect:")).length, 0);
    assert.equal(f.events.filter(value => value === "upgrade").length, 1);
    assert.equal(f.context.lastOperation.status, "failed");
  }
  const unready = reconnectFixture({ healthFailure: true });
  await assert.rejects(unready.run(), /did not become ready/);
  assert.deepEqual(unready.events, ["upgrade", "start"], "unproven readiness cannot retry startup or reconnect");
});

test("saved tunnel reconnect joins a captured startup and propagates its failure without another attempt", async () => {
  for (const failure of [false, true]) {
    const f = reconnectFixture({ wait: true, upgradeFailure: failure, managerStarted: true, ready: true });
    f.startPending();
    const pending = f.run();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.events, ["upgrade"]);
    f.release();
    if (failure) await assert.rejects(pending, /saved runtime upgrade was blocked/);
    else assert.equal((await pending).state, "ready");
    assert.equal(f.events.filter(value => value === "upgrade").length, 1);
    assert.equal(f.events.filter(value => value.startsWith("reconnect:")).length, failure ? 0 : 1);
  }
});

// The joined startup is cleared from runtimeStartupInFlight as it settles; the startup count, not
// that promise, tells the handler no other startup began, so it still starts one of its own.
test("saved tunnel reconnect starts its own startup when a joined one left the runtime unready", async () => {
  const f = reconnectFixture({ wait: true, managerStarted: true, ready: true, healthFailure: read => read === 1 });
  f.startPending();
  const pending = f.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.events, ["upgrade"]);
  f.release();
  assert.equal((await pending).state, "ready");
  assert.deepEqual(f.events, ["upgrade", "start", "upgrade", "start", `reconnect:${f.tunnel.id}`]);
  assert.equal(f.context.runtimeStartups, 2);
  assert.equal(f.context.runtimeStartupInFlight, null, "no startup is left looking in flight");
});

test("saved tunnel reconnect joins a startup begun by another caller during its health await", async () => {
  let other;
  const f = reconnectFixture({ wait: true, managerStarted: true, ready: true,
    duringHealth: async ({ read }) => {
      if (read !== 1) return;
      other = f.run("def23456");
      await new Promise(resolve => setImmediate(resolve));
    } });
  f.world.entries.push({ id: "def23456", accountId: "account-2", tunnelId: `tunnel_${"c".repeat(32)}`, state: "stopped" });
  const pending = f.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.events, ["upgrade"]);
  f.release();
  const results = await Promise.all([pending, other]);
  assert.deepEqual(results.map(result => result.id).sort(), ["abc12345", "def23456"]);
  assert.equal(f.events.filter(value => value === "upgrade").length, 1);
  assert.equal(f.events.filter(value => value === "start").length, 1);
  assert.equal(f.events.filter(value => value.startsWith("reconnect:")).length, 2);
});

test("saved tunnel reconnect rejects assignment or configuration drift after startup and health awaits", async t => {
  const changes = [
    ["target tunnel", ({ world }) => { world.entries[0].tunnelId = `tunnel_${"d".repeat(32)}`; }],
    ["account assignment", ({ world }) => { world.entries[0].accountId = "account-other"; }],
    ["account partition", ({ world }) => { world.partition = "persist:remapped"; }],
    ["active browser partition", ({ host }) => { host.partition = "persist:other"; }],
    ["runtime owner", ({ world }) => { world.owner = "external"; }],
    ["runtime mode", ({ world }) => { world.config.mode = "browser-only"; }],
    ["interaction mode", ({ world }) => { world.config.browserInteractionMode = "manual"; }],
    ["main tunnel", ({ world }) => { world.config.tunnel.tunnelId = `tunnel_${"e".repeat(32)}`; }],
    ["shutdown", ({ context }) => { context.quitting = true; }],
  ];
  for (const phase of ["duringStartup", "duringHealth"]) for (const [name, change] of changes) await t.test(`${phase}: ${name}`, async () => {
    const f = reconnectFixture({ [phase]: change, ...(phase === "duringHealth" ? { current: true, ready: true, managerStarted: true } : {}) });
    await assert.rejects(f.run(), /changed during reconnect/);
    assert.equal(f.events.filter(value => value.startsWith("reconnect:")).length, 0);
  });
});

// The receipt is written off the main thread: wait for it, then for the command to start running.
async function ran(command) {
  await command.written();
  await new Promise(resolve => setImmediate(resolve));
}

test("only the exact background connector flag requests creation", () => {
  assert.equal(isMcpConnectorCommand(["app", "--hidden", "--create-mcp-connector"]), true);
  assert.equal(isMcpConnectorCommand(["app", "--hidden", "--open-mcp-tunnel-settings"]), true);
  assert.equal(mcpConnectorCommandAction(["--open-primary-mcp-tunnel-settings"]), "primary-tunnel-settings");
  assert.equal(mcpConnectorCommandAction(["app", "--hidden", "--add-mcp-tunnel"]), "add-tunnel");
  for (const argv of [[], ["--create-mcp-connector=other"], ["--create-mcp"], ["--create-mcp-connector-extra"], ["--open-mcp-tunnel-settings=other"], ["--open-primary-mcp-tunnel-settings=other"], ["--add-mcp-tunnel=other"], ["--add-mcp-tunnel-extra"]]) {
    assert.equal(isMcpConnectorCommand(argv), false);
  }
});

test("the real main action uses the current account-switch state before creating", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf("  if (!mcpConnectorCommand) mcpConnectorCommand =");
  const end = source.indexOf("\n  dispatchMcpConnectorCommand();", start);
  assert(start >= 0 && end > start);
  let run, created = 0, settingsOpened = 0, switching = false;
  const host = { partition: "persist:primary", ready: async () => {} };
  const context = {
    app: {}, BrowserWindow: function () {}, mcpConnectorCommand: null, mcpConnectorCommandFailure, mcpConnectorFailureCause, LAUNCHER_PROFILE: { browserPartition: "persist:original" },
    createMcpConnectorCommand: options => { run = options.run; return {}; },
    IS_DEV_PROFILE: false, runtimeStartupInFlight: Promise.resolve(), quitting: false,
    shutdownInProgress: false, browserAccountsStatus: () => ({ switching }),
    browserAccounts: { accountIdOfPartition: () => "main", recordConnector: () => true }, runtimeSupervisor: null,
    runtimeHost: { currentOperation: () => null }, browserHost: host,
    createConfiguredConnector: async options => { assert.equal(options.browserHost, host); created++; return { created: true }; },
    openConfiguredTunnelSettings: async options => {
      assert.equal(options.browserHost, host);
      assert.equal(options.partition, settingsOpened === 0 ? host.partition : "persist:original");
      settingsOpened++;
      return { opened: true };
    },
    stateStore: { update: value => value }, publishOperation() {}, publishBrowserAccounts() {}, send() {}, logger: { warn() {} },
    startCatalogVerificationMonitor() {}, automaticMcpAttempt: { pid: 1, failures: 0, retryAt: null },
  };
  vm.runInNewContext(source.slice(start, end), settledFocus(context));
  await run();
  assert.equal(created, 1);
  await run("tunnel-settings");
  assert.equal(settingsOpened, 1);
  assert.equal(created, 1, "opening tunnel settings must not submit a connector");
  await run("primary-tunnel-settings");
  assert.equal(settingsOpened, 2);
  assert.equal(created, 1);
  switching = true;
  await assert.rejects(run(), /busy|switch/);
  assert.equal(created, 1, "switching cannot submit another connector");
  switching = false;
  host.ready = async () => { context.browserHost = { ready: async () => {} }; };
  await assert.rejects(run(), /switch/);
  assert.equal(created, 1, "a replaced account host cannot submit");
  context.browserHost = host;
  host.ready = async () => { host.partition = "persist:other-account"; };
  await assert.rejects(run(), /switch/);
  assert.equal(created, 1, "an in-place account switch cannot submit");
});

test("the real main action selects the captured account's tunnel and waits for readiness", async t => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf("  if (!mcpConnectorCommand) mcpConnectorCommand =");
  const end = source.indexOf("\n  dispatchMcpConnectorCommand();", start);
  assert(start >= 0 && end > start);
  for (const scenario of [
    { name: "targets and records the matching ready account tunnel", accountId: "account-2", state: "ready", extra: true },
    { name: "ignores another account's tunnel", accountId: "account-1", state: "ready", extra: false },
    { name: "reconnects the matching account tunnel before submission", accountId: "account-2", state: "stopped", extra: true },
    { name: "aborts when the account switches during reconnect", accountId: "account-2", state: "stopped", switches: true },
    { name: "rejects a tunnel that is still unready after reconnect", accountId: "account-2", state: "failed", staysUnready: true },
    { name: "does not record a binding if the account switches during setup", accountId: "account-2", state: "ready", extra: true, switchesDuringSetup: true },
    { name: "aborts completion if the account switches while the binding is saved", accountId: "account-2", state: "ready", extra: true, switchesDuringBinding: true },
  ]) await t.test(scenario.name, async () => {
    let run, monitors = 0;
    const created = [], bindings = [], reconnected = [], stateUpdates = [], recordedAccounts = [], publishedAccounts = [];
    const host = { partition: "persist:account-2", ready: async () => {} };
    const binding = { userId: "user-fixture", workspaceId: "6d4774fd-0e67-4b5b-a3b7-4c0e61357122", tunnelId: "tunnel_account_2" };
    const tunnel = { id: "extra-id", tunnelId: "tunnel_account_2", accountId: scenario.accountId, state: scenario.state };
    const extraTunnels = {
      status: () => [tunnel],
      reconnect: async id => {
        reconnected.push(id);
        if (!scenario.staysUnready) tunnel.state = "ready";
        if (scenario.switches) host.partition = "persist:account-1";
        return { ...tunnel };
      },
      setConnector: async (...args) => {
        await new Promise(resolve => setImmediate(resolve));
        bindings.push(args);
        if (scenario.switchesDuringBinding) host.partition = "persist:account-1";
      },
    };
    const context = {
      app: {}, BrowserWindow: function () {}, mcpConnectorCommand: null, mcpConnectorCommandFailure, mcpConnectorFailureCause,
      createMcpConnectorCommand: options => { run = options.run; return {}; },
      IS_DEV_PROFILE: false, runtimeStartupInFlight: Promise.resolve(), quitting: false,
      shutdownInProgress: false, browserAccountsStatus: () => ({ switching: false }),
      browserAccounts: {
        accountIdOfPartition: partition => partition === "persist:account-2" ? "account-2" : "account-1",
        recordConnector: (id, value) => { recordedAccounts.push({ id, ...value }); return true; },
      },
      runtimeSupervisor: { extraTunnels }, runtimeHost: { currentOperation: () => null }, browserHost: host,
      createConfiguredConnector: async options => {
        created.push(options);
        if (scenario.switchesDuringSetup) host.partition = "persist:account-1";
        options.assertCurrent?.();
        return { created: true, href: "/plugins/account-2", binding };
      },
      stateStore: { update: value => { stateUpdates.push(value); return value; } }, publishOperation() {}, publishBrowserAccounts: () => { publishedAccounts.push(true); }, send() {}, logger: { warn() {} },
      startCatalogVerificationMonitor: () => { monitors++; }, automaticMcpAttempt: { pid: 1, failures: 0, retryAt: null },
    };
    vm.runInNewContext(source.slice(start, end), settledFocus(context));
    if (scenario.switches || scenario.staysUnready || scenario.switchesDuringSetup || scenario.switchesDuringBinding) {
      await assert.rejects(run(), scenario.staysUnready ? /ready/ : /switch|account/);
      assert.equal(created.length, scenario.switchesDuringSetup || scenario.switchesDuringBinding ? 1 : 0, "changed or unready accounts cannot proceed");
      assert.equal(bindings.length, scenario.switchesDuringBinding ? 1 : 0);
    } else {
      await run();
      assert.equal(created.length, 1);
      assert.equal(created[0].browserHost, host);
      if (scenario.extra) {
        assert.equal(created[0].target?.tunnelId, tunnel.tunnelId);
        assert.equal(created[0].target?.partition, "persist:account-2");
        assert.deepEqual(bindings, [[tunnel.id, "/plugins/account-2", binding]]);
      } else {
        assert.equal(created[0].target, undefined, "another account's tunnel cannot replace the primary path");
        assert.equal(bindings.length, 0);
      }
    }
    const usesPrimary = scenario.extra === false;
    const recordsBound = !(scenario.switches || scenario.staysUnready || scenario.switchesDuringSetup || scenario.switchesDuringBinding);
    assert.deepEqual(recordedAccounts, recordsBound ? [{ id: "account-2", bound: true }] : []);
    assert.equal(publishedAccounts.length, recordsBound ? 1 : 0);
    assert.equal(stateUpdates.length, usesPrimary ? 1 : 0, "extra tunnel creation cannot mark the main connector state");
    assert.equal(monitors, usesPrimary ? 1 : 0, "extra tunnel creation cannot start main connector verification");
    assert.deepEqual(reconnected, scenario.state === "ready" ? [] : [tunnel.id]);
  });
});

test("the explicit tunnel action forwards scoped proof and retains current host guards", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf('  handle("launcher:mcp-tunnel-connector",');
  const end = source.indexOf('\n  handle("launcher:set-mcp-step",', start);
  assert(start >= 0 && end > start);
  let action, focused = 0, creates = 0;
  const recorded = [], published = [], host = { partition: "persist:account-1" };
  const tunnel = { id: "extra-2", accountId: "account-2", tunnelId: "tunnel_account_2", state: "ready", label: "Untrusted label" };
  const binding = { userId: "user-fixture", workspaceId: "6d4774fd-0e67-4b5b-a3b7-4c0e61357122", tunnelId: tunnel.tunnelId };
  const context = { handle: (_name, callback) => { action = callback; },
    assertFocusedMainWindow: () => { focused++; }, browserHost: host, quitting: false, shutdownInProgress: false,
    browserAccountsStatus: () => ({ switching: false }), browserAccounts: { partitionOf: () => "persist:account-2" },
    runtimeSupervisor: { extraTunnels: { status: () => [tunnel], setConnector: async (...args) => {
      await new Promise(resolve => setImmediate(resolve));
      recorded.push(args);
    } } },
    runtimeHost: { currentOperation: () => null }, app: {}, BrowserWindow: function () {}, logger: { warn() {} }, mcpConnectorCommandFailure, mcpConnectorFailureCause,
    publishOperation: value => published.push(value),
    createConfiguredConnector: async options => {
      creates++;
      assert.equal(options.browserHost, host);
      assert.equal(options.target.partition, "persist:account-2");
      assert.equal(typeof options.assertCurrent, "function");
      options.assertCurrent();
      return { created: true, href: "/plugins/proven", binding };
    },
  };
  vm.runInNewContext(source.slice(start, end), settledFocus(context));
  await action({}, tunnel.id);
  assert.equal(focused, 1);
  assert.deepEqual(recorded, [[tunnel.id, "/plugins/proven", binding]]);
  context.createConfiguredConnector = async () => { throw new Error("PRIVATE_REMOTE_DOM_ALERT"); };
  await assert.rejects(action({}, tunnel.id), error => error.code === "creation_failed" && !error.message.includes("PRIVATE_REMOTE_DOM_ALERT"));
  assert.doesNotMatch(JSON.stringify(published), /PRIVATE_REMOTE_DOM_ALERT/);
  context.quitting = true;
  await assert.rejects(action({}, tunnel.id), /shutdown|busy|account/i);
  assert.equal(creates, 1);
});

test("account setup keeps its captured account and tunnel across awaited workspace setup", async t => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf('  const connectAccountMcp =');
  const end = source.indexOf('\n  let accountMcpConfig =', start);
  for (const scenario of [
    { name: "an unconfigured primary cannot be borrowed", missing: true },
    { name: "a global switch during readiness aborts", readySwitch: true },
    { name: "a global switch during cookie inspection aborts", cookieSwitch: true },
    { name: "a target partition remap during routing aborts", remap: true },
    { name: "a reconnect cannot silently replace the tunnel", retarget: true },
    { name: "another browser operation keeps setup out", busy: true },
    { name: "an active browser turn keeps setup out", active: true },
    { name: "a switch during setup cannot acquire a binding", setupSwitch: true },
    { name: "an unconfirmed connection cannot acquire a binding", unconfirmed: true },
    { name: "a switch during binding persistence cannot mark success", saveSwitch: true },
    { name: "a new turn during verified binding persistence still completes", saveActive: true, completes: true },
    { name: "a new browser inspection during verified binding persistence still completes", saveBusy: true, completes: true },
    { name: "a runtime operation during binding persistence cannot mark success", saveRuntime: true },
    { name: "a tunnel replacement during binding persistence cannot mark success", saveRetarget: true },
    { name: "an account remap during binding persistence cannot mark success", saveRemap: true },
    // Live 2026-11-17: a chat's WebGPT model lookup (read-only, ~2 s) failed Connect MCP as "runtime setup".
    { name: "a chat's read-only model lookup from setup through binding does not stop it", lookup: true, completes: true },
  ]) await t.test(scenario.name, async () => {
    let handler, partition = "persist:account-2", browserOperation = scenario.busy ? "MCP tunnel settings" : null, runtimeOperation = null;
    const calls = { create: 0, save: 0, bound: 0 };
    const host = { partition: "persist:global", currentOperation: () => browserOperation,
      activeTraceId: scenario.active ? "fixture-turn" : null,
      ready: async () => { if (scenario.readySwitch) host.partition = "persist:other"; } };
    const tunnel = { id: "extra-2", accountId: "account-2", tunnelId: "tunnel_original", state: scenario.retarget ? "stopped" : "ready" };
    const context = {
      Error, handle: (_channel, callback) => { handler = callback; }, assertFocusedMainWindow() {}, IS_DEV_PROFILE: false,
      // The handler's hold on the automatic sync and its wait for the browser (browser-account-mcp.test.cjs).
      automaticAccountMcp: null, waitForManualOperation: async () => {}, MANUAL_MCP_CONNECT_WAIT_MS: 60_000,
      quitting: false, shutdownInProgress: false, runtimeStartupInFlight: Promise.resolve(), browserAccountsStatus: () => ({ switching: false }),
      browserAccounts: { has: id => id === "account-2", partitionOf: () => partition,
        recordConnector: (_id, value) => { if (value.bound) calls.bound++; return true; } },
      browserHost: host, runtimeHost: { currentOperation: () => runtimeOperation, runtimeConfigSnapshot: () => ({ configured: false }),
        // As RuntimeHost.setupOperation: a read-only operation is not one setup waits for.
        setupOperation: () => runtimeOperation === "ao-web-model-catalog" ? null : runtimeOperation },
      currentConnectorSettings: require("../electron/mcp-connector-setup.cjs").currentConnectorSettings,
      connectorCredentials: require("../electron/mcp-connector-setup.cjs").connectorCredentials,
      session: { fromPartition: () => ({ cookies: { get: async () => { if (scenario.cookieSwitch) host.partition = "persist:other"; return []; } } }) },
      signedInFromCookies: () => true,
      routeIdleAccountPartition: async () => { if (scenario.remap) partition = "persist:remapped"; },
      runtimeSupervisor: { extraTunnels: { status: () => scenario.missing ? [] : [tunnel],
        reconnect: async () => { tunnel.state = "ready"; tunnel.tunnelId = "tunnel_replaced"; },
        setConnector: async () => {
          calls.save++;
          assert.equal(browserOperation, null, "workspace setup releases its manual operation before saving");
          await Promise.resolve(); // The disk write yields after browser admission has reopened.
          if (scenario.saveActive) host.activeTraceId = "new-legitimate-turn";
          if (scenario.saveBusy) browserOperation = "session inspection";
          if (scenario.saveSwitch) host.partition = "persist:other";
          if (scenario.saveRuntime) runtimeOperation = "runtime setup";
          if (scenario.saveRetarget) tunnel.tunnelId = "tunnel_replaced";
          if (scenario.saveRemap) partition = "persist:remapped";
        } } },
      createWorkspaceConnector: async options => {
        calls.create++; browserOperation = "MCP connector creation";
        try {
          if (scenario.lookup) runtimeOperation = "ao-web-model-catalog"; // still running at every later check
          options.assertCurrent();
          if (scenario.setupSwitch) host.partition = "persist:other";
          return { created: false, connected: !scenario.unconfirmed, href: "/plugins/exact", binding: { tunnelId: "tunnel_original" } };
        } finally { browserOperation = null; }
      },
      app: {}, BrowserWindow() {}, logger: { warn() {} }, mcpConnectorCommandFailure, mcpConnectorFailureCause,
      recordBrowserWorkspaceContext() {}, publishBrowserAccounts() {}, publishOperation() {}, automaticSetupGaveWay: require("../electron/browser-account-mcp.cjs").automaticSetupGaveWay,
    };
    vm.runInNewContext(source.slice(start, end), settledFocus(context));
    if (scenario.completes) assert.equal((await handler({}, "account-2")).connected, true);
    else await assert.rejects(handler({}, "account-2"));
    const saving = scenario.lookup || scenario.saveSwitch || scenario.saveActive || scenario.saveBusy || scenario.saveRuntime || scenario.saveRetarget || scenario.saveRemap;
    assert.equal(calls.create, scenario.setupSwitch || scenario.unconfirmed || saving ? 1 : 0);
    assert.equal(calls.save, saving ? 1 : 0);
    assert.equal(calls.bound, scenario.completes ? 1 : 0);
  });
});

test("account setup verifies the configured main tunnel without an extra assignment", async t => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf('  const connectAccountMcp =');
  const end = source.indexOf('\n  let accountMcpConfig =', start);
  assert(start >= 0 && end > start);
  const { currentConnectorSettings, connectorCredentials } = require("../electron/mcp-connector-setup.cjs");
  for (const scenario of [
    { name: "connects after the helper confirms the exact main tunnel", completes: true },
    { name: "another account's extra tunnel does not hide the main tunnel", unrelated: true, completes: true },
    { name: "unconfigured runtime cannot offer a primary candidate", unconfigured: true },
    { name: "missing credentials cannot offer a primary candidate", noCredentials: true },
    { name: "fresh ownership denial cannot record success", denied: true, creates: true },
    { name: "an unconfirmed connection cannot record success", unconfirmed: true, creates: true },
    { name: "a different returned tunnel cannot record success", wrongTunnel: true, creates: true },
    { name: "a primary change during readiness aborts", readyRetarget: true },
    { name: "a connector rename during cookie inspection aborts", cookieRename: true },
    { name: "a new extra assignment during routing aborts", routeAssignment: true },
    { name: "a primary change during setup aborts", setupRetarget: true, creates: true },
    { name: "a primary change while account state is saved cannot finish", saveRetarget: true, creates: true },
  ]) await t.test(scenario.name, async () => {
    let handler, name = "Coding Tools Native2", browserOperation = null;
    const tunnelId = "tunnel_" + "a".repeat(32), otherId = "tunnel_" + "b".repeat(32);
    const config = { mode: "full", automaticTunnel: { tunnelId } };
    const tunnels = scenario.unrelated ? [{ id: "extra-other", accountId: "other", tunnelId: otherId, state: "ready" }] : [];
    const created = [], records = [], operations = [];
    const host = { partition: "persist:global", currentOperation: () => browserOperation,
      ready: async () => { if (scenario.readyRetarget) config.automaticTunnel = { tunnelId: otherId }; } };
    const context = {
      Error, handle: (_channel, callback) => { handler = callback; }, assertFocusedMainWindow() {}, IS_DEV_PROFILE: false,
      // The handler's hold on the automatic sync and its wait for the browser (browser-account-mcp.test.cjs).
      automaticAccountMcp: null, waitForManualOperation: async () => {}, MANUAL_MCP_CONNECT_WAIT_MS: 60_000,
      quitting: false, shutdownInProgress: false, runtimeStartupInFlight: Promise.resolve(), browserAccountsStatus: () => ({ switching: false }),
      browserAccounts: { has: id => id === "account-2", partitionOf: () => "persist:account-2",
        recordConnector: async (_id, value) => {
          records.push(value);
          if (scenario.saveRetarget && value.bound) config.automaticTunnel = { tunnelId: otherId };
          return true;
        } },
      browserHost: host, runtimeHost: { currentOperation: () => null, setupOperation: () => null,
        runtimeConfigSnapshot: () => ({ configured: !scenario.unconfigured, owner: "launcher", config }),
        mcpCredentialsConfigured: () => !scenario.noCredentials, mcpConnectorName: () => name },
      currentConnectorSettings, connectorCredentials,
      session: { fromPartition: () => ({ cookies: { get: async () => {
        if (scenario.cookieRename) name = "Changed connector";
        return [];
      } } }) }, signedInFromCookies: () => true,
      routeIdleAccountPartition: async () => {
        if (scenario.routeAssignment) tunnels.push({ id: "extra-new", accountId: "account-2", tunnelId: otherId, state: "ready" });
      },
      runtimeSupervisor: { extraTunnels: { status: () => tunnels,
        reconnect: async () => assert.fail("primary setup must not reconnect an unrelated extra tunnel"),
        setConnector: async () => assert.fail("primary setup must not persist an extra tunnel binding") } },
      createWorkspaceConnector: async options => {
        created.push(options); browserOperation = "MCP connector creation";
        try {
          assert.equal(options.target.partition, "persist:account-2");
          assert.equal(options.target.tunnelId, tunnelId);
          assert.equal(options.target.requireTunnelMatch, true);
          options.assertCurrent();
          if (scenario.denied) throw new Error("The selected tunnel belongs to a different Platform user. Choose a tunnel created by the signed-in account.");
          if (scenario.setupRetarget) config.automaticTunnel = { tunnelId: otherId };
          return { connected: !scenario.unconfirmed, created: false, href: "/plugins/fresh-proof",
            binding: { tunnelId: scenario.wrongTunnel ? otherId : tunnelId } };
        } finally { browserOperation = null; }
      },
      app: {}, BrowserWindow() {}, logger: { warn() {} }, mcpConnectorCommandFailure, mcpConnectorFailureCause,
      recordBrowserWorkspaceContext() {}, publishBrowserAccounts() {}, publishOperation: value => operations.push(value), automaticSetupGaveWay: require("../electron/browser-account-mcp.cjs").automaticSetupGaveWay,
    };
    vm.runInNewContext(source.slice(start, end), settledFocus(context));
    if (scenario.completes) assert.equal((await handler({}, "account-2")).connected, true);
    else await assert.rejects(handler({}, "account-2"));
    assert.equal(created.length, scenario.completes || scenario.creates ? 1 : 0);
    assert.equal(records.filter(value => value.bound).length, scenario.completes || scenario.saveRetarget ? 1 : 0);
    assert.equal(records.at(-1)?.bound, scenario.completes ? true : undefined);
    assert.equal(operations.at(-1)?.status, scenario.completes ? "completed" : "failed");
    if (scenario.completes) {
      // Background checks (2026-11-24): only an automatic check gives the browser to a chat that needs it.
      assert.equal(created[0].yieldsToChats, false, "a Connect the person asked for keeps the browser");
      const connectAccountMcp = vm.runInNewContext("connectAccountMcp", context);
      assert.equal((await connectAccountMcp("account-2", () => {})).connected, true);
      assert.equal(created.at(-1).yieldsToChats, true, "an automatic check gives way to chats");
    }
  });
});

test("extra tunnel Platform settings open only the registered account partition without changing configuration", async t => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf('  handle("launcher:mcp-tunnel-settings",');
  const end = source.indexOf('\n  handle("launcher:mcp-tunnel-connector",', start);
  assert(start >= 0 && end > start);
  for (const scenario of [
    { name: "opens the registered account while a different global profile stays selected", opens: true },
    { name: "permits inspection when the existing tunnel is stopped", opens: true, stopped: true },
    { name: "rejects an unknown existing-format id", input: "deadbeef" },
    { name: "rejects arbitrary partition arguments", input: { id: "b41a6986", partition: "persist:untrusted" } },
    { name: "rejects an oversized id", input: "a".repeat(1024) },
    { name: "rejects a tunnel without an assigned account", noAccount: true },
    { name: "rejects an account removed from the registry", removedAccount: true },
    { name: "rejects a subframe caller", subframe: true },
    { name: "rejects account switching", switching: true },
    { name: "rejects shutdown", shutdown: true },
    { name: "rejects another runtime operation", operation: true },
    { name: "rejects an account partition remapped during readiness", remap: true },
    { name: "rejects a global profile change during readiness", switchDuringReady: true },
    { name: "rejects a tunnel assignment changed during readiness", reassign: true },
  ]) await t.test(scenario.name, async () => {
    let action, targetPartition = "persist:account-2";
    const opened = [], mutations = [], focus = [];
    const mainFrame = {}, event = { sender: { mainFrame }, senderFrame: scenario.subframe ? {} : mainFrame };
    let tunnel = { id: "b41a6986", accountId: scenario.noAccount ? null : "account-2", tunnelId: "tunnel_owned", state: scenario.stopped ? "stopped" : "ready" };
    const mutate = name => () => { mutations.push(name); throw new Error(`Unexpected mutation: ${name}`); };
    const host = { partition: "persist:global-r7", ready: async () => {
      if (scenario.remap) targetPartition = "persist:remapped";
      if (scenario.switchDuringReady) host.partition = "persist:other";
      if (scenario.reassign) tunnel = { ...tunnel, accountId: "other-account" };
    } };
    const context = {
      handle: (_name, callback) => { action = callback; },
      assertFocusedMainWindow: (_event, write) => focus.push(write),
      IS_DEV_PROFILE: false, runtimeStartupInFlight: Promise.resolve(),
      BrowserWindow: function () {}, browserHost: host, quitting: false, shutdownInProgress: scenario.shutdown === true,
      browserAccountsStatus: () => ({ switching: scenario.switching === true }),
      browserAccounts: { partitionOf: accountId => {
        if (scenario.removedAccount || accountId !== "account-2") throw new Error("Unknown ChatGPT account");
        return targetPartition;
      }, switchTo: mutate("switch account") },
      runtimeHost: { currentOperation: () => scenario.operation ? "setup" : null },
      runtimeSupervisor: { extraTunnels: { status: () => [tunnel], add: mutate("add tunnel"), reconnect: mutate("reconnect"), setConnector: mutate("save connector") } },
      stateStore: { update: mutate("save launcher") }, createConfiguredConnector: mutate("create connector"),
      openConfiguredTunnelSettings: async options => { opened.push(options); return { opened: true, name: "Coding Tools" }; },
    };
    vm.runInNewContext(source.slice(start, end), settledFocus(context));
    const input = Object.hasOwn(scenario, "input") ? scenario.input : "b41a6986";
    if (scenario.opens) {
      assert.equal((await action(event, input)).opened, true);
      assert.equal(opened.length, 1);
      assert.equal(opened[0].partition, "persist:account-2");
      assert.equal(opened[0].browserHost, host);
      assert.equal(opened[0].runtimeHost, context.runtimeHost);
      assert.deepEqual(Object.keys(opened[0]).sort(), ["BrowserWindow", "browserHost", "partition", "runtimeHost"].sort());
      assert.equal(host.partition, "persist:global-r7");
    } else {
      await assert.rejects(action(event, input));
      assert.equal(opened.length, 0);
    }
    assert.deepEqual(focus, [true], "the ordinary focused-window policy stays in place");
    assert.deepEqual(mutations, [], "inspection cannot switch accounts or persist tunnel/connector state");
  });
});

test("the real hidden tunnel-add action consumes only successful stable account input", async t => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf("  if (!mcpConnectorCommand) mcpConnectorCommand =");
  const end = source.indexOf("\n  dispatchMcpConnectorCommand();", start);
  assert(start >= 0 && end > start);
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scenarios = [
    { name: "adds through the native lifecycle and consumes the private input" },
    { name: "rejects another account's input", mismatch: true },
    { name: "keeps failed input for retry", fails: true },
    { name: "keeps input if the account switches during add", switches: true },
    { name: "preserves replacement input written during add", replaces: true },
    { name: "reuses an already ready matching tunnel", existing: "ready" },
    { name: "reconnects an existing matching tunnel", existing: "stopped" },
    { name: "rejects an oversized input", oversized: true },
    { name: "rejects malformed private JSON", malformed: true },
  ];
  for (const [index, scenario] of scenarios.entries()) await t.test(scenario.name, async () => {
    const coreHome = path.join(root, String(index));
    const inputFile = path.join(coreHome, "secrets", "mcp-tunnel-add.json");
    fs.mkdirSync(path.dirname(inputFile), { recursive: true });
    const input = { accountId: scenario.mismatch ? "account-1" : "account-2", label: "Account 2",
      tunnelId: "tunnel_22222222222222222222222222222222", runtimeKey: "DO_NOT_EXPORT_RUNTIME_KEY" };
    const replacement = JSON.stringify({ ...input, tunnelId: "tunnel_33333333333333333333333333333333", runtimeKey: "NEW_PRIVATE_RUNTIME_KEY" });
    fs.writeFileSync(inputFile, scenario.oversized ? "x".repeat(64 * 1024 + 1)
      : scenario.malformed ? '{"runtimeKey":"DO_NOT_EXPORT_RUNTIME_KEY",' : JSON.stringify(input));
    let run, manual = 0, creates = 0;
    const added = [], reconnected = [], stateUpdates = [];
    let tunnels = scenario.existing ? [{ id: "extra-id", accountId: "account-2", tunnelId: input.tunnelId, state: scenario.existing }] : [];
    const host = { partition: "persist:account-2", ready: async () => {},
      withManualOperation: async (_name, work) => { manual++; return work(); } };
    const extraTunnels = {
      status: () => tunnels,
      add: async value => {
        added.push(value);
        if (scenario.fails) throw new Error("DO_NOT_EXPORT_RUNTIME_KEY private backend error");
        tunnels = [{ id: "extra-id", accountId: value.accountId, tunnelId: value.tunnelId, state: "ready" }];
        if (scenario.switches) host.partition = "persist:account-1";
        if (scenario.replaces) {
          await Promise.resolve();
          fs.writeFileSync(inputFile, replacement);
        }
        return tunnels[0];
      },
      reconnect: async id => { reconnected.push(id); tunnels[0].state = "ready"; return tunnels[0]; },
    };
    const context = {
      fs, path, Buffer, CORE_HOME: coreHome, app: {}, BrowserWindow: function () {}, mcpConnectorCommand: null,
      createMcpConnectorCommand: options => { run = options.run; return {}; },
      IS_DEV_PROFILE: false, runtimeStartupInFlight: Promise.resolve(), quitting: false,
      shutdownInProgress: false, browserAccountsStatus: () => ({ switching: false }),
      browserAccounts: { accountIdOfPartition: partition => partition === "persist:account-2" ? "account-2" : "account-1" },
      runtimeSupervisor: { extraTunnels }, runtimeHost: { currentOperation: () => null }, browserHost: host,
      createConfiguredConnector: async () => { creates++; return { created: true }; },
      stateStore: { update: value => { stateUpdates.push(value); return value; } }, publishOperation() {}, send() {}, logger: { warn() {} },
      startCatalogVerificationMonitor() {}, automaticMcpAttempt: { pid: 1, failures: 0, retryAt: null },
    };
    vm.runInNewContext(source.slice(start, end), settledFocus(context));
    const fails = scenario.mismatch || scenario.fails || scenario.switches || scenario.replaces || scenario.oversized || scenario.malformed;
    if (fails) await assert.rejects(run("add-tunnel"));
    else assert.equal((await run("add-tunnel")).added, true);
    assert.equal(creates, 0, "adding a tunnel cannot submit a ChatGPT connector");
    assert.equal(manual, 1, "the background action must use the browser operation boundary");
    assert.equal(fs.existsSync(inputFile), Boolean(fails), "only a stable successful add consumes the input");
    assert.equal(added.length, scenario.existing || scenario.mismatch || scenario.oversized || scenario.malformed ? 0 : 1);
    assert.deepEqual(reconnected, scenario.existing === "stopped" ? ["extra-id"] : []);
    assert.equal(stateUpdates.length, 0, "adding an extra tunnel cannot change primary configuration state");
    if (added.length) {
      assert.equal(added[0].accountId, "account-2");
      assert.equal(added[0].runtimeKey, input.runtimeKey);
    }
    if (scenario.replaces) {
      assert.equal(fs.readFileSync(inputFile, "utf8"), replacement, "an earlier add cannot consume a later key input");
      assert.equal(tunnels[0].tunnelId, input.tunnelId);
      assert.equal(tunnels[0].accountId, "account-2");
    }
    if (scenario.switches) {
      host.partition = "persist:account-2";
      assert.equal((await run("add-tunnel")).added, true);
      assert.equal(added.length, 1, "retry after an account switch must reuse the successful native add");
      assert.equal(fs.existsSync(inputFile), false);
    }
  });
});

test("real hidden startup defers maximized/fullscreen restoration and tracking until reveal", () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf('  for (const event of ["enter-full-screen"');
  const end = source.indexOf('  logger.info("launcher.window_created"', start);
  assert(start >= 0 && end > start);
  let visible = false, maximized = false, fullscreen = false, tracking = 0;
  const window = Object.assign(new EventEmitter(), {
    show() { visible = true; this.emit("show"); },
    maximize() { maximized = true; this.show(); },
    setFullScreen(value) { fullscreen = value; if (value) this.show(); },
    center() {},
  });
  const context = {
    window, state: { onboardingComplete: true }, windowState: { bounds: { x: 0 }, maximized: true, fullscreen: true },
    mainWindow: window, mainWindowReadyToShow: false, mainWindowShowRequested: false,
    startHidden: true, showMainWindow: () => window.show(), trackWindowState: () => { tracking++; },
    windowStatePath: "unused", windowStateSnapshot: () => ({}), send() {}, logger: { warn() {} }, quitting: false,
  };
  vm.runInNewContext(source.slice(start, end), settledFocus(context));
  window.emit("ready-to-show");
  assert.equal(visible, false, "restoring a maximized window must not expose background startup");
  assert.equal(tracking, 0, "hidden shutdown must preserve the saved layout");
  window.show();
  assert.equal(maximized, true);
  assert.equal(fullscreen, true);
  assert.equal(tracking, 1);
});

test("real second-instance CLI dispatch returns before showing or recovering the window", () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  const start = source.indexOf('  app.on("second-instance"');
  const end = source.indexOf("\n  });", start) + "\n  });".length;
  assert(start >= 0 && end > start);
  let handler, dispatched = 0, shown = 0, recovered = 0;
  const context = { app: { on: (_name, callback) => { handler = callback; } }, isMcpConnectorCommand, mcpConnectorCommandAction,
    pendingMcpConnectorCommand: false, dispatchMcpConnectorCommand: () => { dispatched++; },
    mainWindow: { isDestroyed: () => false, webContents: { isCrashed: () => true } },
    loadRenderer: async () => { recovered++; }, showMainWindow: () => { shown++; },
  };
  vm.runInNewContext(source.slice(start, end), settledFocus(context));
  handler({}, ["app", "--create-mcp-connector"]);
  assert.equal(dispatched, 1);
  assert.equal(shown, 0);
  assert.equal(recovered, 0);
  handler({}, ["app", "--open-mcp-tunnel-settings"]);
  assert.equal(context.pendingMcpConnectorCommand, "tunnel-settings");
  assert.equal(shown, 0);
  assert.equal(recovered, 0);
  handler({}, ["app", "--hidden", "--add-mcp-tunnel"]);
  assert.equal(context.pendingMcpConnectorCommand, "add-tunnel");
  assert.equal(shown, 0);
  assert.equal(recovered, 0);
  handler({}, ["app"]);
  assert.equal(shown, 1);
});

test("tunnel settings commands preserve their intent and do not claim connector creation", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let finish, action;
  const command = createMcpConnectorCommand({
    app: { getPath: () => root, getVersion: () => "test" },
    run: value => { action = value; return new Promise(resolve => { finish = resolve; }); },
  });
  const first = command.request("tunnel-settings");
  assert.equal(first, command.request("tunnel-settings"));
  const otherAction = assert.rejects(command.request(), /busy/);
  await ran(command);
  const reportFile = path.join(root, "mcp-connector-command.json");
  const runningAction = JSON.parse(fs.readFileSync(reportFile)).action;
  finish({ opened: true, created: true, name: "Coding Tools Native2", token: "DO_NOT_EXPORT" });
  await first;
  await otherAction;
  assert.equal(action, "tunnel-settings");
  assert.equal(runningAction, "tunnel-settings");
  const completed = JSON.parse(fs.readFileSync(reportFile));
  assert.deepEqual(completed.result, { opened: true, name: "Coding Tools Native2" });
  assert(!JSON.stringify(completed).includes("DO_NOT_EXPORT"));
  await assert.rejects(command.request("https://example.test"), /action/);
});

test("tunnel-add receipts and logger details never export private input or backend errors", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root, getVersion: () => "test" };
  const warnings = [];
  let action;
  const command = createMcpConnectorCommand({ app,
    logger: { warn: (event, detail) => warnings.push({ event, detail }) },
    run: async value => {
      action = value;
      return { added: true, name: "DO_NOT_EXPORT_RUNTIME_KEY", runtimeKey: "DO_NOT_EXPORT_RUNTIME_KEY", href: "PRIVATE_INPUT_PATH" };
    },
  });
  await command.request("add-tunnel");
  assert.equal(action, "add-tunnel");
  const completed = JSON.parse(fs.readFileSync(path.join(root, "mcp-connector-command.json")));
  assert.deepEqual(completed.result, { added: true });
  assert(!JSON.stringify(completed).includes("DO_NOT_EXPORT_RUNTIME_KEY"));
  assert(!JSON.stringify(completed).includes("PRIVATE_INPUT_PATH"));
  const failure = new Error("DO_NOT_EXPORT_RUNTIME_KEY PRIVATE_INPUT_PATH private backend error");
  const failedCommand = createMcpConnectorCommand({ app,
    logger: { warn: (event, detail) => warnings.push({ event, detail }) },
    run: async () => { throw failure; },
  });
  await assert.rejects(failedCommand.request("add-tunnel"), error => error === failure);
  const failed = JSON.parse(fs.readFileSync(path.join(root, "mcp-connector-command.json")));
  assert.equal(failed.error.code, "tunnel_add_failed");
  assert(!JSON.stringify([failed, warnings]).includes("DO_NOT_EXPORT_RUNTIME_KEY"));
  assert(!JSON.stringify([failed, warnings]).includes("PRIVATE_INPUT_PATH"));
});

test("background commands coalesce, replace stale success and write only bounded public results", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reportFile = path.join(root, "mcp-connector-command.json");
  fs.writeFileSync(reportFile, JSON.stringify({ status: "completed", id: "stale" }));
  let calls = 0, finish;
  const app = { getPath: kind => { assert.equal(kind, "userData"); return root; }, getVersion: () => "test" };
  const command = createMcpConnectorCommand({ app, run: () => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  } });
  const first = command.request();
  const second = command.request();
  assert.equal(first, second);
  await ran(command);
  const running = JSON.parse(fs.readFileSync(reportFile));
  assert.equal(running.status, "running");
  assert.notEqual(running.id, "stale");
  await Promise.resolve();
  assert.equal(calls, 1);
  finish({ created: true, name: "Coding Tools Native2", href: "/plugins/plugins~Plugin_test", runtimeKey: "DO_NOT_EXPORT" });
  await first;
  const completed = JSON.parse(fs.readFileSync(reportFile));
  assert.equal(completed.status, "completed");
  assert.equal(completed.id, running.id);
  assert.deepEqual(completed.result, { created: true, name: "Coding Tools Native2", href: "/plugins/plugins~Plugin_test" });
  assert.equal(completed.pid, process.pid);
  assert(completed.startedAt && completed.finishedAt);
  assert(!JSON.stringify(completed).includes("DO_NOT_EXPORT"));
});

test("each MCP command is logged with its action and what asked for it, and its outcome", async t => {
  // 2026-10-31: three failed attempts left no trace of who started them or whether any succeeded.
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const events = [];
  let finish;
  const command = createMcpConnectorCommand({
    app: { getPath: () => root, getVersion: () => "test" },
    logger: { info: (event, detail) => events.push({ event, ...detail }), warn: (event, detail) => events.push({ event, code: detail.code }) },
    run: () => new Promise(resolve => { finish = resolve; }),
  });
  const first = command.request("create", "settings");
  command.request("create", "command");
  await assert.rejects(command.request("tunnel-settings", "command"), /busy with another action/);
  await ran(command);
  finish({ created: false, name: "Coding Tools", href: "/plugins/x" });
  await first;
  finish = null;
  const opened = command.request("tunnel-settings", "command");
  await ran(command);
  finish({ opened: true, name: "Coding Tools" });
  await opened;
  assert.deepEqual(events, [
    { event: "mcp.command_requested", action: "create", source: "settings" },
    { event: "mcp.command_requested", action: "create", source: "command", joined: true },
    { event: "mcp.command_completed", action: "create", source: "settings", created: false },
    { event: "mcp.command_requested", action: "tunnel-settings", source: "command" },
    { event: "mcp.command_completed", action: "tunnel-settings", source: "command" },
  ]);
});

test("an initial receipt write failure rejects without starting or throwing through dispatch", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "mcp-connector-command.json"));
  let calls = 0, pending;
  const command = createMcpConnectorCommand({
    app: { getPath: () => root, getVersion: () => "test" },
    run: async () => { calls++; },
  });
  assert.doesNotThrow(() => { pending = command.request(); });
  await assert.rejects(pending);
  assert.equal(calls, 0);
});

test("background failures retain failure state without exporting private error details", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root, getVersion: () => "test" };
  const message = "The MCP server denied access. SECRET_PRIVATE_PATH";
  for (const failure of [new Error(message), message]) {
    const warnings = [];
    const command = createMcpConnectorCommand({ app,
      logger: { warn: (event, detail) => warnings.push({ event, code: detail.code }) },
      run: async () => { throw failure; },
    });
    await assert.rejects(command.request(), error => error === failure);
    const failed = JSON.parse(fs.readFileSync(path.join(root, "mcp-connector-command.json")));
    assert.equal(failed.status, "failed");
    assert.equal(failed.error.code, "mcp_access_denied");
    assert(!JSON.stringify(failed).includes("SECRET_PRIVATE_PATH"));
    assert.equal(failed.result, undefined);
    assert.deepEqual(warnings, [{ event: "mcp.connector_creation_failed", code: "mcp_access_denied" }]);
  }
});

test("preflight receipts classify only exact safe failures and never log private remote errors", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  const root = fs.mkdtempSync(path.join(parent, "mcp-owner-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root, getVersion: () => "test" };
  for (const [message, code] of [
    ["Platform tunnel ownership is unknown. Open the intended Platform organization and retry.", "tunnel_owner_unknown"],
    ["The selected tunnel belongs to a different Platform user. Choose a tunnel created by the signed-in account.", "tunnel_owner_mismatch"],
    ["Platform authentication is different from the selected ChatGPT account. Sign in to the intended Platform account.", "platform_account_mismatch"],
    ["Platform tunnel access requires read and use permissions in the selected organization.", "tunnel_permission_required"],
    ["ChatGPT workspace context is unknown. Reload the intended workspace and retry.", "workspace_context_unknown"],
    ["The MCP account or workspace context changed. Retry in the intended workspace.", "workspace_context_changed"],
    ["Existing connector exact tunnel identity is unverified. Creation and connection were not attempted.", "connector_identity_unverified"],
    ["PRIVATE_REMOTE_BODY: Platform tunnel ownership is unknown. Open the intended Platform organization and retry.", "creation_failed"],
  ]) {
    const warnings = [], failure = Object.assign(new Error(message), { token: "PRIVATE_TOKEN" });
    const command = createMcpConnectorCommand({ app, run: async () => { throw failure; },
      logger: { warn: (event, detail) => warnings.push({ event, ...detail }) } });
    await assert.rejects(command.request(), error => error === failure);
    const report = JSON.parse(fs.readFileSync(path.join(root, "mcp-connector-command.json")));
    assert.equal(report.error.code, code);
    assert.deepEqual(warnings, [{ event: "mcp.connector_creation_failed", ...report.error }]);
    assert.doesNotMatch(JSON.stringify([report, warnings]), /PRIVATE_REMOTE_BODY|PRIVATE_TOKEN/);
  }
});

test("the setup's own ChatGPT page messages reach the account card; anything else stays generic", () => {
  // 2026-11-09: every Connect read "Connector creation failed" while the setup had said exactly
  // which page step did not happen.
  const { SETUP_CHECK_MESSAGE } = require("../electron/chatgpt-cloudflare-check.cjs");
  const electron = path.join(__dirname, "../electron");
  const helperMessages = new Set();
  for (const file of ["mcp-connector-setup.cjs", "chatgpt-workspace.cjs", "extensions/fast-access/content.js"]) {
    for (const [, message] of fs.readFileSync(path.join(electron, file), "utf8").matchAll(/new Error\(['"](ChatGPT did not [^'"]+)['"]/g)) {
      helperMessages.add(message);
    }
  }
  assert(helperMessages.has("ChatGPT did not confirm the selected workspace."));
  for (const message of helperMessages) {
    const failure = mcpConnectorCommandFailure(new Error(message));
    assert.notEqual(failure.message, "Connector creation failed. Check Configuration in Coding Tools.", `${message} names its step`);
  }
  assert.deepEqual(mcpConnectorCommandFailure(new Error("ChatGPT did not open its connector form.")),
    { code: "creation_failed", message: "ChatGPT did not open its connector form." });
  assert.deepEqual(mcpConnectorCommandFailure(new Error(SETUP_CHECK_MESSAGE)), { code: "verification_required", message: SETUP_CHECK_MESSAGE });
  for (const text of ["ChatGPT did not open its connector form. PRIVATE_PAGE_TEXT", "PRIVATE_PAGE_TEXT ChatGPT did not open its connector form."]) {
    assert.equal(mcpConnectorCommandFailure(new Error(text)).message, "Connector creation failed. Check Configuration in Coding Tools.");
  }
});

test("a setup page that moved or a Platform sign-in that stopped is named; nothing else rides along", () => {
  const { PLATFORM_SIGN_IN_UNFINISHED } = require("../electron/mcp-connector-setup.cjs");
  const moved = "The browser navigation changed during MCP context inspection.";
  assert.deepEqual(mcpConnectorCommandFailure(Object.assign(new Error(moved), { navigatedTo: "platform.openai.com/login" })),
    { code: "workspace_context_changed", message: `${moved} It moved to platform.openai.com/login.` });
  assert.deepEqual(mcpConnectorCommandFailure(Object.assign(new Error(PLATFORM_SIGN_IN_UNFINISHED), { navigatedTo: "auth.openai.com/log-in" })),
    { code: "platform_sign_in_required", message: `${PLATFORM_SIGN_IN_UNFINISHED} It stopped at auth.openai.com/log-in.` });
  // Only a place in navigationPlace's shape is added, and only to those two messages.
  assert.equal(mcpConnectorCommandFailure(Object.assign(new Error(moved), { navigatedTo: "x.com/a?token=SECRET" })).message, moved);
  assert.equal(mcpConnectorCommandFailure(Object.assign(new Error(moved), { navigatedTo: null })).message, moved);
  assert.equal(mcpConnectorCommandFailure(Object.assign(new Error("MCP connector setup is busy"), { navigatedTo: "platform.openai.com/login" })).message,
    "Finish the active browser or setup operation before creating the connector.");
});

test("missing ChatGPT form fields do not request a harness configuration change", async t => {
  const parent = path.resolve(__dirname, "../../aiTemp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "mcp-command-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root, getVersion: () => "test" };
  for (const [message, code] of [
    ["ChatGPT did not expose the name and Tunnel ID fields.", "creation_failed"],
    ["The active MCP configuration has no tunnel ID.", "configuration_required"],
    ["Connect the saved automatic MCP harness before creating its ChatGPT connector.", "configuration_required"],
  ]) {
    const failure = new Error(message);
    const command = createMcpConnectorCommand({ app, run: async () => { throw failure; } });
    await assert.rejects(command.request(), failure);
    const report = JSON.parse(fs.readFileSync(path.join(root, "mcp-connector-command.json")));
    assert.equal(report.error.code, code);
  }
});

test("every fixed text the setup throws reaches the card in its own words or a named category", () => {
  // On 2026-11-09 thirty of these fell through to "Connector creation failed. Check Configuration",
  // so a card could not say that a list never loaded or a page showed two Add buttons.
  const catchAll = "Connector creation failed. Check Configuration in Coding Tools.";
  // Texts that deliberately map to a category's own sentence.
  const categorized = new Set([
    "MCP connector setup is busy",
    "Complete Cloudflare verification in Coding Tools Browser, then try again.",
    "Complete ChatGPT verification in Coding Tools Browser before creating its connector.",
    "ChatGPT verification is required in the intended account.",
    "ChatGPT connector setup took too long. Retry from Configuration.",
    "MCP tunnel settings timed out",
    "ChatGPT workspace inspection timed out. Retry this account's action.",
    "Connect the saved automatic MCP harness before creating its ChatGPT connector.",
    "The active MCP configuration has no tunnel ID.",
    "The MCP server denied access. Check your authentication settings and, if using a tunnel, its workspace access.",
  ]);
  // A caller's programming error, not a page step: the catch-all is enough.
  const internal = new Set(["Subscription inspection cannot perform MCP actions.", "Unsupported workspace action."]);
  const texts = new Set();
  for (const file of ["mcp-connector-setup.cjs", "chatgpt-workspace.cjs"]) {
    const source = fs.readFileSync(path.join(__dirname, "../electron", file), "utf8");
    for (const match of source.matchAll(/new Error\((['"])((?:(?!\1).)+)\1\)/g)) texts.add(match[2]);
  }
  assert(texts.size > 40, "the scan still finds the setup's texts");
  for (const text of texts) {
    const failure = mcpConnectorCommandFailure(new Error(text));
    if (internal.has(text)) continue;
    if (categorized.has(text)) assert.notEqual(failure.message, catchAll, text);
    else assert.equal(failure.message, text, `${text} reaches the card as written`);
  }
  // ChatGPT's own words on its form stay out; where it stopped does not.
  const form = mcpConnectorCommandFailure(new Error("ChatGPT connector creation failed: PRIVATE_PAGE_TEXT"));
  assert.equal(form.code, "creation_failed");
  assert.doesNotMatch(form.message, /PRIVATE_PAGE_TEXT/);
  assert.notEqual(form.message, catchAll);
  // The click's own preflight texts are not mistaken for a ChatGPT verification or the catch-all.
  for (const text of ["Sign in to this account in the Browser tab before connecting MCP.",
    "Wait for the current runtime setup to finish before connecting MCP.",
    "Automatic MCP setup is waiting for an idle browser and the current account."]) {
    assert.equal(mcpConnectorCommandFailure(new Error(text)).message, text);
  }
  assert.equal(mcpConnectorCommandFailure(new Error("PRIVATE_REMOTE_DOM_ALERT")).message, catchAll, "unknown text never passes");
});

test("a signed-out session and a security check read as what they are, and the log keeps the setup's own words", () => {
  // Live 2026-11-13: a card read "ChatGPT verification is required in Coding Tools Browser" and the log
  // said only that, so nothing told a signed-out account from a page the setup had misread.
  const { SETUP_CHECK_MESSAGE } = require("../electron/chatgpt-cloudflare-check.cjs");
  assert.deepEqual(mcpConnectorCommandFailure(new Error("ChatGPT verification is required in the intended account.")),
    { code: "verification_required", message: "Sign in to this account in the Browser tab before connecting MCP." }, "the account's own session said 401");
  assert.deepEqual(mcpConnectorCommandFailure(new Error("Complete Cloudflare verification in Coding Tools Browser, then try again.")),
    { code: "verification_required", message: SETUP_CHECK_MESSAGE }, "ChatGPT showed its security check");

  const cause = (text) => mcpConnectorFailureCause(new Error(text), mcpConnectorCommandFailure(new Error(text)));
  assert.equal(cause("Use the managed browser to finish signing in"), "Use the managed browser to finish signing in", "a text the card files under a category");
  assert.equal(cause("ChatGPT did not confirm the selected workspace."), null, "nothing when the card already says it");
  assert.equal(cause("ChatGPT connector creation failed: PRIVATE_PAGE_TEXT"), "ChatGPT connector creation failed:", "ChatGPT's own form text stays out");
  assert.equal(cause("net::ERR_ABORTED loading 'https://auth.openai.com/authorize?state=SECRET&code=SECRET#x'"),
    "net::ERR_ABORTED loading 'https://auth.openai.com/authorize'", "an address keeps its host and path, never its query");
  assert.equal(cause("x".repeat(500)).length, 240);
  assert.equal(mcpConnectorFailureCause(null, { message: "" }), null);

  // The ownership observer's one message covers many checks; its error names the one that failed.
  const ownership = "MCP ownership metadata is unavailable or exceeded its bound.";
  const owned = (ownershipCause) => mcpConnectorFailureCause(Object.assign(new Error(ownership), { ownershipCause }),
    mcpConnectorCommandFailure(new Error(ownership)));
  assert.equal(mcpConnectorCommandFailure(Object.assign(new Error(ownership), { ownershipCause: "chatgpt:no_account" })).message,
    mcpConnectorCommandFailure(new Error(ownership)).message, "the card's words do not change");
  assert.equal(owned("chatgpt:not_json:text/html"), "ownership check chatgpt:not_json:text/html");
  assert.equal(owned("tunnels:load_failed:neterr_failed"), "ownership check tunnels:load_failed:neterr_failed");
  assert.equal(owned("chatgpt:Private Text"), null, "anything but the observer's own words stays out");
  assert.equal(owned(null), null, "an older error without a check says nothing more than before");

  // ChatGPT refused the account's sign-in (401): the person signs in again, so automatic setup waits
  // for them (verification_required) instead of failing again every few minutes.
  const { CHATGPT_SIGNED_OUT } = require("../electron/mcp-connector-setup.cjs");
  assert.deepEqual(mcpConnectorCommandFailure(Object.assign(new Error(CHATGPT_SIGNED_OUT), { ownershipCause: "chatgpt:signed_out" })),
    { code: "verification_required", message: CHATGPT_SIGNED_OUT });
  assert.equal(mcpConnectorFailureCause(Object.assign(new Error(CHATGPT_SIGNED_OUT), { ownershipCause: "chatgpt:signed_out" }),
    mcpConnectorCommandFailure(new Error(CHATGPT_SIGNED_OUT))), "ownership check chatgpt:signed_out");
});

// Live 2026-11-23: an owner's existing connector failed its identity check, and the account kept only
// "…identity is unverified…": the check that stopped it (identity:<reason>) was in the in-memory log,
// which rotated before anyone read it. The card and the account's saved error now name the check.
test("an unverified existing connector names the identity check that stopped it, in fixed words", () => {
  const UNVERIFIED = "Existing connector exact tunnel identity is unverified. Creation and connection were not attempted.";
  const setup = fs.readFileSync(path.join(__dirname, "../electron/mcp-connector-setup.cjs"), "utf8");
  // Every reason the page (unverifiedBecause) or the host (ownershipCause "identity:…") can give.
  const reasons = new Set();
  for (const [, args] of setup.matchAll(/unverifiedBecause\(([^)]*)\)/g)) {
    for (const [, reason] of args.matchAll(/'([a-z]+(?:-[a-z]+)*)'/g)) reasons.add(reason);
  }
  for (const [, reason] of setup.matchAll(/ownershipCause: "identity:([a-z-]+)"/g)) reasons.add(reason);
  assert.ok(reasons.has("no-card") && reasons.has("no-edit-control") && reasons.has("host-check"), [...reasons].join(","));

  const said = new Map();
  for (const reason of reasons) {
    const error = Object.assign(new Error(UNVERIFIED), { ownershipCause: `identity:${reason}` });
    const failure = mcpConnectorCommandFailure(error);
    assert.equal(failure.code, "connector_identity_unverified", reason);
    assert.ok(failure.message.startsWith(`${UNVERIFIED} `), `${reason}: ${failure.message}`);
    const words = failure.message.slice(UNVERIFIED.length + 1);
    assert.match(words, /^[A-Z][^<>{}]{10,120}\.$/, `${reason} has its own sentence`);
    assert.ok(!said.has(words), `${reason} and ${said.get(words)} read the same`);
    said.set(words, reason);
    assert.equal(mcpConnectorFailureCause(error, failure), `ownership check identity:${reason}`, "the log line is unchanged");
  }

  // Nothing else reaches the card: no cause, an unknown one, or another check's cause on this message.
  for (const ownershipCause of [undefined, null, "identity:PRIVATE TEXT", "identity:not-a-known-check", "chatgpt:no_account", "identity:"]) {
    assert.deepEqual(mcpConnectorCommandFailure(Object.assign(new Error(UNVERIFIED), { ownershipCause })),
      { code: "connector_identity_unverified", message: UNVERIFIED }, String(ownershipCause));
  }
  // Only this message takes the words: another known failure with an identity cause keeps its own.
  const ownership = "MCP ownership metadata is unavailable or exceeded its bound.";
  assert.equal(mcpConnectorCommandFailure(Object.assign(new Error(ownership), { ownershipCause: "identity:no-card" })).message, ownership);
});
