import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { ElevationDeclinedError, SystemDnsError, type AdapterDns, type DnsBackend, type DnsChange } from "./system-dns";
import { encodePowerShell, powershellPath } from "./windows-proxy-backend";

/**
 * Windows side of system-wide mode: reads and writes per-adapter DNS servers
 * through Get/SetInterfaceDnsSettings (iphlpapi, Windows 10 1903+). Unlike
 * netsh or Set-DnsClientServerAddress it touches only the server list, so DNS
 * registration, suffixes and LLMNR stay as they were.
 *
 * Reading needs no rights. Writing runs ONE elevated PowerShell (one UAC
 * prompt). Its script is static and travels on the command line
 * (-EncodedCommand, fixed when the prompt is shown); the data travels in a
 * randomly named JSON file whose SHA-256 is part of that command line, so a
 * file swapped in between cannot be applied. Nothing is ever interpolated
 * into script text, and the elevated script re-validates every GUID, index
 * and IP literal before it changes anything.
 */

// No '#' or '//' in here: the script is compacted line by line (see compactScript).
const CSHARP = String.raw`
using System;
using System.Runtime.InteropServices;
namespace CinderhashNetwork {
public static class DnsConfig {
[StructLayout(LayoutKind.Sequential)]
private struct Settings { public uint Version; public ulong Flags; public IntPtr Domain; public IntPtr NameServer; public IntPtr SearchList; public uint RegistrationEnabled; public uint RegisterAdapterName; public uint EnableLLMNR; public uint QueryAdapterName; public IntPtr ProfileNameServer; }
[DllImport("iphlpapi.dll")] private static extern uint GetInterfaceDnsSettings(Guid id, ref Settings settings);
[DllImport("iphlpapi.dll")] private static extern void FreeInterfaceDnsSettings(ref Settings settings);
[DllImport("iphlpapi.dll")] private static extern uint SetInterfaceDnsSettings(Guid id, ref Settings settings);
[DllImport("dnsapi.dll")] private static extern int DnsFlushResolverCache();
public static string Read(Guid id, bool v6) {
Settings s = new Settings(); s.Version = 1; s.Flags = v6 ? 1UL : 0UL;
if (GetInterfaceDnsSettings(id, ref s) != 0) return null;
try { return s.NameServer == IntPtr.Zero ? "" : Marshal.PtrToStringUni(s.NameServer); } finally { FreeInterfaceDnsSettings(ref s); }
}
public static uint Write(Guid id, bool v6, string servers) {
Settings s = new Settings(); s.Version = 1; s.Flags = 2UL | (v6 ? 1UL : 0UL);
IntPtr text = Marshal.StringToHGlobalUni(servers);
try { s.NameServer = text; return SetInterfaceDnsSettings(id, ref s); } finally { Marshal.FreeHGlobal(text); }
}
public static bool Flush() { return DnsFlushResolverCache() != 0; }
}
}
`;

const SOURCE_BLOCK = `$source = @'\n${CSHARP.trim()}\n'@`;

/** Lists physical adapters (any status) with the static DNS list per enabled IP stack. */
const READ_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
${SOURCE_BLOCK}
try {
  Add-Type -TypeDefinition $source -Language CSharp
  $stacks = @{}
  foreach ($i in @(Get-NetIPInterface -ErrorAction SilentlyContinue)) { $stacks["$($i.ifIndex)/$($i.AddressFamily)"] = $true }
  $list = New-Object Collections.ArrayList
  foreach ($a in @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue)) {
    $id = [Guid]$a.InterfaceGuid
    $v4 = $null
    $v6 = $null
    if ($stacks.ContainsKey("$($a.ifIndex)/IPv4")) { $v4 = [CinderhashNetwork.DnsConfig]::Read($id, $false) }
    if ($stacks.ContainsKey("$($a.ifIndex)/IPv6")) { $v6 = [CinderhashNetwork.DnsConfig]::Read($id, $true) }
    [void]$list.Add([ordered]@{ guid = $id.ToString('B'); index = [int]$a.ifIndex; connected = ($a.Status -eq 'Up'); ipv4 = $v4; ipv6 = $v6 })
  }
  $json = ConvertTo-Json -InputObject $list -Compress
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
  exit 0
} catch {
  [Console]::Error.Write($_.Exception.Message)
  exit 1
}
`;

/** Exit codes of the elevated script. */
export const ELEVATED_EXIT = {
  ok: 0,
  rejected: 2,
  applyFailed: 3,
  crashed: 4,
  declined: 10,
  launchFailed: 11,
} as const;

/**
 * Runs elevated. $args: base64(UTF-8 request path), sha256 hex of the file, mode.
 * Mode 'check' validates the request and exits without changing anything.
 */
const ELEVATED_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
${SOURCE_BLOCK}
try {
  $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$args[0]))
  $expected = [string]$args[1]
  $mode = [string]$args[2]
  if ($expected -cnotmatch '^[0-9a-f]{64}$' -or ($mode -cne 'apply' -and $mode -cne 'check')) { exit 2 }
  if (-not [IO.Path]::IsPathRooted($path) -or [IO.Path]::GetFileName($path) -cnotmatch '^dns-request-[0-9a-f]{32}\.json$') { exit 2 }
  $bytes = [IO.File]::ReadAllBytes($path)
  if ($bytes.Length -gt 65536) { exit 2 }
  $hash = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
  if ($hash -cne $expected) { exit 2 }
  $request = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($bytes))
  if ([string]$request.version -cne '1') { exit 2 }
  $plan = New-Object Collections.ArrayList
  foreach ($change in @($request.changes)) {
    $id = [Guid]::Empty
    if ($change.guid -isnot [string] -or $change.guid -cnotmatch '^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$' -or -not [Guid]::TryParse($change.guid, [ref]$id)) { exit 2 }
    if ([string]$change.index -cnotmatch '^[1-9][0-9]{0,8}$') { exit 2 }
    $index = [int]$change.index
    foreach ($family in 'ipv4', 'ipv6') {
      $property = $change.PSObject.Properties[$family]
      if ($null -eq $property) { continue }
      $value = $property.Value
      if ($value -isnot [string]) { exit 2 }
      $v6 = ($family -eq 'ipv6')
      if ($value -ne '') {
        $parts = $value.Split(',')
        if ($parts.Count -gt 8) { exit 2 }
        foreach ($part in $parts) {
          $ip = $null
          if ($v6) { $ok = ($part.Length -le 52 -and $part -cmatch '^[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*(%[0-9]{1,5})?$') } else { $ok = ($part -cmatch '^([0-9]{1,3}\.){3}[0-9]{1,3}$') }
          if (-not $ok -or -not [Net.IPAddress]::TryParse($part, [ref]$ip)) { exit 2 }
          if (($v6 -and $ip.AddressFamily -ne 'InterNetworkV6') -or (-not $v6 -and $ip.AddressFamily -ne 'InterNetwork')) { exit 2 }
        }
      }
      [void]$plan.Add([pscustomobject]@{ Id = $id; Index = $index; V6 = $v6; Servers = $value })
    }
  }
  if ($plan.Count -lt 1 -or $plan.Count -gt 128) { exit 2 }
  if ($mode -ceq 'check') { exit 0 }
  Add-Type -TypeDefinition $source -Language CSharp
  $failed = $false
  foreach ($item in $plan) {
    $rc = [CinderhashNetwork.DnsConfig]::Write($item.Id, $item.V6, $item.Servers)
    if ($rc -ne 0 -and $item.Servers -eq '') {
      $stack = 'ipv4'
      if ($item.V6) { $stack = 'ipv6' }
      & (Join-Path $env:SystemRoot 'System32\netsh.exe') interface $stack set dnsservers "name=$($item.Index)" source=dhcp | Out-Null
      if ($LASTEXITCODE -eq 0) { $rc = 0 }
    }
    if ($rc -ne 0) { $failed = $true }
  }
  if (-not [CinderhashNetwork.DnsConfig]::Flush()) { Clear-DnsClientCache -ErrorAction SilentlyContinue }
  if ($failed) { exit 3 }
  exit 0
} catch {
  exit 4
}
`;

/**
 * Runs unelevated and starts the elevated script through ShellExecute
 * ("runas" verb = the UAC prompt). Process.Start is used instead of
 * Start-Process because only it keeps the Win32 error 1223 (prompt declined)
 * instead of a localized message.
 */
const LAUNCHER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $info = New-Object Diagnostics.ProcessStartInfo
  $info.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $info.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ' + $env:CINDERHASH_ELEVATED_SCRIPT + ' -EncodedArguments ' + $env:CINDERHASH_ELEVATED_ARGS
  $info.Verb = 'runas'
  $info.UseShellExecute = $true
  $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
  $process = [Diagnostics.Process]::Start($info)
  $process.WaitForExit()
  exit $process.ExitCode
} catch {
  $e = $_.Exception
  while ($null -ne $e) {
    if ($e -is [ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq 1223) { exit 10 }
    $e = $e.InnerException
  }
  [Console]::Error.Write($_.Exception.Message)
  exit 11
}
`;

/** Drops indentation, blank lines and comment lines to keep the elevated command line short. */
export function compactScript(script: string): string {
  return script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .join("\n");
}

export const ENCODED_READ_SCRIPT = encodePowerShell(compactScript(READ_SCRIPT));
export const ENCODED_ELEVATED_SCRIPT = encodePowerShell(compactScript(ELEVATED_SCRIPT));
const ENCODED_LAUNCHER_SCRIPT = encodePowerShell(compactScript(LAUNCHER_SCRIPT));

const xmlEscape = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** PowerShell -EncodedArguments: base64(UTF-16LE CLIXML of an ArrayList of strings). */
export function encodeArguments(values: readonly string[]): string {
  const items = values.map((value) => `<S>${xmlEscape(value)}</S>`).join("");
  const clixml =
    '<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj RefId="0">' +
    `<TN RefId="0"><T>System.Collections.ArrayList</T><T>System.Object</T></TN><LST>${items}</LST></Obj></Objs>`;
  return Buffer.from(clixml, "utf16le").toString("base64");
}

/** The elevated command line, as ShellExecute receives it (for the length budget). */
export function elevatedArgumentsFor(path: string, sha256: string, mode: "apply" | "check"): string {
  return encodeArguments([Buffer.from(path, "utf8").toString("base64"), sha256, mode]);
}

const GUID_PATTERN = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;
const IPV4_PATTERN = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6_PATTERN = /^[0-9a-f.]*:[0-9a-f:.]*(%\d{1,5})?$/i;

/** Mirrors the elevated script's literal rules, so a request is never built that it would reject. */
export function isServerLiteral(value: string, family: "ipv4" | "ipv6"): boolean {
  if (family === "ipv4") return IPV4_PATTERN.test(value) && isIP(value) === 4;
  if (value.length > 52 || !IPV6_PATTERN.test(value)) return false;
  return isIP(value.replace(/%\d+$/, "")) === 6;
}

/** "1.1.1.1,8.8.8.8" / "1.1.1.1 8.8.8.8" -> list; "" -> [] (automatic); null stays null (stack off). */
export function splitServers(value: string | null): string[] | null {
  if (value === null) return null;
  return value.split(/[\s,]+/).filter((part) => part !== "");
}

/** The JSON the elevated script reads. Throws on anything it would reject. */
export function buildDnsRequest(changes: readonly DnsChange[]): string {
  if (changes.length === 0 || changes.length > 64) throw new SystemDnsError("Invalid DNS change count");
  const entries = changes.map((change) => {
    if (!GUID_PATTERN.test(change.guid)) throw new SystemDnsError("Invalid adapter id");
    if (!Number.isInteger(change.index) || change.index < 1 || change.index > 999_999_999) {
      throw new SystemDnsError("Invalid adapter index");
    }
    const entry: { guid: string; index: number; ipv4?: string; ipv6?: string } = {
      guid: change.guid,
      index: change.index,
    };
    for (const family of ["ipv4", "ipv6"] as const) {
      const servers = change[family];
      if (servers === undefined) continue;
      if (servers.length > 8 || servers.some((server) => !isServerLiteral(server, family))) {
        throw new SystemDnsError("Invalid DNS server address");
      }
      entry[family] = servers.join(",");
    }
    if (entry.ipv4 === undefined && entry.ipv6 === undefined) throw new SystemDnsError("Empty DNS change");
    return entry;
  });
  return JSON.stringify({ version: 1, changes: entries });
}

const rawAdapterSchema = z.object({
  guid: z.string(),
  index: z.number().int(),
  connected: z.boolean(),
  ipv4: z.string().nullable(),
  ipv6: z.string().nullable(),
});

/** Parses the base64(UTF-8 JSON) the read script prints. */
export function parseAdapterOutput(stdout: string): AdapterDns[] {
  const json = Buffer.from(stdout.trim(), "base64").toString("utf8");
  const parsed: unknown = JSON.parse(json);
  // PowerShell 5.1 may unwrap a one-element array.
  const raw = z.array(rawAdapterSchema).parse(Array.isArray(parsed) ? parsed : [parsed]);
  return raw
    .filter((adapter) => GUID_PATTERN.test(adapter.guid) && adapter.index > 0)
    .map((adapter) => ({
      guid: adapter.guid,
      index: adapter.index,
      connected: adapter.connected,
      ipv4: splitServers(adapter.ipv4),
      ipv6: splitServers(adapter.ipv6),
    }));
}

interface ScriptResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runEncoded(
  encoded: string,
  extraArgs: string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<ScriptResult> {
  return new Promise((resolve, reject) => {
    execFile(
      powershellPath(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encoded,
        ...extraArgs,
      ],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          reject(new SystemDnsError(error.killed ? "PowerShell timed out" : `PowerShell failed: ${error.message}`));
          return;
        }
        resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      },
    );
  });
}

/**
 * Runs the elevated script WITHOUT elevation in 'check' mode: validates a
 * request file and exits. Never changes anything (used by tests).
 */
export async function checkRequestFile(path: string, sha256: string, timeoutMs = 30_000): Promise<number> {
  const result = await runEncoded(
    ENCODED_ELEVATED_SCRIPT,
    ["-EncodedArguments", elevatedArgumentsFor(path, sha256, "check")],
    {},
    timeoutMs,
  );
  return result.code;
}

export interface WindowsDnsBackendOptions {
  /** Where the short-lived request file is written (the app's userData directory). */
  workDir: string;
  readTimeoutMs?: number;
  /** Includes the time the user spends on the administrator prompt. */
  applyTimeoutMs?: number;
}

export class WindowsDnsBackend implements DnsBackend {
  readonly #workDir: string;
  readonly #readTimeoutMs: number;
  readonly #applyTimeoutMs: number;

  constructor(options: WindowsDnsBackendOptions) {
    this.#workDir = options.workDir;
    this.#readTimeoutMs = options.readTimeoutMs ?? 30_000;
    this.#applyTimeoutMs = options.applyTimeoutMs ?? 180_000;
  }

  async read(): Promise<AdapterDns[]> {
    const result = await runEncoded(ENCODED_READ_SCRIPT, [], {}, this.#readTimeoutMs);
    if (result.code !== 0) throw new SystemDnsError(`Reading DNS settings failed: ${result.stderr.trim()}`);
    return parseAdapterOutput(result.stdout);
  }

  async apply(changes: DnsChange[]): Promise<void> {
    if (changes.length === 0) return;
    const body = Buffer.from(buildDnsRequest(changes), "utf8");
    const sha256 = createHash("sha256").update(body).digest("hex");
    await mkdir(this.#workDir, { recursive: true });
    const path = join(this.#workDir, `dns-request-${randomBytes(16).toString("hex")}.json`);
    await writeFile(path, body, { flag: "wx" });
    try {
      const result = await runEncoded(
        ENCODED_LAUNCHER_SCRIPT,
        [],
        {
          CINDERHASH_ELEVATED_SCRIPT: ENCODED_ELEVATED_SCRIPT,
          CINDERHASH_ELEVATED_ARGS: elevatedArgumentsFor(path, sha256, "apply"),
        },
        this.#applyTimeoutMs,
      );
      switch (result.code) {
        case ELEVATED_EXIT.ok:
          return;
        case ELEVATED_EXIT.declined:
          throw new ElevationDeclinedError("The administrator prompt was declined");
        case ELEVATED_EXIT.rejected:
          throw new SystemDnsError("The elevated helper rejected the request");
        case ELEVATED_EXIT.applyFailed:
          throw new SystemDnsError("Windows refused a DNS change");
        default:
          throw new SystemDnsError(`The elevated helper failed (exit ${String(result.code)}) ${result.stderr.trim()}`);
      }
    } finally {
      await rm(path, { force: true });
    }
  }
}
