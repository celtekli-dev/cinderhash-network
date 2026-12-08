import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, Menu, Tray, type BrowserWindow, type NativeImage, type WebContents } from "electron";
import { appDomainList } from "@shared/app-domains";
import {
  IPC,
  type ActionResult,
  type AppInfo,
  type DiagnosticResult,
  type EngineStatus,
  type LogEntry,
  type Settings,
  type SystemWideErrorCode,
} from "@shared/ipc";
import { loadAppIcon, trayImage } from "./app-icon";
import { isSafeDataDir, scheduleDataRemoval, uninstallerPath } from "./cleanup-helper";
import { findDiscordInstalls, relaunchDiscord } from "./discord";
import { Engine, type EngineConfig, type SystemWideConfig } from "./engine/engine";
import { LogBook } from "./engine/log-book";
import {
  ElevationDeclinedError,
  JsonFileDnsStateStore,
  NoNetworkAdapterError,
  SystemDnsController,
} from "./engine/system-dns";
import { JsonFileStateStore, SystemProxyController } from "./engine/system-proxy";
import type { LogFn } from "./engine/types";
import { WindowsDnsBackend } from "./engine/windows-dns-backend";
import { WindowsProxyBackend } from "./engine/windows-proxy-backend";
import { registerIpc, type IpcBackend } from "./ipc-handlers";
import { createMainWindow } from "./main-window";
import { SettingsStore } from "./settings-store";
import { trayLabels } from "./tray-labels";

type Distribution = AppInfo["distribution"];

export function detectDistribution(): Distribution {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return "portable";
  return app.isPackaged ? "installed" : "dev";
}

function engineConfig(settings: Settings): EngineConfig {
  return { profile: settings.profile, dnsProvider: settings.dnsProvider };
}

function systemWideConfig(settings: Settings): SystemWideConfig {
  return { domains: appDomainList(settings.systemWide), dnsProvider: settings.dnsProvider };
}

function systemDnsErrorCode(error: unknown): SystemWideErrorCode {
  if (error instanceof ElevationDeclinedError) return "ELEVATION_DECLINED";
  if (error instanceof NoNetworkAdapterError) return "NO_NETWORK_ADAPTER";
  return "SYSTEM_DNS_FAILED";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref())]);
}

export class AppController implements IpcBackend {
  readonly logBook = new LogBook(200);
  readonly #log: LogFn = (level, code, detail) => {
    this.logBook.add(level, code, detail);
  };
  readonly #settings: SettingsStore;
  readonly #systemProxy: SystemProxyController | null;
  /** Windows DNS switch of system-wide mode (null off Windows). */
  readonly #systemDns: SystemDnsController | null;
  readonly #engine: Engine;
  /** Serializes enable/disable/repair of system-wide mode. */
  #systemWideQueue: Promise<unknown> = Promise.resolve();
  readonly #distribution: Distribution = detectDistribution();
  #icon: NativeImage | null = null;
  #window: BrowserWindow | null = null;
  #tray: Tray | null = null;
  #trayKey = "";
  #quitting = false;
  #shutdown: Promise<void> | null = null;
  #lastSettingsLog = 0;

  constructor() {
    const userData = app.getPath("userData");
    this.#settings = new SettingsStore(join(userData, "settings.json"));
    this.#systemProxy =
      process.platform === "win32"
        ? new SystemProxyController(
            new WindowsProxyBackend(),
            new JsonFileStateStore(join(userData, "network-state.json")),
            this.#log,
          )
        : null;
    this.#systemDns =
      process.platform === "win32"
        ? new SystemDnsController(
            new WindowsDnsBackend({ workDir: userData }),
            new JsonFileDnsStateStore(join(userData, "system-dns-state.json")),
            this.#log,
          )
        : null;
    this.#engine = new Engine({ log: this.#log, systemProxy: this.#systemProxy });
  }

  get isQuitting(): boolean {
    return this.#quitting;
  }

  async start(startHidden: boolean): Promise<void> {
    this.#icon = loadAppIcon();
    registerIpc(this);
    this.#engine.on("status", (status) => {
      this.#send(IPC.statusEvent, status);
      this.#refreshTray();
    });
    this.logBook.subscribe((entry) => this.#send(IPC.logEvent, entry));

    this.#createWindow(startHidden);
    this.#createTray();

    try {
      if (await this.#systemProxy?.recoverStale()) this.#log("warn", "STALE_STATE_RECOVERED");
    } catch {
      this.#log("error", "ENGINE_ERROR", "SYSTEM_PROXY_FAILED");
    }

    const settings = this.#settings.get();
    this.#applyLoginItem(settings.launchAtStartup);
    // Never prompts: the DNS server simply starts again; a mismatch is fixed without elevation.
    void this.#resumeSystemWide();
    if (settings.autoConnect) void this.connect();
  }

  // ----- IpcBackend -----

  mainWebContents(): WebContents | null {
    return this.#window && !this.#window.isDestroyed() ? this.#window.webContents : null;
  }

  getStatus(): EngineStatus {
    return this.#engine.getStatus();
  }

  async connect(): Promise<ActionResult> {
    try {
      return await this.#engine.connect(engineConfig(this.#settings.get()));
    } catch {
      return { ok: false, errorCode: "UNKNOWN" };
    }
  }

  async disconnect(): Promise<ActionResult> {
    try {
      return await this.#engine.disconnect();
    } catch {
      return { ok: false, errorCode: "UNKNOWN" };
    }
  }

  getSettings(): Settings {
    return this.#settings.get();
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    const before = this.#settings.get();
    // The on/off flag mirrors the Windows DNS state and changes only through enable/disableSystemWide.
    const safePatch = patch.systemWide
      ? { ...patch, systemWide: { ...patch.systemWide, enabled: before.systemWide.enabled } }
      : patch;
    const next = await this.#settings.update(safePatch);
    // Sliders can fire many updates per second; keep the log readable.
    if (Date.now() - this.#lastSettingsLog > 2000) {
      this.#lastSettingsLog = Date.now();
      this.#log("info", "SETTINGS_SAVED");
    }
    if (before.launchAtStartup !== next.launchAtStartup) this.#applyLoginItem(next.launchAtStartup);
    if (before.language !== next.language) this.#refreshTray();
    if (before.profile !== next.profile || before.dnsProvider !== next.dnsProvider) {
      this.#engine.updateConfig(engineConfig(next)).catch(() => undefined);
    }
    if (JSON.stringify(appDomainList(before.systemWide)) !== JSON.stringify(appDomainList(next.systemWide))) {
      this.#engine.setSystemWideDomains(appDomainList(next.systemWide));
    }
    return next;
  }

  runDiagnostics(): Promise<DiagnosticResult[]> {
    return this.#engine.runDiagnostics(engineConfig(this.#settings.get()));
  }

  async launchDiscord(): Promise<ActionResult> {
    const status = this.#engine.getStatus();
    if (status.state !== "connected" || status.port === null) return { ok: false, errorCode: "NOT_CONNECTED" };
    // System-wide mode routes every Discord process through DNS, so it starts without proxy arguments.
    const port = status.systemWide.enabled && status.systemWide.forwarderRunning ? null : status.port;
    const install = findDiscordInstalls()[0];
    if (!install) {
      this.#log("warn", "DISCORD_NOT_FOUND");
      return { ok: false, errorCode: "DISCORD_NOT_FOUND" };
    }
    try {
      await relaunchDiscord(install, port);
      this.#log("success", "DISCORD_RELAUNCHED", install.variant);
      return { ok: true };
    } catch {
      return { ok: false, errorCode: "DISCORD_LAUNCH_FAILED" };
    }
  }

  enableSystemWide(): Promise<ActionResult> {
    return this.#serializeSystemWide(async () => {
      const systemDns = this.#systemDns;
      if (!systemDns) return { ok: false, errorCode: "UNSUPPORTED" };
      const settings = this.#settings.get();
      const wasEnabled = settings.systemWide.enabled;
      // Ports first: if the DNS server or the forwarder cannot listen, Windows DNS is never touched.
      const start = await this.#engine.startSystemWide(systemWideConfig(settings), { requireForwarder: true });
      if (!start.ok) return { ok: false, errorCode: start.errorCode };
      try {
        await systemDns.enable({ ipv6: start.ipv6 });
      } catch (error) {
        const code = systemDnsErrorCode(error);
        // A failed change may be partial: keep serving as long as any adapter points at us.
        const active = code === "SYSTEM_DNS_FAILED" ? await systemDns.isActive().catch(() => true) : wasEnabled;
        if (!active) await this.#engine.stopSystemWide();
        await this.#setSystemWideFlag(active);
        this.#logSystemWideError(code);
        return { ok: false, errorCode: code };
      }
      await this.#setSystemWideFlag(true);
      return { ok: true };
    });
  }

  disableSystemWide(): Promise<ActionResult> {
    return this.#serializeSystemWide(async () => {
      const systemDns = this.#systemDns;
      if (!systemDns) return { ok: false, errorCode: "UNSUPPORTED" };
      try {
        // DNS first, server second: Windows never points at a server that is already gone.
        await systemDns.disable();
      } catch (error) {
        const code = systemDnsErrorCode(error);
        this.#logSystemWideError(code);
        return { ok: false, errorCode: code };
      }
      await this.#engine.stopSystemWide();
      await this.#setSystemWideFlag(false);
      return { ok: true };
    });
  }

  async repairNetwork(): Promise<ActionResult> {
    try {
      if (this.#engine.getStatus().state !== "idle") await this.#engine.disconnect();
      const outcome = this.#systemProxy ? await this.#systemProxy.repair() : "nothing";
      this.#log("success", "NETWORK_REPAIRED", outcome);
    } catch {
      this.#log("error", "ENGINE_ERROR", "SYSTEM_PROXY_FAILED");
      return { ok: false, errorCode: "SYSTEM_PROXY_FAILED" };
    }
    return this.#restoreSystemDns();
  }

  async uninstall(): Promise<ActionResult> {
    try {
      await this.#engine.disconnect();
      await this.#systemProxy?.repair();
      // Without the DNS restore the uninstaller would have to ask again; stop here and let the user retry.
      const dns = await this.#restoreSystemDns();
      if (!dns.ok) return dns;
      this.#applyLoginItem(false);
      const dataDir = app.getPath("userData");
      if (process.platform === "win32" && isSafeDataDir(dataDir)) {
        const uninstaller =
          this.#distribution === "installed" ? uninstallerPath(process.execPath, app.getName()) : null;
        scheduleDataRemoval({
          dataDir,
          waitPid: process.pid,
          uninstaller: uninstaller && existsSync(uninstaller) ? uninstaller : null,
        });
      }
      // Give the IPC reply a moment to reach the renderer before quitting.
      setTimeout(() => this.quit(), 300);
      return { ok: true };
    } catch {
      return { ok: false, errorCode: "UNKNOWN" };
    }
  }

  getAppInfo(): AppInfo {
    return {
      version: app.getVersion(),
      distribution: this.#distribution,
      discordInstalled: findDiscordInstalls().length > 0,
    };
  }

  getLogs(): LogEntry[] {
    return this.logBook.list();
  }

  minimizeWindow(): void {
    this.#window?.minimize();
  }

  closeWindow(): void {
    if (this.#settings.get().minimizeToTray) this.#window?.hide();
    else this.quit();
  }

  // ----- lifecycle -----

  showWindow(): void {
    if (!this.#window || this.#window.isDestroyed()) this.#createWindow(false);
    const window = this.#window;
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  quit(): void {
    this.#quitting = true;
    app.quit();
  }

  /** Restores the network. Idempotent; bounded so quitting can never hang. */
  shutdown(): Promise<void> {
    this.#quitting = true;
    this.#shutdown ??= withTimeout(this.#engine.disconnect(), 10_000).then(() => undefined);
    return this.#shutdown;
  }

  /** Last-resort handler for unexpected errors: get the network back to normal, keep the app alive. */
  emergencyRestore(): void {
    this.#log("error", "ENGINE_ERROR", "UNKNOWN");
    this.#engine.disconnect().catch(() => undefined);
  }

  /** Repair/uninstall: puts Windows DNS back (prompts only when there is something to undo). */
  #restoreSystemDns(): Promise<ActionResult> {
    return this.#serializeSystemWide(async () => {
      const systemDns = this.#systemDns;
      if (!systemDns) return { ok: true };
      try {
        await systemDns.repair();
      } catch (error) {
        const code = systemDnsErrorCode(error);
        this.#logSystemWideError(code);
        return { ok: false, errorCode: code };
      }
      await this.#engine.stopSystemWide();
      await this.#setSystemWideFlag(false);
      return { ok: true };
    });
  }

  /**
   * Startup: with system-wide mode on, the DNS server starts right away (no
   * prompt), then the Windows side is checked. A crash-left snapshot that is
   * still in effect turns the mode back on instead of prompting.
   */
  #resumeSystemWide(): Promise<void> {
    return this.#serializeSystemWide(async () => {
      const systemDns = this.#systemDns;
      if (!systemDns) return;
      try {
        let enabled = this.#settings.get().systemWide.enabled;
        if (enabled) {
          this.#engine.setSystemWideEnabled(true);
          await this.#engine.startSystemWide(systemWideConfig(this.#settings.get()), { requireForwarder: false });
        }
        if (!enabled && !(await systemDns.hasSnapshot())) return;
        const active = await systemDns.isActive();
        if (active && !enabled) {
          this.#log("warn", "STALE_STATE_RECOVERED");
          await this.#engine.startSystemWide(systemWideConfig(this.#settings.get()), { requireForwarder: false });
          enabled = true;
        } else if (!active && enabled) {
          // Someone else put DNS back (or the adapters changed): nothing of ours is left to serve.
          await this.#engine.stopSystemWide();
          enabled = false;
        }
        await this.#setSystemWideFlag(enabled);
      } catch {
        this.#log("error", "ENGINE_ERROR", "SYSTEM_DNS_FAILED");
      }
    });
  }

  async #setSystemWideFlag(enabled: boolean): Promise<void> {
    const current = this.#settings.get();
    if (current.systemWide.enabled !== enabled) {
      await this.#settings.update({ systemWide: { ...current.systemWide, enabled } });
    }
    this.#engine.setSystemWideEnabled(enabled);
  }

  #logSystemWideError(code: SystemWideErrorCode): void {
    if (code === "ELEVATION_DECLINED") this.#log("warn", "ELEVATION_DECLINED");
    else this.#log("error", "ENGINE_ERROR", code);
  }

  #serializeSystemWide<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#systemWideQueue.then(task, task);
    this.#systemWideQueue = run.catch(() => undefined);
    return run;
  }

  #createWindow(startHidden: boolean): void {
    const window = createMainWindow(this.#icon ?? loadAppIcon(), !app.isPackaged);
    this.#window = window;
    window.once("ready-to-show", () => {
      if (!startHidden) window.show();
    });
    window.on("close", (event) => {
      if (!this.#quitting && this.#settings.get().minimizeToTray) {
        event.preventDefault();
        window.hide();
      }
    });
    window.on("closed", () => {
      if (this.#window === window) this.#window = null;
    });
    // Windows logoff/shutdown: there may be no before-quit, restore right away.
    window.on("session-end", () => {
      void this.shutdown();
    });
  }

  #createTray(): void {
    const tray = new Tray(trayImage(this.#icon ?? loadAppIcon()));
    tray.on("click", () => this.showWindow());
    tray.on("double-click", () => this.showWindow());
    this.#tray = tray;
    this.#refreshTray();
  }

  #refreshTray(): void {
    const tray = this.#tray;
    if (!tray || tray.isDestroyed()) return;
    const { state } = this.#engine.getStatus();
    const { language } = this.#settings.get();
    const key = `${state}|${language}`;
    if (key === this.#trayKey) return;
    this.#trayKey = key;
    const labels = trayLabels(language, state);
    const busy = state === "connecting" || state === "disconnecting";
    const toggle: Electron.MenuItemConstructorOptions = busy
      ? { label: labels.busy, enabled: false }
      : state === "connected"
        ? { label: labels.disconnect, click: () => void this.disconnect() }
        : { label: labels.connect, click: () => void this.connect() };
    tray.setToolTip(labels.tooltip);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: labels.show, click: () => this.showWindow() },
        { type: "separator" },
        toggle,
        { type: "separator" },
        { label: labels.quit, click: () => this.quit() },
      ]),
    );
  }

  #applyLoginItem(enabled: boolean): void {
    // In development this would register electron.exe itself; only packaged builds get an entry.
    if (!app.isPackaged || process.platform !== "win32") return;
    const path =
      this.#distribution === "portable" ? (process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath) : process.execPath;
    app.setLoginItemSettings({ openAtLogin: enabled, path, args: ["--hidden"] });
  }

  #send(channel: string, payload: unknown): void {
    const contents = this.mainWebContents();
    if (contents && !contents.isDestroyed()) contents.send(channel, payload);
  }
}
