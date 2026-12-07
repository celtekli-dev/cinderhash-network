import {
  PROXY_TYPE_AUTO_PROXY_URL,
  type InternetSettingsSnapshot,
  type NetworkStateStore,
  type ProxyBackend,
  type SavedNetworkState,
} from "../../src/main/engine/system-proxy";

/** In-memory stand-in for HKCU\...\Internet Settings + the WinINet API. */
export class FakeProxyBackend implements ProxyBackend {
  state: InternetSettingsSnapshot;
  applyCalls: Array<{ url: string | null; enabled: boolean }> = [];
  failApply = false;
  /** Simulates a broken notification: the write is silently ignored. */
  ignoreWrites = false;
  onApply: (() => void) | null = null;

  constructor(initial: Partial<InternetSettingsSnapshot> = {}) {
    this.state = {
      autoConfigUrl: null,
      proxyEnable: 0,
      proxyServer: null,
      proxyOverride: null,
      connectionFlags: 0x9,
      ...initial,
    };
  }

  read(): Promise<InternetSettingsSnapshot> {
    return Promise.resolve({ ...this.state });
  }

  applyAutoConfig(url: string | null, enabled: boolean): Promise<InternetSettingsSnapshot> {
    this.onApply?.();
    this.applyCalls.push({ url, enabled });
    if (this.failApply) return Promise.reject(new Error("access denied"));
    if (!this.ignoreWrites) {
      const flags = this.state.connectionFlags ?? 1;
      this.state = {
        ...this.state,
        autoConfigUrl: url,
        connectionFlags: enabled && url ? flags | PROXY_TYPE_AUTO_PROXY_URL : flags & ~PROXY_TYPE_AUTO_PROXY_URL,
      };
    }
    return this.read();
  }
}

export class MemoryStateStore implements NetworkStateStore {
  saved: SavedNetworkState | null = null;
  corrupt = false;

  load(): Promise<SavedNetworkState | null> {
    if (this.corrupt) return Promise.reject(new Error("corrupt"));
    return Promise.resolve(this.saved);
  }

  save(state: SavedNetworkState): Promise<void> {
    this.saved = structuredClone(state);
    this.corrupt = false;
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.saved = null;
    this.corrupt = false;
    return Promise.resolve();
  }
}
