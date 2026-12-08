import { useEffect, useMemo, useState, type ComponentType } from "react";
import { ScreenFade } from "@/components/motion/screen-fade";
import { AboutScreen } from "@/features/about/about-screen";
import { DiagnosticsScreen } from "@/features/diagnostics/diagnostics-screen";
import { useEngine } from "@/features/engine/engine-provider";
import { HomeScreen } from "@/features/home/home-screen";
import { SettingsScreen } from "@/features/settings/settings-screen";
import { TourProvider } from "@/features/tour/tour-provider";
import { Ambient } from "./ambient";
import { NavBar, SCREENS, type Screen } from "./nav-bar";
import { NavigationContext, revealFocusTarget, type Navigation } from "./navigation";
import { TitleBar } from "./title-bar";

const SCREEN_COMPONENTS: Record<Screen, ComponentType> = {
  home: HomeScreen,
  diagnostics: DiagnosticsScreen,
  settings: SettingsScreen,
  about: AboutScreen,
};

export function AppShell() {
  const [screen, setScreen] = useState<Screen>("home");
  const [focusRequest, setFocusRequest] = useState<{ target: string } | null>(null);
  const { view } = useEngine();
  const Current = SCREEN_COMPONENTS[screen];

  const navigation = useMemo<Navigation>(
    () => ({
      navigate: (next, focusTarget) => {
        setScreen(next);
        // A fresh object each time, so asking for the same target twice still scrolls.
        setFocusRequest(focusTarget ? { target: focusTarget } : null);
      },
    }),
    [],
  );

  useEffect(() => {
    if (!focusRequest) return;
    return revealFocusTarget(focusRequest.target);
  }, [focusRequest]);

  // Ctrl+1..4 jumps between screens (not while a modal, e.g. the tour, is open).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      const index = Number(event.key) - 1;
      const target = SCREENS[index];
      if (target && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setScreen(target);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <NavigationContext value={navigation}>
      <TourProvider screen={screen} onNavigate={setScreen}>
        <div className="relative flex h-full flex-col overflow-hidden bg-coal">
          <Ambient view={view} />
          <TitleBar />
          <main className="relative min-h-0 flex-1">
            <ScreenFade screenKey={screen}>
              <Current />
            </ScreenFade>
          </main>
          <NavBar current={screen} onNavigate={setScreen} />
        </div>
      </TourProvider>
    </NavigationContext>
  );
}
