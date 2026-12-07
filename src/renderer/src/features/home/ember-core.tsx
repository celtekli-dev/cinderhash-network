import { Power } from "lucide-react";
import { motion, useAnimate, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import type { ViewState } from "@/features/engine/engine-provider";
import { cx } from "@/lib/cx";
import { EmberRenderer } from "./ember-renderer";

const CORE_RADIUS = 74;

interface EmberCoreProps {
  view: ViewState;
  /** 0..1 activity level from live throughput. */
  intensity: number;
  label: string;
  /** What the core does and what its colours mean (tooltip). */
  hint: string;
  pressed: boolean;
  /** Blocks activation without removing focus (aria-disabled). */
  inert: boolean;
  describedBy: string;
  /** Increments on each failure; triggers the shake. */
  errorCount: number;
  onActivate: () => void;
}

/**
 * The signature control: a real <button> sitting on top of the canvas that
 * draws the ember. The canvas is decoration (aria-hidden); state is announced
 * through the live region the button points at with aria-describedby.
 */
export function EmberCore({
  view,
  intensity,
  label,
  hint,
  pressed,
  inert,
  describedBy,
  errorCount,
  onActivate,
}: EmberCoreProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<EmberRenderer | null>(null);
  const reduced = useReducedMotion() ?? false;
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const initial = useRef({ view, reduced });
  const lastShake = useRef(errorCount);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: EmberRenderer | null = null;
    try {
      renderer = new EmberRenderer(canvas, {
        radius: CORE_RADIUS,
        mode: initial.current.view,
        reducedMotion: initial.current.reduced,
      });
    } catch (error) {
      // Without a canvas the button still works; it just isn't on fire.
      console.warn("[cinderhash] ember canvas unavailable:", error);
    }
    rendererRef.current = renderer;
    return () => {
      renderer?.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.setReducedMotion(reduced);
  }, [reduced]);

  useEffect(() => {
    rendererRef.current?.setMode(view);
  }, [view]);

  useEffect(() => {
    rendererRef.current?.setIntensity(intensity);
  }, [intensity]);

  useEffect(() => {
    if (errorCount === lastShake.current) return;
    lastShake.current = errorCount;
    if (reduced) return;
    void animate(scope.current, { x: [0, -11, 10, -7, 5, -2, 0] }, { duration: 0.46, ease: "easeOut" });
  }, [errorCount, reduced, animate, scope]);

  const hot = view === "connecting";
  const calm = view === "connected";

  return (
    <div ref={scope} className="relative h-[220px] w-full shrink-0">
      <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" />
      <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <Tooltip content={hint} describedBy={describedBy}>
          {(tip) => (
            <motion.button
              type="button"
              data-tour="core"
              onClick={() => {
                if (!inert) onActivate();
              }}
              onPointerEnter={(event) => {
                rendererRef.current?.setHover(true);
                tip.onPointerEnter(event);
              }}
              onPointerLeave={() => {
                rendererRef.current?.setHover(false);
                tip.onPointerLeave();
              }}
              onPointerDown={tip.onPointerDown}
              onFocus={(event) => {
                rendererRef.current?.setHover(true);
                tip.onFocus(event);
              }}
              onBlur={() => {
                rendererRef.current?.setHover(false);
                tip.onBlur();
              }}
              whileTap={inert ? undefined : { scale: 0.96 }}
              aria-pressed={pressed}
              aria-disabled={inert || undefined}
              aria-describedby={tip["aria-describedby"]}
              style={{ width: CORE_RADIUS * 2, height: CORE_RADIUS * 2 }}
              className={cx(
                "pointer-events-auto flex flex-col items-center justify-center gap-1.5 rounded-full text-bone",
                "focus-visible:outline-offset-[6px]",
                inert ? "cursor-progress" : "cursor-pointer",
              )}
            >
              <Power
                aria-hidden="true"
                size={30}
                strokeWidth={2.25}
                className={cx(
                  calm ? "text-mint" : hot ? "text-bone" : "text-ember",
                  "drop-shadow-[0_1px_2px_rgb(0_0_0/0.5)]",
                )}
              />
              <span className="max-w-[118px] text-center text-[14px] leading-tight font-semibold [text-shadow:0_1px_2px_rgb(0_0_0/0.55)]">
                {label}
              </span>
            </motion.button>
          )}
        </Tooltip>
      </div>
    </div>
  );
}
