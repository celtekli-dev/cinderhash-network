import type { OutgoingHttpHeaders } from "node:http";
import electronUpdater from "electron-updater";
import type { AutoUpdaterLike } from "./app-updater";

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

/**
 * electron-updater's updater for this build, configured once: no console logging
 * (it would print feed URLs and file paths), no implicit download, no pre-releases or
 * downgrades, no web installer, and the anonymous staging id. The sha512 from
 * latest.yml is always checked; Authenticode is only checked when app-update.yml names
 * a publisher, which unsigned builds do not.
 */
export function createAutoUpdater(): AutoUpdaterLike {
  // electron-updater is CommonJS and defines `autoUpdater` as a lazy getter, which Node's
  // ES module loader cannot see as a named export: read it from the default export.
  const { autoUpdater } = electronUpdater;
  autoUpdater.logger = null;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true;
  anonymizeUpdater(autoUpdater);
  return autoUpdater;
}
