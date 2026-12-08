import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { noopLog, type LogFn } from "./types";

export type DnsFamily = "ipv4" | "ipv6";
const FAMILIES: readonly DnsFamily[] = ["ipv4", "ipv6"];

/**
 * What system-wide mode sets: the local DNS server first, a public resolver
 * second. When our process is not running, Windows falls back to the second
 * entry, so the machine is never left without DNS (fail-open).
 */
export const SYSTEM_WIDE_DNS: Readonly<Record<DnsFamily, readonly string[]>> = {
  ipv4: ["127.0.0.1", "1.1.1.1"],
  ipv6: ["::1", "2606:4700:4700::1111"],
};

/** DNS configuration of one network adapter, as read from Windows. */
export interface AdapterDns {
  /** Interface GUID, e.g. "{1846B5C5-...}". */
  guid: string;
  /** Interface index (ifIndex). */
  index: number;
  /** Media connected ("Up"). Only connected adapters are switched; any saved adapter is restored. */
  connected: boolean;
  /** Static server list for the family; [] = automatic (DHCP / router); null = family not enabled. */
  ipv4: string[] | null;
  ipv6: string[] | null;
}

/** New static server list per family; [] = back to automatic. Absent family = untouched. */
export interface DnsChange {
  guid: string;
  index: number;
  ipv4?: string[];
  ipv6?: string[];
}

/** Abstracts Windows so the snapshot/restore logic can be tested with a fake. */
export interface DnsBackend {
  /** Every physical adapter, connected or not. Needs no elevation. */
  read(): Promise<AdapterDns[]>;
  /**
   * Applies all changes in one elevated step (one administrator prompt) and
   * flushes the resolver cache. Throws ElevationDeclinedError when the prompt
   * is refused (then nothing was changed).
   */
  apply(changes: DnsChange[]): Promise<void>;
}

export class ElevationDeclinedError extends Error {
  override name = "ElevationDeclinedError";
}

export class NoNetworkAdapterError extends Error {
  override name = "NoNetworkAdapterError";
}

export class SystemDnsError extends Error {
  override name = "SystemDnsError";
}

const savedAdapterSchema = z.object({
  guid: z.string(),
  index: z.number().int(),
  // Present = we changed that family; the value is what to put back ([] = automatic).
  ipv4: z.array(z.string()).optional(),
  ipv6: z.array(z.string()).optional(),
});

const savedDnsStateSchema = z.object({
  version: z.literal(1),
  savedAt: z.number(),
  adapters: z.array(savedAdapterSchema),
});

export type SavedDnsState = z.infer<typeof savedDnsStateSchema>;
type SavedAdapter = z.infer<typeof savedAdapterSchema>;

export interface DnsStateStore {
  /** null when nothing is saved; throws when the file exists but is unreadable. */
  load(): Promise<SavedDnsState | null>;
  save(state: SavedDnsState): Promise<void>;
  clear(): Promise<void>;
}

export class JsonFileDnsStateStore implements DnsStateStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<SavedDnsState | null> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
    return savedDnsStateSchema.parse(JSON.parse(text));
  }

  async save(state: SavedDnsState): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(state, null, 2), "utf8");
    await rename(temp, this.#path);
  }

  async clear(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}

export function sameServers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value.toLowerCase() === b[i]?.toLowerCase());
}

/** Our exact signature; a user's own "127.0.0.1" setup (e.g. a local resolver) is not ours. */
function isOurs(servers: readonly string[] | null, family: DnsFamily): boolean {
  return servers !== null && sameServers(servers, SYSTEM_WIDE_DNS[family]);
}

const guidKey = (guid: string): string => guid.replace(/[{}]/g, "").toLowerCase();

export type DnsRepairOutcome = "restored" | "cleaned" | "nothing";

export interface SystemDnsOptions {
  /** Also switch IPv6 DNS (only when the local server listens on ::1). Default true. */
  ipv6?: boolean;
}

/**
 * Points Windows DNS at the local DNS server and puts the exact previous
 * configuration back afterwards (DHCP vs static, server lists, IPv4 and IPv6).
 * The snapshot is written before anything is changed, so a crash can be undone.
 */
export class SystemDnsController {
  readonly #backend: DnsBackend;
  readonly #store: DnsStateStore;
  readonly #log: LogFn;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(backend: DnsBackend, store: DnsStateStore, log: LogFn = noopLog) {
    this.#backend = backend;
    this.#store = store;
    this.#log = log;
  }

  /** Switches every connected adapter. No prompt when everything already points at us. */
  enable(options: SystemDnsOptions = {}): Promise<void> {
    const ipv6 = options.ipv6 ?? true;
    return this.#serialize(async () => {
      const previous = await this.#loadSafely();
      const adapters = (await this.#backend.read()).filter((a) => a.connected && (a.ipv4 !== null || a.ipv6 !== null));
      if (adapters.length === 0) throw new NoNetworkAdapterError("No connected network adapter");

      const entries = new Map<string, SavedAdapter>(
        (previous?.adapters ?? []).map((entry) => [guidKey(entry.guid), { ...entry }]),
      );
      const changes: DnsChange[] = [];
      for (const adapter of adapters) {
        const entry: SavedAdapter = entries.get(guidKey(adapter.guid)) ?? { guid: adapter.guid, index: adapter.index };
        entry.index = adapter.index;
        const change: DnsChange = { guid: adapter.guid, index: adapter.index };
        for (const family of FAMILIES) {
          const current = adapter[family];
          if (current === null || (family === "ipv6" && !ipv6)) continue;
          if (isOurs(current, family)) {
            // Ours already, e.g. after a crash that lost the snapshot: the original is unknown, automatic is the safe default.
            entry[family] ??= [];
          } else {
            entry[family] = [...current];
            change[family] = [...SYSTEM_WIDE_DNS[family]];
          }
        }
        entries.set(guidKey(adapter.guid), entry);
        if (change.ipv4 || change.ipv6) changes.push(change);
      }

      await this.#store.save({
        version: 1,
        savedAt: Date.now(),
        adapters: [...entries.values()].filter((e) => e.ipv4 !== undefined || e.ipv6 !== undefined),
      });
      if (changes.length === 0) return;

      try {
        await this.#backend.apply(changes);
      } catch (error) {
        if (error instanceof ElevationDeclinedError) {
          // Nothing was changed: the snapshot goes back to what it was.
          if (previous) await this.#store.save(previous);
          else await this.#store.clear();
        }
        throw error;
      }
      // The snapshot stays on failure, so a later restore can undo a partial change.
      await this.#verify(changes, "System DNS change did not take effect");
      this.#log("success", "SYSTEM_DNS_SET");
    });
  }

  /**
   * Restores the saved configuration (an unreadable snapshot: resets our exact
   * signature to automatic). false = nothing to undo, no prompt. Keeps the
   * snapshot when the prompt is refused.
   */
  disable(): Promise<boolean> {
    return this.#serialize(async () => {
      const snapshot = await this.#loadChecked();
      if (snapshot === "corrupt") return (await this.#resetSignature(true)) > 0;
      if (!snapshot) return false;
      await this.#restore(snapshot);
      return true;
    });
  }

  /** A snapshot file exists (a corrupt one counts): cheap, no PowerShell. */
  hasSnapshot(): Promise<boolean> {
    return this.#serialize(async () => {
      try {
        return (await this.#store.load()) !== null;
      } catch {
        return true;
      }
    });
  }

  /**
   * True when system-wide mode is in effect (a snapshot exists and an adapter
   * still points at us). A snapshot whose change is gone is dropped. No prompt.
   */
  isActive(): Promise<boolean> {
    return this.#serialize(async () => {
      const snapshot = await this.#loadChecked();
      if (!snapshot) return false;
      const adapters = await this.#backend.read();
      const byGuid = new Map(adapters.map((a) => [guidKey(a.guid), a]));
      const active =
        snapshot === "corrupt"
          ? adapters.some((adapter) => FAMILIES.some((f) => isOurs(adapter[f], f)))
          : snapshot.adapters.some((entry) => {
              const adapter = byGuid.get(guidKey(entry.guid));
              return adapter !== undefined && FAMILIES.some((f) => entry[f] !== undefined && isOurs(adapter[f], f));
            });
      if (!active) await this.#store.clear();
      return active;
    });
  }

  /** Restores from the snapshot, or (without a usable one) resets our exact signature to automatic. */
  repair(): Promise<DnsRepairOutcome> {
    return this.#serialize(async () => {
      const snapshot = await this.#loadChecked();
      if (snapshot && snapshot !== "corrupt") {
        await this.#restore(snapshot);
        return "restored";
      }
      return (await this.#resetSignature(snapshot === "corrupt")) > 0 ? "cleaned" : "nothing";
    });
  }

  /** Without a usable snapshot: every adapter family set to exactly our servers goes back to automatic. */
  async #resetSignature(clearStore: boolean): Promise<number> {
    const changes: DnsChange[] = [];
    for (const adapter of await this.#backend.read()) {
      const change: DnsChange = { guid: adapter.guid, index: adapter.index };
      for (const family of FAMILIES) if (isOurs(adapter[family], family)) change[family] = [];
      if (change.ipv4 || change.ipv6) changes.push(change);
    }
    if (changes.length > 0) {
      await this.#backend.apply(changes);
      await this.#verify(changes, "System DNS repair did not take effect");
      this.#log("info", "SYSTEM_DNS_RESTORED");
    }
    if (clearStore) await this.#store.clear();
    return changes.length;
  }

  async #restore(saved: SavedDnsState): Promise<void> {
    const adapters = new Map((await this.#backend.read()).map((a) => [guidKey(a.guid), a]));
    const changes: DnsChange[] = [];
    let keptExternal = false;
    for (const entry of saved.adapters) {
      const adapter = adapters.get(guidKey(entry.guid));
      if (!adapter) continue; // Adapter removed meanwhile: nothing left to put back.
      const change: DnsChange = { guid: adapter.guid, index: adapter.index };
      for (const family of FAMILIES) {
        const original = entry[family];
        const current = adapter[family];
        if (original === undefined || current === null) continue;
        // Only undo our own change: if the user or another program set something else meanwhile, keep theirs.
        if (!isOurs(current, family)) keptExternal = true;
        else if (!sameServers(current, original)) change[family] = [...original];
      }
      if (change.ipv4 || change.ipv6) changes.push(change);
    }
    if (changes.length > 0) {
      await this.#backend.apply(changes);
      await this.#verify(changes, "System DNS restore did not take effect");
    }
    await this.#store.clear();
    this.#log("info", "SYSTEM_DNS_RESTORED", keptExternal ? "kept-external-change" : undefined);
  }

  async #verify(changes: DnsChange[], message: string): Promise<void> {
    const after = new Map((await this.#backend.read()).map((a) => [guidKey(a.guid), a]));
    for (const change of changes) {
      const adapter = after.get(guidKey(change.guid));
      for (const family of FAMILIES) {
        const wanted = change[family];
        if (wanted === undefined) continue;
        const current = adapter?.[family];
        if (!current || !sameServers(current, wanted)) throw new SystemDnsError(message);
      }
    }
  }

  async #loadChecked(): Promise<SavedDnsState | "corrupt" | null> {
    try {
      return await this.#store.load();
    } catch {
      return "corrupt";
    }
  }

  async #loadSafely(): Promise<SavedDnsState | null> {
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
