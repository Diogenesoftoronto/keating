/**
 * The pages of the course, as an app draws them: what stands on them in words, and where each thing leads. The rules
 * are those of the web app (`course-progress.ts`), and so are its words.
 */
import { lessonOfStop, studyTime, type CodeActivity, type CodebaseCourse, type CourseLesson, type CourseReason, type CourseUnit } from "../../../shared/codebase/index.js";
import { ago, plural } from "../../../web/src/components/codebase/labels.js";
import { afterLesson, endWords, HOW_IT_DECIDES, LOOKED_UP, panelWords, resultWords } from "../../../web/src/components/codebase/course/check-words.js";
import { nextWords } from "../../../web/src/components/codebase/course/next-words.js";
import type { CourseTarget } from "../../../web/src/components/codebase/course/study.js";
import { isUntouched, outcomeWords, stepKind, stepSubject, unitWords } from "../../../web/src/components/codebase/course/words.js";
import { promptOf, rightAnswer } from "../../../web/src/keating/codebase/course-answers.js";
import { courseSight, LESSON_END, placeIn, type CoursePlace } from "../../../web/src/keating/codebase/course-place.js";
import { askedNow, courseStanding, emptyCourse, isRested, type ActivityRecord, type CourseRecord, type CourseStanding, type Sitting, type UnitStanding } from "../../../web/src/keating/codebase/course-progress.js";
import type { CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { codeAt, placeAt, spans, type Action, type Block, type Row } from "./blocks.js";
import type { Study } from "./desk.js";
import { courseAt, linesOf, targetIn, taughtBy, wrote, type Taught } from "./taught.js";
import { courseVerdict, solution, taskOf, toldOfBoard, toldOfQuestion, toldOfTrace, type Task, type Told } from "./tasks.js";

/** What a step came to: `read`, done with `help`, `alone`, or `missed`. Absent when it was not done. */
export interface Mark { result?: "read" | "help" | "alone" | "missed"; words?: string; now?: true }
export interface RailRow { level: 0 | 1 | 2; md: string; note?: string; go: string; n?: string; mark?: Mark; isHere?: true; isDone?: true }
interface Onward { label: string; go: string }
interface Up { md: string; go: string }
export interface Panel { title: string; text: string; label?: string; begin?: string; go?: string; revisit: Row[]; aside?: string }

export type CoursePage =
	| { t: "overview"; eyebrow: string; title: string; lede: string; next?: { eyebrow: string; title: string; text: string; label?: string; go?: string }; units: UnitRow[]; how: string[]; left?: { title: string; rows: Row[] } }
	| { t: "unit"; name: string; eyebrow: string; title: string; lede: string; lessons: LessonRow[]; panel: Panel }
	| { t: "check"; up: Up; lede: string; panel: Panel; last?: string }
	| { t: "asked"; id: string; unit: string; eyebrow: string; where: string; marks: Mark[]; warning?: string; brief?: string; task: Task; label: string }
	| { t: "results"; up: Up; title: string; text: string; rows: Array<{ id: string; result: "right" | "wrong"; word: string; md: string; isOpen?: true; told: Told }>; gone?: string; after: { md: string; actions: Action[] } }
	| { t: "step"; id: string; lesson: string; kind: string; up: Up; where: string; marks: Mark[]; intro?: { title: string; aim: string; reason?: Reason }; brief?: string; task: Task; next: Onward; back?: string; rested?: string; before?: Told; done?: true }
	| { t: "end"; up: Up; where: string; marks: Mark[]; title: string; text: string; rows: Array<{ kind: string; md?: string; go: string; mark: Mark; outcome: string }>; after: { md: string; label: string; go: string } };
interface UnitRow { n: number; title: string; name: string; outcome: string; note: string; go: string; check?: string; isDone?: true }
interface LessonRow { title: string; aim: string; reason?: string; note: string; go: string; marks: Mark[]; isDone?: true }
interface Reason { md: string; go?: string; label: string; blocks: Block[] }

export interface CourseAnswer {
	/** Where the learner is, with the step written out: without it, answering one would lead straight on to the next. */
	at: string;
	/** Somewhere else, for a place of the tour that no lesson had room for. */
	elsewhere?: string;
	/** Written down as the place to come back to, when it is another one now. */
	place?: { lesson: string; step: string };
	/** The step or question that is worked on, for what is noted about its help. */
	asks?: string;
	sight?: object;
	/** Absent while a checkpoint asks: titles of lessons can say what it asks about. */
	rail?: { words: string; shown: number; units: number; rows: RailRow[] };
	page?: CoursePage;
}

/** What the pages need of a repository and its learner. */
export interface Class { study: Study; taught: Taught; record: CourseRecord; standing: CourseStanding; now: number; views: ReadonlySet<string>; changed: readonly string[] }

export async function classOf(study: Study, progress: CodebaseProgress | undefined, views: ReadonlySet<string>, now: number): Promise<Class> {
	const taught = await taughtBy(study);
	const record = progress?.course ?? emptyCourse(now);
	return { study, taught, record, standing: courseStanding(taught.course, record, now), now, views, changed: progress?.changed ?? [] };
}

/** An address that names its step. */
const settled = (course: CodebaseCourse, record: CourseRecord, to: CourseTarget): string => {
	const place = to.lesson && !to.step ? placeIn(course, { lesson: to.lesson }, record) : undefined;
	return courseAt(place?.at === "lesson" ? { ...to, step: place.step?.id ?? LESSON_END } : to);
};
const where = (place: CoursePlace): string => courseAt(place.at === "unit" ? { unit: place.unit.id } : place.at === "check" ? { check: place.unit.id } : place.at === "lesson" ? { lesson: place.lesson.id, step: place.step?.id ?? LESSON_END } : {});

const RESULTS = { exposure: "read", assisted: "help", independent: "alone", recall: "alone", transfer: "alone" } as const;
export const markOf = (done: ActivityRecord | undefined, isNow = false): Mark => ({
	...(done ? { result: done.credit !== undefined && done.credit < 1 ? "missed" as const : RESULTS[done.kind], words: outcomeWords(done) } : {}), ...(isNow ? { now: true as const } : {}),
});

function railOf({ taught: { course }, record, standing, now }: Class, place: CoursePlace): NonNullable<CourseAnswer["rail"]> {
	const open = place.at === "overview" ? undefined : place.unit;
	const here = (is: boolean) => is ? { isHere: true as const } : {};
	const done = (is: boolean) => is ? { isDone: true as const } : {};
	const rows: RailRow[] = [{ level: 0, md: "The whole course", note: "What to do next", go: "course:", ...here(place.at === "overview") }];
	standing.units.forEach((one, position) => {
		const { unit, lessons, shownAt } = one;
		rows.push({ level: 0, md: spans(unit.title), note: isUntouched(one) ? studyTime(unit) : unitWords(one, now), go: courseAt({ unit: unit.id }), n: String(position + 1), ...done(shownAt !== undefined), ...here(place.at === "unit" && unit === open) });
		if (unit !== open) return;
		for (const { lesson, done: count, isDone } of lessons) {
			const isHere = place.at === "lesson" && place.lesson === lesson;
			rows.push({ level: 1, md: spans(lesson.title), note: isDone ? "Done" : count ? `${count} of ${lesson.activities.length} steps` : plural(lesson.minutes, "minute"), go: settled(course, record, { lesson: lesson.id }), ...done(isDone) });
			if (!isHere) continue;
			for (const activity of lesson.activities) {
				const subject = stepSubject(activity);
				rows.push({ level: 2, md: spans(stepKind(activity)), ...(subject ? { note: spans(subject) } : {}), go: courseAt({ lesson: lesson.id, step: activity.id }), mark: markOf(record.activities[activity.id]), ...here(place.step === activity) });
			}
			if (isDone) rows.push({ level: 2, md: "How it went", go: courseAt({ lesson: lesson.id, step: LESSON_END }), mark: {}, ...here(!place.step) });
		}
		rows.push({ level: 1, md: "Checkpoint", note: shownAt !== undefined ? "Passed" : plural(one.next.set.activities.length, "question"), go: courseAt({ check: unit.id }), ...done(shownAt !== undefined), ...here(place.at === "check") });
	});
	return { words: `${standing.shown} of ${plural(standing.units.length, "unit")} shown`, shown: standing.shown, units: standing.units.length, rows };
}

const next = ({ taught: { course }, record, standing, now }: Class) => {
	const { at, title, text, ...words } = nextWords(course, record, standing, now);
	return { ...words, title: spans(title), text: spans(text), ...(at ? { go: at === "practice" ? "view:practice" : settled(course, record, at) } : {}) };
};

function alsoWorthReading({ study: { codebase: { documents: { tour } } }, taught: { course } }: Class): { left?: { title: string; rows: Row[] } } {
	const left = tour.stops.filter((stop) => !lessonOfStop(course, stop.id));
	return left.length ? { left: { title: course.units.length ? "Also worth reading" : "Worth reading", rows: left.map((stop) => ({ md: spans(stop.title), note: `${stop.path}:${stop.startLine}`, go: codeAt(stop) })) } } : {};
}

function overview(all: Class): CoursePage {
	const { taught: { course }, standing, now } = all;
	return {
		t: "overview", eyebrow: `A course in ${plural(course.units.length, "unit")} · ${studyTime(...course.units)}`, title: spans(course.title), lede: spans(course.promise), ...(course.units.length ? { next: next(all) } : {}),
		units: standing.units.map((one, at) => {
			const { unit, shownAt, open } = one;
			return {
				n: at + 1, title: spans(unit.title), name: unit.title, outcome: `You will be able to ${spans(unit.outcome)}.`, note: `${studyTime(unit)} · ${unitWords(one, now)}`, go: courseAt({ unit: unit.id }),
				...(shownAt === undefined && !open ? { check: courseAt({ check: unit.id }) } : {}), ...(shownAt === undefined ? {} : { isDone: true as const }),
			};
		}),
		how: [...HOW_IT_DECIDES], ...alsoWorthReading(all),
	};
}

export function panelOf({ record, now }: Pick<Class, "record" | "now">, standing: UnitStanding): Panel {
	const { unit, open } = standing;
	const { revisit, ...words } = panelWords(standing, record, now);
	return { ...words, revisit: revisit.map(toLesson), ...(words.label ? open ? { go: courseAt({ check: unit.id }) } : { begin: unit.id } : {}) };
}
const toLesson = (lesson: CourseLesson) => ({ md: spans(lesson.title), go: courseAt({ lesson: lesson.id, step: lesson.activities[0]!.id }) });
const up = (unit: CourseUnit): Up => ({ md: spans(unit.title), go: courseAt({ unit: unit.id }) });

function unitPage(all: Class, unit: CourseUnit): CoursePage {
	const { taught: { course }, record, standing } = all;
	const state = standing.units.find((one) => one.unit === unit)!;
	return {
		t: "unit", name: unit.title, eyebrow: `Unit ${course.units.indexOf(unit) + 1} of ${course.units.length} · ${studyTime(unit)}`, title: spans(unit.title), lede: `You will be able to ${spans(unit.outcome)}.`,
		lessons: state.lessons.map(({ lesson, done, isDone }) => ({
			title: spans(lesson.title), aim: spans(lesson.aim), ...(lesson.reason ? { reason: spans(lesson.reason.text) } : {}), ...(isDone ? { isDone: true as const } : {}), go: settled(course, record, { lesson: lesson.id }),
			note: `${plural(lesson.minutes, "minute")} · ${isDone ? "done" : done ? `${done} of ${lesson.activities.length} steps done` : plural(lesson.activities.length, "step")}`, marks: lesson.activities.map((activity) => markOf(record.activities[activity.id])),
		})),
		panel: panelOf(all, state),
	};
}

/* Checkpoints */

async function askedPage(all: Class, unit: CourseUnit, sitting: Sitting, { set, position }: NonNullable<ReturnType<typeof askedNow>>): Promise<CoursePage> {
	const { study, now, views, changed } = all;
	const activity = set.activities[position]!;
	return {
		t: "asked", id: activity.id, unit: unit.id, eyebrow: `${sitting.purpose === "recall" ? "From memory" : "Checkpoint"} · ${spans(unit.title)}`, where: `Question ${position + 1} of ${set.activities.length}`,
		marks: set.activities.map((one, at) => ({ ...(sitting.credits[one.id] === undefined ? {} : { result: "read" as const }), ...(at === position ? { now: true as const } : {}) })),
		...(sitting.helped ? { warning: LOOKED_UP } : {}), ...(set.brief ? { brief: spans(set.brief) } : {}),
		task: await taskOf(study, activity, { now, views, changed, isCheck: true }), label: position === set.activities.length - 1 ? "Answer and finish" : "Answer and go on",
	};
}

async function resultsPage(all: Class, state: UnitStanding, sitting: Sitting): Promise<CoursePage> {
	const { study, now } = all;
	const { unit } = state;
	const { title, text, passed, asked, gone, revisit } = resultWords(state, sitting, now);
	const missed = asked.findIndex((one) => sitting.credits[one.id]! < 1);
	const onward = next(all);
	return {
		t: "results", up: up(unit), title, text, ...(gone ? { gone } : {}),
		rows: await Promise.all(asked.map(async (activity, at) => {
			const credit = sitting.credits[activity.id]!;
			return { id: activity.id, result: credit >= 1 ? "right" as const : "wrong" as const, word: credit >= 1 ? "Right" : credit > 0 ? "Partly right" : "Missed", md: spans(promptOf(activity)), ...(at === missed ? { isOpen: true as const } : {}), told: await solution(study, activity, credit, now) };
		})),
		after: passed ? { md: onward.title, actions: [{ label: onward.go && onward.label || "Back to the course", go: onward.go ?? "course:", glyph: "right", kind: "primary" }] } : {
			md: revisit.length ? "These lessons opened the code you missed." : "Go through the answers while the questions are fresh.",
			actions: [...revisit.map((lesson, at): Action => ({ label: lesson.title, go: toLesson(lesson).go, glyph: "book", ...(at ? {} : { kind: "primary" }) })), { label: "Back to the unit", go: courseAt({ unit: unit.id }), kind: revisit.length ? "ghost" : "primary" }],
		},
	};
}

/* Lessons */

function reasonOf({ taught: { story }, now, views }: Class, { text, basis, quotes, moment }: CourseReason): Reason {
	const known = moment !== undefined && views.has("overview") && story?.moments.some((one) => one.id === moment);
	return { md: spans(text), label: basis === "stated" ? "In the words of its makers" : "What this rests on", blocks: quotes.map((quote) => wrote(quote, now)), ...(known ? { go: placeAt(moment) } : {}) };
}

/** What was answered before and is still fresh: it stands there with its answer. */
async function answeredBefore({ study, now }: Class, activity: CodeActivity, before: ActivityRecord): Promise<Told | undefined> {
	const given = { credit: before.credit ?? 0, before: true, counts: before.kind, now };
	switch (activity.kind) {
		case "question": return { ...await toldOfQuestion(study, activity.question, given), ...courseVerdict(given) };
		// The board stands there solved, whatever was answered then.
		case "arrange": case "wire": case "impact": return toldOfBoard(study, activity, { ...given, answer: rightAnswer(activity) });
		case "trace": return toldOfTrace(study, activity, given);
		default: return undefined;
	}
}

async function stepPage(all: Class, unit: CourseUnit, lesson: CourseLesson, step: CodeActivity): Promise<CoursePage> {
	const { study, record, now, views, changed } = all;
	const at = lesson.activities.indexOf(step);
	const [before, after] = [lesson.activities[at - 1], lesson.activities[at + 1]];
	const done = record.activities[step.id];
	const isAsked = done === undefined || isRested(done, now);
	const old = done && !isAsked ? await answeredBefore(all, step, done) : undefined;
	return {
		t: "step", id: step.id, lesson: lesson.id, kind: stepKind(step), up: up(unit), where: `Step ${at + 1} of ${lesson.activities.length} · ${stepKind(step)}`, marks: lesson.activities.map((one) => markOf(record.activities[one.id], one === step)),
		...(at === 0 ? { intro: { title: spans(lesson.title), aim: spans(lesson.aim), ...(lesson.reason ? { reason: reasonOf(all, lesson.reason) } : {}) } } : {}),
		...(lesson.brief && step.kind !== "read" ? { brief: spans(lesson.brief) } : {}),
		task: await taskOf(study, step, { now, views, changed }),
		next: { label: after ? "Next" : "Finish the lesson", go: courseAt({ lesson: lesson.id, step: after?.id ?? LESSON_END }) }, ...(before ? { back: courseAt({ lesson: lesson.id, step: before.id }) } : {}),
		...(done && isRested(done, now) ? { rested: `You answered this ${ago(done.at, now)}${done.credit === 1 ? " and had it right" : ""}. Try it again from memory, or` } : {}), ...(old ? { before: old } : {}), ...(done && !isRested(done, now) ? { done: true as const } : {}),
	};
}

function endPage({ taught: { course }, record, standing }: Class, unit: CourseUnit, lesson: CourseLesson): CoursePage {
	const after = afterLesson(course, standing, unit, lesson);
	return {
		t: "end", up: up(unit), where: "The end of this lesson", marks: lesson.activities.map((one) => markOf(record.activities[one.id])), title: spans(lesson.title), text: endWords(record, lesson),
		rows: lesson.activities.map((activity) => {
			const [done, subject] = [record.activities[activity.id], stepSubject(activity)];
			return { kind: stepKind(activity), ...(subject ? { md: spans(subject) } : {}), go: courseAt({ lesson: lesson.id, step: activity.id }), mark: markOf(done), outcome: outcomeWords(done) };
		}),
		after: { md: spans(after.why), label: after.label, go: settled(course, record, after.at) },
	};
}

/** The page of the course at an address, which is what stands behind `course:`, or `stop/<id>`. */
export async function course(study: Study, at: string, progress: CodebaseProgress | undefined, views: ReadonlySet<string>, now: number): Promise<CourseAnswer> {
	const all = await classOf(study, progress, views, now);
	const { taught, record, standing } = all;
	const target = targetIn(at);
	const stray = target.stop && !lessonOfStop(taught.course, target.stop) ? study.codebase.documents.tour.stops.find((stop) => stop.id === target.stop) : undefined;
	if (stray) return { at: "course:", elsewhere: codeAt(stray) };
	const place = placeIn(taught.course, target, record);
	const about = placeSight(all, place);
	const answer = async (page: CoursePage, more: Partial<CourseAnswer> = {}): Promise<CourseAnswer> => ({ at: where(place), sight: about, rail: railOf(all, place), ...more, page });
	if (place.at === "overview") return answer(overview(all));
	if (place.at === "unit") return answer(unitPage(all, place.unit));
	if (place.at === "lesson") {
		const { lesson, step } = place;
		if (!step) return answer(endPage(all, place.unit, lesson));
		const isNew = record.last?.lesson !== lesson.id || record.last.step !== step.id;
		return answer(await stepPage(all, place.unit, lesson, step), { asks: step.id, ...(isNew ? { place: { lesson: lesson.id, step: step.id } } : {}) });
	}
	const state = standing.units.find((one) => one.unit === place.unit)!;
	const asked = askedNow(state);
	if (state.open && asked) {
		const { rail: _, ...rest } = await answer(await askedPage(all, place.unit, state.open, asked), { asks: asked.set.activities[asked.position]!.id });
		return rest;
	}
	if (target.result && state.latest) return answer(await resultsPage(all, state, state.latest), { at: `${where(place)}/result` });
	return answer({ t: "check", up: up(place.unit), lede: `You will be asked to ${spans(place.unit.outcome)}.`, panel: panelOf(all, state), ...(state.latest ? { last: `${where(place)}/result` } : {}) });
}

/** What the tutor is told, as the web app's `TutorSight`. */
const placeSight = ({ standing, record, now }: Class, place: CoursePlace): object => {
	const reading = place.at === "lesson" && place.step?.kind === "read" ? place.step : undefined;
	const learning = courseSight(standing, record, place, true, now);
	return { view: "course", ...(reading ? { shown: linesOf(reading.citation), ...(reading.stopId ? { stopId: reading.stopId } : {}) } : {}), ...(learning.question ? { question: learning.question } : {}), course: learning };
};
