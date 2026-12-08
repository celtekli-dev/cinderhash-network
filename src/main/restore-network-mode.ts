import { app } from "electron";
import { join } from "node:path";
import { createDiscordUpdateEndpoint } from "./discord-update-endpoint";
import { ElevationDeclinedError } from "./engine/nrpt-rules";
import { JsonFileStateStore, SystemProxyController } from "./engine/system-proxy";
import { createWindowsNrptController } from "./engine/windows-nrpt-backend";
import { WindowsProxyBackend } from "./engine/windows-proxy-backend";
import { SettingsStore } from "./settings-store";

/** Switch the NSIS uninstaller passes (scripts/installer.nsh). */
export const RESTORE_NETWORK_SWITCH = "--restore-network";

/** Exit codes scripts/installer.nsh understands. */
export const RESTORE_EXIT = { ok: 0, failed: 1, timedOut: 2, dnsElevationDeclined: 3 } as const;

// Proxy round trips plus, when system-wide mode left rules, the administrator prompt.
// Never let a stuck call block the uninstaller forever.
const HARD_TIMEOUT_MS = 4 * 60_000;

/**
 * Headless run for the uninstaller. It terminates the app before removing it, so without this a
 * pointer to our (now gone) PAC, the system-wide name-resolution rules, the update relay URL in
 * Discord's settings and the login item would outlive the installation. Removing the rules asks
 * for administrator rights only when some exist.
 */
export function runRestoreNetworkMode(): void {
  const watchdog = setTimeout(() => app.exit(RESTORE_EXIT.timedOut), HARD_TIMEOUT_MS);
  void app.whenReady().then(async () => {
    let exitCode: number = RESTORE_EXIT.ok;
    if (process.platform === "win32") {
      const userData = app.getPath("userData");
      try {
        const store = new JsonFileStateStore(join(userData, "network-state.json"));
        await new SystemProxyController(new WindowsProxyBackend(), store).repair();
      } catch {
        exitCode = RESTORE_EXIT.failed;
      }
      try {
        await createWindowsNrptController(userData).remove();
        const settings = new SettingsStore(join(userData, "settings.json"));
        const current = settings.get();
        if (current.systemWide.enabled) {
          await settings.update({ systemWide: { ...current.systemWide, enabled: false } });
        }
      } catch (error) {
        exitCode = error instanceof ElevationDeclinedError ? RESTORE_EXIT.dnsElevationDeclined : RESTORE_EXIT.failed;
      }
      try {
        // Discord's updater must not keep pointing at a relay that is about to be uninstalled.
        await createDiscordUpdateEndpoint(app.getPath("appData"), userData).restore();
      } catch {
        if (exitCode === RESTORE_EXIT.ok) exitCode = RESTORE_EXIT.failed;
      }
      // Removes the Run entry by its AppUserModelId name, whatever path it was registered with.
      if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: false });
    }
    clearTimeout(watchdog);
    app.exit(exitCode);
  });
}
