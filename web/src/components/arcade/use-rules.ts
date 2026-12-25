import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Ruled { events: readonly unknown[] }

interface Options<S extends Ruled> {
  create(): S;
  /** Time passing. Leave it out for a game with no clock. */
  advance?(state: S, ms: number): S;
  /** Draws what moves between events, straight to the page. `ms` is the play time since the last call. */
  paint?(state: S, ms: number): void;
  /** Something happened: sound, sparks and words belong here. */
  onEvents(state: S): void;
  /** False while the game waits: no time passes and no action counts. */
  running: boolean;
}

/** A frame that took longer than this was a stall, not play. */
const LONGEST_FRAME = 100;

/**
 * Runs one game's rules. When something happens the board renders again; time passing only repaints it, so
 * the clock never costs a React render. `live` is the state as of this frame, `state` as of the last event.
 */
export function useRules<S extends Ruled>(options: Options<S>) {
  const [state, setState] = useState(options.create);
  const live = useRef(state);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const { running } = options;

  function settle(next: S) {
    if (next === live.current) return;
    live.current = next;
    setState(next);
    latest.current.onEvents(next);
  }

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const ms = Math.min(LONGEST_FRAME, Math.max(0, now - last));
      last = now;
      const next = latest.current.advance?.(live.current, ms) ?? live.current;
      if (next.events.length && next !== live.current) settle(next);
      else live.current = next;
      latest.current.paint?.(live.current, ms);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [running]);

  /** Applies a move, while the game is running. */
  const act = (move: (state: S) => S) => { if (latest.current.running) settle(move(live.current)); };
  return { state, live, act };
}
