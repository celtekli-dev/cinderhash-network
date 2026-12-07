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

export function isLoopbackOrUnspecified(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return address.startsWith("127.") || address === "0.0.0.0";
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    return mapped?.[1] !== undefined && isLoopbackOrUnspecified(mapped[1]);
  }
  return false;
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
