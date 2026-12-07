import { EventEmitter } from "node:events";
import net from "node:net";
import type { TrafficStats } from "@shared/ipc";
import { classifyFirstFlight, passthrough, planFirstFlight, planHttpFlight } from "./first-flight";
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
import type { BypassProfile, Resolver } from "./types";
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
}

interface Tunnel {
  client: net.Socket;
  upstream: net.Socket;
  done: boolean;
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
  readonly #options: Required<Omit<ProxyServerOptions, "resolver" | "getProfile">>;
  readonly #resolver: Resolver;
  readonly #getProfile: () => BypassProfile;
  #server: net.Server | null = null;
  #port: number | null = null;
  readonly #clients = new Set<net.Socket>();
  readonly #tunnels = new Set<Tunnel>();
  #totalConnections = 0;
  #closedBytesUp = 0;
  #closedBytesDown = 0;

  constructor(options: ProxyServerOptions) {
    super();
    this.#resolver = options.resolver;
    this.#getProfile = options.getProfile;
    this.#options = {
      preferredPort: options.preferredPort ?? DEFAULT_PROXY_PORT,
      allowLoopbackTargets: options.allowLoopbackTargets ?? false,
      idleTimeoutMs: options.idleTimeoutMs ?? 5 * 60_000,
      headTimeoutMs: options.headTimeoutMs ?? 15_000,
      connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
      firstFlightWaitMs: options.firstFlightWaitMs ?? 1500,
    };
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
    for (const tunnel of [...this.#tunnels]) this.#closeTunnel(tunnel);
    for (const client of [...this.#clients]) client.destroy();
    await closed;
  }

  stats(): TrafficStats {
    let up = this.#closedBytesUp;
    let down = this.#closedBytesDown;
    for (const tunnel of this.#tunnels) {
      up += tunnel.upstream.bytesWritten;
      down += tunnel.upstream.bytesRead;
    }
    return {
      totalConnections: this.#totalConnections,
      activeConnections: this.#tunnels.size,
      bytesUp: up,
      bytesDown: down,
    };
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
    this.#attach(client, upstream);
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.pipe(client);
    await this.#forwardFirstFlight(client, upstream, rest);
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
   * Waits for the client's first flight (e.g. a TLS ClientHello), sends it
   * fragmented according to the active profile, then pipes the rest.
   */
  #forwardFirstFlight(client: net.Socket, upstream: net.Socket, initial: Buffer): Promise<void> {
    return new Promise((resolve) => {
      let data = initial;
      let waitTimer: NodeJS.Timeout | undefined;
      let flushed = false;

      const flush = (clientEnded: boolean): void => {
        if (flushed) return;
        flushed = true;
        clearTimeout(waitTimer);
        client.off("data", onData);
        client.off("end", onEnd);
        client.pause();
        const flight = classifyFirstFlight(data);
        const plan = flight.kind === "incomplete" ? passthrough(data) : planFirstFlight(data, this.#getProfile());
        writePlan(upstream, plan).then(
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

      if (evaluate()) return;
      client.on("data", onData);
      client.once("end", onEnd);
      client.once("close", () => {
        clearTimeout(waitTimer);
        resolve();
      });
      client.resume();
    });
  }

  #attach(client: net.Socket, upstream: net.Socket): void {
    const tunnel: Tunnel = { client, upstream, done: false };
    this.#tunnels.add(tunnel);
    this.#totalConnections++;
    const close = (): void => this.#closeTunnel(tunnel);
    client.setTimeout(this.#options.idleTimeoutMs);
    upstream.setTimeout(this.#options.idleTimeoutMs);
    upstream.setKeepAlive(true, 30_000);
    client.on("timeout", close);
    upstream.on("timeout", close);
    client.on("close", close);
    upstream.on("close", close);
    client.on("error", close);
    upstream.on("error", close);
  }

  #closeTunnel(tunnel: Tunnel): void {
    if (tunnel.done) return;
    tunnel.done = true;
    this.#tunnels.delete(tunnel);
    this.#closedBytesUp += tunnel.upstream.bytesWritten;
    this.#closedBytesDown += tunnel.upstream.bytesRead;
    tunnel.client.destroy();
    tunnel.upstream.destroy();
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
