/**
 * DEV-ONLY stand-in for the preload bridge, so the renderer can run in a
 * normal browser (`vite` without Electron). It is imported dynamically from
 * main.tsx behind `import.meta.env.DEV`, so production builds drop it.
 *
 * Console helpers (browser devtools):
 *   __cinderhashMock.failNextConnect("NO_WORKING_PROFILE")
 *   __cinderhashMock.rejectNext("runDiagnostics")   // next call of that method rejects
 *   __cinderhashMock.setDiscordInstalled(false)
 *   __cinderhashMock.setDistribution("portable")
 *   __cinderhashMock.failNextSystemWide("ELEVATION_DECLINED") // next enable/apply/disable fails with that code
 *   __cinderhashMock.dropRules()                    // as if Windows lost the rules (list shows as not applied)
 *   __cinderhashMock.resetSettings()                // back to defaults (first-run tour shows again after reload)
 *   __cinderhashMock.setUpdate("ready")             // any UpdateState; "available" etc. use version 1.2.0
 *   __cinderhashMock.failNextUpdate()               // the next check fails
 *
 * "Check now" plays the whole update flow (checking → available → downloading → ready).
 * For updates the mock behaves like an installed build (portable: setDistribution("portable")).
 *
 * Settings survive a page reload (sessionStorage), like the real settings file
 * survives a restart, so first-run behaviour can be checked end to end.
 *
 * Query parameters put the preview into a fixed state (used for the README screenshots):
 *   ?lang=en             language
 *   ?state=connected     start connected (with traffic)
 *   ?systemWide=on       system-wide mode on, rules applied
 *   ?dist=installed      installed | portable | dev (the default)
 *   ?update=ready        initial update state (any UpdateState, or "off" for the development text)
 *   ?view=settings       home | diagnostics | settings | about
 *   ?scroll=system-wide  scroll a [data-focus-target] / [data-tour] element to the top, or a pixel offset
 *   ?tour=1&tourStep=2   open the first-run tour at that step (without ?tour the tour stays closed)
 *   ?diag=run            start the connection test
 */
import { appDomainList } from "@shared/app-domains";
import {
  CONTACT_DISCORD,
  DEFAULT_SETTINGS,
  type ActionResult,
  type AppInfo,
  type CinderhashApi,
  type DiagnosticResult,
  type EngineErrorCode,
  type EngineStatus,
  type LogEntry,
  type LogLevel,
  type ProfileId,
  type Settings,
  type SystemWideErrorCode,
  type TrafficStats,
  type UpdateState,
  type UpdateStatus,
} from "@shared/ipc";
import { en } from "@/content/messages/en";
import { tr } from "@/content/messages/tr";

type ConcreteProfile = Exclude<ProfileId, "auto">;
type MethodName = keyof CinderhashApi;

const MOCK_PORT = 8881;

const zeroStats = (): TrafficStats => ({
  totalConnections: 0,
  activeConnections: 0,
  bytesUp: 0,
  bytesDown: 0,
});

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Rough round trip of a real ipcRenderer.invoke call. */
const IPC_LATENCY_MS = 8;

const SETTINGS_KEY = "cinderhash-mock-settings";

function loadStoredSettings(): Settings {
  try {
    const raw = sessionStorage.getItem(SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? { ...structuredClone(DEFAULT_SETTINGS), ...(parsed as Partial<Settings>) }
      : structuredClone(DEFAULT_SETTINGS);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

function storeSettings(settings: Settings): void {
  try {
    sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage may be unavailable; the mock then just forgets on reload.
  }
}

const UPDATE_STATES: readonly UpdateState[] = [
  "idle",
  "checking",
  "available",
  "downloading",
  "ready",
  "up-to-date",
  "error",
];
const MOCK_NEW_VERSION = "1.2.0";

function isUpdateState(value: string | null): value is UpdateState {
  return value !== null && (UPDATE_STATES as readonly string[]).includes(value);
}

function isDistribution(value: string | null): value is AppInfo["distribution"] {
  return value === "installed" || value === "portable" || value === "dev";
}

/** Fixed start state from the query string (see the header comment). Empty when there is none. */
function readPreviewParams(): URLSearchParams {
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
}

function applyPreviewSettings(settings: Settings, params: URLSearchParams): Settings {
  if (params.size === 0) return settings;
  const lang = params.get("lang");
  const systemWideOn = params.get("systemWide") === "on";
  return {
    ...settings,
    language: lang === "en" || lang === "tr" ? lang : settings.language,
    // A fixed preview never shows the first-run tour by accident; ?tour=1 asks for it.
    onboardingDone: params.get("tour") !== "1",
    systemWide: { ...settings.systemWide, enabled: systemWideOn || settings.systemWide.enabled },
  };
}

function waitFor(selector: string, timeoutMs = 4000): Promise<Element | null> {
  const deadline = performance.now() + timeoutMs;
  return new Promise((resolve) => {
    const seek = () => {
      const element = document.querySelector(selector);
      if (element || performance.now() > deadline) resolve(element);
      else setTimeout(seek, 50);
    };
    seek();
  });
}

/** Drives the real UI into the state the query string asks for (screen, scroll position, tour step). */
async function runPreviewScript(params: URLSearchParams): Promise<void> {
  if (params.size === 0) return;
  const t = params.get("lang") === "en" ? en : tr;
  if (!(await waitFor("nav button"))) return;
  const screens = ["home", "diagnostics", "settings", "about"];
  const index = screens.indexOf(params.get("view") ?? "home");
  if (index > 0) {
    // The app's own Ctrl+1..4 shortcut: no production code knows about the preview.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: String(index + 1), ctrlKey: true }));
    await delay(400);
  }
  if (params.get("diag") === "run") {
    const run = await waitFor('[data-tour="diagnostics-run"] button, button[data-tour="diagnostics-run"]');
    if (run instanceof HTMLElement) run.click();
  }
  const scroll = params.get("scroll");
  if (scroll) {
    await delay(200);
    const offset = Number(scroll);
    if (Number.isFinite(offset)) {
      document.querySelector("main > div")?.scrollTo({ top: offset });
    } else {
      const target = await waitFor(`[data-focus-target="${CSS.escape(scroll)}"], [data-tour="${CSS.escape(scroll)}"]`);
      target?.scrollIntoView({ block: "start" });
    }
  }
  const step = Number(params.get("tourStep") ?? "1");
  if (params.get("tour") === "1" && step > 1) {
    await waitFor("dialog[open] button");
    for (let i = 1; i < step; i++) {
      const next = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find(
        (button) => button.textContent.trim() === t.tour.next,
      );
      next?.click();
      await delay(500);
    }
  }
}

export function installDevMock(): void {
  const params = readPreviewParams();
  let settings: Settings = applyPreviewSettings(loadStoredSettings(), params);
  let status: EngineStatus = {
    state: "idle",
    activeProfile: null,
    port: null,
    connectedAt: null,
    stats: zeroStats(),
    errorCode: null,
    systemWide: {
      enabled: settings.systemWide.enabled,
      // After a reload the rules are assumed to match the stored list.
      appliedDomains: settings.systemWide.enabled ? appDomainList(settings.systemWide) : [],
      dnsServerRunning: settings.systemWide.enabled,
      forwarderRunning: false,
    },
  };
  const distParam = params.get("dist");
  const appInfo: AppInfo = {
    // A fixed preview shows the release version, like the packaged app.
    version: isDistribution(distParam) ? "1.1.0" : "1.1.0-dev",
    distribution: isDistribution(distParam) ? distParam : "dev",
    discordInstalled: true,
  };
  const updateParam = params.get("update");
  let update: UpdateStatus = {
    mode: updateParam === "off" ? "off" : appInfo.distribution === "portable" ? "notify" : "auto",
    state: "idle",
    currentVersion: appInfo.version,
    availableVersion: null,
    progress: null,
    lastCheckedAt: null,
    errorCode: null,
  };
  const updateListeners = new Set<(s: UpdateStatus) => void>();
  let failNextUpdate = false;
  const logs: LogEntry[] = [];
  const statusListeners = new Set<(s: EngineStatus) => void>();
  const logListeners = new Set<(e: LogEntry) => void>();
  const rejectQueue = new Set<MethodName>();
  let failNextCode: EngineErrorCode | null = null;
  let failNextSystemWideCode: SystemWideErrorCode | null = null;
  let attemptToken = 0;
  let trafficTimer: ReturnType<typeof setInterval> | undefined;
  let tick = 0;

  const emitUpdate = (patch: Partial<UpdateStatus>) => {
    update = { ...update, ...patch };
    for (const listener of updateListeners) listener({ ...update });
  };

  /** Puts the update state where it would be after a real check (version 1.2.0 for every "found" state). */
  const setUpdateState = (state: UpdateState) => {
    const found = state === "available" || state === "downloading" || state === "ready";
    emitUpdate({
      state,
      availableVersion: found ? MOCK_NEW_VERSION : null,
      progress: state === "downloading" ? 64 : null,
      lastCheckedAt: state === "idle" || state === "checking" ? null : Date.now() - 4 * 60_000,
      errorCode: state === "error" ? "CHECK_FAILED" : null,
    });
  };

  const emitStatus = (patch: Partial<EngineStatus>) => {
    status = { ...status, ...patch, stats: { ...(patch.stats ?? status.stats) } };
    for (const listener of statusListeners) listener(structuredClone(status));
  };

  const log = (level: LogLevel, code: string, detail?: string) => {
    const entry: LogEntry =
      detail === undefined ? { time: Date.now(), level, code } : { time: Date.now(), level, code, detail };
    logs.push(entry);
    if (logs.length > 300) logs.shift();
    for (const listener of logListeners) listener({ ...entry });
  };

  const maybeReject = (method: MethodName) => {
    if (rejectQueue.delete(method)) {
      throw new Error(`[mock] simulated failure of ${method}()`);
    }
  };

  const stopTraffic = () => {
    if (trafficTimer !== undefined) clearInterval(trafficTimer);
    trafficTimer = undefined;
  };

  const startTraffic = () => {
    stopTraffic();
    tick = 0;
    trafficTimer = setInterval(() => {
      tick += 1;
      // Mostly calm browsing, with a download burst every ~12 s.
      const burst = tick % 12 < 3 ? 1.5e6 + Math.random() * 2.5e6 : 0;
      const down = 18e3 + Math.random() * 90e3 + burst;
      const up = 4e3 + Math.random() * 16e3 + burst * 0.04;
      const stats = status.stats;
      emitStatus({
        stats: {
          bytesDown: stats.bytesDown + Math.round(down),
          bytesUp: stats.bytesUp + Math.round(up),
          totalConnections: stats.totalConnections + Math.round(Math.random() * 3),
          activeConnections: 4 + Math.round(Math.random() * 10),
        },
      });
    }, 1000);
  };

  const mock: CinderhashApi = {
    async getStatus() {
      await delay(IPC_LATENCY_MS);
      maybeReject("getStatus");
      return structuredClone(status);
    },

    async connect(): Promise<ActionResult> {
      maybeReject("connect");
      if (status.state === "connected" || status.state === "connecting") return { ok: true };
      const token = ++attemptToken;
      emitStatus({ state: "connecting", errorCode: null, stats: zeroStats() });
      log("info", "ENGINE_STARTING");
      await delay(500);

      const order: ConcreteProfile[] = settings.profile === "auto" ? ["light", "balanced"] : [settings.profile];
      for (const profile of order) {
        if (token !== attemptToken) return { ok: false, errorCode: "CANCELLED" };
        log("info", "PROFILE_PROBING", profile);
        await delay(1100);
      }
      if (token !== attemptToken) return { ok: false, errorCode: "CANCELLED" };

      if (failNextCode) {
        const code = failNextCode;
        failNextCode = null;
        log("error", "ENGINE_ERROR", code);
        emitStatus({ state: "error", errorCode: code, activeProfile: null, port: null, connectedAt: null });
        return { ok: false, errorCode: code };
      }

      const chosen = order[order.length - 1] ?? "balanced";
      log("success", "PROFILE_SELECTED", chosen);
      log("info", "PROXY_LISTENING", String(MOCK_PORT));
      log("success", "SYSTEM_PROXY_SET");
      if (status.systemWide.enabled) {
        log("info", "FORWARDER_LISTENING", "127.66.77.1:443");
        log("info", "UPDATE_RELAY_LISTENING", "127.0.0.1:18970");
        if (settings.systemWide.presets.discord) log("info", "DISCORD_UPDATER_ROUTED", "1");
      }
      emitStatus({
        state: "connected",
        activeProfile: chosen,
        port: MOCK_PORT,
        connectedAt: Date.now(),
        systemWide: { ...status.systemWide, forwarderRunning: status.systemWide.enabled },
      });
      startTraffic();
      return { ok: true };
    },

    async disconnect(): Promise<ActionResult> {
      maybeReject("disconnect");
      attemptToken += 1;
      stopTraffic();
      if (status.state === "idle") return { ok: true };
      emitStatus({ state: "disconnecting" });
      await delay(700);
      log("info", "SYSTEM_PROXY_RESTORED");
      if (status.systemWide.forwarderRunning && settings.systemWide.presets.discord) {
        log("info", "DISCORD_UPDATER_RESTORED");
      }
      log("info", "ENGINE_STOPPED");
      emitStatus({
        state: "idle",
        activeProfile: null,
        port: null,
        connectedAt: null,
        errorCode: null,
        systemWide: { ...status.systemWide, forwarderRunning: false },
      });
      return { ok: true };
    },

    async getSettings() {
      await delay(IPC_LATENCY_MS);
      maybeReject("getSettings");
      return structuredClone(settings);
    },

    async updateSettings(patch) {
      maybeReject("updateSettings");
      await delay(80);
      // Like the main process: the on/off flag only changes through enable/disableSystemWide.
      settings = {
        ...settings,
        ...patch,
        systemWide: { ...(patch.systemWide ?? settings.systemWide), enabled: settings.systemWide.enabled },
      };
      storeSettings(settings);
      log("info", "SETTINGS_SAVED");
      return structuredClone(settings);
    },

    async runDiagnostics(): Promise<DiagnosticResult[]> {
      maybeReject("runDiagnostics");
      await delay(2600);
      maybeReject("runDiagnostics");
      log("info", "DIAGNOSTICS_DONE");
      const rows: Array<[string, string, string, boolean, boolean, number | null]> = [
        ["discord", "Discord", "discord.com", false, true, 142],
        ["discord-gateway", "Discord gateway", "gateway.discord.gg", false, true, 97],
        ["discord-cdn", "Discord media", "cdn.discordapp.com", false, true, 121],
        ["roblox", "Roblox", "www.roblox.com", false, true, 188],
        ["wattpad", "Wattpad", "www.wattpad.com", false, false, null],
        ["wikipedia", "Wikipedia", "tr.wikipedia.org", true, true, 64],
      ];
      return rows.map(([id, label, host, direct, viaEngine, latencyMs]) => ({
        target: { id, label, host },
        direct,
        viaEngine,
        latencyMs,
      }));
    },

    async launchDiscord(): Promise<ActionResult> {
      maybeReject("launchDiscord");
      await delay(1200);
      if (!appInfo.discordInstalled) {
        log("warn", "DISCORD_NOT_FOUND");
        return { ok: false, errorCode: "DISCORD_NOT_FOUND" };
      }
      if (status.state !== "connected") return { ok: false, errorCode: "NOT_CONNECTED" };
      log("success", "DISCORD_RELAUNCHED");
      return { ok: true };
    },

    async enableSystemWide(): Promise<ActionResult> {
      maybeReject("enableSystemWide");
      // The real call waits for the Windows administrator prompt.
      await delay(1800);
      const code = takeSystemWideFailure();
      if (code) return { ok: false, errorCode: code };
      log("info", "DNS_SERVER_LISTENING", "127.0.0.1:53");
      const domains = appDomainList(settings.systemWide);
      if (domains.length > 0) log("success", "NAME_RULES_SET", String(domains.length));
      setSystemWide(true, domains);
      return { ok: true };
    },

    async applySystemWideDomains(): Promise<ActionResult> {
      maybeReject("applySystemWideDomains");
      if (!settings.systemWide.enabled) return { ok: true };
      await delay(1600);
      const code = takeSystemWideFailure();
      if (code) return { ok: false, errorCode: code };
      const domains = appDomainList(settings.systemWide);
      if (domains.length > 0) log("success", "NAME_RULES_SET", String(domains.length));
      else log("info", "NAME_RULES_REMOVED");
      setSystemWide(true, domains);
      return { ok: true };
    },

    async disableSystemWide(): Promise<ActionResult> {
      maybeReject("disableSystemWide");
      await delay(1500);
      const code = takeSystemWideFailure();
      if (code) return { ok: false, errorCode: code };
      if (status.systemWide.appliedDomains.length > 0) log("info", "NAME_RULES_REMOVED");
      setSystemWide(false, []);
      return { ok: true };
    },

    async repairNetwork(): Promise<ActionResult> {
      maybeReject("repairNetwork");
      await delay(1300);
      if (settings.systemWide.enabled) {
        const code = takeSystemWideFailure();
        if (code) return { ok: false, errorCode: code };
        if (status.systemWide.appliedDomains.length > 0) log("info", "NAME_RULES_REMOVED");
        setSystemWide(false, []);
      }
      log("success", "NETWORK_REPAIRED");
      return { ok: true };
    },

    async uninstall(): Promise<ActionResult> {
      maybeReject("uninstall");
      await delay(1500);
      console.info("[mock] uninstall(): the real app would clean up and quit now.");
      return { ok: true };
    },

    async getAppInfo() {
      await delay(IPC_LATENCY_MS);
      maybeReject("getAppInfo");
      return { ...appInfo };
    },

    async getLogs() {
      await delay(IPC_LATENCY_MS);
      maybeReject("getLogs");
      return logs.map((entry) => ({ ...entry }));
    },

    async getUpdateStatus() {
      await delay(IPC_LATENCY_MS);
      maybeReject("getUpdateStatus");
      return { ...update };
    },

    async checkForUpdates(): Promise<ActionResult> {
      maybeReject("checkForUpdates");
      if (update.mode === "off") return { ok: false, errorCode: "UPDATES_OFF" };
      if (update.state === "checking" || update.state === "downloading") return { ok: false, errorCode: "BUSY" };
      if (update.state === "ready") return { ok: true };
      emitUpdate({ state: "checking", errorCode: null, progress: null });
      await delay(1200);
      if (failNextUpdate) {
        failNextUpdate = false;
        log("warn", "APP_UPDATE_FAILED", "CHECK_FAILED");
        emitUpdate({ state: "error", errorCode: "CHECK_FAILED", lastCheckedAt: Date.now() });
        return { ok: false, errorCode: "CHECK_FAILED" };
      }
      log("info", "APP_UPDATE_AVAILABLE", MOCK_NEW_VERSION);
      emitUpdate({ state: "available", availableVersion: MOCK_NEW_VERSION, lastCheckedAt: Date.now() });
      if (update.mode === "notify") return { ok: true };
      // Like the main process: the check answers now, the download runs on in the background.
      void (async () => {
        emitUpdate({ state: "downloading", progress: 0 });
        for (let progress = 10; progress <= 100; progress += 10) {
          await delay(250);
          emitUpdate({ progress });
        }
        log("success", "APP_UPDATE_READY", MOCK_NEW_VERSION);
        emitUpdate({ state: "ready", progress: null });
      })();
      return { ok: true };
    },

    async installUpdate(): Promise<ActionResult> {
      maybeReject("installUpdate");
      if (update.mode !== "auto" || update.state !== "ready") return { ok: false, errorCode: "NOT_READY" };
      await delay(900);
      console.info("[mock] installUpdate(): the real app would restore the network, quit and run the installer.");
      return { ok: true };
    },

    async copyContact(): Promise<ActionResult> {
      maybeReject("copyContact");
      try {
        await navigator.clipboard.writeText(CONTACT_DISCORD);
        return { ok: true };
      } catch {
        return { ok: false, errorCode: "UNKNOWN" };
      }
    },

    minimizeWindow() {
      console.info("[mock] minimizeWindow()");
    },

    closeWindow() {
      console.info("[mock] closeWindow()");
    },

    openExternal(url) {
      console.info("[mock] openExternal()", url);
    },

    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },

    onLog(listener) {
      logListeners.add(listener);
      return () => logListeners.delete(listener);
    },

    onUpdateStatus(listener) {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },
  };

  function takeSystemWideFailure(): SystemWideErrorCode | null {
    const code = failNextSystemWideCode;
    failNextSystemWideCode = null;
    if (code === "ELEVATION_DECLINED") log("warn", "ELEVATION_DECLINED");
    else if (code) log("error", "ENGINE_ERROR", code);
    return code;
  }

  function setSystemWide(enabled: boolean, appliedDomains: string[]): void {
    settings = { ...settings, systemWide: { ...settings.systemWide, enabled } };
    storeSettings(settings);
    emitStatus({
      systemWide: {
        enabled,
        appliedDomains,
        dnsServerRunning: enabled,
        forwarderRunning: enabled && status.state === "connected",
      },
    });
  }

  const controls = {
    failNextSystemWide(code: SystemWideErrorCode = "ELEVATION_DECLINED") {
      failNextSystemWideCode = code;
    },
    dropRules() {
      if (!settings.systemWide.enabled) return;
      log("warn", "NAME_RULES_MISSING");
      setSystemWide(true, []);
    },
    failNextConnect(code: EngineErrorCode = "NO_WORKING_PROFILE") {
      failNextCode = code;
    },
    rejectNext(method: MethodName) {
      rejectQueue.add(method);
    },
    setDiscordInstalled(value: boolean) {
      appInfo.discordInstalled = value;
    },
    setDistribution(value: AppInfo["distribution"]) {
      appInfo.distribution = value;
      emitUpdate({ mode: value === "portable" ? "notify" : "auto" });
    },
    setUpdate(state: UpdateState = "ready") {
      setUpdateState(state);
    },
    failNextUpdate() {
      failNextUpdate = true;
    },
    resetSettings() {
      settings = structuredClone(DEFAULT_SETTINGS);
      storeSettings(settings);
    },
  };

  log("info", "STALE_STATE_RECOVERED");

  // ----- fixed preview state from the query string -----
  if (isUpdateState(updateParam)) setUpdateState(updateParam);
  if (settings.systemWide.enabled) {
    setSystemWide(true, appDomainList(settings.systemWide));
  }
  if (params.get("state") === "connected") {
    const connectedAt = Date.now() - (23 * 60 + 41) * 1000;
    log("info", "ENGINE_STARTING");
    log("info", "PROFILE_PROBING", "light");
    log("success", "PROFILE_SELECTED", "light");
    log("info", "PROXY_LISTENING", String(MOCK_PORT));
    log("success", "SYSTEM_PROXY_SET");
    emitStatus({
      state: "connected",
      activeProfile: "light",
      port: MOCK_PORT,
      connectedAt,
      stats: { totalConnections: 412, activeConnections: 9, bytesUp: 18.4e6, bytesDown: 486.2e6 },
      systemWide: { ...status.systemWide, forwarderRunning: status.systemWide.enabled },
    });
    startTraffic();
  }

  Object.assign(window, { cinderhash: mock, __cinderhashMock: controls });
  console.info("[cinderhash] DEV mock API installed. Helpers: window.__cinderhashMock");
  void runPreviewScript(params);
}
