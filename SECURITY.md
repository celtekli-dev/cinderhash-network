# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's "Report a vulnerability"
button (Security → Advisories) on this repository. Do not open a public issue.
You can expect a first response within 7 days.

## Scope and design notes

- The local proxy listens on `127.0.0.1` only and refuses loopback, private,
  link-local, CGNAT and NAT64-embedded local destinations for resolved hostnames.
- Windows is pointed at a PAC file that falls back to `DIRECT`, so a crash never
  leaves the machine without connectivity. Previous proxy settings are snapshotted
  and restored.
- System-wide mode (off by default):
  - Adapter DNS settings are never changed. The mode adds Windows Name Resolution
    Policy Table (NRPT) rules for exactly the app list (each domain as `.domain` and
    `domain`), all pointing at `127.0.0.1` and tagged with the display name
    `CinderhashNetwork`. Every other name keeps using the machine's normal DNS. Only
    rules carrying that tag are ever changed or removed.
  - Adding or removing rules needs administrator rights. The app runs one elevated
    Windows PowerShell per change (UAC prompt). Its script is static and passed on
    the command line (`-EncodedCommand`); the data is a randomly named JSON file in
    the user's app-data folder whose SHA-256 is part of that command line, so a file
    swapped in after the prompt is rejected. The request holds only hostnames and one
    boolean; the tag and the name server (`127.0.0.1`) are constants of the elevated
    script, which re-validates every hostname, removes only tagged rules, adds the
    new ones, reads the table back and removes its own rules again if the result is
    not exactly what was asked (never a half-written table). Nothing user-controlled
    is interpolated into script text.
  - If Group Policy NRPT rules exist (Windows then ignores local rules), the app
    refuses to turn the mode on instead of asking for administrator rights.
  - The local DNS server listens on `127.0.0.1:53` only. It never logs queried names
    and never falls back to the system resolver. Listed names get the forwarder
    address while connected and their real addresses (over DoH) otherwise.
  - The SNI forwarder listens on `127.66.77.1` only and accepts a connection only
    when the TLS SNI / HTTP `Host` is on the app list, so it is not an open relay.
    Resolved targets that are loopback/private are refused (anti DNS rebinding).
    TLS is never terminated and no certificate is installed.
  - **Residual risk:** while the mode is on and the app is not running, nothing
    listens on `127.0.0.1:53`, and Windows does not require administrator rights to
    listen on port 53. Any local program could then answer DNS for the listed
    domains only (no other name is sent there). TLS still protects those
    connections: a forged answer can redirect or block them, but it cannot read or
    alter them without a certificate the machine trusts. While the app is running,
    Windows refuses a second program's bind to `127.0.0.1:53` (default socket
    security; tested with and without `SO_REUSEADDR`). Node's `exclusive` bind flag
    only concerns cluster workers and adds nothing here. Turning the mode off (or
    "Repair network", or uninstalling) removes the rules and with them this exposure.
  - **Discord update relay.** Discord's updater only negotiates TLS 1.2, and blocking
    equipment can reset that handshake on the server certificate (sent unencrypted in
    TLS 1.2), which no first-packet trick avoids. While connected with the mode on,
    a relay listens on `127.0.0.1` at a fresh OS-assigned port every session (never a fixed, guessable one):
    - Plain HTTP on loopback, because Discord accepts an `http://` update endpoint and
      the alternative would be installing a certificate, which this app never does.
    - Only `GET` and `HEAD`. The `Host` header must be `127.0.0.1:<port>` or
      `localhost:<port>`, so a web page cannot reach it through DNS rebinding.
    - Upstream hosts are a fixed allowlist: `updates.discord.com`,
      `dl.discordapp.net`, `dl2.discordapp.net` and single-label subdomains of
      `dl2.discordapp.net` (for example `stable.dl2.discordapp.net`). The rest of
      `discordapp.net` is excluded because it serves user uploads. Targets with dot
      segments, encoded slashes, backslashes or NUL, or non-printable characters are
      refused.
    - Upstream connections are TLS 1.3 only, with normal certificate and hostname
      validation against Node's default trust store; names are resolved over DoH,
      never through the system resolver, and the first packet is fragmented with the
      active profile.
    - The update manifest (JSON, at most 4 MiB, requested without compression) is
      buffered so that absolute `https://` URLs on the allowlisted hosts can be pointed
      at the relay; nothing else in it changes. Packages are streamed unchanged with
      backpressure. Hop-by-hop headers are stripped and paths or hostnames are never
      logged.
  - **Discord's `settings.json`.** The only change is the `NEW_UPDATE_ENDPOINT` key,
    pointing at the relay, in the stable, PTB and Canary folders that exist. Other keys
    and the file's formatting are kept, and the file is written atomically (temporary
    file + rename). Missing or invalid files are never touched. Before the write, the
    previous value (absent or the old string) is recorded in `discord-updater.json`;
    restoring puts exactly that back, and only if the key still holds the value the
    app wrote, so someone else's later change is left alone. Restoring runs on
    disconnect, mode or Discord preset off, "Repair network", uninstall
    (`--restore-network`), quit, and at the next start after a crash. Discord reads
    the key only at start-up and refuses to save over a settings file changed by
    someone else since it loaded it, so a running Discord never undoes either change.
    The trade-off: settings a running Discord changes after the app's edit (such as
    window position) are not saved until Discord restarts.
  - **Residual risks of the relay:**
    - Traffic between Discord and the relay is plain HTTP on loopback. A local
      process that can read it could also change Discord's files directly.
    - Only after a crash, until the app starts again, Discord's settings still point
      at a port nobody listens on. A local program could bind it and hand Discord a
      manifest of its choosing; package hashes come from that manifest, so they would
      not catch it. While the app is running, Windows refuses a second bind to the
      same address and port (tested with and without `SO_REUSEADDR`).
    - Update integrity rests on TLS 1.3 with certificate validation to Discord's
      servers; the relay adds no signature check of its own.
- **Automatic updates** (electron-updater 6.8, on by default, Settings → "Update
  automatically"; development builds never check):
  - The only server contacted is GitHub: `github.com` for the release feed
    (`releases.atom`, `releases/latest`) and `latest.yml`, and GitHub's download server
    (`*.githubusercontent.com`, reached by GitHub's redirects) for the installer and its
    `.blockmap`. Plain HTTPS `GET` requests through an in-memory Electron session
    (`electron-updater` partition, no cookies kept).
  - Nothing about the user is sent. electron-updater sends a random per-install ID (kept in
    `.updaterId` in the app data folder) as `x-user-staging-id` for staged rollouts; the app
    replaces it with an all-zero constant through `requestHeaders`, never creates the file
    and does not use staged rollouts. electron-updater's own console logging is off; the
    activity log gets codes and version numbers only.
  - Integrity: the downloaded installer's SHA-512 must match `latest.yml` (electron-updater
    refuses update info without a checksum and deletes a file that does not match;
    differential downloads are verified the same way). The builds are not code-signed, so
    `app-update.yml` carries no `publisherName` and electron-updater skips its Authenticode
    check (it only runs when a publisher name is configured). Integrity therefore rests on
    HTTPS to GitHub plus that checksum, which comes from the same release: whoever can
    publish a release on this repository can ship an update. Once releases are signed,
    electron-builder writes the certificate's publisher name into `app-update.yml` and
    updates must then carry a valid signature from that publisher.
  - Install: "Restart and install" first runs the normal shutdown (disconnect, restore the
    Windows proxy setting and Discord's settings; system-wide rules stay on, as on every
    quit), then starts the installer silently, which starts the new version. Without the
    click, a downloaded update installs when the app quits (only while automatic updates
    are on; never after "Uninstall app"). The installer terminates a still-running app after
    about a second, which is why the shutdown runs before it starts.
  - The portable build cannot replace itself: it only checks the version and links to the
    release page (opened through the `github.com`-only allowlist).
- The renderer is sandboxed with context isolation; every IPC payload is validated.
- No telemetry, no accounts, no analytics. Only `settings.json` (plus, while a
  system setting is changed, the state files `network-state.json`,
  `system-wide-rules.json` and `discord-updater.json`) is stored in the app data folder;
  activity logs live in memory and never contain hostnames or URLs. The installer keeps a
  copy of itself and downloaded updates in `%LOCALAPPDATA%\cinderhash-network-updater`;
  the uninstaller removes that folder.
- Release binaries are currently unsigned. Verify downloads against the checksums
  published with each release.
