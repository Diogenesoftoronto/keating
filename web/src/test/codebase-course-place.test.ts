import { beforeAll, describe, expect, test } from "bun:test";
import { courseLessons, type CodebaseCourse } from "../../../shared/codebase/index.js";
import { promptOf } from "../keating/codebase/course-answers";
import { courseSight, LESSON_END, placeIn } from "../keating/codebase/course-place";
import { courseStanding, emptyCourse, withActivity, withSittingAnswer, withSittingBegun, type CourseRecord } from "../keating/codebase/course-progress";
import { jotter } from "./fixtures/jotter";

const NOW = 1_800_000_000_000;
let course: CodebaseCourse;
beforeAll(async () => { ({ course } = await jotter()); });

describe("an address in the course", () => {
	test("leads to its step, its lesson, its unit or its checkpoint, and to the overview when it leads nowhere", () => {
		const { unit, lesson } = courseLessons(course)[1]!;
		const step = lesson.activities[1]!;
		expect(placeIn(course, { lesson: lesson.id, step: step.id })).toEqual({ at: "lesson", unit, lesson, step });
		expect(placeIn(course, { lesson: lesson.id, step: LESSON_END })).toEqual({ at: "lesson", unit, lesson, step: undefined });
		expect(placeIn(course, { unit: unit.id })).toEqual({ at: "unit", unit });
		expect(placeIn(course, { check: unit.id, lesson: lesson.id })).toEqual({ at: "check", unit });
		expect(placeIn(course, {})).toEqual({ at: "overview" });
		expect(placeIn(course, { unit: "gone", lesson: "gone-4", step: "read:gone", stop: "gone" })).toEqual({ at: "overview" });
	});

	test("without a step opens the lesson where the learner left off", () => {
		const { unit, lesson } = courseLessons(course)[0]!;
		const [first, second] = lesson.activities;
		expect(placeIn(course, { lesson: lesson.id })).toMatchObject({ step: { id: first!.id } });
		const record = withActivity(emptyCourse(NOW), first!.id, "exposure", undefined, NOW);
		expect(placeIn(course, { lesson: lesson.id }, record)).toEqual({ at: "lesson", unit, lesson, step: second });
	});

	test("to a tour stop opens the lesson that holds it", () => {
		const held = courseLessons(course).flatMap(({ unit, lesson }) => lesson.activities.flatMap((step) => step.kind === "read" && step.stopId ? [{ unit, lesson, step }] : []));
		expect(held.length).toBeGreaterThan(4);
		for (const place of held) expect(placeIn(course, { stop: place.step.stopId! })).toEqual({ at: "lesson", ...place });
	});

	test("finds a step again after the lessons were put together differently", () => {
		const [{ lesson }] = courseLessons(course) as [ReturnType<typeof courseLessons>[number]];
		const step = lesson.activities[2]!;
		const moved: CodebaseCourse = { ...course, units: course.units.map((unit, at) => ({ ...unit, lessons: [...unit.lessons.map((one) => ({ ...one, activities: one.activities.filter((each) => each !== step) })), ...(at === 1 ? [{ ...lesson, id: `${unit.id}-9`, activities: [step] }] : [])] })) };
		expect(placeIn(moved, { lesson: lesson.id, step: step.id })).toMatchObject({ at: "lesson", unit: { id: course.units[1]!.id }, lesson: { id: `${course.units[1]!.id}-9` }, step });
	});
});

describe("what the tutor sees of the course", () => {
	const sight = (record: CourseRecord, search: Parameters<typeof placeIn>[1], isOpen = true) => courseSight(courseStanding(course, record, NOW), record, placeIn(course, search, record), isOpen, NOW);

	test("is where the learner is, and the question they have not answered", () => {
		const { unit, lesson } = courseLessons(course)[0]!;
		const work = lesson.activities.find((one) => one.kind === "wire" || one.kind === "question")!;
		const seen = sight(emptyCourse(NOW), { lesson: lesson.id, step: work.id });
		expect(seen.here).toContain(lesson.title);
		expect(seen.here).toContain(`step ${lesson.activities.indexOf(work) + 1} of ${lesson.activities.length}`);
		expect(seen.question).toBe(promptOf(work));
		expect(seen.shown).toContain(`0 of ${course.units.length} units shown`);
		// Once it is answered there is nothing left to give away.
		expect(sight(withActivity(emptyCourse(NOW), work.id, "independent", 1, NOW), { lesson: lesson.id, step: work.id }).question).toBeUndefined();
		// What was only read is no question.
		const read = lesson.activities.find((one) => one.kind === "read")!;
		expect(sight(emptyCourse(NOW), { lesson: lesson.id, step: read.id }).question).toBeUndefined();
		expect(sight(emptyCourse(NOW), { unit: unit.id }).here).toContain(unit.title);
	});

	test("says that help turns an open checkpoint into practice, and names the question it asks now", () => {
		const unit = course.units[0]!;
		const set = unit.checkpoint[0]!;
		const begun = withSittingBegun(emptyCourse(NOW), unit, set, "show", NOW);
		expect(sight(begun, { check: unit.id })).toMatchObject({ question: promptOf(set.activities[0]!) });
		expect(sight(begun, { check: unit.id }).here).toContain("turned it into practice");
		expect(sight(withSittingAnswer(begun, unit, set.activities[0]!.id, 1, NOW), { check: unit.id }).question).toBe(promptOf(set.activities[1]!));
		expect(sight(emptyCourse(NOW), { check: unit.id }).question).toBeUndefined();
	});

	test("leaves the place out while another view is open, and names what has been shown", () => {
		const unit = course.units[0]!;
		const set = unit.checkpoint[0]!;
		const shown = set.activities.reduce((record, one) => withSittingAnswer(record, unit, one.id, 1, NOW), withSittingBegun(emptyCourse(NOW), unit, set, "show", NOW));
		const seen = sight(shown, { unit: unit.id }, false);
		expect(seen.here).toBeUndefined();
		expect(seen.shown).toContain(`1 of ${course.units.length} units shown by a checkpoint passed without help: ${unit.title}.`);
	});
});
