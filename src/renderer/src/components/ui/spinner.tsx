import { LoaderCircle } from "lucide-react";
import { cx } from "@/lib/cx";

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return <LoaderCircle aria-hidden="true" size={size} className={cx("shrink-0 animate-spin", className)} />;
}
