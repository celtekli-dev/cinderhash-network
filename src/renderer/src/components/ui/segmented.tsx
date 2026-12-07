import { motion } from "motion/react";
import { useId, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { useRovingRadio } from "./use-roving-radio";

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Extra text for screen readers only, e.g. "(recommended)". */
  srHint?: string;
  /** Small ember dot after the label (e.g. the recommended choice). */
  marker?: boolean;
  lang?: string;
}

interface SegmentedProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  labelledBy: string;
  describedBy?: string;
  /** Called with the hovered / focused option, null when it leaves. */
  onPreview?: (value: T | null) => void;
  className?: string;
}

/** Radio group drawn as a segmented control. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  labelledBy,
  describedBy,
  onPreview,
  className,
}: SegmentedProps<T>) {
  const pillId = useId();
  const { selectedIndex, itemProps } = useRovingRadio(
    options.map((o) => o.value),
    value,
    onChange,
  );

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onPointerLeave={() => onPreview?.(null)}
      className={cx("flex gap-1 rounded-xl bg-ash p-1", className)}
    >
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={option.value}
            type="button"
            {...itemProps(index)}
            lang={option.lang}
            onPointerEnter={() => onPreview?.(option.value)}
            onFocus={() => onPreview?.(option.value)}
            onBlur={() => onPreview?.(null)}
            className={cx(
              "relative flex h-9 min-w-0 flex-1 items-center justify-center rounded-lg px-2 text-[13px] font-medium",
              selected ? "text-bone" : "text-muted hover:text-bone",
            )}
          >
            {selected && (
              <motion.span
                layoutId={pillId}
                aria-hidden="true"
                className="absolute inset-0 rounded-lg bg-raised shadow-[inset_0_0_0_1px_var(--color-line)]"
                transition={{ type: "spring", bounce: 0.12, duration: 0.32 }}
              />
            )}
            <span className="relative z-10 truncate">{option.label}</span>
            {option.marker && (
              <span aria-hidden="true" className="relative z-10 ml-1 size-1.5 shrink-0 rounded-full bg-ember" />
            )}
            {option.srHint && <span className="sr-only"> {option.srHint}</span>}
          </button>
        );
      })}
    </div>
  );
}
