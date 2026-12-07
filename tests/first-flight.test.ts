import { beforeAll, describe, expect, it } from "vitest";
import {
  AGGRESSIVE_DELAY_MS,
  classifyFirstFlight,
  fragmentTlsRecord,
  planFirstFlight,
  planHttpFlight,
  planTlsFlight,
} from "../src/main/engine/first-flight";
import { parseRequestHead } from "../src/main/engine/http-head";
import { parseClientHello, type ClientHelloInfo } from "../src/main/engine/tls-client-hello";
import { BYPASS_PROFILES } from "../src/main/engine/types";
import { captureClientHello, splitTlsRecords } from "./helpers/net-helpers";

function infoOf(buf: Buffer): ClientHelloInfo {
  const parsed = parseClientHello(buf);
  if (parsed.kind !== "client-hello") throw new Error("not a ClientHello");
  return parsed.info;
}

/** Re-assembles fragmented records and checks every invariant a TLS server relies on. */
function reassemble(segments: Buffer[], original: Buffer): { records: ReturnType<typeof splitTlsRecords> } {
  const wire = Buffer.concat(segments);
  const records = splitTlsRecords(wire);
  const originalPayload = original.subarray(5);
  for (const record of records) {
    expect(record.type).toBe(0x16);
    expect(record.version).toBe(original.readUInt16BE(1));
    expect(record.payload.length).toBeGreaterThan(0);
  }
  expect(Buffer.concat(records.map((r) => r.payload)).equals(originalPayload)).toBe(true);
  return { records };
}

describe("TLS first-flight plans", () => {
  let hello: Buffer;
  let info: ClientHelloInfo;
  const host = "discord.com";

  beforeAll(async () => {
    hello = await captureClientHello({ servername: host });
    info = infoOf(hello);
  });

  it("light: two TCP segments, cut inside the hostname, bytes unchanged", () => {
    const plan = planTlsFlight(hello, info, "light");
    expect(plan.segments).toHaveLength(2);
    expect(plan.delayMs).toBe(0);
    expect(Buffer.concat(plan.segments).equals(hello)).toBe(true);
    const cut = plan.segments[0]?.length ?? 0;
    expect(cut).toBeGreaterThan(info.sniOffset);
    expect(cut).toBeLessThan(info.sniOffset + info.sniLength);
    for (const segment of plan.segments) expect(segment.includes(host)).toBe(false);
  });

  it("balanced: re-wraps the handshake into two valid records split inside the SNI", () => {
    const plan = planTlsFlight(hello, info, "balanced");
    expect(plan.segments).toHaveLength(2);
    const { records } = reassemble(plan.segments, hello);
    expect(records).toHaveLength(2);
    // Each record goes out as its own segment.
    expect(plan.segments.map((s) => splitTlsRecords(s).length)).toEqual([1, 1]);
    const firstPayloadEnd = 5 + (records[0]?.payload.length ?? 0);
    expect(firstPayloadEnd).toBeGreaterThan(info.sniOffset);
    expect(firstPayloadEnd).toBeLessThan(info.sniOffset + info.sniLength);
    for (const record of records) expect(record.payload.includes(host)).toBe(false);
  });

  it("aggressive: many small records, 1-byte first record, hostname cut several times, with delay", () => {
    const plan = planTlsFlight(hello, info, "aggressive");
    expect(plan.delayMs).toBe(AGGRESSIVE_DELAY_MS);
    const { records } = reassemble(plan.segments, hello);
    expect(records.length).toBeGreaterThanOrEqual(4);
    expect(records[0]?.payload.length).toBe(1);
    expect(records[0]?.payload[0]).toBe(0x01);
    for (const record of records) {
      expect(record.payload.includes("disc")).toBe(false);
      expect(record.payload.includes("cord")).toBe(false);
    }
    expect(plan.segments).toHaveLength(records.length);
  });

  it("keeps bytes that followed the ClientHello", () => {
    const extra = Buffer.from([1, 2, 3, 4]);
    const data = Buffer.concat([hello, extra]);
    for (const profile of BYPASS_PROFILES) {
      const wire = Buffer.concat(planTlsFlight(data, infoOf(data), profile).segments);
      expect(wire.subarray(wire.length - 4).equals(extra)).toBe(true);
    }
  });

  it("passes a ClientHello without SNI through untouched", async () => {
    const noSni = await captureClientHello();
    for (const profile of BYPASS_PROFILES) {
      const plan = planFirstFlight(noSni, profile);
      expect(plan.segments).toHaveLength(1);
      expect(plan.segments[0]?.equals(noSni)).toBe(true);
    }
  });

  it("works for very short hostnames", async () => {
    const short = await captureClientHello({ servername: "a.io" });
    for (const profile of BYPASS_PROFILES) {
      const plan = planFirstFlight(short, profile);
      if (profile === "light") expect(Buffer.concat(plan.segments).equals(short)).toBe(true);
      else reassemble(plan.segments, short);
    }
  });

  it("fragmentTlsRecord ignores out-of-range and duplicate cuts", () => {
    const records = fragmentTlsRecord(hello, info.recordVersion, [0, 3, 5, 10, 10, hello.length, hello.length + 9]);
    // Only offset 10 is a usable cut (inside the payload).
    expect(records).toHaveLength(2);
    reassemble(records, hello);
  });
});

describe("HTTP first-flight plans", () => {
  const request = Buffer.from(
    "GET /path?q=1 HTTP/1.1\r\nHost: discord.com\r\nUser-Agent: test\r\nAccept: */*\r\n\r\nBODY",
    "latin1",
  );

  it("light: splits inside the Host value without changing bytes", () => {
    const plan = planHttpFlight(request, "light");
    expect(plan.segments).toHaveLength(2);
    expect(Buffer.concat(plan.segments).equals(request)).toBe(true);
    for (const segment of plan.segments) expect(segment.includes("discord.com")).toBe(false);
  });

  it("balanced and aggressive: mixed-case header name, still a valid request", () => {
    for (const profile of ["balanced", "aggressive"] as const) {
      const plan = planHttpFlight(request, profile);
      const wire = Buffer.concat(plan.segments);
      const headEnd = wire.indexOf("\r\n\r\n") + 4;
      const head = parseRequestHead(wire.subarray(0, headEnd));
      expect(head?.target).toBe("/path?q=1");
      const hostHeaders = head?.headers.filter(([name]) => name.toLowerCase() === "host") ?? [];
      expect(hostHeaders).toEqual([["hOsT", "discord.com"]]);
      expect(wire.subarray(headEnd).toString()).toBe("BODY");
      for (const segment of plan.segments) expect(segment.includes("discord.com")).toBe(false);
      expect(plan.segments.length).toBeGreaterThanOrEqual(profile === "aggressive" ? 4 : 2);
    }
  });

  it("passes requests without a Host header through", () => {
    const noHost = Buffer.from("GET / HTTP/1.0\r\n\r\n");
    expect(planHttpFlight(noHost, "aggressive").segments).toEqual([noHost]);
  });
});

describe("classifyFirstFlight", () => {
  it("detects TLS, HTTP, partial and unknown flights", async () => {
    const hello = await captureClientHello({ servername: "example.com" });
    expect(classifyFirstFlight(hello).kind).toBe("tls");
    expect(classifyFirstFlight(hello.subarray(0, 20)).kind).toBe("incomplete");
    expect(classifyFirstFlight(Buffer.from("GET / HTTP/1.1\r\nHost: a\r\n\r\n")).kind).toBe("http");
    expect(classifyFirstFlight(Buffer.from("GET / HTTP/1.1\r\nHost: a\r\n")).kind).toBe("incomplete");
    expect(classifyFirstFlight(Buffer.from("SSH-2.0-OpenSSH_9.6\r\n")).kind).toBe("other");
    expect(classifyFirstFlight(Buffer.alloc(0)).kind).toBe("incomplete");
  });

  it("passes unknown protocols through as a single segment", () => {
    const data = Buffer.from("SSH-2.0-OpenSSH_9.6\r\n");
    expect(planFirstFlight(data, "aggressive")).toEqual({ segments: [data], delayMs: 0 });
  });
});
