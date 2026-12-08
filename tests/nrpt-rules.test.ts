import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ElevationDeclinedError,
  JsonFileNrptStateStore,
  LegacyDnsStateFile,
  namespacesFor,
  NrptController,
  NrptError,
  NRPT_NAME_SERVER,
  ourDomains,
} from "../src/main/engine/nrpt-rules";
import { FakeNrptBackend, MemoryLegacyFile, MemoryNrptStateStore } from "./helpers/fake-nrpt-backend";

function setup() {
  const backend = new FakeNrptBackend();
  const store = new MemoryNrptStateStore();
  const legacy = new MemoryLegacyFile();
  const logs: string[] = [];
  const controller = new NrptController(backend, store, {
    legacy,
    log: (_level, code, detail) => logs.push(detail ? `${code}:${detail}` : code),
  });
  return { backend, store, legacy, logs, controller };
}

const sorted = (values: readonly string[]): string[] => [...values].sort();

describe("NrptController install", () => {
  it("adds rules that send exactly the listed names (and their subdomains) to 127.0.0.1", async () => {
    const { backend, store, logs, controller } = setup();
    expect(await controller.apply(["discord.com", "roblox.com"])).toEqual(["discord.com", "roblox.com"]);
    expect(backend.applyCalls).toEqual([{ domains: ["discord.com", "roblox.com"], resetLegacyDns: false }]);
    const ours = backend.ourRules();
    expect(sorted(ours.flatMap((rule) => rule.namespaces))).toEqual(
      sorted([".discord.com", "discord.com", ".roblox.com", "roblox.com"]),
    );
    expect(ours.every((rule) => rule.nameServers.join() === NRPT_NAME_SERVER)).toBe(true);
    expect(store.state?.domains).toEqual(["discord.com", "roblox.com"]);
    expect(logs).toEqual(["NAME_RULES_SET:2"]);
  });

  it("does not prompt again when the rules already match (order ignored)", async () => {
    const { backend, controller } = setup();
    await controller.apply(["discord.com", "roblox.com"]);
    await controller.apply(["roblox.com", "discord.com", "discord.com"]);
    expect(backend.applyCalls).toHaveLength(1);
  });

  it("an empty list with nothing installed needs no prompt", async () => {
    const { backend, store, controller } = setup();
    expect(await controller.apply([])).toEqual([]);
    expect(backend.applyCalls).toHaveLength(0);
    expect(store.state).toBeNull();
  });

  it("rejects invalid domains before touching Windows", async () => {
    const { backend, controller } = setup();
    await expect(controller.apply(["localhost"])).rejects.toMatchObject({ reason: "invalid" });
    await expect(controller.apply(["Discord.com"])).rejects.toBeInstanceOf(NrptError);
    const tooMany = Array.from({ length: 129 }, (_, i) => `game${String(i)}.com`);
    await expect(controller.apply(tooMany)).rejects.toMatchObject({ reason: "invalid" });
    expect(backend.reads).toBe(0);
    expect(backend.applyCalls).toHaveLength(0);
  });

  it("refuses without a prompt when Group Policy rules would override local ones", async () => {
    const { backend, store, controller } = setup();
    backend.policyRulesPresent = true;
    await expect(controller.apply(["discord.com"])).rejects.toMatchObject({ reason: "group-policy" });
    expect(backend.applyCalls).toHaveLength(0);
    expect(store.state).toBeNull();
  });

  it("fails when Windows reports a different rule set afterwards, keeping the journal for later", async () => {
    const { backend, store, controller } = setup();
    backend.ignoreWrites = true;
    await expect(controller.apply(["discord.com"])).rejects.toMatchObject({ reason: "not-applied" });
    expect(store.state?.domains).toEqual(["discord.com"]);
    expect(await controller.hasState()).toBe(true);
  });
});

describe("NrptController pending list changes", () => {
  it("rewrites the rule set for the new list in one prompt", async () => {
    const { backend, store, controller } = setup();
    await controller.apply(["discord.com", "roblox.com"]);
    await controller.apply(["discord.com", "example-game.net"]);
    expect(backend.applyCalls).toHaveLength(2);
    expect(ourDomains(backend.table())?.sort()).toEqual(["discord.com", "example-game.net"]);
    expect(store.state?.domains).toEqual(["discord.com", "example-game.net"]);
  });

  it("an empty list removes the rules", async () => {
    const { backend, store, logs, controller } = setup();
    await controller.apply(["discord.com"]);
    await controller.apply([]);
    expect(backend.ourRules()).toEqual([]);
    expect(store.state).toBeNull();
    expect(logs).toEqual(["NAME_RULES_SET:1", "NAME_RULES_REMOVED"]);
  });

  it("repairs a partial rule set (only the dotted form left)", async () => {
    const { backend, controller } = setup();
    await controller.apply(["discord.com"]);
    backend.rules = backend.rules.filter((rule) => rule.namespaces.every((ns) => ns.startsWith(".")));
    await controller.apply(["discord.com"]);
    expect(backend.applyCalls).toHaveLength(2);
    expect(sorted(backend.ourRules().flatMap((rule) => rule.namespaces))).toEqual(
      namespacesFor(["discord.com"]).sort(),
    );
  });
});

describe("NrptController remove", () => {
  it("removes only rules tagged as ours", async () => {
    const { backend, store, logs, controller } = setup();
    backend.addForeignRule([".corp.example"], "Corp VPN");
    backend.addForeignRule([".discord.com"], "CinderhashNetworkCopy");
    backend.addForeignRule(["printer.lan"]);
    await controller.apply(["discord.com"]);
    expect(await controller.remove()).toBe("removed");
    expect(backend.rules.map((rule) => rule.displayName)).toEqual(["Corp VPN", "CinderhashNetworkCopy", ""]);
    expect(store.state).toBeNull();
    expect(logs).toContain("NAME_RULES_REMOVED");
  });

  it("returns 'nothing' without a prompt when none of ours exist", async () => {
    const { backend, controller } = setup();
    backend.addForeignRule([".corp.example"], "Corp VPN");
    expect(await controller.remove()).toBe("nothing");
    expect(backend.applyCalls).toHaveLength(0);
  });

  it("still removes ours when Group Policy rules exist", async () => {
    const { backend, controller } = setup();
    await controller.apply(["discord.com"]);
    backend.policyRulesPresent = true;
    expect(await controller.remove()).toBe("removed");
    expect(backend.ourRules()).toEqual([]);
  });
});

describe("NrptController declined elevation", () => {
  it("leaves nothing changed when enabling is declined", async () => {
    const { backend, store, controller } = setup();
    backend.declineElevation = true;
    await expect(controller.apply(["discord.com"])).rejects.toBeInstanceOf(ElevationDeclinedError);
    expect(backend.rules).toEqual([]);
    expect(store.state).toBeNull();
  });

  it("keeps the installed rules and journal when a list change or removal is declined", async () => {
    const { backend, store, controller } = setup();
    await controller.apply(["discord.com"]);
    const before = structuredClone(backend.rules);
    backend.declineElevation = true;
    await expect(controller.apply(["roblox.com"])).rejects.toBeInstanceOf(ElevationDeclinedError);
    await expect(controller.remove()).rejects.toBeInstanceOf(ElevationDeclinedError);
    expect(backend.rules).toEqual(before);
    expect(store.state?.domains).toEqual(["discord.com"]);
  });
});

describe("NrptController stale-state recovery", () => {
  it("finds rules left without a journal (crash, reset settings) and records them", async () => {
    const { backend, store, controller } = setup();
    await controller.apply(["discord.com"]);
    store.state = null;
    expect(await controller.hasState()).toBe(false);
    expect(await controller.installed()).toEqual(["discord.com"]);
    expect((await store.load())?.domains).toEqual(["discord.com"]);
    expect(backend.applyCalls).toHaveLength(1);
  });

  it("drops a journal whose rules are gone, and treats a corrupt journal as 'maybe installed'", async () => {
    const { store, controller } = setup();
    store.corrupt = true;
    expect(await controller.hasState()).toBe(true);
    expect(await controller.installed()).toBeNull();
    expect(store.state).toBeNull();
    expect(await controller.hasState()).toBe(false);
  });

  it("removes rules left by a crashed session in one prompt", async () => {
    const { backend, controller } = setup();
    await controller.apply(["discord.com"]);
    const fresh = new NrptController(backend, new MemoryNrptStateStore());
    expect(await fresh.remove()).toBe("removed");
    expect(backend.ourRules()).toEqual([]);
  });
});

describe("NrptController migration from the adapter-DNS design", () => {
  it("resets the old adapter DNS in the same elevated step, then forgets the old snapshot", async () => {
    const { backend, legacy, controller } = setup();
    legacy.present = true;
    backend.legacyAdapterDns = true;
    await controller.apply(["discord.com"]);
    expect(backend.applyCalls).toEqual([{ domains: ["discord.com"], resetLegacyDns: true }]);
    expect(legacy.present).toBe(false);
    expect(backend.legacyAdapterDns).toBe(false);
  });

  it("deletes the old snapshot without a prompt when no adapter still has the old servers", async () => {
    const { backend, legacy, controller } = setup();
    legacy.present = true;
    expect(await controller.hasState()).toBe(true);
    expect(await controller.installed()).toBeNull();
    expect(legacy.present).toBe(false);
    expect(backend.applyCalls).toHaveLength(0);
  });

  it("repair with only the old change left prompts once and removes it", async () => {
    const { backend, legacy, controller } = setup();
    legacy.present = true;
    backend.legacyAdapterDns = true;
    expect(await controller.remove()).toBe("removed");
    expect(backend.applyCalls).toEqual([{ domains: [], resetLegacyDns: true }]);
    expect(legacy.present).toBe(false);
  });

  it("ignores the old servers when there is no old snapshot (could be the user's own setup)", async () => {
    const { backend, controller } = setup();
    backend.legacyAdapterDns = true;
    expect(await controller.remove()).toBe("nothing");
    expect(backend.applyCalls).toHaveLength(0);
  });
});

describe("state files", () => {
  it("JsonFileNrptStateStore round-trips, clears, and throws on a corrupt file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cinderhash-nrpt-"));
    try {
      const path = join(dir, "nested", "rules.json");
      const store = new JsonFileNrptStateStore(path);
      expect(await store.load()).toBeNull();
      await store.save({ version: 2, domains: ["discord.com"], savedAt: 1 });
      expect(await store.load()).toEqual({ version: 2, domains: ["discord.com"], savedAt: 1 });
      await writeFile(path, "{", "utf8");
      await expect(store.load()).rejects.toThrow();
      await store.clear();
      expect(await store.load()).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("LegacyDnsStateFile only reports and deletes the old file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cinderhash-legacy-"));
    try {
      const path = join(dir, "system-dns-state.json");
      const legacy = new LegacyDnsStateFile(path);
      expect(await legacy.exists()).toBe(false);
      await writeFile(path, "{}", "utf8");
      expect(await legacy.exists()).toBe(true);
      await legacy.remove();
      expect(await legacy.exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
