import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { expect, test } from "bun:test";
import type { CourseUnit, RepoIdentity } from "../../../shared/codebase/index.js";
import { emptyCourse, unitStanding, withSittingAnswer, withSittingBegun, withSittingHelped, type Sitting } from "../keating/codebase/course-progress";
import { keepCards, keptCards, recordAnswer, recordCheckpoint, topicOf } from "../keating/codebase/course-records";
import { KeatingStorage } from "../keating/storage";
import { jotter } from "./fixtures/jotter";

const NOW = 1_800_000_000_000;
/** Every test has a repository of its own, so they can share one database. */
const repository = (name: string): RepoIdentity => ({ kind: "github", owner: "Acme", name, sha: "a".repeat(40), subpath: "", committedAt: null });
/** The same database the course writes to. */
const kept = async () => (await import("../hooks/keating-storage")).keatingStorage;

function sitting(unit: CourseUnit, credits: readonly number[], helped = false): Sitting {
	const { next: { set } } = unitStanding(undefined, unit);
	let record = withSittingBegun(emptyCourse(NOW), unit, set, "show", NOW);
	if (helped) record = withSittingHelped(record, unit);
	set.activities.forEach((one, at) => { record = withSittingAnswer(record, unit, one.id, credits[at] ?? 0, NOW + 60_000); });
	return record.sittings[unit.id]![0]!;
}

test("an answer reaches the learner's record with how it came about", async () => {
	const repo = repository("answers");
	await recordAnswer(repo, { question: "Which file keeps notes?", answer: "src/store/file.ts", credit: 1, helped: false });
	await recordAnswer(repo, { question: "What calls save?", answer: "main", credit: 1, helped: true });
	await recordAnswer(repo, { question: "Say how a note is found.", answer: "By its words.", helped: true });
	const checks = (await (await kept()).getQuestionChecks("Acme/answers")).sort((a, b) => a.question.localeCompare(b.question));
	expect(checks.map(({ topic, score, grading, assisted }) => ({ topic, score, grading, assisted }))).toEqual([
		{ topic: "Acme/answers", score: undefined, grading: "pending", assisted: true },
		{ topic: "Acme/answers", score: 1, grading: "auto", assisted: true },
		{ topic: "Acme/answers", score: 1, grading: "auto", assisted: undefined },
	]);
});

test("a right answer with help moves the profile less than the same answer without", async () => {
	const levelAfter = async (helped: boolean) => {
		const shared = globalThis.indexedDB;
		globalThis.indexedDB = new IDBFactory();
		const storage = new KeatingStorage();
		await storage.init();
		globalThis.indexedDB = shared;
		await storage.recordQuestionCheck({ topic: "t", question: "a", answer: "a", score: 0, grading: "auto" });
		await storage.recordQuestionCheck({ topic: "t", question: "b", answer: "b", score: 1, grading: "auto", ...(helped ? { assisted: true as const } : {}) });
		return (await storage.getLearnerState()).topicProfiles.find((one) => one.topic === "t")!;
	};
	const [helped, alone] = [await levelAfter(true), await levelAfter(false)];
	const numbers = (profile: object) => Object.values(profile).filter((value): value is number => typeof value === "number" && value >= 0 && value <= 1);
	expect(numbers(helped)).not.toEqual(numbers(alone));
});

test("a checkpoint becomes one result, with what was answered to each question", async () => {
	const repo = repository("checkpoint");
	const { course } = await jotter();
	const [unit] = course.units as [CourseUnit];
	const { next: { set } } = unitStanding(undefined, unit);
	await recordCheckpoint(repo, set, sitting(unit, [1, 0.5, 0]), { [set.activities[0]!.id]: "src/format.ts" });
	const [result, ...others] = await (await kept()).getQuizResults(topicOf(repo));
	expect(others).toEqual([]);
	expect(result).toMatchObject({ topic: "Acme/checkpoint", score: 1, partialCreditPoints: 1.5, totalQuestions: 3, timing: { totalMs: 60_000 } });
	expect(Object.values(result!.answers!)).toEqual(["src/format.ts"]);
	expect(Object.values(result!.partialCredits!)).toEqual([1, 0.5, 0]);
});

test("a checkpoint where something was looked up, or that is not over, is not a result", async () => {
	const repo = repository("helped");
	const { course } = await jotter();
	const [unit] = course.units as [CourseUnit];
	const { next: { set } } = unitStanding(undefined, unit);
	await recordCheckpoint(repo, set, sitting(unit, [1, 1, 1], true), {});
	await recordCheckpoint(repo, set, { set: set.id, purpose: "show", at: NOW, credits: {} }, {});
	expect(await (await kept()).getQuizResults(topicOf(repo))).toEqual([]);
});

test("cards of one repository gather in one deck, and a card kept twice stays where it was in the schedule", async () => {
	const repo = repository("cards");
	const storage = await kept();
	const { course } = await jotter();
	const [first, second] = course.units.flatMap((unit) => unit.lessons.flatMap((lesson) => lesson.activities)).filter((one) => one.kind === "cards");
	expect(await keptCards(repo)).toEqual(new Set());
	const deck = await keepCards(repo, first!.cards, NOW);
	const reviewed = { ...deck.cards[0]!, srs: { ...deck.cards[0]!.srs, repetitions: 3, dueAt: NOW + 9 } };
	await storage.saveDeck({ ...deck, cards: [reviewed, ...deck.cards.slice(1)] });
	const again = await keepCards(repo, [...first!.cards, ...second!.cards], NOW + 5);
	expect(again.id).toBe(deck.id);
	expect(again.cards.find((card) => card.id === reviewed.id)?.srs).toEqual(reviewed.srs);
	expect(await keptCards(repo)).toEqual(new Set([...first!.cards, ...second!.cards].map((card) => card.id)));
	expect((await storage.getDecks(topicOf(repo))).length).toBe(1);
});

test("two questions of a checkpoint with the same words keep an answer and a credit each", async () => {
	const repo = repository("twice");
	const { course } = await jotter();
	const [unit] = course.units as [CourseUnit];
	const { next: { set } } = unitStanding(undefined, unit);
	const asked = set.activities.find((one) => one.kind === "question")!;
	const twice = { ...set, activities: ["one", "two"].map((id) => ({ ...asked, id })) };
	await recordCheckpoint(repo, twice, { set: set.id, purpose: "show", at: NOW, endedAt: NOW + 1, credits: { one: 0, two: 1 } }, { one: "src/cli.ts", two: "src/format.ts" });
	const [{ answers, partialCredits }] = await (await kept()).getQuizResults(topicOf(repo)) as [{ answers: Record<string, string>; partialCredits: Record<string, number> }];
	expect(Object.values(answers).sort()).toEqual(["src/cli.ts", "src/format.ts"]);
	expect(Object.values(partialCredits).sort()).toEqual([0, 1]);
});
