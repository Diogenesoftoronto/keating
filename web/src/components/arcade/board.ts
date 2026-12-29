import type { RefObject } from "react";
import type { GameContent } from "../../keating/arcade/content";
import type { GameHud, GameSummary } from "../../keating/arcade/session";
import type { Effects } from "./effects";

/** What the stage gives every board, and what it asks back. The stage owns the clock's on and off; the board owns its rules. */
export interface BoardProps {
  content: GameContent;
  seed: number;
  level: number;
  /** False before the start, while paused and once it is over: nothing moves and no input counts. */
  running: boolean;
  /** False when the learner has taken the clock off. */
  timed: boolean;
  /** No shake, sparks or continuous motion. */
  calm: boolean;
  effects: Effects;
  onHud(hud: GameHud): void;
  onEnd(summary: GameSummary): void;
  /** Reads a judgment out to a screen reader. */
  say(text: string): void;
  /** The board keeps this filled: the session as it stands, for a learner who leaves early. */
  standing: RefObject<(() => GameSummary) | null>;
}

/** The digit keys pick by number; anything typed into a field, or with a modifier, is not for the board. */
export function plainKey(event: KeyboardEvent): string | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return null;
  const target = event.target as Element | null;
  return target?.closest?.("input, textarea, select, [contenteditable='true']") ? null : event.key;
}
