import type { CinderhashApi } from "@shared/ipc";

/**
 * The preload bridge. Present in Electron; in a plain browser only the DEV
 * mock provides it. `hasApi()` guards startup so a broken preload shows a
 * friendly screen instead of a white window.
 */
export function hasApi(): boolean {
  return typeof window !== "undefined" && "cinderhash" in window && Boolean(window.cinderhash);
}

export function api(): CinderhashApi {
  return window.cinderhash;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs an API call and turns a rejection into a value, so UI code never throws. */
export async function attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    console.error("[cinderhash] API call failed:", error);
    return { ok: false, error };
  }
}
