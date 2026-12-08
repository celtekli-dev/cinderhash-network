import http from "node:http";
import type net from "node:net";
import { pipeline } from "node:stream";
import tls from "node:tls";
import zlib from "node:zlib";
import type { TrafficStats } from "@shared/ipc";
import { BypassSocket } from "./bypass-socket";
import { noopLog, type BypassProfile, type LogFn, type Resolver } from "./types";
import { connectUpstream } from "./upstream";

/**
 * Local plain-HTTP relay for Discord's desktop updater.
 *
 * Why it exists: the updater speaks TLS 1.2 only. In TLS 1.2 the server
 * certificate crosses the wire unencrypted, and DPI that resets connections on
 * the certificate (name "discord…") cannot be beaten by splitting what the
 * client sends. The updater reads its base URL from NEW_UPDATE_ENDPOINT in
 * Discord's settings.json, so the app points it here and this relay fetches the
 * same URLs over TLS 1.3 (certificate encrypted), with the usual first-flight
 * fragmentation, DoH resolution and full certificate validation.
 *
 * Routes: `/<path>` → https://updates.discord.com/<path>;
 * `/_dl/<host>/<path>` → https://<host>/<path> for the download hosts below.
 * Update manifests (JSON from updates.discord.com) have their download URLs
 * rewritten to the `/_dl/` form; package bodies stream through untouched (the
 * updater checks their hashes from the manifest). Only GET/HEAD, only requests
 * addressed to the relay itself (Host header), never a path or host in the log.
 */

export const UPDATE_RELAY_HOST = "127.0.0.1";
/**
 * 0 = a fresh OS-assigned port every session. A fixed, well-known port would let
 * another local account pre-bind it and serve its own manifest after a crash.
 */
export const UPDATE_RELAY_PORT = 0;
/** Discord's default NEW_UPDATE_ENDPOINT host. */
export const DISCORD_UPDATE_HOST = "updates.discord.com";
export const DOWNLOAD_PREFIX = "/_dl/";
/** Update manifests are a few tens of KB; anything bigger is refused rather than buffered. */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_TARGET_LENGTH = 4096;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Hosts the relay fetches from: the update API and Discord's download hosts
 * (`<channel>.dl2.discordapp.net` is what the manifests point at;
 * `dl.discordapp.net` / `dl2.discordapp.net` serve installers and full
 * packages). Not all of `*.discordapp.net`: that also covers user content
 * (media, attachments), which the updater never needs.
 */
export function isRelayHost(host: string): boolean {
  if (host === DISCORD_UPDATE_HOST || host === "dl.discordapp.net" || host === "dl2.discordapp.net") return true;
  const suffix = ".dl2.discordapp.net";
  return host.endsWith(suffix) && LABEL.test(host.slice(0, -suffix.length));
}

export type RelayRoute =
  | { ok: true; host: string; path: string; /** A manifest candidate: its JSON gets rewritten. */ rewritable: boolean }
  | { ok: false; status: 400 | 403 };

/** Printable ASCII only: no spaces, control characters or raw non-ASCII. */
const SAFE_TARGET = /^\/[\x21-\x7e]*$/;
/** Encoded slash, backslash or NUL: never needed by the updater, only by tricks. */
const ENCODED_SEPARATOR = /%(?:2f|5c|00)/i;

function isDotSegment(segment: string): boolean {
  const decoded = segment.replace(/%2e/gi, ".");
  return decoded === "." || decoded === "..";
}

/** Maps an origin-form request target to the upstream host and path, or a refusal status. */
export function routeRequest(target: string): RelayRoute {
  if (
    target.length > MAX_TARGET_LENGTH ||
    !SAFE_TARGET.test(target) ||
    target.includes("\\") ||
    target.includes("#") ||
    ENCODED_SEPARATOR.test(target)
  ) {
    return { ok: false, status: 400 };
  }
  const query = target.indexOf("?");
  const path = query === -1 ? target : target.slice(0, query);
  if (path.split("/").some(isDotSegment)) return { ok: false, status: 400 };

  if (!target.startsWith(DOWNLOAD_PREFIX)) {
    return { ok: true, host: DISCORD_UPDATE_HOST, path: target, rewritable: true };
  }
  const rest = target.slice(DOWNLOAD_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return { ok: false, status: 400 };
  const host = rest.slice(0, slash).toLowerCase();
  if (!isRelayHost(host)) return { ok: false, status: 403 };
  return { ok: true, host, path: rest.slice(slash), rewritable: false };
}

/** Requests must be addressed to the relay itself: a page whose name was rebound to 127.0.0.1 is refused. */
export function isRelayHostHeader(value: string | undefined, port: number): boolean {
  const host = value?.toLowerCase();
  return host === `${UPDATE_RELAY_HOST}:${port}` || host === `localhost:${port}`;
}

export function relayBaseUrl(port: number): string {
  return `http://${UPDATE_RELAY_HOST}:${port}/`;
}

/** The relay form of an https URL on an allowed host, or null when it must stay as it is. */
export function relayUrlFor(url: string, base: string): string | null {
  if (!/^https:\/\//i.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;
  const host = parsed.hostname.toLowerCase();
  if (!isRelayHost(host)) return null;
  return `${base}${DOWNLOAD_PREFIX.slice(1)}${host}${parsed.pathname}${parsed.search}`;
}

/** A string token of a document already known to be valid JSON (keys and values alike). */
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

/** A token followed by ":" is an object key. */
function isKeyAt(text: string, end: number): boolean {
  let i = end;
  while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++;
  return text[i] === ":";
}

/**
 * Rewrites every string value of a JSON document that is an https URL on an
 * allowed host. Works on the text, so numbers, key order and formatting stay
 * byte-for-byte (a parse/stringify round trip could round large numbers).
 * null = not JSON (send it on untouched).
 */
export function rewriteManifest(text: string, base: string): { text: string; rewritten: number } | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  let rewritten = 0;
  const output = text.replace(JSON_STRING, (token: string, offset: number) => {
    if (isKeyAt(text, offset + token.length)) return token;
    const value: unknown = JSON.parse(token);
    if (typeof value !== "string") return token;
    const relayed = relayUrlFor(value, base);
    if (relayed === null) return token;
    rewritten++;
    return JSON.stringify(relayed);
  });
  return { text: output, rewritten };
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Raw header list minus hop-by-hop headers (and any header the Connection header names). */
function endToEndHeaders(raw: readonly string[], drop: ReadonlySet<string> = new Set()): string[] {
  const named = new Set<string>();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (raw[i]?.toLowerCase() === "connection") {
      for (const token of (raw[i + 1] ?? "").split(",")) named.add(token.trim().toLowerCase());
    }
  }
  const out: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || named.has(lower) || drop.has(lower)) continue;
    out.push(name, raw[i + 1] ?? "");
  }
  return out;
}

function headerValue(raw: readonly string[], name: string): string | undefined {
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (raw[i]?.toLowerCase() === name) return raw[i + 1];
  }
  return undefined;
}

function decodeBody(body: Buffer, encoding: string | undefined): Buffer | null {
  switch ((encoding ?? "identity").trim().toLowerCase()) {
    case "":
    case "identity":
      return body;
    case "gzip":
    case "x-gzip":
      return zlib.gunzipSync(body);
    case "deflate":
      return zlib.inflateSync(body);
    case "br":
      return zlib.brotliDecompressSync(body);
    default:
      return null;
  }
}

/** One upstream request on its own TLS connection. */
interface Exchange {
  upstream: tls.TLSSocket;
  /** The whole response was read: errors after this point no longer matter. */
  done: boolean;
}

/** Everything was read: close the connection gracefully (destroyed if the server lingers). */
function finishExchange(exchange: Exchange): void {
  exchange.done = true;
  exchange.upstream.setTimeout(5_000, () => exchange.upstream.destroy());
  exchange.upstream.end();
}

function reply(res: http.ServerResponse, status: number, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(`${status} ${http.STATUS_CODES[status] ?? ""}\n`);
}

export interface UpdateRelayOptions {
  /** DoH resolution (never the system resolver, which would send the name back to us). */
  resolver: Resolver;
  /** Read for every upstream connection, like the proxy. */
  getProfile: () => BypassProfile;
  log?: LogFn;
  host?: string;
  /** Defaults to UPDATE_RELAY_PORT (OS-assigned). */
  port?: number;
  // Test hooks.
  upstreamPort?: number;
  ca?: string | Buffer;
  allowLoopbackTargets?: boolean;
  connectTimeoutMs?: number;
  /** No upstream byte for this long ends the request. */
  idleTimeoutMs?: number;
}

export class UpdateRelay {
  readonly #resolver: Resolver;
  readonly #getProfile: () => BypassProfile;
  readonly #log: LogFn;
  readonly #host: string;
  readonly #preferredPort: number;
  readonly #upstreamPort: number;
  readonly #ca: string | Buffer | undefined;
  readonly #allowLoopbackTargets: boolean;
  readonly #connectTimeoutMs: number;
  readonly #idleTimeoutMs: number;
  readonly #upstreams = new Set<net.Socket>();
  #server: http.Server | null = null;
  #port: number | null = null;
  #totalConnections = 0;
  #closedBytesUp = 0;
  #closedBytesDown = 0;

  constructor(options: UpdateRelayOptions) {
    this.#resolver = options.resolver;
    this.#getProfile = options.getProfile;
    this.#log = options.log ?? noopLog;
    this.#host = options.host ?? UPDATE_RELAY_HOST;
    this.#preferredPort = options.port ?? UPDATE_RELAY_PORT;
    this.#upstreamPort = options.upstreamPort ?? 443;
    this.#ca = options.ca;
    this.#allowLoopbackTargets = options.allowLoopbackTargets ?? false;
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.#idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
  }

  get listening(): boolean {
    return this.#port !== null;
  }

  get port(): number | null {
    return this.#port;
  }

  /** What NEW_UPDATE_ENDPOINT is set to while the relay runs. */
  get url(): string | null {
    return this.#port === null ? null : relayBaseUrl(this.#port);
  }

  async listen(): Promise<void> {
    if (this.#server) throw new Error("Already listening");
    let listened: { server: http.Server; port: number };
    try {
      listened = await this.#listenOn(this.#preferredPort);
    } catch (error) {
      if (this.#preferredPort === 0) throw error;
      // Another program holds the fixed port: any free one will do, Discord is told which.
      listened = await this.#listenOn(0);
    }
    this.#server = listened.server;
    this.#port = listened.port;
    this.#log("info", "UPDATE_RELAY_LISTENING", `${this.#host}:${listened.port}`);
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    for (const socket of [...this.#upstreams]) socket.destroy();
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }

  stats(): TrafficStats {
    let up = this.#closedBytesUp;
    let down = this.#closedBytesDown;
    for (const socket of this.#upstreams) {
      up += socket.bytesWritten;
      down += socket.bytesRead;
    }
    return {
      totalConnections: this.#totalConnections,
      activeConnections: this.#upstreams.size,
      bytesUp: up,
      bytesDown: down,
    };
  }

  #listenOn(port: number): Promise<{ server: http.Server; port: number }> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.#onRequest(req, res));
      server.maxConnections = 64;
      server.headersTimeout = 15_000;
      server.requestTimeout = 30_000;
      server.keepAliveTimeout = 5_000;
      const onError = (error: Error): void => {
        server.close();
        reject(error);
      };
      server.once("error", onError);
      server.listen({ host: this.#host, port, exclusive: true }, () => {
        server.off("error", onError);
        server.on("error", () => undefined);
        server.on("clientError", (_error, socket) => socket.destroy());
        const address = server.address();
        if (address && typeof address === "object") resolve({ server, port: address.port });
        else reject(new Error("Unexpected server address"));
      });
    });
  }

  #onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const port = this.#port;
    if (port === null) {
      reply(res, 503);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      reply(res, 405, { Allow: "GET, HEAD" });
      return;
    }
    if (!isRelayHostHeader(req.headers.host, port)) {
      reply(res, 421);
      return;
    }
    const route = routeRequest(req.url ?? "");
    if (!route.ok) {
      reply(res, route.status);
      return;
    }
    this.#relay(req, res, route, relayBaseUrl(port)).catch(() => reply(res, 502));
  }

  async #relay(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Extract<RelayRoute, { ok: true }>,
    base: string,
  ): Promise<void> {
    const upstream = await this.#connect(route.host);
    if (res.destroyed || this.#server === null) {
      upstream.destroy();
      return;
    }
    const exchange: Exchange = { upstream, done: false };
    res.once("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });

    // Bodies of GET/HEAD are ignored, so their framing headers go too. "keep-alive": a server
    // that closes first can reset the connection before we have read its last bytes; we close
    // it ourselves once the response is complete (see finishExchange).
    const drop = new Set(["host", "content-length", ...(route.rewritable ? ["accept-encoding"] : [])]);
    const headers = [
      "Host",
      route.host,
      ...endToEndHeaders(req.rawHeaders, drop),
      ...(route.rewritable ? ["Accept-Encoding", "identity"] : []),
      "Connection",
      "keep-alive",
    ];
    const request = http.request({
      method: req.method,
      path: route.path,
      headers,
      setHost: false,
      createConnection: () => upstream,
    });
    request.setTimeout(this.#idleTimeoutMs, () => request.destroy(new Error("Upstream timeout")));
    request.once("error", () => {
      if (exchange.done) return;
      upstream.destroy();
      reply(res, 502);
    });
    request.once("response", (response) => this.#respond(req, res, route, base, response, exchange));
    request.end();
  }

  #respond(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Extract<RelayRoute, { ok: true }>,
    base: string,
    response: http.IncomingMessage,
    exchange: Exchange,
  ): void {
    const { upstream } = exchange;
    const status = response.statusCode ?? 502;
    const headers = endToEndHeaders(response.rawHeaders);
    // Redirects between allowed hosts stay on the relay.
    for (let i = 0; i + 1 < headers.length; i += 2) {
      if (headers[i]?.toLowerCase() === "location") {
        headers[i + 1] = relayUrlFor(headers[i + 1] ?? "", base) ?? headers[i + 1] ?? "";
      }
    }
    const contentType = headerValue(headers, "content-type")?.toLowerCase();
    const manifest =
      route.rewritable && status >= 200 && status < 300 && (!contentType || contentType.includes("json"));

    if (!manifest) {
      res.writeHead(status, headers);
      pipeline(response, res, (error) => {
        if (error) upstream.destroy();
        else finishExchange(exchange);
      });
      return;
    }
    if (req.method === "HEAD") {
      // The rewritten length is unknown without the body.
      res.writeHead(status, endToEndHeaders(headers, new Set(["content-length"])));
      res.end();
      response.resume();
      response.once("end", () => finishExchange(exchange));
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    const fail = (): void => {
      if (failed) return;
      failed = true;
      upstream.destroy();
      reply(res, 502);
    };
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_MANIFEST_BYTES) fail();
      else chunks.push(chunk);
    });
    response.once("error", fail);
    response.once("end", () => {
      if (failed) return;
      finishExchange(exchange);
      const original = Buffer.concat(chunks);
      let decoded: Buffer | null;
      try {
        decoded = decodeBody(original, headerValue(headers, "content-encoding"));
      } catch {
        decoded = null;
      }
      const result = decoded ? rewriteManifest(decoded.toString("utf8"), base) : null;
      if (!result || result.rewritten === 0) {
        res.writeHead(status, headers);
        res.end(original);
        return;
      }
      const body = Buffer.from(result.text, "utf8");
      const kept = endToEndHeaders(headers, new Set(["content-length", "content-encoding"]));
      res.writeHead(status, [...kept, "Content-Length", String(body.length)]);
      res.end(body);
    });
  }

  /** TLS 1.3 only (the certificate is encrypted), DoH-resolved, first flight fragmented. */
  async #connect(host: string): Promise<tls.TLSSocket> {
    const raw = await connectUpstream(host, this.#upstreamPort, this.#resolver, {
      timeoutMs: this.#connectTimeoutMs,
      blockLoopback: !this.#allowLoopbackTargets,
    });
    this.#track(raw);
    const socket = tls.connect({
      socket: new BypassSocket(raw, this.#getProfile()),
      servername: host,
      minVersion: "TLSv1.3",
      ALPNProtocols: ["http/1.1"],
      ...(this.#ca ? { ca: this.#ca } : {}),
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("TLS handshake timeout")), this.#connectTimeoutMs);
        socket.once("secureConnect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
    } catch (error) {
      socket.destroy();
      throw error;
    }
    socket.on("error", () => socket.destroy());
    return socket;
  }

  #track(socket: net.Socket): void {
    this.#upstreams.add(socket);
    this.#totalConnections++;
    socket.once("close", () => {
      this.#upstreams.delete(socket);
      this.#closedBytesUp += socket.bytesWritten;
      this.#closedBytesDown += socket.bytesRead;
    });
  }
}
