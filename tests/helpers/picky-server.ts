import net from "node:net";
import type tls from "node:tls";
import { closeServer, listen } from "./net-helpers";

/** How the ClientHello arrived: in one TLS record (possibly over several TCP segments) or re-wrapped into several. */
export type HelloShape = "single-record" | "multi-record" | "not-tls";
/** "late" answers like "answer", after LATE_ANSWER_MS. */
export type PickyOutcome = "answer" | "late" | "reset" | "silent";

export const LATE_ANSWER_MS = 400;

export interface PickySession {
  shape: HelloShape;
  outcome: PickyOutcome;
}

/** Shape of the first TLS record on the wire; null while it is incomplete. */
export function helloShape(data: Buffer): HelloShape | null {
  if (data.length === 0) return null;
  if (data[0] !== 0x16) return "not-tls";
  if (data.length < 5) return null;
  const recordEnd = 5 + data.readUInt16BE(3);
  if (data.length < recordEnd) return null;
  const payload = data.subarray(5, recordEnd);
  if (payload.length < 4) return "multi-record";
  const messageLength = payload.readUIntBE(1, 3);
  return 4 + messageLength <= payload.length ? "single-record" : "multi-record";
}

/**
 * A raw TCP listener in front of a real TLS server. It reads the first flight,
 * decides from its shape what to do (answer through the TLS server, reset the
 * connection, or stay silent), and records every session. Models servers and
 * middleboxes that react to how a ClientHello is fragmented.
 */
export async function createPickyServer(
  tlsServer: tls.Server,
  decide: (shape: HelloShape) => PickyOutcome,
): Promise<{ port: number; sessions: PickySession[]; openSockets(): number; close(): Promise<void> }> {
  const sessions: PickySession[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let data = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      data = Buffer.concat([data, chunk]);
      const shape = helloShape(data);
      if (shape === null) return;
      socket.off("data", onData);
      socket.pause();
      const outcome = decide(shape);
      sessions.push({ shape, outcome });
      if (outcome === "reset") socket.resetAndDestroy();
      else if (outcome === "answer" || outcome === "late") {
        const answer = (): void => {
          if (socket.destroyed) return;
          socket.unshift(data);
          tlsServer.emit("connection", socket);
        };
        if (outcome === "late") setTimeout(answer, LATE_ANSWER_MS);
        else answer();
      }
    };
    socket.on("data", onData);
  });
  const port = await listen(server);
  return {
    port,
    sessions,
    openSockets: () => sockets.size,
    async close() {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    },
  };
}
