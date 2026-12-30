/**
 * What a finished quiz card shows: its score, what still waits for the teacher,
 * and the summary line. Answers are graded by the shared contract.
 */
import { quizCardCredit } from "@keating/learner-contracts";
import type { QuizQuestion } from "../../keating/core";

/** 1 for right, 0 for not, undefined while only the teacher can decide. */
export const questionCredit: (question: QuizQuestion, answer: string) => number | undefined = quizCardCredit;

/** Free text, for which the reference answer is one good answer of many. */
export function isOpenEnded(q: QuizQuestion): boolean {
	return q.type === "short_answer" || q.type === "transfer" || (q.type === "fill_in" && !q.blanks?.length);
}

export interface QuizScoreSummary {
	/** Credit per question id that could be graded. */
	partialCredits: Record<string, number>;
	/** The questions only the teacher can grade. */
	pendingIds: string[];
	/** Number of graded questions answered correctly. */
	rawScore: number;
	/** Sum of the credits; within [0, graded questions]. */
	partialCreditPoints: number;
	/** Rounded percentage of the graded questions; 0 when nothing could be graded. */
	percent: number;
}

/** Scores the questions that have one right answer, and lists the rest. */
export function summarizeQuizScores(questions: QuizQuestion[], answers: Record<string, string>): QuizScoreSummary {
	const partialCredits: Record<string, number> = {};
	const pendingIds: string[] = [];
	for (const question of questions) {
		const credit = questionCredit(question, answers[question.id] || "");
		if (credit === undefined) pendingIds.push(question.id);
		else partialCredits[question.id] = credit;
	}
	const credits = Object.values(partialCredits);
	const rawScore = credits.filter((credit) => credit === 1).length;
	return {
		partialCredits,
		pendingIds,
		rawScore,
		partialCreditPoints: credits.reduce((sum, credit) => sum + credit, 0),
		percent: credits.length > 0 ? Math.round((rawScore / credits.length) * 100) : 0,
	};
}

/** How many of the questions have a non-blank answer. */
export function countAnswered(questions: QuizQuestion[], answers: Record<string, string>): number {
	return questions.filter((question) => (answers[question.id] || "").trim().length > 0).length;
}

/** Headline and detail text for the completion mark. */
export function completionSummary(input: {
	totalScored: number;
	rawScore: number;
	pendingReviewCount: number;
}): { title: string; detail: string } {
	const { totalScored, rawScore, pendingReviewCount } = input;
	return {
		title: totalScored === 0 ? "Ready for review" : rawScore === totalScored ? "Clean sweep" : "Round complete",
		detail: totalScored > 0
			? `${rawScore} of ${totalScored} correct${pendingReviewCount ? ` · ${pendingReviewCount} awaiting review` : ""}`
			: "Your teacher will review your answers.",
	};
}
