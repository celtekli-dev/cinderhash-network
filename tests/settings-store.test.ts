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
