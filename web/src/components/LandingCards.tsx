import { useEffect, useRef, useState, type ReactNode } from "react";

/** Cards in a row, each a picture with its name and a line under it. A phone lays them side by side, to be swiped. */
export function LandingCards({ label, children }: { label?: string; children: ReactNode }) {
  const row = useRef<HTMLUListElement>(null);
  const [scrolls, setScrolls] = useState(false);

  // Only a row that is wider than the screen needs the keyboard to move it.
  useEffect(() => {
    const list = row.current!;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setScrolls(list.scrollWidth > list.clientWidth + 1));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  return <ul ref={row} className="lp-cards" aria-label={label} tabIndex={scrolls ? 0 : undefined}>{children}</ul>;
}
