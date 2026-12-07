import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { isOwnPacUrl } from "./pac";
import { noopLog, type LogFn } from "./types";

/** WinINet per-connection flag: "Use setup script". */
export const PROXY_TYPE_AUTO_PROXY_URL = 0x4;

/** The user's Internet Settings values we care about. null = value absent. */
export interface InternetSettingsSnapshot {
  autoConfigUrl: string | null;
  proxyEnable: number | null;
  proxyServer: string | null;
  proxyOverride: string | null;
  /** PROXY_TYPE_* flags from Connections\DefaultConnectionSettings, null when that blob is absent. */
  connectionFlags: number | null;
}

/** Abstracts the OS so the snapshot/restore logic can be tested with a fake. */
export interface ProxyBackend {
  read(): Promise<InternetSettingsSnapshot>;
  /**
   * Sets the automatic configuration script (url null = remove it) and whether
   * it is enabled, notifies running applications and returns the state read back.
   */
  applyAutoConfig(url: string | null, enabled: boolean): Promise<InternetSettingsSnapshot>;
}

export const snapshotSchema = z.object({
  autoConfigUrl: z.string().nullable(),
  proxyEnable: z.number().int().nullable(),
  proxyServer: z.string().nullable(),
  proxyOverride: z.string().nullable(),
  connectionFlags: z.number().int().nullable(),
});

const savedStateSchema = z.object({
  version: z.literal(1),
  pacUrl: z.string(),
  snapshot: snapshotSchema,
  savedAt: z.number(),
});

export type SavedNetworkState = z.infer<typeof savedStateSchema>;

export interface NetworkStateStore {
  /** null when nothing is saved; throws when the file exists but is unreadable. */
  load(): Promise<SavedNetworkState | null>;
  save(state: SavedNetworkState): Promise<void>;
  clear(): Promise<void>;
}

export class JsonFileStateStore implements NetworkStateStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<SavedNetworkState | null> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isErrnoCode(error, "ENOENT")) return null;
      throw error;
    }
    return savedStateSchema.parse(JSON.parse(text));
  }

  async save(state: SavedNetworkState): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(state, null, 2), "utf8");
    await rename(temp, this.#path);
  }

  async clear(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}

export function isAutoConfigEnabled(snapshot: InternetSettingsSnapshot): boolean {
  if (snapshot.connectionFlags !== null) return (snapshot.connectionFlags & PROXY_TYPE_AUTO_PROXY_URL) !== 0;
  return snapshot.autoConfigUrl !== null;
}

export type RepairOutcome = "restored" | "cleaned" | "nothing";

/**
 * Points Windows at our PAC file and puts everything back afterwards.
 * Fail-open by design: the PAC ends with "; DIRECT" and a PAC that cannot be
 * fetched makes Windows connect directly, so a crash never breaks the network.
 * The snapshot is written to disk before anything is changed so a crashed run
 * can be undone on the next start.
 */
export class SystemProxyController {
  readonly #backend: ProxyBackend;
  readonly #store: NetworkStateStore;
  readonly #log: LogFn;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(backend: ProxyBackend, store: NetworkStateStore, log: LogFn = noopLog) {
    this.#backend = backend;
    this.#store = store;
    this.#log = log;
  }

  enable(pacUrl: string): Promise<void> {
    return this.#serialize(async () => {
      if (await this.#loadSafely()) await this.#restoreUnlocked();
      const current = await this.#backend.read();
      // A leftover pointer to our own PAC (crash without a state file) must not become the "original".
      const original: InternetSettingsSnapshot = isOwnPacUrl(current.autoConfigUrl)
        ? {
            ...current,
            autoConfigUrl: null,
            connectionFlags:
              current.connectionFlags === null ? null : current.connectionFlags & ~PROXY_TYPE_AUTO_PROXY_URL,
          }
        : current;
      await this.#store.save({ version: 1, pacUrl, snapshot: original, savedAt: Date.now() });
      const after = await this.#backend.applyAutoConfig(pacUrl, true);
      if (after.autoConfigUrl !== pacUrl) throw new Error("System proxy did not take effect");
    });
  }

  /** Undoes our change. Returns false when there was nothing to undo. */
  restore(): Promise<boolean> {
    return this.#serialize(() => this.#restoreUnlocked());
  }

  /** Called on startup: undoes a change left behind by a crashed run. */
  async recoverStale(): Promise<boolean> {
    return this.restore();
  }

  /** Restores from the snapshot, or removes a dangling pointer to our own PAC. */
  repair(): Promise<RepairOutcome> {
    return this.#serialize(async () => {
      if (await this.#restoreUnlocked()) return "restored";
      const current = await this.#backend.read();
      if (isOwnPacUrl(current.autoConfigUrl)) {
        await this.#backend.applyAutoConfig(null, false);
        return "cleaned";
      }
      return "nothing";
    });
  }

  async #restoreUnlocked(): Promise<boolean> {
    let saved: SavedNetworkState | null;
    try {
      saved = await this.#store.load();
    } catch {
      // Unreadable snapshot: the safest thing left is removing our own PAC pointer.
      const current = await this.#backend.read();
      if (isOwnPacUrl(current.autoConfigUrl)) await this.#backend.applyAutoConfig(null, false);
      await this.#store.clear();
      return true;
    }
    if (!saved) return false;

    const current = await this.#backend.read();
    // Only undo our own change: if another program or the user replaced the PAC meanwhile, keep theirs.
    if (current.autoConfigUrl === null || isOwnPacUrl(current.autoConfigUrl)) {
      const wantUrl = saved.snapshot.autoConfigUrl;
      const wantEnabled = isAutoConfigEnabled(saved.snapshot);
      if (current.autoConfigUrl !== wantUrl || isAutoConfigEnabled(current) !== wantEnabled) {
        const after = await this.#backend.applyAutoConfig(wantUrl, wantEnabled);
        if (after.autoConfigUrl !== wantUrl) throw new Error("System proxy restore did not take effect");
      }
    } else {
      this.#log("warn", "SYSTEM_PROXY_RESTORED", "kept-external-change");
    }
    await this.#store.clear();
    return true;
  }

  async #loadSafely(): Promise<SavedNetworkState | null> {
    try {
      return await this.#store.load();
    } catch {
      return null;
    }
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
