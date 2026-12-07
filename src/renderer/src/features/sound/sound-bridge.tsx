import { useEffect, useRef } from "react";
import { useEngine, type ViewState } from "@/features/engine/engine-provider";
import { useSettings } from "@/features/settings/settings-provider";
import { sound } from "@/lib/sound";

/** Keeps the synth in sync with settings and voices connection changes. Renders nothing. */
export function SoundBridge() {
  const { settings } = useSettings();
  const { view, errorCount } = useEngine();
  const prevView = useRef<ViewState | null>(null);
  const prevErrors = useRef(errorCount);

  useEffect(() => {
    sound.armOnFirstGesture();
  }, []);

  useEffect(() => {
    sound.configure(settings.soundEnabled, settings.soundVolume);
  }, [settings.soundEnabled, settings.soundVolume]);

  useEffect(() => {
    const prev = prevView.current;
    prevView.current = view;
    // No sound for the very first status read at startup.
    if (prev === null || prev === view) return;
    if (view === "connecting") sound.play("ignite");
    else if (view === "connected") sound.play("connected");
    else if (prev === "connected" && (view === "disconnecting" || view === "idle")) sound.play("disconnect");
  }, [view]);

  useEffect(() => {
    if (errorCount > prevErrors.current) sound.play("error");
    prevErrors.current = errorCount;
  }, [errorCount]);

  return null;
}
