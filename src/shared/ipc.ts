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
  /**
   * Look for a new version shortly after start and every few hours (GitHub only). The
   * installed build downloads it in the background; the portable build only says so.
   * Off: only "Check now" looks.
   */
  autoUpdate: boolean;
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
  autoUpdate: true,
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

/** How this build gets new versions of the app. */
export type UpdateMode =
  /** Installed build: a new version is downloaded in the background and installed on restart or quit. */
  | "auto"
  /** Portable build (it cannot replace itself): only tells that a new version is out. */
  | "notify"
  /** Development build: no update checks at all. */
  | "off";

export type UpdateState =
  | "idle"
  | "checking"
  /** A newer version exists (auto: the download starts right away; notify: download it from the release page). */
  | "available"
  | "downloading"
  /** Downloaded and verified; installs on restart (installUpdate) or on quit. */
  | "ready"
  | "up-to-date"
  | "error";

/** VERIFY_FAILED: the downloaded installer no longer matched latest.yml's sha512 right before it was started. */
export const UPDATE_ERROR_CODES = ["CHECK_FAILED", "DOWNLOAD_FAILED", "VERIFY_FAILED", "INSTALL_FAILED"] as const;
export type UpdateErrorCode = (typeof UPDATE_ERROR_CODES)[number];

export function isUpdateErrorCode(value: unknown): value is UpdateErrorCode {
  return (UPDATE_ERROR_CODES as readonly unknown[]).includes(value);
}

export interface UpdateStatus {
  mode: UpdateMode;
  state: UpdateState;
  currentVersion: string;
  /** The newer version (available / downloading / ready), otherwise null. */
  availableVersion: string | null;
  /** 0..100 while downloading, otherwise null. */
  progress: number | null;
  /** Epoch ms of the last check that finished, null before the first one. */
  lastCheckedAt: number | null;
  errorCode: UpdateErrorCode | null;
}

/** Where a new version can be downloaded by hand (opened through the github.com-only allowlist). */
export const RELEASES_URL = "https://github.com/celtekli-dev/cinderhash-network/releases/latest";

/** The author's Discord username for questions and support (shown as "@cinderhash"). */
export const CONTACT_DISCORD = "cinderhash";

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

  getUpdateStatus(): Promise<UpdateStatus>;

  /**
   * Looks for a new version now, also when automatic updates are off (the installed build
   * then downloads it in the background). errorCode "UPDATES_OFF" in a development build,
   * "BUSY" while a check or download is running.
   */
  checkForUpdates(): Promise<ActionResult>;

  /**
   * With a downloaded update ("ready"): restores the network and Discord's settings exactly
   * as on quit, then closes the app and runs the installer, which starts the new version.
   * The installer is hashed again before and after the restore. errorCode "NOT_READY"
   * without a downloaded update, "VERIFY_FAILED" if the file no longer matches latest.yml's
   * sha512 (after the restore the app then quits), "INSTALL_FAILED" if it did not start.
   */
  installUpdate(): Promise<ActionResult>;

  /** Copies CONTACT_DISCORD to the clipboard. A fixed value: the renderer cannot pass text. */
  copyContact(): Promise<ActionResult>;

  minimizeWindow(): void;
  closeWindow(): void;
  /** Only https URLs on an allowlist are opened. */
  openExternal(url: string): void;

  /** Subscriptions return an unsubscribe function. */
  onStatus(listener: (status: EngineStatus) => void): () => void;
  onLog(listener: (entry: LogEntry) => void): () => void;
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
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
  getUpdateStatus: "update:get-status",
  checkForUpdates: "update:check",
  installUpdate: "update:install",
  copyContact: "app:copy-contact",
  minimizeWindow: "window:minimize",
  closeWindow: "window:close",
  openExternal: "app:open-external",
  statusEvent: "event:status",
  logEvent: "event:log",
  updateEvent: "event:update",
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
  "APP_UPDATE_AVAILABLE", // detail: the new version
  "APP_UPDATE_READY", // detail: the downloaded version
  "APP_UPDATE_FAILED", // detail: UpdateErrorCode
] as const;
export type LogCode = (typeof LOG_CODES)[number];

/** Main window is frameless, fixed size. The renderer draws its own title bar. */
export const WINDOW_SIZE = { width: 460, height: 760 } as const;
