const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const { resolve } = require("node:path");
const {
  browserKeyActionForInput,
  browserViewVisible,
  constrainBrowserBounds,
  navigateBrowser,
  readBrowserNavigationState,
  scaleBrowserBounds,
  shellZoomActionForInput,
} = require("../electron/browser-state.cjs");
const {
  allowedAuthUrl,
  signOutUrl,
  BrowserHost,
  IDLE_BROWSER_URL,
  isChatGptCloudflareChallengeResponse,
  isCloudflareCheckPage,
  isTemporaryChatUrl,
  loadCommittedBrowserSurface,
  MANUAL_COMPACTION_SUBMIT_TIMEOUT_MS,
  MANUAL_SUBMIT_TIMEOUT_MS,
  navigationErrorForLog,
  navigationOriginForLog,
  waitForConnectorVerification,
  waitForManualOperation,
} = require("../electron/browser-host.cjs");
const { BrowserHost: StandaloneBrowserHost, loadCommittedBrowserSurface: loadStandaloneBrowserSurface } = require("../../runtime-web/launcher/electron/browser-host.cjs");
const SAVED_CONVERSATION_ID = "0f8e2a5c-6b1d-4c3e-9a7b-1d2e3f4a5b6c";

test("manual prompt handoff keeps ordinary turns at thirty seconds and compaction at two minutes", () => {
  assert.equal(MANUAL_SUBMIT_TIMEOUT_MS, 30_000);
  assert.equal(MANUAL_COMPACTION_SUBMIT_TIMEOUT_MS, 120_000);
});

test("Electron and Bun agree on the exact launcher idle surface", () => {
  const clientSource = fs.readFileSync(
    resolve(__dirname, "../../runtime-web/src/launcher-browser-host.ts"),
    "utf8",
  );
  assert.ok(clientSource.includes(
    `export const LAUNCHER_BROWSER_IDLE_URL = ${JSON.stringify(IDLE_BROWSER_URL)};`,
  ));
});

test("descriptor publishes native surface identities without inspecting renderers or Zero Risk tabs", async () => {
  const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "browser-targets-"));
  const queried = [];
  const contents = id => ({
    isDestroyed: () => false,
    getOrCreateDevToolsTargetId: () => { queried.push(id); return id; },
    executeJavaScript: () => { throw new Error("Descriptor must not inspect renderer content"); },
  });
  const automatic = { surfaceId: "a".repeat(32), interactionMode: "automatic", view: { webContents: contents("auto-target") } };
  const manual = { surfaceId: null, interactionMode: "manual", view: { webContents: contents("manual-target") } };
  const fixture = {
    surfaceId: "h".repeat(32), view: { webContents: contents("home-target") },
    turnTabs: new Map([["automatic", automatic], ["manual", manual]]),
    getBrowserInteractionMode: () => "automatic", profile: "production", cdpPort: 40000,
    partition: "persist:codex-web-gpt-chatgpt", control: {}, helper: {},
    descriptorPath: require("node:path").join(dir, "descriptor.json"),
  };
  const write = () => BrowserHost.prototype.writeDescriptor.call(fixture);
  try {
    // Written off the main thread: no synchronous disk call while the write is asked for or runs.
    const synchronous = [];
    const watched = ["openSync", "writeFileSync", "writeSync", "renameSync", "fsyncSync", "mkdirSync", "rmSync"];
    const originals = Object.fromEntries(watched.map(name => [name, fs[name]]));
    for (const name of watched) fs[name] = (...args) => { synchronous.push(name); return originals[name](...args); };
    try { await write(); } finally { Object.assign(fs, originals); }
    assert.deepEqual(synchronous, []);
    const descriptor = JSON.parse(fs.readFileSync(fixture.descriptorPath, "utf8"));
    assert.equal(descriptor.version, 3);
    assert.deepEqual(descriptor.surfaceTargets, { [fixture.surfaceId]: "home-target", [automatic.surfaceId]: "auto-target" });
    assert.deepEqual(queried, ["home-target", "auto-target"]);
    fixture.getBrowserInteractionMode = () => "manual";
    await write();
    assert.deepEqual(JSON.parse(fs.readFileSync(fixture.descriptorPath, "utf8")).surfaceTargets, {});
    assert.deepEqual(queried, ["home-target", "auto-target"]);
    // Nothing the bridge reads changed (a tab was selected): no disk write at all.
    const written = fs.readFileSync(fixture.descriptorPath, "utf8");
    fs.rmSync(fixture.descriptorPath);
    await write();
    assert.equal(fs.existsSync(fixture.descriptorPath), false);
    // A change is written, and a host that removed its descriptor writes it again.
    fixture.getBrowserInteractionMode = () => "automatic";
    await write();
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(fixture.descriptorPath, "utf8")).surfaceTargets).length, 2);
    fixture.window = { off() {} };
    fixture.shellZoomShortcutBindings = new Map();
    fs.writeFileSync(fixture.descriptorPath, written.replace(/"pid": \d+/, `"pid": ${process.pid}`));
    try { BrowserHost.prototype.destroy.call(fixture); } catch {}
    fixture.getBrowserInteractionMode = () => "manual";
    await write();
    assert.equal(fs.existsSync(fixture.descriptorPath), true);
    // A write that destroy() overtakes does not bring the closed browser's descriptor back.
    fixture.getBrowserInteractionMode = () => "automatic";
    const overtaken = write();
    try { BrowserHost.prototype.destroy.call(fixture); } catch {}
    await overtaken;
    assert.equal(fs.existsSync(fixture.descriptorPath), false);
    // The caller that reads it straight back gets it written before the call returns.
    BrowserHost.prototype.writeDescriptor.call(fixture, { now: true });
    assert.equal(JSON.parse(fs.readFileSync(fixture.descriptorPath, "utf8")).version, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("primary browser bootstrap accepts only the exact committed idle document", async t => {
  for (const [name, load] of [["desktop", loadCommittedBrowserSurface], ["standalone", loadStandaloneBrowserSurface]]) {
    await t.test(name, async () => {
      const calls = [];
      const contents = new EventEmitter();
      let currentUrl = "about:blank";
      contents.isDestroyed = () => false;
      contents.getURL = () => currentUrl;
      contents.stop = () => calls.push("stop");
      contents.loadURL = async (url) => {
        calls.push(["load", url]);
        queueMicrotask(() => contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", url, true));
        currentUrl = url;
      };

      await load(contents, IDLE_BROWSER_URL, 50);

      assert.deepEqual(calls, [["load", IDLE_BROWSER_URL]]);
      for (const event of ["did-stop-loading", "did-finish-load", "did-fail-load", "render-process-gone", "destroyed"]) {
        assert.equal(contents.listenerCount(event), 0);
      }
    });
  }
});

test("primary browser bootstrap rejects its own aborted reload after stale stop events", async t => {
  for (const [name, load] of [["desktop", loadCommittedBrowserSurface], ["standalone", loadStandaloneBrowserSurface]]) {
    await t.test(name, async () => {
      const contents = new EventEmitter();
      contents.isDestroyed = () => false;
      contents.getURL = () => IDLE_BROWSER_URL;
      contents.stop = () => {};
      contents.loadURL = url => new Promise((_resolve, reject) => {
        queueMicrotask(() => {
          contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", url, true);
          contents.emit("did-stop-loading");
          reject(new Error("current navigation aborted"));
        });
      });

      await assert.rejects(load(contents, IDLE_BROWSER_URL, 50), /current navigation aborted/);
      for (const event of ["did-stop-loading", "did-finish-load", "did-fail-load", "render-process-gone", "destroyed"]) {
        assert.equal(contents.listenerCount(event), 0);
      }
    });
  }
});

test("primary browser bootstrap fails closed on navigation, renderer, and timeout boundaries", async () => {
  const keepTestAlive = setTimeout(() => {}, 100);
  try {
    const failureCases = [
      {
        error: new Error("net::ERR_ABORTED"),
        expected: /ERR_ABORTED/,
      },
      {
        event: ["did-fail-load", {}, -2, "ERR_FAILED", IDLE_BROWSER_URL, true],
        expected: /idle document failed: ERR_FAILED \(-2\)/,
      },
      {
        event: ["render-process-gone", {}, { reason: "crashed", exitCode: -2147483645 }],
        expected: /renderer stopped during idle document bootstrap: crashed/,
      },
    ];
    for (const load of [loadCommittedBrowserSurface, loadStandaloneBrowserSurface]) {
      for (const failure of failureCases) {
        const contents = new EventEmitter();
        contents.isDestroyed = () => false;
        contents.getURL = () => "about:blank";
        contents.stop = () => {};
        contents.loadURL = () => {
          if (failure.error) return Promise.reject(failure.error);
          queueMicrotask(() => contents.emit(...failure.event));
          return new Promise(() => {});
        };
        await assert.rejects(load(contents, IDLE_BROWSER_URL, 50), failure.expected);
      }

      const stalled = new EventEmitter();
      const calls = [];
      stalled.isDestroyed = () => false;
      stalled.getURL = () => "about:blank";
      stalled.stop = () => calls.push("stop");
      stalled.loadURL = () => new Promise(() => {});
      await assert.rejects(
        load(stalled, IDLE_BROWSER_URL, 5),
        /idle document did not commit within 5ms/,
      );
      assert.deepEqual(calls, ["stop"]);
    }
  } finally {
    clearTimeout(keepTestAlive);
  }
});

function manualTabNavigationFixture(remoteError, useSavedChats = true) {
  const calls = [];
  const logs = [];
  const terminal = [];
  let currentUrl = "about:blank";
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.getURL = () => currentUrl;
  contents.stop = () => calls.push("stop");
  contents.loadURL = async (url) => {
    calls.push(["load", url]);
    if (url === IDLE_BROWSER_URL) {
      currentUrl = url;
      return;
    }
    throw remoteError;
  };
  const tab = {
    id: "manual-edit-retry",
    traceId: "trace-edit-retry",
    manualState: "awaiting-user",
    view: { webContents: contents },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    getUseSavedChats: () => useSavedChats,
    turnTabs: new Map([[tab.id, tab]]),
    logger: {
      info: (event, detail) => logs.push(["info", event, detail]),
      error: (event, detail) => logs.push(["error", event, detail]),
    },
    signalManualTerminal(_tab, status) { terminal.push(status); },
    removeTurnTab(removed) { this.turnTabs.delete(removed.id); },
  });
  return { calls, fixture, logs, tab, terminal };
}

for (const useSavedChats of [true, false]) test(`manual edit retry survives Electron superseding the ChatGPT navigation (saved=${useSavedChats})`, async () => {
  const target = useSavedChats ? "https://chatgpt.com/" : "https://chatgpt.com/?temporary-chat=true";
  const observed = manualTabNavigationFixture(
    new Error(`ERR_ABORTED (-3) loading '${target}'`),
    useSavedChats,
  );

  await observed.fixture.initializeManualTurnTab(observed.tab);

  // The Zero Risk tab opens the same kind of chat as Automatic turns: the user mentions the
  // connector there too, and Temporary Chat refuses it.
  assert.deepEqual(observed.calls, [
    ["load", IDLE_BROWSER_URL],
    ["load", target],
  ]);
  assert.equal(observed.fixture.turnTabs.has(observed.tab.id), true);
  assert.deepEqual(observed.terminal, []);
  assert.equal(observed.logs.some(([, event]) => event === "browser.manual_tab_navigation_superseded"), true);
});

test("manual ChatGPT navigation still fails closed on a real load failure", async () => {
  const failure = new Error("ERR_FAILED (-2) loading 'https://chatgpt.com/?temporary-chat=true'");
  failure.code = "ERR_FAILED";
  const observed = manualTabNavigationFixture(failure);

  await observed.fixture.initializeManualTurnTab(observed.tab);

  assert.equal(observed.fixture.turnTabs.has(observed.tab.id), false);
  assert.deepEqual(observed.terminal, ["failed"]);
  assert.equal(observed.logs.some(([, event]) => event === "browser.manual_tab_navigation_failed"), true);
});

test("primary browser initialization primes native bounds then parks before loading and ownership", async () => {
  const calls = [];
  let currentUrl = "about:blank";
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.getURL = () => currentUrl;
  contents.stop = () => calls.push("stop");
  contents.loadURL = async (url) => {
    calls.push(["load", url]);
    currentUrl = url;
  };
  const hiddenBounds = { x: 1121, y: 721, width: 1120, height: 720 };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: {
      setBounds: bounds => calls.push(["bounds", bounds]),
      setVisible: visible => calls.push(["visible", visible]),
      webContents: contents,
    },
    hiddenTurnBounds: () => hiddenBounds,
    markOwnedSurface: async () => calls.push("owned"),
    syncViewVisibility: () => calls.push("sync"),
    writeDescriptor: () => calls.push("descriptor"),
    logger: { info: (event, detail) => calls.push([event, detail]) },
  });

  await BrowserHost.prototype.initializePrimaryView.call(fixture);

  assert.deepEqual(calls, [
    ["bounds", { ...hiddenBounds, x: 0, y: 0 }],
    ["visible", true],
    ["bounds", hiddenBounds],
    ["load", IDLE_BROWSER_URL],
    "owned",
    "sync",
    "descriptor",
    ["browser.initialized", { url: IDLE_BROWSER_URL }],
  ]);
});

test("new background account home pages have a native viewport before any document loads", async t => {
  for (const [variant, Host] of [["desktop", BrowserHost], ["standalone", StandaloneBrowserHost]]) {
    await t.test(variant, async () => {
      const hidden = { x: 1201, y: 801, width: 1200, height: 800 };
      let viewport = { width: 0, height: 0 }, bounds, visible = false, url = "about:blank", loads = 0;
      const contents = new EventEmitter();
      contents.isDestroyed = () => false;
      contents.getURL = () => url;
      contents.stop = () => {};
      contents.enableDeviceEmulation = () => assert.fail("home bootstrap must use native bounds");
      contents.loadURL = async target => {
        assert.ok(viewport.width > 0 && viewport.height > 0, "an offscreen-first home kept a 0x0 renderer even while animation frames ran");
        assert.deepEqual(bounds, hidden, "park the view before loading any page, including account content");
        assert.equal(visible, true);
        url = target; loads++;
      };
      const fixture = Object.assign(Object.create(Host.prototype), {
        view: { webContents: contents, setVisible: value => { visible = value; }, setBounds: value => {
          bounds = value;
          // Observed in real Electron: initial in-window bounds establish the renderer size;
          // first placing the new view outside its hidden parent leaves that size at zero.
          if (value.x === 0 && value.y === 0) viewport = { width: value.width, height: value.height };
        } },
        hiddenTurnBounds: () => hidden, syncViewVisibility() {}, markOwnedSurface: async () => {},
        writeDescriptor() {}, logger: { info() {} },
      });
      await fixture.initializePrimaryView();
      assert.equal(loads, 1);
      assert.deepEqual(viewport, { width: 1200, height: 800 });
    });
  }
});

test("a new turn tab that misses its first idle-document window is retried instead of failing the turn", async t => {
  // Seen live: "Browser idle document did not commit within 10000ms" failed a Web GPT turn as
  // browser_page while the machine was busy; turn tabs had one window, the primary view several.
  const { loadIdleSurfaceWithRetries } = require("../electron/browser-host.cjs");
  const keepAlive = setTimeout(() => {}, 100);
  t.after(() => clearTimeout(keepAlive));
  let currentUrl = "about:blank";
  let loads = 0;
  const retries = [];
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.getURL = () => currentUrl;
  contents.stop = () => queueMicrotask(() => contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", IDLE_BROWSER_URL, true));
  contents.loadURL = (url) => {
    loads += 1;
    if (loads === 1) return new Promise(() => {});
    return new Promise(resolve => queueMicrotask(() => {
      currentUrl = url;
      contents.emit("did-finish-load");
      resolve();
    }));
  };
  await loadIdleSurfaceWithRetries(contents, [5, 50], (attempt, timeoutMs) => retries.push([attempt, timeoutMs]));
  assert.equal(currentUrl, IDLE_BROWSER_URL);
  assert.deepEqual(retries, [[1, 5]]);
  // Every window missed: the last timeout is the turn's error.
  const stuck = new EventEmitter();
  stuck.isDestroyed = () => false;
  stuck.getURL = () => "about:blank";
  stuck.stop = () => {};
  stuck.loadURL = () => new Promise(() => {});
  await assert.rejects(loadIdleSurfaceWithRetries(stuck, [5, 10]), /did not commit within 10ms/);
});

test("a primary view that misses its first idle-document window is retried, then owns its descriptor", async () => {
  // Seen live: on a busy machine every start missed the 10 s window; the timeout stopped the load,
  // nothing retried it, and the launcher never wrote its ownership descriptor.
  const calls = [];
  let currentUrl = "about:blank";
  let loads = 0;
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.getURL = () => currentUrl;
  contents.stop = () => calls.push("stop");
  contents.loadURL = (url) => {
    loads += 1;
    calls.push(["load", loads]);
    if (loads === 1) return new Promise(() => {}); // never commits: the first window times out
    currentUrl = url;
    return Promise.resolve();
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    bootstrapAttemptsMs: [5, 50],
    view: { setBounds() {}, setVisible() {}, webContents: contents },
    hiddenTurnBounds: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    markOwnedSurface: async () => calls.push("owned"),
    syncViewVisibility: () => {},
    writeDescriptor: () => calls.push("descriptor"),
    logger: { info: (event) => calls.push(event), warn: (event, detail) => calls.push([event, detail]) },
  });

  await BrowserHost.prototype.initializePrimaryView.call(fixture);

  assert.deepEqual(calls, [
    ["load", 1], "stop", ["browser.initialization_retry", { attempt: 1, timeoutMs: 5 }],
    ["load", 2], "owned", "descriptor", "browser.initialized",
  ]);

  // A real load failure is not retried.
  const failing = new EventEmitter();
  failing.isDestroyed = () => false;
  failing.getURL = () => "about:blank";
  failing.stop = () => {};
  failing.loadURL = () => Promise.reject(new Error("net::ERR_FAILED"));
  const broken = Object.assign(Object.create(BrowserHost.prototype), {
    bootstrapAttemptsMs: [5, 50],
    view: { setBounds() {}, setVisible() {}, webContents: failing },
    hiddenTurnBounds: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    syncViewVisibility: () => {},
    logger: { info() {}, warn: () => { throw new Error("must not retry"); } },
  });
  await assert.rejects(BrowserHost.prototype.initializePrimaryView.call(broken), /ERR_FAILED/);
});

test("authentication diagnostics retain only origin and non-sensitive error metadata", () => {
  assert.equal(
    navigationOriginForLog("https://accounts.google.com/o/oauth2/v2/auth?state=secret&login_hint=user@example.com"),
    "https://accounts.google.com",
  );
  assert.equal(navigationOriginForLog("not a URL with user@example.com"), "invalid-url");
  assert.deepEqual(
    navigationErrorForLog(Object.assign(new Error("loading https://chatgpt.com/c/private"), { code: "ERR_ABORTED" })),
    { errorType: "Error", errorCode: "ERR_ABORTED" },
  );
});

test("only an explicit Cloudflare challenge on a ChatGPT backend response triggers recovery", () => {
  assert.equal(isChatGptCloudflareChallengeResponse({
    statusCode: 403,
    url: "https://chatgpt.com/backend-api/subscriptions",
    responseHeaders: {
      "Cf-Mitigated": ["challenge"],
      "Content-Type": ["text/html; charset=UTF-8"],
    },
  }), true);
  assert.equal(isChatGptCloudflareChallengeResponse({
    statusCode: 403,
    url: "https://chatgpt.com/backend-api/subscriptions",
    responseHeaders: { "Content-Type": ["application/json"] },
  }), false);
  assert.equal(isChatGptCloudflareChallengeResponse({
    statusCode: 403,
    url: "https://example.com/backend-api/subscriptions",
    responseHeaders: { "cf-mitigated": ["challenge"] },
  }), false);
});

test("the idle home browser performs one bounded reload for a Cloudflare challenge burst", async () => {
  const calls = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map(),
    manualOperation: null,
    cloudflareChallengeRecovery: null,
    cloudflareChallengeRecoveryArmed: true,
    cloudflareChallengeRecoveryDelayMs: 0,
    cloudflareChallengeRecoverySettleMs: 0,
    view: {
      webContents: {
        id: 42,
        getURL: () => "https://chatgpt.com/?temporary-chat=true",
        isDestroyed: () => false,
        loadURL: async (url) => calls.push(["loadURL", url]),
      },
    },
    logger: {
      info: (event, detail) => calls.push(["info", event, detail]),
      warn: (event, detail) => calls.push(["warn", event, detail]),
      error: (event, detail) => calls.push(["error", event, detail]),
    },
    setState: (patch) => calls.push(["setState", patch]),
    probeAuthentication: async () => calls.push(["probeAuthentication"]),
  });
  const challenge = {
    statusCode: 403,
    url: "https://chatgpt.com/backend-api/subscriptions",
    webContentsId: 42,
    responseHeaders: { "cf-mitigated": ["challenge"] },
  };

  assert.equal(BrowserHost.prototype.handleChatGptBackendResponse.call(fixture, challenge), true);
  assert.equal(BrowserHost.prototype.handleChatGptBackendResponse.call(fixture, challenge), true);
  await fixture.cloudflareChallengeRecovery;

  assert.deepEqual(calls.filter(([name]) => name === "loadURL"), [
    ["loadURL", "https://chatgpt.com/?temporary-chat=true"],
  ]);
  assert.equal(fixture.cloudflareChallengeRecoveryArmed, false);

  BrowserHost.prototype.handleChatGptBackendResponse.call(fixture, {
    statusCode: 200,
    url: "https://chatgpt.com/backend-api/subscriptions",
    webContentsId: 42,
    responseHeaders: { "content-type": ["application/json"] },
  });
  assert.equal(fixture.cloudflareChallengeRecoveryArmed, false, "an unrelated healthy response must not rearm a reload loop");
  BrowserHost.prototype.handleChatGptBackendResponse.call(fixture, challenge);
  await fixture.cloudflareChallengeRecovery;
  assert.equal(calls.filter(([name]) => name === "loadURL").length, 1);
});

function createContents() {
  const calls = [];
  let zoomFactor = 1;
  const history = {
    canGoBack: () => true,
    canGoForward: () => false,
    goBack: () => calls.push("back"),
    goForward: () => calls.push("forward"),
  };
  const webContents = {
    navigationHistory: history,
    getURL: () => "https://chatgpt.com/?temporary-chat=true",
    getTitle: () => "ChatGPT",
    isDestroyed: () => false,
    isLoading: () => false,
    focus: () => calls.push("focus"),
    getZoomFactor: () => zoomFactor,
    reload: () => calls.push("reload"),
    setZoomFactor: (next) => {
      zoomFactor = next;
      calls.push(["zoom", next]);
    },
  };
  return { calls, webContents };
}

test("browser surface visibility requires both requested and active state", () => {
  assert.equal(browserViewVisible(false, false, false), false);
  assert.equal(browserViewVisible(true, false, true), false);
  assert.equal(browserViewVisible(false, true, true), false);
  assert.equal(browserViewVisible(true, true, false), false);
  assert.equal(browserViewVisible(true, true, true), true);
});

test("descriptor-owned home surface stays drawable offscreen and is restored when Browser returns", () => {
  const calls = [];
  const hiddenBounds = { x: 1201, y: 801, width: 1200, height: 800 };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    window: {
      isVisible: () => true,
      isMinimized: () => false,
    },
    visible: false,
    surfaceActive: false,
    boundsReady: true,
    bounds: { x: 200, y: 100, width: 900, height: 650 },
    hiddenTurnBounds: () => hiddenBounds,
    view: {
      setBounds: bounds => calls.push(["bounds", bounds]),
      setVisible: visible => calls.push(["visible", visible]),
    },
    authView: null,
    turnTabs: new Map(),
    selectedTurnTab: () => null,
  });

  BrowserHost.prototype.syncViewVisibility.call(fixture);
  assert.deepEqual(calls, [["bounds", hiddenBounds], ["visible", true]]);

  calls.length = 0;
  fixture.surfaceActive = true;
  fixture.visible = true;
  BrowserHost.prototype.syncViewVisibility.call(fixture);
  assert.deepEqual(calls, [
    ["bounds", fixture.bounds],
    ["visible", true],
  ]);
});

test("smoke preserves an already-hydrated Temporary Chat page", () => {
  assert.equal(isTemporaryChatUrl("https://chatgpt.com/?temporary-chat=true"), true);
  assert.equal(isTemporaryChatUrl("https://chatgpt.com/?temporary-chat=false"), false);
  assert.equal(isTemporaryChatUrl("https://chatgpt.com/c/abc?temporary-chat=true"), false);
  assert.equal(isTemporaryChatUrl("not a url"), false);
});

test("session inspection delegates navigation and capability detection to the shared browser helper", async () => {
  const calls = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    helper: { executable: "/runtime/electron", script: "/runtime/browser-helper.cjs" },
    descriptorPath: "/runtime/launcher-browser.json",
    getConnectorName: () => "Codex Native2",
    logger: { info() {} },
    view: { webContents: { getURL: () => "https://chatgpt.com/" } },
    refreshChatGptHomeDocument: async () => calls.push({ operation: "refresh" }),
    runBrowserHelperOperation: async options => {
      calls.push(options);
      return {
        type: "result",
        value: {
          authenticated: true,
          newChat: true,
          url: "https://chatgpt.com/?temporary-chat=true",
          solAvailable: true,
          extraHighAvailable: true,
          proAvailable: true,
        },
      };
    },
  });

  const inspected = await BrowserHost.prototype.runSessionInspection.call(fixture, true);

  assert.deepEqual(inspected, {
    authenticated: true,
    newChat: true,
    url: "https://chatgpt.com/?temporary-chat=true",
    solAvailable: true,
    extraHighAvailable: true,
    proAvailable: true,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].operation, "refresh");
  assert.equal(calls[1].operation, "inspect");
  assert.equal(calls[1].appName, "Codex Native2");
  assert.deepEqual(calls[1].payload, { detectCapabilities: true });
});

test("session inspection fails closed on incomplete shared-helper capability evidence", async () => {
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    helper: {},
    descriptorPath: "/runtime/launcher-browser.json",
    getConnectorName: () => "Codex Native",
    logger: { info() {} },
    view: { webContents: { getURL: () => "https://chatgpt.com/?temporary-chat=true" } },
    refreshChatGptHomeDocument: async () => {},
    runBrowserHelperOperation: async () => ({
      type: "result",
      value: { authenticated: true, newChat: true, url: "https://chatgpt.com/?temporary-chat=true" },
    }),
  });
  await assert.rejects(
    BrowserHost.prototype.runSessionInspection.call(fixture, true),
    /incomplete ChatGPT capability evidence/,
  );
});

test("session inspection rejects missing, false, and non-boolean new-chat helper evidence", async () => {
  for (const newChat of [undefined, false, "true"]) {
    const fixture = Object.assign(Object.create(BrowserHost.prototype), {
      helper: {},
      descriptorPath: "/runtime/launcher-browser.json",
      getConnectorName: () => "Codex Native",
      logger: { info() {} },
      view: { webContents: { getURL: () => "https://chatgpt.com/?temporary-chat=true" } },
      runBrowserHelperOperation: async () => ({
        type: "result",
        value: { authenticated: true, temporary: true, newChat, url: "https://chatgpt.com/?temporary-chat=true" },
      }),
    });
    await assert.rejects(
      BrowserHost.prototype.runSessionInspection.call(fixture, false),
      /invalid ChatGPT session evidence/,
    );
  }
});

test("browser surface reactivation preserves its last measured bounds", () => {
  const visibility = [];
  const fixture = {
    surfaceActive: true,
    boundsReady: true,
    syncViewVisibility() {
      visibility.push({ active: this.surfaceActive, boundsReady: this.boundsReady });
    },
    setState() {},
    snapshot() {
      return { surfaceActive: this.surfaceActive, boundsReady: this.boundsReady };
    },
  };

  BrowserHost.prototype.setSurfaceActive.call(fixture, false);
  BrowserHost.prototype.setSurfaceActive.call(fixture, true);

  assert.deepEqual(visibility, [
    { active: false, boundsReady: true },
    { active: true, boundsReady: true },
  ]);
  assert.equal(fixture.boundsReady, true);
});

test("hidden turn tabs receive an explicit renderer viewport before moving offscreen", () => {
  const events = [];
  const tab = {
    id: "tab-hidden-viewport",
    status: "running",
    rendererReady: true,
    deviceEmulationViewport: null,
    deviceEmulationDirty: true,
    view: {
      setBounds: bounds => events.push(["bounds", bounds]),
      setVisible: visible => events.push(["visible", visible]),
      webContents: {
        enableDeviceEmulation: options => events.push(["emulate", options]),
        disableDeviceEmulation: () => events.push(["disable-emulation"]),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    visible: false,
    surfaceActive: false,
    boundsReady: false,
    bounds: { x: 0, y: 0, width: 1, height: 1 },
    selectedTabId: tab.id,
    turnTabs: new Map([[tab.id, tab]]),
    authView: null,
    window: {
      getContentSize: () => [1120, 720],
      isMinimized: () => false,
      isVisible: () => true,
    },
    view: {
      setBounds: bounds => events.push(["home-bounds", bounds]),
      setVisible: visible => events.push(["home-visible", visible]),
    },
  });

  BrowserHost.prototype.syncViewVisibility.call(fixture);

  assert.deepEqual(events, [
    ["home-bounds", { x: 1121, y: 721, width: 1120, height: 720 }],
    ["home-visible", true],
    ["emulate", {
      screenPosition: "desktop",
      screenSize: { width: 1120, height: 720 },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize: { width: 1120, height: 720 },
      scale: 1,
    }],
    ["bounds", { x: 1121, y: 721, width: 1120, height: 720 }],
    ["visible", true],
  ]);
  assert.deepEqual(tab.deviceEmulationViewport, { width: 1120, height: 720 });
  assert.equal(tab.deviceEmulationDirty, false);
});

test("turn tabs use the hidden viewport when the launcher window is hidden", () => {
  const events = [];
  const tab = {
    id: "tab-hidden-window",
    status: "running",
    rendererReady: true,
    deviceEmulationViewport: null,
    deviceEmulationDirty: true,
    view: {
      setBounds: bounds => events.push(["bounds", bounds]),
      setVisible: visible => events.push(["visible", visible]),
      webContents: {
        enableDeviceEmulation: options => events.push(["emulate", options]),
        disableDeviceEmulation: () => events.push(["disable-emulation"]),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    visible: true,
    surfaceActive: true,
    boundsReady: true,
    bounds: { x: 280, y: 64, width: 840, height: 656 },
    selectedTabId: tab.id,
    turnTabs: new Map([[tab.id, tab]]),
    authView: null,
    window: {
      getContentSize: () => [1120, 720],
      isMinimized: () => false,
      isVisible: () => false,
    },
    view: {
      setBounds: bounds => events.push(["home-bounds", bounds]),
      setVisible: visible => events.push(["home-visible", visible]),
    },
  });

  BrowserHost.prototype.syncViewVisibility.call(fixture);

  assert.deepEqual(events, [
    ["home-bounds", { x: 1121, y: 721, width: 1120, height: 720 }],
    ["home-visible", true],
    ["emulate", {
      screenPosition: "desktop",
      screenSize: { width: 1120, height: 720 },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize: { width: 1120, height: 720 },
      scale: 1,
    }],
    ["bounds", { x: 1121, y: 721, width: 1120, height: 720 }],
    ["visible", true],
  ]);
  assert.deepEqual(tab.deviceEmulationViewport, { width: 1120, height: 720 });
});

test("new turn tabs defer device emulation until their renderer finishes loading", () => {
  const events = [];
  const tab = {
    id: "tab-loading-viewport",
    status: "running",
    rendererReady: false,
    deviceEmulationViewport: null,
    deviceEmulationDirty: true,
    view: {
      setBounds: bounds => events.push(["bounds", bounds]),
      setVisible: visible => events.push(["visible", visible]),
      webContents: {
        enableDeviceEmulation: () => assert.fail("emulation started before did-finish-load"),
        disableDeviceEmulation: () => assert.fail("emulation cleared before did-finish-load"),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    window: {
      getContentSize: () => [1120, 720],
      isMinimized: () => false,
      isVisible: () => true,
    },
  });

  BrowserHost.prototype.presentTurnView.call(fixture, tab, false);

  assert.deepEqual(events, [
    ["bounds", { x: 1121, y: 721, width: 1120, height: 720 }],
    ["visible", true],
  ]);
  assert.equal(tab.deviceEmulationViewport, null);
  assert.equal(tab.deviceEmulationDirty, true);
});

test("a hidden automatic turn tab holds its animations still and gets them back when shown", async () => {
  const css = [], removed = [], listeners = {};
  let keys = 0;
  const contents = {
    isDestroyed: () => false,
    insertCSS: async (text, options) => { css.push([text, options?.cssOrigin]); return `key-${++keys}`; },
    removeInsertedCSS: async key => { removed.push(key); },
    on: (event, listener) => { listeners[event] = listener; },
    enableDeviceEmulation: () => {}, disableDeviceEmulation: () => {},
  };
  const tab = { id: "tab-still", status: "running", rendererReady: false, view: { setBounds: () => {}, setVisible: () => {}, webContents: contents } };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    window: { getContentSize: () => [800, 600], isMinimized: () => false, isVisible: () => true },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));

  fixture.presentTurnView(tab, false);
  fixture.presentTurnView(tab, false);
  assert.equal(css.length, 1, "held once, not on every sync");
  assert.match(css[0][0], /animation-duration: 0s !important/);
  assert.doesNotMatch(css[0][0], /animation:\s*none|opacity/, "animations end in their end state; the turn reads final opacity");
  assert.equal(css[0][1], "user");

  listeners["dom-ready"]();
  assert.equal(css.length, 2, "a new document is held again");

  fixture.presentTurnView(tab, true);
  await settle();
  assert.deepEqual(removed, ["key-2"], "shown to the person: its animations run again");
  listeners["dom-ready"]();
  assert.equal(css.length, 2, "a shown tab's next document is not held");

  const manualCss = [];
  const manual = { interactionMode: "manual", status: "running", view: { setBounds: () => {}, setVisible: () => {},
    webContents: { ...contents, insertCSS: async text => { manualCss.push(text); return "k"; } } } };
  fixture.hiddenTurnBounds = () => ({ x: 900, y: 700, width: 800, height: 600 });
  fixture.presentTurnView(manual, false);
  assert.deepEqual(manualCss, [], "a manual tab gets no DOM hooks");
});

test("visible turn tabs establish native bounds before clearing background emulation", () => {
  const events = [];
  const tab = {
    id: "tab-visible-viewport",
    status: "running",
    rendererReady: true,
    deviceEmulationViewport: { width: 1120, height: 720 },
    deviceEmulationDirty: true,
    view: {
      setBounds: bounds => events.push(["bounds", bounds]),
      setVisible: visible => events.push(["visible", visible]),
      webContents: {
        enableDeviceEmulation: options => events.push(["emulate", options]),
        disableDeviceEmulation: () => events.push(["disable-emulation"]),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    visible: true,
    surfaceActive: true,
    boundsReady: true,
    bounds: { x: 280, y: 64, width: 840, height: 656 },
    selectedTabId: tab.id,
    turnTabs: new Map([[tab.id, tab]]),
    authView: null,
    window: {
      getContentSize: () => [1120, 720],
      isMinimized: () => false,
      isVisible: () => true,
    },
    view: {
      setBounds: bounds => events.push(["home-bounds", bounds]),
      setVisible: visible => events.push(["home-visible", visible]),
    },
  });

  BrowserHost.prototype.syncViewVisibility.call(fixture);

  assert.deepEqual(events, [
    ["home-bounds", { x: 1121, y: 721, width: 1120, height: 720 }],
    ["home-visible", true],
    ["bounds", { x: 280, y: 64, width: 840, height: 656 }],
    ["disable-emulation"],
    ["visible", true],
  ]);
  assert.equal(tab.deviceEmulationViewport, null);
  assert.equal(tab.deviceEmulationDirty, false);
});

test("manual browser operations wait for the first measured surface", async () => {
  let readinessReads = 0;
  const fixture = {
    surfaceActive: true,
    get boundsReady() {
      readinessReads += 1;
      return readinessReads >= 3;
    },
  };

  await BrowserHost.prototype.waitForSurfaceReady.call(fixture, 1_000, 1);

  assert.equal(readinessReads, 3);
});

test("manual browser operations fail closed without measured surface bounds", async () => {
  await assert.rejects(
    BrowserHost.prototype.waitForSurfaceReady.call(
      { surfaceActive: true, boundsReady: false },
      2,
      1,
    ),
    /did not receive measured bounds/,
  );
});

test("browser bounds are clipped to the launcher content area", () => {
  assert.deepEqual(
    constrainBrowserBounds({ x: 260, y: 78, width: 1000, height: 900 }, { width: 1200, height: 800 }),
    { x: 260, y: 78, width: 940, height: 722 },
  );
  assert.deepEqual(
    constrainBrowserBounds({ x: -20, y: -10, width: 0, height: 0 }, { width: 1200, height: 800 }),
    { x: 0, y: 0, width: 1, height: 1 },
  );
});

test("zoomed renderer bounds are converted back to native window coordinates", () => {
  assert.deepEqual(
    scaleBrowserBounds({ x: 200, y: 60, width: 800, height: 500 }, 1.25),
    { x: 250, y: 75, width: 1000, height: 625 },
  );
  assert.throws(
    () => scaleBrowserBounds({ x: 1, y: 1, width: 1, height: 1 }, 0),
    /zoom factor must be positive/,
  );
});

test("shell zoom shortcuts recognize native CommandOrControl keys only", () => {
  const keyDown = { type: "keyDown", key: "=", meta: true, control: false, alt: false };

  assert.equal(shellZoomActionForInput(keyDown, "darwin"), "in");
  assert.equal(shellZoomActionForInput({ ...keyDown, key: "-" }, "darwin"), "out");
  assert.equal(shellZoomActionForInput({ ...keyDown, key: "0" }, "darwin"), "reset");
  assert.equal(
    shellZoomActionForInput({ ...keyDown, meta: false, control: true }, "win32"),
    "in",
  );
  assert.equal(shellZoomActionForInput({ ...keyDown, meta: false }, "darwin"), null);
  assert.equal(shellZoomActionForInput({ ...keyDown, key: "r" }, "darwin"), null);
  assert.equal(shellZoomActionForInput({ ...keyDown, type: "keyUp" }, "darwin"), null);
  assert.equal(shellZoomActionForInput({ ...keyDown, alt: true }, "darwin"), null);
});

test("guest and incomplete server sessions do not prove launcher authentication", async () => {
  const fixture = {
    state: { authenticated: true },
    activeTraceId: null,
    manualOperation: null,
    view: {
      webContents: {
        isDestroyed: () => false,
        getURL: () => "https://chatgpt.com/?temporary-chat=true",
        executeJavaScript: async () => ({
          composer: true,
          temporary: true,
          sessionAuthenticated: false,
          readyState: "complete",
        }),
      },
    },
    setState(patch) { this.state = { ...this.state, ...patch }; },
    snapshot() { return { ...this.state }; },
    logger: { info() {} },
  };

  const result = await BrowserHost.prototype.probeAuthentication.call(fixture);
  assert.equal(result.authenticated, false);
  assert.equal(result.status, "signed-out");
});

test("launcher authentication requires the Temporary Chat composer and complete server session", async () => {
  const fixture = {
    state: { authenticated: false },
    activeTraceId: null,
    manualOperation: null,
    view: {
      webContents: {
        isDestroyed: () => false,
        getURL: () => "https://chatgpt.com/?temporary-chat=true",
        executeJavaScript: async () => ({
          composer: true,
          temporary: true,
          sessionAuthenticated: true,
          readyState: "complete",
        }),
      },
    },
    setState(patch) { this.state = { ...this.state, ...patch }; },
    snapshot() { return { ...this.state }; },
    logger: { info() {} },
  };

  const result = await BrowserHost.prototype.probeAuthentication.call(fixture);
  assert.equal(result.authenticated, true);
  assert.equal(result.status, "ready");
});

// The wait ends at once (timeout 0), so only what it says about the shown page is under test.
function securityCheckWaitFixture(pageCheck) {
  const warnings = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    authNavigationError: null,
    logger: { warn: (event, fields) => warnings.push([event, fields]) },
    view: {
      webContents: {
        isDestroyed: () => false,
        getURL: () => "https://chatgpt.com/?temporary-chat=true&__cf_chl_rt_tk=secret",
        executeJavaScript: async (script) => {
          assert.match(script, /^\(function isCloudflareCheckPage\(doc, win\)/);
          assert.match(script, /\)\(document, window\)$/);
          return await pageCheck();
        },
      },
    },
  });
  return { fixture, warnings };
}

test("a sign-in wait that ends on Cloudflare's check page names the check, not the sign-in", async () => {
  const { fixture, warnings } = securityCheckWaitFixture(async () => true);
  await assert.rejects(
    BrowserHost.prototype.waitForAuthenticated.call(fixture, 0),
    /Cloudflare security check\. Open the Browser tab, complete the check, then run Setup → Install models\./,
  );
  // The challenge token in the address never reaches the log.
  assert.deepEqual(warnings, [["browser.cloudflare_check_page", { url: "https://chatgpt.com/" }]]);
});

test("Cloudflare's check page is told from ChatGPT by its challenge setup, in any language", () => {
  const page = (scripts, win = {}) => [{ scripts: scripts.map((src) => ({ src })) }, win];
  const orchestrate = "https://chatgpt.com/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1?ray=8f2c";
  // As seen live on 2026-11-03: the global and the orchestrate script, no #challenge-form.
  assert.equal(isCloudflareCheckPage(...page([orchestrate, "https://challenges.cloudflare.com/turnstile/v0/g/abc/api.js"], { _cf_chl_opt: { cType: "managed" } })), true);
  // Either signal alone is enough (a translated page differs only in its title).
  assert.equal(isCloudflareCheckPage(...page([], { _cf_chl_opt: {} })), true);
  assert.equal(isCloudflareCheckPage(...page([orchestrate])), true);
  // ChatGPT itself loads Cloudflare's bot-detection script from the same folder: not a check.
  assert.equal(isCloudflareCheckPage(...page([
    "https://chatgpt.com/cdn-cgi/challenge-platform/scripts/jsd/main.js",
    "https://cdn.oaistatic.com/assets/root-abc.js",
  ])), false);
  assert.equal(isCloudflareCheckPage(...page([], { _cf_chl_opt: "set" })), false);
  assert.equal(isCloudflareCheckPage(undefined, undefined), false);
  // It runs inside the page from its source text, so it must not lean on anything in this module.
  assert.equal(new Function(`return (${isCloudflareCheckPage.toString()})`)()(...page([orchestrate])), true);
});

test("a sign-in wait on ChatGPT itself, or one whose page check fails, still reports the sign-in", async () => {
  for (const pageCheck of [async () => false, async () => undefined, async () => { throw new Error("page gone"); }]) {
    const { fixture, warnings } = securityCheckWaitFixture(pageCheck);
    await assert.rejects(
      BrowserHost.prototype.waitForAuthenticated.call(fixture, 0),
      /^Error: ChatGPT login was not completed before the timeout$/,
    );
    assert.deepEqual(warnings, []);
  }
});

test("authentication windows stay inside the launcher-owned browser partition", () => {
  assert.equal(allowedAuthUrl("https://accounts.google.com/o/oauth2/v2/auth"), true);
  assert.equal(allowedAuthUrl("https://chatgpt.com/auth/login"), true);
  assert.equal(allowedAuthUrl("https://platform.openai.com/settings/organization/tunnels"), false);
  assert.equal(allowedAuthUrl("https://example.com/login"), false);
  const source = fs.readFileSync(require.resolve("../electron/browser-host.cjs"), "utf8");
  assert.match(source, /createWindow:\s*\(options\)\s*=>\s*this\.createAuthView\(options,\s*url\)/);
  assert.match(source, /webContents:\s*options\.webContents/);
  assert.doesNotMatch(source, /loginWithSystemBrowser|captureSystemBrowserLogin|system_login_started/);
});

test("concurrent embedded login requests share one authentication operation", async () => {
  let resolveLogin;
  let waits = 0;
  let inspections = 0;
  const fixture = {
    state: { authenticated: false },
    authNavigationError: null,
    loginOperation: null,
    show() {},
    snapshot() { return { authenticated: false }; },
    logger: { info() {} },
    view: {
      webContents: {
        getURL: () => "https://chatgpt.com/?temporary-chat=true",
        loadURL: async () => {},
      },
    },
    probeAuthentication: async () => {},
    waitForAuthenticated: async () => {
      waits += 1;
      return await new Promise((resolve) => { resolveLogin = resolve; });
    },
    runSessionInspection: async (detectCapabilities) => {
      assert.equal(detectCapabilities, false);
      inspections += 1;
    },
    activateHomeSurface() {},
    withManualOperation: async (_name, action) => await action(),
  };
  const first = BrowserHost.prototype.openLogin.call(fixture);
  const second = BrowserHost.prototype.openLogin.call(fixture);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(waits, 1);
  resolveLogin({ authenticated: true });
  assert.deepEqual(await first, { authenticated: true });
  assert.equal(inspections, 1);
});

test("explicit login waits for an in-flight saved-session refresh before taking browser ownership", async () => {
  const calls = [];
  let finishRefresh;
  const sessionRefreshOperation = new Promise((resolve) => { finishRefresh = resolve; });
  const fixture = {
    state: { authenticated: false },
    sessionRefreshOperation,
    loginOperation: null,
    authNavigationError: null,
    activateHomeSurface() {},
    show() {},
    snapshot: () => ({ authenticated: true }),
    logger: { info() {} },
    view: { webContents: {
      getURL: () => "https://chatgpt.com/?temporary-chat=true",
      loadURL: async () => {},
    } },
    probeAuthentication: async () => calls.push("probe"),
    waitForAuthenticated: async () => ({ authenticated: true }),
    runSessionInspection: async () => calls.push("inspect"),
    withManualOperation: async (name, action) => {
      calls.push(name);
      return await action();
    },
  };

  const login = BrowserHost.prototype.openLogin.call(fixture);
  await Promise.resolve();
  assert.deepEqual(calls, []);
  finishRefresh();
  await login;
  assert.deepEqual(calls, ["ChatGPT login", "probe", "inspect"]);
});

test("passkey login imports only validated state and re-proves the Launcher session", async () => {
  const calls = [];
  const browserSession = {
    clearStorageData: async () => calls.push("clear"),
    flushStorageData: () => calls.push("flush-storage"),
    cookies: {
      set: async cookie => calls.push(["cookie", cookie]),
      flushStore: async () => calls.push("flush-cookies"),
    },
  };
  const contents = {
    session: browserSession,
    isDestroyed: () => false,
    loadURL: async url => calls.push(["load", url]),
    executeJavaScript: async script => calls.push(["script", script]),
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    authView: null,
    turnTabs: new Map(),
    view: { webContents: contents },
    state: { authenticated: false },
    waitForAuthenticated: async () => {
      calls.push("prove-session");
      fixture.state.authenticated = true;
      return { authenticated: true };
    },
    runSessionInspection: async detectCapabilities => calls.push(["inspect", detectCapabilities]),
    activateHomeSurface: () => calls.push("activate"),
    show: () => calls.push("show"),
    logger: { info: event => calls.push(["log", event]) },
    snapshot: () => ({ ...fixture.state }),
  });
  let cleaned = false;
  const result = await BrowserHost.prototype.installPasskeyLogin.call(fixture, {
    storageState: {
      cookies: [{
        name: "session",
        value: "private",
        domain: ".chatgpt.com",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      }],
      origins: [{ origin: "https://chatgpt.com", localStorage: [{ name: "setting", value: "value" }] }],
    },
    cleanup: async () => { cleaned = true; },
  });

  assert.equal(result.authenticated, true);
  assert.equal(cleaned, true);
  assert.equal(calls[0][0], "load");
  assert.match(calls[0][1], /^data:text\/html/);
  assert.equal(calls[1], "clear");
  assert.ok(calls.some(value => Array.isArray(value) && value[0] === "cookie"));
  assert.ok(calls.some(value => Array.isArray(value) && value[0] === "script" && value[1].includes("localStorage.setItem")));
  assert.ok(calls.includes("prove-session"));
  assert.ok(calls.some(value => Array.isArray(value) && value[0] === "inspect" && value[1] === false));
});

test("invalid passkey transfer is removed without mutating the embedded session", async () => {
  let cleared = false;
  let cleaned = false;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map(),
    view: { webContents: {
      isDestroyed: () => false,
      session: { clearStorageData: async () => { cleared = true; } },
    } },
  });
  await assert.rejects(
    BrowserHost.prototype.installPasskeyLogin.call(fixture, {
      storageState: {
        cookies: [{
          name: "identity-provider",
          value: "private",
          domain: ".accounts.google.com",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        }],
        origins: [],
      },
      cleanup: async () => { cleaned = true; },
    }),
    /no ChatGPT\/OpenAI cookies/,
  );
  assert.equal(cleared, false);
  assert.equal(cleaned, true);
});

test("failed private-transfer cleanup also discards an otherwise imported passkey session", async () => {
  let resets = 0;
  const browserSession = {
    cookies: { set: async () => {}, flushStore: async () => {} },
    flushStorageData() {},
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: { webContents: {
      session: browserSession,
      isDestroyed: () => false,
      loadURL: async () => {},
    } },
    clearOwnedSessionForPasskey: async () => {},
    resetFailedPasskeyLogin: async () => { resets += 1; },
    waitForAuthenticated: async () => ({ authenticated: true }),
    runSessionInspection: async () => {},
    activateHomeSurface() {},
    show() {},
    logger: { info() {} },
    snapshot: () => ({ authenticated: true }),
  });
  await assert.rejects(
    BrowserHost.prototype.installPasskeyLogin.call(fixture, {
      storageState: {
        cookies: [{
          name: "session",
          value: "private",
          domain: ".chatgpt.com",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        }],
        origins: [],
      },
      cleanup: async () => { throw new Error("synthetic private-file lock"); },
    }),
    /Removing temporary passkey state failed/,
  );
  assert.equal(resets, 1);
});

test("launcher quit remains gated through an active embedded-browser operation", () => {
  const source = fs.readFileSync(require.resolve("../electron/main.cjs"), "utf8");
  const start = source.indexOf("async function requestQuit(");
  assert.ok(start >= 0, "requestQuit must exist");
  const quit = source.slice(start);
  // An active browser operation refuses the quit unless the user picks "Quit anyway"; a keep-bridge
  // restart never asks, so it always waits. An active runtime operation always refuses.
  assert.match(quit, /const browserOperation = browserHost\?\.currentOperation\(\) \|\| \(browserHost\?\.activeTraceId \? "ChatGPT turn" : null\);\s*if \(browserOperation\) \{/);
  assert.match(quit, /const decision = !keepBridge && mainWindow && !mainWindow\.isDestroyed\(\)[\s\S]{0,900}: \{ response: 0 \};\s*if \(decision\.response !== 1\) throw new Error\(`Wait for \$\{browserOperation\}/);
  assert.match(quit, /const runtimeOperation = runtimeHost\?\.currentOperation\(\);\s*if \(runtimeOperation\) \{\s*throw new Error/);
});

test("logout clears only the owned ChatGPT session and returns to the sign-in surface", async () => {
  const calls = [];
  let currentUrl = "https://chatgpt.com/?temporary-chat=true";
  const authView = { webContents: { isDestroyed: () => false } };
  const fixture = {
    authView,
    state: { authenticated: true, status: "ready" },
    view: {
      webContents: {
        getURL: () => currentUrl,
        loadURL: async (url) => {
          calls.push(["loadURL", url]);
          currentUrl = url;
        },
        session: {
          clearStorageData: async () => calls.push(["clearStorageData"]),
        },
      },
    },
    closeAuthView(view, closeContents, refreshMain) {
      calls.push(["closeAuthView", view, closeContents, refreshMain]);
      this.authView = null;
    },
    setState(patch) {
      this.state = { ...this.state, ...patch };
      calls.push(["setState", patch]);
    },
    probeAuthentication: async function () {
      this.state = { ...this.state, authenticated: false, status: "signed-out" };
      calls.push(["probeAuthentication"]);
      return this.snapshot();
    },
    activateHomeSurface() { calls.push(["activateHomeSurface"]); },
    show() { calls.push(["show"]); },
    snapshot() { return { ...this.state, url: currentUrl }; },
    logger: { info(event) { calls.push(["log", event]); } },
    withManualOperation: async (name, action) => {
      calls.push(["manualOperation", name]);
      return await action();
    },
  };

  const result = await BrowserHost.prototype.logout.call(fixture);

  assert.equal(result.authenticated, false);
  assert.equal(result.status, "signed-out");
  assert.deepEqual(calls[0], ["manualOperation", "ChatGPT logout"]);
  assert.deepEqual(calls[1], ["closeAuthView", authView, true, false]);
  assert.deepEqual(calls[2], ["clearStorageData"]);
  assert.deepEqual(calls[4], ["loadURL", "https://chatgpt.com/"], "a normal new chat (saved chats are on by default)");
  assert.ok(calls.some(([name]) => name === "activateHomeSurface"));
  assert.ok(calls.some(([name]) => name === "show"));
});

test("launcher shutdown persists ChatGPT DOM storage and cookies before browser destruction", async () => {
  const calls = [];
  const fixture = {
    view: {
      webContents: {
        isDestroyed: () => false,
        session: {
          flushStorageData: () => calls.push("storage"),
          cookies: { flushStore: async () => calls.push("cookies") },
        },
      },
    },
  };

  await BrowserHost.prototype.persistSession.call(fixture);

  assert.deepEqual(calls, ["storage", "cookies"]);
});

// The browser's own pages (login, logout, refresh, reveal) open the new chat task turns use: a
// normal chat by default, since ChatGPT refuses connectors in Temporary Chat, and Temporary Chat
// only when saved chats are turned off.
const NEW_CHAT_URL = { saved: "https://chatgpt.com/", temporary: "https://chatgpt.com/?temporary-chat=true" };

for (const saved of [true, false]) {
  // The Browser tab signs in on ChatGPT's plain home whatever the setting; task turns pick their own chat.
  const home = NEW_CHAT_URL.saved;
  const mode = saved ? "saved chats" : "saved chats off";
  test(`OAuth completion is re-proved on ChatGPT's home before login succeeds (${mode})`, async () => {
    let primaryReady = false;
    const completedAuthView = {
      webContents: {
        isDestroyed: () => false,
        executeJavaScript: async () => ({
          composer: true,
          temporary: false,
          sessionAuthenticated: true,
          readyState: "complete",
        }),
      },
    };
    const fixture = {
      activeTraceId: null,
      manualOperation: "ChatGPT login",
      authView: completedAuthView,
      state: { authenticated: false },
      logger: { info() {} },
      getUseSavedChats: () => saved,
      view: {
        webContents: {
          getURL: () => primaryReady ? home : "https://chatgpt.com/auth/login",
          isDestroyed: () => false,
          executeJavaScript: async () => ({
            composer: primaryReady,
            temporary: false,
            savedHome: primaryReady,
            sessionAuthenticated: primaryReady,
            readyState: "complete",
            url: primaryReady ? home : "https://chatgpt.com/auth/login",
          }),
          loadURL: async (url) => {
            assert.equal(url, home);
            primaryReady = true;
          },
        },
      },
      closeAuthView(view, closeContents, refreshMain) {
        assert.equal(view, completedAuthView);
        assert.equal(closeContents, true);
        assert.equal(refreshMain, false);
        this.authView = null;
      },
      setState(patch) { this.state = { ...this.state, ...patch }; },
      snapshot() { return this.state; },
    };

    const result = await BrowserHost.prototype.probeAuthentication.call(fixture);
    assert.equal(result.authenticated, true);
    assert.equal(fixture.authView, null);
    assert.equal(result.url, home);
  });
}

// Whatever the setting, a login that lands on Temporary Chat moves to ChatGPT's home, and one already
// on the home stays there without a reload.
for (const saved of [true, false]) for (const [start, expectedLoads] of [[NEW_CHAT_URL.temporary, [NEW_CHAT_URL.saved]], [NEW_CHAT_URL.saved, []]]) {
  test(`a login ends on ChatGPT's home (saved=${saved}, starting on ${start})`, async () => {
    let currentUrl = start;
    const loadedUrls = [];
    const fixture = {
      activeTraceId: null,
      manualOperation: "ChatGPT login",
      authView: null,
      state: { authenticated: false },
      logger: { info() {} },
      getUseSavedChats: () => saved,
      view: {
        webContents: {
          getURL: () => currentUrl,
          isDestroyed: () => false,
          executeJavaScript: async () => ({
            composer: true,
            temporary: currentUrl === NEW_CHAT_URL.temporary,
            savedHome: currentUrl === NEW_CHAT_URL.saved,
            sessionAuthenticated: true,
            readyState: "complete",
            url: currentUrl,
          }),
          loadURL: async (url) => { loadedUrls.push(url); currentUrl = url; },
        },
      },
      setState(patch) { this.state = { ...this.state, ...patch }; },
      snapshot() { return this.state; },
    };
    const result = await BrowserHost.prototype.probeAuthentication.call(fixture);
    assert.deepEqual(loadedUrls, expectedLoads);
    assert.equal(result.authenticated, true);
    assert.equal(result.url, NEW_CHAT_URL.saved);
  });
}

test("an authenticated primary surface closes a stale embedded auth popup", async () => {
  const staleAuthView = {
    webContents: {
      isDestroyed: () => false,
      executeJavaScript: async () => ({
        composer: false,
        temporary: false,
        sessionAuthenticated: false,
        readyState: "complete",
      }),
    },
  };
  const closed = [];
  const fixture = {
    activeTraceId: null,
    manualOperation: "connector verification",
    authView: staleAuthView,
    state: { authenticated: true },
    logger: { info() {} },
    view: {
      webContents: {
        getURL: () => "https://chatgpt.com/?temporary-chat=true",
        isDestroyed: () => false,
        executeJavaScript: async () => ({
          composer: true,
          temporary: true,
          sessionAuthenticated: true,
          readyState: "complete",
          url: "https://chatgpt.com/?temporary-chat=true",
        }),
      },
    },
    closeAuthView(view, closeContents, refreshMain) {
      closed.push([view, closeContents, refreshMain]);
      this.authView = null;
    },
    setState(patch) { this.state = { ...this.state, ...patch }; },
    snapshot() { return this.state; },
  };

  const result = await BrowserHost.prototype.probeAuthentication.call(fixture);
  assert.equal(result.authenticated, true);
  assert.equal(fixture.authView, null);
  assert.deepEqual(closed, [[staleAuthView, true, false]]);
});

test("browser chrome navigation delegates to WebContents navigation history", () => {
  const { calls, webContents } = createContents();
  navigateBrowser(webContents, "back");
  navigateBrowser(webContents, "forward");
  navigateBrowser(webContents, "reload");

  assert.deepEqual(calls, ["back", "reload"]);
  assert.throws(() => navigateBrowser(webContents, "unknown"), /Unknown browser navigation action/);
});

test("browser zoom in, out, and reset are symmetric across owned views", () => {
  const home = createContents();
  const turn = createContents();
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    state: { zoomFactor: 1 },
    view: { webContents: home.webContents },
    turnTabs: new Map([["turn", { view: { webContents: turn.webContents } }]]),
    snapshot() { return { zoomFactor: this.state.zoomFactor }; },
    setState(patch) { this.state = { ...this.state, ...patch }; },
    publishState() {},
  });

  assert.equal(BrowserHost.prototype.zoom.call(fixture, "in").zoomFactor, 1.1);
  assert.equal(BrowserHost.prototype.zoom.call(fixture, "out").zoomFactor, 1);
  BrowserHost.prototype.zoom.call(fixture, "in");
  assert.equal(BrowserHost.prototype.zoom.call(fixture, "reset").zoomFactor, 1);
  assert.deepEqual(home.calls.filter((call) => Array.isArray(call) && call[0] === "zoom"), [
    ["zoom", 1.1],
    ["zoom", 1],
    ["zoom", 1.1],
    ["zoom", 1],
  ]);
  assert.deepEqual(turn.calls.filter((call) => Array.isArray(call) && call[0] === "zoom"), [
    ["zoom", 1.1],
    ["zoom", 1],
    ["zoom", 1.1],
    ["zoom", 1],
  ]);
  assert.throws(() => BrowserHost.prototype.zoom.call(fixture, "fit"), /Unknown browser zoom action/);
});

test("Command zoom changes only the launcher shell while browser zoom stays independent", () => {
  const focusedBrowserContents = new EventEmitter();
  focusedBrowserContents.isDestroyed = () => false;
  let shellZoomLevel = 0;
  const shellContents = {
    getZoomLevel: () => shellZoomLevel,
    isDestroyed: () => false,
    setZoomLevel: (next) => { shellZoomLevel = next; },
  };
  const originalBounds = { x: 280, y: 76, width: 840, height: 644 };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    state: { zoomFactor: 1 },
    bounds: originalBounds,
    window: { webContents: shellContents },
    shellZoomShortcutBindings: new Map(),
    logger: { error() {} },
  });
  let prevented = 0;

  BrowserHost.prototype.bindShellZoomShortcuts.call(fixture, focusedBrowserContents);
  focusedBrowserContents.emit(
    "before-input-event",
    { preventDefault: () => { prevented += 1; } },
    {
      type: "keyDown",
      key: "=",
      meta: process.platform === "darwin",
      control: process.platform !== "darwin",
      alt: false,
    },
  );

  assert.equal(prevented, 1);
  assert.equal(shellZoomLevel, 0.5);
  assert.equal(fixture.state.zoomFactor, 1);
  assert.deepEqual(fixture.bounds, originalBounds);
});

test("browser chrome state is read from the owned WebContents", () => {
  const { webContents } = createContents();
  const state = readBrowserNavigationState(webContents, {
    title: "Fallback",
    url: "about:blank",
    loading: true,
    canGoBack: false,
    canGoForward: true,
  });
  assert.deepEqual(state, {
    title: "ChatGPT",
    url: "https://chatgpt.com/?temporary-chat=true",
    loading: false,
    canGoBack: true,
    canGoForward: false,
  });
  assert.equal(readBrowserNavigationState(webContents, {
    title: "Zero Risk tab",
    url: "about:blank",
    loading: true,
    canGoBack: false,
    canGoForward: true,
  }, { readPageTitle: false }).title, "Zero Risk tab");
});

test("launcher delegates every ChatGPT model and turn operation to the shared browser worker", async () => {
  const calls = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    helper: { executable: "/runtime/electron", script: "/runtime/browser-helper.cjs" },
    descriptorPath: "/runtime/launcher-browser.json",
    getConnectorName: () => "Codex Native2",
    logger: { info: (...args) => calls.push(["log", ...args]) },
    show: () => calls.push(["show"]),
    waitForSurfaceReady: async () => calls.push(["ready"]),
    setState: patch => calls.push(["state", patch]),
    runBrowserHelperOperation: async options => {
      calls.push(["helper", options]);
      return { type: "result", value: { effort: "High", response: "CODEX WEB GPT READY" } };
    },
  });

  assert.deepEqual(await BrowserHost.prototype.runSmokeTest.call(fixture), {
    ok: true,
    effort: "High",
    response: "CODEX WEB GPT READY",
  });
  const helperCall = calls.find(call => call[0] === "helper")[1];
  assert.equal(helperCall.operation, "smoke");
  assert.equal(helperCall.appName, "Codex Native2");
});

test("browser helper operations fail closed when the configured connector name is invalid", async () => {
  let helperCalls = 0;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getConnectorName: () => "   ",
    runBrowserHelperOperation: async () => { helperCalls += 1; },
  });

  await assert.rejects(
    BrowserHost.prototype.runSmokeTest.call(fixture),
    /Connector name is invalid/,
  );
  assert.equal(helperCalls, 0);
});

for (const useSavedChats of [true, false]) test(`connector verification keeps normal home regardless of task privacy (saved=${useSavedChats})`, async () => {
  const calls = [];
  const fixture = {
    helper: { executable: "/runtime/electron", script: "/runtime/browser-helper.cjs" },
    descriptorPath: "/runtime/launcher-browser.json",
    logger: { info: (event, detail) => calls.push(["log", event, detail]) },
    setState: (patch) => calls.push(["state", patch]),
    show: () => calls.push(["show"]),
    getUseSavedChats: () => useSavedChats,
    refreshChatGptHomeDocument: async (...args) => calls.push(["refresh", ...args]),
    selectHighEffort: async () => {
      throw new Error("connector verification must not select an effort");
    },
    verifyConnectorWithBrowserHelper: async (options) => {
      calls.push(["helper", options]);
      return { ok: true, appName: options.appName };
    },
  };

  const result = await BrowserHost.prototype.runConnectorVerification.call(fixture, "Codex Native2");

  assert.deepEqual(result, { ok: true, appName: "Codex Native2" });
  assert.equal(fixture.getUseSavedChats(), useSavedChats, "verification must not change task privacy");
  assert.equal(calls.some(([type]) => type === "show"), false);
  assert.deepEqual(
    calls.filter(([type]) => ["refresh", "helper"].includes(type)),
    [
      ["refresh"],
      ["helper", {
        helper: fixture.helper,
        descriptorPath: fixture.descriptorPath,
        appName: "Codex Native2",
        useSavedChats: true,
        logger: fixture.logger,
      }],
    ],
  );
});

for (const useSavedChats of [true, false]) test(`verification refresh uses normal home even with a legacy privacy argument (saved=${useSavedChats})`, async () => {
  const target = "https://chatgpt.com/";
  const other = "https://chatgpt.com/?temporary-chat=true";
  for (const initial of [target, other, "https://chatgpt.com/c/0f8e2a5c-6b1d-4c3e-9a7b-1d2e3f4a5b6c", IDLE_BROWSER_URL]) {
    const calls = [];
    let currentUrl = initial;
    const fixture = Object.assign(Object.create(BrowserHost.prototype), {
      state: { authenticated: false },
      turnTabs: new Map(),
      setState(patch) { Object.assign(this.state, patch); },
      snapshot() { return { ...this.state }; },
      logger: { info() {}, warn() {} },
      view: { webContents: {
        isDestroyed: () => false,
        getURL: () => currentUrl,
        loadURL: async (url) => { currentUrl = url; calls.push(["navigate", url]); },
        executeJavaScript: async (script) => {
          // Cloudflare's check is not shown here; only the session probe counts.
          if (script.startsWith("(function isCloudflareCheckPage")) return false;
          calls.push(["authenticate"]);
          // The page's own probe: a saved-chat home is no Temporary Chat but is a new chat.
          return { sessionAuthenticated: true, composer: true, temporary: false,
            savedHome: true, url: currentUrl, readyState: "complete" };
        },
      } },
      hardRefreshHome: async () => calls.push(["refresh"]),
    });
    await fixture.refreshChatGptHomeDocument(useSavedChats);
    assert.deepEqual(calls, [initial === target ? ["refresh"] : ["navigate", target], ["authenticate"]]);
    assert.equal(fixture.state.authenticated, true);
  }
});

test("connector verification records the helper failure in launcher diagnostics", async () => {
  const calls = [];
  const failure = new Error("ChatGPT connector proof did not leave a verified empty composer");
  failure.name = "ChatGptPersistentBrowserStateError";
  failure.operationId = "verify-contract-trace";
  const fixture = {
    helper: { executable: "/runtime/electron", script: "/runtime/browser-helper.cjs" },
    descriptorPath: "/runtime/launcher-browser.json",
    logger: {
      info: (event, detail) => calls.push(["info", event, detail]),
      error: (event, detail) => calls.push(["error", event, detail]),
    },
    setState: (patch) => calls.push(["state", patch]),
    refreshChatGptHomeDocument: async () => calls.push(["refresh"]),
    verifyConnectorWithBrowserHelper: async () => { throw failure; },
  };

  await assert.rejects(
    BrowserHost.prototype.runConnectorVerification.call(fixture, "Codex Native2"),
    failure,
  );
  assert.deepEqual(calls.find(call => call[1] === "connector.verification_failed"), [
    "error",
    "connector.verification_failed",
    {
      appName: "Codex Native2",
      traceId: "verify-contract-trace",
      errorName: "ChatGptPersistentBrowserStateError",
      message: "ChatGPT connector proof did not leave a verified empty composer",
    },
  ]);
});

test("a live helper retains exclusive ownership of its running turn", async () => {
  const tab = {
    id: "tab-live-owner",
    traceId: "trace_live_owner",
    helperPid: process.pid,
    status: "running",
    interactionMode: "automatic",
  };
  await assert.rejects(
    BrowserHost.prototype.beginTurn.call(Object.assign(Object.create(BrowserHost.prototype), {
      manualOperation: null,
      turnTabs: new Map([[tab.id, tab]]),
      userCancelledTurnOwners: new Map(),
    }), tab.traceId, false, process.pid + 1),
    /owned by another helper process/,
  );
});

test("a replacement helper takes over only after the previous owner exited", async () => {
  const deadPid = 2_147_483_647;
  const tab = {
    id: "tab-dead-owner",
    surfaceId: "surface-dead-owner",
    traceId: "trace_dead_owner",
    helperPid: deadPid,
    status: "running",
    interactionMode: "automatic",
    loading: true,
    message: "ChatGPT is working",
    view: {
      webContents: {
        isDestroyed: () => false,
        setBackgroundThrottling() {},
      },
    },
  };
  const warnings = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[tab.id, tab]]),
    userCancelledTurnOwners: new Map(),
    selectedTabId: "home",
    syncViewVisibility() {},
    snapshot: () => ({ tabs: [] }),
    publishState() {},
    writeDescriptor() {},
    logger: { info() {}, warn: (event, detail) => warnings.push([event, detail]) },
  });

  const lease = await BrowserHost.prototype.beginTurn.call(fixture, tab.traceId, false, process.pid);

  assert.deepEqual(lease, {
    surfaceId: tab.surfaceId,
    tabId: tab.id,
    reused: false,
    connectorBound: false,
  });
  assert.equal(tab.helperPid, process.pid);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], "browser.stale_turn_owner_replaced");
  assert.equal(warnings[0][1].previousHelperPid, deadPid);
});

test("a live turn heartbeat refreshes its lease and rejects another helper", () => {
  const tab = {
    id: "tab-heartbeat",
    traceId: "trace_heartbeat",
    helperPid: 444,
    status: "running",
    lastHeartbeatAt: 1,
    deviceEmulationDirty: false,
  };
  let visibilitySyncs = 0;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    syncViewVisibility: () => { visibilitySyncs += 1; },
    snapshot: () => ({ activeTabId: tab.id }),
  });

  const before = Date.now();
  const snapshot = BrowserHost.prototype.heartbeatTurn.call(fixture, tab.traceId, tab.helperPid, true);

  assert.deepEqual(snapshot, { activeTabId: tab.id });
  assert.ok(tab.lastHeartbeatAt >= before);
  assert.equal(tab.deviceEmulationDirty, true);
  assert.equal(visibilitySyncs, 1);
  assert.throws(
    () => BrowserHost.prototype.heartbeatTurn.call(fixture, tab.traceId, 445),
    /ownership mismatch: expected 444, received 445/,
  );
  assert.throws(
    () => BrowserHost.prototype.heartbeatTurn.call(fixture, tab.traceId, tab.helperPid, "yes"),
    /refreshViewport is invalid/,
  );
});

test("a viewport-refresh heartbeat reapplies hidden emulation before CDP reconnect", () => {
  const events = [];
  const tab = {
    id: "tab-refresh-viewport",
    traceId: "trace_refresh_viewport",
    helperPid: 446,
    status: "running",
    lastHeartbeatAt: 1,
    rendererReady: true,
    deviceEmulationViewport: { width: 1120, height: 720 },
    deviceEmulationDirty: false,
    view: {
      setBounds: bounds => events.push(["bounds", bounds]),
      setVisible: visible => events.push(["visible", visible]),
      webContents: {
        enableDeviceEmulation: options => events.push(["emulate", options]),
        disableDeviceEmulation: () => events.push(["disable-emulation"]),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    visible: false,
    surfaceActive: true,
    boundsReady: true,
    bounds: { x: 280, y: 64, width: 840, height: 656 },
    selectedTabId: tab.id,
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    authView: null,
    window: {
      getContentSize: () => [1120, 720],
      isMinimized: () => false,
      isVisible: () => false,
    },
    view: {
      setBounds: bounds => events.push(["home-bounds", bounds]),
      setVisible: visible => events.push(["home-visible", visible]),
    },
    snapshot: () => ({ activeTabId: tab.id }),
  });

  BrowserHost.prototype.heartbeatTurn.call(fixture, tab.traceId, tab.helperPid, true);

  assert.equal(events.filter(([kind]) => kind === "emulate").length, 1);
  assert.deepEqual(tab.deviceEmulationViewport, { width: 1120, height: 720 });
  assert.equal(tab.deviceEmulationDirty, false);
});

test("an uninitialized browser surface is reaped instead of remaining as a gray orphan tab", () => {
  const closed = [];
  const warnings = [];
  const tab = {
    id: "tab-orphan",
    traceId: "trace_orphan",
    helperPid: 555,
    status: "running",
    loading: true,
    bootstrapReady: false,
    bootstrapDeadlineAt: 100,
    lastHeartbeatAt: 100,
    view: {
      webContents: {
        isDestroyed: () => false,
        close: () => closed.push("contents"),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    selectedTabId: tab.id,
    window: { contentView: { removeChildView: () => closed.push("view") } },
    syncViewVisibility() {},
    snapshot: () => ({ tabs: [] }),
    publishState() {},
    writeDescriptor() {},
    logger: { info() {}, warn: (event, detail) => warnings.push([event, detail]) },
  });

  BrowserHost.prototype.reapExpiredTurnTabs.call(fixture, 101);

  assert.equal(fixture.turnTabs.size, 0);
  assert.equal(fixture.selectedTabId, "home");
  assert.equal(fixture.closedTurnOwners.get(tab.traceId), tab.helperPid);
  assert.deepEqual(closed, ["view", "contents"]);
  assert.deepEqual(warnings, [["browser.orphan_turn_reaped", {
    tabId: tab.id,
    traceId: tab.traceId,
    helperPid: tab.helperPid,
    evidence: "browser_surface_bootstrap_timeout",
  }]]);
});

test("a tab its start is still loading is held to the bootstrap deadline, not the helper heartbeat", () => {
  // ChatGPT's page loaded (bootstrapReady) but the start has not returned, so no helper has
  // heartbeated: a load past 60 s was reaped as a lost heartbeat just before its lease went out.
  const tab = {
    id: "tab-loading", traceId: "trace_loading", helperPid: 555, status: "running", loading: true,
    bootstrapReady: true, initializingSurface: true, bootstrapDeadlineAt: 120_000, lastHeartbeatAt: 0,
    view: { webContents: { isDestroyed: () => false, close() {} } },
  };
  const warnings = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]), closedTurnOwners: new Map(), selectedTabId: tab.id,
    window: { contentView: { removeChildView() {} } }, syncViewVisibility() {}, snapshot: () => ({ tabs: [] }),
    publishState() {}, writeDescriptor() {}, logger: { info() {}, warn: (event, detail) => warnings.push([event, detail.evidence]) },
  });
  fixture.lastTurnSweepAt = 89_000;
  BrowserHost.prototype.reapExpiredTurnTabs.call(fixture, 90_000);
  assert.equal(fixture.turnTabs.size, 1, "still loading inside its 120 s budget");
  fixture.lastTurnSweepAt = 119_000; // sweeps 5 s apart; a longer gap reads as a suspended machine
  BrowserHost.prototype.reapExpiredTurnTabs.call(fixture, 120_000);
  assert.deepEqual(warnings, [["browser.orphan_turn_reaped", "browser_surface_bootstrap_timeout"]]);
});

test("removing the final turn tab keeps the descriptor-owned idle host attached offscreen", () => {
  const calls = [];
  const hiddenBounds = { x: 1201, y: 801, width: 1200, height: 800 };
  const tab = {
    id: "tab-gray-host",
    traceId: "trace_gray_host",
    helperPid: 666,
    status: "aborted",
    view: {
      webContents: {
        isDestroyed: () => false,
        close: () => calls.push("contents-close"),
      },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    selectedTabId: tab.id,
    visible: true,
    surfaceActive: true,
    boundsReady: true,
    bounds: { x: 200, y: 100, width: 900, height: 650 },
    window: {
      contentView: { removeChildView: () => calls.push("view-remove") },
      isVisible: () => true,
      isMinimized: () => false,
    },
    view: {
      setBounds: bounds => calls.push(["home-bounds", bounds]),
      setVisible: visible => calls.push(["home-visible", visible]),
      webContents: { getURL: () => IDLE_BROWSER_URL },
    },
    hiddenTurnBounds: () => hiddenBounds,
    authView: null,
    syncPowerSaveBlocker() {},
    setState() {},
    snapshot: () => ({ tabs: [] }),
    publishState() {},
    writeDescriptor() {},
  });

  BrowserHost.prototype.removeTurnTab.call(fixture, tab, false);

  assert.equal(fixture.selectedTabId, "home");
  assert.equal(fixture.visible, false);
  assert.deepEqual(calls, [
    "view-remove",
    "contents-close",
    ["home-bounds", hiddenBounds],
    ["home-visible", true],
    ["home-bounds", hiddenBounds],
    ["home-visible", true],
  ]);
});

test("a released saved chat is deleted from its own page, as a Temporary Chat would vanish", async () => {
  const { deleteConversationScript, ownedSavedConversationId } = require("../electron/browser-host.cjs");
  // Only a bridge turn's own saved /c/<uuid> on chatgpt.com is recorded.
  assert.equal(ownedSavedConversationId(`https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`, true), SAVED_CONVERSATION_ID);
  assert.equal(ownedSavedConversationId(`https://chatgpt.com/c/${SAVED_CONVERSATION_ID}?temporary-chat=true`, true), null);
  assert.equal(ownedSavedConversationId(`https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`, false), null, "saved chats off");
  assert.equal(ownedSavedConversationId(`https://example.com/c/${SAVED_CONVERSATION_ID}`, true), null);
  assert.equal(ownedSavedConversationId("https://chatgpt.com/", true), null);
  assert.throws(() => deleteConversationScript("../../backend-api/accounts"), /Not a ChatGPT conversation id/);
  const script = deleteConversationScript(SAVED_CONVERSATION_ID);
  assert.match(script, /"PATCH"/);
  assert.match(script, /"is_visible":false/);
  assert.ok(script.endsWith(`)(${JSON.stringify(SAVED_CONVERSATION_ID)}, {"is_visible":false}, true)`));

  const release = async ({ url = `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`, manual = false, savedChats = true } = {}) => {
    const calls = [];
    const logs = [];
    const tab = {
      id: "turn-tab", traceId: "trace", status: "ready", ownedConversation: SAVED_CONVERSATION_ID,
      ...(manual ? { interactionMode: "manual", manualWaiters: new Set(), manualTerminalWaiters: new Set() } : {}),
      view: { webContents: {
        isDestroyed: () => calls.includes("close"),
        getURL: () => url,
        executeJavaScript: async (code) => { calls.push(["script", code.includes(SAVED_CONVERSATION_ID)]); return { ok: true, status: 200 }; },
        close: () => calls.push("close"),
      } },
    };
    const fixture = Object.assign(Object.create(BrowserHost.prototype), {
      turnTabs: new Map([[tab.id, tab]]), closedTurnOwners: new Map(), selectedTabId: "home",
      window: { contentView: { removeChildView() {} } },
      getUseSavedChats: () => savedChats,
      logger: { info: (event) => logs.push(event), warn: (event) => logs.push(event) },
      syncPowerSaveBlocker() {}, syncViewVisibility() {}, publishState() {}, writeDescriptor() {},
      snapshot: () => ({ tabs: [] }),
    });
    BrowserHost.prototype.removeTurnTab.call(fixture, tab, false);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return { calls, logs, gone: !fixture.turnTabs.has(tab.id) };
  };

  const deleted = await release();
  assert.equal(deleted.gone, true, "the tab leaves the browser at once");
  assert.deepEqual(deleted.calls, [["script", true], "close"], "deleted in its page, then closed");
  assert.ok(deleted.logs.includes("browser.conversation_deleted"));
  assert.deepEqual((await release({ manual: true })).calls, ["close"], "a Zero Risk tab is the person's own paste");
  assert.deepEqual((await release({ savedChats: false })).calls, ["close"], "Temporary Chats need no delete");
  const moved = await release({ url: "https://example.com/" });
  assert.deepEqual(moved.calls, ["close"], "a tab no longer on chatgpt.com never sends the request");
  assert.ok(moved.logs.includes("browser.conversation_delete_skipped"));
});

function conversationOwnershipFixture(Host = BrowserHost, { fresh = false, persisted = false, temporary = false, home = false } = {}) {
  const originalUrl = `https://chatgpt.com${home ? "/" : `/c/${SAVED_CONVERSATION_ID}`}${temporary ? "?temporary-chat=true" : ""}`;
  let url = originalUrl;
  let closed = false;
  const scripts = [];
  const registrations = [];
  const contents = Object.assign(new EventEmitter(), createContents().webContents, {
    getURL: () => url, isDestroyed: () => closed, close: () => { closed = true; },
    setBackgroundThrottling() {}, setWindowOpenHandler() {},
    executeJavaScript: async (script) => { scripts.push(script.match(/\}\)\("([^"]+)",/)?.[1] ?? "surface-script"); return { ok: true, status: 200 }; },
  });
  const tab = {
    id: "owned-tab", traceId: "owned-trace", helperPid: 17, surfaceId: "owned-surface",
    conversationKey: "a".repeat(64), nativeThreadId: "11111111-2222-4333-8444-555555555555",
    status: "running", interactionMode: "automatic", persistedConversation: persisted,
    ...(fresh ? {} : { retainedLocation: `${home ? "/" : `/c/${SAVED_CONVERSATION_ID}`}${temporary ? "?temporary-chat=true" : ""}`,
      conversationUrl: home ? undefined : `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`, ownedConversation: temporary ? undefined : SAVED_CONVERSATION_ID }),
    view: { webContents: contents },
  };
  const host = Object.assign(Object.create(Host.prototype), {
    turnTabs: new Map([[tab.id, tab]]), userCancelledTurnOwners: new Map(), closedTurnOwners: new Map(),
    selectedTabId: "home", manualOperation: null, getUseSavedChats: () => !temporary,
    window: { contentView: { removeChildView() {} } },
    logger: { info() {}, warn() {}, error() {} },
    syncPowerSaveBlocker() {}, syncViewVisibility() {}, publishState() {}, writeDescriptor() {},
    snapshot: () => ({ tabs: [] }),
    chatLifecycleSync: { register: (_thread, location) => { registrations.push(location); return true; } },
  });
  host.bindTurnContents(tab);
  return { host, tab, scripts, registrations, originalUrl,
    navigate(next, mainFrame = true) { url = next; contents.emit("did-navigate-in-page", {}, next, mainFrame); },
  };
}

for (const [status, roundTrip, persisted] of [
  ["aborted", false, false], ["failed", false, false], ["completed", false, false],
  ["completed", true, false], ["completed", false, true], ["superseded", true, false],
]) test(`conversation ownership cannot retarget cleanup or retention (${status}, return=${roundTrip}, persisted=${persisted})`, async () => {
  const fixture = conversationOwnershipFixture(BrowserHost, { persisted });
  fixture.navigate("https://chatgpt.com/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  if (roundTrip) fixture.navigate(fixture.originalUrl);
  await fixture.host.endTurn(fixture.tab.traceId, 17, status, false, undefined, true, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.tab.ownedConversation, SAVED_CONVERSATION_ID, "the known owner is immutable");
  assert.deepEqual(fixture.scripts, [], "no DELETE after ambiguous navigation");
  assert.deepEqual(fixture.registrations, [], "the native thread must not acquire the navigated chat");
  assert.equal(fixture.host.turnTabs.has(fixture.tab.id), false, "a lost lease cannot be retained");
});

for (const status of ["failed", "aborted"]) test(`conversation ownership does not infer a fresh direct-cleanup target (${status})`, async () => {
  const fixture = conversationOwnershipFixture(BrowserHost, { fresh: true });
  fixture.navigate("https://chatgpt.com/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  await fixture.host.endTurn(fixture.tab.traceId, 17, status, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.tab.ownedConversation, undefined);
  assert.deepEqual(fixture.scripts, []);
});

for (const Host of [BrowserHost, StandaloneBrowserHost]) {
  test(`conversation ownership pins a fresh result without granting direct-cleanup authority (${Host === BrowserHost ? "desktop" : "portable"})`, async () => {
    const fixture = conversationOwnershipFixture(Host, { fresh: true });
    await fixture.host.endTurn(fixture.tab.traceId, 17, "completed", false, undefined, true, false);
    assert.equal(fixture.tab.retainedLocation, `/c/${SAVED_CONVERSATION_ID}`);
    assert.equal(fixture.tab.ownedConversation, undefined);
    const lease = await fixture.host.beginTurn("next-trace", false, 18, fixture.tab.conversationKey);
    assert.equal(lease.reused, true);
    assert.equal(lease.conversationUrl, fixture.originalUrl);
    fixture.navigate(`${fixture.originalUrl}?model=fixture#same-chat`);
    await fixture.host.endTurn("next-trace", 18, "completed", false, undefined, true, false);
    assert.equal(fixture.host.turnTabs.has(fixture.tab.id), true, "same-ID query changes remain valid");
    assert.deepEqual(fixture.scripts, []);
  });
  test(`conversation ownership latches a mid-lease round trip (${Host === BrowserHost ? "desktop" : "portable"})`, async () => {
    const fixture = conversationOwnershipFixture(Host);
    fixture.navigate("https://chatgpt.com/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    fixture.navigate(fixture.originalUrl);
    await fixture.host.endTurn(fixture.tab.traceId, 17, "completed", false, undefined, true, false);
    assert.equal(fixture.host.turnTabs.has(fixture.tab.id), false);
    assert.deepEqual(fixture.scripts, []);
  });
  for (const home of [false, true]) test(`conversation ownership exposes a temporary lease identity (${Host === BrowserHost ? "desktop" : "portable"}, home=${home})`, async () => {
    const fixture = conversationOwnershipFixture(Host, { fresh: true, temporary: true, home });
    await fixture.host.endTurn(fixture.tab.traceId, 17, "completed", false, undefined, true, false);
    const lease = await fixture.host.beginTurn("next-trace", false, 18, fixture.tab.conversationKey);
    assert.equal(lease.reused, true);
    assert.equal(lease.conversationUrl, home ? undefined : `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`);
    assert.equal(fixture.tab.retainedLocation, `${home ? "/" : `/c/${SAVED_CONVERSATION_ID}`}?temporary-chat=true`);
    assert.deepEqual(fixture.scripts, []);
  });
}

for (const action of ["remove", "expiry"]) test(`conversation ownership checks missed navigation before ${action}`, async () => {
  const fixture = conversationOwnershipFixture();
  fixture.navigate("https://chatgpt.com/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", false);
  if (action === "expiry") {
    const now = Date.now();
    fixture.tab.status = "ready";
    fixture.tab.lastHeartbeatAt = now - 60 * 60 * 1000;
    fixture.host.lastTurnSweepAt = now - 1000;
    fixture.host.reapExpiredTurnTabs(now);
  } else fixture.host.removeTurnTab(fixture.tab, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.host.turnTabs.has(fixture.tab.id), false);
  assert.deepEqual(fixture.scripts, []);
  assert.equal(fixture.tab.ownedConversation, SAVED_CONVERSATION_ID);
});

test("hard refresh accepts Chromium's completed loading cycle even without did-finish-load", async () => {
  const calls = [];
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.reloadIgnoringCache = () => {
    calls.push("reload");
    queueMicrotask(() => {
      contents.emit("did-start-navigation", {
        url: "https://chatgpt.com/?temporary-chat=true",
        isMainFrame: true,
        isSameDocument: false,
      });
      contents.emit("did-stop-loading");
    });
  };
  contents.stop = () => calls.push("stop");
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: { webContents: contents },
    setState: patch => calls.push(["state", patch]),
  });

  await fixture.hardRefreshHome(100);

  assert.deepEqual(calls.filter(call => call === "reload" || call === "stop"), ["reload"]);
  assert.equal(contents.listenerCount("did-start-navigation"), 0);
  assert.equal(contents.listenerCount("did-stop-loading"), 0);
  assert.equal(contents.listenerCount("did-finish-load"), 0);
});

test("hard refresh resolves on a fresh main-frame DOM even when loading never stops", async () => {
  const calls = [];
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.reloadIgnoringCache = () => {
    calls.push("reload");
    queueMicrotask(() => {
      contents.emit("did-navigate", {}, "https://chatgpt.com/?temporary-chat=true", 200, "OK");
      contents.emit("dom-ready");
    });
  };
  contents.stop = () => calls.push("stop");
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: { webContents: contents },
    setState() {},
  });

  await fixture.hardRefreshHome(100);

  assert.deepEqual(calls, ["reload"]);
  assert.equal(contents.listenerCount("did-navigate"), 0);
  assert.equal(contents.listenerCount("dom-ready"), 0);
});

test("hard refresh ignores an old loading stop before its own main-frame navigation", async () => {
  const calls = [];
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.reloadIgnoringCache = () => {
    calls.push("reload");
    queueMicrotask(() => {
      contents.emit("did-stop-loading");
      contents.emit("did-start-navigation", {
        url: "https://chatgpt.com/?temporary-chat=true",
        isMainFrame: false,
        isSameDocument: false,
      });
      contents.emit("did-finish-load");
      contents.emit("did-start-navigation", {
        url: "https://chatgpt.com/?temporary-chat=true",
        isMainFrame: true,
        isSameDocument: false,
      });
      contents.emit("did-stop-loading");
    });
  };
  contents.stop = () => calls.push("stop");
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: { webContents: contents },
    setState: patch => calls.push(["state", patch]),
  });

  await fixture.hardRefreshHome(100);

  assert.deepEqual(calls.filter(call => call === "reload" || call === "stop"), ["reload"]);
  assert.equal(contents.listenerCount("did-start-navigation"), 0);
  assert.equal(contents.listenerCount("did-stop-loading"), 0);
  assert.equal(contents.listenerCount("did-finish-load"), 0);
});

test("hard refresh timeout cannot become success when stopping emits did-stop-loading", async () => {
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  contents.reloadIgnoringCache = () => {};
  contents.stop = () => contents.emit("did-stop-loading");
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: { webContents: contents },
    setState() {},
  });

  const keepTestAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(
      fixture.hardRefreshHome(5),
      /ChatGPT hard refresh did not finish within 60 seconds/,
    );
  } finally {
    clearTimeout(keepTestAlive);
  }
});

test("launcher session refresh resolves persisted authentication before setup actions", async () => {
  const calls = [];
  const fixture = {
    state: { authenticated: false },
    snapshot: () => ({ authenticated: true }),
    setState: (patch) => calls.push(["state", patch]),
    probeAuthentication: async () => {
      calls.push(["probe"]);
      return { authenticated: true };
    },
    withManualOperation: async (name, action) => {
      calls.push(["operation", name]);
      return await action();
    },
    view: {
      webContents: {
        getURL: () => IDLE_BROWSER_URL,
        loadURL: async (url) => calls.push(["load", url]),
      },
    },
  };

  const state = await BrowserHost.prototype.refreshAuthentication.call(fixture);

  assert.deepEqual(state, { authenticated: true });
  assert.deepEqual(calls, [
    ["operation", "session refresh"],
    ["state", { status: "loading", message: "Checking saved ChatGPT session" }],
    ["load", "https://chatgpt.com/"],
    ["probe"],
    ["state", { status: "ready", message: "ChatGPT is ready" }],
  ]);
});

test("concurrent launcher session refresh requests share one browser operation", async () => {
  let finishProbe;
  let operations = 0;
  const fixture = {
    sessionRefreshOperation: null,
    state: { authenticated: false },
    snapshot: () => ({ authenticated: true }),
    setState() {},
    probeAuthentication: async () => await new Promise((resolve) => { finishProbe = resolve; }),
    withManualOperation: async (_name, action) => {
      operations += 1;
      return await action();
    },
    view: { webContents: {
      // Already on the new chat, so the refresh probes at once.
      getURL: () => "https://chatgpt.com/",
      loadURL: async () => {},
    } },
  };

  const first = BrowserHost.prototype.refreshAuthentication.call(fixture);
  const second = BrowserHost.prototype.refreshAuthentication.call(fixture);
  assert.equal(first, second);
  assert.equal(operations, 1);
  finishProbe({ authenticated: true });
  await first;
  assert.equal(fixture.sessionRefreshOperation, null);
});

// Live 2026-11-13: ChatGPT's own "Log out" sat on "Logging out..." (its navigation to a sign-out address
// was cancelled as a sign-in), and Log out, Remove account and the address bar were all refused while an
// automatic MCP connector setup ran.
test("a sign-out address is not taken for a sign-in", () => {
  for (const url of ["https://chatgpt.com/auth/logout", "https://auth.openai.com/logout?returnTo=https%3A%2F%2Fchatgpt.com",
    "https://auth0.openai.com/v2/logout", "https://login.microsoftonline.com/common/oauth2/v2.0/logout",
    "https://accounts.google.com/Logout", "https://auth.openai.com/sign-out"]) assert.equal(signOutUrl(url), true, url);
  for (const url of ["https://chatgpt.com/auth/login", "https://chatgpt.com/login", "https://accounts.google.com/o/oauth2/v2/auth",
    "https://auth.openai.com/authorize?client_id=x", "https://example.com/logout", "https://chatgpt.com/c/logout-notes",
    "not a url"]) assert.equal(signOutUrl(url), false, url);
});

// Live 2026-11-18: "open the platform sign in on my chrome ... remember on its account related session".
// Chrome's OpenAI cookies join the shown account's own session; its ChatGPT session stays untouched.
function platformLoginFixture({ account = { id: "user-Account00000000000001", email: "a@example.test" }, chrome = account, origin = "https://platform.openai.com" } = {}) {
  const set = [], calls = { targets: [], completed: [], cleaned: 0 };
  const cookie = (domain, name, extra = {}) => ({ name, value: "fixture-only", domain, path: "/", secure: true, httpOnly: true, sameSite: "Lax", expires: 1_900_000_000, ...extra });
  const transfer = {
    storageState: { origins: [], cookies: [cookie("auth.openai.com", "__Host-usc_fixture"), cookie(".openai.com", "oai-sc"),
      cookie(".chatgpt.com", "__Secure-next-auth.session-token"), cookie("chatgpt.com", "oai-chat")] },
    expectedUser: chrome, origin, source: "approved-chrome-profile-connector",
    assertCurrent() {}, complete: (verified) => calls.completed.push(verified), cleanup: async () => { calls.cleaned++; },
  };
  const contents = { isDestroyed: () => false, session: { resolveProxy: async () => "DIRECT",
    cookies: { set: async (value) => { set.push(value); }, flushStore: async () => {} } } };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    destroyed: false, partition: "persist:account", view: { webContents: contents }, logger: { info() {}, warn() {} },
    readSessionUser: async () => account,
    loginWithPasskey: async (partition, options) => { calls.targets.push([partition, options.target]); return transfer; },
  });
  return { host, set, calls };
}

test("Platform's sign-in from Chrome joins the account's own session, OpenAI cookies only", async () => {
  for (const origin of ["https://platform.openai.com", "https://chatgpt.com"]) { // connector 1.2.0, and 1.1's ChatGPT capture
    const { host, set, calls } = platformLoginFixture({ origin });
    assert.deepEqual(await host.runPlatformChromeLogin(), { imported: 2 });
    assert.deepEqual(calls.targets, [["persist:account", "platform"]]);
    assert.deepEqual(set.map((cookie) => [cookie.name, cookie.domain ?? "(host only)"]),
      [["__Host-usc_fixture", "(host only)"], ["oai-sc", ".openai.com"]], "ChatGPT's own session cookies are not replaced");
    assert.deepEqual(calls.completed, [true]);
    assert.equal(calls.cleaned, 1);
  }
});

test("Platform's sign-in from Chrome is refused untouched for another ChatGPT login, or none", async () => {
  for (const chrome of [{ id: "user-Other0000000000000002", email: "b@example.test" }, null]) {
    const { host, set, calls } = platformLoginFixture({ chrome });
    await assert.rejects(host.runPlatformChromeLogin(), chrome ? /Chrome is signed in to b@example\.test, not a@example\.test, so nothing was added/
      : /Chrome did not say which ChatGPT account/);
    assert.deepEqual(set, []);
    assert.deepEqual(calls.completed, [false]);
    assert.equal(calls.cleaned, 1);
  }
  const { host, calls } = platformLoginFixture({ account: null });
  await assert.rejects(host.runPlatformChromeLogin(), /Sign in to this account's ChatGPT first/);
  assert.deepEqual(calls.targets, [], "Chrome is not asked before the account is known");
});

// Live 2026-11-17: an account the MCP setup stopped at platform.openai.com/login could not sign in to
// Platform in the Browser tab. Platform's own Continue buttons go to auth.openai.com, and the tab handed
// that to Chrome's ChatGPT sign-in, which only showed ChatGPT again.
test("a tab of the person's own keeps a sign-in Platform starts, and hands ChatGPT's to Chrome", () => {
  const chrome = [];
  let openHandler;
  const contents = Object.assign(new EventEmitter(), {
    page: "",
    getURL() { return this.page; },
    setWindowOpenHandler(handler) { openHandler = handler; },
  });
  const tab = { id: "user-tab", view: { webContents: contents } };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    externalLogin: true,
    userTabs: new Map([[tab.id, tab]]),
    getBrowserInteractionMode: () => "automatic",
    bindBrowserKeys() {},
    requestChromeLogin: (from) => chrome.push(from),
    createAuthView: () => ({}),
  });
  host.bindUserTabContents(tab);
  const navigate = (from, to) => {
    contents.page = from;
    let prevented = false;
    contents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, to);
    return prevented;
  };
  const open = (from, to) => {
    contents.page = from;
    return openHandler({ url: to });
  };
  assert.equal(navigate("https://platform.openai.com/login", "https://auth.openai.com/authorize?client_id=x"), false);
  assert.equal(navigate("https://auth.openai.com/log-in", "https://accounts.google.com/o/oauth2/v2/auth"), false);
  assert.equal(navigate("https://platform.openai.com/settings/organization/tunnels", "https://platform.openai.com/login"), false);
  // Live 2026-11-18: Platform's login continues to chatgpt.com/auth. Handed to Chrome, a signed-in
  // account only showed ChatGPT's home again, and the Platform sign-in never appeared.
  assert.equal(navigate("https://platform.openai.com/login", "https://chatgpt.com/auth/login"), false);
  assert.equal(navigate("https://auth.openai.com/authorize?client_id=x", "https://chatgpt.com/auth/login"), false);
  assert.equal(open("https://platform.openai.com/login", "https://auth.openai.com/authorize?client_id=x").action, "allow");
  assert.equal(open("https://platform.openai.com/login", "https://chatgpt.com/auth/login").action, "allow");
  assert.equal(chrome.length, 0);
  assert.equal(navigate("https://chatgpt.com/", "https://auth.openai.com/authorize?client_id=x"), true);
  assert.equal(navigate("https://chatgpt.com/", "https://chatgpt.com/auth/login"), true);
  assert.equal(open("https://chatgpt.com/", "https://auth.openai.com/authorize?client_id=x").action, "deny");
  assert.equal(chrome.length, 3);
  assert.equal(navigate("https://chatgpt.com/", "https://auth.openai.com/logout"), false);
  host.getBrowserInteractionMode = () => "manual";
  assert.equal(navigate("https://chatgpt.com/", "https://auth.openai.com/authorize?client_id=x"), false);
  assert.equal(open("https://chatgpt.com/", "https://auth.openai.com/authorize?client_id=x").action, "allow");
});

// Live 2026-11-20: the shown Browser tab (bindWebContents) still handed Platform's
// Continue / auth.openai.com navigation to Chrome, so Official Connect could not finish Platform sign-in.
test("the shown Browser tab keeps a sign-in Platform starts, and hands ChatGPT's to Chrome", () => {
  const chrome = [];
  let openHandler = null;
  const contents = Object.assign(new EventEmitter(), {
    page: "",
    getURL() { return this.page; },
    setWindowOpenHandler(handler) { openHandler = handler; },
  });
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    externalLogin: true,
    view: { webContents: contents },
    getBrowserInteractionMode: () => "automatic",
    bindBrowserKeys() {},
    requestChromeLogin: (from) => chrome.push(from),
    createAuthView: () => ({ id: "auth-view" }),
    setState() {},
  });
  host.bindWebContents(contents);
  const navigate = (from, to) => {
    contents.page = from;
    let prevented = false;
    contents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, to);
    return prevented;
  };
  assert.equal(navigate("https://platform.openai.com/login", "https://auth.openai.com/authorize?client_id=x"), false);
  assert.equal(navigate("https://auth.openai.com/log-in", "https://accounts.google.com/o/oauth2/v2/auth"), false);
  assert.equal(navigate("https://platform.openai.com/settings/organization/tunnels", "https://platform.openai.com/login"), false);
  assert.equal(chrome.length, 0);
  assert.equal(navigate("https://chatgpt.com/", "https://auth.openai.com/authorize?client_id=x"), true);
  // Platform's login continues to chatgpt.com/auth (live 2026-11-18): that stays in the tab too.
  assert.equal(navigate("https://platform.openai.com/login", "https://chatgpt.com/auth/login"), false);
  assert.equal(chrome.length, 1);
  assert.equal(navigate("https://chatgpt.com/", "https://auth.openai.com/logout"), false);
  contents.page = "https://platform.openai.com/login";
  const platformPopup = openHandler({ url: "https://auth.openai.com/authorize?client_id=x" });
  assert.equal(platformPopup.action, "allow");
  assert.equal(chrome.length, 1);
  contents.page = "https://chatgpt.com/";
  const chatgptPopup = openHandler({ url: "https://auth.openai.com/authorize?client_id=x" });
  assert.equal(chatgptPopup.action, "deny");
  assert.equal(chrome.length, 2);
  host.getBrowserInteractionMode = () => "manual";
  assert.equal(navigate("https://chatgpt.com/", "https://auth.openai.com/authorize?client_id=x"), false);
});

function operationFixture(states = []) {
  return Object.assign(Object.create(BrowserHost.prototype), {
    ready: async () => {},
    turnTabs: new Map(),
    manualOperation: null,
    manualOperationStop: null,
    manualOperationSettled: null,
    activateHomeSurface() {},
    setState: (state) => states.push(state),
    logger: { info() {}, warn() {} },
    view: { webContents: { isDestroyed: () => false, setBackgroundThrottling() {} } },
  });
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test("the person's own action stops MCP connector setup at once and leaves no error on the browser", async () => {
  const states = [];
  const host = operationFixture(states);
  const running = host.withManualOperation("MCP connector creation", () => new Promise((_resolve, reject) => {
    // The setup's hidden window closes on the signal; the step it was on then rejects.
    host.operationSignal().addEventListener("abort", () => reject(new Error("window closed")), { once: true });
  }), { preserveSurface: true, stoppable: true });
  const outcome = running.then(() => null, error => error);
  while (!host.manualOperation) await nextTurn();
  assert.equal(host.operationSignal().aborted, false);

  assert.equal(await host.stopOperationFor("ChatGPT logout"), true);
  assert.equal((await outcome)?.message, "window closed");
  assert.equal(host.manualOperation, null);
  assert.equal(host.operationSignal(), null);
  assert.deepEqual(states.filter(state => state.status === "error"), [], "a stopped setup is not a browser error");
  assert.equal(await host.stopOperationFor("ChatGPT logout"), false, "nothing left to stop");
});

test("an operation that is not stoppable keeps the browser, and one that will not stop is reported", async () => {
  const host = operationFixture();
  let finish;
  const login = host.withManualOperation("ChatGPT login", () => new Promise(resolve => { finish = resolve; }));
  while (!host.manualOperation) await nextTurn();
  assert.equal(await host.stopOperationFor("account removal"), false);
  assert.equal(host.manualOperation, "ChatGPT login");
  finish("done");
  assert.equal(await login, "done");

  const stuck = host.withManualOperation("MCP connector creation", () => new Promise(() => {}), { stoppable: true });
  void stuck;
  while (!host.manualOperation) await nextTurn();
  // The stop's own timer never holds the app open (unref), so this test holds the loop meanwhile.
  const keepAlive = setTimeout(() => {}, 5_000);
  await assert.rejects(host.stopOperationFor("ChatGPT logout", { timeoutMs: 20 }), /MCP connector creation did not stop in time/);
  clearTimeout(keepAlive);
});

// The person chose background MCP checks (2026-11-24). A check holds the browser 30-50 s per account,
// and a chat turn or the helper's session check that came meanwhile failed as "ChatGPT browser is busy
// with MCP connector creation". A background check now stops for them; a Connect the person asked for
// keeps the browser as before.
const backgroundCheck = (host, step = () => new Promise(() => {})) => host.withManualOperation("MCP connector creation", async () => {
  const signal = host.operationSignal();
  const closed = new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("window closed")), { once: true }));
  return await Promise.race([step(signal), closed]);
}, { preserveSurface: true, stoppable: true, yieldsToChats: true });

test("a background MCP check stops for a chat turn or session check; a Connect the person asked for does not", async () => {
  const host = operationFixture();
  const started = [];
  host.startTurnTab = async (traceId) => { started.push([traceId, host.manualOperation, host.chatStarting()]); return { tabId: traceId }; };
  host.runSessionInspection = async () => { started.push(["inspect", host.manualOperation]); return { authenticated: true }; };

  let check = backgroundCheck(host).catch(error => error.message);
  while (!host.manualOperation) await nextTurn();
  assert.equal(host.manualOperationYieldsToChats, true);
  assert.deepEqual(await host.beginTurn("trace-1", false, 1, "key"), { tabId: "trace-1" });
  assert.equal(await check, "window closed");
  assert.deepEqual(started, [["trace-1", null, true]], "the turn starts once the check let go, still marked as starting");
  assert.equal(host.chatStarting(), false);
  assert.equal(host.manualOperationYieldsToChats, false);

  check = backgroundCheck(host).catch(error => error.message);
  while (!host.manualOperation) await nextTurn();
  assert.deepEqual(await host.inspectSession(false), { authenticated: true });
  assert.equal(await check, "window closed");
  assert.deepEqual(started[1], ["inspect", "session inspection"]);

  // A Connect the person asked for: no yieldsToChats. The turn keeps today's busy error and the Connect runs on.
  let finish;
  const connect = host.withManualOperation("MCP connector creation", () => new Promise(resolve => { finish = resolve; }),
    { preserveSurface: true, stoppable: true });
  while (!host.manualOperation) await nextTurn();
  assert.equal(host.manualOperationYieldsToChats, false);
  delete host.startTurnTab;
  await assert.rejects(host.beginTurn("trace-2", false, 1, "key"), /busy with MCP connector creation/);
  assert.equal(host.operationSignal().aborted, false, "the person's Connect is not stopped");
  assert.equal(host.chatStarting(), false);
  finish("connected");
  assert.equal(await connect, "connected");
});

test("no background check takes the browser while a chat is taking it", async () => {
  const host = operationFixture();
  let release;
  host.startTurnTab = () => new Promise(resolve => { release = resolve; });
  const turn = host.beginTurn("trace", false, 1, "key");
  while (!release) await nextTurn();
  assert.equal(host.chatStarting(), true);
  await assert.rejects(backgroundCheck(host, async () => "ran"), /starting a chat/);
  assert.equal(host.manualOperation, null);
  release({ tabId: "trace" });
  assert.deepEqual(await turn, { tabId: "trace" });
  assert.equal(host.chatStarting(), false);
  assert.equal(await backgroundCheck(host, async () => "ran"), "ran");

  host.startTurnTab = async () => { throw new Error("tab failed"); };
  await assert.rejects(host.beginTurn("trace", false, 1, "key"), /tab failed/);
  assert.equal(host.chatStarting(), false, "a start that failed is no longer starting");
});

test("a stop waits for a step that is changing ChatGPT, then closes the check", async () => {
  const host = operationFixture();
  const order = [];
  let finishCreate;
  const check = backgroundCheck(host, async (signal) => {
    signal.addEventListener("abort", () => order.push("abort"), { once: true });
    await host.whileChangingChatGpt(() => new Promise(resolve => { finishCreate = () => { order.push("created"); resolve(); }; }));
    return await new Promise(() => {});
  }).catch(error => error.message);
  while (!finishCreate) await nextTurn();
  const stopping = host.stopOperationFor("a chat turn");
  for (let i = 0; i < 5; i++) await nextTurn();
  assert.equal(host.operationSignal().aborted, false, "Create is not cut off");
  finishCreate();
  assert.equal(await stopping, true);
  assert.equal(await check, "window closed");
  assert.deepEqual(order, ["created", "abort"]);
  assert.equal(host.operationChange, null);

  // A step that outlasts the stop's time is reported, as an operation that will not stop is.
  assert.equal(await host.whileChangingChatGpt(async () => 5), 5);
  const stuck = backgroundCheck(host, () => host.whileChangingChatGpt(() => new Promise(() => {})));
  void stuck.catch(() => {});
  while (!host.operationChange) await nextTurn();
  const keepAlive = setTimeout(() => {}, 5_000);
  await assert.rejects(host.stopOperationFor("a chat turn", { timeoutMs: 20 }), /did not stop in time/);
  clearTimeout(keepAlive);
});

test("the address bar works while MCP connector setup runs in its own hidden window", () => {
  const calls = [];
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    selectedTabId: "user-tab",
    userTabs: new Map([["user-tab", { id: "user-tab", view: { webContents: { reload: () => calls.push("reload-user") } } }]]),
    turnTabs: new Map(),
    authView: null,
    view: { webContents: { reload: () => calls.push("reload-home") } },
    manualOperation: "MCP connector creation",
    manualOperationYields: false,
    manualOperationStop: new AbortController(),
    snapshot() { return { activeTabId: this.selectedTabId }; },
  });
  assert.equal(host.navigate("reload").activeTabId, "user-tab");
  assert.deepEqual(calls, ["reload-user"]);
  // An operation that works on the shown page (a sign-in, a logout) still holds the address bar.
  Object.assign(host, { manualOperation: "ChatGPT logout", manualOperationStop: null });
  assert.throws(() => host.navigate("reload"), /Browser navigation is locked during ChatGPT logout/);
});

test("logout and sign-in stop a running MCP connector setup before they take the browser", async () => {
  const calls = [];
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    state: { authenticated: false },
    loginOperation: null,
    sessionRefreshOperation: null,
    manualOperationStop: new AbortController(),
    stopOperationFor: async (action) => { calls.push(`stop:${action}`); return true; },
    withManualOperation: async (name) => { calls.push(`run:${name}`); return name; },
  });
  assert.equal(await host.logout(), "ChatGPT logout");
  assert.equal(await host.openPasskeyLogin(), "ChatGPT passkey login");
  assert.deepEqual(calls, ["stop:ChatGPT logout", "run:ChatGPT logout", "stop:ChatGPT sign-in", "run:ChatGPT passkey login"]);
});

// Live 2026-11-17: ChatGPT revoked accounts' sign-ins while /api/auth/session still gave a token. Sign in
// skipped an account that read as signed in, so the card's Sign in again needs `again` to really sign in.
test("signing in again runs the sign-in for an account that reads as signed in; plain sign-in only shows it", async () => {
  const calls = [];
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    externalLogin: true, state: { authenticated: true }, loginOperation: null, sessionRefreshOperation: null, manualOperationStop: null,
    activateHomeSurface: () => calls.push("home"), show: () => calls.push("show"), snapshot: () => ({ shown: true }),
    withManualOperation: async (name) => { calls.push(`run:${name}`); return name; },
  });
  assert.deepEqual(await host.openLogin(), { shown: true });
  assert.deepEqual(calls, ["home", "show"], "a signed-in account is only shown");
  calls.length = 0;
  assert.equal(await host.openLogin({ again: true }), "ChatGPT passkey login");
  assert.deepEqual(calls, ["run:ChatGPT passkey login"], "again: Chrome's sign-in runs and replaces the session");
});

test("a sign-in the page asks for after its own Log out checks the session before opening", async () => {
  const calls = [];
  const contents = { session: {} };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    destroyed: false,
    view: { webContents: contents },
    state: { authenticated: true },
    probeAuthentication: async () => { calls.push("probe"); host.state.authenticated = false; return { authenticated: false }; },
    openPasskeyLogin: async () => { calls.push(`sign-in:${host.state.authenticated ? "signed-in" : "signed-out"}`); },
    setState() {},
  });
  host.requestChromeLogin(contents);
  await nextTurn();
  assert.deepEqual(calls, ["probe", "sign-in:signed-out"]);
});

test("manual browser operations disable background throttling until completion", async () => {
  const throttling = [];
  const surfaces = [];
  const fixture = {
    ready: async () => surfaces.push("ready"),
    activeTraceId: null,
    manualOperation: null,
    activateHomeSurface: () => surfaces.push("home"),
    setState() {},
    view: {
      webContents: {
        isDestroyed: () => false,
        setBackgroundThrottling: (enabled) => throttling.push(enabled),
      },
    },
  };

  const result = await BrowserHost.prototype.withManualOperation.call(fixture, "hidden check", async () => "ok");

  assert.equal(result, "ok");
  assert.deepEqual(surfaces, ["ready", "home"]);
  assert.deepEqual(throttling, [false, true]);
  assert.equal(fixture.manualOperation, null);
});

test("manual operations show the home surface without discarding retained task tabs", () => {
  const events = [];
  const taskTab = { id: "tab-ready", status: "ready" };
  const fixture = {
    selectedTabId: taskTab.id,
    turnTabs: new Map([[taskTab.id, taskTab]]),
    visible: true,
    surfaceActive: true,
    activeView: () => ({ webContents: { focus: () => events.push("focus") } }),
    syncViewVisibility: () => events.push("visibility"),
    snapshot: () => ({ activeTabId: "home" }),
    publishState: () => events.push("publish"),
    writeDescriptor: () => events.push("descriptor"),
  };

  BrowserHost.prototype.activateHomeSurface.call(fixture);

  assert.equal(fixture.selectedTabId, "home");
  assert.equal(fixture.turnTabs.size, 1);
  assert.deepEqual(events, ["visibility", "focus", "publish", "descriptor"]);
});

test("selected home surface remains represented while task tabs are retained", () => {
  const { webContents } = createContents();
  const taskTab = { id: "tab-ready", traceId: "trace_ready" };
  const fixture = {
    selectedTabId: "home",
    turnTabs: new Map([[taskTab.id, taskTab]]),
    state: {
      title: "ChatGPT",
      status: "signed-out",
      loading: false,
      visible: true,
      surfaceActive: true,
    },
    visible: true,
    surfaceActive: true,
    activeView: () => ({ webContents }),
    selectedTurnTab: () => null,
    selectedUserTab: () => null,
    tabSnapshot: (tab) => ({ id: tab.id, traceId: tab.traceId, active: false }),
  };

  const snapshot = BrowserHost.prototype.snapshot.call(fixture);

  assert.equal(snapshot.activeTabId, "home");
  assert.deepEqual(snapshot.tabs.map((tab) => tab.id), ["home", "tab-ready"]);
  assert.equal(snapshot.tabs[0].active, true);
});

test("selecting a task tab shows and focuses its owned Playwright surface", () => {
  const visibility = [];
  const focused = [];
  const makeView = (id) => ({
    setBounds() {},
    setVisible: (visible) => visibility.push([id, visible]),
    webContents: {
      disableDeviceEmulation() {},
      enableDeviceEmulation() {},
      focus: () => focused.push(id),
    },
  });
  const first = { id: "tab-first", status: "running", view: makeView("first") };
  const second = { id: "tab-second", status: "running", view: makeView("second") };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    view: makeView("home"),
    turnTabs: new Map([[first.id, first], [second.id, second]]),
    selectedTabId: first.id,
    visible: true,
    surfaceActive: true,
    boundsReady: true,
    bounds: { x: 260, y: 78, width: 800, height: 600 },
    authView: null,
    window: {
      getContentSize: () => [1120, 720],
      isMinimized: () => false,
      isVisible: () => true,
    },
    snapshot: () => ({ activeTabId: fixture.selectedTabId }),
    publishState() {},
    writeDescriptor() {},
  });

  const state = BrowserHost.prototype.selectTab.call(fixture, second.id);

  assert.equal(fixture.selectedTabId, second.id);
  assert.deepEqual(visibility, [
    ["home", true],
    ["first", true],
    ["second", true],
  ]);
  assert.deepEqual(focused, ["second"]);
  assert.equal(state.activeTabId, second.id);
});

test("a stale helper cannot end a replacement turn with the same trace id", async () => {
  const turnTabs = new Map([["tab-1", {
    id: "tab-1",
    traceId: "trace_same_retry",
    helperPid: 222,
  }]]);
  await assert.rejects(
    BrowserHost.prototype.endTurn.call(
      { turnTabs, closedTurnOwners: new Map() },
      "trace_same_retry",
      111,
      "failed",
      false,
      "stale helper exited",
    ),
    /Browser helper ownership mismatch: expected 222, received 111/,
  );
});

test("closing a running browser tab reports terminal user cancellation to its helper", async () => {
  const closed = [];
  const tab = {
    id: "tab-running",
    traceId: "trace_running",
    helperPid: 333,
    status: "running",
    view: {
      webContents: { isDestroyed: () => false, close: () => closed.push("contents") },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    userCancelledTurnOwners: new Map(),
    selectedTabId: tab.id,
    window: { contentView: { removeChildView: () => closed.push("view") } },
    syncViewVisibility() {},
    snapshot: () => ({ tabs: [] }),
    publishState() {},
    writeDescriptor() {},
    cancelTurn: async (traceId) => closed.push(`cancel:${traceId}`),
    logger: { info() {} },
  });

  await BrowserHost.prototype.closeTab.call(fixture, tab.id);

  assert.deepEqual(closed, ["cancel:trace_running", "view", "contents"]);
  assert.equal(fixture.closedTurnOwners.get("trace_running"), 333);
  assert.equal(fixture.userCancelledTurnOwners.get("trace_running"), 333);
  assert.equal(fixture.selectedTabId, "home");
  await assert.rejects(
    BrowserHost.prototype.beginTurn.call(fixture, tab.traceId, false, 444),
    error => error?.code === "turn_cancelled",
  );

  assert.deepEqual(
    await BrowserHost.prototype.endTurn.call(
      fixture,
      tab.traceId,
      tab.helperPid,
      "failed",
      false,
      "page closed",
    ),
    { cancelledByUser: true },
  );
  assert.equal(fixture.closedTurnOwners.has("trace_running"), false);
  assert.equal(fixture.userCancelledTurnOwners.get("trace_running"), 333);
});

test("a failed runtime cancellation keeps the running DOM attached", async () => {
  const closed = [];
  const tab = {
    id: "tab-cancel-failed",
    traceId: "trace_cancel_failed",
    helperPid: 334,
    status: "running",
    view: {
      webContents: { isDestroyed: () => false, close: () => closed.push("contents") },
    },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    userCancelledTurnOwners: new Map(),
    selectedTabId: tab.id,
    window: { contentView: { removeChildView: () => closed.push("view") } },
    syncViewVisibility() {},
    snapshot: () => ({ tabs: [] }),
    publishState() {},
    writeDescriptor() {},
    cancelTurn: async () => { throw new Error("runtime cancellation unavailable"); },
    logger: { info() {} },
  });

  await assert.rejects(
    BrowserHost.prototype.closeTab.call(fixture, tab.id),
    /runtime cancellation unavailable/,
  );

  assert.equal(fixture.turnTabs.get(tab.id), tab);
  assert.equal(tab.status, "running");
  assert.deepEqual(closed, []);
});

test("a repeated start of a turn waits for its tab to load, and opens a new one if that load failed", async () => {
  // The helper's first start gave up while the tab still loaded ChatGPT; its retry got the
  // half-loaded tab at once and the turn failed ("ChatGPT did not complete the context handoff").
  const fixtureWith = (tab, events) => Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[tab.id, tab]]),
    userCancelledTurnOwners: new Map(),
    selectedTabId: "home",
    syncViewVisibility: () => {},
    snapshot: () => ({ tabs: [] }),
    publishState: () => {},
    writeDescriptor: () => {},
    logger: { info: (event) => events.push(event) },
  });
  const loadingTab = (surfaceReady) => ({
    id: "tab-loading", surfaceId: "surface-loading", traceId: "trace_same", interactionMode: "automatic",
    helperPid: 333, status: "running", loading: true, initializingSurface: true, bootstrapReady: false, surfaceReady,
    view: { webContents: { isDestroyed: () => false, setBackgroundThrottling: () => {} } },
  });

  let finishLoad;
  const loaded = loadingTab(new Promise((resolve) => { finishLoad = resolve; }));
  let events = [];
  const fixture = fixtureWith(loaded, events);
  let settled = false;
  const pending = BrowserHost.prototype.beginTurn.call(fixture, "trace_same", false, 333).then((lease) => { settled = true; return lease; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "the half-loaded tab is not handed back");
  loaded.initializingSurface = false;
  finishLoad();
  assert.deepEqual(await pending, { surfaceId: "surface-loading", tabId: "tab-loading", reused: false, connectorBound: false });
  assert.deepEqual(events, ["browser.tab_reuse_waits_for_surface", "browser.tab_reused"]);

  // A load that failed removed its tab (createTurnTab's catch): the turn gets a fresh one.
  let failLoad;
  const failed = loadingTab(new Promise((_resolve, reject) => { failLoad = reject; }));
  events = [];
  const retry = fixtureWith(failed, events);
  const created = [];
  retry.createTurnTab = async (traceId, _pid, _key, _connector, _thread, _account, startRequest) => {
    created.push(traceId);
    const tab = { id: "tab-new", surfaceId: "surface-new", startRequest };
    retry.turnTabs.set(tab.id, tab);
    return tab;
  };
  const restarted = BrowserHost.prototype.beginTurn.call(retry, "trace_same", false, 333);
  await new Promise((resolve) => setImmediate(resolve));
  retry.turnTabs.delete(failed.id);
  failLoad(new Error("Browser idle document failed (-3)"));
  assert.deepEqual(await restarted, { surfaceId: "surface-new", tabId: "tab-new", reused: false, connectorBound: false });
  assert.deepEqual(created, ["trace_same"]);
});

test("a later provider round reuses only its exact connector-bound conversation", async () => {
  const throttling = [];
  const conversationKey = "a".repeat(64);
  const tab = {
    id: "tab-reused",
    surfaceId: "surface-reused",
    traceId: "trace_previous",
    conversationKey,
    connectorIdentity: "Codex Native2",
    connectorBound: true,
    interactionMode: "automatic",
    helperPid: 111,
    status: "ready",
    loading: false,
    message: "Task completed",
    bootstrapReady: true,
    retainedLocation: `/c/${SAVED_CONVERSATION_ID}`,
    view: {
      webContents: {
        isDestroyed: () => false,
        // Saved-chat history may add query state; the conversation path is what is pinned.
        getURL: () => `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}?model=auto`,
        setBackgroundThrottling: (enabled) => throttling.push(enabled),
      },
    },
  };
  const events = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[tab.id, tab]]),
    userCancelledTurnOwners: new Map(),
    selectedTabId: "home",
    syncViewVisibility: () => events.push("visible"),
    snapshot: () => ({ tabs: [] }),
    publishState: () => events.push("published"),
    writeDescriptor: () => events.push("descriptor"),
    logger: { info: (event) => events.push(event) },
  });

  const lease = await BrowserHost.prototype.beginTurn.call(
    fixture,
    "trace_next",
    false,
    222,
    conversationKey,
    "Codex Native2",
  );

  assert.deepEqual(lease, {
    surfaceId: "surface-reused",
    tabId: "tab-reused",
    reused: true,
    connectorBound: true,
    conversationUrl: `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`,
  });
  assert.equal(tab.traceId, "trace_next");
  assert.equal(tab.helperPid, 222);
  assert.equal(tab.status, "running");
  assert.equal(tab.loading, true);
  assert.equal(tab.message, "ChatGPT is working");
  assert.equal(tab.bootstrapReady, true);
  assert.equal(fixture.selectedTabId, tab.id);
  assert.deepEqual(throttling, [false]);
  assert.deepEqual(events, ["visible", "published", "descriptor", "browser.tab_reused"]);
});

for (const [useSavedChats, retainedLocation, nowAt] of [
  // The user opened one of their own saved chats in the retained tab's history sidebar.
  [true, `/c/${SAVED_CONVERSATION_ID}`, "https://chatgpt.com/c/11111111-2222-4333-8444-555555555555"],
  [true, `/c/${SAVED_CONVERSATION_ID}`, "https://chatgpt.com/"],
  [true, `/c/${SAVED_CONVERSATION_ID}`, "https://chatgpt.com/g/g-project/project"],
  // A Temporary Chat tab that lost its flag now shows a saved conversation.
  [false, "/?temporary-chat=true", `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`],
  // The setting changed since the turn was retained.
  [true, "/?temporary-chat=true", "https://chatgpt.com/?temporary-chat=true"],
  // A tab retained before this pin existed has no recorded conversation.
  [true, undefined, `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`],
]) test(`a retained tab that left its conversation is released, never typed into (${nowAt}, saved=${useSavedChats})`, async () => {
  const conversationKey = "f".repeat(64);
  const removed = [];
  const retained = {
    id: "retained-moved", surfaceId: "surface-moved", traceId: "trace_previous", conversationKey,
    connectorIdentity: "Codex Native2", connectorBound: true, interactionMode: "automatic", status: "ready",
    retainedLocation,
    view: { webContents: { isDestroyed: () => false, getURL: () => nowAt, setBackgroundThrottling() {} } },
  };
  const warnings = [];
  const fixture = (created) => Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[retained.id, retained]]),
    userCancelledTurnOwners: new Map(),
    getUseSavedChats: () => useSavedChats,
    removeTurnTab(tab, abortRunning) { removed.push([tab.id, abortRunning]); this.turnTabs.delete(tab.id); },
    async createTurnTab(_trace, _pid, _key, _connector, _thread, _account, startRequest) {
      created.startRequest = startRequest;
      this.turnTabs.set(created.id, created);
      return created;
    },
    writeDescriptor() {}, syncViewVisibility() {}, publishState() {},
    snapshot: () => ({ tabs: [] }),
    logger: { info() {}, warn: (event) => warnings.push(event) },
  });

  // An ordinary follow-up starts over in a fresh chat with the full context.
  const lease = await BrowserHost.prototype.beginTurn.call(
    fixture({ id: "fresh", surfaceId: "surface-fresh" }), "trace_next", false, 222, conversationKey, "Codex Native2",
  );
  assert.deepEqual(lease, { surfaceId: "surface-fresh", tabId: "fresh", reused: false, connectorBound: false });
  assert.deepEqual(removed, [["retained-moved", false]]);
  assert.deepEqual(warnings, ["browser.retained_conversation_moved"]);

  // A turn that can only continue (compaction) takes the existing unavailable path.
  removed.length = 0;
  await assert.rejects(
    BrowserHost.prototype.beginTurn.call(
      fixture(null), "trace_compact", false, 222, conversationKey, "Codex Native2", true,
    ),
    (error) => error.code === "retained_conversation_unavailable",
  );
  assert.deepEqual(removed, [["retained-moved", false]]);
});

for (const [useSavedChats, endedAt, expected] of [
  [true, `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`, `/c/${SAVED_CONVERSATION_ID}`],
  [false, `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}?temporary-chat=true`, `/c/${SAVED_CONVERSATION_ID}?temporary-chat=true`],
  [false, "https://chatgpt.com/?temporary-chat=true", "/?temporary-chat=true"],
  // No owned conversation page: the tab lingers for the idle time, matched by no later turn.
  [true, "https://chatgpt.com/", null],
  [true, `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}?temporary-chat=true`, null],
  [false, `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`, null],
]) test(`a completed turn pins the conversation it ended on (${endedAt}, saved=${useSavedChats})`, async () => {
  const removed = [];
  const tab = {
    id: "ending", traceId: "trace_end", helperPid: 7, conversationKey: "e".repeat(64),
    connectorIdentity: "Codex Native2", status: "running",
    view: { webContents: { isDestroyed: () => false, getURL: () => endedAt, setBackgroundThrottling() {} } },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    userCancelledTurnOwners: new Map(),
    closedTurnOwners: new Map(),
    getUseSavedChats: () => useSavedChats,
    syncPowerSaveBlocker() {}, hide() {}, writeDescriptor() {}, publishState() {},
    snapshot: () => ({ tabs: [] }),
    removeTurnTab(candidate) { removed.push(candidate.id); },
    logger: { info() {}, warn() {} },
  });
  await BrowserHost.prototype.endTurn.call(fixture, "trace_end", 7, "completed", false, undefined, true, true);
  assert.equal(tab.retainedLocation, expected ?? null);
  assert.deepEqual(removed, []);
  if (!expected) {
    assert.equal(tab.lingering, true);
    assert.equal(tab.traceId, null, "no later turn of this trace finds it");
    assert.equal(tab.conversationKey, null, "no later turn of this conversation reuses it");
  }
});

test("steering retains only the owned task tab and the next turn reuses it", async () => {
  const key = "a".repeat(64);
  const calls = [];
  const conversationUrl = `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`;
  const tab = {
    id: "task-a", surfaceId: "surface-a", traceId: "trace-a", conversationKey: key,
    nativeThreadId: "thread-task-a", url: conversationUrl,
    connectorIdentity: "Codex Native2", connectorBound: false,
    interactionMode: "automatic", helperPid: 101, status: "running", loading: true,
    view: { webContents: { isDestroyed: () => false, getURL: () => conversationUrl, setBackgroundThrottling: (value) => calls.push(["throttle-a", value]) } },
  };
  const other = { id: "task-b", traceId: "trace-b", status: "running", helperPid: 202, interactionMode: "automatic" };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[tab.id, tab], [other.id, other]]),
    userCancelledTurnOwners: new Map(), closedTurnOwners: new Map(),
    getUseSavedChats: () => true,
    selectedTabId: other.id,
    syncPowerSaveBlocker() {}, syncViewVisibility() {},
    publishState() {}, writeDescriptor() {}, snapshot: () => ({ tabs: [] }),
    logger: { info(event) { calls.push(event); } },
  });
  const release = await BrowserHost.prototype.endTurn.call(fixture, "trace-a", 101, "superseded", false, undefined, true, true);
  assert.equal(release.conversationUrl, conversationUrl);
  assert.equal(tab.status, "ready");
  assert.equal(tab.message, "Continuing this Codex task");
  assert.equal(fixture.turnTabs.get(other.id), other);
  assert.equal(other.status, "running");
  assert.equal(BrowserHost.prototype.tabSnapshot.call(fixture, tab).threadId, "thread-task-a");
  assert.equal(BrowserHost.prototype.tabSnapshot.call(fixture, tab).conversationUrl, conversationUrl);
  const lease = await BrowserHost.prototype.beginTurn.call(fixture, "steered-a", false, 303, key, "Codex Native2", false, null, "thread-task-a");
  assert.equal(lease.reused, true);
  assert.equal(lease.tabId, "task-a");
  assert.equal(lease.conversationUrl, conversationUrl);
  assert.equal(tab.traceId, "steered-a");
  assert.equal(other.traceId, "trace-b");
  assert.equal(fixture.turnTabs.size, 2);
  assert.deepEqual(calls.filter(item => Array.isArray(item)), [["throttle-a", true], ["throttle-a", false]]);
});

test("a retained conversation is not reused for a different connector identity", async () => {
  const conversationKey = "b".repeat(64);
  const retained = {
    id: "retained",
    traceId: "trace_old",
    status: "ready",
    conversationKey,
    connectorIdentity: "Codex Native2",
    connectorBound: true,
    interactionMode: "automatic",
  };
  const created = { id: "fresh", surfaceId: "surface-fresh" };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[retained.id, retained]]),
    userCancelledTurnOwners: new Map(),
    createTurnTab(...args) {
      // The fifth is the native thread id (#583), which this turn has none of, so the sixth (the
      // thread's ChatGPT account) is none either: the tab runs on the host's own account.
      assert.deepEqual(args, ["trace_next", 222, conversationKey, "Other Connector", undefined, null, null]);
      created.startRequest = args[6];
      this.turnTabs.set(created.id, created);
      return created;
    },
    writeDescriptor() {},
    syncViewVisibility() {},
    publishState() {},
    snapshot: () => ({ tabs: [] }),
    logger: { info() {} },
  });

  const lease = await BrowserHost.prototype.beginTurn.call(
    fixture,
    "trace_next",
    false,
    222,
    conversationKey,
    "Other Connector",
  );

  assert.deepEqual(lease, {
    surfaceId: "surface-fresh",
    tabId: "fresh",
    reused: false,
    connectorBound: false,
  });
  assert.equal(retained.status, "ready");
});

test("an Automatic turn never reuses a retained Zero Risk conversation", async () => {
  const conversationKey = "m".repeat(64);
  const retained = {
    id: "manual-retained",
    traceId: "trace_manual",
    status: "ready",
    interactionMode: "manual",
    conversationKey,
    connectorIdentity: "Codex Native2",
    connectorBound: true,
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[retained.id, retained]]),
    userCancelledTurnOwners: new Map(),
    createTurnTab(_trace, _pid, _key, _connector, _thread, _account, startRequest) {
      const tab = { id: "automatic-fresh", surfaceId: "surface-fresh", startRequest };
      this.turnTabs.set(tab.id, tab);
      return tab;
    },
    writeDescriptor() {},
    syncViewVisibility() {},
    publishState() {},
    snapshot: () => ({ tabs: [] }),
    logger: { info() {} },
  });

  assert.deepEqual(
    await BrowserHost.prototype.beginTurn.call(
      fixture,
      "trace_automatic",
      false,
      222,
      conversationKey,
      "Codex Native2",
    ),
    {
      surfaceId: "surface-fresh",
      tabId: "automatic-fresh",
      reused: false,
      connectorBound: false,
    },
  );
  assert.equal(retained.status, "ready");
  await assert.rejects(
    BrowserHost.prototype.beginTurn.call(
      fixture,
      "trace_manual",
      false,
      222,
      conversationKey,
      "Codex Native2",
    ),
    /already belongs to Zero Risk interaction/,
  );
});

test("a connector conversation is not reused until its connector was bound", async () => {
  const conversationKey = "c".repeat(64);
  const retained = {
    id: "retained",
    traceId: "trace_old",
    status: "ready",
    conversationKey,
    connectorIdentity: "Codex Native2",
    connectorBound: false,
    interactionMode: "automatic",
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map([[retained.id, retained]]),
    userCancelledTurnOwners: new Map(),
    createTurnTab(_trace, _pid, _key, _connector, _thread, _account, startRequest) {
      const tab = { id: "fresh", surfaceId: "surface-fresh", startRequest };
      this.turnTabs.set(tab.id, tab);
      return tab;
    },
    writeDescriptor() {},
    syncViewVisibility() {},
    publishState() {},
    snapshot: () => ({ tabs: [] }),
    logger: { info() {} },
  });

  assert.deepEqual(
    await BrowserHost.prototype.beginTurn.call(
      fixture,
      "trace_next",
      false,
      222,
      conversationKey,
      "Codex Native2",
    ),
    {
      surfaceId: "surface-fresh",
      tabId: "fresh",
      reused: false,
      connectorBound: false,
    },
  );
});

test("a required retained conversation fails before creating a browser tab", async () => {
  let created = false;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: null,
    turnTabs: new Map(),
    userCancelledTurnOwners: new Map(),
    createTurnTab: () => {
      created = true;
      throw new Error("must not allocate a replacement tab");
    },
  });

  await assert.rejects(
    BrowserHost.prototype.beginTurn.call(
      fixture,
      "trace_next",
      false,
      222,
      "d".repeat(64),
      undefined,
      true,
    ),
    (error) => error?.code === "retained_conversation_unavailable"
      && /retained ChatGPT conversation is no longer available/.test(error.message),
  );
  assert.equal(created, false);
});

test("user browser tabs appear beside home and can be selected independently", () => {
  const contents = (url, title) => ({
    isDestroyed: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    getURL: () => url,
    getTitle: () => title,
    isLoading: () => false,
  });
  const user = {
    id: "user-tab", traceId: null, label: "ChatGPT 1", status: "ready",
    loading: false, url: "https://chatgpt.com/?temporary-chat=true",
    view: { webContents: contents("https://chatgpt.com/?temporary-chat=true", "Temporary Chat") },
  };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    userTabs: new Map([[user.id, user]]),
    turnTabs: new Map(),
    selectedTabId: user.id,
    view: { webContents: contents(IDLE_BROWSER_URL, "ChatGPT") },
    state: { status: "ready", message: "", url: IDLE_BROWSER_URL, title: "ChatGPT", loading: false },
    getBrowserInteractionMode: () => "automatic",
    visible: false, surfaceActive: true,
    syncViewVisibility() {}, writeDescriptor() {}, publishState() {},
  });

  assert.equal(host.activeView(), user.view);
  assert.equal(host.snapshot().url, user.url);
  assert.deepEqual(host.snapshot().tabs.map(tab => tab.id), ["home", user.id]);
  assert.equal(host.selectTab("home").activeTabId, "home");
  assert.equal(host.activeView(), host.view);
  assert.deepEqual(host.snapshot().tabs.map(tab => tab.id), ["home", user.id]);
});

test("user browser tab visibility never hides a running Codex turn", () => {
  const calls = [];
  const user = { id: "user-tab", view: {
    setBounds(bounds) { calls.push(["user-bounds", bounds]); },
    setVisible(visible) { calls.push(["user-visible", visible]); },
  } };
  const turn = { id: "running-turn", status: "running" };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    selectedTabId: user.id,
    userTabs: new Map([[user.id, user]]),
    turnTabs: new Map([[turn.id, turn]]),
    authView: null,
    view: {},
    window: { isVisible: () => true, isMinimized: () => false },
    visible: true, surfaceActive: true, boundsReady: true,
    bounds: { x: 1, y: 2, width: 800, height: 600 },
    presentPrimaryView(value) { calls.push(["home-visible", value]); },
    presentTurnView(tab, value) { calls.push([tab.id, value]); },
  });

  host.syncViewVisibility();

  assert.deepEqual(calls, [
    ["home-visible", false],
    [turn.id, false],
    ["user-bounds", host.bounds],
    ["user-visible", true],
  ]);
});

test("a later browser load restores descriptor and readiness in both launcher builds", async () => {
  for (const Host of [BrowserHost, StandaloneBrowserHost]) {
    const events = [];
    const contents = new EventEmitter();
    contents.setWindowOpenHandler = () => {};
    contents.getURL = () => IDLE_BROWSER_URL;
    const host = Object.assign(Object.create(Host.prototype), {
      view: { webContents: contents },
      manualOperation: null,
      interactionModeOverride: null,
      getBrowserInteractionMode: () => "automatic",
      clearHomeNavigationTimeout() {},
      // v6's standalone host re-syncs view visibility on every load; this fixture has no window.
      syncViewVisibility() {},
      setState() {},
      applyViewportCss: async () => {},
      markOwnedSurface: async () => { events.push("owned"); },
      writeDescriptor: () => { events.push("descriptor"); },
      probeAuthentication: async () => { events.push("probe"); },
      logger: { info() {}, error() {}, warn() {} },
    });
    const failed = Promise.reject(new Error("idle timeout"));
    failed.catch(() => {});
    host.initializationReady = failed;
    host.initializationFailed = true;
    await assert.rejects(host.ready(), /idle timeout/);

    Host.prototype.bindWebContents.call(host);
    contents.emit("did-finish-load");
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(events, ["owned", "descriptor", "probe"]);
    await host.ready();
    assert.equal(host.initializationFailed, false);
  }
});

test("closing a user browser tab preserves a running Codex turn", async () => {
  const calls = [];
  const user = { id: "user-tab", view: { webContents: {
    isDestroyed: () => false,
    close: () => calls.push("close-user"),
  } } };
  const turn = { id: "running-turn", status: "running", traceId: "trace-running" };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    selectedTabId: user.id,
    userTabs: new Map([[user.id, user]]),
    turnTabs: new Map([[turn.id, turn]]),
    window: { contentView: { removeChildView: () => calls.push("remove-user") } },
    syncViewVisibility() {}, writeDescriptor() {}, publishState() {},
    snapshot() { return { activeTabId: this.selectedTabId }; },
    logger: { info() {} },
    cancelTurn: async () => { throw new Error("Must not cancel a Codex turn"); },
  });

  assert.equal((await host.closeTab(user.id)).activeTabId, "home");
  assert.deepEqual(calls, ["remove-user", "close-user"]);
  assert.equal(host.userTabs.size, 0);
  assert.equal(host.turnTabs.get(turn.id), turn);
});

test("user browser tab navigation remains available during a Codex turn", () => {
  const calls = [];
  const userContents = {
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    reload: () => calls.push("reload-user"),
  };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    selectedTabId: "user-tab",
    userTabs: new Map([["user-tab", { id: "user-tab", view: { webContents: userContents } }]]),
    turnTabs: new Map([["task", { id: "task", status: "running", traceId: "trace-running" }]]),
    authView: null,
    view: { webContents: { reload: () => calls.push("reload-home") } },
    manualOperation: null,
    snapshot() { return { activeTabId: this.selectedTabId }; },
  });

  assert.equal(host.navigate("reload").activeTabId, "user-tab");
  assert.deepEqual(calls, ["reload-user"]);
});

test("browser zoom applies to user tabs along with home and task tabs", () => {
  const calls = [];
  const contents = name => ({
    isDestroyed: () => false,
    setZoomFactor(value) { calls.push([name, value]); },
  });
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    state: { zoomFactor: 1 },
    view: { webContents: contents("home") },
    turnTabs: new Map([["task", { view: { webContents: contents("task") } }]]),
    userTabs: new Map([["user", { view: { webContents: contents("user") } }]]),
    setState(patch) { this.state = { ...this.state, ...patch }; },
    snapshot() { return { zoomFactor: this.state.zoomFactor }; },
  });

  assert.equal(host.zoom("in").zoomFactor, 1.1);
  assert.deepEqual(calls, [["home", 1.1], ["task", 1.1], ["user", 1.1]]);
});

// 2026-11-03: the person's own tabs have an allowance of their own. Sharing five with Codex tasks,
// a few running tasks left no room to open one ("add more tabs").
test("Codex tasks' five tabs are counted apart from the person's own ten", async () => {
  const userTabs = new Map(Array.from({ length: 9 }, (_unused, index) => [
    "user-" + index, { id: "user-" + index, ordinal: index + 6, status: "ready" },
  ]));
  const turnTabs = new Map(Array.from({ length: 5 }, (_unused, index) => [
    "turn-" + index, { id: "turn-" + index, ordinal: index + 1, status: "running" },
  ]));
  const host = Object.assign(Object.create(BrowserHost.prototype), { userTabs, turnTabs });

  // Tasks still stop at five, the bridge's limit on one account's parallel traffic.
  await assert.rejects(host.createTurnTab("trace_six", 444), /already has 5 browser tabs/);
  assert.throws(() => host.createManualTurnTab("trace_six", 444, null, "prompt", 30_000), /already has 5 browser tabs/);
  // Five running tasks leave the person's tenth tab free: it gets past the limit checks.
  assert.throws(() => host.createUserTab(), /Open the Browser tab before creating a tab/);
  userTabs.set("user-9", { id: "user-9", ordinal: 15, status: "ready" });
  assert.throws(() => host.createUserTab(), /already has 10 tabs of your own/);
  // The person's tabs do not hold back a task either.
  turnTabs.delete("turn-0");
  assert.equal(BrowserHost.prototype.tabCount.call(host, host.partition), 4);
});

test("every account's pages together stop at thirty", () => {
  const turnTabs = new Map(Array.from({ length: 5 }, (_unused, index) => [`turn-${index}`, { id: `turn-${index}`, ordinal: index + 1 }]));
  const parked = (count, from) => ({ userTabs: new Map(Array.from({ length: count }, (_unused, index) => [`p${from + index}`, {}])) });
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    userTabs: new Map([["mine", { id: "mine", ordinal: 6 }]]), turnTabs,
    parkedHomes: new Map([["persist:a", parked(10, 0)], ["persist:b", parked(10, 10)], ["persist:c", parked(4, 20)]]),
    surfaceActive: true,
  });
  assert.throws(() => host.createUserTab(), /already has 30 browser tabs/);
});

test("the GPT Browser address bar opens a typed address in the shown tab, or in a new one", () => {
  const loads = [];
  const tab = { id: "user", status: "ready", loading: false, view: { webContents: { isDestroyed: () => false, loadURL: (url) => { loads.push(url); return Promise.resolve(); } } } };
  const created = [];
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    userTabs: new Map([["user", tab]]),
    selectedTabId: "user",
    snapshot() { return { url: tab.url }; },
    createUserTab(url) { created.push(url); return { created: url }; },
  });

  assert.deepEqual(host.openUrl(" example.com/page "), { url: "https://example.com/page" });
  assert.deepEqual(loads, ["https://example.com/page"]);
  assert.equal(tab.status, "loading");
  assert.throws(() => host.openUrl("not a site"), /Enter a web address/);
  assert.throws(() => host.openUrl("javascript:alert(1)"), /Enter a web address/);
  // On the home tab nothing user-owned is shown: the address opens in a new tab.
  host.selectedTabId = "home";
  assert.deepEqual(host.openUrl("https://chatgpt.com/"), { created: "https://chatgpt.com/" });
  assert.deepEqual(created, ["https://chatgpt.com/"]);
});

test("a still of the shown page stands in for it under the sidebar; none while the page is hidden", async () => {
  const image = { isEmpty: () => false, toJPEG: (quality) => Buffer.from(`jpeg@${quality}`) };
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    visible: true,
    surfaceActive: true,
    activeView: () => ({ webContents: { isDestroyed: () => false, capturePage: async () => image } }),
  });
  assert.equal(await host.captureStill(), `data:image/jpeg;base64,${Buffer.from("jpeg@80").toString("base64")}`);
  host.surfaceActive = false;
  assert.equal(await host.captureStill(), null);
  host.surfaceActive = true;
  host.activeView = () => ({ webContents: { isDestroyed: () => false, capturePage: async () => { throw new Error("gone"); } } });
  assert.equal(await host.captureStill(), null);
});

test("five browser tabs are a hard account-safety limit", async () => {
  const turnTabs = new Map(Array.from({ length: 5 }, (_unused, index) => [
    `tab-${index + 1}`,
    { ordinal: index + 1 },
  ]));

  await assert.rejects(
    BrowserHost.prototype.createTurnTab.call({ turnTabs }, "trace_six", 444),
    /already has 5 browser tabs.*avoid excessive parallel traffic/,
  );
});

test("a full browser host evicts only its oldest ready tab", () => {
  const oldest = { id: "oldest", ordinal: 1, status: "ready", lastHeartbeatAt: 10 };
  const newer = { id: "newer", ordinal: 2, status: "ready", lastHeartbeatAt: 20 };
  const running = [3, 4, 5].map((ordinal) => ({
    id: `running-${ordinal}`,
    ordinal,
    status: "running",
    lastHeartbeatAt: 1,
  }));
  const removed = [];
  const fixture = {
    turnTabs: new Map([oldest, newer, ...running].map(tab => [tab.id, tab])),
    removeTurnTab(tab, abortRunning) {
      removed.push([tab.id, abortRunning]);
      this.turnTabs.delete(tab.id);
    },
    window: {
      contentView: { addChildView() {} },
    },
  };

  assert.equal(BrowserHost.prototype.evictOldestRetainedTurnTab.call(fixture), true);
  assert.deepEqual(removed, [["oldest", false]]);
  assert.equal(fixture.turnTabs.has("running-3"), true);
});

test("ending one browser turn does not stop another running tab", async () => {
  let closedViews = 0;
  let removedViews = 0;
  const ended = {
    id: "tab-ended",
    traceId: "trace_ended",
    helperPid: 555,
    status: "running",
    loading: true,
    view: { webContents: { isDestroyed: () => false, setBackgroundThrottling() {}, close: () => { closedViews += 1; } } },
  };
  const active = {
    id: "tab-active",
    traceId: "trace_active",
    helperPid: 666,
    status: "running",
    loading: true,
    view: { webContents: { isDestroyed: () => false, setBackgroundThrottling() {} } },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[ended.id, ended], [active.id, active]]),
    closedTurnOwners: new Map(),
    userCancelledTurnOwners: new Map(),
    selectedTabId: ended.id,
    window: { contentView: { removeChildView: (view) => {
      assert.equal(view, ended.view);
      removedViews += 1;
    } } },
    syncViewVisibility() {},
    writeDescriptor() {},
    publishState() {},
    snapshot: () => ({ tabs: [] }),
    hide: () => assert.fail("a second running tab must keep the browser host active"),
    logger: { info() {} },
  });

  await BrowserHost.prototype.endTurn.call(
    fixture,
    ended.traceId,
    ended.helperPid,
    "completed",
    true,
  );

  assert.equal(ended.status, "ready");
  assert.equal(fixture.turnTabs.has(ended.id), false);
  assert.equal(fixture.turnTabs.has(active.id), true);
  assert.equal(fixture.selectedTabId, active.id);
  assert.equal(closedViews, 1);
  assert.equal(removedViews, 1);
  assert.equal(active.status, "running");
  assert.equal(fixture.activeTraceId, active.traceId);
});

test("a completed keyed turn is retained for thirty minutes and preserves its acknowledgement", async () => {
  const throttling = [];
  const tab = {
    id: "tab-retained",
    surfaceId: "surface-retained",
    traceId: "trace_retained",
    conversationKey: "e".repeat(64),
    connectorIdentity: "Codex Native2",
    connectorBound: false,
    helperPid: 777,
    status: "running",
    loading: true,
    view: { webContents: {
      isDestroyed: () => false,
      getURL: () => `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`,
      setBackgroundThrottling: (enabled) => throttling.push(enabled),
    } },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    userCancelledTurnOwners: new Map(),
    selectedTabId: tab.id,
    syncViewVisibility() {},
    writeDescriptor() {},
    publishState() {},
    snapshot: () => ({ tabs: [] }),
    hide() {},
    logger: { info() {} },
  });

  const result = await BrowserHost.prototype.endTurn.call(
    fixture,
    tab.traceId,
    tab.helperPid,
    "completed",
    true,
    undefined,
    true,
    true,
  );

  // A retained tab reports the conversation it holds, so a steer can return to it (#588).
  assert.deepEqual(result, { cancelledByUser: false, conversationUrl: `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}` });
  assert.equal(fixture.turnTabs.get(tab.id), tab);
  assert.equal(tab.status, "ready");
  assert.equal(tab.connectorBound, true);
  assert.equal(Number.isFinite(tab.lastHeartbeatAt), true);
  assert.deepEqual(throttling, [true]);

  const retainedAt = tab.lastHeartbeatAt;
  BrowserHost.prototype.reapExpiredTurnTabs.call(fixture, retainedAt + (5 * 60 * 1000) - 1);
  assert.equal(fixture.turnTabs.has(tab.id), true);
});

test("a finished tab on screen is in use: its idle time starts once it is left", () => {
  const tab = { id: "tab-shown", traceId: null, status: "ready", lastHeartbeatAt: 100 };
  const removed = [];
  const fixture = {
    turnTabs: new Map([[tab.id, tab]]),
    visible: true,
    selectedTabId: tab.id,
    logger: { info() {} },
    removeTurnTab(candidate) { removed.push(candidate.id); this.turnTabs.delete(candidate.id); },
  };
  // Swept as the timer does, moments after the last sweep (a long gap reads as the machine asleep).
  const sweep = (now) => { fixture.lastTurnSweepAt = now - 1000; BrowserHost.prototype.reapExpiredTurnTabs.call(fixture, now); };
  const later = 100 + (60 * 60 * 1000);
  sweep(later);
  assert.deepEqual(removed, []);
  fixture.selectedTabId = "home";
  sweep(later + (5 * 60 * 1000) - 1);
  assert.deepEqual(removed, [], "five idle minutes from when it was left");
  sweep(later + (5 * 60 * 1000));
  assert.deepEqual(removed, [tab.id]);
});

test("a retained browser tab expires at five minutes", () => {
  const removed = [];
  const tab = {
    id: "tab-expired",
    traceId: "trace_expired",
    status: "ready",
    lastHeartbeatAt: 100,
  };
  const fixture = {
    turnTabs: new Map([[tab.id, tab]]),
    logger: { info() {} },
    removeTurnTab(candidate, abortRunning) {
      removed.push([candidate.id, abortRunning]);
      this.turnTabs.delete(candidate.id);
    },
  };

  BrowserHost.prototype.reapExpiredTurnTabs.call(fixture, 100 + (5 * 60 * 1000));

  assert.deepEqual(removed, [[tab.id, false]]);
  assert.equal(fixture.turnTabs.size, 0);
});

test("a completed connector turn without binding is released instead of retained", async () => {
  let closed = false;
  let deletedFirst = false;
  const tab = {
    id: "tab-unbound",
    traceId: "trace_unbound",
    conversationKey: "f".repeat(64),
    connectorIdentity: "Codex Native2",
    helperPid: 777,
    status: "running",
    loading: true,
    view: { webContents: {
      isDestroyed: () => closed,
      getURL: () => `https://chatgpt.com/c/${SAVED_CONVERSATION_ID}`,
      setBackgroundThrottling() {},
      // The released saved chat is deleted in its page before the page closes.
      executeJavaScript: async (script) => { deletedFirst = !closed && script.includes(SAVED_CONVERSATION_ID); return { ok: true, status: 200 }; },
      close: () => { closed = true; },
    } },
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[tab.id, tab]]),
    closedTurnOwners: new Map(),
    userCancelledTurnOwners: new Map(),
    selectedTabId: tab.id,
    window: { contentView: { removeChildView() {} } },
    syncViewVisibility() {},
    writeDescriptor() {},
    publishState() {},
    snapshot: () => ({ tabs: [] }),
    hide() {},
    logger: { info() {} },
  });

  assert.deepEqual(await BrowserHost.prototype.endTurn.call(
    fixture,
    tab.traceId,
    tab.helperPid,
    "completed",
    true,
    undefined,
    true,
    false,
  ), { cancelledByUser: false });

  assert.equal(fixture.turnTabs.size, 0);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(deletedFirst, false, "a fresh URL alone is not a direct tab-cleanup target");
  assert.equal(closed, true);
});

test("failed and aborted browser turns release their tab slots", async () => {
  for (const status of ["failed", "aborted"]) {
    let closed = false;
    const tab = {
      id: `tab-${status}`,
      traceId: `trace_${status}`,
      helperPid: 777,
      status: "running",
      loading: true,
      view: { webContents: {
        isDestroyed: () => false,
        setBackgroundThrottling() {},
        close: () => { closed = true; },
      } },
    };
    const fixture = Object.assign(Object.create(BrowserHost.prototype), {
      turnTabs: new Map([[tab.id, tab]]),
      closedTurnOwners: new Map(),
      userCancelledTurnOwners: new Map(),
      selectedTabId: tab.id,
      window: { contentView: { removeChildView() {} } },
      syncViewVisibility() {},
      writeDescriptor() {},
      publishState() {},
      snapshot: () => ({ tabs: [] }),
      hide() {},
      logger: { info() {} },
    });

    await BrowserHost.prototype.endTurn.call(
      fixture,
      tab.traceId,
      tab.helperPid,
      status,
      true,
      `turn ${status}`,
    );

    assert.equal(fixture.turnTabs.size, 0);
    assert.equal(fixture.selectedTabId, "home");
    assert.equal(tab.status, status === "aborted" ? "aborted" : "error");
    assert.equal(closed, true);
  }
});

function manualTurnFixture() {
  const clipboardWrites = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map(),
    manualTerminalSignals: new Map(),
    manualCompletionSignals: new Map(),
    manualOperation: null,
    selectedTabId: "home",
    clipboard: { writeText: value => clipboardWrites.push(value) },
    logger: { info() {}, warn() {}, error() {} },
    publishState() {},
    snapshot() {
      return {
        tabs: [...this.turnTabs.values()].map(tab => BrowserHost.prototype.tabSnapshot.call(this, tab)),
      };
    },
    showWindow() {},
    show() {},
    writeDescriptor() {},
    createManualTurnTab(traceId, helperPid, conversationKey, prompt, manualSubmitTimeoutMs) {
      const tab = {
        id: `manual-${this.turnTabs.size + 1}`,
        traceId,
        helperPid,
        conversationKey,
        interactionMode: "manual",
        status: "running",
        loading: false,
        label: `ChatGPT ${this.turnTabs.size + 1}`,
        manualState: "awaiting-user",
        manualSubmitTimeoutMs,
        manualDeadlineAt: Date.now() + manualSubmitTimeoutMs,
        manualDeadlineTimer: null,
        manualWaiters: new Set(),
        manualTerminalWaiters: new Set(),
        prompt,
        promptDigest: createHash("sha256").update(prompt, "utf8").digest("hex"),
        manualConversationReused: false,
        sentAt: null,
      };
      this.turnTabs.set(tab.id, tab);
      return tab;
    },
    removeTurnTab(tab) {
      if (tab.manualDeadlineTimer) clearTimeout(tab.manualDeadlineTimer);
      tab.prompt = null;
      this.turnTabs.delete(tab.id);
    },
  });
  return { fixture, clipboardWrites };
}

test("manual start is idempotent and never exposes its private prompt in snapshots", () => {
  const { fixture, clipboardWrites } = manualTurnFixture();
  const first = fixture.beginManualTurn("manual_trace_1", process.pid, "private prompt", "a".repeat(64));
  const second = fixture.beginManualTurn("manual_trace_1", process.pid, "private prompt", "a".repeat(64));
  assert.equal(first.tabId, second.tabId);
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.deepEqual(clipboardWrites, ["private prompt"]);
  assert.equal(JSON.stringify(fixture.snapshot()).includes("private prompt"), false);
  for (const tab of fixture.turnTabs.values()) clearTimeout(tab.manualDeadlineTimer);
});

test("manual confirmation deadlines end at Sent so slow model startup can still complete", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { fixture } = manualTurnFixture();
  const ordinary = fixture.beginManualTurn("manual_ordinary", process.pid, "ordinary prompt");
  const compaction = fixture.beginManualTurn(
    "manual_compaction",
    process.pid,
    "compaction prompt",
    undefined,
    undefined,
    true,
  );
  const ordinaryTab = fixture.turnTabs.get(ordinary.tabId);
  const compactionTab = fixture.turnTabs.get(compaction.tabId);
  assert.equal(ordinaryTab.manualSubmitTimeoutMs, 30_000);
  assert.equal(compactionTab.manualSubmitTimeoutMs, 120_000);
  t.mock.timers.tick(31_000);
  assert.equal(ordinaryTab.manualState, "timed-out");
  assert.equal(compactionTab.manualState, "awaiting-user");

  const slow = fixture.beginManualTurn("manual_slow_model", process.pid, "slow model prompt");
  fixture.confirmManualSent(slow.tabId);
  fixture.confirmManualSent(compaction.tabId);
  t.mock.timers.tick(180_000);
  for (const lease of [slow, compaction]) {
    const tab = fixture.turnTabs.get(lease.tabId);
    assert.equal(tab.manualState, "sent");
    assert.equal(tab.manualDeadlineAt, null);
    assert.equal(tab.manualDeadlineTimer, null);
    assert.equal((await fixture.waitManualSent(tab.traceId, process.pid)).status, "sent");
    fixture.markManualTurnStarted(tab.traceId, process.pid);
    fixture.endManualTurn(tab.traceId, process.pid, "completed");
    assert.equal(fixture.manualCompletionSignals.has(tab.traceId), true);
  }
});

test("manual completion is idempotent and cannot be downgraded after a lost acknowledgement", () => {
  const { fixture } = manualTurnFixture();
  const retained = fixture.beginManualTurn(
    "manual_completed_retained",
    process.pid,
    "private prompt",
    "a".repeat(64),
  );
  fixture.confirmManualSent(retained.tabId);
  fixture.markManualTurnStarted("manual_completed_retained", process.pid);
  assert.deepEqual(
    fixture.endManualTurn("manual_completed_retained", process.pid, "completed", true),
    { cancelledByUser: false },
  );
  assert.deepEqual(
    fixture.endManualTurn("manual_completed_retained", process.pid, "failed", false),
    { cancelledByUser: false },
  );
  assert.equal(fixture.turnTabs.get(retained.tabId).status, "ready");
  assert.equal(fixture.turnTabs.get(retained.tabId).manualState, "completed");

  const released = fixture.beginManualTurn(
    "manual_completed_released",
    process.pid,
    "another private prompt",
  );
  fixture.confirmManualSent(released.tabId);
  fixture.markManualTurnStarted("manual_completed_released", process.pid);
  fixture.endManualTurn("manual_completed_released", process.pid, "completed", false);
  assert.equal(fixture.turnTabs.has(released.tabId), false);
  assert.deepEqual(
    fixture.endManualTurn("manual_completed_released", process.pid, "failed", false),
    { cancelledByUser: false },
  );
});

test("terminal Zero Risk tabs are reclaimed before retained conversations", () => {
  const { fixture } = manualTurnFixture();
  fixture.turnTabs.set("manual-timeout", {
    id: "manual-timeout",
    interactionMode: "manual",
    status: "error",
    manualState: "timed-out",
    lastHeartbeatAt: 1,
  });
  fixture.turnTabs.set("manual-retained", {
    id: "manual-retained",
    interactionMode: "manual",
    status: "ready",
    manualState: "completed",
    lastHeartbeatAt: 0,
  });

  assert.equal(fixture.evictOldestReclaimableTurnTab(), true);
  assert.equal(fixture.turnTabs.has("manual-timeout"), false);
  assert.equal(fixture.turnTabs.has("manual-retained"), true);
});

test("a retained manual chat copies only its incremental resume prompt", () => {
  const { fixture, clipboardWrites } = manualTurnFixture();
  const first = fixture.beginManualTurn(
    "manual_trace_initial",
    process.pid,
    "full initial context",
    "a".repeat(64),
  );
  fixture.confirmManualSent(first.tabId);
  fixture.markManualTurnStarted("manual_trace_initial", process.pid);
  fixture.endManualTurn("manual_trace_initial", process.pid, "completed", true);

  const second = fixture.beginManualTurn(
    "manual_trace_next",
    process.pid,
    "full history that must not be copied again",
    "a".repeat(64),
    "only the new request",
  );
  assert.equal(second.tabId, first.tabId);
  assert.equal(second.reused, true);
  assert.deepEqual(clipboardWrites, ["full initial context", "only the new request"]);
  assert.equal(fixture.turnTabs.get(second.tabId).prompt, "only the new request");
  clearTimeout(fixture.turnTabs.get(second.tabId).manualDeadlineTimer);
});

test("manual navigation preserves initial setup but retires a completed page's continuation", () => {
  for (const inPlace of [false, true]) {
    const { fixture, clipboardWrites } = manualTurnFixture();
    const key = "a".repeat(64);
    const first = fixture.beginManualTurn("manual_initial", process.pid, "original context", key);
    const tab = fixture.turnTabs.get(first.tabId);
    const contents = new EventEmitter();
    contents.setWindowOpenHandler = () => {};
    tab.view = { webContents: contents };
    fixture.bindManualTurnContents(tab);
    const navigate = (url, mainFrame = true) => inPlace
      ? contents.emit("did-navigate-in-page", {}, url, mainFrame)
      : contents.emit("did-start-navigation", {}, url, false, mainFrame);
    navigate("https://chatgpt.com/?temporary-chat=true");
    assert.equal(tab.conversationKey, key);
    fixture.confirmManualSent(tab.id);
    fixture.markManualTurnStarted("manual_initial", process.pid);
    fixture.endManualTurn("manual_initial", process.pid, "completed", true);
    navigate("https://example.com/frame", false);
    assert.equal(tab.conversationKey, key);
    navigate("https://chatgpt.com/c/another-conversation");
    const next = fixture.beginManualTurn("manual_next", process.pid, "full history plus request", key, "delta only");
    assert.equal(next.reused, false);
    assert.notEqual(next.tabId, first.tabId);
    assert.deepEqual(clipboardWrites, ["original context", "full history plus request"]);
    fixture.cancelManualTurn("manual_next", process.pid);
  }
});

test("navigation cannot silently continue a resumed manual turn with only its delta", async () => {
  for (const state of ["awaiting-user", "sent", "running"]) {
    const { fixture } = manualTurnFixture();
    const key = "a".repeat(64);
    const first = fixture.beginManualTurn("manual_initial", process.pid, "original context", key);
    fixture.confirmManualSent(first.tabId);
    fixture.endManualTurn("manual_initial", process.pid, "completed", true);
    const next = fixture.beginManualTurn("manual_next", process.pid, "full history plus request", key, "delta only");
    const tab = fixture.turnTabs.get(next.tabId);
    const contents = new EventEmitter();
    contents.setWindowOpenHandler = () => {};
    tab.view = { webContents: contents };
    fixture.bindManualTurnContents(tab);
    if (state !== "awaiting-user") fixture.confirmManualSent(tab.id);
    if (state === "running") fixture.markManualTurnStarted("manual_next", process.pid);
    tab.url = "https://chatgpt.com/c/retained";
    for (const url of [tab.url, `${tab.url}#answer`]) {
      contents.emit("did-start-navigation", {}, url, true, true);
      contents.emit("did-navigate-in-page", {}, url, true);
      assert.equal(tab.status, "running");
      assert.equal(tab.manualState, state);
      assert.equal(tab.conversationKey, key);
    }
    const terminal = fixture.waitManualTerminal("manual_next", process.pid, 1_000);
    // Even reloading the same URL replaces the document; it is not a history-state update.
    contents.emit("did-start-navigation", {}, tab.url, false, true);
    assert.equal(tab.status, "error");
    assert.equal((await terminal).status, "failed");
    assert.match(tab.message, /full context/);
    assert.throws(() => fixture.confirmManualSent(tab.id), /no longer/);
    assert.throws(() => fixture.endManualTurn("manual_next", process.pid, "completed", true), /cannot complete/);
    fixture.endManualTurn("manual_next", process.pid, "failed");
    const fresh = fixture.beginManualTurn("manual_recovery", process.pid, "full history plus request", key, "delta only");
    assert.equal(fresh.reused, false);
    fixture.cancelManualTurn("manual_recovery", process.pid);
  }
});

test("navigation after the first manual submission prevents retaining the changed page", () => {
  const { fixture } = manualTurnFixture();
  const first = fixture.beginManualTurn("manual_initial", process.pid, "original context", "a".repeat(64));
  const tab = fixture.turnTabs.get(first.tabId);
  const contents = new EventEmitter();
  contents.setWindowOpenHandler = () => {};
  tab.view = { webContents: contents };
  fixture.bindManualTurnContents(tab);
  fixture.confirmManualSent(tab.id);
  contents.emit("did-navigate-in-page", {}, "https://chatgpt.com/c/created-chat", true);
  fixture.markManualTurnStarted("manual_initial", process.pid);
  fixture.endManualTurn("manual_initial", process.pid, "completed", true);
  assert.equal(fixture.turnTabs.has(tab.id), false);
  assert.equal(fixture.manualCompletionSignals.has("manual_initial"), true);
});

test("manual start rejects a different prompt after Sent instead of replaying a trace", () => {
  const { fixture, clipboardWrites } = manualTurnFixture();
  const lease = fixture.beginManualTurn("manual_trace_mismatch", process.pid, "original prompt");
  fixture.confirmManualSent(lease.tabId);
  assert.throws(
    () => fixture.beginManualTurn("manual_trace_mismatch", process.pid, "replacement prompt"),
    /retried with a different prompt/,
  );
  assert.deepEqual(clipboardWrites, ["original prompt"]);
});

test("manual Copy and Sent confirmation remain isolated across concurrent tabs", async () => {
  const { fixture, clipboardWrites } = manualTurnFixture();
  const one = fixture.beginManualTurn("manual_trace_1", process.pid, "first prompt", "a".repeat(64));
  const two = fixture.beginManualTurn("manual_trace_2", process.pid, "second prompt", "b".repeat(64));
  const firstWait = fixture.waitManualSent("manual_trace_1", process.pid, 1_000);
  fixture.copyManualPrompt(one.tabId);
  fixture.confirmManualSent(one.tabId);
  assert.equal((await firstWait).status, "sent");
  assert.equal(fixture.turnTabs.get(one.tabId).manualState, "sent");
  assert.equal(fixture.turnTabs.get(two.tabId).manualState, "awaiting-user");
  assert.deepEqual(clipboardWrites, ["first prompt", "second prompt", "first prompt"]);
  for (const tab of fixture.turnTabs.values()) clearTimeout(tab.manualDeadlineTimer);
});

test("manual Sent timeout and explicit cancellation are terminal", async () => {
  const { fixture } = manualTurnFixture();
  const timed = fixture.beginManualTurn("manual_timeout", process.pid, "timeout prompt");
  const timedTab = fixture.turnTabs.get(timed.tabId);
  clearTimeout(timedTab.manualDeadlineTimer);
  timedTab.manualDeadlineAt = Date.now();
  fixture.armManualTurnDeadline(timedTab);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(await fixture.waitManualSent("manual_timeout", process.pid, 10), { status: "timeout" });

  const cancelled = fixture.beginManualTurn("manual_cancel", process.pid, "cancel prompt");
  fixture.confirmManualSent(cancelled.tabId);
  const terminalWait = fixture.waitManualTerminal("manual_cancel", process.pid, 1_000);
  assert.deepEqual(fixture.cancelManualTurn("manual_cancel", process.pid), { cancelledByUser: true });
  assert.equal(fixture.turnTabs.has(cancelled.tabId), false);
  assert.deepEqual(await fixture.waitManualSent("manual_cancel", process.pid, 10), { status: "cancelled" });
  assert.deepEqual(await terminalWait, { status: "cancelled" });
});

test("closing a sent manual tab remains an authoritative terminal cancellation", async () => {
  const { fixture } = manualTurnFixture();
  let cancelledTrace = null;
  fixture.cancelTurn = async traceId => { cancelledTrace = traceId; };
  const lease = fixture.beginManualTurn("manual_close", process.pid, "close prompt");
  fixture.confirmManualSent(lease.tabId);
  const terminalWait = fixture.waitManualTerminal("manual_close", process.pid, 1_000);
  await fixture.closeTab(lease.tabId);
  assert.equal(cancelledTrace, "manual_close");
  assert.equal(fixture.turnTabs.has(lease.tabId), false);
  assert.deepEqual(await terminalWait, { status: "cancelled" });
});

test("manual turns never resume across a dead runtime owner", () => {
  const { fixture } = manualTurnFixture();
  const deadPid = 2_000_000_000;
  const lease = fixture.beginManualTurn("manual_owner_lost", deadPid, "old-token prompt");
  fixture.confirmManualSent(lease.tabId);
  assert.throws(
    () => fixture.beginManualTurn("manual_owner_lost", process.pid, "old-token prompt"),
    /lost its original runtime owner and cannot be resumed/,
  );
  assert.equal(fixture.turnTabs.has(lease.tabId), false);
  assert.deepEqual(fixture.manualTerminalSignals.get("manual_owner_lost"), {
    helperPid: process.pid,
    status: "failed",
  });
});

test("manual hidden tabs use native view placement without DOM or device-emulation hooks", () => {
  assert.doesNotMatch(
    BrowserHost.prototype.bindManualTurnContents.toString(),
    /page-title-updated|getTitle\(/,
  );
  const calls = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    bounds: { x: 1, y: 2, width: 640, height: 480 },
    hiddenTurnBounds: () => ({ x: 1000, y: 1000, width: 800, height: 600 }),
    enableHiddenTurnViewport: () => { throw new Error("manual tabs must not enable device emulation"); },
  });
  const tab = {
    interactionMode: "manual",
    status: "running",
    view: {
      setBounds: bounds => calls.push(["bounds", bounds]),
      setVisible: visible => calls.push(["visible", visible]),
    },
  };
  fixture.presentTurnView(tab, false);
  assert.deepEqual(calls, [
    ["bounds", { x: 1000, y: 1000, width: 800, height: 600 }],
    ["visible", true],
  ]);
});

test("manual browser snapshots never read or expose page-controlled titles", () => {
  let pageTitleReads = 0;
  const contents = {
    isDestroyed: () => false,
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
    },
    getURL: () => "https://chatgpt.com/?temporary-chat=true",
    getTitle: () => {
      pageTitleReads += 1;
      return "prompt-controlled title";
    },
    isLoading: () => false,
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    activeView: () => ({ webContents: contents }),
    selectedTurnTab: () => null,
    selectedTabId: "home",
    state: {
      title: "stale automatic title",
      status: "ready",
      message: "",
      url: "https://chatgpt.com/?temporary-chat=true",
      loading: false,
    },
    visible: true,
    surfaceActive: true,
    turnTabs: new Map(),
  });

  const snapshot = fixture.snapshot();
  assert.equal(snapshot.title, "ChatGPT");
  assert.equal(snapshot.tabs[0].title, "ChatGPT");
  assert.equal(pageTitleReads, 0);
});

test("interaction-mode changes preserve mode-bound retained tabs on failure and after commit", async () => {
  const retainedAutomatic = { id: "automatic-ready", status: "ready" };
  const retainedManual = { id: "manual-ready", status: "ready", interactionMode: "manual" };
  let ownershipMarks = 0;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    interactionModeOverride: null,
    manualOperation: null,
    turnTabs: new Map([
      [retainedAutomatic.id, retainedAutomatic],
      [retainedManual.id, retainedManual],
    ]),
    selectedTabId: retainedAutomatic.id,
    markOwnedSurface: async () => { ownershipMarks += 1; },
    snapshot: () => ({ activeTabId: "home" }),
  });

  await assert.rejects(
    fixture.withInteractionModeChange("automatic", async () => {
      assert.equal(fixture.currentOperation(), "browser interaction mode change");
      assert.equal(fixture.browserInteractionMode(), "automatic");
      throw new Error("runtime setup failed");
    }),
    /runtime setup failed/,
  );
  assert.equal(fixture.turnTabs.size, 2);
  assert.equal(fixture.currentOperation(), null);
  assert.equal(fixture.browserInteractionMode(), "manual");
  assert.equal(ownershipMarks, 0);

  const result = await fixture.withInteractionModeChange("automatic", async commit => {
    await commit();
    return "configured";
  });
  assert.equal(result, "configured");
  assert.deepEqual([...fixture.turnTabs.keys()], [retainedAutomatic.id, retainedManual.id]);
  assert.equal(fixture.selectedTabId, retainedAutomatic.id);
  assert.equal(fixture.currentOperation(), null);
  assert.equal(ownershipMarks, 1);

  const live = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([["running", { id: "running", status: "running" }]]),
    removeTurnTab: () => { throw new Error("live tab must not be removed"); },
  });
  assert.throws(
    () => live.assertTurnTabsCanResetForInteractionModeChange(),
    /Finish or cancel active ChatGPT turns/,
  );
});

test("switching from Zero Risk to Automatic marks the already-loaded primary surface", async () => {
  const scripts = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    interactionModeOverride: null,
    manualOperation: null,
    turnTabs: new Map(),
    selectedTabId: "home",
    surfaceId: "automatic-primary-surface",
    view: { webContents: {
      executeJavaScript: async script => { scripts.push(script); },
    } },
    snapshot: () => ({ activeTabId: "home" }),
  });

  assert.equal(await fixture.withInteractionModeChange("automatic", async commit => {
    await commit();
    return "configured";
  }), "configured");
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /__CODEX_WEB_GPT_SURFACE_ID__/);
  assert.match(scripts[0], /automatic-primary-surface/);
});

test("a failed Automatic ownership proof stays inside the runtime rollback boundary", async () => {
  const retained = { id: "retained-before-failed-switch", status: "ready" };
  let rollbackBoundaryObserved = false;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    interactionModeOverride: null,
    manualOperation: null,
    turnTabs: new Map([[retained.id, retained]]),
    selectedTabId: retained.id,
    markOwnedSurface: async () => { throw new Error("surface ownership failed"); },
  });

  await assert.rejects(
    fixture.withInteractionModeChange("automatic", async commit => {
      try {
        await commit();
      } catch (error) {
        // RuntimeHost executes this callback before leaving runSetup's rollback-protected try.
        rollbackBoundaryObserved = true;
        throw error;
      }
    }),
    /surface ownership failed/,
  );
  assert.equal(rollbackBoundaryObserved, true);
  assert.deepEqual([...fixture.turnTabs.keys()], [retained.id]);
  assert.equal(fixture.browserInteractionMode(), "manual");
});

test("Zero Risk reveal navigates without inspecting the ChatGPT DOM", async () => {
  const calls = [];
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    show: () => calls.push("show"),
    selectedTurnTab: () => null,
    view: { webContents: {
      getURL: () => IDLE_BROWSER_URL,
      loadURL: async url => calls.push(["loadURL", url]),
    } },
    probeAuthentication: async () => { throw new Error("manual reveal must not inspect the DOM"); },
    snapshot: () => ({ visible: true }),
  });
  assert.deepEqual(await fixture.reveal(false), { visible: true });
  assert.deepEqual(calls, ["show", ["loadURL", "https://chatgpt.com/"]], "the normal new chat, not Temporary Chat");
});

test("Zero Risk fails closed at every primary-surface inspection boundary", async () => {
  let domOperations = 0;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    view: { webContents: {
      isDestroyed: () => false,
      getURL: () => "https://chatgpt.com/?temporary-chat=true",
      executeJavaScript: async () => { domOperations += 1; },
      insertCSS: async () => { domOperations += 1; return "css-key"; },
      removeInsertedCSS: async () => { domOperations += 1; },
    } },
    viewportCssKey: null,
    surfaceId: "manual-surface",
  });
  await assert.rejects(fixture.applyViewportCss(), /disabled in Zero Risk mode/);
  await assert.rejects(fixture.markOwnedSurface(), /disabled in Zero Risk mode/);
  await assert.rejects(fixture.probeAuthentication(), /disabled in Zero Risk mode/);
  await assert.rejects(fixture.inspectSession(true), /disabled in Zero Risk mode/);
  assert.equal(domOperations, 0);
});

test("manual turns have no live-session TTL but are revoked when their owner process exits", () => {
  const removed = [];
  const live = {
    id: "manual-live",
    traceId: "manual_live",
    helperPid: process.pid,
    interactionMode: "manual",
    manualState: "running",
    manualWaiters: new Set(),
    status: "running",
    lastHeartbeatAt: 1,
  };
  const dead = {
    ...live,
    id: "manual-dead",
    traceId: "manual_dead",
    helperPid: 2_000_000_000,
    manualWaiters: new Set(),
  };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    turnTabs: new Map([[live.id, live], [dead.id, dead]]),
    manualTerminalSignals: new Map(),
    logger: { info() {}, warn() {} },
    removeTurnTab(tab) {
      removed.push(tab.id);
      this.turnTabs.delete(tab.id);
    },
  });
  fixture.reapExpiredTurnTabs(Number.MAX_SAFE_INTEGER);
  assert.equal(fixture.turnTabs.has(live.id), true);
  assert.equal(fixture.turnTabs.has(dead.id), false);
  assert.deepEqual(removed, [dead.id]);
  assert.deepEqual(fixture.manualTerminalSignals.get(dead.traceId), {
    helperPid: dead.helperPid,
    status: "failed",
  });
});

test("a Codex turn on another account is flagged, so the shown account's strip leaves it out", () => {
  const view = { webContents: { isDestroyed: () => false, getURL: () => "https://chatgpt.com/" } };
  const own = { id: "own", traceId: "t1", partition: "persist:coding-tools-chatgpt", label: "ChatGPT 1", status: "running", view };
  const other = { id: "other", traceId: "t2", partition: "persist:coding-tools-chatgpt-abcdefabcdef", accountId: "abcdefabcdef", label: "ChatGPT 2", status: "running", view };
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    partition: "persist:coding-tools-chatgpt",
    selectedTabId: "own",
    turnTabs: new Map([[own.id, own], [other.id, other]]),
    userTabs: new Map(),
  });
  assert.equal(BrowserHost.prototype.tabSnapshot.call(fixture, own).otherAccount, undefined);
  assert.equal(BrowserHost.prototype.tabSnapshot.call(fixture, other).otherAccount, true);
});

test("a turn that starts during the automatic connector check waits for it instead of failing", async () => {
  // The check now runs while Codex holds its bridge connections open, so a turn can arrive mid-check.
  const tab = { id: "tab-check-owner", traceId: "trace_during_check", helperPid: process.pid, status: "running", interactionMode: "automatic" };
  let settle;
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: "connector verification",
    manualOperationSettled: new Promise((resolve) => { settle = resolve; }),
    turnTabs: new Map([[tab.id, tab]]),
    userCancelledTurnOwners: new Map(),
  });
  let settled = false;
  const pending = BrowserHost.prototype.beginTurn.call(fixture, tab.traceId, false, process.pid + 1);
  pending.catch(() => {}).finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, false, "still waiting for the check");
  fixture.manualOperation = null;
  fixture.manualOperationSettled = null;
  settle();
  await assert.rejects(pending, /owned by another helper process/, "then the turn goes on through the usual checks");
});

test("any other manual operation still refuses a turn at once", async () => {
  const fixture = Object.assign(Object.create(BrowserHost.prototype), {
    manualOperation: "ChatGPT login",
    manualOperationSettled: new Promise(() => {}),
    turnTabs: new Map(),
    userCancelledTurnOwners: new Map(),
  });
  await assert.rejects(BrowserHost.prototype.beginTurn.call(fixture, "trace_during_login", false, process.pid), /busy with ChatGPT login/);
  assert.equal(fixture.chatStarting(), false, "a refused start is no longer starting");
});

test("the wait for a connector check is bounded, and the caller then refuses the turn as before", async () => {
  const host = { manualOperation: "connector verification", manualOperationSettled: new Promise(() => {}) };
  const started = Date.now();
  await waitForConnectorVerification(host, 30);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(host.manualOperation, "connector verification");
});

test("an account's Connect waits for whatever operation holds the browser, and only so long", async () => {
  let settle;
  const host = { manualOperation: "session inspection", manualOperationSettled: new Promise(resolve => { settle = resolve; }) };
  const waiting = waitForManualOperation(host, 5_000);
  setTimeout(() => { host.manualOperation = null; host.manualOperationSettled = null; settle(); }, 20);
  const started = Date.now();
  await waiting;
  assert.ok(Date.now() - started < 1_000, "it returns when the operation ends, not at its limit");

  const stuck = { manualOperation: "MCP connector creation", manualOperationSettled: new Promise(() => {}) };
  const before = Date.now();
  await waitForManualOperation(stuck, 30);
  assert.ok(Date.now() - before < 1_000, "an operation that never ends is waited for only up to the limit");
  assert.equal(stuck.manualOperation, "MCP connector creation", "the caller then refuses as before");
  await waitForManualOperation({ manualOperation: null, manualOperationSettled: null }, 5_000);
});

test("a manual operation tells waiting turns when it ends, failed or not", async () => {
  const fixture = {
    ready: async () => {},
    activeTraceId: null,
    manualOperation: null,
    manualOperationSettled: null,
    activateHomeSurface() {},
    setState() {},
    view: { webContents: { isDestroyed: () => false, setBackgroundThrottling() {} } },
  };
  let during;
  await assert.rejects(BrowserHost.prototype.withManualOperation.call(fixture, "connector verification", async () => {
    during = fixture.manualOperationSettled;
    throw new Error("connector missing");
  }), /connector missing/);
  assert.ok(during instanceof Promise);
  assert.equal(await Promise.race([during.then(() => "settled"), new Promise((resolve) => setTimeout(() => resolve("pending"), 50))]), "settled");
  assert.equal(fixture.manualOperation, null);
  assert.equal(fixture.manualOperationSettled, null);
});

// 2026-11-13: the Browser tab handed every key to the page, so F12 opened nothing and Ctrl+R,
// Alt+Left or Ctrl+L did nothing. It answers Chrome's keys now (and the GPT Browser page is gone).
test("Chrome's browser keys map to their actions, and every other key stays the page's", () => {
  const key = (name, mods = {}) => browserKeyActionForInput({ type: "keyDown", key: name, ...mods }, "win32");
  assert.equal(key("F12"), "devtools");
  assert.equal(key("I", { control: true, shift: true }), "devtools");
  assert.equal(key("J", { control: true, shift: true }), "devtools");
  assert.equal(key("C", { control: true, shift: true }), "devtools");
  assert.equal(key("F5"), "reload");
  assert.equal(key("r", { control: true }), "reload");
  assert.equal(key("R", { control: true, shift: true }), "hard-reload");
  assert.equal(key("F5", { control: true }), "hard-reload");
  assert.equal(key("F5", { shift: true }), "hard-reload");
  assert.equal(key("ArrowLeft", { alt: true }), "back");
  assert.equal(key("ArrowRight", { alt: true }), "forward");
  assert.equal(key("BrowserBack"), "back");
  assert.equal(key("l", { control: true }), "focus-address");
  assert.equal(key("d", { alt: true }), "focus-address");
  assert.equal(key("F6"), "focus-address");
  assert.equal(key("t", { control: true }), "new-tab");
  assert.equal(key("w", { control: true }), "close-tab");
  assert.equal(key("F4", { control: true }), "close-tab");
  for (const [name, mods] of [["a", {}], ["c", { control: true }], ["v", { control: true }], ["ArrowLeft", {}],
    ["t", { control: true, shift: true }], ["Enter", {}], ["F4", { alt: true }], ["r", { alt: true }]]) {
    assert.equal(key(name, mods), null, `${name} ${JSON.stringify(mods)}`);
  }
  assert.equal(browserKeyActionForInput({ type: "keyUp", key: "F12" }, "win32"), null);
  // macOS: Cmd stands for Ctrl, Cmd+Option+I opens the tools, Cmd+[ and Cmd+] go back and forward.
  const mac = (name, mods = {}) => browserKeyActionForInput({ type: "keyDown", key: name, ...mods }, "darwin");
  assert.equal(mac("i", { meta: true, alt: true }), "devtools");
  assert.equal(mac("[", { meta: true }), "back");
  assert.equal(mac("]", { meta: true }), "forward");
  assert.equal(mac("l", { meta: true }), "focus-address");
  assert.equal(mac("l", { control: true }), null);
});

test("a hard reload skips the cache; it goes through the same navigation as the toolbar's", () => {
  const calls = [];
  navigateBrowser({ reloadIgnoringCache: () => calls.push("hard"), reload: () => calls.push("soft"), navigationHistory: {} }, "hard-reload");
  assert.deepEqual(calls, ["hard"]);
});

test("F12 opens developer tools on any page; the other keys act like the toolbar on the page shown", () => {
  const calls = [];
  const page = (name) => ({
    name, open: false, isDestroyed: () => false,
    isDevToolsOpened() { return this.open; },
    openDevTools(options) { this.open = true; calls.push(`tools-open:${name}:${options.mode}`); },
    closeDevTools() { this.open = false; calls.push(`tools-close:${name}`); },
  });
  const shown = page("shown"), parked = page("parked");
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    window: { webContents: { isDestroyed: () => false, focus: () => calls.push("app-page-focus") } },
    selectedTabId: "user-1",
    activeView: () => ({ webContents: shown }),
    navigate: (action) => calls.push(`navigate:${action}`),
    createUserTab: () => calls.push("new-tab"),
    closeTab: async (id) => { calls.push(`close-tab:${id}`); },
    publishShortcut: (action) => calls.push(`shortcut:${action}`),
    logger: { warn() {} },
  });
  host.runBrowserKey(shown, "devtools");
  host.runBrowserKey(shown, "devtools");
  host.runBrowserKey(parked, "devtools");
  for (const action of ["reload", "hard-reload", "back", "forward", "focus-address", "new-tab", "close-tab"]) host.runBrowserKey(shown, action);
  host.runBrowserKey(parked, "reload");
  assert.deepEqual(calls, ["tools-open:shown:detach", "tools-close:shown", "tools-open:parked:detach",
    "navigate:reload", "navigate:hard-reload", "navigate:back", "navigate:forward",
    "app-page-focus", "shortcut:focus-address", "new-tab", "close-tab:user-1"]);
});

test("a Codex turn's tab answers the developer tools key only, and a page off screen answers none", () => {
  const handlers = [];
  const ran = [];
  const contents = { isDestroyed: () => false, on: (event, handler) => { if (event === "before-input-event") handlers.push(handler); } };
  const host = Object.assign(Object.create(BrowserHost.prototype), { runBrowserKey: (_contents, action) => ran.push(action), logger: { warn() {} } });
  let onScreen = true;
  host.bindBrowserKeys(contents, { turn: true });
  host.bindBrowserKeys(contents, { shown: () => onScreen });
  const press = (handler, key) => {
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    handler(event, { type: "keyDown", key });
    return event.prevented;
  };
  assert.equal(press(handlers[0], "F5"), false, "a reload would break the turn");
  assert.equal(press(handlers[0], "F12"), true);
  assert.equal(press(handlers[1], "F5"), true);
  onScreen = false;
  assert.equal(press(handlers[1], "F5"), false, "a parked account's page leaves the key alone");
  assert.deepEqual(ran, ["devtools", "reload"]);
});
