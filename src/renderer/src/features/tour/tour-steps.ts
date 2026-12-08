import type { Messages } from "@/content/messages/tr";
import type { Screen } from "@/features/shell/nav-bar";

export type TourStepId = keyof Messages["tour"]["steps"];

export interface TourStep {
  id: TourStepId;
  /** Screen the step is shown on; the tour switches to it automatically. */
  screen: Screen;
  /** `data-tour` values of the real elements to spotlight (their union). Empty: centered card, no spotlight. */
  targets: readonly string[];
  /** Circular spotlight (the ember core). */
  round?: boolean;
}

/** Order of the first-run tour. Text lives in messages under `tour.steps.<id>`. */
export const TOUR_STEPS: readonly TourStep[] = [
  { id: "welcome", screen: "home", targets: [] },
  { id: "core", screen: "home", targets: ["core"], round: true },
  { id: "profile", screen: "home", targets: ["profile"] },
  { id: "discord", screen: "home", targets: ["discord"] },
  { id: "diagnostics", screen: "diagnostics", targets: ["diagnostics-intro", "diagnostics-run"] },
  { id: "handsFree", screen: "settings", targets: ["auto-connect", "launch-at-startup"] },
  { id: "systemWide", screen: "settings", targets: ["system-wide"] },
  { id: "troubleshooting", screen: "settings", targets: ["repair", "uninstall"] },
  { id: "closing", screen: "home", targets: ["help"] },
];
