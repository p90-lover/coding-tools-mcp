"use strict";

// A synchronous disk or process call on Electron main holds every window until it returns, and on
// this machine's busy hard disk that is seconds: launcher.main_blocked has named 0.3-27 s calls on
// every release since 0.8.35 (main-blocking-calls.cjs), each found only after it froze the app.
// This ratchet keeps the count of `*Sync(` calls in each main-process module from growing. A new
// one fails here: read or write with fs.promises, start programs with runOffThread/spawnOffThread
// (off-thread-run.cjs), or, for a call that never runs on main or runs only at startup or quit, add
// one to that file's count below with the reason in the commit. Lower a count when you remove calls.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "electron");
const SYNC_CALL = /\b[A-Za-z]+Sync(?:\.native)?\s*\(/g;

const ALLOWED = {
  "agent-orchestrator-accounting.cjs": 2, "agent-orchestrator-gateway.cjs": 4, "agent-orchestrator-upstream.cjs": 6,
  "agent-orchestrator-workflow.cjs": 7, "antigravity-cli.cjs": 11,
  // app-update-worker.cjs +4 (2026-11-14): the swap marker's removal on each early exit and the rollback's
  // check for a lost old copy run in the detached update worker (applyStaged, recoverJournal, swapIn),
  // never on Electron main, which uses only its recordResult, sweep and writeJsonDurable.
  "ao-db-maintenance.cjs": 3, "ao-dependency-links.cjs": 7, "app-handler-paths.cjs": 1, "app-plugins.cjs": 10, "app-update-worker.cjs": 51,
  "app-update.cjs": 19, "atomic-file.cjs": 11, "autostart.cjs": 2, "backend-bundle.cjs": 18, "browser-accounts.cjs": 1,
  // createBrowserAccountMcpSync (#1089) is a factory named for the account MCP sync, not a synchronous call:
  // its one match here and its one in main.cjs (counted there) do no disk or process work.
  "browser-account-mcp.cjs": 1,
  // The prior port record is captured before the first await; ready apps are rejected before IO.
  "browser-debugging.cjs": 1,
  "browser-host.cjs": 3, "ca-distrust.cjs": 5, "chat-agent-tools.cjs": 4, "chat-archive.cjs": 1,
  // chat-edits, chat-loops, chat-wakeups, chat-schedules +1 (2026-11-25): a torn state file is renamed
  // aside (renameSync) in the same one read at startup, when the workflow is created, as chat-goals.cjs
  // already did; chat-mcp-servers +1 for the same in load(), the rare read before preload() (async).
  "chat-edits.cjs": 2, "chat-goals.cjs": 2, "chat-loops.cjs": 2, "chat-mcp-servers.cjs": 2, "chat-sandbox.cjs": 5, "chat-wakeups.cjs": 2,
  // /schedule reads its saved schedules once, when the workflow is created at startup; it saves off the main thread.
  "chat-schedules.cjs": 2,
  "chatgpt-desktop-sync.cjs": 1, "chatgpt-desktop.cjs": 25, "codex-chat-lifecycle-sync.cjs": 9,
  "codex-thread-accounts.cjs": 2, "codex-thread-stats.cjs": 1, "computer-control.cjs": 4, "cpa-antigravity-reauth.cjs": 4,
  // +9 (#1251): the account migration to Provider Manager kinds and the retired-plugin Trash step run in
  // CPA's own wrapper process (cpa-managed.cjs run/refresh), never on Electron main, which only asks
  // helperPricesPath for a path.
  // +4: the management-key file read, its removal when it cannot be narrowed, and the two access commands
  // (shareManagementKey) run only in CPA's wrapper process.
  "cpa-codex-long-run.cjs": 6, "cpa-managed.cjs": 58, "durable-state.cjs": 5, "external-services.cjs": 27,
  "extra-tunnels.cjs": 5, "gui-update.cjs": 12, "headless-host.cjs": 11, "in-use-files.cjs": 4,
  "keysmith-ipc.cjs": 3, "keysmith-managed.cjs": 11, "logging.cjs": 8, "loopback-mesh.cjs": 1,
  // +1: the off-system-drive temporary folder is made once at startup, before any window or child
  // exists (system-drive.cjs): Chromium's helpers read TEMP as they start.
  // main.cjs 25 -> 23 (bug hunt 2026-11-24 I3): Open folder and Reveal file stat the path off the main
  // thread; on an offline share or a spun-down disk the sync stat froze every window.
  "main.cjs": 23,
  "managed-components.cjs": 46, "managed-external-services.cjs": 1, "mcp-connector-setup.cjs": 1, "original-ui.cjs": 1,
  // preload.cjs runs in the window's own process, not on Electron main: its one sendSync is the
  // window-settings copy loaded before the first screen reads localStorage (ui-settings-mirror, 0.8.173).
  "preload.cjs": 1,
  "process-tree.cjs": 3, "profile.cjs": 3, "provider-network.cjs": 3, "proxy-gateway-retire.cjs": 2,
  "proxybridge-nova.cjs": 5, "register-host.cjs": 9,
  // The saved accessibility mode is read once in start()'s first tick, before any window exists:
  // Chromium reads --disable-renderer-accessibility as soon as start() awaits.
  "renderer-accessibility.cjs": 1,
  // Three run once at quit, as the app exits (spawnRelaunchGuard); the rest only in the guard, its own process under Bun.
  "relaunch-guard.cjs": 6,
  "rtk.cjs": 4, "runtime-command.cjs": 6, "runtime-install.cjs": 24,
  // runtime.cjs 39 -> 31 (2026-11-19): setup's checkpoint reads (captureRegularFile) went asynchronous.
  // runtime-supervisor.cjs +1 (2026-11-28): reading the redirect file runs only while one exists, i.e.
  // while Windows refuses the ownership marker, plus once per run to find out it is missing.
  "runtime-supervisor.cjs": 19, "runtime.cjs": 31, "smoke-exit.cjs": 1, "subagents.cjs": 1, "update-worker.cjs": 26,
  // ui-settings-mirror.cjs reads its small settings copy once per window load, synchronously so the
  // window's settings are back before its first screen draws (0.8.173); its saves are asynchronous.
  "ui-settings-mirror.cjs": 1,
  "update.cjs": 20, "upstream-tools.cjs": 3, "window-state.cjs": 1,
};

test("no main-process module gains a synchronous disk or process call", () => {
  const grown = [];
  for (const name of fs.readdirSync(ELECTRON).filter((file) => file.endsWith(".cjs")).sort()) {
    const calls = fs.readFileSync(path.join(ELECTRON, name), "utf8").match(SYNC_CALL) ?? [];
    const allowed = ALLOWED[name] ?? 0;
    if (calls.length > allowed) grown.push(`${name}: ${calls.length} (allowed ${allowed}): ${[...new Set(calls.map((call) => call.replace(/\s*\($/, "")))].join(", ")}`);
  }
  assert.deepEqual(grown, [], "synchronous calls hold every window on Electron main; see the note at the top of this file");
});
