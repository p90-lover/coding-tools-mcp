require("./support/temp-dirs.cjs"); // removes the temp folders this file makes when it ends
const test = require("node:test");
const assert = require("node:assert/strict");
const { BrowserHost } = require("../electron/browser-host.cjs");
const { BrowserControlServer } = require("../electron/control-server.cjs");

test("native proxy resolution requires owner auth, restricts targets, and works without browser automation", async () => {
  const resolved = [];
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => { throw new Error("proxy resolution must not inspect browser contents"); },
    getPreferences: () => { throw new Error("proxy resolution must not depend on integration mode"); },
    resolveProxy: async url => { resolved.push(url); return "PROXY 127.0.0.1:7897"; },
  }).start();
  const { endpoint, token } = server.descriptor();
  const send = (url, authorization = `Bearer ${token}`) => fetch(`${endpoint}/v1/network/resolve-proxy`, {
    method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ url }),
  });
  try {
    const url = "https://chatgpt.com/backend-api/codex/models?client_version=0.153.4";
    assert.equal((await send(url, "Bearer wrong")).status, 401);
    for (const target of ["http://chatgpt.com/backend-api/codex/models", "https://example.com/", "https://secret@chatgpt.com/backend-api/codex/models", "https://chatgpt.com/backend-api/me"]) {
      assert.equal((await send(target)).status, 400);
    }
    const response = await send(url);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { proxy: "PROXY 127.0.0.1:7897" });
    assert.deepEqual(resolved, [url]);
    server.resolveProxy = async () => { throw new Error("private PAC address"); };
    const failure = await send(url);
    assert.equal(failure.status, 400);
    assert.deepEqual(await failure.json(), { error: "System proxy resolution failed" });
  } finally { await server.close(); }
});

test("the activity route returns the in-memory freeze records only to the owner and takes no arguments", async () => {
  const records = [{ at: "2026-11-02T06:00:00.000Z", level: "warning", event: "launcher.main_stalled", detail: { ms: 31000 } }];
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => { throw new Error("an activity read must not touch the browser"); },
    getPreferences: () => ({}),
    readActivity: () => records,
  }).start();
  const { endpoint, token } = server.descriptor();
  const send = (body, authorization = `Bearer ${token}`) => fetch(`${endpoint}/v1/launcher/activity`, {
    method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    assert.equal((await send({}, "Bearer wrong")).status, 401);
    assert.equal((await send({ limit: 5 })).status, 400);
    const response = await send({});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { records });
    server.readActivity = undefined;
    assert.equal((await send({})).status, 400);
  } finally { await server.close(); }
});

test("native relay restricts the backend and streams without cookies", async () => {
  const calls = [];
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => { throw new Error("native relay must not inspect the browser DOM"); },
    getPreferences: () => { throw new Error("native relay must not read preferences"); },
    fetchNative: async (url, init) => {
      calls.push({ url, method: init.method, credentials: init.credentials,
        authorization: init.headers.get("authorization"), cookie: init.headers.get("cookie"),
        secFetchMode: init.headers.get("sec-fetch-mode"),
        body: await new Response(init.body).text() });
      return new Response("data: NATIVE_RELAY_OK\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
  }).start();
  const { endpoint, token } = server.descriptor();
  const send = (url, controlToken = token) => fetch(`${endpoint}/v1/network/native-fetch`, {
    method: "POST",
    headers: { authorization: `Bearer ${controlToken}`, "x-native-url": url,
      "x-native-authorization": "Bearer native-test-token", "x-native-method": "POST",
      "content-type": "application/json", cookie: "DO_NOT_FORWARD", "sec-fetch-mode": "cors" },
    body: '{"model":"gpt-5.6-sol"}',
  });
  try {
    const url = "https://chatgpt.com/backend-api/codex/responses";
    assert.equal((await send(url, "wrong")).status, 401);
    assert.equal((await send("https://example.com/backend-api/codex/responses")).status, 400);
    const response = await send(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    assert.equal(await response.text(), "data: NATIVE_RELAY_OK\n\ndata: [DONE]\n\n");
    assert.deepEqual(calls, [{ url, method: "POST", credentials: "omit",
      authorization: "Bearer native-test-token", cookie: null, secFetchMode: null,
      body: '{"model":"gpt-5.6-sol"}' }]);
  } finally { await server.close(); }
});

test("native relay treats a caller hanging up mid-body as routine, not a second error response", async () => {
  const logs = [];
  const record = (level) => (event, detail) => logs.push({ level, event, detail });
  let upstreamCancelled;
  const cancelled = new Promise((resolve) => { upstreamCancelled = resolve; });
  const server = await new BrowserControlServer({
    logger: { info() {}, debug: record("debug"), warn: record("warn"), error: record("error") },
    getBrowserHost: () => null,
    getPreferences: () => ({}),
    // Headers arrive at once, then the body stalls — like a slow /models body behind a proxy.
    fetchNative: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode("{\"models\":[")); },
      cancel() { upstreamCancelled(); },
    }), { headers: { "content-type": "application/json" } }),
  }).start();
  const { endpoint, token } = server.descriptor();
  const caller = new AbortController();
  try {
    const response = await fetch(`${endpoint}/v1/network/native-fetch`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-native-url": "https://chatgpt.com/backend-api/codex/models",
        "x-native-authorization": "Bearer native-test-token", "x-native-method": "GET" },
      signal: caller.signal,
    });
    assert.equal(response.status, 200);
    caller.abort();
    await cancelled;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(logs.filter((l) => l.level !== "debug"), []);
    assert.deepEqual(logs.map((l) => l.event), ["browser.native_fetch_stream_closed"]);
  } finally { await server.close(); }
});

test("browser control server authenticates and owns turn visibility", async () => {
  const calls = [];
  const logs = [];
  const host = {
    browserInteractionMode: () => "automatic",
    beginTurn: (...args) => {
      calls.push(["start", ...args]);
      return {
        surfaceId: "launcher_surface_id_0123456789AB",
        tabId: "tab-1",
        reused: false,
        connectorBound: false,
      };
    },
    heartbeatTurn: (...args) => calls.push(["heartbeat", ...args]),
    endTurn: (...args) => {
      calls.push(["end", ...args]);
      return { cancelledByUser: false };
    },
  };
  const server = await new BrowserControlServer({
    logger: {
      info: (event, detail) => logs.push(["info", event, detail]),
      warn: (event, detail) => logs.push(["warn", event, detail]),
    },
    getBrowserHost: () => host,
    getPreferences: () => ({ showBrowserDuringTurns: true }),
  }).start();
  const descriptor = server.descriptor();
  try {
    const unauthenticated = await fetch(`${descriptor.endpoint}/v1/turn/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phase: "start", traceId: "abcdef123456" }),
    });
    assert.equal(unauthenticated.status, 401);

    const invalidOwner = await fetch(`${descriptor.endpoint}/v1/turn/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({ phase: "start", traceId: "abcdef123456", helperPid: 0 }),
    });
    assert.equal(invalidOwner.status, 400);

    const start = await fetch(`${descriptor.endpoint}/v1/turn/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        phase: "start",
        traceId: "abcdef123456",
        helperPid: process.pid,
        conversationKey: "a".repeat(64),
        connectorIdentity: "Codex Native2",
        requireRetainedConversation: true,
      }),
    });
    assert.equal(start.status, 200);

    const heartbeat = await fetch(`${descriptor.endpoint}/v1/turn/heartbeat`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        phase: "heartbeat",
        traceId: "abcdef123456",
        helperPid: process.pid,
        refreshViewport: true,
      }),
    });
    assert.equal(heartbeat.status, 200);

    const invalidRefresh = await fetch(`${descriptor.endpoint}/v1/turn/heartbeat`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        phase: "heartbeat",
        traceId: "abcdef123456",
        helperPid: process.pid,
        refreshViewport: "yes",
      }),
    });
    assert.equal(invalidRefresh.status, 400);

    const ownerlessEnd = await fetch(`${descriptor.endpoint}/v1/turn/end`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({ phase: "end", traceId: "abcdef123456", status: "failed" }),
    });
    assert.equal(ownerlessEnd.status, 400);

    const end = await fetch(`${descriptor.endpoint}/v1/turn/end`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        phase: "end",
        traceId: "abcdef123456",
        helperPid: process.pid,
        status: "completed",
        retain: true,
        connectorBound: true,
      }),
    });
    assert.equal(end.status, 200);
    // The last start argument is the request's own opaque id (an abandoned start releases by it).
    const startRequest = calls[0][7];
    assert.match(startRequest, /^[A-Za-z0-9_-]{16}$/);
    assert.deepEqual(calls, [
      [
        "start",
        "abcdef123456",
        true,
        process.pid,
        "a".repeat(64),
        "Codex Native2",
        true,
        startRequest,
        // No nativeThreadId: this start opens a fresh ChatGPT thread.
        undefined,
      ],
      ["heartbeat", "abcdef123456", process.pid, true],
      ["end", "abcdef123456", process.pid, "completed", true, undefined, true, true],
    ]);
    assert.equal(logs.some(([, event]) => event === "browser.turn_started"), true);
    assert.equal(logs.some(([, event]) => event === "browser.turn_ended"), true);
  } finally {
    await server.close();
  }
});

test("a turn start its helper stopped waiting for releases the turn, unless a later start took the tab", async () => {
  // The helper's turn was cancelled (or it gave up and will start again) while the tab still loaded.
  for (const takenLater of [false, true]) {
    let finishLoad, reportBegin;
    const loaded = new Promise((resolve) => { finishLoad = resolve; });
    const begun = new Promise((resolve) => { reportBegin = resolve; });
    const ended = [];
    const host = {
      browserInteractionMode: () => "automatic",
      async beginTurn(traceId, _reveal, _pid, _key, _connector, _retained, startRequest) {
        reportBegin(startRequest);
        await loaded;
        return { surfaceId: "launcher_surface_id_0123456789AB", tabId: "tab-1", reused: false, connectorBound: false };
      },
      ownsTurnStart: () => !takenLater,
      endTurn: async (...args) => { ended.push(args.slice(0, 3)); return { cancelledByUser: false }; },
    };
    const logs = [];
    const server = await new BrowserControlServer({
      logger: { info() {}, warn: (event, detail) => logs.push([event, detail]), error() {} },
      getBrowserHost: () => host,
      getPreferences: () => ({ showBrowserDuringTurns: false }),
    }).start();
    const descriptor = server.descriptor();
    try {
      const helper = new AbortController();
      const request = fetch(`${descriptor.endpoint}/v1/turn/start`, {
        method: "POST",
        headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
        body: JSON.stringify({ phase: "start", traceId: "abandon12345", helperPid: process.pid }),
        signal: helper.signal,
      }).catch((error) => error);
      await begun;
      helper.abort();
      assert.equal((await request).name, "AbortError");
      await new Promise((resolve) => setTimeout(resolve, 50));
      finishLoad();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(ended, takenLater ? [] : [["abandon12345", process.pid, "aborted"]]);
      assert.deepEqual(logs.at(-1), ["browser.turn_start_abandoned", { traceId: "abandon12345", released: !takenLater }]);
    } finally {
      await server.close();
    }
  }
});

test("browser control server withholds a new turn lease until its browser surface is ready", async () => {
  let releaseSurface;
  let reportBegin;
  const surfaceReady = new Promise((resolve) => { releaseSurface = resolve; });
  const beginCalled = new Promise((resolve) => { reportBegin = resolve; });
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => ({
      browserInteractionMode: () => "automatic",
      beginTurn() {
        reportBegin();
        return surfaceReady;
      },
    }),
    getPreferences: () => ({ showBrowserDuringTurns: false }),
  }).start();
  const descriptor = server.descriptor();
  try {
    let responseSettled = false;
    const responsePromise = fetch(`${descriptor.endpoint}/v1/turn/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        phase: "start",
        traceId: "surface123456",
        helperPid: process.pid,
      }),
    }).then((response) => {
      responseSettled = true;
      return response;
    });

    await beginCalled;
    await Promise.resolve();
    assert.equal(responseSettled, false);

    releaseSurface({
      surfaceId: "launcher_surface_id_0123456789AB",
      tabId: "tab-ready",
      reused: false,
      connectorBound: false,
    });
    const response = await responsePromise;
    assert.equal(response.status, 200);
    assert.equal((await response.json()).tabId, "tab-ready");
  } finally {
    await server.close();
  }
});

test("manual control keeps start idempotency separate from long Sent observation", async () => {
  const calls = [];
  const prompt = "p".repeat(32 * 1024);
  const host = {
    browserInteractionMode: () => "manual",
    beginManualTurn: (...args) => {
      calls.push(["start", ...args]);
      return {
        tabId: "manual-tab",
        reused: false,
        deadlineAt: new Date(Date.now() + 30_000).toISOString(),
        state: "awaiting-user",
      };
    },
    waitManualSent: async (...args) => {
      calls.push(["wait", ...args]);
      return { status: "sent", sentAt: "2026-08-30T00:00:00.000Z" };
    },
    waitManualTerminal: async (...args) => {
      calls.push(["wait-terminal", ...args]);
      return { status: "cancelled" };
    },
    markManualTurnStarted: (...args) => calls.push(["started", ...args]),
    endManualTurn: (...args) => {
      calls.push(["end", ...args]);
      return { cancelledByUser: false };
    },
  };
  const logs = [];
  const server = await new BrowserControlServer({
    logger: {
      info: (event, detail) => logs.push([event, detail]),
      warn() {},
      error() {},
    },
    getBrowserHost: () => host,
    getPreferences: () => ({ browserInteractionMode: "manual" }),
  }).start();
  const descriptor = server.descriptor();
  const post = (path, body) => fetch(`${descriptor.endpoint}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const owner = { traceId: "manual123456", helperPid: process.pid };
  try {
    assert.equal((await post("/v1/manual/start", {
      ...owner,
      prompt,
      resumePrompt: "incremental prompt",
      conversationKey: "c".repeat(64),
      compaction: true,
    })).status, 200);
    assert.equal((await post("/v1/manual/wait-sent", owner)).status, 200);
    assert.equal((await post("/v1/manual/wait-terminal", owner)).status, 200);
    assert.equal((await post("/v1/manual/started", owner)).status, 200);
    assert.equal((await post("/v1/manual/end", { ...owner, status: "completed", retain: true })).status, 200);
    assert.equal(calls[0][0], "start");
    assert.equal(calls[0][3], prompt);
    assert.equal(calls[0][5], "incremental prompt");
    assert.equal(calls[0][6], true);
    assert.equal(calls[1][0], "wait");
    assert.equal(calls[2][0], "wait-terminal");
    assert.equal(logs.some(([, detail]) => JSON.stringify(detail).includes(prompt)), false);
  } finally {
    await server.close();
  }
});

test("manual start has one explicit bounded body allowance and automatic turns stay disabled", async () => {
  let started = 0;
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => ({
      browserInteractionMode: () => "manual",
      beginManualTurn() {
        started += 1;
        return { tabId: "manual-tab", reused: false, deadlineAt: null, state: "awaiting-user" };
      },
      beginTurn() { throw new Error("must not start automatic turn"); },
    }),
    getPreferences: () => ({ browserInteractionMode: "manual" }),
  }).start();
  const descriptor = server.descriptor();
  const headers = { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" };
  try {
    const tooLarge = await fetch(`${descriptor.endpoint}/v1/manual/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ traceId: "manual123456", helperPid: process.pid, prompt: "x".repeat((3 * 1024 * 1024) + 1) }),
    });
    assert.equal(tooLarge.status, 400);
    assert.equal(started, 0);
    const automatic = await fetch(`${descriptor.endpoint}/v1/turn/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ traceId: "automatic123", helperPid: process.pid }),
    });
    assert.equal(automatic.status, 400);
  } finally {
    await server.close();
  }
});

test("manual control rejects session inspection before any browser helper can run", async () => {
  let inspected = false;
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => ({
      browserInteractionMode: () => "manual",
      inspectSession() {
        inspected = true;
        const error = new Error("ChatGPT session and capability inspection is disabled in Zero Risk mode");
        error.code = "manual_browser_inspection_disabled";
        throw error;
      },
    }),
    getPreferences: () => ({ browserInteractionMode: "manual" }),
  }).start();
  const descriptor = server.descriptor();
  try {
    const response = await fetch(`${descriptor.endpoint}/v1/session/inspect`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({ detectCapabilities: true }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      error: "ChatGPT session and capability inspection is disabled in Zero Risk mode",
      code: "manual_browser_inspection_disabled",
    });
    assert.equal(inspected, false);
  } finally {
    await server.close();
  }
});

test("manual-to-automatic transaction exposes capability inspection and preserves tabs on rollback", async () => {
  const retained = { id: "manual-ready", status: "ready", interactionMode: "manual" };
  const removed = [];
  let inspections = 0;
  let ownershipMarks = 0;
  const host = Object.assign(Object.create(BrowserHost.prototype), {
    getBrowserInteractionMode: () => "manual",
    interactionModeOverride: null,
    manualOperation: null,
    turnTabs: new Map([[retained.id, retained]]),
    selectedTabId: retained.id,
    runSessionInspection: async (detectCapabilities) => {
      inspections += 1;
      assert.equal(detectCapabilities, true);
      assert.equal(host.browserInteractionMode(), "automatic");
      return { authenticated: true, temporary: true, url: "https://chatgpt.com/" };
    },
    removeTurnTab(tab, abortRunning) {
      assert.equal(abortRunning, false);
      removed.push(tab.id);
      this.turnTabs.delete(tab.id);
    },
    markOwnedSurface: async () => { ownershipMarks += 1; },
    snapshot: () => ({ activeTabId: "home" }),
  });
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {} },
    getBrowserHost: () => host,
    getPreferences: () => ({ browserInteractionMode: "manual" }),
  }).start();
  const descriptor = server.descriptor();
  const inspect = () => fetch(`${descriptor.endpoint}/v1/session/inspect`, {
    method: "POST",
    headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
    body: JSON.stringify({ detectCapabilities: true }),
  });
  try {
    await assert.rejects(
      host.withInteractionModeChange("automatic", async () => {
        const response = await inspect();
        assert.equal(response.status, 200);
        assert.equal(host.turnTabs.size, 1);
        throw new Error("runtime setup failed");
      }),
      /runtime setup failed/,
    );
    assert.equal(host.browserInteractionMode(), "manual");
    assert.deepEqual([...host.turnTabs.keys()], [retained.id]);
    assert.deepEqual(removed, []);

    const result = await host.withInteractionModeChange("automatic", async commit => {
      const response = await inspect();
      assert.equal(response.status, 200);
      await commit();
      return "configured";
    });
    assert.equal(result, "configured");
    assert.equal(host.browserInteractionMode(), "manual");
    assert.equal(host.turnTabs.size, 1);
    assert.deepEqual(removed, []);
    assert.equal(inspections, 2);
    assert.equal(ownershipMarks, 1);
  } finally {
    await server.close();
  }
});

test("browser control server reports a missing retained conversation as a typed conflict", async () => {
  const host = {
    browserInteractionMode: () => "automatic",
    beginTurn: () => {
      const error = new Error("The retained ChatGPT conversation is no longer available");
      error.code = "retained_conversation_unavailable";
      throw error;
    },
  };
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {} },
    getBrowserHost: () => host,
    getPreferences: () => ({ showBrowserDuringTurns: false }),
  }).start();
  const descriptor = server.descriptor();
  try {
    const response = await fetch(`${descriptor.endpoint}/v1/turn/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${descriptor.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        phase: "start",
        traceId: "missing123456",
        helperPid: process.pid,
        conversationKey: "a".repeat(64),
        requireRetainedConversation: true,
      }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      error: "The retained ChatGPT conversation is no longer available",
      code: "retained_conversation_unavailable",
    });
  } finally {
    await server.close();
  }
});

test("browser control server releases only ready tabs for an authenticated conversation key", async () => {
  const removed = [];
  const releaseEvents = [];
  const ready = {
    id: "ready-tab",
    traceId: "ready-trace",
    status: "ready",
    conversationKey: "b".repeat(64),
  };
  const running = {
    id: "running-tab",
    traceId: "running-trace",
    status: "running",
    conversationKey: "b".repeat(64),
  };
  const host = {
    turnTabs: new Map([[ready.id, ready], [running.id, running]]),
    logger: { info: (event, detail) => releaseEvents.push([event, detail]) },
    removeTurnTab(tab, abortRunning) {
      assert.equal(abortRunning, false);
      removed.push(tab.id);
      this.turnTabs.delete(tab.id);
    },
  };
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {} },
    getBrowserHost: () => host,
    getPreferences: () => ({}),
  }).start();
  const descriptor = server.descriptor();
  try {
    const unauthenticated = await fetch(`${descriptor.endpoint}/v1/turn/release`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationKey: "b".repeat(64) }),
    });
    assert.equal(unauthenticated.status, 401);

    const response = await fetch(`${descriptor.endpoint}/v1/turn/release`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${descriptor.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ conversationKey: "b".repeat(64) }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, released: 1 });
    assert.deepEqual(removed, ["ready-tab"]);
    assert.deepEqual([...host.turnTabs.keys()], ["running-tab"]);
    assert.deepEqual(releaseEvents, [["browser.tab_released", {
      tabId: "ready-tab",
      traceId: "ready-trace",
      status: "ready",
      reason: "retained_conversation_superseded",
    }]]);
  } finally {
    await server.close();
  }
});

test("browser control server rejects malformed retained-conversation contracts", async () => {
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {} },
    getBrowserHost: () => ({ beginTurn: () => assert.fail("invalid request reached browser host") }),
    getPreferences: () => ({}),
  }).start();
  const descriptor = server.descriptor();
  const post = (body) => fetch(`${descriptor.endpoint}/v1/turn/start`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${descriptor.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ traceId: "abcdef123456", helperPid: process.pid, ...body }),
  });
  try {
    assert.equal((await post({ conversationKey: "ABC" })).status, 400);
    assert.equal((await post({ requireRetainedConversation: true })).status, 400);
    assert.equal((await post({ connectorIdentity: "Codex Native2" })).status, 400);
  } finally {
    await server.close();
  }
});

test("turn lifecycle and native proxy failures reach the MCP event observer without changing responses", async () => {
  const observed = [];
  const host = {
    browserInteractionMode: () => "automatic",
    beginTurn: () => ({ surfaceId: "launcher_surface_id_0123456789AB", tabId: "tab-1", reused: false, connectorBound: false }),
    heartbeatTurn: () => {},
    endTurn: () => ({ cancelledByUser: false }),
  };
  let failNative = true;
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    getBrowserHost: () => host,
    getPreferences: () => ({}),
    fetchNative: async () => {
      if (failNative) throw new Error("net::ERR_PROXY_CONNECTION_FAILED");
      return new Response("{}", { headers: { "content-type": "application/json" } });
    },
    onTurnEvent: (event) => {
      observed.push(event);
      if (event.type === "heartbeat") throw new Error("observer failures are ignored");
    },
  }).start();
  const { endpoint, token } = server.descriptor();
  const post = (path, body) => fetch(`${endpoint}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const native = () => fetch(`${endpoint}/v1/network/native-fetch`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-native-url": "https://chatgpt.com/backend-api/codex/models",
      "x-native-authorization": "Bearer native-test-token", "x-native-method": "GET" },
  });
  try {
    const key = "b".repeat(64);
    assert.equal((await post("/v1/turn/start", { traceId: "trace_event_1", helperPid: process.pid, conversationKey: key })).status, 200);
    assert.equal((await post("/v1/turn/heartbeat", { traceId: "trace_event_1", helperPid: process.pid })).status, 200);
    assert.equal((await post("/v1/turn/end", { traceId: "trace_event_1", helperPid: process.pid, status: "failed", message: "Upstream error" })).status, 200);
    assert.equal((await post("/v1/turn/end", { traceId: "trace_event_1", helperPid: process.pid, status: "bogus" })).status, 400);
    assert.equal((await native()).status, 502);
    failNative = false;
    assert.equal((await native()).status, 200);
    assert.deepEqual(observed, [
      { type: "start", traceId: "trace_event_1", conversationKey: key, manual: false },
      { type: "heartbeat", traceId: "trace_event_1" },
      { type: "end", traceId: "trace_event_1", status: "failed", conversationKey: undefined, message: "Upstream error", manual: false },
      { type: "native_fetch_failed", netError: "ERR_PROXY_CONNECTION_FAILED" },
      { type: "native_fetch_ok" },
    ]);
  } finally { await server.close(); }
});

test("the Codex model catalog is served from the last good copy when the live request is slow or fails", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-models-"));
  let mode = "ok";
  let release;
  const served = [];
  const server = await new BrowserControlServer({
    logger: { info(event, detail) { if (event === "browser.native_models_cache_served") served.push(detail.reason); }, warn() {}, error() {}, debug() {} },
    getBrowserHost: () => null,
    getPreferences: () => ({}),
    modelsCacheDir: dir,
    modelsCacheWaitMs: 50,
    fetchNative: async () => {
      if (mode === "fail") throw new Error("net::ERR_PROXY_CONNECTION_FAILED");
      if (mode === "slow") await new Promise((resolve) => { release = resolve; });
      return new Response(JSON.stringify({ models: [mode] }), { headers: { "content-type": "application/json", etag: `"${mode}"` } });
    },
  }).start();
  const { endpoint, token } = server.descriptor();
  const ask = (account = "Bearer account-a") => fetch(`${endpoint}/v1/network/native-fetch`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-native-url": "https://chatgpt.com/backend-api/codex/models?client_version=1",
      "x-native-authorization": account, "x-native-method": "GET" },
  });
  try {
    // No copy yet: a live failure is still a 502, exactly as before.
    mode = "fail";
    assert.equal((await ask()).status, 502);
    // A live success is passed through with its headers and saved.
    mode = "ok";
    const live = await ask();
    assert.equal(live.status, 200);
    assert.equal(live.headers.get("etag"), '"ok"');
    assert.deepEqual(await live.json(), { models: ["ok"] });
    // Failing or slow live requests are answered from the saved copy.
    mode = "fail";
    const failed = await ask();
    assert.equal(failed.headers.get("x-coding-tools-models-cache"), "failed");
    assert.deepEqual(await failed.json(), { models: ["ok"] });
    mode = "slow";
    const late = await ask();
    assert.equal(late.headers.get("x-coding-tools-models-cache"), "late");
    assert.deepEqual(await late.json(), { models: ["ok"] });
    // The slow request still finishes and refreshes the copy for next time.
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    mode = "fail";
    assert.deepEqual(await (await ask()).json(), { models: ["slow"] });
    // Repeated polls on the cache log once per reason, not once per poll; a live answer resets it.
    await ask();
    await ask();
    assert.deepEqual(served, ["failed", "late", "failed"]);
    mode = "ok";
    await ask();
    mode = "fail";
    await ask();
    assert.deepEqual(served, ["failed", "late", "failed", "failed"]);
    // Each account has its own copy.
    assert.equal((await ask("Bearer account-b")).status, 502);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the catalog copy is read off the main thread and an unchanged catalog is not written again", async () => {
  // Each catalog request read, parsed and rewrote ~600 KB synchronously, stalling the app on a busy disk.
  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-models-quiet-"));
  let models = ["a"];
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    getBrowserHost: () => null,
    getPreferences: () => ({}),
    modelsCacheDir: dir,
    modelsCacheWaitMs: 2_000,
    fetchNative: async () => new Response(JSON.stringify({ models }), { headers: { "content-type": "application/json" } }),
  }).start();
  const { endpoint, token } = server.descriptor();
  const ask = () => fetch(`${endpoint}/v1/network/native-fetch`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-native-url": "https://chatgpt.com/backend-api/codex/models?client_version=1",
      "x-native-authorization": "Bearer account-a", "x-native-method": "GET" },
  });
  const { readFileSync } = fs;
  const { writeFile } = fs.promises;
  const syncReads = [];
  let writes = 0;
  fs.readFileSync = function (file, ...rest) { if (String(file).startsWith(dir)) syncReads.push(file); return readFileSync.call(this, file, ...rest); };
  fs.promises.writeFile = function (file, ...rest) { if (String(file).startsWith(dir)) writes += 1; return writeFile.call(this, file, ...rest); };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  try {
    for (let i = 0; i < 3; i++) { assert.deepEqual(await (await ask()).json(), { models: ["a"] }); await settle(); }
    assert.equal(writes, 1, "the same catalog is saved once");
    models = ["a", "b"];
    await (await ask()).arrayBuffer();
    await settle();
    assert.equal(writes, 2, "a changed catalog is saved");
    assert.deepEqual(syncReads, [], "no synchronous read of the copy");
  } finally {
    fs.readFileSync = readFileSync;
    fs.promises.writeFile = writeFile;
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("catalog copies for sign-ins unused for a week and stray temporaries are pruned", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-models-prune-"));
  const old = path.join(dir, "old-sign-in.json"), stray = path.join(dir, "x.json.1.tmp"), recent = path.join(dir, "recent.json");
  for (const file of [old, stray, recent]) fs.writeFileSync(file, "{}");
  const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  fs.utimesSync(old, weekAgo, weekAgo);
  fs.utimesSync(stray, weekAgo, weekAgo);
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    getBrowserHost: () => null,
    getPreferences: () => ({}),
    modelsCacheDir: dir,
    modelsCacheWaitMs: 2_000,
    fetchNative: async () => new Response(JSON.stringify({ models: ["a"] }), { headers: { "content-type": "application/json" } }),
  }).start();
  const { endpoint, token } = server.descriptor();
  try {
    await (await fetch(`${endpoint}/v1/network/native-fetch`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-native-url": "https://chatgpt.com/backend-api/codex/models?client_version=1",
        "x-native-authorization": "Bearer account-a", "x-native-method": "GET" },
    })).arrayBuffer();
    // Pruning runs in the background after the answer; wait for it rather than a fixed 100 ms.
    const saved = () => fs.readdirSync(dir).filter((name) => name !== "recent.json" && name.endsWith(".json")).length === 1;
    for (const stop = Date.now() + 5_000; (fs.existsSync(old) || fs.existsSync(stray) || !saved()) && Date.now() < stop;) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(!fs.existsSync(old) && !fs.existsSync(stray), "a sign-in's copy unused for a week and a stray temporary are removed");
    assert.ok(fs.existsSync(recent), "a recent copy for another sign-in stays");
    assert.equal(fs.readdirSync(dir).filter((name) => name !== "recent.json" && name.endsWith(".json")).length, 1, "the new copy is saved");
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a native fetch aborted before its response arrives fails instead of hanging", async () => {
  const { EventEmitter } = require("node:events");
  const { fetchNativeWithProxyAuth } = require("../electron/control-server.cjs");
  const requests = [];
  // Electron's ClientRequest: abort() emits "abort" and "close", never "error".
  const electronNet = { request: () => {
    const request = Object.assign(new EventEmitter(), {
      aborted: false,
      abort() { if (this.aborted) return; this.aborted = true; process.nextTick(() => { this.emit("abort"); this.emit("close"); }); },
      end() {},
    });
    requests.push(request);
    return request;
  } };
  const controller = new AbortController();
  // A stalled proxy: no response, ever. The update's idle guard (or a caller's deadline) aborts it.
  const pending = fetchNativeWithProxyAuth({ electronNet, browserSession: {}, url: "https://github.com/x",
    options: { method: "GET", headers: {}, signal: controller.signal }, getProxyCredentials: () => null });
  setTimeout(() => controller.abort(new Error("Update request timed out")), 10);
  const settled = await Promise.race([pending.then(() => "resolved", (error) => error.message),
    new Promise((resolve) => setTimeout(() => resolve("still pending"), 500))]);
  assert.equal(settled, "Update request timed out");
  assert.equal(requests[0].aborted, true, "the request itself is cancelled");
});

test("a native fetch hands Electron a string URL even when given a URL object", async () => {
  const { EventEmitter } = require("node:events");
  const { fetchNativeWithProxyAuth } = require("../electron/control-server.cjs");
  const sent = [];
  // Like Electron's net.request: anything but a string URL fails with "Invalid URL".
  const electronNet = { request: (options) => {
    sent.push(options);
    const request = Object.assign(new EventEmitter(), { abort() {}, end() {
      queueMicrotask(() => {
        if (typeof options.url !== "string") request.emit("error", new TypeError("Invalid URL"));
        else request.emit("redirect", 302, "GET", "https://release-assets.githubusercontent.com/asset", {});
      });
    } });
    return request;
  } };
  // The app plugin download asks GitHub's API for an asset with a URL object and redirect: "manual".
  const response = await fetchNativeWithProxyAuth({ electronNet, browserSession: {},
    url: new URL("https://api.github.com/repos/owner/repo/releases/assets/7"),
    options: { method: "GET", headers: { accept: "application/octet-stream" }, redirect: "manual" }, getProxyCredentials: () => null });
  assert.equal(sent[0].url, "https://api.github.com/repos/owner/repo/releases/assets/7");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "https://release-assets.githubusercontent.com/asset");
});

test("owned session reads authenticate the proxy and include only their selected cookie jar", async () => {
  const { EventEmitter } = require("node:events");
  const { Readable } = require("node:stream");
  const { fetchNativeWithProxyAuth } = require("../electron/control-server.cjs");
  const owned = { account: "selected" }, sent = [];
  let challenged = 0;
  const electronNet = { request: options => {
    sent.push(options);
    const request = Object.assign(new EventEmitter(), { abort() {}, end() {
      queueMicrotask(() => request.emit("login", { isProxy: true, host: "proxy.invalid", port: 8080 }, (username, password) => {
        assert.equal(username, "saved-user"); assert.equal(password, "saved-password");
        request.emit("response", Object.assign(Readable.from([Buffer.from('{"user":{"id":"selected"}}')]), {
          statusCode: 200, headers: { "content-type": "application/json" },
        }));
      }));
    } });
    return request;
  } };
  const response = await fetchNativeWithProxyAuth({ electronNet, browserSession: owned,
    url: "https://chatgpt.com/api/auth/session", useSessionCookies: true,
    options: { method: "GET", headers: { accept: "application/json", cookie: "untrusted=discard", "proxy-authorization": "discard" } },
    getProxyCredentials: info => { challenged++; assert.equal(info.isProxy, true); return { username: "saved-user", password: "saved-password" }; },
  });
  assert.equal((await response.json()).user.id, "selected");
  assert.equal(challenged, 1);
  assert.equal(sent[0].session, owned);
  assert.equal(sent[0].credentials, "include");
  assert.equal(sent[0].useSessionCookies, true);
  assert.equal(sent[0].redirect, "manual");
  assert.equal(sent[0].headers.cookie, undefined);
  assert.equal(sent[0].headers["proxy-authorization"], undefined);
});

test("cookie-bearing transport rejects destinations and methods outside the session read", async () => {
  const { fetchNativeWithProxyAuth } = require("../electron/control-server.cjs");
  let requests = 0;
  for (const [url, method] of [
    ["http://chatgpt.com/api/auth/session", "GET"], ["https://example.com/api/auth/session", "GET"],
    ["https://chatgpt.com/backend-api/me", "GET"], ["https://chatgpt.com/api/auth/session?x=1", "GET"],
    ["https://user@chatgpt.com/api/auth/session", "GET"], ["https://chatgpt.com/api/auth/session#x", "GET"],
    ["https://chatgpt.com/api/auth/session", "POST"],
  ]) await assert.rejects(fetchNativeWithProxyAuth({ electronNet: { request() { requests++; throw new Error("Network must not run"); } },
    browserSession: {}, url, options: { method, headers: {} }, useSessionCookies: true, getProxyCredentials: () => null,
  }), /session.*GET|GET.*session/i);
  assert.equal(requests, 0);
});

test("ordinary native fetches remain cookie-less even when fetch options ask for credentials", async () => {
  const { EventEmitter } = require("node:events");
  const { Readable } = require("node:stream");
  const { fetchNativeWithProxyAuth } = require("../electron/control-server.cjs");
  let sent;
  const response = await fetchNativeWithProxyAuth({ electronNet: { request(options) {
    sent = options;
    const request = Object.assign(new EventEmitter(), { abort() {}, end() { queueMicrotask(() => request.emit("response",
      Object.assign(Readable.from([Buffer.from("ok")]), { statusCode: 200, headers: {} }))); } });
    return request;
  } }, browserSession: {}, url: "https://github.com/update", options: { method: "GET", credentials: "include", headers: { cookie: "discard" } }, getProxyCredentials: () => null });
  assert.equal(await response.text(), "ok");
  assert.equal(sent.credentials, "omit");
  assert.equal(sent.useSessionCookies, false);
  assert.equal(sent.headers.cookie, undefined);
});

test("a turn's end reaches the event observer only once the host accepted it", async () => {
  // Bug hunt 2026-11-24 I7: the end event was reported before endTurn/endManualTurn checked the owner
  // and pid, so a stale or duplicate end that was refused (400) still marked a running turn ended.
  const observed = [];
  const host = {
    browserInteractionMode: () => "automatic",
    beginTurn: () => ({ surfaceId: "launcher_surface_id_0123456789AB", tabId: "tab-1", reused: false, connectorBound: false }),
    heartbeatTurn: () => {},
    endTurn: (traceId, helperPid) => { if (helperPid !== process.pid) throw new Error("turn ownership mismatch"); return { cancelledByUser: false }; },
  };
  const server = await new BrowserControlServer({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    getBrowserHost: () => host, getPreferences: () => ({}),
    onTurnEvent: (event) => observed.push(event),
  }).start();
  const { endpoint, token } = server.descriptor();
  const post = (path, body) => fetch(`${endpoint}${path}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    assert.equal((await post("/v1/turn/start", { traceId: "trace_end_1", helperPid: process.pid, conversationKey: "c".repeat(64) })).status, 200);
    assert.equal((await post("/v1/turn/end", { traceId: "trace_end_1", helperPid: process.pid + 1, status: "completed" })).status, 400);
    assert.deepEqual(observed.map((event) => event.type), ["start"], "a refused end is not an end");
    assert.equal((await post("/v1/turn/end", { traceId: "trace_end_1", helperPid: process.pid, status: "completed" })).status, 200);
    assert.deepEqual(observed.map((event) => event.type), ["start", "end"]);
  } finally { await server.close(); }
});

test("old model-catalog copies are pruned at most daily, not only on a run's first write", async (t) => {
  // Bug hunt 2026-11-24 I8: the prune ran once per app run, so a long-running app kept a ~600 KB
  // catalog file for every rotated sign-in token until it restarted.
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.resolve(__dirname, "../../aiTemp", `ct-models-prune-${process.pid}`);
  fs.mkdirSync(root, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-24T00:00:00Z") });
  const server = new BrowserControlServer({ logger: { info() {}, warn() {}, error() {}, debug() {} },
    getBrowserHost: () => null, getPreferences: () => ({}), modelsCacheDir: root });
  const old = (name) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, "{}");
    const at = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    fs.utimesSync(file, at, at);
  };
  old("first-old.json");
  await server.writeModelsCache(path.join(root, "a.json"), "application/json", "{}");
  assert.ok(!fs.existsSync(path.join(root, "first-old.json")), "the first write prunes");
  old("rotated-later.json");
  t.mock.timers.setTime(Date.now() + 25 * 60 * 60_000);
  await server.writeModelsCache(path.join(root, "b.json"), "application/json", "{}");
  assert.ok(!fs.existsSync(path.join(root, "rotated-later.json")), "a day later the next write prunes again");
});
