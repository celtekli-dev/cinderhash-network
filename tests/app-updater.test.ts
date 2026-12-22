import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELEASES_URL, type LogCode, type LogLevel, type UpdateStatus } from "@shared/ipc";
import {
  AppUpdater,
  CHECK_INTERVAL_MS,
  cleanVersion,
  ENABLE_CHECK_DELAY_MS,
  FIRST_CHECK_DELAY_MS,
  installerFromDownload,
  isNewerRelease,
  QUIT_VERIFY_TIMEOUT_MS,
  sha512File,
  updateModeFor,
  type AutoUpdaterLike,
  type UpdateDownloadedInfo,
  type UpdateProgressInfo,
  type UpdateVersionInfo,
} from "../src/main/app-updater";
import {
  ANONYMOUS_STAGING_ID,
  anonymizeUpdater,
  configureUpdater,
  guardUpdaterSession,
  isAllowedUpdateUrl,
  UPDATE_FEED,
  UPDATER_SESSION_PARTITION,
  type ConfigurableUpdater,
  type StagingIdHolder,
  type UpdaterSessions,
} from "../src/main/update-source";

const INSTALLER = String.raw`C:\Users\u\AppData\Local\cinderhash-network-updater\pending\Cinderhash-Network-Setup-1.2.0.exe`;
const GOOD_HASH = "R29vZC1zaGE1MTI=";

/** update-downloaded as electron-updater 6.8 emits it: the UpdateInfo from latest.yml plus the file. */
function downloadedInfo(version: string): UpdateDownloadedInfo {
  return {
    version,
    files: [{ url: `Cinderhash-Network-Setup-${version}.exe`, sha512: GOOD_HASH, size: 1 }],
    path: `Cinderhash-Network-Setup-${version}.exe`,
    sha512: GOOD_HASH,
    downloadedFile: INSTALLER,
  };
}

type CheckOutcome = { kind: "available"; version: string } | { kind: "none" } | { kind: "fail" };
type DownloadOutcome = { kind: "ok"; version: string; info?: UpdateDownloadedInfo } | { kind: "fail" };

/** Behaves like electron-updater: events first, then the promise; failures emit "error" and reject. */
class FakeAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checks = 0;
  downloads = 0;
  installs: Array<[boolean | undefined, boolean | undefined]> = [];
  nextCheck: CheckOutcome = { kind: "none" };
  nextDownload: DownloadOutcome = { kind: "ok", version: "1.2.0" };
  /** electron-updater's own install-on-quit flag when the download finished (it adds its quit handler then). */
  installOnQuitWhenDownloaded: boolean | null = null;
  failInstall = false;
  #releaseDownload: (() => void) | null = null;
  holdDownloads = false;

  override on(event: "update-available" | "update-not-available", listener: (info: UpdateVersionInfo) => void): this;
  override on(event: "update-downloaded", listener: (info: UpdateDownloadedInfo) => void): this;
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
    this.emit("update-downloaded", outcome.info ?? downloadedInfo(outcome.version));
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
  /** What hashing the installer returns next (one entry per call; the last one repeats). */
  hashes: string[];
  hashed: string[];
}

function harness(mode: "auto" | "notify" | "off" = "auto", hashFile?: (file: string) => Promise<string>): Harness {
  const fake = new FakeAutoUpdater();
  const logs: Harness["logs"] = [];
  const events: string[] = [];
  const statuses: UpdateStatus[] = [];
  const hashes = [GOOD_HASH];
  const hashed: string[] = [];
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
    hashFile:
      hashFile ??
      ((file) => {
        hashed.push(file);
        events.push("hash");
        return Promise.resolve((hashes.length > 1 ? hashes.shift() : hashes[0]) ?? "");
      }),
  });
  updates.onChange((status) => statuses.push(status));
  return { updates, fake, logs, events, statuses, hashes, hashed };
}

async function readyHarness(): Promise<Harness> {
  const h = harness();
  h.fake.nextCheck = { kind: "available", version: "1.2.0" };
  await h.updates.checkNow();
  await settle();
  expect(h.updates.status().state).toBe("ready");
  return h;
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

  it("restores the network before the installer starts, hashing it before and after", async () => {
    const { updates, fake, events, hashed } = await readyHarness();

    await expect(updates.install()).resolves.toEqual({ ok: true });
    expect(events).toEqual(["hash", "shutdown:start", "shutdown:done", "hash"]);
    expect(hashed).toEqual([INSTALLER, INSTALLER]);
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
    const { updates, fake, events } = await readyHarness();
    fake.failInstall = true;
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "INSTALL_FAILED" });
    expect(events).toEqual(["hash", "shutdown:start", "shutdown:done", "hash", "quit"]);
  });

  it("refuses an installer that changed after the download, and the app keeps running", async () => {
    const { updates, fake, events, hashes, logs } = await readyHarness();
    hashes.splice(0, hashes.length, "dGFtcGVyZWQ=");
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "VERIFY_FAILED" });
    expect(events).toEqual(["hash"]);
    expect(fake.installs).toEqual([]);
    expect(updates.status()).toMatchObject({ state: "error", errorCode: "VERIFY_FAILED", availableVersion: "1.2.0" });
    expect(logs.at(-1)).toEqual(["warn", "APP_UPDATE_FAILED", "VERIFY_FAILED"]);
    // Not ready any more: a second click cannot start it either.
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "NOT_READY" });

    // The next check downloads it again (electron-updater re-verifies or replaces its cached file).
    hashes.splice(0, hashes.length, GOOD_HASH);
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    await updates.checkNow();
    await settle();
    expect(fake.downloads).toBe(2);
    expect(updates.status().state).toBe("ready");
  });

  it("refuses an installer that changed while the network was restored, then quits", async () => {
    const { updates, fake, events, hashes } = await readyHarness();
    hashes.splice(0, hashes.length, GOOD_HASH, "dGFtcGVyZWQ=");
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "VERIFY_FAILED" });
    expect(events).toEqual(["hash", "shutdown:start", "shutdown:done", "hash", "quit"]);
    expect(fake.installs).toEqual([]);
  });

  it("refuses an installer that cannot be read", async () => {
    const { updates, fake } = harness("auto", () => Promise.reject(new Error("ENOENT")));
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    await updates.checkNow();
    await settle();
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "VERIFY_FAILED" });
    expect(fake.installs).toEqual([]);
  });

  it("never lets electron-updater install on quit by itself", async () => {
    const { fake } = await readyHarness();
    expect(fake.installOnQuitWhenDownloaded).toBe(false);
    expect(fake.autoInstallOnAppQuit).toBe(false);
  });

  it("installs on quit after hashing, only with automatic updates on, never after uninstall", async () => {
    const off = await readyHarness();
    off.updates.start(false);
    await off.updates.installOnQuit();
    expect(off.fake.installs).toEqual([]);
    expect(off.events).toEqual([]);

    const on = await readyHarness();
    on.updates.start(true);
    await on.updates.installOnQuit();
    // Silent, and the app stays closed: the user quit it.
    expect(on.fake.installs).toEqual([[true, false]]);
    expect(on.events).toEqual(["hash"]);
    await on.updates.installOnQuit();
    expect(on.fake.installs).toHaveLength(1);
    on.updates.dispose();

    const uninstalling = await readyHarness();
    uninstalling.updates.start(true);
    uninstalling.updates.cancelInstallOnQuit();
    await uninstalling.updates.installOnQuit();
    expect(uninstalling.fake.installs).toEqual([]);
    uninstalling.updates.dispose();
  });

  it("does not install on quit when the installer changed", async () => {
    const { updates, fake, hashes } = await readyHarness();
    updates.start(true);
    hashes.splice(0, hashes.length, "dGFtcGVyZWQ=");
    await updates.installOnQuit();
    expect(fake.installs).toEqual([]);
    expect(updates.status()).toMatchObject({ state: "error", errorCode: "VERIFY_FAILED" });
    updates.dispose();
  });

  it("does not install on quit without a downloaded update", async () => {
    const { updates, fake } = harness();
    updates.start(true);
    await updates.installOnQuit();
    expect(fake.installs).toEqual([]);
    updates.dispose();
  });

  it("fails a download whose event names no file from latest.yml", async () => {
    const { updates, fake } = harness();
    fake.nextCheck = { kind: "available", version: "1.2.0" };
    fake.nextDownload = {
      kind: "ok",
      version: "1.2.0",
      info: { ...downloadedInfo("1.2.0"), downloadedFile: String.raw`C:\x\other.exe` },
    };
    await updates.checkNow();
    await settle();
    expect(updates.status()).toMatchObject({ state: "error", errorCode: "DOWNLOAD_FAILED" });
    await expect(updates.install()).resolves.toEqual({ ok: false, errorCode: "NOT_READY" });
  });

  it("never offers the running version, an older one or a pre-release", async () => {
    for (const version of ["1.1.0", "1.0.9", "1.2.0-beta.1"]) {
      const { updates, fake } = harness();
      fake.nextCheck = { kind: "available", version };
      await updates.checkNow();
      await settle();
      expect(updates.status()).toMatchObject({ state: "error", errorCode: "CHECK_FAILED", availableVersion: null });
      expect(fake.downloads).toBe(0);
    }
  });
});

describe("AppUpdater: install on quit timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives up hashing after the timeout so quitting never hangs", async () => {
    const h = harness("auto", () => new Promise<string>(() => undefined));
    h.fake.nextCheck = { kind: "available", version: "1.2.0" };
    await h.updates.checkNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.updates.status().state).toBe("ready");
    h.updates.start(true);
    const quitting = h.updates.installOnQuit();
    await vi.advanceTimersByTimeAsync(QUIT_VERIFY_TIMEOUT_MS);
    await quitting;
    expect(h.fake.installs).toEqual([]);
    expect(h.updates.status().errorCode).toBe("VERIFY_FAILED");
    h.updates.dispose();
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

describe("isNewerRelease", () => {
  it("accepts only newer plain releases", () => {
    expect(isNewerRelease("1.2.0", "1.1.0")).toBe(true);
    expect(isNewerRelease("1.1.1", "1.1.0")).toBe(true);
    expect(isNewerRelease("2.0.0", "1.9.9")).toBe(true);
    expect(isNewerRelease("1.10.0", "1.9.0")).toBe(true);
    expect(isNewerRelease("1.1.0", "1.1.0")).toBe(false);
    expect(isNewerRelease("1.0.9", "1.1.0")).toBe(false);
    expect(isNewerRelease("1.2.0-beta.1", "1.1.0")).toBe(false);
    expect(isNewerRelease("1.1.0", "1.1.0-beta.2")).toBe(true);
  });
});

describe("installerFromDownload", () => {
  it("takes the sha512 latest.yml lists for the downloaded file name", () => {
    expect(installerFromDownload(downloadedInfo("1.2.0"))).toEqual({ file: INSTALLER, sha512: GOOD_HASH });
    // electron-updater stores "a b.exe" from the feed as "a-b.exe"; URLs may be encoded.
    expect(
      installerFromDownload({
        version: "1.2.0",
        files: [
          { url: "Cinderhash-Network-Portable-1.2.0.exe", sha512: "other" },
          { url: "Cinderhash%20Network%20Setup%201.2.0.exe", sha512: "spaced" },
        ],
        downloadedFile: String.raw`C:\cache\pending\Cinderhash-Network-Setup-1.2.0.exe`,
      }),
    ).toEqual({ file: String.raw`C:\cache\pending\Cinderhash-Network-Setup-1.2.0.exe`, sha512: "spaced" });
  });

  it("returns null without a file or a checksum for it", () => {
    expect(installerFromDownload({ version: "1.2.0" })).toBeNull();
    expect(installerFromDownload({ ...downloadedInfo("1.2.0"), files: [], path: undefined })).toBeNull();
    expect(installerFromDownload({ ...downloadedInfo("1.2.0"), files: "nope", path: 3 })).toBeNull();
    expect(
      installerFromDownload({ ...downloadedInfo("1.2.0"), files: [], path: "Cinderhash-Network-Setup-1.2.0.exe" }),
    ).toEqual({ file: INSTALLER, sha512: GOOD_HASH });
  });
});

describe("sha512File", () => {
  it("hashes a file like latest.yml does (base64)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cinderhash-hash-"));
    try {
      const file = join(dir, "installer.exe");
      writeFileSync(file, Buffer.alloc(300_000, 7));
      const expected = createHash("sha512").update(readFileSync(file)).digest("base64");
      await expect(sha512File(file)).resolves.toBe(expected);
      await expect(sha512File(join(dir, "missing.exe"))).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

describe("update feed and host guard", () => {
  it("allows only HTTPS to github.com and GitHub's release asset hosts", () => {
    expect(isAllowedUpdateUrl("https://github.com/celtekli-dev/cinderhash-network/releases.atom")).toBe(true);
    expect(isAllowedUpdateUrl("https://release-assets.githubusercontent.com/github-production-release-asset/1/2")).toBe(
      true,
    );
    expect(isAllowedUpdateUrl("https://objects.githubusercontent.com/github-production-release-asset-2e65be/1")).toBe(
      true,
    );
    expect(isAllowedUpdateUrl("http://github.com/celtekli-dev/cinderhash-network/releases.atom")).toBe(false);
    expect(isAllowedUpdateUrl("https://github.com:8443/x")).toBe(false);
    expect(isAllowedUpdateUrl("https://user:pw@github.com/x")).toBe(false);
    expect(isAllowedUpdateUrl("https://raw.githubusercontent.com/someone/else/main/latest.yml")).toBe(false);
    expect(isAllowedUpdateUrl("https://github.com.example.net/x")).toBe(false);
    expect(isAllowedUpdateUrl("https://api.github.com/repos/x/y/releases/latest")).toBe(false);
    expect(isAllowedUpdateUrl("file:///C:/Windows/evil.exe")).toBe(false);
    expect(isAllowedUpdateUrl("not a url")).toBe(false);
  });

  it("cancels every other request of electron-updater's session", () => {
    const opened: Array<[string, { cache: boolean }]> = [];
    let listener: Parameters<ReturnType<UpdaterSessions["fromPartition"]>["webRequest"]["onBeforeRequest"]>[0] | null =
      null;
    const sessions: UpdaterSessions = {
      fromPartition(partition, options) {
        opened.push([partition, options]);
        return { webRequest: { onBeforeRequest: (next) => (listener = next) } };
      },
    };
    guardUpdaterSession(sessions);
    expect(opened).toEqual([[UPDATER_SESSION_PARTITION, { cache: false }]]);
    const decide = (url: string) => {
      let cancel: boolean | null = null;
      listener?.({ url }, (response) => (cancel = response.cancel));
      return cancel;
    };
    expect(decide("https://github.com/celtekli-dev/cinderhash-network/releases/download/v1.2.0/latest.yml")).toBe(
      false,
    );
    expect(decide("http://release-assets.githubusercontent.com/x")).toBe(true);
    expect(decide("https://evil.example/latest.yml")).toBe(true);
  });

  it("sets the fixed feed and the safe defaults", () => {
    const feeds: unknown[] = [];
    const updater: ConfigurableUpdater = {
      logger: {},
      autoDownload: true,
      autoInstallOnAppQuit: true,
      allowPrerelease: true,
      allowDowngrade: true,
      forceDevUpdateConfig: true,
      disableWebInstaller: false,
      requestHeaders: null,
      isUserWithinRollout: () => false,
      setFeedURL: (options) => feeds.push(options),
    };
    const sessions: UpdaterSessions = { fromPartition: () => ({ webRequest: { onBeforeRequest: () => undefined } }) };
    configureUpdater(updater, sessions);
    expect(feeds).toEqual([UPDATE_FEED]);
    expect(updater).toMatchObject({
      logger: null,
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowPrerelease: false,
      allowDowngrade: false,
      forceDevUpdateConfig: false,
      disableWebInstaller: true,
    });
  });

  it("names the same repository as electron-builder.yml and the release link", () => {
    const config = readFileSync(join(__dirname, "..", "electron-builder.yml"), "utf8");
    expect(config).toMatch(
      new RegExp(
        String.raw`publish:\s*\n\s*- provider: github\s*\n\s*owner: ${UPDATE_FEED.owner}\s*\n\s*repo: ${UPDATE_FEED.repo}\s*\n`,
      ),
    );
    expect(RELEASES_URL).toBe(`https://github.com/${UPDATE_FEED.owner}/${UPDATE_FEED.repo}/releases/latest`);
  });
});
