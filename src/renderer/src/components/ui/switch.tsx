import { cx } from "@/lib/cx";

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  labelledBy: string;
  describedBy?: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, labelledBy, describedBy, disabled = false }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={cx(
        "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full",
        checked ? "bg-linear-120 from-ember to-rose" : "bg-line",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "size-[18px] rounded-full shadow-[0_1px_2px_rgb(0_0_0/0.35)] transition-transform duration-150 ease-ember",
          checked ? "translate-x-[19px] bg-coal" : "translate-x-[3px] bg-muted",
        )}
      />
    </button>
  );
}
