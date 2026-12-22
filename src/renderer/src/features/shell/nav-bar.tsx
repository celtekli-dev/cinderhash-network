import { Activity, Flame, ShieldCheck, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { useEngine, type ViewState } from "@/features/engine/engine-provider";
import { updateNeedsAttention, useUpdateStatus } from "@/features/update/update-provider";
import { cx } from "@/lib/cx";
import { sound } from "@/lib/sound";

export type Screen = "home" | "diagnostics" | "settings" | "about";

export const SCREENS: readonly Screen[] = ["home", "diagnostics", "settings", "about"];

const ICONS: Record<Screen, LucideIcon> = {
  home: Flame,
  diagnostics: Activity,
  settings: SlidersHorizontal,
  about: ShieldCheck,
};

const stateDot: Partial<Record<ViewState, string>> = {
  connecting: "bg-ember animate-breathe",
  connected: "bg-mint",
  error: "bg-danger",
};

interface NavBarProps {
  current: Screen;
  onNavigate: (screen: Screen) => void;
}

export function NavBar({ current, onNavigate }: NavBarProps) {
  const { t } = useI18n();
  const { view } = useEngine();
  // About carries a dot while an update waits for the user (restart, or download page for portable).
  const updateDot = updateNeedsAttention(useUpdateStatus()) ? "bg-ember" : undefined;

  return (
    <nav
      aria-label={t.nav.label}
      className="relative z-10 shrink-0 border-t border-line/60 bg-coal/85 px-2 pt-1.5 pb-2"
    >
      <ul className="grid grid-cols-4 gap-1">
        {SCREENS.map((screen, index) => {
          const Icon = ICONS[screen];
          const active = screen === current;
          const dot = screen === "home" ? stateDot[view] : screen === "about" ? updateDot : undefined;
          return (
            <li key={screen}>
              <Tooltip content={`${t.nav.hints[screen]} ${t.nav.shortcut(`Ctrl+${String(index + 1)}`)}`}>
                {(trigger) => (
                  <button
                    type="button"
                    aria-current={active ? "page" : undefined}
                    aria-keyshortcuts={`Control+${String(index + 1)}`}
                    {...trigger}
                    onClick={() => {
                      if (active) return;
                      sound.play("click");
                      onNavigate(screen);
                    }}
                    className={cx(
                      "relative flex h-12 w-full flex-col items-center justify-center gap-0.5 rounded-xl text-[11.5px] font-medium",
                      active ? "text-bone" : "text-muted hover:text-bone",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="nav-active"
                        aria-hidden="true"
                        className="absolute inset-0 rounded-xl bg-ash"
                        transition={{ type: "spring", bounce: 0.14, duration: 0.34 }}
                      />
                    )}
                    <span className="relative z-10">
                      <Icon aria-hidden="true" size={18} className={cx(active && screen === "home" && "text-ember")} />
                      {dot && (
                        <span
                          aria-hidden="true"
                          className={cx("absolute -top-0.5 -right-1 size-2 rounded-full ring-2 ring-coal", dot)}
                        />
                      )}
                    </span>
                    <span className="relative z-10">{t.nav[screen]}</span>
                  </button>
                )}
              </Tooltip>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
