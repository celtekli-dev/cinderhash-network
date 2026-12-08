import { execFile } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import type { InternetSettingsSnapshot, ProxyBackend } from "./system-proxy";

/**
 * Reads/writes the per-user WinINet proxy settings (no admin rights needed).
 * Writing goes through InternetSetOption(INTERNET_OPTION_PER_CONNECTION_OPTION)
 * so the authoritative DefaultConnectionSettings blob and the legacy
 * AutoConfigURL value stay in sync, then broadcasts SETTINGS_CHANGED + REFRESH.
 * The script is static; all data reaches it through environment variables,
 * so nothing user-controlled is ever interpolated into code.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'

function Read-State([bool]$notified) {
  $props = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
  $state = [ordered]@{}
  foreach ($name in @('AutoConfigURL', 'ProxyEnable', 'ProxyServer', 'ProxyOverride')) {
    $value = $null
    if ($props -and ($props.PSObject.Properties.Name -contains $name)) { $value = $props.$name }
    $state[$name] = $value
  }
  $flags = $null
  $conn = Get-ItemProperty -LiteralPath "$key\Connections" -Name DefaultConnectionSettings -ErrorAction SilentlyContinue
  if ($conn -and $conn.DefaultConnectionSettings -and $conn.DefaultConnectionSettings.Length -ge 12) {
    $flags = [BitConverter]::ToInt32([byte[]]$conn.DefaultConnectionSettings, 8)
  }
  $state['ConnectionFlags'] = $flags
  $state['Notified'] = $notified
  $json = ConvertTo-Json -InputObject $state -Compress
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
}

$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace CinderhashNetwork {
  public static class WinInet {
    [StructLayout(LayoutKind.Sequential)]
    private struct OptionList { public int dwSize; public IntPtr pszConnection; public int dwOptionCount; public int dwOptionError; public IntPtr pOptions; }
    [StructLayout(LayoutKind.Explicit)]
    private struct OptionValue { [FieldOffset(0)] public int dwValue; [FieldOffset(0)] public IntPtr pszValue; [FieldOffset(0)] public long ftValue; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Option { public int dwOption; public OptionValue Value; }
    [DllImport("wininet.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool InternetSetOptionW(IntPtr handle, int option, IntPtr buffer, int length);
    [DllImport("wininet.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool InternetQueryOptionW(IntPtr handle, int option, IntPtr buffer, ref int length);
    private const int PER_CONNECTION_OPTION = 75, SETTINGS_CHANGED = 39, REFRESH = 37;
    private const int PER_CONN_FLAGS = 1, PER_CONN_AUTOCONFIG_URL = 4, PER_CONN_FLAGS_UI = 10;
    private const int PROXY_TYPE_DIRECT = 1, PROXY_TYPE_AUTO_PROXY_URL = 4;

    private static int QueryFlags() {
      int[] candidates = new int[] { PER_CONN_FLAGS_UI, PER_CONN_FLAGS };
      int optionSize = Marshal.SizeOf(typeof(Option));
      int listSize = Marshal.SizeOf(typeof(OptionList));
      foreach (int candidate in candidates) {
        IntPtr optionPtr = Marshal.AllocHGlobal(optionSize);
        IntPtr listPtr = Marshal.AllocHGlobal(listSize);
        try {
          Option option = new Option();
          option.dwOption = candidate;
          Marshal.StructureToPtr(option, optionPtr, false);
          OptionList list = new OptionList();
          list.dwSize = listSize; list.pszConnection = IntPtr.Zero; list.dwOptionCount = 1; list.pOptions = optionPtr;
          Marshal.StructureToPtr(list, listPtr, false);
          int size = listSize;
          if (InternetQueryOptionW(IntPtr.Zero, PER_CONNECTION_OPTION, listPtr, ref size)) {
            Option result = (Option)Marshal.PtrToStructure(optionPtr, typeof(Option));
            return result.Value.dwValue;
          }
        } finally {
          Marshal.FreeHGlobal(optionPtr);
          Marshal.FreeHGlobal(listPtr);
        }
      }
      return PROXY_TYPE_DIRECT;
    }

    public static void Apply(string url, bool enable) {
      int flags = QueryFlags();
      if (enable && !String.IsNullOrEmpty(url)) flags |= PROXY_TYPE_AUTO_PROXY_URL; else flags &= ~PROXY_TYPE_AUTO_PROXY_URL;
      if (flags == 0) flags = PROXY_TYPE_DIRECT;
      int optionSize = Marshal.SizeOf(typeof(Option));
      int listSize = Marshal.SizeOf(typeof(OptionList));
      IntPtr options = Marshal.AllocHGlobal(optionSize * 2);
      IntPtr urlPtr = Marshal.StringToHGlobalUni(url == null ? String.Empty : url);
      IntPtr listPtr = Marshal.AllocHGlobal(listSize);
      try {
        Option flagOption = new Option();
        flagOption.dwOption = PER_CONN_FLAGS;
        flagOption.Value.dwValue = flags;
        Option urlOption = new Option();
        urlOption.dwOption = PER_CONN_AUTOCONFIG_URL;
        urlOption.Value.pszValue = urlPtr;
        Marshal.StructureToPtr(flagOption, options, false);
        Marshal.StructureToPtr(urlOption, new IntPtr(options.ToInt64() + optionSize), false);
        OptionList list = new OptionList();
        list.dwSize = listSize; list.pszConnection = IntPtr.Zero; list.dwOptionCount = 2; list.pOptions = options;
        Marshal.StructureToPtr(list, listPtr, false);
        if (!InternetSetOptionW(IntPtr.Zero, PER_CONNECTION_OPTION, listPtr, listSize)) {
          throw new Win32Exception(Marshal.GetLastWin32Error());
        }
      } finally {
        Marshal.FreeHGlobal(options);
        Marshal.FreeHGlobal(urlPtr);
        Marshal.FreeHGlobal(listPtr);
      }
    }

    public static void Notify() {
      InternetSetOptionW(IntPtr.Zero, SETTINGS_CHANGED, IntPtr.Zero, 0);
      InternetSetOptionW(IntPtr.Zero, REFRESH, IntPtr.Zero, 0);
    }
  }
}
'@

try {
  if ($env:CINDERHASH_MODE -eq 'read') {
    Read-State $false
    exit 0
  }
  if ($env:CINDERHASH_MODE -ne 'apply') { throw 'Unknown mode' }
  $url = [string]$env:CINDERHASH_PAC_URL
  $enable = ($env:CINDERHASH_PAC_ENABLE -eq '1')
  $notified = $false
  try {
    Add-Type -TypeDefinition $source -Language CSharp
    [CinderhashNetwork.WinInet]::Apply($url, $enable)
    $notified = $true
  } catch {
    $notified = $false
  }
  # Keep the legacy value in sync (and the only change left if the API call above was not possible).
  if ([string]::IsNullOrEmpty($url)) {
    Remove-ItemProperty -LiteralPath $key -Name AutoConfigURL -ErrorAction SilentlyContinue
  } else {
    Set-ItemProperty -LiteralPath $key -Name AutoConfigURL -Value $url -Type String
  }
  if ($notified) { [CinderhashNetwork.WinInet]::Notify() }
  Read-State $notified
  exit 0
} catch {
  [Console]::Error.Write($_.Exception.Message)
  exit 1
}
`;

const rawStateSchema = z.object({
  AutoConfigURL: z.unknown(),
  ProxyEnable: z.unknown(),
  ProxyServer: z.unknown(),
  ProxyOverride: z.unknown(),
  ConnectionFlags: z.unknown(),
  Notified: z.boolean(),
});

export interface BackendOutput {
  snapshot: InternetSettingsSnapshot;
  notified: boolean;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** Parses the base64(UTF-8 JSON) the script prints. */
export function parseBackendOutput(stdout: string): BackendOutput {
  const json = Buffer.from(stdout.trim(), "base64").toString("utf8");
  const raw = rawStateSchema.parse(JSON.parse(json));
  return {
    snapshot: {
      autoConfigUrl: asString(raw.AutoConfigURL),
      proxyEnable: asInt(raw.ProxyEnable),
      proxyServer: asString(raw.ProxyServer),
      proxyOverride: asString(raw.ProxyOverride),
      connectionFlags: asInt(raw.ConnectionFlags),
    },
    notified: raw.Notified,
  };
}

export function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

export function powershellPath(): string {
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  return join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function runScript(env: Record<string, string>, timeoutMs: number): Promise<string> {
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
        encodePowerShell(SCRIPT),
      ],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`PowerShell failed: ${stderr.trim() || error.message}`));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

export class WindowsProxyBackend implements ProxyBackend {
  readonly #timeoutMs: number;

  constructor(options: { timeoutMs?: number } = {}) {
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  async read(): Promise<InternetSettingsSnapshot> {
    return parseBackendOutput(await runScript({ CINDERHASH_MODE: "read" }, this.#timeoutMs)).snapshot;
  }

  async applyAutoConfig(url: string | null, enabled: boolean): Promise<InternetSettingsSnapshot> {
    const output = parseBackendOutput(
      await runScript(
        { CINDERHASH_MODE: "apply", CINDERHASH_PAC_URL: url ?? "", CINDERHASH_PAC_ENABLE: enabled ? "1" : "0" },
        this.#timeoutMs,
      ),
    );
    // Without the WinINet notification running browsers would not pick the change up reliably.
    if (!output.notified && url !== null && enabled) throw new Error("Could not notify WinINet");
    return output.snapshot;
  }
}
