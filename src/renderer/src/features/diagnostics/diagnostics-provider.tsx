import type { DiagnosticResult } from "@shared/ipc";
import { createContext, use, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { api, attempt } from "@/lib/api";

export type DiagnosticsPhase = "idle" | "running" | "done" | "failed";

interface DiagnosticsValue {
  phase: DiagnosticsPhase;
  results: readonly DiagnosticResult[];
  ranAt: number | null;
  run: () => Promise<void>;
}

const DiagnosticsContext = createContext<DiagnosticsValue | null>(null);

/** Lives above the screens so results survive switching tabs, and a running test keeps running. */
export function DiagnosticsProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<DiagnosticsPhase>("idle");
  const [results, setResults] = useState<readonly DiagnosticResult[]>([]);
  const [ranAt, setRanAt] = useState<number | null>(null);
  const running = useRef(false);

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setPhase("running");
    const result = await attempt(() => api().runDiagnostics());
    running.current = false;
    if (result.ok) {
      setResults(result.value);
      setRanAt(Date.now());
      setPhase("done");
    } else {
      setPhase("failed");
    }
  }, []);

  const value = useMemo(() => ({ phase, results, ranAt, run }), [phase, results, ranAt, run]);
  return <DiagnosticsContext value={value}>{children}</DiagnosticsContext>;
}

export function useDiagnostics(): DiagnosticsValue {
  const ctx = use(DiagnosticsContext);
  if (!ctx) throw new Error("useDiagnostics must be used inside <DiagnosticsProvider>");
  return ctx;
}
