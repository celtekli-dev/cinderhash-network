import { MotionConfig } from "motion/react";
import { I18nProvider } from "@/content/i18n";
import { DiagnosticsProvider } from "@/features/diagnostics/diagnostics-provider";
import { EngineProvider } from "@/features/engine/engine-provider";
import { LogsProvider } from "@/features/logs/logs-provider";
import { SettingsProvider } from "@/features/settings/settings-provider";
import { AppShell } from "@/features/shell/app-shell";
import { SoundBridge } from "@/features/sound/sound-bridge";
import { UpdateProvider } from "@/features/update/update-provider";

export function App() {
  return (
    // "user": transform/layout animations switch off under prefers-reduced-motion.
    <MotionConfig reducedMotion="user">
      <SettingsProvider>
        <I18nProvider>
          <LogsProvider>
            <EngineProvider>
              <DiagnosticsProvider>
                <UpdateProvider>
                  <SoundBridge />
                  <AppShell />
                </UpdateProvider>
              </DiagnosticsProvider>
            </EngineProvider>
          </LogsProvider>
        </I18nProvider>
      </SettingsProvider>
    </MotionConfig>
  );
}
