import dgram from "node:dgram";
import net from "node:net";
import {
  buildAnswer,
  buildErrorAnswer,
  buildFormatError,
  decodeResponse,
  DNS_CLASS_IN,
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
  DNS_TYPE_HTTPS,
  DNS_TYPE_SVCB,
  ipv4Bytes,
  mapTtls,
  minimumTtl,
  parseQuery,
  RCODE_NOERROR,
  RCODE_NOTIMP,
  RCODE_NXDOMAIN,
  RCODE_SERVFAIL,
  responseRcode,
  syntheticSoa,
  truncateAnswer,
  udpPayloadLimit,
  withId,
  type DnsQuery,
} from "./dns-wire";
import type { DomainMatcher } from "./domain-matcher";
import { noopLog, type LogFn } from "./types";

export const DNS_PORT = 53;

/** Sends a raw DNS message upstream (DoH) and returns the raw answer. */
export interface DnsTransport {
  query(message: Buffer): Promise<Buffer>;
}

export interface DnsPolicy {
  /** The app domain list. */
  matcher: DomainMatcher;
  /** IPv4 address app domains resolve to (the SNI forwarder), or null for a plain relay. */
  redirectTo: string | null;
}

export interface DnsBindAddress {
  address: string;
  /** A required address that cannot be bound fails listen(); an optional one is skipped. */
  required: boolean;
}

export interface LocalDnsServerOptions {
  transport: DnsTransport;
  /** Read for every query, so connect/disconnect and list changes apply at once. */
  getPolicy: () => DnsPolicy;
  addresses?: DnsBindAddress[];
  /** 53 in production; 0 = OS-assigned (tests), the same port is then used for every socket. */
  port?: number;
  /**
   * TTL of synthesized answers and cap for relayed app-domain answers. Short, so
   * switching between relay and redirect takes effect quickly without a cache flush.
   */
  appTtlSeconds?: number;
  /**
   * Answer SERVFAIL after this long. Windows has no other server for the listed
   * names (the NRPT rule names only us), so a clear failure beats a hang.
   */
  relayTimeoutMs?: number;
  now?: () => number;
  log?: LogFn;
}

export class DnsPortUnavailableError extends Error {
  override name = "DnsPortUnavailableError";
}

interface CacheEntry {
  answer: Buffer;
  storedAt: number;
  expiresAt: number;
}

/**
 * IPv4 loopback only: it is the one name server the Windows rules point at, so
 * it is required (nothing listens on ::1, nothing there to hijack).
 */
export const DEFAULT_DNS_ADDRESSES: readonly DnsBindAddress[] = [{ address: "127.0.0.1", required: true }];

const MAX_CACHE_ENTRIES = 4000;
const MAX_CACHE_TTL_S = 1800;
const NEGATIVE_TTL_S = 30;
const MAX_INFLIGHT = 1024;
const MAX_TCP_CLIENTS = 256;
const TCP_IDLE_MS = 10_000;
const MAX_TCP_MESSAGE = 65_535;

/**
 * Local DNS server for system-wide mode, on loopback only. Windows sends it
 * only the listed app domains (NRPT rules). While the forwarder runs (connected)
 * they are answered locally (A = forwarder address, AAAA/HTTPS/SVCB = no data);
 * otherwise they get their real answers over DoH, so apps keep working, just
 * unprotected. Anything else that still arrives is relayed unchanged over DoH.
 * Answers are cached by TTL; DoH trouble yields a quick SERVFAIL. Queried names
 * are never logged.
 *
 * Sockets: `exclusive: true` only affects Node's cluster handle sharing, not
 * Windows. What keeps another program off 127.0.0.1:53 while we hold it is
 * Windows itself (default socket security refuses a second bind of the same
 * address, even with SO_REUSEADDR); while the app is not running, the port is
 * free for anyone. See SECURITY.md.
 */
export class LocalDnsServer {
  readonly #transport: DnsTransport;
  readonly #getPolicy: () => DnsPolicy;
  readonly #addresses: DnsBindAddress[];
  readonly #port: number;
  readonly #appTtl: number;
  readonly #relayTimeoutMs: number;
  readonly #now: () => number;
  readonly #log: LogFn;
  readonly #cache = new Map<string, CacheEntry>();
  readonly #inflight = new Map<string, Promise<Buffer | null>>();
  readonly #udp: dgram.Socket[] = [];
  readonly #tcp: net.Server[] = [];
  readonly #tcpClients = new Set<net.Socket>();
  #bound: Array<{ address: string; port: number }> = [];
  #pending = 0;
  #closed = false;

  constructor(options: LocalDnsServerOptions) {
    this.#transport = options.transport;
    this.#getPolicy = options.getPolicy;
    this.#addresses = options.addresses ?? [...DEFAULT_DNS_ADDRESSES];
    this.#port = options.port ?? DNS_PORT;
    this.#appTtl = options.appTtlSeconds ?? 15;
    this.#relayTimeoutMs = options.relayTimeoutMs ?? 2000;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? noopLog;
  }

  get listening(): boolean {
    return this.#bound.length > 0;
  }

  /** Addresses actually bound (UDP and TCP share the port). */
  get boundAddresses(): ReadonlyArray<{ address: string; port: number }> {
    return this.#bound;
  }

  async listen(): Promise<void> {
    if (this.#bound.length > 0) throw new Error("Already listening");
    this.#closed = false;
    let port = this.#port;
    const bound: Array<{ address: string; port: number }> = [];
    try {
      for (const { address, required } of this.#addresses) {
        // OS-assigned port (tests): the number picked for UDP may be in use for TCP, so try a few.
        let attempts = port === 0 ? 10 : 1;
        for (;;) {
          let udp: dgram.Socket | null = null;
          try {
            udp = await bindUdp(address, port);
            const udpPort = udp.address().port;
            const tcp = await listenTcp(address, udpPort, (socket) => this.#onTcpClient(socket));
            this.#udp.push(udp);
            this.#tcp.push(tcp);
            port = udpPort;
            bound.push({ address, port });
            break;
          } catch (error) {
            udp?.close();
            if (--attempts > 0) continue;
            if (required) throw error;
            break;
          }
        }
      }
    } catch (error) {
      await this.close();
      throw new DnsPortUnavailableError(error instanceof Error ? error.message : String(error));
    }
    for (const socket of this.#udp) {
      socket.on("message", (message, remote) => this.#onUdp(socket, message, remote));
      // A late send error (the asker went away) must not crash the process.
      socket.on("error", () => undefined);
    }
    this.#bound = bound;
    this.#log("info", "DNS_SERVER_LISTENING", bound.map((b) => formatHostPort(b.address, b.port)).join(", "));
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#bound = [];
    for (const client of this.#tcpClients) client.destroy();
    const udp = this.#udp.splice(0);
    const tcp = this.#tcp.splice(0);
    await Promise.all([
      ...udp.map((socket) => new Promise<void>((resolve) => socket.close(() => resolve()))),
      ...tcp.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    ]);
    this.#cache.clear();
  }

  clearCache(): void {
    this.#cache.clear();
  }

  /** Answers one message; null = drop it. Exposed for tests. */
  async handle(message: Buffer, transport: "udp" | "tcp"): Promise<Buffer | null> {
    let query: DnsQuery;
    try {
      query = parseQuery(message);
    } catch {
      return buildFormatError(message);
    }
    const answer = await this.#answer(message, query);
    if (!answer) return null;
    if (transport === "udp" && answer.length > udpPayloadLimit(query)) return truncateAnswer(answer, query);
    return answer;
  }

  async #answer(message: Buffer, query: DnsQuery): Promise<Buffer | null> {
    if (query.opcode !== 0) return buildErrorAnswer(message, query, RCODE_NOTIMP);
    const { name, type, qclass } = query.question;
    const policy = this.#getPolicy();
    const appSuffix = name !== null ? policy.matcher.match(name) : null;

    if (appSuffix !== null && policy.redirectTo !== null && qclass === DNS_CLASS_IN) {
      if (type === DNS_TYPE_A) {
        return buildAnswer(message, query, RCODE_NOERROR, [
          { owner: null, type: DNS_TYPE_A, ttl: this.#appTtl, data: ipv4Bytes(policy.redirectTo) },
        ]);
      }
      // No IPv6 (the forwarder is IPv4), no HTTPS/SVCB hints (no ECH keys, no QUIC upgrade).
      if (type === DNS_TYPE_AAAA || type === DNS_TYPE_HTTPS || type === DNS_TYPE_SVCB) {
        return buildAnswer(message, query, RCODE_NOERROR, [], [syntheticSoa(appSuffix, this.#appTtl)]);
      }
    }
    return this.#relay(message, query, appSuffix !== null);
  }

  async #relay(message: Buffer, query: DnsQuery, isApp: boolean): Promise<Buffer> {
    const key =
      query.question.name === null
        ? null
        : `${query.question.name}|${query.question.type}|${query.question.qclass}|${query.edns?.dnssecOk ? 1 : 0}|${query.checkingDisabled ? 1 : 0}`;

    if (key !== null) {
      const cached = this.#fromCache(key, message, query);
      if (cached) return cached;
    }

    let upstream = key !== null ? this.#inflight.get(key) : undefined;
    if (!upstream) {
      upstream = this.#fetch(message, key, isApp);
      if (key !== null) {
        const lookup = upstream.finally(() => this.#inflight.delete(key));
        this.#inflight.set(key, lookup);
        upstream = lookup;
      }
    }
    const answer = await upstream;
    if (!answer) return buildErrorAnswer(message, query, RCODE_SERVFAIL);
    return withQuestion(withId(answer, query.id), message, query);
  }

  /** One upstream exchange with a deadline; null = failed (caller answers SERVFAIL). */
  async #fetch(message: Buffer, key: string | null, isApp: boolean): Promise<Buffer | null> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.#relayTimeoutMs);
    });
    try {
      const raw = await Promise.race([this.#transport.query(message).catch(() => null), deadline]);
      if (!raw || this.#closed) return null;
      try {
        decodeResponse(raw);
      } catch {
        return null;
      }
      let answer = raw;
      const rcode = responseRcode(raw);
      // App domains: short TTLs, so a later switch to redirect mode applies quickly.
      if (isApp) answer = mapTtls(answer, (ttl) => Math.min(ttl, this.#appTtl));
      if (key !== null && (rcode === RCODE_NOERROR || rcode === RCODE_NXDOMAIN)) {
        const ttl = minimumTtl(answer) ?? (isApp ? Math.min(NEGATIVE_TTL_S, this.#appTtl) : NEGATIVE_TTL_S);
        if (ttl > 0) this.#store(key, answer, Math.min(ttl, MAX_CACHE_TTL_S));
      }
      return answer;
    } finally {
      clearTimeout(timer);
    }
  }

  #fromCache(key: string, message: Buffer, query: DnsQuery): Buffer | null {
    const entry = this.#cache.get(key);
    if (!entry) return null;
    const now = this.#now();
    if (entry.expiresAt <= now) {
      this.#cache.delete(key);
      return null;
    }
    const elapsed = Math.floor((now - entry.storedAt) / 1000);
    const aged = elapsed > 0 ? mapTtls(entry.answer, (ttl) => ttl - elapsed) : entry.answer;
    return withQuestion(withId(aged, query.id), message, query);
  }

  #store(key: string, answer: Buffer, ttlSeconds: number): void {
    if (this.#cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.#cache.keys().next();
      if (!oldest.done) this.#cache.delete(oldest.value);
    }
    const now = this.#now();
    this.#cache.delete(key);
    this.#cache.set(key, { answer, storedAt: now, expiresAt: now + ttlSeconds * 1000 });
  }

  #onUdp(socket: dgram.Socket, message: Buffer, remote: dgram.RemoteInfo): void {
    if (this.#pending >= MAX_INFLIGHT) return;
    this.#pending++;
    this.handle(message, "udp")
      .then((answer) => {
        if (answer && !this.#closed) socket.send(answer, remote.port, remote.address);
      })
      .catch(() => undefined)
      .finally(() => this.#pending--);
  }

  /** DNS over TCP (RFC 7766): 2-byte length prefix, pipelined queries answered as they complete. */
  #onTcpClient(socket: net.Socket): void {
    if (this.#tcpClients.size >= MAX_TCP_CLIENTS) {
      socket.destroy();
      return;
    }
    this.#tcpClients.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(TCP_IDLE_MS, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => this.#tcpClients.delete(socket));
    let buffered: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
      while (buffered.length >= 2) {
        const length = buffered.readUInt16BE(0);
        if (length === 0 || length > MAX_TCP_MESSAGE) {
          socket.destroy();
          return;
        }
        if (buffered.length < 2 + length) break;
        const message = Buffer.from(buffered.subarray(2, 2 + length));
        buffered = buffered.subarray(2 + length);
        if (this.#pending >= MAX_INFLIGHT) continue;
        this.#pending++;
        this.handle(message, "tcp")
          .then((answer) => {
            if (!answer || socket.destroyed) return;
            const prefix = Buffer.alloc(2);
            prefix.writeUInt16BE(answer.length, 0);
            socket.write(Buffer.concat([prefix, answer]));
          })
          .catch(() => undefined)
          .finally(() => this.#pending--);
      }
    });
  }
}

/**
 * Puts the asker's own question bytes (same name, maybe other letter case) into
 * a shared answer. `answer` must be a private copy (withId always makes one).
 */
function withQuestion(answer: Buffer, message: Buffer, query: DnsQuery): Buffer {
  if (answer.length < query.questionEnd) return answer;
  const theirs = message.subarray(12, query.questionEnd);
  const ours = answer.subarray(12, query.questionEnd);
  if (ours.toString("latin1").toLowerCase() === theirs.toString("latin1").toLowerCase()) theirs.copy(answer, 12);
  return answer;
}

function formatHostPort(address: string, port: number): string {
  return net.isIPv6(address) ? `[${address}]:${port}` : `${address}:${port}`;
}

function bindUdp(address: string, port: number): Promise<dgram.Socket> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket({ type: net.isIPv6(address) ? "udp6" : "udp4" });
    const onError = (error: Error): void => {
      socket.close();
      reject(error);
    };
    socket.once("error", onError);
    socket.bind({ address, port, exclusive: true }, () => {
      socket.off("error", onError);
      resolve(socket);
    });
  });
}

function listenTcp(address: string, port: number, onClient: (socket: net.Socket) => void): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer({ noDelay: true }, onClient);
    server.maxConnections = MAX_TCP_CLIENTS;
    const onError = (error: Error): void => {
      server.close();
      reject(error);
    };
    server.once("error", onError);
    server.listen({ host: address, port, exclusive: true }, () => {
      server.off("error", onError);
      server.on("error", () => undefined);
      resolve(server);
    });
  });
}
