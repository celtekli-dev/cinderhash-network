/** DNS wire format (RFC 1035) helpers for DNS-over-HTTPS (RFC 8484). */

export const DNS_TYPE_A = 1;
export const DNS_TYPE_CNAME = 5;
export const DNS_TYPE_SOA = 6;
export const DNS_TYPE_AAAA = 28;
export const DNS_TYPE_OPT = 41;
export const DNS_TYPE_SVCB = 64;
export const DNS_TYPE_HTTPS = 65;
export const DNS_CLASS_IN = 1;
const EDNS_OPTION_PADDING = 12;
/** RFC 8467 recommends padding queries to a multiple of 128 bytes. */
const QUERY_PADDING_BLOCK = 128;

export const RCODE_NOERROR = 0;
export const RCODE_FORMERR = 1;
export const RCODE_SERVFAIL = 2;
export const RCODE_NXDOMAIN = 3;
export const RCODE_NOTIMP = 4;
export const RCODE_REFUSED = 5;

const HEADER_LENGTH = 12;
const FLAG_QR = 0x8000;
const FLAG_TC = 0x0200;
const FLAG_RD = 0x0100;
const FLAG_RA = 0x0080;
const FLAG_CD = 0x0010;
/** Classic DNS-over-UDP limit when the client sent no EDNS(0) record. */
export const UDP_DEFAULT_PAYLOAD = 512;
/** We never send UDP answers larger than this, whatever the client advertises. */
export const UDP_MAX_PAYLOAD = 4096;

export interface DnsAnswer {
  type: number;
  ttl: number;
  data: Buffer;
}

export interface DnsResponse {
  id: number;
  rcode: number;
  truncated: boolean;
  answers: DnsAnswer[];
}

export class DnsFormatError extends Error {
  override name = "DnsFormatError";
}

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;

export function encodeName(hostname: string): Buffer {
  const name = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (name.length === 0 || name.length > 253) throw new DnsFormatError("Invalid hostname length");
  const parts: Buffer[] = [];
  for (const label of name.split(".")) {
    if (!LABEL.test(label)) throw new DnsFormatError("Invalid hostname label");
    parts.push(Buffer.from([label.length]), Buffer.from(label, "ascii"));
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/** Builds a recursive query with ID 0 (RFC 8484 §4.1) and EDNS(0) padding. */
export function encodeQuery(hostname: string, type: number): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // id
  header.writeUInt16BE(0x0100, 2); // RD
  header.writeUInt16BE(1, 4); // QDCOUNT
  header.writeUInt16BE(1, 10); // ARCOUNT (OPT)
  const question = Buffer.alloc(4);
  question.writeUInt16BE(type, 0);
  question.writeUInt16BE(DNS_CLASS_IN, 2);
  const name = encodeName(hostname);

  const optFixed = 11; // root name(1) + type(2) + class(2) + ttl(4) + rdlength(2)
  const paddingOptionHeader = 4;
  const unpadded = header.length + name.length + question.length + optFixed + paddingOptionHeader;
  const paddingLength = (QUERY_PADDING_BLOCK - (unpadded % QUERY_PADDING_BLOCK)) % QUERY_PADDING_BLOCK;

  const opt = Buffer.alloc(optFixed + paddingOptionHeader + paddingLength);
  opt.writeUInt8(0, 0);
  opt.writeUInt16BE(DNS_TYPE_OPT, 1);
  opt.writeUInt16BE(4096, 3); // requestor's UDP payload size
  opt.writeUInt32BE(0, 5);
  opt.writeUInt16BE(paddingOptionHeader + paddingLength, 9);
  opt.writeUInt16BE(EDNS_OPTION_PADDING, 11);
  opt.writeUInt16BE(paddingLength, 13);

  return Buffer.concat([header, name, question, opt]);
}

/** Returns the offset just past a (possibly compressed) domain name. */
function skipName(buf: Buffer, offset: number): number {
  let p = offset;
  for (let guard = 0; guard < 128; guard++) {
    if (p >= buf.length) throw new DnsFormatError("Name exceeds message");
    const length = buf.readUInt8(p);
    if (length === 0) return p + 1;
    if ((length & 0xc0) === 0xc0) {
      if (p + 2 > buf.length) throw new DnsFormatError("Truncated pointer");
      return p + 2;
    }
    if ((length & 0xc0) !== 0) throw new DnsFormatError("Unsupported label type");
    p += 1 + length;
  }
  throw new DnsFormatError("Name too long");
}

export function decodeResponse(buf: Buffer): DnsResponse {
  if (buf.length < 12) throw new DnsFormatError("Message too short");
  const id = buf.readUInt16BE(0);
  const flags = buf.readUInt16BE(2);
  if ((flags & 0x8000) === 0) throw new DnsFormatError("Not a response");
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);

  let p = 12;
  for (let i = 0; i < qdCount; i++) {
    p = skipName(buf, p) + 4;
    if (p > buf.length) throw new DnsFormatError("Truncated question");
  }

  const answers: DnsAnswer[] = [];
  for (let i = 0; i < anCount; i++) {
    p = skipName(buf, p);
    if (p + 10 > buf.length) throw new DnsFormatError("Truncated answer");
    const type = buf.readUInt16BE(p);
    const ttl = buf.readUInt32BE(p + 4);
    const rdLength = buf.readUInt16BE(p + 8);
    const rdStart = p + 10;
    if (rdStart + rdLength > buf.length) throw new DnsFormatError("Truncated rdata");
    answers.push({ type, ttl, data: buf.subarray(rdStart, rdStart + rdLength) });
    p = rdStart + rdLength;
  }

  return { id, rcode: flags & 0x000f, truncated: (flags & 0x0200) !== 0, answers };
}

export function formatIpv4(data: Buffer): string {
  return `${data.readUInt8(0)}.${data.readUInt8(1)}.${data.readUInt8(2)}.${data.readUInt8(3)}`;
}

export function formatIpv6(data: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(data.readUInt16BE(i).toString(16));
  // Compress the longest run of zero groups (RFC 5952).
  let bestStart = -1;
  let bestLength = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== "0") {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === "0") j++;
    if (j - i > bestLength && j - i > 1) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  if (bestStart === -1) return groups.join(":");
  const head = groups.slice(0, bestStart).join(":");
  const tail = groups.slice(bestStart + bestLength).join(":");
  return `${head}::${tail}`;
}

// ----- Local DNS server side: parsing client queries and building answers -----

export interface DnsQuestion {
  /** Lowercased name without the trailing dot; null when a label holds bytes a hostname cannot (never matched). */
  name: string | null;
  type: number;
  qclass: number;
}

export interface DnsQuery {
  id: number;
  opcode: number;
  recursionDesired: boolean;
  checkingDisabled: boolean;
  question: DnsQuestion;
  /** Offset just past the question section; bytes 12..questionEnd are echoed in answers. */
  questionEnd: number;
  /** EDNS(0) data from the client's OPT record, null without one. */
  edns: { udpPayloadSize: number; dnssecOk: boolean } | null;
}

const HOSTNAME_LABEL = /^[a-z0-9_*-]{1,63}$/;

/** Reads an uncompressed name (queries never need compression). */
function readQueryName(buf: Buffer, offset: number): { name: string | null; end: number } {
  const labels: string[] = [];
  let p = offset;
  let clean = true;
  let total = 0;
  for (;;) {
    if (p >= buf.length) throw new DnsFormatError("Name exceeds message");
    const length = buf.readUInt8(p);
    if (length === 0) return { name: clean ? labels.join(".") : null, end: p + 1 };
    if ((length & 0xc0) !== 0) throw new DnsFormatError("Compressed or extended label in question");
    if (p + 1 + length > buf.length) throw new DnsFormatError("Label exceeds message");
    total += length + 1;
    if (total > 255) throw new DnsFormatError("Name too long");
    const label = buf.toString("latin1", p + 1, p + 1 + length).toLowerCase();
    if (!HOSTNAME_LABEL.test(label)) clean = false;
    labels.push(label);
    p += 1 + length;
  }
}

/** Parses a client query. Throws DnsFormatError for anything that is not a single-question query. */
export function parseQuery(buf: Buffer): DnsQuery {
  if (buf.length < HEADER_LENGTH) throw new DnsFormatError("Message too short");
  const id = buf.readUInt16BE(0);
  const flags = buf.readUInt16BE(2);
  if ((flags & FLAG_QR) !== 0) throw new DnsFormatError("Not a query");
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const nsCount = buf.readUInt16BE(8);
  const arCount = buf.readUInt16BE(10);
  if (qdCount !== 1) throw new DnsFormatError("Expected exactly one question");

  const { name, end } = readQueryName(buf, HEADER_LENGTH);
  if (end + 4 > buf.length) throw new DnsFormatError("Truncated question");
  const question: DnsQuestion = { name, type: buf.readUInt16BE(end), qclass: buf.readUInt16BE(end + 2) };
  const questionEnd = end + 4;

  let edns: DnsQuery["edns"] = null;
  let p = questionEnd;
  for (let i = 0; i < anCount + nsCount + arCount; i++) {
    p = skipName(buf, p);
    if (p + 10 > buf.length) throw new DnsFormatError("Truncated record");
    const type = buf.readUInt16BE(p);
    const rdLength = buf.readUInt16BE(p + 8);
    if (type === DNS_TYPE_OPT && i >= anCount + nsCount) {
      edns = { udpPayloadSize: buf.readUInt16BE(p + 2), dnssecOk: (buf.readUInt32BE(p + 4) & 0x8000) !== 0 };
    }
    p += 10 + rdLength;
    if (p > buf.length) throw new DnsFormatError("Truncated rdata");
  }

  return {
    id,
    opcode: (flags >> 11) & 0x0f,
    recursionDesired: (flags & FLAG_RD) !== 0,
    checkingDisabled: (flags & FLAG_CD) !== 0,
    question,
    questionEnd,
    edns,
  };
}

/** Largest UDP answer this client can take (RFC 6891 §6.2.5: never below 512). */
export function udpPayloadLimit(query: DnsQuery): number {
  if (!query.edns) return UDP_DEFAULT_PAYLOAD;
  return Math.min(UDP_MAX_PAYLOAD, Math.max(UDP_DEFAULT_PAYLOAD, query.edns.udpPayloadSize));
}

export interface SyntheticRecord {
  /** Owner name; null = compression pointer to the question name. */
  owner: string | null;
  type: number;
  ttl: number;
  data: Buffer;
}

function responseFlags(query: DnsQuery, rcode: number, truncated = false): number {
  return (
    FLAG_QR |
    (query.opcode << 11) |
    (truncated ? FLAG_TC : 0) |
    (query.recursionDesired ? FLAG_RD : 0) |
    FLAG_RA |
    (query.checkingDisabled ? FLAG_CD : 0) |
    (rcode & 0x0f)
  );
}

function encodeRecord(record: SyntheticRecord): Buffer {
  const owner = record.owner === null ? Buffer.from([0xc0, HEADER_LENGTH]) : encodeName(record.owner);
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(record.type, 0);
  fixed.writeUInt16BE(DNS_CLASS_IN, 2);
  fixed.writeUInt32BE(record.ttl >>> 0, 4);
  fixed.writeUInt16BE(record.data.length, 8);
  return Buffer.concat([owner, fixed, record.data]);
}

/** Minimal OPT record advertising our own UDP limit (sent back only when the client used EDNS). */
function optRecord(): Buffer {
  const opt = Buffer.alloc(11);
  opt.writeUInt8(0, 0);
  opt.writeUInt16BE(DNS_TYPE_OPT, 1);
  opt.writeUInt16BE(1232, 3);
  opt.writeUInt32BE(0, 5);
  opt.writeUInt16BE(0, 9);
  return opt;
}

/**
 * Builds an answer to `query` from scratch, echoing its question bytes (so a
 * client's 0x20 case randomization survives) and its ID, RD and CD bits.
 */
export function buildAnswer(
  queryBytes: Buffer,
  query: DnsQuery,
  rcode: number,
  answers: SyntheticRecord[] = [],
  authority: SyntheticRecord[] = [],
): Buffer {
  const header = Buffer.alloc(HEADER_LENGTH);
  header.writeUInt16BE(query.id, 0);
  header.writeUInt16BE(responseFlags(query, rcode), 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(answers.length, 6);
  header.writeUInt16BE(authority.length, 8);
  header.writeUInt16BE(query.edns ? 1 : 0, 10);
  return Buffer.concat([
    header,
    queryBytes.subarray(HEADER_LENGTH, query.questionEnd),
    ...answers.map(encodeRecord),
    ...authority.map(encodeRecord),
    ...(query.edns ? [optRecord()] : []),
  ]);
}

/** Error answer (SERVFAIL, FORMERR, NOTIMP...) without records. */
export function buildErrorAnswer(queryBytes: Buffer, query: DnsQuery, rcode: number): Buffer {
  return buildAnswer(queryBytes, query, rcode);
}

/** FORMERR for messages too broken to parse: only the ID (and opcode) can be echoed. */
export function buildFormatError(queryBytes: Buffer): Buffer | null {
  if (queryBytes.length < HEADER_LENGTH) return null;
  const flags = queryBytes.readUInt16BE(2);
  if ((flags & FLAG_QR) !== 0) return null;
  const header = Buffer.alloc(HEADER_LENGTH);
  header.writeUInt16BE(queryBytes.readUInt16BE(0), 0);
  header.writeUInt16BE(FLAG_QR | (flags & 0x7800) | (flags & FLAG_RD) | FLAG_RA | RCODE_FORMERR, 2);
  return header;
}

/** Negative-caching SOA (RFC 2308) with root names; `minimum` bounds how long the "no data" is cached. */
export function syntheticSoa(owner: string, ttl: number): SyntheticRecord {
  const data = Buffer.alloc(2 + 20);
  // mname = ".", rname = "." (two root labels), then serial, refresh, retry, expire, minimum.
  data.writeUInt8(0, 0);
  data.writeUInt8(0, 1);
  data.writeUInt32BE(1, 2);
  data.writeUInt32BE(3600, 6);
  data.writeUInt32BE(600, 10);
  data.writeUInt32BE(86400, 14);
  data.writeUInt32BE(ttl, 18);
  return { owner, type: DNS_TYPE_SOA, ttl, data };
}

export function ipv4Bytes(address: string): Buffer {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new RangeError("Not an IPv4 address");
  }
  return Buffer.from(parts);
}

/** Header + question only, TC set: tells a UDP client to retry over TCP. */
export function truncateAnswer(answer: Buffer, query: DnsQuery): Buffer {
  const header = Buffer.alloc(HEADER_LENGTH);
  header.writeUInt16BE(query.id, 0);
  header.writeUInt16BE(answer.readUInt16BE(2) | FLAG_TC, 2);
  header.writeUInt16BE(1, 4);
  return Buffer.concat([header, answer.subarray(HEADER_LENGTH, query.questionEnd)]);
}

export function withId(message: Buffer, id: number): Buffer {
  const copy = Buffer.from(message);
  copy.writeUInt16BE(id, 0);
  return copy;
}

/** Offsets of every TTL field outside the question section (OPT records excluded: their TTL holds flags). */
export function ttlOffsets(buf: Buffer): number[] {
  if (buf.length < HEADER_LENGTH) throw new DnsFormatError("Message too short");
  const qdCount = buf.readUInt16BE(4);
  const records = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let p = HEADER_LENGTH;
  for (let i = 0; i < qdCount; i++) {
    p = skipName(buf, p) + 4;
    if (p > buf.length) throw new DnsFormatError("Truncated question");
  }
  const offsets: number[] = [];
  for (let i = 0; i < records; i++) {
    p = skipName(buf, p);
    if (p + 10 > buf.length) throw new DnsFormatError("Truncated record");
    if (buf.readUInt16BE(p) !== DNS_TYPE_OPT) offsets.push(p + 4);
    p += 10 + buf.readUInt16BE(p + 8);
    if (p > buf.length) throw new DnsFormatError("Truncated rdata");
  }
  return offsets;
}

/** Smallest TTL in the message, null when it holds no records. */
export function minimumTtl(buf: Buffer): number | null {
  let min: number | null = null;
  for (const offset of ttlOffsets(buf)) {
    const ttl = buf.readUInt32BE(offset);
    min = min === null ? ttl : Math.min(min, ttl);
  }
  return min;
}

/** Copy of `buf` with every record TTL replaced by `map(ttl)`. */
export function mapTtls(buf: Buffer, map: (ttl: number) => number): Buffer {
  const copy = Buffer.from(buf);
  for (const offset of ttlOffsets(copy)) {
    copy.writeUInt32BE(Math.max(0, Math.floor(map(copy.readUInt32BE(offset)))) >>> 0, offset);
  }
  return copy;
}

export function responseRcode(buf: Buffer): number {
  return buf.readUInt16BE(2) & 0x000f;
}
