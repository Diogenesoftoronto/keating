import "fake-indexeddb/auto";
import { expect, test } from "bun:test";
import { PAPER_QUESTION_KINDS, type OpenPaperIndex, type PaperQuestion, type PaperQuestionKind } from "../../../shared/papers/index.js";
import { byKind, composeRound, originOf, QUESTION_KINDS, ROUND_SIZE } from "../keating/papers/practice";
import { emptyProgress, withAnswer, withRead, type PaperProgress } from "../keating/papers/progress";
import { recordAnswer } from "../keating/papers/records";
import { refOfKey, shelve, wholeIndex } from "../keating/papers/shelf";
import type { ShelvedPaper } from "../keating/papers/store";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const question = (id: string, kind: PaperQuestionKind = "passage", section?: number): PaperQuestion => ({
	id, kind, ...(section === undefined ? {} : { section }), passages: [{ page: 1, quote: "Something the paper says." }],
	question: { id, kind: "multiple_choice", prompt: "?", explanation: "So.", choices: [{ id: "a", label: "Yes" }, { id: "b", label: "No" }], correctAnswer: "a" },
});
const record = (key: string, keys: string[] = [], change: Partial<PaperProgress> = {}): PaperProgress => ({ ...emptyProgress(key, keys, `About ${key}`, NOW), sections: 4, ...change });

test("a round begins with what is due, then goes from single points to the whole paper", () => {
	const questions = [question("order", "order"), question("guess", "predict"), question("limits", "limits"), question("late", "passage", 3), question("early", "passage", 1), question("place", "place", 0), question("claims", "claims"), question("argument", "argument")];
	const fresh = emptyProgress("k", [], "t", NOW);
	expect(composeRound(questions, fresh, NOW).map((one) => one.id)).toEqual(["early", "late", "place", "claims", "limits", "argument"]);
	expect(composeRound(questions, fresh, NOW)).toHaveLength(ROUND_SIZE);
	// Two were answered wrong, the one about claims first. An hour later both are back, and nothing else that was answered.
	let progress = withAnswer(fresh, questions[6]!, 0, false, NOW);
	progress = withAnswer(progress, questions[4]!, 0, false, NOW + 1_000);
	progress = withAnswer(progress, questions[3]!, 1, false, NOW + 2_000);
	progress = withAnswer(progress, questions[1]!, 0, false, NOW);
	expect(composeRound(questions, progress, NOW + 3_000).map((one) => one.id)).toEqual(["place", "limits", "argument", "order"]);
	expect(composeRound(questions, progress, NOW + 3_600_000).map((one) => one.id)).toEqual(["claims", "early", "place", "limits", "argument", "order"]);
	expect(composeRound(questions, progress, NOW + 60 * DAY).map((one) => one.id)).not.toContain("guess");
	expect(composeRound([], progress, NOW)).toEqual([]);
});

test("the table by kind counts an answer given with help, but not as right", () => {
	const questions = [question("a"), question("b"), question("c"), question("steps", "argument"), question("guess", "predict")];
	let progress = withAnswer(emptyProgress("k", [], "t", NOW), questions[0]!, 1, false, NOW);
	progress = withAnswer(progress, questions[1]!, 1, true, NOW);
	progress = withAnswer(progress, questions[4]!, 1, false, NOW);
	expect(byKind(questions, progress, NOW).map(({ kind, all, answered, right }) => [kind, all.length, answered, right])).toEqual([["passage", 3, 2, 1], ["argument", 1, 0, 0]]);
	expect(byKind(questions, progress, NOW + 300 * DAY)[0]!.due).toBe(2);
	expect(Object.keys(QUESTION_KINDS).sort()).toEqual([...PAPER_QUESTION_KINDS].sort());
});

test("each question says where it is from: the tutor, a card, or how the paper is built", () => {
	const card = { writer: { name: "Claude", is: "model" as const, on: "2026-12-29" }, readers: [] };
	expect(originOf(question("made-1"), [question("made-1")], card)).toContain("Written by Keating while you talked.");
	expect(originOf(question("a"), [], card)).toBe("An AI model, Claude, wrote this question from the text of the paper. No person has read it with the paper beside them yet. A script checked that the passages it quotes are really there.");
	expect(originOf(question("a"), [], { ...card, readers: [{ name: "Ada Example", on: "2027-01-15" }] })).toContain("Ada Example compared it with the paper on 2027-01-15.");
	expect(originOf(question("a"), [], undefined)).toBe("Made from how the paper is built, not from what it means.");
});

test("a key leads back to an address, whatever its id is made of", () => {
	expect(refOfKey("doi:10.1002/(SICI)1097:1")).toEqual({ source: "doi", id: "10.1002/(SICI)1097:1" });
	expect(refOfKey("arxiv:2601.00001")).toEqual({ source: "arxiv", id: "2601.00001" });
	expect(refOfKey("doing:1")).toBeUndefined();
	expect(refOfKey("nothing")).toBeUndefined();
});

test("the shelf lists each paper once, the last one first, whether or not its file is still here", () => {
	const kept = (key: string, openedAt: number, keys = [key]): ShelvedPaper => ({ key, keys, ref: refOfKey(key)!, meta: { title: `Paper ${key}`, authors: ["Ada Example", "Ben Sample", "Cleo Trial"], keys }, file: "f", pages: 4, savedAt: openedAt, openedAt });
	const shelf = shelve([kept("arxiv:1", NOW), kept("doi:10.1/a", NOW - DAY, ["doi:10.1/a", "pmc:PMC2"])], [
		withRead(record("pmc:PMC2", [], { studiedAt: NOW + DAY }), "1-intro", NOW + DAY),
		record("doi:10.1/gone", ["file:abc"], { studiedAt: NOW - 2 * DAY }),
		record("file:only-here", [], { studiedAt: NOW + 5 * DAY }),
	], NOW + DAY);
	expect(shelf.map(({ key, kept: here }) => [key, here])).toEqual([["doi:10.1/a", true], ["arxiv:1", true], ["doi:10.1/gone", false]]);
	expect(shelf[0]).toMatchObject({ authors: "Ada Example and 2 others", openedAt: NOW + DAY, summary: { read: 1, sections: 4 } });
	expect(shelf[2]).toMatchObject({ title: "About doi:10.1/gone", ref: { source: "doi", id: "10.1/gone" } });
});

test("the whole index comes as one file, and not at all when a part of it is missing", async () => {
	const index = await Bun.file(new URL("../../public/papers/index.json", import.meta.url)).json() as OpenPaperIndex;
	const two = { ...index, papers: index.papers.slice(0, 2) };
	const real = globalThis.fetch;
	const from = (missing?: string) => { globalThis.fetch = (async (url: string) => url.includes(missing ?? "?") ? new Response("", { status: 404 }) : new Response(Bun.file(new URL(`../../public${url}`, import.meta.url)))) as unknown as typeof fetch; };
	try {
		from();
		const counted: number[] = [];
		const file = await wholeIndex(two, (count) => counted.push(count));
		const { prepared, index: inside } = JSON.parse(await file.text());
		expect(counted).toEqual([1, 2]);
		expect(inside).toEqual(two);
		expect(prepared.map((one: { slug: string; questions: unknown[]; outline: { sections: unknown[] } }) => [one.slug, one.questions.length > 5, one.outline.sections.length > 2])).toEqual(two.papers.map((paper) => [paper.slug, true, true]));
		from(two.papers[1]!.slug);
		await expect(wholeIndex(two, () => undefined)).rejects.toThrow();
	} finally { globalThis.fetch = real; }
});

test("an answer reaches the learner's record with whether there was help, and words nobody judged wait", async () => {
	await recordAnswer("A paper for this test", { question: "Why?", answer: "Because", credit: 1, helped: false });
	await recordAnswer("A paper for this test", { question: "Why with help?", answer: "Because", credit: 0.5, helped: true });
	await recordAnswer("A paper for this test", { question: "You say it.", answer: "In my words", helped: true });
	const { keatingStorage } = await import("../hooks/keating-storage");
	const checks = (await keatingStorage.getQuestionChecks("A paper for this test")).map(({ question: asked, score, grading, assisted }) => [asked, score, grading, assisted]);
	expect(checks.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([["Why with help?", 0.5, "auto", true], ["Why?", 1, "auto", undefined], ["You say it.", undefined, "pending", true]]);
});
