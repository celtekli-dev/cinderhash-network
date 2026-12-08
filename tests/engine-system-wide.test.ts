import dgram from "node:dgram";
import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineStatus } from "@shared/ipc";
import { Engine, type SystemResolver } from "../src/main/engine/engine";
import type { ProbeFn } from "../src/main/engine/profile-prober";
import { SystemProxyController } from "../src/main/engine/system-proxy";
import { decodeResponse, DNS_TYPE_A, encodeQuery, formatIpv4, RCODE_NOERROR } from "../src/main/engine/dns-wire";
import { buildResponse, readQuestion } from "./helpers/dns-server";
import { FakeProxyBackend, MemoryStateStore } from "./helpers/fake-registry";
import { closeServer, listen, staticResolver } from "./helpers/net-helpers";

const REAL_DISCORD = Buffer.from([162, 159, 128, 233]);
const probe: ProbeFn = () => Promise.resolve({ ok: true, handshakeMs: 1 });

/** Static resolver (forwarder upstream = loopback) plus a fake DoH relay for the DNS server. */
function fakeSystemResolver(): SystemResolver & { queries: string[] } {
  const queries: string[] = [];
  return {
    ...staticResolver(),
    queries,
    query(message: Buffer) {
      queries.push(readQuestion(message).name);
      return Promise.resolve(
        buildResponse(message, RCODE_NOERROR, [{ type: DNS_TYPE_A, ttl: 300, data: REAL_DISCORD }]),
      );
    },
  };
}

async function askA(port: number, name: string): Promise<string[]> {
  const socket = dgram.createSocket("udp4");
  try {
    const answer = await new Promise<Buffer>((resolve, reject) => {
      socket.once("message", resolve);
      socket.once("error", reject);
      socket.send(encodeQuery(name, DNS_TYPE_A), port, "127.0.0.1");
      setTimeout(() => reject(new Error("DNS timeout")), 3000).unref();
    });
    return decodeResponse(answer)
      .answers.filter((a) => a.type === DNS_TYPE_A)
      .map((a) => formatIpv4(a.data));
  } finally {
    socket.close();
  }
}

function httpThrough(port: number, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(`GET /hello HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (chunk: Buffer) => (data += chunk.toString("latin1")));
    socket.on("close", () => resolve(data));
    socket.on("error", reject);
  });
}

describe("Engine system-wide mode", () => {
  let engine: Engine | null = null;
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await engine?.disconnect();
    await engine?.stopSystemWide();
    engine = null;
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function setup(network: { dnsPort?: number; forwarderTlsPort?: number } = {}) {
    const upstream = http.createServer((req, res) => {
      res.end(`upstream saw ${req.headers.host ?? "?"} ${req.url ?? ""}`);
    });
    const upstreamPort = await listen(upstream);
    cleanups.push(() => closeServer(upstream));
    const resolver = fakeSystemResolver();
    const statuses: EngineStatus[] = [];
    engine = new Engine({
      systemProxy: new SystemProxyController(new FakeProxyBackend(), new MemoryStateStore()),
      preferredPort: 0,
      createResolver: () => staticResolver(),
      createSystemResolver: () => resolver,
      systemWideNetwork: {
        dnsAddresses: [{ address: "127.0.0.1", required: true }],
        dnsPort: network.dnsPort ?? 0,
        forwarderHost: "127.0.0.1",
        forwarderTlsPort: network.forwarderTlsPort ?? 0,
        forwarderHttpPort: 0,
        upstreamHttpPort: upstreamPort,
        updateRelayPort: 0,
      },
      probe,
      allowLoopbackTargets: true,
      statusIntervalMs: 20,
    });
    engine.on("status", (status) => statuses.push(status));
    return { engine, resolver, statuses };
  }

  const config = { domains: ["discord.com", "discord.gg"], dnsProvider: "cloudflare" as const };

  it("answers listed names with their real address while disconnected, with the forwarder while connected", async () => {
    const { engine, resolver } = await setup();
    expect(await engine.startSystemWide(config, { requireForwarder: true })).toEqual({ ok: true });
    expect(engine.getStatus().systemWide).toEqual({
      enabled: false,
      appliedDomains: [],
      dnsServerRunning: true,
      forwarderRunning: false,
    });
    const dnsPort = engine.systemWideEndpoints.dns[0]?.port ?? 0;

    // Disconnected: real answers over DoH, so apps keep working (unprotected) instead of failing.
    expect(await askA(dnsPort, "updates.discord.com")).toEqual(["162.159.128.233"]);
    expect(resolver.queries).toContain("updates.discord.com");

    await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    const forwarder = engine.systemWideEndpoints.forwarder;
    expect(forwarder?.host).toBe("127.0.0.1");
    expect(engine.getStatus().systemWide.forwarderRunning).toBe(true);
    expect(await askA(dnsPort, "updates.discord.com")).toEqual(["127.0.0.1"]);
    expect(await askA(dnsPort, "example.org")).toEqual(["162.159.128.233"]);

    // The forwarder carries app traffic and counts it in the engine stats.
    const reply = await httpThrough(forwarder?.http ?? 0, "gateway.discord.gg");
    expect(reply).toContain("upstream saw gateway.discord.gg /hello");
    expect(engine.getStatus().stats.totalConnections).toBeGreaterThanOrEqual(1);
    // Not on the list: refused, never relayed.
    expect(await httpThrough(forwarder?.http ?? 0, "example.org")).toBe("");

    await engine.disconnect();
    expect(engine.getStatus().systemWide).toMatchObject({ dnsServerRunning: true, forwarderRunning: false });
    expect(await askA(dnsPort, "updates.discord.com")).toEqual(["162.159.128.233"]);
  });

  it("runs the Discord update relay only while connected with the mode running", async () => {
    const { engine } = await setup();
    await engine.startSystemWide(config, { requireForwarder: true });
    expect(engine.updateRelayUrl).toBeNull();
    await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    const url = engine.updateRelayUrl;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(engine.systemWideEndpoints.updateRelay).toBe(url);
    // Reachable, and strict: anything but GET/HEAD is refused.
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request(`${url ?? ""}distributions/app/manifests/latest`, { method: "POST" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(405);
    await engine.disconnect();
    expect(engine.updateRelayUrl).toBeNull();
    // Without the mode the relay never starts.
    await engine.stopSystemWide();
    await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    expect(engine.updateRelayUrl).toBeNull();
  });

  it("applies domain list changes at once", async () => {
    const { engine } = await setup();
    await engine.startSystemWide(config, { requireForwarder: true });
    await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    const dnsPort = engine.systemWideEndpoints.dns[0]?.port ?? 0;
    expect(await askA(dnsPort, "www.roblox.com")).toEqual(["162.159.128.233"]);
    engine.setSystemWideDomains(["roblox.com"]);
    expect(await askA(dnsPort, "www.roblox.com")).toEqual(["127.0.0.1"]);
    expect(await askA(dnsPort, "discord.com")).toEqual(["162.159.128.233"]);
  });

  it("reports the mode and the applied domains set by the app, and stops cleanly", async () => {
    const { engine, statuses } = await setup();
    await engine.startSystemWide(config, { requireForwarder: false });
    engine.setSystemWideState({ enabled: true, appliedDomains: ["discord.com"] });
    expect(statuses.at(-1)?.systemWide).toMatchObject({ enabled: true, appliedDomains: ["discord.com"] });
    const emitted = statuses.length;
    engine.setSystemWideState({ enabled: true, appliedDomains: ["discord.com"] });
    expect(statuses).toHaveLength(emitted);
    await engine.stopSystemWide();
    expect(engine.getStatus().systemWide).toEqual({
      enabled: true,
      appliedDomains: ["discord.com"],
      dnsServerRunning: false,
      forwarderRunning: false,
    });
    expect(engine.systemWideEndpoints.dns).toEqual([]);
  });

  it("fails with DNS_PORT_UNAVAILABLE when the DNS port is taken", async () => {
    const blocker = dgram.createSocket("udp4");
    await new Promise<void>((resolve) => blocker.bind(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => blocker.close(() => resolve())));
    const { engine } = await setup({ dnsPort: blocker.address().port });
    expect(await engine.startSystemWide(config, { requireForwarder: true })).toEqual({
      ok: false,
      errorCode: "DNS_PORT_UNAVAILABLE",
    });
    expect(engine.systemWideRunning).toBe(false);
  });

  it("fails with FORWARDER_PORT_UNAVAILABLE (and stops the DNS server) when the forwarder port is taken", async () => {
    const blocker = net.createServer();
    const taken = await listen(blocker);
    cleanups.push(() => closeServer(blocker));
    const { engine } = await setup({ forwarderTlsPort: taken });
    expect(await engine.startSystemWide(config, { requireForwarder: true })).toEqual({
      ok: false,
      errorCode: "FORWARDER_PORT_UNAVAILABLE",
    });
    expect(engine.getStatus().systemWide.dnsServerRunning).toBe(false);
    // At startup (requireForwarder false) DNS still runs: the relay works, only redirection is missing.
    expect(await engine.startSystemWide(config, { requireForwarder: false })).toMatchObject({ ok: true });
    await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    expect(engine.getStatus()).toMatchObject({ state: "connected", systemWide: { forwarderRunning: false } });
  });
});
