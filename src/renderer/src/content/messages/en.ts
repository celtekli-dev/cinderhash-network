import type { Messages } from "./tr";

/** English UI copy. Must mirror the shape of `tr`. */
export const en: Messages = {
  locale: "en-US",
  appName: "Cinderhash Network",

  titleBar: {
    minimize: "Minimize",
    minimizeHint: "Sends the window to the taskbar. Your connection stays on.",
    close: "Close",
    closeHint:
      "Quits the app completely. If you're connected, the connection ends and your network settings go back to normal.",
    closeToTray: "Hide to tray",
    closeToTrayHint: "Hides the window. The app keeps running in the small icon next to the clock; you stay connected.",
    tour: "Open the tour",
    tourHint: "Shows the short introduction to the app from the start.",
  },

  nav: {
    label: "Main menu",
    home: "Connection",
    diagnostics: "Test",
    settings: "Settings",
    about: "About",
    hints: {
      home: "Connect, disconnect and see what's happening.",
      diagnostics: "Check which sites open.",
      settings: "Choose how the app behaves.",
      about: "Privacy promise, version, updates, contact and activity log.",
    },
    shortcut: (keys: string) => `Shortcut: ${keys}`,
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
    hint: "Tap to connect, tap again to disconnect. Dim coal: not connected. Glowing fire: connecting. Green ring: connected. Red sparks: something went wrong.",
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
    uptimeHint: "How long you've been connected.",
    uploadHint:
      "How much data you're sending per second right now. The number below is the total sent since you connected.",
    downloadHint:
      "How much data you're receiving per second right now. The number below is the total received since you connected.",
    profileInUseHint:
      "The method this connection uses. If you chose Automatic, this is the profile the app found working on your network.",
    portHint:
      "The door number the app listens on inside your computer. Nothing to do here; it helps when you describe a problem.",
    activeConnectionsHint:
      "How many connections are going through the app right now. It goes up with more open tabs and programs.",
    updateReady: (version: string) => `Update ready (version ${version}). Restart to install it.`,
    updateAvailable: (version: string) => `A new version is out: ${version}.`,
  },

  profile: {
    label: "Profile",
    hint: "A profile is the method used to get around the block. If you're unsure, leave it on Automatic; the app finds whichever works on your network.",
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
      "Closes Discord and reopens it through this app. With system-wide mode on and Discord in its list, desktop Discord works, updater included; otherwise it may stay on 'Update failed', so use discord.com/app in your browser instead. In that mode Discord's update check goes through the app too; for that, one line is added to Discord's settings file and taken out again when you disconnect. Voice channels (UDP) may not always work.",
    systemWideOn: "System-wide mode is on: desktop Discord goes through the app too, updater included.",
    systemWideOnIdle: "System-wide mode is on: desktop Discord works too once you connect.",
    systemWideOff: "Desktop Discord won't update?",
    systemWideOpen: "Turn on system-wide mode",
    systemWideNotListed: "System-wide mode is on, but the Discord list isn't applied.",
    systemWideOpenList: "Open the list",
    systemWideOpenHint:
      "Opens the System-wide mode section in Settings, where you can read what it does and turn it on.",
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
    columnDirectHint:
      'Does it open with your internet as it is, without this app? "Blocked" means the site is being blocked.',
    columnApp: "Through app",
    columnAppHint:
      "Does it open through this app? The ms (milliseconds) below is how quickly the site answered; smaller is faster.",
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
    groupHelp: "Help & troubleshooting",
    dnsLabel: "Encrypted DNS provider",
    dnsHint:
      "DNS is the internet's address book: it turns a name like \"discord.com\" into a number your computer can connect to. When it's encrypted, nobody on your network can see or change that lookup.",
    dnsDescription: "Site names are looked up with this provider, encrypted, so nobody on your network can see them.",
    dnsWhileConnected: "Changes made while connected apply after you reconnect.",
    dns: {
      cloudflare: {
        name: "Cloudflare",
        note: "Fast, best for most people",
        hint: "Fast and blocks no sites. Pick this one if you're unsure.",
      },
      google: {
        name: "Google",
        note: "Fast and stable",
        hint: "Google's address book service. Fast and stable, blocks no sites.",
      },
      quad9: {
        name: "Quad9",
        note: "Blocks malicious sites",
        hint: "Won't open known scam and virus sites. Everything else works as usual.",
      },
      adguard: {
        name: "AdGuard",
        note: "Blocks ads and trackers",
        hint: "Blocks ads and code that follows you around. Ad spaces on some sites may look empty or broken.",
      },
    },
    autoConnect: "Connect on launch",
    autoConnectHint: "Connects as soon as the app starts.",
    launchAtStartup: "Start with Windows",
    launchAtStartupHint:
      "Starts in the tray when you sign in to Windows (Windows may hold it back a minute or two) and tells you once it's connected.",
    openWindowAtStartup: "Open the window at startup",
    openWindowAtStartupHint:
      "When the app starts with Windows, its window opens instead of waiting in the tray. Needs Start with Windows.",
    minimizeToTray: "Hide to tray on close",
    minimizeToTrayHint: "Closing the window keeps the app running next to the clock.",
    autoUpdate: "Update automatically",
    autoUpdateHint:
      "Looks for a new version shortly after start and every few hours; the installed version downloads it in the background and installs it when you restart or close the app. For this it contacts GitHub only (github.com and GitHub's file server), only to look for and download the new version; nothing about you is sent. The portable version can't replace itself, so it only tells you. When off, it only looks when you press \"Check now\" in About.",
    sound: "Sounds",
    soundHint: "Plays short sounds while connecting and when the connection changes.",
    volume: "Volume",
    volumeHint:
      "How loud the app's sounds are. Let go of the slider to hear a sample. Can't be changed while sounds are off.",
    language: "Language",
    languageHint: "The language of menus and text. Changes as soon as you pick it.",
    saveFailed: "The setting couldn't be saved. Try again.",
    tourTitle: "Tour",
    tourDescription: "Shows step by step how to use the app again. Changes no settings.",
    tourAction: "Replay the tour",
    repairTitle: "Repair network",
    repairDescription:
      "Restores your internet settings to how they were before this app; if system-wide mode is on, it turns it off and deletes the rules it added to Windows (Windows asks for admin permission). Use it if the internet doesn't work after closing the app.",
    repairAction: "Repair network",
    repairDone: "Network settings repaired.",
    uninstallTitle: "Uninstall app",
    uninstallDescription: "Undoes every change it made and removes itself from this computer.",
    uninstallAction: "Uninstall app",
    systemWide: {
      group: "System-wide mode",
      title: "Route desktop apps too",
      hint: "When on, Windows gets a name-resolution rule: only the addresses in the list below are looked up through this app. Every other address and app keeps using your own DNS setting as before, with no slowdown. While connected, the listed addresses go through the app; while not connected, they go to their real addresses.",
      description:
        "Desktop apps like Discord work too, including programs that ignore the Windows proxy setting. Discord's update check goes through the app too; for that, one line is added to Discord's settings file and taken out again when you disconnect or turn the mode off. Only some desktop programs that use the older TLS 1.2 may still not open.",
      adminNote:
        "Windows asks for admin permission once when you turn it on, when you turn it off and when you apply a changed list. Your computer's DNS setting is not touched; rules are added for the listed addresses only and deleted when you turn it off. While the mode is on and the app is closed, the listed addresses don't open.",
      enabling: "Approve the Windows permission window…",
      disabling: "Deleting the rules, approve the permission window…",
      applying: "Applying the list, approve the permission window…",
      onConnected: "On. The apps in the list are going through this app right now.",
      onIdle: "On. The apps in the list are routed too once you connect.",
      onPending: "On. The list has changes that aren't applied yet.",
      dnsDown:
        "On, but the local DNS server couldn't start, so the listed addresses don't open right now. Try restarting the app.",
      pendingTitle: "Changes not applied yet",
      pendingBody:
        "The rules in Windows still follow the previous list. Applying asks for Windows admin permission once.",
      missingBody:
        "The rules in Windows are gone (Windows or another program may have deleted them). Apply the list to add them again; Windows asks for admin permission once.",
      applyAction: "Apply the list",
      applied: "List applied.",
      unsupported: "System-wide mode is only available on Windows.",
      appsTitle: "Apps to route",
      presets: {
        discord: { label: "Discord", hint: "discord.com, discord.gg, discordapp.com and Discord's other addresses." },
        roblox: {
          label: "Roblox",
          hint: "The roblox.com and rbxcdn.com addresses. The Roblox website opens this way; parts of desktop Roblox that use the older TLS 1.2 may not work.",
        },
      },
      restartStuckDiscord: "Restart Discord if its update screen hangs",
      restartStuckDiscordHint:
        "Discord reads its update route only when it opens. If it opened before the app connected (e.g. right after you sign in), it can hang on the update screen; the app then restarts it once, without taking the focus. An open Discord is never touched.",
      customTitle: "Extra addresses",
      customHint:
        "If another game or app is blocked too, add its address (e.g. example-game.net). Its subdomains are included.",
      customLabel: "Address to add",
      customPlaceholder: "example-game.net",
      customAdd: "Add",
      customRemove: (domain: string) => `Remove ${domain}`,
      customCount: (count: string, max: string) => `${count} / ${max} addresses`,
      customAdded: (domain: string) => `${domain} added.`,
      emptyList: "The list is empty, so no app is routed.",
      problems: {
        empty: "Type an address.",
        invalid: "That isn't a valid domain name. Example: example-game.net",
        ip: "Type a domain name, not an IP address (e.g. example-game.net).",
        "single-label": "Type the full address (e.g. example-game.net).",
        local: "Local network addresses can't be added.",
        "too-long": "That address is too long.",
        duplicate: "That address is already in the list.",
        preset: "That address is already covered by one of the lists above.",
        full: "You can add at most 100 extra addresses.",
      },
    },
  },

  uninstall: {
    title: "Uninstall the app?",
    intro: "If you confirm, this happens in order:",
    steps: [
      "The connection closes and your network settings are restored. If system-wide mode is on, the rules it added to Windows are deleted too (Windows asks for admin permission once).",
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
      "The update check contacts GitHub only, only to look for and download a new version; nothing about you is sent. You can turn it off in Settings.",
      "Site names are only looked up, encrypted, with the DNS provider you chose.",
      "While system-wide mode is on, only the listed addresses are looked up through this app, encrypted, at the DNS provider you chose. Other apps' DNS lookups are not touched. The names looked up are never written down.",
      "While connected, Discord's update check goes through a small relay on this computer; it only connects to Discord's update servers.",
      "Only your settings are stored on this computer. Your browsing is never recorded.",
      "The activity log lives in memory only and disappears when the app closes.",
    ],
    logHeading: "Activity log",
    logHint:
      "A list of what the app did in this session. If something goes wrong, you'll see why here. The sites you visit are never written down.",
    logNote: "This session only. Cleared when you close the app.",
    logEmpty: "Nothing logged yet.",
    levelsLabel: "Entry types",
    replayTour: "Replay the tour",
    builtBy: "Built by Cinderhash",
    builtByLabel: "Open the Cinderhash GitHub page in your browser",
    updates: {
      heading: "Updates",
      hint: "New versions come only from the app's release page on GitHub, over HTTPS; older and test versions are never installed. The SHA-512 checksum of the downloaded file is checked after the download and again right before installing; if it doesn't match, nothing is installed. The builds aren't code-signed yet: an automatic update is exactly as trustworthy as downloading the same release from GitHub yourself.",
      idle: "Not checked yet.",
      checking: "Checking…",
      upToDate: "You're up to date.",
      available: (version: string) => `Version ${version} is out.`,
      availablePortable: (version: string) =>
        `Version ${version} is out. The portable version can't update itself; get the new .exe from the download page.`,
      downloading: (version: string, percent: string) => `Downloading version ${version}… ${percent}%`,
      ready: (version: string) => `Update ready: version ${version}. It installs when you restart.`,
      devNote: "Development builds don't check for updates.",
      lastChecked: (time: string) => `Last checked ${time}`,
      checkNow: "Check now",
      checkNowHint:
        "Looks on GitHub for a newer version right away (also works with Update automatically off). The installed version downloads what it finds in the background.",
      restart: "Restart and install",
      restartHint:
        "Disconnects, puts your network settings and Discord's setting back exactly as when you quit the app, then installs the update and opens the new version.",
      openRelease: "Open the download page",
      openReleaseHint: "Opens the release page on GitHub in your browser. Download the new Portable .exe there.",
      openReleaseHintSetup:
        "Opens the release page on GitHub in your browser. Download the new Setup .exe there and run it to update by hand.",
      errors: {
        CHECK_FAILED: "Couldn't check for updates. Check your internet connection and try again later.",
        DOWNLOAD_FAILED:
          "The update couldn't be downloaded or verified, so nothing was installed. The next check tries again.",
        VERIFY_FAILED:
          "The downloaded update failed its SHA-512 check right before installing, so it wasn't installed. The next check downloads it again.",
        INSTALL_FAILED: "The update couldn't be installed. Open the app again and retry.",
      },
    },
    contact: {
      heading: "Contact & support",
      body: "For questions, ideas or bug reports, message me on Discord:",
      copy: "Copy",
      copyHint: "Copies the Discord username (cinderhash) to the clipboard. Paste it into Add Friend in Discord.",
      copied: "Copied.",
      copyFailed: "Couldn't copy; select the name and copy it yourself.",
    },
  },

  levels: {
    info: "Info",
    success: "Success",
    warn: "Warning",
    error: "Error",
  },

  levelHints: {
    info: "A routine step. Nothing for you to do.",
    success: "Something finished successfully.",
    warn: "Worth noticing, but it doesn't stop the app.",
    error: "Something failed. The line says why.",
  },

  tour: {
    stepOf: (current: string, total: string) => `Step ${current} of ${total}`,
    back: "Back",
    next: "Next",
    skip: "Skip",
    finish: "Finish",
    steps: {
      welcome: {
        title: "Welcome to Cinderhash Network",
        body: "This app gets you to Discord and blocked sites in one tap. No account, no tracking; nothing but your settings is stored on this computer.",
      },
      core: {
        title: "The connect button",
        body: "Tap the core in the middle to connect, tap it again to disconnect. Dim coal means not connected, glowing fire means connecting, a green ring means connected and red sparks mean something went wrong.",
      },
      profile: {
        title: "Profile",
        body: "A profile is the method used to get around the block. Leave it on Automatic; the app finds whichever works on your network.",
      },
      discord: {
        title: "Discord",
        body: 'Once connected, this button reopens desktop Discord. If Discord stays on "Update failed", turn on system-wide mode in Settings or use discord.com/app in your browser.',
      },
      diagnostics: {
        title: "Connection test",
        body: "The Test screen tries well-known sites both with your normal connection and through the app. It shows what is blocked and what the app opens.",
      },
      handsFree: {
        title: "Hands-free",
        body: 'Turn on both "Connect on launch" and "Start with Windows", and the app starts and connects by itself when your computer turns on.',
      },
      systemWide: {
        title: "System-wide mode",
        body: "Turn this on if desktop Discord won't open. Windows asks for admin permission once and gets a rule for the listed addresses only; everything else works as before. Discord's update check goes through the app too. Turning it off deletes the rule.",
      },
      troubleshooting: {
        title: "If something goes wrong",
        body: 'If the internet ever acts up, press "Repair network" to put your network settings back. "Uninstall app" undoes every change it made and removes itself.',
      },
      closing: {
        title: "You're all set",
        body: "Closing the window keeps the app running in the small icon next to the clock; click the icon to bring it back. Replay this tour any time from the ? button here, from Settings or from About.",
        bodyNoTray:
          "Closing the window quits the app and ends the connection. Replay this tour any time from the ? button here, from Settings or from About.",
      },
    },
  },

  errors: {
    PORT_UNAVAILABLE: "The local port it needs is used by another program. Close any VPN or proxy apps and try again.",
    SYSTEM_PROXY_FAILED:
      'The Windows proxy setting couldn\'t be changed. Try again; if that fails, use "Repair network" in Settings.',
    NO_WORKING_PROFILE: "No method worked on this network. You can pick another profile and try again.",
    NO_INTERNET: "You don't seem to be online. Check your connection and try again.",
    UNKNOWN: "Something unexpected went wrong. Try again.",
    ELEVATION_DECLINED:
      'Windows admin permission wasn\'t given, so nothing changed. Try again and press "Yes" in the window that opens.',
    DNS_PORT_UNAVAILABLE:
      "The local DNS port (53) is used by another program (e.g. another DNS tool, a VPN or Docker). Close it and try again; nothing was changed in Windows.",
    FORWARDER_PORT_UNAVAILABLE:
      "The local port it needs (443) is used by another program. Close it and try again; nothing was changed in Windows.",
    SYSTEM_DNS_FAILED:
      'The Windows name-resolution rules couldn\'t be added or deleted. Try again; if that fails, use "Repair network" in Settings. On work or school computers, Group Policy may not allow it.',
    UNSUPPORTED: "This feature only works on Windows.",
    UPDATE_RELAY_UNAVAILABLE:
      "Discord's update check couldn't be routed through the app (the local relay isn't running or Discord's settings file couldn't be written). Disconnect, connect again and retry.",
  },

  errorTitles: {
    PORT_UNAVAILABLE: "Port in use",
    SYSTEM_PROXY_FAILED: "Proxy not set",
    NO_WORKING_PROFILE: "No working method",
    NO_INTERNET: "No internet",
    UNKNOWN: "Unknown error",
    ELEVATION_DECLINED: "Permission not given",
    DNS_PORT_UNAVAILABLE: "DNS port in use",
    FORWARDER_PORT_UNAVAILABLE: "Port 443 in use",
    SYSTEM_DNS_FAILED: "Rules not set",
    UNSUPPORTED: "Not supported",
    UPDATE_RELAY_UNAVAILABLE: "Update relay unavailable",
  },

  common: {
    actionFailed: "That didn't work. Try again.",
    errorCode: (code: string) => `Error code: ${code}`,
    fatal: "The app didn't start properly. Try closing and reopening it.",
    moreAbout: (thing: string) => `More about ${thing}`,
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
    STALE_STATE_RECOVERED: (detail: string) =>
      detail === "system-wide"
        ? "Windows rules left from a previous session found; system-wide mode stays on"
        : "Leftover network setting from a previous session cleaned up",
    DNS_FALLBACK: () => "Encrypted DNS didn't answer, switched to a backup provider",
    DISCORD_RELAUNCHED: () => "Discord restarted",
    DISCORD_NOT_FOUND: () => "Discord not found",
    DIAGNOSTICS_DONE: () => "Connection test finished",
    SETTINGS_SAVED: () => "Settings saved",
    NETWORK_REPAIRED: () => "Network settings repaired",
    DNS_SERVER_LISTENING: (detail: string) => `Local DNS server ready (${detail})`,
    FORWARDER_LISTENING: (detail: string) => `App forwarder ready (${detail})`,
    NAME_RULES_SET: (detail: string) => `Name-resolution rules added to Windows (${detail} addresses)`,
    NAME_RULES_REMOVED: () => "Name-resolution rules deleted from Windows",
    NAME_RULES_MISSING: () => "System-wide mode is on but its Windows rules are gone; apply the list again",
    ELEVATION_DECLINED: () => "Admin permission not given; nothing changed in Windows",
    UPDATE_RELAY_LISTENING: (detail: string) => `Discord update relay ready (${detail})`,
    DISCORD_UPDATER_ROUTED: (detail: string) =>
      `Discord's update check now goes through the app (${detail} install(s))`,
    DISCORD_UPDATER_RESTORED: () => "Discord's update setting is back to its own value",
    DISCORD_RESTARTED_FOR_UPDATE: () => "Discord hung on its update screen and was restarted",
    FIRST_FLIGHT_FALLBACK: (detail: string) =>
      detail === "passthrough"
        ? "A site refused every bypass method; its connections go out unmodified for a few minutes"
        : `A site refused the active profile; its connections use ${detail} for a while`,
    APP_UPDATE_AVAILABLE: (detail: string) => `New version found: ${detail}`,
    APP_UPDATE_READY: (detail: string) => `Update downloaded and verified: ${detail}`,
    APP_UPDATE_FAILED: (detail: string) =>
      detail === "CHECK_FAILED"
        ? "Couldn't check for updates"
        : detail === "DOWNLOAD_FAILED"
          ? "Update couldn't be downloaded or verified"
          : detail === "VERIFY_FAILED"
            ? "Downloaded update failed its last check; not installed"
            : "Update couldn't be installed",
  },

  units: {
    bytes: ["B", "KB", "MB", "GB", "TB"],
    perSecond: "/s",
  },
};
