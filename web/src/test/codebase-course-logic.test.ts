import { Glob } from "bun";
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import fc from "fast-check";
import { isChecked, unitActivities, validateCodebaseCourse, type CheckedActivity, type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type QuestionActivity, type QuestionBank } from "../../../shared/codebase/index.js";
import { wasHelped, HelpLog } from "../keating/codebase/help";
import { answerWords, creditFor, isComplete, NOT_KNOWN, promptOf, rightAnswer, startingAnswer, type Answer } from "../keating/codebase/course-answers";
import { emptyCourse, NO_HELP, reservedQuestions, withSittingAnswer, withSittingBegun } from "../keating/codebase/course-progress";
import { bankWithStory, courseWithStory } from "../keating/codebase/course-story";
import { composeRound, practiceBank } from "../keating/codebase/practice";
import { emptyProgress, withAnswer, type CodebaseProgress } from "../keating/codebase/progress";
import { jotter } from "./fixtures/jotter";

const NOW = 1_800_000_000_000;
let course: CodebaseCourse;
beforeAll(async () => { ({ course } = await jotter()); });
const checked = (): CheckedActivity[] => course.units.flatMap(unitActivities).filter(isChecked);

describe("what helped with an answer", () => {
	test("is anything that was in view at any time between the question and its answer", () => {
		fc.assert(fc.property(fc.array(fc.constantFrom("show", "hide", "ask", "settle"), { maxLength: 14 }), (happenings) => {
			const log = new HelpLog();
			let inView = false;
			/** Undefined while the question is not waiting. */
			let expected: boolean | undefined;
			for (const what of happenings) {
				if (what === "show" || what === "hide") { inView = what === "show"; log.see(inView); if (expected !== undefined) expected ||= inView; }
				if (what === "ask") { log.ask("one"); expected ??= inView; }
				if (what === "settle") { log.settle("one"); expected = undefined; }
				if (expected !== undefined) expect(log.since("one").materialVisible).toBe(expected);
			}
		}));
	});

	test("counts a hint for the question it was given on, and only for that one", () => {
		const log = new HelpLog();
		log.ask("one");
		log.ask("two");
		log.hint("one");
		expect([wasHelped(log.since("one")), wasHelped(log.since("two"))]).toEqual([true, false]);
		log.settle("one");
		log.ask("one");
		expect(wasHelped(log.since("one"))).toBe(false);
	});
});

describe("answers", () => {
	/** The right response to a question, in the shape its controls give. */
	function answered(activity: QuestionActivity, wrong = false): Answer {
		const { id, kind, choices, correctAnswer, correctAnswers, correctMatches, items } = activity.question.question;
		if (kind === "matching") return { kind: "question", response: { questionId: id, type: "matching", matches: (items ?? []).map((_, at) => (wrong ? correctMatches!.toReversed() : correctMatches!)[at]!) } as never };
		const right = correctAnswers ?? [correctAnswer!];
		const optionIds = wrong ? [choices!.find((choice) => !right.includes(choice.id))!.id] : [...right];
		return { kind: "question", response: { questionId: id, type: "choice", optionIds } };
	}

	test("the right one earns everything and says so in words, for every activity a checkpoint can ask", () => {
		const kinds = new Set<string>();
		for (const activity of checked()) {
			kinds.add(activity.kind);
			if (activity.kind === "question" && activity.question.question.kind === "matching") continue;
			const right = activity.kind === "question" ? answered(activity) : rightAnswer(activity);
			expect([activity.id, creditFor(activity, right)]).toEqual([activity.id, 1]);
			expect(isComplete(right)).toBe(true);
			expect(answerWords(activity, right)).not.toBe(NOT_KNOWN);
			expect(answerWords(activity, undefined)).toBe(NOT_KNOWN);
			expect(promptOf(activity).length).toBeGreaterThan(10);
		}
		expect([...kinds].sort()).toEqual(["arrange", "impact", "question", "wire"]);
	});

	test("an untouched board and a wrong choice do not earn everything", () => {
		for (const activity of checked()) {
			if (activity.kind === "question" && activity.question.question.kind === "matching") continue;
			expect(creditFor(activity, activity.kind === "question" ? answered(activity, true) : startingAnswer(activity))).toBeLessThan(1);
		}
	});

	test("one meant for another activity earns nothing", () => {
		const [question, arrange] = [checked().find((one) => one.kind === "question")!, checked().find((one) => one.kind === "arrange")!];
		expect(creditFor(question, { kind: "impact", paths: ["src/cli.ts"] })).toBe(0);
		expect(creditFor(arrange, { kind: "wire", arrows: [] })).toBe(0);
	});
});

describe("practice beside the course", () => {
	const bankOf = (): QuestionBank => ({ schemaVersion: 1, repo: course.repo, seed: "s", questions: checked().flatMap((one) => one.kind === "question" ? [one.question] : []) });
	const begun = (): CodebaseProgress => ({ ...emptyProgress("local/jotter", "abc", NOW), course: emptyCourse(NOW) });

	test("leaves out what a checkpoint is still keeping, however the round is put together", () => {
		const reserved = reservedQuestions(course, undefined);
		expect(reserved.size).toBeGreaterThan(5);
		const bank = practiceBank(bankOf(), course, begun());
		expect(bank.questions.length).toBeGreaterThan(3);
		for (const about of [{}, { only: [...reserved] }, { kinds: ["locate" as const] }]) for (const question of composeRound(bank, begun(), { ...about, now: NOW })) expect(reserved.has(question.id)).toBe(false);
		expect(practiceBank(bankOf(), undefined, begun())).toEqual(bankOf());
	});

	test("asks for the reasons too, once the record of a repository has been read", async () => {
		const ready = join(import.meta.dir, "..", "..", "public", "codebases");
		const told = await Array.fromAsync(new Glob("**/story.json").scan(ready));
		let reasons = 0, units = 0;
		for (const path of told) {
			const [story, index, bank, plain] = await Promise.all(["story", "index", "questions", "course"].map((name) => Bun.file(join(ready, path, "..", `${name}.json`)).json())) as [CodebaseStory, CodebaseIndex, QuestionBank, CodebaseCourse];
			const whole = bankWithStory(bank, index, story);
			const asked = whole.questions;
			expect(asked.slice(0, bank.questions.length)).toEqual(bank.questions);
			expect(new Set(asked.map(({ id }) => id)).size).toBe(asked.length);
			const added = asked.slice(bank.questions.length);
			expect(added.every(({ kind, quotes }) => kind === "why" && quotes!.length > 0)).toBe(true);
			reasons += added.length;
			expect(bankWithStory(bank, index, undefined)).toBe(bank);
			// The course gains units about the reasons. What it had stays where it was, and practice leaves the questions of the new checkpoints alone.
			const taught = courseWithStory(plain, index, story, whole);
			expect(validateCodebaseCourse(taught)).toBe(true);
			expect(taught.units.filter(({ kind }) => kind !== "story").map(({ id, checkpoint }) => ({ id, checkpoint }))).toEqual(plain.units.map(({ id, checkpoint }) => ({ id, checkpoint })));
			const kept = reservedQuestions(taught, undefined);
			const told = taught.units.filter(({ kind }) => kind === "story");
			units += told.length;
			for (const { checkpoint } of told) for (const { activities } of checkpoint) for (const { id } of activities) expect([kept.has(id), practiceBank(whole, taught, undefined).questions.some((question) => question.id === id)]).toEqual([true, false]);
			expect(courseWithStory(plain, index, undefined, bank)).toBe(plain);
		}
		expect(reasons).toBeGreaterThan(5);
		expect(units).toBeGreaterThan(2);
	});

	test("gets a checkpoint question once it has been asked, and course questions once they were answered", () => {
		const unit = course.units[0]!;
		const set = unit.checkpoint[0]!;
		const [asked] = set.activities.filter((one): one is QuestionActivity => one.kind === "question");
		const empty: QuestionBank = { ...bankOf(), questions: [] };
		let progress = begun();
		progress = { ...progress, course: withSittingAnswer(withSittingBegun(progress.course!, unit, set, "show", NOW), unit, asked!.id, 0, NOW) };
		expect(practiceBank(bankOf(), course, progress).questions.map((one) => one.id)).toContain(asked!.id);
		expect(practiceBank(empty, course, progress).questions).toEqual([]);
		expect(practiceBank(empty, course, withAnswer(progress, asked!.question, 0, NOW)).questions).toEqual([asked!.question]);
	});

	test("counts a right answer with help as help, and brings it back sooner than one without", () => {
		const { question } = checked().find((one): one is QuestionActivity => one.kind === "question")!;
		const [helped, alone, missed] = [withAnswer(begun(), question, 1, NOW, true), withAnswer(begun(), question, 1, NOW), withAnswer(begun(), question, 0, NOW, true)].map((one) => one.questions[question.id]!);
		expect([helped!.right, alone!.right, missed!.right]).toEqual([false, true, false]);
		expect([helped!.helped, alone!.helped, missed!.helped]).toEqual([true, undefined, true]);
		expect(helped!.srs.dueAt).toBeLessThanOrEqual(alone!.srs.dueAt);
		expect(missed!.srs.dueAt).toBeLessThanOrEqual(helped!.srs.dueAt);
	});
});

test("no help is no help", () => { expect(wasHelped(NO_HELP)).toBe(false); });
