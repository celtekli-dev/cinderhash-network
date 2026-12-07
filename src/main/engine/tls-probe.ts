import tls from "node:tls";
import { performance } from "node:perf_hooks";
import { BypassSocket } from "./bypass-socket";
import type { BypassProfile, Resolver } from "./types";
import { connectUpstream } from "./upstream";

export interface ProbeOptions {
  host: string;
  port?: number;
  /** null = plain direct connection through the system resolver (what the user gets without us). */
  profile: BypassProfile | null;
  resolver?: Resolver;
  timeoutMs?: number;
  /** After the handshake, send a HEAD request and require an HTTP response. */
  requireHttpResponse?: boolean;
  // Test hooks.
  ca?: string | Buffer;
  allowLoopback?: boolean;
}

export interface ProbeResult {
  ok: boolean;
  /** Time from TCP connect start to a verified TLS handshake (ms). */
  handshakeMs: number | null;
}

/**
 * Completes a real, certificate-verified TLS handshake to `host`, optionally
 * through the first-flight fragmenter. A censor that resets the connection or
 * injects a block page makes it fail.
 */
export async function probeTls(options: ProbeOptions): Promise<ProbeResult> {
  const { host, port = 443, profile, resolver, timeoutMs = 6000, requireHttpResponse = false } = options;
  const controller = new AbortController();
  const started = performance.now();
  let tlsSocket: tls.TLSSocket | null = null;
  const deadline = setTimeout(() => {
    controller.abort();
    tlsSocket?.destroy();
  }, timeoutMs);

  try {
    const common: tls.ConnectionOptions = {
      servername: host,
      ALPNProtocols: ["http/1.1"],
      minVersion: "TLSv1.2",
      ...(options.ca ? { ca: options.ca } : {}),
    };
    if (profile === null || !resolver) {
      tlsSocket = tls.connect({ ...common, host, port });
    } else {
      const raw = await connectUpstream(host, port, resolver, {
        timeoutMs,
        signal: controller.signal,
        blockLoopback: !options.allowLoopback,
      });
      tlsSocket = tls.connect({ ...common, socket: new BypassSocket(raw, profile) });
    }
    const socket = tlsSocket;
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", () => resolve());
      socket.once("error", reject);
      socket.once("close", () => reject(new Error("Closed before handshake")));
    });
    const handshakeMs = Math.round(performance.now() - started);
    if (requireHttpResponse) await expectHttpResponse(socket, host);
    return { ok: true, handshakeMs };
  } catch {
    return { ok: false, handshakeMs: null };
  } finally {
    clearTimeout(deadline);
    tlsSocket?.destroy();
  }
}

function expectHttpResponse(socket: tls.TLSSocket, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length >= 5) {
        if (received.toString("latin1", 0, 5) === "HTTP/") resolve();
        else reject(new Error("Not an HTTP response"));
      }
    });
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("Closed before response")));
    socket.write(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n`);
  });
}
