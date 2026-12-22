import { describe, expect, it } from "vitest";
import { discordLaunchArgs, findDiscordInstalls } from "../src/main/discord";

describe("discordLaunchArgs", () => {
  const [stable] = findDiscordInstalls("C:\\Users\\u\\AppData\\Local", () => true);

  it("starts Discord plainly, through the proxy, or quietly", () => {
    if (!stable) throw new Error("no install");
    expect(discordLaunchArgs(stable, null)).toEqual(["--processStart", "Discord.exe"]);
    expect(discordLaunchArgs(stable, 18964)).toEqual([
      "--processStart",
      "Discord.exe",
      "--process-start-args",
      "--proxy-server=http://127.0.0.1:18964,direct://",
    ]);
    // Like Discord's own start at logon: Update.exe passes the string on to Discord.
    expect(discordLaunchArgs(stable, null, { startInactive: true })).toEqual([
      "--processStart",
      "Discord.exe",
      "--process-start-args",
      "--start-inactive",
    ]);
    expect(discordLaunchArgs(stable, 18964, { startInactive: true })).toEqual([
      "--processStart",
      "Discord.exe",
      "--process-start-args",
      "--proxy-server=http://127.0.0.1:18964,direct:// --start-inactive",
    ]);
  });

  it("refuses an invalid port", () => {
    if (!stable) throw new Error("no install");
    expect(() => discordLaunchArgs(stable, 0)).toThrow(RangeError);
    expect(() => discordLaunchArgs(stable, 70_000)).toThrow(RangeError);
  });
});
