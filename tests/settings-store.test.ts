import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/ipc";
import { parseStoredSettings, settingsPatchSchema } from "../src/main/settings-store";

describe("settings: system-wide mode", () => {
  it("adds defaults to settings files written before system-wide mode existed", () => {
    const { systemWide: _omit, ...old } = DEFAULT_SETTINGS;
    expect(parseStoredSettings({ ...old, profile: "light" })).toMatchObject({
      profile: "light",
      systemWide: DEFAULT_SETTINGS.systemWide,
    });
  });

  it("keeps the valid part of a damaged stored domain list", () => {
    const parsed = parseStoredSettings({
      ...DEFAULT_SETTINGS,
      systemWide: {
        enabled: true,
        presets: { discord: false, roblox: "yes" },
        customDomains: ["example-game.net", "localhost", 42, "example-game.net", "1.2.3.4", "cdn.example-game.net"],
      },
    });
    expect(parsed.systemWide).toEqual({
      enabled: true,
      presets: { discord: false, roblox: true },
      customDomains: ["example-game.net", "cdn.example-game.net"],
    });
  });

  it("accepts only normalized, unique, bounded custom domains from the renderer", () => {
    const base = DEFAULT_SETTINGS.systemWide;
    const ok = (customDomains: string[]) =>
      settingsPatchSchema.safeParse({ systemWide: { ...base, customDomains } }).success;
    expect(ok(["epicgames.com", "steamcontent.com"])).toBe(true);
    expect(ok(["Epicgames.com"])).toBe(false);
    expect(ok(["https://epicgames.com/"])).toBe(false);
    expect(ok(["localhost"])).toBe(false);
    expect(ok(["router.lan"])).toBe(false);
    expect(ok(["10.0.0.1"])).toBe(false);
    expect(ok(["epicgames.com", "epicgames.com"])).toBe(false);
    expect(ok(Array.from({ length: 101 }, (_, i) => `site${String(i)}.com`))).toBe(false);
    expect(settingsPatchSchema.safeParse({ systemWide: { ...base, extra: 1 } }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ systemWide: { ...base, presets: { discord: true } } }).success).toBe(false);
  });
});

describe("settings: window at startup", () => {
  it("defaults to staying in the tray, also for settings files from before the option", () => {
    const { openWindowAtStartup: _omit, ...old } = DEFAULT_SETTINGS;
    expect(DEFAULT_SETTINGS.openWindowAtStartup).toBe(false);
    expect(parseStoredSettings({ ...old, launchAtStartup: true })).toMatchObject({
      launchAtStartup: true,
      openWindowAtStartup: false,
    });
    expect(parseStoredSettings({ ...DEFAULT_SETTINGS, openWindowAtStartup: "yes" }).openWindowAtStartup).toBe(false);
  });

  it("accepts only a boolean from the renderer", () => {
    expect(settingsPatchSchema.safeParse({ openWindowAtStartup: true }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ openWindowAtStartup: "true" }).success).toBe(false);
  });
});

describe("settings: restarting a stuck Discord", () => {
  it("is on by default, also for settings files from before the option", () => {
    const { restartStuckDiscord: _omit, ...old } = DEFAULT_SETTINGS;
    expect(DEFAULT_SETTINGS.restartStuckDiscord).toBe(true);
    expect(parseStoredSettings(old).restartStuckDiscord).toBe(true);
    expect(settingsPatchSchema.safeParse({ restartStuckDiscord: false }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ restartStuckDiscord: 0 }).success).toBe(false);
  });
});

describe("settings: automatic updates", () => {
  it("is on by default, also for settings files from before the option", () => {
    const { autoUpdate: _omit, ...old } = DEFAULT_SETTINGS;
    expect(DEFAULT_SETTINGS.autoUpdate).toBe(true);
    expect(parseStoredSettings(old).autoUpdate).toBe(true);
    expect(parseStoredSettings({ ...DEFAULT_SETTINGS, autoUpdate: false }).autoUpdate).toBe(false);
    expect(parseStoredSettings({ ...DEFAULT_SETTINGS, autoUpdate: "no" }).autoUpdate).toBe(true);
  });

  it("accepts only a boolean from the renderer", () => {
    expect(settingsPatchSchema.safeParse({ autoUpdate: false }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ autoUpdate: 0 }).success).toBe(false);
  });
});
