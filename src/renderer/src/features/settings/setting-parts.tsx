import { useId, type ReactNode } from "react";
import { Switch } from "@/components/ui/switch";
import { cx } from "@/lib/cx";

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="px-1 text-[12.5px] font-semibold text-muted">
        {title}
      </h2>
      <div className="flex flex-col divide-y divide-line/60 rounded-2xl bg-ash">{children}</div>
    </section>
  );
}

interface ToggleRowProps {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Spotlight name for the first-run tour. */
  tourId?: string;
  /** Shown but not changeable (it depends on another setting). */
  disabled?: boolean;
}

export function ToggleRow({ label, hint, checked, onChange, tourId, disabled = false }: ToggleRowProps) {
  const labelId = useId();
  const hintId = useId();
  return (
    <div data-tour={tourId} className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        {/* Clicking the text toggles too, like a native label. */}
        <p
          id={labelId}
          className={cx("text-[14px] font-medium", disabled ? "text-muted" : "cursor-pointer")}
          onClick={() => {
            if (!disabled) onChange(!checked);
          }}
        >
          {label}
        </p>
        <p id={hintId} className="text-[12.5px] leading-snug text-muted">
          {hint}
        </p>
      </div>
      <Switch checked={checked} onChange={onChange} labelledBy={labelId} describedBy={hintId} disabled={disabled} />
    </div>
  );
}

export function RowText({
  title,
  description,
  titleId,
  descriptionId,
}: {
  title: string;
  description: string;
  titleId?: string;
  descriptionId?: string;
}) {
  return (
    <div className="min-w-0">
      <p id={titleId} className="text-[14px] font-medium">
        {title}
      </p>
      <p id={descriptionId} className="text-[12.5px] leading-snug text-muted">
        {description}
      </p>
    </div>
  );
}
