import net from "node:net";
import type { TrafficStats } from "@shared/ipc";
import { MAX_FIRST_FLIGHT, planFirstFlight } from "./first-flight";
import { FALLBACK_SILENCE_MS, fallbackLogger, sendAdaptiveFlight, StrategyCache } from "./flight-fallback";
import { findHeadEnd, MAX_HEAD_BYTES, parseAuthority, parseRequestHead } from "./http-head";
import { writePlan } from "./segment-writer";
import { parseClientHello } from "./tls-client-hello";
import { TunnelSet } from "./tunnel-set";
import { noopLog, type BypassProfile, type LogFn, type Resolver } from "./types";
import { connectUpstream } from "./upstream";

/** Dedicated loopback address the local DNS server hands out for app domains. */
export const FORWARDER_HOST = "127.66.77.1";

export interface SniForwarderOptions {
  resolver: Resolver;
  /** The app domain list: anything else is refused, so the forwarder is never an open relay. */
  isAllowed: (hostname: string) => boolean;
  /** Read for every connection, like the proxy. */
  getProfile: () => BypassProfile;
  log?: LogFn;
  host?: string;
  /** 443 in production (required). 0 = OS-assigned (tests). */
  tlsPort?: number;
  /** 80 in production (best effort: plain HTTP is rare for apps). null = no HTTP listener. */
  httpPort?: number | null;
  // Test hooks: where upstream connections go, and whether loopback upstreams are allowed.
  upstreamTlsPort?: number;
  upstreamHttpPort?: number;
  allowLoopbackTargets?: boolean;
  firstFlightTimeoutMs?: number;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** What TLS hosts needed instead of the profile (shared with the proxy). null = no fallback. */
  strategies?: StrategyCache | null;
  fallbackSilenceMs?: number;
}

export class ForwarderPortUnavailableError extends Error {
  override name = "ForwarderPortUnavailableError";
}

type Mode = "tls" | "http";

/**
 * Transparent TCP forwarder for system-wide mode. Apps reach it because the
 * local DNS server answers app domains with FORWARDER_HOST. It reads the first
 * flight, takes the hostname from the TLS SNI (443) or the HTTP Host header
 * (80), resolves it over DoH, connects, sends the first flight fragmented by
 * the active profile, then pipes both ways. TLS is never terminated.
 */
export class SniForwarder {
  readonly #resolver: Resolver;
  readonly #isAllowed: (hostname: string) => boolean;
  readonly #getProfile: () => BypassProfile;
  readonly #log: LogFn;
  readonly #host: string;
  readonly #tlsPort: number;
  readonly #httpPort: number | null;
  readonly #upstreamPorts: Record<Mode, number>;
  readonly #allowLoopbackTargets: boolean;
  readonly #firstFlightTimeoutMs: number;
  readonly #connectTimeoutMs: number;
  readonly #strategies: StrategyCache | null;
  readonly #fallbackSilenceMs: number;
  readonly #tunnels: TunnelSet;
  /** Clients before their tunnel exists, and upstream attempts not yet in a tunnel. */
  readonly #pending = new Set<net.Socket>();
  #servers: Partial<Record<Mode, net.Server>> = {};
  #ports: Record<Mode, number | null> = { tls: null, http: null };

  constructor(options: SniForwarderOptions) {
    this.#resolver = options.resolver;
    this.#isAllowed = options.isAllowed;
    this.#getProfile = options.getProfile;
    this.#log = options.log ?? noopLog;
    this.#host = options.host ?? FORWARDER_HOST;
    this.#tlsPort = options.tlsPort ?? 443;
    this.#httpPort = options.httpPort === undefined ? 80 : options.httpPort;
    this.#upstreamPorts = { tls: options.upstreamTlsPort ?? 443, http: options.upstreamHttpPort ?? 80 };
    this.#allowLoopbackTargets = options.allowLoopbackTargets ?? false;
    this.#firstFlightTimeoutMs = options.firstFlightTimeoutMs ?? 10_000;
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.#strategies = options.strategies === undefined ? new StrategyCache() : options.strategies;
    this.#fallbackSilenceMs = options.fallbackSilenceMs ?? FALLBACK_SILENCE_MS;
    this.#tunnels = new TunnelSet(options.idleTimeoutMs ?? 5 * 60_000);
  }

  get listening(): boolean {
    return this.#ports.tls !== null;
  }

  get ports(): Readonly<Record<Mode, number | null>> {
    return this.#ports;
  }

  get host(): string {
    return this.#host;
  }

  async listen(): Promise<void> {
    if (this.#servers.tls) throw new Error("Already listening");
    try {
      const { server, port } = await listenOn(this.#host, this.#tlsPort, (socket) => this.#onClient(socket, "tls"));
      this.#servers.tls = server;
      this.#ports.tls = port;
    } catch (error) {
      throw new ForwarderPortUnavailableError(error instanceof Error ? error.message : String(error));
    }
    if (this.#httpPort !== null) {
      try {
        const { server, port } = await listenOn(this.#host, this.#httpPort, (socket) => this.#onClient(socket, "http"));
        this.#servers.http = server;
        this.#ports.http = port;
      } catch {
        // Port 80 is often held by IIS/HTTP.sys; HTTPS still works without it.
      }
    }
    this.#log("info", "FORWARDER_LISTENING", `${this.#host}:${this.#ports.tls}`);
  }

  async close(): Promise<void> {
    const servers = Object.values(this.#servers);
    this.#servers = {};
    this.#ports = { tls: null, http: null };
    const closed = Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    this.#tunnels.closeAll();
    for (const socket of [...this.#pending]) socket.destroy();
    await closed;
  }

  stats(): TrafficStats {
    return this.#tunnels.stats();
  }

  #onClient(socket: net.Socket, mode: Mode): void {
    this.#pending.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(this.#firstFlightTimeoutMs, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => this.#pending.delete(socket));

    let data: Buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      data = data.length === 0 ? chunk : Buffer.concat([data, chunk]);
      const host = mode === "tls" ? hostFromClientHello(data) : hostFromHttpHead(data);
      if (host === INCOMPLETE) {
        if (data.length > (mode === "tls" ? MAX_FIRST_FLIGHT : MAX_HEAD_BYTES)) socket.destroy();
        return;
      }
      socket.off("data", onData);
      socket.pause();
      socket.setTimeout(0);
      if (host === null || !this.#isAllowed(host)) {
        socket.destroy();
        return;
      }
      this.#forward(socket, host, data, mode).catch(() => socket.destroy());
    };
    socket.on("data", onData);
  }

  async #forward(client: net.Socket, host: string, firstFlight: Buffer, mode: Mode): Promise<void> {
    const port = this.#upstreamPorts[mode];
    const connect = (): Promise<net.Socket> =>
      connectUpstream(host, port, this.#resolver, {
        timeoutMs: this.#connectTimeoutMs,
        blockLoopback: !this.#allowLoopbackTargets,
      });
    const upstream = await connect();
    if (client.destroyed || !this.#servers.tls) {
      upstream.destroy();
      client.destroy();
      return;
    }
    if (mode === "tls" && this.#strategies) {
      upstream.pause();
      // The client stays in #pending until an attempt wins, so close() still reaches it.
      const result = await sendAdaptiveFlight({
        client,
        firstFlight,
        clientEnded: false,
        upstream,
        reconnect: connect,
        profile: this.#getProfile(),
        cache: this.#strategies,
        cacheKey: `${host}:${String(port)}`,
        // Only app domains reach the forwarder (isAllowed), and they are known to need the split.
        splitRequired: true,
        onFallback: fallbackLogger(this.#log),
        tunnels: this.#tunnels,
        pending: this.#pending,
        isOpen: () => this.#servers.tls !== undefined,
        silenceMs: this.#fallbackSilenceMs,
      });
      this.#pending.delete(client);
      if (result) client.resume();
      return;
    }
    this.#pending.delete(client);
    this.#tunnels.attach(client, upstream);
    upstream.pipe(client);
    try {
      await writePlan(upstream, planFirstFlight(firstFlight, this.#getProfile()));
    } catch {
      upstream.destroy();
      return;
    }
    // Either side may have gone away while the first flight was being written.
    if (isOpen(client) && isOpen(upstream)) {
      client.pipe(upstream);
      client.resume();
    }
  }
}

/** Returned while more bytes are needed (a symbol, so no hostname can collide with it). */
export const INCOMPLETE: unique symbol = Symbol("incomplete");

const isOpen = (socket: net.Socket): boolean => !socket.destroyed;

/** SNI hostname of a complete ClientHello, INCOMPLETE while more bytes are needed, null when unusable. */
export function hostFromClientHello(data: Buffer): string | typeof INCOMPLETE | null {
  const hello = parseClientHello(data);
  if (hello.kind === "incomplete") return INCOMPLETE;
  if (hello.kind !== "client-hello" || hello.info.serverName === null) return null;
  return normalizeHost(hello.info.serverName);
}

/** Host header of a complete origin-form HTTP/1.x request head. */
export function hostFromHttpHead(data: Buffer): string | typeof INCOMPLETE | null {
  const end = findHeadEnd(data);
  if (end === -1) return INCOMPLETE;
  const head = parseRequestHead(data.subarray(0, end));
  if (!head || head.method === "CONNECT" || !head.target.startsWith("/")) return null;
  const hosts = head.headers.filter(([name]) => name.toLowerCase() === "host");
  const value = hosts.length === 1 ? hosts[0]?.[1] : undefined;
  if (!value) return null;
  const authority = parseAuthority(value, 80);
  return authority ? normalizeHost(authority.host) : null;
}

function normalizeHost(name: string): string | null {
  const host = name.trim().toLowerCase().replace(/\.$/, "");
  if (host === "" || net.isIP(host) !== 0) return null;
  return host;
}

function listenOn(
  host: string,
  port: number,
  onClient: (socket: net.Socket) => void,
): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer({ allowHalfOpen: true, noDelay: true }, onClient);
    server.maxConnections = 4096;
    const onError = (error: Error): void => {
      server.close();
      reject(error);
    };
    server.once("error", onError);
    server.listen({ host, port, exclusive: true }, () => {
      server.off("error", onError);
      server.on("error", () => undefined);
      const address = server.address();
      if (address && typeof address === "object") resolve({ server, port: address.port });
      else reject(new Error("Unexpected server address"));
    });
  });
}
