import net from "node:net";
import tls from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DomainMatcher } from "../src/main/engine/domain-matcher";
import { planForStrategy, StrategyCache, strategyLadder } from "../src/main/engine/flight-fallback";
import { ProxyServer } from "../src/main/engine/proxy-server";
import { SniForwarder } from "../src/main/engine/sni-forwarder";
import type { BypassProfile, LogFn } from "../src/main/engine/types";
import type { LogCode, LogLevel } from "@shared/ipc";
import { captureClientHello, closeServer, listen, staticResolver } from "./helpers/net-helpers";
import { createPickyServer, helloShape, type HelloShape, type PickyOutcome } from "./helpers/picky-server";
import { createSelfSignedCertificate } from "./helpers/self-signed";

describe("strategyLadder", () => {
  it("starts with the profile and ends with the untouched hello", () => {
    expect(strategyLadder("aggressive")).toEqual(["aggressive", "balanced", "light", "passthrough"]);
    expect(strategyLadder("balanced")).toEqual(["balanced", "light", "passthrough"]);
    expect(strategyLadder("light")).toEqual(["light", "passthrough"]);
  });

  it("tries a remembered strategy first, without repeating it", () => {
    expect(strategyLadder("balanced", "light")).toEqual(["light", "balanced", "passthrough"]);
    expect(strategyLadder("aggressive", "passthrough")).toEqual(["passthrough", "aggressive", "balanced", "light"]);
    expect(strategyLadder("balanced", "balanced")).toEqual(["balanced", "light", "passthrough"]);
    // Learned under a stronger profile: still known to work for that host.
    expect(strategyLadder("light", "aggressive")).toEqual(["aggressive", "light", "passthrough"]);
  });

  it("never ends untouched for hosts that need the split", () => {
    expect(strategyLadder("aggressive", null, true)).toEqual(["aggressive", "balanced", "light"]);
    expect(strategyLadder("light", null, true)).toEqual(["light"]);
    // A remembered untouched hello (learned before the host was listed) is ignored.
    expect(strategyLadder("balanced", "passthrough", true)).toEqual(["balanced", "light"]);
    expect(strategyLadder("balanced", "light", true)).toEqual(["light", "balanced"]);
  });
});

describe("planForStrategy", () => {
  it("sends the hello untouched for passthrough and fragments it otherwise", async () => {
    const hello = await captureClientHello({ servername: "www.example.com" });
    expect(planForStrategy(hello, "passthrough").segments).toEqual([hello]);
    const light = planForStrategy(hello, "light").segments;
    expect(light.length).toBeGreaterThan(1);
    expect(helloShape(Buffer.concat(light))).toBe("single-record");
    expect(helloShape(Buffer.concat(planForStrategy(hello, "balanced").segments))).toBe("multi-record");
  });
});

describe("StrategyCache", () => {
  it("remembers per key until the TTL runs out", () => {
    let now = 1000;
    const cache = new StrategyCache({ ttlMs: 100, maxEntries: 10, now: () => now });
    cache.remember("a:443", "light");
    expect(cache.get("a:443")).toBe("light");
    expect(cache.get("b:443")).toBeNull();
    now += 99;
    expect(cache.get("a:443")).toBe("light");
    now += 1;
    expect(cache.get("a:443")).toBeNull();
    expect(cache.size).toBe(0);
  });

  it("remembers an untouched hello for less time than a split one", () => {
    let now = 0;
    const cache = new StrategyCache({ ttlMs: 100, passthroughTtlMs: 10, now: () => now });
    cache.remember("strict:443", "passthrough");
    cache.remember("picky:443", "light");
    now = 10;
    expect(cache.get("strict:443")).toBeNull();
    expect(cache.get("picky:443")).toBe("light");
  });

  it("reports only news, and a success does not extend the age", () => {
    let now = 0;
    const cache = new StrategyCache({ ttlMs: 100, now: () => now });
    expect(cache.remember("a", "light")).toBe(true);
    now = 60;
    expect(cache.remember("a", "light")).toBe(false);
    expect(cache.remember("a", "passthrough")).toBe(true);
    expect(cache.remember("b", "light")).toBe(true);
    now = 100;
    // Learned at 0: due again at 100 even though it kept working at 60.
    expect(cache.get("b")).toBe("light");
    now = 160;
    expect(cache.get("b")).toBeNull();
  });

  it("keeps at most maxEntries, dropping the least recently used", () => {
    const cache = new StrategyCache({ ttlMs: 60_000, maxEntries: 2 });
    cache.remember("a", "light");
    cache.remember("b", "passthrough");
    expect(cache.get("a")).toBe("light"); // "a" is now the most recently used
    cache.remember("c", "balanced");
    expect(cache.size).toBe(2);
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")).toBe("light");
    expect(cache.get("c")).toBe("balanced");
  });

  it("forgets an entry only when it still holds the failed strategy", () => {
    const cache = new StrategyCache();
    cache.remember("a", "light");
    cache.forget("a", "passthrough");
    expect(cache.get("a")).toBe("light");
    cache.forget("a", "light");
    expect(cache.get("a")).toBeNull();
    cache.remember("a", "light");
    cache.clear();
    expect(cache.size).toBe(0);
  });
});

/** Opens a CONNECT tunnel and resolves with the socket once the proxy answered 200. */
function openTunnel(proxyPort: number, authority: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, "127.0.0.1");
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.off("data", onData);
      socket.pause();
      // Bytes the server sent right behind the 200 (a banner) belong to the tunnel.
      if (head.length > end + 4) socket.unshift(head.subarray(end + 4));
      if (!head.toString("latin1", 0, end).startsWith("HTTP/1.1 200")) reject(new Error("CONNECT refused"));
      else resolve(socket);
    };
    socket.on("data", onData);
    socket.on("error", reject);
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  });
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type Handshake = { ok: true; reply: string; ms: number } | { ok: false };

/** Full TLS handshake plus one echo round trip; ok false when the connection dies instead. */
function handshake(options: tls.ConnectionOptions): Promise<Handshake> {
  const started = performance.now();
  return new Promise((resolve) => {
    const secure = tls.connect(options);
    const fail = (): void => {
      secure.destroy();
      resolve({ ok: false });
    };
    secure.once("error", fail);
    secure.once("close", fail);
    secure.once("secureConnect", () => {
      secure.once("data", (chunk: Buffer) => {
        const ms = performance.now() - started;
        secure.off("close", fail);
        secure.destroy();
        resolve({ ok: true, reply: chunk.toString(), ms });
      });
      secure.write("ping");
    });
  });
}

describe("first-flight fallback through the proxy and the forwarder", () => {
  const { cert, key } = createSelfSignedCertificate(["localhost", "discord.com"]);
  let tlsServer: tls.Server;
  let rule: (shape: HelloShape) => PickyOutcome = () => "answer";
  let picky: Awaited<ReturnType<typeof createPickyServer>>;
  const cleanups: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    tlsServer = tls.createServer({ cert, key }, (socket) => {
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk])));
    });
    // Only used through emit("connection"); listening keeps close() simple.
    await listen(tlsServer);
    picky = await createPickyServer(tlsServer, (shape) => rule(shape));
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    picky.sessions.length = 0;
    logged.length = 0;
    rule = () => "answer";
  });

  afterAll(async () => {
    await picky.close();
    await closeServer(tlsServer);
  });

  const logged: Array<{ level: LogLevel; code: LogCode; detail?: string }> = [];
  const log: LogFn = (level, code, detail) => logged.push({ level, code, detail });

  async function startProxy(
    profile: BypassProfile,
    cache: StrategyCache,
    silenceMs = 3000,
    needsSplit: (host: string) => boolean = () => false,
  ): Promise<number> {
    const proxy = new ProxyServer({
      resolver: staticResolver(),
      getProfile: () => profile,
      preferredPort: 0,
      allowLoopbackTargets: true,
      strategies: cache,
      fallbackSilenceMs: silenceMs,
      needsSplit,
      log,
    });
    cleanups.push(() => proxy.close());
    return proxy.listen();
  }

  async function viaProxy(port: number): Promise<Handshake> {
    const socket = await openTunnel(port, `localhost:${picky.port}`);
    return handshake({ socket, servername: "localhost", ca: cert });
  }

  it("server resets a re-wrapped hello: retried gentler, unnoticed by the client, then remembered", async () => {
    // Like www.akbank.com: RST on a multi-record ClientHello, fine with a single record.
    rule = (shape) => (shape === "multi-record" ? "reset" : "answer");
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache);

    expect(await viaProxy(port)).toMatchObject({ ok: true, reply: "echo:ping" });
    expect(picky.sessions).toEqual([
      { shape: "multi-record", outcome: "reset" },
      { shape: "single-record", outcome: "answer" },
    ]);
    expect(cache.get(`localhost:${String(picky.port)}`)).toBe("light");
    // One log line, naming the strategy and never the host.
    expect(logged).toEqual([{ level: "info", code: "FIRST_FLIGHT_FALLBACK", detail: "light" }]);

    // The next connection starts with what worked: no reset any more, nothing new to log.
    picky.sessions.length = 0;
    expect(await viaProxy(port)).toMatchObject({ ok: true, reply: "echo:ping" });
    expect(picky.sessions).toEqual([{ shape: "single-record", outcome: "answer" }]);
    expect(logged).toHaveLength(1);
  });

  it("aggressive walks down the ladder until a strategy is accepted", async () => {
    let attempts = 0;
    // Answers only the third attempt onwards: aggressive and balanced fail, light is the first to pass.
    rule = () => (++attempts <= 2 ? "reset" : "answer");
    const cache = new StrategyCache();
    const port = await startProxy("aggressive", cache);
    expect(await viaProxy(port)).toMatchObject({ ok: true });
    expect(picky.sessions.map((s) => s.outcome)).toEqual(["reset", "reset", "answer"]);
    expect(cache.get(`localhost:${String(picky.port)}`)).toBe("light");
  });

  it("a server that only takes fragmented hellos (a blocked site) works first try and caches nothing", async () => {
    rule = (shape) => (shape === "multi-record" ? "answer" : "reset");
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache);
    for (let i = 0; i < 2; i++) expect(await viaProxy(port)).toMatchObject({ ok: true });
    expect(picky.sessions).toEqual([
      { shape: "multi-record", outcome: "answer" },
      { shape: "multi-record", outcome: "answer" },
    ]);
    expect(cache.size).toBe(0);
  });

  it("falls back after a short silence, keeping the silent attempt in the race", async () => {
    rule = (shape) => (shape === "multi-record" ? "silent" : "answer");
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache, 150);
    const result = await viaProxy(port);
    expect(result).toMatchObject({ ok: true, reply: "echo:ping" });
    expect(picky.sessions).toEqual([
      { shape: "multi-record", outcome: "silent" },
      { shape: "single-record", outcome: "answer" },
    ]);
    expect(cache.get(`localhost:${String(picky.port)}`)).toBe("light");
  });

  it("lets a slow first attempt still win the race (a slow server is not mistaken for a reset)", async () => {
    // Fragmented hello answered late (slow link); the gentler ones are swallowed (a middlebox).
    rule = (shape) => (shape === "multi-record" ? "late" : "silent");
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache, 100);
    expect(await viaProxy(port)).toMatchObject({ ok: true, reply: "echo:ping" });
    expect(picky.sessions).toEqual([
      { shape: "multi-record", outcome: "late" },
      { shape: "single-record", outcome: "silent" },
      { shape: "single-record", outcome: "silent" },
    ]);
    expect(cache.size).toBe(0);
  });

  it("forgets a remembered strategy that stopped working and walks the ladder again", async () => {
    const cache = new StrategyCache();
    const key = `localhost:${String(picky.port)}`;
    cache.remember(key, "light");
    // The server changed its mind: now only fragmented hellos pass (e.g. the site got blocked).
    rule = (shape) => (shape === "multi-record" ? "answer" : "reset");
    const port = await startProxy("balanced", cache);
    expect(await viaProxy(port)).toMatchObject({ ok: true });
    expect(picky.sessions).toEqual([
      { shape: "single-record", outcome: "reset" },
      { shape: "multi-record", outcome: "answer" },
    ]);
    // balanced is the profile's own first choice: nothing to remember.
    expect(cache.get(key)).toBeNull();
  });

  it("gives up after the last strategy: bounded attempts, the client just sees the connection close", async () => {
    rule = () => "reset";
    const cache = new StrategyCache();
    const port = await startProxy("aggressive", cache);
    expect(await viaProxy(port)).toEqual({ ok: false });
    expect(picky.sessions).toHaveLength(4);
    expect(cache.size).toBe(0);
    expect(logged).toEqual([]);
  });

  it("ends with the untouched hello for an ordinary strict server, remembered for a short while", async () => {
    let attempts = 0;
    // Refuses both the re-wrapped and the TCP-split hello; only the untouched one gets through.
    rule = () => (++attempts <= 2 ? "reset" : "answer");
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache);
    expect(await viaProxy(port)).toMatchObject({ ok: true, reply: "echo:ping" });
    expect(picky.sessions).toHaveLength(3);
    expect(cache.get(`localhost:${String(picky.port)}`)).toBe("passthrough");
    expect(logged).toEqual([{ level: "info", code: "FIRST_FLIGHT_FALLBACK", detail: "passthrough" }]);
  });

  it("never sends an app domain's hello untouched", async () => {
    let attempts = 0;
    rule = () => (++attempts <= 2 ? "reset" : "answer");
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache, 3000, (host) => host === "localhost");
    expect(await viaProxy(port)).toEqual({ ok: false });
    // balanced, then light; no third, untouched attempt.
    expect(picky.sessions).toHaveLength(2);
    expect(cache.size).toBe(0);
  });

  it("does not remember a strategy the server never answered", async () => {
    rule = () => "silent";
    const cache = new StrategyCache();
    const port = await startProxy("light", cache, 100);
    const socket = await openTunnel(port, `localhost:${String(picky.port)}`);
    const secure = tls.connect({ socket, servername: "localhost", ca: cert });
    secure.on("error", () => undefined);
    // light (silent) -> untouched joins (silent) -> the oldest is kept as a plain relay, unanswered.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(picky.sessions).toHaveLength(2);
    expect(cache.size).toBe(0);
    expect(logged).toEqual([]);
    secure.destroy();
  });

  it("drops the attempts at once when the client resets mid-race", async () => {
    rule = () => "silent";
    const port = await startProxy("balanced", new StrategyCache(), 5000);
    const socket = await openTunnel(port, `localhost:${String(picky.port)}`);
    const secure = tls.connect({ socket, servername: "localhost", ca: cert });
    secure.on("error", () => undefined);
    await waitFor(() => picky.sessions.length === 1);
    socket.resetAndDestroy();
    await waitFor(() => picky.openSockets() === 0, 1000);
    expect(picky.sessions).toHaveLength(1);
  });

  it("closes a tunnel whose client never sends its first flight once the idle timeout runs out", async () => {
    const upstreamClosed: Array<Promise<void>> = [];
    const quiet = net.createServer((socket) => {
      socket.on("error", () => undefined);
      upstreamClosed.push(new Promise((resolve) => socket.once("close", () => resolve())));
    });
    const quietPort = await listen(quiet);
    cleanups.push(() => closeServer(quiet));
    const proxy = new ProxyServer({
      resolver: staticResolver(),
      getProfile: () => "balanced",
      preferredPort: 0,
      allowLoopbackTargets: true,
      idleTimeoutMs: 200,
    });
    cleanups.push(() => proxy.close());
    const socket = await openTunnel(await proxy.listen(), `127.0.0.1:${String(quietPort)}`);
    const started = performance.now();
    await new Promise((resolve) => socket.once("close", resolve));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(upstreamClosed).toHaveLength(1);
    await upstreamClosed[0];
  });

  it("closes the tunnel when the server hangs up before the client spoke", async () => {
    const hangUp = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.end();
    });
    const hangUpPort = await listen(hangUp);
    cleanups.push(() => closeServer(hangUp));
    const port = await startProxy("balanced", new StrategyCache());
    const socket = net.connect(port, "127.0.0.1");
    socket.on("error", () => undefined);
    socket.write(`CONNECT 127.0.0.1:${String(hangUpPort)} HTTP/1.1\r\n\r\n`);
    socket.resume();
    const started = performance.now();
    await new Promise((resolve) => socket.once("close", resolve));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("adds no extra connection when the first strategy works", async () => {
    const cache = new StrategyCache();
    const port = await startProxy("balanced", cache);
    for (let i = 0; i < 3; i++) expect(await viaProxy(port)).toMatchObject({ ok: true });
    expect(picky.sessions).toHaveLength(3);
    expect(cache.size).toBe(0);
  });

  it("does the same on the SNI forwarder path", async () => {
    rule = (shape) => (shape === "multi-record" ? "reset" : "answer");
    const cache = new StrategyCache();
    const matcher = new DomainMatcher(["discord.com"]);
    const forwarder = new SniForwarder({
      resolver: staticResolver(),
      isAllowed: (host) => matcher.matches(host),
      getProfile: () => "balanced",
      host: "127.0.0.1",
      tlsPort: 0,
      httpPort: null,
      upstreamTlsPort: picky.port,
      allowLoopbackTargets: true,
      strategies: cache,
    });
    await forwarder.listen();
    cleanups.push(() => forwarder.close());
    const port = forwarder.ports.tls ?? 0;

    expect(await handshake({ host: "127.0.0.1", port, servername: "discord.com", ca: cert })).toMatchObject({
      ok: true,
      reply: "echo:ping",
    });
    expect(picky.sessions.map((s) => s.outcome)).toEqual(["reset", "answer"]);
    expect(cache.get(`discord.com:${String(picky.port)}`)).toBe("light");
    expect(forwarder.stats()).toMatchObject({ totalConnections: 1 });

    // App domains never get an untouched hello: when light is refused too, nothing else is tried.
    picky.sessions.length = 0;
    cache.clear();
    rule = () => "reset";
    expect(await handshake({ host: "127.0.0.1", port, servername: "discord.com", ca: cert })).toEqual({ ok: false });
    expect(picky.sessions).toHaveLength(2);
  });

  it("still relays protocols where the server speaks first", async () => {
    const banner = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.write("SSH-2.0-banner\r\n");
      socket.pipe(socket);
    });
    const bannerPort = await listen(banner);
    cleanups.push(() => closeServer(banner));
    const port = await startProxy("balanced", new StrategyCache());
    const socket = await openTunnel(port, `127.0.0.1:${String(bannerPort)}`);
    socket.resume();
    const first = await new Promise<string>((resolve) =>
      socket.once("data", (chunk: Buffer) => resolve(chunk.toString())),
    );
    expect(first).toBe("SSH-2.0-banner\r\n");
    const echoed = new Promise<string>((resolve) => socket.once("data", (chunk: Buffer) => resolve(chunk.toString())));
    socket.write("SSH-2.0-client\r\n");
    expect(await echoed).toBe("SSH-2.0-client\r\n");
    socket.destroy();
  });
});
