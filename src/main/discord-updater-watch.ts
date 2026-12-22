import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { DiscordInstall } from "./discord";
import { DISCORD_SETTINGS_DIRS } from "./discord-update-endpoint";
import { encodePowerShell, powershellPath } from "./engine/windows-proxy-backend";

/**
 * Discord reads its update endpoint (NEW_UPDATE_ENDPOINT) only when it starts.
 * Started before the app wrote the relay URL (at logon both start within
 * seconds of each other), its updater keeps asking the old endpoint (a closed
 * port of an earlier session, or the blocked updates.discord.com) and the
 * update screen retries forever. This module tells, from the start time of
 * Discord's processes and Discord's own updater log, whether a running
 * Discord is stuck like that, so the app can restart it once. A Discord that
 * got past its updater is never touched. Nothing read here is stored or logged.
 */

/** Title of Discord's update window (the splash shown before the main window). */
export const UPDATER_WINDOW_TITLE = "Discord Updater";
/** After the relay URL was written, how long evidence of a stuck updater may still turn up. */
export const UPDATER_WATCH_MS = 60_000;
export const UPDATER_CHECK_INTERVAL_MS = 5_000;
/** Enough for many hours of a stuck updater; the file rotates at about 1 MB. */
const LOG_TAIL_BYTES = 2 * 1024 * 1024;

export interface UpdaterEvent {
  at: number;
  /** "complete": an update run finished; "failed": a command of the updater failed (e.g. its manifest request). */
  kind: "complete" | "failed";
}

export interface UpdaterLog {
  /** Time of the first line read (the file may have been rotated since Discord started); null when none. */
  coversFrom: number | null;
  events: UpdaterEvent[];
}

export interface DiscordProcessInfo {
  startedAt: number;
  /** Title of the process's visible main window ("" when it has none, e.g. hidden in the tray). */
  windowTitle: string;
}

export type UpdaterVerdict =
  | { action: "restart" }
  | { action: "wait" }
  | { action: "leave"; reason: "not-running" | "started-after-write" | "past-updater" | "unknown" | "no-evidence" };

// [2026-12-22 03:23:05.719415 +03:00] INFO [updater_client::install]: Update to latest complete.
const LINE = /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))? ([+-]\d{2}:\d{2})\] (\w+) \[([\w:]+)\]: (.*)$/;
const FAILED_COMMAND = /^Failed \d+: /;

export function parseUpdaterLog(text: string): UpdaterLog {
  let coversFrom: number | null = null;
  const events: UpdaterEvent[] = [];
  for (const raw of text.split("\n")) {
    const match = LINE.exec(raw.trimEnd());
    if (!match) continue;
    const [, date, time, fraction = "", offset, level, module, message = ""] = match;
    const at = Date.parse(`${date}T${time}.${fraction.padEnd(3, "0").slice(0, 3)}${offset}`);
    if (Number.isNaN(at)) continue;
    coversFrom ??= at;
    if (module === "updater_client::install" && message === "Update to latest complete.") {
      events.push({ at, kind: "complete" });
    } else if (level === "ERROR" && module === "updater_client" && FAILED_COMMAND.test(message)) {
      events.push({ at, kind: "failed" });
    }
  }
  return { coversFrom, events };
}

/** Lines of "<start time ISO>|<main window title>", as printed by PROCESS_SCRIPT. */
export function parseProcessList(stdout: string): DiscordProcessInfo[] {
  const processes: DiscordProcessInfo[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trimEnd();
    const bar = line.indexOf("|");
    if (bar === -1) continue;
    const startedAt = Date.parse(line.slice(0, bar));
    if (Number.isNaN(startedAt)) continue;
    processes.push({ startedAt, windowTitle: line.slice(bar + 1) });
  }
  return processes;
}

export function judgeDiscordUpdater(input: {
  processes: readonly DiscordProcessInfo[];
  log: UpdaterLog;
  /** When the relay URL was written to Discord's settings. */
  writtenAt: number;
  now: number;
  watchMs?: number;
}): UpdaterVerdict {
  const { processes, log, writtenAt } = input;
  if (processes.length === 0) return { action: "leave", reason: "not-running" };
  // The main process is the oldest one; its start is when the settings were read.
  const startedAt = Math.min(...processes.map((process) => process.startedAt));
  if (startedAt >= writtenAt) return { action: "leave", reason: "started-after-write" };
  if (processes.some((process) => process.windowTitle !== "" && process.windowTitle !== UPDATER_WINDOW_TITLE)) {
    return { action: "leave", reason: "past-updater" };
  }
  const since = log.events.filter((event) => event.at >= startedAt);
  if (since.some((event) => event.kind === "complete")) return { action: "leave", reason: "past-updater" };
  // Without the update window on screen, only a log reaching back to the start proves no update finished.
  const updaterWindow = processes.some((process) => process.windowTitle === UPDATER_WINDOW_TITLE);
  if (!updaterWindow && (log.coversFrom === null || log.coversFrom > startedAt)) {
    return { action: "leave", reason: "unknown" };
  }
  if (since.some((event) => event.kind === "failed")) return { action: "restart" };
  if (input.now - writtenAt >= (input.watchMs ?? UPDATER_WATCH_MS)) return { action: "leave", reason: "no-evidence" };
  return { action: "wait" };
}

export function updaterLogPath(appData: string, variant: DiscordInstall["variant"]): string {
  return join(appData, DISCORD_SETTINGS_DIRS[variant], "logs", "Discord_updater_rCURRENT.log");
}

/** The end of the updater log (a missing file reads as empty). */
export async function readUpdaterLog(path: string): Promise<UpdaterLog> {
  let handle;
  try {
    handle = await open(path, "r");
  } catch {
    return { coversFrom: null, events: [] };
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    let text = buffer.toString("utf8");
    // Cut into the middle of a line: drop that partial first line.
    if (length < size) text = text.slice(text.indexOf("\n") + 1);
    return parseUpdaterLog(text);
  } finally {
    await handle.close();
  }
}

// Get-Process is fast (no WMI); StartTime and MainWindowTitle of the user's own processes need no rights.
const PROCESS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Get-Process -Name $env:CINDERHASH_DISCORD_PROCESS | ForEach-Object {
  [Console]::Out.WriteLine($_.StartTime.ToUniversalTime().ToString('o') + '|' + $_.MainWindowTitle)
}
`;

/** Start time and window title of each running process of the install (empty when not running). */
export function readDiscordProcesses(install: DiscordInstall, timeoutMs = 15_000): Promise<DiscordProcessInfo[]> {
  const name = install.exeName.replace(/\.exe$/i, "");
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
        encodePowerShell(PROCESS_SCRIPT),
      ],
      { windowsHide: true, timeout: timeoutMs, env: { ...process.env, CINDERHASH_DISCORD_PROCESS: name } },
      (error, stdout) => {
        if (error) reject(new Error(`PowerShell failed: ${error.message}`));
        else resolve(parseProcessList(stdout));
      },
    );
  });
}
