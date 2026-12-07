import { app } from "electron";
import { join } from "node:path";
import { JsonFileStateStore, SystemProxyController } from "./engine/system-proxy";
import { WindowsProxyBackend } from "./engine/windows-proxy-backend";

/** Switch the NSIS uninstaller passes (scripts/installer.nsh). */
export const RESTORE_NETWORK_SWITCH = "--restore-network";

// Two PowerShell round trips at most; never let a stuck call block the uninstaller forever.
const HARD_TIMEOUT_MS = 70_000;

/**
 * Headless run for the uninstaller. It terminates the app before removing it, so without this a
 * pointer to our (now gone) PAC and the login item would outlive the installation.
 */
export function runRestoreNetworkMode(): void {
  const watchdog = setTimeout(() => app.exit(2), HARD_TIMEOUT_MS);
  void app.whenReady().then(async () => {
    let exitCode = 0;
    if (process.platform === "win32") {
      try {
        const store = new JsonFileStateStore(join(app.getPath("userData"), "network-state.json"));
        await new SystemProxyController(new WindowsProxyBackend(), store).repair();
      } catch {
        exitCode = 1;
      }
      // Removes the Run entry by its AppUserModelId name, whatever path it was registered with.
      if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: false });
    }
    clearTimeout(watchdog);
    app.exit(exitCode);
  });
}
