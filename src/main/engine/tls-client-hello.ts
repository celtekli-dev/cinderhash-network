/**
 * Minimal, bounds-checked TLS ClientHello parser. It only extracts what the
 * fragmenters need: where the first record ends and where the SNI hostname sits.
 */

export const TLS_RECORD_HEADER = 5;
const CONTENT_TYPE_HANDSHAKE = 0x16;
const HANDSHAKE_CLIENT_HELLO = 0x01;
const EXTENSION_SERVER_NAME = 0x0000;
const SNI_HOST_NAME = 0x00;
/** RFC 8446 §5.1: TLSPlaintext.length MUST NOT exceed 2^14. */
const MAX_RECORD_PAYLOAD = 16_384;

export interface ClientHelloInfo {
  /** Byte offset right after the first TLS record (header + payload). */
  recordEnd: number;
  /** Legacy record-layer version, reused when re-wrapping fragments. */
  recordVersion: number;
  /** Absolute offset of the SNI hostname bytes inside the buffer, -1 when absent. */
  sniOffset: number;
  sniLength: number;
  serverName: string | null;
}

export type ClientHelloParse =
  { kind: "client-hello"; info: ClientHelloInfo } | { kind: "incomplete" } | { kind: "not-client-hello" };

/** Cheap check usable on the first bytes of a stream. */
export function looksLikeTlsHandshake(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  if (buf.readUInt8(0) !== CONTENT_TYPE_HANDSHAKE) return false;
  return buf.length < 2 || buf.readUInt8(1) === 0x03;
}

export function parseClientHello(buf: Buffer): ClientHelloParse {
  if (buf.length === 0) return { kind: "incomplete" };
  if (!looksLikeTlsHandshake(buf)) return { kind: "not-client-hello" };
  if (buf.length < TLS_RECORD_HEADER) return { kind: "incomplete" };

  const recordVersion = buf.readUInt16BE(1);
  const recordLength = buf.readUInt16BE(3);
  if (recordLength === 0 || recordLength > MAX_RECORD_PAYLOAD) return { kind: "not-client-hello" };
  const recordEnd = TLS_RECORD_HEADER + recordLength;
  if (buf.length < recordEnd) return { kind: "incomplete" };

  // Handshake header: type(1) + length(3).
  if (recordLength < 4) return { kind: "not-client-hello" };
  if (buf.readUInt8(TLS_RECORD_HEADER) !== HANDSHAKE_CLIENT_HELLO) return { kind: "not-client-hello" };
  const handshakeLength = buf.readUIntBE(TLS_RECORD_HEADER + 1, 3);
  const bodyStart = TLS_RECORD_HEADER + 4;
  // A ClientHello may continue in a later record; only parse what this record holds.
  const bodyEnd = Math.min(bodyStart + handshakeLength, recordEnd);

  const sni = findServerName(buf, bodyStart, bodyEnd);
  return {
    kind: "client-hello",
    info: {
      recordEnd,
      recordVersion,
      sniOffset: sni?.offset ?? -1,
      sniLength: sni?.length ?? 0,
      serverName: sni ? buf.toString("latin1", sni.offset, sni.offset + sni.length) : null,
    },
  };
}

interface SniLocation {
  offset: number;
  length: number;
}

function findServerName(buf: Buffer, start: number, end: number): SniLocation | null {
  let p = start;
  // client_version(2) + random(32)
  p += 2 + 32;
  if (p + 1 > end) return null;
  // legacy_session_id<0..32>
  p += 1 + buf.readUInt8(p);
  if (p + 2 > end) return null;
  // cipher_suites<2..2^16-2>
  p += 2 + buf.readUInt16BE(p);
  if (p + 1 > end) return null;
  // legacy_compression_methods<1..2^8-1>
  p += 1 + buf.readUInt8(p);
  if (p + 2 > end) return null;
  // extensions<8..2^16-1>
  const extensionsEnd = Math.min(p + 2 + buf.readUInt16BE(p), end);
  p += 2;

  while (p + 4 <= extensionsEnd) {
    const type = buf.readUInt16BE(p);
    const length = buf.readUInt16BE(p + 2);
    const dataStart = p + 4;
    const dataEnd = dataStart + length;
    if (dataEnd > extensionsEnd) return null;
    if (type === EXTENSION_SERVER_NAME) return parseServerNameExtension(buf, dataStart, dataEnd);
    p = dataEnd;
  }
  return null;
}

function parseServerNameExtension(buf: Buffer, start: number, end: number): SniLocation | null {
  if (start + 2 > end) return null;
  const listEnd = Math.min(start + 2 + buf.readUInt16BE(start), end);
  let p = start + 2;
  while (p + 3 <= listEnd) {
    const nameType = buf.readUInt8(p);
    const nameLength = buf.readUInt16BE(p + 1);
    const nameStart = p + 3;
    if (nameStart + nameLength > listEnd) return null;
    if (nameType === SNI_HOST_NAME && nameLength > 0) return { offset: nameStart, length: nameLength };
    p = nameStart + nameLength;
  }
  return null;
}
