import dgram from "node:dgram";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DNS_ADDRESSES, LocalDnsServer, type DnsTransport } from "../src/main/engine/dns-server";
import {
  decodeResponse,
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
  DNS_TYPE_HTTPS,
  DNS_TYPE_SOA,
  DNS_TYPE_SVCB,
  encodeName,
  encodeQuery,
  formatIpv4,
  RCODE_FORMERR,
  RCODE_NOERROR,
  RCODE_NOTIMP,
  RCODE_NXDOMAIN,
  RCODE_SERVFAIL,
  ttlOffsets,
} from "../src/main/engine/dns-wire";
import { DomainMatcher } from "../src/main/engine/domain-matcher";
import { buildResponse, readQuestion, type FakeRecord } from "./helpers/dns-server";

const FORWARDER = "127.66.77.1";
const DNS_TYPE_MX = 15;
const DNS_TYPE_TXT = 16;
const APP_TTL = 15;

/** Query without EDNS (classic 512-byte UDP limit), with a chosen ID. */
function plainQuery(name: string, type: number, id = 0x1234): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0100, 2);
  header.writeUInt16BE(1, 4);
  const question = Buffer.alloc(4);
  question.writeUInt16BE(type, 0);
  question.writeUInt16BE(1, 2);
  return Buffer.concat([header, encodeName(name), question]);
}

function ednsQuery(name: string, type: number, id: number): Buffer {
  const query = encodeQuery(name, type);
  query.writeUInt16BE(id, 0);
  return query;
}

const header = (message: Buffer) => ({
  id: message.readUInt16BE(0),
  flags: message.readUInt16BE(2),
  rcode: message.readUInt16BE(2) & 0xf,
  truncated: (message.readUInt16BE(2) & 0x0200) !== 0,
  answers: message.readUInt16BE(6),
  authority: message.readUInt16BE(8),
});

type ZoneAnswer = { rcode: number; records: FakeRecord[] };

function fakeTransport(zone: (name: string, type: number) => ZoneAnswer) {
  const calls: Array<{ name: string; type: number }> = [];
  let mode: "ok" | "fail" | "hang" = "ok";
  const transport: DnsTransport & { calls: typeof calls; setMode(m: typeof mode): void } = {
    calls,
    setMode(m) {
      mode = m;
    },
    query(message) {
      const question = readQuestion(message);
      calls.push({ name: question.name, type: question.type });
      if (mode === "fail") return Promise.reject(new Error("DoH down"));
      if (mode === "hang") return new Promise<Buffer>(() => undefined);
      const answer = zone(question.name.toLowerCase(), question.type);
      return Promise.resolve(buildResponse(message, answer.rcode, answer.records));
    },
  };
  return transport;
}

const zone = (name: string, type: number): ZoneAnswer => {
  if (name === "nx.example.org") return { rcode: RCODE_NXDOMAIN, records: [] };
  if (name === "big.example.org" && type === DNS_TYPE_TXT) {
    const text = Buffer.concat([Buffer.from([200]), Buffer.alloc(200, 0x61)]);
    return { rcode: RCODE_NOERROR, records: Array.from({ length: 12 }, () => ({ type, ttl: 300, data: text })) };
  }
  if (type === DNS_TYPE_A)
    return { rcode: RCODE_NOERROR, records: [{ type, ttl: 600, data: Buffer.from([203, 0, 113, 10]) }] };
  if (type === DNS_TYPE_MX) {
    return {
      rcode: RCODE_NOERROR,
      records: [{ type, ttl: 600, data: Buffer.concat([Buffer.from([0, 10]), encodeName("mx.example.org")]) }],
    };
  }
  return { rcode: RCODE_NOERROR, records: [] };
};

describe("LocalDnsServer", () => {
  const servers: LocalDnsServer[] = [];
  let now = 1_000_000;

  function create(options: { redirect?: boolean; relayTimeoutMs?: number } = {}) {
    const transport = fakeTransport(zone);
    const policy = {
      matcher: new DomainMatcher(["discord.com", "discord.gg"]),
      redirectTo: options.redirect ? FORWARDER : null,
    };
    const server = new LocalDnsServer({
      transport,
      getPolicy: () => policy,
      addresses: [{ address: "127.0.0.1", required: true }],
      port: 0,
      appTtlSeconds: APP_TTL,
      relayTimeoutMs: options.relayTimeoutMs ?? 2000,
      now: () => now,
    });
    servers.push(server);
    return { server, transport, policy };
  }

  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
    now = 1_000_000;
  });

  it("redirects app domains to the forwarder while connected, without asking upstream", async () => {
    const { server, transport } = create({ redirect: true });
    for (const name of ["discord.com", "updates.discord.com", "gateway.discord.gg", "Discord.COM"]) {
      const answer = await server.handle(plainQuery(name, DNS_TYPE_A, 0x4242), "udp");
      expect(answer).not.toBeNull();
      const decoded = decodeResponse(answer!);
      expect(decoded.id).toBe(0x4242);
      expect(decoded.rcode).toBe(RCODE_NOERROR);
      expect(decoded.answers).toHaveLength(1);
      expect(formatIpv4(decoded.answers[0]!.data)).toBe(FORWARDER);
      expect(decoded.answers[0]!.ttl).toBe(APP_TTL);
    }
    expect(transport.calls).toHaveLength(0);
  });

  it("answers AAAA, HTTPS and SVCB for app domains with no data (plus a short negative-caching SOA)", async () => {
    const { server, transport } = create({ redirect: true });
    for (const type of [DNS_TYPE_AAAA, DNS_TYPE_HTTPS, DNS_TYPE_SVCB]) {
      const answer = (await server.handle(ednsQuery("updates.discord.com", type, 7), "udp"))!;
      const h = header(answer);
      expect(h).toMatchObject({ id: 7, rcode: RCODE_NOERROR, answers: 0, authority: 1 });
      // The authority record is an SOA (its TTL bounds negative caching); the OPT record is skipped.
      const offsets = ttlOffsets(answer);
      expect(offsets.map((offset) => answer.readUInt16BE(offset - 4))).toEqual([DNS_TYPE_SOA]);
      expect(answer.readUInt32BE(offsets[0] ?? -1)).toBe(APP_TTL);
    }
    expect(transport.calls).toHaveLength(0);
  });

  it("relays other types of app domains and every other name unchanged", async () => {
    const { server, transport } = create({ redirect: true });
    const mx = decodeResponse((await server.handle(plainQuery("discord.com", DNS_TYPE_MX), "udp"))!);
    expect(mx.answers[0]?.type).toBe(DNS_TYPE_MX);
    const other = decodeResponse((await server.handle(plainQuery("example.org", DNS_TYPE_A, 99), "udp"))!);
    expect(other.id).toBe(99);
    expect(formatIpv4(other.answers[0]!.data)).toBe("203.0.113.10");
    expect(other.answers[0]!.ttl).toBe(600);
    expect(transport.calls.map((c) => c.name)).toEqual(["discord.com", "example.org"]);
  });

  it("matches on label boundaries only: notdiscord.com is relayed", async () => {
    const { server, transport } = create({ redirect: true });
    const answer = decodeResponse((await server.handle(plainQuery("notdiscord.com", DNS_TYPE_A), "udp"))!);
    expect(formatIpv4(answer.answers[0]!.data)).toBe("203.0.113.10");
    expect(transport.calls).toEqual([{ name: "notdiscord.com", type: DNS_TYPE_A }]);
  });

  it("binds only 127.0.0.1 by default, as a required address (the one the Windows rules name)", () => {
    expect(DEFAULT_DNS_ADDRESSES).toEqual([{ address: "127.0.0.1", required: true }]);
  });

  it("gives listed names their real address while disconnected, with app-domain TTLs capped", async () => {
    const { server, transport } = create({ redirect: false });
    const answer = decodeResponse((await server.handle(plainQuery("discord.com", DNS_TYPE_A), "udp"))!);
    expect(formatIpv4(answer.answers[0]!.data)).toBe("203.0.113.10");
    expect(answer.answers[0]!.ttl).toBe(APP_TTL);
    const aaaa = await server.handle(plainQuery("discord.com", DNS_TYPE_AAAA), "udp");
    expect(header(aaaa!).authority).toBe(0);
    expect(transport.calls).toHaveLength(2);
  });

  it("switches between relay and redirect as the policy changes", async () => {
    const { server, policy } = create({ redirect: false });
    const before = decodeResponse((await server.handle(plainQuery("discord.com", DNS_TYPE_A), "udp"))!);
    expect(formatIpv4(before.answers[0]!.data)).toBe("203.0.113.10");
    policy.redirectTo = FORWARDER;
    const after = decodeResponse((await server.handle(plainQuery("discord.com", DNS_TYPE_A), "udp"))!);
    expect(formatIpv4(after.answers[0]!.data)).toBe(FORWARDER);
  });

  it("sets TC for UDP answers larger than the client's limit; TCP gets the full answer", async () => {
    const { server } = create();
    const udp = (await server.handle(plainQuery("big.example.org", DNS_TYPE_TXT, 5), "udp"))!;
    expect(udp.length).toBeLessThanOrEqual(512);
    expect(header(udp)).toMatchObject({ id: 5, truncated: true, answers: 0 });
    const tcp = (await server.handle(plainQuery("big.example.org", DNS_TYPE_TXT, 6), "tcp"))!;
    expect(header(tcp)).toMatchObject({ id: 6, truncated: false, answers: 12 });
    // EDNS(0) clients advertising 4096 bytes get it over UDP too.
    const edns = (await server.handle(ednsQuery("big.example.org", DNS_TYPE_TXT, 8), "udp"))!;
    expect(header(edns)).toMatchObject({ truncated: false, answers: 12 });
  });

  it("answers SERVFAIL when DoH fails, and quickly when it hangs", async () => {
    const { server, transport } = create({ relayTimeoutMs: 150 });
    transport.setMode("fail");
    expect(header((await server.handle(plainQuery("a.example.org", DNS_TYPE_A, 11), "udp"))!)).toMatchObject({
      id: 11,
      rcode: RCODE_SERVFAIL,
    });
    transport.setMode("hang");
    const started = Date.now();
    expect(header((await server.handle(plainQuery("b.example.org", DNS_TYPE_A), "udp"))!).rcode).toBe(RCODE_SERVFAIL);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("caches by TTL, ages the TTLs it hands out, and dedupes concurrent questions", async () => {
    const { server, transport } = create();
    await Promise.all([1, 2, 3].map((id) => server.handle(plainQuery("c.example.org", DNS_TYPE_A, id), "udp")));
    expect(transport.calls).toHaveLength(1);
    now += 100_000;
    const aged = decodeResponse((await server.handle(plainQuery("c.example.org", DNS_TYPE_A, 4), "udp"))!);
    expect(aged.id).toBe(4);
    expect(aged.answers[0]!.ttl).toBe(500);
    expect(transport.calls).toHaveLength(1);
    now += 501_000;
    await server.handle(plainQuery("c.example.org", DNS_TYPE_A), "udp");
    expect(transport.calls).toHaveLength(2);
    // NXDOMAIN is relayed as such (and cached briefly).
    expect(header((await server.handle(plainQuery("nx.example.org", DNS_TYPE_A), "udp"))!).rcode).toBe(RCODE_NXDOMAIN);
    await server.handle(plainQuery("nx.example.org", DNS_TYPE_A), "udp");
    expect(transport.calls.filter((c) => c.name === "nx.example.org")).toHaveLength(1);
  });

  it("answers FORMERR to garbage and NOTIMP to non-query opcodes", async () => {
    const { server } = create();
    const garbage = Buffer.from([0xab, 0xcd, 0x01, 0x00, 0x00, 0x05, 0, 0, 0, 0, 0, 0, 1]);
    expect(header((await server.handle(garbage, "udp"))!)).toMatchObject({ id: 0xabcd, rcode: RCODE_FORMERR });
    expect(await server.handle(Buffer.from([1, 2, 3]), "udp")).toBeNull();
    const notify = plainQuery("example.org", DNS_TYPE_SOA);
    notify.writeUInt16BE(0x2000, 2); // opcode 4 (NOTIFY)
    expect(header((await server.handle(notify, "udp"))!).rcode).toBe(RCODE_NOTIMP);
  });

  it("serves real UDP and TCP clients on loopback", async () => {
    const { server } = create({ redirect: true });
    await server.listen();
    const { port } = server.boundAddresses[0]!;
    expect(port).toBeGreaterThan(0);

    const udpAnswer = await new Promise<Buffer>((resolve, reject) => {
      const client = dgram.createSocket("udp4");
      client.once("message", (message) => {
        client.close();
        resolve(message);
      });
      client.once("error", reject);
      client.send(plainQuery("discord.gg", DNS_TYPE_A, 0x0101), port, "127.0.0.1");
    });
    expect(formatIpv4(decodeResponse(udpAnswer).answers[0]!.data)).toBe(FORWARDER);

    // Two pipelined queries over one TCP connection.
    const tcpAnswers = await new Promise<Buffer[]>((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1");
      const frames = [plainQuery("discord.com", DNS_TYPE_A, 1), plainQuery("example.org", DNS_TYPE_A, 2)].map((q) => {
        const prefix = Buffer.alloc(2);
        prefix.writeUInt16BE(q.length, 0);
        return Buffer.concat([prefix, q]);
      });
      let data = Buffer.alloc(0);
      const answers: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => {
        data = Buffer.concat([data, chunk]);
        while (data.length >= 2 && data.length >= 2 + data.readUInt16BE(0)) {
          answers.push(data.subarray(2, 2 + data.readUInt16BE(0)));
          data = data.subarray(2 + data.readUInt16BE(0));
        }
        if (answers.length === 2) {
          socket.destroy();
          resolve(answers);
        }
      });
      socket.on("error", reject);
      socket.write(Buffer.concat(frames));
    });
    const byId = new Map(tcpAnswers.map((a) => [a.readUInt16BE(0), decodeResponse(a)]));
    expect(formatIpv4(byId.get(1)!.answers[0]!.data)).toBe(FORWARDER);
    expect(formatIpv4(byId.get(2)!.answers[0]!.data)).toBe("203.0.113.10");
  });

  it("reports a taken port as DnsPortUnavailableError", async () => {
    const { server } = create();
    await server.listen();
    const { port } = server.boundAddresses[0]!;
    const second = new LocalDnsServer({
      transport: fakeTransport(zone),
      getPolicy: () => ({ matcher: new DomainMatcher([]), redirectTo: null }),
      addresses: [{ address: "127.0.0.1", required: true }],
      port,
    });
    servers.push(second);
    await expect(second.listen()).rejects.toMatchObject({ name: "DnsPortUnavailableError" });
    expect(second.listening).toBe(false);
  });
});
