// First, before any other module: every slow synchronous call on the main thread is named from here on.
const blockingCalls = require("./main-blocking-calls.cjs").installBlockingCallWatch();
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
// Everything this file used from Electron comes through the host interface
// (docs/specs/electron-host-seam, -windows, -panes, -lifecycle): Electron's today, a WebView2 host's
// later. Only what the backend calls is there; the window and view classes are Electron's own until
// then. The entry (main-with-provider.cjs) registers the host before this file loads; loaded alone,
// this builds one. Registering it keeps browser-host.cjs, which asks for the current host, on it.
const { currentHost, setCurrentHost } = require("./host/current.cjs");
const runningHost = currentHost();
setCurrentHost(runningHost);
const {
  app, ipcMain, net: electronNet, webFrameMain, webContents: electronWebContents,
  clipboard, nativeTheme, Notification, safeStorage, shell, powerMonitor, powerSaveBlocker,
  BrowserWindow, BaseWindow, Tray, screen, dialog, Menu, nativeImage,
  WebContentsView, session,
} = runningHost;
const { BrowserHost, navigationErrorForLog, waitForManualOperation, writeRestartMarker } = require("./browser-host.cjs");
const { createSignInRetryWait } = require("./sign-in-retry-wait.cjs");
const { prepareBrowserDebugging } = require("./browser-debugging.cjs");
const { CodexChatLifecycleSync, createLifecycleScan } = require("./codex-chat-lifecycle-sync.cjs");
const { codexThreadStats } = require("./codex-thread-stats.cjs");
const { watchCodexModelCache } = require("./codex-model-cache.cjs");
const { createThreadAccounts, isThreadId } = require("./codex-thread-accounts.cjs");
const { createConversationActions } = require("./chatgpt-conversation-actions.cjs");
const { cpaAccountOf, createChatGptDesktopHost, proxyRouteFromEnvironment } = require("./chatgpt-desktop.cjs");
const { cleanUserAgent } = require("./browser-url.cjs");
const { mergeGptBrowserAccounts } = require("./gpt-browser-merge.cjs");
const { createBrowserAccounts, signedInFromCookies, takesNewSessions, FIRST_ACCOUNT_ID: FIRST_BROWSER_ACCOUNT_ID } = require("./browser-accounts.cjs");
const { createBrowserAccountService } = require("./browser-account-service.cjs");
const { automaticSetupGaveWay, createBrowserAccountMcpSync } = require("./browser-account-mcp.cjs");
const { readChatGptAuthSession } = require("./chatgpt-auth-session.cjs");
const { isDecodoProfile } = require("./decodo-proxies.cjs");
const { createEmailHost } = require("./email-host.cjs");
const { createActionTimes, timeIpcHandler, watchPageTimes, partitionGroup, partitionOf } = require("./action-times.cjs");
const { createRegisterHost, createRegisterCpaSync } = require("./register-host.cjs");
const { createChatWindows } = require("./chat-windows.cjs");
const { readBranch, readGitInfo, readRemote } = require("./git-remote.cjs");
const { boundedQuitStep } = require("./quit-steps.cjs");
const { installKeysmithIpc } = require("./keysmith-ipc.cjs");
const { parseMessage, sanitizeHtml } = require("./email-mime.cjs");
const { createConfiguredConnector, currentConnectorSettings, connectorCredentials, openConfiguredTunnelSettings } = require("./mcp-connector-setup.cjs");
const { inspectChatGptAccount, createWorkspaceConnector } = require("./chatgpt-workspace.cjs");
const { isMcpConnectorCommand, mcpConnectorCommandAction, createMcpConnectorCommand, mcpConnectorCommandFailure, mcpConnectorFailureCause } = require("./mcp-connector-command.cjs");
const { BrowserControlServer, fetchNativeWithProxyAuth } = require("./control-server.cjs");
const { createMcpEventMonitor } = require("./mcp-events-monitor.cjs");
const { probeTcpOffThread } = require("./off-thread-run.cjs");
const { getAutostart, setAutostart } = require("./autostart.cjs");
const {
  createLogger,
  exportSanitizedLogs,
  installProcessDiagnosticGuards,
  registerLoggedIpc,
} = require("./logging.cjs");
const { RuntimeHost } = require("./runtime.cjs");
const { createCodingToolsShellBridge } = require("./coding-tools-shell-bridge.cjs");
const {
  ensurePackagedRuntime,
  preparePackagedRuntime,
  pruneOldRuntimes,
} = require("./runtime-install.cjs");
const { RuntimeSupervisor, watchdogExternalBackoff } = require("./runtime-supervisor.cjs");
const { assertLauncherRuntimeVersion, terminateLauncherSmoke } = require("./smoke-exit.cjs");
const { DEVELOPMENT_PROFILE, resolveLauncherProfile } = require("./profile.cjs");
const { droppedAgentSessionEnvironment } = require("./agent-session-env.cjs");
const { markRuntimeRootChecked, runtimeBundlePaths } = require("./runtime-command.cjs");
const { preloadLoopbackMesh } = require("./loopback-mesh.cjs");
const { createGuiUpdateController, guiShellHash } = require("./gui-update.cjs");
const {
  combineUpdateControllers, commitAppliedUpdate, createAppUpdateController, createAutoInstaller, handOffUpdateRecovery,
  pendingAppliedUpdate, recentUpdateFailure, sweepUpdateLeftovers, waitForUpdateApply,
} = require("./app-update.cjs");
const { consumeRelaunchNote, spawnRelaunchGuard } = require("./relaunch-guard.cjs");
const { createUpdateHealthGate, waitForIdleChats } = require("./update-health-gate.cjs");
const { createComponentUpdater } = require("./component-updates.cjs");
const { createAppPlugins } = require("./app-plugins.cjs");
const { createCodexCli } = require("./codex-cli.cjs");
const { createGuardianReview } = require("./guardian-review.cjs");
const { readImagePreview, saveChatAttachment } = require("./chat-attachments.cjs");
const { useNativeUpdateTransport } = require("./update.cjs");
const {
  providerNetworkReady,
  setProviderBrowserHost,
  setProviderBrowserProxyBinding,
  setProviderCpaConnection,
  setProviderAuthBrowser,
  setProviderLogger,
  stopProxyBridgeNova,
} = require("./provider-bootstrap.cjs");

const { createManagedExternalServicesController, resolveManagedProxyEnvironmentAsync } = require("./managed-external-services.cjs");
const { fetchFollowingRedirects } = require("./managed-components.cjs");
const { createLinkPreviewService } = require("./link-preview.cjs");
const { createManagedBootstrap } = require("./managed-bootstrap.cjs");
const { createUpstreamToolController } = require("./upstream-tools.cjs");
const { createOriginalUiController } = require("./original-ui.cjs");
const { installCpaPanelSession } = require("./cpa-panel-session.cjs");
const { resolveAppHandlerRoot } = require("./app-handler-paths.cjs");
const { createBackendBundles } = require("./backend-bundle.cjs");
function loadCreateCodingToolsAppsHost(appHandlerRoot) {
  try {
    return require(path.join(appHandlerRoot || resolveAppHandlerRoot(), "host.cjs")).createCodingToolsAppsHost;
  } catch (error) {
    const failed = error;
    return function createCodingToolsAppsHostUnavailable() {
      throw failed;
    };
  }
}
const { createAppsProviderServices } = require("./apps-provider-services.cjs");
const { listCpaAuthAccounts } = require("./cpa-auth-inventory.cjs");
const { createCodingToolsAppsMcp, mergeAppsCatalog } = require("./coding-tools-apps-mcp.cjs");
const {
  KEEP_UI_RESPONSIVE_SKIP_REASON,
  createIpcRegistrar,
  createRendererLoader,
  deferUiWork,
  safeRead,
  scheduleFullIpcAfterPaint,
} = require("./launcher-ready-path.cjs");
const { createRendererWatchdog } = require("./renderer-watchdog.cjs");
const { createMainStallMonitor, createMainStallProbe } = require("./main-stall-monitor.cjs");
const { createDiskHealthMonitor } = require("./disk-health.cjs");
const {
  MODES: RENDERER_ACCESSIBILITY_MODES,
  applyLaunchSwitch: applyRendererAccessibilitySwitch,
  createRendererAccessibility,
} = require("./renderer-accessibility.cjs");
const { createMemoryWatch, describeRenderer } = require("./memory-watch.cjs");
const { createRuntimeStartupRetry } = require("./runtime-startup-retry.cjs");
const { actUpstream } = require("./upstream-actions.cjs");
const {
  UPDATE_SETTINGS,
  createStateStore,
  nextSessionRefreshReminderAt,
  resolveUpdateSettings,
  validateSidebarState,
  validateUpdateSettingsPatch,
} = require("./state.cjs");
const { rememberListener, restoreWorkspaceListeners } = require("./workspace-listeners.cjs");
const {
  MIN_WINDOW_BOUNDS,
  readWindowState,
  trackWindowState,
} = require("./window-state.cjs");
const { waitForFocus } = require("./focus-settle.cjs");

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const LAUNCHER_SMOKE_TEST = process.argv.includes("--launcher-smoke-test");
const SOURCE_ROOT = path.resolve(__dirname, "../..");
// The bridge runtime (codex-chatgpt-web, src/cli.ts) lives in runtime-web, not at the repo root.
const RUNTIME_SOURCE_ROOT = path.join(SOURCE_ROOT, "runtime-web");
const LAUNCHER_PROFILE = resolveLauncherProfile({ appData: app.getPath("appData") });
const IS_DEV_PROFILE = LAUNCHER_PROFILE.kind === DEVELOPMENT_PROFILE;
const CORE_HOME = LAUNCHER_PROFILE.coreHome;
const BROWSER_DESCRIPTOR_PATH = path.join(CORE_HOME, "runtime", "launcher-browser.json");
const BROWSER_HELPER_PATH = app.isPackaged
  ? path.join(process.resourcesPath, "runtime", "app", "browser-helper.cjs")
  : path.join(SOURCE_ROOT, ".launcher-runtime", "browser-helper.cjs");
const GITHUB_URL = "https://github.com/p90-lover/coding-tools-mcp";
const X_URL = "https://x.com/GIBUSHAT";
const CONNECTORS_URL = "https://chatgpt.com/#settings/Plugins";
const TUNNELS_URL = "https://platform.openai.com/settings/organization/tunnels";
const KEYS_URL = "https://platform.openai.com/settings/organization/api-keys";
// Plugins > MCPs' ready-to-add servers (src/features/mcp-catalog.ts): their pages and where to make their tokens.
const MCP_CATALOG_URLS = [
  "https://github.com/github/github-mcp-server", "https://github.com/settings/personal-access-tokens/new",
  "https://github.com/microsoft/playwright-mcp", "https://github.com/ChromeDevTools/chrome-devtools-mcp",
  "https://github.com/upstash/context7", "https://context7.com/dashboard",
  "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
];
const ALLOWED_EXTERNAL_URLS = new Set([GITHUB_URL, X_URL, CONNECTORS_URL, TUNNELS_URL, KEYS_URL, ...MCP_CATALOG_URLS]);
const PACKAGED_RENDERER_PATH = path.join(__dirname, "..", "dist", "index.html");
const PACKAGED_RENDERER_URL = pathToFileURL(PACKAGED_RENDERER_PATH).href;
const APP_ICON_PATH = path.join(__dirname, "..", "assets", "icon.png");

process.env.CODEX_CHATGPT_WEB_HOME = CORE_HOME;
process.env.CODEX_HOME = LAUNCHER_PROFILE.codexHome;
app.setName(LAUNCHER_PROFILE.displayName);
if (process.platform === "win32") {
  // Match the packaged appId so Windows associates taskbar entries with Coding Tools.
  app.setAppUserModelId(IS_DEV_PROFILE ? "dev.codingtools.fullharness.dev" : "dev.codingtools.fullharness");
}
fs.mkdirSync(LAUNCHER_PROFILE.userData, { recursive: true, mode: 0o700 });
// Native child processes must use the physical profile path across Windows junctions.
const launcherUserData = fs.realpathSync.native(LAUNCHER_PROFILE.userData);
if (process.platform !== "win32") fs.chmodSync(launcherUserData, 0o700);
app.setPath("userData", launcherUserData);
app.setAppLogsPath(path.join(launcherUserData, "logs"));
installProcessDiagnosticGuards({
  filePath: path.join(launcherUserData, "logs", "process-stream-errors.log"),
  persist: process.env.CODING_TOOLS_PERSIST_LOGS === "1",
});
// Temporary files and rtk's history stay off the system drive (system-drive.cjs). Set before anything
// starts, so the update worker and installer, AO and its agents, CPA and the bridge all inherit them.
// The folder must exist first: Chromium's helper processes read TEMP as they start (a startup-only
// sync call). If it can't be made, the inherited temporary folder stays.
const systemDrive = require("./system-drive.cjs");
const systemDriveRedirect = systemDrive.systemDriveRedirects({ env: process.env, dataRoot: launcherUserData });
try {
  if (systemDriveRedirect.tempDir) fs.mkdirSync(systemDriveRedirect.tempDir, { recursive: true });
  Object.assign(process.env, systemDriveRedirect.env);
} catch {
  const { TEMP, TMP, TMPDIR, ...others } = systemDriveRedirect.env;
  Object.assign(process.env, others);
}

let mainWindow = null;
// Certificate authorities the app no longer trusts (ca-distrust.cjs: the leaked eMudhra/emSign CA
// keys). Requiring it takes them out of this process's CA list; the Node runtimes it starts (AO's
// agents) preload it; every Chromium session refuses a chain through them. Still at startup, before
// any window, session or connection exists.
const caDistrust = require("./ca-distrust.cjs");
process.env.NODE_OPTIONS = caDistrust.childNodeOptions(path.join(launcherUserData, "runtime-preload"), process.env.NODE_OPTIONS);
app.on("session-created", (created) => created.setCertificateVerifyProc(caDistrust.verifyCertificate));
// Activity > Action time (action-times.cjs): tab and page timings, in memory only. Every page the
// app opens is timed from here, so new views need no wiring of their own.
const actionTimes = createActionTimes();
app.on("web-contents-created", (_event, contents) => {
  watchPageTimes(contents, { times: actionTimes, describe: describeTimedPartition });
});
let mainWindowReadyToShow = false;
let mainWindowShowRequested = false;
let browserHost = null;
// Browser-tab accounts: the store and the BrowserHost factory startup installs. The account flows
// (add, switch, remove, sign-ins) are browser-account-service.cjs, created below once everything it
// reads is declared; a switch shows the other account in the one host (BrowserHost.switchAccount).
const browserAccounts = createBrowserAccounts({ dataRoot: path.join(CORE_HOME, "browser-accounts"), profile: LAUNCHER_PROFILE.kind });
let createBrowserHostForAccount = null;
// Codex threads bound to ChatGPT accounts (codex-thread-accounts.cjs), each account's saved-chat
// registry (shared by every BrowserHost: a thread's tab may run on an account the Browser tab does
// not show), the hidden pages that archive or delete chats, and the one scan that follows Codex.
let threadAccounts = null;
const threadBindingEpochs = new Map();
let threadBindingSequence = 0;
const accountLifecycleSyncs = new Map();
let conversationActions = null;
let lifecycleScan = null;
let savedChatsInUse = () => true;
let chatgptDesktop = null;
let emailHost = null;
let registerHost = null;
const chatgptDesktopOwners = new WeakSet();
let runtimeHost = null;
let headlessHost = null;
let browserControl = null;
let runtimeSupervisor = null;
const browserAccountService = createBrowserAccountService({
  registry: browserAccounts,
  publish: (status) => send("launcher:browser-accounts-changed", status),
  host: () => browserHost,
  setHost: (host) => { browserHost = host; },
  hostFactory: () => createBrowserHostForAccount,
  // A loaded account is already routed; routing it again would drop its open connections.
  routePartition: (partition, logger) => routeIdleAccountPartition(partition, logger),
  readSignIn: async (partition) => signedInFromCookies(await session.fromPartition(partition).cookies.get({ url: "https://chatgpt.com/" })),
  erasePartition: async (partition) => {
    const removed = session.fromPartition(partition);
    const results = await Promise.allSettled([removed.clearStorageData(), removed.clearCache()]);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  },
  forgetAccountData: (accountId) => {
    accountLifecycleSyncs.delete(accountId);
    fs.rmSync(browserAccountConversationFile(accountId), { force: true });
    runtimeSupervisor?.extraTunnels?.forgetAccount?.(accountId);
  },
  threads: () => threadAccounts,
  lifecycleSyncFor: (accountId, logger) => lifecycleSyncFor(accountId, logger),
  afterSwitch: async (next, { wasVisible, stateStore }) => {
    const automatic = stateStore.read().browserInteractionMode === "automatic";
    // The account switched to opens ChatGPT whether or not the Browser tab is showing. The switch
    // settles once its page is on screen; ChatGPT loads and checks its sign-in after (presentHome).
    if (next.presentHome) void next.presentHome({ show: wasVisible, inspectSession: automatic });
    else if (wasVisible) await next.reveal(automatic);
    else await next.openHomePage?.(automatic);
    send("launcher:browser-state", next.snapshot());
  },
});
let tray = null;
let quitting = false;
let shutdownInProgress = false;
let exitCommitted = false;
/** The launcher's logger, for the quit path (which runs outside start's scope). */
let quitLogger = null;
/** The bridge runtime this launch prepared (outside the install folder): the relaunch guard runs on its Bun. */
let launcherRuntimeRoot = null;
// Runtime > RTK (rtk.cjs), made once the logger exists; IPC reads it from here.
let rtkService = null;
// The chat's link hover cards (link-preview.cjs), made on the first hover.
let linkPreviewService = null;
/** How long Electron may linger after app.quit() once every stop has run (app.relaunch still applies). */
const QUIT_EXIT_GRACE_MS = 10_000;
let codexBridgeConnectInFlight = null;
// The runtime startup now running (launch's, its one retry, or a tunnel reconnect's); null once it
// settles. Only trackRuntimeStartup sets it: a settled promise left here kept the app "busy" for good.
let runtimeStartupInFlight = null;
// How many runtime startups have begun. A caller that awaited one compares it to tell whether
// another began meanwhile (runtimeStartupInFlight is null again by then, whichever ran).
let runtimeStartups = 0;
// Launch's runtime start, run once more when its upgrade failed and ChatGPT is signed in (production only).
let runtimeStartupRetry = null;
let smokePassedThisSession = false;
let cdpPort = 0;
let lastOperation = null;
let catalogVerificationTimer = null;
let catalogVerificationInFlight = false;
let codexModelCacheWatch = null;
// The automatic MCP check for the running bridge: { pid, failures, retryAt }, retryAt null once it
// passed or ran out of retries. A failed check retries after each delay below, then waits for a new
// round (a tunnel restart, a sign-in, an account switch, the setting); one try per bridge left MCP
// unconnected for the whole session after one slow ChatGPT page.
let automaticMcpAttempt = null;
let automaticAccountMcp = null;
// How long an account's Connect waits for the browser's current operation (the background setup
// giving way, a page's account check) before it is refused as busy.
const MANUAL_MCP_CONNECT_WAIT_MS = 60_000;
const AUTOMATIC_MCP_RETRY_DELAYS_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];
let mcpVerificationInFlight = null;
let verifyMcpConnection = null;
let mcpConnectorCommand = null;
let pendingMcpConnectorCommand = mcpConnectorCommandAction(process.argv);
let launcherReadyForMcpCommand = false;

function dispatchMcpConnectorCommand() {
  if (!pendingMcpConnectorCommand || !launcherReadyForMcpCommand || !mcpConnectorCommand) return;
  const action = pendingMcpConnectorCommand;
  pendingMcpConnectorCommand = null;
  // The private command receipt and existing operation status carry failure details.
  void mcpConnectorCommand.request(action, "command").catch(() => undefined);
}
let updateController = null;
// Renderer accessibility (renderer-accessibility.cjs): how this run started, and what turns it on
// for a screen reader and follows Settings.
let rendererAccessibilityLaunch = { mode: "auto", blocked: false };
let rendererAccessibility = null;
// The Update click being prepared; clicks meanwhile join it (launcher:update-install).
let updateInstallInFlight = null;
// True from that click until its install has ended or reports its own progress (shownUpdateState).
let updatePreparing = false;
let autoInstaller = null;
// Set once the main window's renderer has loaded (the update health gate's window check).
let rendererLoaded = false;
let cpaUpdater = null;
// Connections > App plugins (app-plugins.cjs): CPA and its plugins, their versions and updates.
let appPluginsService = null;
// The Antigravity CLI service, made with the backend (startBackendFrom); App plugins updates it.
let antigravityCliService = null;
// The SSH hosts the person approved and their pinned host keys (ssh-connections.cjs), made with the
// backend. One store at a time: a backend restart stops the old one before the new one reads the file.
let sshConnectionsService = null;
let externalServicesController = null;
let managedBootstrapController = null;
let upstreamToolController = null;
let originalUiController = null;
let appsHost = null;
let agentOrchestratorUpstream = null;
// AO's daemon folder (its build manifest.json names the commit), set when the backend starts.
let agentOrchestratorResourceRoot = null;
/** Stops the AO change push wired up with the current upstream module. */
let aoChangeWatch = null;
let missionWorkflowRuntime = null;
/** The saved settings (launcher-state.json), made at startup; a quit waits for its last save. */
let launcherStateStore = null;
/** The app's tool server for AO chat agents; one per app run, kept across backend restarts. */
let chatAgentTools = null;
// A chat's computer control (computer-control.cjs), made with the tool server: its request cards.
let computerControlService = null;
// Plugins > MCPs: the person's own MCP servers, handed to every chat session next to the app's tools.
let chatMcpServers = null;
function userMcpServers(logger = null) {
  chatMcpServers ??= require("./chat-mcp-servers.cjs").createChatMcpServers({
    filePath: path.join(app.getPath("userData"), "chat-mcp-servers.json"), logger,
    nodeExecutable: app.isPackaged ? path.join(process.resourcesPath, "acp-runtime", "node", process.platform === "win32" ? "node.exe" : "bin/node") : "node" });
  return chatMcpServers;
}
// The page hears "saved" only once the file is on disk; the write itself runs off the main thread.
async function savedMcpServers(list) {
  await userMcpServers().saved();
  return list;
}
// Runtime > App layout (app-layout.cjs): the architecture map and layer editor shared by the tab and chat agents.
let appLayoutService = null;
function appLayoutStore(logger = null) {
  appLayoutService ??= require("./app-layout.cjs").createAppLayoutStore({
    filePath: path.join(app.getPath("userData"), "app-layout.json"),
    logger,
    onChange: (next) => send("launcher:app-layout-changed", next),
  });
  return appLayoutService;
}
// The window's own localStorage settings, copied to userData (ui-settings-mirror.cjs) so a reset
// store gets them back (Bitdefender quarantined Local Storage\leveldb on 2026-11-27).
let uiSettingsMirrorStore = null;
function uiSettingsMirror(logger = null) {
  const { MIRROR_FILE, createUiSettingsMirror } = require("./ui-settings-mirror.cjs");
  uiSettingsMirrorStore ??= createUiSettingsMirror({ filePath: path.join(app.getPath("userData"), MIRROR_FILE), logger });
  return uiSettingsMirrorStore;
}
// The person's unified-agent-tools (vendor/unified-agent-tools), for every chat that runs a GPT model.
let gptFileTools = null;
function unifiedAgentTools(logger = null) {
  if (!gptFileTools) {
    const { createUnifiedAgentTools, defaultServerPath } = require("./unified-agent-tools.cjs");
    // Not from __dirname of a backend bundle: the server ships with the app's resources.
    gptFileTools = createUnifiedAgentTools({ serverPath: app.isPackaged ? defaultServerPath({ packaged: true })
      : path.join(__dirname, "..", "vendor", "unified-agent-tools", "mcp", "server.mjs"), logger });
  }
  return gptFileTools;
}
// Runtime > Subagents (subagents.cjs): created once, like the chat agents' tools it serves.
let subagentsService = null;
let antigravityReauth = null;
let antigravityAuthBrowser = null;
// The swappable backend tier (see backend-bundle.cjs): restarted in place, never with the core.
let backendBundles = null;
let backendControl = null;
let activeBackend = null;
let activeAoWorkflow = null;
let getFiveStack = () => ({ ok: false });
const appsMcp = createCodingToolsAppsMcp({
  getHost: () => appsHost,
});
const ipcRegistrar = createIpcRegistrar();
const registeredIpcChannels = new Set();

function send(channel, value) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, value);
  }
}

function publishOperation(operation) {
  lastOperation = operation;
  send("launcher:operation", operation);
}

// CPA's auth folder, from the auth-dir line of its config.yaml. Read off the main thread: the
// account sync's timer read it synchronously and held every window 15.7 s on the busy hard disk
// (2026-10-31 13:47).
const CPA_AUTH_DIR_RECHECK_MS = 15_000;
const cpaAuthDir = { known: null, at: 0, reading: null };
function cpaAuthDirectoryFrom(text) {
  const stateDirectory = path.join(app.getPath("userData"), "integrations", "state", "cpa");
  try {
    const line = text?.match(/^auth-dir:\s*(.+)$/m);
    if (line) return path.resolve(JSON.parse(line[1]));
  } catch {}
  return path.join(stateDirectory, "auth");
}
const cpaConfigPath = () => path.join(app.getPath("userData"), "integrations", "state", "cpa", "config.yaml");
async function readCpaAuthDirectory() {
  const text = await fs.promises.readFile(cpaConfigPath(), "utf8").catch(() => null);
  cpaAuthDir.known = cpaAuthDirectoryFrom(text);
  cpaAuthDir.at = Date.now();
  return cpaAuthDir.known;
}
/**
 * The same folder for a caller that must answer at once (the ChatGPT desktop's account watch, every
 * 15 s): the last one read, refreshed in the background. Only a first use before any read is read
 * synchronously; the account sync at startup usually reads it first.
 */
function cpaAuthDirectory() {
  if (cpaAuthDir.known === null) {
    let text = null;
    try { text = fs.readFileSync(cpaConfigPath(), "utf8"); } catch {}
    cpaAuthDir.known = cpaAuthDirectoryFrom(text);
    cpaAuthDir.at = Date.now();
  } else if (!cpaAuthDir.reading && Date.now() - cpaAuthDir.at >= CPA_AUTH_DIR_RECHECK_MS) {
    cpaAuthDir.reading = readCpaAuthDirectory().finally(() => { cpaAuthDir.reading = null; });
  }
  return cpaAuthDir.known;
}

// The docked ChatGPT desktop window follows the main window; it must hide whenever the main
// window is minimized or hidden, and re-pin after every move or resize.
function watchChatGptDesktopOwner(window) {
  if (!chatgptDesktop || !window || window.isDestroyed() || chatgptDesktopOwners.has(window)) return;
  chatgptDesktopOwners.add(window);
  const handle = window.getNativeWindowHandle();
  chatgptDesktop.setOwner(Number(handle.length >= 8 ? handle.readBigUInt64LE(0) : handle.readUInt32LE(0)));
  const visibility = () => {
    if (!window.isDestroyed()) chatgptDesktop?.setOwnerVisible(window.isVisible() && !window.isMinimized());
  };
  for (const name of ["minimize", "restore", "hide", "show"]) window.on(name, visibility);
  for (const name of ["move", "resize", "maximize", "unmaximize"]) {
    window.on(name, () => mainWindow?.webContents.send("launcher:chatgpt-desktop-remeasure"));
  }
  visibility();
}

function getChatGptDesktop(logger) {
  if (!chatgptDesktop) {
    chatgptDesktop = createChatGptDesktopHost({
      logger,
      dataRoot: path.join(CORE_HOME, "chatgpt-desktop"),
      resolveCpaAuthDir: cpaAuthDirectory,
      // Its own loopback port on the app's egress router, on the App route: a separate Chromium whose
      // --proxy-server can't carry a sign-in. The environment's route (the router itself) only when
      // that port can't be opened, which fails closed rather than going direct.
      getProxyRoute: async () => {
        const network = await providerNetworkReady().catch(() => null);
        const port = network ? await network.openRouterPort("app") : null;
        return port ? { url: `http://127.0.0.1:${port}`, bypass: ["localhost", "127.0.0.1", "::1"] } : proxyRouteFromEnvironment();
      },
      onChange: (status) => send("launcher:chatgpt-desktop-changed", status),
    });
    chatgptDesktop.ready = chatgptDesktop.initialize().catch((error) => {
      logger.warn("chatgpt_desktop.initialize_failed", { message: error instanceof Error ? error.message : String(error) });
    });
  }
  watchChatGptDesktopOwner(mainWindow);
  return chatgptDesktop;
}

// Names a timed page's part of the app and its account (Activity > Action time), from the
// partition its session lives in.
function describeTimedPartition(partition) {
  if (!partition) return {};
  const accountId = browserAccounts.accountIdOfPartition(partition);
  if (accountId) {
    const entry = browserAccounts.status().accounts.find((item) => item.id === accountId);
    return { group: "Browser", account: entry?.email || entry?.label || accountId };
  }
  return {};
}

// Pages whose session cannot say which part of the app they are (in-memory partitions: chat
// previews, the Agent Orchestrator view), named where they are made, for memory warnings.
const rendererRoles = new WeakMap();
function taggedWebContentsView(role) {
  // The module it is handed to calls it with `new`; the view returned is the one it gets.
  return function TaggedWebContentsView(options) {
    const view = new WebContentsView(options);
    rendererRoles.set(view.webContents, role);
    return view;
  };
}

const CHATGPT_HOST = /(^|\.)(chatgpt\.com|openai\.com)$/i;

// Which part of the app a page is, for a memory warning about its renderer process (memory-watch
// describeRenderer adds its origin at most): never its path, title or account.
function rendererRole(contents) {
  const main = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (main && contents === main.webContents) return "main window";
  const tagged = rendererRoles.get(contents);
  if (tagged) return tagged;
  // A window's own page (a view's owner, if any, is the window it sits in, with another page).
  const owner = BrowserWindow.fromWebContents(contents);
  if (owner && !owner.isDestroyed() && owner.webContents === contents) {
    if (owner.isVisible()) return "window";
    let host = "";
    try { host = new URL(contents.getURL()).hostname; } catch {}
    return CHATGPT_HOST.test(host) ? "hidden ChatGPT window" : "hidden window";
  }
  // A view: its part of the app by its session's partition, and whether the main window shows it.
  const group = partitionGroup(partitionOf(contents));
  const name = group === "Browser" ? "browser-host view" : group === "App" ? "view" : `${group} view`;
  const shown = Boolean(main?.contentView?.children?.some((view) => view.webContents === contents && view.getVisible?.() !== false));
  return shown ? name : `hidden ${name}`;
}

// Remote fetches for Node-side services (CPA's release checks and downloads, app plugin and
// Antigravity CLI updates) go through the launcher's network, so their sockets live in Chromium's
// network service, never on main. On 2026-11-11 (0.8.108) a plugin update check's connect to
// api.github.com, made from main by Node's own fetch, was held 88 s in the kernel and froze every
// window. Node's fetch follows redirects unless asked for "manual"; this keeps that contract.
function fetchRemoteOffMain(url, options = {}) {
  return options.redirect === "manual"
    ? fetchThroughLauncherNetwork(url, options)
    : fetchFollowingRedirects(fetchThroughLauncherNetwork, url, options);
}

// Native fetches omit cookies by default. Explicit session reads use their registered account's
// own cookie jar and bound proxy, answering proxy authentication without rerouting a live page.
async function fetchThroughLauncherNetwork(url, options, { partition, useSessionCookies = false } = {}) {
  const sessionRead = useSessionCookies === true;
  if (sessionRead && !browserAccounts.accountIdOfPartition(partition)) {
    throw new Error("Session checks require a registered account partition");
  }
  const network = await providerNetworkReady();
  // Everything the app fetches for itself takes the App route (Global Routing), not the route of
  // whichever Browser-tab account is on screen; a session read takes its own account's route.
  const target = sessionRead ? `browser:${partition}` : "app";
  return fetchNativeWithProxyAuth({
    electronNet, browserSession: sessionRead ? session.fromPartition(partition) : session.defaultSession, url, options,
    useSessionCookies: sessionRead,
    // The egress router asks every session to sign in once; only it is answered (routerSignIn).
    getProxyCredentials: (authInfo) => network.routerSignIn(authInfo, target),
  });
}

function getRegisterHost(logger) {
  if (registerHost) return registerHost;
  let accountSync = null;
  registerHost = createRegisterHost({
    projectRoot: path.join(app.getPath("documents"), "ChatGPT", "reg-machine"),
    configPath: path.join(app.getPath("userData"), "runtime-register.json"),
    isQuitting: () => quitting,
    createView: (partition) => new WebContentsView({
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
    }),
    prepareSession: async (browserSession, origin) => {
      // On the App route, through the egress router, like every session the app opens.
      await (await providerNetworkReady()).routeAppSession(browserSession);
      const sync = createRegisterCpaSync({
        browserSession, origin, getConnection: () => externalServicesController?.cpaConnection(),
        onError: (message) => logger?.warn?.("launcher.register_cpa_sync_failed", { message }),
      });
      accountSync = sync;
      await sync.sync();
      return () => { sync.dispose(); if (accountSync === sync) accountSync = null; };
    },
    attachView: (view) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.addChildView(view); },
    detachView: (view) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view); },
    openExternal: (url) => openWebUrl(url),
    onChange: (status) => {
      send("launcher:register-changed", status);
      if (status.ready) void accountSync?.sync();
    },
  });
  return registerHost;
}

function getEmailHost(logger) {
  if (emailHost) return emailHost;
  const fetchNative = fetchThroughLauncherNetwork;
  emailHost = createEmailHost({
    logger,
    filePath: path.join(app.getPath("userData"), "runtime-email.json"),
    keyPath: path.join(app.getPath("userData"), "runtime-email.key"),
    safeStorage,
    fetchNative,
    parseMessage,
    sanitizeHtml,
  });
  return emailHost;
}

/** Identifies one installation, so a fresh install's own backend takes over from older bundles. */
function packagedInstallId() {
  try {
    const asar = fs.statSync(path.join(process.resourcesPath, "app.asar"));
    return `${app.getVersion()}:${Math.round(asar.mtimeMs)}:${asar.size}`;
  } catch {
    return app.getVersion();
  }
}

// While Coding Tools is open, keep the Codex bridge and MCP tunnel running.
const BRIDGE_WATCHDOG_INTERVAL_MS = 60_000;
// One missed health check is usually a stalled machine, not a dead bridge; restarting then kills
// the Codex turns in flight. Restart only after this many misses in a row.
const BRIDGE_WATCHDOG_MISSES_BEFORE_RESTART = 2;
// Two 2 s misses a minute apart can still be one disk stall: on 2026-11-11 a release build on the
// shared hard disk held AO's writer 72 s, and the watchdog "restarted" a live bridge (10:34). Before
// restarting a daemon that is running but slow to answer, it gets this long to answer once more.
const BRIDGE_WATCHDOG_PATIENT_HEALTH_MS = 15_000;
let bridgeWatchdogTimer = null;
let bridgeWatchdogBusy = false;
let bridgeWatchdogMisses = 0;
// While another process owns the bridge port, or the bridge needs setting up again (its config is
// for another bridge version), a restart cannot help: restarts wait (watchdogExternalBackoff).
// 0.8.67 retried "Config requires bridge 5.0.6; bundled bridge is 6.1.17" every 2 min, and each
// round wrote the ownership marker with an fsync on main (383-724 ms).
const BRIDGE_WATCHDOG_WAITING_STATUSES = new Set(["external", "needs-setup"]);
let bridgeWatchdogExternalBackoffMs = 0;
let bridgeWatchdogQuietUntil = 0;
function startBridgeWatchdog(logger, stateStore) {
  if (IS_DEV_PROFILE || bridgeWatchdogTimer) return;
  bridgeWatchdogTimer = setInterval(async () => {
    if (quitting || shutdownInProgress || bridgeWatchdogBusy || !runtimeSupervisor || !runtimeHost) return;
    if (runtimeHost.currentOperation()) return;
    bridgeWatchdogBusy = true;
    try {
      // Read without blocking the main process (readConfigJsonAsync); no config.json means the
      // bridge is not set up. A config file mid-write or unreadable is skipped this minute, not
      // thrown from the timer.
      let config;
      try {
        config = await runtimeSupervisor.readConfigAsync();
      } catch (error) {
        logger.warn("runtime.watchdog_config_unreadable", { message: error instanceof Error ? error.message : String(error) });
        return;
      }
      if (!config || runtimeHost.currentOperation()) return;
      const checkStarted = Date.now();
      const check = await runtimeSupervisor.ownedRuntimeCheck(config);
      if (check.ready) {
        bridgeWatchdogMisses = 0;
        bridgeWatchdogExternalBackoffMs = 0;
        bridgeWatchdogQuietUntil = 0;
        return;
      }
      // A tunnel that could not be observed (no health URL, inventory too slow on a saturated disk)
      // is no evidence it is down: the tunnel monitor skips such a round, and so does the watchdog,
      // neither counting it nor clearing misses. Counted, it restarted the whole runtime three
      // times on 2026-11-12 (14:37, 15:04, 16:27), each dropping the bridge.
      if (check.failed === "tunnel_unobserved") return;
      if (Date.now() < bridgeWatchdogQuietUntil) return;
      bridgeWatchdogMisses += 1;
      // Which part failed and how long the check took: a slow daemon_health on a stalled machine
      // reads differently from a tunnel that is down.
      const miss = { mode: config.mode, misses: bridgeWatchdogMisses, failed: check.failed, checkMs: Date.now() - checkStarted };
      if (bridgeWatchdogMisses < BRIDGE_WATCHDOG_MISSES_BEFORE_RESTART) {
        logger.warn("runtime.watchdog_miss", miss);
        return;
      }
      if (check.failed === "daemon_health") {
        const patientStarted = Date.now();
        const patient = await runtimeSupervisor.ownedRuntimeCheck(config, { healthTimeoutMs: BRIDGE_WATCHDOG_PATIENT_HEALTH_MS });
        if (patient.ready) {
          bridgeWatchdogMisses = 0;
          logger.warn("runtime.watchdog_slow", { ...miss, patientMs: Date.now() - patientStarted });
          return;
        }
      }
      bridgeWatchdogMisses = 0;
      logger.warn("runtime.watchdog_restart", miss);
      // Its checks took seconds: a quit that began meanwhile has stopped the runtime, and starting it
      // now would leave a detached bridge running after the app.
      if (quitting || shutdownInProgress) return;
      const result = await runtimeSupervisor.startIfConfigured();
      const waiting = BRIDGE_WATCHDOG_WAITING_STATUSES.has(result?.status);
      if (waiting) {
        bridgeWatchdogExternalBackoffMs = watchdogExternalBackoff(bridgeWatchdogExternalBackoffMs);
        bridgeWatchdogQuietUntil = Date.now() + bridgeWatchdogExternalBackoffMs;
      } else {
        bridgeWatchdogExternalBackoffMs = 0;
      }
      logger.info("runtime.watchdog_result", { status: result?.status,
        ...(waiting ? { retryInMinutes: Math.round(bridgeWatchdogExternalBackoffMs / 60_000) } : {}) });
      // Point Codex back at the bridge once it is running again (a failed launch restores the old route).
      if (result?.status === "ready" || result?.status === "degraded") {
        scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "watchdog" });
      }
    } catch (error) {
      logger.warn("runtime.watchdog_failed", { message: error instanceof Error ? error.message : String(error) });
    } finally {
      bridgeWatchdogBusy = false;
    }
  }, BRIDGE_WATCHDOG_INTERVAL_MS);
  bridgeWatchdogTimer.unref?.();
}
function stopBridgeWatchdog() {
  if (bridgeWatchdogTimer) clearInterval(bridgeWatchdogTimer);
  bridgeWatchdogTimer = null;
}

const REFRESH_PARTS = Object.freeze(["ui", "bridge", "mcp", "agent-orchestrator", "cpa", "headless", "backend", "all", "app"]);
async function refreshPart(part, logger) {
  if (!REFRESH_PARTS.includes(part)) throw new Error("Choose a part to refresh");
  const run = async (name, action) => {
    try {
      const result = await action();
      logger.info("launcher.part_refreshed", { part: name });
      return { part: name, ok: true, ...(result && typeof result === "object" ? { status: result.status } : {}) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("launcher.part_refresh_failed", { part: name, message });
      return { part: name, ok: false, message: message.slice(0, 300) };
    }
  };
  const actions = {
    bridge: () => {
      if (quitting || shutdownInProgress) throw new Error("Launcher shutdown is already in progress");
      return runtimeSupervisor.restartDaemonOnly();
    },
    mcp: () => {
      if (quitting || shutdownInProgress) throw new Error("Launcher shutdown is already in progress");
      const operation = runtimeHost?.currentOperation();
      if (operation) throw new Error(`Another launcher operation is active: ${operation}`);
      return runtimeSupervisor.restartTunnelOnly();
    },
    // A daemon restart ends the SSH hosts page's terminal: it is closed first, while AO answers.
    "agent-orchestrator": async () => { await sshConnectionsService?.closeAll("ao_restart"); await agentOrchestratorUpstream?.stop(); return agentOrchestratorUpstream?.start(); },
    cpa: () => externalServicesController.restart("cpa"),
    headless: () => headlessHost?.restart("part-refresh"),
    // Reload the whole backend tier from the active bundle; the core keeps running.
    backend: () => backendControl.restart("part-refresh"),
  };
  if (part === "app") {
    // Restart the app shell only; the bridge and MCP tunnel stay up and are adopted on relaunch.
    setTimeout(() => { void requestQuit({ keepBridge: true, relaunch: true }); }, 100);
    return { ok: true, results: [{ part: "app", ok: true, status: "restarting" }] };
  }
  const names = part === "all" ? ["bridge", "mcp", "agent-orchestrator", "cpa", "headless"] : part === "ui" ? [] : [part];
  const results = [];
  for (const name of names) results.push(await run(name, actions[name]));
  if (part === "ui" || part === "all") {
    setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reloadIgnoringCache(); }, 150);
    results.push({ part: "ui", ok: true, status: "reloading" });
  }
  return { ok: results.every((result) => result.ok), results };
}

const AUTHENTICATION_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
const STARTUP_AUTH_WAIT_MS = 20_000;
// How long a quit waits for the runtime's startup to settle; the runtime's shutdown then stops
// whatever it started (requestQuit).
const QUIT_STARTUP_WAIT_MS = 30_000;
const PROXY_STARTUP_WAIT_MS = 10_000;
/**
 * Resolves once the proxy in HTTPS_PROXY/HTTP_PROXY accepts a connection, or after `timeoutMs`
 * (the caller's navigation then reports the real error). No proxy, or a malformed one: at once.
 */
async function waitForProxyRoute(timeoutMs) {
  let target;
  try {
    const route = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "";
    if (!route) return;
    target = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(route) ? route : `http://${route}`);
  } catch { return; }
  const port = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // From a worker: closing a connect a network filter holds would hold every window (off-thread-run.cjs).
    const { ok: open } = await probeTcpOffThread({ host, port, timeoutMs: 1_000 });
    if (open) return;
    await delay(500);
  }
}
const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });
// Shared by every check the app makes by itself (launch and its retries, Setup's look every 10 s):
// one that did not sign in holds them all off ChatGPT for 10 minutes (sign-in-retry-wait.cjs).
const signInRetryWait = createSignInRetryWait();
function scheduleAuthenticationRetry(logger, attempt = 0, delayMs = AUTHENTICATION_RETRY_DELAYS_MS[attempt]) {
  if (attempt >= AUTHENTICATION_RETRY_DELAYS_MS.length) return;
  const timer = setTimeout(() => {
    if (quitting || shutdownInProgress || !browserHost) return;
    if (browserHost.snapshot()?.authenticated === true) return;
    // Never navigate the embedded browser under a running login, smoke test or turn.
    if (browserHost.currentOperation?.() || browserHost.activeTraceId) {
      scheduleAuthenticationRetry(logger, attempt);
      return;
    }
    const waiting = signInRetryWait.remainingMs();
    if (waiting > 0) {
      scheduleAuthenticationRetry(logger, attempt, waiting);
      return;
    }
    void browserHost.refreshAuthentication().then((state) => {
      signInRetryWait.settle(state, logger);
      logger.info("browser.session_refresh_retried", { attempt: attempt + 1, authenticated: state?.authenticated === true });
    }).catch((error) => {
      signInRetryWait.settle(error, logger);
      logger.warn("browser.session_refresh_failed", { ...navigationErrorForLog(error), attempt: attempt + 1 });
      scheduleAuthenticationRetry(logger, attempt + 1);
    });
  }, delayMs);
  timer.unref?.();
}

function stopCatalogVerificationMonitor() {
  if (catalogVerificationTimer) clearInterval(catalogVerificationTimer);
  catalogVerificationTimer = null;
}

async function autoConnectExistingMcpIfReady({ logger, stateStore, health, config: knownConfig }) {
  const state = stateStore.read();
  if (IS_DEV_PROFILE || quitting || shutdownInProgress || !state.autoConnectExistingMcp
    || state.browserInteractionMode !== "automatic") return false;
  // What is in memory comes first. This waits for as long as the browser is in use (asked every
  // 15 s), and the checks after the idle browser read files synchronously: on the app's busy hard
  // disk one such read froze every window for 3 s (a main-process profile, 2026-10-24). The
  // catalog monitor hands over the config it read asynchronously.
  if (knownConfig !== undefined && knownConfig?.mode !== "full") return false;
  if (!health || health.service !== "codex-chatgpt-web" || health.status !== "ok"
    || health.mode !== "full" || health.accepting_turns !== true
    || !Number.isInteger(health.pid) || !(health.successful_model_catalog_requests > 0)) return true;
  const attempt = automaticMcpAttempt?.pid === health.pid ? automaticMcpAttempt : null;
  if (attempt && (attempt.retryAt === null || Date.now() < attempt.retryAt)) return attempt.retryAt !== null;
  const browser = browserHost?.snapshot();
  // The browser is what the check uses, so only browser work defers it. Open HTTP turns do not:
  // Codex keeps its bridge connections open between turns, so they never reached zero while any
  // chat was open and the check never ran (seen live 2026-11-02: 9-12 open, none in the browser).
  if (!verifyMcpConnection || browser?.authenticated !== true || browser.surfaceActive
    || health.active_browser_turns !== 0
    || browserHost.activeTraceId || browserHost.currentOperation() || runtimeHost.currentOperation()) return true;
  const contents = browserHost.view?.webContents;
  if (!contents || contents.isDestroyed()) return true;
  // With the monitor's config, the saved credentials are checked without a synchronous call: reading
  // config.json again here froze every window for up to 26 s (statSync, seen live 2026-10-31).
  const credentials = knownConfig !== undefined && runtimeHost?.mcpCredentialsConfiguredAsync
    ? await runtimeHost.mcpCredentialsConfiguredAsync(knownConfig)
    : runtimeHost?.mcpCredentialsConfigured();
  if (!credentials) return false;
  const config = knownConfig !== undefined ? knownConfig : runtimeSupervisor?.readConfig();
  if (config?.mode !== "full") return false;
  if (health.version !== config.releaseVersion) return true;
  // Read off the main thread: this check repeats every 15 s while the browser is in use.
  const ownership = await (runtimeSupervisor.readStateAsync ? runtimeSupervisor.readStateAsync() : runtimeSupervisor.readState());
  if (health.pid !== ownership?.daemonPid) return true;
  // A ChatGPT page without its composer is still loading; the blank page the browser parks on
  // between turns has nothing to keep (counted as a draft, it held the check off for good).
  const hasDraft = await contents.executeJavaScript(`(() => {
    const composer = document.querySelector('#prompt-textarea');
    if (!composer) return location.hostname === 'chatgpt.com';
    return Boolean((composer.innerText || composer.value || '').trim())
      || [...document.querySelectorAll('input[type="file"]')].some(input => input.files.length > 0)
      || [...document.querySelectorAll('button[aria-label]')].some(button => /^Remove\\b/i.test(button.getAttribute('aria-label')));
  })()`);
  if (hasDraft || browserHost.currentOperation() || browserHost.activeTraceId) return true;
  const failures = attempt?.failures ?? 0;
  automaticMcpAttempt = { pid: health.pid, failures, retryAt: null };
  await verifyMcpConnection();
  const ready = stateStore.read().mcpSetupComplete === true;
  // A new round that began during the check (the tunnel restarted) runs a fresh check next.
  const restarted = automaticMcpAttempt?.pid !== health.pid;
  const retryInMs = ready || restarted ? undefined : AUTOMATIC_MCP_RETRY_DELAYS_MS[failures];
  if (retryInMs !== undefined) {
    automaticMcpAttempt = { pid: health.pid, failures: failures + 1, retryAt: Date.now() + retryInMs };
  }
  logger.info("mcp.automatic_verification_finished", { ready, attempt: failures + 1, ...(retryInMs !== undefined ? { retryInMs } : {}) });
  return restarted || retryInMs !== undefined;
}

/**
 * Starts a new round of automatic MCP checks: after the MCP tunnel restarts, a sign-in, or an
 * account switch, ChatGPT's connector list can be out of date until the check reloads the page.
 */
function restartAutomaticMcpVerification({ logger, stateStore, reason }) {
  automaticMcpAttempt = null;
  // An adopted tunnel is the one the failing accounts failed with: they keep waiting (invalidate).
  automaticAccountMcp?.invalidate({ tunnelStarted: reason !== "tunnel-adopted" });
  void automaticAccountMcp?.sync();
  const state = stateStore.read();
  if (IS_DEV_PROFILE || quitting || shutdownInProgress || !state.autoConnectExistingMcp
    || state.coreSetupComplete !== true) return;
  logger.info("mcp.automatic_verification_restarted", { reason });
  if (!catalogVerificationTimer) startCatalogVerificationMonitor({ logger, stateStore });
}

function startCatalogVerificationMonitor({ logger, stateStore }) {
  stopCatalogVerificationMonitor();
  let reportedFailure = null;
  // Once the catalog is verified, the monitor only waits for an idle, signed-in browser to connect
  // MCP. That can take as long as the browser is in use, and asking the bridge's health every 2 s
  // the whole time cost the main process a connection and a config read each time; it asks every
  // 15 s while waiting.
  let nextCheckAt = 0;
  const check = async () => {
    if (Date.now() < nextCheckAt) return;
    const current = stateStore.read();
    if (current.coreSetupComplete !== true || (current.codexCatalogVerified === true && !current.autoConnectExistingMcp)) {
      stopCatalogVerificationMonitor();
      return;
    }
    if (catalogVerificationInFlight || !runtimeSupervisor) return;
    catalogVerificationInFlight = true;
    try {
      // Asynchronously: a timer that runs for as long as the browser is in use (see readConfigJsonAsync).
      const config = await runtimeSupervisor.readConfigAsync();
      const health = await runtimeSupervisor.proxyHealthPayload(config);
      if (!Number.isInteger(health?.successful_model_catalog_requests)
        || health.successful_model_catalog_requests < 1) {
        const result = health?.last_model_catalog_result;
        if (!result || !Number.isInteger(result.status) || result.status < 400 || result.status > 599
          || !Number.isInteger(result.request) || result.request < 1 || lastOperation?.status === "running") return;
        const identity = `${health.pid}:${result.request}:${result.at}`;
        if (identity === reportedFailure) return;
        reportedFailure = identity;
        const reason = typeof result.failure?.code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(result.failure.code)
          ? result.failure.code
          : ["config", "request", "transport", "upstream", "catalog"].includes(result.failure?.stage)
            ? result.failure.stage
            : "catalog";
        const state = stateStore.update({ codexRestartRequired: false });
        send("launcher:state-changed", state);
        logger.warn("codex.model_catalog_failed", { status: result.status, reason, request: result.request });
        publishOperation({
          name: "catalog-verification",
          status: "failed",
          message: nativeCopyFor(current.language).catalogFailure
            .replace("{status}", String(result.status)).replace("{reason}", reason),
        });
        return;
      }
      if (!current.codexCatalogVerified) {
      const state = stateStore.update({
        codexCatalogVerified: true,
        codexRestartRequired: false,
      });
      logger.info("codex.model_catalog_verified", {
        requests: health.successful_model_catalog_requests,
        at: health.last_successful_model_catalog_request_at,
      });
      send("launcher:state-changed", state);
      // A failure reported before the catalog came up (for example while the proxy was
      // restarting) is kept as lastOperation and re-raised as an error on every renderer load;
      // it must not outlive the recovery.
      if (lastOperation?.name === "catalog-verification" && lastOperation.status === "failed") {
        publishOperation({ name: "catalog-verification", status: "completed", message: "Codex model catalog loaded" });
      }
      }
      if (await autoConnectExistingMcpIfReady({ logger, stateStore, health, config })) {
        nextCheckAt = Date.now() + 15_000;
        return;
      }
      stopCatalogVerificationMonitor();
    } catch (error) {
      logger.debug("codex.model_catalog_verification_pending", {
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      catalogVerificationInFlight = false;
    }
  };
  catalogVerificationTimer = setInterval(() => { void check(); }, 2_000);
  catalogVerificationTimer.unref?.();
  void check();
}

async function restoreCodexRouteAfterRuntimeFailure({ logger, stateStore }) {
  try {
    const route = await runtimeHost.restoreBridgeRoute("runtime-start-fail-safe");
    if (!route.installed || route.active) return { restored: false };
    const state = stateStore.update({
      codexCatalogVerified: false,
      codexRestartRequired: true,
    });
    send("launcher:state-changed", state);
    stopCatalogVerificationMonitor();
    logger.warn("bridge.route_restored_after_runtime_failure", {
      changed: route.changed === true,
    });
    return { restored: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("bridge.route_restore_after_runtime_failure_failed", { message });
    return { restored: false, error: message };
  }
}

async function waitForRuntimeHostIdle(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (runtimeHost?.currentOperation()) {
    if (Date.now() >= deadline) {
      throw new Error(`Codex bridge connect waited for ${runtimeHost.currentOperation()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Runs a startup step on the runtime host once it is idle. Waiting alone is not enough: a
 * sign-in's route check can begin between the wait and the step (seen live at launch, ~400 ms
 * apart), and the host then refuses the step as "Another launcher operation is active". That
 * left the bridge down and setup marked incomplete until the watchdog noticed. A step refused
 * for it waits for idle again and retries, up to three attempts; any other error is thrown.
 */
async function whenRuntimeHostIdle(logger, step, run) {
  for (let attempt = 1; ; attempt += 1) {
    await waitForRuntimeHostIdle(120_000).catch((error) => logger.warn("runtime.startup_wait_idle", {
      step, message: error instanceof Error ? error.message.slice(0, 200) : String(error) }));
    try {
      return await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= 3 || !message.startsWith("Another launcher operation is active")) throw error;
      logger.warn("runtime.startup_retry_busy", { step, attempt, message: message.slice(0, 200) });
    }
  }
}

function applyReadyRuntimeAfterBridge({ logger, stateStore, bridgeRouteChanged = false }) {
  const config = runtimeSupervisor.readConfig();
  const current = stateStore.read();
  const patch = {
    coreSetupComplete: true,
    mcpRuntimeInstalled: config.mode === "full",
    experimentalBiggerContext: config.experimentalBiggerContext === true,
    useSavedChats: config.useSavedChats !== false,
    zeroRiskProEnabled: config.zeroRiskProEnabled === true,
    ...(bridgeRouteChanged ? {
      codexCatalogVerified: false,
      codexRestartRequired: true,
    } : {}),
    ...(config.mode === "browser-only" ? {
      mcpSetupComplete: false,
      mcpGuideStep: 0,
    } : {}),
  };
  if (Object.entries(patch).some(([key, value]) => current[key] !== value)) {
    const state = stateStore.update(patch);
    send("launcher:state-changed", state);
  }
  startCatalogVerificationMonitor({ logger, stateStore });
  startCodexModelCacheWatch({ logger, stateStore });
}

/**
 * Keeps "Restart Codex" shown while a Codex lists models without the bridge (codex-model-cache.cjs).
 * The catalog check above ends at the first Codex that asks the bridge, and the app's own Codex
 * servers ask at once, so a Codex app started before the route stayed without WebGPT models
 * while the app said all was well (2026-11-09).
 */
function startCodexModelCacheWatch({ logger, stateStore }) {
  if (codexModelCacheWatch || IS_DEV_PROFILE || !process.env.CODEX_HOME) return;
  codexModelCacheWatch = watchCodexModelCache({
    codexHome: process.env.CODEX_HOME,
    routed: () => { const state = stateStore.read(); return state.codexRoute === true && state.coreSetupComplete === true; },
    bridgeServedAt: async () => {
      const health = await runtimeSupervisor.proxyHealthPayload(await runtimeSupervisor.readConfigAsync());
      return Date.parse(health?.last_successful_model_catalog_request_at);
    },
    restartRequired: () => stateStore.read().codexRestartRequired === true,
    setRestartRequired: (value) => send("launcher:state-changed", stateStore.update({ codexRestartRequired: value })),
    logger,
  });
  app.once("will-quit", () => codexModelCacheWatch?.stop());
}

async function connectCodexBridgeAfterAuthentication({ logger, stateStore, reason = "auth" }) {
  if (quitting || shutdownInProgress) return { skipped: true, reason: "shutting-down" };
  if (IS_DEV_PROFILE || !runtimeHost || !runtimeSupervisor) return { skipped: true, reason: "unavailable" };
  // The user took Codex off the bridge: nothing (startup, sign-in, a bridge restart) puts it back,
  // and a route something else left behind (an older build reconnecting it at startup) is removed,
  // as switching it off would. Seen live: the switch off, yet Codex's config still pointed at 17841.
  if (stateStore.read().codexRoute === false) {
    if (runtimeHost.runtimeConfigSnapshot().configured) {
      try {
        await waitForRuntimeHostIdle();
        const route = await runtimeHost.setCodexRoute(false);
        if (route.changed) logger.info("codex_route.reconciled_off", { reason });
      } catch (error) {
        logger.warn("codex_route.reconcile_failed", { reason, message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      }
    }
    return { skipped: true, reason: "codex-route-off" };
  }
  if (stateStore.read().browserInteractionMode === "automatic"
    && browserHost?.snapshot()?.authenticated !== true) {
    return { skipped: true, reason: "unauthenticated" };
  }
  if (!runtimeHost.runtimeConfigSnapshot().configured) return { skipped: true, reason: "not-configured" };
  if (codexBridgeConnectInFlight) return codexBridgeConnectInFlight;
  const work = (async () => {
    // An operation that starts between the idle wait and these steps refuses them: an account
    // switch's core-setup began during startIfConfigured, and the connect failed "Another launcher
    // operation is active" (seen live 2026-11-13 00:11Z). As at startup, they wait for idle again
    // and retry (whenRuntimeHostIdle).
    const { runtime, route } = await whenRuntimeHostIdle(logger, "bridge-connect", async () => {
      const started = await runtimeSupervisor.startIfConfigured();
      if (started.status !== "ready" && started.status !== "degraded") return { runtime: started, route: null };
      return { runtime: started, route: await runtimeHost.connectBridgeRoute() };
    });
    if (!route) return { skipped: true, reason: runtime.status, runtime };
    // A sign-in or an account switch checks the connector again, in that account's ChatGPT.
    if (/^(browser-|setup-signin)/.test(reason)) automaticMcpAttempt = null;
    applyReadyRuntimeAfterBridge({ logger, stateStore, bridgeRouteChanged: route.changed === true });
    logger.info("bridge.auto_connected", { reason, changed: route.changed === true });
    const workflow = activeAoWorkflow;
    const host = headlessHost;
    if (host && typeof workflow?.restoreRuns === "function") {
      void host.request("/api/v1/workspaces", null, { method: "GET" }).then((catalog) => {
        if (headlessHost !== host || activeAoWorkflow !== workflow) return;
        const ids = (catalog.workspaces ?? []).map(workspace => workspace.id);
        // A newer recovery stops an older one's resume, so this one resumes again after its observe.
        return workflow.restoreRuns(ids).then(() => (activeAoWorkflow === workflow ? workflow.resumeInterrupted?.(ids) : undefined));
      }).catch(error => logger.warn("ao.restart_recovery_failed", { message: String(error?.message || error).slice(0, 500) }));
    }
    return { connected: true, changed: route.changed === true, runtime };
  })();
  codexBridgeConnectInFlight = work;
  try {
    return await work;
  } finally {
    if (codexBridgeConnectInFlight === work) codexBridgeConnectInFlight = null;
  }
}

function scheduleCodexBridgeAutoConnect({ logger, stateStore, reason }) {
  void connectCodexBridgeAfterAuthentication({ logger, stateStore, reason }).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn("bridge.auto_connect_failed", { reason, message });
    publishOperation({ name: "bridge-connect", status: "failed", message });
  });
}

/**
 * The production runtime start: the release upgrade, the bridge, and Codex's route to it, with the
 * setup state each outcome leaves. `startupAuthenticationRefresh` settles with the browser's state
 * (at launch, once the saved-session refresh is done). Launch runs it; runtime-startup-retry.cjs
 * runs it once more when the upgrade failed and ChatGPT is signed in. A failure ends in the setup
 * state and a failed "runtime-start" operation, not in a rejection.
 */
function startManagedRuntime({ logger, stateStore, startupAuthenticationRefresh }) {
  return (async () => {
    // A runtime upgrade probes the ChatGPT browser, so it waits for the saved-session refresh to settle.
    // Otherwise a slow sign-in or proxy must not hold the Codex bridge down: start it after a bounded wait.
    if (runtimeHost.managedRuntimeUpgradeRequired()) await startupAuthenticationRefresh;
    else await Promise.race([startupAuthenticationRefresh, delay(STARTUP_AUTH_WAIT_MS)]);
    // A quit begun meanwhile is not raced: nothing more starts (requestQuit waits a bounded time).
    if (quitting) return { status: "cancelled", reason: "quitting" };
    // The upgrade refuses to run while any operation is active, even when none is needed (seen
    // live: a sign-in's route check made every such launch fail until the watchdog restarted it).
    const upgrade = await whenRuntimeHostIdle(logger, "upgrade", () => runtimeHost.upgradeManagedRuntime());
    if (quitting) return { status: "cancelled", reason: "quitting" };
    if (upgrade.updated) {
      const state = stateStore.update({
        coreSetupComplete: true,
        codexCatalogVerified: false,
        codexRestartRequired: true,
        experimentalBiggerContext: runtimeHost.runtimeConfigSnapshot().config?.experimentalBiggerContext === true,
        zeroRiskProEnabled: runtimeHost.runtimeConfigSnapshot().config?.zeroRiskProEnabled === true,
        ...(upgrade.mode === "full" ? {
          mcpRuntimeInstalled: true,
          mcpSetupComplete: false,
          mcpGuideStep: 2,
        } : {
          mcpRuntimeInstalled: false,
          mcpSetupComplete: false,
          mcpGuideStep: 0,
        }),
      });
      send("launcher:state-changed", state);
      logger.info("runtime.release_upgraded", {
        fromVersion: upgrade.fromVersion,
        toVersion: upgrade.toVersion,
        mode: upgrade.mode,
        connectorMigrated: upgrade.connectorMigrated,
      });
    }
    const configuredRuntime = runtimeHost.runtimeConfigSnapshot();
    if (configuredRuntime.configured) {
      const enabled = configuredRuntime.config?.experimentalBiggerContext === true;
      const useSavedChats = configuredRuntime.config?.useSavedChats !== false;
      const zeroRiskProEnabled = configuredRuntime.config?.zeroRiskProEnabled === true;
      const saved = stateStore.read();
      if (saved.experimentalBiggerContext !== enabled
        || saved.useSavedChats !== useSavedChats
        || saved.zeroRiskProEnabled !== zeroRiskProEnabled) {
        const state = stateStore.update({ experimentalBiggerContext: enabled, useSavedChats, zeroRiskProEnabled });
        send("launcher:state-changed", state);
      }
    }
    // "Use Coding Tools in Codex" off: take a leftover route off at every start. This needs neither
    // the bridge nor ChatGPT, and the connect below waits for both (seen live: deferred until
    // ChatGPT was ready, so a route an older build had left stayed in Codex's config).
    if (stateStore.read().codexRoute === false) {
      await connectCodexBridgeAfterAuthentication({ logger, stateStore, reason: "startup" });
    }
    // That route check (or a sign-in's) may still be finishing; see whenRuntimeHostIdle.
    if (quitting) return { status: "cancelled", reason: "quitting" };
    const runtime = await whenRuntimeHostIdle(logger, "start", () => (quitting
      ? { status: "cancelled", reason: "quitting" } : runtimeSupervisor.startIfConfigured()));
    // "degraded" means the bridge is up and only the MCP tunnel is still being retried.
    if (runtime.status !== "ready" && runtime.status !== "degraded") return runtime;
    const browser = await startupAuthenticationRefresh;
    if (stateStore.read().browserInteractionMode === "automatic" && browser?.authenticated !== true) {
      logger.warn("bridge.connect_deferred_until_chatgpt_ready");
      return { ...runtime, bridgeDeferred: true };
    }
    const connected = await connectCodexBridgeAfterAuthentication({ logger, stateStore, reason: "startup" });
    return { ...runtime, bridgeRouteChanged: connected.changed === true, bridgeConnected: connected.connected === true };
  })().then(async (runtime) => {
    if (runtime.bridgeDeferred) {
      const config = runtimeSupervisor.readConfig();
      const current = stateStore.read();
      const patch = {
        coreSetupComplete: true,
        codexCatalogVerified: false,
        codexRestartRequired: true,
        mcpRuntimeInstalled: config.mode === "full",
        experimentalBiggerContext: config.experimentalBiggerContext === true,
        useSavedChats: config.useSavedChats !== false,
        zeroRiskProEnabled: config.zeroRiskProEnabled === true,
        ...(config.mode === "browser-only" ? { mcpSetupComplete: false, mcpGuideStep: 0 } : {}),
      };
      if (Object.entries(patch).some(([key, value]) => current[key] !== value)) {
        const state = stateStore.update(patch);
        send("launcher:state-changed", state);
      }
      return;
    }
    if (runtime.status === "ready" || runtime.status === "degraded") {
      if (!runtime.bridgeConnected) {
        applyReadyRuntimeAfterBridge({ logger, stateStore, bridgeRouteChanged: runtime.bridgeRouteChanged === true });
      } else startCodexModelCacheWatch({ logger, stateStore });
      return;
    }
    if (runtime.status === "not-configured") {
      const routeRecovery = await restoreCodexRouteAfterRuntimeFailure({ logger, stateStore });
      const current = stateStore.read();
      if (current.coreSetupComplete || current.mcpRuntimeInstalled || current.mcpSetupComplete) {
        const state = stateStore.update({
          coreSetupComplete: false,
          codexCatalogVerified: false,
          mcpRuntimeInstalled: false,
          mcpSetupComplete: false,
          mcpGuideStep: 0,
        });
        send("launcher:state-changed", state);
      }
      if (routeRecovery.error) {
        publishOperation({
          name: "runtime-start",
          status: "failed",
          message: `Local runtime is not configured; restoring the previous Codex route also failed: ${routeRecovery.error}`,
        });
      }
      return;
    }
    const routeRecovery = await restoreCodexRouteAfterRuntimeFailure({ logger, stateStore });
    const state = stateStore.update({ coreSetupComplete: false, codexCatalogVerified: false });
    send("launcher:state-changed", state);
    if (runtime.status === "external" || runtime.status === "needs-setup") {
      const detail = runtime.detail || (
        runtime.status === "external"
          ? "Another process owns the configured Coding Tools runtime"
          : "The installed runtime configuration must be repaired from Setup"
      );
      publishOperation({
        name: "runtime-start",
        status: "failed",
        message: routeRecovery.error
          ? `${detail}; restoring the previous Codex route also failed: ${routeRecovery.error}`
          : routeRecovery.restored
            ? `${detail}; the previous Codex route was restored, restart Codex once`
            : detail,
      });
    }
  }).catch(async (error) => {
    const primary = error instanceof Error ? error.message : String(error);
    const routeRecovery = await restoreCodexRouteAfterRuntimeFailure({ logger, stateStore });
    const message = routeRecovery.error
      ? `${primary}; restoring the previous Codex route also failed: ${routeRecovery.error}`
      : routeRecovery.restored
        ? `${primary}; the previous Codex route was restored, restart Codex once`
        : primary;
    logger.error("runtime.startup_failed", { message });
    const state = stateStore.update({ coreSetupComplete: false, codexCatalogVerified: false });
    send("launcher:state-changed", state);
    publishOperation({ name: "runtime-start", status: "failed", message });
  });
}

/**
 * Holds `startup` in runtimeStartupInFlight until it settles. Update installs, update rollbacks and
 * CPA's swap wait while it runs (localAppBusy); it used to stay set once settled, so they waited for
 * good. A newer startup replaces it, and the older one settling then leaves the newer in place.
 */
function trackRuntimeStartup(startup) {
  runtimeStartups += 1;
  runtimeStartupInFlight = startup;
  const settled = () => { if (runtimeStartupInFlight === startup) runtimeStartupInFlight = null; };
  startup.then(settled, settled);
  return startup;
}

// Browser-tab accounts (browser-accounts.cjs). The Browser tab is the Codex bridge's browser, so
// its active account is the one WebGPT turns run on. A switch shows the account's own page in the
// same BrowserHost (a page cannot change partition, so each account has one); once the new account
// is signed in, setup runs again so the bridge re-reads that account's plan (Plus stops at 6 High;
// Team and Pro have Extra High and Pro).
// The saved conversations an account's turns may reopen; the first account keeps the original file.
function browserAccountConversationFile(accountId) {
  return path.join(CORE_HOME, "sync", accountId === FIRST_BROWSER_ACCOUNT_ID
    ? "codex-chatgpt-conversations.json"
    : `codex-chatgpt-conversations-${accountId}.json`);
}

// The account flows themselves are browser-account-service.cjs; these names stay for main's callers.
const browserAccountsStatus = () => browserAccountService.status();
const refreshBrowserAccountSignIns = (logger) => browserAccountService.refreshSignIns(logger);

const browserAccountExists = (accountId) => browserAccounts.has(accountId);

// Where a new Codex session starts (the setting): the account in use, a chosen account, or the
// least busy account that can take it (takesNewSessions: signed in, sign-in not rejected): fewest
// tabs open, then fewest sessions used in the last day, then the account in use.
// "The account in use" that cannot take it gives way to the least busy one that can. Seen 2026-11-23:
// the account in use was one whose sign-in ChatGPT had rejected two days before, so every new session
// started there and failed while another account was signed in. "Always <account>" stays that account.
function newSessionAccount() {
  const { accounts, activeId, settings } = browserAccountsStatus();
  const open = accounts.filter(takesNewSessions);
  if (browserAccountExists(settings.newSessions)) return settings.newSessions;
  if (!open.length || (settings.newSessions !== "balance" && open.some((entry) => entry.id === activeId))) return activeId;
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const recent = new Map();
  for (const entry of threadAccounts?.list() ?? []) {
    if (entry.lastUsedAt >= dayAgo) recent.set(entry.accountId, (recent.get(entry.accountId) ?? 0) + 1);
  }
  const load = (entry) => [
    browserHost?.tabCount?.(browserAccounts.partitionOf(entry.id)) ?? 0,
    recent.get(entry.id) ?? 0,
    entry.id === activeId ? 0 : 1,
  ];
  return open.map((entry) => ({ id: entry.id, load: load(entry) }))
    .sort((a, b) => a.load[0] - b.load[0] || a.load[1] - b.load[1] || a.load[2] - b.load[2])[0].id;
}

// Routes an account's partition only while none of the host's pages use it: routing drops open
// connections, and a live partition is kept current by Global Routing and its proxy binding.
async function routeIdleAccountPartition(partition, logger) {
  if (!browserHost?.livePartitions?.().includes(partition)) await routeBrowserAccountPartition(partition, logger);
}

// Archive, unarchive or delete one saved chat on the account that holds it.
async function runConversationAction(accountId, conversationUrl, action, logger) {
  const partition = browserAccounts.partitionOf(accountId);
  await routeIdleAccountPartition(partition, logger);
  return conversationActions.run(partition, conversationUrl, action);
}

function lifecycleSyncFor(accountId, logger) {
  let sync = accountLifecycleSyncs.get(accountId);
  if (!sync) {
    sync = new CodexChatLifecycleSync({
      filePath: browserAccountConversationFile(accountId),
      codexHome: LAUNCHER_PROFILE.codexHome,
      logger,
      // Codex's Archive, Unarchive and Delete of a thread reach its saved chats on its account.
      enabled: () => savedChatsInUse() && conversationActions !== null,
      onSync: async ({ threadId, conversationUrl, action }) => {
        const done = await runConversationAction(accountId, conversationUrl, action, logger);
        if (done && action === "delete") threadAccounts?.unbind(threadId);
        return done;
      },
    });
    accountLifecycleSyncs.set(accountId, sync);
  }
  return sync;
}

// The account a Codex thread's turn runs on: the one it is bound to, or (first turn, or its account
// was removed) the one new sessions start on, which it is then bound to.
async function resolveThreadAccount(threadId, logger, { requireRetainedConversation = false } = {}) {
  const bound = threadAccounts && isThreadId(threadId) ? threadAccounts.accountFor(threadId) : null;
  if (requireRetainedConversation && (!bound || !browserAccountExists(bound))) {
    const error = new Error("The retained ChatGPT conversation's original account binding is no longer available");
    error.code = "retained_conversation_unavailable";
    throw error;
  }
  if (!threadAccounts || !isThreadId(threadId)) return null;
  threadId = threadId.toLowerCase();
  const accountId = bound && browserAccountExists(bound) ? bound : newSessionAccount();
  threadAccounts.bind(threadId, accountId);
  if (bound !== accountId || !threadBindingEpochs.has(threadId)) {
    threadBindingEpochs.set(threadId, ++threadBindingSequence);
  }
  const epoch = threadBindingEpochs.get(threadId);
  const chatLifecycleSync = lifecycleSyncFor(accountId, logger);
  const savedLineage = chatLifecycleSync.lineageRevision(threadId);
  const assertCurrent = () => {
    if (browserAccountExists(accountId) && threadAccounts?.accountFor(threadId) === accountId
      && threadBindingEpochs.get(threadId) === epoch
      && accountLifecycleSyncs.get(accountId) === chatLifecycleSync
      && chatLifecycleSync.lineageRevision(threadId) === savedLineage) return;
    const error = new Error("The Codex thread's ChatGPT binding changed while starting a turn");
    error.code = requireRetainedConversation ? "retained_conversation_unavailable" : "turn_cancelled";
    throw error;
  };
  const partition = browserAccounts.partitionOf(accountId);
  await routeIdleAccountPartition(partition, logger);
  // Routing can yield before a running tab prevents the thread from being moved or forgotten.
  assertCurrent();
  return { accountId, partition, chatLifecycleSync, assertCurrent };
}

// Codex thread titles from Codex's own index (one JSON line per rename; the last one wins). Read
// off the main thread: the page asking for them refreshes while it is open.
async function codexThreadTitles() {
  const titles = new Map();
  let text = "";
  try { text = await fs.promises.readFile(path.join(LAUNCHER_PROFILE.codexHome, "session_index.jsonl"), "utf8"); } catch { return titles; }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      const title = entry?.thread_name ?? entry?.title;
      if (isThreadId(entry?.id) && typeof title === "string" && title.trim()) titles.set(entry.id.toLowerCase(), title.trim().slice(0, 200));
    } catch {}
  }
  return titles;
}

// Each bound thread with what Codex's own index says of it: its tokens, model and effort, read in a
// worker (codex-thread-stats.cjs); a rename in session_index.jsonl names it first.
async function codexThreadsStatus(logger) {
  if (!threadAccounts) return { threads: [] };
  const bound = threadAccounts.list();
  const [titles, stats] = await Promise.all([
    codexThreadTitles(),
    codexThreadStats(LAUNCHER_PROFILE.codexHome, bound.map((entry) => entry.threadId), { logger }),
  ]);
  return {
    threads: bound.map((entry) => {
      const stat = stats.get(entry.threadId);
      return {
        ...entry,
        title: titles.get(entry.threadId) ?? stat?.title ?? null,
        tokensUsed: stat?.tokensUsed ?? null,
        model: stat?.model ?? null,
        effort: stat?.effort ?? null,
        running: Boolean(browserHost?.threadRunning?.(entry.threadId)),
        chats: lifecycleSyncFor(entry.accountId, logger).entriesFor(entry.threadId)
          .map((chat) => ({ url: chat.conversationUrl, archived: chat.remoteArchived })),
      };
    }),
  };
}

// A Codex thread's saved chats on ChatGPT: archive, unarchive or delete them on the account that
// holds them; move the thread to another account (its next turn starts a new chat there, and the
// bridge sends the whole task); or forget the binding.
async function codexThreadAction(input, logger) {
  const threadId = String(input?.threadId ?? "").toLowerCase();
  const accountId = threadAccounts?.accountFor(threadId);
  if (!accountId) throw new Error("That Codex thread is not bound to a ChatGPT account");
  if (browserHost?.threadRunning?.(threadId)) throw new Error("A turn of this thread is running. Try again when it ends.");
  const action = input?.action;
  if (action === "move") {
    const target = input?.accountId;
    if (!browserAccountExists(target)) throw new Error("Unknown browser account");
    if (target !== accountId) {
      browserHost?.releaseThreadTabs?.(threadId);
      threadAccounts.bind(threadId, target);
      threadBindingEpochs.set(threadId, ++threadBindingSequence);
    }
  } else if (action === "archive" || action === "unarchive" || action === "delete") {
    const sync = lifecycleSyncFor(accountId, logger);
    browserHost?.releaseThreadTabs?.(threadId);
    for (const chat of sync.entriesFor(threadId)) {
      await runConversationAction(accountId, chat.conversationUrl, action, logger);
      if (action === "delete") sync.forget(threadId, chat.conversationUrl);
      else sync.setArchived(threadId, chat.conversationUrl, action === "archive");
    }
    if (action === "delete") {
      threadAccounts.unbind(threadId);
      threadBindingEpochs.delete(threadId);
    }
  } else if (action === "forget") {
    threadAccounts.unbind(threadId);
    threadBindingEpochs.delete(threadId);
  } else {
    throw new Error("Unknown Codex thread action");
  }
  logger.info("browser_accounts.thread_action", { action, accountId });
  return codexThreadsStatus(logger);
}

function publishBrowserAccounts() {
  browserAccountService.publish();
}

async function readChatGptAccountEmail(partition) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await session.fromPartition(partition).fetch("https://chatgpt.com/api/auth/session", {
      headers: { accept: "application/json" }, signal: controller.signal,
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null;
    const email = (await response.json())?.user?.email;
    return typeof email === "string" && email.includes("@") ? email : null;
  } finally {
    clearTimeout(timer);
  }
}

// The bridge's model list depends only on the plan: Plus, or Team/Pro (Extra High), or Pro.
// Null until this run's first setup, so the first switch always refreshes.
let bridgePlanKey = null;
function browserAccountPlanKey(accountId) {
  const plan = browserAccounts.status().accounts.find((entry) => entry.id === accountId)?.plan;
  return plan && typeof plan.solAvailable === "boolean" && typeof plan.proAvailable === "boolean"
    ? `${plan.solAvailable}:${plan.proAvailable}` : null;
}

function recordBrowserWorkspaceContext(partition, context) {
  const accountId = browserAccounts.accountIdOfPartition(partition);
  if (!accountId) throw new Error("The browser account changed during MCP setup.");
  const renamed = context.userEmail ? browserAccounts.setEmail(accountId, context.userEmail) : false;
  if (browserAccounts.recordPlan(accountId, context) || renamed) publishBrowserAccounts();
}

async function onBrowserAccountSignedIn(accountId, host, { logger, stateStore }) {
  if (browserHost !== host || !browserAccounts.has(accountId)) return;
  // A copied Chrome sign-in is this account's only once the host confirms its login: a refused
  // one (Chrome's other ChatGPT login, another card's) must leave no email or MCP setup behind.
  const verifying = host.signInVerificationFor?.(browserAccounts.partitionOf(accountId));
  if (verifying && !(await verifying)) return;
  if (browserHost !== host || !browserAccounts.has(accountId)) return;
  void automaticAccountMcp?.sync();
  try {
    // The account's own partition: the host may already show another account.
    if (browserAccounts.setEmail(accountId, await readChatGptAccountEmail(browserAccounts.partitionOf(accountId)))) publishBrowserAccounts();
  } catch (error) {
    logger.warn("browser_accounts.email_failed", { message: error instanceof Error ? error.message : String(error) });
  }
  if (browserHost !== host || !browserAccountService.bridgeRefreshPending(accountId)) return;
  // The bridge already lists this plan's models (the last account it was set up on has the same
  // plan): the restart would change nothing, so the switch costs no setup at all.
  const planKey = browserAccountPlanKey(accountId);
  if (planKey && planKey === bridgePlanKey) {
    browserAccountService.takeBridgeRefresh(accountId);
    logger.info("browser_accounts.bridge_refresh_skipped", { accountId, reason: "same-plan" });
    return;
  }
  // An account whose ChatGPT sign-in is gone (its MCP setup stopped at ChatGPT's 401 or security check,
  // and its sign-in has not changed since) gets no core setup: setup would restart the runtime to read
  // a plan the account cannot serve, and each restart used to start every failing account's MCP setup
  // again (2026-11-19). The refresh stays pending for the account's next sign-in.
  const signInWait = automaticAccountMcp ? await automaticAccountMcp.signInWait(accountId).catch(() => null) : null;
  if (signInWait === "verification_required") {
    logger.info("browser_accounts.bridge_refresh_skipped", { accountId, reason: "signed-out" });
    return;
  }
  // Setup restarts the bridge, which would end every running turn (a switch no longer waits for
  // them): it waits until none runs, unless another switch takes over meanwhile.
  while (browserHost === host && host.activeTraceId && browserAccountService.bridgeRefreshPending(accountId) && !quitting) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  if (browserHost !== host || !browserAccountService.takeBridgeRefresh(accountId)) return;
  const setupState = stateStore.read();
  if (IS_DEV_PROFILE || !runtimeHost || quitting || shutdownInProgress
    || setupState.coreSetupComplete !== true || setupState.browserInteractionMode !== "automatic") return;
  // Setup checks the sign-in of the account the Browser tab shows. Switched on meanwhile (to one not
  // signed in, it timed out "ChatGPT login was not completed"; mid-load it failed with -3, both
  // 2026-10-31), it would check the wrong page: the next signed-in switch refreshes the bridge.
  const shownElsewhere = () => browserHost !== host || browserAccounts.activeId() !== accountId;
  try {
    await waitForRuntimeHostIdle();
    if (shownElsewhere()) {
      logger.info("browser_accounts.bridge_refresh_skipped", { accountId, reason: "account-changed" });
      return;
    }
    await runtimeHost.setupCore();
    stateStore.update({ codexCatalogVerified: false, codexRestartRequired: true });
    // Setup's capability check recorded the plan it installed (onSessionInspected).
    bridgePlanKey = browserAccountPlanKey(accountId);
    logger.info("browser_accounts.bridge_refreshed", { accountId });
    scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "browser-account" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (shownElsewhere()) {
      logger.info("browser_accounts.bridge_refresh_skipped", { accountId, reason: "account-changed", message: message.slice(0, 300) });
      return;
    }
    logger.warn("browser_accounts.bridge_refresh_failed", { accountId, message: message.slice(0, 300) });
    publishOperation({ name: "browser-account", status: "failed", message: `The Codex bridge did not pick up this account's plan; run Install models again. ${message}` });
  }
}

function switchBrowserAccount(accountId, context) {
  return browserAccountService.switchTo(accountId, context);
}

// An account's partition takes its bound proxy, else Global Routing's (provider-network.cjs). A route
// that cannot be applied leaves the partition as it was; the page then shows the network error.
async function routeBrowserAccountPartition(partition, logger) {
  let timer;
  try {
    // Startup awaits this before the browser exists; a provider network that never gets ready must
    // not hold the app, so after 5 s the partition keeps the route it has.
    return await Promise.race([
      providerNetworkReady().then(network => network.routeBrowserPartition(partition)),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("proxy routing did not answer in 5 s")), 5_000); }),
    ]);
  } catch (error) {
    logger.warn("browser_accounts.route_failed", { message: error instanceof Error ? error.message : String(error) });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Binds a proxy to an account. The active account's page takes it at once, so a running turn
// (which would lose its connection) blocks a change to the active account.
async function setBrowserAccountProxy(accountId, profileId, { logger }) {
  if (profileId) {
    const profile = (await providerNetworkReady()).store.activeProxy(profileId);
    if (!profile) throw new Error("That proxy was not found or is turned off");
  }
  // The account in use, or one a Codex thread's tab runs on: its pages take the new route now.
  const partition = browserAccounts.partitionOf(accountId);
  const live = accountId === browserAccounts.activeId() || Boolean(browserHost?.livePartitions?.().includes(partition));
  const blocker = live ? browserHost?.accountSwitchBlocker() : null;
  if (blocker) throw new Error(`The proxy of an account in use cannot change while ${blocker}. Try again when it is done.`);
  browserAccounts.setProxy(accountId, profileId || null);
  if (live) await routeBrowserAccountPartition(partition, logger);
  logger.info("browser_accounts.proxy_bound", { accountId, bound: Boolean(profileId) });
  publishBrowserAccounts();
  return browserAccountsStatus();
}

// One proxy per account: each account without one gets an enabled Decodo proxy no other account
// holds, in list order. Accounts left over when the proxies run out stay on Global Routing.
async function assignBrowserAccountProxies({ logger }) {
  const { proxyProfiles } = (await providerNetworkReady()).store.snapshot();
  const { accounts } = browserAccounts.status();
  const taken = new Set(accounts.map((entry) => entry.proxyProfileId).filter(Boolean));
  const free = proxyProfiles.filter((profile) => isDecodoProfile(profile.id) && profile.enabled && !profile.archivedAt && !taken.has(profile.id));
  let assigned = 0;
  for (const entry of accounts) {
    if (entry.proxyProfileId || free.length === 0) continue;
    await setBrowserAccountProxy(entry.id, free.shift().id, { logger });
    assigned += 1;
  }
  return { ...browserAccountsStatus(), assigned };
}

// Every Codex OAuth sign-in in CPA gets a Browser-tab account named after it
// (browser-accounts.cjs importOauthAccounts), at startup and every 5 minutes. Read off the main
// thread, and a file whose size and time are unchanged is not read again: synchronous reads of
// every CPA auth file stalled the app for seconds on a busy hard disk (chatgpt-desktop.cjs).
const CPA_BROWSER_ACCOUNT_SYNC_MS = 5 * 60_000;
const cpaBrowserAccountFiles = new Map(); // file -> { size, mtimeMs, account }
async function syncBrowserAccountsFromCpa(logger) {
  const directory = await readCpaAuthDirectory();
  let names;
  try { names = await fs.promises.readdir(directory); } catch { return []; }
  const files = names.filter((name) => /\.json$/i.test(name)).map((name) => [name, path.join(directory, name)]);
  const accounts = [];
  for (const [name, file] of files) {
    let stat;
    try { stat = await fs.promises.stat(file); } catch { continue; }
    let known = cpaBrowserAccountFiles.get(file);
    if (!known || known.size !== stat.size || known.mtimeMs !== stat.mtimeMs) {
      let raw = null;
      try { raw = JSON.parse(await fs.promises.readFile(file, "utf8")); } catch { /* being written */ }
      known = { size: stat.size, mtimeMs: stat.mtimeMs, account: cpaAccountOf(file, name, raw) };
      cpaBrowserAccountFiles.set(file, known);
    }
    if (known.account?.email) accounts.push(known.account);
  }
  const present = new Set(files.map(([, file]) => file));
  for (const file of cpaBrowserAccountFiles.keys()) if (!present.has(file)) cpaBrowserAccountFiles.delete(file);
  accounts.sort((a, b) => a.email.localeCompare(b.email));
  const added = browserAccounts.importOauthAccounts(accounts);
  if (added.length) {
    logger.info("browser_accounts.imported_from_cpa", { count: added.length });
    publishBrowserAccounts();
    void refreshBrowserAccountSignIns(logger);
  }
  return added;
}

function addBrowserAccount(context) {
  return browserAccountService.add(context);
}

// Signs the account out for good: its partition (cookies, storage, cache), its saved-chat ownership
// file and its tunnel binding go. Removing the active account first switches to another one.
function removeBrowserAccount(accountId, context) {
  return browserAccountService.remove(accountId, context);
}

function trayImage() {
  if (process.platform !== "darwin") {
    return nativeImage.createFromPath(APP_ICON_PATH).resize({ width: 18, height: 18 });
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><path d="M4.1 3.4h6.4l3.4 3.4v7.8H7.5l-3.4-3.4V3.4Z" fill="none" stroke="white" stroke-width="1.5" stroke-linejoin="round"/><path d="m7 7 2-2 2 2M7 11l2 2 2-2" fill="none" stroke="white" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const image = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
  image.setTemplateImage(true);
  return image;
}

const NATIVE_COPY = Object.freeze({
  en: Object.freeze({
    openLauncher: "Open Coding Tools",
    quit: "Quit",
    exportDiagnostics: "Export privacy-safe diagnostics",
    cancel: "Cancel",
    remove: "Remove",
    removeTitle: "Remove Coding Tools",
    removeMessage: "Remove the ChatGPT Web models from Codex and restore the previous model route?",
    removeDetail: "Your ChatGPT sign-in in the launcher stays. Restart Codex once.",
    catalogFailure: "Codex reached the launcher, but its model catalog didn't load: HTTP {status}, {reason}. Check Activity, and export a safe log if it keeps failing.",
  }),
  "zh-CN": Object.freeze({
    openLauncher: "打开 Coding Tools",
    quit: "退出",
    exportDiagnostics: "导出隐私安全诊断",
    cancel: "取消",
    remove: "移除",
    removeTitle: "移除 Coding Tools",
    removeMessage: "从 Codex 中移除 ChatGPT Web 模型并恢复此前的模型路由？",
    removeDetail: "启动器中的 ChatGPT 登录 profile 会保留。Codex 需要重启一次。",
    catalogFailure: "Codex 已连接到启动器，但模型列表加载失败（HTTP {status}；{reason}）。请查看“活动”了解详情；若问题持续，请导出安全日志。",
  }),
  "zh-TW": Object.freeze({
    openLauncher: "開啟 Coding Tools",
    quit: "結束",
    exportDiagnostics: "匯出已保護私隱的診斷資料",
    cancel: "取消",
    remove: "移除",
    removeTitle: "移除 Coding Tools",
    removeMessage: "從 Codex 移除 ChatGPT Web 模型並還原先前的模型路由？",
    removeDetail: "啟動器中的 ChatGPT 登入 profile 會保留。Codex 需要重新啟動一次。",
    catalogFailure: "Codex 已連線到啟動器，但模型清單載入失敗（HTTP {status}；{reason}）。請查看「活動」了解詳情；若問題持續，請匯出安全日誌。",
  }),
  ja: Object.freeze({
    openLauncher: "Coding Tools を開く",
    quit: "終了",
    exportDiagnostics: "プライバシー保護済みの診断情報をエクスポート",
    cancel: "キャンセル",
    remove: "削除",
    removeTitle: "Coding Tools を削除",
    removeMessage: "Codex から ChatGPT Web モデルを削除し、以前のモデルルートを復元しますか？",
    removeDetail: "ランチャーの ChatGPT ログインプロファイルは保持されます。Codex を一度再起動する必要があります。",
    catalogFailure: "Codex はランチャーに接続しましたが、モデル一覧を読み込めませんでした（HTTP {status}、{reason}）。「アクティビティ」で詳細を確認し、問題が続く場合は安全なログをエクスポートしてください。",
  }),
});

function nativeCopyFor(language) {
  return NATIVE_COPY[language] || NATIVE_COPY.en;
}

function updateTrayMenu(language) {
  if (!tray) return;
  const copy = nativeCopyFor(language);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: copy.openLauncher, click: () => showMainWindow() },
    { type: "separator" },
    { label: copy.restartKeepBridge || "Restart app (keep Codex bridge, MCP, CPA)", click: () => { void requestQuit({ keepBridge: true, relaunch: true }); } },
    { label: copy.quit, click: () => { void requestQuit(); } },
  ]));
}

function createTray(logger, language) {
  try {
    tray = new Tray(trayImage());
    tray.setToolTip(LAUNCHER_PROFILE.displayName);
    updateTrayMenu(language);
    tray.on("click", () => showMainWindow());
    return true;
  } catch (error) {
    tray = null;
    logger.warn("launcher.tray_unavailable", { message: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

function showMainWindow() {
  // A Windows login launch may still be materializing the packaged runtime when the user opens
  // the desktop shortcut. Electron delivers `second-instance` immediately, before `createWindow`
  // has produced anything to show. Preserve that foreground request until the real window reaches
  // `ready-to-show`; otherwise the already-running `--hidden` instance silently consumes it.
  mainWindowShowRequested = true;
  if (!mainWindowReadyToShow || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindowShowRequested = false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function openWebUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Refusing to open a non-web URL: ${parsed.protocol}`);
  }
  await shell.openExternal(parsed.toString());
}

function rendererNavigationAllowed(value) {
  let target;
  try {
    target = new URL(value);
  } catch {
    return false;
  }
  if (isDev) {
    try {
      return target.origin === new URL(process.env.VITE_DEV_SERVER_URL).origin;
    } catch {
      return false;
    }
  }
  target.hash = "";
  target.search = "";
  return target.href === (updateController
    ? pathToFileURL(updateController.getRendererPath()).href
    : PACKAGED_RENDERER_URL);
}

function windowStateSnapshot(window) {
  return {
    fullScreen: Boolean(window && !window.isDestroyed() && window.isFullScreen()),
    maximized: Boolean(window && !window.isDestroyed() && window.isMaximized()),
  };
}

function createWindow({ logger, stateStore, windowStatePath, startHidden }) {
  const isMac = process.platform === "darwin";
  const state = stateStore.read();
  const windowState = readWindowState(windowStatePath, screen.getAllDisplays());
  const window = new BrowserWindow({
    width: windowState.bounds.width,
    height: windowState.bounds.height,
    ...(Number.isFinite(windowState.bounds.x) && Number.isFinite(windowState.bounds.y)
      ? { x: windowState.bounds.x, y: windowState.bounds.y }
      : {}),
    minWidth: MIN_WINDOW_BOUNDS.width,
    minHeight: MIN_WINDOW_BOUNDS.height,
    title: LAUNCHER_PROFILE.displayName,
    icon: APP_ICON_PATH,
    show: false,
    backgroundColor: isMac ? "#00000000" : "#181818",
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    transparent: isMac,
    ...(isMac ? {
      trafficLightPosition: { x: 16, y: 17 },
      vibrancy: "under-window",
      visualEffectState: "active",
    } : {
      titleBarOverlay: {
        color: "#181818",
        symbolColor: "#a8a8a8",
        height: 46,
      },
    }),
    webPreferences: {
      preload: path.join(__dirname, "..", "build", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      v8CacheOptions: "bypassHeatCheckAndEagerCompile",
    },
  });
  window.setMenuBarVisibility(false);
  rendererAccessibility?.watchWindow(window);
  installCpaPanelSession({
    webContents: window.webContents,
    webFrameMain,
    getConnection: () => externalServicesController?.cpaConnection(),
    logger,
  });
  const guardRendererNavigation = (event, url) => {
    if (rendererNavigationAllowed(url)) return;
    event.preventDefault();
    let destination = "invalid URL";
    try { destination = new URL(url).origin; } catch {}
    logger.warn("launcher.renderer_navigation_blocked", { destination });
  };
  window.webContents.on("will-navigate", guardRendererNavigation);
  window.webContents.on("will-redirect", guardRendererNavigation);
  window.webContents.on("did-start-navigation", (_event, url, inPlace, isMainFrame) => {
    if (mainWindow === window && isMainFrame && !inPlace && rendererNavigationAllowed(url)) {
      registerHost?.setSurfaceActive(false);
      // The SSH hosts page's terminal goes with the page (a reload, a new page): nothing could
      // reach it after. A hash route change is the same document (inPlace) and keeps it.
      void sshConnectionsService?.closeAll("navigation");
    }
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    void openWebUrl(url).catch((error) => {
      logger.warn("launcher.external_url_rejected", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
    return { action: "deny" };
  });
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    if (stateStore.read().keepRunningOnClose && tray) window.hide();
    else void requestQuit();
  });
  // A crashed renderer left a blank window while this process kept the single-instance lock, so
  // launching the app again only woke the dead window: it "could not be launched back". The page
  // is reloaded instead; after three crashes in two minutes the whole app restarts.
  // The same recovery serves a page that went blank or hung without its renderer dying
  // (renderer-watchdog.cjs): those left the window black until the app was restarted by hand.
  const rendererCrashes = [];
  const recoverRenderer = (reason) => {
    if (quitting || window.isDestroyed()) return;
    const at = Date.now();
    while (rendererCrashes.length && at - rendererCrashes[0] > 120_000) rendererCrashes.shift();
    rendererCrashes.push(at);
    logger.info("launcher.renderer_recovering", { reason, recent: rendererCrashes.length });
    const reload = () => {
      if (window.isDestroyed() || quitting) return;
      void loadRenderer(window).catch((error) => logger.warn("launcher.renderer_reload_failed", {
        message: error instanceof Error ? error.message : String(error),
      }));
    };
    // A page that twice in a row never finished loading is no page fault: Chromium itself is stuck
    // (seen after a Windows restart with no network service), and only a fresh process loads again.
    if (rendererCrashes.length >= 3 || reason === "stalled-again") {
      // A restart the app refuses (a browser operation still running) leaves the window reloaded instead.
      void requestQuit({ keepBridge: true, relaunch: true }).catch(() => undefined).finally(() => setTimeout(reload, 500));
      return;
    }
    setTimeout(reload, 500);
  };
  window.webContents.on("render-process-gone", (_event, details) => {
    if (mainWindow === window) registerHost?.setSurfaceActive(false);
    // The page is gone, and with it the only way to the SSH terminal it opened.
    if (mainWindow === window) void sshConnectionsService?.closeAll("renderer_gone");
    logger.warn("launcher.renderer_gone", { reason: details?.reason, exitCode: details?.exitCode });
    if (details?.reason === "clean-exit") return;
    recoverRenderer("gone");
  });
  // A blank page (#root left empty by a render error), a hung renderer, and the page's console
  // errors (logged, so a blank window says why).
  const watchdog = createRendererWatchdog({ window, logger, recover: recoverRenderer });
  window.on("closed", () => watchdog.dispose());
  // The window that held the SSH hosts page is gone: so is its terminal.
  window.webContents.once("destroyed", () => { void sshConnectionsService?.closeAll("window_destroyed"); });
  window.on("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      mainWindowReadyToShow = false;
    }
  });
  // The page cannot tell a minimized window (it stays "visible"), so its preload is told: while the
  // window is away, app calls it would refuse anyway stop there (preload.cjs) instead of flooding
  // the log with refusals.
  const sendShown = () => {
    if (!window.isDestroyed()) window.webContents.send("launcher:window-shown", window.isVisible() && !window.isMinimized());
  };
  for (const event of ["minimize", "restore", "hide", "show"]) window.on(event, sendShown);
  window.webContents.on("did-finish-load", sendShown);
  for (const event of ["enter-full-screen", "leave-full-screen", "maximize", "unmaximize"]) {
    window.on(event, () => send("launcher:window-state-changed", windowStateSnapshot(window)));
  }
  window.once("ready-to-show", () => {
    if (!state.onboardingComplete && !Number.isFinite(windowState.bounds.x)) window.center();
    const restoreLayout = () => {
      if (windowState.maximized) window.maximize();
      if (windowState.fullscreen) window.setFullScreen(true);
    };
    // maximize/fullscreen can show a hidden window; restore only when the person reveals it.
    if (startHidden) window.once("show", restoreLayout);
    else restoreLayout();
    if (mainWindow === window) mainWindowReadyToShow = true;
    if (mainWindowShowRequested) showMainWindow();
    else if (!startHidden) window.show();
  });
  const trackLayout = () => trackWindowState(window, windowStatePath, (error) => {
    logger.warn("launcher.window_state_write_failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }, { quitting: () => quitting });
  // A hidden command that exits before reveal must not overwrite the saved maximized state.
  if (startHidden) window.once("show", trackLayout);
  else trackLayout();
  logger.info("launcher.window_created", { platform: process.platform, cdpPort });
  return window;
}

async function loadRenderer(window) {
  if (mainWindow === window) registerHost?.setSurfaceActive(false);
  if (isDev) {
    await window.loadURL(process.env.VITE_DEV_SERVER_URL);
    return;
  }
  await window.loadFile(updateController?.getRendererPath() ?? PACKAGED_RENDERER_PATH);
}

async function ensureRendererLoaded(window, logger) {
  const packagedRendererUrl = isDev ? process.env.VITE_DEV_SERVER_URL
    : pathToFileURL(updateController?.getRendererPath() ?? PACKAGED_RENDERER_PATH).href;
  const loader = createRendererLoader({
    getUrl: () => {
      try {
        if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return "";
        return window.webContents.getURL();
      } catch {
        return "";
      }
    },
    load: () => loadRenderer(window),
    packagedRendererUrl,
  });
  try {
    await loader.loadOnce();
    logger.info("launcher.renderer_loaded", {
      url: window.isDestroyed() ? "" : window.webContents.getURL(),
    });
  } catch (error) {
    logger.warn("launcher.early_renderer_failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  loader.startRetries({
    onLoad: () => logger.info("launcher.renderer_loaded", {
      retry: true,
      url: window.isDestroyed() ? "" : window.webContents.getURL(),
    }),
    onError: (error) => logger.warn("launcher.early_renderer_failed", {
      retry: true,
      message: error instanceof Error ? error.message : String(error),
    }),
  });
}

function validateLanguage(value) {
  if (value !== "en" && value !== "zh-CN" && value !== "zh-TW" && value !== "ja") {
    throw new Error("Language must be en, zh-CN, zh-TW, or ja");
  }
  return value;
}

function validateBrowserInteractionMode(value) {
  if (value !== "automatic" && value !== "manual") {
    throw new Error("Browser interaction mode must be automatic or manual");
  }
  return value;
}

function validateBounds(value) {
  if (!value || typeof value !== "object") throw new Error("Browser bounds are required");
  for (const key of ["x", "y", "width", "height"]) {
    if (!Number.isFinite(value[key])) throw new Error(`Browser bounds ${key} must be finite`);
  }
  return value;
}

function smokePassedForCurrentVersion(state) {
  return state.browserSmokePassed === true && state.browserSmokeVersion === app.getVersion();
}


// An agent waiting on a tool approval stops until it is answered (AO gives up after 30 minutes and
// the agent reports it was blocked). When a run starts waiting and the app is not in front, say so:
// a notification and a flashing taskbar button. Once per wait, not on every observation.
const aoApprovalWaits = new Set();
function noticeAoApproval(update) {
  const key = `${update?.workspaceId}:${update?.runId}`;
  if (update?.attention !== "pending_approval") { aoApprovalWaits.delete(key); return; }
  if (aoApprovalWaits.has(key)) return;
  aoApprovalWaits.add(key);
  if (aoApprovalWaits.size > 200) aoApprovalWaits.delete(aoApprovalWaits.values().next().value);
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (window?.isFocused()) return;
  window?.flashFrame(true);
  if (Notification.isSupported()) {
    const notice = new Notification({ title: "An agent is waiting for your approval",
      body: "Open Coding Tools to allow or deny its request. Unanswered requests expire after 30 minutes." });
    notice.on("click", () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
    notice.show();
  }
}

// push_notification (chat-agent-tools.cjs): Claude Code's PushNotification for the app's chat agents,
// shown like an approval wait above: a notification, and the taskbar button flashes when the app is
// not in front. One a chat per 10 seconds at most, so a looping agent cannot flood the desktop.
const agentNotices = new Map();
function notifyFromAgent({ session, message }) {
  const key = String(session ?? "");
  if (Date.now() - (agentNotices.get(key) ?? 0) < 10_000) throw new Error("this chat sent a notification less than 10 seconds ago");
  if (!Notification.isSupported()) throw new Error("desktop notifications are not available");
  agentNotices.set(key, Date.now());
  if (agentNotices.size > 200) agentNotices.delete(agentNotices.keys().next().value);
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (window && !window.isFocused()) window.flashFrame(true);
  const notice = new Notification({ title: "A chat in Coding Tools", body: String(message ?? "").slice(0, 500) });
  notice.on("click", () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  notice.show();
}

function assertFocusedMainWindow(event, write = false, backgroundRead = false) {
  const window = BrowserWindow.fromWebContents(event.sender);
  const valid = window
    && window === mainWindow
    && !window.isDestroyed()
    && (!backgroundRead || (event.sender.mainFrame && event.senderFrame === event.sender.mainFrame))
    && ((!write && backgroundRead) || (window.isVisible() && !window.isMinimized()))
    && (!write || (window.isFocused() && event.sender.isFocused()));
  if (!valid) {
    // Said in the user's terms: this refused chat sends and starts too, and the old wording
    // ("provider consent") left them guessing why their message did not go.
    throw new Error(write
      ? "Click into the Coding Tools window and try again: this action runs only from the focused app window"
      : "Open the Coding Tools window (not minimized) to do this");
  }
}

// assertFocusedMainWindow for a write whose window is shown but not marked focused yet: a focus
// event still waiting on the main thread (after a stall) gets a moment to land (focus-settle.cjs).
// A hidden or minimized window, another window, or no focus event in time is refused as before.
async function assertFocusedMainWindowSettled(event, write = false, backgroundRead = false) {
  const valid = () => { try { assertFocusedMainWindow(event, write, backgroundRead); return true; } catch { return false; } };
  const window = BrowserWindow.fromWebContents(event.sender);
  if (write && !valid() && window && window === mainWindow && !window.isDestroyed() && window.isVisible() && !window.isMinimized()) {
    await waitForFocus({ focused: valid, emitters: [window, event.sender] });
  }
  assertFocusedMainWindow(event, write, backgroundRead);
}

function launcherSnapshotPayload(stateStore, logger) {
  return {
    profile: LAUNCHER_PROFILE.kind,
    profilePaths: {
      coreHome: CORE_HOME,
      codexHome: LAUNCHER_PROFILE.codexHome,
      userData: launcherUserData,
    },
    state: stateStore.read(),
    browser: safeRead(
      "launcher.browser_snapshot",
      () => browserHost?.snapshot() ?? null,
      null,
      logger,
    ),
    connectorName: runtimeHost?.browserConnectorName?.() ?? "",
    connectorNames: {
      automatic: runtimeHost?.setupConnectorName?.() ?? "",
      manual: "Codex Zero Risk",
    },
    mcpCredentialsConfigured: runtimeHost?.mcpCredentialsConfigured?.() ?? false,
    mcpTunnels: safeRead("launcher.mcp_tunnels_snapshot", () => runtimeSupervisor?.extraTunnels.status() ?? [], [], logger),
    chatAgentSandbox: safeRead("launcher.chat_sandbox_snapshot", () => chatAgentTools?.sandboxed?.() ?? false, false, logger),
    // The defaults only: the list in use is state.chatAgentRedactList, which a save updates (a list
    // here went stale after a save, Codex review of #653).
    chatAgentRedactDefaults: safeRead("launcher.chat_redact_defaults_snapshot", () => chatAgentTools?.redactDefaults?.() ?? null, null, logger),
    logs: logger.recent(),
    urls: { github: GITHUB_URL, x: X_URL, connectors: CONNECTORS_URL, tunnels: TUNNELS_URL, keys: KEYS_URL },
    platform: process.platform,
    packaged: app.isPackaged,
    version: app.getVersion(),
    smokePassed: smokePassedThisSession || smokePassedForCurrentVersion(stateStore.read()),
    operation: lastOperation,
    upstreamTools: safeRead(
      "launcher.upstream_tools_snapshot",
      () => upstreamToolController?.snapshot() ?? { version: 1, tools: [] },
      { version: 1, tools: [] },
      logger,
    ),
    externalServices: safeRead(
      "launcher.external_services_snapshot",
      () => externalServicesController?.snapshot() ?? { version: 1, services: [] },
      { version: 1, services: [] },
      logger,
    ),
    update: shownUpdateState(),
  };
}

function installWindowControlIpc() {
  if (registeredIpcChannels.has("launcher:window-control")) return;
  registeredIpcChannels.add("launcher:window-control");
  ipcMain.on("launcher:window-control", (event, action) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) return;
    if (action === "close") window.close();
    else if (action === "minimize") window.minimize();
    else if (action === "zoom") window.isMaximized() ? window.unmaximize() : window.maximize();
  });
}

// Before the renderer loads: the page asks for its settings copy with sendSync, and a sendSync no
// handler answers would leave the window frozen. Only the main window's own top frame is served.
function installUiSettingsMirrorChannels(logger) {
  const { LOAD_CHANNEL, installUiSettingsMirrorIpc } = require("./ui-settings-mirror.cjs");
  if (registeredIpcChannels.has(LOAD_CHANNEL)) return;
  const channels = installUiSettingsMirrorIpc({
    ipcMain,
    logger,
    mirror: () => uiSettingsMirror(logger),
    isAppFrame: (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
      && event.sender.mainFrame && event.senderFrame === event.sender.mainFrame),
  });
  for (const channel of channels) registeredIpcChannels.add(channel);
}

function registerMinimalPreRendererIpc({ logger, stateStore }) {
  const handle = (channel, handler) => {
    if (registeredIpcChannels.has(channel)) return;
    registeredIpcChannels.add(channel);
    registerLoggedIpc(ipcMain, logger, channel, handler);
  };
  handle("launcher:snapshot", async () => launcherSnapshotPayload(stateStore, logger));
  installWindowControlIpc();
  installUiSettingsMirrorChannels(logger);
  ipcRegistrar.markMinimal();
  logger.info("launcher.ipc_minimal_registered", { reason: "pre-renderer" });
}

function registerIpc({ logger, stateStore }) {
  // Runtime > RTK's handlers read the service the startup made (set below, after the logger).
  const rtk = { status: () => rtkService?.status(), gain: () => rtkService?.gain(), install: () => rtkService?.install() };
  if (ipcRegistrar.isFull()) {
    logger.info("launcher.ipc_already_registered", { reason: "idempotent" });
    return;
  }
  // Each request from the app window is timed against the tab it was made on (Action time).
  const isAppWindow = (sender) => Boolean(mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents);
  const handle = (channel, handler) => {
    if (registeredIpcChannels.has(channel)) return;
    registeredIpcChannels.add(channel);
    registerLoggedIpc(ipcMain, logger, channel, timeIpcHandler(actionTimes, channel, handler, { isAppWindow }));
  };
  const codingTools = createCodingToolsShellBridge({
    assertFocusedMainWindow,
    getHeadlessHost: () => headlessHost,
    getUpdateController: () => updateController,
  });
  handle("coding-tools:runtime:status", (event) => codingTools.runtimeStatus(event));
  handle("coding-tools:workspaces:list", (event, input) => codingTools.listWorkspaces(event, input));
  handle("coding-tools:workspaces:create", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!headlessHost || !input || Object.keys(input).some((key) => !["path", "name", "confirm"].includes(key))
      || input.confirm !== true || typeof input.path !== "string" || input.path.length > 4096
      || !path.isAbsolute(input.path) || input.name !== undefined && (typeof input.name !== "string" || !input.name.trim() || input.name.length > 128)) {
      throw new Error("Select an absolute workspace directory and confirm creation");
    }
    const canonical = await fs.promises.realpath(input.path);
    if (!(await fs.promises.stat(canonical)).isDirectory()) throw new Error("Workspace must be a directory");
    const created = await headlessHost.request("/api/v1/workspaces", {
      path: canonical, ...(input.name ? { name: input.name.trim() } : {}), confirm: true,
    }, { localConfirmation: true });
    return { cancelled: false, id: created.id, name: created.name, path: created.path };
  });
  // The chat's Edit project dialog. Its Save is the user's confirmation; the folders were picked
  // with the system folder dialog, and the service validates them like a new project's.
  handle("coding-tools:workspaces:update", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    const folderText = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096 && path.isAbsolute(value);
    if (!headlessHost || !input || Object.keys(input).some((key) => !["workspaceId", "name", "path", "linkedPaths", "confirm"].includes(key))
      || input.confirm !== true || typeof input.workspaceId !== "string" || !input.workspaceId || input.workspaceId.length > 128
      || typeof input.name !== "string" || !input.name.trim() || input.name.length > 128 || !folderText(input.path)
      || !Array.isArray(input.linkedPaths) || input.linkedPaths.length > 32 || !input.linkedPaths.every(folderText)) {
      throw new Error("Give the project a name and absolute folders, then save");
    }
    const folders = [input.path, ...input.linkedPaths];
    const canonical = [];
    for (const folder of folders) {
      const resolved = await fs.promises.realpath(folder).catch(() => null);
      if (!resolved || !(await fs.promises.stat(resolved)).isDirectory()) throw new Error(`This folder no longer exists: ${folder}`);
      canonical.push(resolved);
    }
    return headlessHost.request("/api/v1/workspaces/update", {
      workspace_id: input.workspaceId,
      name: input.name.trim(),
      path: canonical[0],
      linked_paths: canonical.slice(1),
      confirm: true,
    }, { localConfirmation: true });
  });
  // "Remove local project": drops the project from the list only. The dialog asks first; the
  // service refuses while the project's missions or listeners are running.
  handle("coding-tools:workspaces:remove", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!headlessHost || !input || Object.keys(input).some((key) => !["workspaceId", "confirm"].includes(key))
      || input.confirm !== true || typeof input.workspaceId !== "string" || !input.workspaceId || input.workspaceId.length > 128) {
      throw new Error("Confirm removing the project");
    }
    return headlessHost.request("/api/v1/workspaces/remove", {
      workspace_id: input.workspaceId,
      confirm: true,
    }, { localConfirmation: true });
  });
  handle("coding-tools:workspaces:auth-update", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    const catalog = await headlessHost.request("/api/v1/workspaces", null, { method: "GET" });
    const workspace = Array.isArray(catalog.workspaces)
      ? catalog.workspaces.find((item) => item.id === input.workspaceId)
      : null;
    if (!workspace) throw new Error("Workspace was not found");
    const name = String(workspace.name || workspace.id).replace(/[\r\n]/g, " ");
    const location = String(workspace.path || "").replace(/[\r\n]/g, " ");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Coding Tools",
      message: "Save workspace authentication settings?",
      detail: `${name}\n${location}\n${input.service}: ${input.authType}\nRestart a running listener to apply this change.`,
      buttons: ["Cancel", "Save settings"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return { ok: false, cancelled: true };
    return headlessHost.request("/api/v1/workspaces/auth", {
      workspace_id: input.workspaceId,
      service: input.service,
      auth_type: input.authType,
      oauth_client_id: input.oauthClientId,
      oauth_redirect_uris: input.oauthRedirectUris,
      oauth_scopes: input.oauthScopes,
      use_shared_secrets: input.useSharedSecrets,
      confirm: true,
    });
  });
  handle("coding-tools:workspaces:policy-update", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    const catalog = await headlessHost.request("/api/v1/workspaces", null, { method: "GET" });
    const workspace = Array.isArray(catalog.workspaces)
      ? catalog.workspaces.find((item) => item.id === input.workspaceId)
      : null;
    if (!workspace) throw new Error("Workspace was not found");
    const name = String(workspace.name || workspace.id).replace(/[\r\n]/g, " ");
    const location = String(workspace.path || "").replace(/[\r\n]/g, " ");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Coding Tools",
      message: "Save workspace MCP permissions?",
      detail: `${name}\n${location}\n${input.permissionMode}, ${input.approvalMode}, ${input.toolProfile}\nScreen capture: ${input.screenCaptureEnabled ? "enabled" : "disabled"}\nRestart the MCP listener to apply this change.`,
      buttons: ["Cancel", "Save permissions"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return { ok: false, cancelled: true };
    return headlessHost.request("/api/v1/workspaces/policy", {
      workspace_id: input.workspaceId,
      permission_mode: input.permissionMode,
      approval_mode: input.approvalMode,
      tool_profile: input.toolProfile,
      screen_capture_enabled: input.screenCaptureEnabled,
      confirm: true,
    });
  });
  handle("coding-tools:workspaces:service", async (event, input) => {
    const changing = input.operation !== "status";
    assertFocusedMainWindow(event, changing);
    if (changing) {
      const catalog = await headlessHost.request("/api/v1/workspaces", null, { method: "GET" });
      const workspace = Array.isArray(catalog.workspaces)
        ? catalog.workspaces.find((item) => item.id === input.workspaceId)
        : null;
      if (!workspace) throw new Error("Workspace was not found");
      const name = String(workspace.name || workspace.id).replace(/[\r\n]/g, " ");
      const location = String(workspace.path || "").replace(/[\r\n]/g, " ");
      const action = String(input.operation).replace(/[\r\n]/g, " ");
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "Coding Tools",
        message: `${action} the ${input.service} listener?`,
        detail: `${name}\n${location}\nOnly the local listener changes. The tunnel settings stay as saved.`
          + (input.operation === "stop" ? "" : "\nIt starts again whenever Coding Tools restarts, until you stop it."),
        buttons: ["Cancel", "Continue"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return { ok: false, cancelled: true };
    }
    const result = await headlessHost.request("/api/v1/workspaces/service", {
      workspace_id: input.workspaceId,
      service: input.service,
      operation: input.operation,
      confirm: changing,
    });
    // A listener the person just confirmed starts again after a restart; one they stopped does not.
    if (changing && result?.ok === true) {
      stateStore.update({ workspaceListeners: rememberListener(stateStore.read().workspaceListeners,
        input.workspaceId, input.service, input.operation) });
    }
    return result;
  });
  handle("coding-tools:workspaces:copy-secret", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    const catalog = await headlessHost.request("/api/v1/workspaces", null, { method: "GET" });
    const workspace = Array.isArray(catalog.workspaces)
      ? catalog.workspaces.find((item) => item.id === input.workspaceId)
      : null;
    if (!workspace) throw new Error("Workspace was not found");
    const name = String(workspace.name || workspace.id).replace(/[\r\n]/g, " ");
    const location = String(workspace.path || "").replace(/[\r\n]/g, " ");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Coding Tools",
      message: "Copy this workspace credential?",
      detail: `${name}\n${location}\n${input.key}\nIf it's missing, Coding Tools creates one locally.`,
      buttons: ["Cancel", "Copy credential"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return { ok: false, cancelled: true };
    const credential = await headlessHost.request("/api/v1/workspaces/secret", {
      workspace_id: input.workspaceId,
      key: input.key,
      confirm: true,
    });
    if (credential.ok !== true || typeof credential.value !== "string" || !credential.value) {
      throw new Error("Workspace credential is unavailable");
    }
    // Electron 44+ writes the clipboard asynchronously; report "copied" only after it lands.
    await clipboard.writeText(credential.value);
    return { ok: true, copied: true, key: input.key };
  });
  handle("coding-tools:permissions:snapshot", (event, input) => codingTools.permissionsSnapshot(event, input));
  handle("coding-tools:computer:status", (event) => codingTools.computerStatus(event));
  // A chat's request for computer control, shown as a card in that chat.
  handle("coding-tools:computer:requests", (event) => {
    assertFocusedMainWindow(event, false);
    return { requests: computerControlService?.requests() ?? [] };
  });
  // Its answer allows an app, so it must be the person's click in the focused window.
  handle("coding-tools:computer:answer", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!computerControlService) return { ok: false, error: "Computer control is not ready yet" };
    return computerControlService.answer(input);
  });
  // Settings > Computer use > Always-allowed apps.
  handle("coding-tools:computer:allowed-apps", (event) => {
    assertFocusedMainWindow(event, false);
    return { apps: computerControlService?.allowedApps() ?? [] };
  });
  handle("coding-tools:computer:forget-app", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!computerControlService) return { ok: false, error: "Computer control is not ready yet" };
    return { ok: computerControlService.forgetApp(input.app), apps: computerControlService.allowedApps() };
  });
  // Computer use (the sidebar tab): whether control is on and of which window, the steps taken, the
  // always-allowed apps and the requests waiting. Read while the tab is on screen.
  handle("coding-tools:computer:overview", async (event) => {
    assertFocusedMainWindow(event, false);
    if (!computerControlService) return { ready: false, state: "unknown", controlled: null, history: [], apps: [], requests: [] };
    return { ready: true, ...(await computerControlService.overview()) };
  });
  // Stop on the tab, as on the control pill.
  handle("coding-tools:computer:stop", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!computerControlService) return { ok: false, error: "Computer control is not ready yet" };
    await computerControlService.stop("Stop pressed in Computer use");
    return { ok: true };
  });
  // The open windows, each with its program: an app can be always allowed before a chat asks for it.
  handle("coding-tools:computer:windows", async (event) => {
    assertFocusedMainWindow(event, false);
    if (!computerControlService) return { windows: [] };
    const windows = await computerControlService.targets();
    return { windows: windows.slice(0, 200).map((item) => ({ app: item.app, appName: item.appName, title: item.title })) };
  });
  // Allowing an app is the person's click in the focused window, as on a chat's card.
  handle("coding-tools:computer:allow-app", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!computerControlService) return { ok: false, error: "Computer control is not ready yet" };
    return { ok: true, apps: await computerControlService.allowApp(input.app) };
  });
  handle("coding-tools:tasks:list", (event, input) => codingTools.listTasks(event, input));
  handle("coding-tools:history:search", (event, input) => codingTools.searchHistory(event, input));
  // A link's hover card. The page is read on the App route without cookies, never by the window;
  // the service asks only public hosts and follows each redirect itself.
  handle("coding-tools:links:preview", (event, input) => {
    assertFocusedMainWindow(event, false);
    linkPreviewService ??= createLinkPreviewService({
      fetchPage: (url, options) => fetchThroughLauncherNetwork(url, options),
    });
    return linkPreviewService.preview(input.url);
  });
  let nativeApprovalPromptInFlight = false;
  handle("coding-tools:native-codex:status", async (event, input) => {
    const snapshot = await codingTools.nativeCodexStatus(event, input);
    if (!input.workspaceId || !mainWindow?.isFocused() || nativeApprovalPromptInFlight
      || !Array.isArray(snapshot.pending_approvals)) return snapshot;
    const pending = snapshot.pending_approvals.find((item) => item
      && typeof item.approval_id === "string" && typeof item.path === "string");
    if (!pending) return snapshot;
    nativeApprovalPromptInFlight = true;
    try {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "Coding Tools",
        message: "Allow native Codex to edit this outside file for the current turn?",
        detail: [
          pending.path,
          String(pending.reason || "").replace(/[\r\n]/g, " ").slice(0, 500),
          "The grant covers this exact existing file for this turn only.",
        ].join("\n"),
        buttons: ["Deny", "Allow this file once"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      await headlessHost.request("/api/v1/native-codex/approval", {
        workspace_id: input.workspaceId,
        approval_id: pending.approval_id,
        allow: response === 1,
      }, { localConfirmation: true });
      return codingTools.nativeCodexStatus(event, input);
    } finally {
      nativeApprovalPromptInFlight = false;
    }
  });
  handle("coding-tools:native-codex:connect", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    const reviewer = input.approvalsReviewer ?? "user";
    if (reviewer !== "user" && reviewer !== "auto_review") {
      throw new Error("Unsupported native Codex approval reviewer");
    }
    if (reviewer === "auto_review" && (input.permissionProfile !== ":workspace" || input.allowModelUsage !== true)) {
      throw new Error("Codex Auto-review requires workspace permissions and explicit model-use consent");
    }
    if (!path.isAbsolute(input.executable) || !path.isAbsolute(input.codexHome)) {
      throw new Error("Select absolute native Codex executable and home paths");
    }
    const executable = await fs.promises.realpath(input.executable);
    const metadata = await fs.promises.stat(executable);
    if (!metadata.isFile() || metadata.size > 512 * 1024 * 1024 || !executable.toLowerCase().endsWith(".exe")) {
      throw new Error("Select a native codex.exe within the 512 MiB inspection limit");
    }
    const hash = require("node:crypto").createHash("sha256");
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(executable);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", resolve);
      stream.on("error", reject);
    });
    const digest = hash.digest("hex");
    const catalog = await headlessHost.request("/api/v1/workspaces", null, { method: "GET" });
    const workspace = Array.isArray(catalog.workspaces)
      ? catalog.workspaces.find((item) => item.id === input.workspaceId)
      : null;
    if (!workspace) throw new Error("Workspace was not found");
    const name = String(workspace.name || workspace.id).replace(/[\r\n]/g, " ");
    const location = String(workspace.path || "").replace(/[\r\n]/g, " ");
    const home = String(input.codexHome).replace(/[\r\n]/g, " ");
    const model = String(input.model).replace(/[\r\n]/g, " ");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Coding Tools",
      message: "Connect this native Codex App Server?",
      detail: [
        name, location, "Executable: " + executable, "SHA-256: " + digest,
        "Dedicated home: " + home, "Default model: " + model + "; new chats can select another available model.",
        "Permission profile: " + input.permissionProfile,
        "Approval reviewer: " + (input.permissionProfile === ":workspace" ? reviewer : "native read-only default") + "; native runtime must acknowledge this selection",
        "Model use: " + (input.allowModelUsage ? "allowed" : "off")
          + "; standalone commands: " + (input.allowCommandExecution ? "allowed" : "off"),
        "Limit: " + (input.requestLimit || "unbounded") + " requests; duration: "
          + (input.lifetimeSeconds || "until stopped") + " seconds.",
        "All authenticated clients of this workspace MCP listener share this grant.",
        "Saved chats reconnect after restart while this grant remains valid. Stop revokes the grant.",
        "An exact existing outside-file write can be approved in the Native Codex panel for the current turn. Other extra requests are declined; no unsandboxed fallback is used.",
      ].join("\n"),
      buttons: ["Cancel", "Connect"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return { ok: false, cancelled: true };
    return headlessHost.request("/api/v1/native-codex/connect", {
      workspace_id: input.workspaceId,
      connection: {
        executable,
        expected_sha256: digest,
        codex_home: input.codexHome,
        allow_model_usage: input.allowModelUsage,
        allow_command_execution: input.allowCommandExecution,
        permission_profile: input.permissionProfile,
        // Explicit reviewer is submitted only for workspace mode; read-only retains its
        // native defaults. Rust requires the exact App Server policy to be acknowledged.
        ...(input.permissionProfile === ":workspace"
          ? { approval_policy: "on-request", approvals_reviewer: reviewer } : {}),
        model: input.model,
        request_limit: input.requestLimit,
        lifetime_seconds: input.lifetimeSeconds,
      },
      confirm: true,
    }, { localConfirmation: true });
  });
  handle("coding-tools:native-codex:disconnect", async (event, input) => {
    assertFocusedMainWindow(event, false);
    return headlessHost.request("/api/v1/native-codex/disconnect", {
      workspace_id: input.workspaceId,
    });
  });
  handle("coding-tools:integrations:snapshot", async (event) => {
    const snapshot = await codingTools.integrationsSnapshot(event);
    return { ...snapshot, available: true, five_stack: null };
  });
  handle("coding-tools:updates:status", (event) => codingTools.updatesStatus(event));
  handle("coding-tools:diagnostics:snapshot", (event) => codingTools.diagnosticsSnapshot(event));
  handle("coding-tools:tools:catalog", async (event, input) => {
    assertFocusedMainWindow(event, false);
    let headless = { tools: [], unavailable: true };
    try {
      headless = await codingTools.toolsCatalog(event, input);
    } catch {
      headless = { tools: [], unavailable: true };
    }
    return mergeAppsCatalog({
      ...headless,
      tools: (headless.tools || []).filter((tool) => !/^(five_stack_|paseo_|anneal_)/.test(tool.name)),
    });
  });
  handle("coding-tools:tools:call", async (event, input) => {
    if (/^(five_stack_|paseo_|anneal_)/.test(input.tool)) {
      throw new Error(`Retired Coding Tools tool: ${input.tool}`);
    }
    if (appsMcp.hasTool(input.tool)) {
      assertFocusedMainWindow(event, !appsMcp.isReadOnly(input.tool, input.arguments ?? {}));
      return appsMcp.callTool(input.tool, input.arguments ?? {}, {
        workspaceId: input.workspaceId,
        requestId: input.requestId,
      });
    }
    return codingTools.toolsCall(event, input);
  });
  handle("coding-tools:execution:read", async (event, input) => {
    assertFocusedMainWindow(event, false);
    if (!headlessHost) throw new Error("Local execution service is unavailable");
    return headlessHost.request("/api/v1/execution/read", {
      workspace_id: input.workspaceId,
      mission_id: input.missionId ?? null,
      refresh_source: false,
    });
  });
  handle("coding-tools:execution:provider", async () => {
    throw new Error("Retired legacy execution mutation: provider");
  });
  handle("coding-tools:execution:update", async () => {
    throw new Error("Retired legacy execution mutation: update");
  });

  handle("launcher:snapshot", async () => launcherSnapshotPayload(stateStore, logger));

  handle("launcher:set-language", (_event, language) => {
    const state = stateStore.update({ language: validateLanguage(language) });
    updateTrayMenu(state.language);
    return state;
  });
  handle("launcher:open-social", async (_event, target) => {
    const url = target === "github" ? GITHUB_URL : target === "x" ? X_URL : null;
    if (!url) throw new Error("Unknown social target");
    await openWebUrl(url);
    const patch = target === "github" ? { githubOpened: true } : { xOpened: true };
    return stateStore.update(patch);
  });
  handle("launcher:complete-onboarding", (_event, language, rawInteractionMode) => {
    const current = stateStore.read();
    let autoStart = current.autoStart;
    if (autoStart) {
      try { setAutostart(app, true); }
      catch (error) {
        try { autoStart = getAutostart(app).enabled === true; }
        catch { autoStart = false; }
        logger.warn("launcher.autostart_unavailable", {
          message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        });
      }
    }
    const next = stateStore.update({
      language: validateLanguage(language),
      browserInteractionMode: validateBrowserInteractionMode(rawInteractionMode),
      onboardingComplete: true,
      autoStart,
    });
    updateTrayMenu(next.language);
    logger.info("launcher.onboarding_completed", {
      language: next.language,
      browserInteractionMode: next.browserInteractionMode,
    });
    return next;
  });

  // Opens a workspace folder in the system file manager (chat list "Open in Explorer"). Only an
  // existing directory is accepted, so nothing can be launched through it.
  handle("launcher:open-folder", async (event, folder) => {
    assertFocusedMainWindow(event, false);
    if (typeof folder !== "string" || folder.length > 4096 || !path.isAbsolute(folder)) {
      throw new Error("Choose an absolute folder path");
    }
    const resolved = path.resolve(folder);
    // Off the main thread: on an offline share or a spun-down disk a sync stat froze every window.
    if (!(await fs.promises.stat(resolved).catch(() => null))?.isDirectory()) throw new Error("This folder no longer exists");
    const failure = await shell.openPath(resolved);
    if (failure) throw new Error(failure);
    return true;
  });

  // A chat attachment with no path of its own (a pasted screenshot): saved for the agent to open by
  // path (chat-attachments.cjs). Only from the focused window.
  handle("launcher:save-attachment", async (event, input) => {
    assertFocusedMainWindow(event, false);
    return { path: await saveChatAttachment(path.join(app.getPath("userData"), "chat-attachments"), input) };
  });

  // An attached image's thumbnail in a sent message, as Claude Code shows one (chat-attachments.cjs:
  // an image file up to 20 MB, read only).
  handle("launcher:attachment-preview", async (event, file) => {
    assertFocusedMainWindow(event, false);
    return readImagePreview(file);
  });

  // Shows an attached file in the system file manager (its card in the chat box). Only an existing
  // file is accepted, and it is only selected in its folder, never opened or run.
  handle("launcher:reveal-file", async (event, file) => {
    assertFocusedMainWindow(event, false);
    if (typeof file !== "string" || file.length > 4096 || !path.isAbsolute(file)) throw new Error("Choose an absolute file path");
    const resolved = path.resolve(file);
    if (!(await fs.promises.stat(resolved).catch(() => null))?.isFile()) throw new Error("This file no longer exists");
    shell.showItemInFolder(resolved);
    return true;
  });

  // The chat's project picker ("+ New project"): the system folder dialog, over the main window.
  // It only returns the chosen path; registering it as a workspace still asks for confirmation.
  handle("launcher:choose-folder", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    const picked = await dialog.showOpenDialog(mainWindow, { title: "Add a project", properties: ["openDirectory"] });
    return picked.canceled || !picked.filePaths[0] ? null : picked.filePaths[0];
  });

  // The chat list's project card shows a project's git remote as "owner/repo" (read-only; the
  // remote URL itself, which can hold credentials, never leaves the main process).
  handle("launcher:project-remote", async (event, folder) => {
    assertFocusedMainWindow(event, false);
    return readRemote(folder);
  });
  handle("launcher:project-branch", async (event, folder) => {
    assertFocusedMainWindow(event, false);
    return readBranch(folder);
  });
  // What each project's folder is in git (a repository, a worktree of one, a folder inside one,
  // not git at all, or gone), for the chat list's project labels. Read-only.
  handle("launcher:project-git", async (event, folder) => {
    assertFocusedMainWindow(event, false);
    return readGitInfo(folder);
  });

  // "Open in new window" for a Mission chat. Only the main window sends content; the chat
  // window itself is a script-free viewer with no preload (see chat-windows.cjs).
  let chatWindows = null;
  handle("launcher:chat-window", async (event, input) => {
    assertFocusedMainWindow(event, false);
    chatWindows ||= createChatWindows({ BrowserWindow, logger });
    return chatWindows.show(input);
  });

  handle("launcher:open-external", async (_event, url) => {
    if (!ALLOWED_EXTERNAL_URLS.has(url)) throw new Error("External URL is not allowlisted");
    await openWebUrl(url);
    return true;
  });

  handle("launcher:managed-components-snapshot", (event) => {
    assertFocusedMainWindow(event, false);
    if (!externalServicesController) throw new Error("Managed components controller is unavailable");
    return externalServicesController.managedComponentsSnapshot();
  });
  handle("launcher:managed-component-install", async (event, serviceId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("Managed components controller is unavailable");
    return externalServicesController.installManagedComponent(serviceId);
  });
  handle("launcher:managed-component-repair", async (event, serviceId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("Managed components controller is unavailable");
    return externalServicesController.repairManagedComponent(serviceId);
  });
  handle("launcher:managed-component-credential", async (event, serviceId, key, value) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("Managed components controller is unavailable");
    return externalServicesController.setManagedComponentCredential(serviceId, key, value);
  });
  handle("launcher:external-services-snapshot", (event) => {
    assertFocusedMainWindow(event, false);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    return externalServicesController.snapshot();
  });
  handle("launcher:external-service-configure", async (event, serviceId, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    const service = externalServicesController.configure(serviceId, input);
    // The change is saved off the main thread; one that could not be saved still fails here.
    await externalServicesController.saved?.();
    return service;
  });
  handle("launcher:external-service-inspect", (event, serviceId) => {
    assertFocusedMainWindow(event, false);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    return externalServicesController.inspect(serviceId);
  });
  handle("launcher:external-service-start", async (event, serviceId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    return externalServicesController.start(serviceId);
  });
  handle("launcher:external-service-stop", async (event, serviceId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    return externalServicesController.stop(serviceId);
  });
  handle("launcher:external-service-restart", async (event, serviceId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    return externalServicesController.restart(serviceId);
  });
  handle("launcher:managed-bootstrap-snapshot", (event) => {
    assertFocusedMainWindow(event, false);
    if (!managedBootstrapController) throw new Error("Managed bootstrap controller is unavailable");
    return managedBootstrapController.getSnapshot();
  });
  handle("launcher:managed-bootstrap-reconcile", async (event, input = {}) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!managedBootstrapController) throw new Error("Managed bootstrap controller is unavailable");
    return managedBootstrapController.reconcile({
      reason: typeof input?.reason === "string" ? input.reason : "manual",
      componentIds: Array.isArray(input?.componentIds) ? input.componentIds : null,
    });
  });

  handle("launcher:upstream-tools-snapshot", (event) => {
    assertFocusedMainWindow(event, false);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.snapshot();
  });
  handle("launcher:upstream-tool-inspect", (event, toolId) => {
    assertFocusedMainWindow(event, false);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.inspect(toolId);
  });
  handle("launcher:upstream-tool-endpoint", async (event, toolId, endpoint) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.setEndpoint(toolId, endpoint);
  });
  handle("launcher:upstream-tool-start", async (event, toolId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.start(toolId);
  });
  handle("launcher:upstream-tool-stop", async (event, toolId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.stop(toolId);
  });
  handle("launcher:upstream-tool-restart", async (event, toolId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.restart(toolId);
  });
  handle("launcher:upstream-tool-open-embedded", (event, toolId, section) => {
    assertFocusedMainWindow(event, false);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.openEmbeddedTool(toolId, section);
  });
  handle("launcher:upstream-tool-open-external", async (event, toolId, section) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!upstreamToolController) throw new Error("Upstream tool controller is unavailable");
    return upstreamToolController.openExternalTool(toolId, section);
  });
  handle("launcher:upstream-tool-act", async (event, input = {}) => {
    const toolId = String(input.toolId || "").trim();
    if (["paseo", "anneal", "codex-router", "commandcode-proxy"].includes(toolId)) {
      throw new Error(`Retired upstream integration: ${toolId}`);
    }
    await assertFocusedMainWindowSettled(event, true);
    if (!externalServicesController) throw new Error("External services controller is unavailable");
    const config = externalServicesController.upstreamConfiguration(toolId);
    const annealConnection = toolId === "anneal" ? externalServicesController.loopbackRequest("anneal") : null;
    return actUpstream({
      ...input,
      toolId,
      endpoint: annealConnection?.origin || input.endpoint || config.executionEndpoint,
      credential: toolId === "anneal" ? "" : input.credential,
    });
  });
  handle("launcher:original-ui-snapshot", (event) => {
    assertFocusedMainWindow(event, false);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.snapshot();
  });
  handle("launcher:original-ui-inspect", (event, toolId) => {
    assertFocusedMainWindow(event, false);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.inspect(toolId);
  });
  handle("launcher:original-ui-start", async (event, toolId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.start(toolId);
  });
  handle("launcher:original-ui-stop", async (event, toolId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.stop(toolId);
  });
  handle("launcher:original-ui-restart", async (event, toolId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.restart(toolId);
  });
  handle("launcher:original-ui-open", (event, toolId, section) => {
    assertFocusedMainWindow(event, false);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.openEmbedded(toolId, section);
  });
  handle("launcher:original-ui-open-external", async (event, toolId, section) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.openExternalTool(toolId, section);
  });
  handle("launcher:original-ui-copy-cpa-key", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!originalUiController) throw new Error("Original UI controller is unavailable");
    return originalUiController.copyCpaManagementKey(clipboard);
  });

  handle("coding-tools:apps:list", (event) => {
    assertFocusedMainWindow(event, false);
    if (!appsHost) throw new Error("Apps host is unavailable");
    return appsHost.list();
  });
  handle("coding-tools:apps:catalog", (event) => {
    assertFocusedMainWindow(event, false);
    if (!appsHost) throw new Error("Apps host is unavailable");
    return appsHost.catalog();
  });
  handle("coding-tools:apps:call", async (event, input = {}) => {
    if (input.moduleId === "agent-orchestrator" && input.operation === "chat_autobot_permission") {
      await assertFocusedMainWindowSettled(event, true);
      const workflow = activeAoWorkflow;
      if (!workflow?.configureChatAutobot) throw new Error("Autobot Roll Out is unavailable in this desktop runtime.");
      const result = await workflow.configureChatAutobot(input.arguments, () => activeAoWorkflow === workflow);
      return { ok: true, result };
    }
    if (!appsHost) throw new Error("Apps host is unavailable");
    // The chat surface's own background calls run on load, on a timer or when a chat opens, often
    // while focus sits in an embedded view or another app; refused there, they only filled the
    // Activity log ("Click into the Coding Tools window", 22 a night) and left the archived list,
    // the agent pre-warm and the Retry automatically switch unset. Layout still needs a visible window.
    const passiveAoLayout = input.moduleId === "agent-orchestrator"
      && (["upstream_bounds", "upstream_hide", "chat_preview_show", "chat_preview_hide", "chat_preview_snapshot", "archived_chats", "chat_prewarm", "chat_draft"].includes(input.operation)
        || (["chat_auto_retry", "chat_model_judges", "chat_auto_compact", "chat_question_timeout"].includes(input.operation) && input.arguments?.enabled === undefined && input.arguments?.percent === undefined && input.arguments?.seconds === undefined && input.arguments?.meteredReviews === undefined && input.arguments?.autoReviewAll === undefined));
    // SSH hosts: only its list is a read, whatever the module's own table says. Adding a host,
    // fetching or confirming a host key and removing a host run only from the focused window. The
    // host trims the id and also takes the whole call as one object in its place, so the module and
    // the operation are read here the way the host reads them.
    const called = input.moduleId && typeof input.moduleId === "object" && !Array.isArray(input.moduleId) ? input.moduleId : input;
    const sshHostsChange = String(called.moduleId || called.handle || "").trim() === "ssh-connections" && called.operation !== "list";
    const readOnly = !sshHostsChange && appsHost.isReadOnly(input.moduleId, input.operation);
    // These two status clocks also run while minimized. Only the trusted main frame may read them.
    const backgroundRead = readOnly && input.moduleId === "agent-orchestrator"
      && ["run_status", "subagents_runs"].includes(input.operation);
    // A send typed into the window right after a stall is not refused for a focus event still on its way.
    await assertFocusedMainWindowSettled(event, !passiveAoLayout && !readOnly, backgroundRead);
    // A chat's preview is drawn at the pane's CSS bounds, scaled by the page's own zoom.
    if (input.moduleId === "agent-orchestrator" && input.operation === "chat_preview_show") {
      input = { ...input, arguments: { ...(input.arguments || {}), zoom: event.sender.getZoomFactor() } };
    }
    return appsHost.call(input.moduleId, input.operation, input.arguments || {});
  });

  handle("launcher:browser-bounds", (event, bounds) => {
    browserHost?.setBounds(validateBounds(bounds), event.sender.getZoomFactor());
    return true;
  });
  handle("launcher:browser-still", async (event) => {
    assertFocusedMainWindow(event, false);
    return browserHost ? browserHost.captureStill() : null;
  });
  handle("launcher:browser-surface-active", (_event, active) => {
    const nextActive = active === true;
    return deferUiWork(() => {
      browserHost?.setSurfaceActive(nextActive);
    }, {
      onError: (error) => logger.warn("browser.surface_active_failed", {
        message: error instanceof Error ? error.message : String(error),
      }),
    });
  });
  handle("launcher:browser-show", () => browserHost.reveal(
    stateStore.read().browserInteractionMode === "automatic",
  ));
  handle("launcher:browser-hide", () => { browserHost?.hide(); return browserHost?.snapshot(); });
  handle("launcher:browser-navigate", (_event, action) => browserHost.navigate(action));
  handle("launcher:browser-zoom", (_event, action) => browserHost.zoom(action));
  handle("launcher:browser-tab-new", (event) => {
    assertFocusedMainWindow(event, false);
    return browserHost.createUserTab();
  });
  // The address bar: any http(s) page, in a tab of the person's own.
  handle("launcher:browser-open-url", (event, url) => {
    assertFocusedMainWindow(event, false);
    return browserHost.openUrl(url);
  });
  // Browser-tab accounts. Every change needs the focused main window; status is read-only.
  handle("launcher:browser-accounts", () => {
    // Opening the accounts list reads each account's sign-in again; a change is published.
    void refreshBrowserAccountSignIns(logger);
    return browserAccountsStatus();
  });
  handle("launcher:browser-account-add", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    return addBrowserAccount({ logger, stateStore });
  });
  handle("launcher:browser-account-switch", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    return switchBrowserAccount(id, { logger, stateStore });
  });
  // OpenAI Platform's sign-in for one account, in the person's Chrome (BrowserHost.openPlatformChromeLogin),
  // where Windows signs in. The account is shown first: the sign-in joins that account's own saved session.
  // Elsewhere `inChrome: false`, and the card opens Platform in the Browser tab.
  handle("launcher:browser-account-platform-login", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    if (typeof id !== "string" || !id) throw new Error("Unknown ChatGPT account");
    await switchBrowserAccount(id, { logger, stateStore });
    if (browserAccounts.activeId() !== id || !browserHost) throw new Error("The browser account changed before the OpenAI Platform sign-in");
    if (!browserHost.externalLogin) return { inChrome: false };
    return { inChrome: true, ...(await browserHost.openPlatformChromeLogin()) };
  });
  handle("launcher:browser-account-rename", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    browserAccounts.rename(input?.id, input?.label);
    publishBrowserAccounts();
    return browserAccountsStatus();
  });
  handle("launcher:browser-account-proxy", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return setBrowserAccountProxy(input?.id, input?.profileId ?? null, { logger });
  });
  handle("launcher:browser-account-proxies-assign", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    return assignBrowserAccountProxies({ logger });
  });
  handle("launcher:browser-account-remove", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    return removeBrowserAccount(id, { logger, stateStore });
  });
  // Bulk delete (ChatGPT browser management): several accounts in one action, same focus rule.
  handle("launcher:browser-accounts-remove", async (event, ids) => {
    await assertFocusedMainWindowSettled(event, true);
    return browserAccountService.removeMany(ids, { logger, stateStore });
  });
  // Browser settings: one account's (tab limit, new sessions), every account's, and a fresh look at
  // the account in use's plan. Every change needs the focused main window.
  handle("launcher:browser-account-settings", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    browserAccounts.setAccountSettings(input?.id, {
      ...(input?.maxTabs !== undefined ? { maxTabs: input.maxTabs } : {}),
      ...(input?.acceptsNewSessions !== undefined ? { acceptsNewSessions: input.acceptsNewSessions } : {}),
    });
    publishBrowserAccounts();
    browserHost?.publishState?.(browserHost.snapshot());
    return browserAccountsStatus();
  });
  handle("launcher:browser-accounts-settings", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    browserAccounts.setSettings({
      ...(input?.newSessions !== undefined ? { newSessions: input.newSessions } : {}),
      ...(input?.keepFinishedTabsMinutes !== undefined ? { keepFinishedTabsMinutes: input.keepFinishedTabsMinutes } : {}),
    });
    publishBrowserAccounts();
    return browserAccountsStatus();
  });
  handle("launcher:browser-account-inspect", async (event, accountId = browserAccounts.activeId()) => {
    // Metadata inspection uses an offscreen page and cannot perform MCP actions.
    assertFocusedMainWindow(event, false, true);
    const partition = browserAccounts.partitionOf(accountId);
    const assertCurrent = () => {
      if ((browserHost?.interactionModeOverride ?? stateStore.read().browserInteractionMode) === "manual") {
        throw Object.assign(new Error("ChatGPT account inspection is disabled in Zero Risk mode"), { code: "manual_browser_inspection_disabled" });
      }
      if (browserAccounts.partitionOf(accountId) !== partition || quitting || shutdownInProgress) {
        throw new Error("The browser account changed during MCP setup.");
      }
    };
    assertCurrent();
    const signedIn = signedInFromCookies(await session.fromPartition(partition).cookies.get({ url: "https://chatgpt.com/" }));
    assertCurrent();
    if (!signedIn) {
      throw new Error("Sign in to this account before checking its plan.");
    }
    await routeIdleAccountPartition(partition, logger);
    assertCurrent();
    const context = await inspectChatGptAccount({ BrowserWindow, partition, assertCurrent, metadataOnly: true }).catch(error => {
      // The card shows the observer's one message; the log keeps which check stopped it (observer.failure()).
      if (typeof error?.ownershipCause === "string") logger.warn("browser_accounts.inspect_failed", { ownershipCause: error.ownershipCause });
      throw error;
    });
    assertCurrent();
    recordBrowserWorkspaceContext(partition, context);
    return browserAccountsStatus();
  });
  // Codex threads bound to ChatGPT accounts. Every change needs the focused main window.
  handle("launcher:codex-threads", () => codexThreadsStatus(logger));
  handle("launcher:codex-thread-action", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return codexThreadAction(input, logger);
  });
  handle("launcher:browser-tab-select", (_event, tabId) => browserHost.selectTab(tabId));
  handle("launcher:browser-tab-close", (_event, tabId) => browserHost.closeTab(tabId));
  handle("launcher:manual-prompt-copy", (_event, tabId) => browserHost.copyManualPrompt(tabId));
  handle("launcher:manual-prompt-sent", (_event, tabId) => browserHost.confirmManualSent(tabId));
  // `again`: the account's card after ChatGPT rejected a sign-in its session still reports (openLogin).
  handle("launcher:browser-login", async (_event, options) => {
    const browser = await browserHost.openLogin({ again: options?.again === true });
    if (browser.authenticated) {
      signInRetryWait.clear();
      const state = stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
      send("launcher:state-changed", state);
      scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "browser-login" });
    }
    return browser;
  });
  // Each handler is whole by itself: module-host-parity.test.cjs runs them one at a time.
  handle("launcher:browser-refresh-auth", async () => {
    if (stateStore.read().browserInteractionMode === "manual") return browserHost.snapshot();
    const browser = await browserHost.refreshAuthentication();
    if (browser.authenticated) {
      signInRetryWait.clear();
      const state = stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
      send("launcher:state-changed", state);
      scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "browser-refresh-auth" });
    }
    return browser;
  });
  // Setup checks the sign-in on its own while it shows "Sign in". The first look asks
  // /api/auth/session with the browser's cookies and does not navigate, so a sign-in in progress
  // in the ChatGPT view is never interrupted; only a session that is signed in is then refreshed
  // in the view. Nothing runs under a login, smoke test or turn, nor for 10 minutes after a refresh
  // that did not sign in: ChatGPT refuses a page opened again every 10 s ("too many tries").
  handle("launcher:browser-check-auth", async () => {
    // Setup asks as soon as it shows, which can be before the browser exists (handlers are registered
    // first): that failed with "Cannot read properties of null (reading 'snapshot')" on every launch.
    if (!browserHost) return null;
    const current = browserHost.snapshot();
    if (stateStore.read().browserInteractionMode === "manual" || current?.authenticated === true
      || browserHost.currentOperation?.() || browserHost.activeTraceId
      || signInRetryWait.remainingMs() > 0) return current;
    const readiness = await browserHost.authenticationReadiness().catch(() => null);
    if (readiness?.authenticated !== true) return browserHost.snapshot();
    logger.info("browser.setup_signin_detected", { recent: readiness.recent === true });
    const browser = await browserHost.refreshAuthentication().catch((error) => {
      signInRetryWait.settle(error, logger);
      throw error;
    });
    signInRetryWait.settle(browser, logger);
    if (browser.authenticated) {
      const state = stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
      send("launcher:state-changed", state);
      scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "setup-signin-check" });
    }
    return browser;
  });
  handle("launcher:browser-passkey-login", async () => {
    const browser = await browserHost.openPasskeyLogin();
    if (browser.authenticated) {
      signInRetryWait.clear();
      const state = stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
      send("launcher:state-changed", state);
      scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "browser-passkey-login" });
    }
    return browser;
  });
  handle("launcher:browser-passkey-login-continue", () => runtimeHost.continuePasskeyLogin());
  handle("launcher:browser-chrome-profile-open", () => runtimeHost.openChromeProfileConnector());
  handle("launcher:browser-chrome-profile-cancel", () => runtimeHost.cancelChromeProfileLogin());
  handle("launcher:browser-chrome-connector-folder", async () => {
    const folder = await runtimeHost.prepareChromeProfileConnector();
    const error = await shell.openPath(folder);
    if (error) throw new Error("Could not open the Chrome connector folder");
    return true;
  });
  handle("launcher:browser-logout", async () => {
    const browser = await browserHost.logout();
    const state = stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
    send("launcher:state-changed", state);
    return { browser, state };
  });
  handle("launcher:chatgpt-desktop-status", async () => {
    const host = getChatGptDesktop(logger);
    await host.ready;
    return host.status();
  });
  handle("launcher:chatgpt-desktop-open", async (event, slotId) => {
    await assertFocusedMainWindowSettled(event, true);
    const host = getChatGptDesktop(logger);
    await host.ready;
    return host.open(slotId);
  });
  handle("launcher:chatgpt-desktop-new-sign-in", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    const host = getChatGptDesktop(logger);
    await host.ready;
    return host.newSignIn();
  });
  handle("launcher:chatgpt-desktop-clear", async (event, expectedSlotId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (typeof expectedSlotId !== "string" || !expectedSlotId.trim()) {
      throw new Error("Confirm the ChatGPT desktop account to clear");
    }
    const host = getChatGptDesktop(logger);
    await host.ready;
    return host.clearActive(expectedSlotId);
  });
  handle("launcher:chatgpt-desktop-stop", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    const host = getChatGptDesktop(logger);
    await host.ready;
    return host.stop();
  });
  // The user's own ChatGPT desktop app, shown in the ChatGPT Desktop page's preview panel. Its
  // window is a capture of another app, so only the trusted, visible main window may read it.
  handle("launcher:chatgpt-desktop-local-preview", async (event) => {
    assertFocusedMainWindow(event, false);
    return getChatGptDesktop(logger).localPreview();
  });
  // Types the panel's message into that app and sends it. Only the user's click or Enter in the
  // focused main window gets here; focus returns to Coding Tools afterwards.
  handle("launcher:chatgpt-desktop-local-send", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!input || typeof input !== "object" || Object.keys(input).some((key) => key !== "text")) {
      throw new Error("A ChatGPT message needs only its text");
    }
    const native = mainWindow.getNativeWindowHandle();
    const returnTo = Number(native.length >= 8 ? native.readBigUInt64LE(0) : native.readUInt32LE(0));
    return getChatGptDesktop(logger).localSend(input.text, { returnTo });
  });
  handle("launcher:chatgpt-desktop-surface-active", (_event, active) => {
    getChatGptDesktop(logger).setSurfaceActive(active === true);
    return true;
  });

  // Register's page has no launcher preload; only the launcher's own frame controls its host.
  const registerFor = (event, write = false, hidden = false) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
      || event.senderFrame !== event.sender.mainFrame) throw new Error("Register controls require the main launcher frame");
    if (!hidden) assertFocusedMainWindow(event, write);
    return getRegisterHost(logger);
  };
  handle("launcher:register-status", (event) => registerFor(event).status());
  handle("launcher:register-configure", (event, projectRoot) => registerFor(event, true).configure(projectRoot));
  handle("launcher:register-start", (event) => registerFor(event, true).start());
  handle("launcher:register-stop", (event) => registerFor(event, true).stop());
  handle("launcher:register-reload", (event) => registerFor(event, true).reload());
  handle("launcher:register-surface-active", (event, active) => registerFor(event, false, active !== true).setSurfaceActive(active === true));
  handle("launcher:register-bounds", (event, bounds) => {
    const host = registerFor(event);
    const rect = validateBounds(bounds);
    const zoom = event.sender.getZoomFactor();
    host.setBounds({
      x: Math.round(rect.x * zoom), y: Math.round(rect.y * zoom),
      width: Math.round(rect.width * zoom), height: Math.round(rect.height * zoom),
    });
    return true;
  });

  // Runtime -> Email. Reads require the trusted main renderer; mutations require it focused.
  handle("launcher:email-status", (event) => {
    assertFocusedMainWindow(event, false);
    return getEmailHost(logger).currentStatus();
  });
  handle("launcher:email-connect", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return getEmailHost(logger).connect(input);
  });
  handle("launcher:email-disconnect", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    return getEmailHost(logger).disconnect();
  });
  handle("launcher:email-mailboxes", (event, input) => {
    assertFocusedMainWindow(event, false);
    return getEmailHost(logger).listMailboxes(input);
  });
  handle("launcher:email-messages", (event, input) => {
    assertFocusedMainWindow(event, false);
    return getEmailHost(logger).listMessages(input);
  });
  handle("launcher:email-message", (event, input) => {
    assertFocusedMainWindow(event, false);
    return getEmailHost(logger).getMessage(input);
  });
  handle("launcher:email-create-address", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return getEmailHost(logger).createAddress(input);
  });
  handle("launcher:email-delete-message", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return getEmailHost(logger).deleteMessage(input);
  });
  handle("launcher:email-clear-inbox", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return getEmailHost(logger).clearInbox(input);
  });
  handle("launcher:email-remove-mailbox", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    return getEmailHost(logger).removeMailbox(input);
  });
  installKeysmithIpc({
    handle,
    assertFocusedMainWindow,
    dialog,
    mainWindow: () => mainWindow,
    scriptPath: app.isPackaged
      ? path.join(process.resourcesPath, "codex-keysmith", "codex-instruct-v0.6.0.py")
      : path.join(__dirname, "..", "assets", "keysmith", "codex-instruct-v0.6.0.py"),
    pythonExecutable: process.platform === "win32" ? "py" : "python3",
    codexDir: LAUNCHER_PROFILE.codexHome,
  });
  handle("launcher:chatgpt-desktop-bounds", (event, bounds) => {
    const rect = validateBounds(bounds);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) return false;
    // Renderer CSS pixels -> window DIPs -> physical screen pixels for the Win32 helper.
    const zoom = event.sender.getZoomFactor();
    const content = window.getContentBounds();
    const dip = {
      x: Math.round(content.x + rect.x * zoom),
      y: Math.round(content.y + rect.y * zoom),
      width: Math.round(rect.width * zoom),
      height: Math.round(rect.height * zoom),
    };
    getChatGptDesktop(logger).setBounds(process.platform === "win32" ? screen.dipToScreenRect(window, dip) : dip);
    return true;
  });
  handle("launcher:session-reminder-dismiss", () => {
    const state = stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
    send("launcher:state-changed", state);
    return state;
  });
  handle("launcher:browser-smoke", async () => {
    if (stateStore.read().browserInteractionMode === "manual") {
      throw new Error("Browser smoke testing is disabled in Zero Risk mode");
    }
    const result = await browserHost.smokeTest();
    stateStore.update({ browserSmokePassed: true, browserSmokeVersion: app.getVersion() });
    smokePassedThisSession = true;
    return result;
  });
  const performMcpVerification = async (event) => {
    const operationName = "mcp-verification";
    const activeTraceId = browserHost.activeTraceId;
    logger.info("mcp.verification_requested", {
      activeTraceId,
      launcherFocused: mainWindow?.isFocused() === true,
      rendererFocused: event?.sender?.isFocused?.() === true,
    });
    if (activeTraceId) {
      const report = {
        ok: false,
        checks: [{
          id: "connector",
          status: "error",
          message: "Finish the active Codex task before verifying the ChatGPT connector",
          detail: `Active browser turn: ${activeTraceId}`,
        }],
      };
      const state = stateStore.update({ mcpSetupComplete: false });
      send("launcher:state-changed", state);
      publishOperation({ name: operationName, status: "failed", message: report.checks[0].message });
      return report;
    }
    publishOperation({ name: operationName, status: "running", message: "Checking local runtime" });
    const report = IS_DEV_PROFILE ? await runtimeHost.devDoctor() : await runtimeHost.doctor();
    if (!report.ok) {
      const message = report.checks
        .filter((check) => check.status === "error")
        .map((check) => check.message)
        .filter(Boolean)
        .join("; ") || "The local MCP runtime is not healthy";
      const state = stateStore.update({ mcpSetupComplete: false });
      send("launcher:state-changed", state);
      publishOperation({ name: operationName, status: "failed", message });
      return report;
    }
    if (stateStore.read().browserInteractionMode === "manual") {
      const state = stateStore.update({ mcpSetupComplete: true });
      send("launcher:state-changed", state);
      const successMessage = "Local Zero Risk runtime is healthy; connector selection remains a manual turn step";
      publishOperation({ name: operationName, status: "completed", message: successMessage });
      return {
        ...report,
        checks: [
          ...report.checks.filter((check) => check.id !== "connector"),
          {
            id: "connector",
            status: "warning",
            message: `Select ChatGPT connector ${JSON.stringify(runtimeHost.mcpConnectorName())} manually for every Zero Risk turn`,
          },
        ],
      };
    }
    try {
      publishOperation({ name: operationName, status: "running", message: "Checking ChatGPT connector" });
      await browserHost.verifyConnector(runtimeHost.mcpConnectorName());
      const state = stateStore.update({ mcpSetupComplete: true });
      send("launcher:state-changed", state);
      const successMessage = IS_DEV_PROFILE
        ? "DEV harness and connector verified"
        : "Runtime and connector verified";
      publishOperation({ name: operationName, status: "completed", message: successMessage });
      return {
        ...report,
        checks: report.checks.map((check) => check.id === "connector"
          ? {
              id: "connector",
              status: "ok",
              message: `ChatGPT connector ${JSON.stringify(runtimeHost.mcpConnectorName())} is available`,
            }
          : check),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const state = stateStore.update({ mcpSetupComplete: false });
      send("launcher:state-changed", state);
      publishOperation({ name: operationName, status: "failed", message });
      return {
        ...report,
        ok: false,
        checks: [
          ...report.checks.filter((check) => check.id !== "connector"),
          { id: "connector", status: "error", message },
        ],
      };
    }
  };
  verifyMcpConnection = (event) => {
    if (mcpVerificationInFlight) return mcpVerificationInFlight;
    const work = performMcpVerification(event).catch(error => {
      const state = stateStore.update({ mcpSetupComplete: false });
      send("launcher:state-changed", state);
      publishOperation({ name: "mcp-verification", status: "failed", message: error instanceof Error ? error.message : String(error) });
      return { ok: false };
    }).finally(() => { if (mcpVerificationInFlight === work) mcpVerificationInFlight = null; });
    mcpVerificationInFlight = work;
    return work;
  };
  handle("launcher:mcp-verify", event => verifyMcpConnection(event));
  if (!mcpConnectorCommand) mcpConnectorCommand = createMcpConnectorCommand({ app, logger, run: async action => {
    if (IS_DEV_PROFILE) throw new Error("Automatic connector creation is available in the production profile only");
    await runtimeStartupInFlight;
    if (quitting || shutdownInProgress || browserAccountsStatus().switching || runtimeHost.currentOperation()) {
      throw new Error("MCP connector setup is busy");
    }
    const operationBrowser = browserHost;
    const operationPartition = operationBrowser.partition;
    await operationBrowser.ready();
    if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
      || browserAccountsStatus().switching || quitting || shutdownInProgress) {
      throw new Error("Browser account switching or shutdown is in progress");
    }
    if (action === "tunnel-settings" || action === "primary-tunnel-settings") {
      return openConfiguredTunnelSettings({ BrowserWindow, browserHost: operationBrowser, runtimeHost,
        partition: action === "primary-tunnel-settings" ? LAUNCHER_PROFILE.browserPartition : operationPartition });
    }
    if (action === "add-tunnel") {
      const accountId = browserAccounts.accountIdOfPartition(operationPartition);
      return operationBrowser.withManualOperation("MCP tunnel connection", async () => {
        publishOperation({ name: "mcp-tunnel-add", status: "running", message: "Connecting the account's MCP tunnel" });
        try {
          if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
            || browserAccountsStatus().switching || quitting || shutdownInProgress || runtimeHost.currentOperation()) {
            throw new Error("Browser account switching or shutdown is in progress");
          }
          const inputFile = path.join(CORE_HOME, "secrets", "mcp-tunnel-add.json");
          const fd = fs.openSync(inputFile, "r");
          let input, inputBytes;
          try {
            if (!fs.fstatSync(fd).isFile()) throw new Error("Invalid private tunnel input");
            const bytes = Buffer.alloc(64 * 1024 + 1);
            const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
            if (length > 64 * 1024) throw new Error("Invalid private tunnel input");
            inputBytes = bytes.subarray(0, length);
            input = JSON.parse(inputBytes.toString("utf8").replace(/^\uFEFF/, ""));
          } finally {
            fs.closeSync(fd);
          }
          if (!accountId || input?.accountId !== accountId || typeof input.label !== "string"
            || typeof input.tunnelId !== "string" || typeof input.runtimeKey !== "string") {
            throw new Error("The private tunnel input does not match the active browser account");
          }
          const extraTunnels = runtimeSupervisor.extraTunnels;
          const tunnelId = input.tunnelId.trim();
          let tunnel = extraTunnels.status().find(candidate => candidate.accountId === accountId && candidate.tunnelId === tunnelId);
          if (!tunnel) tunnel = await extraTunnels.add({ accountId, label: input.label, tunnelId, runtimeKey: input.runtimeKey });
          else if (tunnel.state !== "ready") tunnel = await extraTunnels.reconnect(tunnel.id);
          if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
            || browserAccounts.accountIdOfPartition(operationPartition) !== accountId
            || browserAccountsStatus().switching || quitting || shutdownInProgress || runtimeHost.currentOperation()) {
            throw new Error("Browser account switching or shutdown is in progress");
          }
          const ready = extraTunnels.status().find(candidate => candidate.id === tunnel?.id
            && candidate.accountId === accountId && candidate.tunnelId === tunnelId);
          if (ready?.state !== "ready") throw new Error("The account's MCP tunnel is not ready");
          const currentFd = fs.openSync(inputFile, "r");
          try {
            if (!fs.fstatSync(currentFd).isFile()) throw new Error("Invalid private tunnel input");
            const currentBytes = Buffer.alloc(64 * 1024 + 1);
            const length = fs.readSync(currentFd, currentBytes, 0, currentBytes.length, 0);
            if (!inputBytes.equals(currentBytes.subarray(0, length))) throw new Error("The private tunnel input changed");
          } finally {
            fs.closeSync(currentFd);
          }
          fs.unlinkSync(inputFile);
          publishOperation({ name: "mcp-tunnel-add", status: "completed", message: "The account's MCP tunnel is connected" });
          return { added: true };
        } catch {
          const message = "MCP tunnel connection failed. The private input was retained for retry.";
          publishOperation({ name: "mcp-tunnel-add", status: "failed", message });
          throw new Error(message);
        }
      });
    }
    publishOperation({ name: "mcp-connector-create", status: "running", message: "Creating the ChatGPT connector" });
    try {
      const extraTunnels = runtimeSupervisor?.extraTunnels;
      const accountId = browserAccounts.accountIdOfPartition(operationPartition);
      let accountTunnel = accountId ? extraTunnels?.status().find(tunnel => tunnel.accountId === accountId) : null;
      if (accountTunnel && accountTunnel.state !== "ready") {
        await extraTunnels.reconnect(accountTunnel.id);
        if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
          || browserAccountsStatus().switching || quitting || shutdownInProgress) {
          throw new Error("Browser account switching or shutdown is in progress");
        }
        accountTunnel = extraTunnels.status().find(tunnel => tunnel.id === accountTunnel.id && tunnel.accountId === accountId);
        if (accountTunnel?.state !== "ready") throw new Error("The account's MCP tunnel is not ready. Reconnect it before creating the connector.");
      }
      const assertCurrent = () => {
        if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
          || browserAccounts.accountIdOfPartition(operationPartition) !== accountId
          || browserAccountsStatus().switching || quitting || shutdownInProgress || runtimeHost.currentOperation()) {
          throw new Error("Browser account switching or shutdown is in progress");
        }
        if (accountTunnel && !extraTunnels.status().some(tunnel => tunnel.id === accountTunnel.id
          && tunnel.accountId === accountId && tunnel.tunnelId === accountTunnel.tunnelId && tunnel.state === "ready")) {
          throw new Error("The account's MCP tunnel changed or is not ready.");
        }
      };
      assertCurrent();
      const result = await createConfiguredConnector({
        app, BrowserWindow, browserHost: operationBrowser, runtimeHost, assertCurrent,
        ...(accountTunnel ? { target: { tunnelId: accountTunnel.tunnelId, partition: operationPartition } } : {}),
      });
      assertCurrent();
      if (accountTunnel) {
        await extraTunnels.setConnector(accountTunnel.id, result.href, result.binding);
        assertCurrent();
      } else {
        const state = stateStore.update({
          autoConnectExistingMcp: true,
          ...(result.created ? { mcpSetupComplete: false } : {}),
        });
        automaticMcpAttempt = null;
        send("launcher:state-changed", state);
        startCatalogVerificationMonitor({ logger, stateStore });
      }
      if (accountId) {
        const recorded = await browserAccounts.recordConnector(accountId, { bound: true });
        if (recorded) publishBrowserAccounts();
      }
      publishOperation({ name: "mcp-connector-create", status: "completed", message: result.created ? "ChatGPT connector created" : "ChatGPT connector already exists" });
      return result;
    } catch (error) {
      const failure = mcpConnectorCommandFailure(error);
      // Stopped for the person's own sign-in, logout or account removal: not a failure.
      const stopped = error?.mcpStopped === true;
      const setupCause = mcpConnectorFailureCause(error, failure);
      if (!stopped) logger.warn("mcp.connector_create_failed", { code: failure.code, ...(setupCause ? { setupCause } : {}) });
      publishOperation({ name: "mcp-connector-create", status: stopped ? "cancelled" : "failed", message: failure.message });
      throw Object.assign(new Error(failure.message), { code: failure.code });
    }
  } });
  dispatchMcpConnectorCommand();
  const connectAccountMcp = async (accountId, assertAutomaticCurrent) => {
    if (IS_DEV_PROFILE) throw new Error("Automatic connector creation is available in the production profile only");
    const partition = browserAccounts.partitionOf(accountId);
    const operationBrowser = browserHost, operationPartition = operationBrowser?.partition;
    const extraTunnels = runtimeSupervisor?.extraTunnels;
    const tunnel = extraTunnels?.status().find(entry => entry.accountId === accountId);
    const id = tunnel?.id;
    let primarySettings = null, tunnelId = tunnel?.tunnelId;
    // The saved runtime key, read once off the main thread (see currentConnectorSettings).
    let credentials;
    let requireReady = false, creating = false, connectorConfirmed = false;
    const assertCurrent = () => {
      assertAutomaticCurrent?.();
      // A chat's WebGPT model lookup (read-only, about 2 s) is not a setup: it failed this check mid-Connect.
      if (runtimeHost.setupOperation()) throw new Error("Wait for the current runtime setup to finish before connecting MCP.");
      if (!operationBrowser || operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
        || browserAccounts.partitionOf(accountId) !== partition || extraTunnels !== runtimeSupervisor?.extraTunnels
        || browserAccountsStatus().switching || quitting || shutdownInProgress) {
        throw new Error("Browser account switching or shutdown is in progress");
      }
      const operation = operationBrowser.currentOperation();
      if (!connectorConfirmed && (operationBrowser.activeTraceId || (operation && (!creating || operation !== "MCP connector creation")))) {
        throw new Error("MCP connector setup is busy");
      }
      if (tunnel ? !id || !extraTunnels.status().some(current => current.id === id && current.accountId === accountId
        && current.tunnelId === tunnelId && (!requireReady || current.state === "ready"))
        : extraTunnels?.status().some(current => current.accountId === accountId)) {
        throw new Error("The account's MCP tunnel changed or is not ready.");
      }
      if (!tunnel) {
        const current = currentConnectorSettings(runtimeHost, { credentials });
        if (current.name !== primarySettings.name || current.tunnelId !== tunnelId) {
          throw new Error("The MCP configuration changed during setup.");
        }
      }
    };
    publishOperation({ name: "mcp-connector-create", status: "running", message: "Connecting this account's MCP connector" });
    try {
      // The main tunnel is a candidate; the helper must still prove its fresh account/workspace ownership.
      if (!tunnel) {
        credentials = await connectorCredentials(runtimeHost);
        primarySettings = currentConnectorSettings(runtimeHost, { credentials });
        tunnelId = primarySettings.tunnelId;
      }
      assertCurrent();
      await runtimeStartupInFlight;
      assertCurrent();
      await operationBrowser.ready();
      assertCurrent();
      const signedIn = signedInFromCookies(await session.fromPartition(partition).cookies.get({ url: "https://chatgpt.com/" }));
      assertCurrent();
      if (!signedIn) {
        throw new Error("Sign in to this account in the Browser tab before connecting MCP.");
      }
      await routeIdleAccountPartition(partition, logger);
      assertCurrent();
      if (tunnel && tunnel.state !== "ready") {
        await extraTunnels.reconnect(id);
        assertCurrent();
      }
      requireReady = true;
      assertCurrent();
      let result;
      creating = true;
      try {
        result = await createWorkspaceConnector({ app, BrowserWindow, browserHost: operationBrowser, runtimeHost, assertCurrent,
        preserveSurface: true,
        // An automatic check runs in the background and gives the browser to a chat that needs it (forChat).
        yieldsToChats: typeof assertAutomaticCurrent === "function",
        onContext: recordBrowserWorkspaceContext,
        accountCandidates: async () => {
          const candidates = [];
          for (const entry of browserAccounts.status().accounts) {
            assertCurrent();
            const candidatePartition = browserAccounts.partitionOf(entry.id);
            const signedIn = signedInFromCookies(await session.fromPartition(candidatePartition).cookies.get({ url: "https://chatgpt.com/" }));
            assertCurrent();
            if (!signedIn || !browserAccounts.has(entry.id) || browserAccounts.partitionOf(entry.id) !== candidatePartition) continue;
            candidates.push({ id: entry.id, partition: candidatePartition,
              prepare: () => routeIdleAccountPartition(candidatePartition, logger),
              assertCurrent: () => { assertCurrent(); if (browserAccounts.partitionOf(entry.id) !== candidatePartition) throw new Error("The browser account changed during MCP setup."); },
            });
          }
          return candidates;
        },
        target: { partition, requireTunnelMatch: true, tunnelId, connectorBindings: tunnel?.connectorBindings },
        });
      } finally { creating = false; }
      if (result.connected !== true || result.binding?.tunnelId !== tunnelId) throw new Error("ChatGPT did not confirm the exact connector state.");
      // The helper has released browser admission; new work cannot undo its verified connection.
      connectorConfirmed = true;
      assertCurrent();
      if (tunnel) await extraTunnels.setConnector(id, result.href, result.binding);
      assertCurrent();
      const recorded = await browserAccounts.recordConnector(accountId, { bound: true });
      assertCurrent();
      if (recorded) publishBrowserAccounts();
      publishOperation({ name: "mcp-connector-create", status: "completed", message: "This account's MCP connector is connected" });
      return result;
    } catch (error) {
      const failure = mcpConnectorCommandFailure(error);
      // The page state a failed Personal plugins wait left (connectorPageState) goes to the log only.
      const logged = error?.pageState ? { pageState: error.pageState } : {};
      // An automatic setup that gave way (an account switch, the app left) did not fail: the account
      // keeps its connector state and the sync tries again later, with no error on screen. Neither did
      // one stopped for the person's own sign-in, logout or account removal (stopOperationFor).
      const stopped = error?.mcpStopped === true;
      if (stopped || automaticSetupGaveWay(assertAutomaticCurrent, () => browserHost !== operationBrowser || operationBrowser?.partition !== operationPartition)) {
        publishOperation({ name: "mcp-connector-create", status: "cancelled",
          message: stopped && typeof assertAutomaticCurrent !== "function" ? failure.message : "MCP connector setup will continue later" });
        throw Object.assign(new Error(failure.message), { code: failure.code, gaveWay: true, ...logged });
      }
      // The card's words can be a category ("ChatGPT verification is required…") for several steps;
      // the log keeps the setup's own (mcpConnectorFailureCause), or nothing said which step stopped.
      const setupCause = mcpConnectorFailureCause(error, failure);
      logger.warn("mcp.account_connect_failed", { automatic: typeof assertAutomaticCurrent === "function", code: failure.code,
        ...(setupCause ? { setupCause } : {}), ...logged });
      try {
        if (browserAccounts.has(accountId) && browserAccounts.partitionOf(accountId) === partition
          && await browserAccounts.recordConnector(accountId, { error: failure.message })) publishBrowserAccounts();
      } catch {}
      publishOperation({ name: "mcp-connector-create", status: "failed", message: failure.message });
      throw Object.assign(new Error(failure.message), { code: failure.code, ...logged });
    }
  };
  handle("launcher:mcp-create-connector", async (event, accountId) => {
    await assertFocusedMainWindowSettled(event, true);
    if (accountId === undefined) return mcpConnectorCommand.request("create", "settings");
    // A Connect the user asked for comes first. On 2026-11-09 a Connect for every account was refused
    // for all 22 in 8 s ("Finish the active browser or setup operation…") because the background
    // setup held the browser. Now that setup gives way at its next step, and the page's own account
    // checks end in seconds; other operations are waited for up to a minute, a Codex turn not at all.
    const release = automaticAccountMcp?.hold();
    try {
      if (browserHost) await waitForManualOperation(browserHost, MANUAL_MCP_CONNECT_WAIT_MS);
      return await connectAccountMcp(accountId);
    } finally {
      release?.();
    }
  });

  let accountMcpConfig = null;
  // Automatic MCP checks go on in the background once the person has used the app this run (their choice,
  // 2026-11-24). Until then a check ran only while the window was focused, and on 2026-11-23 no account
  // was checked all night. A copy started hidden still reads no account before it is first opened.
  let accountMcpAttended = false;
  automaticAccountMcp = createBrowserAccountMcpSync({
    logger,
    accounts: () => browserAccounts.status().accounts.map(account => ({
      ...account, partition: browserAccounts.partitionOf(account.id),
    })),
    canRun: ({ connecting = false } = {}) => {
      const state = stateStore.read();
      const operation = browserHost?.currentOperation();
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      // Genuine focus once: the window and its page (native focus alone is not the person).
      if (!accountMcpAttended && mainWindow.isFocused() && mainWindow.webContents.isFocused()) accountMcpAttended = true;
      return !IS_DEV_PROFILE && !quitting && !shutdownInProgress
        && state.autoConnectExistingMcp === true && state.coreSetupComplete === true
        && state.browserInteractionMode === "automatic" && accountMcpAttended
        // Only browser work holds it: a running turn, a chat taking the browser (which also stops a running
        // check, browser forChat), an account switch, another operation or the runtime's own setup.
        && browserHost && !browserHost.activeTraceId && !browserHost.chatStarting?.() && !browserAccountsStatus().switching
        && (!operation || (connecting && operation === "MCP connector creation"))
        && runtimeHost && !runtimeHost.setupOperation();
    },
    prepare: async () => {
      // Timers must not synchronously read configuration/credential files on the main thread.
      const config = await runtimeSupervisor.readConfigAsync();
      accountMcpConfig = config?.browserHost === "launcher" && config.mode === "full"
        && config.browserInteractionMode !== "manual"
        && await runtimeHost.mcpCredentialsConfiguredAsync(config, "automatic") ? config : null;
    },
    target: accountId => {
      if (!accountMcpConfig) return null;
      const tunnel = runtimeSupervisor?.extraTunnels?.status().find(entry => entry.accountId === accountId);
      const primary = accountMcpConfig.automaticTunnel || (!accountMcpConfig.manualTunnel ? accountMcpConfig.tunnel : null);
      const tunnelId = tunnel?.tunnelId ?? primary?.tunnelId;
      return tunnelId ? JSON.stringify([accountMcpConfig.appName, tunnelId,
        browserAccounts.status().accounts.find(entry => entry.id === accountId)?.proxyProfileId]) : null;
    },
    readCookies: partition => session.fromPartition(partition).cookies.get({ url: "https://chatgpt.com/" }),
    verifySignIn: async partition => {
      await routeIdleAccountPartition(partition, logger);
      return readChatGptAuthSession((url, options) => fetchThroughLauncherNetwork(url, options, { partition, useSessionCookies: true }),
        "https://chatgpt.com", 10_000);
    },
    connect: (accountId, current) => connectAccountMcp(accountId, () => {
      if (!current()) throw new Error("Automatic MCP setup is waiting for an idle browser and the current account.");
    }),
  });
  const syncAccountMcp = () => void automaticAccountMcp.sync().catch(error => logger.warn("browser_accounts.automatic_mcp_pending", {
    message: error instanceof Error ? error.message : String(error),
  }));
  mainWindow.on("focus", syncAccountMcp);
  const accountMcpTimer = setInterval(syncAccountMcp, 60_000);
  accountMcpTimer.unref?.();
  mainWindow.once("closed", () => clearInterval(accountMcpTimer));
  syncAccountMcp();

  handle("launcher:doctor", () => IS_DEV_PROFILE ? runtimeHost.devDoctor() : runtimeHost.doctor());
  handle("launcher:cancel-turns", () => {
    if (IS_DEV_PROFILE) throw new Error("DEV chat turns are owned by the repository CLI process");
    return runtimeHost.cancelActiveTurns();
  });
  handle("launcher:uninstall-integration", async () => {
    if (IS_DEV_PROFILE) throw new Error("DEV profile has no Codex integration to remove");
    const copy = nativeCopyFor(stateStore.read().language);
    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      buttons: [copy.cancel, copy.remove],
      defaultId: 0,
      cancelId: 0,
      title: copy.removeTitle,
      message: copy.removeMessage,
      detail: copy.removeDetail,
      noLink: true,
    });
    if (confirmation.response !== 1) return { cancelled: true };
    // Removal sticks even if the runtime can't stop cleanly (Codex turns in flight): the route was
    // put back already, and with the switch off nothing reconnects it.
    send("launcher:state-changed", stateStore.update({ codexRoute: false }));
    try {
      await runtimeHost.uninstallIntegration();
    } finally {
      // Never let re-publishing the descriptor replace the removal's own result or error.
      try { await browserHost.writeDescriptor(); } catch (error) {
        logger.warn("browser.descriptor_write_failed", { message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      }
    }
    const state = stateStore.update({
      coreSetupComplete: false,
      codexCatalogVerified: false,
      mcpSetupComplete: false,
      mcpRuntimeInstalled: false,
      mcpGuideStep: 0,
      codexRestartRequired: true,
      browserInteractionMode: "automatic",
      experimentalBiggerContext: false,
      zeroRiskProEnabled: false,
    });
    send("launcher:state-changed", state);
    stopCatalogVerificationMonitor();
    return { cancelled: false, state };
  });
  // Settings → "Use Coding Tools in Codex". The choice is saved first, so even if restoring or
  // reconnecting the route fails now, no later setup or reconnect goes against it.
  handle("launcher:set-codex-route", async (event, enabled) => {
    await assertFocusedMainWindowSettled(event, true);
    if (IS_DEV_PROFILE) throw new Error("DEV profile has no Codex route");
    if (typeof enabled !== "boolean") throw new Error("Choose on or off");
    const state = stateStore.update({ codexRoute: enabled });
    send("launcher:state-changed", state);
    // A switch flipped while another launcher operation runs (seen: during Remove Codex
    // integration) waits for it instead of failing with "Another launcher operation is active".
    await waitForRuntimeHostIdle(120_000);
    const route = runtimeHost?.runtimeConfigSnapshot().configured
      ? await runtimeHost.setCodexRoute(enabled)
      : { changed: false, setupRequired: enabled, codexRestartRequired: false };
    logger.info("codex_route.set", { enabled, changed: route.changed === true, setupRequired: route.setupRequired === true });
    return { state, route: { changed: route.changed === true, setupRequired: route.setupRequired === true, codexRestartRequired: route.codexRestartRequired === true } };
  });
  handle("launcher:refresh-part", async (_event, part) => refreshPart(String(part || ""), logger));
  handle("launcher:setup-core", async () => {
    const setupState = stateStore.read();
    if (setupState.browserInteractionMode === "automatic") {
      const browser = await browserHost.probeAuthentication();
      if (!browser.authenticated) {
        throw new Error(
          IS_DEV_PROFILE
            ? "Sign in to the isolated DEV ChatGPT profile before configuring the harness"
            : "Sign in to ChatGPT before installing the Codex integration",
        );
      }
    }
    if (setupState.browserInteractionMode === "automatic"
      && !setupState.coreSetupComplete
      && !(smokePassedThisSession || smokePassedForCurrentVersion(setupState))) {
      throw new Error(
        IS_DEV_PROFILE
          ? "Run the browser smoke test before configuring the DEV harness"
          : "Run the browser smoke test before installing the Codex integration",
      );
    }
    // "Install models" is the explicit install into Codex: it opts back in to Codex's route.
    if (!IS_DEV_PROFILE && setupState.codexRoute === false) stateStore.update({ codexRoute: true });
    const result = IS_DEV_PROFILE ? await runtimeHost.setupDevCore() : await runtimeHost.setupCore();
    // The models just installed are the shown account's plan's (its capability check recorded it).
    bridgePlanKey = browserAccountPlanKey(browserAccounts.activeId());
    stateStore.update({
      coreSetupComplete: true,
      codexCatalogVerified: IS_DEV_PROFILE ? true : false,
      codexRestartRequired: IS_DEV_PROFILE ? false : true,
      zeroRiskProEnabled: runtimeHost.runtimeConfigSnapshot().config?.zeroRiskProEnabled === true,
      ...(result.mode === "full" ? {
        mcpRuntimeInstalled: true,
        mcpSetupComplete: false,
        mcpGuideStep: 2,
      } : {
        mcpSetupComplete: false,
        mcpRuntimeInstalled: false,
        mcpGuideStep: 0,
      }),
    });
    await browserHost.returnToIdle().catch((error) => {
      logger.warn("browser.idle_cleanup_failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
    if (!IS_DEV_PROFILE) startCatalogVerificationMonitor({ logger, stateStore });
    return { ok: true, stdout: result.stdout, restartRequired: !IS_DEV_PROFILE };
  });
  handle("launcher:setup-mcp", async (_event, input) => {
    const currentMode = stateStore.read().browserInteractionMode;
    const interactionMode = input?.interactionMode === undefined
      ? currentMode
      : validateBrowserInteractionMode(input.interactionMode);
    const interactionModeChange = interactionMode !== currentMode;
    const setup = IS_DEV_PROFILE
      ? runtimeHost.setupDevMcp.bind(runtimeHost)
      : runtimeHost.setupMcp.bind(runtimeHost);
    const runSetup = afterRuntimeReady => setup({
      tunnelId: typeof input?.tunnelId === "string" ? input.tunnelId.trim() : "",
      runtimeKey: typeof input?.runtimeKey === "string" ? input.runtimeKey : "",
      replace: input?.replace === true,
      interactionMode,
    }, afterRuntimeReady);
    if (!interactionModeChange && interactionMode === "automatic") await browserHost.reveal();
    const result = interactionModeChange
      ? await browserHost.withInteractionModeChange(interactionMode, runSetup)
      : await runSetup();
    const state = stateStore.update({
      browserInteractionMode: interactionMode,
      ...(interactionMode === "manual" ? { experimentalBiggerContext: false } : {}),
      zeroRiskProEnabled: runtimeHost.runtimeConfigSnapshot().config?.zeroRiskProEnabled === true,
      coreSetupComplete: true,
      codexCatalogVerified: IS_DEV_PROFILE,
      mcpRuntimeInstalled: true,
      mcpSetupComplete: false,
      mcpGuideStep: 2,
      codexRestartRequired: IS_DEV_PROFILE ? false : true,
    });
    send("launcher:state-changed", state);
    if (interactionModeChange) send("launcher:browser-state", browserHost.snapshot());
    if (!IS_DEV_PROFILE) startCatalogVerificationMonitor({ logger, stateStore });
    return { ok: true, stdout: result.stdout };
  });
  // Extra MCP tunnels, one per further ChatGPT account. Status is read-only; changes need the focused window.
  handle("launcher:mcp-tunnels", () => runtimeSupervisor?.extraTunnels.status() ?? []);
  handle("launcher:mcp-tunnel-add", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    if (IS_DEV_PROFILE) throw new Error("Extra MCP tunnels are available in the production profile only");
    const accountId = typeof input?.accountId === "string" && input.accountId ? input.accountId : null;
    if (accountId) browserAccounts.partitionOf(accountId); // throws for an unknown account
    publishOperation({ name: "mcp-tunnel-add", status: "running", message: "Connecting the tunnel" });
    try {
      const tunnel = await runtimeSupervisor.extraTunnels.add({
        label: input?.label,
        tunnelId: input?.tunnelId,
        runtimeKey: input?.runtimeKey,
        accountId,
      });
      publishOperation({ name: "mcp-tunnel-add", status: "completed", message: `${tunnel.label} is connected` });
      return tunnel;
    } catch (error) {
      publishOperation({ name: "mcp-tunnel-add", status: "failed", message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  });
  handle("launcher:mcp-tunnel-remove", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    return runtimeSupervisor.extraTunnels.remove(id);
  });
  handle("launcher:mcp-tunnel-reconnect", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    if (IS_DEV_PROFILE) throw new Error("Extra MCP tunnels are available in the production profile only");
    const supervisor = runtimeSupervisor, host = runtimeHost, extraTunnels = supervisor?.extraTunnels;
    const tunnel = typeof id === "string" && /^[a-f0-9]{8}$/.test(id)
      ? extraTunnels?.status().find(candidate => candidate.id === id) : null;
    if (!tunnel) throw new Error("That tunnel is not configured.");
    const saved = host.runtimeConfigSnapshot(), mode = saved.config?.browserInteractionMode ?? "automatic";
    if (!saved.configured || saved.owner !== "launcher" || saved.mode !== "full" || !saved.config?.tunnel
      || !host.mcpCredentialsConfigured(mode)) throw new Error("Start the MCP runtime before reconnecting a tunnel.");
    const { accountId, tunnelId } = tunnel;
    const partition = accountId ? browserAccounts.partitionOf(accountId) : null;
    const operationBrowser = browserHost, operationPartition = operationBrowser?.partition;
    const assertCurrent = () => {
      if (quitting || shutdownInProgress || supervisor !== runtimeSupervisor || host !== runtimeHost
        || extraTunnels !== supervisor.extraTunnels || browserHost !== operationBrowser || browserHost?.partition !== operationPartition
        || browserAccountsStatus().switching || (accountId && browserAccounts.partitionOf(accountId) !== partition)
        || !extraTunnels.status().some(current => current.id === id && current.accountId === accountId && current.tunnelId === tunnelId)) {
        throw new Error("The account's MCP tunnel changed during reconnect.");
      }
      const current = host.runtimeConfigSnapshot();
      // Managed startup may migrate its version, name and credential paths, never this tunnel/mode.
      if (!current.configured || current.owner !== "launcher" || current.mode !== "full"
        || (current.config?.browserInteractionMode ?? "automatic") !== mode
        || current.config?.tunnel?.tunnelId !== saved.config.tunnel.tunnelId
        || stateStore.read().browserInteractionMode !== mode || !host.mcpCredentialsConfigured(mode)) {
        throw new Error("The MCP configuration changed during reconnect.");
      }
      return current.config;
    };
    assertCurrent();
    const previousOperation = lastOperation;
    // The startup count, not the promise: a joined startup is null here once it settles.
    let startups = runtimeStartups;
    await runtimeStartupInFlight;
    if (lastOperation !== previousOperation && lastOperation?.name === "runtime-start" && lastOperation.status === "failed") {
      throw new Error(lastOperation.message);
    }
    let config = assertCurrent();
    let health = await supervisor.ownedRuntimeCheck(config);
    assertCurrent();
    const primaryFailures = ["tunnel_missing", "tunnel_health", "tunnel_unobserved"];
    if (runtimeStartups !== startups || !extraTunnels.config || host.managedRuntimeUpgradeRequired()
      || (!health.ready && !primaryFailures.includes(health.failed))) {
      if (runtimeStartups === startups) {
        if (host.currentOperation() || operationBrowser?.currentOperation() || operationBrowser?.activeTraceId) {
          throw new Error("Wait for the active browser or runtime operation before reconnecting a tunnel.");
        }
        trackRuntimeStartup(startManagedRuntime({ logger, stateStore,
          startupAuthenticationRefresh: Promise.resolve(operationBrowser?.snapshot()) }));
      }
      startups = runtimeStartups;
      await runtimeStartupInFlight;
      if (lastOperation !== previousOperation && lastOperation?.name === "runtime-start" && lastOperation.status === "failed") {
        throw new Error(lastOperation.message);
      }
      config = assertCurrent();
      health = await supervisor.ownedRuntimeCheck(config);
      assertCurrent();
    }
    if (runtimeStartups !== startups || host.currentOperation()) throw new Error("Runtime setup changed during reconnect. Retry when it finishes.");
    if (!extraTunnels.config || host.managedRuntimeUpgradeRequired() || (!health.ready && !primaryFailures.includes(health.failed))) {
      throw new Error((lastOperation?.name === "runtime-start" && lastOperation.status === "failed" ? lastOperation.message : supervisor.readState()?.detail)
        || "The MCP runtime did not become ready. Check Setup before reconnecting this tunnel.");
    }
    assertFocusedMainWindow(event, true);
    return extraTunnels.reconnect(id);
  });
  handle("launcher:mcp-tunnel-settings", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!event.sender.mainFrame || event.senderFrame !== event.sender.mainFrame) throw new Error("Platform settings require the main launcher frame");
    if (IS_DEV_PROFILE) throw new Error("Extra MCP tunnels are available in the production profile only");
    if (typeof id !== "string" || !/^[a-f0-9]{8}$/.test(id)) throw new Error("That tunnel is not configured.");
    const extraTunnels = runtimeSupervisor?.extraTunnels;
    const tunnel = extraTunnels?.status().find(candidate => candidate.id === id);
    if (!tunnel) throw new Error("That tunnel is not configured.");
    if (!tunnel.accountId) throw new Error("Choose the ChatGPT account this tunnel belongs to first.");
    const accountId = tunnel.accountId, tunnelId = tunnel.tunnelId;
    const partition = browserAccounts.partitionOf(accountId);
    const operationBrowser = browserHost, operationPartition = operationBrowser.partition;
    const assertCurrent = () => {
      if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
        || extraTunnels !== runtimeSupervisor?.extraTunnels || browserAccounts.partitionOf(accountId) !== partition
        || browserAccountsStatus().switching || quitting || shutdownInProgress || runtimeHost.currentOperation()) {
        throw new Error("Browser account switching or shutdown is in progress");
      }
      if (!extraTunnels.status().some(current => current.id === id && current.accountId === accountId && current.tunnelId === tunnelId)) {
        throw new Error("That tunnel's account assignment changed. Retry from More tunnels.");
      }
    };
    assertCurrent();
    await runtimeStartupInFlight;
    assertCurrent();
    await operationBrowser.ready();
    assertCurrent();
    const result = await openConfiguredTunnelSettings({ BrowserWindow, browserHost: operationBrowser, runtimeHost, partition });
    assertCurrent();
    return result;
  });
  handle("launcher:mcp-tunnel-connector", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    const tunnel = runtimeSupervisor.extraTunnels.status().find(candidate => candidate.id === id);
    if (!tunnel) throw new Error("That tunnel is not configured.");
    if (!tunnel.accountId) throw new Error("Choose the ChatGPT account this tunnel belongs to first.");
    const operationBrowser = browserHost, operationPartition = operationBrowser.partition;
    const targetPartition = browserAccounts.partitionOf(tunnel.accountId);
    const assertCurrent = () => {
      if (operationBrowser !== browserHost || operationBrowser.partition !== operationPartition
        || browserAccounts.partitionOf(tunnel.accountId) !== targetPartition || browserAccountsStatus().switching
        || quitting || shutdownInProgress || runtimeHost.currentOperation()) throw new Error("Browser account switching or shutdown is in progress");
      if (!runtimeSupervisor.extraTunnels.status().some(current => current.id === id && current.accountId === tunnel.accountId
        && current.tunnelId === tunnel.tunnelId && current.state === "ready")) throw new Error("The account's MCP tunnel changed or is not ready.");
    };
    publishOperation({ name: "mcp-connector-create", status: "running", message: `Creating the ChatGPT connector for ${tunnel.label}` });
    try {
      assertCurrent();
      const result = await createConfiguredConnector({
        app, BrowserWindow, browserHost: operationBrowser, runtimeHost, assertCurrent,
        target: { tunnelId: tunnel.tunnelId, partition: targetPartition },
      });
      assertCurrent();
      await runtimeSupervisor.extraTunnels.setConnector(id, result.href, result.binding);
      assertCurrent();
      publishOperation({ name: "mcp-connector-create", status: "completed", message: result.created ? "ChatGPT connector created" : "ChatGPT connector already exists" });
      return result;
    } catch (error) {
      const failure = mcpConnectorCommandFailure(error);
      // Stopped for the person's own sign-in, logout or account removal: not a failure.
      const stopped = error?.mcpStopped === true;
      const setupCause = mcpConnectorFailureCause(error, failure);
      if (!stopped) logger.warn("mcp.connector_create_failed", { code: failure.code, ...(setupCause ? { setupCause } : {}) });
      publishOperation({ name: "mcp-connector-create", status: stopped ? "cancelled" : "failed", message: failure.message });
      throw Object.assign(new Error(failure.message), { code: failure.code });
    }
  });
  handle("launcher:set-mcp-step", (_event, step) => {
    if (!Number.isInteger(step) || step < 0 || step > 2) throw new Error("Invalid MCP guide step");
    return stateStore.update({ mcpGuideStep: step });
  });

  handle("launcher:autostart", (_event, enabled) => {
    if (IS_DEV_PROFILE) throw new Error("The isolated DEV launcher is started explicitly from the repository CLI");
    const desired = enabled === true;
    const autostart = setAutostart(app, desired);
    return {
      state: stateStore.update({ autoStart: desired }),
      ...autostart,
    };
  });
  handle("launcher:bigger-context", async (_event, enabled) => {
    const result = await runtimeHost.setBiggerContext(enabled === true);
    const state = stateStore.update({
      experimentalBiggerContext: result.enabled,
      codexCatalogVerified: IS_DEV_PROFILE ? true : false,
      codexRestartRequired: IS_DEV_PROFILE ? false : true,
    });
    send("launcher:state-changed", state);
    if (!IS_DEV_PROFILE) startCatalogVerificationMonitor({ logger, stateStore });
    return state;
  });
  handle("launcher:use-saved-chats", async (_event, enabled) => {
    if (browserHost.activeTraceId || browserHost.currentOperation()) {
      throw new Error("Finish or cancel active ChatGPT turns before changing saved chats");
    }
    // Retained tabs of the other chat kind are released on their next reuse (browser-host checks
    // the kind), so the setting needs no Codex restart.
    const result = await runtimeHost.setUseSavedChats(enabled === true);
    const state = stateStore.update({ useSavedChats: result.enabled });
    send("launcher:state-changed", state);
    return state;
  });
  handle("launcher:zero-risk-pro", async (_event, enabled) => {
    const browserOperation = browserHost.currentOperation();
    if (browserHost.activeTraceId || browserOperation) {
      throw new Error(
        browserHost.activeTraceId
          ? "Finish or cancel active ChatGPT turns before changing Zero Risk model profiles"
          : `Finish ${browserOperation} before changing Zero Risk model profiles`,
      );
    }
    const result = await runtimeHost.setZeroRiskPro(enabled === true);
    const state = stateStore.update({
      zeroRiskProEnabled: result.enabled,
      codexCatalogVerified: IS_DEV_PROFILE,
      codexRestartRequired: !IS_DEV_PROFILE,
    });
    send("launcher:state-changed", state);
    if (!IS_DEV_PROFILE) startCatalogVerificationMonitor({ logger, stateStore });
    return state;
  });
  handle("launcher:browser-interaction-mode", async (_event, rawMode) => {
    const mode = validateBrowserInteractionMode(rawMode);
    const current = stateStore.read();
    if (current.browserInteractionMode === mode) {
      return { state: current, credentialsRequired: false, targetMode: mode };
    }
    const browserOperation = browserHost.currentOperation();
    if (browserHost.activeTraceId || browserOperation) {
      throw new Error(
        browserHost.activeTraceId
          ? "Finish or cancel active ChatGPT turns before changing browser interaction mode"
          : `Finish ${browserOperation} before changing browser interaction mode`,
      );
    }
    if (!runtimeHost.mcpCredentialsConfigured(mode)) {
      return { state: current, credentialsRequired: true, targetMode: mode };
    }
    const result = await browserHost.withInteractionModeChange(
      mode,
      afterRuntimeReady => runtimeHost.setBrowserInteractionMode(mode, afterRuntimeReady),
    );
    const state = stateStore.update({
      browserInteractionMode: mode,
      ...(mode === "manual" ? { experimentalBiggerContext: false } : {}),
      ...(result.configured ? {
        codexCatalogVerified: IS_DEV_PROFILE,
        codexRestartRequired: !IS_DEV_PROFILE,
      } : {}),
    });
    send("launcher:state-changed", state);
    send("launcher:browser-state", browserHost.snapshot());
    if (!IS_DEV_PROFILE && result.configured) startCatalogVerificationMonitor({ logger, stateStore });
    return { state, credentialsRequired: false, targetMode: mode };
  });
  // Runtime > RTK: whether rtk is installed and on, its savings, and installing it (winget).
  handle("rtk:status", async () => (await rtk.status()) ?? { enabled: false, installed: false, path: null, version: null });
  handle("rtk:gain", async () => (await rtk.gain()) ?? { available: false });
  handle("rtk:install", async (event) => {
    // Installing software is the person's own click in the visible app.
    await assertFocusedMainWindowSettled(event, true);
    if (!rtkService) throw new Error("RTK is unavailable in this build");
    return rtk.install();
  });
  // Connections > App plugins: versions installed and on GitHub; an update is the person's own click.
  handle("launcher:app-plugins", async (event, refresh) => {
    assertFocusedMainWindow(event, false);
    if (!appPluginsService) throw new Error("App plugins are still starting");
    return appPluginsService.list({ refresh: refresh === true });
  });
  handle("launcher:app-plugin-update", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!appPluginsService) throw new Error("App plugins are still starting");
    return appPluginsService.update(String(id || ""));
  });
  handle("launcher:app-plugin-auto-update", async (event, id, enabled) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!appPluginsService) throw new Error("App plugins are still starting");
    return appPluginsService.setAutoUpdate(String(id || ""), enabled === true);
  });
  handle("launcher:app-plugins-update-all", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!appPluginsService) throw new Error("App plugins are still starting");
    return appPluginsService.updateAll();
  });
  // Plugins > MCPs: the person's own MCP servers for chat agents. Adding, changing or turning one on
  // runs its command (or reaches its address) in every new chat, so it is their own click in the
  // visible app; errors name the field, never a value (env and headers carry tokens).
  handle("mcp-servers:list", () => userMcpServers(logger).list());
  handle("mcp-servers:save", async (event, server, options) => {
    await assertFocusedMainWindowSettled(event, true);
    // "Use my GitHub CLI sign-in": the token is read here and never passes through the page.
    const input = options?.githubCliToken === true
      ? await require("./chat-mcp-servers.cjs").withGithubCliToken(server) : server;
    return savedMcpServers(userMcpServers(logger).save(input));
  });
  handle("mcp-servers:remove", async (event, id) => {
    await assertFocusedMainWindowSettled(event, true);
    return savedMcpServers(userMcpServers(logger).remove(String(id)));
  });
  handle("mcp-servers:set-enabled", async (event, id, enabled) => {
    if (enabled === true) await assertFocusedMainWindowSettled(event, true);
    return savedMcpServers(userMcpServers(logger).setEnabled(String(id), enabled === true));
  });
  // Runtime > App layout: read and edit the Coding Tools category/layer map.
  handle("launcher:app-layout", () => appLayoutStore(logger).get());
  handle("launcher:app-layout-edit", async (event, input) => {
    await assertFocusedMainWindowSettled(event, true);
    const updated = await appLayoutStore(logger).act(input);
    await appLayoutStore(logger).saved();
    return updated;
  });
  handle("launcher:app-layout-reset", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    const reset = await appLayoutStore(logger).reset();
    await appLayoutStore(logger).saved();
    return reset;
  });
  handle("launcher:set-preference", (_event, key, value) => {
    const ordinary = key === "keepRunningOnClose" || key === "showBrowserDuringTurns" || key === "autoConnectExistingMcp"
      || key === "chatAgentTools" || key === "chatAgentDesktopTools" || key === "chatAgentTerminalTools" || key === "chatAgentPreviewTools"
      || key === "confirmAgentToolRequests" || key === "rtkEnabled" || key === "chatAgentRedactSecrets" || key === "computerReviewSteps";
    if (!ordinary) throw new Error("Unknown preference");
    // Consent: auto-connecting MCP, letting chat agents see and drive the screen or run commands,
    // and dropping the dialog that confirms their tool requests or the review of each computer use
    // step, are the user's.
    if (key === "autoConnectExistingMcp" || ((key === "chatAgentDesktopTools" || key === "chatAgentTerminalTools") && value === true)
      || ((key === "confirmAgentToolRequests" || key === "computerReviewSteps") && value === false)) {
      assertFocusedMainWindow(_event, true);
    }
    const state = stateStore.update({ [key]: value === true });
    if (key === "autoConnectExistingMcp") {
      automaticMcpAttempt = null;
      send("launcher:state-changed", state);
      if (state.autoConnectExistingMcp) startCatalogVerificationMonitor({ logger, stateStore });
    }
    return state;
  });
  // What chat agents hide in the user's messages (redact_message): one kind per line; an empty
  // list goes back to the defaults. It is the user's own list, so it is set from the visible app.
  handle("launcher:set-redact-list", async (event, lines) => {
    await assertFocusedMainWindowSettled(event, true);
    if (!Array.isArray(lines) || lines.length > 100 || lines.some((line) => typeof line !== "string" || line.length > 1000)) {
      throw new Error("The list must be lines of text");
    }
    const kept = lines.map((line) => line.trim().slice(0, 200)).filter(Boolean).slice(0, 30);
    return stateStore.update({ chatAgentRedactList: kept.length ? kept : null });
  });
  handle("launcher:sidebar-state", (_event, value) => stateStore.update(validateSidebarState(value)));
  handle("launcher:logs", (_event, limit) => logger.recent(limit));
  // Activity > Action time. The renderer reports each tab it shows and how long that took.
  handle("launcher:action-time-tab", (event, input) => {
    if (!isAppWindow(event.sender)) throw new Error("Tab timings come only from the app window");
    actionTimes.tabRendered(input);
    return true;
  });
  handle("launcher:action-times", () => actionTimes.snapshot());
  handle("launcher:action-times-clear", async (event) => {
    await assertFocusedMainWindowSettled(event, true);
    actionTimes.clear();
    return actionTimes.snapshot();
  });
  handle("launcher:export-logs", async () => {
    const date = new Date().toISOString().slice(0, 10);
    const copy = nativeCopyFor(stateStore.read().language);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: copy.exportDiagnostics,
      defaultPath: path.join(app.getPath("userData"), `codex-web-gpt-diagnostics-${date}.jsonl`),
      filters: [{ name: "JSON Lines", extensions: ["jsonl"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await logger.flush();
    const recordCount = exportSanitizedLogs({
      filePath: logger.filePath,
      records: logger.filePath ? [] : logger.recent(300),
      destinationPath: result.filePath,
    });
    logger.info("launcher.logs_exported", { recordCount });
    return result.filePath;
  });
  handle("launcher:update-check", async () => {
    if (!updateController) throw new Error("Launcher updates are unavailable");
    return updateController.checkNow({ force: true });
  });
  // Settings → Updates: no patch reads them; a patch (checked in state.cjs) changes them. The answer
  // carries each setting's limits so the page shows the same ranges this side enforces.
  handle("launcher:update-settings", (_event, patch) => {
    if (patch !== undefined && patch !== null) {
      const state = stateStore.update(validateUpdateSettingsPatch(patch));
      send("launcher:state-changed", state);
    }
    return { values: resolveUpdateSettings(stateStore.read()), limits: UPDATE_SETTINGS };
  });
  // Settings → General → Accessibility: no mode reads it; a mode saves it, and this run does what it
  // can at once (turning it off after a start without the switch waits for a restart).
  handle("launcher:renderer-accessibility", async (_event, mode) => {
    if (mode !== undefined && mode !== null) {
      if (!RENDERER_ACCESSIBILITY_MODES.includes(mode)) throw new Error("Accessibility must be auto, on or off");
      send("launcher:state-changed", stateStore.update({ rendererAccessibility: mode }));
      return rendererAccessibility ? rendererAccessibility.apply() : null;
    }
    return rendererAccessibility ? rendererAccessibility.status() : null;
  });
  handle("launcher:update-automatic", async (_event, enabled) => {
    const state = stateStore.update({ automaticUpdates: enabled === true });
    send("launcher:state-changed", state);
    updateController?.stopPeriodicChecks();
    if (state.automaticUpdates && updateController) {
      updateController.startPeriodicChecks();
      void updateController.checkNow({ force: true }).catch((error) => {
        logger.warn("launcher.update_check_failed", {
          message: error instanceof Error ? error.message : String(error),
        });
      });
    }
    return state;
  });
  // An Update click goes ahead of the background connector setup, as Connect does (#1162). The setup
  // holds the browser 15-45 s per account while it works through every account, and each click in
  // that time was refused at once (0.8.104, 2026-11-10 00:02-00:03 UTC: 35 clicks, "Wait for MCP
  // connector creation to finish before quitting"). It starts no account while the install is
  // prepared, and clicks meanwhile join that attempt instead of each asking again.
  handle("launcher:update-install", async () => installAppUpdate());
  handle("launcher:window-state", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return windowStateSnapshot(window);
  });
  installWindowControlIpc();
  ipcRegistrar.markFull();
  logger.info("launcher.ipc_full_registered", {
    reason: "ready-path",
    channels: registeredIpcChannels.size,
  });
}

/**
 * Installs the newest app update: Settings -> Updates, and App plugins' Browser engine row (the
 * engine is built into the app, so a newer one comes with an app release). One attempt at a time.
 */
function installAppUpdate() {
  if (!updateController) throw new Error("Launcher updates are unavailable");
  updateInstallInFlight ??= (async () => {
    const release = automaticAccountMcp?.hold();
    updatePreparing = true;
    send("launcher:update-state", shownUpdateState());
    try {
      return await updateController.beginInstall({ beforeAppInstall: prepareBrowserForUpdate });
    } finally {
      release?.();
      updateInstallInFlight = null;
      // What the install itself says from here: installing, or available again after a refusal.
      updatePreparing = false;
      send("launcher:update-state", shownUpdateState());
    }
  })();
  return updateInstallInFlight;
}

/**
 * The update state the window shows. An Update click reads as updating at once: before anything
 * downloads, the click stops or waits for whatever holds the browser and may ask about a running
 * turn. Until then the button still read "Update to v…" and took more clicks, each joining the first
 * with nothing to show for it (the user, 2026-11-17: "it doesn't allow me to click and upgrade it").
 */
function shownUpdateState() {
  const state = updateController?.getState() ?? { status: "disabled" };
  return updatePreparing && state.status === "available" ? { ...state, status: "downloading", progress: 0 } : state;
}

// Before a whole-app install: the background connector setup is stopped (it works in hidden windows
// of its own and runs again after the update; the Update handler's hold keeps it from starting
// another account), any other browser operation gets up to a minute to finish, then a running
// ChatGPT turn is offered to stop. Whatever still holds the browser refuses the install, as before.
// The setup was waited for instead until 2026-11-17: an account whose connector creation was timing
// out held the browser for minutes, so the click waited its minute and was then refused, every time.
async function prepareBrowserForUpdate() {
  if (browserHost) {
    // One that does not stop in time is left to the wait and the refusal below.
    await Promise.resolve(browserHost.stopOperationFor?.("the app update")).catch(() => false);
    await waitForManualOperation(browserHost, MANUAL_MCP_CONNECT_WAIT_MS);
  }
  await stopBrowserTurnsForUpdate();
}

// The user clicked Update while a ChatGPT turn still runs. A turn whose chat already died keeps its
// tab running while the bridge heartbeats it, and Update was refused for hours (2026-10-28: a
// seven-hour-old turn). Ask once and cancel the turns instead of refusing; automatic installs wait.
async function stopBrowserTurnsForUpdate() {
  if (IS_DEV_PROFILE || !browserHost?.activeTraceId) return;
  const decision = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    buttons: ["Cancel", "Stop it and update"],
    defaultId: 0,
    cancelId: 0,
    title: "A ChatGPT turn is still running",
    message: "A ChatGPT turn is still running.",
    detail: "Updating stops it, and the Codex task waiting on it ends with an error.",
    noLink: true,
  });
  if (decision.response !== 1) throw new Error("Wait for ChatGPT turn to finish before updating Coding Tools");
  await runtimeHost.cancelActiveTurns();
}

/**
 * Why the app cannot close now, or null: a ChatGPT turn in the in-app browser would end with it.
 * The same check requestQuit makes first, asked before an update downloads anything.
 */
function browserCloseBlocker() {
  const operation = browserHost?.currentOperation() || (browserHost?.activeTraceId ? "ChatGPT turn" : null);
  return operation ? `Wait for ${operation} to finish before quitting Coding Tools` : null;
}

/**
 * A keep-bridge quit without a relaunch hands the restart to whoever asked for it (an installer or an
 * install script). When that never came, the app stayed closed: 19 minutes on 2026-11-02. The guard
 * (relaunch-guard.cjs) starts it again if neither an app nor an installer has turned up a few minutes
 * after this one exits. It runs on a bridge runtime's Bun, outside the install folder. Never throws.
 */
function armRelaunchGuard() {
  if (!app.isPackaged || IS_DEV_PROFILE || process.platform !== "win32") return;
  let failure = "No bridge runtime outside the install folder";
  for (const root of [launcherRuntimeRoot, runtimeSupervisor?.daemonRuntimeRoot]) {
    if (typeof root !== "string" || !root) continue;
    try {
      const guard = spawnRelaunchGuard({
        runtime: runtimeBundlePaths(root).executable, executable: process.execPath, descriptorPath: BROWSER_DESCRIPTOR_PATH,
      });
      quitLogger?.info("launcher.relaunch_guard_armed", { pid: guard.pid });
      return;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  }
  quitLogger?.warn("launcher.relaunch_guard_failed", { message: failure });
}

async function requestQuit({ keepBridge = false, relaunch = false } = {}) {
  if (shutdownInProgress || exitCommitted) {
    return { ok: false, message: "Launcher shutdown is already in progress" };
  }
  shutdownInProgress = true;
  try {
    const browserOperation = browserHost?.currentOperation() || (browserHost?.activeTraceId ? "ChatGPT turn" : null);
    if (browserOperation) {
      // A quit or update the user asked for stops the turn instead of failing: an update click
      // only showed an error toast, and the app kept running. Restarts still wait for it.
      const decision = !keepBridge && mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, {
          type: "warning",
          buttons: ["Cancel", "Quit anyway"],
          defaultId: 1,
          cancelId: 0,
          title: "A ChatGPT turn is still running",
          message: `Quit Coding Tools and stop the ${browserOperation}?`,
          detail: "ChatGPT keeps the reply in the conversation; Coding Tools stops waiting for it.",
        })
        : { response: 0 };
      if (decision.response !== 1) throw new Error(`Wait for ${browserOperation} to finish before quitting Coding Tools`);
    }
    quitting = true;
    // A startup stops at its next step once quitting is set; one stuck in a step (an upgrade waiting
    // on the browser's sign-in, a minutes-long idle wait) does not hold the quit past this.
    await Promise.race([
      Promise.allSettled([runtimeStartupInFlight, codexBridgeConnectInFlight].filter(Boolean)),
      delay(QUIT_STARTUP_WAIT_MS),
    ]);
    // A goal, /schedule, wake-up, /loop, deleted message, archive, browser-account or settings change
    // still being saved (off the main thread) lands before the app goes; a disk that hangs holds the
    // quit 5 s at most, and each file keeps the change before.
    await Promise.race([
      Promise.all([missionWorkflowRuntime?.goalsSaved(), missionWorkflowRuntime?.schedulesSaved?.(),
        missionWorkflowRuntime?.wakeupsSaved?.(), missionWorkflowRuntime?.chatEditsSaved?.(),
        browserAccounts.saved(), launcherStateStore?.saved(),
        externalServicesController?.saved?.().catch(() => undefined)]),
      new Promise((resolve) => setTimeout(resolve, 5_000).unref?.()),
    ]);
    const runtimeOperation = runtimeHost?.currentOperation();
    if (runtimeOperation) {
      throw new Error(`Wait for ${runtimeOperation} to finish before quitting Coding Tools`);
    }
    try {
      // A keep-bridge restart leaves Codex pointed at the bridge, which stays running.
      if (!keepBridge) await runtimeHost?.restoreBridgeRoute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const decision = await dialog.showMessageBox(mainWindow, {
        type: "warning",
        buttons: ["Cancel", "Quit anyway"],
        defaultId: 0,
        cancelId: 0,
        title: "Couldn't restore the Codex route",
        message: "Coding Tools couldn't restore Codex's previous model route.",
        detail: `${message}\n\nIf you quit now, Codex may point at a local bridge that isn't running.`,
      });
      if (decision.response !== 1) throw error;
      publishOperation({
        name: "launcher-quit",
        status: "warning",
        message: `Quitting without restoring the Codex route: ${message}`,
      });
    }
    // A CPA switch under way finishes first: disposing the services under it would leave no CPA.
    await cpaUpdater?.stop();
    managedBootstrapController?.dispose();
    originalUiController?.dispose();
    externalServicesController?.dispose({ keepPersistent: keepBridge });
    upstreamToolController?.dispose();
    const detached = keepBridge ? await runtimeSupervisor?.detach(relaunch ? "launcher-restart" : "launcher-quit").catch((error) => {
      publishOperation({ name: "launcher-quit", status: "warning", message: `Couldn't keep the Codex bridge running: ${error instanceof Error ? error.message : String(error)}` });
      return null;
    }) : null;
    if (detached?.status !== "detached") await runtimeSupervisor?.shutdown({ cancelActiveTurns: true, force: true });
    else {
      // The bridge stays up without this app's browser until the next app starts (an update can take
      // minutes): a Codex turn that reaches it meanwhile waits for the new app instead of failing.
      try { writeRestartMarker(BROWSER_DESCRIPTOR_PATH, { reason: relaunch ? "relaunch" : "update" }); }
      catch (error) { quitLogger?.warn("launcher.restart_marker_failed", { message: error instanceof Error ? error.message : String(error) }); }
    }
    stopBridgeWatchdog();
    // Each awaited stop has a deadline: one that never settled left the app running after the
    // bridge was already detached, with nothing logged. An overrun is logged and the quit goes on.
    const step = (name, work, ms) => boundedQuitStep(name, work, { ms,
      onTimeout: (stepName, limit) => quitLogger?.warn("launcher.quit_step_timeout", { step: stepName, ms: limit }) });
    // A component's process record is saved off the main thread (managed-components.cjs): a CPA left
    // running for the next app must be on disk before this one goes, or that app starts a second CPA.
    // After dispose, so a start the CPA switch finished and every child exit since are included.
    await step("component-records", () => externalServicesController?.processRecordsSaved?.(), 5_000);
    await step("headless", () => headlessHost?.shutdown("launcher-quit"));
    await step("register", () => registerHost?.shutdown());
    stopCatalogVerificationMonitor();
    updateController?.stopPeriodicChecks?.();
    autoInstaller?.stop();
    backendBundles?.stopWatching();
    // The SSH hosts page's terminal is closed while AO still answers (a keep-bridge or installer quit
    // too): stopping AO first would leave its session for the next run to reap.
    await step("ssh-terminals", () => sshConnectionsService?.closeAll("quit"), 10_000);
    await step("agent-orchestrator", () => agentOrchestratorUpstream?.stop(), 20_000);
    // Chat hosts outlive AO so a restart can reattach them; a quit ends them, and their agents.
    if (!keepBridge) await step("chat-hosts", () => agentOrchestratorUpstream?.endChatHosts(), 20_000);
    antigravityReauth?.stop();
    antigravityAuthBrowser?.closeAll();
    // The embedded ChatGPT instance belongs to this app; its own stop path logs failures.
    await step("chatgpt-desktop", () => chatgptDesktop?.shutdown().catch(() => {}));
    // Generous: closing views before the ChatGPT session is saved could cost the sign-in.
    await step("browser-session", () => browserHost?.persistSession(), 30_000);
    browserHost?.destroy();
    await step("browser-control", () => browserControl?.close(), 5_000);
    // Last: everything above may still reach the network through Nova's gateway.
    if (!keepBridge) await step("proxybridge-nova", () => stopProxyBridgeNova(), 5_000);
    // Armed here, past every step that can still cancel the quit: a cancelled one keeps this app running.
    if (keepBridge && !relaunch) armRelaunchGuard();
    exitCommitted = true;
    if (relaunch) app.relaunch();
    app.quit();
    // Every stop above has run. Electron itself has still lingered after app.quit() (over a minute
    // on 2026-10-10, after browser-control overran), holding the install folder; end the process.
    setTimeout(() => {
      quitLogger?.warn("launcher.quit_forced_exit", { afterMs: QUIT_EXIT_GRACE_MS });
      app.exit(0);
    }, QUIT_EXIT_GRACE_MS).unref?.();
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    quitting = false;
    try { await registerHost?.recoverAfterCancelledQuit(); }
    catch { quitLogger?.warn("launcher.register_recovery_failed", { reason: "cancelled-quit" }); }
    showMainWindow();
    publishOperation({ name: "launcher-quit", status: "failed", message });
    return { ok: false, message };
  } finally {
    shutdownInProgress = false;
  }
}

async function start() {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }
  const browserDebuggingReady = prepareBrowserDebugging(app);
  if (process.platform === "linux") {
    app.commandLine.appendSwitch("class", IS_DEV_PROFILE ? "codex-web-gpt-dev" : "codex-web-gpt");
  }
  // Keep shader caches off before Chromium starts, including while runtime files are prepared.
  app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
  // Renderer accessibility stays off unless a screen reader runs or Settings turns it on: any UI
  // Automation client otherwise turns it on for good, and every chat DOM change then costs main
  // seconds (renderer-accessibility.cjs). Decided here, before the first await, while Chromium
  // still reads its switches.
  rendererAccessibilityLaunch = applyRendererAccessibilitySwitch(app, path.join(app.getPath("userData"), "launcher-state.json"));
  app.on("second-instance", (_event, argv) => {
    const commandAction = mcpConnectorCommandAction(argv);
    if (commandAction) {
      pendingMcpConnectorCommand = commandAction;
      dispatchMcpConnectorCommand();
      return;
    }
    // A window whose renderer died is reloaded before it is shown, so launching again recovers it.
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.isCrashed()) {
      void loadRenderer(mainWindow).catch(() => undefined);
    }
    showMainWindow();
  });

  // An update still swapping files in is waited out first (app-update-worker.cjs). One cut off
  // midway, or a new version that keeps failing to start, goes to a worker that finishes or undoes
  // it once this process exits, and starts the app again (handOffUpdateRecovery).
  if (app.isPackaged) {
    const installRoot = path.dirname(process.execPath);
    await waitForUpdateApply(installRoot).catch(() => false);
    if (handOffUpdateRecovery(installRoot, { currentVersion: app.getVersion() })) {
      app.exit(0);
      return;
    }
  }
  let runtimeSourceFallback = null;
  let installedRuntimeRoot = null;
  let runtimeRootResolved = false;
  // Whether the runtime folder was removed is checked off the main thread, at most every 30 s:
  // checking it on every call (bridge health, each runtime command, each component start) froze
  // every window up to 2.7 s on the busy hard disk (2026-10-31). A removed runtime is restored on
  // the first call after the background check finds it gone.
  const runtimeRootCheck = { at: 0, gone: false, checking: false };
  const RUNTIME_ROOT_RECHECK_MS = 30_000;
  const runtimeRootProvider = () => {
    if (app.isPackaged && installedRuntimeRoot && !runtimeRootCheck.checking
      && Date.now() - runtimeRootCheck.at >= RUNTIME_ROOT_RECHECK_MS) {
      const root = installedRuntimeRoot;
      runtimeRootCheck.checking = true;
      void fs.promises.access(root).then(() => false, () => true).then(gone => {
        if (root === installedRuntimeRoot) runtimeRootCheck.gone = gone;
        runtimeRootCheck.at = Date.now();
        runtimeRootCheck.checking = false;
      });
    }
    const packagedRuntimeWasRemoved = app.isPackaged && (!installedRuntimeRoot || runtimeRootCheck.gone);
    if (!runtimeRootResolved || packagedRuntimeWasRemoved) {
      installedRuntimeRoot = ensurePackagedRuntime({
        app,
        coreHome: CORE_HOME,
        resourcesPath: process.resourcesPath,
      });
      // It has just checked every file of the bundle, so commands skip runtime-command.cjs's own check.
      markRuntimeRootChecked(installedRuntimeRoot);
      runtimeRootResolved = true;
      runtimeRootCheck.gone = false;
      runtimeRootCheck.at = Date.now();
    }
    return installedRuntimeRoot;
  };
  // Prepare exactly once. A whole installed copy needs no walk of the packaged source, and a
  // failed asynchronous preparation must not repeat every disk operation on the main thread.
  const launchRuntimeRoot = await preparePackagedRuntime({
    app,
    coreHome: CORE_HOME,
    resourcesPath: process.resourcesPath,
    onFallback: (error) => { runtimeSourceFallback = error instanceof Error ? error.message : String(error); },
  });
  installedRuntimeRoot = launchRuntimeRoot;
  launcherRuntimeRoot = launchRuntimeRoot;
  // Verified file by file off the main thread: the first runtime command needs no synchronous
  // check of bun.exe (5.6 s on the hard disk as 0.8.106 started, 2026-11-10).
  markRuntimeRootChecked(launchRuntimeRoot);
  runtimeRootResolved = true;
  runtimeRootCheck.at = Date.now();

  await app.whenReady();
  cdpPort = await browserDebuggingReady();
  session.defaultSession.setCertificateVerifyProc(caDistrust.verifyCertificate);
  // Remove agent executables an update set aside (in-use-files.cjs) once nothing runs them; not
  // while an app update in flight still owns its old copies.
  if (process.platform === "win32" && app.isPackaged) {
    setImmediate(() => {
      try {
        const { sweepSetAside, agentRuntimeRoots } = require("./in-use-files.cjs");
        sweepSetAside(agentRuntimeRoots(process.resourcesPath), { installRoot: path.dirname(process.execPath) }).catch(() => { /* best-effort cleanup */ });
        sweepUpdateLeftovers(path.dirname(process.execPath));
      } catch { /* best-effort cleanup */ }
    });
  }
  // system-drive.cjs: rtk's history folder, and temporary files nothing has touched for a week cleared
  // once startup has settled (asynchronous; files in use are skipped).
  if (systemDriveRedirect.rtkDir) void fs.promises.mkdir(systemDriveRedirect.rtkDir, { recursive: true }).catch(() => {});
  if (systemDriveRedirect.tempDir) {
    setTimeout(() => { void systemDrive.pruneTemp(systemDriveRedirect.tempDir).catch(() => {}); }, 120_000).unref?.();
  }

  const stateStore = createStateStore(path.join(app.getPath("userData"), "launcher-state.json"), {
    onError: (error) => {
      // The logger is made further down; a save that fails before then is retried by the next one.
      try {
        logger.warn("launcher.state_write_failed", { message: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
      } catch { /* no logger yet */ }
    },
  });
  launcherStateStore = stateStore;
  if (IS_DEV_PROFILE && !stateStore.read().onboardingComplete) {
    stateStore.update({
      language: stateStore.read().language || "en",
      onboardingComplete: true,
      autoStart: false,
    });
  }
  if (stateStore.read().sessionRefreshReminderAt === null) {
    stateStore.update({ sessionRefreshReminderAt: nextSessionRefreshReminderAt() });
  }
  const persistedState = stateStore.read();
  if (persistedState.coreSetupComplete === true && persistedState.codexCatalogVerified === undefined) {
    stateStore.update({
      coreSetupComplete: false,
      codexCatalogVerified: false,
      codexRestartRequired: false,
    });
  }
  const autostart = IS_DEV_PROFILE ? { supported: false, enabled: false } : getAutostart(app);
  // Re-applying the saved autostart preference must never stop the app from starting: the
  // login item can be refused or removed by Windows policy or security software.
  let autostartStartupError = null;
  if (!IS_DEV_PROFILE
    && stateStore.read().onboardingComplete
    && autostart.supported
    && stateStore.read().autoStart !== autostart.enabled) {
    try {
      setAutostart(app, stateStore.read().autoStart);
    } catch (error) {
      autostartStartupError = error instanceof Error ? error.message : String(error);
      // Reflect what Windows actually allows, so Settings shows the truth and launch does not
      // retry a refused login item every time; the user can turn it back on in Settings.
      stateStore.update({ autoStart: getAutostart(app).enabled });
    }
  }
  const logger = createLogger({
    filePath: path.join(app.getPath("logs"), "launcher.jsonl"),
    persist: process.env.CODING_TOOLS_PERSIST_LOGS === "1",
    publish: (record) => send("launcher:log", record),
  });
  quitLogger = logger;
  rendererAccessibility = createRendererAccessibility({
    app, launch: rendererAccessibilityLaunch, logger, readMode: () => stateStore.read().rendererAccessibility,
  });
  rendererAccessibility.start();
  // Read before the services controller publishes it, so an unchanged loopback mesh is not rewritten.
  void preloadLoopbackMesh(path.join(app.getPath("userData"), "integrations", "loopback-mesh.json"));
  const droppedAgentEnv = droppedAgentSessionEnvironment();
  if (droppedAgentEnv.length) logger.warn("launcher.agent_session_env_dropped", { names: droppedAgentEnv });
  // When something other than the user started this app, why: a relaunch guard after a keep-bridge
  // quit nobody finished (relaunch-guard.cjs leaves a note), or an update worker that could not apply
  // its update (app-update-worker.cjs records it). Logged in memory only; neither writes a log file.
  void consumeRelaunchNote(path.dirname(BROWSER_DESCRIPTOR_PATH)).then((note) => {
    if (note) logger.warn("launcher.relaunched_by_guard", note);
  });
  if (app.isPackaged) {
    void recentUpdateFailure(path.dirname(process.execPath)).then((failure) => {
      if (failure) logger.warn("launcher.app_update_failed_last_run", failure);
    });
  }
  // An update that just placed this version is kept only once it proves it works: its window loaded,
  // its backend answered and AO, when started, is ready (update-health-gate.cjs). Until then the old
  // copies the worker held stay; a version still not healthy after Settings' health window goes back
  // to the previous one. It used to be kept here at whenReady, before any of that was known.
  // Work that an update, or an update's rollback, must not end: a browser, bridge or AO turn.
  const localAppBusy = () => Boolean(quitting || shutdownInProgress || exitCommitted
    || browserHost?.currentOperation() || runtimeHost?.currentOperation()
    || runtimeStartupInFlight || codexBridgeConnectInFlight);
  const appBusy = async ({ start = true } = {}) => {
    if (localAppBusy()) return true;
    const working = await (start
      ? agentOrchestratorUpstream?.harness.anySessionWorking()
      : agentOrchestratorUpstream.harness.anySessionWorking({ start: false }));
    return Boolean(working || localAppBusy());
  };
  if (app.isPackaged && pendingAppliedUpdate(path.dirname(process.execPath), app.getVersion())) {
    const installRoot = path.dirname(process.execPath);
    const commit = () => commitAppliedUpdate(installRoot, app.getVersion())
      .then((committed) => { if (committed) logger.info("launcher.app_update_committed", committed); })
      .catch((error) => logger.warn("launcher.app_update_commit_failed", { message: error instanceof Error ? error.message : String(error) }));
    createUpdateHealthGate({
      checks: {
        window: () => {
          if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) return rendererLoaded ? "fail" : "pending";
          return rendererLoaded ? "pass" : "pending";
        },
        backend: () => (headlessHost?.control ? "pass" : "pending"),
        // AO starts when a chat needs it: not started yet is no evidence against this version.
        agentOrchestrator: () => {
          const aoState = agentOrchestratorUpstream?.snapshot?.().state;
          if (!aoState || aoState === "stopped" || aoState === "ready") return "pass";
          return aoState === "error" ? "fail" : "pending";
        },
      },
      timeoutMs: () => resolveUpdateSettings(stateStore.read()).updateHealthMinutes * 60_000,
      autoRollback: () => resolveUpdateSettings(stateStore.read()).updateAutoRollback,
      isBusy: () => appBusy(),
      commit,
      rollBack: async (reason) => {
        if (localAppBusy()) return false;
        // The recovery worker waits for this process to exit, puts the previous version back and starts it.
        if (!handOffUpdateRecovery(installRoot, { currentVersion: app.getVersion(), startFailed: reason, logger })) return;
        const quit = await requestQuit().catch((error) => ({ ok: false, message: error instanceof Error ? error.message : String(error) }));
        if (quit?.ok === false) {
          // Handoff already armed a worker: never spawn another or restart AO to inspect a refusal.
          if (await appBusy({ start: false }).catch(() => true)) {
            logger.warn("launcher.update_rollback_deferred", { message: String(quit.message || "Work is still active or could not be checked").slice(0, 500) });
            return;
          }
          app.exit(1);
        }
      },
      logger,
    }).start();
  }
  // A throw in a timer or an event handler, or a promise nobody awaits, used to reach Electron's
  // default handler: a modal "A JavaScript error occurred in the main process" box that holds the
  // whole app until clicked (with the window in the tray it simply looked hung). It is logged
  // instead, once a minute per message, and the app goes on; start() still owns startup failures.
  const reportedFaults = new Map(); // message -> when last logged
  const reportFault = (event, error) => {
    const message = error instanceof Error ? error.message : String(error);
    const now = Date.now();
    if (now - (reportedFaults.get(message) ?? 0) < 60_000) return;
    reportedFaults.set(message, now);
    if (reportedFaults.size > 200) reportedFaults.delete(reportedFaults.keys().next().value);
    try {
      logger.error(event, { message: message.slice(0, 500), stack: error instanceof Error ? String(error.stack || "").slice(0, 2000) : undefined });
    } catch { /* a failing log must not become a second fault */ }
  };
  process.on("uncaughtException", (error) => reportFault("launcher.uncaught_exception", error));
  process.on("unhandledRejection", (reason) => reportFault("launcher.unhandled_rejection", reason));
  if (runtimeSourceFallback) logger.warn("runtime.packaged_source_damaged", { message: runtimeSourceFallback, using: "installed copy" });
  // Settings read back from their last good copy (or reset, when that was torn too) after a torn file.
  if (stateStore.recovery) logger.warn("launcher.state_recovered", stateStore.recovery);
  // Runtime > RTK: the person's installed rtk compacts the commands chat agents run (rtk.cjs). Its
  // OpenCode plugin is written beside the launcher's own data.
  const rtk = require("./rtk.cjs").createRtk({ getEnabled: () => stateStore.read().rtkEnabled !== false, logger,
    pluginDir: path.join(launcherUserData, "rtk", "opencode") });
  rtkService = rtk;
  // Missing rtk is installed now, without a click (a failed try waits a day); AO's start waits for it.
  try {
    void rtk.autoInstall({ lastAttemptAt: stateStore.read().rtkAutoInstallAt,
      record: (at) => { stateStore.update({ rtkAutoInstallAt: at }); } });
  } catch (error) { logger.warn("rtk.auto_install_failed", { message: String(error?.message ?? error) }); }
  // The GPU process (or a utility process) dying is logged with its reason; Chromium restarts it.
  app.on("child-process-gone", (_event, details) => {
    logger.warn("launcher.child_process_gone", { type: details?.type, reason: details?.reason, exitCode: details?.exitCode, name: details?.name });
  });
  // Provider Network and the Proxy Gateway log here too (their launch events are kept until now).
  setProviderLogger(logger);
  if (autostartStartupError) logger.warn("launcher.autostart_unavailable", { message: autostartStartupError });
  // CPA outlives the app and reads a plugin's models only when it loads the plugin's auth file:
  // nudge it whenever the Cline Pass switcher's model list changes (cpa-plugin-models.cjs).
  const cpaPluginModels = require("./cpa-plugin-models.cjs").watchCpaPluginModels({
    stateRoot: path.join(app.getPath("userData"), "integrations", "state", "cpa"), logger,
  });
  app.on("will-quit", () => cpaPluginModels.stop());
  const commandStartup = isMcpConnectorCommand(process.argv);
  const startHidden = commandStartup || (process.argv.includes("--hidden") && stateStore.read().onboardingComplete);
  // Updates install inside the app: a whole-app update (app-update.cjs) swaps the changed files
  // in after the app closes the way "Restart app (keep Codex bridge, MCP, CPA)" does; a GUI-only
  // update reloads the renderer in place. Neither runs an installer.
  const publishUpdateState = () => { if (updateController) send("launcher:update-state", shownUpdateState()); };
  // Update checks and downloads use the launcher's network (proxy, Chromium's resolver), as the
  // ChatGPT browser does; Node's https alone failed with "getaddrinfo ENOTFOUND github.com".
  useNativeUpdateTransport(fetchThroughLauncherNetwork);
  updateController = combineUpdateControllers(
    createAppUpdateController({
      currentVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      packaged: app.isPackaged && !IS_DEV_PROFILE,
      executablePath: process.execPath,
      logsDirectory: app.getPath("logs"),
      publish: publishUpdateState,
      logger,
      // An update ends everything, as a quit does: kept for the next app to adopt, the bridge, MCP
      // tunnel and CPA went on running the old version's code (a 0.8.28 bridge under 0.8.29).
      closeForUpdate: () => requestQuit(),
      closeBlocker: browserCloseBlocker,
    }),
    createGuiUpdateController({
      currentVersion: app.getVersion(),
      shellHash: guiShellHash(__dirname),
      packaged: app.isPackaged && !IS_DEV_PROFILE,
      rendererPath: PACKAGED_RENDERER_PATH,
      updateRoot: path.join(app.getPath("userData"), "gui-updates"),
      reloadRenderer: (entry) => mainWindow.loadFile(entry),
      publish: publishUpdateState,
      logger,
    }),
  );
  // With automatic updates on, a found update installs itself while the user is away (Settings:
  // how many idle minutes) and no browser, bridge or AO turn is running (unless Settings says not to
  // wait for chats; a runtime operation still blocks it, as it blocks any quit). The sidebar's
  // "Update to" button still works any time.
  autoInstaller = createAutoInstaller({
    controller: updateController,
    enabled: () => stateStore.read().automaticUpdates === true,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    idleThreshold: () => resolveUpdateSettings(stateStore.read()).updateIdleMinutes * 60,
    isBusy: () => (resolveUpdateSettings(stateStore.read()).updateWaitForChats
      ? appBusy()
      : Boolean(runtimeHost?.currentOperation() || runtimeStartupInFlight)),
    logger,
  });
  registerMinimalPreRendererIpc({ logger, stateStore });
  externalServicesController = createManagedExternalServicesController({
    dataRoot: path.join(app.getPath("userData"), "integrations"),
    resolveRuntimeExecutable: () => {
      const runtimeRoot = runtimeRootProvider();
      if (runtimeRoot) return runtimeBundlePaths(runtimeRoot, process.platform).executable;
      // A source run has no bundled runtime: use the same Bun the bridge runtime runs on.
      const sourceBun = !app.isPackaged
        && (process.env.CODEX_CHATGPT_WEB_BUN?.trim() || process.env.CODEX_WEB_GPT_BUN?.trim());
      if (sourceBun) return sourceBun;
      throw new Error("Packaged runtime is unavailable for managed components");
    },
    filePath: path.join(app.getPath("userData"), "external-services.json"),
    keyPath: path.join(app.getPath("userData"), "external-services.key"),
    safeStorage,
    env: process.env,
    logger,
    // CPA's GitHub release checks and downloads; its local health checks keep Node's fetch.
    releaseFetch: fetchRemoteOffMain,
    // CPA (the local model proxy) is core: it outlives launcher restarts and backend updates.
    persistentComponents: IS_DEV_PROFILE ? [] : ["cpa"],
    publish: (value) => send("launcher:external-services-changed", value),
  });
  setProviderCpaConnection(() => externalServicesController?.cpaConnection());
  // CPA follows its upstream releases: each one installs beside the running CPA, and the switch
  // waits for a quiet moment (or the next start). Off when automaticComponentUpdates is false.
  // CPA Helper's usage store, now Provider Manager's "helper" part.
  const cpaUsageRoot = path.join(app.getPath("userData"), "integrations", "state", "cpa", "cpa-provider-manager-data", "helper", "usage");
  cpaUpdater = createComponentUpdater({
    componentId: "cpa",
    stage: (id) => externalServicesController.updateManagedComponent(id, { swap: false }),
    swap: (id) => externalServicesController.swapManagedComponent(id),
    enabled: () => stateStore.read().automaticComponentUpdates !== false,
    isBusy: appBusy,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    // cpa-helper appends each finished request to a monthly usage file. Read off main: see trySwap.
    lastActivityAt: async () => {
      try {
        const names = (await fs.promises.readdir(cpaUsageRoot)).filter((name) => name.endsWith(".jsonl"));
        const times = await Promise.all(names.map(async (name) => (await fs.promises.stat(path.join(cpaUsageRoot, name))).mtimeMs));
        return Math.max(0, ...times) || null;
      } catch {
        return null;
      }
    },
    logger,
  });
  const codexCli = createCodexCli({ toolsRoot: path.join(app.getPath("userData"), "tools"), fetchImpl: fetchRemoteOffMain });
  await codexCli.load();
  const nativeGuardianReview = createGuardianReview({
    stateDir: path.join(app.getPath("userData"), "tools", "guardian-review"),
    // The Codex home the app gives its agents (CODEX_HOME): a DEV profile has its own.
    authFile: path.join(LAUNCHER_PROFILE.codexHome, "auth.json"),
    executable: codexCli.executable,
  });
  // Its long-lived Codex servers and their private profiles go with the app.
  app.once("will-quit", () => { void nativeGuardianReview.close(); });
  appPluginsService = createAppPlugins({
    codexCli,
    cpaStateDir: path.join(app.getPath("userData"), "integrations", "state", "cpa"),
    services: () => externalServicesController,
    fetchImpl: fetchRemoteOffMain,
    // A plugin DLL loads when CPA starts.
    restartCpa: () => externalServicesController.restart("cpa"),
    antigravityCli: () => antigravityCliService,
    rtk,
    agentOrchestratorRoot: () => agentOrchestratorResourceRoot,
    // The Browser engine row: a newer engine comes with an app release, installed as Settings does.
    appUpdates: () => updateController,
    installAppUpdate,
    logger,
  });
  // Auto-update: only the items the person turned it on for; the first pass waits a few minutes.
  appPluginsService.startAutoUpdates();
  managedBootstrapController = createManagedBootstrap({
    snapshot: () => externalServicesController.snapshot(),
    install: (serviceId) => externalServicesController.installManagedComponent(serviceId),
    repair: (serviceId) => externalServicesController.repairManagedComponent(serviceId),
    start: (serviceId) => externalServicesController.start(serviceId),
    inspect: (serviceId) => externalServicesController.inspect(serviceId),
    logger,
    publish: (value) => send("launcher:managed-bootstrap-changed", value),
  });
  upstreamToolController = createUpstreamToolController({
    env: process.env,
    logger,
    openExternal: openWebUrl,
    externalServices: externalServicesController,
  });
  originalUiController = createOriginalUiController({
    resumeOnCreate: false,
    externalServices: externalServicesController,
    openExternal: openWebUrl,
    electronExecutable: process.execPath,
    logger,
    powerSaveBlocker,
    longRun: {
      statePath: path.join(app.getPath("userData"), "cpa-codex-long-run.json"),
      powerSaveBlocker,
    },
  });
  const providerServices = createAppsProviderServices({
    providerNetworkReady,
    listCpaAuthAccounts: async () => listCpaAuthAccounts({ directory: cpaAuthDirectory() }),
  });
  // MCP Events: incidents detected here are delivered by the headless service's event hub
  // to the webhook subscriptions ChatGPT created on the workspace MCP listeners. Reports
  // wait for an already-running headless service; they never start one.
  let mcpEventProxyPushed = null;
  const runningHeadless = () => {
    if (!headlessHost?.control) throw new Error("Local execution service is not running");
    return headlessHost;
  };
  const mcpEventMonitor = createMcpEventMonitor({
    logger,
    report: (entry) => runningHeadless().request("/api/v1/events/emit", entry, { timeout: 10_000 }),
    configure: async (proxy) => {
      const service = runningHeadless();
      const pushed = `${service.control.endpoint}|${proxy ?? ""}`;
      if (pushed === mcpEventProxyPushed) return;
      await service.request("/api/v1/events/config", { proxy }, { timeout: 10_000 });
      mcpEventProxyPushed = pushed;
    },
    bridgeHealthUrl: async () => {
      // Probe the Codex bridge only while this launcher owns or adopted it.
      if (!runtimeSupervisor?.daemon || !runtimeHost) return null;
      try {
        const snapshot = await runtimeHost.runtimeConfigSnapshotAsync();
        const config = snapshot.config;
        if (!snapshot.configured || config?.host !== "127.0.0.1" || !Number.isInteger(config.port)) return null;
        return `http://127.0.0.1:${config.port}/healthz`;
      } catch {
        return null;
      }
    },
  });
  if (!LAUNCHER_SMOKE_TEST) mcpEventMonitor.start();
  // These confirmations check focus again after the agent call that the click started, and that
  // call can span a main stall: a focus event queued behind it lands late. (2026-11-12 08:19:05Z: an
  // Approve was refused right after a 46.5 s stall, though its IPC check had passed.) They wait for
  // it as assertFocusedMainWindowSettled does; a hidden or minimized window is still refused at once.
  const mainWindowFocusSettled = async () => {
    const focused = () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused());
    if (!focused() && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
      await waitForFocus({ focused, emitters: [mainWindow] });
    }
    return focused();
  };
  // `signal` closes the dialog unanswered (a chat agent's prompt "Approve for me" answers itself
  // after 20 seconds).
  const confirmAoAction = async ({ message, detail, signal }) => {
    if (!(await mainWindowFocusSettled())) {
      throw new Error("Use the focused Coding Tools window to approve workflow changes");
    }
    const answer = await dialog.showMessageBox(mainWindow, {
      type: "warning", title: "Coding Tools: Agent Orchestrator",
      message: String(message).slice(0, 200), detail: String(detail).slice(0, 65_536),
      buttons: ["Cancel", "Continue"], defaultId: 0, cancelId: 0, noLink: true,
      ...(signal ? { signal } : {}),
      // Room for a 72-column line of the detail (chat-agent-tools DISPLAY_COLUMNS) without the
      // alert wrapping it again; macOS only, Windows sizes the box to its content.
      textWidth: 640,
    });
    return answer.response === 1;
  };
  // An agent's tool request the person answered on its card in the chat: confirmed once more in a
  // dialog, which offers "Don't ask again". Either way the answer must come from the visible,
  // focused window, so it is still the person's click.
  const confirmToolRequest = async ({ message, detail }) => {
    if (!(await mainWindowFocusSettled())) {
      throw new Error("Use the focused Coding Tools window to answer the agent's request");
    }
    if (stateStore.read().confirmAgentToolRequests === false) return true;
    const answer = await dialog.showMessageBox(mainWindow, {
      type: "warning", title: "Coding Tools: Agent Orchestrator",
      message: String(message).slice(0, 200), detail: String(detail).slice(0, 65_536),
      buttons: ["Cancel", "Continue"], defaultId: 0, cancelId: 0, noLink: true, textWidth: 640,
      checkboxLabel: "Don't ask again (turn it back on in Settings)", checkboxChecked: false,
    });
    if (answer.response === 1 && answer.checkboxChecked === true) {
      stateStore.update({ confirmAgentToolRequests: false });
      logger.info("launcher.agent_tool_confirmation_off", {});
    }
    return answer.response === 1;
  };
  // Archiving or deleting a chat (both undone by Restore) follows the same setting: with the
  // dialogs turned off, the person's click in the chat is the answer.
  const confirmRecoverable = async (request) => {
    if (stateStore.read().confirmAgentToolRequests === false) return true;
    return confirmAoAction(request);
  };
  const listHeadlessWorkspaces = async () => {
    const catalog = await headlessHost.request("/api/v1/workspaces", null, { method: "GET" });
    if (!Array.isArray(catalog.workspaces)) throw new Error("Workspace catalog is unavailable");
    return catalog.workspaces;
  };
  // The Antigravity CLI always runs through the app's global network proxy (fail closed). Its saved
  // settings are read off main (resolveManagedProxyEnvironmentAsync); every caller awaits this.
  const antigravityProxyEnvironment = async () => {
    const env = await resolveManagedProxyEnvironmentAsync("antigravity-cli", path.join(app.getPath("userData"), "integrations"), safeStorage);
    const allowed = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "NODE_USE_ENV_PROXY"];
    return Object.fromEntries(allowed.filter(key => typeof env[key] === "string" && env[key]).map(key => [key, env[key]]));
  };
  // Backend tier: the headless service, Agent Orchestrator, Antigravity CLI and app modules load
  // from the active backend bundle and restart in place. The GUI, Codex bridge, MCP tunnel and
  // CPA proxy are not touched when the backend changes.
  backendBundles = createBackendBundles({
    userDataRoot: app.getPath("userData"),
    builtin: {
      codeRoot: path.join(__dirname, ".."),
      appHandlerRoot: (() => { try { return resolveAppHandlerRoot(); } catch { return null; } })(),
      resourcesRoot: null,
    },
    installId: app.isPackaged ? packagedInstallId() : null,
    logger,
  });
  const startBackendFrom = (backend) => {
    const { createAntigravityCli, shimProxyEnvironment } = backendBundles.requireModule(backend, "antigravity-cli.cjs");
    const { createAntigravityReauth } = backendBundles.requireModule(backend, "cpa-antigravity-reauth.cjs");
    const { createAntigravityAuthBrowser } = backendBundles.requireModule(backend, "antigravity-auth-browser.cjs");
    const { createAgentOrchestratorUpstream } = backendBundles.requireModule(backend, "agent-orchestrator-upstream.cjs");
    const { createChangePulse, createRunChangeFilter } = backendBundles.requireModule(backend, "ao-session-events.cjs");
    const { createAgentOrchestratorWorkflow, resolveAoNativeConnection, aoWebCatalogForModel, findInstalledCodexExecutable } = backendBundles.requireModule(backend, "agent-orchestrator-workflow.cjs");
    const { createSshConnections } = backendBundles.requireModule(backend, "ssh-connections.cjs");
    const { HeadlessHost } = backendBundles.requireModule(backend, "headless-host.cjs");
    const aoDataRoot = process.env.CODING_TOOLS_AO_DATA_DIR
      ? path.resolve(process.env.CODING_TOOLS_AO_DATA_DIR)
      : path.join(app.getPath("home"), ".ao", IS_DEV_PROFILE ? "coding-tools-development" : "coding-tools");
    // AO keeps every session's worktree here; a chat agent's tools are rooted only inside it.
    const aoWorktreesRoot = path.join(aoDataRoot, "worktrees");
    // One `catalog ao-web` run answers every caller for 2 minutes. The runtime host runs one
    // operation at a time, so a second chat connecting (or the context chip asking) meanwhile was
    // refused, and each connect started the Bun runtime again: on a loaded HDD that took over 20 s
    // and surfaced as "ao-web-model-catalog timed out" (2026-10-30). Kept short because the row's
    // `available` tiers follow the signed-in ChatGPT account; a failed run is not kept.
    const AO_WEB_CATALOG_FRESH_MS = 2 * 60_000;
    let aoWebCatalogRun = null;
    const aoWebCatalogOutput = (executable) => {
      if (aoWebCatalogRun?.executable === executable && Date.now() - aoWebCatalogRun.at < AO_WEB_CATALOG_FRESH_MS) {
        return aoWebCatalogRun.stdout;
      }
      const run = {
        executable,
        at: Date.now(),
        stdout: runtimeHost.run("ao-web-model-catalog", ["catalog", "ao-web", "--codex", executable], {
          // It only prints the catalog, so MCP setup does not wait for it (RuntimeHost.setupOperation).
          embedded: true, readOnly: true, timeoutMs: 45_000, message: "Checking the WebGPT model…",
          successMessage: "WebGPT model checked",
        }).then((result) => result.stdout),
      };
      run.stdout.catch(() => { if (aoWebCatalogRun === run) aoWebCatalogRun = null; });
      aoWebCatalogRun = run;
      return run.stdout;
    };
    // Chat agents get tools over MCP, each session rooted at its own AO worktree: files, search,
    // patches and git (Settings > "Give chat agents the app's tools", on by default); commands
    // through the app's terminal only when the user opts in (Settings > "Let chat agents run
    // commands through the app's terminal"), each confirmed here unless the session bypasses
    // permissions; and screen capture and computer control only when the user opts in (Settings >
    // "Let chat agents see and control the screen"). Created once: a live session keeps its
    // server URL and credential across a backend restart.
    if (!subagentsService) {
      const { createSubagents } = backendBundles.requireModule(backend, "subagents.cjs");
      // Each subagent is an AO session started on its route the way a chat card is (the workflow's
      // launch arguments), and its requests are answered by the workflow's own rules.
      subagentsService = createSubagents({
        statePath: path.join(app.getPath("userData"), "subagents.json"),
        launchArgs: (workspaceId, route, name) => {
          if (!missionWorkflowRuntime?.subagentLaunchArgs) throw new Error("Agent Orchestrator is not ready yet");
          return missionWorkflowRuntime.subagentLaunchArgs(workspaceId, route, name);
        },
        harness: () => agentOrchestratorUpstream?.harness ?? null,
        blockedRequest: (text) => missionWorkflowRuntime?.blockedRequest?.(text) ?? true,
        recommendedAnswer: (approval) => missionWorkflowRuntime?.recommendedAnswer?.(approval) ?? { action: "decline" },
        // A model the chat agent picks runs on Claude Code (or Codex for its own-account models)
        // and is checked against that agent's catalog; a saved team can run as one subagent.
        models: (workspaceId, harness = "ao:claude-code") => missionWorkflowRuntime?.call("models", { harness, workspaceId }) ?? null,
        teams: () => missionWorkflowRuntime?.subagentTeams ?? null,
        logger,
      });
      app.on("will-quit", () => subagentsService?.dispose());
      // A chat's first launch reads the saved subagents and MCP servers; read them now, off the main
      // thread (0.4 + 0.5 s of every window on the hard disk in 0.8.104, 2026-11-10). An older
      // backend bundle's subagents have no preload and keep reading at first use.
      void subagentsService.preload?.().catch(() => undefined);
      void userMcpServers(logger).preload().catch(() => undefined);
    }
    if (!chatAgentTools) {
      const { createChatAgentTools } = backendBundles.requireModule(backend, "chat-agent-tools.cjs");
      const { createNativeChatPreviews } = backendBundles.requireModule(backend, "chat-preview.cjs");
      // Each chat agent's own browser for previewing its dev server (Settings > "Let chat agents
      // preview their pages", on by default): loopback pages only, never the app's own services.
      const portOf = (url) => { try { return Number(new URL(url).port) || null; } catch { return null; } };
      const appServicePorts = () => [
        cdpPort, 17891, 17892, 17893, 17894, 17895, chatAgentTools?.servicePort?.(),
        portOf(headlessHost?.control?.endpoint),
        (() => { try { return runtimeHost.runtimeConfigSnapshot().config?.port; } catch { return null; } })(),
        (() => { try { return agentOrchestratorUpstream?.snapshot?.().port; } catch { return null; } })(),
        (() => { try { return portOf(externalServicesController.cpaConnection()?.baseUrl); } catch { return null; } })(),
      ].filter((port) => Number.isInteger(port) && port > 0);
      const chatPreviews = createNativeChatPreviews({
        BaseWindow, WebContentsView: taggedWebContentsView("preview"), Menu, clipboard, mainWindow: () => mainWindow, blockedPorts: appServicePorts, logger,
      });
      app.on("will-quit", () => chatPreviews.closeAll());
      // Agents' commands run in Codex's Windows sandbox when it is installed (its unelevated mode:
      // the worktree and package caches writable, the network on), as Codex runs its own.
      const { createSandboxRunner } = backendBundles.requireModule(backend, "chat-sandbox.cjs");
      // An agent's `ao` commands work in the app's terminal too, as in its own shell.
      const chatSandbox = createSandboxRunner({ logger, scriptDir: path.join(launcherUserData, "sandbox-scripts"), extraPath: () => [agentOrchestratorUpstream?.aoShimFolder?.(), rtk.binDir()].filter(Boolean),
        extraEnv: () => rtk.commandEnvironment() });
      app.on("will-quit", () => chatSandbox.killAll());
      // A chat's computer control: the request card in the asking chat (no window of its own, which
      // took the focus), and the control bar whose heartbeat keeps input on.
      const { createComputerControl } = backendBundles.requireModule(backend, "computer-control.cjs");
      const computerControl = createComputerControl({
        request: (endpoint, body, options) => headlessHost.request(endpoint, body, options),
        BrowserWindow, screen, logger,
        // The apps the person allowed (Always allow), kept across restarts.
        approvalsFile: path.join(app.getPath("userData"), "integrations", "computer-app-approvals.json"),
        // The app's own windows are never offered as a target.
        ownPids: () => app.getAppMetrics().map((metric) => metric.pid),
        // The controlled program's icon, left of its name on the bar (32 px, shown at 16).
        fileIcon: async (file) => {
          const image = await app.getFileIcon(file, { size: "normal" });
          return image.isEmpty() ? null : image.toDataURL();
        },
        onRequests: (requests) => {
          send("launcher:computer-requests", requests);
          // Asked in the chat, never by bringing a window up: a window that is not in front only
          // flashes its taskbar button, which takes no focus.
          if (requests.length && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
        },
      });
      computerControlService = computerControl;
      app.on("will-quit", () => computerControl.dispose());
      chatAgentTools = createChatAgentTools({
        generateImage: backendBundles.requireModule(backend, "chat-images.cjs").createChatImageGenerator({
          connection: () => externalServicesController.cpaConnection(),
        }),
        previews: chatPreviews,
        sandbox: chatSandbox,
        computerControl,
        // Computer use > "Review each step": off, the person's yes for an app covers its steps.
        reviewComputerSteps: () => stateStore.read().computerReviewSteps === true,
        // Every call that sees or drives the screen goes to the chat's reviewer first (Codex's auto-review).
        reviewCall: (input) => missionWorkflowRuntime?.reviewToolCall?.(input) ?? { action: "ask", reason: "" },
        // The model a chat runs on, named on the computer-control pill.
        sessionModel: (input) => missionWorkflowRuntime?.sessionModel?.(input) ?? null,
        // "Approve for me" runs the same routine project commands through the app's terminal as it
        // allows from the agent's own shell (the workflow's list), without a dialog each.
        // The workflow running now: these tools outlive the backend start that created them, and
        // that start's own workflow is declared further down (unset if the start failed first).
        // A command RTK rewrote is judged as the command it wraps.
        routineCommand: (command) => missionWorkflowRuntime?.routineCommand?.(rtk.unwrap(command)) ?? null,
        rewriteCommand: (command) => rtk.rewrite(command),
        // ...and never answers for the user what the command approver's safety rules block.
        blockedCommand: (text) => missionWorkflowRuntime?.blockedRequest?.(text) ?? true,
        // ssh_exec: one command on a host approved under Connections > SSH hosts. The store and the
        // workflow are the current backend start's (both are made again on a restart, further down);
        // with no workflow the SSH rules cannot judge a call, so it waits for the person.
        sshExec: {
          hosts: () => sshConnectionsService?.approvedHosts?.() ?? [],
          screen: (input) => missionWorkflowRuntime?.screenSshExec?.(input) ?? null,
          run: (input) => (sshConnectionsService
            ? sshConnectionsService.exec(input)
            : { ok: false, code: "restarting", error: "SSH hosts are starting. Try again in a moment; nothing ran." }),
        },
        // The subagents a chat agent may start (Runtime > Subagents).
        subagents: subagentsService,
        // app_processes: the app's own processes and what they started, with CPU, memory and uptime.
        // Its own: under the install, profile or runtime folders, the app's services by name, and
        // Electron's processes (whose types it names: main, window, GPU).
        appProcesses: (options) => backendBundles.requireModule(backend, "app-processes.cjs").listAppProcesses({
          ...options,
          roots: [path.dirname(process.execPath), app.getPath("userData"), launcherUserData, installedRuntimeRoot].filter(Boolean),
          own: [process.pid],
          electron: app.getAppMetrics().map((metric) => ({ pid: metric.pid, type: metric.type })),
        }),
        // view_app: the app's own window as the user sees it, from its page (never the screen). A JPEG
        // scaled to maxWidth keeps a 4K window's image small enough for a model's context.
        captureApp: async ({ maxWidth }) => {
          const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
          if (!window || window.isMinimized()) return null;
          let image = await window.webContents.capturePage();
          if (image.isEmpty()) return null;
          const size = image.getSize();
          if (size.width > maxWidth) image = image.resize({ width: maxWidth, quality: "good" });
          const { width, height } = image.getSize();
          return { base64: image.toJPEG(85).toString("base64"), mimeType: "image/jpeg", width, height };
        },
        // chat_list / chat_read: the app's chats as the chat list reads them (the workflow's board
        // and runs), read-only; another project's only after the user allows it.
        chatHistory: backendBundles.requireModule(backend, "chat-history.cjs").createChatHistory({
          workspaces: listHeadlessWorkspaces,
          board: (workspaceId, taskId) => {
            if (!missionWorkflowRuntime?.call) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.call("board", { workspaceId, ...(taskId ? { taskId } : {}) });
          },
          runs: (workspaceId, taskId) => {
            if (!missionWorkflowRuntime?.call) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.call("runs", { workspaceId, ...(taskId ? { taskId } : {}) });
          },
        }),
        // schedule_wakeup: the chat is sent a follow-up after the minutes its agent chose.
        wakeups: {
          schedule: (request) => {
            if (!missionWorkflowRuntime?.scheduleWakeup) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.scheduleWakeup(request);
          },
        },
        commandEvents: {
          register: request => {
            if (!missionWorkflowRuntime?.registerCommandWatch) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.registerCommandWatch(request);
          },
          // monitor: each stdout line of the monitored command reaches the chat as a follow-up.
          monitor: request => {
            if (!missionWorkflowRuntime?.registerCommandMonitor) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.registerCommandMonitor(request);
          },
        },
        // push_notification: a desktop notification from the chat (Claude Code's PushNotification).
        notifyUser: notifyFromAgent,
        // sleep ends early once the person has queued a message for the chat (Codex's sleep).
        chatInput: request => {
          if (!missionWorkflowRuntime?.chatInputCheck) throw new Error("Agent Orchestrator is not ready yet");
          return missionWorkflowRuntime.chatInputCheck(request);
        },
        // get_goal, create_goal, update_goal: Codex's goal tools, on the chat's /goal.
        goals: {
          call: (request) => {
            if (!missionWorkflowRuntime?.goalTool) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.goalTool(request);
          },
        },
        // rename_chat: the agent names its chat after the task it starts.
        chatTitles: {
          rename: (request) => {
            if (!missionWorkflowRuntime?.chatTitleTool) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.chatTitleTool(request);
          },
        },
        // redact_message: when the user turned it on, the agent hides the secrets they pasted into
        // the chat's messages, of the kinds they listed in Settings.
        redaction: {
          enabled: () => stateStore.read().chatAgentRedactSecrets === true,
          list: () => backendBundles.requireModule(backend, "chat-redaction.cjs").redactList(stateStore.read().chatAgentRedactList),
          defaults: () => [...backendBundles.requireModule(backend, "chat-redaction.cjs").DEFAULT_REDACT_LIST],
          redact: (request) => {
            if (!missionWorkflowRuntime?.chatRedactTool) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.chatRedactTool(request);
          },
        },
        // move_chat: with the user's yes, the agent moves its chat to another project (by name or folder).
        chatMoves: {
          projects: async () => (await listHeadlessWorkspaces()).map(item => ({ id: item?.id, path: typeof item?.path === "string" ? item.path : "",
            name: item?.name || item?.display_name || String(item?.path || "").split(/[\\/]/).filter(Boolean).at(-1) || item?.id })),
          move: (request) => {
            if (!missionWorkflowRuntime?.chatMoveTool) throw new Error("Agent Orchestrator is not ready yet");
            return missionWorkflowRuntime.chatMoveTool(request);
          },
        },
        // app_layout: lets chat agents read or edit the Runtime > App layout layers live.
        appLayout: appLayoutStore(logger),
        // Running agents keep their tools across app restarts (credential hashes and the port only).
        statePath: path.join(app.getPath("userData"), "chat-agent-tools.json"),
        // The person's notes for computer_guide: <app>.md (chrome.md, notepad.md) or <topic>.md, read on each call.
        computerGuidesDir: path.join(app.getPath("userData"), "computer-guides"),
        previewEnabled: () => stateStore.read().chatAgentPreviewTools !== false,
        requestHeadless: (endpoint, body, options) => {
          if (!headlessHost) throw new Error("Local Coding Tools runtime is unavailable");
          return headlessHost.request(endpoint, body, options);
        },
        sessionWorkspace: (id, workspaceId) => {
          if (!agentOrchestratorUpstream) throw new Error("Agent Orchestrator is unavailable");
          return agentOrchestratorUpstream.harness.sessionWorkspace(id, workspaceId);
        },
        worktreesRoot: aoWorktreesRoot,
        // Every command, sensitive operation and screen or window observation is the user's call,
        // in the focused app window.
        confirm: confirmAoAction,
        enabled: () => stateStore.read().chatAgentTools !== false,
        // On by default when its commands run sandboxed (each still reviewed); without the sandbox
        // only when the user turned it on; off whenever the user turned it off.
        terminalEnabled: () => {
          const choice = stateStore.read().chatAgentTerminalTools;
          return choice === true || (choice !== false && chatSandbox.available());
        },
        desktopEnabled: () => stateStore.read().chatAgentDesktopTools === true,
        version: app.getVersion(),
        logger,
      });
      // Listening before the first launch keeps a pre-warmed session's tools identity stable.
      void chatAgentTools.listen().catch((error) => logger.warn("chat_agent_tools.listen_failed", {
        message: error instanceof Error ? error.message : String(error),
      }));
    }
    const createCodingToolsAppsHost = loadCreateCodingToolsAppsHost(backend.appHandlerRoot);
    const antigravityCli = createAntigravityCli({
      toolsRoot: path.join(app.getPath("userData"), "tools"),
      confirm: confirmAoAction, getWorkspaces: listHeadlessWorkspaces, logger,
      fetchImpl: fetchRemoteOffMain,
    });
    antigravityCliService = antigravityCli;
    antigravityAuthBrowser = createAntigravityAuthBrowser({
      BrowserWindow, sessionFor: partition => session.fromPartition(partition),
      proxyEnvironment: antigravityProxyEnvironment, cleanUserAgent,
      onRateLimited: ({ message, retryAt }) => {
        logger.warn?.("antigravity.sign_in_rate_limited", { retryAt });
        if (Notification.isSupported()) new Notification({ title: "Antigravity sign-in rate limited", body: message, silent: true }).show();
      },
    });
    setProviderAuthBrowser(() => antigravityAuthBrowser);
    antigravityReauth = createAntigravityReauth({
      cpaConnection: () => externalServicesController?.cpaConnection(),
      openExternal: (url, options) => antigravityAuthBrowser(url, options),
      notify: ({ title, body }) => { if (Notification.isSupported()) new Notification({ title, body, silent: true }).show(); },
      statePath: path.join(app.getPath("userData"), "tools", "antigravity-reauth.json"),
      logger,
    });
    antigravityReauth.start();
    setTimeout(() => { void antigravityReauth?.sweep(); }, 90_000).unref?.();
    const antigravityCall = async (operation, args = {}) => {
      switch (operation) {
        case "status": {
          let proxy;
          try { proxy = { configured: Boolean((await antigravityProxyEnvironment()).HTTPS_PROXY) }; }
          catch (error) { proxy = { configured: false, error: String(error?.message || error).slice(0, 200) }; }
          return { ...(await antigravityCli.statusAsync()), proxy, cpa: await antigravityReauth.status() };
        }
        case "install": return antigravityCli.install();
        case "terminal_open": {
          const launch = await antigravityCli.terminalLaunch(await antigravityProxyEnvironment(), args.accountId);
          const terminal = await agentOrchestratorUpstream.harness.openTerminal({
            ...launch,
            workspaceId: args.workspaceId || undefined,
          });
          return { ok: true, ...terminal, title: "agy" };
        }
        case "terminal_close":
          await agentOrchestratorUpstream.harness.closeTerminal(args.handle);
          return { ok: true };
        case "refresh": return antigravityReauth.refresh(args.name);
        case "sign_in": return antigravityReauth.signIn(args.name);
        case "cancel_sign_in": return antigravityReauth.cancelSignIn(args.name);
        case "sweep": return antigravityReauth.sweep();
        case "set_auto": return antigravityReauth.setAuto(args.auto);
        default: throw new Error("Unknown Antigravity CLI operation");
      }
    };
    const cpaQuota = backendBundles.requireModule(backend, "cpa-quota.cjs").createCpaQuota({
      getConnection: () => externalServicesController?.cpaConnection(), logger,
    });
    agentOrchestratorResourceRoot = backend.source === "bundle"
      ? path.join(backend.resourcesRoot, "agent-orchestrator")
      : app.isPackaged
        ? path.join(process.resourcesPath, "agent-orchestrator")
        : path.join(__dirname, "..", "build", "agent-orchestrator");
    agentOrchestratorUpstream = createAgentOrchestratorUpstream({
      resourceRoot: agentOrchestratorResourceRoot,
      dataRoot: aoDataRoot,
      confirm: confirmAoAction, getWindow: () => mainWindow,
      getWorkspaces: listHeadlessWorkspaces,
      getCpaPricesPath: () => require("./cpa-managed.cjs").helperPricesPath(
        path.join(app.getPath("userData"), "integrations", "state", "cpa")),

      // rtk's folder too: a command RTK rewrote in an agent's own shell calls `rtk`.
      extraPath: async () => [await antigravityCli.binDir(), rtk.binDir()].filter(Boolean).join(path.delimiter),
      extraEnv: async () => {
        // An rtk install still running (the automatic one at startup) finishes first, up to 15 s:
        // the daemon's PATH and Claude's hook are fixed for its whole run.
        try { await rtk.ready(15_000); } catch { /* starts without waiting */ }
        let env = {};
        try { env = shimProxyEnvironment(await antigravityProxyEnvironment()); } catch { /* no proxy for agy */ }
        // Isolated empty/default auth home for managed agy only (the shim applies it to
        // USERPROFILE/HOME). Never set USERPROFILE or HOME on the daemon itself.
        env = { ...env, CODING_TOOLS_AGY_AUTH_HOME: await antigravityCli.authHome(),
          CODING_TOOLS_MANAGED_CODEX_EXE: codexCli.executable() || "" };
        // RTK's Claude Code and Codex hooks and its OpenCode plugin, which AO puts in each Claude
        // session's own settings, on each Codex app-server's command line and in each OpenCode
        // chat's inline config (empty: off). ready() above wrote the plugin's file.
        try { env = { ...env, ...rtk.daemonEnvironment() }; } catch { /* runs without RTK */ }
        // AO hands this environment to every Claude Code chat agent. Claude Code's own scheduler
        // (CronCreate, /loop) lives in one claude process and never fires once its turn ends: a goal
        // agent set "*/10 * * * *" to carry on, said it would check again in 10 minutes, and nothing
        // ever ran (2026-10-24). Without it the agent waits with the app's schedule_wakeup instead.
        env = { ...env, ...require("./chat-mcp-servers.cjs").mcpLaunchEnvironment(app.getPath("userData")), CLAUDE_CODE_DISABLE_CRON: "1" };
        // Lets AO run any session's model through CPA; the daemon blanks it for the agents themselves.
        let cpaKey = null;
        try { cpaKey = externalServicesController?.cpaConnection()?.proxyApiKey; } catch { /* CPA not running */ }
        return typeof cpaKey === "string" && cpaKey ? { ...env, CODING_TOOLS_CPA_KEY: cpaKey } : env;
      },
      // CPA's key as it is now, for AO to be started again with when it runs without it or with
      // an older one (syncGatewayKey). Null while CPA has none to give.
      gatewayKey: async () => {
        try { return externalServicesController?.cpaConnection()?.proxyApiKey ?? null; } catch { return null; }
      },
      missionCall: (operation, args) => agentOrchestratorWorkflow.call(operation, args),
      openAuth: (url) => antigravityAuthBrowser(url),
      agentTools: chatAgentTools,
      // Plugins > MCPs: an HTTP server only for agents whose AO driver takes one (the app's own rule).
      userMcpServers: { forSession: async (agent, taken) => {
        const servers = userMcpServers(logger);
        await servers.preload();
        return servers.forSession(agent, taken, backendBundles.requireModule(backend, "chat-agent-tools.cjs").MCP_HTTP_AGENTS);
      } },
      // A GPT model's chat gets unified-agent-tools, and its coding-tools lease leaves out its own file tools.
      fileTools: { forSession: (agent, model) => unifiedAgentTools(logger).forSession(agent, model) },
      // The context meter's plan limits and routing state of CPA's Codex and Claude sign-in accounts.
      cpaQuota,
      // Each CPA account's token use and estimated cost; Codex accounts carry those limits too.
      cpaUsage: backendBundles.requireModule(backend, "cpa-usage.cjs").createCpaUsage({
        getConnection: () => externalServicesController?.cpaConnection(), logger,
      }),
      WebContentsView: taggedWebContentsView("Agent Orchestrator view"), dialog, shell, logger,
      // The pinned host keys of Connections > SSH hosts (the same path the SSH hosts store below
      // writes): with it AO's SSH terminal route is on, and AO's ssh checks host keys against it.
      sshKnownHostsFile: path.join(app.getPath("userData"), "integrations", "ssh-known-hosts"),
    });
    // Push AO changes to the Mission chat instead of making it poll: AO's session feed (a role's
    // message, reasoning or tool call moved) and mission run state, batched per 150 ms.
    aoChangeWatch?.();
    const aoPulse = createChangePulse((payload) => send("launcher:ao-changed", payload));
    // Only a run whose shown state moved is pushed (an older backend bundle pushes every report).
    const runChanged = typeof createRunChangeFilter === "function" ? createRunChangeFilter() : () => true;
    const stopAoWatch = agentOrchestratorUpstream.harness.watch((change) => aoPulse.session(change.sessionId));
    aoChangeWatch = () => { stopAoWatch(); aoPulse.stop(); };
    // Chats whose agents outlived the last app run reattach now, not when the AO panel first
    // opens: until AO is back, a permission request they raised meanwhile waits unanswered.
    const upstreamAtLaunch = agentOrchestratorUpstream;
    void upstreamAtLaunch.survivingChatHosts().then((count) => {
      if (count === 0 || agentOrchestratorUpstream !== upstreamAtLaunch) return undefined;
      logger.info("ao.surviving_chats", { count });
      return upstreamAtLaunch.start();
    }).catch((error) => logger.warn("ao.surviving_chats_failed", { detail: String(error?.message ?? error).slice(0, 300) }));
    missionWorkflowRuntime?.dispose();
    // Connections > SSH hosts: the hosts the person approved, each with the host key they confirmed
    // (ssh-connections.cjs). Only the hosts page changes it or opens a terminal from it, from the
    // focused window (the coding-tools:apps:call handler); agents never reach it. The store a
    // backend restart replaces refuses further changes, and this one reads the file only after
    // that one's last write has landed (`after`).
    // The upstream made just above, this store's for good: a terminal is closed through the
    // upstream that opened it (it holds that daemon's token and its own list of SSH terminals),
    // also once a backend restart has made another.
    const sshUpstream = agentOrchestratorUpstream;
    const sshConnections = createSshConnections({
      file: path.join(app.getPath("userData"), "integrations", "ssh-hosts.json"),
      // Written whole from the pinned hosts on every change and at start; ssh only reads it.
      knownHostsFile: path.join(app.getPath("userData"), "integrations", "ssh-known-hosts"),
      // Each key fetch writes into a throwaway folder here, read once and removed.
      probeDir: path.join(app.getPath("userData"), "integrations", "ssh-probe"),
      after: sshConnectionsService?.dispose(),
      logger,
      // The in-app terminal to an approved host runs in AO. Closing sends AO's SSH token, which only
      // this store's own terminals get (the Antigravity CLI page's Close goes without it).
      openTerminal: (fields) => sshUpstream.harness.openSshTerminal(fields),
      closeTerminal: (handle) => sshUpstream.harness.closeTerminal(handle, { ssh: true }),
      // That terminal shows in AO's page, a web view: a host that cannot show one yet (Coding
      // Agent's web host) keeps the hosts list and the agent rules, and offers no terminal.
      canShowTerminal: runningHost.capabilities?.webViews !== false,
    });
    sshConnectionsService = sshConnections;
    const agentOrchestratorWorkflow = createAgentOrchestratorWorkflow({
      findCodexExecutable: () => codexCli.executable() || findInstalledCodexExecutable?.() || null,
      nativeGuardianReview,
      // The only hosts an agent's ssh, scp or sftp command may be reviewed for: pinned ones.
      sshApprovedHosts: () => sshConnections.approvedHosts(),
      handoffRedactionEnabled: () => stateStore.read().chatAgentRedactSecrets === true,
      // Stop agents that sat idle for a while; their chats resume them on the next message.
      releaseIdleAgents: true,
      // Files the person attached (saved by launcher:save-attachment): reading one needs no review.
      chatAttachmentsDir: path.join(app.getPath("userData"), "chat-attachments"),
      // One run read serves the activity poll, the run loop and their checks for 300 ms.
      runReadFreshMs: 300,
      // Each launch logs where its time went (ao.launch_timing).
      logger,
      // A pre-warmed session is reused only by a launch that attaches the same app tools.
      agentToolsIdentity: (workspaceId) => chatAgentTools?.identity(workspaceId) ?? null,
      // "Approve for me" runs a computer use step in an app the chat may use without the reviewer.
      computerStepAllowed: (input) => chatAgentTools?.computerStepAllowed?.(input) ?? null,
      // ...and lets an ssh_exec card through when the chat's own tools check each call as it runs.
      sshExecChecks: (input) => chatAgentTools?.sshExecChecks?.(input) ?? false,
      // ...and a read through the person's GitHub MCP server (Plugins > MCPs) the same way.
      githubMcpServer: (name) => userMcpServers(logger).isGithubServer(name),
      nativePreviewTools: chatAgentTools,
      // Runtime > Subagents: its settings, saved subagents and running ones.
      subagents: subagentsService,
      // Chat goals (/goal) survive an app restart.
      goalsFile: path.join(app.getPath("userData"), "integrations", "chat-goals.json"),
      // So do the wake-ups chat agents asked for (schedule_wakeup).
      wakeupsFile: path.join(app.getPath("userData"), "integrations", "chat-wakeups.json"),
      // So do the chats' loops (/loop).
      loopsFile: path.join(app.getPath("userData"), "integrations", "chat-loops.json"),
      // So do the chats' schedules (/schedule).
      schedulesFile: path.join(app.getPath("userData"), "integrations", "chat-schedules.json"),
      // So do the chats' queued messages, sent with the chat closed too (chat-queue.cjs).
      chatQueueFile: path.join(app.getPath("userData"), "integrations", "chat-queue.json"),
      // So do the composers' unsent drafts (chat-drafts.cjs): a crash no longer loses a prompt being written.
      chatDraftsFile: path.join(app.getPath("userData"), "integrations", "chat-drafts.json"),
      // So do deleted chat messages (their hidden runs and fresh-session flags).
      chatEditsFile: path.join(app.getPath("userData"), "integrations", "chat-edits.json"),
      archiveFile: path.join(app.getPath("userData"), "integrations", "chat-archive.json"),
      // The chat's own preferences ("Retry automatically").
      chatPreferencesFile: path.join(app.getPath("userData"), "integrations", "chat-preferences.json"),
      // Settings › Instructions: the global AGENTS.md and each project's own, put in front of every
      // agent's first message (agent-instructions.cjs ships with the app, not the backend bundle).
      agentInstructions: require("./agent-instructions.cjs").createAgentInstructions({
        globalFile: path.join(app.getPath("userData"), "instructions", "AGENTS.md"),
        workspaces: listHeadlessWorkspaces,
      }),
      // Points per model from finished Team rounds (model-scores.cjs).
      modelScoresFile: path.join(app.getPath("userData"), "integrations", "model-scores.json"),
      knownModelsFile: path.join(app.getPath("userData"), "integrations", "cpa-known-models.json"),
      // Models the app's own calls skip for now (spent quota, repeated failures), kept across restarts.
      modelBenchFile: path.join(app.getPath("userData"), "integrations", "model-benches.json"),
      requestHeadless: (endpoint, body, options) => {
        if (!headlessHost) throw new Error("Local Coding Tools runtime is unavailable");
        return headlessHost.request(endpoint, body, options);
      },
      cpaConnection: () => externalServicesController.cpaConnection(),
      webBridgeConnection: () => {
        const snapshot = runtimeHost.runtimeConfigSnapshot();
        const config = snapshot.config;
        if (!snapshot.configured || config?.host !== "127.0.0.1"
          || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
          throw new Error("Managed WebGPT bridge is not configured on loopback");
        }
        return { baseUrl: `http://127.0.0.1:${config.port}/v1` };
      },
      webBridgeReadiness: async () => {
        if (!browserHost || !(await fs.promises.access(browserHost.descriptorPath).then(() => true, () => false))) return { authenticated: null, ready: false };
        const session = await browserHost.authenticationReadiness();
        if (session.authenticated !== true || session.ready !== true) return session;
        const snapshot = await runtimeHost.runtimeConfigSnapshotAsync();
        const config = snapshot.config;
        if (!snapshot.configured || config?.host !== "127.0.0.1"
          || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
          return { authenticated: true, ready: false };
        }
        return { authenticated: true, ready: await runtimeSupervisor.proxyHealth(config, 2_000, undefined, true) };
      },
      // The runtime returns Codex's WebGPT High entry (Luna on a Luna-only account); other tiers
      // reuse it under their own slug (the bridge picks the effort from the slug, not this entry).
      webModelCatalog: async ({ executable, model = "chatgpt-web/high" }) => {
        if (typeof aoWebCatalogForModel !== "function") throw new Error("Update the Coding Tools backend to use WebGPT models");
        // Parsed per call, so no caller can change the shared answer.
        return aoWebCatalogForModel(JSON.parse(await aoWebCatalogOutput(executable)), model);
      },
      resolveHarness: (selection) => resolveAoNativeConnection({ ...selection, userData: app.getPath("userData") }),
      aoHarness: agentOrchestratorUpstream.harness,
      // The window a session's agent was told (what the context meter shows): the one this app
      // launched or resized it with, else the agent's own latest report. Codex reports 95% of it.
      agentWindow: async (session) => {
        const reading = (await agentOrchestratorUpstream.call("chat_context", { sessionIds: [session] }))?.sessions?.[session];
        return reading?.launchedWindow || reading?.usage?.contextWindow || null;
      },
      confirm: confirmAoAction,
      confirmToolRequest,
      confirmRecoverable,
      onRunState: (update) => {
        mcpEventMonitor.runState(update);
        if (runChanged(update)) aoPulse.run(update.workspaceId, update.runId);
        if (update.moved) aoPulse.move(update.moved.from, update.moved.to, update.moved.taskId);
        noticeAoApproval(update);
      },
    });
    try {
      appsHost = createCodingToolsAppsHost({
      services: {
        inspect: (id) => externalServicesController.inspect(id),
        agentOrchestrator: (operation, args) => agentOrchestratorWorkflow.call(operation, args),
        agentOrchestratorUpstream: (operation, args) => agentOrchestratorUpstream.call(operation, args),
        antigravityCli: antigravityCall,
        sshConnections: (operation, args) => sshConnections.call(operation, args),
        start: (id) => externalServicesController.start(id),
        stop: (id) => externalServicesController.stop(id),
        restart: (id) => externalServicesController.restart(id),
        repair: (id) => externalServicesController.repairManagedComponent(id),
        cpaCheckUpdate: () => externalServicesController.checkManagedComponentUpdate("cpa"),
        cpaUpdate: ({ swap } = {}) => externalServicesController.updateManagedComponent("cpa", { swap: swap !== false }),
        loopbackRequest: (id) => externalServicesController.loopbackRequest?.(id) || null,
        listProviders: (input) => providerServices.listProviders(input),
        linkProvider: (input) => providerServices.linkProvider(input),
        unlinkProvider: (input) => providerServices.unlinkProvider(input),
        providerStatus: (input) => providerServices.providerStatus(input),
        providerCatalog: (id) => providerServices.providerCatalog(id),
        explainEmptyModels: (id, details) => providerServices.explainEmptyModels(id, details),
      },
      actUpstream,
      getFiveStack: () => getFiveStack(),
    });
    } catch (error) {
      logger.warn("apps.host_prefer_local_failed", {
        message: error instanceof Error ? error.message : String(error),
        softFail: true,
      });
      appsHost = null;
    }
    headlessHost = new HeadlessHost({
      app,
      logger,
      sourceRoot: SOURCE_ROOT,
      binaryRoot: backend.source === "bundle" ? backend.resourcesRoot : null,
      aoWorktreesRoot,
    });
    activeAoWorkflow = agentOrchestratorWorkflow;
    if (!LAUNCHER_SMOKE_TEST && runtimeHost && browserHost) scheduleCodexBridgeAutoConnect({ logger, stateStore, reason: "backend-restart" });
    activeBackend = backend;
    missionWorkflowRuntime = agentOrchestratorWorkflow;
    void listHeadlessWorkspaces().then(items => agentOrchestratorWorkflow.restoreSchedules(items))
      .catch(() => logger.warn("ao.schedule_restore_failed", { detail: "Saved delayed starts need inspection; none were replayed." }));
    // The workspace listeners the person had started come back after a restart or an update, so
    // ChatGPT's native Codex keeps working (workspace-listeners.cjs).
    if (!LAUNCHER_SMOKE_TEST && stateStore.read().workspaceListeners?.length) {
      void listHeadlessWorkspaces().then(async (items) => {
        const entries = stateStore.read().workspaceListeners;
        const { kept } = await restoreWorkspaceListeners({ entries, workspaceIds: items.map(item => item.id),
          request: (pathname, body) => headlessHost.request(pathname, body), logger });
        // Forget only the removed workspaces' entries: a listener started meanwhile stays.
        const forgotten = entries.filter(entry => !kept.includes(entry));
        if (forgotten.length) {
          stateStore.update({ workspaceListeners: (stateStore.read().workspaceListeners || []).filter(entry => !forgotten.includes(entry)) });
        }
      }).catch(error => logger.warn("workspace.listener_restore_failed", { message: String(error?.message || error).slice(0, 300) }));
    }
    // Goals carry on with the window minimized (its reads, which sweep them, stop then).
    if (!LAUNCHER_SMOKE_TEST) agentOrchestratorWorkflow.startGoalWatch();
    // A turn a chat's agent starts by itself gets a card, so its requests are seen and screened.
    if (!LAUNCHER_SMOKE_TEST) agentOrchestratorWorkflow.startAutonomousTurnWatch(listHeadlessWorkspaces);
    // Chats a restart interrupted resume now, in every project, without waiting for the window or
    // the ChatGPT bridge (whose connect observes their cards again): resumeInterrupted says which.
    if (!LAUNCHER_SMOKE_TEST) {
      void listHeadlessWorkspaces().then(async (items) => {
        const ids = items.map(item => item.id);
        await agentOrchestratorWorkflow.restoreRuns(ids);
        if (activeAoWorkflow === agentOrchestratorWorkflow) await agentOrchestratorWorkflow.resumeInterrupted(ids);
      }).catch(error => logger.warn("ao.restart_recovery_failed", { message: String(error?.message || error).slice(0, 500) }));
    }
    logger.info("backend.started", { source: backend.source, id: backend.id });
  };
  const startBackend = () => {
    const backend = backendBundles.current();
    try {
      startBackendFrom(backend);
    } catch (error) {
      if (backend.source !== "bundle") throw error;
      // A broken deployed backend never takes the app down: fall back to the installer's backend.
      logger.error("backend.bundle_start_failed", { id: backend.id, message: error instanceof Error ? error.message : String(error) });
      antigravityReauth?.stop();
      antigravityAuthBrowser?.closeAll();
      backendBundles.useBuiltin();
      startBackendFrom(backendBundles.current());
      publishOperation({ name: "backend-update", status: "failed", message: `Backend ${backend.id} didn't start. Using the installed backend.` });
    }
  };
  const stopBackend = async (reason) => {
    activeAoWorkflow?.stopTracking?.();
    activeAoWorkflow = null;
    antigravityReauth?.stop();
    antigravityAuthBrowser?.closeAll();
    // Before the upstream that opened it stops: the SSH hosts store that replaces this one cannot
    // close its terminal (closeAll never throws).
    await sshConnectionsService?.closeAll("backend_restart");
    await agentOrchestratorUpstream?.stop().catch((error) => {
      logger.warn("backend.ao_stop_failed", { message: error instanceof Error ? error.message : String(error) });
    });
    await headlessHost?.shutdown(reason).catch((error) => {
      logger.warn("backend.headless_stop_failed", { message: error instanceof Error ? error.message : String(error) });
    });
    appsHost = null;
  };
  startBackend();
  let backendRestart = null;
  backendControl = {
    current: () => activeBackend,
    // Serialized: a second request waits for the running restart instead of racing it.
    restart: (reason) => {
      backendRestart = Promise.resolve(backendRestart).catch(() => undefined).then(async () => {
        await stopBackend(reason);
        startBackend();
        return { status: "restarted", source: activeBackend.source, id: activeBackend.id };
      });
      return backendRestart;
    },
  };
  backendBundles.watchIncoming(async (manifest) => {
    // The restart ends every running AO turn, so it waits for the chats (waitForIdleChats). An AO
    // that is not running has no turn to end.
    const waited = await waitForIdleChats({
      working: async () => agentOrchestratorUpstream?.snapshot().state === "ready"
        && await agentOrchestratorUpstream.harness.anySessionWorking({ start: false }),
      onWait: () => {
        logger.info("backend.update_waiting_for_chats", { id: manifest.id });
        publishOperation({ name: "backend-update", status: "running", message: `Backend ${manifest.id} is installed once the running chats finish` });
      },
    });
    if (waited === "timeout") logger.warn("backend.update_chat_wait_timed_out", { id: manifest.id });
    publishOperation({ name: "backend-update", status: "running", message: `Installing backend ${manifest.id}` });
    await backendControl.restart("backend-update");
    publishOperation({ name: "backend-update", status: "completed", message: `Backend ${manifest.id} is live. The app, Codex bridge, MCP and CPA kept running.` });
  });
  nativeTheme.themeSource = "system";
  mainWindow = createWindow({
    logger,
    stateStore,
    windowStatePath: path.join(app.getPath("userData"), "window-state.json"),
    startHidden,
  });
  // Reclaim old copies after the window paints, not while this launch is loading its files.
  mainWindow.once("ready-to-show", () => {
    const timer = setTimeout(() => { void pruneOldRuntimes({ app, coreHome: CORE_HOME }).catch(() => undefined); }, 30_000);
    timer.unref?.();
  });
  registerIpc({ logger, stateStore });
  await ensureRendererLoaded(mainWindow, logger);
  rendererLoaded = true;
  scheduleFullIpcAfterPaint(() => {
    registerIpc({ logger, stateStore });
    if (LAUNCHER_SMOKE_TEST) return;
    originalUiController?.resume?.();
    const services = safeRead(
      "external-service.autostart_snapshot",
      () => externalServicesController?.snapshot().services ?? [],
      [],
      logger,
    );
    for (const service of services) {
      const startManagedCpa = service.id === "cpa" && service.managedInstall?.state === "installed";
      if (!service.enabled || (!service.autoStart && !startManagedCpa)) continue;
      void externalServicesController.start(service.id).catch((error) => {
        logger.warn("external-service.autostart-failed", {
          serviceId: service.id,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }, { logger });
  browserControl = await new BrowserControlServer({
    logger,
    // Last good Codex model catalog per account, served when the live startup request is slow.
    modelsCacheDir: path.join(app.getPath("userData"), "native-models-cache"),
    getBrowserHost: () => browserHost,
    getPreferences: () => stateStore.read(),
    resolveProxy: url => session.fromPartition(browserHost?.partition ?? LAUNCHER_PROFILE.browserPartition).resolveProxy(url),
    fetchNative: fetchThroughLauncherNetwork,
    getCodingToolsWorkspaces: () => headlessHost.request("/api/v1/workspaces", null, { method: "GET" }),
    callReadOnlyAppTool: (tool) => appsMcp.callTool(tool, {}),
    callNativeCodexTool: (body) => headlessHost.request("/api/v1/tools/call", body, { timeout: 80_000 }),
    callAgentOrchestrator: (operation, args) => appsHost.call("agent-orchestrator", operation, args),
    // Installers and patch scripts ask for this instead of killing the app, so the Codex bridge,
    // MCP tunnel and CPA stay up and the next launcher adopts them (same path as the tray item).
    requestKeepBridgeQuit: async ({ relaunch }) => {
      if (shutdownInProgress || exitCommitted) return { ok: false, message: "Launcher shutdown is already in progress" };
      logger.info("launcher.keep_bridge_quit_requested", { relaunch });
      setTimeout(() => { void requestQuit({ keepBridge: true, relaunch }); }, 100);
      return { ok: true, status: relaunch ? "restarting" : "quitting" };
    },
    // Freezes, memory warnings and errors from the in-memory Activity ring, already redacted;
    // nothing else in it (turns, accounts) leaves through this route.
    readActivity: () => logger.notable().filter((record) => record.level === "error"
      || /^launcher\.(main_blocked|main_stalled|main_stall_caller|memory_high|memory_growth)$/.test(record.event)),
    onTurnEvent: (event) => {
      if (event.type === "native_fetch_failed") mcpEventMonitor.nativeFetchFailed(event);
      else if (event.type === "native_fetch_ok") mcpEventMonitor.nativeFetchSucceeded();
      else mcpEventMonitor.turnEvent(event);
    },
  }).start();
  runtimeSupervisor = new RuntimeSupervisor({
    app,
    logger,
    sourceRoot: RUNTIME_SOURCE_ROOT,
    installedRuntimeRoot,
    runtimeRootProvider,
    coreHome: CORE_HOME,
    browserDescriptorPath: BROWSER_DESCRIPTOR_PATH,
    launcherProfile: LAUNCHER_PROFILE.kind,
    publishOperation,
    getRuntimeEnvironment: () => externalServicesController.runtimeEnvironment(),
    // The Codex bridge and MCP tunnel outlive launcher restarts and updates; the next launcher adopts them.
    persistentBridge: !IS_DEV_PROFILE,
    // Settings → Updates: a tunnel left running by another build is restarted, not adopted.
    reuseTunnelOnlyWhenMatching: () => resolveUpdateSettings(stateStore.read()).updateReuseMatchingOnly,
    onExtraTunnelsChange: tunnels => send("launcher:mcp-tunnels-changed", tunnels),
    onTunnelReady: ({ adopted }) => restartAutomaticMcpVerification({
      logger, stateStore, reason: adopted ? "tunnel-adopted" : "tunnel-started",
    }),
    watchConfigFile: true,
  });
  runtimeHost = new RuntimeHost({
    app,
    logger,
    sourceRoot: RUNTIME_SOURCE_ROOT,
    installedRuntimeRoot,
    runtimeRootProvider,
    browserDescriptorPath: BROWSER_DESCRIPTOR_PATH,
    coreHome: CORE_HOME,
    codexHome: LAUNCHER_PROFILE.codexHome,
    launcherProfile: LAUNCHER_PROFILE.kind,
    publishOperation,
    supervisor: runtimeSupervisor,
    getBrowserInteractionMode: () => stateStore.read().browserInteractionMode,
    // Settings → "Use Coding Tools in Codex": absent is on (as every install before it was).
    codexRouteEnabled: () => stateStore.read().codexRoute !== false,
    // Read straight back (launcherControlEnvironment): written before this returns.
    refreshBrowserDescriptor: () => browserHost?.writeDescriptor({ now: true }),
  });
  // Only a preference sync: an unreadable or invalid setup config (seen: a byte order mark) keeps
  // the saved mode and the app starts, as the same read a few lines on already does.
  try {
    const configuredInteractionMode = runtimeHost.runtimeConfigSnapshot().config?.browserInteractionMode;
    if ((configuredInteractionMode === "automatic" || configuredInteractionMode === "manual")
      && stateStore.read().browserInteractionMode !== configuredInteractionMode) {
      stateStore.update({ browserInteractionMode: configuredInteractionMode });
    }
  } catch (error) {
    logger.warn("runtime.config_unreadable", { message: error instanceof Error ? error.message : String(error) });
  }
  // The runtime config decides the chat kind its turns open; the host must agree with it. An
  // unreadable config falls back to the synced launcher state rather than failing the turn.
  savedChatsInUse = () => {
    try {
      return runtimeHost.runtimeConfigSnapshot().config?.useSavedChats !== false;
    } catch {
      return stateStore.read().useSavedChats !== false;
    }
  };
  threadAccounts = createThreadAccounts({ filePath: path.join(CORE_HOME, "sync", "codex-thread-accounts.json"), logger });
  conversationActions = createConversationActions({
    logger,
    createContents: (partition) => new (taggedWebContentsView("chat archive page"))({
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
    }).webContents,
  });
  // One walk of Codex's rollout folders a minute serves every account's registry.
  lifecycleScan = createLifecycleScan({
    syncs: () => browserAccounts.status().accounts.map((entry) => lifecycleSyncFor(entry.id, logger)),
    codexHome: LAUNCHER_PROFILE.codexHome,
    intervalMs: 60_000,
    logger,
  });
  lifecycleScan.start();
  // One BrowserHost for every Browser-tab account: a switch shows another account's page in it
  // (switchBrowserAccount), so what it reports belongs to the account it shows at that moment.
  createBrowserHostForAccount = (accountId) => {
    const shownAccountId = () => browserAccounts.accountIdOfPartition(host?.partition) ?? accountId;
    // The last sign-in published, per partition: a switch to a signed-in account is its sign-in.
    let lastPublishedBrowserAuth = { partition: null, authenticated: false };
    // Declared before construction: the constructor already publishes its first state while it
    // loads its view, and reading a `const host` there threw "Cannot access 'host' before
    // initialization" on every start, failing that first load. A host not yet current is ignored.
    let host = null;
    host = new BrowserHost({
      window: mainWindow,
      descriptorPath: BROWSER_DESCRIPTOR_PATH,
      cdpPort,
      control: browserControl.descriptor(),
      cancelTurn: IS_DEV_PROFILE ? undefined : traceId => runtimeSupervisor.cancelBrowserTurn(traceId),
      getConnectorName: () => runtimeHost.browserConnectorName(),
      helper: { executable: process.execPath, script: BROWSER_HELPER_PATH },
      logger,
      // The approved extension connects the current Chrome profile. App-side fresh verification
      // still uses this account's routed partition; ordinary Chrome's routing is never changed.
      // `target: "platform"`: OpenAI Platform's sign-in (BrowserHost.openPlatformChromeLogin).
      loginWithPasskey: (_partition, options) => runtimeHost.captureCurrentChromeLogin({ safeStorage, target: options?.target === "platform" ? "platform" : "chatgpt" }),
      signInConflict: (partition, user) => browserAccounts.otherAccountWithLogin(partition, user)?.label ?? null,
      partition: browserAccounts.partitionOf(accountId),
      profile: LAUNCHER_PROFILE.kind,
      // Ctrl+L, Alt+D or F6 on a Browser tab page: the renderer's address bar takes the keys.
      publishShortcut: (action) => { if (host && browserHost === host) send("launcher:browser-shortcut", action); },
      publishState: (state) => {
        if (!host || browserHost !== host) return;
        send("launcher:browser-state", state);
        const authenticated = state.authenticated === true;
        const wasAuthenticated = lastPublishedBrowserAuth.partition === host.partition && lastPublishedBrowserAuth.authenticated;
        if (authenticated && !wasAuthenticated) {
          // A runtime upgrade that failed at launch because ChatGPT was not ready runs again now.
          runtimeStartupRetry?.browserSignedIn();
          if (stateStore.read().codexRestartRequired === true) {
            queueMicrotask(() => scheduleCodexBridgeAutoConnect({
              logger, stateStore, reason: "browser-authenticated",
            }));
          }
          const signedIn = shownAccountId();
          queueMicrotask(() => onBrowserAccountSignedIn(signedIn, host, { logger, stateStore }));
        }
        if (authenticated !== wasAuthenticated) void refreshBrowserAccountSignIns(logger);
        lastPublishedBrowserAuth = { partition: host.partition, authenticated };
      },
      showWindow: showMainWindow,
      getBrowserInteractionMode: () => stateStore.read().browserInteractionMode,
      getUseSavedChats: () => savedChatsInUse(),
      // Each Codex thread runs on the ChatGPT account it is bound to, whichever one this host shows.
      resolveTurnAccount: (threadId, options) => resolveThreadAccount(threadId, logger, options),
      tabLimitFor: (partition) => browserAccounts.tabLimitForPartition(partition),
      retainedTabTtlMs: () => browserAccounts.settings().keepFinishedTabsMinutes * 60_000,
      // What turns and inspections show about each account, for ChatGPT browser management.
      onSessionInspected: (inspected) => {
        if (browserAccounts.recordPlan(shownAccountId(), inspected)) publishBrowserAccounts();
      },
      onConnectorObserved: (partition, observed) => {
        const owner = browserAccounts.accountIdOfPartition(partition);
        if (owner && browserAccounts.recordConnector(owner, observed)) publishBrowserAccounts();
      },
    });
    // Verified ChatGPT conversation ownership, kept across launcher restarts per account: a
    // conversation belongs to the account that holds it. A turn with no thread uses this one.
    host.chatLifecycleSync = lifecycleSyncFor(accountId, logger);
    return host;
  };
  setProviderBrowserProxyBinding((partition) => browserAccounts.proxyForPartition(partition));
  // One browser (2026-11-13): the GPT Browser page is gone, and the accounts it still keeps join this
  // list once, before any partition opens, signed in as they were (gpt-browser-merge.cjs). A second
  // sign-in to an account the list already has goes to Trash, not deleted.
  await mergeGptBrowserAccounts({
    gptDataRoot: path.join(CORE_HOME, "gpt-browser"),
    partitionsRoot: path.join(app.getPath("userData"), "Partitions"),
    trashRoot: path.join(app.getPath("userData"), "Trash", "gpt-browser"),
    accounts: browserAccounts,
    logger,
  }).catch((error) => logger.warn("gpt_browser_merge.failed", { message: error instanceof Error ? error.message : String(error) }));
  await routeBrowserAccountPartition(browserAccounts.activePartition(), logger);
  browserHost = createBrowserHostForAccount(browserAccounts.activeId());
  void refreshBrowserAccountSignIns(logger);
  const syncCpaAccounts = () => void syncBrowserAccountsFromCpa(logger).catch((error) => logger.warn("browser_accounts.cpa_sync_failed", {
    message: error instanceof Error ? error.message : String(error),
  }));
  syncCpaAccounts();
  setInterval(syncCpaAccounts, CPA_BROWSER_ACCOUNT_SYNC_MS).unref();
  setProviderBrowserHost(() => browserHost);
  registerIpc({ logger, stateStore });
  const trayAvailable = createTray(logger, stateStore.read().language);
  if (startHidden && !trayAvailable && !commandStartup) mainWindow.once("ready-to-show", () => showMainWindow());
  const launcherSmokeTest = LAUNCHER_SMOKE_TEST;
  let startupAuthenticationRefresh = Promise.resolve(browserHost.snapshot());
  await ensureRendererLoaded(mainWindow, logger);
  rendererLoaded = true;
  try {
    await browserHost.ready();
  } catch (error) {
    logger.warn("browser.ready_failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    scheduleFullIpcAfterPaint(() => {
      registerIpc({ logger, stateStore });
    }, {
      logger,
      skipReason: KEEP_UI_RESPONSIVE_SKIP_REASON,
    });
  }
  if (!launcherSmokeTest && stateStore.read().browserInteractionMode === "automatic") {
    // The local proxy (ProxyBridge) can still be starting when the app opens: loading chatgpt.com
    // through it then fails at once and the saved sign-in reads as signed out until the 30 s retry.
    startupAuthenticationRefresh = waitForProxyRoute(PROXY_STARTUP_WAIT_MS).then(() => browserHost.refreshAuthentication()).then((state) => {
      signInRetryWait.settle(state, logger);
      return state;
    }).catch((error) => {
      signInRetryWait.settle(error, logger);
      logger.warn("browser.session_refresh_failed", {
        ...navigationErrorForLog(error),
      });
      // A slow proxy or network at launch must not leave a saved sign-in looking signed out.
      scheduleAuthenticationRetry(logger);
      return browserHost.snapshot();
    });
  }
  if (!launcherSmokeTest) {
    void updateController.checkNow({ force: true }).catch((error) => {
      logger.warn("launcher.update_check_failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
    if (stateStore.read().automaticUpdates) updateController.startPeriodicChecks();
    autoInstaller.start();
    if (!IS_DEV_PROFILE) cpaUpdater.start();
  }
  if (launcherSmokeTest) {
    const smokeRuntimeRoot = runtimeRootProvider();
    if (app.isPackaged && !smokeRuntimeRoot) {
      throw new Error("Packaged launcher smoke test could not install its durable runtime");
    }
    const versionInvocation = runtimeSupervisor.runtimeCommand(["--version"]);
    const versionResult = spawnSync(versionInvocation.executable, versionInvocation.args, {
      cwd: versionInvocation.cwd,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    assertLauncherRuntimeVersion({
      runtimeRoot: smokeRuntimeRoot,
      result: versionResult,
    });
    const markerPath = process.env.CODEX_WEB_GPT_SMOKE_FILE?.trim();
    if (!markerPath || !path.isAbsolute(markerPath)) {
      throw new Error("Packaged launcher smoke test requires an absolute CODEX_WEB_GPT_SMOKE_FILE");
    }
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, `${JSON.stringify({
      ok: true,
      version: app.getVersion(),
      platform: process.platform,
      packaged: app.isPackaged,
      runtimeVerified: true,
    })}\n`);
    await terminateLauncherSmoke({ app, browserHost, browserControl, mainWindow });
    return;
  }
  if (IS_DEV_PROFILE) {
    let config = null;
    try {
      config = runtimeSupervisor.readConfig();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("dev_profile.config_invalid", { message });
      publishOperation({ name: "dev-profile", status: "failed", message });
    }
    const state = stateStore.update({
      coreSetupComplete: Boolean(config),
      codexCatalogVerified: Boolean(config),
      mcpRuntimeInstalled: config?.mode === "full",
      ...(config?.mode !== "full" ? { mcpSetupComplete: false, mcpGuideStep: 0 } : {}),
      codexRestartRequired: false,
      autoStart: false,
      experimentalBiggerContext: config?.experimentalBiggerContext === true,
      useSavedChats: config?.useSavedChats !== false,
      zeroRiskProEnabled: config?.zeroRiskProEnabled === true,
    });
    send("launcher:state-changed", state);
    logger.info("dev_profile.ready", {
      configured: Boolean(config),
      mode: config?.mode || null,
      coreHome: CORE_HOME,
      userData: launcherUserData,
    });
    if (config?.mode === "full") {
      void startupAuthenticationRefresh.then(() => runtimeSupervisor.startIfConfigured()).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.error("dev_profile.runtime_start_failed", { message });
        const failed = stateStore.update({ mcpSetupComplete: false });
        send("launcher:state-changed", failed);
      });
    }
  } else {
    runtimeStartupRetry = createRuntimeStartupRetry({
      logger,
      upgradePending: () => runtimeHost.managedRuntimeUpgradeRequired(),
      signedIn: () => browserHost?.snapshot()?.authenticated === true,
      // Never under a setup or bridge connect, a sign-in or other manual browser work, a ChatGPT
      // turn or an account switch: the upgrade restarts the bridge and checks the browser's page.
      busy: () => Boolean(quitting || shutdownInProgress || runtimeHost.currentOperation() || codexBridgeConnectInFlight
        || browserHost?.currentOperation() || browserHost?.activeTraceId || browserAccountsStatus().switching),
      run: () => trackRuntimeStartup(startManagedRuntime({
        logger, stateStore, startupAuthenticationRefresh: Promise.resolve(browserHost.snapshot()),
      })),
    });
    trackRuntimeStartup(startManagedRuntime({ logger, stateStore, startupAuthenticationRefresh })
      .then(() => runtimeStartupRetry.startupSettled()));
  }
  // From launch on, keep the bridge and MCP tunnel alive while the app is open; the supervisor
  // coalesces a watchdog start with any launch-time start that is still in flight.
  startBridgeWatchdog(logger, stateStore);
  // A blocked main loop freezes every window; this is the only thing that can tell afterwards.
  blockingCalls.attach((entry) => logger.warn("launcher.main_blocked", entry));
  // A stall no wrapped call explains gets the code that was waiting named by a paused stack.
  const stallProbe = createMainStallProbe({ logger });
  stallProbe.start();
  createMainStallMonitor({ logger, blockingCalls, probe: stallProbe }).start();
  const notifyPerson = ({ title, body }) => { if (Notification.isSupported()) new Notification({ title, body }).show(); };
  // A failing or full disk tears files and freezes the app with nothing else saying why (G:/H:, 2026-10-30).
  const diskHealth = createDiskHealthMonitor({ paths: [app.getPath("userData"), path.dirname(process.execPath)], logger, notify: notifyPerson });
  diskHealth.start();
  // Memory that keeps growing in one of the app's processes (a leak), told before it slows the machine.
  // A renderer's entry names the page(s) it hosts: role and origin, read only when an entry is written.
  const memoryWatch = createMemoryWatch({ appMetrics: () => app.getAppMetrics(), logger, notify: notifyPerson,
    describe: (pid) => describeRenderer(pid, { contents: () => electronWebContents.getAllWebContents(), roleOf: rendererRole }) });
  memoryWatch.start();
  app.on("will-quit", () => { diskHealth.stop(); memoryWatch.stop(); });

  app.on("activate", () => showMainWindow());
  app.on("will-quit", () => missionWorkflowRuntime?.dispose());
  app.on("before-quit", (event) => {
    if (exitCommitted) return;
    event.preventDefault();
    void requestQuit();
  });
  process.once("SIGINT", () => { void requestQuit(); });
  process.once("SIGTERM", () => { void requestQuit(); });
  launcherReadyForMcpCommand = true;
  dispatchMcpConnectorCommand();
}

void start().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  if (process.env.CODING_TOOLS_PERSIST_LOGS === "1") {
    try {
      fs.appendFileSync(path.join(app.getPath("logs"), "launcher-fatal.log"), `${new Date().toISOString()} ${error?.stack || error}\n`);
    } catch {}
  }
  // A version an update just placed that cannot start is undone: the previous one starts instead.
  try {
    if (app.isPackaged && handOffUpdateRecovery(path.dirname(process.execPath), { currentVersion: app.getVersion(), startFailed: message })) {
      app.exit(1);
      return;
    }
  } catch {}
  try {
    if (isMcpConnectorCommand(process.argv)) {
      if (app.isReady()) (mcpConnectorCommand || createMcpConnectorCommand({ app, run: () => undefined })).failStartup(mcpConnectorCommandAction(process.argv));
    } else if (!LAUNCHER_SMOKE_TEST) {
      dialog.showErrorBox("Coding Tools could not start", message);
    }
  } catch {}
  app.exit(1);
});
