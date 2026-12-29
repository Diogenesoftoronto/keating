import { expect, test } from "bun:test";
import * as shared from "@keating/learner-contracts";
import { applyReview, formatInterval, initialSrsState, type CardSrsState, type SrsRating } from "../keating/srs";

const START = Date.parse("2026-01-01T00:00:00.000Z");
const iso = (time: number) => new Date(time).toISOString();
const portable = (state: CardSrsState): shared.CardSrsState => ({
	ease: state.ease,
	intervalDays: state.intervalDays,
	repetitions: state.reps,
	lapses: state.lapses,
	dueAt: iso(state.dueAt),
	lastReviewedAt: state.lastReviewedAt ? iso(state.lastReviewedAt) : null,
	lastRating: state.lastRating,
});

// The browser keeps its own scheduler with numeric times. A deck moves between it and the mobile app by export and import.
test("the browser and the shared scheduler plan every sequence of six ratings alike", () => {
	const different: string[] = [];
	for (let sequence = 0; sequence < 4 ** 6; sequence++) {
		const ratings = Array.from({ length: 6 }, (_, step) => Math.floor(sequence / 4 ** step) % 4 as SrsRating);
		let here = initialSrsState(START);
		let there = shared.initialSrsState(iso(START));
		for (const rating of ratings) {
			const now = here.dueAt;
			const outcome = applyReview(here, rating, now);
			const other = shared.applyReview(there, rating, iso(now));
			here = outcome.next;
			there = other.next;
			if (outcome.appliedIntervalDays !== other.appliedIntervalDays || outcome.isLapse !== other.isLapse) different.push(ratings.join(""));
		}
		if (JSON.stringify(portable(here)) !== JSON.stringify(there)) different.push(ratings.join(""));
	}
	expect(different).toEqual([]);
	for (const days of [0, 0.01, 0.5, 1, 6, 29, 29.6, 30, 45, 364, 365, 1000]) expect(formatInterval(days)).toBe(shared.formatInterval(days));
});
