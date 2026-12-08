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
  - The local DNS server listens on loopback only (`127.0.0.1:53`, `[::1]:53`). It
    answers listed app domains locally and relays everything else unchanged over
    DoH; it never falls back to the system resolver (which would be itself) and it
    never logs queried names.
  - The SNI forwarder listens on `127.66.77.1` only and accepts a connection only
    when the TLS SNI / HTTP `Host` is on the app list, so it is not an open relay.
    Resolved targets that are loopback/private are refused (anti DNS rebinding).
    TLS is never terminated and no certificate is installed.
  - Changing Windows DNS needs administrator rights. The app runs one elevated
    Windows PowerShell per change (UAC prompt). Its script is static and passed on
    the command line (`-EncodedCommand`); the data is a randomly named JSON file in
    the user's app-data folder whose SHA-256 is part of that command line, so a file
    swapped in after the prompt is rejected. The elevated script re-validates every
    adapter GUID, index and IP literal and only calls `SetInterfaceDnsSettings`
    (name servers only) and the DNS cache flush. Nothing user-controlled is ever
    interpolated into script text.
  - The previous per-adapter DNS configuration is snapshotted to a state file
    before anything changes and restored exactly on disable, repair, uninstall and
    the uninstaller's `--restore-network` run. Only values that still point at the
    app are restored, so changes made by others in the meantime are kept.
- The renderer is sandboxed with context isolation; every IPC payload is validated.
- No telemetry, no accounts, no analytics. Only `settings.json` (plus, while a
  system setting is changed, the snapshot files `network-state.json` and
  `system-dns-state.json`) is stored locally; activity logs live in memory and
  never contain hostnames or URLs.
- Release binaries are currently unsigned. Verify downloads against the checksums
  published with each release.
