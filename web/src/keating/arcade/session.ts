import type { GameSkill, GameSource } from "./content";

/* What every arcade game shares: how hard it is right now, what an answer is worth, and the record a
 * finished session leaves. Pure; each game's own rules live beside this, in trace.ts, misprint.ts and
 * bookmoth.ts. */

export type ArcadeGameId = "trace" | "misprint" | "bookmoth";

export const MIN_LEVEL = 1;
export const MAX_LEVEL = 5;
export const clampLevel = (level: number) => Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, Math.round(Number.isFinite(level) ? level : 2)));

/** The level in play and the answers judged since it last changed. */
export interface Difficulty {
  level: number;
  recent: readonly boolean[];
}

export function startDifficulty(level = 2): Difficulty {
  return { level: clampLevel(level), recent: [] };
}

/**
 * One judged answer in. Three clean answers in a row step the level up; two misses in a row step it
 * down. Either change clears the run, so a level is always held for at least two answers.
 */
export function adaptDifficulty(difficulty: Difficulty, ok: boolean): Difficulty {
  const recent = [...difficulty.recent, ok].slice(-3);
  if (recent.length === 3 && recent.every(Boolean) && difficulty.level < MAX_LEVEL) return { level: difficulty.level + 1, recent: [] };
  if (recent.length >= 2 && !recent.at(-1) && !recent.at(-2) && difficulty.level > MIN_LEVEL) return { level: difficulty.level - 1, recent: [] };
  return { level: difficulty.level, recent };
}

/** ×1 on the first clean answer, a quarter more for each one after it, capped at ×3. */
export function comboMultiplier(combo: number): number {
  return 1 + Math.min(8, Math.max(0, Math.floor(combo) - 1)) * 0.25;
}

/**
 * Points for one right answer. `combo` counts this answer; `quickness` is the share of the clock left
 * when it was given, 0 to 1. Harder levels pay more, so stepping up never costs score.
 */
export function answerPoints(input: { combo: number; level: number; quickness?: number }): number {
  const quick = Math.max(0, Math.min(1, input.quickness ?? 0));
  const level = 1 + (clampLevel(input.level) - 1) * 0.15;
  return Math.round(100 * comboMultiplier(input.combo) * level + 50 * quick);
}

/** One judged item of a session, in the words the learner saw. */
export interface GameCheck {
  itemId: string;
  skill: GameSkill;
  /** The Recess question kind, where the item had one: mastery is kept by kind. */
  kind?: string;
  /** Markdown, unless `format` says code. */
  prompt: string;
  right: string;
  /** The learner's first answer; null when time ran out before one. */
  picked: string | null;
  /** Right on the first try. */
  ok: boolean;
  /** 0 to 1: the share of the item answered right first time. */
  credit: number;
  source?: GameSource;
  /** How `right` and `picked` are drawn. A prompt is always Markdown. */
  format?: "markdown" | "code";
}

export interface GameSummary {
  game: ArcadeGameId;
  contentId: string;
  topic: string;
  seed: number;
  won: boolean;
  /** The learner left before the end. */
  quit: boolean;
  score: number;
  bestCombo: number;
  /** The level the session ended on. */
  level: number;
  durationMs: number;
  checks: readonly GameCheck[];
  /** Answers given and right first time, for a game whose checks cover several each. */
  answers?: { right: number; of: number };
  /** What happened, in the game's own terms: "3 of 4 lamps lit". */
  notes: readonly string[];
}

export function summaryAccuracy(summary: Pick<GameSummary, "checks">): number {
  if (!summary.checks.length) return 0;
  return summary.checks.reduce((sum, check) => sum + Math.max(0, Math.min(1, check.credit)), 0) / summary.checks.length;
}

export const summaryAnswers = ({ answers, checks }: Pick<GameSummary, "answers" | "checks">) =>
  answers ?? { right: checks.filter(check => check.credit >= 1).length, of: checks.length };

export const summaryMisses = (summary: Pick<GameSummary, "checks">) => summary.checks.filter(check => check.credit < 1);

export interface RunRank { label: string; detail: string }

/** A plain reading of the run for the results screen. It names what happened; it is never a grade. */
export function runRank(summary: Pick<GameSummary, "checks" | "won" | "quit">): RunRank {
  const total = summary.checks.length;
  if (total === 0) return { label: "No reading yet", detail: "Nothing was answered, so nothing was recorded." };
  const accuracy = summaryAccuracy(summary);
  if (summary.quit) return { label: "Left early", detail: "What you answered before leaving still counts." };
  if (accuracy === 1) return { label: "Clean run", detail: "Every answer was right the first time." };
  if (accuracy >= 0.75) return { label: "Strong run", detail: "Most of it held. The misses are listed below." };
  if (accuracy >= 0.45) return { label: "Useful map", detail: "The misses below point at what to look at next." };
  return { label: summary.won ? "Rough pass" : "Calibration run", detail: "This found what should come back first." };
}

/** What a game tells the shell to draw around its board. */
export interface GameHud {
  score: number;
  combo: number;
  lives: number;
  maxLives: number;
  /** 1-based round in play and how many the session has. */
  round: number;
  rounds: number;
  /** How each round stands, when the game keeps score by rounds. */
  pips?: readonly RoundPip[];
  /** The clock is in its last stretch. Shown by shape and words as well as colour. */
  urgent: boolean;
  level: number;
}

export type RoundPip = "won" | "lost" | "now" | "next";

/** Reading time for text on a board, before any time to think: about 230 words a minute at 1. */
export const readingMs = (text: string, pace = 1) => plainLength(text) * 43 * pace;
/** By level: what a game against the clock allows for reading, as a multiple of an easy pace. */
export const READING_PACE = [0, 1.6, 1.3, 1.05, 0.88, 0.72];

/** Length as the eye meets it: Markdown marks and TeX commands do not take reading time of their own. */
export function plainLength(text: string): number {
  return text.replace(/\\[a-zA-Z]+/g, "x").replace(/[*_`${}\\]/g, "").trim().length;
}
