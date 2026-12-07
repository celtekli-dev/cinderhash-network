import { useId } from "react";

/**
 * The Cinderhash mark: a glowing coal with a dark hash cracked into it.
 * Same geometry as build/icon.png (scripts/make-icon.mjs), drawn inline so
 * it stays crisp in the title bar.
 */
export function EmberMark({ className }: { className?: string }) {
  const fill = `ember-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={fill} cx="40%" cy="36%" r="70%">
          <stop offset="0" stopColor="#ffb27a" />
          <stop offset="0.45" stopColor="#ff6a3d" />
          <stop offset="1" stopColor="#e23a6e" />
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="28" fill={`url(#${fill})`} />
      <g stroke="#17131a" strokeWidth="5" strokeLinecap="round" fill="none">
        <path d="M26.5 15.5 L22.5 48.5" />
        <path d="M41.5 15.5 L37.5 48.5" />
        <path d="M14.5 26 L49.5 26" />
        <path d="M13.5 39 L48.5 39" />
      </g>
    </svg>
  );
}
