import type { ConnectionState } from "@shared/ipc";

/** What a quiet start tells the user: connected, running without a connection, or a failed connect. */
export type StartupNoticeKind = "connected" | "running" | "connect-failed";

/**
 * A start with Windows (--hidden) shows no window, so without a word from the
 * tray the user cannot tell the app started at all. This decides the single
 * notice such a start gets: when the automatic connect settles, or right away
 * when nothing connects by itself. Never on a normal start or a later connect.
 */
export class StartupNotice {
  #pending: boolean;
  readonly #autoConnect: boolean;

  constructor(options: { quietStart: boolean; autoConnect: boolean }) {
    this.#pending = options.quietStart;
    this.#autoConnect = options.autoConnect;
  }

  /** At startup: "running" when nothing will connect by itself. */
  initial(): StartupNoticeKind | null {
    if (!this.#pending || this.#autoConnect) return null;
    this.#pending = false;
    return "running";
  }

  onState(state: ConnectionState): StartupNoticeKind | null {
    if (!this.#pending) return null;
    if (state === "connected") {
      this.#pending = false;
      return "connected";
    }
    if (state === "error") {
      this.#pending = false;
      return "connect-failed";
    }
    return null;
  }

  /** The user opened the window: the notice has nothing left to say. */
  cancel(): void {
    this.#pending = false;
  }
}
