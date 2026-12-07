import net from "node:net";
import tls from "node:tls";
import type { AddressInfo } from "node:net";
import type { ResolvedAddress, Resolver } from "../../src/main/engine/types";

export function listen(server: net.Server, host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port));
  });
}

export function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Captures the very first TLS record a real Node TLS client sends. */
export async function captureClientHello(options: { servername?: string } = {}): Promise<Buffer> {
  const server = net.createServer();
  const port = await listen(server);
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      server.once("connection", (socket) => {
        let data = Buffer.alloc(0);
        socket.on("data", (chunk: Buffer) => {
          data = Buffer.concat([data, chunk]);
          if (data.length >= 5 && data.length >= 5 + data.readUInt16BE(3)) {
            resolve(data.subarray(0, 5 + data.readUInt16BE(3)));
            socket.destroy();
          }
        });
        socket.on("error", () => undefined);
      });
      // The peer is a raw TCP server that never answers; only the ClientHello bytes matter.
      const client = tls.connect({
        host: "127.0.0.1",
        port,
        ALPNProtocols: ["h2", "http/1.1"],
        ...(options.servername !== undefined ? { servername: options.servername } : {}),
      });
      client.on("error", () => undefined);
      setTimeout(() => reject(new Error("No ClientHello captured")), 5000).unref();
    });
  } finally {
    await closeServer(server);
  }
}

/** Resolver that maps every name to fixed addresses (default: loopback). */
export function staticResolver(addresses: ResolvedAddress[] = [{ address: "127.0.0.1", family: 4 }]): Resolver & {
  setProvider(): void;
  close(): void;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    resolve(hostname: string) {
      calls.push(hostname);
      return Promise.resolve(addresses);
    },
    setProvider() {},
    close() {},
  };
}

/** Splits a byte stream into TLS records; throws when it is not well-formed. */
export function splitTlsRecords(data: Buffer): Array<{ type: number; version: number; payload: Buffer }> {
  const records: Array<{ type: number; version: number; payload: Buffer }> = [];
  let p = 0;
  while (p < data.length) {
    if (p + 5 > data.length) throw new Error("Truncated record header");
    const recordLength = data.readUInt16BE(p + 3);
    if (p + 5 + recordLength > data.length) throw new Error("Truncated record payload");
    records.push({
      type: data.readUInt8(p),
      version: data.readUInt16BE(p + 1),
      payload: data.subarray(p + 5, p + 5 + recordLength),
    });
    p += 5 + recordLength;
  }
  return records;
}

/**
 * Transparent TCP tap in front of `targetPort`: records the bytes the client
 * sends (and how many separate chunks they arrived in) before forwarding.
 */
export async function createTap(targetPort: number): Promise<{
  port: number;
  sessions: Array<{ chunks: Buffer[] }>;
  close(): Promise<void>;
}> {
  const sessions: Array<{ chunks: Buffer[] }> = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const session = { chunks: [] as Buffer[] };
    sessions.push(session);
    const upstream = net.connect(targetPort, "127.0.0.1");
    sockets.add(client);
    sockets.add(upstream);
    client.on("data", (chunk: Buffer) => {
      session.chunks.push(Buffer.from(chunk));
      upstream.write(chunk);
    });
    client.on("end", () => upstream.end());
    upstream.pipe(client);
    const destroy = (): void => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", destroy);
    upstream.on("error", destroy);
    client.on("close", destroy);
    upstream.on("close", destroy);
  });
  const port = await listen(server);
  return {
    port,
    sessions,
    async close() {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    },
  };
}
