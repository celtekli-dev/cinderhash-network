import type net from "node:net";
import { passthrough, planFirstFlight, type FlightPlan } from "./first-flight";
import { writePlan } from "./segment-writer";
import type { TunnelSet } from "./tunnel-set";
import type { BypassProfile, LogFn } from "./types";

/**
 * Adaptive first flight for TLS tunnels. Some servers (and the middleboxes in
 * front of them) reset a connection whose ClientHello arrives re-wrapped into
 * several TLS records, while a merely TCP-split or untouched hello is fine.
 * The engine holds the client's first flight, sends it with the active
 * profile, and when the server closes, resets or stays silent before sending a
 * single byte, it opens a new connection and replays the same flight with the
 * next, gentler strategy. Nothing reaches the client until one attempt has
 * answered, so the client never notices. What worked is remembered per host,
 * in memory only, once the server has answered with it.
 *
 * The last rung, the untouched hello, is what the browser would send without
 * the app; it is what makes a strict server work when even a TCP split is
 * refused. Hosts known to need the split (the app domains: Discord, Roblox,
 * the user's own) never get it: for them the gentlest rung is "light".
 */

/** How a first flight goes on the wire: a bypass profile, or untouched. */
export type FlightStrategy = BypassProfile | "passthrough";

const LADDERS: Readonly<Record<BypassProfile, readonly FlightStrategy[]>> = {
  aggressive: ["aggressive", "balanced", "light", "passthrough"],
  balanced: ["balanced", "light", "passthrough"],
  light: ["light", "passthrough"],
};

/** Silence after the first flight before the next strategy joins the race. */
export const FALLBACK_SILENCE_MS = 3000;
export const STRATEGY_CACHE_TTL_MS = 30 * 60_000;
/** An untouched hello is remembered for less time: the split is tried again sooner. */
export const PASSTHROUGH_CACHE_TTL_MS = 5 * 60_000;
export const STRATEGY_CACHE_MAX_ENTRIES = 512;

const TLS_HANDSHAKE_RECORD = 0x16;

/**
 * The profile first, then the gentler ones, ending with the untouched hello
 * (left out with splitRequired); a remembered strategy goes first.
 */
export function strategyLadder(
  profile: BypassProfile,
  remembered: FlightStrategy | null = null,
  splitRequired = false,
): FlightStrategy[] {
  const base = LADDERS[profile].filter((strategy) => !splitRequired || strategy !== "passthrough");
  // An untouched hello learned before the host was listed does not count.
  if (remembered === null || remembered === base[0] || (splitRequired && remembered === "passthrough")) return base;
  return [remembered, ...base.filter((strategy) => strategy !== remembered)];
}

export function planForStrategy(data: Buffer, strategy: FlightStrategy): FlightPlan {
  return strategy === "passthrough" ? passthrough(data) : planFirstFlight(data, strategy);
}

/** The log line of a learned fallback: which strategy, never which host. */
export function fallbackLogger(log: LogFn): (strategy: FlightStrategy) => void {
  return (strategy) => log("info", "FIRST_FLIGHT_FALLBACK", strategy);
}

export interface StrategyCacheOptions {
  ttlMs?: number;
  /** Age limit of a remembered untouched hello. */
  passthroughTtlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Which strategy a host needed instead of the profile's own, keyed by
 * "host:port". In memory only (the app stores no browsing data), bounded in
 * size and age; the engine clears it when it disconnects. The age counts from
 * when the strategy was learned (a success does not extend it), so the
 * profile is tried again after a while.
 */
export class StrategyCache {
  readonly #entries = new Map<string, { strategy: FlightStrategy; expiresAt: number }>();
  readonly #ttlMs: number;
  readonly #passthroughTtlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => number;

  constructor(options: StrategyCacheOptions = {}) {
    this.#ttlMs = options.ttlMs ?? STRATEGY_CACHE_TTL_MS;
    this.#passthroughTtlMs = options.passthroughTtlMs ?? PASSTHROUGH_CACHE_TTL_MS;
    this.#maxEntries = Math.max(1, options.maxEntries ?? STRATEGY_CACHE_MAX_ENTRIES);
    this.#now = options.now ?? Date.now;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string): FlightStrategy | null {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    this.#entries.delete(key);
    if (entry.expiresAt <= this.#now()) return null;
    // Re-inserted: the map's order is least recently used first.
    this.#entries.set(key, entry);
    return entry.strategy;
  }

  /** True when this is news: the host had no (live) entry or a different strategy. */
  remember(key: string, strategy: FlightStrategy): boolean {
    const current = this.#entries.get(key);
    const now = this.#now();
    this.#entries.delete(key);
    if (current && current.strategy === strategy && current.expiresAt > now) {
      this.#entries.set(key, current);
      return false;
    }
    const ttl = strategy === "passthrough" ? this.#passthroughTtlMs : this.#ttlMs;
    this.#entries.set(key, { strategy, expiresAt: now + ttl });
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= this.#maxEntries) break;
      this.#entries.delete(oldest);
    }
    return true;
  }

  /** Drops the entry if it still says `strategy` (a newer success is kept). */
  forget(key: string, strategy: FlightStrategy): void {
    if (this.#entries.get(key)?.strategy === strategy) this.#entries.delete(key);
  }

  clear(): void {
    this.#entries.clear();
  }
}

export interface AdaptiveFlightOptions {
  /** Paused; it stays paused until an attempt wins, so later client bytes wait for the winner. */
  client: net.Socket;
  /** A complete TLS ClientHello (and whatever arrived with it). */
  firstFlight: Buffer;
  /** The client already half-closed its side. */
  clientEnded: boolean;
  /** Connected, paused, carries no listeners of the caller: the first attempt. */
  upstream: net.Socket;
  /** Opens a fresh connection to the same destination for the next attempt. */
  reconnect: () => Promise<net.Socket>;
  profile: BypassProfile;
  cache: StrategyCache;
  /** "host:port" of the destination. */
  cacheKey: string;
  /** The host is known to need its SNI split (an app domain): its hello never goes out untouched. */
  splitRequired?: boolean;
  /** The host newly needed a gentler strategy than the profile (for a log line; carries no host). */
  onFallback?: (strategy: FlightStrategy) => void;
  /** The winner is attached here (idle timeouts, traffic counters). */
  tunnels: TunnelSet;
  /** Attempts not yet handed to `tunnels`; the owner destroys these when it closes. */
  pending: Set<net.Socket>;
  /** False once the owner stopped listening. */
  isOpen: () => boolean;
  silenceMs?: number;
}

export interface AdaptiveFlightResult {
  upstream: net.Socket;
  strategy: FlightStrategy;
}

interface Attempt {
  index: number;
  strategy: FlightStrategy;
  socket: net.Socket;
  timer: NodeJS.Timeout | undefined;
  done: boolean;
  detach: () => void;
}

/**
 * Sends a TLS first flight with fallback (see the top of this file). Attempts
 * race: one that stays silent is kept while the next strategy is tried, and
 * the first to answer with a TLS handshake record wins. When only one attempt
 * can still win it is committed right away, so the last strategy behaves
 * exactly like a plain relay. Resolves with the winner (already piped both
 * ways) or null when nothing could be connected (the client is destroyed).
 */
export function sendAdaptiveFlight(options: AdaptiveFlightOptions): Promise<AdaptiveFlightResult | null> {
  const { client, cache, cacheKey, pending } = options;
  const silenceMs = options.silenceMs ?? FALLBACK_SILENCE_MS;
  const splitRequired = options.splitRequired ?? false;
  const primary = strategyLadder(options.profile)[0];
  const remembered = cache.get(cacheKey);
  const ladder = strategyLadder(options.profile, remembered, splitRequired);

  return new Promise((resolve) => {
    const live: Attempt[] = [];
    let nextIndex = 0;
    let connecting = 0;
    let settled = false;

    /** worked: the server answered this strategy with a handshake record. */
    const learn = (strategy: FlightStrategy, worked: boolean): void => {
      if (worked) {
        if (strategy !== primary && cache.remember(cacheKey, strategy)) options.onFallback?.(strategy);
      } else if (strategy === remembered) {
        cache.forget(cacheKey, strategy);
      }
    };

    const drop = (attempt: Attempt): void => {
      attempt.done = true;
      clearTimeout(attempt.timer);
      attempt.detach();
      pending.delete(attempt.socket);
      attempt.socket.destroy();
      const at = live.indexOf(attempt);
      if (at !== -1) live.splice(at, 1);
    };

    const giveUp = (): void => {
      if (settled) return;
      settled = true;
      client.off("close", giveUp);
      for (const attempt of [...live]) drop(attempt);
      client.destroy();
      resolve(null);
    };
    // The client was destroyed mid-race (reset, owner closing): no attempt has anyone to answer.
    // A FIN alone is not seen while the client is paused; the race is bounded either way.
    client.once("close", giveUp);

    /** verified: the attempt already answered with a handshake record (its first chunk is back in the socket). */
    const commit = (attempt: Attempt, verified: boolean): void => {
      if (settled) return;
      settled = true;
      client.off("close", giveUp);
      for (const other of [...live]) if (other !== attempt) drop(other);
      clearTimeout(attempt.timer);
      attempt.detach();
      attempt.done = true;
      live.length = 0;
      const { socket, strategy } = attempt;
      pending.delete(socket);
      if (client.destroyed || socket.destroyed) {
        socket.destroy();
        client.destroy();
        resolve(null);
        return;
      }
      // Remembered only once the server answered: an unverified winner waits for its first bytes.
      if (verified) learn(strategy, true);
      else socket.once("data", (chunk: Buffer) => learn(strategy, chunk[0] === TLS_HANDSHAKE_RECORD));
      options.tunnels.attach(client, socket);
      socket.pipe(client);
      if (options.clientEnded) socket.end();
      else client.pipe(socket);
      resolve({ upstream: socket, strategy });
    };

    /** After any change: commit the only remaining hope, start the next strategy, or give up. */
    const advance = (fromNewest: boolean): void => {
      if (settled) return;
      if (!options.isOpen() || client.destroyed) {
        giveUp();
        return;
      }
      if (fromNewest && nextIndex < ladder.length) {
        void start(nextIndex++);
        return;
      }
      if (nextIndex < ladder.length || connecting > 0) return;
      const [only, ...others] = live;
      if (only && others.length === 0) commit(only, false);
      else if (!only) giveUp();
    };

    const fail = (attempt: Attempt): void => {
      if (attempt.done) return;
      const newest = attempt.index === nextIndex - 1;
      drop(attempt);
      if (settled) return;
      learn(attempt.strategy, false);
      advance(newest);
    };

    const onSilence = (attempt: Attempt): void => {
      // Only the newest attempt's timer moves the race on (older ones already fired theirs).
      if (attempt.done || settled || attempt.index !== nextIndex - 1) return;
      if (nextIndex < ladder.length) {
        void start(nextIndex++);
        return;
      }
      // Every strategy is in the race and all of them are silent: keep the earliest, stop racing.
      const [oldest] = live;
      if (oldest) commit(oldest, false);
    };

    const start = async (index: number): Promise<void> => {
      const strategy = ladder[index];
      if (strategy === undefined) return;
      let socket: net.Socket;
      if (index === 0) socket = options.upstream;
      else {
        connecting++;
        try {
          socket = await options.reconnect();
        } catch {
          connecting--;
          advance(index === nextIndex - 1);
          return;
        }
        connecting--;
      }
      if (settled || !options.isOpen() || client.destroyed) {
        socket.destroy();
        giveUp();
        return;
      }

      const attempt: Attempt = { index, strategy, socket, timer: undefined, done: false, detach: () => undefined };
      const onData = (chunk: Buffer): void => {
        attempt.detach();
        socket.pause();
        socket.unshift(chunk);
        if (chunk[0] === TLS_HANDSHAKE_RECORD) commit(attempt, true);
        else fail(attempt); // an alert or anything else: not an answer this strategy can count on
      };
      const onGone = (): void => fail(attempt);
      attempt.detach = () => {
        socket.off("data", onData);
        socket.off("end", onGone);
        socket.off("close", onGone);
        socket.off("error", onGone);
      };
      socket.on("data", onData);
      socket.on("end", onGone);
      socket.on("close", onGone);
      socket.on("error", onGone);
      pending.add(socket);
      live.push(attempt);

      try {
        await writePlan(socket, planForStrategy(options.firstFlight, strategy));
      } catch {
        fail(attempt);
        return;
      }
      // Settling (a win elsewhere, giving up) marks every live attempt done.
      if (attempt.done) return;
      // The last strategy with nothing else in the race: a plain relay from here on.
      if (nextIndex >= ladder.length && connecting === 0 && live.length === 1) {
        commit(attempt, false);
        return;
      }
      socket.resume();
      attempt.timer = setTimeout(() => onSilence(attempt), silenceMs);
    };

    void start(nextIndex++);
  });
}
