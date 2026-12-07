/**
 * Shared contract between the main process (engine) and the renderer (UI).
 * Both sides import from here; neither side may change it unilaterally.
 */

/** Bypass profile. "auto" probes the others and keeps the first that works. */
export type ProfileId = "auto" | "light" | "balanced" | "aggressive";

export type DnsProviderId = "cloudflare" | "google" | "quad9" | "adguard";

export type ConnectionState = "idle" | "connecting" | "connected" | "disconnecting" | "error";

export interface TrafficStats {
  /** Connections handled since connect. */
  totalConnections: number;
  activeConnections: number;
  bytesUp: number;
  bytesDown: number;
}

export interface EngineStatus {
  state: ConnectionState;
  /** Profile actually in use (never "auto" once connected). */
  activeProfile: Exclude<ProfileId, "auto"> | null;
  /** Local proxy port while connected. */
  port: number | null;
  /** Epoch ms of the moment the state became "connected". */
  connectedAt: number | null;
  stats: TrafficStats;
  /** Stable machine-readable error code; UI maps it to localized text. */
  errorCode: EngineErrorCode | null;
}

export type EngineErrorCode =
  | "PORT_UNAVAILABLE"
  | "SYSTEM_PROXY_FAILED"
  | "NO_WORKING_PROFILE"
  | "NO_INTERNET"
  | "UNKNOWN";

export interface Settings {
  profile: ProfileId;
  dnsProvider: DnsProviderId;
  /** Connect automatically when the app starts. */
  autoConnect: boolean;
  /** Start with Windows (minimized to tray). */
  launchAtStartup: boolean;
  /** Closing the window hides to tray instead of quitting. */
  minimizeToTray: boolean;
  soundEnabled: boolean;
  /** 0..1 */
  soundVolume: number;
  language: "tr" | "en";
  /** False until the first-run tour has been finished or skipped. */
  onboardingDone: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  profile: "auto",
  dnsProvider: "cloudflare",
  autoConnect: false,
  launchAtStartup: false,
  minimizeToTray: true,
  soundEnabled: true,
  soundVolume: 0.6,
  language: "tr",
  onboardingDone: false,
};

export interface DiagnosticTarget {
  id: string;
  label: string;
  host: string;
}

export interface DiagnosticResult {
  target: DiagnosticTarget;
  /** Reachable without the engine (plain system connection). */
  direct: boolean;
  /** Reachable through the engine with the current/selected profile. */
  viaEngine: boolean;
  /** TLS handshake time through the engine in ms, null when it failed. */
  latencyMs: number | null;
}

export type LogLevel = "info" | "success" | "warn" | "error";

/** In-memory only. Never written to disk, never contains full URLs. */
export interface LogEntry {
  time: number;
  level: LogLevel;
  /** Stable code; UI maps it to localized text. */
  code: string;
  /** Optional short detail (e.g. profile id, port). No user browsing data. */
  detail?: string;
}

export interface AppInfo {
  version: string;
  /** "portable" when running the portable exe, "installed" when set up via installer, "dev" otherwise. */
  distribution: "portable" | "installed" | "dev";
  discordInstalled: boolean;
}

export interface ActionResult {
  ok: boolean;
  errorCode?: string;
}

/** API exposed on `window.cinderhash` by the preload script. */
export interface CinderhashApi {
  getStatus(): Promise<EngineStatus>;
  connect(): Promise<ActionResult>;
  disconnect(): Promise<ActionResult>;

  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;

  /** Tests well-known targets directly and through the engine. */
  runDiagnostics(): Promise<DiagnosticResult[]>;

  /** Restarts Discord so it routes through the local proxy. Requires connected state. */
  launchDiscord(): Promise<ActionResult>;

  /** Restores the system proxy to what it was before the app touched it. Safe to call anytime. */
  repairNetwork(): Promise<ActionResult>;

  /**
   * Full cleanup: disconnect, restore network settings, remove autostart entry,
   * delete all local app data, then quit (and run the uninstaller when installed).
   */
  uninstall(): Promise<ActionResult>;

  getAppInfo(): Promise<AppInfo>;
  getLogs(): Promise<LogEntry[]>;

  minimizeWindow(): void;
  closeWindow(): void;
  /** Only https URLs on an allowlist are opened. */
  openExternal(url: string): void;

  /** Subscriptions return an unsubscribe function. */
  onStatus(listener: (status: EngineStatus) => void): () => void;
  onLog(listener: (entry: LogEntry) => void): () => void;
}

export const IPC = {
  getStatus: "engine:get-status",
  connect: "engine:connect",
  disconnect: "engine:disconnect",
  getSettings: "settings:get",
  updateSettings: "settings:update",
  runDiagnostics: "engine:diagnostics",
  launchDiscord: "app:launch-discord",
  repairNetwork: "app:repair-network",
  uninstall: "app:uninstall",
  getAppInfo: "app:info",
  getLogs: "app:logs",
  minimizeWindow: "window:minimize",
  closeWindow: "window:close",
  openExternal: "app:open-external",
  statusEvent: "event:status",
  logEvent: "event:log",
} as const;

/** Log codes emitted by the engine. The UI localizes these; unknown codes are shown raw. */
export const LOG_CODES = [
  "ENGINE_STARTING",
  "PROFILE_PROBING", // detail: profile id
  "PROFILE_SELECTED", // detail: profile id
  "PROXY_LISTENING", // detail: port
  "SYSTEM_PROXY_SET",
  "SYSTEM_PROXY_RESTORED",
  "ENGINE_STOPPED",
  "ENGINE_ERROR", // detail: EngineErrorCode
  "STALE_STATE_RECOVERED",
  "DNS_FALLBACK",
  "DISCORD_RELAUNCHED",
  "DISCORD_NOT_FOUND",
  "DIAGNOSTICS_DONE",
  "SETTINGS_SAVED",
  "NETWORK_REPAIRED",
] as const;
export type LogCode = (typeof LOG_CODES)[number];

/** Main window is frameless, fixed size. The renderer draws its own title bar. */
export const WINDOW_SIZE = { width: 460, height: 760 } as const;
