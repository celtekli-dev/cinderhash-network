import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DomainMatcher } from "../src/main/engine/domain-matcher";
import { hostFromHttpHead, INCOMPLETE, SniForwarder } from "../src/main/engine/sni-forwarder";
import type { BypassProfile, Resolver } from "../src/main/engine/types";
import { closeServer, createTap, listen, splitTlsRecords, staticResolver } from "./helpers/net-helpers";
import { createSelfSignedCertificate } from "./helpers/self-signed";

/** Resolves when the peer closes the socket; rejects if it is still open after `ms`. */
function closedWithin(socket: net.Socket, ms = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error("socket still open")), ms);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describe("SniForwarder", () => {
  const { cert, key } = createSelfSignedCertificate(["discord.com", "updates.discord.com"]);
  const matcher = new DomainMatcher(["discord.com"]);
  let tlsServer: tls.Server;
  let tap: Awaited<ReturnType<typeof createTap>>;
  let httpServer: http.Server;
  let httpPort: number;
  let seenHosts: Array<string | undefined> = [];
  let forwarder: SniForwarder | null = null;

  async function start(
    options: { profile?: BypassProfile; resolver?: Resolver; allowLoopbackTargets?: boolean; tlsPort?: number } = {},
  ): Promise<SniForwarder> {
    forwarder = new SniForwarder({
      resolver: options.resolver ?? staticResolver(),
      isAllowed: (host) => matcher.matches(host),
      getProfile: () => options.profile ?? "balanced",
      host: "127.0.0.1",
      tlsPort: options.tlsPort ?? 0,
      httpPort: 0,
      upstreamTlsPort: tap.port,
      upstreamHttpPort: httpPort,
      allowLoopbackTargets: options.allowLoopbackTargets ?? true,
    });
    await forwarder.listen();
    return forwarder;
  }

  function tlsClient(port: number, servername: string): tls.TLSSocket {
    const socket = tls.connect({ host: "127.0.0.1", port, servername, ca: cert });
    socket.on("error", () => undefined);
    return socket;
  }

  beforeAll(async () => {
    tlsServer = tls.createServer({ cert, key }, (socket) => {
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk])));
    });
    tap = await createTap(await listen(tlsServer));
    httpServer = http.createServer((req, res) => {
      seenHosts.push(req.headers.host);
      res.end(`hello ${req.url ?? ""}`);
    });
    httpPort = await listen(httpServer);
  });

  afterEach(async () => {
    await forwarder?.close();
    forwarder = null;
    seenHosts = [];
  });

  afterAll(async () => {
    await tap.close();
    await closeServer(tlsServer);
    await closeServer(httpServer);
  });

  it("forwards TLS for a listed SNI end to end, resolving the name itself and fragmenting the ClientHello", async () => {
    const resolver = staticResolver();
    const fwd = await start({ resolver });
    const before = tap.sessions.length;
    const socket = tlsClient(fwd.ports.tls ?? 0, "updates.discord.com");
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", () => resolve());
      socket.once("error", reject);
    });
    // The certificate was verified end to end: the forwarder never terminates TLS.
    expect(socket.authorized).toBe(true);
    const reply = await new Promise<string>((resolve) => {
      socket.once("data", (chunk: Buffer) => resolve(chunk.toString()));
      socket.write("ping");
    });
    expect(reply).toBe("echo:ping");
    expect(resolver.calls).toEqual(["updates.discord.com"]);

    const wire = Buffer.concat(tap.sessions[before]?.chunks ?? []);
    const records = splitTlsRecords(wire.subarray(0, firstHandshakeRunEnd(wire)));
    expect(records.length).toBeGreaterThanOrEqual(2);

    const stats = fwd.stats();
    expect(stats).toMatchObject({ totalConnections: 1, activeConnections: 1 });
    expect(stats.bytesUp).toBeGreaterThan(100);
    expect(stats.bytesDown).toBeGreaterThan(100);
    socket.destroy();
  });

  it("refuses an unlisted SNI without resolving or connecting anything", async () => {
    const resolver = staticResolver();
    const fwd = await start({ resolver });
    const before = tap.sessions.length;
    for (const name of ["example.org", "notdiscord.com"]) {
      const socket = tlsClient(fwd.ports.tls ?? 0, name);
      await closedWithin(socket);
    }
    expect(resolver.calls).toEqual([]);
    expect(tap.sessions.length).toBe(before);
    expect(fwd.stats().totalConnections).toBe(0);
  });

  it("closes connections that are not a TLS ClientHello with SNI", async () => {
    const fwd = await start();
    const socket = net.connect(fwd.ports.tls ?? 0, "127.0.0.1");
    socket.on("error", () => undefined);
    socket.write("GET / HTTP/1.1\r\nHost: discord.com\r\n\r\n");
    await closedWithin(socket);
  });

  it("forwards plain HTTP by its Host header, and refuses unlisted hosts", async () => {
    const fwd = await start();
    const port = fwd.ports.http ?? 0;
    const ok = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1");
      let data = "";
      socket.on("data", (chunk: Buffer) => (data += chunk.toString()));
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
      socket.write("GET /path?q=1 HTTP/1.1\r\nHost: discord.com\r\nConnection: close\r\n\r\n");
    });
    expect(ok).toMatch(/^HTTP\/1\.1 200/);
    expect(ok).toContain("hello /path?q=1");
    expect(seenHosts).toEqual(["discord.com"]);

    const refused = net.connect(port, "127.0.0.1");
    refused.on("error", () => undefined);
    refused.write("GET / HTTP/1.1\r\nHost: example.org\r\n\r\n");
    await closedWithin(refused);
    expect(seenHosts).toHaveLength(1);
  });

  it("refuses names that resolve to loopback or private addresses (no rebinding into the LAN)", async () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.1"]) {
      const fwd = await start({ resolver: staticResolver([{ address, family: 4 }]), allowLoopbackTargets: false });
      const socket = tlsClient(fwd.ports.tls ?? 0, "discord.com");
      await closedWithin(socket);
      expect(fwd.stats().totalConnections).toBe(0);
      await fwd.close();
    }
  });

  it("reports a taken port as ForwarderPortUnavailableError", async () => {
    const blocker = net.createServer();
    const taken = await listen(blocker);
    try {
      await expect(start({ tlsPort: taken })).rejects.toMatchObject({ name: "ForwarderPortUnavailableError" });
      expect(forwarder?.listening).toBe(false);
    } finally {
      await closeServer(blocker);
    }
  });

  it("parses Host headers strictly", () => {
    const head = (text: string) => Buffer.from(text, "latin1");
    expect(hostFromHttpHead(head("GET / HTTP/1.1\r\nHost: Discord.com.:80\r\n\r\n"))).toBe("discord.com");
    expect(hostFromHttpHead(head("GET / HTTP/1.1\r\nHost: discord.com"))).toBe(INCOMPLETE);
    expect(hostFromHttpHead(head("GET / HTTP/1.1\r\nHost: 1.2.3.4\r\n\r\n"))).toBeNull();
    expect(hostFromHttpHead(head("CONNECT discord.com:443 HTTP/1.1\r\nHost: discord.com\r\n\r\n"))).toBeNull();
    expect(hostFromHttpHead(head("GET http://x/ HTTP/1.1\r\nHost: discord.com\r\n\r\n"))).toBeNull();
    expect(hostFromHttpHead(head("GET / HTTP/1.1\r\nHost: a.com\r\nHost: discord.com\r\n\r\n"))).toBeNull();
  });
});

/** End of the leading run of TLS handshake records (the fragmented ClientHello). */
function firstHandshakeRunEnd(wire: Buffer): number {
  let p = 0;
  while (p + 5 <= wire.length && wire[p] === 0x16) {
    const end = p + 5 + wire.readUInt16BE(p + 3);
    if (end > wire.length) break;
    p = end;
  }
  return p;
}
