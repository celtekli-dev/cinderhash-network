import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { Duplex } from "node:stream";
import type { DnsProviderId } from "@shared/ipc";
import {
  decodeResponse,
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
  encodeQuery,
  formatIpv4,
  formatIpv6,
  RCODE_NOERROR,
  RCODE_NXDOMAIN,
  type DnsResponse,
} from "./dns-wire";
import { noopLog, type LogFn, type ResolvedAddress, type Resolver } from "./types";

export interface DohProvider {
  id: DnsProviderId;
  /** TLS server name and HTTP Host. */
  hostname: string;
  /** Anycast IPs we connect to directly, so the (possibly censored) system resolver is never needed. */
  addresses: readonly string[];
  path: string;
}

export const DOH_PROVIDERS: Readonly<Record<DnsProviderId, DohProvider>> = {
  cloudflare: {
    id: "cloudflare",
    hostname: "cloudflare-dns.com",
    addresses: ["1.1.1.1", "1.0.0.1"],
    path: "/dns-query",
  },
  google: { id: "google", hostname: "dns.google", addresses: ["8.8.8.8", "8.8.4.4"], path: "/dns-query" },
  quad9: { id: "quad9", hostname: "dns.quad9.net", addresses: ["9.9.9.9", "149.112.112.112"], path: "/dns-query" },
  adguard: {
    id: "adguard",
    hostname: "dns.adguard-dns.com",
    addresses: ["94.140.14.14", "94.140.15.15"],
    path: "/dns-query",
  },
};

export interface DohResolverOptions {
  provider: DnsProviderId;
  log?: LogFn;
  /** Budget for a single DoH request. */
  timeoutMs?: number;
  /** Start the next endpoint in parallel if the current one has not answered after this long. */
  hedgeDelayMs?: number;
  /** Wraps the raw TCP socket before TLS, e.g. to fragment the ClientHello. */
  wrapSocket?: (socket: net.Socket) => Duplex;
  systemLookup?: (hostname: string) => Promise<ResolvedAddress[]>;
  // Test hooks.
  providers?: Readonly<Record<DnsProviderId, DohProvider>>;
  port?: number;
  ca?: string | Buffer;
  now?: () => number;
}

export class DnsLookupError extends Error {
  override name = "DnsLookupError";
  readonly code = "ENOTFOUND";
}

const MIN_TTL_S = 30;
const MAX_TTL_S = 1800;
const NEGATIVE_TTL_S = 30;
const SYSTEM_FALLBACK_TTL_S = 60;
const MAX_CACHE_ENTRIES = 2000;
const DOH_COOLDOWN_MS = 30_000;
const FALLBACK_LOG_INTERVAL_MS = 60_000;
const MAX_RESPONSE_BYTES = 65_535;

interface CacheEntry {
  addresses: ResolvedAddress[];
  expiresAt: number;
}

class EndpointAgent extends https.Agent {
  readonly #address: string;
  readonly #servername: string;
  readonly #port: number;
  readonly #wrap: ((socket: net.Socket) => Duplex) | undefined;
  readonly #ca: string | Buffer | undefined;

  constructor(
    address: string,
    servername: string,
    port: number,
    wrap: ((socket: net.Socket) => Duplex) | undefined,
    ca: string | Buffer | undefined,
  ) {
    super({ keepAlive: true, maxSockets: 4, maxFreeSockets: 2, timeout: 60_000 });
    this.#address = address;
    this.#servername = servername;
    this.#port = port;
    this.#wrap = wrap;
    this.#ca = ca;
  }

  override createConnection(): Duplex {
    const raw = net.connect({ host: this.#address, port: this.#port, noDelay: true });
    const transport = this.#wrap ? this.#wrap(raw) : raw;
    // Certificate is verified against the provider hostname, not the IP we dialed.
    return tls.connect({
      socket: transport,
      servername: this.#servername,
      ALPNProtocols: ["http/1.1"],
      minVersion: "TLSv1.2",
      ...(this.#ca ? { ca: this.#ca } : {}),
    });
  }
}

interface Endpoint {
  provider: DohProvider;
  agent: EndpointAgent;
}

export async function systemLookup(hostname: string): Promise<ResolvedAddress[]> {
  const results = await dns.promises.lookup(hostname, { all: true, order: "verbatim" });
  const addresses = results.map((r): ResolvedAddress => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
  return preferIpv4(addresses);
}

function preferIpv4(addresses: ResolvedAddress[]): ResolvedAddress[] {
  return [...addresses.filter((a) => a.family === 4), ...addresses.filter((a) => a.family === 6)];
}

/** Names that only make sense on the local network; DoH cannot answer them. */
export function isLocalName(hostname: string): boolean {
  if (!hostname.includes(".")) return true;
  return /(?:^|\.)(?:localhost|local|lan|home\.arpa|internal|intranet|corp)$/.test(hostname);
}

export class DohResolver implements Resolver {
  readonly #log: LogFn;
  readonly #timeoutMs: number;
  readonly #hedgeDelayMs: number;
  readonly #wrapSocket: ((socket: net.Socket) => Duplex) | undefined;
  readonly #systemLookup: (hostname: string) => Promise<ResolvedAddress[]>;
  readonly #providers: Readonly<Record<DnsProviderId, DohProvider>>;
  readonly #port: number;
  readonly #ca: string | Buffer | undefined;
  readonly #now: () => number;
  readonly #cache = new Map<string, CacheEntry>();
  readonly #inflight = new Map<string, Promise<ResolvedAddress[]>>();
  #endpoints: Endpoint[] = [];
  #preferred = 0;
  #dohDownUntil = 0;
  #lastFallbackLog = -Infinity;
  #closed = false;

  constructor(options: DohResolverOptions) {
    this.#log = options.log ?? noopLog;
    this.#timeoutMs = options.timeoutMs ?? 2500;
    this.#hedgeDelayMs = options.hedgeDelayMs ?? 700;
    this.#wrapSocket = options.wrapSocket;
    this.#systemLookup = options.systemLookup ?? systemLookup;
    this.#providers = options.providers ?? DOH_PROVIDERS;
    this.#port = options.port ?? 443;
    this.#ca = options.ca;
    this.#now = options.now ?? Date.now;
    this.setProvider(options.provider);
  }

  /** Selected provider first (both IPs), then the others as fallbacks. */
  setProvider(id: DnsProviderId): void {
    for (const endpoint of this.#endpoints) endpoint.agent.destroy();
    const selected = this.#providers[id];
    const others = Object.values(this.#providers).filter((p) => p.id !== id);
    const plan: Array<{ provider: DohProvider; address: string }> = [
      ...selected.addresses.map((address) => ({ provider: selected, address })),
      ...others.flatMap((provider) => (provider.addresses[0] ? [{ provider, address: provider.addresses[0] }] : [])),
    ];
    this.#endpoints = plan.map(({ provider, address }) => ({
      provider,
      agent: new EndpointAgent(address, provider.hostname, this.#port, this.#wrapSocket, this.#ca),
    }));
    this.#preferred = 0;
    this.#dohDownUntil = 0;
  }

  clearCache(): void {
    this.#cache.clear();
  }

  close(): void {
    this.#closed = true;
    for (const endpoint of this.#endpoints) endpoint.agent.destroy();
    this.#cache.clear();
  }

  resolve(hostname: string): Promise<ResolvedAddress[]> {
    const host = hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^\[(.*)\]$/, "$1");
    const ipFamily = net.isIP(host);
    if (ipFamily === 4 || ipFamily === 6) return Promise.resolve([{ address: host, family: ipFamily }]);
    if (isLocalName(host)) return this.#systemLookup(host);

    const cached = this.#cache.get(host);
    if (cached && cached.expiresAt > this.#now()) {
      return cached.addresses.length > 0
        ? Promise.resolve(cached.addresses)
        : Promise.reject(new DnsLookupError("Name not found"));
    }

    const pending = this.#inflight.get(host);
    if (pending) return pending;
    const lookup = this.#resolveUncached(host).finally(() => this.#inflight.delete(host));
    this.#inflight.set(host, lookup);
    return lookup;
  }

  async #resolveUncached(host: string): Promise<ResolvedAddress[]> {
    if (this.#now() >= this.#dohDownUntil) {
      let answer: { addresses: ResolvedAddress[]; ttl: number } | null = null;
      try {
        answer = await this.#queryDoh(host);
      } catch (error) {
        if (error instanceof DnsLookupError) {
          this.#store(host, [], NEGATIVE_TTL_S);
          throw error;
        }
        this.#dohDownUntil = this.#now() + DOH_COOLDOWN_MS;
      }
      if (answer) {
        this.#store(host, answer.addresses, answer.ttl);
        return answer.addresses;
      }
    }

    if (this.#now() - this.#lastFallbackLog >= FALLBACK_LOG_INTERVAL_MS) {
      this.#lastFallbackLog = this.#now();
      this.#log("warn", "DNS_FALLBACK");
    }
    const addresses = await this.#systemLookup(host);
    if (addresses.length === 0) throw new DnsLookupError("Name not found");
    this.#store(host, addresses, SYSTEM_FALLBACK_TTL_S);
    return addresses;
  }

  /**
   * Sends a raw DNS message (a client's query, relayed by the local DNS server)
   * over DoH and returns the raw answer. Any well-formed answer counts, SERVFAIL
   * included, because it is the upstream's verdict on that name; only transport
   * failures do. Never falls back to the system resolver: in system-wide mode
   * the system resolver is the local DNS server itself.
   */
  async query(message: Buffer): Promise<Buffer> {
    if (this.#closed) throw new Error("Resolver closed");
    if (this.#now() < this.#dohDownUntil) throw new Error("DoH cooling down");
    // RFC 8484 §4.1: ID 0 keeps the request cache-friendly; the caller restores its own ID.
    const outgoing = Buffer.from(message);
    outgoing.writeUInt16BE(0, 0);
    try {
      return (await this.#exchange(outgoing, () => true)).raw;
    } catch (error) {
      this.#dohDownUntil = this.#now() + DOH_COOLDOWN_MS;
      throw error;
    }
  }

  async #queryDoh(host: string): Promise<{ addresses: ResolvedAddress[]; ttl: number }> {
    const a = (await this.#exchange(encodeQuery(host, DNS_TYPE_A))).response;
    if (a.rcode === RCODE_NXDOMAIN) throw new DnsLookupError("Name not found");
    const v4 = extract(a, DNS_TYPE_A);
    if (v4.addresses.length > 0) return v4;

    const aaaa = (await this.#exchange(encodeQuery(host, DNS_TYPE_AAAA))).response;
    if (aaaa.rcode === RCODE_NXDOMAIN) throw new DnsLookupError("Name not found");
    const v6 = extract(aaaa, DNS_TYPE_AAAA);
    if (v6.addresses.length > 0) return v6;
    throw new DnsLookupError("No address records");
  }

  /** Hedged request: endpoints are started one after another, first acceptable answer wins. */
  #exchange(
    query: Buffer,
    accept: (response: DnsResponse) => boolean = (response) =>
      response.rcode === RCODE_NOERROR || response.rcode === RCODE_NXDOMAIN,
  ): Promise<{ raw: Buffer; response: DnsResponse }> {
    if (this.#closed) return Promise.reject(new Error("Resolver closed"));
    const count = this.#endpoints.length;
    const order = Array.from({ length: count }, (_, i) => (this.#preferred + i) % count);
    return new Promise((resolve, reject) => {
      let started = 0;
      let failed = 0;
      let settled = false;
      const controllers: AbortController[] = [];
      const timers: NodeJS.Timeout[] = [];
      const finish = (): void => {
        settled = true;
        for (const timer of timers) clearTimeout(timer);
        for (const controller of controllers) controller.abort();
      };
      const onFailure = (): void => {
        if (settled) return;
        failed++;
        if (failed >= count) {
          finish();
          reject(new Error("All DoH endpoints failed"));
        } else {
          startNext();
        }
      };
      const startNext = (): void => {
        if (settled || started >= count) return;
        const index = order[started++];
        const endpoint = index === undefined ? undefined : this.#endpoints[index];
        if (index === undefined || !endpoint) return;
        const controller = new AbortController();
        controllers.push(controller);
        this.#post(endpoint, query, controller.signal).then((raw) => {
          if (settled) return;
          let response: DnsResponse;
          try {
            response = decodeResponse(raw);
          } catch {
            onFailure();
            return;
          }
          if (!accept(response)) {
            onFailure();
            return;
          }
          this.#preferred = index;
          // Do not abort the winner: its keep-alive socket goes back to the pool.
          controllers.splice(controllers.indexOf(controller), 1);
          finish();
          resolve({ raw, response });
        }, onFailure);
        timers.push(setTimeout(startNext, this.#hedgeDelayMs));
      };
      startNext();
    });
  }

  #post(endpoint: Endpoint, query: Buffer, signal: AbortSignal): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: endpoint.provider.hostname,
          port: this.#port,
          path: endpoint.provider.path,
          method: "POST",
          agent: endpoint.agent,
          signal,
          timeout: this.#timeoutMs,
          headers: {
            "content-type": "application/dns-message",
            accept: "application/dns-message",
            "content-length": query.length,
          },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            reject(new Error(`DoH HTTP status ${response.statusCode ?? 0}`));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) request.destroy(new Error("DoH response too large"));
            else chunks.push(chunk);
          });
          response.on("end", () => resolve(Buffer.concat(chunks)));
          response.on("error", reject);
        },
      );
      const deadline = setTimeout(() => request.destroy(new Error("DoH timeout")), this.#timeoutMs);
      request.on("close", () => clearTimeout(deadline));
      request.on("timeout", () => request.destroy(new Error("DoH timeout")));
      request.on("error", reject);
      request.end(query);
    });
  }

  #store(host: string, addresses: ResolvedAddress[], ttlSeconds: number): void {
    if (this.#cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.#cache.keys().next();
      if (!oldest.done) this.#cache.delete(oldest.value);
    }
    this.#cache.delete(host);
    this.#cache.set(host, { addresses, expiresAt: this.#now() + ttlSeconds * 1000 });
  }
}

function extract(response: DnsResponse, type: number): { addresses: ResolvedAddress[]; ttl: number } {
  const addresses: ResolvedAddress[] = [];
  let ttl = MAX_TTL_S;
  for (const answer of response.answers) {
    if (answer.type !== type) continue;
    if (type === DNS_TYPE_A && answer.data.length === 4) {
      addresses.push({ address: formatIpv4(answer.data), family: 4 });
    } else if (type === DNS_TYPE_AAAA && answer.data.length === 16) {
      addresses.push({ address: formatIpv6(answer.data), family: 6 });
    } else {
      continue;
    }
    ttl = Math.min(ttl, answer.ttl);
  }
  return { addresses, ttl: Math.max(MIN_TTL_S, Math.min(MAX_TTL_S, ttl)) };
}
