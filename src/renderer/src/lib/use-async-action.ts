import { useCallback, useEffect, useRef, useState } from "react";
import { attempt, type Attempt } from "./api";

/**
 * Wraps an async call with a `pending` flag and rejection safety.
 * A second call while one is in flight is ignored (no double submits).
 */
export function useAsyncAction<Args extends unknown[], T>(
  action: (...args: Args) => Promise<T>,
): { run: (...args: Args) => Promise<Attempt<T> | null>; pending: boolean } {
  const [pending, setPending] = useState(false);
  const actionRef = useRef(action);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    actionRef.current = action;
  }, [action]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (...args: Args): Promise<Attempt<T> | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setPending(true);
    const result = await attempt(() => actionRef.current(...args));
    inFlight.current = false;
    if (mounted.current) setPending(false);
    return result;
  }, []);

  return { run, pending };
}
