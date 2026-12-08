import http from "node:http";
import https from "node:https";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  isRelayHost,
  isRelayHostHeader,
  relayUrlFor,
  rewriteManifest,
  routeRequest,
  UpdateRelay,
} from "../src/main/engine/update-relay";
import { closeServer, listen, staticResolver } from "./helpers/net-helpers";
import { createSelfSignedCertificate } from "./helpers/self-signed";

const BASE = "http://127.0.0.1:18970/";

describe("update relay routing", () => {
  it("allows only the update API and Discord's download hosts", () => {
    for (const host of [
      "updates.discord.com",
      "dl.discordapp.net",
      "dl2.discordapp.net",
      "stable.dl2.discordapp.net",
    ]) {
      expect(isRelayHost(host)).toBe(true);
    }
    for (const host of [
      "discord.com",
      "cdn.discordapp.net",
      "media.discordapp.net",
      "a.b.dl2.discordapp.net",
      "evil.com",
      "stable.dl2.discordapp.net.evil.com",
      "-x.dl2.discordapp.net",
      ".dl2.discordapp.net",
    ]) {
      expect(isRelayHost(host)).toBe(false);
    }
  });

  it("sends plain paths to updates.discord.com and /_dl/ paths to the named host", () => {
    expect(routeRequest("/distributions/app/manifests/latest?channel=stable&platform=win&arch=x64")).toEqual({
      ok: true,
      host: "updates.discord.com",
      path: "/distributions/app/manifests/latest?channel=stable&platform=win&arch=x64",
      rewritable: true,
    });
    expect(routeRequest("/_dl/Stable.DL2.discordapp.net/distro/app/full.distro?x=1")).toEqual({
      ok: true,
      host: "stable.dl2.discordapp.net",
      path: "/distro/app/full.distro?x=1",
      rewritable: false,
    });
  });

  it("refuses other hosts, traversal and malformed targets", () => {
    expect(routeRequest("/_dl/evil.com/x")).toEqual({ ok: false, status: 403 });
    expect(routeRequest("/_dl/discord.com/api/v9/users/@me")).toEqual({ ok: false, status: 403 });
    for (const target of [
      "/_dl/stable.dl2.discordapp.net/../x",
      "/a/%2e%2E/b",
      "/a/./b",
      "/_dl/stable.dl2.discordapp.net",
      "/_dl//x",
      "/_dl/stable.dl2.discordapp.net%2fevil.com/x",
      "/a\\b",
      "/a b",
      "/a#b",
      "/ü",
      "http://evil.com/x",
      "*",
      "",
      `/${"a".repeat(5000)}`,
    ]) {
      expect(routeRequest(target), target).toMatchObject({ ok: false, status: 400 });
    }
    // Dots inside names are fine; only whole "." / ".." segments are traversal.
    expect(routeRequest("/a..b/.c")).toMatchObject({ ok: true });
  });

  it("accepts only requests addressed to the relay", () => {
    expect(isRelayHostHeader("127.0.0.1:18970", 18970)).toBe(true);
    expect(isRelayHostHeader("LOCALHOST:18970", 18970)).toBe(true);
    expect(isRelayHostHeader("127.0.0.1", 18970)).toBe(false);
    expect(isRelayHostHeader("evil.com:18970", 18970)).toBe(false);
    expect(isRelayHostHeader(undefined, 18970)).toBe(false);
  });

  it("maps allowed https URLs to the relay and leaves everything else alone", () => {
    expect(relayUrlFor("https://stable.dl2.discordapp.net/distro/app/a b.distro?q=1", BASE)).toBe(
      `${BASE}_dl/stable.dl2.discordapp.net/distro/app/a%20b.distro?q=1`,
    );
    expect(relayUrlFor("https://example.com/x", BASE)).toBeNull();
    expect(relayUrlFor("http://stable.dl2.discordapp.net/x", BASE)).toBeNull();
    expect(relayUrlFor("https://stable.dl2.discordapp.net:8443/x", BASE)).toBeNull();
    expect(relayUrlFor("https://user:pw@stable.dl2.discordapp.net/x", BASE)).toBeNull();
    expect(relayUrlFor("https://", BASE)).toBeNull();
  });
});

describe("manifest rewriting", () => {
  const manifest = [
    "{",
    '  "full": { "url": "https://stable.dl2.discordapp.net/distro/app/stable/win/x64/1.0.9272/full.distro", "size": 9007199254740993 },',
    '  "deltas": [ { "url": "https:\\/\\/stable.dl2.discordapp.net\\/distro\\/app\\/d.distro" } ],',
    '  "modules": { "discord_voice": { "full": { "url": "https://stable.dl2.discordapp.net/distro/modules/v.distro" }, "deltas": [] } },',
    '  "https://stable.dl2.discordapp.net/key": "a key is not rewritten",',
    '  "elsewhere": "https://example.com/not-ours",',
    '  "metadata_version": 3',
    "}",
  ].join("\n");

  it("rewrites nested URLs on allowed hosts and keeps everything else byte for byte", () => {
    const result = rewriteManifest(manifest, BASE);
    expect(result?.rewritten).toBe(3);
    const text = result?.text ?? "";
    expect(text).toContain(`"${BASE}_dl/stable.dl2.discordapp.net/distro/app/stable/win/x64/1.0.9272/full.distro"`);
    expect(text).toContain(`"${BASE}_dl/stable.dl2.discordapp.net/distro/app/d.distro"`);
    expect(text).toContain(`"${BASE}_dl/stable.dl2.discordapp.net/distro/modules/v.distro"`);
    // Untouched: keys, other hosts, numbers beyond 2^53 and the layout.
    expect(text).toContain('"https://stable.dl2.discordapp.net/key": "a key is not rewritten"');
    expect(text).toContain('"elsewhere": "https://example.com/not-ours"');
    expect(text).toContain("9007199254740993");
    expect(text.split("\n")).toHaveLength(manifest.split("\n").length);
    expect(() => JSON.parse(text) as unknown).not.toThrow();
  });

  it("returns null for anything that is not JSON", () => {
    expect(rewriteManifest("<html>", BASE)).toBeNull();
    expect(rewriteManifest('{"url": "https://stable.dl2.discordapp.net/x"', BASE)).toBeNull();
  });
});

describe("UpdateRelay", () => {
  const { cert, key } = createSelfSignedCertificate(["updates.discord.com", "stable.dl2.discordapp.net"]);
  const packageBody = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251));
  let upstream: https.Server;
  let upstreamPort: number;
  let tls12Only: https.Server;
  let tls12Port: number;
  let seen: Array<{ host?: string; url?: string; acceptEncoding?: string; connection?: string }> = [];
  let relay: UpdateRelay | null = null;

  function manifestFor(host: string): string {
    return JSON.stringify({
      full: { url: `https://stable.dl2.discordapp.net/distro/app/full.distro`, host },
      required_modules: ["discord_desktop_core"],
    });
  }

  beforeAll(async () => {
    upstream = https.createServer({ cert, key }, (req, res) => {
      seen.push({
        host: req.headers.host,
        url: req.url,
        acceptEncoding: req.headers["accept-encoding"],
        connection: req.headers.connection,
      });
      if (req.headers.host === "updates.discord.com" && req.url?.startsWith("/distributions/")) {
        const body = Buffer.from(manifestFor(req.headers.host));
        // A server that compresses anyway: the relay must still rewrite.
        if (req.url.includes("gzip")) {
          const zipped = gzipSync(body);
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
            "Content-Length": zipped.length,
          });
          res.end(zipped);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length });
        res.end(body);
        return;
      }
      if (req.headers.host === "updates.discord.com" && req.url === "/moved") {
        res.writeHead(302, { Location: "https://stable.dl2.discordapp.net/distro/app/full.distro" });
        res.end();
        return;
      }
      if (req.headers.host === "stable.dl2.discordapp.net" && req.url === "/distro/app/full.distro") {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": packageBody.length });
        res.end(packageBody);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    upstreamPort = await listen(upstream);
    tls12Only = https.createServer({ cert, key, maxVersion: "TLSv1.2" }, (_req, res) => res.end("{}"));
    tls12Port = await listen(tls12Only);
  });

  afterEach(async () => {
    await relay?.close();
    relay = null;
    seen = [];
  });

  afterAll(async () => {
    await closeServer(upstream);
    await closeServer(tls12Only);
  });

  async function start(options: { port?: number; trustCert?: boolean } = {}): Promise<string> {
    relay = new UpdateRelay({
      resolver: staticResolver(),
      getProfile: () => "balanced",
      port: 0,
      upstreamPort: options.port ?? upstreamPort,
      ...(options.trustCert === false ? {} : { ca: cert }),
      allowLoopbackTargets: true,
    });
    await relay.listen();
    return relay.url ?? "";
  }

  /** Sends the path exactly as given (a URL string would have its dot segments resolved first). */
  function get(
    url: string,
    options: { method?: string; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    const match = /^http:\/\/([^/:]+):(\d+)(\/.*)$/.exec(url);
    if (!match) throw new Error(`Bad test URL ${url}`);
    const [, hostname, port, path] = match;
    return new Promise((resolve, reject) => {
      const request = http.request(
        { hostname, port, path, method: options.method ?? "GET", headers: options.headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
          );
          res.on("error", (error) => reject(new Error(`${path ?? ""}: ${error.message}`)));
        },
      );
      request.on("error", reject);
      request.end();
    });
  }

  it("relays the manifest over TLS with the URLs rewritten and a correct Content-Length", async () => {
    const base = await start();
    const response = await get(`${base}distributions/app/manifests/latest?channel=stable&platform=win`, {
      headers: { "Accept-Encoding": "gzip, br" },
    });
    expect(response.status).toBe(200);
    expect(Number(response.headers["content-length"])).toBe(response.body.length);
    const manifest = JSON.parse(response.body.toString("utf8")) as { full: { url: string; host: string } };
    expect(manifest.full.url).toBe(`${base}_dl/stable.dl2.discordapp.net/distro/app/full.distro`);
    expect(manifest.full.host).toBe("updates.discord.com");
    expect(seen[0]).toEqual({
      host: "updates.discord.com",
      url: "/distributions/app/manifests/latest?channel=stable&platform=win",
      acceptEncoding: "identity",
      connection: "keep-alive",
    });

    // The rewritten URL works through the relay and the package arrives untouched.
    const pkg = await get(manifest.full.url);
    expect(pkg.status).toBe(200);
    expect(pkg.body.equals(packageBody)).toBe(true);
    expect(seen[1]).toMatchObject({ host: "stable.dl2.discordapp.net", url: "/distro/app/full.distro" });
    expect(relay?.stats().totalConnections).toBe(2);
    expect(relay?.stats().bytesDown).toBeGreaterThan(packageBody.length);
  });

  it("decodes a compressed manifest before rewriting it", async () => {
    const base = await start();
    const response = await get(`${base}distributions/gzip`);
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(Number(response.headers["content-length"])).toBe(response.body.length);
    expect(response.body.toString("utf8")).toContain(`${base}_dl/stable.dl2.discordapp.net/`);
  });

  it("keeps redirects between allowed hosts on the relay", async () => {
    const base = await start();
    const response = await get(`${base}moved`);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${base}_dl/stable.dl2.discordapp.net/distro/app/full.distro`);
  });

  it("refuses other methods, other hosts, traversal and foreign Host headers without going upstream", async () => {
    const base = await start();
    expect((await get(`${base}distributions/x`, { method: "POST" })).status).toBe(405);
    expect((await get(`${base}_dl/evil.com/x`)).status).toBe(403);
    expect((await get(`${base}_dl/stable.dl2.discordapp.net/%2e%2e/x`)).status).toBe(400);
    expect((await get(`${base}distributions/x`, { headers: { Host: "attacker.example:80" } })).status).toBe(421);
    expect(seen).toEqual([]);
    expect(relay?.stats().totalConnections).toBe(0);
  });

  it("never falls back to TLS 1.2 (the certificate would cross the wire unencrypted)", async () => {
    const base = await start({ port: tls12Port });
    expect((await get(`${base}distributions/app/manifests/latest`)).status).toBe(502);
  });

  it("validates the upstream certificate", async () => {
    const base = await start({ trustCert: false });
    expect((await get(`${base}distributions/app/manifests/latest`)).status).toBe(502);
    expect(seen).toEqual([]);
  });

  it("falls back to another port when the fixed one is taken", async () => {
    const blocker = http.createServer();
    const taken = await listen(blocker);
    try {
      relay = new UpdateRelay({ resolver: staticResolver(), getProfile: () => "light", port: taken });
      await relay.listen();
      expect(relay.port).not.toBeNull();
      expect(relay.port).not.toBe(taken);
      expect(relay.url).toBe(`http://127.0.0.1:${String(relay.port)}/`);
    } finally {
      await closeServer(blocker);
    }
  });
});
