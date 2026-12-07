import type { ConnectionState, Settings } from "@shared/ipc";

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
