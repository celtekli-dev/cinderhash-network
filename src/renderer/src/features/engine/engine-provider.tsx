import type { AppInfo, ConnectionState, EngineStatus, ProfileId, TrafficStats } from "@shared/ipc";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CALL_FAILED } from "@/content/describe";
import { useSettings } from "@/features/settings/settings-provider";
import { api, attempt } from "@/lib/api";

export type ViewState = ConnectionState;

export interface Rates {
  /** Bytes per second, smoothed. */
  up: number;
  down: number;
}

interface EngineContextValue {
  status: EngineStatus;
  /** What the UI shows: the engine state, or "error" when our own connect call failed. */
  view: ViewState;
  /** Error to explain when view === "error". */
  errorCode: string | null;
  /** A disconnect/cancel failed while the engine kept running (shown as a small notice). */
  noticeCode: string | null;
  rates: Rates;
  appInfo: AppInfo | null;
  /** A connect/disconnect call is in flight. */
  busy: boolean;
  /** Increments on every transition into the error view (drives the shake + buzz). */
  errorCount: number;
  /** The profile setting in effect when the current connection started. */
  profileAtConnect: ProfileId | null;
  toggle: () => void;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  reconnect: () => Promise<void>;
}

const EMPTY_STATS: TrafficStats = { totalConnections: 0, activeConnections: 0, bytesUp: 0, bytesDown: 0 };

const INITIAL_STATUS: EngineStatus = {
  state: "idle",
  activeProfile: null,
  port: null,
  connectedAt: null,
  stats: EMPTY_STATS,
  errorCode: null,
  systemWide: { enabled: false, appliedDomains: [], dnsServerRunning: false, forwarderRunning: false },
};

const ZERO_RATES: Rates = { up: 0, down: 0 };

/** Stats poll while connected, in case the engine only pushes on state changes. */
const POLL_MS = 1000;

const EngineContext = createContext<EngineContextValue | null>(null);

export function EngineProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const [status, setStatus] = useState<EngineStatus>(INITIAL_STATUS);
  const [localError, setLocalError] = useState<string | null>(null);
  const [noticeCode, setNoticeCode] = useState<string | null>(null);
  const [rates, setRates] = useState<Rates>(ZERO_RATES);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorCount, setErrorCount] = useState(0);
  const [profileAtConnect, setProfileAtConnect] = useState<ProfileId | null>(null);

  const statusRef = useRef<EngineStatus>(INITIAL_STATUS);
  const sample = useRef<{ t: number; up: number; down: number } | null>(null);
  // Bumped by disconnect(); connect() compares it to tell "cancelled" from "failed".
  const cancelSeq = useRef(0);
  const busyRef = useRef(false);
  const settingsRef = useRef(settings);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  /** Turn successive byte counters into smoothed bytes per second. */
  const ingestStats = useCallback((stats: TrafficStats, state: ConnectionState) => {
    if (state !== "connected") {
      sample.current = null;
      setRates(ZERO_RATES);
      return;
    }
    const now = performance.now();
    const prev = sample.current;
    if (!prev || stats.bytesUp < prev.up || stats.bytesDown < prev.down) {
      sample.current = { t: now, up: stats.bytesUp, down: stats.bytesDown };
      return;
    }
    const dt = (now - prev.t) / 1000;
    if (dt < 0.4) return;
    const up = (stats.bytesUp - prev.up) / dt;
    const down = (stats.bytesDown - prev.down) / dt;
    sample.current = { t: now, up: stats.bytesUp, down: stats.bytesDown };
    setRates((r) => ({ up: r.up * 0.35 + up * 0.65, down: r.down * 0.35 + down * 0.65 }));
  }, []);

  const applyStatus = useCallback(
    (next: EngineStatus) => {
      const prev = statusRef.current;
      statusRef.current = next;
      const live = (s: ConnectionState) => s === "connecting" || s === "connected";
      if (live(next.state)) {
        setLocalError(null);
        if (!live(prev.state)) setProfileAtConnect(settingsRef.current.profile);
      }
      if (next.state === "idle" || next.state === "error") {
        setProfileAtConnect(null);
        setNoticeCode(null);
      }
      setStatus(next);
      ingestStats(next.stats, next.state);
    },
    [ingestStats],
  );

  // Subscribe to pushes first, then read the current status once.
  useEffect(() => {
    let alive = true;
    let pushed = false;
    const unsubscribe = api().onStatus((next) => {
      if (!alive) return;
      pushed = true;
      applyStatus(next);
    });
    void attempt(() => api().getStatus()).then((result) => {
      if (alive && result.ok && !pushed) applyStatus(result.value);
    });
    void attempt(() => api().getAppInfo()).then((result) => {
      if (alive && result.ok) setAppInfo(result.value);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [applyStatus]);

  // Poll stats only (never state) while connected, so a late reply can't undo a disconnect.
  useEffect(() => {
    if (status.state !== "connected") return;
    const id = setInterval(() => {
      void attempt(() => api().getStatus()).then((result) => {
        const current = statusRef.current;
        if (!result.ok || result.value.state !== "connected" || current.state !== "connected") return;
        const merged = { ...current, stats: result.value.stats };
        statusRef.current = merged;
        setStatus(merged);
        ingestStats(merged.stats, "connected");
      });
    }, POLL_MS);
    return () => clearInterval(id);
  }, [status.state, ingestStats]);

  const connect = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const seqAtStart = cancelSeq.current;
    setLocalError(null);
    setNoticeCode(null);
    const result = await attempt(() => api().connect());
    busyRef.current = false;
    setBusy(false);
    if (!result.ok) {
      setLocalError(CALL_FAILED);
      return;
    }
    const current = statusRef.current.state;
    // If the engine reported "error", its status already carries the code.
    if (!result.value.ok && cancelSeq.current === seqAtStart && current !== "error" && current !== "connected") {
      setLocalError(result.value.errorCode ?? "UNKNOWN");
    }
  }, []);

  const disconnect = useCallback(async () => {
    cancelSeq.current += 1;
    setLocalError(null);
    setNoticeCode(null);
    const result = await attempt(() => api().disconnect());
    if (!result.ok) setNoticeCode(CALL_FAILED);
    else if (!result.value.ok) setNoticeCode(result.value.errorCode ?? "UNKNOWN");
  }, []);

  const reconnect = useCallback(async () => {
    await disconnect();
    await connect();
  }, [connect, disconnect]);

  const view: ViewState =
    localError && status.state !== "connected" && status.state !== "connecting" ? "error" : status.state;
  const errorCode = view === "error" ? (localError ?? status.errorCode ?? "UNKNOWN") : null;

  // Count entries into the error view (not repeats), for one shake + one buzz per failure.
  const prevView = useRef<ViewState>(view);
  useEffect(() => {
    if (view === "error" && prevView.current !== "error") setErrorCount((n) => n + 1);
    prevView.current = view;
  }, [view]);

  const toggle = useCallback(() => {
    switch (view) {
      case "idle":
      case "error":
        void connect();
        break;
      case "connecting":
      case "connected":
        void disconnect();
        break;
      case "disconnecting":
        break;
    }
  }, [view, connect, disconnect]);

  const value = useMemo<EngineContextValue>(
    () => ({
      status,
      view,
      errorCode,
      noticeCode,
      rates,
      appInfo,
      busy,
      errorCount,
      profileAtConnect,
      toggle,
      connect,
      disconnect,
      reconnect,
    }),
    [
      status,
      view,
      errorCode,
      noticeCode,
      rates,
      appInfo,
      busy,
      errorCount,
      profileAtConnect,
      toggle,
      connect,
      disconnect,
      reconnect,
    ],
  );

  return <EngineContext value={value}>{children}</EngineContext>;
}

export function useEngine(): EngineContextValue {
  const ctx = use(EngineContext);
  if (!ctx) throw new Error("useEngine must be used inside <EngineProvider>");
  return ctx;
}
