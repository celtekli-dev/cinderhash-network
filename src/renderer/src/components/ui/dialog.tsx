import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { cx } from "@/lib/cx";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** When false, Esc and backdrop clicks are ignored (e.g. while work is running). */
  dismissible?: boolean;
  labelledBy: string;
  describedBy?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

/**
 * Native <dialog> opened with showModal(): the browser provides the focus
 * trap, inert background, top layer and Esc handling.
 */
export function Dialog({
  open,
  onClose,
  dismissible = true,
  labelledBy,
  describedBy,
  initialFocusRef,
  className,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      initialFocusRef?.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialFocusRef]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onCancel={(event) => {
        event.preventDefault();
        if (dismissible) onClose();
      }}
      onClick={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
      className={cx(
        "ch-dialog m-auto w-[calc(100%-40px)] max-w-[400px] rounded-2xl border border-line bg-ash p-0 text-bone",
        className,
      )}
    >
      <div className="p-5">{children}</div>
    </dialog>
  );
}
