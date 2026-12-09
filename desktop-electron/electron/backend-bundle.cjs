"use strict";

// The swappable backend tier. The GUI shell, Codex bridge, MCP tunnel and CPA proxy are the
// core tier and keep running; the backend (headless service, Agent Orchestrator, Antigravity
// CLI and the app modules) is loaded from a versioned bundle under the user data folder, so a
// new backend can be installed and restarted while the core keeps running.
//
// Bundle layout (<userData>/backend/<id>/):
//   backend-manifest.json          { schemaVersion, id, builtAt, appVersion, files: { rel: sha256 } }
//   electron/*.cjs                 backend JavaScript (only Node built-ins and each other)
//   vendor/tools/*.json            pinned tool manifests the backend reads
//   app-handler/                   in-process app modules
//   coding-tools/                  headless service executable
//   agent-orchestrator/            AO daemon and renderer

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SCHEMA_VERSION = 1;
const MANIFEST_NAME = "backend-manifest.json";
const READY_MARKER = "READY";
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEEP_BUNDLES = 3;

// The backend JavaScript closure. Each file may require only Node built-ins and files here.
const BACKEND_MODULES = Object.freeze([
  "atomic-file.cjs",
  "ipc-schema.cjs",
  "agent-orchestrator-gateway.cjs",
  "agent-orchestrator-accounting.cjs",
  "agent-orchestrator-upstream.cjs",
  "orchestrator-handler.cjs",
  "ao-process-handler.cjs",
  "agent-orchestrator-workflow.cjs",
  // Publication review and subagent guards share its command parser and repository facts.
  "git-remote.cjs",
  "agent-orchestrator-workspace.cjs",
  "chat-goals.cjs",
  "chat-wakeups.cjs",
  "chat-loops.cjs",
  "chat-schedules.cjs",
  "chat-edits.cjs",
  "chat-redaction.cjs",
  "chat-archive.cjs",
  "chat-agent-tools.cjs",
  "chat-developer-tools.cjs",
  "chat-tool-addons.cjs",
  "chat-tool-batches.cjs",
  "chat-verification.cjs",
  "chat-images.cjs",
  "chat-command-watches.cjs",
  // chat-agent-tools.cjs requires it for monitor (Claude Code's Monitor).
  "chat-command-monitors.cjs",
  // chat-agent-tools.cjs requires it for computer_guide.
  "computer-guides.cjs",
  // chat-agent-tools.cjs requires it for the file tools a GPT session gets instead of its own.
  "unified-agent-tools.cjs",
  "app-processes.cjs",
  "chat-agent-shell.cjs",
  "chat-preview.cjs",
  "chat-sandbox.cjs",
  "subagents.cjs",
  "chat-history.cjs",
  "cpa-quota.cjs",
  "cpa-usage.cjs",
  "cpa-model-prices.cjs",
  "antigravity-cli.cjs",
  "antigravity-auth-browser.cjs",
  "ao-session-events.cjs",
  // agent-orchestrator-upstream.cjs requires both; without them a deployed bundle failed to load
  // ("Cannot find module './ao-daemon-log.cjs'").
  "ao-daemon-log.cjs",
  "ao-db-maintenance.cjs",
  "ao-dependency-links.cjs",
  // agent-orchestrator-upstream.cjs ends chat hosts at quit with its process-tree kill.
  "process-tree.cjs",
  // Codex's Auto-review policy, which agent-orchestrator-workflow.cjs reviews requests by.
  "codex-guardian-policy.cjs",
  "chat-autobot-permission.cjs",
  "ao-context-breakdown.cjs",
  "cpa-antigravity-reauth.cjs",
  // Relabels Provider Manager account kinds in CPA's auth-file listing (cpa-oauth-adapter, cpa-usage, the workflow).
  "cpa-account-kinds.cjs",
  "cpa-oauth-adapter.cjs",
  "headless-host.cjs",
  // agent-orchestrator-upstream.cjs warms the AO daemon's program off the main thread (#702).
  "off-thread-run.cjs",
  // agent-orchestrator-workflow.cjs scores Team rounds (#707), saved as flushed state with a copy (#695).
  "model-scores.cjs",
  "durable-state.cjs",
  // agent-orchestrator-workflow.cjs keeps each chat's queued messages and read steers, and resumes
  // chats after a restart (#706).
  "chat-queue.cjs",
  "chat-drafts.cjs",
  "chat-resume.cjs",
  // main.cjs gives chat agents computer control through it: the window picker and the control bar.
  "computer-control.cjs",
  // Runtime > App layout and the app_layout MCP tool for chat agents.
  "app-layout.cjs",
  // The SSH hosts the person approved and their pinned host keys (main.cjs makes the store), and
  // the rules agent-orchestrator-workflow.cjs judges an agent's ssh, scp and sftp commands by.
  "ssh-connections.cjs",
  "ssh-request.cjs",
]);

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function safeRelative(rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) return null;
  const normalized = path.posix.normalize(rel.replaceAll("\\", "/"));
  if (normalized.startsWith("../") || normalized === ".." || path.posix.isAbsolute(normalized)) return null;
  return normalized;
}

function readManifest(root) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_NAME), "utf8"));
  if (manifest?.schemaVersion !== SCHEMA_VERSION) throw new Error("Backend bundle schema is unsupported");
  if (!BUNDLE_ID_PATTERN.test(String(manifest.id || ""))) throw new Error("Backend bundle id is invalid");
  if (!manifest.files || typeof manifest.files !== "object") throw new Error("Backend bundle file list is missing");
  for (const rel of Object.keys(manifest.files)) {
    if (!safeRelative(rel)) throw new Error(`Backend bundle path is unsafe: ${rel}`);
  }
  for (const name of BACKEND_MODULES) {
    if (!Object.hasOwn(manifest.files, `electron/${name}`)) throw new Error(`Backend bundle is missing electron/${name}`);
  }
  if (!Object.hasOwn(manifest.files, "app-handler/host.cjs")) throw new Error("Backend bundle is missing app-handler/host.cjs");
  return manifest;
}

/** Verify every listed file against its recorded hash. */
function verifyBundle(root) {
  const manifest = readManifest(root);
  for (const [rel, expected] of Object.entries(manifest.files)) {
    const filePath = path.join(root, ...safeRelative(rel).split("/"));
    if (!fs.statSync(filePath).isFile()) throw new Error(`Backend bundle entry is not a file: ${rel}`);
    if (sha256File(filePath) !== expected) throw new Error(`Backend bundle file does not match its hash: ${rel}`);
  }
  return manifest;
}

function copyListed(sourceRoot, targetRoot, manifest) {
  for (const rel of [MANIFEST_NAME, ...Object.keys(manifest.files)]) {
    const parts = safeRelative(rel).split("/");
    const target = path.join(targetRoot, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, ...parts), target);
  }
}

function createBackendBundles({
  userDataRoot,
  builtin,
  installId,
  logger = null,
  pollMs = 5_000,
}) {
  if (!userDataRoot || !path.isAbsolute(userDataRoot)) throw new Error("Backend bundle root must be absolute");
  const root = path.join(userDataRoot, "backend");
  const incomingRoot = path.join(root, "incoming");
  const pointerPath = path.join(root, "active.json");
  const installPath = path.join(root, "installed.json");
  fs.mkdirSync(incomingRoot, { recursive: true });
  let incomingTimer = null;
  let applying = false;

  const readJson = (filePath) => {
    try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return null; }
  };
  const writeJson = (filePath, value) => {
    const temporary = `${filePath}.tmp-${process.pid}`;
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(temporary, filePath);
  };

  // A fresh install ships its own backend, which is newer than any bundle deployed before it.
  if (installId && readJson(installPath)?.installId !== installId) {
    try { fs.rmSync(pointerPath, { force: true }); } catch {}
    // With the pointer gone the built-in backend runs either way; failing to record the install
    // (a full disk, the file held) stopped the first start after every update.
    try {
      writeJson(installPath, { installId, at: new Date().toISOString() });
    } catch (error) {
      logger?.warn?.("backend.install_record_failed", { message: error instanceof Error ? error.message : String(error) });
    }
    logger?.info?.("backend.install_detected", { installId });
  }

  function bundleInfo(id) {
    const bundleRoot = path.join(root, id);
    return {
      source: "bundle",
      id,
      codeRoot: bundleRoot,
      appHandlerRoot: path.join(bundleRoot, "app-handler"),
      resourcesRoot: bundleRoot,
    };
  }

  /** The backend to load: the active bundle when it is intact, otherwise the one the installer shipped. */
  function current() {
    const id = readJson(pointerPath)?.id;
    if (typeof id === "string" && BUNDLE_ID_PATTERN.test(id)) {
      try {
        readManifest(path.join(root, id));
        return bundleInfo(id);
      } catch (error) {
        logger?.warn?.("backend.bundle_unusable", { id, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { source: "builtin", id: "builtin", ...builtin };
  }

  function requireModule(info, name) {
    if (!BACKEND_MODULES.includes(name)) throw new Error(`Not a backend module: ${name}`);
    return require(path.join(info.codeRoot, "electron", name));
  }

  /** Verify a bundle directory, copy it into place, and make it the active backend. */
  function install(sourceRoot) {
    const manifest = verifyBundle(sourceRoot);
    const target = path.join(root, manifest.id);
    if (!fs.existsSync(target)) {
      const staging = path.join(root, `.staging-${manifest.id}-${process.pid}`);
      fs.rmSync(staging, { recursive: true, force: true });
      copyListed(sourceRoot, staging, manifest);
      verifyBundle(staging);
      fs.renameSync(staging, target);
    } else {
      verifyBundle(target);
    }
    writeJson(pointerPath, { id: manifest.id, activatedAt: new Date().toISOString() });
    prune(manifest.id);
    logger?.info?.("backend.bundle_activated", { id: manifest.id, builtAt: manifest.builtAt });
    return manifest;
  }

  /** Go back to the backend the installer shipped. */
  function useBuiltin() {
    fs.rmSync(pointerPath, { force: true });
  }

  function prune(activeId) {
    let bundles;
    try {
      bundles = fs.readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && BUNDLE_ID_PATTERN.test(entry.name) && entry.name !== "incoming")
        .map((entry) => ({ id: entry.name, at: fs.statSync(path.join(root, entry.name)).mtimeMs }))
        .sort((a, b) => b.at - a.at);
    } catch {
      return;
    }
    for (const bundle of bundles.slice(KEEP_BUNDLES)) {
      if (bundle.id === activeId) continue;
      try { fs.rmSync(path.join(root, bundle.id), { recursive: true, force: true }); } catch {}
    }
  }

  /**
   * Watch <userData>/backend/incoming/<id>/ for a deployed bundle. A deployment writes the
   * READY marker last; the bundle is then installed and onInstalled restarts the backend.
   */
  function watchIncoming(onInstalled) {
    if (incomingTimer) return;
    const timer = incomingTimer = setInterval(async () => {
      if (incomingTimer !== timer || applying) return;
      // Listed asynchronously: this runs every few seconds while the app is open, and a synchronous
      // listing held the main process (every window) for as long as the app's disk took to answer,
      // up to seconds on a busy hard disk. `applying` also keeps a slow listing from overlapping
      // the next tick's.
      applying = true;
      let ready;
      try {
        const folders = (await fs.promises.readdir(incomingRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory());
        if (incomingTimer !== timer) { applying = false; return; }
        const marked = await Promise.all(folders.map((entry) =>
          fs.promises.access(path.join(incomingRoot, entry.name, READY_MARKER)).then(() => true, () => false)));
        ready = folders.filter((_, index) => marked[index]);
      } catch {
        ready = [];
      }
      // Stop/restart invalidates pending discovery; an accepted install below still finishes.
      if (incomingTimer !== timer || !ready.length) { applying = false; return; }
      const source = path.join(incomingRoot, ready[0].name);
      try {
        const manifest = install(source);
        await onInstalled(manifest);
      } catch (error) {
        logger?.warn?.("backend.incoming_failed", { name: ready[0].name, message: error instanceof Error ? error.message : String(error) });
      } finally {
        try { fs.rmSync(source, { recursive: true, force: true }); } catch {}
        applying = false;
      }
    }, pollMs);
    incomingTimer.unref?.();
  }

  function stopWatching() {
    if (incomingTimer) clearInterval(incomingTimer);
    incomingTimer = null;
  }

  return Object.freeze({ root, incomingRoot, current, requireModule, install, useBuiltin, watchIncoming, stopWatching });
}

module.exports = {
  BACKEND_MODULES,
  MANIFEST_NAME,
  READY_MARKER,
  SCHEMA_VERSION,
  createBackendBundles,
  readManifest,
  sha256File,
  verifyBundle,
};
