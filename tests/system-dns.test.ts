import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ElevationDeclinedError,
  JsonFileDnsStateStore,
  NoNetworkAdapterError,
  SYSTEM_WIDE_DNS,
  SystemDnsController,
  SystemDnsError,
  type AdapterDns,
} from "../src/main/engine/system-dns";
import { FakeDnsBackend, MemoryDnsStateStore } from "./helpers/fake-dns-backend";

const OURS_V4 = [...SYSTEM_WIDE_DNS.ipv4];
const OURS_V6 = [...SYSTEM_WIDE_DNS.ipv6];

const WIFI = "{0FC8244E-AA66-4FD5-985A-DF0A00DEBB26}";
const ETHERNET = "{1846B5C5-F299-45D5-9E21-A6B15587BFA7}";
const UNPLUGGED = "{9A1C77D0-0000-4000-8000-000000000003}";

/** Wi-Fi on DHCP (both families), Ethernet static v4 + v6 off, a disconnected adapter. */
function machine(): AdapterDns[] {
  return [
    { guid: WIFI, index: 5, connected: true, ipv4: [], ipv6: [] },
    { guid: ETHERNET, index: 6, connected: true, ipv4: ["9.9.9.9", "149.112.112.112"], ipv6: null },
    { guid: UNPLUGGED, index: 7, connected: false, ipv4: ["8.8.8.8"], ipv6: [] },
  ];
}

function setup(adapters = machine()) {
  const backend = new FakeDnsBackend(adapters);
  const store = new MemoryDnsStateStore();
  const logs: string[] = [];
  const controller = new SystemDnsController(backend, store, (_level, code, detail) => {
    logs.push(detail ? `${code}:${detail}` : code);
  });
  return { backend, store, controller, logs };
}

describe("SystemDnsController.enable", () => {
  it("snapshots first, then switches every connected adapter in one elevated step", async () => {
    const { backend, store, controller, logs } = setup();
    let savedBeforeApply = false;
    const apply = backend.apply.bind(backend);
    backend.apply = (changes) => {
      savedBeforeApply = store.saved !== null;
      return apply(changes);
    };

    await controller.enable();

    expect(savedBeforeApply).toBe(true);
    expect(backend.applyCalls).toHaveLength(1);
    expect(backend.adapter(WIFI)).toMatchObject({ ipv4: OURS_V4, ipv6: OURS_V6 });
    expect(backend.adapter(ETHERNET)).toMatchObject({ ipv4: OURS_V4, ipv6: null });
    // A disconnected adapter is left alone.
    expect(backend.adapter(UNPLUGGED)).toMatchObject({ ipv4: ["8.8.8.8"], ipv6: [] });
    expect(store.saved?.adapters).toEqual([
      { guid: WIFI, index: 5, ipv4: [], ipv6: [] },
      { guid: ETHERNET, index: 6, ipv4: ["9.9.9.9", "149.112.112.112"] },
    ]);
    expect(logs).toContain("SYSTEM_DNS_SET");
  });

  it("leaves IPv6 alone when the local server has no ::1 listener", async () => {
    const { backend, store, controller } = setup();
    await controller.enable({ ipv6: false });
    expect(backend.adapter(WIFI)).toMatchObject({ ipv4: OURS_V4, ipv6: [] });
    expect(store.saved?.adapters[0]).toEqual({ guid: WIFI, index: 5, ipv4: [] });
  });

  it("changes nothing and keeps no snapshot when the administrator prompt is declined", async () => {
    const { backend, store, controller } = setup();
    backend.declineElevation = true;
    await expect(controller.enable()).rejects.toBeInstanceOf(ElevationDeclinedError);
    expect(backend.adapters).toEqual(machine());
    expect(store.saved).toBeNull();
  });

  it("keeps an earlier snapshot intact when a re-enable prompt is declined", async () => {
    const { backend, store, controller } = setup();
    await controller.enable();
    const first = structuredClone(store.saved);
    // A new adapter comes up while enabled; re-enabling must prompt and may be declined.
    backend.adapters.push({
      guid: UNPLUGGED.replace("3}", "4}"),
      index: 8,
      connected: true,
      ipv4: ["1.0.0.1"],
      ipv6: null,
    });
    backend.declineElevation = true;
    await expect(controller.enable()).rejects.toBeInstanceOf(ElevationDeclinedError);
    expect(store.saved).toEqual(first);
  });

  it("does not prompt when every adapter already points at us, and keeps the original snapshot", async () => {
    const { backend, store, controller } = setup();
    await controller.enable();
    const first = structuredClone(store.saved);
    await controller.enable();
    expect(backend.applyCalls).toHaveLength(1);
    expect(store.saved?.adapters).toEqual(first?.adapters);
  });

  it("treats an adapter that is already ours without a snapshot as automatic", async () => {
    const { backend, store, controller } = setup([
      { guid: WIFI, index: 5, connected: true, ipv4: OURS_V4, ipv6: OURS_V6 },
    ]);
    await controller.enable();
    expect(backend.applyCalls).toHaveLength(0);
    expect(store.saved?.adapters).toEqual([{ guid: WIFI, index: 5, ipv4: [], ipv6: [] }]);
  });

  it("fails with NoNetworkAdapterError when nothing is connected", async () => {
    const { backend, store, controller } = setup([machine()[2] as AdapterDns]);
    await expect(controller.enable()).rejects.toBeInstanceOf(NoNetworkAdapterError);
    expect(backend.applyCalls).toHaveLength(0);
    expect(store.saved).toBeNull();
  });

  it("reports a change that did not take effect and keeps the snapshot for repair", async () => {
    const { backend, store, controller } = setup();
    backend.ignoreWrites = true;
    await expect(controller.enable()).rejects.toBeInstanceOf(SystemDnsError);
    expect(store.saved).not.toBeNull();
  });
});

describe("SystemDnsController.disable", () => {
  it("restores DHCP and static lists exactly, v4 and v6", async () => {
    const { backend, store, controller, logs } = setup();
    await controller.enable();
    expect(await controller.disable()).toBe(true);
    expect(backend.adapters).toEqual(machine());
    expect(backend.applyCalls).toHaveLength(2);
    expect(store.saved).toBeNull();
    expect(logs).toContain("SYSTEM_DNS_RESTORED");
  });

  it("restores an adapter that was disconnected in the meantime", async () => {
    const { backend, controller } = setup();
    await controller.enable();
    backend.adapter(ETHERNET).connected = false;
    await controller.disable();
    expect(backend.adapter(ETHERNET).ipv4).toEqual(["9.9.9.9", "149.112.112.112"]);
  });

  it("keeps a DNS setting that someone else changed while enabled", async () => {
    const { backend, controller, logs } = setup();
    await controller.enable();
    backend.adapter(ETHERNET).ipv4 = ["94.140.14.14"];
    await controller.disable();
    expect(backend.adapter(ETHERNET).ipv4).toEqual(["94.140.14.14"]);
    expect(backend.adapter(WIFI)).toMatchObject({ ipv4: [], ipv6: [] });
    expect(logs).toContain("SYSTEM_DNS_RESTORED:kept-external-change");
  });

  it("keeps the snapshot when the administrator prompt is declined", async () => {
    const { backend, store, controller } = setup();
    await controller.enable();
    backend.declineElevation = true;
    await expect(controller.disable()).rejects.toBeInstanceOf(ElevationDeclinedError);
    expect(store.saved).not.toBeNull();
    expect(backend.adapter(WIFI).ipv4).toEqual(OURS_V4);
  });

  it("returns false without prompting when nothing was saved", async () => {
    const { backend, controller } = setup();
    expect(await controller.disable()).toBe(false);
    expect(backend.applyCalls).toHaveLength(0);
  });

  it("skips adapters that no longer exist", async () => {
    const { backend, store, controller } = setup();
    await controller.enable();
    backend.adapters = backend.adapters.filter((a) => a.guid !== ETHERNET);
    await controller.disable();
    expect(backend.adapter(WIFI)).toMatchObject({ ipv4: [], ipv6: [] });
    expect(store.saved).toBeNull();
  });
});

describe("SystemDnsController stale-state recovery", () => {
  it("repair restores from a snapshot left by a crash", async () => {
    const { backend, store, controller } = setup();
    await controller.enable();
    // A new controller instance = the app started again after a crash.
    const fresh = new SystemDnsController(backend, store);
    expect(await fresh.isActive()).toBe(true);
    expect(await fresh.repair()).toBe("restored");
    expect(backend.adapters).toEqual(machine());
  });

  it("repair resets our exact signature to automatic when the snapshot is lost or corrupt", async () => {
    const { backend, store, controller } = setup([
      { guid: WIFI, index: 5, connected: true, ipv4: OURS_V4, ipv6: OURS_V6 },
      // A user's own local resolver setup is not ours and is never touched.
      { guid: ETHERNET, index: 6, connected: true, ipv4: ["127.0.0.1"], ipv6: null },
    ]);
    store.corrupt = true;
    expect(await controller.repair()).toBe("cleaned");
    expect(backend.adapter(WIFI)).toMatchObject({ ipv4: [], ipv6: [] });
    expect(backend.adapter(ETHERNET).ipv4).toEqual(["127.0.0.1"]);
    expect(store.corrupt).toBe(false);
  });

  it("a corrupt snapshot still counts as active and can be turned off", async () => {
    const { backend, store, controller } = setup([
      { guid: WIFI, index: 5, connected: true, ipv4: OURS_V4, ipv6: OURS_V6 },
    ]);
    store.corrupt = true;
    expect(await controller.hasSnapshot()).toBe(true);
    expect(await controller.isActive()).toBe(true);
    expect(await controller.disable()).toBe(true);
    expect(backend.adapter(WIFI)).toMatchObject({ ipv4: [], ipv6: [] });
    expect(await controller.hasSnapshot()).toBe(false);
  });

  it("repair does nothing (and never prompts) on a clean machine", async () => {
    const { backend, controller } = setup();
    expect(await controller.repair()).toBe("nothing");
    expect(backend.applyCalls).toHaveLength(0);
  });

  it("isActive drops a snapshot whose change is already gone", async () => {
    const { backend, store, controller } = setup();
    await controller.enable();
    for (const adapter of backend.adapters) {
      adapter.ipv4 = adapter.ipv4 && [];
      adapter.ipv6 = adapter.ipv6 && [];
    }
    expect(await controller.isActive()).toBe(false);
    expect(store.saved).toBeNull();
    expect(backend.applyCalls).toHaveLength(1);
  });

  it("serializes concurrent calls", async () => {
    const { backend, controller } = setup();
    await Promise.all([controller.enable(), controller.disable(), controller.enable()]);
    expect(backend.applyCalls).toHaveLength(3);
    expect(backend.adapter(WIFI).ipv4).toEqual(OURS_V4);
  });
});

describe("JsonFileDnsStateStore", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it("round-trips, clears, and rejects a corrupt file", async () => {
    dir = await mkdtemp(join(tmpdir(), "cinderhash-dns-"));
    const path = join(dir, "nested", "system-dns.json");
    const store = new JsonFileDnsStateStore(path);
    expect(await store.load()).toBeNull();
    const state = { version: 1 as const, savedAt: 1, adapters: [{ guid: WIFI, index: 5, ipv4: [] }] };
    await store.save(state);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(state);
    expect(await store.load()).toEqual(state);
    await writeFile(path, "{ not json", "utf8");
    await expect(store.load()).rejects.toThrow();
    await store.clear();
    expect(await store.load()).toBeNull();
  });
});
