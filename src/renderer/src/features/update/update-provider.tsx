import type { UpdateStatus } from "@shared/ipc";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { api, attempt } from "@/lib/api";

/** The app's own update state as the main process reports it (null until the first answer). */
const UpdateContext = createContext<UpdateStatus | null>(null);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);

  // Subscribe to pushes first, then read the current state once.
  useEffect(() => {
    let alive = true;
    let pushed = false;
    const unsubscribe = api().onUpdateStatus((next) => {
      if (!alive) return;
      pushed = true;
      setStatus(next);
    });
    void attempt(() => api().getUpdateStatus()).then((result) => {
      if (alive && result.ok && !pushed) setStatus(result.value);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return <UpdateContext value={status}>{children}</UpdateContext>;
}

export function useUpdateStatus(): UpdateStatus | null {
  return use(UpdateContext);
}

/** Something for the user to act on: a downloaded update (installed) or a newer release (portable). */
export function updateNeedsAttention(status: UpdateStatus | null): boolean {
  if (!status) return false;
  return (
    (status.mode === "auto" && (status.state === "ready" || automaticUpdateFailed(status))) ||
    (status.mode === "notify" && status.state === "available")
  );
}

/** A newer version exists but the installed build could not get it ready: offer the release page. */
export function automaticUpdateFailed(status: UpdateStatus): boolean {
  return (
    status.mode === "auto" &&
    status.state === "error" &&
    status.availableVersion !== null &&
    (status.errorCode === "DOWNLOAD_FAILED" || status.errorCode === "VERIFY_FAILED")
  );
}

export function openReleasePage(url: string): void {
  try {
    api().openExternal(url);
  } catch (error) {
    console.error("[cinderhash] openExternal failed:", error);
  }
}
