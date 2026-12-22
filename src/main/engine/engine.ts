import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { splitRequiredDomains } from "@shared/app-domains";
import type {
  ActionResult,
  ConnectionState,
  DiagnosticResult,
  DnsProviderId,
  EngineErrorCode,
  EngineStatus,
  ProfileId,
  SystemWideErrorCode,
  TrafficStats,
} from "@shared/ipc";
import { BypassSocket } from "./bypass-socket";
import { runDiagnostics } from "./diagnostics";
import { DohResolver } from "./doh-resolver";
import {
  DEFAULT_DNS_ADDRESSES,
  LocalDnsServer,
  type DnsBindAddress,
  type DnsPolicy,
  type DnsTransport,
} from "./dns-server";
import { DomainMatcher } from "./domain-matcher";
import { StrategyCache } from "./flight-fallback";
import { pacUrl } from "./pac";
import { selectProfile, type ProbeFn } from "./profile-prober";
import { DEFAULT_PROXY_PORT, PortUnavailableError, ProxyServer } from "./proxy-server";
import { FORWARDER_HOST, SniForwarder } from "./sni-forwarder";
import type { SystemProxyController } from "./system-proxy";
import { probeTls } from "./tls-probe";
import { sumStats } from "./tunnel-set";
import { noopLog, type BypassProfile, type LogFn, type Resolver } from "./types";
import { UpdateRelay } from "./update-relay";

export interface EngineConfig {
  profile: ProfileId;
  dnsProvider: DnsProviderId;
}

/** What the engine needs from a resolver beyond `resolve`. */
export interface ManagedResolver extends Resolver {
  setProvider(id: DnsProviderId): void;
  close(): void;
}

/** Resolver for system-wide mode: raw DNS relay for the local DNS server plus lookups for the forwarder. */
export interface SystemResolver extends ManagedResolver, DnsTransport {}

export interface SystemWideConfig {
  /** App domains (normalized); each covers its subdomains. */
  domains: readonly string[];
  dnsProvider: DnsProviderId;
}

export type SystemWideStart =
  | { ok: true }
  | { ok: false; errorCode: Extract<SystemWideErrorCode, "DNS_PORT_UNAVAILABLE" | "FORWARDER_PORT_UNAVAILABLE"> };

/** Test hooks: where the DNS server and the forwarder listen, and where the forwarder connects. */
export interface SystemWideNetwork {
  dnsAddresses?: DnsBindAddress[];
  dnsPort?: number;
  forwarderHost?: string;
  forwarderTlsPort?: number;
  forwarderHttpPort?: number | null;
  upstreamTlsPort?: number;
  upstreamHttpPort?: number;
  /** Where the Discord update relay listens (0 = OS-assigned). */
  updateRelayPort?: number;
}

export interface EngineOptions {
  log?: LogFn;
  /** null = never touch the OS proxy settings (smoke tests, diagnostics-only runs). */
  systemProxy: SystemProxyController | null;
  preferredPort?: number;
  statusIntervalMs?: number;
  // Test hooks.
  createResolver?: (provider: DnsProviderId) => ManagedResolver;
  createSystemResolver?: (provider: DnsProviderId) => SystemResolver;
  systemWideNetwork?: SystemWideNetwork;
  probe?: ProbeFn;
  allowLoopbackTargets?: boolean;
}

interface SystemWideRuntime {
  resolver: SystemResolver;
  dns: LocalDnsServer;
  matcher: DomainMatcher;
}

const EMPTY_STATS: TrafficStats = { totalConnections: 0, activeConnections: 0, bytesUp: 0, bytesDown: 0 };
const EMPTY_MATCHER = new DomainMatcher([]);

type EngineEvents = { status: [EngineStatus] };

/** DoH sockets get the gentlest trick: plain TCP segmentation inside the SNI. */
function defaultResolver(provider: DnsProviderId, log: LogFn): DohResolver {
  return new DohResolver({
    provider,
    log,
    wrapSocket: (socket: Socket) => new BypassSocket(socket, "light"),
  });
}

/**
 * Orchestrates resolver, proxy server, profile selection and system proxy.
 * Electron-free so it can be unit-tested and run under plain Node.
 */
export class Engine extends EventEmitter<EngineEvents> {
  readonly #log: LogFn;
  readonly #systemProxy: SystemProxyController | null;
  readonly #preferredPort: number;
  readonly #statusIntervalMs: number;
  readonly #createResolver: (provider: DnsProviderId) => ManagedResolver;
  readonly #probe: ProbeFn;
  readonly #allowLoopbackTargets: boolean;
  readonly #createSystemResolver: (provider: DnsProviderId) => SystemResolver;
  readonly #systemWideNetwork: SystemWideNetwork;

  #state: ConnectionState = "idle";
  #errorCode: EngineErrorCode | null = null;
  #activeProfile: BypassProfile | null = null;
  #connectedAt: number | null = null;
  #resolver: ManagedResolver | null = null;
  #server: ProxyServer | null = null;
  #ticker: NodeJS.Timeout | null = null;
  #lastStatsKey = "";
  /** Bumped by every connect/disconnect so a stale connect can notice it was superseded. */
  #generation = 0;
  #lastWorkingProfile: BypassProfile | null = null;
  #transition: Promise<unknown> = Promise.resolve();
  /** Mode on/off and the domains the Windows rules cover (owned by the app, reported in the status). */
  #systemWideState: { enabled: boolean; appliedDomains: string[] } = { enabled: false, appliedDomains: [] };
  #systemWide: SystemWideRuntime | null = null;
  /** Runs only while connected: app domains are redirected to it only then. */
  #forwarder: SniForwarder | null = null;
  /** Discord's updater (TLS 1.2 only) is pointed at it while connected; see update-relay.ts. */
  #relay: UpdateRelay | null = null;
  /** Per-host first-flight strategies of this connection (proxy and forwarder); memory only, cleared on disconnect. */
  readonly #strategies = new StrategyCache();
  /** Hosts whose hello is never sent untouched by the fallback (see setSplitDomains). */
  #splitMatcher = new DomainMatcher(splitRequiredDomains([]));

  constructor(options: EngineOptions) {
    super();
    this.#log = options.log ?? noopLog;
    this.#systemProxy = options.systemProxy;
    this.#preferredPort = options.preferredPort ?? DEFAULT_PROXY_PORT;
    this.#statusIntervalMs = options.statusIntervalMs ?? 1000;
    this.#createResolver = options.createResolver ?? ((provider) => defaultResolver(provider, this.#log));
    this.#probe = options.probe ?? probeTls;
    this.#allowLoopbackTargets = options.allowLoopbackTargets ?? false;
    this.#createSystemResolver = options.createSystemResolver ?? ((provider) => defaultResolver(provider, this.#log));
    this.#systemWideNetwork = options.systemWideNetwork ?? {};
  }

  getStatus(): EngineStatus {
    return {
      state: this.#state,
      activeProfile: this.#state === "connected" ? this.#activeProfile : null,
      port: this.#state === "connected" ? (this.#server?.port ?? null) : null,
      connectedAt: this.#state === "connected" ? this.#connectedAt : null,
      stats: this.#stats(),
      errorCode: this.#errorCode,
      systemWide: {
        enabled: this.#systemWideState.enabled,
        appliedDomains: [...this.#systemWideState.appliedDomains],
        dnsServerRunning: this.#systemWide?.dns.listening ?? false,
        forwarderRunning: this.#forwarder?.listening ?? false,
      },
    };
  }

  get systemWideRunning(): boolean {
    return this.#systemWide !== null;
  }

  /** Where the local DNS server, the forwarder and the update relay listen (diagnostics, smoke tests). */
  get systemWideEndpoints(): {
    dns: ReadonlyArray<{ address: string; port: number }>;
    forwarder: { host: string; tls: number | null; http: number | null } | null;
    updateRelay: string | null;
  } {
    const forwarder = this.#forwarder;
    return {
      dns: this.#systemWide?.dns.boundAddresses ?? [],
      forwarder: forwarder?.listening ? { host: forwarder.host, ...forwarder.ports } : null,
      updateRelay: this.updateRelayUrl,
    };
  }

  /** Base URL of the Discord update relay; null unless connected with system-wide mode running. */
  get updateRelayUrl(): string | null {
    return this.#relay?.url ?? null;
  }

  /** Records the mode and what the Windows rules cover (the app owns both). */
  setSystemWideState(state: { enabled: boolean; appliedDomains: readonly string[] }): void {
    const current = this.#systemWideState;
    if (
      state.enabled === current.enabled &&
      state.appliedDomains.length === current.appliedDomains.length &&
      state.appliedDomains.every((domain, i) => domain === current.appliedDomains[i])
    ) {
      return;
    }
    this.#systemWideState = { enabled: state.enabled, appliedDomains: [...state.appliedDomains] };
    this.#emitStatus();
  }

  /**
   * Starts the local DNS server (real answers until connected). With
   * requireForwarder the forwarder ports are checked too, so enabling fails
   * before Windows is touched; the forwarder then runs only while connected.
   */
  startSystemWide(config: SystemWideConfig, options: { requireForwarder: boolean }): Promise<SystemWideStart> {
    return this.#enqueue(async (): Promise<SystemWideStart> => {
      if (this.#systemWide) {
        this.#systemWide.resolver.setProvider(config.dnsProvider);
        this.#systemWide.matcher = new DomainMatcher(config.domains);
        this.#systemWide.dns.clearCache();
        return { ok: true };
      }
      const network = this.#systemWideNetwork;
      const resolver = this.#createSystemResolver(config.dnsProvider);
      const runtime: SystemWideRuntime = {
        resolver,
        matcher: new DomainMatcher(config.domains),
        dns: new LocalDnsServer({
          transport: resolver,
          getPolicy: () => this.#dnsPolicy(),
          addresses: network.dnsAddresses ?? [...DEFAULT_DNS_ADDRESSES],
          port: network.dnsPort,
          log: this.#log,
        }),
      };
      try {
        await runtime.dns.listen();
      } catch {
        resolver.close();
        this.#log("error", "ENGINE_ERROR", "DNS_PORT_UNAVAILABLE");
        return { ok: false, errorCode: "DNS_PORT_UNAVAILABLE" };
      }
      this.#systemWide = runtime;

      if (this.#state === "connected") {
        if (!(await this.#startAppRouting()) && options.requireForwarder) {
          await this.#closeSystemWide();
          return { ok: false, errorCode: "FORWARDER_PORT_UNAVAILABLE" };
        }
      } else if (options.requireForwarder) {
        // A silent probe: it only proves the ports are free before Windows is touched.
        const probe = this.#newForwarder(noopLog);
        try {
          await probe.listen();
        } catch {
          await this.#closeSystemWide();
          this.#log("error", "ENGINE_ERROR", "FORWARDER_PORT_UNAVAILABLE");
          return { ok: false, errorCode: "FORWARDER_PORT_UNAVAILABLE" };
        } finally {
          await probe.close();
        }
      }
      this.#emitStatus();
      return { ok: true };
    });
  }

  /** Stops the forwarder and the local DNS server. */
  stopSystemWide(): Promise<void> {
    return this.#enqueue(async () => {
      await this.#closeSystemWide();
      this.#emitStatus();
    });
  }

  /** Hosts known to need their SNI split (app domains; see splitRequiredDomains). Applies at once. */
  setSplitDomains(domains: readonly string[]): void {
    this.#splitMatcher = new DomainMatcher(domains);
  }

  /** Applies an app-domain list change at once. */
  setSystemWideDomains(domains: readonly string[]): void {
    if (!this.#systemWide) return;
    this.#systemWide.matcher = new DomainMatcher(domains);
    this.#systemWide.dns.clearCache();
  }

  get isConnected(): boolean {
    return this.#state === "connected";
  }

  connect(config: EngineConfig): Promise<ActionResult> {
    if (this.#state === "connected" || this.#state === "connecting") return Promise.resolve({ ok: true });
    const generation = ++this.#generation;
    this.#setState("connecting", null);
    return this.#enqueue(() => this.#connect(config, generation));
  }

  disconnect(): Promise<ActionResult> {
    const generation = ++this.#generation;
    const wasRunning = this.#state !== "idle" && this.#state !== "error";
    if (wasRunning) this.#setState("disconnecting", null);
    return this.#enqueue(async () => {
      await this.#teardown();
      // A connect() issued after this disconnect owns the state from here on.
      if (generation === this.#generation) {
        this.#setState("idle", null);
        if (wasRunning) this.#log("info", "ENGINE_STOPPED");
      }
      return { ok: true };
    });
  }

  /** Applies settings changes live; "auto" re-probes in the background while staying connected. */
  async updateConfig(config: EngineConfig): Promise<void> {
    this.#systemWide?.resolver.setProvider(config.dnsProvider);
    if (!this.#resolver || this.#state !== "connected") return;
    this.#resolver.setProvider(config.dnsProvider);
    if (config.profile !== "auto") {
      if (config.profile !== this.#activeProfile) {
        this.#activeProfile = config.profile;
        this.#log("info", "PROFILE_SELECTED", config.profile);
        this.#emitStatus();
      }
      return;
    }
    const generation = this.#generation;
    const resolver = this.#resolver;
    const selection = await selectProfile({
      resolver,
      log: this.#log,
      probe: this.#probe,
      preferred: this.#activeProfile,
      isCancelled: () => generation !== this.#generation,
    });
    // The engine may have been disconnected or reconnected while probing.
    if (generation !== this.#generation || !this.isConnected) return;
    if (selection.ok && selection.profile !== this.#activeProfile) {
      this.#activeProfile = selection.profile;
      this.#lastWorkingProfile = selection.profile;
      this.#log("success", "PROFILE_SELECTED", selection.profile);
      this.#emitStatus();
    }
  }

  async runDiagnostics(config: EngineConfig): Promise<DiagnosticResult[]> {
    const connected = this.#state === "connected" && this.#resolver !== null;
    const resolver = connected && this.#resolver ? this.#resolver : this.#createResolver(config.dnsProvider);
    try {
      return await runDiagnostics({
        resolver,
        profile: connected && this.#activeProfile ? this.#activeProfile : config.profile,
        probe: this.#probe,
      });
    } finally {
      if (!connected) resolver.close();
      this.#log("info", "DIAGNOSTICS_DONE");
    }
  }

  async #connect(config: EngineConfig, generation: number): Promise<ActionResult> {
    const superseded = (): boolean => generation !== this.#generation;
    this.#log("info", "ENGINE_STARTING");
    const resolver = this.#createResolver(config.dnsProvider);
    this.#resolver = resolver;

    const server = new ProxyServer({
      resolver,
      getProfile: () => this.#activeProfile ?? "balanced",
      preferredPort: this.#preferredPort,
      allowLoopbackTargets: this.#allowLoopbackTargets,
      strategies: this.#strategies,
      needsSplit: (hostname) => this.#splitMatcher.matches(hostname),
      log: this.#log,
    });
    server.on("error", () => {
      if (this.#server === server) void this.#fail("UNKNOWN");
    });
    this.#server = server;

    let port: number;
    try {
      port = await server.listen();
    } catch (error) {
      return this.#abortConnect(error instanceof PortUnavailableError ? "PORT_UNAVAILABLE" : "UNKNOWN", generation);
    }
    if (superseded()) return { ok: false, errorCode: "CANCELLED" };
    this.#log("info", "PROXY_LISTENING", String(port));

    if (config.profile === "auto") {
      const selection = await selectProfile({
        resolver,
        log: this.#log,
        probe: this.#probe,
        preferred: this.#lastWorkingProfile,
        isCancelled: superseded,
      });
      if (superseded()) return { ok: false, errorCode: "CANCELLED" };
      if (!selection.ok) return this.#abortConnect(selection.errorCode, generation);
      this.#activeProfile = selection.profile;
      this.#lastWorkingProfile = selection.profile;
    } else {
      this.#activeProfile = config.profile;
    }
    this.#log("success", "PROFILE_SELECTED", this.#activeProfile);

    if (this.#systemProxy) {
      try {
        await this.#systemProxy.enable(pacUrl(port));
      } catch {
        return this.#abortConnect("SYSTEM_PROXY_FAILED", generation);
      }
      if (superseded()) return { ok: false, errorCode: "CANCELLED" };
      this.#log("success", "SYSTEM_PROXY_SET");
    }

    // System-wide mode: desktop apps reach the forwarder through the local DNS server.
    if (this.#systemWide) {
      await this.#startAppRouting();
      if (superseded()) return { ok: false, errorCode: "CANCELLED" };
    }

    this.#connectedAt = Date.now();
    this.#setState("connected", null);
    this.#startTicker();
    return { ok: true };
  }

  async #abortConnect(code: EngineErrorCode, generation: number): Promise<ActionResult> {
    await this.#teardown();
    if (generation === this.#generation) {
      this.#setState("error", code);
      this.#log("error", "ENGINE_ERROR", code);
    }
    return { ok: false, errorCode: code };
  }

  /** Runtime failure while connected: restore the network first, then report. */
  async #fail(code: EngineErrorCode): Promise<void> {
    this.#generation++;
    await this.#enqueue(async () => {
      await this.#teardown();
      this.#setState("error", code);
      this.#log("error", "ENGINE_ERROR", code);
    });
  }

  /** Restores the system proxy before closing the server so browsers switch over cleanly. */
  async #teardown(): Promise<void> {
    this.#stopTicker();
    if (this.#systemProxy) {
      try {
        if (await this.#systemProxy.restore()) this.#log("info", "SYSTEM_PROXY_RESTORED");
      } catch {
        this.#log("error", "ENGINE_ERROR", "SYSTEM_PROXY_FAILED");
      }
    }
    await this.#stopAppRouting();
    const server = this.#server;
    const resolver = this.#resolver;
    this.#server = null;
    this.#resolver = null;
    this.#activeProfile = null;
    this.#connectedAt = null;
    if (server) await server.close();
    resolver?.close();
    this.#strategies.clear();
  }

  #dnsPolicy(): DnsPolicy {
    const forwarder = this.#forwarder;
    return {
      matcher: this.#systemWide?.matcher ?? EMPTY_MATCHER,
      redirectTo: forwarder?.listening ? forwarder.host : null,
    };
  }

  /** DoH lookups of the system-wide runtime (the forwarder and the relay never use the system resolver). */
  readonly #systemWideResolver: Resolver = {
    resolve: (hostname) => {
      const runtime = this.#systemWide;
      return runtime ? runtime.resolver.resolve(hostname) : Promise.reject(new Error("System-wide mode is off"));
    },
  };

  #newForwarder(log: LogFn = this.#log): SniForwarder {
    const network = this.#systemWideNetwork;
    return new SniForwarder({
      resolver: this.#systemWideResolver,
      isAllowed: (hostname) => this.#systemWide?.matcher.matches(hostname) ?? false,
      getProfile: () => this.#activeProfile ?? "balanced",
      log,
      host: network.forwarderHost ?? FORWARDER_HOST,
      tlsPort: network.forwarderTlsPort,
      httpPort: network.forwarderHttpPort,
      upstreamTlsPort: network.upstreamTlsPort,
      upstreamHttpPort: network.upstreamHttpPort,
      allowLoopbackTargets: this.#allowLoopbackTargets,
      strategies: this.#strategies,
    });
  }

  /**
   * While connected with system-wide mode running: the forwarder and the update relay.
   * false = the forwarder could not listen (the proxy keeps working; app domains stay plain relays).
   */
  async #startAppRouting(): Promise<boolean> {
    const forwarderOk = await this.#startForwarder();
    await this.#startRelay();
    return forwarderOk;
  }

  async #stopAppRouting(): Promise<void> {
    const forwarder = this.#forwarder;
    const relay = this.#relay;
    this.#forwarder = null;
    this.#relay = null;
    await Promise.all([forwarder?.close(), relay?.close()]);
  }

  async #startForwarder(): Promise<boolean> {
    if (this.#forwarder) return true;
    const forwarder = this.#newForwarder();
    try {
      await forwarder.listen();
    } catch {
      this.#log("warn", "ENGINE_ERROR", "FORWARDER_PORT_UNAVAILABLE");
      return false;
    }
    this.#forwarder = forwarder;
    return true;
  }

  /** Best effort: without it only Discord's updater misses out (it falls back to the forwarder). */
  async #startRelay(): Promise<void> {
    if (this.#relay) return;
    const relay = new UpdateRelay({
      resolver: this.#systemWideResolver,
      getProfile: () => this.#activeProfile ?? "balanced",
      log: this.#log,
      port: this.#systemWideNetwork.updateRelayPort,
      upstreamPort: this.#systemWideNetwork.upstreamTlsPort,
      allowLoopbackTargets: this.#allowLoopbackTargets,
    });
    try {
      await relay.listen();
    } catch {
      this.#log("warn", "ENGINE_ERROR", "UPDATE_RELAY_UNAVAILABLE");
      return;
    }
    this.#relay = relay;
  }

  async #closeSystemWide(): Promise<void> {
    await this.#stopAppRouting();
    const runtime = this.#systemWide;
    this.#systemWide = null;
    if (!runtime) return;
    await runtime.dns.close();
    runtime.resolver.close();
  }

  #stats(): TrafficStats {
    const parts: TrafficStats[] = [];
    if (this.#server) parts.push(this.#server.stats());
    if (this.#forwarder) parts.push(this.#forwarder.stats());
    if (this.#relay) parts.push(this.#relay.stats());
    return parts.length > 0 ? sumStats(...parts) : { ...EMPTY_STATS };
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#transition.then(task, task);
    this.#transition = run.catch(() => undefined);
    return run;
  }

  #setState(state: ConnectionState, errorCode: EngineErrorCode | null): void {
    this.#state = state;
    this.#errorCode = errorCode;
    this.#emitStatus();
  }

  #emitStatus(): void {
    const status = this.getStatus();
    this.#lastStatsKey = statsKey(status.stats);
    this.emit("status", status);
  }

  #startTicker(): void {
    this.#stopTicker();
    this.#ticker = setInterval(() => {
      if (this.#state !== "connected" || !this.#server) return;
      const key = statsKey(this.#stats());
      if (key !== this.#lastStatsKey) this.#emitStatus();
    }, this.#statusIntervalMs);
    this.#ticker.unref();
  }

  #stopTicker(): void {
    if (this.#ticker) clearInterval(this.#ticker);
    this.#ticker = null;
  }
}

function statsKey(stats: TrafficStats): string {
  return `${stats.totalConnections}/${stats.activeConnections}/${stats.bytesUp}/${stats.bytesDown}`;
}
