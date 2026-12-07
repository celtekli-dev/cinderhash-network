import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeTls } from "../src/main/engine/tls-probe";
import { BYPASS_PROFILES } from "../src/main/engine/types";
import { closeServer, createTap, listen, splitTlsRecords, staticResolver } from "./helpers/net-helpers";
import { createSelfSignedCertificate } from "./helpers/self-signed";

describe("probeTls through the fragmenter against a real TLS server", () => {
  const { cert, key } = createSelfSignedCertificate(["localhost", "127.0.0.1"]);
  let server: tls.Server;
  let tap: Awaited<ReturnType<typeof createTap>>;

  beforeAll(async () => {
    server = tls.createServer({ cert, key, ALPNProtocols: ["http/1.1"] }, (socket) => {
      socket.on("error", () => undefined);
      socket.once("data", () => socket.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"));
    });
    const port = await listen(server);
    tap = await createTap(port);
  });

  afterAll(async () => {
    await tap.close();
    await closeServer(server);
  });

  for (const profile of BYPASS_PROFILES) {
    it(`${profile}: verified handshake + HTTP response`, async () => {
      const before = tap.sessions.length;
      const result = await probeTls({
        host: "localhost",
        port: tap.port,
        profile,
        resolver: staticResolver(),
        ca: cert,
        allowLoopback: true,
        requireHttpResponse: true,
        timeoutMs: 5000,
      });
      expect(result.ok).toBe(true);
      expect(result.handshakeMs).not.toBeNull();

      const session = tap.sessions[before];
      expect(session).toBeDefined();
      const chunks = session?.chunks ?? [];
      const wire = Buffer.concat(chunks);
      if (profile === "light") {
        // TCP-level split only: the bytes are an unmodified single-record ClientHello.
        // (Segment boundaries are not observable here: the in-process tap may read both segments at once.)
        const records = splitTlsRecords(wire.subarray(0, firstNonHandshake(wire)));
        expect(records).toHaveLength(1);
        expect(records[0]?.payload.includes("localhost")).toBe(true);
      } else {
        // The hostname never appears contiguously on the wire.
        expect(wire.subarray(0, firstNonHandshake(wire)).includes("localhost")).toBe(false);
        // The ClientHello arrived as several handshake records that rebuild a valid message.
        const records = splitTlsRecords(wire.subarray(0, firstNonHandshake(wire)));
        expect(records.length).toBeGreaterThanOrEqual(2);
        const handshake = Buffer.concat(records.map((r) => r.payload));
        expect(handshake[0]).toBe(0x01);
        expect(handshake.readUIntBE(1, 3)).toBe(handshake.length - 4);
      }
    });
  }

  it("fails on certificate mismatch (a block page or MITM would look like this)", async () => {
    const result = await probeTls({
      host: "wrong.example",
      port: tap.port,
      profile: "balanced",
      resolver: staticResolver(),
      ca: cert,
      allowLoopback: true,
      timeoutMs: 3000,
    });
    expect(result.ok).toBe(false);
  });

  it("fails fast when nothing listens", async () => {
    const result = await probeTls({
      host: "localhost",
      port: 1,
      profile: "light",
      resolver: staticResolver(),
      allowLoopback: true,
      timeoutMs: 3000,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses loopback destinations unless explicitly allowed", async () => {
    const result = await probeTls({
      host: "localhost",
      port: tap.port,
      profile: "light",
      resolver: staticResolver(),
      ca: cert,
    });
    expect(result.ok).toBe(false);
  });
});

/** Length of the leading run of handshake (0x16) records, i.e. the ClientHello flight. */
function firstNonHandshake(wire: Buffer): number {
  let p = 0;
  while (p + 5 <= wire.length && wire[p] === 0x16) {
    const end = p + 5 + wire.readUInt16BE(p + 3);
    if (end > wire.length) break;
    p = end;
  }
  return p;
}
