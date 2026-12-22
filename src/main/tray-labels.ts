import type { ConnectionState, Settings } from "@shared/ipc";
import type { StartupNoticeKind } from "./startup-notice";

export interface TrayLabels {
  show: string;
  connect: string;
  disconnect: string;
  busy: string;
  quit: string;
  tooltip: string;
}

const TEXT = {
  tr: {
    show: "Pencereyi göster",
    connect: "Bağlan",
    disconnect: "Bağlantıyı kes",
    busy: "Lütfen bekleyin…",
    quit: "Çıkış",
    connected: "Bağlı",
    disconnected: "Bağlı değil",
    error: "Hata",
  },
  en: {
    show: "Show window",
    connect: "Connect",
    disconnect: "Disconnect",
    busy: "Please wait…",
    quit: "Quit",
    connected: "Connected",
    disconnected: "Not connected",
    error: "Error",
  },
} as const;

const NOTICES: Record<Settings["language"], Record<StartupNoticeKind, { title: string; content: string }>> = {
  tr: {
    connected: {
      title: "Cinderhash Network bağlandı",
      content: "Tepside, saatin yanında çalışıyor. Pencereyi açmak için simgeye tıkla.",
    },
    running: {
      title: "Cinderhash Network tepside çalışıyor",
      content: "Henüz bağlı değil. Bağlanmak için saatin yanındaki simgeye tıkla.",
    },
    "connect-failed": {
      title: "Cinderhash Network bağlanamadı",
      content: "Tepside çalışıyor. Nedenini görmek için saatin yanındaki simgeye tıkla.",
    },
  },
  en: {
    connected: {
      title: "Cinderhash Network is connected",
      content: "Running in the tray next to the clock. Click the icon to open the window.",
    },
    running: {
      title: "Cinderhash Network is running in the tray",
      content: "Not connected yet. Click the icon next to the clock to connect.",
    },
    "connect-failed": {
      title: "Cinderhash Network couldn't connect",
      content: "It's running in the tray. Click the icon next to the clock to see why.",
    },
  },
};

/** The one tray notice of a start with Windows (see startup-notice.ts). */
export function startupNoticeText(
  language: Settings["language"],
  kind: StartupNoticeKind,
): { title: string; content: string } {
  return NOTICES[language][kind];
}

export function trayLabels(language: Settings["language"], state: ConnectionState): TrayLabels {
  const t = TEXT[language];
  const stateText = state === "connected" ? t.connected : state === "error" ? t.error : t.disconnected;
  return {
    show: t.show,
    connect: t.connect,
    disconnect: t.disconnect,
    busy: t.busy,
    quit: t.quit,
    tooltip: `Cinderhash Network — ${stateText}`,
  };
}
