import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, Menu, Tray, type BrowserWindow, type NativeImage, type WebContents } from "electron";
import {
  IPC,
  type ActionResult,
  type AppInfo,
  type DiagnosticResult,
  type EngineStatus,
  type LogEntry,
  type Settings,
} from "@shared/ipc";
import { loadAppIcon, trayImage } from "./app-icon";
import { isSafeDataDir, scheduleDataRemoval, uninstallerPath } from "./cleanup-helper";
import { findDiscordInstalls, relaunchDiscord } from "./discord";
import { Engine, type EngineConfig } from "./engine/engine";
import { LogBook } from "./engine/log-book";
import { JsonFileStateStore, SystemProxyController } from "./engine/system-proxy";
import type { LogFn } from "./engine/types";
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
  readonly #engine: Engine;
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
    const next = await this.#settings.update(patch);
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
    return next;
  }

  runDiagnostics(): Promise<DiagnosticResult[]> {
    return this.#engine.runDiagnostics(engineConfig(this.#settings.get()));
  }

  async launchDiscord(): Promise<ActionResult> {
    const status = this.#engine.getStatus();
    if (status.state !== "connected" || status.port === null) return { ok: false, errorCode: "NOT_CONNECTED" };
    const install = findDiscordInstalls()[0];
    if (!install) {
      this.#log("warn", "DISCORD_NOT_FOUND");
      return { ok: false, errorCode: "DISCORD_NOT_FOUND" };
    }
    try {
      await relaunchDiscord(install, status.port);
      this.#log("success", "DISCORD_RELAUNCHED", install.variant);
      return { ok: true };
    } catch {
      return { ok: false, errorCode: "DISCORD_LAUNCH_FAILED" };
    }
  }

  async repairNetwork(): Promise<ActionResult> {
    try {
      if (this.#engine.getStatus().state !== "idle") await this.#engine.disconnect();
      const outcome = this.#systemProxy ? await this.#systemProxy.repair() : "nothing";
      this.#log("success", "NETWORK_REPAIRED", outcome);
      return { ok: true };
    } catch {
      this.#log("error", "ENGINE_ERROR", "SYSTEM_PROXY_FAILED");
      return { ok: false, errorCode: "SYSTEM_PROXY_FAILED" };
    }
  }

  async uninstall(): Promise<ActionResult> {
    try {
      await this.#engine.disconnect();
      await this.#systemProxy?.repair();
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
