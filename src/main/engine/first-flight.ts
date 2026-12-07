import { parseClientHello, TLS_RECORD_HEADER, type ClientHelloInfo } from "./tls-client-hello";
import type { BypassProfile } from "./types";

/**
 * How the first client flight is put on the wire. Each segment is written as a
 * separate TCP send (the socket has Nagle disabled and we wait for each write
 * to be accepted before issuing the next one).
 */
export interface FlightPlan {
  segments: Buffer[];
  /** Pause between segments, in ms. */
  delayMs: number;
}

export type FirstFlight =
  { kind: "tls"; info: ClientHelloInfo } | { kind: "http" } | { kind: "incomplete" } | { kind: "other" };

/** Delay between fragments for the aggressive profile. Small enough to be unnoticeable. */
export const AGGRESSIVE_DELAY_MS = 4;
/** Give up waiting for a complete first flight beyond this size and pass it through. */
export const MAX_FIRST_FLIGHT = 64 * 1024;

const HTTP_METHOD = /^(?:GET|POST|HEAD|PUT|DELETE|OPTIONS|PATCH|TRACE) /;

export function passthrough(data: Buffer): FlightPlan {
  return { segments: data.length > 0 ? [data] : [], delayMs: 0 };
}

export function classifyFirstFlight(data: Buffer): FirstFlight {
  if (data.length === 0) return { kind: "incomplete" };
  const tls = parseClientHello(data);
  if (tls.kind === "client-hello") return { kind: "tls", info: tls.info };
  if (tls.kind === "incomplete") return data.length >= MAX_FIRST_FLIGHT ? { kind: "other" } : { kind: "incomplete" };

  const prefix = data.toString("latin1", 0, Math.min(data.length, 8));
  if (HTTP_METHOD.test(prefix)) {
    if (data.indexOf("\r\n\r\n") !== -1) return { kind: "http" };
    return data.length >= MAX_FIRST_FLIGHT ? { kind: "other" } : { kind: "incomplete" };
  }
  return { kind: "other" };
}

/** Plans the first flight; unknown protocols pass through untouched. */
export function planFirstFlight(data: Buffer, profile: BypassProfile): FlightPlan {
  const flight = classifyFirstFlight(data);
  if (flight.kind === "tls") return planTlsFlight(data, flight.info, profile);
  if (flight.kind === "http") return planHttpFlight(data, profile);
  return passthrough(data);
}

export function planTlsFlight(data: Buffer, info: ClientHelloInfo, profile: BypassProfile): FlightPlan {
  if (info.sniOffset < 0 || info.sniLength === 0) return passthrough(data);

  const record = data.subarray(0, info.recordEnd);
  const tail = data.subarray(info.recordEnd);
  const sniStart = info.sniOffset;
  const sniEnd = info.sniOffset + info.sniLength;
  const sniMiddle = sniStart + Math.max(1, Math.floor(info.sniLength / 2));

  switch (profile) {
    case "light":
      return { segments: appendTail(splitBuffer(record, [sniMiddle]), tail), delayMs: 0 };
    case "balanced":
      return {
        segments: appendTail(fragmentTlsRecord(record, info.recordVersion, [sniMiddle]), tail),
        delayMs: 0,
      };
    case "aggressive":
      return {
        segments: appendTail(
          // First record carries only the handshake type byte, then the hostname is cut three times.
          fragmentTlsRecord(record, info.recordVersion, [TLS_RECORD_HEADER + 1, sniStart + 1, sniMiddle, sniEnd - 1]),
          tail,
        ),
        delayMs: AGGRESSIVE_DELAY_MS,
      };
  }
}

/**
 * Re-wraps one TLS handshake record into several records, cutting the payload at
 * the given absolute offsets (offsets are relative to the start of `record`).
 */
export function fragmentTlsRecord(record: Buffer, recordVersion: number, cutOffsets: number[]): Buffer[] {
  const payload = record.subarray(TLS_RECORD_HEADER);
  const cuts = normalizeCuts(
    cutOffsets.map((offset) => offset - TLS_RECORD_HEADER),
    payload.length,
  );
  const records: Buffer[] = [];
  let start = 0;
  for (const end of [...cuts, payload.length]) {
    const piece = payload.subarray(start, end);
    const header = Buffer.allocUnsafe(TLS_RECORD_HEADER);
    header.writeUInt8(record.readUInt8(0), 0);
    header.writeUInt16BE(recordVersion, 1);
    header.writeUInt16BE(piece.length, 3);
    records.push(Buffer.concat([header, piece]));
    start = end;
  }
  return records;
}

/** Plain HTTP: hide the Host header from naive keyword matching. */
export function planHttpFlight(data: Buffer, profile: BypassProfile): FlightPlan {
  const headEnd = data.indexOf("\r\n\r\n");
  if (headEnd === -1) return passthrough(data);
  const head = data.toString("latin1", 0, headEnd + 4);
  const body = data.subarray(headEnd + 4);

  const match = /\r\nhost:[ \t]*/i.exec(head);
  if (!match) return passthrough(data);
  const lineStart = match.index + 2;
  const valueStart = match.index + match[0].length;
  const valueEnd = head.indexOf("\r\n", valueStart);
  if (valueEnd <= valueStart) return passthrough(data);
  const value = head.slice(valueStart, valueEnd);

  if (profile === "light") {
    const cut = valueStart + Math.max(1, Math.floor(value.length / 2));
    return { segments: appendTail(splitBuffer(Buffer.from(head, "latin1"), [cut]), body), delayMs: 0 };
  }

  // Header names are case-insensitive and the whitespace after the colon is optional (RFC 9110 §5.6.3).
  const headerName = "hOsT:";
  const separator = profile === "aggressive" ? "" : " ";
  const rebuilt = head.slice(0, lineStart) + headerName + separator + value + head.slice(valueEnd);
  const newValueStart = lineStart + headerName.length + separator.length;
  const cut = newValueStart + Math.max(1, Math.floor(value.length / 2));
  const buffer = Buffer.from(rebuilt, "latin1");

  if (profile === "balanced") {
    return { segments: appendTail(splitBuffer(buffer, [cut]), body), delayMs: 0 };
  }
  return {
    segments: appendTail(splitBuffer(buffer, [lineStart + 1, newValueStart, cut]), body),
    delayMs: AGGRESSIVE_DELAY_MS,
  };
}

export function splitBuffer(data: Buffer, cutOffsets: number[]): Buffer[] {
  const cuts = normalizeCuts(cutOffsets, data.length);
  const parts: Buffer[] = [];
  let start = 0;
  for (const end of [...cuts, data.length]) {
    parts.push(data.subarray(start, end));
    start = end;
  }
  return parts;
}

function normalizeCuts(cuts: number[], length: number): number[] {
  return [...new Set(cuts.filter((cut) => cut > 0 && cut < length))].sort((a, b) => a - b);
}

function appendTail(segments: Buffer[], tail: Buffer): Buffer[] {
  if (tail.length === 0) return segments;
  const last = segments.pop();
  return [...segments, last ? Buffer.concat([last, tail]) : tail];
}
