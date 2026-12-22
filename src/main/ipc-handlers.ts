import { ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { z } from "zod";
import {
  IPC,
  type ActionResult,
  type AppInfo,
  type DiagnosticResult,
  type EngineStatus,
  type LogEntry,
  type Settings,
  type UpdateStatus,
} from "@shared/ipc";
import { isAllowedExternalUrl } from "./external-url";
import { isAppUrl } from "./main-window";
import { settingsPatchSchema } from "./settings-store";

/** Everything the renderer may ask for. Implemented by AppController. */
export interface IpcBackend {
  mainWebContents(): WebContents | null;
  getStatus(): EngineStatus;
  connect(): Promise<ActionResult>;
  disconnect(): Promise<ActionResult>;
  getSettings(): Settings;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  runDiagnostics(): Promise<DiagnosticResult[]>;
  launchDiscord(): Promise<ActionResult>;
  enableSystemWide(): Promise<ActionResult>;
  applySystemWideDomains(): Promise<ActionResult>;
  disableSystemWide(): Promise<ActionResult>;
  repairNetwork(): Promise<ActionResult>;
  uninstall(): Promise<ActionResult>;
  getAppInfo(): AppInfo;
  getLogs(): LogEntry[];
  getUpdateStatus(): UpdateStatus;
  checkForUpdates(): Promise<ActionResult>;
  installUpdate(): Promise<ActionResult>;
  copyContact(): Promise<ActionResult>;
  minimizeWindow(): void;
  closeWindow(): void;
}

/** Calls that take no argument accept none: anything sent along is refused. */
const noPayload = z.undefined();

/** Accept messages only from the top-level frame of our own window showing our own document. */
function isTrustedSender(backend: IpcBackend, event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const contents = backend.mainWebContents();
  if (!contents || event.sender !== contents) return false;
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false;
  return isAppUrl(frame.url);
}

export function registerIpc(backend: IpcBackend): void {
  const handle = <T>(channel: string, run: (payload: unknown) => T | Promise<T>): void => {
    ipcMain.handle(channel, async (event, payload: unknown) => {
      if (!isTrustedSender(backend, event)) throw new Error("Forbidden");
      return run(payload);
    });
  };
  const on = (channel: string, run: (payload: unknown) => void): void => {
    ipcMain.on(channel, (event, payload: unknown) => {
      if (isTrustedSender(backend, event)) run(payload);
    });
  };

  handle(IPC.getStatus, () => backend.getStatus());
  handle(IPC.connect, () => backend.connect());
  handle(IPC.disconnect, () => backend.disconnect());
  handle(IPC.getSettings, () => backend.getSettings());
  handle(IPC.updateSettings, (payload) => {
    const patch = settingsPatchSchema.safeParse(payload);
    if (!patch.success) throw new Error("INVALID_SETTINGS");
    return backend.updateSettings(patch.data);
  });
  handle(IPC.runDiagnostics, () => backend.runDiagnostics());
  handle(IPC.launchDiscord, () => backend.launchDiscord());
  handle(IPC.enableSystemWide, () => backend.enableSystemWide());
  handle(IPC.applySystemWideDomains, () => backend.applySystemWideDomains());
  handle(IPC.disableSystemWide, () => backend.disableSystemWide());
  handle(IPC.repairNetwork, () => backend.repairNetwork());
  handle(IPC.uninstall, () => backend.uninstall());
  handle(IPC.getAppInfo, () => backend.getAppInfo());
  handle(IPC.getLogs, () => backend.getLogs());
  handle(IPC.getUpdateStatus, () => backend.getUpdateStatus());
  handle(IPC.checkForUpdates, (payload) => {
    if (!noPayload.safeParse(payload).success) throw new Error("INVALID_PAYLOAD");
    return backend.checkForUpdates();
  });
  handle(IPC.installUpdate, (payload) => {
    if (!noPayload.safeParse(payload).success) throw new Error("INVALID_PAYLOAD");
    return backend.installUpdate();
  });
  handle(IPC.copyContact, (payload) => {
    if (!noPayload.safeParse(payload).success) throw new Error("INVALID_PAYLOAD");
    return backend.copyContact();
  });

  on(IPC.minimizeWindow, () => backend.minimizeWindow());
  on(IPC.closeWindow, () => backend.closeWindow());
  on(IPC.openExternal, (payload) => {
    if (isAllowedExternalUrl(payload)) void shell.openExternal(payload);
  });
}
