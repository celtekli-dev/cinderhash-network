import { useRef, type KeyboardEvent } from "react";

/**
 * WAI-ARIA radio group keyboard model: a single tab stop on the checked
 * item; arrow keys move focus and select; Home/End jump to the ends.
 */
export function useRovingRadio<T extends string>(
  values: readonly T[],
  value: T,
  onChange: (value: T) => void,
) {
  const refs = useRef<Array<HTMLElement | null>>([]);
  const selectedIndex = Math.max(0, values.indexOf(value));

  const move = (index: number) => {
    const count = values.length;
    if (count === 0) return;
    const next = ((index % count) + count) % count;
    const nextValue = values[next];
    if (nextValue === undefined) return;
    onChange(nextValue);
    refs.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        event.preventDefault();
        move(index + 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        event.preventDefault();
        move(index - 1);
        break;
      case "Home":
        event.preventDefault();
        move(0);
        break;
      case "End":
        event.preventDefault();
        move(values.length - 1);
        break;
    }
  };

  const itemProps = (index: number) => ({
    ref: (el: HTMLElement | null) => {
      refs.current[index] = el;
    },
    role: "radio" as const,
    "aria-checked": index === selectedIndex,
    tabIndex: index === selectedIndex ? 0 : -1,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => onKeyDown(event, index),
    onClick: () => {
      const v = values[index];
      if (v !== undefined) onChange(v);
    },
  });

  return { selectedIndex, itemProps };
}
