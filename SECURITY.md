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
- The renderer is sandboxed with context isolation; every IPC payload is validated.
- No telemetry, no accounts, no analytics. Only `settings.json` is stored locally;
  activity logs live in memory and never contain hostnames or URLs.
- Release binaries are currently unsigned. Verify downloads against the checksums
  published with each release.
