import { DEFAULT_SETTINGS, type Settings } from "@shared/ipc";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, attempt } from "@/lib/api";

interface SettingsContextValue {
  settings: Settings;
  loaded: boolean;
  /** Optimistic: the UI changes at once and is corrected if saving fails. */
  update: (patch: Partial<Settings>) => Promise<boolean>;
  saveFailed: boolean;
  dismissSaveError: () => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    void attempt(() => api().getSettings()).then((result) => {
      if (!alive) return;
      if (result.ok) setSettings(result.value);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const update = useCallback(async (patch: Partial<Settings>) => {
    const seq = ++requestSeq.current;
    setSettings((prev) => ({ ...prev, ...patch }));
    const result = await attempt(() => api().updateSettings(patch));
    if (result.ok) {
      // Only the newest answer may overwrite state (fast toggling, slider drags).
      if (seq === requestSeq.current) setSettings(result.value);
      setSaveFailed(false);
      return true;
    }
    setSaveFailed(true);
    const fresh = await attempt(() => api().getSettings());
    if (fresh.ok && seq === requestSeq.current) setSettings(fresh.value);
    return false;
  }, []);

  const dismissSaveError = useCallback(() => setSaveFailed(false), []);

  const value = useMemo(
    () => ({ settings, loaded, update, saveFailed, dismissSaveError }),
    [settings, loaded, update, saveFailed, dismissSaveError],
  );

  return <SettingsContext value={value}>{children}</SettingsContext>;
}

export function useSettings(): SettingsContextValue {
  const ctx = use(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used inside <SettingsProvider>");
  return ctx;
}
