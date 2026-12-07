import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { InfoTip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { formatInteger } from "@/lib/format";
import { sound } from "@/lib/sound";

interface VolumeRowProps {
  value: number;
  enabled: boolean;
  onCommit: (value: number) => void;
}

/** Native range input: keyboard, screen readers and touch for free. Saves after a short pause. */
export function VolumeRow({ value, enabled, onCommit }: VolumeRowProps) {
  const { t, locale } = useI18n();
  const id = useId();
  const [local, setLocal] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragging = useRef(false);

  useEffect(() => {
    if (!dragging.current) setLocal(value);
  }, [value]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const percent = Math.round(local * 100);

  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="flex w-28 shrink-0 items-center gap-0.5">
        <label htmlFor={id} className="text-[14px] font-medium">
          {t.settings.volume}
        </label>
        <InfoTip label={t.common.moreAbout(t.settings.volume)} content={t.settings.volumeHint} />
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={5}
        value={percent}
        disabled={!enabled}
        aria-valuetext={`${formatInteger(percent, locale)}%`}
        onPointerDown={() => {
          dragging.current = true;
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onChange={(event) => {
          const next = Number(event.target.value) / 100;
          setLocal(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            onCommit(next);
            // Let the user hear the new level.
            sound.configure(true, next);
            sound.play("click");
          }, 180);
        }}
        className="ch-range min-w-0 flex-1"
        style={{ "--fill": `${percent}%` } as CSSProperties}
      />
      <span aria-hidden="true" className="w-10 text-right font-mono text-[12px] text-muted tabular-nums">
        {percent}%
      </span>
    </div>
  );
}
