import { clampLevel, type ArcadeGameId, type GameSummary } from "./session";

/**
 * What the arcade remembers between sessions of one game: the best score, and the level to pick up from.
 * Per device and per account scope, like the Recess mix. A convenience and never evidence of learning:
 * that is in the learner record, and losing this only means starting from the usual level again.
 */
export interface GameMemory { best: number; level: number; plays: number; at: number }
export type ArcadeMemory = Partial<Record<ArcadeGameId, GameMemory>>;

const KEY = "keating:arcade";
const FIRST_LEVEL = 2;

function storage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function readAll(): Record<string, ArcadeMemory> {
  try {
    const all = JSON.parse(storage()?.getItem(KEY) ?? "{}") as unknown;
    return all && typeof all === "object" && !Array.isArray(all) ? all as Record<string, ArcadeMemory> : {};
  } catch { return {}; }
}

export function readArcadeMemory(scope: string): ArcadeMemory {
  const mine = readAll()[scope];
  if (!mine || typeof mine !== "object") return {};
  return Object.fromEntries(Object.entries(mine).filter(([, item]) => item && [item.best, item.level, item.plays, item.at].every(Number.isFinite)));
}

/** Keeps a finished session. One that was left early still counts as played, but sets no best score. */
export function rememberGame(scope: string, summary: Pick<GameSummary, "game" | "score" | "level" | "quit">, now: number): { best: number; beaten: boolean } {
  const mine = readArcadeMemory(scope), old = mine[summary.game];
  const before = old?.best ?? 0;
  const best = summary.quit ? before : Math.max(before, summary.score);
  const next: ArcadeMemory = { ...mine, [summary.game]: { best, level: clampLevel(summary.level), plays: (old?.plays ?? 0) + 1, at: now } };
  try { storage()?.setItem(KEY, JSON.stringify({ ...readAll(), [scope]: next })); } catch { /* per-device convenience only */ }
  return { best, beaten: best > before && before > 0 };
}

/** One below where the last session ended, so each one opens with something that goes well. */
export function openingLevel(memory: ArcadeMemory, game: ArcadeGameId): number {
  const last = memory[game];
  return last ? clampLevel(last.level - 1) : FIRST_LEVEL;
}

const CLOCK_KEY = "keating:arcade-clock";

/** Whether games run against the clock on this device. On until the learner takes it off. */
export function readClock(): boolean {
  try { return storage()?.getItem(CLOCK_KEY) !== "off"; } catch { return true; }
}

export function keepClock(on: boolean): void {
  try { if (on) storage()?.removeItem(CLOCK_KEY); else storage()?.setItem(CLOCK_KEY, "off"); } catch { /* per-device convenience only */ }
}
