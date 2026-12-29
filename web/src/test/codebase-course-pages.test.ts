import { beforeAll, describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { CodebaseCourse } from "../../../shared/codebase/index.js";
import { wirePath, wirePlaces, type WireBox } from "../components/codebase/course/wire-layout";
import { duration, isUntouched, minutesOf, scoreWords, stepSubject, unitWords, whenOpens } from "../components/codebase/course/words";
import { emptyCourse, unitStanding, withActivity, withSittingAnswer, withSittingBegun } from "../keating/codebase/course-progress";
import { jotter } from "./fixtures/jotter";

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 28, 9, 40).getTime();
let course: CodebaseCourse;
beforeAll(async () => { ({ course } = await jotter()); });

describe("a wiring diagram", () => {
	/** Boxes of one size, standing where the stage puts them. */
	const boxes = (count: number, stage: { width: number; height: number }, box: { width: number; height: number }) =>
		new Map(wirePlaces(count).map(({ x, y }, at): [string, WireBox] => [`n${at}`, { x: x / 100 * stage.width, y: y / 100 * stage.height, ...box }]));
	const points = (path: string) => [...path.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
	const within = (point: { x: number; y: number }, box: WireBox, room = 0) => Math.abs(point.x - box.x) < box.width / 2 + room && Math.abs(point.y - box.y) < box.height / 2 + room;

	test("keeps its boxes apart and on the stage, on a desk and on a phone", () => {
		for (const [stage, box] of [[{ width: 700, height: 395 }, { width: 210, height: 66 }], [{ width: 350, height: 478 }, { width: 108, height: 92 }]] as const) for (const count of [3, 4, 5, 6]) {
			const all = [...boxes(count, stage, box).values()];
			for (const [at, one] of all.entries()) {
				expect(one.x - one.width / 2).toBeGreaterThanOrEqual(0);
				expect(one.x + one.width / 2).toBeLessThanOrEqual(stage.width);
				expect(one.y - one.height / 2).toBeGreaterThanOrEqual(0);
				expect(one.y + one.height / 2).toBeLessThanOrEqual(stage.height);
				for (const other of all.slice(at + 1)) expect(Math.abs(one.x - other.x) >= one.width || Math.abs(one.y - other.y) >= one.height).toBe(true);
			}
		}
	});

	test("draws every arrow from box to box without crossing a third", () => {
		fc.assert(fc.property(fc.integer({ min: 3, max: 6 }), fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5 }), fc.boolean(), fc.integer({ min: 40, max: 70 }), (count, a, b, both, height) => {
			fc.pre(a < count && b < count && a !== b);
			const all = boxes(count, { width: 700, height: 395 }, { width: 210, height });
			const drawn = points(wirePath(all, { from: `n${a}`, to: `n${b}` }, both)!);
			expect(drawn.length).toBeGreaterThan(1);
			// It leaves one box and ends just short of the other.
			expect(within(drawn[0]!, all.get(`n${a}`)!, 24)).toBe(true);
			expect(within(drawn.at(-1)!, all.get(`n${b}`)!, 24)).toBe(true);
			for (const box of all.values()) for (const point of drawn) expect(within(point, box)).toBe(false);
		}));
	});

	test("draws nothing before the boxes were measured", () => expect(wirePath(new Map(), { from: "a", to: "b" }, false)).toBeUndefined());
});

describe("words for a course", () => {
	test("say when questions come back", () => {
		expect(whenOpens(NOW + 2 * HOUR, NOW)).toMatch(/^today at \d/);
		expect(whenOpens(NOW + 15 * HOUR, NOW)).toMatch(/^tomorrow at \d/);
		expect(whenOpens(NOW + 72 * HOUR, NOW)).toMatch(/^on [A-Z][a-z]+ at \d/);
	});

	test("give a length anyone can plan with", () => {
		expect([1, 25, 60, 90, 173].map(duration)).toEqual(["1 minute", "25 minutes", "about an hour", "about 1 and a half hours", "about 3 hours"]);
	});

	test("say where a unit stands, and never that it is known", () => {
		// With one set of questions, a second try has to wait until they are no longer fresh.
		const unit = { ...course.units[0]!, checkpoint: course.units[0]!.checkpoint.slice(0, 1) };
		const words = (record = emptyCourse(NOW), now = NOW) => unitWords(unitStanding(record, unit), now);
		const [set] = unit.checkpoint;
		const answer = (credit: number) => set!.activities.reduce((record, one) => withSittingAnswer(record, unit, one.id, credit, NOW), withSittingBegun(emptyCourse(NOW), unit, set!, "show", NOW));
		expect(isUntouched(unitStanding(emptyCourse(NOW), unit))).toBe(true);
		expect(words()).toBe("Not shown yet");
		const begun = withActivity(emptyCourse(NOW), unit.lessons[0]!.activities[0]!.id, "exposure", undefined, NOW);
		expect(isUntouched(unitStanding(begun, unit))).toBe(false);
		expect(words(begun)).toBe(`Not shown yet. 0 of ${unit.lessons.length} lessons done`);
		expect(words(withSittingBegun(emptyCourse(NOW), unit, set!, "show", NOW))).toBe("Checkpoint begun");
		expect(words(answer(0))).toMatch(/^Not shown yet\. Next try today at /);
		expect(words(answer(0), NOW + 13 * HOUR)).toBe("Not shown yet. Another try is open");
		expect(words(answer(1))).toMatch(/^Shown\. Asked again today at /);
		expect(words(answer(1), NOW + 13 * HOUR)).toBe("Shown. Ready to be asked again");
		for (const one of [answer(0), answer(1), begun]) expect(words(one)).not.toMatch(/master|understand|know(?!n)/i);
		expect(minutesOf(unit)).toBeGreaterThan(0);
	});

	test("count half credit as what it is", () => {
		const [set] = course.units[0]!.checkpoint;
		const [one, two] = set!.activities;
		expect(scoreWords({ [one!.id]: 1, [two!.id]: 0.5 }, set)).toBe(`1 of ${set!.activities.length} right, 1 partly`);
		expect(scoreWords({ a: 1, b: 1 })).toBe("2 of 2 right");
	});

	test("name a step without giving its answer away", () => {
		for (const unit of course.units) for (const lesson of unit.lessons) for (const step of lesson.activities) {
			const subject = stepSubject(step);
			if (step.kind === "question" || step.kind === "wire") expect(subject).toBeUndefined();
			if (step.kind === "trace") expect(subject).not.toContain(step.steps[0]!.choices.find((choice) => choice.id === step.steps[0]!.answer)!.label);
		}
	});
});
