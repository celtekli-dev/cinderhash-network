import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import type {
  ActionResult,
  ConnectionState,
  DiagnosticResult,
  DnsProviderId,
  EngineErrorCode,
  EngineStatus,
  ProfileId,
  TrafficStats,
} from "@shared/ipc";
import { BypassSocket } from "./bypass-socket";
import { runDiagnostics } from "./diagnostics";
import { DohResolver } from "./doh-resolver";
import { pacUrl } from "./pac";
import { selectProfile, type ProbeFn } from "./profile-prober";
import { DEFAULT_PROXY_PORT, PortUnavailableError, ProxyServer } from "./proxy-server";
import type { SystemProxyController } from "./system-proxy";
import { probeTls } from "./tls-probe";
import { noopLog, type BypassProfile, type LogFn, type Resolver } from "./types";

export interface EngineConfig {
  profile: ProfileId;
  dnsProvider: DnsProviderId;
}

/** What the engine needs from a resolver beyond `resolve`. */
export interface ManagedResolver extends Resolver {
  setProvider(id: DnsProviderId): void;
  close(): void;
}

export interface EngineOptions {
  log?: LogFn;
  /** null = never touch the OS proxy settings (smoke tests, diagnostics-only runs). */
  systemProxy: SystemProxyController | null;
  preferredPort?: number;
  statusIntervalMs?: number;
  // Test hooks.
  createResolver?: (provider: DnsProviderId) => ManagedResolver;
  probe?: ProbeFn;
  allowLoopbackTargets?: boolean;
}

const EMPTY_STATS: TrafficStats = { totalConnections: 0, activeConnections: 0, bytesUp: 0, bytesDown: 0 };

type EngineEvents = { status: [EngineStatus] };

/** DoH sockets get the gentlest trick: plain TCP segmentation inside the SNI. */
function defaultResolver(provider: DnsProviderId, log: LogFn): ManagedResolver {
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

  constructor(options: EngineOptions) {
    super();
    this.#log = options.log ?? noopLog;
    this.#systemProxy = options.systemProxy;
    this.#preferredPort = options.preferredPort ?? DEFAULT_PROXY_PORT;
    this.#statusIntervalMs = options.statusIntervalMs ?? 1000;
    this.#createResolver = options.createResolver ?? ((provider) => defaultResolver(provider, this.#log));
    this.#probe = options.probe ?? probeTls;
    this.#allowLoopbackTargets = options.allowLoopbackTargets ?? false;
  }

  getStatus(): EngineStatus {
    return {
      state: this.#state,
      activeProfile: this.#state === "connected" ? this.#activeProfile : null,
      port: this.#state === "connected" ? (this.#server?.port ?? null) : null,
      connectedAt: this.#state === "connected" ? this.#connectedAt : null,
      stats: this.#server ? this.#server.stats() : { ...EMPTY_STATS },
      errorCode: this.#errorCode,
    };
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
    const server = this.#server;
    const resolver = this.#resolver;
    this.#server = null;
    this.#resolver = null;
    this.#activeProfile = null;
    this.#connectedAt = null;
    if (server) await server.close();
    resolver?.close();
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
      const key = statsKey(this.#server.stats());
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
