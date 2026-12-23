import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type {
  BrowserAccount,
  BrowserAccountsStatus,
  BrowserState,
  CodexThreadAction,
  CodexThreadBinding,
  LauncherApi,
  McpTunnel,
  ProviderNetworkSnapshot,
  ProxyProfileRecord,
} from "../types";
import { needsPlatformSignIn, signInToPlatform } from "./platform-in-browser";
import "./chatgpt-browser-management.css";

const CONFIRM_WINDOW_MS = 4_000;
const DECODO_PREFIX = "decodo:";
// browser-host.cjs: every account's tabs together, and Codex's turns at once (the bridge's cap).
const TOTAL_TAB_CEILING = 15;
const CONCURRENT_TURNS = 5;
const KEEP_FINISHED_TABS_MINUTES = [5, 10, 20, 30, 60];
// mcp-connector-command.cjs's "busy" refusal: another operation still holds the browser.
const BROWSER_BUSY = "Finish the active browser or setup operation";

// Electron wraps a main-process error as "Error invoking remote method '<channel>': Error: …".
const ipcErrorText = (cause: unknown) => (cause && typeof cause === "object" && "message" in cause ? String(cause.message) : String(cause))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
// CHATGPT_SIGNED_OUT (electron/mcp-connector-setup.cjs): ChatGPT rejected a sign-in its session still reports.
const SIGN_IN_REJECTED = /no longer accepts this account's sign-in/;

const accountName = (account: BrowserAccount) => account.email ?? account.label;
// A loading/idle page is not a signed-out account. Keep each partition's own sign-in evidence.
const accountSignedIn = (account: BrowserAccount, activeId: string, authenticated?: boolean | null) =>
  account.id === activeId && authenticated === true ? true : account.signedIn;
const proxyAddress = (profile: ProxyProfileRecord) => `${profile.endpoint.host}:${profile.endpoint.port}`;

/** One session read at a time; a late reply from a hidden or superseded page never replaces its data. */
export function startBrowserThreadPoll(read: () => Promise<{ threads: CodexThreadBinding[] }>,
  publish: (threads: CodexThreadBinding[]) => void, intervalMs: number): () => void {
  let live = true, reading = false;
  const refresh = async () => {
    if (!live || reading) return;
    reading = true;
    try { const result = await read(); if (live) publish(result.threads); }
    catch { /* keep the last successful read; the next tick retries */ }
    finally { reading = false; }
  };
  void refresh();
  const timer = intervalMs ? window.setInterval(() => void refresh(), intervalMs) : undefined;
  return () => { live = false; if (timer !== undefined) window.clearInterval(timer); };
}

function ago(at: number | null | undefined) {
  if (!at) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString();
}

const PLAN_LABELS: Record<string, string> = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", team: "Business",
  business: "Business", enterprise: "Enterprise", edu: "Edu", education: "Edu" };
const ROLE_LABELS: Record<string, string> = { "account-owner": "Owner", "account-admin": "Admin", "standard-user": "Member" };

/** The card's plan pill and its one workspace line: the workspace, the role in it, and when it was checked. */
function planText(plan: BrowserAccount["plan"]) {
  const models = typeof plan?.solAvailable === "boolean" && plan.checkedAt
    ? `Model access up to ${plan.proAvailable ? "6 Pro" : plan.solAvailable ? "6 High" : "6 Instant"}` : undefined;
  if (!plan?.planCheckedAt) return { label: null, workspace: "Not checked yet", models };
  const role = Object.hasOwn(ROLE_LABELS, plan.workspaceRole ?? "") ? ROLE_LABELS[plan.workspaceRole!] : null;
  return {
    label: Object.hasOwn(PLAN_LABELS, plan.planType ?? "") ? PLAN_LABELS[plan.planType!] : null,
    workspace: [plan.workspaceStructure === "personal" ? "Personal" : plan.workspaceName || "Workspace", role,
      `checked ${ago(plan.planCheckedAt)}`].filter(Boolean).join(" · "),
    models,
  };
}

const TUNNEL_TONE: Record<McpTunnel["state"], string> = { ready: "ok", starting: "idle", stopped: "warn", failed: "error" };
const TUNNEL_LABEL: Record<McpTunnel["state"], string> = { ready: "Ready", starting: "Starting", stopped: "Stopped", failed: "Failed" };

// An automatic plan check holds a hidden ChatGPT window for up to 60 s. One that failed (ChatGPT
// never confirmed the workspace, or timed out) waits as long as a successful one before it runs
// again, instead of on every visit to this page; the account's Plan button still checks at once.
const PLAN_CHECK_MS = 300_000;
const failedPlanChecks = new Map<string, number>();
export function planCheckDue(account: BrowserAccount, key: string, now = Date.now(), failures = failedPlanChecks) {
  if (account.plan?.planCheckedAt && now - account.plan.planCheckedAt < PLAN_CHECK_MS) return false;
  const failedAt = failures.get(key);
  return failedAt === undefined || now - failedAt >= PLAN_CHECK_MS;
}

/**
 * What MCP setup may do for an account. Workspace details count for 5 minutes; older ones are not
 * a dead end any more: `refresh` says Connect reads them again first (2026-11-09: every card said
 * "Refresh required" with Connect greyed out, and each Refresh failed on its own).
 */
export function mcpAccountAccess(account: BrowserAccount, accounts: BrowserAccount[], now = Date.now()) {
  const fresh = (plan: BrowserAccount["plan"]) => Boolean(plan?.planCheckedAt && plan.userId && plan.workspaceId
    && now >= plan.planCheckedAt && now - plan.planCheckedAt < 300_000);
  const plan = account.plan;
  const knownRole = Object.hasOwn(ROLE_LABELS, plan?.workspaceRole ?? "");
  const verified = account.signedIn === true && fresh(plan) && knownRole
    && ["workspace", "personal"].includes(plan?.workspaceStructure ?? "");
  if (!verified) {
    return { allowed: false, refresh: account.signedIn === true, label: "Refresh required",
      detail: account.signedIn === true ? "Reads this account's workspace details again, then connects." : "Sign in to this account first." };
  }
  if (plan?.workspaceRole === "account-owner") return { allowed: true, refresh: false, label: "Can create and connect", detail: "Creates or connects this account's MCP connector." };
  if (plan?.workspaceStructure === "workspace") {
    const ownerAvailable = accounts.some(owner => owner.id !== account.id && owner.signedIn === true
      && fresh(owner.plan) && owner.plan?.workspaceId === plan.workspaceId && owner.plan?.workspaceStructure === "workspace"
      && owner.plan?.workspaceRole === "account-owner" && owner.plan?.userId !== plan.userId);
    return { allowed: true, refresh: false, label: "Use existing only", detail: ownerAvailable
      ? "Checks the existing connector. A signed-in owner of this workspace can create and publish it if needed."
      : "Checks the existing connector. Only a verified owner can create or publish one." };
  }
  return { allowed: false, refresh: false, label: "Owner required", detail: "Only the workspace owner can create the MCP connector. Sign in to the owner's account here." };
}

function connectorText(connector: BrowserAccount["connector"]) {
  if (!connector) return { tone: "idle", label: "Not set up", detail: "" };
  if (connector.error && (connector.errorAt ?? 0) >= (connector.okAt ?? 0)) {
    return { tone: "error", label: "Failed", detail: `${connector.error} · ${ago(connector.errorAt)}` };
  }
  return { tone: "ok", label: "Connected", detail: `confirmed ${ago(connector.okAt)}` };
}

type ConnectionResult = { state: "connecting" | "connected" | "failed"; detail: string; checkedAt: number; email: string | null;
  userId?: string; workspaceId?: string };

function connectionMatchesAccount(connection: ConnectionResult, account: BrowserAccount) {
  return connection.email === account.email
    && (!connection.userId || !account.plan?.userId || connection.userId === account.plan.userId)
    && (!connection.workspaceId || !account.plan?.workspaceId || connection.workspaceId === account.plan.workspaceId);
}

export interface BridgeSetup {
  mcpReady: boolean;
  bridgeReady: boolean;
  inspectionDisabled?: boolean;
  /** A Codex lists its models without the bridge, so it has no WebGPT models until it restarts. */
  codexRestartRequired?: boolean;
}

/**
 * ChatGPT browser management: every ChatGPT account the Browser tab holds, with what it is doing
 * (sign-in, plan, connector, proxy, tabs, sessions) and its settings, the Codex sessions bound to
 * them, and Decodo's sticky proxies to bind, one per account.
 */
export function ChatGptBrowserManagement({ api, browser, setup, setError, onOpenBrowser, active = true }: {
  api: LauncherApi;
  browser: BrowserState | null;
  setup: BridgeSetup;
  setError: (error: string | null) => void;
  /** Shows the Browser tab: a new account is signed in there. */
  onOpenBrowser?: () => void | Promise<void>;
  active?: boolean;
}) {
  const [accounts, setAccounts] = useState<BrowserAccountsStatus | null>(null);
  const [network, setNetwork] = useState<ProviderNetworkSnapshot | null>(null);
  const [threads, setThreads] = useState<CodexThreadBinding[]>([]);
  const [tunnels, setTunnels] = useState<McpTunnel[]>([]);
  const [connections, setConnections] = useState<Record<string, ConnectionResult>>({});
  const [connectionSummary, setConnectionSummary] = useState<string | null>(null);
  const connectingMcp = useRef(false);
  const planChecks = useRef(new Set<string>());
  // The actions running now, by key. Each control waits only on its own action (and the switch
  // buttons on a switch): one busy key once greyed out the whole page, so a Remove or a proxy check,
  // seconds on the busy hard disk, held every other button until it finished.
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());
  // Bulk delete: the accounts ticked on their cards.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let live = true;
    void api.browserAccounts().then(next => { if (live) setAccounts(next); }).catch(() => {});
    void api.providerSnapshot().then(next => { if (live) setNetwork(next); }).catch(() => {});
    void api.mcpTunnels().then(next => { if (live) setTunnels(next); }).catch(() => {});
    const offAccounts = api.onBrowserAccountsChanged(next => setAccounts(next));
    const offNetwork = api.onProviderNetworkChanged(next => setNetwork(next));
    const offTunnels = api.onMcpTunnelsChanged(next => setTunnels(next));
    return () => {
      live = false;
      offAccounts();
      offNetwork();
      offTunnels();
    };
  }, [api]);

  useEffect(() => {
    setConnections(previous => {
      const next = { ...previous };
      let changed = false;
      for (const id of Object.keys(previous)) {
        const account = accounts?.accounts.find(entry => entry.id === id);
        const signedIn = account ? accountSignedIn(account, accounts!.activeId, browser?.authenticated) : undefined;
        if (!account || signedIn === false || !connectionMatchesAccount(previous[id], account)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [accounts, browser?.authenticated, connections]);

  // Ownership matters as well as count: replacing one account or rebinding a tab must refresh the
  // sessions too. A running turn refreshes usage every 15 s, with no overlapping/stale reads.
  const tabSignature = JSON.stringify((browser?.tabs ?? []).map(tab => [tab.id, tab.status, tab.accountId, tab.threadId]));
  const accountSignature = JSON.stringify(accounts?.accounts.map(account => account.id) ?? []);
  const turnRunning = (browser?.tabs ?? []).some(tab => tab.status === "running");
  useEffect(() => {
    if (!active) return;
    return startBrowserThreadPoll(() => api.codexThreads(), setThreads, turnRunning ? 15_000 : 0);
  }, [api, tabSignature, accountSignature, turnRunning, active]);

  const run = useCallback(async (key: string, action: () => Promise<unknown>) => {
    setError(null);
    setInFlight(current => new Set(current).add(key));
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setInFlight(current => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }, [setError]);
  const isRunning = useCallback((key: string) => inFlight.has(key), [inFlight]);

  useEffect(() => { if (active) planChecks.current.clear(); }, [active]);

  // Check each signed-in partition once on entry. Capabilities never stand in for a subscription.
  useEffect(() => {
    if (!active || !accounts || inFlight.has("connect-mcp") || setup.inspectionDisabled) return;
    let live = true;
    void (async () => {
      for (const account of accounts.accounts) {
        if (!live) break;
        const key = `${account.id}:${account.email ?? ""}`;
        const signedIn = accountSignedIn(account, accounts.activeId, browser?.authenticated);
        if (signedIn !== true) { planChecks.current.delete(key); continue; }
        if (planChecks.current.has(key) || !planCheckDue(account, key)) continue;
        planChecks.current.add(key);
        try {
          const next = await api.inspectBrowserAccount(account.id);
          failedPlanChecks.delete(key);
          if (live) setAccounts(next);
        } catch { failedPlanChecks.set(key, Date.now()); }
      }
    })();
    return () => { live = false; };
  }, [api, accounts, browser?.authenticated, setup.inspectionDisabled, inFlight, active]);

  /** Connects each account in turn; resolves to why each account's setup failed, by account id. */
  const connectAccounts = async (targets: BrowserAccount[]): Promise<Record<string, string>> => {
    const failures: Record<string, string> = {};
    if (connectingMcp.current) return failures;
    connectingMcp.current = true;
    try {
      await run("connect-mcp", async () => {
        setConnectionSummary(null);
        let connected = 0, skipped = 0, latest = accounts, stopped = false;
        const accessOf = (account: BrowserAccount, status: BrowserAccountsStatus | null) => {
          const signedIn = (entry: BrowserAccount) => accountSignedIn(entry, status?.activeId ?? "", browser?.authenticated) === true;
          return mcpAccountAccess({ ...account, signedIn: signedIn(account) },
            (status?.accounts ?? []).map(entry => ({ ...entry, signedIn: signedIn(entry) })));
        };
        for (const target of targets) {
          let account = target;
          let access = accessOf(account, latest);
          // Stale workspace details are read again here, so Connect is never stuck behind a Refresh.
          if (!access.allowed && access.refresh && !setup.inspectionDisabled) {
            setConnections(previous => ({ ...previous, [account.id]: { state: "connecting", detail: "Reading workspace details", checkedAt: Date.now(), email: account.email } }));
            try {
              latest = await api.inspectBrowserAccount(account.id);
              setAccounts(latest);
              account = latest.accounts.find(entry => entry.id === target.id) ?? account;
              access = accessOf(account, latest);
            } catch (cause) {
              const detail = ipcErrorText(cause);
              setConnections(previous => ({ ...previous, [account.id]: { state: "failed", detail, checkedAt: Date.now(), email: account.email } }));
              continue;
            }
          }
          if (!access.allowed) {
            skipped += 1;
            // Still unverified after reading again: ChatGPT gave no role this setup can use.
            const detail = !access.refresh ? access.detail : setup.inspectionDisabled
              ? "Workspace details are not read in Zero Risk mode." : "ChatGPT did not report this account's workspace role.";
            if (access.refresh || access.label === "Owner required") {
              setConnections(previous => ({ ...previous, [account.id]: { state: "failed", detail, checkedAt: Date.now(), email: account.email } }));
            }
            continue;
          }
          setConnections(previous => ({ ...previous, [account.id]: { state: "connecting", detail: "Setting up and checking this account's connector", checkedAt: Date.now(), email: account.email } }));
          try {
            const result = await api.createMcpConnector(account.id);
            if (result.connected !== true) throw new Error("ChatGPT did not confirm this account's connector connection.");
            connected += 1;
            const administrator = latest?.accounts.find(entry => entry.id === result.setupAccountId);
            const detail = administrator ? `set up by ${accountName(administrator)} (Owner)` : "confirmed just now";
            setConnections(previous => ({ ...previous, [account.id]: { state: "connected", detail, checkedAt: Date.now(), email: account.email,
              userId: result.binding?.userId, workspaceId: result.binding?.workspaceId } }));
          } catch (cause) {
            const detail = ipcErrorText(cause);
            failures[account.id] = detail;
            setConnections(previous => ({ ...previous, [account.id]: { state: "failed", detail, checkedAt: Date.now(), email: account.email } }));
            // Main already waited for the browser; still busy (a Codex turn, a sign-in) refuses every
            // account the same way, so the rest are left as they were instead of each failing.
            if (detail.startsWith(BROWSER_BUSY)) { stopped = true; break; }
          }
        }
        setConnectionSummary(`${connected} of ${targets.length} account${targets.length === 1 ? "" : "s"} connected${skipped ? ` · ${skipped} skipped` : ""}`
          + (stopped ? " · stopped: the browser is busy with another operation. Connect again when it finishes." : "."));
        await api.browserAccounts().then(setAccounts).catch(() => {});
        await api.mcpTunnels().then(setTunnels).catch(() => {});
      });
    } finally {
      connectingMcp.current = false;
    }
    return failures;
  };

  const proxies = useMemo(() => (network?.proxyProfiles ?? [])
    .filter(profile => !profile.archivedAt)
    .sort((a, b) => Number(b.id.startsWith(DECODO_PREFIX)) - Number(a.id.startsWith(DECODO_PREFIX)) || a.name.localeCompare(b.name)),
  [network]);

  if (!accounts) return <section className="cbm"><p className="cbm-muted">Loading accounts…</p></section>;

  const activeId = accounts.activeId;
  const pages = (browser?.tabs ?? []).filter(tab => tab.id !== "home");
  const tabsOf = (id: string) => pages.filter(tab => (tab.accountId
    ?? threads.find(thread => thread.threadId === tab.threadId)?.accountId
    ?? (tab.otherAccount ? null : activeId)) === id);
  const running = pages.filter(tab => tab.status === "running").length;
  const sessionsOf = (id: string) => threads.filter(thread => thread.accountId === id).length;
  const bound = accounts.accounts.filter(account => account.proxyProfileId).length;
  const decodoCount = proxies.filter(profile => profile.id.startsWith(DECODO_PREFIX)).length;
  // One switch at a time (the service refuses a second): adding switches to the new account too,
  // and so does Sign in on an account not in use (a sign-in holds switches until it ends).
  const switching = accounts.switching || isRunning("add") || isRunning("connect-mcp") || [...inFlight].some(key => key.startsWith("use:") || key.startsWith("signin:"));
  const removing = isRunning("remove-many") || isRunning("connect-mcp");
  const full = accounts.accounts.length >= accounts.maxAccounts;
  const chatRunning = browser?.status === "running" || running > 0;
  // A ticked account that has since gone (removed elsewhere) no longer counts.
  const ticked = accounts.accounts.filter(account => selected.has(account.id)).map(account => account.id);
  const signedInOf = (account: BrowserAccount) => accountSignedIn(account, activeId, browser?.authenticated) === true;
  const mcpAccounts = accounts.accounts.map(account => ({ ...account, signedIn: signedInOf(account) }));
  const canConnectMcp = mcpAccounts.some(account => {
    const access = mcpAccountAccess(account, mcpAccounts);
    return account.signedIn && (access.allowed || (access.refresh && !setup.inspectionDisabled));
  });
  const toggle = (id: string, on: boolean) => setSelected(previous => {
    const next = new Set(previous);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  return (
    <section className="cbm">
      <header className="cbm-header">
        <h1>ChatGPT browser management</h1>
        {/* A disabled button shows no tooltip of its own: the wrapper carries why it is off. */}
        <span title={full ? `The GPT Browser holds ${accounts.maxAccounts} accounts at most. Remove one below to add another.` : undefined}>
          <button
            className="cbm-button"
            disabled={switching || full}
            onClick={() => {
              // The new account opens in the Browser tab, where it signs in: go there at once and
              // watch it load, instead of a page here where nothing seemed to happen.
              onOpenBrowser?.();
              void run("add", () => api.addBrowserAccount());
            }}
            type="button"
          >
            {isRunning("add") ? "Adding…" : "Add account"}
          </button>
        </span>
      </header>

      <div className="cbm-stats" role="list" aria-label="Overview">
        <Stat label="Accounts" value={accounts.accounts.length} detail={`${accounts.accounts.filter(signedInOf).length} signed in`} />
        <Stat label="Tabs open" value={pages.length} detail={`of ${TOTAL_TAB_CEILING} · ${running} running`} />
        <Stat label="Codex sessions" value={threads.length} detail={`${threads.filter(t => t.running).length} running`}
          title={`Codex runs ${CONCURRENT_TURNS} turns at once`} />
        <Stat
          label="MCP"
          value={setup.mcpReady ? "Verified" : "Not verified"}
          tone={setup.mcpReady ? "ok" : "warn"}
          detail={`${1 + tunnels.length} tunnel${tunnels.length ? "s" : ""}`}
        />
        <Stat label="Proxies" value={`${bound}/${accounts.accounts.length}`} detail={`${decodoCount} from Decodo`} />
      </div>

      {setup.codexRestartRequired ? (
        <p className="cbm-notice" role="status">
          Codex has no WebGPT models yet: it started before the Codex bridge. Quit Codex fully, background process too, then reopen it.
        </p>
      ) : null}

      <div className="cbm-decodo-head">
        <p className="cbm-muted" role="status">{connectionSummary ?? ""}</p>
        <button className="cbm-button" disabled={switching || removing || chatRunning || !canConnectMcp}
          title={canConnectMcp ? "Connects every signed-in account, reading stale workspace details first" : "Sign in to an account first"}
          onClick={() => void connectAccounts(accounts.accounts)} type="button">
          {isRunning("connect-mcp") ? "Connecting accounts…" : "Connect all accounts"}
        </button>
      </div>

      {accounts.accounts.length > 1 ? (
        <BulkRemoveBar
          total={accounts.accounts.length}
          ticked={ticked}
          locked={removing}
          onSelectNotSignedIn={() => setSelected(new Set(accounts.accounts.filter(account => !signedInOf(account)).map(account => account.id)))}
          onClear={() => setSelected(new Set())}
          onRemove={() => void run("remove-many", async () => {
            const result = await api.removeBrowserAccounts(ticked);
            setSelected(new Set(result.failed.map(entry => entry.id)));
            if (result.failed.length) {
              throw new Error(`${result.removed.length} removed; ${result.failed.length} kept: ${result.failed[0].message}`);
            }
          })}
        />
      ) : null}

      <div className="cbm-cards">
        {accounts.accounts.map(account => (
          <AccountCard
            inspectionDisabled={setup.inspectionDisabled}
            account={account}
            connection={connections[account.id]}
            connect={() => connectAccounts([account])}
            api={api}
            authenticated={browser?.authenticated === true}
            isRunning={isRunning}
            chatRunning={chatRunning}
            canRemove={accounts.accounts.length > 1}
            inUse={account.id === activeId}
            key={account.id}
            removing={removing}
            switching={switching}
            selected={selected.has(account.id)}
            onSelect={accounts.accounts.length > 1 ? (on: boolean) => toggle(account.id, on) : undefined}
            maxTabs={accounts.maxTabsPerAccount}
            proxies={proxies}
            holders={mcpAccounts}
            run={run}
            onOpenBrowser={onOpenBrowser}
            sessions={sessionsOf(account.id)}
            threads={threads}
            tabs={tabsOf(account.id)}
            tunnel={tunnels.find(entry => entry.accountId === account.id)}
          />
        ))}
      </div>

      <BrowserSettings accounts={accounts} isRunning={isRunning} run={run} api={api} />

      <SessionsPanel
        accounts={accounts.accounts}
        isRunning={isRunning}
        onAction={(input) => run(`thread:${input.threadId}`, async () => setThreads((await api.codexThreadAction(input)).threads))}
        threads={threads}
      />

      <DecodoPanel api={api} network={network} run={run} isRunning={isRunning} />
    </section>
  );
}

/**
 * Bulk delete: tick accounts on their cards (or every account that is not signed in), then remove
 * them in one action, confirmed by a second click as a single Remove is. The Browser tab keeps at
 * least one account, so all of them ticked cannot be removed.
 */
function BulkRemoveBar({ total, ticked, locked, onSelectNotSignedIn, onClear, onRemove }: {
  total: number;
  ticked: string[];
  locked: boolean;
  onSelectNotSignedIn: () => void;
  onClear: () => void;
  onRemove: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const count = ticked.length;
  const all = count >= total;
  const remove = () => {
    if (!confirm) {
      setConfirm(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setConfirm(false), CONFIRM_WINDOW_MS);
      return;
    }
    window.clearTimeout(timer.current);
    setConfirm(false);
    onRemove();
  };
  return (
    <div className="cbm-bulk" role="toolbar" aria-label="Remove several accounts">
      <span className="cbm-muted">{count ? `${count} selected` : ""}</span>
      <button className="cbm-link" disabled={locked} onClick={onSelectNotSignedIn} type="button">Select not signed in</button>
      {count ? <button className="cbm-link" disabled={locked} onClick={onClear} type="button">Clear</button> : null}
      <button
        className={`cbm-button cbm-bulk-remove${confirm ? " is-danger" : ""}`}
        disabled={locked || !count || all}
        onClick={remove}
        title={all ? "Keep at least one account: the GPT Browser needs one" : undefined}
        type="button"
      >
        {confirm ? `Click again to remove ${count}` : count ? `Remove ${count} selected` : "Remove selected"}
      </button>
    </div>
  );
}

function Stat({ label, value, detail, tone, title }: { label: string; value: string | number; detail: string; tone?: "ok" | "warn"; title?: string }) {
  return (
    <div className="cbm-stat" role="listitem" title={title}>
      <span className="cbm-stat-label">{label}</span>
      <strong className={tone ? `is-${tone}` : undefined}>{value}</strong>
      <span className="cbm-muted">{detail}</span>
    </div>
  );
}

function AccountCard({
  account, api, authenticated, isRunning, chatRunning, canRemove, inUse, removing, switching, maxTabs, proxies, holders, run,
  sessions, tabs, threads, tunnel, selected = false, onSelect, onOpenBrowser, connection, connect, inspectionDisabled = false,
}: {
  /** Every bound Codex session: a tab's own one gives its tokens, model and effort. */
  threads: CodexThreadBinding[];
  /** Shows the Browser tab: after Use, and for Sign in, whose page opens there. */
  onOpenBrowser?: () => void | Promise<void>;
  account: BrowserAccount;
  /** Ticked for bulk delete; no tick box without `onSelect` (a single account cannot be removed). */
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  api: LauncherApi;
  authenticated: boolean;
  /** Whether the action with this key runs now; each control waits only on its own. */
  isRunning: (key: string) => boolean;
  chatRunning: boolean;
  canRemove: boolean;
  inUse: boolean;
  /** A bulk delete runs: tick boxes and Remove wait for it. */
  removing: boolean;
  /** An account switch runs (one at a time): the switch buttons wait for it. */
  switching: boolean;
  maxTabs: number;
  proxies: ProxyProfileRecord[];
  holders: BrowserAccount[];
  run: (key: string, action: () => Promise<unknown>) => Promise<void>;
  sessions: number;
  tabs: BrowserState["tabs"];
  /** This account's own MCP tunnel (#674), if it has one. */
  tunnel: McpTunnel | undefined;
  connection: ConnectionResult | undefined;
  /** Resolves to why each account's setup failed, by account id. */
  connect: () => Promise<Record<string, string>>;
  inspectionDisabled?: boolean;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [tabsOpen, setTabsOpen] = useState(false);
  const confirmTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);

  const proxy = account.proxyProfileId ? proxies.find(profile => profile.id === account.proxyProfileId) : undefined;
  const proxyMissing = Boolean(account.proxyProfileId) && (!proxy || !proxy.enabled);
  const holderOf = (profileId: string) => holders.find(other => other.id !== account.id && other.proxyProfileId === profileId);
  const runningTabs = tabs.filter(tab => tab.status === "running").length;
  // Every account keeps its own sign-in: the one in use from its live page, the others from their
  // own saved session (null until read).
  const signedIn = inUse && authenticated ? true : account.signedIn;
  const plan = planText(account.plan);
  const mcpAccess = mcpAccountAccess({ ...account, signedIn: signedIn === true }, holders);
  const canConnect = mcpAccess.allowed || (mcpAccess.refresh && !inspectionDisabled);
  const observedAt = Math.max(account.connector?.okAt ?? 0, account.connector?.errorAt ?? 0);
  const connectionCheck = signedIn !== false && connection && connectionMatchesAccount(connection, account)
    && (connection.state === "connecting" || connection.checkedAt >= observedAt) ? connection : undefined;
  // Losing creation authority does not disconnect a previously confirmed connector. Stale workspace
  // details are no state of the connector: Connect reads them again itself.
  const connector = signedIn === false
    ? { tone: "warn", label: "Not connected", detail: "" }
    : connectionCheck
      ? { tone: connectionCheck.state === "connected" ? "ok" : connectionCheck.state === "failed" ? "error" : "idle",
        label: connectionCheck.state === "connected" ? "Connected" : connectionCheck.state === "failed" ? "Failed" : "Connecting…", detail: connectionCheck.detail }
      : !mcpAccess.allowed && !mcpAccess.refresh && !account.connector?.okAt
        ? { tone: "warn", label: mcpAccess.label, detail: "" }
        : connectorText(account.connector);
  const signIn = signedIn === null ? "Checking sign-in…" : signedIn ? "Signed in" : "Not signed in";
  // Live 2026-11-17: ChatGPT revoked accounts' sign-ins while /api/auth/session still gave a token, so
  // their cards said "Signed in". Connect MCP tells (CHATGPT_SIGNED_OUT); the card then asks to sign in again.
  const rejected = signedIn === true && connector.tone === "error" && SIGN_IN_REJECTED.test(connector.detail);
  const fill = Math.min(100, Math.round((tabs.length / account.maxTabs) * 100));

  // Use and Sign in end in the Browser tab: the account's page (or its sign-in) opens there.
  const use = () => run(`use:${account.id}`, async () => {
    await api.switchBrowserAccount(account.id);
    await onOpenBrowser?.();
  });
  const signInNow = () => run(`signin:${account.id}`, async () => {
    if (!inUse) await api.switchBrowserAccount(account.id);
    await onOpenBrowser?.();
    await api.openLogin(rejected ? { again: true } : undefined);
  });
  // Connect MCP stopped at OpenAI Platform's sign-in. On Windows it happens in the person's Chrome and stays
  // in this account's session, then Connect runs again; elsewhere Platform's login opens in the Browser tab.
  const platformSignIn = () => run(`platform:${account.id}`, async () => {
    if (await signInToPlatform({ api, accountId: account.id, showBrowser: onOpenBrowser })) await connect();
  });
  // A Connect that stops there starts that sign-in at once (2026-11-18). Its own second Connect does not,
  // so a sign-in that did not take is shown, not opened again.
  const connectNow = async () => {
    const failures = await connect();
    if (needsPlatformSignIn(failures[account.id])) await platformSignIn();
  };

  const remove = () => {
    if (!confirmRemove) {
      setConfirmRemove(true);
      window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmRemove(false), CONFIRM_WINDOW_MS);
      return;
    }
    window.clearTimeout(confirmTimer.current);
    setConfirmRemove(false);
    void run(`remove:${account.id}`, () => api.removeBrowserAccount(account.id));
  };

  return (
    <article className={`cbm-card${inUse ? " is-active" : ""}`} aria-label={accountName(account)}>
      <header className="cbm-card-head">
        {onSelect ? (
          <input
            aria-label={`Select ${accountName(account)} to remove`}
            checked={selected}
            className="cbm-select"
            disabled={removing}
            onChange={(event: ChangeEvent<HTMLInputElement>) => onSelect(event.target.checked)}
            type="checkbox"
          />
        ) : null}
        <i className={`cbm-dot${signedIn === null ? "" : signedIn ? " is-on" : " is-warn"}`} aria-label={signIn} role="img" title={signIn} />
        <div className="cbm-card-title">
          <strong title={account.label}>{accountName(account)}</strong>
          {account.email ? <span className="cbm-muted">{account.label}</span> : null}
        </div>
        {inUse ? <span className="cbm-pill is-accent">In use</span> : null}
        {plan.label ? <span className="cbm-pill" title={plan.models}>{plan.label}</span> : null}
      </header>

      <dl className="cbm-facts">
        {signedIn !== true ? (
          <div>
            <dt>Sign-in</dt>
            <dd>
              <span className={`cbm-tone is-${signedIn === null ? "idle" : "warn"}`}>{signIn}</span>
              {signedIn === false ? (
                <button
                  className="cbm-link"
                  disabled={isRunning(`signin:${account.id}`) || (!inUse && (switching || removing)) || (inUse && chatRunning)}
                  onClick={() => void signInNow()}
                  title={inUse ? "Opens ChatGPT's sign-in in the Browser tab" : "Switches the Browser tab to this account and opens ChatGPT's sign-in"}
                  type="button"
                >
                  {isRunning(`signin:${account.id}`) ? "Opening…" : "Sign in"}
                </button>
              ) : null}
            </dd>
          </div>
        ) : null}
        {rejected ? (
          <div>
            <dt>Sign-in</dt>
            <dd>
              <span className="cbm-tone is-warn">ChatGPT rejected this sign-in</span>
              <button
                className="cbm-link"
                disabled={isRunning(`signin:${account.id}`) || (!inUse && (switching || removing)) || (inUse && chatRunning)}
                onClick={() => void signInNow()}
                title="Signs this account in again, replacing the sign-in ChatGPT no longer accepts"
                type="button"
              >
                {isRunning(`signin:${account.id}`) ? "Opening…" : "Sign in again"}
              </button>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Workspace</dt>
          <dd>
            <span className="cbm-muted" title={plan.models}>{plan.workspace}</span>
            {signedIn ? (
              <button className="cbm-link" disabled={isRunning(`plan:${account.id}`) || isRunning("connect-mcp") || inspectionDisabled} onClick={() => void run(`plan:${account.id}`, () => api.inspectBrowserAccount(account.id))} type="button">
                {isRunning(`plan:${account.id}`) ? "Checking…" : "Refresh"}
              </button>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>MCP</dt>
          <dd className="cbm-connector" role="status">
            <span className={`cbm-tone is-${connector.tone}`}>{connector.label}</span>
            {connector.detail ? <span className={`cbm-muted${connector.tone === "error" ? " is-error" : ""}`} title={connector.detail}>{connector.detail}</span> : null}
          </dd>
        </div>
        {tunnel ? (
          <div>
            <dt>Tunnel</dt>
            <dd>
              <span className={`cbm-tone is-${TUNNEL_TONE[tunnel.state]}`}>{TUNNEL_LABEL[tunnel.state]}</span>
              {tunnel.state === "failed" && tunnel.detail ? <span className="cbm-muted is-error" title={tunnel.detail}> · {tunnel.detail}</span> : null}
              {tunnel.state === "failed" || tunnel.state === "stopped" ? (
                <button className="cbm-link" disabled={isRunning(`tunnel:${tunnel.id}`)} onClick={() => void run(`tunnel:${tunnel.id}`, () => api.reconnectMcpTunnel(tunnel.id))} type="button">
                  {isRunning(`tunnel:${tunnel.id}`) ? "Reconnecting…" : "Reconnect"}
                </button>
              ) : null}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Proxy</dt>
          <dd className="cbm-proxy">
            <select
              aria-label={`Proxy for ${accountName(account)}`}
              disabled={isRunning(`proxy:${account.id}`) || (inUse && chatRunning)}
              onChange={event => void run(`proxy:${account.id}`, () => api.setBrowserAccountProxy(account.id, event.target.value || null))}
              value={account.proxyProfileId ?? ""}
            >
              <option value="">Global Routing</option>
              {proxyMissing ? <option value={account.proxyProfileId!}>Missing proxy</option> : null}
              {proxies.map(profile => {
                const holder = holderOf(profile.id);
                return (
                  <option disabled={Boolean(holder) || !profile.enabled} key={profile.id} value={profile.id}>
                    {profile.name} · {proxyAddress(profile)}{holder ? ` (${accountName(holder)})` : ""}
                  </option>
                );
              })}
            </select>
            {proxy || proxyMissing ? (
              <div className="cbm-proxy-meta">
                <span className={`cbm-muted${proxyMissing || proxy?.lastError ? " is-error" : ""}`}>
                  {proxyMissing ? "Bound proxy is gone; using Global Routing"
                    : proxy!.lastError ?? (proxy!.latencyMs !== undefined ? `${proxy!.latencyMs} ms` : "Not checked")}
                </span>
                {proxy ? (
                  <button className="cbm-link" disabled={isRunning(`check:${proxy.id}`)} onClick={() => void run(`check:${proxy.id}`, () => api.testProxyProfile(proxy.id))} type="button">
                    {isRunning(`check:${proxy.id}`) ? "Checking…" : "Check"}
                  </button>
                ) : null}
              </div>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>Tabs</dt>
          <dd className="cbm-meter-row">
            <button
              aria-controls={`cbm-tabs-${account.id}`}
              aria-expanded={tabsOpen}
              className="cbm-tabs-toggle"
              onClick={() => setTabsOpen(open => !open)}
              type="button"
            >
              <span className="cbm-meter" aria-hidden><span style={{ width: `${fill}%` }} /></span>
              <span className="cbm-muted">
                {tabs.length} of {account.maxTabs}{runningTabs ? ` · ${runningTabs} running` : ""}
                {sessions ? ` · ${sessions} Codex session${sessions === 1 ? "" : "s"}` : ""}
              </span>
              <svg aria-hidden className="cbm-chevron" height="12" viewBox="0 0 12 12" width="12">
                <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
              </svg>
            </button>
          </dd>
          <AccountTabs id={`cbm-tabs-${account.id}`} open={tabsOpen} tabs={tabs} threads={threads} />
        </div>
      </dl>

      <div className="cbm-card-settings">
        <div className="cbm-setting">
          <span>Max tabs</span>
          <div className="cbm-segments" role="radiogroup" aria-label={`Max tabs for ${accountName(account)}`}>
            {Array.from({ length: maxTabs }, (_unused, index) => index + 1).map(value => (
              <button
                aria-checked={account.maxTabs === value}
                className={account.maxTabs === value ? "is-selected" : undefined}
                disabled={isRunning(`tabs:${account.id}`)}
                key={value}
                onClick={() => void run(`tabs:${account.id}`, () => api.setBrowserAccountSettings(account.id, { maxTabs: value }))}
                role="radio"
                type="button"
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        <label className="cbm-setting cbm-switch">
          <span>Takes new sessions</span>
          <input
            checked={account.acceptsNewSessions}
            disabled={isRunning(`accepts:${account.id}`)}
            onChange={event => void run(`accepts:${account.id}`, () => api.setBrowserAccountSettings(account.id, { acceptsNewSessions: event.target.checked }))}
            type="checkbox"
          />
        </label>
      </div>

      <footer className="cbm-card-actions">
        <button className="cbm-button" disabled={switching || removing || chatRunning || signedIn !== true || !canConnect || isRunning(`remove:${account.id}`)}
          onClick={() => void connectNow()} title={signedIn === true ? mcpAccess.detail : "Sign in to this account first"} type="button">
          {connectionCheck?.state === "connecting" ? "Connecting…" : connectionCheck?.state === "connected" ? "Check connection" : "Connect MCP"}
        </button>
        {connector.tone === "error" && needsPlatformSignIn(connector.detail) ? (
          <button className="cbm-button" disabled={switching || removing || isRunning(`remove:${account.id}`)} onClick={() => void platformSignIn()}
            title="Signs in to OpenAI Platform with this account in your Chrome, keeps it for this account, then connects again" type="button">
            {isRunning(`platform:${account.id}`) ? "Signing in…" : "Sign in to OpenAI Platform"}
          </button>
        ) : null}
        {!inUse ? (
          <button className="cbm-button" disabled={switching || removing || isRunning(`remove:${account.id}`)} onClick={() => void use()} type="button">
            {isRunning(`use:${account.id}`) ? "Switching…" : "Use in Browser tab"}
          </button>
        ) : null}
        {canRemove ? (
          <button className={`cbm-link${confirmRemove ? " is-danger" : ""}`} disabled={removing || isRunning(`remove:${account.id}`) || (inUse && (chatRunning || switching))} onClick={remove} type="button">
            {confirmRemove ? "Click again to remove" : "Remove"}
          </button>
        ) : null}
      </footer>
    </article>
  );
}

const TAB_STATUS: Record<BrowserState["tabs"][number]["status"], { label: string; dot: string }> = {
  running: { label: "Running", dot: " is-on" },
  ready: { label: "Finished", dot: "" },
  loading: { label: "Loading", dot: "" },
  testing: { label: "Testing", dot: " is-on" },
  idle: { label: "Idle", dot: "" },
  "signed-out": { label: "Signed out", dot: " is-warn" },
  error: { label: "Failed", dot: " is-warn" },
  aborted: { label: "Stopped", dot: " is-warn" },
};

/** 45 s, 12 min 5 s, 1 h 4 min. */
function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const tokenCount = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** Re-renders every `ms` while `on`: the drawer's clocks tick only while it is open. */
function useNow(on: boolean, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [on, ms]);
  return now;
}

/**
 * The account's tabs, opened from its Tabs row: each with how long it has run (or ran, and when it
 * closes if left idle) and its Codex session's tokens, model and effort. Slides open and shut.
 */
function AccountTabs({ id, open, tabs, threads }: {
  id: string;
  open: boolean;
  tabs: BrowserState["tabs"];
  threads: CodexThreadBinding[];
}) {
  const now = useNow(open);
  return (
    <dd aria-hidden={!open} className={`cbm-tab-drawer${open ? " is-open" : ""}`} id={id}>
      <div className="cbm-tab-drawer-inner">
        {tabs.length ? (
          <ul className="cbm-tab-list">
            {tabs.map(tab => {
              const thread = tab.threadId ? threads.find(entry => entry.threadId === tab.threadId) : undefined;
              const status = TAB_STATUS[tab.status] ?? { label: tab.status, dot: "" };
              const timing = tab.status === "running" && tab.startedAt ? `Running ${duration(now - tab.startedAt)}`
                : tab.finishedAt && tab.startedAt ? `Ran ${duration(tab.finishedAt - tab.startedAt)}`
                  : tab.startedAt ? `Open ${duration(now - tab.startedAt)}` : null;
              const closes = tab.closesAt ? (tab.active ? "open now" : `closes in ${duration(tab.closesAt - now)}`) : null;
              const session = [
                thread?.tokensUsed != null ? `${tokenCount.format(thread.tokensUsed)} tokens` : null,
                thread?.model ? [thread.model, thread.effort].filter(Boolean).join(" · ") : null,
              ].filter(Boolean);
              return (
                <li className="cbm-tab-row" key={tab.id}>
                  <div className="cbm-tab-row-head">
                    <i aria-hidden className={`cbm-dot${status.dot}`} />
                    <strong title={thread?.title ?? tab.title}>{thread?.title ?? tab.title}</strong>
                    <span className="cbm-pill">{status.label}</span>
                  </div>
                  <span className="cbm-muted">
                    {[timing, closes].filter(Boolean).join(" · ") || "Just opened"}
                    {session.length ? ` · ${session.join(" · ")}` : thread ? "" : " · not a Codex session"}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : <p className="cbm-muted">No tabs open on this account.</p>}
      </div>
    </dd>
  );
}

function BrowserSettings({ accounts, isRunning, run, api }: {
  accounts: BrowserAccountsStatus;
  isRunning: (key: string) => boolean;
  run: (key: string, action: () => Promise<unknown>) => Promise<void>;
  api: LauncherApi;
}) {
  return (
    <section className="cbm-panel" aria-label="Browser settings">
      <div>
        <h2>Browser settings</h2>
        <p className="cbm-muted">
          Each account holds up to {accounts.maxTabsPerAccount} tabs, all accounts together up to {TOTAL_TAB_CEILING}; Codex runs up to {CONCURRENT_TURNS} turns at once.
        </p>
      </div>
      <div className="cbm-fields">
        <label>
          <span>New sessions start on</span>
          <select
            disabled={isRunning("settings:new")}
            onChange={event => void run("settings:new", () => api.setBrowserAccountsSettings({ newSessions: event.target.value }))}
            value={accounts.settings.newSessions}
          >
            <option value="active">The account in use</option>
            <option value="balance">The least busy account</option>
            {accounts.accounts.map(account => <option key={account.id} value={account.id}>Always {accountName(account)}</option>)}
          </select>
        </label>
        <label>
          <span>Keep finished tabs open</span>
          <select
            disabled={isRunning("settings:keep")}
            onChange={event => void run("settings:keep", () => api.setBrowserAccountsSettings({ keepFinishedTabsMinutes: Number(event.target.value) }))}
            value={accounts.settings.keepFinishedTabsMinutes}
          >
            {KEEP_FINISHED_TABS_MINUTES.map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
          </select>
        </label>
      </div>
      <p className="cbm-muted">
        {accounts.settings.newSessions === "balance"
          ? "A new session goes to the account with the fewest open tabs, then the fewest sessions today, among signed-in accounts that take new sessions. An account whose sign-in ChatGPT rejected is skipped until it is signed in again."
          : "A session stays on the account it started on; move it below."}
      </p>
    </section>
  );
}

/**
 * Codex sessions and the account each one runs on. A session keeps its account and reopens its saved
 * chat there; archiving or deleting it in Codex does the same to that chat (and so do these buttons).
 */
function SessionsPanel({ accounts, threads, isRunning, onAction }: {
  accounts: BrowserAccount[];
  threads: CodexThreadBinding[];
  isRunning: (key: string) => boolean;
  onAction: (input: CodexThreadAction) => Promise<void>;
}) {
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const confirmTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);
  const accountLabel = (id: string) => {
    const account = accounts.find(entry => entry.id === id);
    return account ? accountName(account) : "Removed account";
  };
  const remove = (threadId: string) => {
    if (confirmDelete !== threadId) {
      setConfirmDelete(threadId);
      window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmDelete(null), CONFIRM_WINDOW_MS);
      return;
    }
    window.clearTimeout(confirmTimer.current);
    setConfirmDelete(null);
    void onAction({ threadId, action: "delete" });
  };

  return (
    <section className="cbm-panel" aria-label="Codex sessions">
      <div>
        <h2>Codex sessions</h2>
        <p className="cbm-muted">
          {threads.length
            ? "Each session stays on its account and reopens its own chat there."
            : "A Codex session joins an account on its first turn."}
        </p>
      </div>
      {threads.length ? (
        <div className="cbm-list" role="table" aria-label="Codex sessions">
          {threads.map(thread => {
            const archived = thread.chats.length > 0 && thread.chats.every(chat => chat.archived);
            const disabled = isRunning(`thread:${thread.threadId}`) || thread.running;
            return (
              <div className="cbm-row" key={thread.threadId} role="row">
                <div className="cbm-account" role="cell">
                  <i className={`cbm-dot${thread.running ? " is-on" : ""}`} aria-hidden />
                  <div>
                    <strong title={thread.threadId}>{thread.title ?? `Session ${thread.threadId.slice(0, 8)}`}</strong>
                    <span className="cbm-muted">{thread.running ? "Running" : `Last used ${ago(thread.lastUsedAt)}`}</span>
                  </div>
                </div>
                <div className="cbm-tabs" role="cell">
                  <strong>{thread.chats.length}</strong>
                  <span className="cbm-muted">{archived ? "archived" : thread.chats.length === 1 ? "chat" : "chats"}</span>
                </div>
                <div className="cbm-proxy" role="cell">
                  <select
                    aria-label={`Account for ${thread.title ?? thread.threadId}`}
                    disabled={disabled}
                    onChange={event => void onAction({ threadId: thread.threadId, action: "move", accountId: event.target.value })}
                    value={thread.accountId}
                  >
                    {accounts.some(entry => entry.id === thread.accountId)
                      ? null
                      : <option value={thread.accountId}>{accountLabel(thread.accountId)}</option>}
                    {accounts.map(entry => <option key={entry.id} value={entry.id}>{accountName(entry)}</option>)}
                  </select>
                  <span className="cbm-muted">
                    {isRunning(`thread:${thread.threadId}`) ? "Working…" : "Moving starts a new chat on that account"}
                  </span>
                </div>
                <div className="cbm-actions" role="cell">
                  {thread.chats.length ? (
                    <button
                      className="cbm-link"
                      disabled={disabled}
                      onClick={() => void onAction({ threadId: thread.threadId, action: archived ? "unarchive" : "archive" })}
                      type="button"
                    >
                      {archived ? "Unarchive" : "Archive"}
                    </button>
                  ) : null}
                  <button
                    className={`cbm-link${confirmDelete === thread.threadId ? " is-danger" : ""}`}
                    disabled={disabled}
                    onClick={() => thread.chats.length ? remove(thread.threadId) : void onAction({ threadId: thread.threadId, action: "forget" })}
                    title={thread.chats.length ? "Deletes this session's chats on ChatGPT" : "Forgets this session's account"}
                    type="button"
                  >
                    {thread.chats.length ? (confirmDelete === thread.threadId ? "Click again" : "Delete") : "Forget"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function DecodoPanel({ api, network, run, isRunning }: {
  api: LauncherApi;
  network: ProviderNetworkSnapshot | null;
  run: (key: string, action: () => Promise<unknown>) => Promise<void>;
  isRunning: (key: string) => boolean;
}) {
  const saved = network?.decodo;
  const [draft, setDraft] = useState({ username: "", password: "", country: "", count: "10", sessionMinutes: "60" });
  useEffect(() => {
    if (!saved) return;
    setDraft(current => ({
      ...current,
      username: saved.username,
      country: saved.country.toUpperCase(),
      count: String(saved.count),
      sessionMinutes: String(saved.sessionMinutes),
    }));
  }, [saved?.username, saved?.country, saved?.count, saved?.sessionMinutes]);
  const decodoCount = (network?.proxyProfiles ?? []).filter(profile => profile.id.startsWith(DECODO_PREFIX) && !profile.archivedAt).length;
  const field = (key: keyof typeof draft) => ({
    value: draft[key],
    onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft(current => ({ ...current, [key]: event.target.value })),
  });
  const save = () => api.saveDecodo({
    username: draft.username,
    country: draft.country.trim().toLowerCase(),
    count: Number(draft.count),
    sessionMinutes: Number(draft.sessionMinutes),
    ...(draft.password ? { password: draft.password } : {}),
  });

  return (
    <section className="cbm-panel cbm-decodo" aria-label="Decodo proxies">
      <div className="cbm-decodo-head">
        <div>
          <h2>Decodo proxies</h2>
          <p className="cbm-muted">
            {saved?.lastError
              ? <span className="is-error">{saved.lastError}</span>
              : saved?.lastSyncAt
                ? `${decodoCount} proxies · synced ${new Date(saved.lastSyncAt).toLocaleString()}`
                : "Sticky sessions from your Decodo proxy user, one per account."}
          </p>
        </div>
        <div className="cbm-decodo-actions">
          <button
            className="cbm-link"
            disabled={isRunning("assign")}
            onClick={() => void run("assign", () => api.assignBrowserAccountProxies())}
            type="button"
          >
            Give each account its own
          </button>
          <button
            className="cbm-button"
            disabled={isRunning("decodo-sync") || !draft.username || (!draft.password && !saved?.hasPassword)}
            onClick={() => void run("decodo-sync", async () => {
              await save();
              setDraft(current => ({ ...current, password: "" }));
              await api.syncDecodo();
            })}
            type="button"
          >
            {isRunning("decodo-sync") ? "Syncing…" : "Sync from Decodo"}
          </button>
        </div>
      </div>
      <div className="cbm-fields">
        <label><span>Proxy username</span><input autoComplete="off" spellCheck={false} {...field("username")} /></label>
        <label>
          <span>Password</span>
          <input autoComplete="new-password" placeholder={saved?.hasPassword ? "Saved" : ""} type="password" {...field("password")} />
        </label>
        <label><span>Country</span><input maxLength={2} placeholder="Any" spellCheck={false} {...field("country")} /></label>
        <label><span>Proxies</span><input inputMode="numeric" {...field("count")} /></label>
        <label><span>Session (min)</span><input inputMode="numeric" {...field("sessionMinutes")} /></label>
      </div>
    </section>
  );
}
