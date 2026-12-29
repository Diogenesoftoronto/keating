/**
 * What graded work says about the learner. The profile, the benchmark and the
 * training export all read it here, so they cannot score one quiz differently.
 */
import { verdictCredit, type MathProblem, type MathVerification } from "@keating/learner-contracts";
import type { QuizQuestionGrade } from "./core";

// The mobile app shares this module through core.ts, so it must not import the web stores, not even their types.
export interface QuizResultRecord {
	mathVerification?: Record<string, MathVerification & { verifier: string; problem: MathProblem }>;
	id: string;
	topic: string;
	createdAt: number;
	score: number;
	partialCreditPoints?: number;
	totalQuestions: number;
	answers?: Record<string, string>;
	partialCredits?: Record<string, number>;
	timing?: {
		totalMs: number;
		perQuestionMs: Record<string, number>;
	};
	flaggedQuestionIds?: string[];
	timedOutQuestionIds?: string[];
	examTimedOut?: boolean;
	pendingGradeQuestionIds?: string[];
	openEndedGrades?: QuizQuestionGrade[];
	sessionId?: string;
}

export type QuizEvidence = Pick<QuizResultRecord, "score" | "totalQuestions"> & Partial<QuizResultRecord>;

/** The parts of a saved question check that make up a graded card. */
interface CardAnswer {
	id: string;
	topic: string;
	createdAt: number;
	sessionId?: string;
	score?: number;
	source?: { documentId: string; nodeId: string };
}

/**
 * Credit from 0 to 1 over the questions graded so far. `totalQuestions` counts the ones scored
 * from the key; an open answer joins once the teacher has graded it. Undefined while nothing is
 * graded, and for numbers no quiz can produce: neither is a score of zero.
 */
export function quizEvidenceScore(quiz: QuizEvidence): number | undefined {
	const grades = (quiz.openEndedGrades ?? []).filter((grade) => !Object.hasOwn(quiz.mathVerification ?? {}, grade.questionId));
	const graded = quiz.totalQuestions + grades.length;
	const keyed = [quiz.partialCreditPoints, quiz.score]
		.find((points) => typeof points === "number" && points >= 0 && points <= quiz.totalQuestions + 1e-6);
	if (keyed === undefined || !Number.isFinite(graded) || graded <= 0) return undefined;
	return Math.min(1, (keyed + grades.reduce((sum, grade) => sum + verdictCredit(grade.verdict), 0)) / graded);
}

/** Answers given on lesson cards as finished quizzes, one per submission. Answers without a grade are left out. */
export function answeredCards(checks: readonly CardAnswer[]): QuizResultRecord[] {
	const submissions = new Map<string, QuizResultRecord>();
	for (const check of checks) {
		if (typeof check.score !== "number" || !Number.isFinite(check.score)) continue;
		const id = check.source ? `${check.source.documentId}:${check.source.nodeId}:${check.createdAt}` : check.id;
		const submission = submissions.get(id);
		if (submission) {
			submission.score += check.score;
			submission.totalQuestions += 1;
		} else {
			submissions.set(id, { id, topic: check.topic, createdAt: check.createdAt, sessionId: check.sessionId, score: check.score, totalQuestions: 1 });
		}
	}
	return [...submissions.values()];
}
