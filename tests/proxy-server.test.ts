import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import vm from "node:vm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ProxyServer } from "../src/main/engine/proxy-server";
import type { BypassProfile, Resolver } from "../src/main/engine/types";
import { closeServer, createTap, listen, splitTlsRecords, staticResolver } from "./helpers/net-helpers";
import { createSelfSignedCertificate } from "./helpers/self-signed";

/** Sends a raw request to the proxy and returns the full raw response. */
function rawRequest(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let data = "";
    socket.on("data", (chunk: Buffer) => (data += chunk.toString("latin1")));
    socket.on("end", () => {
      socket.end();
      resolve(data);
    });
    socket.on("error", reject);
    socket.write(text);
  });
}

/** Opens a CONNECT tunnel and resolves with the socket once the proxy answered 200. */
function openTunnel(proxyPort: number, authority: string): Promise<{ socket: net.Socket; status: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, "127.0.0.1");
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.off("data", onData);
      socket.pause();
      resolve({ socket, status: head.toString("latin1", 0, end) });
    };
    socket.on("data", onData);
    socket.on("error", reject);
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  });
}

describe("ProxyServer", () => {
  const { cert, key } = createSelfSignedCertificate(["localhost"]);
  let tlsServer: tls.Server;
  let httpServer: http.Server;
  let httpPort: number;
  let tap: Awaited<ReturnType<typeof createTap>>;
  let proxy: ProxyServer | null = null;
  let seenHttpRequests: Array<{ url: string | undefined; headers: http.IncomingHttpHeaders; body: string }> = [];

  async function startProxy(
    profile: BypassProfile = "balanced",
    extra: { resolver?: Resolver; allowLoopbackTargets?: boolean } = {},
  ): Promise<number> {
    proxy = new ProxyServer({
      resolver: extra.resolver ?? staticResolver(),
      getProfile: () => profile,
      preferredPort: 0,
      allowLoopbackTargets: extra.allowLoopbackTargets ?? true,
    });
    return proxy.listen();
  }

  beforeAll(async () => {
    tlsServer = tls.createServer({ cert, key }, (socket) => {
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk])));
    });
    tap = await createTap(await listen(tlsServer));
    httpServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        seenHttpRequests.push({ url: req.url, headers: req.headers, body });
        res.setHeader("content-type", "text/plain");
        res.end(`hello ${req.method ?? ""} ${req.url ?? ""}`);
      });
    });
    httpPort = await listen(httpServer);
  });

  afterEach(async () => {
    await proxy?.close();
    proxy = null;
    seenHttpRequests = [];
  });

  afterAll(async () => {
    await tap.close();
    await closeServer(tlsServer);
    await closeServer(httpServer);
  });

  it("binds to loopback only", async () => {
    await startProxy();
    const port = proxy?.port ?? 0;
    expect(port).toBeGreaterThan(0);
    const reachable = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, "127.0.0.1", () => {
        s.destroy();
        resolve(true);
      });
      s.on("error", () => resolve(false));
    });
    expect(reachable).toBe(true);
  });

  it("falls back to an OS-assigned port when the preferred one is taken", async () => {
    const blocker = net.createServer();
    const takenPort = await listen(blocker);
    try {
      proxy = new ProxyServer({ resolver: staticResolver(), getProfile: () => "light", preferredPort: takenPort });
      const port = await proxy.listen();
      expect(port).not.toBe(takenPort);
      expect(port).toBeGreaterThan(0);
    } finally {
      await closeServer(blocker);
    }
  });

  for (const profile of ["light", "balanced", "aggressive"] as const) {
    it(`${profile}: tunnels TLS end to end and fragments the ClientHello`, async () => {
      const port = await startProxy(profile);
      const before = tap.sessions.length;
      const { socket, status } = await openTunnel(port, `localhost:${tap.port}`);
      expect(status).toMatch(/^HTTP\/1\.1 200/);
      const secure = tls.connect({ socket, servername: "localhost", ca: cert });
      await new Promise<void>((resolve, reject) => {
        secure.once("secureConnect", () => resolve());
        secure.once("error", reject);
      });
      const reply = await new Promise<string>((resolve) => {
        secure.once("data", (chunk: Buffer) => resolve(chunk.toString()));
        secure.write("ping");
      });
      expect(reply).toBe("echo:ping");
      secure.destroy();

      const wire = Buffer.concat(tap.sessions[before]?.chunks ?? []);
      const firstRecords = splitTlsRecords(wire.subarray(0, 5 + leadingHandshakeLength(wire)));
      if (profile === "light") expect(firstRecords).toHaveLength(1);
      else expect(firstRecords.length).toBeGreaterThanOrEqual(2);
    });
  }

  it("counts connections and bytes", async () => {
    const port = await startProxy("balanced");
    const { socket } = await openTunnel(port, `localhost:${tap.port}`);
    const secure = tls.connect({ socket, servername: "localhost", ca: cert });
    await new Promise<void>((resolve) => secure.once("secureConnect", () => resolve()));
    const active = proxy?.stats();
    expect(active?.activeConnections).toBe(1);
    expect(active?.totalConnections).toBe(1);
    expect(active?.bytesUp).toBeGreaterThan(100);
    expect(active?.bytesDown).toBeGreaterThan(100);
    secure.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = proxy?.stats();
    expect(after?.activeConnections).toBe(0);
    expect(after?.totalConnections).toBe(1);
    expect(after?.bytesDown).toBeGreaterThanOrEqual(active?.bytesDown ?? 0);
  });

  it("passes non-TLS tunnel traffic through untouched", async () => {
    const echo = net.createServer((s) => s.pipe(s));
    const echoPort = await listen(echo);
    try {
      const port = await startProxy("aggressive");
      const { socket } = await openTunnel(port, `127.0.0.1:${echoPort}`);
      socket.resume();
      const reply = await new Promise<string>((resolve) => {
        socket.once("data", (chunk: Buffer) => resolve(chunk.toString()));
        socket.write("SSH-2.0-test\r\n");
      });
      expect(reply).toBe("SSH-2.0-test\r\n");
      socket.destroy();
    } finally {
      await closeServer(echo);
    }
  });

  it("forwards plain HTTP requests in origin form with hop-by-hop headers stripped", async () => {
    const port = await startProxy("balanced");
    const response = await rawRequest(
      port,
      `POST http://localhost:${httpPort}/submit?x=1 HTTP/1.1\r\nHost: localhost:${httpPort}\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: secret\r\nContent-Length: 5\r\n\r\nhello`,
    );
    expect(response).toMatch(/^HTTP\/1\.1 200/);
    expect(response).toContain("hello POST /submit?x=1");
    const seen = seenHttpRequests[0];
    expect(seen?.url).toBe("/submit?x=1");
    expect(seen?.body).toBe("hello");
    expect(seen?.headers.host).toBe(`localhost:${httpPort}`);
    expect(seen?.headers["proxy-connection"]).toBeUndefined();
    expect(seen?.headers["proxy-authorization"]).toBeUndefined();
    expect(seen?.headers.connection).toBe("close");
  });

  it("serves the PAC file and it evaluates correctly", async () => {
    const port = await startProxy();
    const response = await rawRequest(port, `GET /proxy.pac HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    expect(response).toMatch(/^HTTP\/1\.1 200/);
    expect(response).toContain("application/x-ns-proxy-autoconfig");
    const body = response.slice(response.indexOf("\r\n\r\n") + 4);
    const context = vm.createContext({
      isPlainHostName: (h: string) => !h.includes("."),
      dnsDomainIs: (h: string, d: string) => h.endsWith(d),
      isInNet: () => false,
    });
    vm.runInContext(body, context);
    const result: unknown = vm.runInContext('FindProxyForURL("https://discord.com/", "discord.com")', context);
    expect(result).toBe(`PROXY 127.0.0.1:${port}; DIRECT`);
  });

  it("rejects malformed requests, unknown paths and loopback targets", async () => {
    const port = await startProxy("light", { allowLoopbackTargets: false });
    expect(await rawRequest(port, "NONSENSE\r\n\r\n")).toMatch(/^HTTP\/1\.1 400/);
    expect(await rawRequest(port, "GET /other HTTP/1.1\r\nHost: x\r\n\r\n")).toMatch(/^HTTP\/1\.1 404/);
    expect(await rawRequest(port, "CONNECT nohostport HTTP/1.1\r\n\r\n")).toMatch(/^HTTP\/1\.1 400/);
    // Loopback targets would let the proxy connect to itself in a loop.
    expect(await rawRequest(port, `CONNECT 127.0.0.1:${port} HTTP/1.1\r\n\r\n`)).toMatch(/^HTTP\/1\.1 403/);
    expect(await rawRequest(port, `CONNECT localhost:${port} HTTP/1.1\r\n\r\n`)).toMatch(/^HTTP\/1\.1 403/);
  });

  it("answers 502 when the name cannot be resolved", async () => {
    const failing: Resolver = { resolve: () => Promise.reject(new Error("ENOTFOUND")) };
    const port = await startProxy("light", { resolver: failing });
    expect(await rawRequest(port, "CONNECT nowhere.invalid:443 HTTP/1.1\r\n\r\n")).toMatch(/^HTTP\/1\.1 502/);
  });

  it("closes every open tunnel on close()", async () => {
    const port = await startProxy("light");
    const { socket } = await openTunnel(port, `localhost:${tap.port}`);
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.on("error", () => undefined);
    socket.resume();
    await proxy?.close();
    proxy = null;
    await closed;
  });
});

function leadingHandshakeLength(wire: Buffer): number {
  // Payload bytes of the leading run of handshake records, minus one header (added back by the caller).
  let p = 0;
  while (p + 5 <= wire.length && wire[p] === 0x16) {
    const end = p + 5 + wire.readUInt16BE(p + 3);
    if (end > wire.length) break;
    p = end;
  }
  return p - 5;
}
