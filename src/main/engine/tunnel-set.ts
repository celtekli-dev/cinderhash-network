import type net from "node:net";
import type { TrafficStats } from "@shared/ipc";

interface Tunnel {
  client: net.Socket;
  upstream: net.Socket;
  done: boolean;
}

/**
 * Bookkeeping for client↔upstream socket pairs: idle timeouts, closing both
 * sides together, and the traffic counters shown in the UI. Shared by the
 * local proxy and the SNI forwarder.
 */
export class TunnelSet {
  readonly #idleTimeoutMs: number;
  readonly #tunnels = new Set<Tunnel>();
  #totalConnections = 0;
  #closedBytesUp = 0;
  #closedBytesDown = 0;

  constructor(idleTimeoutMs: number) {
    this.#idleTimeoutMs = idleTimeoutMs;
  }

  get size(): number {
    return this.#tunnels.size;
  }

  /** Tracks a connected pair; whichever side closes, errors or idles out takes the other down. */
  attach(client: net.Socket, upstream: net.Socket): void {
    const tunnel: Tunnel = { client, upstream, done: false };
    this.#tunnels.add(tunnel);
    this.#totalConnections++;
    const close = (): void => this.#close(tunnel);
    client.setTimeout(this.#idleTimeoutMs);
    upstream.setTimeout(this.#idleTimeoutMs);
    upstream.setKeepAlive(true, 30_000);
    client.on("timeout", close);
    upstream.on("timeout", close);
    client.on("close", close);
    upstream.on("close", close);
    client.on("error", close);
    upstream.on("error", close);
  }

  closeAll(): void {
    for (const tunnel of [...this.#tunnels]) this.#close(tunnel);
  }

  stats(): TrafficStats {
    let up = this.#closedBytesUp;
    let down = this.#closedBytesDown;
    for (const tunnel of this.#tunnels) {
      up += tunnel.upstream.bytesWritten;
      down += tunnel.upstream.bytesRead;
    }
    return {
      totalConnections: this.#totalConnections,
      activeConnections: this.#tunnels.size,
      bytesUp: up,
      bytesDown: down,
    };
  }

  #close(tunnel: Tunnel): void {
    if (tunnel.done) return;
    tunnel.done = true;
    this.#tunnels.delete(tunnel);
    this.#closedBytesUp += tunnel.upstream.bytesWritten;
    this.#closedBytesDown += tunnel.upstream.bytesRead;
    tunnel.client.destroy();
    tunnel.upstream.destroy();
  }
}

export function sumStats(...all: TrafficStats[]): TrafficStats {
  return all.reduce(
    (sum, stats) => ({
      totalConnections: sum.totalConnections + stats.totalConnections,
      activeConnections: sum.activeConnections + stats.activeConnections,
      bytesUp: sum.bytesUp + stats.bytesUp,
      bytesDown: sum.bytesDown + stats.bytesDown,
    }),
    { totalConnections: 0, activeConnections: 0, bytesUp: 0, bytesDown: 0 },
  );
}
