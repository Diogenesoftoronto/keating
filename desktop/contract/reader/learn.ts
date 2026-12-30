/**
 * What a learner did in the course and in practice: judged by the web app's rules, written into its record, and told
 * in its words. `records` is what the rest of Keating reads, which the app adds to the learner's history.
 */
import { gradeQuestionResponse } from "../../../packages/learner-contracts/src/objective-quiz.js";
import type { UiQuestionGroupResponse } from "../../../packages/learner-contracts/src/ui.js";
import { type CheckedActivity, type CheckpointSet, type CodeActivity, type CodebaseCourse, type CodebaseQuestion, type CourseUnit, type RepoIdentity } from "../../../shared/codebase/index.js";
import { recallOpensAt, type EvidenceKind, type Help } from "../../../shared/evidence.js";
import { answerText, answerWords, creditFor, NOT_KNOWN, promptOf, type Answer } from "../../../web/src/keating/codebase/course-answers.js";
import {
	askedNow, emptyCourse, evidenceNow, NO_HELP, resultOf, unitStanding, withActivity, withFinish, withPlace, withSittingAnswer, withSittingBegun, withSittingHelped, type CourseRecord, type Sitting,
} from "../../../web/src/keating/codebase/course-progress.js";
import { withAnswer, withStopRead, type CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { repositoryTopic } from "../../../web/src/keating/codebase/topic.js";
import type { Study } from "./desk.js";
import { taughtBy } from "./taught.js";
import { toldOfBoard, toldOfQuestion, toldOfTrace, type Told } from "./tasks.js";

/** What the app sends. A question of practice is `{question}`; everything in the course has a word of its own. */
export type CourseDeed =
	| { did: "place"; lesson: string; step: string }
	/** Begins the checkpoint of a unit. */
	| { did: "begin"; unit: string }
	/** Answers a step. Without an answer the learner did not know. A trace is answered with its choices, "" for one not known. */
	| { did: "answer"; step: string; answer?: Answer; choices?: string[]; help?: Help }
	/** Compared what they wrote with the points of an explanation. `judged` is the credit that a model gave. */
	| { did: "explain"; step: string; words: string; covered: number; judged?: number; help?: Help }
	/** Read or looked at it. */
	| { did: "read"; step: string }
	/** Something else that has its own credit: a function that was filled in, or files of a change. */
	| { did: "work"; step: string; credit: number; words: string; question?: string; help?: Help }
	/** Answers the question that a checkpoint asks. `words` are what was said to the ones before it. */
	| { did: "check"; unit: string; id: string; answer?: Answer; words?: Record<string, string> };

/** One answer for the learner's history, as the web app's `recordQuestionCheck` takes it. */
export interface CheckRecord { topic: string; question: string; answer: string; score?: number; grading: "auto" | "model" | "pending"; assisted?: true }
/** One result, as `saveQuizResult` takes it. */
export interface QuizRecord { topic: string; score: number; partialCreditPoints: number; totalQuestions: number; answers: Record<string, string>; partialCredits: Record<string, number>; timing: { totalMs: number; perQuestionMs: Record<string, number> } }

export interface Learnt {
	/** Absent when nothing changed. */
	progress?: CodebaseProgress;
	told?: Told;
	records?: { check?: CheckRecord; quiz?: QuizRecord };
	/** The answer to a checkpoint: what was said, and whether that was the last one. */
	words?: string;
	ended?: boolean;
	/** The whole course was finished just now. */
	finished?: true;
}

const topicOf = (repo: RepoIdentity) => repositoryTopic(repo);

function checkOf(repo: RepoIdentity, { question, answer, credit, by = "auto", helped }: { question: string; answer: string; credit?: number; by?: "auto" | "model"; helped: boolean }): CheckRecord {
	return { topic: topicOf(repo), question, answer, ...(credit === undefined ? { grading: "pending" } : { score: credit, grading: by }), ...(helped ? { assisted: true } : {}) };
}

/** A checkpoint is one result. One where something was looked up shows how they work, not what they know, so it is left out. */
function quizOf(repo: RepoIdentity, set: CheckpointSet, sitting: Sitting, words: Readonly<Record<string, string>>): QuizRecord | undefined {
	if (sitting.helped || sitting.endedAt === undefined) return undefined;
	const { credit, asked } = resultOf(sitting);
	const [answers, partialCredits]: [Record<string, string>, Record<string, number>] = [{}, {}];
	for (const activity of set.activities) {
		const prompt = promptOf(activity);
		let question = prompt;
		for (let copy = 2; Object.hasOwn(partialCredits, question); copy += 1) question = `${prompt} (${copy})`;
		if (words[activity.id] !== undefined) answers[question] = words[activity.id]!;
		partialCredits[question] = sitting.credits[activity.id] ?? 0;
	}
	return { topic: topicOf(repo), score: Object.values(sitting.credits).filter((one) => one >= 1).length, partialCreditPoints: credit, totalQuestions: asked, answers, partialCredits, timing: { totalMs: sitting.endedAt - sitting.at, perQuestionMs: {} } };
}

/** One question of the bank, answered in a lesson or in practice: judged, scheduled, and told with the lines that settle it. */
export async function answerQuestion(study: Study, before: CodebaseProgress, one: CodebaseQuestion, response: UiQuestionGroupResponse | undefined, help: Help, now: number): Promise<Learnt & { credit: number; helped: boolean }> {
	const credit = response ? gradeQuestionResponse(one.question, response) ?? 0 : 0;
	const last = before.questions[one.id]?.answeredAt;
	const why = last !== undefined && now < recallOpensAt(last) ? "You saw the answer not long ago" : help.materialVisible ? "The code, the tutor or the answer was in view" : help.hintShown ? "You opened the hint" : undefined;
	const helped = why !== undefined;
	return {
		progress: withAnswer(before, one, credit, now, helped), credit, helped,
		told: await toldOfQuestion(study, one, { ...(response ? { answer: { kind: "question", response } } : {}), credit, skipped: !response, helped: why, now }),
		records: { check: checkOf(study.codebase.repo, { question: one.question.prompt, answer: response ? answerText(one.question, response) : NOT_KNOWN, credit, helped }) },
	};
}

const changed = (course: CodebaseCourse, before: CodebaseProgress, change: (record: CourseRecord) => CourseRecord, now: number): CodebaseProgress => {
	const record = before.course ?? emptyCourse(now);
	const after = change(record);
	return after === record ? before : { ...before, studiedAt: now, course: withFinish(after, course, now) };
};

const found = (course: CodebaseCourse, step: string): { unit: CourseUnit; activity: CodeActivity } => {
	for (const unit of course.units) for (const lesson of unit.lessons) for (const activity of lesson.activities) if (activity.id === step) return { unit, activity };
	throw new Error("This step is not in the course any more.");
};
const unitCalled = (course: CodebaseCourse, id: string): CourseUnit => {
	const unit = course.units.find((one) => one.id === id);
	if (!unit) throw new Error("This unit is not in the course any more.");
	return unit;
};
const isBoard = (activity: CodeActivity): activity is Exclude<CheckedActivity, { kind: "question" }> => activity.kind === "arrange" || activity.kind === "wire" || activity.kind === "impact";

export async function learn(study: Study, before: CodebaseProgress, deed: CourseDeed, now: number): Promise<Learnt> {
	const { course } = await taughtBy(study);
	const { repo } = study.codebase;
	const change = (next: (record: CourseRecord) => CourseRecord, from = before) => changed(course, from, next, now);
	const only = (progress: CodebaseProgress): Learnt => (progress === before ? {} : { progress });
	const isFinish = (progress: CodebaseProgress) => before.course?.finishedAt === undefined && progress.course?.finishedAt !== undefined ? { finished: true as const } : {};
	switch (deed.did) {
		case "place": return only(change((record) => withPlace(record, deed.lesson, deed.step)));
		case "begin": {
			const unit = unitCalled(course, deed.unit);
			const { next: { set, purpose, from } } = unitStanding(before.course, unit);
			return from > now ? {} : only(change((record) => withSittingBegun(record, unit, set, purpose, now)));
		}
		case "read": {
			const { activity } = found(course, deed.step);
			const progress = change((record) => withActivity(record, activity.id, "exposure", undefined, now));
			return only(activity.kind === "read" && activity.stopId ? withStopRead(progress, activity.stopId, now) : progress);
		}
		case "check": {
			const unit = unitCalled(course, deed.unit);
			const open = unitStanding(before.course, unit).open;
			const asked = open && askedNow({ unit, open });
			const activity = asked?.set.activities[asked.position];
			// Another window answered it in the meantime, or an update took it away.
			if (!open || !asked || activity?.id !== deed.id) return {};
			const credit = deed.answer ? creditFor(activity, deed.answer) : 0;
			const words = answerWords(activity, deed.answer);
			const answered = activity.kind === "question" ? withAnswer(before, activity.question, credit, now, open.helped === true) : before;
			const progress = change((record) => withSittingAnswer(record, unit, activity.id, credit, now), answered);
			const sitting = progress.course!.sittings[unit.id]!.find((one) => one.at === open.at && one.endedAt !== undefined);
			const quiz = sitting && quizOf(repo, asked.set, sitting, { ...deed.words, [activity.id]: words });
			return { progress, words, ended: sitting !== undefined, ...(quiz ? { records: { quiz } } : {}), ...isFinish(progress) };
		}
		default:
	}
	const { unit, activity } = found(course, deed.step);
	const last = before.course?.activities[activity.id];
	const help = deed.help ?? NO_HELP;
	const settle = (credit: number, kind: EvidenceKind, from = before) => change((record) => withActivity(record, activity.id, kind, credit, now), from);
	if (deed.did === "explain") {
		if (activity.kind !== "explain") throw new Error("This step asks for no explanation.");
		const credit = Math.min(1, Math.max(0, deed.judged ?? deed.covered / activity.points.length));
		// What a learner thinks of their own answer is worth having and proves nothing, so it counts as help at most.
		const kind = deed.judged === undefined ? "assisted" : evidenceNow(unit, last, help, now);
		return { progress: settle(credit, kind), records: { check: checkOf(repo, { question: promptOf(activity), answer: deed.words.trim() || NOT_KNOWN, helped: kind === "assisted", ...(deed.judged === undefined ? {} : { credit, by: "model" }) }) } };
	}
	const kind = evidenceNow(unit, last, help, now);
	if (deed.did === "work") {
		const credit = Math.min(1, Math.max(0, deed.credit));
		return { progress: settle(credit, kind), records: { check: checkOf(repo, { question: deed.question ?? promptOf(activity), answer: deed.words, credit, helped: kind === "assisted" }) } };
	}
	if (activity.kind === "question") {
		const response = deed.answer?.kind === "question" ? deed.answer.response : undefined;
		const { credit, helped, progress, ...rest } = await answerQuestion(study, before, activity.question, response, help, now);
		return { ...rest, progress: settle(credit, evidenceNow(unit, last, { hintShown: false, materialVisible: helped }, now), progress) };
	}
	if (activity.kind === "trace") {
		const choices = deed.choices ?? [];
		const credit = activity.steps.filter((step, at) => choices[at] === step.answer).length / activity.steps.length;
		const words = activity.steps.map((step, at) => step.choices.find(({ id }) => id === choices[at])?.label ?? NOT_KNOWN).join(" → ");
		return { progress: settle(credit, kind), told: toldOfTrace(study, activity, { credit, counts: kind, now }), records: { check: checkOf(repo, { question: promptOf(activity), answer: words, credit, helped: kind === "assisted" }) } };
	}
	if (!isBoard(activity)) throw new Error("This step has no answer.");
	const credit = deed.answer ? creditFor(activity, deed.answer) : 0;
	return {
		progress: settle(credit, kind), told: await toldOfBoard(study, activity, { answer: deed.answer, credit, skipped: !deed.answer, counts: kind, now }),
		records: { check: checkOf(repo, { question: promptOf(activity), answer: deed.answer ? answerWords(activity, deed.answer) : NOT_KNOWN, credit, helped: kind === "assisted" }) },
	};
}

/** Something that explains the code came into view while a checkpoint was open. It is practice from then on. */
export async function lookedUp(study: Study, before: CodebaseProgress, now: number): Promise<Learnt> {
	const { course } = await taughtBy(study);
	const progress = changed(course, before, (record) => course.units.filter((unit) => unitStanding(record, unit).open).reduce(withSittingHelped, record), now);
	return progress === before ? {} : { progress };
}
