import { motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/content/i18n";
import { useSettings } from "@/features/settings/settings-provider";
import type { Screen } from "@/features/shell/nav-bar";
import { cx } from "@/lib/cx";
import { formatInteger } from "@/lib/format";
import { sound } from "@/lib/sound";
import { TOUR_STEPS, type TourStep } from "./tour-steps";

/** Spotlight cut-out, in viewport pixels. */
interface Hole {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

interface Shown {
  index: number;
  hole: Hole | null;
}

/** Breathing room around the spotlighted element. */
const PAD = 8;
const ROUND_PAD = 10;
const RADIUS = 16;
/** Card distance from the window edges and from the spotlight. */
const MARGIN = 12;
const GAP = 14;
/** How long to wait for a target to mount after a screen switch (~1.5 s), then show the card without it. */
const SEEK_FRAMES = 90;
const EASE = [0.22, 1, 0.36, 1] as const;

function findTargets(step: TourStep): HTMLElement[] {
  return step.targets.flatMap((name) => {
    const element = document.querySelector<HTMLElement>(`[data-tour="${name}"]`);
    return element ? [element] : [];
  });
}

function unionRect(elements: readonly HTMLElement[]) {
  let top = Infinity;
  let left = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const element of elements) {
    const r = element.getBoundingClientRect();
    top = Math.min(top, r.top);
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return { top, left, right, bottom };
}

function holeFor(step: TourStep, elements: readonly HTMLElement[]): Hole {
  const r = unionRect(elements);
  if (step.round) {
    const size = Math.round(Math.max(r.right - r.left, r.bottom - r.top) + ROUND_PAD * 2);
    return {
      x: Math.round((r.left + r.right) / 2 - size / 2),
      y: Math.round((r.top + r.bottom) / 2 - size / 2),
      width: size,
      height: size,
      radius: size / 2,
    };
  }
  return {
    x: Math.round(r.left - PAD),
    y: Math.round(r.top - PAD),
    width: Math.round(r.right - r.left + PAD * 2),
    height: Math.round(r.bottom - r.top + PAD * 2),
    radius: RADIUS,
  };
}

const sameHole = (a: Hole | null, b: Hole | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.radius === b.radius);

function scrollableParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/** Scrolls the screen so the targets sit in its middle. Instant, so the spotlight can be measured right after. */
function centerInView(elements: readonly HTMLElement[]): void {
  const first = elements[0];
  if (!first) return;
  const container = scrollableParent(first);
  if (!container) return;
  const r = unionRect(elements);
  const c = container.getBoundingClientRect();
  container.scrollTop += (r.top + r.bottom) / 2 - (c.top + c.bottom) / 2;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

interface TourOverlayProps {
  onNavigate: (screen: Screen) => void;
  /** Finished or skipped. */
  onClose: () => void;
}

/**
 * Coach-mark tour over the real UI. A full-window native modal <dialog>
 * (focus containment, inert background, Esc) holds a dimming layer with a
 * cut-out over the real element and a small card next to it.
 */
export function TourOverlay({ onNavigate, onClose }: TourOverlayProps) {
  const { t, locale } = useI18n();
  const { settings } = useSettings();
  const reduced = useReducedMotion() ?? false;
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [cardPos, setCardPos] = useState<{ x: number; y: number } | null>(null);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [announce, setAnnounce] = useState(false);

  const total = TOUR_STEPS.length;
  const current = shown?.index ?? 0;
  const isLast = current === total - 1;
  // While a new screen fades in, dim everything rather than spotlight the old spot.
  const hole = shown && shown.index === index ? shown.hole : null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  // Step change: switch screens, wait for the target to mount, bring it into view, measure it.
  // A layout effect, so same-screen steps swap without an in-between frame.
  useLayoutEffect(() => {
    const step = TOUR_STEPS[index];
    if (!step) return;
    onNavigate(step.screen);
    let frame = 0;
    let tries = 0;
    const seek = () => {
      const elements = findTargets(step);
      if (elements.length === step.targets.length) {
        if (elements.length > 0) centerInView(elements);
        setShown({ index, hole: elements.length > 0 ? holeFor(step, elements) : null });
        return;
      }
      if (++tries >= SEEK_FRAMES) {
        setShown({ index, hole: null });
        return;
      }
      frame = requestAnimationFrame(seek);
    };
    seek();
    return () => cancelAnimationFrame(frame);
  }, [index, onNavigate]);

  // Keep the spotlight on the element's real rect: window resizes, scrolling, the element changing size.
  const shownIndex = shown?.index ?? null;
  useEffect(() => {
    if (shownIndex === null) return;
    const step = TOUR_STEPS[shownIndex];
    if (!step) return;
    const remeasure = () => {
      setViewport((v) =>
        v.width === window.innerWidth && v.height === window.innerHeight
          ? v
          : { width: window.innerWidth, height: window.innerHeight },
      );
      const elements = findTargets(step);
      if (elements.length === 0 || elements.length !== step.targets.length) return;
      const next = holeFor(step, elements);
      setShown((s) => (s && s.index === shownIndex && !sameHole(s.hole, next) ? { index: s.index, hole: next } : s));
    };
    const observer = new ResizeObserver(remeasure);
    for (const element of findTargets(step)) observer.observe(element);
    window.addEventListener("resize", remeasure);
    document.addEventListener("scroll", remeasure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", remeasure);
      document.removeEventListener("scroll", remeasure, true);
    };
  }, [shownIndex]);

  // Place the card below the spotlight, else above, else on the roomier edge; always inside the window.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!shown || !card) return;
    const { width: vw, height: vh } = viewport;
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    let x = (vw - w) / 2;
    let y = (vh - h) / 2;
    const target = shown.hole;
    if (target) {
      const below = vh - (target.y + target.height) - GAP - MARGIN;
      const above = target.y - GAP - MARGIN;
      if (below >= h) y = target.y + target.height + GAP;
      else if (above >= h) y = target.y - GAP - h;
      else y = below >= above ? vh - MARGIN - h : MARGIN;
      x = target.x + target.width / 2 - w / 2;
    }
    const next = {
      x: Math.round(clamp(x, MARGIN, vw - MARGIN - w)),
      y: Math.round(clamp(y, MARGIN, vh - MARGIN - h)),
    };
    setCardPos((p) => (p && p.x === next.x && p.y === next.y ? p : next));
  }, [shown, viewport, t, settings.minimizeToTray]);

  // Keep focus in the card: first open, and when the focused button disappears (Back on step 1, Skip on the last).
  // Waits for placement: the card is visibility:hidden until then, and hidden elements can't take focus.
  const placed = cardPos !== null;
  useEffect(() => {
    if (shownIndex === null || !placed) return;
    const card = cardRef.current;
    if (card && !card.contains(document.activeElement)) primaryRef.current?.focus();
  }, [shownIndex, placed]);

  const go = (delta: 1 | -1) => {
    const next = index + delta;
    if (next < 0 || next >= total) return;
    sound.play("click");
    setAnnounce(true);
    setIndex(next);
  };

  const close = () => {
    sound.play("click");
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      if (index === total - 1) close();
      else go(1);
    } else if (event.key === "Tab") {
      // Wrap inside the card (the browser alone would let Tab escape to its own UI).
      const card = cardRef.current;
      const buttons = card ? Array.from(card.querySelectorAll<HTMLElement>("button")) : [];
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (!card || !first || !last) return;
      const active = document.activeElement;
      const outside = !card.contains(active);
      if (event.shiftKey && (active === first || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const step = TOUR_STEPS[current];
  const text =
    step?.id === "closing"
      ? {
          title: t.tour.steps.closing.title,
          body: settings.minimizeToTray ? t.tour.steps.closing.body : t.tour.steps.closing.bodyNoTray,
        }
      : step
        ? t.tour.steps[step.id]
        : { title: "", body: "" };
  const stepOf = t.tour.stepOf(formatInteger(current + 1, locale), formatInteger(total, locale));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        // Esc = skip.
        event.preventDefault();
        close();
      }}
      onClose={() => {
        // The browser may close the dialog itself (e.g. a repeated Esc); treat that as skip too.
        if (!dialogRef.current?.open) onClose();
      }}
      onKeyDown={onKeyDown}
      className="fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden border-0 bg-transparent p-0 text-bone outline-none backdrop:bg-transparent"
    >
      <motion.svg
        aria-hidden="true"
        className="absolute inset-0 size-full"
        initial={reduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
      >
        <defs>
          <mask id="ch-tour-hole">
            <rect width="100%" height="100%" fill="white" />
            {hole && (
              <rect x={hole.x} y={hole.y} width={hole.width} height={hole.height} rx={hole.radius} fill="black" />
            )}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="rgb(10 8 12 / 0.74)" mask="url(#ch-tour-hole)" />
      </motion.svg>

      {hole && (
        <motion.div
          key={`ring-${String(index)}`}
          aria-hidden="true"
          className="pointer-events-none absolute shadow-[0_0_0_2px_var(--color-ember),0_0_32px_2px_rgb(255_106_61/0.3)]"
          style={{ left: hole.x, top: hole.y, width: hole.width, height: hole.height, borderRadius: hole.radius }}
          initial={reduced ? false : { opacity: 0, scale: 1.06 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.28, ease: EASE }}
        />
      )}

      {shown && (
        <div
          ref={cardRef}
          className="absolute top-0 left-0 w-[min(360px,calc(100vw-24px))] no-drag"
          style={{
            transform: cardPos ? `translate(${String(cardPos.x)}px, ${String(cardPos.y)}px)` : undefined,
            visibility: cardPos ? "visible" : "hidden",
          }}
        >
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: EASE }}
            className="rounded-2xl border border-line bg-ash p-4 shadow-[0_18px_48px_rgb(0_0_0/0.55)]"
          >
            <motion.div
              key={current}
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
            >
              <h2 id={titleId} className="text-[16.5px] leading-tight font-semibold tracking-[-0.01em]">
                <span className="sr-only">{stepOf}: </span>
                {text.title}
              </h2>
              <p id={bodyId} className="mt-1.5 text-[13.5px] leading-snug text-muted">
                {text.body}
              </p>
            </motion.div>

            <div className="mt-4 flex items-center justify-between gap-3">
              <ol aria-hidden="true" className="flex items-center gap-1.5">
                {TOUR_STEPS.map((s, i) => (
                  <li
                    key={s.id}
                    className={cx(
                      "h-1.5 rounded-full",
                      i === current ? "w-4 bg-ember" : i < current ? "w-1.5 bg-muted" : "w-1.5 bg-line",
                    )}
                  />
                ))}
              </ol>
              <div className="flex items-center gap-1.5">
                {!isLast && (
                  <Button size="sm" variant="ghost" onClick={close}>
                    {t.tour.skip}
                  </Button>
                )}
                {current > 0 && (
                  <Button size="sm" variant="secondary" onClick={() => go(-1)}>
                    {t.tour.back}
                  </Button>
                )}
                <Button ref={primaryRef} size="sm" variant="primary" onClick={isLast ? close : () => go(1)}>
                  {isLast ? t.tour.finish : t.tour.next}
                </Button>
              </div>
            </div>

            <p aria-live="polite" className="sr-only">
              {announce ? `${stepOf}. ${text.title}. ${text.body}` : ""}
            </p>
          </motion.div>
        </div>
      )}
    </dialog>
  );
}
