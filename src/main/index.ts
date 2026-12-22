import { app, Menu, session } from "electron";
import { AppController } from "./app-controller";
import { RESTORE_NETWORK_SWITCH, runRestoreNetworkMode } from "./restore-network-mode";

const startHidden = process.argv.includes("--hidden");

/** Deny everything the UI never needs: new windows, navigation, webviews, permissions. */
function hardenWebContents(): void {
  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-redirect", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}

function bootstrap(): void {
  let controller: AppController | null = null;
  let cleanedUp = false;

  hardenWebContents();

  // A second start with --hidden is Windows starting the app at logon again (the login item can
  // race a running instance): it must not pop the window up. Any other second start shows it.
  app.on("second-instance", (_event, argv) => {
    if (!argv.includes("--hidden")) controller?.showWindow();
  });

  // Network settings are always restored before the process goes away; only then may a
  // downloaded update start (the installer terminates a running app).
  app.on("before-quit", (event) => {
    const current = controller;
    if (cleanedUp || !current) return;
    event.preventDefault();
    void current
      .shutdown()
      .then(() => current.installUpdateOnQuit())
      .finally(() => {
        cleanedUp = true;
        app.quit();
      });
  });
  app.on("window-all-closed", () => app.quit());

  process.on("uncaughtException", () => controller?.emergencyRestore());
  process.on("unhandledRejection", () => controller?.emergencyRestore());
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (controller) controller.quit();
      else app.exit(0);
    });
  }

  void app.whenReady().then(async () => {
    if (app.isPackaged) Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    controller = new AppController();
    await controller.start(startHidden);
  });
}

// Also names the login-item registry value, so it must be set before either mode runs.
app.setAppUserModelId("network.cinderhash.app");

if (process.argv.includes(RESTORE_NETWORK_SWITCH)) runRestoreNetworkMode();
else if (app.requestSingleInstanceLock()) bootstrap();
else app.quit();
