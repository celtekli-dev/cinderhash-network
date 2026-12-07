import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSettings } from "@/features/settings/settings-provider";
import type { Screen } from "@/features/shell/nav-bar";
import { TourOverlay } from "./tour-overlay";

/** Buttons that can open the tour; each carries a matching `data-tour-trigger` attribute. */
export type TourOrigin = "titlebar" | "settings" | "about";

interface TourSession {
  id: number;
  origin: TourOrigin | "auto";
  /** Screen to go back to when the tour closes. */
  returnScreen: Screen;
}

interface TourContextValue {
  start: (origin: TourOrigin) => void;
}

const TourContext = createContext<TourContextValue | null>(null);

/** Where focus lands after closing: the button that opened the tour, or the core after the first-run tour. */
const RETURN_FOCUS: Record<TourSession["origin"], string> = {
  auto: '[data-tour="core"]',
  titlebar: '[data-tour-trigger="titlebar"]',
  settings: '[data-tour-trigger="settings"]',
  about: '[data-tour-trigger="about"]',
};

/** The element may live on a screen that is still fading in; look for it for a few frames. */
function focusWhenMounted(selector: string): void {
  let frames = 0;
  const seek = () => {
    const element = document.querySelector<HTMLElement>(selector);
    if (element) element.focus();
    else if (++frames < 90) requestAnimationFrame(seek);
  };
  requestAnimationFrame(seek);
}

interface TourProviderProps {
  screen: Screen;
  onNavigate: (screen: Screen) => void;
  children: ReactNode;
}

/**
 * Owns the first-run tour: opens it once settings say it hasn't been seen,
 * lets the title bar, Settings and About replay it, and marks it done when it
 * is finished or skipped.
 */
export function TourProvider({ screen, onNavigate, children }: TourProviderProps) {
  const { settings, loaded, update } = useSettings();
  const [session, setSession] = useState<TourSession | null>(null);
  const decided = useRef(false);
  const nextId = useRef(0);
  const screenRef = useRef(screen);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  // First run. Decided once per app session, so a failed save can't bring it back right away.
  useEffect(() => {
    if (!loaded || decided.current) return;
    decided.current = true;
    if (!settings.onboardingDone) setSession({ id: ++nextId.current, origin: "auto", returnScreen: "home" });
  }, [loaded, settings.onboardingDone]);

  const start = useCallback((origin: TourOrigin) => {
    const id = ++nextId.current;
    setSession((current) => current ?? { id, origin, returnScreen: screenRef.current });
  }, []);

  const onboardingDone = settings.onboardingDone;
  const close = useCallback(() => {
    if (!session) return;
    setSession(null);
    // Finished or skipped: don't show it on the next launch. If saving fails it still closes for now.
    if (!onboardingDone) void update({ onboardingDone: true });
    onNavigate(session.returnScreen);
    focusWhenMounted(RETURN_FOCUS[session.origin]);
  }, [session, onboardingDone, update, onNavigate]);

  const value = useMemo(() => ({ start }), [start]);

  return (
    <TourContext value={value}>
      {children}
      {session && <TourOverlay key={session.id} onNavigate={onNavigate} onClose={close} />}
    </TourContext>
  );
}

export function useTour(): TourContextValue {
  const ctx = use(TourContext);
  if (!ctx) throw new Error("useTour must be used inside <TourProvider>");
  return ctx;
}
