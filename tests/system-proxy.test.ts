import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonFileStateStore, PROXY_TYPE_AUTO_PROXY_URL, SystemProxyController } from "../src/main/engine/system-proxy";
import { FakeProxyBackend, MemoryStateStore } from "./helpers/fake-registry";

const OUR_PAC = "http://127.0.0.1:18964/proxy.pac";

describe("SystemProxyController", () => {
  it("saves the snapshot before touching the registry, then sets our PAC", async () => {
    const backend = new FakeProxyBackend();
    const store = new MemoryStateStore();
    backend.onApply = () => expect(store.saved).not.toBeNull();
    const controller = new SystemProxyController(backend, store);
    await controller.enable(OUR_PAC);
    expect(backend.state.autoConfigUrl).toBe(OUR_PAC);
    expect((backend.state.connectionFlags ?? 0) & PROXY_TYPE_AUTO_PROXY_URL).toBeTruthy();
    expect(store.saved?.snapshot.autoConfigUrl).toBeNull();
  });

  it("restores an absent AutoConfigURL exactly (value and flag)", async () => {
    const backend = new FakeProxyBackend({ autoConfigUrl: null, connectionFlags: 0x9 });
    const before = await backend.read();
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    await controller.enable(OUR_PAC);
    expect(await controller.restore()).toBe(true);
    expect(await backend.read()).toEqual(before);
  });

  it("restores the user's own previous PAC exactly", async () => {
    const userPac = "http://wpad.corp.example/proxy.pac";
    const backend = new FakeProxyBackend({
      autoConfigUrl: userPac,
      connectionFlags: 0x5,
      proxyEnable: 1,
      proxyServer: "corp:8080",
    });
    const before = await backend.read();
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    await controller.enable(OUR_PAC);
    expect(backend.state.autoConfigUrl).toBe(OUR_PAC);
    await controller.restore();
    expect(await backend.read()).toEqual(before);
  });

  it("restores a remembered-but-disabled PAC URL with its flag still off", async () => {
    const backend = new FakeProxyBackend({ autoConfigUrl: "http://old.example/p.pac", connectionFlags: 0x1 });
    const before = await backend.read();
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    await controller.enable(OUR_PAC);
    await controller.restore();
    expect(await backend.read()).toEqual(before);
  });

  it("never overwrites a PAC that someone else set while we were connected", async () => {
    const backend = new FakeProxyBackend();
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    await controller.enable(OUR_PAC);
    backend.state.autoConfigUrl = "http://other-vpn.example/p.pac";
    expect(await controller.restore()).toBe(true);
    expect(backend.state.autoConfigUrl).toBe("http://other-vpn.example/p.pac");
  });

  it("is a no-op when nothing was changed", async () => {
    const backend = new FakeProxyBackend();
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    expect(await controller.restore()).toBe(false);
    expect(backend.applyCalls).toHaveLength(0);
  });

  it("recovers a crashed session from the snapshot on the next start", async () => {
    const backend = new FakeProxyBackend();
    const store = new MemoryStateStore();
    await new SystemProxyController(backend, store).enable(OUR_PAC);
    // Process "crashes" here: a fresh controller starts with the same store.
    const next = new SystemProxyController(backend, store);
    expect(await next.recoverStale()).toBe(true);
    expect(backend.state.autoConfigUrl).toBeNull();
    expect(await next.recoverStale()).toBe(false);
  });

  it("never snapshots its own leftover PAC as the original value", async () => {
    const backend = new FakeProxyBackend({ autoConfigUrl: "http://127.0.0.1:40000/proxy.pac", connectionFlags: 0xd });
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    await controller.enable(OUR_PAC);
    await controller.restore();
    expect(backend.state.autoConfigUrl).toBeNull();
    expect((backend.state.connectionFlags ?? 0) & PROXY_TYPE_AUTO_PROXY_URL).toBe(0);
  });

  it("fails loudly when the change does not take effect, keeping the snapshot for restore", async () => {
    const backend = new FakeProxyBackend();
    backend.ignoreWrites = true;
    const store = new MemoryStateStore();
    const controller = new SystemProxyController(backend, store);
    await expect(controller.enable(OUR_PAC)).rejects.toThrow();
    expect(store.saved).not.toBeNull();
    backend.ignoreWrites = false;
    await controller.restore();
    expect(store.saved).toBeNull();
  });

  describe("repair", () => {
    it("restores from a snapshot when one exists", async () => {
      const backend = new FakeProxyBackend();
      const store = new MemoryStateStore();
      const controller = new SystemProxyController(backend, store);
      await controller.enable(OUR_PAC);
      expect(await controller.repair()).toBe("restored");
      expect(backend.state.autoConfigUrl).toBeNull();
    });

    it("removes only a dangling pointer to our own loopback PAC", async () => {
      const backend = new FakeProxyBackend({ autoConfigUrl: "http://127.0.0.1:51234/proxy.pac", connectionFlags: 0xd });
      const controller = new SystemProxyController(backend, new MemoryStateStore());
      expect(await controller.repair()).toBe("cleaned");
      expect(backend.state.autoConfigUrl).toBeNull();
    });

    it("leaves foreign settings alone", async () => {
      const backend = new FakeProxyBackend({ autoConfigUrl: "http://wpad.example/proxy.pac", connectionFlags: 0x5 });
      const controller = new SystemProxyController(backend, new MemoryStateStore());
      expect(await controller.repair()).toBe("nothing");
      expect(backend.applyCalls).toHaveLength(0);
    });

    it("cleans up our PAC even if the snapshot file is corrupted", async () => {
      const backend = new FakeProxyBackend({ autoConfigUrl: OUR_PAC, connectionFlags: 0xd });
      const store = new MemoryStateStore();
      store.corrupt = true;
      const controller = new SystemProxyController(backend, store);
      expect(await controller.repair()).toBe("restored");
      expect(backend.state.autoConfigUrl).toBeNull();
    });
  });

  it("serializes concurrent enable/restore calls", async () => {
    const backend = new FakeProxyBackend();
    const controller = new SystemProxyController(backend, new MemoryStateStore());
    await Promise.all([
      controller.enable(OUR_PAC),
      controller.restore(),
      controller.enable(OUR_PAC),
      controller.restore(),
    ]);
    expect(backend.state.autoConfigUrl).toBeNull();
  });
});

describe("JsonFileStateStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cinderhash-state-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips, clears, and rejects garbage", async () => {
    const path = join(dir, "network-state.json");
    const store = new JsonFileStateStore(path);
    expect(await store.load()).toBeNull();
    const state = {
      version: 1 as const,
      pacUrl: OUR_PAC,
      savedAt: 1,
      snapshot: {
        autoConfigUrl: null,
        proxyEnable: 0,
        proxyServer: null,
        proxyOverride: "<local>",
        connectionFlags: 9,
      },
    };
    await store.save(state);
    expect(await store.load()).toEqual(state);
    await store.clear();
    expect(await store.load()).toBeNull();
    await writeFile(path, "{not json");
    await expect(store.load()).rejects.toThrow();
  });

  it("survives a crash between snapshot and restore across controller instances", async () => {
    const path = join(dir, "network-state.json");
    const backend = new FakeProxyBackend({ autoConfigUrl: "http://user.example/a.pac", connectionFlags: 0x5 });
    const before = await backend.read();
    await new SystemProxyController(backend, new JsonFileStateStore(path)).enable(OUR_PAC);
    const recovered = await new SystemProxyController(backend, new JsonFileStateStore(path)).recoverStale();
    expect(recovered).toBe(true);
    expect(await backend.read()).toEqual(before);
  });
});
