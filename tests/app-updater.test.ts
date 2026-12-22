import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogCode, LogLevel, UpdateStatus } from "@shared/ipc";
import {
  AppUpdater,
  CHECK_INTERVAL_MS,
  cleanVersion,
  ENABLE_CHECK_DELAY_MS,
  FIRST_CHECK_DELAY_MS,
  updateModeFor,
  type AutoUpdaterLike,
  type UpdateProgressInfo,
  type UpdateVersionInfo,
} from "../src/main/app-updater";
import { ANONYMOUS_STAGING_ID, anonymizeUpdater, type StagingIdHolder } from "../src/main/update-source";

type CheckOutcome = { kind: "available"; version: string } | { kind: "none" } | { kind: "fail" };
type DownloadOutcome = { kind: "ok"; version: string } | { kind: "fail" };

/** Behaves like electron-updater: events first, then the promise; failures emit "error" and reject. */
class FakeAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checks = 0;
  downloads = 0;
  installs: Array<[boolean | undefined, boolean | undefined]> = [];
  nextCheck: CheckOutcome = { kind: "none" };
  nextDownload: DownloadOutcome = { kind: "ok", version: "1.2.0" };
  /** Install-on-quit flag at the moment the download finished (electron-updater adds its quit handler then). */
  installOnQuitWhenDownloaded: boolean | null = null;
  failInstall = false;
  #releaseDownload: (() => void) | null = null;
  holdDownloads = false;

  override on(
    event: "update-available" | "update-not-available" | "update-downloaded",
    listener: (info: UpdateVersionInfo) => void,
  ): this;
  override on(event: "download-progress", listener: (info: UpdateProgressInfo) => void): this;
  override on(event: "error", listener: (error: Error) => void): this;
  override on(event: string, listener: Parameters<EventEmitter["on"]>[1]): this {
    return super.on(event, listener);
  }

  checkForUpdates(): Promise<unknown> {
    this.checks += 1;
    const outcome = this.nextCheck;
    return Promise.resolve().then(() => {
      if (outcome.kind === "fail") {
        const error = new Error("net::ERR_INTERNET_DISCONNECTED");
        this.emit("error", error);
        throw error;
      }
      if (outcome.kind === "available") this.emit("update-available", { version: outcome.version });
      else this.emit("update-not-available", { version: "1.1.0" });
      return { isUpdateAvailable: outcome.kind === "available" };
    });
  }

  async downloadUpdate(): Promise<unknown> {
    this.downloads += 1;
    const outcome = this.nextDownload;
    if (this.holdDownloads) await new Promise<void>((resolve) => (this.#releaseDownload = resolve));
    this.emit("download-progress", { percent: 42.7 });
    if (outcome.kind === "fail") {
      const error = new Error("sha512 checksum mismatch");
      this.emit("error", error);
      throw error;
    }
    this.emit("update-downloaded", { version: outcome.version });
    this.installOnQuitWhenDownloaded = this.autoInstallOnAppQuit;
    return ["installer.exe"];
  }

  releaseDownload(): void {
    this.#releaseDownload?.();
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.installs.push([isSilent, isForceRunAfter]);
    if (this.failInstall) this.emit("error", new Error("No update filepath provided, can't quit and install"));
  }
}

interface Harness {
  updates: AppUpdater;
  fake: FakeAutoUpdater;
  logs: Array<[LogLevel, LogCode, string | undefined]>;
  events: string[];
  statuses: UpdateStatus[];
}

function harness(mode: "auto" | "notify" | "off" = "auto"): Harness {
  const fake = new FakeAutoUpdater();
  const logs: Harness["logs"] = [];
  const events: string[] = [];
  const statuses: UpdateStatus[] = [];
  const updates = new AppUpdater({
    mode,
    currentVersion: "1.1.0",
    loadUpdater: mode === "off" ? null : () => Promise.resolve(fake),
    log: (level, code, detail) => logs.push([level, code, detail]),
    beforeInstall: async () => {
      events.push("shutdown:start");
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push("shutdown:done");
    },
    quit: () => events.push("quit"),
    now: () => 1_700_000_000_000,
  });
  updates.onChange((status) => statuses.push(status));
  return { updates, fake, logs, events, statuses };
}

/** Lets the fake's promise chains (and the background download) run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("AppUpdater: installed build", () => {
  it("checks, downloads in the background and becomes ready", async () => {
    const { updates, fake, logs, statuses } = harness();
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    expect(updates.status()).toMatchObject({ mode: "auto", state: "idle", currentVersion: "1.1.0" });

    await expect(updates.checkNow()).resolves.toEqual({ ok: true });
    await settle();

    expect(statuses.map((status) => status.state)).toEqual(
      expect.arrayContaining(["checking", "available", "downloading", "ready"]),
    );
    const progress = statuses.find((status) => status.state === "downloading" && status.progress === 42);
    expect(progress).toBeDefined();
    expect(updates.status()).toMatchObject({ state: "ready", availableVersion: "1.2.0", progress: null });
    expect(fake.autoDownload).toBe(false);
    expect(fake.downloads).toBe(1);
    expect(logs).toEqual([
      ["info", "APP_UPDATE_AVAILABLE", "1.2.0"],
      ["success", "APP_UPDATE_READY", "1.2.0"],
    ]);
  });

  it("answers a check before the download is done", async () => {
    const { updates, fake } = harness();
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    fake.holdDownloads = true;
    await expect(updates.checkNow()).resolves.toEqual({ ok: true });
    await settle();
    expect(updates.status().state).toBe("downloading");
    await expect(updates.checkNow()).resolves.toEqual({ ok: false, errorCode: "BUSY" });
    fake.releaseDownload();
    await settle();
    expect(updates.status().state).toBe("ready");
  });

  it("reports up to date", async () => {
    const { updates, fake } = harness();
    await updates.checkNow();
    expect(updates.status()).toMatchObject({
      state: "up-to-date",
      availableVersion: null,
      lastCheckedAt: 1_700_000_000_000,
    });
    expect(fake.downloads).toBe(0);
  });

  it("turns a failed check or download into an error code, logged once", async () => {
    const { updates, fake, logs } = harness();
    fake.nextCheck = { kind: "fail" };
    await expect(updates.checkNow()).resolves.toEqual({ ok: false, errorCode: "CHECK_FAILED" });
    expect(updates.status()).toMatchObject({ state: "error", errorCode: "CHECK_FAILED" });
    expect(logs).toEqual([["warn", "APP_UPDATE_FAILED", "CHECK_FAILED"]]);

    fake.nextCheck = { kind: "available", version: "1.2.0" };
    fake.nextDownload = { kind: "fail" };
    await updates.checkNow();
    await settle();
    expect(updates.status()).toMatchObject({ state: "error", errorCode: "DOWNLOAD_FAILED", availableVersion: "1.2.0" });
    expect(logs.filter(([, code]) => code === "APP_UPDATE_FAILED")).toHaveLength(2);
  });

  it("fails a check whose version is not a version", async () => {
    const { updates, fake } = harness();
    fake.nextCheck = { kind: "available", version: "<img src=x>" };
    await updates.checkNow();
    await settle();
    expect(updates.status()).toMatchObject({ state: "error", errorCode: "CHECK_FAILED", availableVersion: null });
    expect(fake.downloads).toBe(0);
  });

  it("restores the network before the installer starts", async () => {
    const { updates, fake, events } = harness();
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    await updates.checkNow();
    await settle();

    await expect(updates.install()).resolves.toEqual({ ok: true });
    expect(events).toEqual(["shutdown:start", "shutdown:done"]);
    expect(fake.installs).toEqual([[true, true]]);
    // A second click while quitting does nothing more.
    await expect(updates.install()).resolves.toEqual({ ok: true });
    expect(fake.installs).toHaveLength(1);
  });

  it("refuses to install without a downloaded update", async () => {
    const { updates, fake, events } = harness();
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "NOT_READY" });
    expect(events).toEqual([]);
    expect(fake.installs).toEqual([]);
  });

  it("quits cleanly when the installer cannot start after the network was restored", async () => {
    const { updates, fake, events } = harness();
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    await updates.checkNow();
    await settle();
    fake.failInstall = true;
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "INSTALL_FAILED" });
    expect(events).toEqual(["shutdown:start", "shutdown:done", "quit"]);
  });

  it("installs on quit only with automatic updates on, and never after uninstall", async () => {
    const { updates, fake } = harness();
    updates.start(false);
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    await updates.checkNow();
    await settle();
    // On while the download finished (so electron-updater adds its quit handler), then the setting decides.
    expect(fake.installOnQuitWhenDownloaded).toBe(true);
    expect(fake.autoInstallOnAppQuit).toBe(false);
    updates.setAutomatic(true);
    expect(fake.autoInstallOnAppQuit).toBe(true);
    updates.cancelInstallOnQuit();
    expect(fake.autoInstallOnAppQuit).toBe(false);
    updates.setAutomatic(false);
    updates.setAutomatic(true);
    expect(fake.autoInstallOnAppQuit).toBe(false);
  });
});

describe("AppUpdater: automatic checks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("checks after the first delay and then every few hours, only while on", async () => {
    const { updates, fake } = harness("auto");
    updates.start(true);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
    expect(fake.checks).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.checks).toBe(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(fake.checks).toBe(2);

    updates.setAutomatic(false);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 3);
    expect(fake.checks).toBe(2);

    updates.setAutomatic(true);
    await vi.advanceTimersByTimeAsync(ENABLE_CHECK_DELAY_MS);
    expect(fake.checks).toBe(3);
    updates.dispose();
  });

  it("never checks when the setting is off at start, but Check now still works", async () => {
    const { updates, fake } = harness("auto");
    updates.start(false);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(fake.checks).toBe(0);
    await updates.checkNow();
    expect(fake.checks).toBe(1);
  });

  it("stops looking once a download waits for a restart", async () => {
    const { updates, fake } = harness("auto");
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    updates.start(true);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(updates.status().state).toBe("ready");
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 3);
    expect(fake.checks).toBe(1);
    updates.dispose();
  });
});

describe("AppUpdater: portable and development builds", () => {
  it("portable: only tells that a version is out, never downloads or installs", async () => {
    const { updates, fake } = harness("notify");
    updates.start(true);
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    await updates.checkNow();
    await settle();
    expect(updates.status()).toMatchObject({ mode: "notify", state: "available", availableVersion: "1.2.0" });
    expect(fake.downloads).toBe(0);
    expect(fake.autoInstallOnAppQuit).toBe(false);
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "NOT_READY" });
    updates.dispose();
  });

  it("development: does nothing", async () => {
    const { updates, fake } = harness("off");
    updates.start(true);
    expect(updates.status().mode).toBe("off");
    await expect(updates.checkNow()).resolves.toEqual({ ok: false, errorCode: "UPDATES_OFF" });
    expect(fake.checks).toBe(0);
    updates.dispose();
  });

  it("a failing load fails that check and is tried again next time", async () => {
    const fake = new FakeAutoUpdater();
    let attempts = 0;
    const updates = new AppUpdater({
      mode: "auto",
      currentVersion: "1.1.0",
      loadUpdater: () => (++attempts === 1 ? Promise.reject(new Error("load")) : Promise.resolve(fake)),
      log: () => undefined,
      beforeInstall: () => Promise.resolve(),
      quit: () => undefined,
    });
    await expect(updates.checkNow()).resolves.toEqual({ ok: false, errorCode: "CHECK_FAILED" });
    await expect(updates.checkNow()).resolves.toEqual({ ok: true });
    expect(updates.status().state).toBe("up-to-date");
  });

  it("maps distributions to update modes", () => {
    expect(updateModeFor("installed")).toBe("auto");
    expect(updateModeFor("portable")).toBe("notify");
    expect(updateModeFor("dev")).toBe("off");
  });
});

describe("cleanVersion", () => {
  it("keeps plain versions only", () => {
    expect(cleanVersion("1.2.0")).toBe("1.2.0");
    expect(cleanVersion("2.0.0-beta.1")).toBe("2.0.0-beta.1");
    expect(cleanVersion("v1.2.0")).toBeNull();
    expect(cleanVersion("1.2")).toBeNull();
    expect(cleanVersion("1.2.0 <b>")).toBeNull();
    expect(cleanVersion(12)).toBeNull();
  });
});

describe("anonymizeUpdater", () => {
  it("sends a constant staging id and never creates the per-install one", async () => {
    const created: string[] = [];
    const updater: StagingIdHolder & { stagingUserIdPromise: { value: Promise<string> } } = {
      requestHeaders: { Accept: "*/*" },
      isUserWithinRollout: () => false,
      stagingUserIdPromise: {
        get value() {
          created.push("random-id");
          return Promise.resolve("random-id");
        },
      },
    };
    anonymizeUpdater(updater);
    expect(updater.requestHeaders).toEqual({ Accept: "*/*", "x-user-staging-id": ANONYMOUS_STAGING_ID });
    expect(await updater.isUserWithinRollout(undefined as never)).toBe(true);
    await expect(updater.stagingUserIdPromise.value).resolves.toBe(ANONYMOUS_STAGING_ID);
    expect(created).toEqual([]);
  });
});
