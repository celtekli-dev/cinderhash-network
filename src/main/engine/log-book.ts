import type { LogCode, LogEntry, LogLevel } from "@shared/ipc";

type Listener = (entry: LogEntry) => void;

/**
 * In-memory ring buffer of engine/app events. Never persisted.
 * Callers must only pass stable codes and short non-identifying details (no hostnames, no URLs).
 */
export class LogBook {
  readonly #max: number;
  readonly #entries: LogEntry[] = [];
  readonly #listeners = new Set<Listener>();

  constructor(max = 200) {
    this.#max = max;
  }

  add(level: LogLevel, code: LogCode, detail?: string): LogEntry {
    const entry: LogEntry =
      detail === undefined ? { time: Date.now(), level, code } : { time: Date.now(), level, code, detail };
    this.#entries.push(entry);
    if (this.#entries.length > this.#max) this.#entries.splice(0, this.#entries.length - this.#max);
    for (const listener of this.#listeners) {
      try {
        listener(entry);
      } catch {
        // A faulty listener must never break logging.
      }
    }
    return entry;
  }

  list(): LogEntry[] {
    return this.#entries.slice();
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
