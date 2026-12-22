import { describe, expect, it } from "vitest";
import {
  judgeDiscordUpdater,
  parseProcessList,
  parseUpdaterLog,
  UPDATER_WINDOW_TITLE,
  type DiscordProcessInfo,
  type UpdaterLog,
} from "../src/main/discord-updater-watch";

const at = (time: string): number => Date.parse(`2026-12-22T${time}+03:00`);

/** Lines shaped like Discord_updater_rCURRENT.log (install ids left out). */
function line(time: string, level: string, module: string, message: string): string {
  return `[2026-12-22 ${time}.123456 +03:00] ${level} [${module}]: ${message}`;
}
const started = (time: string) =>
  line(time, "INFO", "updater_client", 'Starting updater main thread. Application root: "C:\\\\x"');
const request = (time: string) =>
  line(time, "INFO", "updater_client::api", "Requesting manifest for HostIdentifier { name: APP }, from Url { ... }");
const failed = (time: string, n: number) =>
  line(time, "ERROR", "updater_client", `Failed ${n}: Other(Reqwest(reqwest::Error { kind: Request, url: "x" }))`);
const complete = (time: string) => line(time, "INFO", "updater_client::install", "Update to latest complete.");

describe("parseUpdaterLog", () => {
  it("keeps completions and failed commands with their time, and where the file begins", () => {
    const log = parseUpdaterLog(
      [
        "garbage without a timestamp",
        started("03:23:01"),
        request("03:23:02"),
        failed("03:23:04", 0),
        line("03:23:05", "INFO", "updater_client", "Failed to remove Windows arch transition flag: x"),
        complete("03:23:20"),
        "",
      ].join("\r\n"),
    );
    expect(log.coversFrom).toBe(at("03:23:01.123"));
    expect(log.events).toEqual([
      { at: at("03:23:04.123"), kind: "failed" },
      { at: at("03:23:20.123"), kind: "complete" },
    ]);
  });

  it("returns an empty log for an empty or foreign file", () => {
    expect(parseUpdaterLog("")).toEqual({ coversFrom: null, events: [] });
    expect(parseUpdaterLog("hello\nworld")).toEqual({ coversFrom: null, events: [] });
  });
});

describe("parseProcessList", () => {
  it("reads start time and window title per line", () => {
    expect(
      parseProcessList("2026-12-22T00:23:04.0579529Z|Discord Updater\r\n2026-12-22T00:23:05.2977951Z|\r\nbad\r\n"),
    ).toEqual([
      { startedAt: Date.parse("2026-12-22T00:23:04.057Z"), windowTitle: "Discord Updater" },
      { startedAt: Date.parse("2026-12-22T00:23:05.297Z"), windowTitle: "" },
    ]);
    expect(parseProcessList("2026-12-22T00:23:04Z|a | b")).toEqual([
      { startedAt: Date.parse("2026-12-22T00:23:04Z"), windowTitle: "a | b" },
    ]);
  });
});

describe("judgeDiscordUpdater", () => {
  const discord = (time: string, windowTitle = ""): DiscordProcessInfo => ({ startedAt: at(time), windowTitle });
  const log = (coversFrom: string | null, events: Array<[string, "complete" | "failed"]>): UpdaterLog => ({
    coversFrom: coversFrom === null ? null : at(coversFrom),
    events: events.map(([time, kind]) => ({ at: at(time), kind })),
  });
  const judge = (processes: DiscordProcessInfo[], updaterLog: UpdaterLog, written = "03:23:10", now = "03:23:15") =>
    judgeDiscordUpdater({ processes, log: updaterLog, writtenAt: at(written), now: at(now) });

  it("restarts a Discord that started before the write and keeps failing in its updater", () => {
    expect(judge([discord("03:23:04")], log("02:00:00", [["03:23:06", "failed"]]))).toEqual({ action: "restart" });
    // The update window is on screen: proof enough even when the log was rotated since the start.
    expect(judge([discord("03:23:04", UPDATER_WINDOW_TITLE)], log("03:23:08", [["03:23:09", "failed"]]))).toEqual({
      action: "restart",
    });
  });

  it("never touches a Discord past its updater", () => {
    const past = { action: "leave", reason: "past-updater" };
    // Completed since it started; later failures are hourly checks of a running Discord.
    expect(
      judge(
        [discord("01:00:00")],
        log("00:00:00", [
          ["01:00:02", "complete"],
          ["03:23:06", "failed"],
        ]),
      ),
    ).toEqual(past);
    // A visible main window (any title but the updater's) means the app itself is up.
    expect(judge([discord("03:23:04", "Discord")], log("02:00:00", [["03:23:06", "failed"]]))).toEqual(past);
  });

  it("leaves Discord alone when it is not running or started after the write", () => {
    expect(judge([], log("02:00:00", [["03:23:06", "failed"]]))).toEqual({ action: "leave", reason: "not-running" });
    expect(judge([discord("03:23:11")], log("02:00:00", [["03:23:12", "failed"]]))).toEqual({
      action: "leave",
      reason: "started-after-write",
    });
  });

  it("uses the oldest process (the main one) as the start", () => {
    expect(judge([discord("03:23:12"), discord("03:23:04")], log("02:00:00", [["03:23:06", "failed"]]))).toEqual({
      action: "restart",
    });
  });

  it("does not guess when the log does not reach back to the start", () => {
    // Rotated since Discord started (no completion visible) and no update window: unknown, left alone.
    expect(judge([discord("01:00:00")], log("03:00:00", [["03:23:06", "failed"]]))).toEqual({
      action: "leave",
      reason: "unknown",
    });
    expect(judge([discord("01:00:00")], log(null, []))).toEqual({ action: "leave", reason: "unknown" });
  });

  it("waits for evidence, but not forever", () => {
    expect(judge([discord("03:23:04")], log("02:00:00", []))).toEqual({ action: "wait" });
    expect(judge([discord("03:23:04")], log("02:00:00", []), "03:23:10", "03:24:11")).toEqual({
      action: "leave",
      reason: "no-evidence",
    });
  });
});
