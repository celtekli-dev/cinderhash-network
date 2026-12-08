import { createContext, use } from "react";
import type { Screen } from "./nav-bar";

export interface Navigation {
  /**
   * Switches screens. `focusTarget` names a `data-focus-target` element on the
   * new screen: it is scrolled into view and focused once it has mounted.
   */
  navigate: (screen: Screen, focusTarget?: string) => void;
}

export const NavigationContext = createContext<Navigation | null>(null);

export function useNavigation(): Navigation {
  const ctx = use(NavigationContext);
  if (!ctx) throw new Error("useNavigation must be used inside <AppShell>");
  return ctx;
}

/** Waits (a few frames) for the target to mount after the screen cross-fade, then brings it into view. */
export function revealFocusTarget(target: string, timeoutMs = 1500): () => void {
  const deadline = performance.now() + timeoutMs;
  let frame = 0;
  const step = () => {
    const element = document.querySelector<HTMLElement>(`[data-focus-target="${CSS.escape(target)}"]`);
    if (element) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      element.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
      element.focus({ preventScroll: true });
      return;
    }
    if (performance.now() < deadline) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
