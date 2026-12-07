import type { Messages } from "./tr";

/** English UI copy. Must mirror the shape of `tr`. */
export const en: Messages = {
  locale: "en-US",
  appName: "Cinderhash Network",

  titleBar: {
    minimize: "Minimize",
    close: "Close",
    closeToTray: "Hide to tray",
  },

  nav: {
    label: "Main menu",
    home: "Connection",
    diagnostics: "Test",
    settings: "Settings",
    about: "About",
  },

  state: {
    idle: { title: "Not connected", hint: "Press the button in the middle to connect." },
    connecting: { title: "Connecting…", hint: "Looking for a method that works on your network." },
    connected: { title: "Connected", hint: "Discord and blocked sites should open now." },
    disconnecting: { title: "Disconnecting…", hint: "Your network settings are being restored." },
    error: { title: "Couldn't connect" },
  },

  core: {
    connect: "Connect",
    disconnect: "Disconnect",
    cancel: "Cancel",
    retry: "Try again",
    busy: "Wait…",
  },

  home: {
    heading: "Connection",
    intro: "Reach Discord and blocked sites in one tap. Installs no drivers, collects no data.",
    preparing: "Getting ready…",
    probing: (profile: string) => `Trying: ${profile}`,
    uptime: "Connected for",
    upload: "Sent",
    download: "Received",
    total: (amount: string) => `${amount} total`,
    profileInUse: (profile: string) => `${profile} profile`,
    port: (port: string) => `port ${port}`,
    activeConnections: (count: string) => `${count} active connections`,
  },

  profile: {
    label: "Profile",
    recommended: "Recommended",
    names: {
      auto: "Automatic",
      light: "Light",
      balanced: "Balanced",
      aggressive: "Strong",
    },
    descriptions: {
      auto: "Finds whichever one works on your network by itself.",
      light: "Least intervention, fastest. Enough on most networks.",
      balanced: "For more stubborn blocks. Does a little more work.",
      aggressive: "For the toughest blocks. May slow things down a little.",
    },
    pendingChange: "Applies from the next connection.",
    reconnectNow: "Reconnect now",
  },

  discord: {
    title: "Discord",
    action: "Restart Discord",
    description:
      "Closes Discord and reopens it through this app. If desktop Discord stays on 'Update failed', use discord.com/app in your browser, where it works. Voice channels (UDP) may not always work.",
    needsConnection: "Connect first.",
    notInstalled: "Discord wasn't found on this computer.",
    done: "Discord restarted.",
  },

  diagnostics: {
    heading: "Connection test",
    intro:
      "Tries well-known sites both with your normal connection and through this app, so you can see which one works.",
    run: "Start test",
    rerun: "Run test again",
    running: "Testing…",
    runningHint: "This can take a few seconds.",
    columnSite: "Site",
    columnDirect: "Normal",
    columnApp: "Through app",
    reachable: "Opens",
    blocked: "Blocked",
    latency: (ms: string) => `${ms} ms`,
    summary: (ok: string, total: string) => `${ok} of ${total} sites open through the app.`,
    lastRun: (time: string) => `Last test ${time}`,
    empty: "No sites to test were found.",
    placeholder: "Results show up here once you start the test.",
    failed: "The test couldn't run. Try again in a moment.",
  },

  settings: {
    heading: "Settings",
    groupConnection: "Connection",
    groupApp: "App",
    groupSound: "Sound",
    groupHelp: "Troubleshooting",
    dnsLabel: "Encrypted DNS provider",
    dnsDescription: "Site names are looked up with this provider, encrypted, so nobody on your network can see them.",
    dnsWhileConnected: "Changes made while connected apply after you reconnect.",
    dns: {
      cloudflare: { name: "Cloudflare", note: "Fast, best for most people" },
      google: { name: "Google", note: "Fast and stable" },
      quad9: { name: "Quad9", note: "Blocks malicious sites" },
      adguard: { name: "AdGuard", note: "Blocks ads and trackers" },
    },
    autoConnect: "Connect on launch",
    autoConnectHint: "Connects as soon as the app starts.",
    launchAtStartup: "Start with Windows",
    launchAtStartupHint: "Starts quietly in the tray when your computer turns on.",
    minimizeToTray: "Hide to tray on close",
    minimizeToTrayHint: "Closing the window keeps the app running next to the clock.",
    sound: "Sounds",
    soundHint: "Plays short sounds while connecting and when the connection changes.",
    volume: "Volume",
    language: "Language",
    saveFailed: "The setting couldn't be saved. Try again.",
    repairTitle: "Repair network",
    repairDescription:
      "Restores your internet settings to how they were before this app. Use it if the internet doesn't work after closing the app.",
    repairAction: "Repair network",
    repairDone: "Network settings repaired.",
    uninstallTitle: "Uninstall app",
    uninstallDescription: "Undoes every change it made and removes itself from this computer.",
    uninstallAction: "Uninstall app",
  },

  uninstall: {
    title: "Uninstall the app?",
    intro: "If you confirm, this happens in order:",
    steps: [
      "The connection closes and your network settings are restored.",
      "The start-with-Windows entry is removed.",
      "All local data, including your settings, is deleted.",
    ],
    finalInstalled: "The app closes and the uninstaller runs.",
    finalPortable: "The app closes. Since you're using the portable version, delete the .exe file yourself afterwards.",
    finalDev: "The app closes (development build, nothing is uninstalled).",
    irreversible: "This can't be undone.",
    confirm: "Uninstall app",
    cancel: "Cancel",
    working: "Uninstalling…",
  },

  about: {
    heading: "About",
    version: (version: string) => `Version ${version}`,
    distribution: {
      portable: "Portable",
      installed: "Installed",
      dev: "Development",
    },
    tagline: "Driverless, one-click unblocking. Local proxy, encrypted DNS and packet fragmentation, all our own code.",
    privacyHeading: "Privacy",
    privacy: [
      "No accounts, no telemetry. Nothing is collected or sent anywhere.",
      "Your traffic goes straight from your computer to the sites. There is no Cinderhash server in between.",
      "Site names are only looked up, encrypted, with the DNS provider you chose.",
      "Only your settings are stored on this computer. Your browsing is never recorded.",
      "The activity log lives in memory only and disappears when the app closes.",
    ],
    logHeading: "Activity log",
    logNote: "This session only. Cleared when you close the app.",
    logEmpty: "Nothing logged yet.",
    builtBy: "Built by Cinderhash",
    builtByLabel: "Open the Cinderhash GitHub page in your browser",
  },

  levels: {
    info: "Info",
    success: "Success",
    warn: "Warning",
    error: "Error",
  },

  errors: {
    PORT_UNAVAILABLE: "The local port it needs is used by another program. Close any VPN or proxy apps and try again.",
    SYSTEM_PROXY_FAILED:
      'The Windows proxy setting couldn\'t be changed. Try again; if that fails, use "Repair network" in Settings.',
    NO_WORKING_PROFILE: "No method worked on this network. You can pick another profile and try again.",
    NO_INTERNET: "You don't seem to be online. Check your connection and try again.",
    UNKNOWN: "Something unexpected went wrong. Try again.",
  },

  errorTitles: {
    PORT_UNAVAILABLE: "Port in use",
    SYSTEM_PROXY_FAILED: "Proxy not set",
    NO_WORKING_PROFILE: "No working method",
    NO_INTERNET: "No internet",
    UNKNOWN: "Unknown error",
  },

  common: {
    actionFailed: "That didn't work. Try again.",
    errorCode: (code: string) => `Error code: ${code}`,
    fatal: "The app didn't start properly. Try closing and reopening it.",
  },

  logs: {
    ENGINE_STARTING: () => "Engine starting",
    PROFILE_PROBING: (detail: string) => `Trying profile: ${detail}`,
    PROFILE_SELECTED: (detail: string) => `Profile selected: ${detail}`,
    PROXY_LISTENING: (detail: string) => `Local proxy ready (port ${detail})`,
    SYSTEM_PROXY_SET: () => "Windows proxy setting enabled",
    SYSTEM_PROXY_RESTORED: () => "Windows proxy setting restored",
    ENGINE_STOPPED: () => "Connection closed",
    ENGINE_ERROR: (detail: string) => `Error: ${detail}`,
    STALE_STATE_RECOVERED: () => "Leftover network setting from a previous session cleaned up",
    DNS_FALLBACK: () => "Encrypted DNS didn't answer, switched to a backup provider",
    DISCORD_RELAUNCHED: () => "Discord restarted",
    DISCORD_NOT_FOUND: () => "Discord not found",
    DIAGNOSTICS_DONE: () => "Connection test finished",
    SETTINGS_SAVED: () => "Settings saved",
    NETWORK_REPAIRED: () => "Network settings repaired",
  },

  units: {
    bytes: ["B", "KB", "MB", "GB", "TB"],
    perSecond: "/s",
  },
};
