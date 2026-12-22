# Changelog

All notable changes to Cinderhash Network are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [1.1.0] - Unreleased

### Added

- **Automatic updates** from GitHub Releases. The installed build checks about 20 seconds
  after start and then every four hours, downloads a new version in the background and
  shows "Update ready" with **Restart and install** on the home screen and in About.
  Restarting first disconnects and restores the Windows proxy setting and Discord's
  settings, exactly like quitting; if you just quit, the update installs then. The
  portable build only tells you about a new version and links to the release page.
- **Update automatically** setting (on by default). When off, the app never contacts
  GitHub by itself; About → **Check now** still works. About shows the current version
  and the update state.
- **Contact & support** row in About with the Discord username `@cinderhash` and a copy
  button.
- A tray notice after a start with Windows (it shows no window): whether the automatic
  connect worked, failed, or is off. New setting **Open the window at startup** (off by
  default).
- When system-wide mode is on, a Discord that started before the update relay was set up
  and hangs on its update screen is restarted once, in the background (setting on by
  default, next to the Discord preset).

### Changed

- Sites that reset the connection when the first TLS packet is split into several
  records are now retried per site with gentler methods (TCP split, then the untouched
  packet). What worked is remembered in memory for a while and forgotten on disconnect.
  App domains (Discord, Roblox, your own) always stay split.
- A second start with Windows while the app already runs no longer pops the window up.

### Fixed

- A connection that never sends its first packet, or a server that closes before the
  client spoke, no longer keeps a proxy connection open.

### Security

- Updates come only from this repository's releases over HTTPS (`github.com` and GitHub's
  release download hosts); older versions and pre-releases are refused. The installer's
  SHA-512 from `latest.yml` is checked after the download and again right before it
  starts. The builds are still unsigned, so an automatic update is as trustworthy as a
  manual download from the Releases page (see [SECURITY.md](SECURITY.md)).
- The update check sends nothing about you: electron-updater's per-install rollout ID is
  replaced by a constant and never created.

### Notes

- 1.0.0 has no updater: install 1.1.0 once by hand. Later versions arrive automatically.
- A release must include `latest.yml` and the Setup installer's `.blockmap` next to the
  Setup and Portable `.exe` files for automatic updates to find it.

## [1.0.0] - 2026-12-08

First public release.

### Added

- One-click connect / disconnect from the window or the tray. Opens sites blocked by DNS
  tampering and SNI-based inspection without a VPN server in between; works for every major
  browser without administrator rights.
- Optional system-wide mode for desktop apps (Discord desktop and its updater, Roblox's
  website, your own domains) with name-resolution rules for the listed domains only.
- Diagnostics screen, start with Windows, auto-connect, "Repair network" and a full
  uninstall that restores every setting it touched.
- First-run tour, an explanation on every control, Turkish and English interface.
- Installer (Setup) and portable builds. No accounts, no telemetry.

[1.1.0]: https://github.com/celtekli-dev/cinderhash-network/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/celtekli-dev/cinderhash-network/releases/tag/v1.0.0
