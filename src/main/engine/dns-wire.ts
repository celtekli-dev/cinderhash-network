/** DNS wire format (RFC 1035) helpers for DNS-over-HTTPS (RFC 8484). */

export const DNS_TYPE_A = 1;
export const DNS_TYPE_CNAME = 5;
export const DNS_TYPE_AAAA = 28;
const DNS_TYPE_OPT = 41;
const DNS_CLASS_IN = 1;
const EDNS_OPTION_PADDING = 12;
/** RFC 8467 recommends padding queries to a multiple of 128 bytes. */
const QUERY_PADDING_BLOCK = 128;

export const RCODE_NOERROR = 0;
export const RCODE_SERVFAIL = 2;
export const RCODE_NXDOMAIN = 3;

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
