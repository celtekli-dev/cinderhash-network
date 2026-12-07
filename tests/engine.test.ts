import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineStatus, LogCode } from "@shared/ipc";
import { runDiagnostics } from "../src/main/engine/diagnostics";
import { Engine } from "../src/main/engine/engine";
import { selectProfile, type ProbeFn } from "../src/main/engine/profile-prober";
import { SystemProxyController } from "../src/main/engine/system-proxy";
import type { BypassProfile } from "../src/main/engine/types";
import { closeServer, listen, staticResolver } from "./helpers/net-helpers";
import { FakeProxyBackend, MemoryStateStore } from "./helpers/fake-registry";

/** Probe double: decides success per (host, profile). profile null = direct. */
function fakeProbe(works: (host: string, profile: BypassProfile | null) => boolean): ProbeFn & { calls: string[] } {
  const calls: string[] = [];
  const probe = (options: Parameters<ProbeFn>[0]): ReturnType<ProbeFn> => {
    calls.push(`${options.host}:${options.profile ?? "direct"}`);
    const ok = works(options.host, options.profile);
    return Promise.resolve({ ok, handshakeMs: ok ? 42 : null });
  };
  return Object.assign(probe, { calls });
}

const CONTROL = new Set(["www.cloudflare.com", "www.google.com"]);

describe("selectProfile", () => {
  it("picks the first profile that works for every probe host", async () => {
    const logs: string[] = [];
    const probe = fakeProbe((host, profile) => profile === "balanced" || profile === "aggressive" || CONTROL.has(host));
    const result = await selectProfile({
      resolver: staticResolver(),
      probe,
      log: (_l, code, detail) => logs.push(`${code}:${detail ?? ""}`),
    });
    expect(result).toEqual({ ok: true, profile: "balanced" });
    expect(logs).toEqual(["PROFILE_PROBING:light", "PROFILE_PROBING:balanced"]);
  });

  it("starts with the preferred profile", async () => {
    const probe = fakeProbe(() => true);
    expect(await selectProfile({ resolver: staticResolver(), probe, preferred: "aggressive" })).toEqual({
      ok: true,
      profile: "aggressive",
    });
  });

  it("distinguishes 'blocked everywhere' from 'offline'", async () => {
    const onlyControl = fakeProbe((host, profile) => profile === null && CONTROL.has(host));
    expect(await selectProfile({ resolver: staticResolver(), probe: onlyControl })).toEqual({
      ok: false,
      errorCode: "NO_WORKING_PROFILE",
    });
    const nothing = fakeProbe(() => false);
    expect(await selectProfile({ resolver: staticResolver(), probe: nothing })).toEqual({
      ok: false,
      errorCode: "NO_INTERNET",
    });
  });
});

describe("runDiagnostics", () => {
  it("reports direct and via-engine reachability per target", async () => {
    const probe = fakeProbe((host, profile) =>
      profile === null ? host === "www.cloudflare.com" : profile === "aggressive",
    );
    const results = await runDiagnostics({ resolver: staticResolver(), profile: "auto", probe });
    const discord = results.find((r) => r.target.id === "discord");
    const control = results.find((r) => r.target.id === "control");
    expect(discord).toMatchObject({ direct: false, viaEngine: true, latencyMs: 42 });
    expect(control).toMatchObject({ direct: true, viaEngine: true });
    expect(results.map((r) => r.target.host)).toContain("gateway.discord.gg");
  });

  it("uses only the given profile when not auto", async () => {
    const probe = fakeProbe((_host, profile) => profile === "light");
    const results = await runDiagnostics({ resolver: staticResolver(), profile: "balanced", probe });
    expect(results.every((r) => !r.viaEngine && r.latencyMs === null)).toBe(true);
  });
});

describe("Engine", () => {
  let engine: Engine | null = null;

  afterEach(async () => {
    await engine?.disconnect();
    engine = null;
  });

  function create(options: { probe?: ProbeFn; backend?: FakeProxyBackend; preferredPort?: number } = {}) {
    const backend = options.backend ?? new FakeProxyBackend();
    const store = new MemoryStateStore();
    const logs: LogCode[] = [];
    const statuses: EngineStatus[] = [];
    engine = new Engine({
      systemProxy: new SystemProxyController(backend, store),
      preferredPort: options.preferredPort ?? 0,
      createResolver: () => staticResolver(),
      probe: options.probe ?? fakeProbe(() => true),
      allowLoopbackTargets: true,
      statusIntervalMs: 20,
      log: (_level, code) => logs.push(code),
    });
    engine.on("status", (status) => statuses.push(status));
    return { engine, backend, store, logs, statuses };
  }

  it("connects with a fixed profile, sets the system proxy, and restores it on disconnect", async () => {
    const { engine, backend, logs, statuses } = create();
    const result = await engine.connect({ profile: "aggressive", dnsProvider: "quad9" });
    expect(result).toEqual({ ok: true });
    const status = engine.getStatus();
    expect(status).toMatchObject({ state: "connected", activeProfile: "aggressive", errorCode: null });
    expect(status.port).toBeGreaterThan(0);
    expect(status.connectedAt).not.toBeNull();
    expect(backend.state.autoConfigUrl).toBe(`http://127.0.0.1:${status.port ?? 0}/proxy.pac`);
    expect(logs).toEqual(["ENGINE_STARTING", "PROXY_LISTENING", "PROFILE_SELECTED", "SYSTEM_PROXY_SET"]);
    expect(statuses.map((s) => s.state)).toEqual(["connecting", "connected"]);

    await engine.disconnect();
    expect(engine.getStatus()).toMatchObject({ state: "idle", port: null, activeProfile: null });
    expect(backend.state.autoConfigUrl).toBeNull();
    expect(logs.slice(-2)).toEqual(["SYSTEM_PROXY_RESTORED", "ENGINE_STOPPED"]);
  });

  it("auto-selects a profile by probing", async () => {
    const probe = fakeProbe((host, profile) => profile === "balanced" || CONTROL.has(host));
    const { engine, logs } = create({ probe });
    await engine.connect({ profile: "auto", dnsProvider: "cloudflare" });
    expect(engine.getStatus().activeProfile).toBe("balanced");
    expect(logs).toContain("PROFILE_PROBING");
  });

  it("reports NO_WORKING_PROFILE / NO_INTERNET without touching the system proxy", async () => {
    const backend = new FakeProxyBackend();
    const { engine } = create({ probe: fakeProbe((host, profile) => profile === null && CONTROL.has(host)), backend });
    expect(await engine.connect({ profile: "auto", dnsProvider: "cloudflare" })).toEqual({
      ok: false,
      errorCode: "NO_WORKING_PROFILE",
    });
    expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "NO_WORKING_PROFILE", port: null });
    expect(backend.applyCalls).toHaveLength(0);

    const offline = create({ probe: fakeProbe(() => false) }).engine;
    expect((await offline.connect({ profile: "auto", dnsProvider: "cloudflare" })).errorCode).toBe("NO_INTERNET");
  });

  it("rolls back and reports SYSTEM_PROXY_FAILED when Windows refuses the change", async () => {
    const backend = new FakeProxyBackend();
    backend.failApply = true;
    const { engine } = create({ backend });
    const result = await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    expect(result).toEqual({ ok: false, errorCode: "SYSTEM_PROXY_FAILED" });
    expect(engine.getStatus().state).toBe("error");
    backend.failApply = false;
    expect(backend.state.autoConfigUrl).toBeNull();
  });

  it("uses another port when the preferred one is taken", async () => {
    const blocker = net.createServer();
    const taken = await listen(blocker);
    try {
      const { engine } = create({ preferredPort: taken });
      await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
      expect(engine.getStatus().state).toBe("connected");
      expect(engine.getStatus().port).not.toBe(taken);
    } finally {
      await closeServer(blocker);
    }
  });

  it("disconnect during connect cancels cleanly", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slowProbe: ProbeFn = async () => {
      await gate;
      return { ok: true, handshakeMs: 1 };
    };
    const { engine, backend } = create({ probe: slowProbe });
    const connecting = engine.connect({ profile: "auto", dnsProvider: "cloudflare" });
    expect(engine.getStatus().state).toBe("connecting");
    const disconnecting = engine.disconnect();
    release();
    expect((await connecting).ok).toBe(false);
    await disconnecting;
    expect(engine.getStatus().state).toBe("idle");
    expect(backend.state.autoConfigUrl).toBeNull();
  });

  it("switches fixed profiles live without reconnecting", async () => {
    const { engine, backend } = create();
    await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
    const applyCount = backend.applyCalls.length;
    await engine.updateConfig({ profile: "aggressive", dnsProvider: "google" });
    expect(engine.getStatus()).toMatchObject({ state: "connected", activeProfile: "aggressive" });
    expect(backend.applyCalls).toHaveLength(applyCount);
  });

  it("emits throttled status updates while traffic flows", async () => {
    const echo = net.createServer((s) => s.pipe(s));
    const echoPort = await listen(echo);
    try {
      const { engine, statuses } = create();
      await engine.connect({ profile: "light", dnsProvider: "cloudflare" });
      const port = engine.getStatus().port ?? 0;
      const client = net.connect(port, "127.0.0.1");
      client.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\n\r\n`);
      await new Promise((resolve) => client.once("data", resolve));
      client.write("hello");
      await new Promise((resolve) => setTimeout(resolve, 100));
      const last = statuses.at(-1);
      expect(last?.stats.totalConnections).toBe(1);
      expect(last?.stats.activeConnections).toBe(1);
      expect(last?.stats.bytesUp).toBeGreaterThanOrEqual(5);
      client.destroy();
    } finally {
      await closeServer(echo);
    }
  });
});
