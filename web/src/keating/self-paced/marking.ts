/**
 * What settles an answer in words, and where answers are kept.
 *
 * The judge that reads open answers everywhere else in Keating reads these too.
 * It only gives a grade when it was measured for that on this device; what it
 * says otherwise is an estimate, and is shown as one.
 */
import type { OpenResponseGradeInput } from "@keating/learner-contracts";
import { keatingStorage } from "../../hooks/keating-storage";
import { reviewBrowserQuestionChecks, type BrowserQuestionJudgement } from "../judgement/browser-grading";
import { createWebJudgementRuntime } from "../judgement/runtime";
import type { QuestionCheckRecord } from "../storage";
import type { BankEntry, CourseEvidence, SelfPacedCourse } from "./contract";

/** Reads an answer. Undefined when there is nobody to read it. */
export type Reviewer = (input: OpenResponseGradeInput, signal?: AbortSignal) => Promise<BrowserQuestionJudgement | undefined>;

/** The judge chosen in Settings. Undefined when none is, or it gave no answer. */
export const readAnswer: Reviewer = async (input, signal) => {
	const runtime = createWebJudgementRuntime();
	if (runtime.settings.backend === "off") return undefined;
	const [review] = await reviewBrowserQuestionChecks([input], runtime, signal);
	signal?.throwIfAborted();
	return review?.evidenceKind === "unavailable" ? undefined : review;
};

/** Credit from 0 to 1, only from a judge that was measured for this. An estimate gives none. */
export const creditOf = ({ final }: BrowserQuestionJudgement): number | undefined => final.grading === "pending" ? undefined : final.credit ?? undefined;

/** An answer as the learner's history keeps it. */
export function checkOf(evidence: CourseEvidence, topic: string, credit?: number): QuestionCheckRecord {
	const { id, at, prompt = "", answer = "", kind, by, judgement } = evidence;
	return {
		id, topic, question: prompt, answer, createdAt: at,
		...(credit === undefined ? { grading: "pending" as const } : { grading: by === "model" ? "model" as const : "auto" as const, score: credit }),
		...(judgement ? { judgement } : {}),
		...(kind === "assisted" || kind === "exposure" ? { assisted: true as const } : {}),
	};
}

export type Remember = (course: SelfPacedCourse, evidence: CourseEvidence, credit: number | undefined, about?: BankEntry) => Promise<void>;

/**
 * Adds an answer to what Keating knows about the learner, where their profile,
 * their reviews and the tutor read it. The same answer settled later takes its
 * own place. One to a question about a repository is known there as well.
 */
export const remember: Remember = async (course, evidence, credit, about) => {
	const { title, repository } = course.source;
	await keatingStorage.recordQuestionCheck(checkOf(evidence, repository?.topic ?? title, credit));
	if (repository && about && credit !== undefined) await (await import("./repository")).answered(repository.key, about, credit, evidence);
};
