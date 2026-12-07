import net from "node:net";
import type { ResolvedAddress, Resolver } from "./types";

export interface UpstreamOptions {
  timeoutMs?: number;
  /** Refuse loopback/unspecified destinations (prevents proxy loops). Default true. */
  blockLoopback?: boolean;
  signal?: AbortSignal;
}

export class UpstreamError extends Error {
  override name = "UpstreamError";
  constructor(
    message: string,
    readonly reason: "dns" | "blocked" | "connect" | "timeout",
  ) {
    super(message);
  }
}

type Subnet = readonly [network: string, prefix: number];

/**
 * Addresses are classified by value through net.BlockList, never by string
 * shape, so alternative spellings (e.g. "::ffff:7f00:1") cannot slip past.
 * Each IPv4 range is also registered in its IPv4-mapped and NAT64 IPv6 forms.
 */
function buildBlockList(v4: readonly Subnet[], v6: readonly Subnet[]): net.BlockList {
  const list = new net.BlockList();
  for (const [network, prefix] of v4) {
    list.addSubnet(network, prefix, "ipv4");
    list.addSubnet(`::ffff:${network}`, 96 + prefix, "ipv6");
    list.addSubnet(`64:ff9b::${network}`, 96 + prefix, "ipv6"); // NAT64 embedding
  }
  for (const [network, prefix] of v6) list.addSubnet(network, prefix, "ipv6");
  return list;
}

const LOOPBACK = buildBlockList(
  [
    ["127.0.0.0", 8],
    ["0.0.0.0", 8],
  ],
  [
    ["::", 127], // :: and ::1
  ],
);

const PRIVATE = buildBlockList(
  [
    ["10.0.0.0", 8],
    ["172.16.0.0", 12],
    ["192.168.0.0", 16],
    ["169.254.0.0", 16],
    ["100.64.0.0", 10],
  ],
  [
    ["fc00::", 7],
    ["fe80::", 10],
    ["64:ff9b:1::", 48], // local-use NAT64 prefix
  ],
);

function inList(list: net.BlockList, address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return list.check(address, "ipv4");
  if (family === 6) return list.check(address, "ipv6");
  return false;
}

export function isLoopbackOrUnspecified(address: string): boolean {
  return inList(LOOPBACK, address);
}

/** Private, link-local and CGNAT ranges (the PAC already routes these DIRECT). */
export function isPrivateAddress(address: string): boolean {
  return inList(PRIVATE, address);
}

/**
 * Resolves through `resolver` (DoH) and opens a TCP connection, trying every
 * returned address (Node's happy-eyeballs implementation does the racing).
 */
export async function connectUpstream(
  host: string,
  port: number,
  resolver: Resolver,
  options: UpstreamOptions = {},
): Promise<net.Socket> {
  const { timeoutMs = 10_000, blockLoopback = true, signal } = options;

  let addresses: ResolvedAddress[];
  try {
    addresses = await resolver.resolve(host);
  } catch (error) {
    throw new UpstreamError(error instanceof Error ? error.message : "Lookup failed", "dns");
  }
  if (addresses.length === 0) throw new UpstreamError("No addresses", "dns");
  if (blockLoopback && addresses.some((a) => isLoopbackOrUnspecified(a.address))) {
    throw new UpstreamError("Loopback destination refused", "blocked");
  }
  // A hostname that resolves to a private address is a DNS-rebinding attempt
  // against the user's LAN; IP literals are the caller's explicit choice.
  if (blockLoopback && net.isIP(host) === 0 && addresses.some((a) => isPrivateAddress(a.address))) {
    throw new UpstreamError("Private destination refused", "blocked");
  }
  if (signal?.aborted) throw new UpstreamError("Aborted", "connect");

  const lookup: net.LookupFunction = (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all) {
      callback(null, addresses);
    } else {
      const first = addresses[0];
      if (first) callback(null, first.address, first.family);
      else callback(new Error("No addresses"), "", 4);
    }
  };

  return new Promise((resolve, reject) => {
    const first = addresses[0];
    const socket = net.connect({
      host: addresses.length === 1 && first ? first.address : host,
      port,
      lookup,
      noDelay: true,
      allowHalfOpen: true,
      autoSelectFamily: addresses.length > 1,
      autoSelectFamilyAttemptTimeout: 400,
    });
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.off("connect", onConnect);
      socket.off("error", onError);
    };
    const onConnect = (): void => {
      cleanup();
      resolve(socket);
    };
    const onError = (error: Error): void => {
      cleanup();
      socket.destroy();
      reject(new UpstreamError(error.message, "connect"));
    };
    const onAbort = (): void => onError(new Error("Aborted"));
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      reject(new UpstreamError("Connect timeout", "timeout"));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });
}
