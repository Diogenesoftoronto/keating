/**
 * Juice for flashcard review: streaks, and confetti on deck completion. The
 * confetti is decorative — it is gated on prefers-reduced-motion, and failures
 * are swallowed so feedback can never break the review flow. The sounds of a
 * review are cues (`keating/sound`).
 */

import { motionReduced } from "../../lib/motion";

/** Honours the operating-system setting and Keating's own "Reduce motion" setting. */
export function prefersReducedMotion(): boolean {
	return motionReduced();
}

/** Streak milestones that get a celebratory pulse. */
export const STREAK_MILESTONES = [5, 10, 20, 50];

export function isStreakMilestone(streak: number): boolean {
	return STREAK_MILESTONES.includes(streak);
}

/** Fold a review rating into the running streak (consecutive Good/Easy). */
export function nextStreak(streak: number, rating: number): number {
	return rating >= 2 ? streak + 1 : 0;
}

// ---------------------------------------------------------------------------
// Confetti (lazy-loaded; skipped entirely under reduced motion)
// ---------------------------------------------------------------------------

export async function fireCompletionConfetti(): Promise<void> {
	if (prefersReducedMotion()) return;
	try {
		const { default: confetti } = await import("canvas-confetti");
		const base = { spread: 70, disableForReducedMotion: true, ticks: 160 } as const;
		confetti({ ...base, particleCount: 90, origin: { x: 0.5, y: 0.65 } });
		window.setTimeout(() => {
			confetti({ ...base, particleCount: 40, angle: 60, origin: { x: 0.1, y: 0.7 } });
			confetti({ ...base, particleCount: 40, angle: 120, origin: { x: 0.9, y: 0.7 } });
		}, 180);
	} catch {
		/* decorative only */
	}
}
