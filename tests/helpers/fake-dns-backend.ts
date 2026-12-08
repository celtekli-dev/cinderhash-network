import {
  ElevationDeclinedError,
  type AdapterDns,
  type DnsBackend,
  type DnsChange,
  type DnsStateStore,
  type SavedDnsState,
} from "../../src/main/engine/system-dns";

/** In-memory stand-in for the Windows adapters and the elevated DNS change. */
export class FakeDnsBackend implements DnsBackend {
  adapters: AdapterDns[];
  applyCalls: DnsChange[][] = [];
  /** Simulates the user clicking "No" on the administrator prompt. */
  declineElevation = false;
  /** Simulates a change that Windows silently does not take. */
  ignoreWrites = false;

  constructor(adapters: AdapterDns[]) {
    this.adapters = structuredClone(adapters);
  }

  read(): Promise<AdapterDns[]> {
    return Promise.resolve(structuredClone(this.adapters));
  }

  apply(changes: DnsChange[]): Promise<void> {
    this.applyCalls.push(structuredClone(changes));
    if (this.declineElevation) return Promise.reject(new ElevationDeclinedError("declined"));
    if (this.ignoreWrites) return Promise.resolve();
    for (const change of changes) {
      const adapter = this.adapters.find((a) => a.guid === change.guid);
      if (!adapter) continue;
      if (change.ipv4 !== undefined) adapter.ipv4 = [...change.ipv4];
      if (change.ipv6 !== undefined) adapter.ipv6 = [...change.ipv6];
    }
    return Promise.resolve();
  }

  adapter(guid: string): AdapterDns {
    const found = this.adapters.find((a) => a.guid === guid);
    if (!found) throw new Error(`no adapter ${guid}`);
    return found;
  }
}

export class MemoryDnsStateStore implements DnsStateStore {
  saved: SavedDnsState | null = null;
  corrupt = false;
  saves = 0;

  load(): Promise<SavedDnsState | null> {
    if (this.corrupt) return Promise.reject(new Error("corrupt"));
    return Promise.resolve(structuredClone(this.saved));
  }

  save(state: SavedDnsState): Promise<void> {
    this.saved = structuredClone(state);
    this.corrupt = false;
    this.saves++;
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.saved = null;
    this.corrupt = false;
    return Promise.resolve();
  }
}
