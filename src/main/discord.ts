import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface DiscordInstall {
  variant: "stable" | "ptb" | "canary";
  updateExe: string;
  exeName: string;
}

const VARIANTS: ReadonlyArray<{ variant: DiscordInstall["variant"]; dir: string; exeName: string }> = [
  { variant: "stable", dir: "Discord", exeName: "Discord.exe" },
  { variant: "ptb", dir: "DiscordPTB", exeName: "DiscordPTB.exe" },
  { variant: "canary", dir: "DiscordCanary", exeName: "DiscordCanary.exe" },
];

export function findDiscordInstalls(
  localAppData: string | undefined = process.env.LOCALAPPDATA,
  exists: (path: string) => boolean = existsSync,
): DiscordInstall[] {
  if (!localAppData) return [];
  return VARIANTS.flatMap(({ variant, dir, exeName }) => {
    const updateExe = join(localAppData, dir, "Update.exe");
    return exists(updateExe) ? [{ variant, updateExe, exeName }] : [];
  });
}

/**
 * Squirrel launcher arguments. ",direct://" makes Chromium fall back to a
 * direct connection when our proxy is gone, so Discord keeps working after
 * the user disconnects or quits. port null = a plain start (system-wide mode:
 * the local DNS server already routes every Discord process, updater included).
 * startInactive: open without taking the focus, like Discord's own start at logon.
 */
export function discordLaunchArgs(
  install: DiscordInstall,
  port: number | null,
  options: { startInactive?: boolean } = {},
): string[] {
  const discordArgs: string[] = [];
  if (port !== null) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError("Invalid port");
    discordArgs.push(`--proxy-server=http://127.0.0.1:${port},direct://`);
  }
  if (options.startInactive) discordArgs.push("--start-inactive");
  const args = ["--processStart", install.exeName];
  // Update.exe passes this one string on to Discord.
  if (discordArgs.length > 0) args.push("--process-start-args", discordArgs.join(" "));
  return args;
}

function systemTool(name: string): string {
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  return join(systemRoot, "System32", name);
}

function killProcess(exeName: string): Promise<void> {
  return new Promise((resolve) => {
    // Discord hides to the tray on WM_CLOSE, so a forced kill is the only way to restart it.
    execFile(systemTool("taskkill.exe"), ["/F", "/T", "/IM", exeName], { windowsHide: true, timeout: 10_000 }, () =>
      resolve(),
    );
  });
}

/** Closes the running client and starts it again, routed through the local proxy unless port is null. */
export async function relaunchDiscord(
  install: DiscordInstall,
  port: number | null,
  options: { startInactive?: boolean } = {},
): Promise<void> {
  const args = discordLaunchArgs(install, port, options);
  await killProcess(install.exeName);
  await sleep(1500);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(install.updateExe, args, { detached: true, stdio: "ignore", windowsHide: false });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
