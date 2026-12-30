/**
 * The operations a learner performs on a self-paced course. The pages call
 * these; they hold every rule about status, logging and evidence so the UI
 * cannot record something the contract does not allow.
 */
import { gradeQuestionResponse, responseHasAnswer, type UiDocumentNode, type UiQuestionGroupResponse } from "@keating/learner-contracts";
import { recallOpensAt, type Help } from "../../../../shared/evidence";
import { answerText } from "../codebase/grade";
import type { Complete, OpenSource } from "./agent";
import {
	COURSE_LIMITS,
	CourseValidationError,
	courseProgress,
	createCourse,
	evidenceKindFor,
	reviseCourse,
	type ActivityMaterial,
	type BankEntry,
	type CourseActivity,
	type CourseDraftInput,
	type CourseEvidence,
	type CourseSource,
	type MaterialQuestion,
	type SelfPacedCourse,
	type Verdict,
} from "./contract";
import { enqueueCoursePreparation } from "./jobs";
import { creditOf, readAnswer, remember, type Remember, type Reviewer } from "./marking";
import { isKeyed, verdictOf, type Outcome } from "./questions";
import type { SelfPacedStore } from "./store";

const newId = (prefix: string, now: number) => `${prefix}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Asks the tutor for a plan and saves it as a draft. Nothing is prepared until the learner approves it. */
export async function proposeCourse(
	store: SelfPacedStore,
	input: { source: CourseSource; goal: string; background: string },
	complete: Complete,
	options: { now?: number; signal?: AbortSignal; open?: OpenSource } = {},
): Promise<SelfPacedCourse> {
	const now = options.now ?? Date.now();
	const { draft, tokens } = await (await import("./agent")).draftCoursePlan(input, complete, { ...options, now });
	const course = createCourse(draft, input.source, { id: newId("course", now), now, by: "agent" });
	// Drafting the plan is the first spend against the course's budget.
	const saved = { ...course, budget: { ...course.budget, usedTokens: tokens } };
	await store.putCourse(saved);
	return saved;
}

/** The learner approves the plan: the course becomes active and its materials are queued. */
export async function startCourse(store: SelfPacedStore, courseId: string, now = Date.now()): Promise<SelfPacedCourse> {
	const course = await store.getCourse(courseId);
	if (!course) throw new CourseValidationError("That course no longer exists on this device.");
	if (course.status !== "draft") return course;
	const active = reviseCourse(course, { status: "active" }, { by: "learner", summary: "Plan approved. Preparation started.", now });
	await store.putCourse(active);
	await enqueueCoursePreparation(store, active, now);
	return active;
}

/** Any learner edit to the plan. Changed activities get fresh materials; untouched ones keep theirs. */
export async function editCoursePlan(
	store: SelfPacedStore,
	courseId: string,
	patch: Pick<CourseDraftInput, "title" | "promise" | "activities">,
	summary: string,
	now = Date.now(),
): Promise<SelfPacedCourse> {
	const course = await store.getCourse(courseId);
	if (!course) throw new CourseValidationError("That course no longer exists on this device.");
	const next = reviseCourse(course, {
		...(patch.title !== undefined ? { title: patch.title as string } : {}),
		...(patch.promise !== undefined ? { promise: patch.promise as string } : {}),
		...(patch.activities !== undefined ? { activities: patch.activities as SelfPacedCourse["activities"] } : {}),
	}, { by: "learner", summary, now });
	await store.putCourse(next);
	await enqueueCoursePreparation(store, next, now);
	return next;
}

/** "I already know this." Recorded as a skip in the plan, never as evidence of learning. */
export async function setActivitySkipped(store: SelfPacedStore, courseId: string, activityId: string, skipped: boolean, now = Date.now()): Promise<SelfPacedCourse> {
	const course = await store.getCourse(courseId);
	if (!course) throw new CourseValidationError("That course no longer exists on this device.");
	const target = course.activities.find((activity) => activity.id === activityId);
	if (!target) throw new CourseValidationError("That activity is no longer in the plan.");
	const activities = course.activities.map((activity) => {
		if (activity.id !== activityId) return activity;
		const { skipped: _previous, ...rest } = activity;
		return skipped ? { ...rest, skipped: { at: now } } : rest;
	});
	return editCoursePlan(store, courseId, { activities }, skipped ? `Skipped “${target.title}” as already known.` : `Brought back “${target.title}”.`, now);
}

export async function raiseCourseBudget(store: SelfPacedStore, courseId: string, extraTokens: number, now = Date.now()): Promise<SelfPacedCourse> {
	const course = await store.getCourse(courseId);
	if (!course) throw new CourseValidationError("That course no longer exists on this device.");
	const next = reviseCourse(course, { budget: { ...course.budget, maxTokens: course.budget.maxTokens + Math.max(0, Math.round(extraTokens)) } },
		{ by: "learner", summary: `Raised the preparation limit by ${Math.round(extraTokens).toLocaleString()} tokens.`, now });
	await store.putCourse(next);
	return next;
}

/**
 * The explanation of an activity was read. This is exposure, and is recorded as
 * nothing more. For an activity that asks what the learner remembers or can do
 * alone, it also says that they saw the notes.
 */
export async function recordRead(store: SelfPacedStore, courseId: string, activityId: string, now = Date.now()): Promise<CourseEvidence> {
	const evidence: CourseEvidence = { id: newId("ev", now), courseId, activityId, kind: "exposure", at: now };
	await store.addEvidence(evidence);
	await finishIfComplete(store, courseId, now);
	return evidence;
}

/** Whether something was on screen so lately that giving it back shows nothing about memory. */
const isFresh = (at: number, now: number): boolean => now < recallOpensAt(at);

/** Whether the notes of one of these activities were seen a short while ago. */
export const sawNotes = (activityIds: ReadonlySet<string>, evidence: readonly CourseEvidence[], now: number): boolean =>
	evidence.some((item) => activityIds.has(item.activityId) && item.kind === "exposure" && !item.questionId && isFresh(item.at, now));

/** An activity and everything it builds on. */
function upTo({ activities }: SelfPacedCourse, { id }: CourseActivity): Set<string> {
	const ids = new Set([id]);
	// A set goes on to what is added while it is walked.
	for (const one of ids) for (const before of activities.find((other) => other.id === one)?.dependsOn ?? []) ids.add(before);
	return ids;
}

/**
 * Whether notes were seen so lately that an answer from memory is not one: its
 * own, or for recall those of the work it goes back to. Practice may be done
 * right after reading.
 */
export const hasFreshNotes = (course: SelfPacedCourse, activity: CourseActivity, evidence: readonly CourseEvidence[], now: number): boolean =>
	(activity.kind === "recall" || activity.kind === "transfer") && sawNotes(activity.kind === "recall" ? upTo(course, activity) : new Set([activity.id]), evidence, now);

/** Whether a question was answered, and its answer shown, so lately that answering it again says little. */
export const isAnswerFresh = (questionId: string, evidence: readonly CourseEvidence[], now: number): boolean => evidence.some((item) => item.questionId === questionId && isFresh(item.at, now));

export interface AnswerInput {
	courseId: string;
	activityId: string;
	help: Help;
}

export interface AnswerOptions {
	now?: number;
	signal?: AbortSignal;
	/** The answer is on this device. What comes after may still fail. */
	onSaved?: () => void;
	/** Reads an answer in words. */
	review?: Reviewer;
	/** Adds the answer to what Keating knows about the learner. */
	remember?: Remember;
}

/** The activity an answer is for, as long as it is open. */
async function openActivity(store: SelfPacedStore, { courseId, activityId }: AnswerInput, now: number) {
	const course = await store.getCourse(courseId);
	const activity = course?.activities.find((candidate) => candidate.id === activityId);
	if (!course || !activity) throw new CourseValidationError("That activity is no longer part of this course.");
	const evidence = await store.listEvidence(course.id);
	const state = courseProgress(course, evidence, now).find((item) => item.activity.id === activity.id)?.state;
	if (state === "locked" || state === "waiting") throw new CourseValidationError("This activity is not open yet.");
	return { course, activity, evidence };
}

/** What Keating knows about the learner is a second home: an answer that does not get there is still in the course. */
async function pass(course: SelfPacedCourse, evidence: CourseEvidence, credit: number | undefined, options: AnswerOptions, about?: BankEntry): Promise<void> {
	await (options.remember ?? remember)(course, evidence, credit, about).catch(() => undefined);
}

/**
 * Saves an answer, then settles it: at once when the question has a key, else
 * by the judge. It is stored before the judge is asked, so a reading that fails
 * or is interrupted never loses it.
 */
export async function submitAnswer(store: SelfPacedStore, input: AnswerInput & { response: UiQuestionGroupResponse }, material: ActivityMaterial, options: AnswerOptions = {}): Promise<CourseEvidence> {
	const now = options.now ?? Date.now();
	const response = input.response.type === "text" ? { ...input.response, answer: input.response.answer.trim().slice(0, COURSE_LIMITS.answer) } : input.response;
	const question = material.questions.find((candidate) => candidate.id === response.questionId);
	if (!question) throw new CourseValidationError("That question is no longer part of this course.");
	if (!responseHasAnswer(response)) throw new CourseValidationError("Write an answer first.");
	const { course, activity, evidence } = await openActivity(store, input, now);
	const help = { ...input.help, materialVisible: input.help.materialVisible || hasFreshNotes(course, activity, evidence, now) || isAnswerFresh(question.id, evidence, now) };
	const credit = isKeyed(question) ? gradeQuestionResponse(question, response) : undefined;
	const saved: CourseEvidence = {
		id: newId("ev", now), courseId: course.id, activityId: activity.id, kind: evidenceKindFor(activity.kind, help), at: now,
		questionId: question.id, prompt: question.prompt, answer: answerText(question, response), response, help,
		...(credit === undefined ? {} : { verdict: verdictOf(credit), by: "key" as const }),
	};
	await store.addEvidence(saved);
	options.onSaved?.();
	await pass(course, saved, credit, options, question.about);
	if (credit === undefined) return reviewAnswer(store, saved, question, options);
	await finishIfComplete(store, course.id, now);
	return saved;
}

/** Has the judge read an answer that is already saved. It can be asked again after it failed, and nobody has to type the answer twice. */
export async function reviewAnswer(store: SelfPacedStore, evidence: CourseEvidence, question: MaterialQuestion, options: AnswerOptions = {}): Promise<CourseEvidence> {
	const judgement = await (options.review ?? readAnswer)({ id: evidence.id, question: question.prompt, learnerAnswer: evidence.answer ?? "", ...(question.rubric ? { rubric: question.rubric } : {}) }, options.signal);
	if (!judgement) return evidence;
	const credit = creditOf(judgement);
	return settle(store, { ...evidence, prompt: question.prompt, judgement, ...(credit === undefined ? {} : { verdict: verdictOf(credit), by: "model" as const }) }, credit, options);
}

/**
 * The learner held an answer against what a good one contains. Their own
 * opinion of it is worth having and proves nothing, so it is help at most.
 */
export function compareAnswer(store: SelfPacedStore, evidence: CourseEvidence, verdict: Verdict, options: AnswerOptions = {}): Promise<CourseEvidence> {
	return settle(store, { ...evidence, verdict, by: "learner", kind: evidence.kind === "exposure" ? "exposure" : "assisted" }, undefined, options);
}

async function settle(store: SelfPacedStore, evidence: CourseEvidence, credit: number | undefined, options: AnswerOptions): Promise<CourseEvidence> {
	await store.addEvidence(evidence);
	const course = await store.getCourse(evidence.courseId);
	if (course) await pass(course, evidence, credit, options);
	await finishIfComplete(store, evidence.courseId, options.now ?? Date.now());
	return evidence;
}

/** Exercises that say whether the work is right and never how it is done, so the next attempt is as good as the first. */
const KEEPS_ITS_ANSWER: ReadonlySet<UiDocumentNode["type"]> = new Set(["coding-challenge", "lab"]);

/** Records what was done with an exercise. One with tests or a key settles itself; anything else is kept as work. */
export async function recordOutcome(store: SelfPacedStore, input: AnswerInput & { outcome: Outcome }, node: UiDocumentNode, options: AnswerOptions = {}): Promise<CourseEvidence> {
	const now = options.now ?? Date.now();
	const { course, activity, evidence } = await openActivity(store, input, now);
	const { answer, credit } = input.outcome;
	const help = { ...input.help, materialVisible: input.help.materialVisible || hasFreshNotes(course, activity, evidence, now) || (!KEEPS_ITS_ANSWER.has(node.type) && isAnswerFresh(node.id, evidence, now)) };
	const saved: CourseEvidence = {
		id: newId("ev", now), courseId: course.id, activityId: activity.id, kind: evidenceKindFor(activity.kind, help), at: now, questionId: node.id,
		prompt: "title" in node && node.title ? node.title : activity.title, answer: answer.slice(0, COURSE_LIMITS.answer), help,
		...(credit === undefined ? {} : { verdict: verdictOf(credit), by: "key" as const }),
	};
	await store.addEvidence(saved);
	options.onSaved?.();
	await pass(course, saved, credit, options);
	await finishIfComplete(store, course.id, now);
	return saved;
}

async function finishIfComplete(store: SelfPacedStore, courseId: string, now: number): Promise<void> {
	const course = await store.getCourse(courseId);
	if (!course || course.status !== "active") return;
	const progress = courseProgress(course, await store.listEvidence(courseId), now);
	if (progress.length && progress[progress.length - 1]!.state === "done") {
		await store.putCourse(reviseCourse(course, { status: "completed" }, { by: "learner", summary: "Final task completed.", now }));
	}
}
