import { lessonOfStop, type CodeActivity, type CodebaseCourse, type CourseLesson, type CourseUnit } from "../../../../shared/codebase/index.js";
import type { CodebaseSearch } from "./address";
import { promptOf } from "./course-answers";
import { askedNow, isRested, lessonStanding, type CourseRecord, type CourseStanding } from "./course-progress";

/** Where a learner is in a course. */
export type CoursePlace =
	| { at: "overview" }
	| { at: "unit"; unit: CourseUnit }
	/** `step` is undefined after the last one, where the lesson is summed up. */
	| { at: "lesson"; unit: CourseUnit; lesson: CourseLesson; step: CodeActivity | undefined }
	| { at: "check"; unit: CourseUnit };

/** What the tutor is told about the course: where the learner is in it, what they have shown, and the question they have not answered yet. */
export interface CourseSight {
	here?: string;
	shown: string;
	question?: string;
}

/** The course as the tutor sees it. `here` is left out while another view is open. */
export function courseSight({ units }: Pick<CourseStanding, "units">, record: CourseRecord, place: CoursePlace, isOpen: boolean, now: number): CourseSight {
	const named = (some: typeof units) => some.map(({ unit }) => unit.title).join("; ");
	const shown = units.filter((one) => one.shownAt !== undefined);
	const left = units.filter((one) => one.shownAt === undefined);
	const told = `Course: ${shown.length} of ${units.length} units shown by a checkpoint passed without help${shown.length ? `: ${named(shown)}` : ""}.${left.length ? ` Not shown yet: ${named(left)}.` : ""}`;
	if (!isOpen || place.at === "overview") return { shown: told, ...(isOpen ? { here: "The overview of the course." } : {}) };
	const { unit } = place;
	if (place.at === "unit") return { shown: told, here: `The page of the unit “${unit.title}”.` };
	if (place.at === "check") {
		const asked = askedNow(units.find((one) => one.unit === unit)!);
		return { shown: told, here: `The checkpoint of the unit “${unit.title}”${asked ? `, question ${asked.position + 1} of ${asked.set.activities.length}. Talking to you turned it into practice` : ""}.`, ...(asked ? { question: promptOf(asked.set.activities[asked.position]!) } : {}) };
	}
	const { lesson, step } = place;
	const waits = step && step.kind !== "read" && step.kind !== "account" && step.kind !== "cards" && (!record.activities[step.id] || isRested(record.activities[step.id], now));
	return { shown: told, here: `The lesson “${lesson.title}” in the unit “${unit.title}”${step ? `, step ${lesson.activities.indexOf(step) + 1} of ${lesson.activities.length}` : ", at its end"}.`, ...(waits ? { question: promptOf(step) } : {}) };
}

/** The step after the last one, in an address. */
export const LESSON_END = "end";

/**
 * Where an address leads in the course as it is now. A step is looked for
 * before its lesson: it keeps its id when the repository moves on, while
 * lessons are only counted. An address that leads nowhere opens the overview.
 */
export function placeIn(course: CodebaseCourse, search: Pick<CodebaseSearch, "unit" | "lesson" | "step" | "check" | "stop">, record?: CourseRecord): CoursePlace {
	const unitCalled = (id: string | undefined) => id === undefined ? undefined : course.units.find((unit) => unit.id === id);
	const checked = unitCalled(search.check);
	if (checked) return { at: "check", unit: checked };
	const stop = search.stop ? lessonOfStop(course, search.stop) : null;
	const wanted = stop ? { lesson: stop.lesson.id, step: stop.activity } : { lesson: search.lesson, step: search.step };
	const all = course.units.flatMap((unit) => unit.lessons.map((lesson) => ({ unit, lesson })));
	const named = all.find(({ lesson }) => lesson.id === wanted.lesson);
	const holding = wanted.step === undefined || wanted.step === LESSON_END ? undefined
		: [...(named ? [named] : []), ...all].find(({ lesson }) => lesson.activities.some((activity) => activity.id === wanted.step));
	const found = holding ?? named;
	if (found) {
		const { unit, lesson } = found;
		if (wanted.step === LESSON_END) return { at: "lesson", unit, lesson, step: undefined };
		const id = holding ? wanted.step : lessonStanding(record, lesson).next;
		return { at: "lesson", unit, lesson, step: lesson.activities.find((activity) => activity.id === id) };
	}
	const unit = unitCalled(search.unit);
	return unit ? { at: "unit", unit } : { at: "overview" };
}
