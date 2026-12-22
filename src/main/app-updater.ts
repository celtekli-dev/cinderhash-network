import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { win32 } from "node:path";
import { z } from "zod";
import type { ActionResult, AppInfo, UpdateErrorCode, UpdateMode, UpdateStatus } from "@shared/ipc";
import type { LogFn } from "./engine/types";

/** First automatic check after start: late enough to stay out of the way of starting and connecting. */
export const FIRST_CHECK_DELAY_MS = 20_000;
/** Automatic updates switched on in Settings: look soon, but let a quick off/on settle first. */
export const ENABLE_CHECK_DELAY_MS = 3_000;
/** Then every few hours while the app runs. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** Re-hashing the installer on quit must never keep the app from closing. */
export const QUIT_VERIFY_TIMEOUT_MS = 8_000;

export interface UpdateVersionInfo {
  readonly version: string;
}

export interface UpdateProgressInfo {
  readonly percent: number;
}

/**
 * electron-updater's update-downloaded event: the release's UpdateInfo (files with their
 * sha512 from latest.yml) plus the path of the verified installer it will run.
 */
export interface UpdateDownloadedInfo extends UpdateVersionInfo {
  readonly downloadedFile?: unknown;
  readonly files?: unknown;
  readonly path?: unknown;
  readonly sha512?: unknown;
}

/** The downloaded installer and the sha512 latest.yml gave for it, kept until it is started. */
export interface VerifiedInstaller {
  readonly file: string;
  readonly sha512: string;
}

/** The part of electron-updater's AppUpdater this module drives (a fake in the tests). */
export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: "update-available" | "update-not-available", listener: (info: UpdateVersionInfo) => void): unknown;
  on(event: "update-downloaded", listener: (info: UpdateDownloadedInfo) => void): unknown;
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
  /** sha512 (base64, as in latest.yml) of a file. Defaults to sha512File. */
  hashFile?: (file: string) => Promise<string>;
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
 * Whether a release from the feed may be offered: a plain release (no pre-release tag) that is
 * newer than the running version. electron-updater already refuses downgrades and pre-releases
 * (allowDowngrade / allowPrerelease off); this holds even if a later version changes that.
 */
export function isNewerRelease(candidate: string, current: string): boolean {
  if (candidate.includes("-")) return false;
  const [core = "", pre] = current.split("-", 2);
  const a = candidate.split(".").map(Number);
  const b = core.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (x !== y) return x > y;
  }
  // Same numbers: only a release of a pre-release (1.2.0 after 1.2.0-beta) is newer.
  return pre !== undefined;
}

/** sha512 of a file, base64-encoded like the sha512 fields of latest.yml. */
export function sha512File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("base64")));
  });
}

const downloadedSchema = z.object({
  downloadedFile: z.string().min(1),
  files: z.array(z.object({ url: z.string(), sha512: z.string().min(1) })).catch([]),
  path: z.string().optional().catch(undefined),
  sha512: z.string().optional().catch(undefined),
});

/** "Cinderhash Network Setup.exe" in a feed URL is "Cinderhash-Network-Setup.exe" on disk (electron-updater). */
function fileKey(urlOrPath: string): string | null {
  try {
    return win32.basename(decodeURIComponent(urlOrPath)).replace(/ /g, "-").toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The installer electron-updater downloaded and the sha512 the release's latest.yml lists for
 * that file name. Null when the event does not say (nothing is installed then).
 */
export function installerFromDownload(info: UpdateDownloadedInfo): VerifiedInstaller | null {
  const parsed = downloadedSchema.safeParse(info);
  if (!parsed.success) return null;
  const { downloadedFile, files, path, sha512 } = parsed.data;
  const key = fileKey(downloadedFile);
  const entries = path && sha512 ? [...files, { url: path, sha512 }] : files;
  const entry = key ? entries.find((candidate) => fileKey(candidate.url) === key) : undefined;
  return entry ? { file: downloadedFile, sha512: entry.sha512 } : null;
}

/**
 * The app's own updates as a small state machine:
 * idle → checking → available → downloading → ready, or → up-to-date / error.
 *
 * - "auto" (installed build): a found version is downloaded in the background
 *   (electron-updater verifies its sha512 from latest.yml) and installed by
 *   install() or, with automatic updates on, by installOnQuit(). Both hash the
 *   installer again right before starting it and refuse it if it changed.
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
  readonly #hashFile: (file: string) => Promise<string>;
  readonly #listeners = new Set<(status: UpdateStatus) => void>();
  #status: UpdateStatus;
  #phase: Phase | null = null;
  #automatic = false;
  #installing = false;
  #installOnQuitCancelled = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Version last announced in the log, so a re-check does not repeat it. */
  #loggedAvailable: string | null = null;
  /** Set with state "ready": what install() and installOnQuit() check before starting it. */
  #installer: VerifiedInstaller | null = null;

  constructor(options: AppUpdaterOptions) {
    this.#mode = options.loadUpdater ? options.mode : "off";
    this.#loadUpdater = this.#mode === "off" ? null : options.loadUpdater;
    this.#log = options.log;
    this.#beforeInstall = options.beforeInstall;
    this.#quit = options.quit;
    this.#now = options.now ?? Date.now;
    this.#hashFile = options.hashFile ?? sha512File;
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
    this.#schedule(FIRST_CHECK_DELAY_MS);
  }

  /** The autoUpdate setting changed. */
  setAutomatic(automatic: boolean): void {
    if (automatic === this.#automatic) return;
    this.#automatic = automatic;
    if (automatic) this.#schedule(ENABLE_CHECK_DELAY_MS);
    else this.#clearTimer();
  }

  /** "Check now": also when automatic updates are off. */
  checkNow(): Promise<ActionResult> {
    return this.#check();
  }

  /**
   * Restores the network as on quit, then closes the app and runs the downloaded installer.
   * The installer is hashed before the restore (a changed file is refused while the app still
   * runs normally) and again right before it starts.
   */
  async install(): Promise<ActionResult> {
    const updater = this.#updater;
    if (!updater || this.#mode !== "auto" || this.#status.state !== "ready") {
      return { ok: false, errorCode: "NOT_READY" };
    }
    if (this.#installing) return { ok: true };
    this.#installing = true;
    this.#clearTimer();
    if (!(await this.#verifyInstaller())) {
      this.#installing = false;
      this.#refuseInstaller();
      return { ok: false, errorCode: "VERIFY_FAILED" };
    }
    try {
      await this.#beforeInstall();
    } catch {
      // shutdown() is bounded and never rejects; the network restore must not block the update either way.
    }
    if (!(await this.#verifyInstaller())) {
      this.#refuseInstaller();
      // The network is already restored and the shutdown cannot run twice: close cleanly.
      this.#quit();
      return { ok: false, errorCode: "VERIFY_FAILED" };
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

  /**
   * The app is quitting normally and its shutdown has run: with automatic updates on, start a
   * downloaded update silently (it does not reopen the app). Replaces electron-updater's own
   * install-on-quit, which would start the file without hashing it again. Never rejects.
   */
  async installOnQuit(): Promise<void> {
    const updater = this.#updater;
    if (!updater || this.#mode !== "auto" || !this.#automatic || this.#installOnQuitCancelled) return;
    if (this.#installing || this.#status.state !== "ready") return;
    this.#installing = true;
    this.#clearTimer();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), QUIT_VERIFY_TIMEOUT_MS);
      timer.unref();
    });
    const verified = await Promise.race([this.#verifyInstaller(), timeout]);
    clearTimeout(timer);
    if (!verified) {
      this.#refuseInstaller();
      return;
    }
    this.#phase = "install";
    try {
      updater.quitAndInstall(true, false);
    } catch {
      this.#fail("INSTALL_FAILED");
    }
  }

  /** Uninstall: a downloaded update must not reinstall the app when it quits. */
  cancelInstallOnQuit(): void {
    this.#installOnQuitCancelled = true;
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
    // Downloads are started (and their rejections caught) here, never implicitly by a check, and
    // installs only by install() / installOnQuit(), which hash the installer first.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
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
      if (this.#phase === "download") this.#onDownloaded(info);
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
    this.#installer = null;
    this.#set({ state: "downloading", progress: 0, errorCode: null });
    try {
      await updater.downloadUpdate();
    } catch {
      this.#fail("DOWNLOAD_FAILED");
      return;
    }
    // electron-updater emits "update-downloaded" (also for a file cached by an earlier session)
    // before the promise resolves. Without it there is no file to verify, so nothing to install.
    if (this.#status.state === "downloading") this.#fail("DOWNLOAD_FAILED");
    this.#phase = null;
  }

  #onAvailable(rawVersion: unknown): void {
    if (this.#phase !== "check") return;
    const version = cleanVersion(rawVersion);
    if (!version || !isNewerRelease(version, this.#status.currentVersion)) {
      this.#fail("CHECK_FAILED");
      return;
    }
    if (this.#loggedAvailable !== version) {
      this.#loggedAvailable = version;
      this.#log("info", "APP_UPDATE_AVAILABLE", version);
    }
    this.#set({ state: "available", availableVersion: version, errorCode: null });
  }

  #onDownloaded(info: UpdateDownloadedInfo): void {
    if (this.#status.state === "ready") return;
    const installer = installerFromDownload(info);
    if (!installer) {
      this.#fail("DOWNLOAD_FAILED");
      return;
    }
    this.#installer = installer;
    const version = cleanVersion(info.version) ?? this.#status.availableVersion;
    this.#log("success", "APP_UPDATE_READY", version ?? undefined);
    this.#set({ state: "ready", availableVersion: version, progress: null, errorCode: null });
  }

  /** Hashes the downloaded installer again and compares it with latest.yml's sha512 kept in memory. */
  async #verifyInstaller(): Promise<boolean> {
    const installer = this.#installer;
    if (!installer) return false;
    try {
      return (await this.#hashFile(installer.file)) === installer.sha512;
    } catch {
      return false;
    }
  }

  /** The installer changed (or vanished) after electron-updater checked it: never start it. */
  #refuseInstaller(): void {
    this.#installer = null;
    this.#fail("VERIFY_FAILED");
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
