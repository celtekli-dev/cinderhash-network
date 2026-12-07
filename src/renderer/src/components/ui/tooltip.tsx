import { CircleQuestionMark } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "@/lib/cx";

/** Hover has to linger a moment, so passing the pointer over controls doesn't flash tips. */
const HOVER_DELAY_MS = 450;
const FOCUS_DELAY_MS = 150;
/** Time to move the pointer from the trigger onto the tip itself (WCAG 1.4.13 "hoverable"). */
const LEAVE_GRACE_MS = 120;
/** Going straight from one tip to the next skips the delay, like native tooltips. */
const WARM_WINDOW_MS = 500;
/** Distance kept from the window edges and from the trigger. */
const EDGE = 8;
const GAP = 8;

let lastClosedAt = 0;

/** Spread onto the element that the tip explains. */
export interface TooltipTriggerProps {
  "aria-describedby": string;
  onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onPointerDown: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
}

interface TooltipProps {
  /** Plain-language explanation. Also becomes the trigger's accessible description. */
  content: string;
  /** The trigger's own description id(s), kept in aria-describedby next to the tip. */
  describedBy?: string;
  /**
   * For triggers whose only job is to explain ("?" buttons, hint text): a click
   * shows the tip at once. Other triggers hide their tip when pressed.
   */
  showOnClick?: boolean;
  children: (trigger: TooltipTriggerProps) => ReactNode;
}

/**
 * Accessible tooltip without dependencies. Shows on hover and on keyboard
 * focus after a short delay, hides on Esc, blur, scroll or pointer leave.
 * The tip is portalled and fixed-positioned (no layout shift), clamped to the
 * window, and always mounted so aria-describedby resolves even while hidden.
 */
export function Tooltip({ content, describedBy, showOnClick = false, children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wasOpen = useRef(false);

  const schedule = useCallback((next: boolean, delay: number) => {
    clearTimeout(timer.current);
    if (delay <= 0) setOpen(next);
    else timer.current = setTimeout(() => setOpen(next), delay);
  }, []);

  const hide = useCallback(() => schedule(false, 0), [schedule]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (wasOpen.current && !open) lastClosedAt = performance.now();
    wasOpen.current = open;
  }, [open]);

  // While visible: Esc dismisses; scrolling, resizing or leaving the window hides.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [open, hide]);

  // Place above the trigger, flip below when there is no room, clamp inside the window.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const tip = tipRef.current;
    if (!open || !tip) return;
    if (!anchor?.isConnected) {
      setOpen(false);
      return;
    }
    const a = anchor.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    let top = a.top - GAP - height;
    if (top < EDGE) top = a.bottom + GAP;
    top = Math.max(EDGE, Math.min(top, vh - EDGE - height));
    const left = Math.max(EDGE, Math.min(a.left + a.width / 2 - width / 2, vw - EDGE - width));
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }, [open, content]);

  const warmDelay = (delay: number) => (performance.now() - lastClosedAt < WARM_WINDOW_MS ? 0 : delay);

  const trigger: TooltipTriggerProps = {
    "aria-describedby": describedBy ? `${describedBy} ${id}` : id,
    onPointerEnter: (event) => {
      if (event.pointerType === "touch") return;
      anchorRef.current = event.currentTarget;
      schedule(true, warmDelay(HOVER_DELAY_MS));
    },
    onPointerLeave: () => schedule(false, LEAVE_GRACE_MS),
    onPointerDown: () => {
      if (!showOnClick) hide();
    },
    onFocus: (event) => {
      anchorRef.current = event.currentTarget;
      // Keyboard focus only; a mouse click focusing a button shouldn't pop a tip.
      if (event.currentTarget.matches(":focus-visible")) schedule(true, warmDelay(FOCUS_DELAY_MS));
    },
    onBlur: hide,
  };
  if (showOnClick) {
    trigger.onClick = (event) => {
      anchorRef.current = event.currentTarget;
      schedule(true, 0);
    };
  }

  return (
    <>
      {children(trigger)}
      {createPortal(
        <div
          ref={tipRef}
          id={id}
          role="tooltip"
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={() => schedule(false, LEAVE_GRACE_MS)}
          className={cx(
            "fixed top-0 left-0 z-50 w-max max-w-[min(272px,calc(100vw-16px))] rounded-lg border border-line bg-raised px-2.5 py-1.5 no-drag",
            "text-[12.5px] leading-snug text-bone shadow-[0_10px_28px_rgb(0_0_0/0.5)] transition-opacity duration-150 ease-ember",
            open ? "visible opacity-100" : "invisible opacity-0",
          )}
        >
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Small "?" button that explains the thing next to it. Click, hover or focus it to read. */
export function InfoTip({ label, content, className }: { label: string; content: string; className?: string }) {
  return (
    <Tooltip content={content} showOnClick>
      {(trigger) => (
        <button
          type="button"
          aria-label={label}
          {...trigger}
          className={cx(
            "-my-1 inline-grid size-6 shrink-0 place-items-center rounded-full align-middle text-muted hover:text-bone",
            className,
          )}
        >
          <CircleQuestionMark aria-hidden="true" size={14} />
        </button>
      )}
    </Tooltip>
  );
}

interface HintTextProps {
  content: string;
  children: ReactNode;
  /** Dotted underline that says "there is an explanation". Off for large figures. */
  underline?: boolean;
  className?: string;
}

/** Text (a metric, a label) with an explanation, reachable by hover, click and keyboard focus. */
export function HintText({ content, children, underline = true, className }: HintTextProps) {
  return (
    <Tooltip content={content} showOnClick>
      {(trigger) => (
        <span
          tabIndex={0}
          {...trigger}
          className={cx(
            "cursor-help rounded-sm",
            underline && "underline decoration-muted/50 decoration-dotted underline-offset-[3px]",
            className,
          )}
        >
          {children}
        </span>
      )}
    </Tooltip>
  );
}
