import type { ActionResult, AppInfo, UpdateErrorCode, UpdateMode, UpdateStatus } from "@shared/ipc";
import type { LogFn } from "./engine/types";

/** First automatic check after start: late enough to stay out of the way of starting and connecting. */
export const FIRST_CHECK_DELAY_MS = 20_000;
/** Automatic updates switched on in Settings: look soon, but let a quick off/on settle first. */
export const ENABLE_CHECK_DELAY_MS = 3_000;
/** Then every few hours while the app runs. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export interface UpdateVersionInfo {
  readonly version: string;
}

export interface UpdateProgressInfo {
  readonly percent: number;
}

/** The part of electron-updater's AppUpdater this module drives (a fake in the tests). */
export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(
    event: "update-available" | "update-not-available" | "update-downloaded",
    listener: (info: UpdateVersionInfo) => void,
  ): unknown;
  on(event: "download-progress", listener: (info: UpdateProgressInfo) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface AppUpdaterOptions {
  mode: UpdateMode;
  currentVersion: string;
  /**
   * Loads and configures electron-updater (null in mode "off"). Called at the first
   * check, not at startup: loading the module alone takes a noticeable moment.
   */
  loadUpdater: (() => Promise<AutoUpdaterLike>) | null;
  log: LogFn;
  /**
   * Restores the network and Discord's settings exactly as on a normal quit
   * (AppController.shutdown). Awaited before the installer starts: the installer
   * terminates a running app after about a second.
   */
  beforeInstall: () => Promise<void>;
  /** Quits the app. Used when the installer did not start although beforeInstall already ran. */
  quit: () => void;
  now?: () => number;
}

type Phase = "check" | "download" | "install";

const PHASE_ERROR: Record<Phase, UpdateErrorCode> = {
  check: "CHECK_FAILED",
  download: "DOWNLOAD_FAILED",
  install: "INSTALL_FAILED",
};

/** Installed builds update themselves, the portable build can only tell, development builds never check. */
export function updateModeFor(distribution: AppInfo["distribution"]): UpdateMode {
  return distribution === "installed" ? "auto" : distribution === "portable" ? "notify" : "off";
}

/** A version string from the release feed, kept only when it looks like a version (it reaches the UI and the log). */
export function cleanVersion(value: unknown): string | null {
  return typeof value === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/.test(value) ? value : null;
}

/**
 * The app's own updates as a small state machine:
 * idle → checking → available → downloading → ready, or → up-to-date / error.
 *
 * - "auto" (installed build): a found version is downloaded in the background
 *   (electron-updater verifies its sha512 from latest.yml) and installed by
 *   install() or, with automatic updates on, when the app quits.
 * - "notify" (portable build): only checks; the UI links to the release page.
 * - "off" (development build): nothing ever runs.
 *
 * Automatic checks run FIRST_CHECK_DELAY_MS after start and every
 * CHECK_INTERVAL_MS, only while the setting is on. checkNow() works either way.
 */
export class AppUpdater {
  readonly #mode: UpdateMode;
  readonly #loadUpdater: (() => Promise<AutoUpdaterLike>) | null;
  #updater: AutoUpdaterLike | null = null;
  #loading: Promise<AutoUpdaterLike | null> | null = null;
  readonly #log: LogFn;
  readonly #beforeInstall: () => Promise<void>;
  readonly #quit: () => void;
  readonly #now: () => number;
  readonly #listeners = new Set<(status: UpdateStatus) => void>();
  #status: UpdateStatus;
  #phase: Phase | null = null;
  #automatic = false;
  #installing = false;
  #installOnQuitCancelled = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Version last announced in the log, so a re-check does not repeat it. */
  #loggedAvailable: string | null = null;

  constructor(options: AppUpdaterOptions) {
    this.#mode = options.loadUpdater ? options.mode : "off";
    this.#loadUpdater = this.#mode === "off" ? null : options.loadUpdater;
    this.#log = options.log;
    this.#beforeInstall = options.beforeInstall;
    this.#quit = options.quit;
    this.#now = options.now ?? Date.now;
    this.#status = {
      mode: this.#mode,
      state: "idle",
      currentVersion: options.currentVersion,
      availableVersion: null,
      progress: null,
      lastCheckedAt: null,
      errorCode: null,
    };
  }

  status(): UpdateStatus {
    return { ...this.#status };
  }

  onChange(listener: (status: UpdateStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Called once at startup with the autoUpdate setting. Never blocks: the first check is scheduled. */
  start(automatic: boolean): void {
    this.#automatic = automatic;
    this.#applyInstallOnQuit();
    this.#schedule(FIRST_CHECK_DELAY_MS);
  }

  /** The autoUpdate setting changed. */
  setAutomatic(automatic: boolean): void {
    if (automatic === this.#automatic) return;
    this.#automatic = automatic;
    this.#applyInstallOnQuit();
    if (automatic) this.#schedule(ENABLE_CHECK_DELAY_MS);
    else this.#clearTimer();
  }

  /** "Check now": also when automatic updates are off. */
  checkNow(): Promise<ActionResult> {
    return this.#check();
  }

  /** Restores the network as on quit, then closes the app and runs the downloaded installer. */
  async install(): Promise<ActionResult> {
    const updater = this.#updater;
    if (!updater || this.#mode !== "auto" || this.#status.state !== "ready") {
      return { ok: false, errorCode: "NOT_READY" };
    }
    if (this.#installing) return { ok: true };
    this.#installing = true;
    this.#clearTimer();
    try {
      await this.#beforeInstall();
    } catch {
      // shutdown() is bounded and never rejects; the network restore must not block the update either way.
    }
    this.#phase = "install";
    try {
      // Silent, and start the new version when done. electron-updater quits the app right after.
      updater.quitAndInstall(true, true);
    } catch {
      this.#fail("INSTALL_FAILED");
    }
    // quitAndInstall() reports a missing installer through the "error" event, synchronously.
    if (this.status().state === "error") {
      // The network is already restored (and the shutdown cannot run twice): close cleanly. The
      // next start finds the verified download again.
      this.#quit();
      return { ok: false, errorCode: "INSTALL_FAILED" };
    }
    return { ok: true };
  }

  /** Uninstall: a downloaded update must not reinstall the app when it quits. */
  cancelInstallOnQuit(): void {
    this.#installOnQuitCancelled = true;
    this.#applyInstallOnQuit();
  }

  dispose(): void {
    this.#clearTimer();
    this.#listeners.clear();
  }

  /** Loads the updater once; null when it cannot be loaded (that check then fails). */
  #ensureUpdater(): Promise<AutoUpdaterLike | null> {
    const load = this.#loadUpdater;
    if (!load) return Promise.resolve(null);
    this.#loading ??= load().then(
      (updater) => {
        this.#attach(updater);
        return updater;
      },
      () => {
        // A later check tries again.
        this.#loading = null;
        return null;
      },
    );
    return this.#loading;
  }

  #attach(updater: AutoUpdaterLike): void {
    this.#updater = updater;
    // Downloads are started (and their rejections caught) here, never implicitly by a check.
    updater.autoDownload = false;
    this.#applyInstallOnQuit();
    updater.on("update-available", (info) => this.#onAvailable(info.version));
    updater.on("update-not-available", () => {
      if (this.#phase === "check") this.#set({ state: "up-to-date", availableVersion: null, errorCode: null });
    });
    updater.on("download-progress", (info) => {
      if (this.#status.state !== "downloading" || !Number.isFinite(info.percent)) return;
      const progress = Math.min(100, Math.max(0, Math.floor(info.percent)));
      if (progress !== this.#status.progress) this.#set({ progress });
    });
    updater.on("update-downloaded", (info) => {
      if (this.#phase === "download") this.#onDownloaded(info.version);
    });
    // electron-updater also rejects the promise of the call that failed; #fail is idempotent.
    updater.on("error", () => {
      if (this.#phase) this.#fail(PHASE_ERROR[this.#phase]);
    });
  }

  async #check(): Promise<ActionResult> {
    if (!this.#loadUpdater) return { ok: false, errorCode: "UPDATES_OFF" };
    const { state } = this.#status;
    if (this.#installing || state === "checking" || state === "downloading") return { ok: false, errorCode: "BUSY" };
    if (state === "ready") return { ok: true };
    this.#phase = "check";
    this.#set({ state: "checking", errorCode: null, progress: null });
    try {
      const updater = await this.#ensureUpdater();
      if (!updater) throw new Error("UPDATER_UNAVAILABLE");
      await updater.checkForUpdates();
    } catch {
      this.#fail("CHECK_FAILED");
      return { ok: false, errorCode: "CHECK_FAILED" };
    }
    this.#phase = null;
    this.#set({ lastCheckedAt: this.#now() });
    // checkForUpdates() resolves without an event when the updater is inactive (not packaged).
    if (this.#status.state === "checking") this.#set({ state: "idle" });
    // The download runs on in the background (it catches its own failure); the check itself is done.
    const updater = this.#updater;
    if (updater && this.#status.state === "available" && this.#mode === "auto") void this.#download(updater);
    return { ok: true };
  }

  async #download(updater: AutoUpdaterLike): Promise<void> {
    this.#phase = "download";
    this.#set({ state: "downloading", progress: 0, errorCode: null });
    // electron-updater registers its install-on-quit handler only if this is on when the
    // download completes; whether it installs is decided again at quit (see #applyInstallOnQuit).
    updater.autoInstallOnAppQuit = this.#mode === "auto" && !this.#installOnQuitCancelled;
    try {
      await updater.downloadUpdate();
    } catch {
      this.#applyInstallOnQuit();
      this.#fail("DOWNLOAD_FAILED");
      return;
    }
    this.#applyInstallOnQuit();
    // A file cached by an earlier session can finish without a progress event; never without "update-downloaded".
    if (this.#status.state === "downloading") this.#onDownloaded(this.#status.availableVersion);
    this.#phase = null;
  }

  #onAvailable(rawVersion: unknown): void {
    if (this.#phase !== "check") return;
    const version = cleanVersion(rawVersion);
    if (!version) {
      this.#fail("CHECK_FAILED");
      return;
    }
    if (this.#loggedAvailable !== version) {
      this.#loggedAvailable = version;
      this.#log("info", "APP_UPDATE_AVAILABLE", version);
    }
    this.#set({ state: "available", availableVersion: version, errorCode: null });
  }

  #onDownloaded(rawVersion: unknown): void {
    if (this.#status.state === "ready") return;
    const version = cleanVersion(rawVersion) ?? this.#status.availableVersion;
    this.#log("success", "APP_UPDATE_READY", version ?? undefined);
    this.#set({ state: "ready", availableVersion: version, progress: null, errorCode: null });
  }

  #fail(code: UpdateErrorCode): void {
    this.#phase = null;
    if (this.#status.state === "error" && this.#status.errorCode === code) return;
    this.#log("warn", "APP_UPDATE_FAILED", code);
    this.#set({
      state: "error",
      errorCode: code,
      progress: null,
      availableVersion: code === "CHECK_FAILED" ? null : this.#status.availableVersion,
      lastCheckedAt: code === "CHECK_FAILED" ? this.#now() : this.#status.lastCheckedAt,
    });
  }

  /** Install on quit: installed build, automatic updates on, and not uninstalling. */
  #applyInstallOnQuit(): void {
    if (!this.#updater) return;
    this.#updater.autoInstallOnAppQuit = this.#mode === "auto" && this.#automatic && !this.#installOnQuitCancelled;
  }

  #schedule(delay: number): void {
    this.#clearTimer();
    if (!this.#loadUpdater || !this.#automatic || this.#installing) return;
    const timer = setTimeout(() => void this.#runAutomatic(), delay);
    timer.unref();
    this.#timer = timer;
  }

  async #runAutomatic(): Promise<void> {
    this.#timer = undefined;
    const { state } = this.#status;
    // Nothing new to learn: a download is waiting for a restart, or the portable build already links to it.
    if (state !== "ready" && state !== "available") await this.#check();
    this.#schedule(CHECK_INTERVAL_MS);
  }

  #clearTimer(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #set(patch: Partial<UpdateStatus>): void {
    this.#status = { ...this.#status, ...patch };
    const snapshot = this.status();
    for (const listener of this.#listeners) listener(snapshot);
  }
}
