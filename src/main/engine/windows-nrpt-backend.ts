import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  checkRuleDomains,
  ElevationDeclinedError,
  JsonFileNrptStateStore,
  LegacyDnsStateFile,
  NrptController,
  NrptError,
  type NrptApplyRequest,
  type NrptBackend,
  type NrptTable,
} from "./nrpt-rules";
import type { LogFn } from "./types";
import { encodePowerShell, powershellPath } from "./windows-proxy-backend";

/** In the app's userData directory: our journal, and the snapshot an earlier build (adapter DNS) left. */
export const NRPT_STATE_FILE = "system-wide-rules.json";
export const LEGACY_DNS_STATE_FILE = "system-dns-state.json";

/**
 * Windows side of system-wide mode: the app's Name Resolution Policy Table
 * rules, through the DnsClient cmdlets (Get/Add/Remove-DnsClientNrptRule,
 * local rules, no Group Policy object).
 *
 * Reading needs no rights. Changing runs ONE elevated PowerShell (one UAC
 * prompt). Its script is static and travels on the command line
 * (-EncodedCommand, fixed when the prompt is shown); the data travels in a
 * randomly named JSON file whose SHA-256 is part of that command line, so a
 * file swapped in between cannot be applied. Nothing is interpolated into
 * script text. The request carries only hostnames and one boolean: the rule
 * tag and the name server (127.0.0.1) are constants of the elevated script,
 * which re-validates every hostname before it changes anything.
 */

// Keep these in sync with nrpt-rules.ts (NRPT_TAG, NRPT_NAME_SERVER, MAX_RULE_DOMAINS, LEGACY_ADAPTER_DNS).
// No line may start with '#': the scripts are compacted line by line (see compactScript).

/** Local NRPT rules plus two facts the controller needs, as base64(UTF-8 JSON). */
const READ_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $rules = New-Object Collections.ArrayList
  foreach ($r in @(Get-DnsClientNrptRule)) {
    $names = New-Object Collections.ArrayList
    foreach ($n in @($r.Namespace)) { if ($null -ne $n) { [void]$names.Add([string]$n) } }
    $servers = New-Object Collections.ArrayList
    foreach ($s in @($r.NameServers)) { if ($null -ne $s) { [void]$servers.Add([string]$s) } }
    [void]$rules.Add([ordered]@{ id = [string]$r.Name; namespaces = $names; nameServers = $servers; displayName = [string]$r.DisplayName; comment = [string]$r.Comment })
  }
  $policy = $false
  $key = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\DNSClient\DnsPolicyConfig'
  if (Test-Path -LiteralPath $key) { $policy = @(Get-ChildItem -LiteralPath $key -ErrorAction SilentlyContinue).Count -gt 0 }
  $legacy = $false
  foreach ($e in @(Get-DnsClientServerAddress -ErrorAction SilentlyContinue)) {
    $list = @($e.ServerAddresses) -join ','
    if ($list -ceq '127.0.0.1,1.1.1.1' -or $list -ceq '::1,2606:4700:4700::1111') { $legacy = $true }
  }
  $json = ConvertTo-Json -InputObject ([ordered]@{ rules = $rules; policyRulesPresent = $policy; legacyAdapterDns = $legacy }) -Compress -Depth 5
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
 * A failed change removes every rule of ours again: never a half-written table.
 */
const ELEVATED_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ConfirmPreference = 'None'
$tag = 'CinderhashNetwork'
$server = '127.0.0.1'
$comment = 'Cinderhash Network system-wide mode: only these names go to the local DNS server of the app. Removed when the mode is turned off.'
$perRule = 50
$changing = $false
function Remove-OurRules { foreach ($rule in @(Get-DnsClientNrptRule)) { if ([string]$rule.DisplayName -ceq $tag) { Remove-DnsClientNrptRule -Name $rule.Name -Force } } }
function Clear-Resolver {
  try { Clear-DnsClientCache } catch { & (Join-Path $env:SystemRoot 'System32\ipconfig.exe') /flushdns | Out-Null }
  try { & (Join-Path $env:SystemRoot 'System32\sc.exe') control dnscache paramchange | Out-Null } catch { }
}
try {
  $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$args[0]))
  $expected = [string]$args[1]
  $mode = [string]$args[2]
  if ($expected -cnotmatch '\A[0-9a-f]{64}\z' -or ($mode -cne 'apply' -and $mode -cne 'check')) { exit 2 }
  if (-not [IO.Path]::IsPathRooted($path) -or [IO.Path]::GetFileName($path) -cnotmatch '\Anrpt-request-[0-9a-f]{32}\.json\z') { exit 2 }
  $bytes = [IO.File]::ReadAllBytes($path)
  if ($bytes.Length -gt 65536) { exit 2 }
  $hash = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
  if ($hash -cne $expected) { exit 2 }
  $request = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($bytes))
  if ([string]$request.version -cne '2') { exit 2 }
  $legacy = $request.resetLegacyDns
  if ($legacy -isnot [bool]) { exit 2 }
  if ($null -eq $request.PSObject.Properties['domains']) { exit 2 }
  $domains = New-Object Collections.Generic.List[string]
  foreach ($d in @($request.domains)) {
    if ($d -isnot [string] -or $d.Length -gt 253 -or $d -cnotmatch '\A([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\z' -or $d -cmatch '\.[0-9]+\z' -or $domains.Contains($d)) { exit 2 }
    $domains.Add($d)
  }
  if ($domains.Count -gt 128) { exit 2 }
  if ($mode -ceq 'check') { exit 0 }
  $changing = $true
  if ($legacy) {
    $netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
    foreach ($e in @(Get-DnsClientServerAddress -ErrorAction SilentlyContinue)) {
      $list = @($e.ServerAddresses) -join ','
      $stack = $null
      if ([int]$e.AddressFamily -eq 2 -and $list -ceq '127.0.0.1,1.1.1.1') { $stack = 'ipv4' }
      if ([int]$e.AddressFamily -eq 23 -and $list -ceq '::1,2606:4700:4700::1111') { $stack = 'ipv6' }
      if ($null -ne $stack) { & $netsh interface $stack set dnsservers ('name=' + [int]$e.InterfaceIndex) source=dhcp | Out-Null }
    }
  }
  Remove-OurRules
  $wanted = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  for ($i = 0; $i -lt $domains.Count; $i += $perRule) {
    $chunk = $domains.GetRange($i, [Math]::Min($perRule, $domains.Count - $i))
    $dotted = [string[]]@($chunk | ForEach-Object { '.' + $_ })
    $exact = [string[]]$chunk.ToArray()
    Add-DnsClientNrptRule -Namespace $dotted -NameServers $server -DisplayName $tag -Comment $comment
    Add-DnsClientNrptRule -Namespace $exact -NameServers $server -DisplayName $tag -Comment $comment
    foreach ($n in $dotted) { [void]$wanted.Add($n) }
    foreach ($n in $exact) { [void]$wanted.Add($n) }
  }
  $ok = $true
  $count = 0
  foreach ($rule in @(Get-DnsClientNrptRule)) {
    if ([string]$rule.DisplayName -cne $tag) { continue }
    $servers = @($rule.NameServers)
    if ($servers.Count -ne 1 -or [string]$servers[0] -cne $server) { $ok = $false }
    foreach ($n in @($rule.Namespace)) { $count++; if (-not $wanted.Contains([string]$n)) { $ok = $false } }
  }
  if ($count -ne $wanted.Count) { $ok = $false }
  if (-not $ok) {
    try { Remove-OurRules } catch { }
    Clear-Resolver
    exit 3
  }
  Clear-Resolver
  exit 0
} catch {
  if ($changing) {
    try { Remove-OurRules } catch { }
    try { Clear-Resolver } catch { }
  }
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

/** The elevated command line's arguments, as ShellExecute receives them (for the length budget). */
export function elevatedArgumentsFor(path: string, sha256: string, mode: "apply" | "check"): string {
  // The path travels base64-encoded: -EncodedArguments mangles backslashes otherwise.
  return encodeArguments([Buffer.from(path, "utf8").toString("base64"), sha256, mode]);
}

/** The JSON the elevated script reads. Throws on anything it would reject. */
export function buildNrptRequest(request: NrptApplyRequest): string {
  const domains = checkRuleDomains(request.domains);
  if (domains.length !== request.domains.length) throw new NrptError("Duplicate domain in the rule set", "invalid");
  return JSON.stringify({ version: 2, domains, resetLegacyDns: request.resetLegacyDns });
}

/** PowerShell 5.1 may unwrap a one-element list (or drop an empty one); accept every shape. */
function asList(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? (value as unknown[]) : [value];
}

const tableSchema = z.object({
  rules: z.preprocess(
    asList,
    z.array(
      z.object({
        id: z.string(),
        namespaces: z.preprocess(asList, z.array(z.string())),
        nameServers: z.preprocess(asList, z.array(z.string())),
        displayName: z.string(),
        comment: z.string(),
      }),
    ),
  ),
  policyRulesPresent: z.boolean(),
  legacyAdapterDns: z.boolean(),
});

/** Parses the base64(UTF-8 JSON) the read script prints. */
export function parseNrptOutput(stdout: string): NrptTable {
  const json = Buffer.from(stdout.trim(), "base64").toString("utf8");
  return tableSchema.parse(JSON.parse(json));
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
          const message = error.killed ? "PowerShell timed out" : `PowerShell failed: ${error.message}`;
          reject(new NrptError(message, "failed"));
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

export interface WindowsNrptBackendOptions {
  /** Where the short-lived request file is written (the app's userData directory). */
  workDir: string;
  readTimeoutMs?: number;
  /** Includes the time the user spends on the administrator prompt. */
  applyTimeoutMs?: number;
}

export class WindowsNrptBackend implements NrptBackend {
  readonly #workDir: string;
  readonly #readTimeoutMs: number;
  readonly #applyTimeoutMs: number;

  constructor(options: WindowsNrptBackendOptions) {
    this.#workDir = options.workDir;
    this.#readTimeoutMs = options.readTimeoutMs ?? 30_000;
    this.#applyTimeoutMs = options.applyTimeoutMs ?? 180_000;
  }

  async read(): Promise<NrptTable> {
    const result = await runEncoded(ENCODED_READ_SCRIPT, [], {}, this.#readTimeoutMs);
    if (result.code !== 0) throw new NrptError(`Reading the rule table failed: ${result.stderr.trim()}`, "failed");
    return parseNrptOutput(result.stdout);
  }

  async apply(request: NrptApplyRequest): Promise<void> {
    const body = Buffer.from(buildNrptRequest(request), "utf8");
    const sha256 = createHash("sha256").update(body).digest("hex");
    await mkdir(this.#workDir, { recursive: true });
    const path = join(this.#workDir, `nrpt-request-${randomBytes(16).toString("hex")}.json`);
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
          throw new NrptError("The elevated helper rejected the request", "failed");
        case ELEVATED_EXIT.applyFailed:
          throw new NrptError("Windows did not keep the rules (they were removed again)", "not-applied");
        default:
          throw new NrptError(
            `The elevated helper failed (exit ${String(result.code)}) ${result.stderr.trim()}`,
            "failed",
          );
      }
    } finally {
      await rm(path, { force: true });
    }
  }
}

/** The production wiring (the app and the uninstaller's --restore-network run). */
export function createWindowsNrptController(userData: string, log?: LogFn): NrptController {
  return new NrptController(
    new WindowsNrptBackend({ workDir: userData }),
    new JsonFileNrptStateStore(join(userData, NRPT_STATE_FILE)),
    { log, legacy: new LegacyDnsStateFile(join(userData, LEGACY_DNS_STATE_FILE)) },
  );
}
