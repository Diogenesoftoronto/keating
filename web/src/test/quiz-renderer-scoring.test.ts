import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { questionCredit } from "../components/QuizRenderer";
import { completionSummary, countAnswered, summarizeQuizScores } from "../components/quiz/quiz-scoring";
import type { QuizQuestion } from "../keating/core";

function q(overrides: Partial<QuizQuestion>): QuizQuestion {
	return {
		id: "q1",
		question: "Q?",
		type: "multiple_choice",
		level: "recall",
		correctAnswer: "B",
		options: ["A", "B", "C"],
		explanation: "",
		...overrides,
	} as QuizQuestion;
}

describe("questionCredit", () => {
	test("property: an answer is right, wrong or for the teacher to decide", () => {
		const types: QuizQuestion["type"][] = ["multiple_choice", "multi_select", "short_answer", "slider", "true_false", "dropdown", "fill_in", "transfer"];
		fc.assert(
			fc.property(fc.constantFrom(...types), fc.string({ maxLength: 20 }), fc.string({ maxLength: 20 }), (type, correct, answer) => {
				const question = q({ type, correctAnswer: correct, correctAnswers: [correct, "z"], options: [correct, "z"] });
				expect([0, 1, undefined]).toContain(questionCredit(question, answer));
			}),
		);
	});
});

describe("quiz score summary", () => {
	const mc = (id: string, correct = "B") => q({ id, correctAnswer: correct });

	test("counts right answers, and keeps apart what only the teacher can grade", () => {
		const questions = [mc("a"), mc("b"), q({ id: "c", type: "multi_select", correctAnswers: ["A", "B"], options: ["A", "B", "C", "D"] }),
			q({ id: "d", type: "short_answer", options: undefined }), mc("e", "not an option")];
		const summary = summarizeQuizScores(questions, { a: "B", b: "A", c: "A", d: "B", e: "A" });
		expect(summary.rawScore).toBe(1);
		expect(summary.partialCredits).toEqual({ a: 1, b: 0, c: 0 });
		expect(summary.pendingIds).toEqual(["d", "e"]);
		expect(summary.partialCreditPoints).toBe(1);
		expect(summary.percent).toBe(33);
	});

	test("nothing scorable yields zeros", () => {
		expect(summarizeQuizScores([], {})).toEqual({ partialCredits: {}, pendingIds: [], rawScore: 0, partialCreditPoints: 0, percent: 0 });
	});

	test("countAnswered ignores blank answers", () => {
		expect(countAnswered([mc("a"), mc("b"), mc("c")], { a: "B", b: "  " })).toBe(1);
	});

	test("completion summary headline and detail", () => {
		expect(completionSummary({ totalScored: 0, rawScore: 0, pendingReviewCount: 2 })).toEqual({
			title: "Ready for review",
			detail: "Your teacher will review your answers.",
		});
		expect(completionSummary({ totalScored: 3, rawScore: 3, pendingReviewCount: 0 }).title).toBe("Clean sweep");
		expect(completionSummary({ totalScored: 3, rawScore: 1, pendingReviewCount: 2 })).toEqual({
			title: "Round complete",
			detail: "1 of 3 correct · 2 awaiting review",
		});
	});

	test("property: credit totals stay within [0, scorable count] and raw score within [0, count]", () => {
		const types: QuizQuestion["type"][] = ["multiple_choice", "multi_select", "true_false", "dropdown", "slider"];
		const questionArb = fc.record({
			type: fc.constantFrom(...types),
			correct: fc.string({ maxLength: 6 }),
			answer: fc.string({ maxLength: 6 }),
		});
		fc.assert(
			fc.property(fc.array(questionArb, { maxLength: 10 }), (specs) => {
				const scorable = specs.map((spec, i) =>
					q({ id: `q${i}`, type: spec.type, correctAnswer: spec.correct, correctAnswers: [spec.correct, "z"], options: [spec.correct, "z"] }),
				);
				const answers = Object.fromEntries(specs.map((spec, i) => [`q${i}`, spec.answer]));
				const summary = summarizeQuizScores(scorable, answers);
				expect(summary.partialCreditPoints).toBeGreaterThanOrEqual(0);
				expect(summary.partialCreditPoints).toBeLessThanOrEqual(scorable.length);
				expect(summary.rawScore).toBeGreaterThanOrEqual(0);
				expect(summary.rawScore).toBeLessThanOrEqual(scorable.length);
				expect(summary.percent).toBeGreaterThanOrEqual(0);
				expect(summary.percent).toBeLessThanOrEqual(100);
			}),
		);
	});
});
