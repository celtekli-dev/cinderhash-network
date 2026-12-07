import { spawn } from "node:child_process";
import { basename, dirname, isAbsolute, join, parse } from "node:path";
import { encodePowerShell } from "./engine/windows-proxy-backend";

/**
 * Runs after the app has exited: waits for our process to end, deletes the
 * app data folder, then (installed builds) starts the NSIS uninstaller.
 * Paths travel in environment variables; the script itself is constant.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$target = $env:CINDERHASH_TARGET
$waitPid = [int]$env:CINDERHASH_WAIT_PID
$uninstaller = $env:CINDERHASH_UNINSTALLER
Wait-Process -Id $waitPid -Timeout 30
Start-Sleep -Milliseconds 500
for ($i = 0; $i -lt 20; $i++) {
  if (-not (Test-Path -LiteralPath $target)) { break }
  Remove-Item -LiteralPath $target -Recurse -Force
  if (-not (Test-Path -LiteralPath $target)) { break }
  Start-Sleep -Milliseconds 500
}
if ($uninstaller -and (Test-Path -LiteralPath $uninstaller)) { Start-Process -FilePath $uninstaller }
`;

/** Guards against ever deleting something that is not our own data folder. */
export function isSafeDataDir(dir: string): boolean {
  if (!isAbsolute(dir)) return false;
  const { root } = parse(dir);
  if (dir === root || dir.length < root.length + 4) return false;
  return /cinderhash/i.test(basename(dir));
}

export function uninstallerPath(execPath: string, productName: string): string {
  // electron-builder names it "Uninstall ${productName}.exe" next to the app exe.
  return join(dirname(execPath), `Uninstall ${productName}.exe`);
}

export function scheduleDataRemoval(options: { dataDir: string; waitPid: number; uninstaller: string | null }): void {
  if (!isSafeDataDir(options.dataDir)) throw new Error("Refusing to delete an unexpected directory");
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encodePowerShell(SCRIPT),
    ],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        CINDERHASH_TARGET: options.dataDir,
        CINDERHASH_WAIT_PID: String(options.waitPid),
        CINDERHASH_UNINSTALLER: options.uninstaller ?? "",
      },
    },
  );
  child.unref();
}
