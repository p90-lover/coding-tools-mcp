"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const ts = require("typescript");
const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
const file = ts.createSourceFile("main.cjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let quitSource;
const listeners = [];
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "requestQuit") quitSource = node.getText(file);
  if (ts.isCallExpression(node) && /^app\.(on|once)$/.test(node.expression.getText(file))
    && node.arguments[0]?.text === "before-quit") listeners.push(node.arguments[1].getText(file));
  ts.forEachChild(node, visit);
}
visit(file);

function fixture({ active = null, browserActive = null, failCleanup = false, restoreFails = false, quitAnyway = false, registerShutdownFails = false, browserSaveFails = false } = {}) {
  const disposed = [];
  const chatHosts = [];
  const nativeStops = [];
  const quits = [];
  const order = [], recovered = [], goalSaves = [], accountSaves = [], settingsSaves = [], guards = [], relaunches = [];
  // Each flush of the components' process records, with the controllers disposed by then.
  const recordFlushes = [];
  const controller = name => ({ dispose() {
    disposed.push(name);
    if (failCleanup && name === "external") throw new Error("Owned process cleanup failed");
  } });
  const context = vm.createContext({
    shutdownInProgress: false, exitCommitted: false, quitting: false,
    runtimeStartupInFlight: null, codexBridgeConnectInFlight: null,
    // Goal changes are saved off the main thread; a quit waits for the last one.
    missionWorkflowRuntime: { goalsSaved: async () => { goalSaves.push(true); } },
    // So are Browser account changes (browser-accounts.cjs).
    browserAccounts: { saved: async () => { accountSaves.push(true); } },
    // And the settings (launcher-state.json, state.cjs).
    launcherStateStore: { saved: async () => { settingsSaves.push(true); } },
    runtimeHost: { currentOperation: () => active, restoreBridgeRoute: async () => {
      order.push("restore-route");
      if (restoreFails) throw new Error("Route restore failed");
    } },
    browserHost: { currentOperation: () => null, activeTraceId: browserActive, state: { status: "running" },
      persistSession: async () => { if (browserSaveFails) throw new Error("Browser save failed"); }, destroy() {} },
    runtimeSupervisor: { detach: async () => ({ status: "detached" }), shutdown: async () => { order.push("stop-runtime"); nativeStops.push("runtime"); } },
    headlessHost: { shutdown: async () => {} }, browserControl: { close: async () => {} },
    registerHost: { shutdown: async () => { order.push("stop-register"); if (registerShutdownFails) throw new Error("Register stop failed"); },
      recoverAfterCancelledQuit: async () => { recovered.push(context.quitting); } },
    stopCatalogVerificationMonitor() {}, updateController: { stopPeriodicChecks() {} }, autoInstaller: { stop() {} }, cpaUpdater: { stop() {} },
    stopBridgeWatchdog() {}, backendBundles: { stopWatching() {} },
    // The SSH hosts page's terminal is closed while AO still answers (ssh-connections.cjs closeAll).
    sshConnectionsService: { closeAll: async (reason) => { chatHosts.push(`close-ssh-${reason}`); } },
    agentOrchestratorUpstream: { stop: async () => { chatHosts.push("stop-ao"); }, endChatHosts: async () => { chatHosts.push("end-chat-hosts"); } },
    antigravityReauth: { stop() {} },
    // ProxyBridge Nova (provider-bootstrap.cjs) ends with a full quit, after everything that may use its gateway.
    stopProxyBridgeNova: async () => { chatHosts.push("stop-nova"); },
    // The docked ChatGPT desktop host (main.cjs `chatgptDesktop`) is shut down on every quit.
    chatgptDesktop: { shutdown: async () => { order.push("stop-chatgpt-desktop"); } },
    managedBootstrapController: controller("bootstrap"), originalUiController: controller("visuals"),
    // CPA's process record is saved off the main thread (managed-components.cjs); the quit waits for it.
    externalServicesController: { ...controller("external"), processRecordsSaved: async () => { recordFlushes.push([...disposed]); } },
    upstreamToolController: controller("upstream"),
    // requestQuit runs each shutdown step under quit-steps.cjs's deadline (main.cjs requires it).
    boundedQuitStep: require("../electron/quit-steps.cjs").boundedQuitStep,
    quitLogger: null, antigravityAuthBrowser: { closeAll() {} },
    // The forced-exit timer after app.quit() must never fire in a test.
    QUIT_EXIT_GRACE_MS: 0, setTimeout: () => ({ unref() {} }),
    // The bounded wait for a runtime startup (main.cjs delay): never the one that settles first here.
    QUIT_STARTUP_WAIT_MS: 30_000, delay: () => new Promise(() => {}),
    showMainWindow() {}, publishOperation() {}, app: { quit: () => quits.push(true), relaunch: () => relaunches.push(true) },
    dialog: { showMessageBox: async () => ({ response: quitAnyway ? 1 : 0 }) },
    mainWindow: { isDestroyed: () => false },
    // relaunch-guard.cjs, started through main.cjs's armRelaunchGuard: recorded with what had happened by then.
    armRelaunchGuard: () => guards.push({ quitsBefore: quits.length, exitCommitted: context.exitCommitted, steps: [...order] }),
  });
  const quit = vm.runInContext(`(${quitSource})`, context);
  let result;
  context.requestQuit = () => (result = quit());
  return { disposed, chatHosts, nativeStops, quits, order, recovered, goalSaves, accountSaves, settingsSaves, guards, relaunches, recordFlushes, browser: context.browserHost, quit, async beforeQuit() {
    let prevented = 0;
    for (const listener of listeners) vm.runInContext(`(${listener})`, context)({ preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1);
    return result;
  } };
}

test("rejected app quit does not dispose integrations before the active-operation guard", async () => {
  const f = fixture({ active: "mcp-setup" });
  const result = await f.beforeQuit();
  assert.equal(result.ok, false);
  assert.deepEqual(f.disposed, []);
  assert.deepEqual(f.nativeStops, []);
  assert.deepEqual(f.quits, []);
  assert.deepEqual(f.order, []);
});

test("a keep-bridge restart refuses a live browser turn, then closes once it ends despite a stale running status", async () => {
  const f = fixture({ browserActive: "live-turn" });
  const refused = await f.quit({ keepBridge: true });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /ChatGPT turn.*finish before quitting/);
  assert.deepEqual(f.disposed, []);
  assert.deepEqual(f.quits, []);

  f.browser.activeTraceId = null;
  assert.equal(f.browser.state.status, "running");
  assert.equal((await f.quit({ keepBridge: true })).ok, true, "the refused quit clears its guard so the update can be retried immediately");
  assert.equal(f.quits.length, 1);
});

// Seen 2026-10-28: "Update to v0.8.30" with a ChatGPT turn running only showed an error toast.
test("a quit or update with a live ChatGPT turn asks, and Quit anyway goes on", async () => {
  const cancelled = fixture({ browserActive: "live-turn" });
  const refused = await cancelled.quit();
  assert.equal(refused.ok, false);
  assert.match(refused.message, /ChatGPT turn.*finish before quitting/);
  assert.deepEqual(cancelled.disposed, []);
  assert.deepEqual(cancelled.quits, []);

  const accepted = fixture({ browserActive: "live-turn", quitAnyway: true });
  assert.equal((await accepted.quit()).ok, true);
  assert.equal(accepted.quits.length, 1);
});

// Seen 2026-10-28: chat hosts from three earlier runs, the oldest four days old, each with its agent.
test("a quit ends AO's chat hosts after AO stops, then Nova; a keep-bridge restart leaves them to be reattached", async () => {
  const quit = fixture();
  assert.equal((await quit.quit()).ok, true);
  // The SSH terminal goes first, while AO can still close it; stopping AO first would leave its
  // session running for the next app run to reap.
  assert.deepEqual(quit.chatHosts, ["close-ssh-quit", "stop-ao", "end-chat-hosts", "stop-nova"]);

  const restart = fixture();
  assert.equal((await restart.quit({ keepBridge: true })).ok, true);
  assert.deepEqual(restart.chatHosts, ["close-ssh-quit", "stop-ao"]);
});

// Seen 2026-11-02 14:21: an install script's keep-bridge quit ({ relaunch: false }) closed 0.8.50, then the
// script neither installed 0.8.51 nor started the app; nothing else did, and there was no app for 19 minutes.
test("a keep-bridge quit that leaves the restart to an installer arms a relaunch guard as it exits", async () => {
  const handover = fixture();
  assert.equal((await handover.quit({ keepBridge: true })).ok, true);
  assert.equal(handover.guards.length, 1, "nothing would start the app again if the installer never runs");
  const [guard] = handover.guards;
  assert.equal(guard.quitsBefore, 0, "armed before app.quit()");
  assert.equal(guard.exitCommitted, false, "armed at the last step a failure could still cancel");
  assert.ok(guard.steps.includes("stop-register"), "armed only after every stop step has run");

  // Electron restarts a keep-bridge restart itself; a plain quit means the user wants no app.
  const restart = fixture();
  assert.equal((await restart.quit({ keepBridge: true, relaunch: true })).ok, true);
  assert.deepEqual([restart.guards, restart.relaunches.length], [[], 1]);
  const quit = fixture();
  assert.equal((await quit.quit()).ok, true);
  assert.deepEqual(quit.guards, []);
  // A quit cancelled midway keeps this app running: no guard is left behind to start a second one.
  const cancelled = fixture({ registerShutdownFails: true });
  assert.equal((await cancelled.quit({ keepBridge: true })).ok, false);
  assert.deepEqual(cancelled.guards, []);
});

test("accepted app quit disposes each integration controller once", async () => {
  const f = fixture();
  const result = await f.beforeQuit();
  assert.equal(result.ok, true);
  assert.deepEqual(f.disposed, ["bootstrap", "visuals", "external", "upstream"]);
  assert.equal(f.quits.length, 1);
  assert.deepEqual(f.order, ["restore-route", "stop-runtime", "stop-register", "stop-chatgpt-desktop"]);
  assert.deepEqual(f.goalSaves, [true], "the last goal change is on disk before the app goes");
  assert.deepEqual(f.accountSaves, [true], "so is the last Browser account change");
  assert.deepEqual(f.settingsSaves, [true], "and the last settings change");
  assert.deepEqual(f.recordFlushes, [["bootstrap", "visuals", "external", "upstream"]],
    "component process records are flushed once, after every controller is disposed");
});

test("a keep-bridge restart flushes CPA's process record before the app goes", async () => {
  const f = fixture();
  assert.equal((await f.quit({ keepBridge: true, relaunch: true })).ok, true);
  assert.equal(f.recordFlushes.length, 1, "the next app adopts the CPA left running only if its record is on disk");
  assert.equal(f.quits.length, 1);
});

test("route restoration failure cancels quit unless the user chooses Quit anyway", async () => {
  const cancelled = fixture({ restoreFails: true });
  assert.equal((await cancelled.quit()).ok, false);
  assert.deepEqual(cancelled.order, ["restore-route"]);
  assert.deepEqual(cancelled.quits, []);

  const accepted = fixture({ restoreFails: true, quitAnyway: true });
  assert.equal((await accepted.quit()).ok, true);
  assert.deepEqual(accepted.order, ["restore-route", "stop-runtime", "stop-register", "stop-chatgpt-desktop"]);
  assert.equal(accepted.quits.length, 1);
});

test("cancelled quits recover Register only after the main quitting flag clears", async () => {
  for (const options of [{ registerShutdownFails: true }, { browserSaveFails: true }]) {
    const f = fixture(options), result = await f.quit();
    assert.equal(result.ok, false); assert.deepEqual(f.quits, []);
    assert.deepEqual(f.recovered, [false]); assert.ok(f.order.includes("stop-register"));
  }
  const successful = fixture(); await successful.quit(); assert.deepEqual(successful.recovered, []);
});

test("module cleanup failure leaves the native bridge running and refuses exit", async () => {
  const f = fixture({ failCleanup: true });
  const result = await f.quit();
  assert.equal(result.ok, false);
  assert.match(result.message, /Owned process cleanup failed/);
  assert.deepEqual(f.nativeStops, []);
  assert.deepEqual(f.quits, []);
});
