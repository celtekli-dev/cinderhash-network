import type { ViewState } from "@/features/engine/engine-provider";

/**
 * Window-wide temperature: a faint warm glow while idle / igniting, a cool
 * one once connected. Two fixed gradients cross-faded with opacity only.
 */
export function Ambient({ view }: { view: ViewState }) {
  const warm = view === "connecting" ? 1 : view === "connected" ? 0 : view === "disconnecting" ? 0.3 : 0.45;
  const cool = view === "connected" ? 1 : 0;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div
        className="absolute inset-0 transition-opacity duration-[1200ms] ease-out"
        style={{
          opacity: warm,
          background:
            "radial-gradient(70% 42% at 50% 24%, rgb(255 106 61 / 0.13), rgb(226 58 110 / 0.05) 55%, transparent 80%)",
        }}
      />
      <div
        className="absolute inset-0 transition-opacity duration-[1600ms] ease-out"
        style={{
          opacity: cool,
          background: "radial-gradient(70% 42% at 50% 24%, rgb(79 224 181 / 0.09), transparent 75%)",
        }}
      />
    </div>
  );
}
