import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  IPC,
  type ActionResult,
  type AppInfo,
  type CinderhashApi,
  type DiagnosticResult,
  type EngineStatus,
  type LogEntry,
  type Settings,
  type UpdateStatus,
} from "@shared/ipc";

function subscribe(channel: string, deliver: (payload: unknown) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: unknown): void => {
    deliver(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

// Only these functions cross the bridge; the renderer never sees ipcRenderer itself.
const api: CinderhashApi = {
  getStatus: () => ipcRenderer.invoke(IPC.getStatus) as Promise<EngineStatus>,
  connect: () => ipcRenderer.invoke(IPC.connect) as Promise<ActionResult>,
  disconnect: () => ipcRenderer.invoke(IPC.disconnect) as Promise<ActionResult>,
  getSettings: () => ipcRenderer.invoke(IPC.getSettings) as Promise<Settings>,
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch) as Promise<Settings>,
  runDiagnostics: () => ipcRenderer.invoke(IPC.runDiagnostics) as Promise<DiagnosticResult[]>,
  launchDiscord: () => ipcRenderer.invoke(IPC.launchDiscord) as Promise<ActionResult>,
  enableSystemWide: () => ipcRenderer.invoke(IPC.enableSystemWide) as Promise<ActionResult>,
  applySystemWideDomains: () => ipcRenderer.invoke(IPC.applySystemWideDomains) as Promise<ActionResult>,
  disableSystemWide: () => ipcRenderer.invoke(IPC.disableSystemWide) as Promise<ActionResult>,
  repairNetwork: () => ipcRenderer.invoke(IPC.repairNetwork) as Promise<ActionResult>,
  uninstall: () => ipcRenderer.invoke(IPC.uninstall) as Promise<ActionResult>,
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo) as Promise<AppInfo>,
  getLogs: () => ipcRenderer.invoke(IPC.getLogs) as Promise<LogEntry[]>,
  getUpdateStatus: () => ipcRenderer.invoke(IPC.getUpdateStatus) as Promise<UpdateStatus>,
  checkForUpdates: () => ipcRenderer.invoke(IPC.checkForUpdates) as Promise<ActionResult>,
  installUpdate: () => ipcRenderer.invoke(IPC.installUpdate) as Promise<ActionResult>,
  copyContact: () => ipcRenderer.invoke(IPC.copyContact) as Promise<ActionResult>,
  minimizeWindow: () => ipcRenderer.send(IPC.minimizeWindow),
  closeWindow: () => ipcRenderer.send(IPC.closeWindow),
  openExternal: (url) => ipcRenderer.send(IPC.openExternal, url),
  // Payloads come from our own main process (see ipc-handlers.ts), so the shapes are trusted.
  onStatus: (listener) => subscribe(IPC.statusEvent, (payload) => listener(payload as EngineStatus)),
  onLog: (listener) => subscribe(IPC.logEvent, (payload) => listener(payload as LogEntry)),
  onUpdateStatus: (listener) => subscribe(IPC.updateEvent, (payload) => listener(payload as UpdateStatus)),
};

contextBridge.exposeInMainWorld("cinderhash", api);
