import type { LucideIcon } from "lucide-react";
import type { ComponentProps, MouseEvent } from "react";
import { cx } from "@/lib/cx";
import { Spinner } from "./spinner";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "danger-solid";
type Size = "md" | "sm";

export interface ButtonProps extends Omit<ComponentProps<"button">, "disabled"> {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner and blocks clicks, without dropping keyboard focus. */
  loading?: boolean;
  disabled?: boolean;
  icon?: LucideIcon;
}

const variants: Record<Variant, string> = {
  primary: "bg-linear-120 from-ember to-rose text-coal font-semibold hover:brightness-110",
  secondary: "bg-raised text-bone hover:bg-line",
  ghost: "text-muted hover:bg-ash hover:text-bone",
  danger: "border border-danger/45 text-danger hover:bg-danger/10",
  "danger-solid": "bg-danger text-coal font-semibold hover:brightness-110",
};

const sizes: Record<Size, string> = {
  md: "h-10 gap-2 rounded-xl px-4 text-[14px]",
  sm: "h-8 gap-1.5 rounded-lg px-3 text-[13px]",
};

/**
 * Uses aria-disabled instead of the disabled attribute: a disabled button
 * loses focus, which strands keyboard users mid-action.
 */
export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  disabled = false,
  icon: Icon,
  className,
  children,
  onClick,
  type = "button",
  ...rest
}: ButtonProps) {
  const inert = disabled || loading;
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  return (
    <button
      type={type}
      {...rest}
      aria-disabled={inert || undefined}
      aria-busy={loading || undefined}
      onClick={handleClick}
      className={cx(
        "inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition-transform duration-100 select-none active:scale-[0.98]",
        variants[variant],
        sizes[size],
        inert && "pointer-events-auto cursor-not-allowed opacity-50 active:scale-100",
        className,
      )}
    >
      {loading ? (
        <Spinner size={size === "sm" ? 14 : 16} />
      ) : Icon ? (
        <Icon aria-hidden="true" size={size === "sm" ? 14 : 16} />
      ) : null}
      <span>{children}</span>
    </button>
  );
}
