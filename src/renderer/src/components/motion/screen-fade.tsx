import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";

/**
 * Quiet cross-fade between screens (opacity only). The ember core is the
 * one loud moment in the app; everything else just appears.
 */
export function ScreenFade({ screenKey, children }: { screenKey: string; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={screenKey}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.14, ease: "easeOut" } }}
        exit={{ opacity: 0, transition: { duration: 0.08, ease: "easeIn" } }}
        className="absolute inset-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
