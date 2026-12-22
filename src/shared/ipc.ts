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

/**
 * System-wide mode: Windows name-resolution rules (NRPT) send only the listed
 * app domains to the local DNS server; while connected they go through the SNI forwarder.
 */
export interface SystemWideStatus {
  /** The mode is on (the app keeps its local DNS server running for the listed domains). */
  enabled: boolean;
  /**
   * Domains the installed Windows rules cover ([] = none installed). When this
   * differs from the list in the settings, the change waits for applySystemWideDomains().
   */
  appliedDomains: string[];
  /** The local DNS server (127.0.0.1:53) is answering. */
  dnsServerRunning: boolean;
  /** The SNI forwarder is up; app domains are redirected to it (only while connected). */
  forwarderRunning: boolean;
}

export interface EngineStatus {
  state: ConnectionState;
  /** Profile actually in use (never "auto" once connected). */
  activeProfile: Exclude<ProfileId, "auto"> | null;
  /** Local proxy port while connected. */
  port: number | null;
  /** Epoch ms of the moment the state became "connected". */
  connectedAt: number | null;
  /** Proxy and forwarder traffic together. */
  stats: TrafficStats;
  /** Stable machine-readable error code; UI maps it to localized text. */
  errorCode: EngineErrorCode | null;
  systemWide: SystemWideStatus;
}

export type EngineErrorCode =
  "PORT_UNAVAILABLE" | "SYSTEM_PROXY_FAILED" | "NO_WORKING_PROFILE" | "NO_INTERNET" | "UNKNOWN";

/**
 * Error codes of enable/apply/disableSystemWide() (and of repair/uninstall when
 * the name-resolution rules are involved).
 */
export type SystemWideErrorCode =
  /** The user said no to the Windows administrator prompt; nothing was changed. */
  | "ELEVATION_DECLINED"
  /** 127.0.0.1:53 is taken by another program; Windows was not touched. */
  | "DNS_PORT_UNAVAILABLE"
  /** 127.66.77.1:443 is taken; Windows was not touched. */
  | "FORWARDER_PORT_UNAVAILABLE"
  /**
   * Windows refused or did not apply the name-resolution rules, or Group Policy
   * rules override local ones (then nothing is changed).
   */
  | "SYSTEM_DNS_FAILED"
  /** Not on Windows. */
  | "UNSUPPORTED"
  /**
   * launchDiscord() with system-wide mode: the local relay for Discord's updater
   * is not running, or Discord's settings file could not be pointed at it.
   */
  | "UPDATE_RELAY_UNAVAILABLE";

export const SYSTEM_WIDE_ERROR_CODES: readonly SystemWideErrorCode[] = [
  "ELEVATION_DECLINED",
  "DNS_PORT_UNAVAILABLE",
  "FORWARDER_PORT_UNAVAILABLE",
  "SYSTEM_DNS_FAILED",
  "UNSUPPORTED",
  "UPDATE_RELAY_UNAVAILABLE",
];

export interface SystemWideSettings {
  /**
   * True while the mode is on. Owned by the main process: it changes only
   * through enableSystemWide()/disableSystemWide() (and repair/uninstall);
   * a value sent with updateSettings() is ignored.
   */
  enabled: boolean;
  /** Built-in app domain lists (see src/shared/app-domains.ts). */
  presets: { discord: boolean; roblox: boolean };
  /** Extra hostnames (normalized, lowercase, max 100); each covers its subdomains. */
  customDomains: string[];
}

export interface Settings {
  profile: ProfileId;
  dnsProvider: DnsProviderId;
  /** Connect automatically when the app starts. */
  autoConnect: boolean;
  /** Start with Windows (minimized to tray). */
  launchAtStartup: boolean;
  /** With launchAtStartup: open the window at that start instead of staying hidden in the tray. */
  openWindowAtStartup: boolean;
  /**
   * System-wide mode with Discord: restart a Discord that opened before the relay URL was
   * written and hangs on its update screen (once, quietly; never one past its updater).
   */
  restartStuckDiscord: boolean;
  /** Closing the window hides to tray instead of quitting. */
  minimizeToTray: boolean;
  soundEnabled: boolean;
  /** 0..1 */
  soundVolume: number;
  language: "tr" | "en";
  /** False until the first-run tour has been finished or skipped. */
  onboardingDone: boolean;
  systemWide: SystemWideSettings;
}

export const DEFAULT_SETTINGS: Settings = {
  profile: "auto",
  dnsProvider: "cloudflare",
  autoConnect: false,
  launchAtStartup: false,
  openWindowAtStartup: false,
  restartStuckDiscord: true,
  minimizeToTray: true,
  soundEnabled: true,
  soundVolume: 0.6,
  language: "tr",
  onboardingDone: false,
  systemWide: { enabled: false, presets: { discord: true, roblox: true }, customDomains: [] },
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

  /**
   * Restarts Discord. Requires connected state. With system-wide mode routing
   * Discord it is started normally (DNS routes it) after its updater was pointed
   * at the local update relay (errorCode "UPDATE_RELAY_UNAVAILABLE" when that
   * fails); otherwise with the local proxy as argument.
   */
  launchDiscord(): Promise<ActionResult>;

  /**
   * Turns system-wide mode on: starts the local DNS server, then adds Windows
   * name-resolution rules that send only the listed app domains to it (one
   * Windows administrator prompt; none when the list is empty).
   * errorCode: a SystemWideErrorCode.
   */
  enableSystemWide(): Promise<ActionResult>;

  /**
   * Rewrites the rules for the current app domain list after it was edited
   * while the mode is on (one administrator prompt). No-op when nothing is pending.
   */
  applySystemWideDomains(): Promise<ActionResult>;

  /** Removes the app's rules (one administrator prompt), then stops the DNS server. */
  disableSystemWide(): Promise<ActionResult>;

  /**
   * Restores the system proxy to what it was before the app touched it and
   * removes the app's name-resolution rules (turning system-wide mode off). Safe to call anytime.
   * errorCode "ELEVATION_DECLINED" when removing the rules needed an administrator prompt that was refused.
   */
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
  enableSystemWide: "system-wide:enable",
  applySystemWideDomains: "system-wide:apply",
  disableSystemWide: "system-wide:disable",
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
  "STALE_STATE_RECOVERED", // detail: "system-wide" when rules of a previous session were adopted
  "DNS_FALLBACK",
  "DISCORD_RELAUNCHED",
  "DISCORD_NOT_FOUND",
  "DIAGNOSTICS_DONE",
  "SETTINGS_SAVED",
  "NETWORK_REPAIRED",
  "DNS_SERVER_LISTENING", // detail: bound addresses
  "FORWARDER_LISTENING", // detail: address
  "NAME_RULES_SET", // detail: number of domains
  "NAME_RULES_REMOVED",
  "NAME_RULES_MISSING", // the mode is on but Windows no longer has the app's rules
  "ELEVATION_DECLINED",
  "UPDATE_RELAY_LISTENING", // detail: address
  "DISCORD_UPDATER_ROUTED", // detail: number of Discord installs pointed at the relay
  "DISCORD_UPDATER_RESTORED", // Discord's own update setting is back
  "FIRST_FLIGHT_FALLBACK", // detail: strategy a site needed instead of the profile (never the site)
  "DISCORD_RESTARTED_FOR_UPDATE", // detail: Discord variant; it hung on its update screen
] as const;
export type LogCode = (typeof LOG_CODES)[number];

/** Main window is frameless, fixed size. The renderer draws its own title bar. */
export const WINDOW_SIZE = { width: 460, height: 760 } as const;
