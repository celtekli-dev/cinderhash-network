import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decodeResponse,
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
  DnsFormatError,
  encodeName,
  encodeQuery,
  formatIpv4,
  formatIpv6,
} from "../src/main/engine/dns-wire";
import { buildResponse, readQuestion } from "./helpers/dns-server";

describe("encodeQuery", () => {
  it("builds an RFC 8484 query: id 0, RD set, one question, padded EDNS", () => {
    const query = encodeQuery("discord.com", DNS_TYPE_A);
    expect(query.readUInt16BE(0)).toBe(0);
    expect(query.readUInt16BE(2)).toBe(0x0100);
    expect(query.readUInt16BE(4)).toBe(1);
    expect(query.readUInt16BE(10)).toBe(1);
    expect(query.length % 128).toBe(0);
    expect(readQuestion(query)).toMatchObject({ name: "discord.com", type: DNS_TYPE_A });
  });

  it("accepts a trailing dot and rejects invalid names", () => {
    expect(encodeName("example.com.").equals(encodeName("example.com"))).toBe(true);
    expect(() => encodeName("")).toThrow(DnsFormatError);
    expect(() => encodeName("bad..name")).toThrow(DnsFormatError);
    expect(() => encodeName(`${"a".repeat(64)}.com`)).toThrow(DnsFormatError);
    expect(() => encodeName("spa ce.com")).toThrow(DnsFormatError);
    expect(() => encodeName("-lead.com")).toThrow(DnsFormatError);
  });
});

describe("decodeResponse", () => {
  it("decodes answers that use name compression", () => {
    const query = encodeQuery("discord.com", DNS_TYPE_A);
    const response = buildResponse(query, 0, [
      { type: 5, ttl: 300, data: Buffer.from([0xc0, 0x0c]) },
      { type: DNS_TYPE_A, ttl: 120, data: Buffer.from([162, 159, 128, 233]) },
    ]);
    const decoded = decodeResponse(response);
    expect(decoded.rcode).toBe(0);
    expect(decoded.answers).toHaveLength(2);
    expect(decoded.answers[1]?.ttl).toBe(120);
    expect(formatIpv4(decoded.answers[1]?.data ?? Buffer.alloc(4))).toBe("162.159.128.233");
  });

  it("reports rcode and rejects queries and truncated messages", () => {
    const query = encodeQuery("nx.example", DNS_TYPE_AAAA);
    expect(decodeResponse(buildResponse(query, 3, [])).rcode).toBe(3);
    expect(() => decodeResponse(query)).toThrow(DnsFormatError);
    const full = buildResponse(query, 0, [{ type: DNS_TYPE_A, ttl: 1, data: Buffer.from([1, 2, 3, 4]) }]);
    for (let length = 0; length < full.length; length++) {
      expect(() => decodeResponse(full.subarray(0, length))).toThrow(DnsFormatError);
    }
  });

  it("only ever throws DnsFormatError on garbage (fuzz)", () => {
    for (let i = 0; i < 3000; i++) {
      const garbage = randomBytes(12 + Math.floor(Math.random() * 200));
      garbage[2] = (garbage[2] ?? 0) | 0x80;
      try {
        decodeResponse(garbage);
      } catch (error) {
        expect(error).toBeInstanceOf(DnsFormatError);
      }
    }
  });
});

describe("address formatting", () => {
  it("formats IPv6 with RFC 5952 zero compression", () => {
    const v6 = (hex: string): string => formatIpv6(Buffer.from(hex, "hex"));
    expect(v6("20010db8000000000000000000000001")).toBe("2001:db8::1");
    expect(v6("00000000000000000000000000000001")).toBe("::1");
    expect(v6("20010db8000100000001000000000000")).toBe("2001:db8:1:0:1::");
    expect(v6("20010db8000100010001000100010001")).toBe("2001:db8:1:1:1:1:1:1");
  });
});
