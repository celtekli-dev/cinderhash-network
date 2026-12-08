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
- The renderer is sandboxed with context isolation; every IPC payload is validated.
- No telemetry, no accounts, no analytics. Only `settings.json` (plus, while a
  system setting is changed, the state files `network-state.json` and
  `system-wide-rules.json`) is stored locally; activity logs live in memory and
  never contain hostnames or URLs.
- Release binaries are currently unsigned. Verify downloads against the checksums
  published with each release.
