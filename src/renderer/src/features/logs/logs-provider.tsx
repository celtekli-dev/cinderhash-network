import type { LogEntry } from "@shared/ipc";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { api, attempt } from "@/lib/api";

/** Logs are in memory only, here as in the engine. Capped so it never grows unbounded. */
const MAX_LOGS = 400;

const LogsContext = createContext<readonly LogEntry[] | null>(null);

const sameEntry = (a: LogEntry, b: LogEntry) =>
  a.time === b.time && a.code === b.code && a.detail === b.detail && a.level === b.level;

export function LogsProvider({ children }: { children: ReactNode }) {
  const [logs, setLogs] = useState<readonly LogEntry[]>([]);

  useEffect(() => {
    let alive = true;
    // Subscribe first, then fetch history, then merge: nothing is lost in between.
    const live: LogEntry[] = [];
    let historyLoaded = false;
    const unsubscribe = api().onLog((entry) => {
      if (!alive) return;
      if (!historyLoaded) {
        live.push(entry);
        return;
      }
      setLogs((prev) => [...prev, entry].slice(-MAX_LOGS));
    });

    void attempt(() => api().getLogs()).then((result) => {
      if (!alive) return;
      const history = result.ok ? result.value : [];
      const merged = [...history];
      for (const entry of live) {
        if (!merged.some((known) => sameEntry(known, entry))) merged.push(entry);
      }
      historyLoaded = true;
      setLogs(merged.slice(-MAX_LOGS));
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return <LogsContext value={logs}>{children}</LogsContext>;
}

export function useLogs(): readonly LogEntry[] {
  const ctx = use(LogsContext);
  if (!ctx) throw new Error("useLogs must be used inside <LogsProvider>");
  return ctx;
}
