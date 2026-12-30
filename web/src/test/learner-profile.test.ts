import { describe, expect, it } from "bun:test";

import { deriveLearnerProfile, topicRecordText } from "../keating/learner-profile";

describe("derived learner profile", () => {
	it("prioritizes demonstrated performance over positive sentiment", () => {
		const profile = deriveLearnerProfile([
			{ topic: "recursion", kind: "feedback", score: 0.85, weight: 0.25, createdAt: 1 },
			{ topic: "recursion", kind: "feedback", score: 0.35, weight: 0.25, createdAt: 2, note: "Lost at the base case." },
			{ topic: "recursion", kind: "quiz", score: 0.2, weight: 1.2, createdAt: 3 },
		]);

		expect(profile.topics[0]).toMatchObject({
			topic: "recursion",
			status: "needs-review",
		});
		expect(profile.topics[0]?.mastery).toBeLessThan(0.4);
		expect(profile.topics[0]?.reportedChallenges).toEqual(["Lost at the base case."]);
		expect(profile.weaknesses).toEqual(["recursion"]);
	});

	it("keeps retention distinct and gives long-interval review more confidence", () => {
		const profile = deriveLearnerProfile([
			{ topic: "dns", kind: "review", score: 0.9, weight: 1.2, createdAt: 10 },
			{ topic: "dns", kind: "review", score: 0.75, weight: 0.8, createdAt: 20 },
		]);

		expect(profile.topics[0]?.retention).toBeCloseTo(0.84);
		expect(profile.topics[0]?.mastery).toBeCloseTo(0.84);
		expect(profile.topics[0]?.status).toBe("strong");
	});

	it("tells what an average rests on, with help named and reactions left out", () => {
		const at = Date.UTC(2026, 10, 2, 12);
		const [topic] = deriveLearnerProfile([
			{ topic: "dns", kind: "diagnostic", score: 1, weight: 0.3, createdAt: at - 2, assisted: true },
			{ topic: "dns", kind: "quiz", score: 0.5, weight: 1.2, createdAt: at - 1 },
			{ topic: "dns", kind: "review", score: 0.9, weight: 1, createdAt: at },
			{ topic: "dns", kind: "feedback", score: 0.15, weight: 0.25, createdAt: at + 86_400_000 },
		]).topics;
		expect(topic!.record).toEqual({ right: 0.75, graded: 2, assisted: 1, reviews: 1, lastAt: at });
		expect(topicRecordText(topic!.record)).toBe(`75% right on average over 2 graded quizzes and answers, 1 of them with help; 1 card review you rated yourself; last on ${new Date(at).toISOString().slice(0, 10)}`);
		expect(topicRecordText(deriveLearnerProfile([{ topic: "dns", kind: "feedback", score: 0.85, weight: 0.25, createdAt: at }]).topics[0]!.record)).toBe("nothing answered yet");
	});

	it("does not read a reaction to a reply as knowledge of its topic", () => {
		for (const score of [0.85, 0.15, 0.35]) {
			const profile = deriveLearnerProfile([{ topic: "tides", kind: "feedback", score, weight: 0.25, createdAt: 1, confused: false }]);
			expect(profile.topics[0]).toMatchObject({ mastery: null, retention: null, status: "insufficient", evidenceCount: 1 });
			expect([profile.strengths, profile.weaknesses]).toEqual([[], []]);
		}
	});

	it("puts a topic up for review when the learner last said they were confused about it", () => {
		const confused = { topic: "tides", kind: "feedback" as const, score: 0.35, weight: 0.25, createdAt: 1, confused: true };
		expect(deriveLearnerProfile([confused]).topics[0]).toMatchObject({ mastery: null, status: "needs-review" });
		const cleared = { ...confused, score: 0.85, createdAt: 2, confused: false };
		expect(deriveLearnerProfile([confused, cleared]).topics[0]).toMatchObject({ mastery: null, status: "insufficient" });
	});

	it("scores a reviewed topic by its reviews, not by one reaction", () => {
		const reviews = [1, 2, 3].map((createdAt) => ({ topic: "tides", kind: "review" as const, score: 0.9, weight: 0.8, createdAt }));
		const profile = deriveLearnerProfile([...reviews, { topic: "tides", kind: "feedback", score: 0.15, weight: 0.25, createdAt: 4 }]);
		expect(profile.topics[0]?.mastery).toBeGreaterThan(0.75);
		expect(profile.weaknesses).toEqual([]);
	});

	it("does not make unobserved topics look strong", () => {
		expect(deriveLearnerProfile([])).toEqual({ topics: [], strengths: [], weaknesses: [] });
	});

	it("keeps a single excellent result provisional rather than calling it a strength", () => {
		const profile = deriveLearnerProfile([
			{ topic: "calculus", kind: "quiz", score: 1, weight: 1.2, createdAt: 1 },
		]);

		expect(profile.topics[0]?.status).toBe("developing");
		expect(profile.strengths).toEqual([]);
		expect(profile.weaknesses).toEqual([]);
	});
});
