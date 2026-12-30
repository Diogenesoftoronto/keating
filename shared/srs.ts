/**
 * SM-2 spaced repetition algorithm — Anki-compatible variant.
 *
 * Each card carries the SM-2 state vector: `ease`, `interval` (days), `reps`,
 * `lapses`. After every review the learner grades themselves 0..3:
 *   0 — Again  (failed recall; reset reps, schedule ~10 min later)
 *   1 — Hard   (recalled with serious difficulty; grow interval, ease -= 0.15)
 *   2 — Good   (recalled with some effort; grow interval, ease unchanged)
 *   3 — Easy   (recalled instantly; grow interval, ease += 0.15)
 *
 * The ease factor is clamped to [1.3, ∞) per SM-2. Intervals are clamped to
 * whole days with a 1-day minimum on success. The "Again" path uses a 10-minute
 * intra-day re-show window (`intervalDays < 1`).
 *
 * This is pure logic, easily testable, no LLM, no IO.
 */

export type SrsRating = 0 | 1 | 2 | 3;

/** Canonical persisted and runtime SM-2 state for a Keating flashcard. */
export interface CardSrsState {
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueAt: number;
  lastReviewedAt: number;
  lastRating: SrsRating | null;
}

/** Initial SM-2 state for a freshly authored card. */
export function initialSrsState(now: number = Date.now()): CardSrsState {
  return {
    ease: 2.5,
    intervalDays: 0,
    reps: 0,
    lapses: 0,
    dueAt: now, // due immediately on creation
    lastReviewedAt: 0,
    lastRating: null,
  };
}

export const MS_PER_DAY = 86_400_000;
/** Intra-day re-show window when the learner rates Again. */
export const AGAIN_INTERVAL_MS = 10 * 60 * 1000;
/** A due date that no review can reach, for a card that is suspended in Anki. It has its place in the deck, and nothing asks for it. */
export const NEVER_DUE = Date.UTC(3000, 0, 1);
/** Minimum ease factor (SM-2 floors at 1.3). */
export const MIN_EASE = 1.3;

export interface ReviewOutcome {
  /** The new SRS state. */
  next: CardSrsState;
  /** The interval, in days, applied after this review (for display). */
  appliedIntervalDays: number;
  /** True if the rating was a lapse (Again). */
  isLapse: boolean;
}

export function applyReview(
  state: CardSrsState,
  rating: SrsRating,
  now: number = Date.now(),
): ReviewOutcome {
  const next: CardSrsState = { ...state };

  if (rating === 0) {
    // Lapse: reset reps, schedule again in 10 minutes, ease drops.
    next.lapses = state.lapses + 1;
    next.reps = 0;
    next.intervalDays = 0;
    next.ease = Math.max(MIN_EASE, state.ease - 0.2);
    next.dueAt = now + AGAIN_INTERVAL_MS;
    next.lastReviewedAt = now;
    next.lastRating = rating;
    return { next, appliedIntervalDays: 0, isLapse: true };
  }

  // Successful recall
  const prevEase = state.ease;
  let easeDelta = 0;
  if (rating === 1) easeDelta = -0.15;
  else if (rating === 2) easeDelta = 0;
  else if (rating === 3) easeDelta = 0.15;
  const newEase = Math.max(MIN_EASE, prevEase + easeDelta);
  next.ease = newEase;
  next.reps = state.reps + 1;

  let interval: number;
  if (next.reps === 1) {
    interval = 1;
  } else if (next.reps === 2) {
    interval = 6;
  } else {
    // SM-2: I(n) = I(n-1) * EF
    interval = Math.max(1, Math.round(state.intervalDays * newEase));
  }

  // Hard shortens the interval a touch compared to Good.
  if (rating === 1 && next.reps > 2) {
    interval = Math.max(1, Math.round(interval * 0.8));
  }
  // Easy stretches it a bit.
  if (rating === 3 && next.reps > 2) {
    interval = Math.max(1, Math.round(interval * 1.3));
  }

  next.intervalDays = interval;
  next.dueAt = now + interval * MS_PER_DAY;
  next.lastReviewedAt = now;
  next.lastRating = rating;
  return { next, appliedIntervalDays: interval, isLapse: false };
}

export function isDue(state: CardSrsState, now: number = Date.now()): boolean {
  return state.dueAt <= now;
}
