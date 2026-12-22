import { EventEmitter } from "node:events";
import net from "node:net";
import type { TrafficStats } from "@shared/ipc";
import { classifyFirstFlight, planFirstFlight, planHttpFlight } from "./first-flight";
import { FALLBACK_SILENCE_MS, fallbackLogger, sendAdaptiveFlight, StrategyCache } from "./flight-fallback";
import {
  buildOriginRequest,
  findHeadEnd,
  MAX_HEAD_BYTES,
  parseAbsoluteHttpTarget,
  parseAuthority,
  parseRequestHead,
  type RequestHead,
} from "./http-head";
import { buildPacScript, LOOPBACK_HOST, PAC_PATH } from "./pac";
import { writeAsync, writePlan } from "./segment-writer";
import { TunnelSet } from "./tunnel-set";
import { noopLog, type BypassProfile, type LogFn, type Resolver } from "./types";
import { connectUpstream, UpstreamError } from "./upstream";

export const DEFAULT_PROXY_PORT = 18964;

export interface ProxyServerOptions {
  resolver: Resolver;
  /** Read for every new connection, so profile changes apply without a restart. */
  getProfile: () => BypassProfile;
  /** Preferred port; falls back to an OS-assigned port when taken. 0 = always OS-assigned. */
  preferredPort?: number;
  /** Tests only: allow tunnels to loopback targets. */
  allowLoopbackTargets?: boolean;
  idleTimeoutMs?: number;
  headTimeoutMs?: number;
  connectTimeoutMs?: number;
  /** How long to wait for the rest of a partially received first flight. */
  firstFlightWaitMs?: number;
  /**
   * What TLS hosts needed instead of the profile (see flight-fallback.ts); shared
   * with the SNI forwarder. null = no fallback, every hello goes out once.
   */
  strategies?: StrategyCache | null;
  /** Silence after a ClientHello before a gentler strategy joins the race. */
  fallbackSilenceMs?: number;
  /** Hosts known to need their SNI split (app domains): the fallback never sends them an untouched hello. */
  needsSplit?: (hostname: string) => boolean;
  log?: LogFn;
}

export class PortUnavailableError extends Error {
  override name = "PortUnavailableError";
}

type ProxyEvents = { error: [Error] };

/**
 * Local HTTP proxy (CONNECT + absolute-URI requests) bound to 127.0.0.1 only.
 * After the first client flight has been forwarded, sockets are simply piped.
 */
export class ProxyServer extends EventEmitter<ProxyEvents> {
  readonly #options: Required<
    Omit<ProxyServerOptions, "resolver" | "getProfile" | "strategies" | "needsSplit" | "log">
  >;
  readonly #resolver: Resolver;
  readonly #getProfile: () => BypassProfile;
  readonly #strategies: StrategyCache | null;
  readonly #needsSplit: (hostname: string) => boolean;
  readonly #onFallback: ReturnType<typeof fallbackLogger>;
  #server: net.Server | null = null;
  #port: number | null = null;
  readonly #clients = new Set<net.Socket>();
  /** Upstream connections whose first flight is not settled yet (not in the tunnel set). */
  readonly #pendingUpstreams = new Set<net.Socket>();
  readonly #tunnels: TunnelSet;

  constructor(options: ProxyServerOptions) {
    super();
    this.#resolver = options.resolver;
    this.#getProfile = options.getProfile;
    this.#strategies = options.strategies === undefined ? new StrategyCache() : options.strategies;
    this.#needsSplit = options.needsSplit ?? (() => false);
    this.#onFallback = fallbackLogger(options.log ?? noopLog);
    this.#options = {
      preferredPort: options.preferredPort ?? DEFAULT_PROXY_PORT,
      allowLoopbackTargets: options.allowLoopbackTargets ?? false,
      idleTimeoutMs: options.idleTimeoutMs ?? 5 * 60_000,
      headTimeoutMs: options.headTimeoutMs ?? 15_000,
      connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
      firstFlightWaitMs: options.firstFlightWaitMs ?? 1500,
      fallbackSilenceMs: options.fallbackSilenceMs ?? FALLBACK_SILENCE_MS,
    };
    this.#tunnels = new TunnelSet(this.#options.idleTimeoutMs);
  }

  get port(): number | null {
    return this.#port;
  }

  async listen(): Promise<number> {
    if (this.#server) throw new Error("Already listening");
    const server = net.createServer({ allowHalfOpen: true, noDelay: true }, (socket) => this.#onClient(socket));
    server.maxConnections = 4096;
    let port: number;
    try {
      port = await listenOn(server, this.#options.preferredPort);
    } catch (error) {
      if (this.#options.preferredPort === 0) throw new PortUnavailableError(errorMessage(error));
      try {
        port = await listenOn(server, 0);
      } catch (fallbackError) {
        throw new PortUnavailableError(errorMessage(fallbackError));
      }
    }
    server.on("error", (error) => this.emit("error", error));
    this.#server = server;
    this.#port = port;
    return port;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    this.#tunnels.closeAll();
    for (const upstream of [...this.#pendingUpstreams]) upstream.destroy();
    this.#pendingUpstreams.clear();
    for (const client of [...this.#clients]) client.destroy();
    await closed;
  }

  stats(): TrafficStats {
    return this.#tunnels.stats();
  }

  #onClient(socket: net.Socket): void {
    this.#clients.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(this.#options.headTimeoutMs);
    const onHeadTimeout = (): void => {
      socket.destroy();
    };
    socket.on("timeout", onHeadTimeout);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => this.#clients.delete(socket));

    let buffered: Buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
      const end = findHeadEnd(buffered);
      if (end === -1) {
        if (buffered.length > MAX_HEAD_BYTES) {
          socket.off("data", onData);
          this.#respond(socket, 431, "Request Header Fields Too Large");
        }
        return;
      }
      socket.off("data", onData);
      socket.pause();
      socket.off("timeout", onHeadTimeout);
      const head = parseRequestHead(buffered.subarray(0, end));
      const rest = buffered.subarray(end);
      if (!head) {
        this.#respond(socket, 400, "Bad Request");
        return;
      }
      this.#route(socket, head, rest).catch(() => socket.destroy());
    };
    socket.on("data", onData);
  }

  async #route(client: net.Socket, head: RequestHead, rest: Buffer): Promise<void> {
    if (head.method === "CONNECT") {
      await this.#handleConnect(client, head, rest);
      return;
    }
    if (head.target.startsWith("/")) {
      const path = head.target.split("?")[0];
      if ((head.method === "GET" || head.method === "HEAD") && path === PAC_PATH) {
        this.#servePac(client, head.method === "HEAD");
      } else {
        this.#respond(client, 404, "Not Found");
      }
      return;
    }
    const target = parseAbsoluteHttpTarget(head.target);
    if (!target) {
      this.#respond(client, 400, "Bad Request");
      return;
    }
    const upstream = await this.#openUpstream(client, target.host, target.port);
    if (!upstream) return;
    this.#attach(client, upstream);
    upstream.pipe(client);
    try {
      await writePlan(upstream, planHttpFlight(buildOriginRequest(head, target), this.#getProfile()));
      if (rest.length > 0) await writeAsync(upstream, rest);
    } catch {
      upstream.destroy();
      return;
    }
    client.pipe(upstream);
  }

  async #handleConnect(client: net.Socket, head: RequestHead, rest: Buffer): Promise<void> {
    const target = parseAuthority(head.target);
    if (!target) {
      this.#respond(client, 400, "Bad Request");
      return;
    }
    const upstream = await this.#openUpstream(client, target.host, target.port);
    if (!upstream) return;
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    await this.#forwardFirstFlight(client, upstream, rest, target);
  }

  #connectAgain(host: string, port: number): Promise<net.Socket> {
    return connectUpstream(host, port, this.#resolver, {
      timeoutMs: this.#options.connectTimeoutMs,
      blockLoopback: !this.#options.allowLoopbackTargets,
    });
  }

  /** Connects upstream or answers the client with an error; null means "handled". */
  async #openUpstream(client: net.Socket, host: string, port: number): Promise<net.Socket | null> {
    let upstream: net.Socket;
    try {
      upstream = await connectUpstream(host, port, this.#resolver, {
        timeoutMs: this.#options.connectTimeoutMs,
        blockLoopback: !this.#options.allowLoopbackTargets,
      });
    } catch (error) {
      if (error instanceof UpstreamError && error.reason === "blocked") this.#respond(client, 403, "Forbidden");
      else if (error instanceof UpstreamError && error.reason === "timeout")
        this.#respond(client, 504, "Gateway Timeout");
      else this.#respond(client, 502, "Bad Gateway");
      return null;
    }
    if (client.destroyed || !this.#server) {
      upstream.destroy();
      client.destroy();
      return null;
    }
    return upstream;
  }

  /**
   * Waits for the client's first flight (e.g. a TLS ClientHello) and sends it
   * fragmented according to the active profile, then pipes the rest. A TLS
   * hello goes through sendAdaptiveFlight (gentler retries when the server
   * resets it); a server that speaks first (SSH, SMTP...) is relayed as is.
   * Until then the idle timeout applies: a client that never sends its first
   * flight does not hold the sockets.
   */
  #forwardFirstFlight(
    client: net.Socket,
    upstream: net.Socket,
    initial: Buffer,
    target: { host: string; port: number },
  ): Promise<void> {
    return new Promise((resolve) => {
      let data = initial;
      let waitTimer: NodeJS.Timeout | undefined;
      let flushed = false;
      let serverSpoke = false;
      this.#pendingUpstreams.add(upstream);

      const stopWatchingUpstream = (): void => {
        clearTimeout(waitTimer);
        clearTimeout(idleTimer);
        upstream.off("data", onUpstreamData);
        upstream.off("end", abandon);
        upstream.off("close", abandon);
        upstream.off("error", abandon);
        upstream.pause();
        this.#pendingUpstreams.delete(upstream);
      };
      const flush = (clientEnded: boolean): void => {
        if (flushed) return;
        flushed = true;
        client.off("data", onData);
        client.off("end", onEnd);
        client.off("close", onClientClose);
        client.pause();
        stopWatchingUpstream();
        if (client.destroyed || upstream.destroyed || !this.#server) {
          client.destroy();
          upstream.destroy();
          resolve();
          return;
        }
        const profile = this.#getProfile();
        if (this.#strategies && !serverSpoke && classifyFirstFlight(data).kind === "tls") {
          void sendAdaptiveFlight({
            client,
            firstFlight: data,
            clientEnded,
            upstream,
            reconnect: () => this.#connectAgain(target.host, target.port),
            profile,
            cache: this.#strategies,
            cacheKey: `${target.host.toLowerCase()}:${String(target.port)}`,
            splitRequired: this.#needsSplit(target.host),
            onFallback: this.#onFallback,
            tunnels: this.#tunnels,
            pending: this.#pendingUpstreams,
            isOpen: () => this.#server !== null,
            silenceMs: this.#options.fallbackSilenceMs,
          }).then(() => resolve());
          return;
        }
        this.#attach(client, upstream);
        upstream.pipe(client);
        // An incomplete flight is classified as such by planFirstFlight too: it goes out untouched.
        writePlan(upstream, planFirstFlight(data, profile)).then(
          () => {
            if (clientEnded) upstream.end();
            else if (!client.destroyed && !upstream.destroyed) client.pipe(upstream);
            resolve();
          },
          () => {
            upstream.destroy();
            resolve();
          },
        );
      };
      const evaluate = (): boolean => {
        if (classifyFirstFlight(data).kind !== "incomplete") {
          flush(false);
          return true;
        }
        if (data.length > 0 && !waitTimer) waitTimer = setTimeout(() => flush(false), this.#options.firstFlightWaitMs);
        return false;
      };
      const onData = (chunk: Buffer): void => {
        data = data.length === 0 ? chunk : Buffer.concat([data, chunk]);
        evaluate();
      };
      const onEnd = (): void => flush(true);
      const onClientClose = (): void => {
        if (flushed) return;
        flushed = true;
        stopWatchingUpstream();
        upstream.destroy();
        resolve();
      };
      // The server talks before the client: not a TLS hello to adapt, so relay plainly from here.
      function onUpstreamData(chunk: Buffer): void {
        serverSpoke = true;
        upstream.pause();
        upstream.unshift(chunk);
        flush(false);
      }
      // The server closed before anything was sent, or the client never sent its first flight.
      const abandon = (): void => {
        if (flushed) return;
        flushed = true;
        client.off("data", onData);
        client.off("end", onEnd);
        client.off("close", onClientClose);
        stopWatchingUpstream();
        upstream.destroy();
        client.destroy();
        resolve();
      };
      const idleTimer = setTimeout(abandon, this.#options.idleTimeoutMs);

      upstream.on("data", onUpstreamData);
      upstream.once("end", abandon);
      upstream.once("close", abandon);
      upstream.on("error", abandon);
      if (evaluate()) return;
      client.on("data", onData);
      client.once("end", onEnd);
      client.once("close", onClientClose);
      client.resume();
    });
  }

  #attach(client: net.Socket, upstream: net.Socket): void {
    this.#tunnels.attach(client, upstream);
  }

  #servePac(client: net.Socket, headOnly: boolean): void {
    const port = this.#port;
    if (port === null) {
      client.destroy();
      return;
    }
    const body = buildPacScript(port);
    const head = [
      "HTTP/1.1 200 OK",
      "Content-Type: application/x-ns-proxy-autoconfig",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "Cache-Control: no-store",
      "X-Content-Type-Options: nosniff",
      "Connection: close",
      "",
      "",
    ].join("\r\n");
    this.#finish(client, headOnly ? head : head + body);
  }

  #respond(client: net.Socket, status: number, reason: string): void {
    const body = `${status} ${reason}\n`;
    this.#finish(
      client,
      `HTTP/1.1 ${status} ${reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
    );
  }

  /** Sends a final response and closes politely, draining whatever the client still sends. */
  #finish(client: net.Socket, text: string): void {
    if (client.destroyed) return;
    client.setTimeout(5_000);
    client.on("timeout", () => client.destroy());
    client.on("end", () => client.destroy());
    client.resume();
    client.end(text, "latin1");
  }
}

function listenOn(server: net.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const address = server.address();
      if (address && typeof address === "object") resolve(address.port);
      else reject(new Error("Unexpected server address"));
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: LOOPBACK_HOST, port, exclusive: true });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
