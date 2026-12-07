import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, type NativeImage } from "electron";
import { WINDOW_SIZE } from "@shared/ipc";

const BACKGROUND = "#17131A";

function rendererIndexPath(): string {
  return join(import.meta.dirname, "../renderer/index.html");
}

/** Dev server URL injected by electron-vite; undefined in packaged builds. */
function devServerUrl(): string | undefined {
  const url = process.env.ELECTRON_RENDERER_URL;
  return url && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/?$/.test(url) ? url : undefined;
}

/** True only for our own renderer document (used to authenticate IPC senders). */
export function isAppUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const dev = devServerUrl();
  if (dev) return parsed.origin === new URL(dev).origin;
  parsed.hash = "";
  parsed.search = "";
  return parsed.href === pathToFileURL(rendererIndexPath()).href;
}

export function createMainWindow(icon: NativeImage, devTools: boolean): BrowserWindow {
  const window = new BrowserWindow({
    width: WINDOW_SIZE.width,
    height: WINDOW_SIZE.height,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    backgroundColor: BACKGROUND,
    title: "Cinderhash Network",
    ...(icon.isEmpty() ? {} : { icon }),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools,
      navigateOnDragDrop: false,
      safeDialogs: true,
    },
  });

  const dev = devServerUrl();
  if (dev) void window.loadURL(dev);
  else void window.loadFile(rendererIndexPath());
  return window;
}
