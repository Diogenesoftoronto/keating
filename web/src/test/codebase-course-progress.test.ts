import { beforeAll, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { overlaps, restsOn, shows, type CodebaseCourse, type CourseUnit } from "../../../shared/codebase/index.js";
import {
	askedNow, courseStanding, emptyCourse, evidenceNow, lessonsToRevisit, NO_HELP, reservedQuestions, resultOf, sittingEvidence, unitsShown, unitStanding, withActivity, withFinish, withPlace, withSittingAnswer, withSittingBegun, withSittingEnded, withSittingHelped,
	type CourseRecord,
} from "../keating/codebase/course-progress";
import { jotter } from "./fixtures/jotter";

const HOUR = 3_600_000;
const START = 1_800_000_000_000;
let course: CodebaseCourse;
let first: CourseUnit;
let last: CourseUnit;
beforeAll(async () => {
	({ course } = await jotter());
	first = course.units[0]!;
	last = course.units.at(-1)!;
});

/** Takes the checkpoint a unit would ask next, with the same credit for every question. */
function sit(record: CourseRecord, unit: CourseUnit, credit: number, now: number, helped = false): CourseRecord {
	const { next } = unitStanding(record, unit);
	let taken = withSittingBegun(record, unit, next.set, next.purpose, now);
	if (helped) taken = withSittingHelped(taken, unit);
	for (const one of next.set.activities) taken = withSittingAnswer(taken, unit, one.id, credit, now);
	return withFinish(taken, course, now);
}
/** A unit with more questions to choose from. */
const roomy = (unit: CourseUnit, sets: number): CourseUnit => ({
	...unit, checkpoint: Array.from({ length: sets }, (_, at) => ({ id: `${unit.id}-check-${at + 1}`, activities: unit.checkpoint[0]!.activities.map((one) => ({ ...one, id: `${one.id}-${at}` })) })),
});
/** Goes through every step of a lesson. */
const study = (record: CourseRecord, unit: CourseUnit, now: number) => unit.lessons.flatMap((lesson) => lesson.activities).reduce((so, one) => withActivity(so, one.id, evidenceNow(unit, so.activities[one.id], NO_HELP, now), 1, now), record);

describe("a unit", () => {
	test("is shown by its checkpoint and by nothing else", () => {
		const read = study(emptyCourse(START), first, START);
		expect(unitStanding(read, first)).toMatchObject({ misses: 0, next: { purpose: "show" } });
		expect(unitStanding(read, first).shownAt).toBeUndefined();
		expect(unitStanding(read, first).lessons.every((lesson) => lesson.isDone)).toBe(true);
		expect(unitStanding(sit(read, first, 1, START), first).shownAt).toBe(START);
	});

	test("can be shown without its lessons, by someone who knows it already", () => {
		const record = sit(emptyCourse(START), first, 1, START);
		expect(unitStanding(record, first)).toMatchObject({ shownAt: START, misses: 0 });
		const { next } = courseStanding(course, record, START);
		expect(next).toMatchObject({ kind: "lesson", unit: { id: course.units[1]!.id } });
	});

	test("stays not shown when the answers were wrong or came with help", () => {
		const missed = sit(emptyCourse(START), first, 0, START);
		expect(unitStanding(missed, first)).toMatchObject({ misses: 1, next: { purpose: "show" } });
		const helped = sit(emptyCourse(START), first, 1, START, true);
		expect(unitStanding(helped, first).shownAt).toBeUndefined();
		expect(sittingEvidence(first, unitStanding(helped, first).latest!)).toBe("assisted");
	});

	test("asks a second try about something else, and an old set only after it has rested", () => {
		const several = roomy(first, 3);
		let record = emptyCourse(START);
		const asked: string[] = [];
		for (const set of several.checkpoint) {
			const { next } = unitStanding(record, several);
			expect(next.from).toBe(0);
			asked.push(next.set.id);
			record = sit(record, several, 0, START);
			expect(set.id).toBe(next.set.id);
		}
		expect(new Set(asked).size).toBe(several.checkpoint.length);
		expect(unitStanding(record, several).next).toMatchObject({ set: { id: asked[0] }, from: START + 12 * HOUR });
	});

	test("is asked from memory twelve hours after it was last seen, not sooner", () => {
		let record = sit(emptyCourse(START), first, 1, START);
		expect(unitStanding(record, first).next).toMatchObject({ purpose: "recall", from: START + 12 * HOUR });
		// Reading the lesson again starts the wait again.
		record = withActivity(record, first.lessons[0]!.activities[0]!.id, "exposure", undefined, START + 10 * HOUR);
		expect(unitStanding(record, first).next.from).toBe(START + 22 * HOUR);
		const lost = sit(record, first, 0, START + 23 * HOUR);
		expect(unitStanding(lost, first)).toMatchObject({ shownAt: START, misses: 1, next: { purpose: "recall", from: START + 35 * HOUR } });
		expect(unitStanding(lost, first).recalledAt).toBeUndefined();
		const kept = sit(lost, first, 1, START + 40 * HOUR);
		expect(unitStanding(kept, first)).toMatchObject({ recalledAt: START + 40 * HOUR, misses: 0 });
	});

	test("ends early with what was left counting as not known", () => {
		const { next } = unitStanding(undefined, first);
		const begun = withSittingAnswer(withSittingBegun(emptyCourse(START), first, next.set, "show", START), first, next.set.activities[0]!.id, 1, START);
		expect(courseStanding(course, begun, START).next).toMatchObject({ kind: "check", isOpen: true });
		// One checkpoint at a time, and an answer stands once it is given.
		expect(withSittingBegun(begun, first, next.set, "show", START)).toBe(begun);
		expect(withSittingAnswer(begun, first, next.set.activities[0]!.id, 0, START)).toBe(begun);
		const ended = withSittingEnded(begun, first, START + 1);
		const { latest, open } = unitStanding(ended, first);
		expect(open).toBeUndefined();
		expect(resultOf(latest!)).toEqual({ credit: 1, asked: next.set.activities.length, needed: Math.ceil(next.set.activities.length * 0.75), passed: false });
	});
});

describe("a checkpoint", () => {
	test("goes on at the first question without an answer", () => {
		const begun = withSittingBegun(emptyCourse(START), first, first.checkpoint[0]!, "show", START);
		const { activities } = first.checkpoint[0]!;
		expect(askedNow(unitStanding(emptyCourse(START), first))).toBeUndefined();
		expect(askedNow(unitStanding(begun, first))).toEqual({ set: first.checkpoint[0]!, position: 0 });
		const answered = withSittingAnswer(begun, first, activities[0]!.id, 0, START);
		expect(askedNow(unitStanding(answered, first))?.position).toBe(1);
	});

	test("that lost its questions in an update can be begun again", () => {
		const begun = withSittingBegun(emptyCourse(START), first, first.checkpoint[0]!, "show", START);
		const updated: CourseUnit = { ...first, checkpoint: first.checkpoint.map((set) => ({ ...set, id: `${set.id}-new` })) };
		expect(unitStanding(begun, updated).open).toBeUndefined();
		const again = withSittingBegun(begun, updated, updated.checkpoint[0]!, "show", START + HOUR);
		expect(unitStanding(again, updated).open).toMatchObject({ set: updated.checkpoint[0]!.id, credits: {} });
		// The one that cannot be finished is not kept beside it.
		expect(again.sittings[first.id]).toHaveLength(1);
		expect(sit(again, updated, 1, START + HOUR).sittings[first.id]!.every((sitting) => sitting.endedAt !== undefined)).toBe(true);
	});

	describe("that an update gave other questions", () => {
		/** The same unit after an update: the set keeps its place, and the questions at these places are others. */
		const swapped = (...places: number[]): CourseUnit => ({ ...first, checkpoint: first.checkpoint.map((set) => ({ ...set, activities: set.activities.map((one, at) => places.includes(at) ? { ...one, id: `${one.id}-new` } : one) })) });

		test("keeps the result of the ones that were asked", () => {
			const passed = sit(emptyCourse(START), first, 1, START);
			const updated = swapped(0, 1);
			const { latest, shownAt } = unitStanding(passed, updated);
			expect(shownAt).toBe(START);
			expect(resultOf(latest!)).toMatchObject({ passed: true, asked: first.checkpoint[0]!.activities.length });
			// Nobody missed what was never asked.
			expect(lessonsToRevisit(updated, latest!)).toEqual([]);
		});

		test("goes on with those it asks now, and counts no others", () => {
			const { activities } = first.checkpoint[0]!;
			let record = withSittingBegun(emptyCourse(START), first, first.checkpoint[0]!, "show", START);
			for (const one of activities.slice(0, 2)) record = withSittingAnswer(record, first, one.id, 0, START);
			const updated = swapped(0, 1);
			for (let asked = askedNow(unitStanding(record, updated)); asked; asked = askedNow(unitStanding(record, updated))) record = withSittingAnswer(record, updated, asked.set.activities[asked.position]!.id, 1, START + HOUR);
			const { latest, open } = unitStanding(record, updated);
			expect(open).toBeUndefined();
			expect(Object.keys(latest!.credits).sort()).toEqual(updated.checkpoint[0]!.activities.map((one) => one.id).sort());
			expect(resultOf(latest!)).toMatchObject({ credit: activities.length, asked: activities.length, passed: true });
		});

		test("is not left open when nothing in it waits for an answer any more", () => {
			const { activities } = first.checkpoint[0]!;
			let record = withSittingBegun(emptyCourse(START), first, first.checkpoint[0]!, "show", START);
			for (const one of activities.slice(0, -1)) record = withSittingAnswer(record, first, one.id, 1, START);
			const shorter = { ...first, checkpoint: first.checkpoint.map((set) => ({ ...set, activities: set.activities.slice(0, -1) })) };
			expect(unitStanding(record, shorter).open).toBeUndefined();
		});
	});

	test("that went wrong sends the learner to the lessons that opened the code", () => {
		for (const unit of course.units) {
			const [set] = unit.checkpoint;
			const sitting = (credit: number) => ({ set: set!.id, purpose: "show" as const, at: START, endedAt: START, credits: Object.fromEntries(set!.activities.map((one) => [one.id, credit])) });
			expect(lessonsToRevisit(unit, sitting(1))).toEqual([]);
			const back = lessonsToRevisit(unit, sitting(0));
			expect(back.length).toBeLessThanOrEqual(2);
			for (const lesson of back) expect(unit.lessons).toContain(lesson);
			const opens = (lesson: CourseUnit["lessons"][number]) => set!.activities.flatMap(restsOn).some((line) => lesson.activities.flatMap(shows).some((seen) => overlaps(line, seen)));
			if (unit.lessons.some(opens)) expect(opens(back[0]!)).toBe(true);
		}
	});
});

describe("the whole course", () => {
	test("has as many units shown as its checkpoints were passed, whatever was read", () => {
		const ids = course.units.map((unit) => unit.id);
		const read = study(emptyCourse(START), first, START);
		expect([unitsShown(undefined, ids), unitsShown(read, ids)]).toEqual([0, 0]);
		const missed = sit(read, first, 0, START);
		expect(unitsShown(missed, ids)).toBe(0);
		const passed = sit(missed, first, 1, START + HOUR);
		expect(unitsShown(passed, ids)).toBe(1);
		expect(unitsShown(sit(passed, last, 1, START + HOUR), ids)).toBe(2);
		// A unit that the course no longer has does not count towards the ones it has now.
		expect(unitsShown(passed, ids.slice(1))).toBe(0);
	});

	/** Follows the next step it is given, for as long as there is one. */
	function follow(credit: number, days: number): { record: CourseRecord; isFinished: boolean } {
		let record = emptyCourse(START);
		let now = START;
		for (let turn = 0; turn < 400 && now < START + days * 24 * HOUR; turn += 1) {
			const { next, isFinished } = courseStanding(course, record, now);
			if (isFinished) return { record, isFinished };
			if (next.kind === "wait") { expect(next.from).toBeGreaterThan(now); now = next.from; continue; }
			if (next.kind === "finished") throw new Error("Nothing is left to do, and it is not finished.");
			now += 60_000;
			if (next.kind === "check") record = sit(record, next.unit, credit, now);
			else record = withPlace(withActivity(record, next.step, "exposure", undefined, now), next.lesson.id, next.step);
		}
		return { record, isFinished: courseStanding(course, record, now).isFinished };
	}

	test("is finished by someone who shows every unit, and recalls it another day", () => {
		const { record, isFinished } = follow(1, 30);
		expect(isFinished).toBe(true);
		expect(record.finishedAt).toBeGreaterThan(START + 12 * HOUR);
		expect(unitStanding(record, last).recalledAt).toBeUndefined();
	});

	test("cannot be finished by clicking through", () => {
		const { record, isFinished } = follow(0.5, 60);
		expect(isFinished).toBe(false);
		expect(record.finishedAt).toBeUndefined();
		expect(courseStanding(course, record, START + 60 * 24 * HOUR).shown).toBe(0);
	});

	test("stays finished when a unit is added later", () => {
		const { record } = follow(1, 30);
		const longer = { ...course, units: [...course.units.slice(0, -1), { ...first, id: "story-way", kind: "story" as const, checkpoint: first.checkpoint.map((set) => ({ ...set, id: `story-${set.id}`, activities: set.activities.map((one) => ({ ...one, id: `story-${one.id}` })) })) }, last] };
		const standing = courseStanding(longer, record, START + 60 * 24 * HOUR);
		expect(standing.isFinished).toBe(false);
		expect(withFinish(record, longer, START + 60 * 24 * HOUR).finishedAt).toBe(record.finishedAt);
		expect(standing.units.filter((one) => one.shownAt !== undefined).map((one) => one.unit.id)).toEqual(course.units.map((unit) => unit.id));
	});

	test("goes back to the step the learner left", () => {
		const lesson = first.lessons[0]!;
		const [one, two] = lesson.activities;
		let record = withPlace(withActivity(emptyCourse(START), one!.id, "exposure", undefined, START), lesson.id, two!.id);
		expect(courseStanding(course, record, START).next).toMatchObject({ kind: "lesson", lesson: { id: lesson.id }, step: two!.id });
		record = withActivity(record, two!.id, "independent", 1, START);
		const { next } = courseStanding(course, record, START);
		expect(next.kind === "lesson" && next.step).not.toBe(two!.id);
	});
});

describe("evidence", () => {
	test("an answer that was just on the screen shows nothing; one that stayed does", () => {
		const before = withActivity(emptyCourse(START), "a", "independent", 0, START).activities.a;
		expect(evidenceNow(first, undefined, NO_HELP, START)).toBe("independent");
		expect(evidenceNow(last, undefined, NO_HELP, START)).toBe("transfer");
		expect(evidenceNow(first, undefined, { hintShown: true, materialVisible: false }, START)).toBe("assisted");
		expect(evidenceNow(first, before, NO_HELP, START + HOUR)).toBe("assisted");
		expect(evidenceNow(first, before, NO_HELP, START + 12 * HOUR)).toBe("recall");
		expect(evidenceNow(first, before, { hintShown: false, materialVisible: true }, START + 12 * HOUR)).toBe("assisted");
	});

	test("questions a checkpoint will ask are kept back until it has asked them", () => {
		const reserved = reservedQuestions(course, undefined);
		expect(reserved.size).toBe(course.units.flatMap((unit) => unit.checkpoint.flatMap((set) => set.activities)).length);
		const [set] = first.checkpoint;
		const sat = sit(emptyCourse(START), first, 1, START);
		expect(set!.activities.some((one) => reservedQuestions(course, sat).has(one.id))).toBe(false);
		// Once the unit has been recalled, everything it held back is free.
		const recalled = sit(sat, first, 1, START + 13 * HOUR);
		expect(first.checkpoint.flatMap((one) => one.activities).some((one) => reservedQuestions(course, recalled).has(one.id))).toBe(false);
	});

	test("questions that are asked again from memory are kept back until then", () => {
		const single = { ...course, units: course.units.map((unit) => ({ ...unit, checkpoint: unit.checkpoint.slice(0, 1) })) };
		const [unit] = single.units as [CourseUnit];
		const ids = unit.checkpoint[0]!.activities.map((one) => one.id);
		const reserved = (record: CourseRecord) => ids.filter((id) => reservedQuestions(single, record).has(id));
		for (const credit of [0, 1]) expect(reserved(sit(emptyCourse(START), unit, credit, START))).toEqual(ids);
		expect(reserved(sit(sit(emptyCourse(START), unit, 1, START), unit, 1, START + 13 * HOUR))).toEqual([]);
	});

	test("whatever is answered, credit never shows a unit below its mark", () => {
		fc.assert(fc.property(fc.array(fc.constantFrom(0, 0.5, 1), { minLength: 1, maxLength: 5 }), fc.boolean(), (credits, helped) => {
			let record = withSittingBegun(emptyCourse(START), first, first.checkpoint[0]!, "show", START);
			if (helped) record = withSittingHelped(record, first);
			first.checkpoint[0]!.activities.forEach((one, at) => { record = withSittingAnswer(record, first, one.id, credits[at] ?? 0, START); });
			const { latest, shownAt } = unitStanding(record, first);
			const { credit, needed, passed } = resultOf(latest!);
			expect(passed).toBe(!helped && credit >= needed);
			expect(shownAt !== undefined).toBe(passed);
		}));
	});
});
