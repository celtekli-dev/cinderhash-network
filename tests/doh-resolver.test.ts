import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DnsProviderId, LogCode } from "@shared/ipc";
import { decodeResponse, DNS_TYPE_A, DNS_TYPE_AAAA, encodeQuery } from "../src/main/engine/dns-wire";
import { DnsLookupError, DohResolver, isLocalName, type DohProvider } from "../src/main/engine/doh-resolver";
import { startDohServer, type Zone } from "./helpers/dns-server";
import { createSelfSignedCertificate } from "./helpers/self-signed";

const DOH_HOST = "doh.test";
const { cert, key } = createSelfSignedCertificate([DOH_HOST]);

const zone: Zone = (name, type) => {
  if (name === "nx.example") return { rcode: 3, records: [] };
  if (name === "v6only.example") {
    if (type === DNS_TYPE_AAAA) {
      return { rcode: 0, records: [{ type, ttl: 300, data: Buffer.from("20010db8000000000000000000000001", "hex") }] };
    }
    return { rcode: 0, records: [] };
  }
  if (name === "slow.example") return "hang";
  if (type === DNS_TYPE_A) {
    return {
      rcode: 0,
      records: [
        { type, ttl: 600, data: Buffer.from([203, 0, 113, 10]) },
        { type, ttl: 120, data: Buffer.from([203, 0, 113, 11]) },
      ],
    };
  }
  return { rcode: 0, records: [] };
};

function providers(addresses: string[]): Record<DnsProviderId, DohProvider> {
  const make = (id: DnsProviderId): DohProvider => ({ id, hostname: DOH_HOST, addresses, path: "/dns-query" });
  return { cloudflare: make("cloudflare"), google: make("google"), quad9: make("quad9"), adguard: make("adguard") };
}

describe("DohResolver", () => {
  let server: Awaited<ReturnType<typeof startDohServer>>;
  const resolvers: DohResolver[] = [];
  const logs: LogCode[] = [];
  const systemLookup = vi.fn((_host: string) => Promise.resolve([{ address: "198.51.100.7", family: 4 as const }]));

  function create(overrides: Partial<ConstructorParameters<typeof DohResolver>[0]> = {}): DohResolver {
    const resolver = new DohResolver({
      provider: "cloudflare",
      providers: providers(["127.0.0.1"]),
      port: server.port,
      ca: cert,
      systemLookup,
      log: (_level, code) => logs.push(code),
      timeoutMs: 1000,
      // Hedging off by default: under parallel test load the first TLS handshake can take longer
      // than a short hedge delay, and the duplicate request would then be counted by the fake
      // server (even after the test ended). Only the hedging test sets a short delay.
      hedgeDelayMs: 10_000,
      ...overrides,
    });
    resolvers.push(resolver);
    return resolver;
  }

  beforeAll(async () => {
    server = await startDohServer(cert, key, zone);
  });

  afterEach(() => {
    for (const resolver of resolvers.splice(0)) resolver.close();
    server.queries.length = 0;
    logs.length = 0;
    systemLookup.mockClear();
  });

  afterAll(async () => {
    await server.close();
  });

  it("resolves A records over HTTPS with the provider name as SNI", async () => {
    const resolver = create();
    await expect(resolver.resolve("Discord.com.")).resolves.toEqual([
      { address: "203.0.113.10", family: 4 },
      { address: "203.0.113.11", family: 4 },
    ]);
    expect(server.queries).toEqual([{ name: "discord.com", type: DNS_TYPE_A, servername: DOH_HOST }]);
    expect(systemLookup).not.toHaveBeenCalled();
  });

  it("caches answers for their TTL and dedupes concurrent lookups", async () => {
    let now = 1_000_000;
    const resolver = create({ now: () => now });
    await Promise.all([resolver.resolve("a.example"), resolver.resolve("a.example"), resolver.resolve("a.example")]);
    expect(server.queries).toHaveLength(1);
    await resolver.resolve("a.example");
    expect(server.queries).toHaveLength(1);
    now += 121_000; // min TTL of the answer set was 120 s
    await resolver.resolve("a.example");
    expect(server.queries).toHaveLength(2);
  });

  it("falls back to AAAA when there is no A record", async () => {
    const resolver = create();
    await expect(resolver.resolve("v6only.example")).resolves.toEqual([{ address: "2001:db8::1", family: 6 }]);
    expect(server.queries.map((q) => q.type)).toEqual([DNS_TYPE_A, DNS_TYPE_AAAA]);
  });

  it("treats NXDOMAIN as final (no system DNS fallback) and caches it briefly", async () => {
    const resolver = create();
    await expect(resolver.resolve("nx.example")).rejects.toBeInstanceOf(DnsLookupError);
    await expect(resolver.resolve("nx.example")).rejects.toBeInstanceOf(DnsLookupError);
    expect(server.queries).toHaveLength(1);
    expect(systemLookup).not.toHaveBeenCalled();
  });

  it("skips resolution for IP literals and uses the system resolver for local names", async () => {
    const resolver = create();
    await expect(resolver.resolve("192.0.2.1")).resolves.toEqual([{ address: "192.0.2.1", family: 4 }]);
    await expect(resolver.resolve("[2001:db8::2]")).resolves.toEqual([{ address: "2001:db8::2", family: 6 }]);
    await resolver.resolve("printer.local");
    expect(systemLookup).toHaveBeenCalledWith("printer.local");
    expect(server.queries).toHaveLength(0);
    expect(isLocalName("nas")).toBe(true);
    expect(isLocalName("router.home.arpa")).toBe(true);
    expect(isLocalName("discord.com")).toBe(false);
  });

  it("hedges to the next endpoint when the first one is dead", async () => {
    // 127.0.0.2 is loopback too, but nothing listens there.
    const resolver = create({ providers: providers(["127.0.0.2", "127.0.0.1"]), hedgeDelayMs: 50 });
    const started = Date.now();
    await expect(resolver.resolve("b.example")).resolves.toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(systemLookup).not.toHaveBeenCalled();
  });

  it("falls back to system DNS (and logs DNS_FALLBACK) when every DoH endpoint fails", async () => {
    const resolver = create({ providers: providers(["127.0.0.2"]), timeoutMs: 300 });
    await expect(resolver.resolve("c.example")).resolves.toEqual([{ address: "198.51.100.7", family: 4 }]);
    expect(logs).toContain("DNS_FALLBACK");
    // During the cool-down DoH is skipped entirely.
    await resolver.resolve("d.example");
    expect(systemLookup).toHaveBeenCalledTimes(2);
  });

  it("times out a hanging provider and falls back", async () => {
    const resolver = create({ timeoutMs: 200 });
    await expect(resolver.resolve("slow.example")).resolves.toEqual([{ address: "198.51.100.7", family: 4 }]);
  });

  describe("query (raw relay for the local DNS server)", () => {
    it("sends the message with ID 0 and returns the raw answer, any rcode included", async () => {
      const resolver = create();
      const message = encodeQuery("a.example", DNS_TYPE_A);
      message.writeUInt16BE(0x7777, 0);
      const answer = decodeResponse(await resolver.query(message));
      expect(answer.id).toBe(0);
      expect(answer.answers).toHaveLength(2);
      const nx = decodeResponse(await resolver.query(encodeQuery("nx.example", DNS_TYPE_A)));
      expect(nx.rcode).toBe(3);
      expect(systemLookup).not.toHaveBeenCalled();
    });

    it("never falls back to the system resolver and fails fast during the cool-down", async () => {
      const resolver = create({ providers: providers(["127.0.0.2"]), timeoutMs: 300 });
      await expect(resolver.query(encodeQuery("f.example", DNS_TYPE_A))).rejects.toThrow();
      const started = Date.now();
      await expect(resolver.query(encodeQuery("g.example", DNS_TYPE_A))).rejects.toThrow(/cooling/);
      expect(Date.now() - started).toBeLessThan(50);
      expect(systemLookup).not.toHaveBeenCalled();
    });
  });

  it("rejects certificates that do not match the provider name", async () => {
    const wrong = createSelfSignedCertificate(["other.test"]);
    const resolver = create({ ca: wrong.cert });
    await expect(resolver.resolve("e.example")).resolves.toEqual([{ address: "198.51.100.7", family: 4 }]);
    expect(logs).toContain("DNS_FALLBACK");
  });
});
