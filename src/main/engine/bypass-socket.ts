import { Duplex } from "node:stream";
import type { Socket } from "node:net";
import { classifyFirstFlight, planFirstFlight } from "./first-flight";
import { writePlan } from "./segment-writer";
import type { BypassProfile } from "./types";

/**
 * Wraps a connected TCP socket so that the first flight written into it (for
 * example by `tls.connect({ socket })`) goes out fragmented by `profile`.
 * Used by our own TLS clients: profile probes, diagnostics and DoH.
 * The proxy data path does not use this wrapper; it pipes raw sockets.
 */
export class BypassSocket extends Duplex {
  readonly #socket: Socket;
  readonly #profile: BypassProfile;
  #pending: Buffer[] = [];
  #firstFlightDone = false;

  constructor(socket: Socket, profile: BypassProfile) {
    super({ allowHalfOpen: false });
    this.#socket = socket;
    this.#profile = profile;
    socket.setNoDelay(true);
    socket.on("data", (chunk: Buffer) => {
      if (!this.push(chunk)) socket.pause();
    });
    socket.on("end", () => this.push(null));
    socket.on("error", (error) => this.destroy(error));
    socket.on("close", () => {
      if (!this.destroyed) this.destroy();
    });
  }

  override _read(): void {
    this.#socket.resume();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    if (this.#firstFlightDone) {
      this.#socket.write(chunk, callback);
      return;
    }
    this.#pending.push(chunk);
    const data = Buffer.concat(this.#pending);
    if (classifyFirstFlight(data).kind === "incomplete") {
      callback();
      return;
    }
    this.#firstFlightDone = true;
    this.#pending = [];
    writePlan(this.#socket, planFirstFlight(data, this.#profile)).then(
      () => callback(),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error))),
    );
  }

  override _final(callback: (error?: Error | null) => void): void {
    const flush = Buffer.concat(this.#pending);
    this.#pending = [];
    if (flush.length > 0) this.#socket.write(flush);
    this.#socket.end(() => callback());
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.#socket.destroy();
    callback(error);
  }
}
