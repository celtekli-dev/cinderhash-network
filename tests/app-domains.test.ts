import { describe, expect, it } from "vitest";
import {
  APP_PRESETS,
  appDomainList,
  hasPendingDomains,
  isCoveredBy,
  isValidAppDomain,
  MAX_CUSTOM_DOMAINS,
  normalizeAppDomain,
  sameDomainSet,
  splitRequiredDomains,
} from "@shared/app-domains";
import { DomainMatcher } from "../src/main/engine/domain-matcher";

describe("normalizeAppDomain", () => {
  it("accepts hostnames and normalizes what people paste", () => {
    expect(normalizeAppDomain("Example.COM")).toEqual({ ok: true, domain: "example.com" });
    expect(normalizeAppDomain("  games.example.org.  ")).toEqual({ ok: true, domain: "games.example.org" });
    expect(normalizeAppDomain("https://www.roblox.com/home?x=1")).toEqual({ ok: true, domain: "www.roblox.com" });
    expect(normalizeAppDomain("*.cdn.example.net")).toEqual({ ok: true, domain: "cdn.example.net" });
    expect(normalizeAppDomain("api.example.net:443")).toEqual({ ok: true, domain: "api.example.net" });
    expect(normalizeAppDomain("xn--bcher-kva.example.de")).toEqual({ ok: true, domain: "xn--bcher-kva.example.de" });
  });

  it("refuses IP literals, single labels, local names and garbage", () => {
    expect(normalizeAppDomain("")).toEqual({ ok: false, problem: "empty" });
    expect(normalizeAppDomain("   ")).toEqual({ ok: false, problem: "empty" });
    expect(normalizeAppDomain("1.2.3.4")).toEqual({ ok: false, problem: "ip" });
    expect(normalizeAppDomain("127.0.0.1")).toEqual({ ok: false, problem: "ip" });
    expect(normalizeAppDomain("[::1]")).toEqual({ ok: false, problem: "ip" });
    expect(normalizeAppDomain("2001:db8::1")).toEqual({ ok: false, problem: "ip" });
    expect(normalizeAppDomain("foo.123")).toEqual({ ok: false, problem: "ip" });
    expect(normalizeAppDomain("com")).toEqual({ ok: false, problem: "single-label" });
    expect(normalizeAppDomain("localhost")).toEqual({ ok: false, problem: "single-label" });
    expect(normalizeAppDomain("app.localhost")).toEqual({ ok: false, problem: "local" });
    expect(normalizeAppDomain("printer.local")).toEqual({ ok: false, problem: "local" });
    expect(normalizeAppDomain("router.home.arpa")).toEqual({ ok: false, problem: "local" });
    expect(normalizeAppDomain("1.0.0.127.in-addr.arpa")).toEqual({ ok: false, problem: "local" });
    expect(normalizeAppDomain("bad_name.com")).toEqual({ ok: false, problem: "invalid" });
    expect(normalizeAppDomain("-lead.example.com")).toEqual({ ok: false, problem: "invalid" });
    expect(normalizeAppDomain("a..b.com")).toEqual({ ok: false, problem: "invalid" });
    expect(normalizeAppDomain("user@host.com")).toEqual({ ok: false, problem: "invalid" });
    expect(normalizeAppDomain(`${"a".repeat(64)}.com`)).toEqual({ ok: false, problem: "invalid" });
    expect(normalizeAppDomain(`${"abcdefghi.".repeat(26)}com`)).toEqual({ ok: false, problem: "too-long" });
  });

  it("isValidAppDomain only accepts the normalized form", () => {
    expect(isValidAppDomain("example.com")).toBe(true);
    expect(isValidAppDomain("Example.com")).toBe(false);
    expect(isValidAppDomain("example.com.")).toBe(false);
    expect(isValidAppDomain("localhost")).toBe(false);
  });
});

describe("appDomainList", () => {
  it("combines enabled presets with valid custom domains, deduplicated", () => {
    const list = appDomainList({
      presets: { discord: true, roblox: false },
      customDomains: ["example.org", "discord.com", "Bad Name", "127.0.0.1"],
    });
    expect(list).toEqual([...APP_PRESETS.discord, "example.org"]);
    expect(appDomainList({ presets: { discord: false, roblox: false }, customDomains: [] })).toEqual([]);
    expect(MAX_CUSTOM_DOMAINS).toBe(100);
  });
});

describe("splitRequiredDomains", () => {
  it("always lists every preset, plus valid custom domains", () => {
    const list = splitRequiredDomains(["example.org", "discord.com", "Bad Name"]);
    expect(list).toEqual([...APP_PRESETS.discord, ...APP_PRESETS.roblox, "example.org"]);
    expect(splitRequiredDomains([])).toEqual([...APP_PRESETS.discord, ...APP_PRESETS.roblox]);
  });
});

describe("isCoveredBy", () => {
  it("matches equal names and subdomains on label boundaries only", () => {
    expect(isCoveredBy("discord.com", APP_PRESETS.discord)).toBe(true);
    expect(isCoveredBy("cdn.discordapp.com", APP_PRESETS.discord)).toBe(true);
    expect(isCoveredBy("notdiscord.com", APP_PRESETS.discord)).toBe(false);
    expect(isCoveredBy("example.net", [])).toBe(false);
  });
});

describe("pending list changes", () => {
  const selection = { presets: { discord: false, roblox: true }, customDomains: ["example-game.net"] };

  it("compares domain lists as sets", () => {
    expect(sameDomainSet(["a.com", "b.com"], ["b.com", "a.com", "a.com"])).toBe(true);
    expect(sameDomainSet(["a.com"], ["a.com", "b.com"])).toBe(false);
    expect(sameDomainSet([], [])).toBe(true);
  });

  it("is pending only while the mode is on and the applied rules differ from the list", () => {
    const applied = appDomainList(selection);
    expect(hasPendingDomains(true, [...applied].reverse(), selection)).toBe(false);
    expect(hasPendingDomains(true, ["roblox.com"], selection)).toBe(true);
    expect(hasPendingDomains(true, [], selection)).toBe(true);
    expect(hasPendingDomains(false, [], selection)).toBe(false);
  });
});

describe("DomainMatcher", () => {
  const matcher = new DomainMatcher(["discord.com", "Discord.GG.", "dis.gd"]);

  it("matches the listed names and their subdomains, case-insensitively", () => {
    expect(matcher.match("discord.com")).toBe("discord.com");
    expect(matcher.match("updates.discord.com")).toBe("discord.com");
    expect(matcher.match("GATEWAY.discord.gg.")).toBe("discord.gg");
    expect(matcher.matches("a.b.c.dis.gd")).toBe(true);
    expect(matcher.size).toBe(3);
  });

  it("matches only on label boundaries", () => {
    expect(matcher.matches("notdiscord.com")).toBe(false);
    expect(matcher.matches("discord.com.evil.example")).toBe(false);
    expect(matcher.matches("discordxcom")).toBe(false);
    expect(matcher.matches("com")).toBe(false);
    expect(matcher.matches("")).toBe(false);
  });
});
