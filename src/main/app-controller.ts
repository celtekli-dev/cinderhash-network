import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { app, clipboard, Menu, session, Tray, type BrowserWindow, type NativeImage, type WebContents } from "electron";
import { APP_PRESETS, appDomainList, isCoveredBy, splitRequiredDomains } from "@shared/app-domains";
import {
  CONTACT_DISCORD,
  IPC,
  type ActionResult,
  type AppInfo,
  type DiagnosticResult,
  type EngineStatus,
  type LogEntry,
  type Settings,
  type SystemWideErrorCode,
  type UpdateStatus,
} from "@shared/ipc";
import { loadAppIcon, trayImage } from "./app-icon";
import { AppUpdater, updateModeFor } from "./app-updater";
import { isSafeDataDir, scheduleDataRemoval, uninstallerPath } from "./cleanup-helper";
import { findDiscordInstalls, relaunchDiscord } from "./discord";
import {
  createDiscordUpdateEndpoint,
  type DiscordUpdateEndpoint,
  type DiscordVariant,
} from "./discord-update-endpoint";
import {
  judgeDiscordUpdater,
  readDiscordProcesses,
  readUpdaterLog,
  UPDATER_CHECK_INTERVAL_MS,
  updaterLogPath,
} from "./discord-updater-watch";
import { Engine, type EngineConfig, type SystemWideConfig } from "./engine/engine";
import { LogBook } from "./engine/log-book";
import { ElevationDeclinedError, type NrptController } from "./engine/nrpt-rules";
import { JsonFileStateStore, SystemProxyController } from "./engine/system-proxy";
import type { LogFn } from "./engine/types";
import { createWindowsNrptController } from "./engine/windows-nrpt-backend";
import { WindowsProxyBackend } from "./engine/windows-proxy-backend";
import { registerIpc, type IpcBackend } from "./ipc-handlers";
import { createMainWindow } from "./main-window";
import { SettingsStore } from "./settings-store";
import { StartupNotice, type StartupNoticeKind } from "./startup-notice";
import { startupNoticeText, trayLabels } from "./tray-labels";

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

function ruleErrorCode(error: unknown): SystemWideErrorCode {
  return error instanceof ElevationDeclinedError ? "ELEVATION_DECLINED" : "SYSTEM_DNS_FAILED";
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
  /** Windows name-resolution rules of system-wide mode (null off Windows). */
  readonly #nrpt: NrptController | null;
  readonly #engine: Engine;
  /** Serializes enable/apply/disable/repair of system-wide mode. */
  #systemWideQueue: Promise<unknown> = Promise.resolve();
  /** NEW_UPDATE_ENDPOINT in Discord's settings (null off Windows). */
  readonly #discordUpdater: DiscordUpdateEndpoint | null;
  /** Relay URL Discord's settings were last brought to (null = Discord's own value; undefined = not yet). */
  #discordUpdaterTarget: string | null | undefined = undefined;
  #discordUpdaterQueue: Promise<unknown> = Promise.resolve();
  /** Variants restarted for a hung update screen in this session (at most once each). */
  readonly #discordRestarted = new Set<DiscordVariant>();
  readonly #distribution: Distribution = detectDistribution();
  /** The app's own updates from GitHub Releases. */
  readonly #updates: AppUpdater;
  #icon: NativeImage | null = null;
  #window: BrowserWindow | null = null;
  #tray: Tray | null = null;
  #trayKey = "";
  /** The one tray notice of a start with Windows (null until start). */
  #startupNotice: StartupNotice | null = null;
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
    this.#nrpt = process.platform === "win32" ? createWindowsNrptController(userData, this.#log) : null;
    this.#discordUpdater =
      process.platform === "win32" ? createDiscordUpdateEndpoint(app.getPath("appData"), userData) : null;
    this.#engine = new Engine({ log: this.#log, systemProxy: this.#systemProxy });
    this.#engine.setSplitDomains(splitRequiredDomains(this.#settings.get().systemWide.customDomains));
    const updateMode = app.isPackaged ? updateModeFor(this.#distribution) : "off";
    this.#updates = new AppUpdater({
      mode: updateMode,
      currentVersion: app.getVersion(),
      // Loaded on the first check, not at startup.
      loadUpdater:
        updateMode === "off" ? null : async () => (await import("./update-source")).createAutoUpdater(session),
      log: this.#log,
      // The installer terminates a running app: restore everything first, exactly as on quit.
      beforeInstall: () => this.shutdown(),
      quit: () => this.quit(),
    });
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
      this.#showStartupNotice(this.#startupNotice?.onState(status.state) ?? null);
      void this.#syncDiscordUpdater();
    });
    this.logBook.subscribe((entry) => this.#send(IPC.logEvent, entry));
    this.#updates.onChange((status) => this.#send(IPC.updateEvent, status));

    const initial = this.#settings.get();
    // --hidden is the start with Windows; the user can ask for the window at that start too.
    const quietStart = startHidden && !initial.openWindowAtStartup;
    this.#createWindow(quietStart);
    this.#createTray();
    this.#startupNotice = new StartupNotice({ quietStart, autoConnect: initial.autoConnect });
    this.#showStartupNotice(this.#startupNotice.initial());

    try {
      if (await this.#systemProxy?.recoverStale()) this.#log("warn", "STALE_STATE_RECOVERED");
    } catch {
      this.#log("error", "ENGINE_ERROR", "SYSTEM_PROXY_FAILED");
    }

    const settings = this.#settings.get();
    this.#applyLoginItem(settings.launchAtStartup);
    // Not connected yet: a relay URL left in Discord's settings by a crash goes back to Discord's own value.
    void this.#syncDiscordUpdater(true);
    // Never prompts: the DNS server simply starts again and the Windows rules are only read.
    void this.#resumeSystemWide();
    if (settings.autoConnect) void this.connect();
    // Only schedules: the first check runs well after startup.
    this.#updates.start(settings.autoUpdate);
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
    // The on/off flag changes only through enable/disableSystemWide (each asks Windows for permission).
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
    if (before.autoUpdate !== next.autoUpdate) this.#updates.setAutomatic(next.autoUpdate);
    if (before.profile !== next.profile || before.dnsProvider !== next.dnsProvider) {
      this.#engine.updateConfig(engineConfig(next)).catch(() => undefined);
    }
    // The local server follows the edited list at once (a removed domain gets its real address
    // right away); Windows only sends an added one after applySystemWideDomains().
    if (JSON.stringify(appDomainList(before.systemWide)) !== JSON.stringify(appDomainList(next.systemWide))) {
      this.#engine.setSplitDomains(splitRequiredDomains(next.systemWide.customDomains));
      this.#engine.setSystemWideDomains(appDomainList(next.systemWide));
      // Turning the Discord preset off gives Discord its own update setting back at once.
      void this.#syncDiscordUpdater();
    }
    return next;
  }

  runDiagnostics(): Promise<DiagnosticResult[]> {
    return this.#engine.runDiagnostics(engineConfig(this.#settings.get()));
  }

  async launchDiscord(): Promise<ActionResult> {
    const status = this.#engine.getStatus();
    if (status.state !== "connected" || status.port === null) return { ok: false, errorCode: "NOT_CONNECTED" };
    // When the Windows rules send Discord's names to us, Discord's app is routed without help, so it
    // starts without proxy arguments. Its updater (TLS 1.2 only) goes through the update relay instead.
    const routed = this.#discordRoutedSystemWide(status);
    const install = findDiscordInstalls()[0];
    if (!install) {
      this.#log("warn", "DISCORD_NOT_FOUND");
      return { ok: false, errorCode: "DISCORD_NOT_FOUND" };
    }
    // Written before the restart: Discord reads the key only when it starts.
    if (
      routed &&
      this.#discordUpdater &&
      (this.#engine.updateRelayUrl === null || !(await this.#syncDiscordUpdater(true)))
    ) {
      this.#log("error", "ENGINE_ERROR", "UPDATE_RELAY_UNAVAILABLE");
      return { ok: false, errorCode: "UPDATE_RELAY_UNAVAILABLE" };
    }
    try {
      await relaunchDiscord(install, routed ? null : status.port);
      this.#log("success", "DISCORD_RELAUNCHED", install.variant);
    } catch {
      return { ok: false, errorCode: "DISCORD_LAUNCH_FAILED" };
    }
    // A first run creates settings.json only now: check again once Discord is up.
    if (routed) setTimeout(() => void this.#syncDiscordUpdater(true), 15_000).unref();
    return { ok: true };
  }

  enableSystemWide(): Promise<ActionResult> {
    return this.#serializeSystemWide(async () => {
      const nrpt = this.#nrpt;
      if (!nrpt) return { ok: false, errorCode: "UNSUPPORTED" };
      const settings = this.#settings.get();
      // Ports first: if the DNS server or the forwarder cannot listen, Windows is never touched.
      const start = await this.#engine.startSystemWide(systemWideConfig(settings), { requireForwarder: true });
      if (!start.ok) return { ok: false, errorCode: start.errorCode };
      try {
        const applied = await nrpt.apply(appDomainList(settings.systemWide));
        await this.#setSystemWide(true, applied);
        return { ok: true };
      } catch (error) {
        return this.#afterRuleFailure(error, settings.systemWide.enabled ? "on" : "off");
      }
    });
  }

  applySystemWideDomains(): Promise<ActionResult> {
    return this.#serializeSystemWide(async () => {
      const nrpt = this.#nrpt;
      if (!nrpt) return { ok: false, errorCode: "UNSUPPORTED" };
      const settings = this.#settings.get();
      if (!settings.systemWide.enabled) return { ok: true };
      // The server may have failed at startup (port taken): the rules are useless without it.
      const start = await this.#engine.startSystemWide(systemWideConfig(settings), { requireForwarder: false });
      if (!start.ok) return { ok: false, errorCode: start.errorCode };
      try {
        const applied = await nrpt.apply(appDomainList(settings.systemWide));
        await this.#setSystemWide(true, applied);
        return { ok: true };
      } catch (error) {
        return this.#afterRuleFailure(error, "on");
      }
    });
  }

  disableSystemWide(): Promise<ActionResult> {
    if (!this.#nrpt) return Promise.resolve({ ok: false, errorCode: "UNSUPPORTED" });
    return this.#removeRules();
  }

  async repairNetwork(): Promise<ActionResult> {
    try {
      if (this.#engine.getStatus().state !== "idle") await this.#engine.disconnect();
      await this.#syncDiscordUpdater(true);
      const outcome = this.#systemProxy ? await this.#systemProxy.repair() : "nothing";
      this.#log("success", "NETWORK_REPAIRED", outcome);
    } catch {
      this.#log("error", "ENGINE_ERROR", "SYSTEM_PROXY_FAILED");
      return { ok: false, errorCode: "SYSTEM_PROXY_FAILED" };
    }
    return this.#removeRules();
  }

  async uninstall(): Promise<ActionResult> {
    try {
      await this.#engine.disconnect();
      await this.#syncDiscordUpdater(true);
      await this.#systemProxy?.repair();
      // Without removing the rules here the uninstaller would have to ask again; stop and let the user retry.
      const rules = await this.#removeRules();
      if (!rules.ok) return rules;
      this.#applyLoginItem(false);
      // A downloaded update would otherwise install itself again when the app quits.
      this.#updates.cancelInstallOnQuit();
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

  getUpdateStatus(): UpdateStatus {
    return this.#updates.status();
  }

  checkForUpdates(): Promise<ActionResult> {
    return this.#updates.checkNow();
  }

  installUpdate(): Promise<ActionResult> {
    return this.#updates.install();
  }

  /** Normal quit, after shutdown(): starts a downloaded update if automatic updates are on. */
  installUpdateOnQuit(): Promise<void> {
    return this.#updates.installOnQuit();
  }

  async copyContact(): Promise<ActionResult> {
    try {
      await clipboard.writeText(CONTACT_DISCORD);
      return { ok: true };
    } catch {
      return { ok: false, errorCode: "UNKNOWN" };
    }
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
    this.#startupNotice?.cancel();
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

  /** Restores the network and Discord's update setting. Idempotent; bounded so quitting can never hang. */
  shutdown(): Promise<void> {
    this.#quitting = true;
    this.#shutdown ??= withTimeout(
      this.#engine.disconnect().finally(() => this.#syncDiscordUpdater(true)),
      10_000,
    ).then(() => undefined);
    return this.#shutdown;
  }

  /** Last-resort handler for unexpected errors: get the network back to normal, keep the app alive. */
  emergencyRestore(): void {
    this.#log("error", "ENGINE_ERROR", "UNKNOWN");
    this.#engine
      .disconnect()
      .finally(() => this.#syncDiscordUpdater(true))
      .catch(() => undefined);
  }

  /**
   * Turn off / repair / uninstall: removes our rules (one prompt, none when
   * there is nothing to remove), then stops the DNS server.
   */
  #removeRules(): Promise<ActionResult> {
    return this.#serializeSystemWide(async () => {
      const nrpt = this.#nrpt;
      if (!nrpt) return { ok: true };
      try {
        // Rules first, server second: Windows never sends names to a server that is already gone.
        await nrpt.remove();
      } catch (error) {
        return this.#afterRuleFailure(error, "off");
      }
      await this.#engine.stopSystemWide();
      await this.#setSystemWide(false, []);
      return { ok: true };
    });
  }

  /**
   * After a failed rule change: a declined prompt changed nothing; anything
   * else may have left a partial state, so Windows is read again and the mode
   * follows what is really installed.
   */
  async #afterRuleFailure(error: unknown, intent: "on" | "off"): Promise<ActionResult> {
    const code = ruleErrorCode(error);
    if (code === "ELEVATION_DECLINED") this.#log("warn", "ELEVATION_DECLINED");
    else this.#log("error", "ENGINE_ERROR", code);
    const wasEnabled = this.#settings.get().systemWide.enabled;
    if (code === "ELEVATION_DECLINED") {
      if (!wasEnabled) await this.#engine.stopSystemWide();
      return { ok: false, errorCode: code };
    }
    const installed = (await this.#nrpt?.installed().catch(() => null)) ?? null;
    if (intent === "off" && installed === null) {
      // The removal did happen after all: finish turning off.
      await this.#engine.stopSystemWide();
      await this.#setSystemWide(false, []);
      return { ok: true };
    }
    const enabled = wasEnabled || installed !== null;
    if (!enabled) await this.#engine.stopSystemWide();
    await this.#setSystemWide(enabled, installed ?? []);
    return { ok: false, errorCode: code };
  }

  /**
   * Startup, never prompts: with the mode on the DNS server starts right away,
   * then the Windows rules are read. Rules left by a crash (or a reset settings
   * file) turn the mode back on; turning it off removes them.
   */
  #resumeSystemWide(): Promise<void> {
    return this.#serializeSystemWide(async () => {
      const nrpt = this.#nrpt;
      if (!nrpt) return;
      try {
        const settings = this.#settings.get();
        let enabled = settings.systemWide.enabled;
        if (enabled) {
          // Assume the rules match the list until Windows has been read (no "not applied" flash).
          this.#engine.setSystemWideState({ enabled: true, appliedDomains: appDomainList(settings.systemWide) });
          await this.#engine.startSystemWide(systemWideConfig(settings), { requireForwarder: false });
        }
        if (!enabled && !(await nrpt.hasState())) return;
        const installed = await nrpt.installed();
        if (installed !== null && !enabled) {
          this.#log("warn", "STALE_STATE_RECOVERED", "system-wide");
          await this.#engine.startSystemWide(systemWideConfig(this.#settings.get()), { requireForwarder: false });
          enabled = true;
        } else if (installed === null && enabled && appDomainList(settings.systemWide).length > 0) {
          // Removed outside the app: the mode stays on and the list shows as not applied.
          this.#log("warn", "NAME_RULES_MISSING");
        }
        await this.#setSystemWide(enabled, installed ?? []);
      } catch {
        this.#log("error", "ENGINE_ERROR", "SYSTEM_DNS_FAILED");
      }
    });
  }

  async #setSystemWide(enabled: boolean, appliedDomains: readonly string[]): Promise<void> {
    const current = this.#settings.get();
    if (current.systemWide.enabled !== enabled) {
      await this.#settings.update({ systemWide: { ...current.systemWide, enabled } });
    }
    this.#engine.setSystemWideState({ enabled, appliedDomains });
  }

  /**
   * Brings NEW_UPDATE_ENDPOINT in Discord's settings in line with the engine:
   * the relay URL while connected and routing Discord, Discord's own value
   * otherwise. Runs on every status change (cheap when nothing changed);
   * force = check the files again. false = Discord's settings could not be written.
   */
  #syncDiscordUpdater(force = false): Promise<boolean> {
    const run = this.#discordUpdaterQueue.then(async () => {
      const updater = this.#discordUpdater;
      if (!updater) return true;
      const status = this.#engine.getStatus();
      const target =
        status.state === "connected" && this.#discordRoutedSystemWide(status) ? this.#engine.updateRelayUrl : null;
      if (!force && target === this.#discordUpdaterTarget) return true;
      const previous = this.#discordUpdaterTarget;
      // Recorded first, so a failing file is retried only when forced or when the target changes.
      this.#discordUpdaterTarget = target;
      try {
        if (target !== null) {
          const routed = await updater.set(target);
          if (previous !== target && routed.length > 0) {
            this.#log("info", "DISCORD_UPDATER_ROUTED", String(routed.length));
            void this.#restartStuckDiscord(routed, target, Date.now());
          }
        } else if ((await updater.restore()).length > 0) {
          this.#log("info", "DISCORD_UPDATER_RESTORED");
        }
        return true;
      } catch {
        this.#log("warn", "ENGINE_ERROR", "UPDATE_RELAY_UNAVAILABLE");
        return false;
      }
    });
    this.#discordUpdaterQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Discord reads the update endpoint only when it opens: one opened before the relay URL was
   * written (at logon both start within seconds) hangs on its update screen. Watched for a
   * minute after the write; restarted once, without taking the focus, when it is stuck. A
   * Discord past its updater is never touched (see discord-updater-watch.ts).
   */
  async #restartStuckDiscord(variants: readonly DiscordVariant[], target: string, writtenAt: number): Promise<void> {
    const appData = app.getPath("appData");
    const installs = findDiscordInstalls().filter(
      (install) => variants.includes(install.variant) && !this.#discordRestarted.has(install.variant),
    );
    await Promise.all(
      installs.map(async (install) => {
        // Stops as soon as Discord is no longer routed through this relay URL or the option is off.
        while (this.#discordUpdaterTarget === target && this.#settings.get().restartStuckDiscord) {
          let verdict;
          try {
            const [processes, log] = await Promise.all([
              readDiscordProcesses(install),
              readUpdaterLog(updaterLogPath(appData, install.variant)),
            ]);
            verdict = judgeDiscordUpdater({ processes, log, writtenAt, now: Date.now() });
          } catch {
            return;
          }
          if (verdict.action === "leave") return;
          if (verdict.action === "restart") {
            if (this.#discordRestarted.has(install.variant) || this.#discordUpdaterTarget !== target) return;
            this.#discordRestarted.add(install.variant);
            try {
              await relaunchDiscord(install, null, { startInactive: true });
              this.#log("info", "DISCORD_RESTARTED_FOR_UPDATE", install.variant);
            } catch {
              // Discord stays as it was; the user can still restart it from the app.
            }
            return;
          }
          await sleep(UPDATER_CHECK_INTERVAL_MS);
        }
      }),
    );
  }

  /** Discord's names are in the applied rules and in the current list, and the forwarder runs. */
  #discordRoutedSystemWide(status: EngineStatus): boolean {
    const { enabled, forwarderRunning, appliedDomains } = status.systemWide;
    if (!enabled || !forwarderRunning) return false;
    const current = appDomainList(this.#settings.get().systemWide);
    return APP_PRESETS.discord.every((domain) => isCoveredBy(domain, appliedDomains) && isCoveredBy(domain, current));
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
    tray.on("balloon-click", () => this.showWindow());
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

  /** A start with Windows shows no window: one tray notice says the app is there (and connected). */
  #showStartupNotice(kind: StartupNoticeKind | null): void {
    const tray = this.#tray;
    if (!kind || process.platform !== "win32" || !tray || tray.isDestroyed()) return;
    const { title, content } = startupNoticeText(this.#settings.get().language, kind);
    const icon = this.#icon;
    tray.displayBalloon({
      title,
      content,
      ...(kind === "connect-failed" || !icon
        ? { iconType: "warning" as const }
        : { iconType: "custom" as const, icon }),
      noSound: true,
      respectQuietTime: true,
    });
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
