import type { OutgoingHttpHeaders } from "node:http";
import electronUpdater from "electron-updater";
import type { AutoUpdaterLike } from "./app-updater";

/**
 * The only release feed. Set in code (setFeedURL) so the provider, host and protocol never come
 * from app-update.yml (or a dev-app-update.yml); electron-builder.yml's publish block names the
 * same repository so that builds produce latest.yml for it (a test keeps the two in step).
 */
export const UPDATE_FEED = { provider: "github", owner: "celtekli-dev", repo: "cinderhash-network" } as const;

/**
 * Hosts electron-updater may reach, HTTPS only: github.com serves the feed (releases.atom,
 * releases/latest) and latest.yml, and redirects release downloads to GitHub's asset servers
 * (release-assets.githubusercontent.com today, objects.githubusercontent.com before 2025).
 * Anything else, including a redirect elsewhere or to plain HTTP, is cancelled. If GitHub moves
 * its downloads again, updates fail closed and the app links to the release page instead.
 */
export const UPDATE_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);

/**
 * The in-memory session electron-updater 6.8 sends every request through (its NET_SESSION_NAME,
 * created with { cache: false }). Electron returns the existing session for a partition, so the
 * same options are passed here.
 */
export const UPDATER_SESSION_PARTITION = "electron-updater";

export function isAllowedUpdateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.port === "" &&
      parsed.username === "" &&
      parsed.password === "" &&
      UPDATE_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

type BeforeRequestListener = (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void;

/** The part of Electron's `session` module the guard needs (a fake in the tests). */
export interface UpdaterSessions {
  fromPartition(
    partition: string,
    options: { cache: boolean },
  ): { webRequest: { onBeforeRequest(listener: BeforeRequestListener): void } };
}

/**
 * Cancels every request of the updater's session that is not HTTPS to UPDATE_HOSTS. electron-updater
 * follows redirects itself, with a new request each time, so every hop passes through here; a
 * cancelled request fails the check or download (net::ERR_BLOCKED_BY_CLIENT).
 */
export function guardUpdaterSession(sessions: UpdaterSessions): void {
  sessions
    .fromPartition(UPDATER_SESSION_PARTITION, { cache: false })
    .webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedUpdateUrl(details.url) }));
}

/**
 * Sent instead of electron-updater's own per-install random id. That id only serves
 * staged rollouts (a percentage of users gets a release first), which this app does
 * not use; with a constant every copy of the app sends the same value.
 */
export const ANONYMOUS_STAGING_ID = "00000000-0000-0000-0000-000000000000";

/** The members of electron-updater's AppUpdater that hold or use the per-install id. */
export interface StagingIdHolder {
  requestHeaders: OutgoingHttpHeaders | null;
  isUserWithinRollout: (info: never) => boolean | Promise<boolean>;
}

/**
 * Nothing about the user may leave the machine. electron-updater 6.8 sends a random
 * id, created once and kept in the app-data folder (".updaterId"), as the
 * x-user-staging-id header with every request to the release feed. This replaces it
 * with a constant (requestHeaders win over the updater's own headers) and keeps the
 * file from being created at all.
 */
export function anonymizeUpdater(updater: StagingIdHolder): void {
  updater.requestHeaders = { ...updater.requestHeaders, "x-user-staging-id": ANONYMOUS_STAGING_ID };
  // No staged rollouts: every copy takes a release as soon as it is published.
  updater.isUserWithinRollout = () => true;
  // Internal of electron-updater 6.8 (pinned in the lockfile): the lazily created id file.
  // If a later version renames it, this does nothing and the header above still holds.
  if ("stagingUserIdPromise" in updater) {
    Object.defineProperty(updater, "stagingUserIdPromise", {
      value: { value: Promise.resolve(ANONYMOUS_STAGING_ID) },
      configurable: true,
    });
  }
}

/** The settings of electron-updater's AppUpdater that configureUpdater sets. */
export interface ConfigurableUpdater extends StagingIdHolder {
  logger: null | object;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  forceDevUpdateConfig: boolean;
  disableWebInstaller: boolean;
  setFeedURL(options: typeof UPDATE_FEED): void;
}

/**
 * Configures electron-updater once: the fixed GitHub feed behind the host guard, no console
 * logging (it would print feed URLs and file paths), no implicit download or install on quit
 * (AppUpdater verifies and starts installs itself), no pre-releases or downgrades, no dev feed
 * file, no web installer, and the anonymous staging id. The sha512 from latest.yml is always
 * checked; Authenticode only when app-update.yml names a publisher, which unsigned builds do not.
 */
export function configureUpdater(updater: ConfigurableUpdater, sessions: UpdaterSessions): void {
  guardUpdaterSession(sessions);
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.forceDevUpdateConfig = false;
  updater.disableWebInstaller = true;
  updater.setFeedURL(UPDATE_FEED);
  anonymizeUpdater(updater);
}

export function createAutoUpdater(sessions: UpdaterSessions): AutoUpdaterLike {
  // electron-updater is CommonJS and defines `autoUpdater` as a lazy getter, which Node's
  // ES module loader cannot see as a named export: read it from the default export.
  const { autoUpdater } = electronUpdater;
  configureUpdater(autoUpdater, sessions);
  return autoUpdater;
}
