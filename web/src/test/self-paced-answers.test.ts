import "fake-indexeddb/auto";
import { describe, expect, test } from "bun:test";
import type { UiDocumentNode } from "@keating/learner-contracts";
import { RECALL_DELAY_HOURS } from "../../../shared/evidence";
import { createPrepare, type Complete } from "../keating/self-paced/agent";
import { courseProgress, type BankEntry, type CourseEvidence, type MaterialQuestion } from "../keating/self-paced/contract";
import { compareAnswer, hasFreshNotes, recordOutcome, recordRead, reviewAnswer, submitAnswer, type AnswerOptions } from "../keating/self-paced/controller";
import { prepareAgain, runCoursePreparation } from "../keating/self-paced/jobs";
import { remember, type Remember, type Reviewer } from "../keating/self-paced/marking";
import { keyedResponse } from "../keating/self-paced/questions";
import { freshStore, HOUR, inWords, judged, materialFor, selfPacedCourse, T0, WRITTEN } from "./fixtures/self-paced";

const none = { hintShown: false, materialVisible: false };
const exclusive = async <T,>(_name: string, work: () => Promise<T>) => work();
const material = materialFor("practice");
const [choice, gap, open] = material.questions as [MaterialQuestion, MaterialQuestion, MaterialQuestion];
const wrong = { questionId: choice.id, type: "choice" as const, optionIds: [choice.choices!.find(({ id }) => id !== choice.correctAnswer)!.id] };

/** The course with its first activity read, so that practice is open. What Keating hears about the learner is listed. */
async function underWay(finished = false) {
	const store = freshStore();
	const course = selfPacedCourse();
	await store.putCourse(course);
	await recordRead(store, "c1", "idea", T0);
	const heard: Array<Parameters<Remember>> = [];
	const options = (now: number, rest: AnswerOptions = {}): AnswerOptions => ({ now, remember: async (...told) => { heard.push(told); }, review: async () => undefined, ...rest });
	const answer = (question: MaterialQuestion, now: number, rest: AnswerOptions = {}, help = none, activityId = "practice") =>
		submitAnswer(store, { courseId: "c1", activityId, response: question.rubric ? inWords(question, "Dot products grow with the size of the keys.") : keyedResponse(question)!, help }, activityId === "practice" ? material : materialFor(activityId), options(now, rest));
	if (finished) for (const [at, question] of [choice, gap].entries()) await answer(question, T0 + 1 + at);
	const answers = async () => (await store.listEvidence("c1")).filter(({ questionId }) => questionId).sort((a, b) => a.at - b.at);
	const progress = async (now: number) => courseProgress((await store.getCourse("c1"))!, await store.listEvidence("c1"), now);
	return { store, course, heard, options, answer, answers, progress };
}

describe("a question with a key", () => {
	test("is settled at once by the shared grader, and kept with what was asked and answered", async () => {
		const { answer, answers, heard } = await underWay();
		const saved = await answer(choice, T0 + 1, { review: async () => { throw new Error("no judge is asked"); } });
		expect(saved).toMatchObject({ kind: "independent", verdict: "met", by: "key", prompt: choice.prompt, answer: "Large scores push softmax into flat regions", response: keyedResponse(choice)!, help: none });
		expect(await answers()).toEqual([saved]);
		expect(heard).toHaveLength(1);
		expect(heard[0]!.slice(1, 3)).toEqual([saved, 1]);
	});

	test("answered wrongly, it says so and completes nothing", async () => {
		const { store, options, progress } = await underWay();
		for (const now of [T0 + 1, T0 + 2]) expect(await submitAnswer(store, { courseId: "c1", activityId: "practice", response: wrong, help: none }, material, options(now))).toMatchObject({ verdict: "not-met" });
		expect((await progress(T0 + 3))[1]).toMatchObject({ state: "available", right: 0 });
	});

	test("two different questions answered correctly complete the activity", async () => {
		const { answer, progress } = await underWay();
		await answer(choice, T0 + 1);
		expect((await progress(T0 + 2))[1]).toMatchObject({ state: "available", right: 1 });
		await answer(gap, T0 + 2);
		expect((await progress(T0 + 3))[1]).toMatchObject({ state: "done", right: 2 });
	});

	test("the answer that was on screen not long ago does not count when it is given back", async () => {
		const { store, options, answer } = await underWay();
		await submitAnswer(store, { courseId: "c1", activityId: "practice", response: wrong, help: none }, material, options(T0 + 1));
		expect(await answer(choice, T0 + HOUR)).toMatchObject({ verdict: "met", kind: "assisted" });
		expect(await answer(choice, T0 + (RECALL_DELAY_HOURS + 2) * HOUR)).toMatchObject({ verdict: "met", kind: "independent" });
	});
});

describe("help", () => {
	test("a hint or the notes in view make an answer one with help", async () => {
		const { answer, progress } = await underWay();
		expect(await answer(choice, T0 + 1, {}, { hintShown: true, materialVisible: false })).toMatchObject({ kind: "assisted", verdict: "met" });
		expect(await answer(gap, T0 + 2, {}, { hintShown: false, materialVisible: true })).toMatchObject({ kind: "assisted", verdict: "met" });
		expect((await progress(T0 + 3))[1]).toMatchObject({ state: "available", right: 0 });
	});

	test("notes closed again just before are still help from memory, until hours have passed", async () => {
		const { store, answer, answers } = await underWay(true);
		const recallAt = T0 + (RECALL_DELAY_HOURS + 1) * HOUR;
		const [recallQuestion] = materialFor("recall").questions as [MaterialQuestion];
		await recordRead(store, "c1", "recall", recallAt);
		const recall = selfPacedCourse().activities[2]!;
		expect(hasFreshNotes(selfPacedCourse(), recall, await store.listEvidence("c1"), recallAt + 1)).toBe(true);
		expect(await answer(recallQuestion, recallAt + 1, {}, none, "recall")).toMatchObject({ kind: "assisted" });
		expect(await answer(recallQuestion, recallAt + 13 * HOUR, {}, none, "recall")).toMatchObject({ kind: "recall" });
		expect((await answers()).at(-1)).toMatchObject({ activityId: "recall", verdict: "met" });
	});

	test("notes of the work that is asked about help from memory as much as its own", async () => {
		const { store, answer } = await underWay(true);
		const recallAt = T0 + (RECALL_DELAY_HOURS + 1) * HOUR;
		const [first, second] = materialFor("recall").questions as [MaterialQuestion, MaterialQuestion];
		// It goes back to the practice, and the practice to these.
		await recordRead(store, "c1", "idea", recallAt);
		expect(await answer(first, recallAt + 1, {}, none, "recall")).toMatchObject({ kind: "assisted" });
		expect(await answer(second, recallAt + 13 * HOUR, {}, none, "recall")).toMatchObject({ kind: "recall" });
	});

	test("practice may follow right after reading", async () => {
		const { store, answer } = await underWay();
		await recordRead(store, "c1", "practice", T0 + 1);
		expect(await answer(choice, T0 + 2)).toMatchObject({ kind: "independent" });
	});
});

describe("an answer in words", () => {
	test("is saved before anybody reads it, so a reading that fails loses nothing and can be asked for again", async () => {
		const { store, answer, answers, heard, options } = await underWay();
		let whenAsked: CourseEvidence[] = [];
		let wasSaved = false;
		const failing: Reviewer = async () => { whenAsked = await answers(); expect(wasSaved).toBe(true); throw new Error("network down"); };
		await expect(answer(open, T0 + 1, { review: failing, onSaved: () => { wasSaved = true; } })).rejects.toThrow("network down");
		expect(whenAsked).toMatchObject([{ answer: "Dot products grow with the size of the keys.", kind: "independent" }]);
		const [saved] = await answers() as [CourseEvidence];
		expect(saved.verdict).toBeUndefined();
		// It is in the learner's history already, as one that nobody has settled.
		expect(heard).toHaveLength(1);
		expect(heard[0]![2]).toBeUndefined();

		const asked: unknown[] = [];
		const settled = await reviewAnswer(store, saved, open, options(T0 + 5, { review: async (input) => { asked.push(input); return judged(saved.id, 1, true); } }));
		expect(asked).toEqual([{ id: saved.id, question: open.prompt, learnerAnswer: saved.answer!, rubric: open.rubric! }]);
		expect(settled).toMatchObject({ id: saved.id, at: saved.at, verdict: "met", by: "model" });
		// The same record is settled. There is no second attempt.
		expect(await answers()).toEqual([settled]);
		expect(heard.map(([, evidence, credit]) => [evidence.id, credit])).toEqual([[saved.id, undefined], [saved.id, 1]]);
	});

	test("an estimate is kept and shown, and settles nothing", async () => {
		const { answer, answers, progress } = await underWay();
		const saved = await answer(open, T0 + 1, { review: async ({ id }) => judged(id, 1, false) });
		expect(saved.judgement?.evidenceKind).toBe("model-estimate");
		expect(saved.verdict).toBeUndefined();
		expect(await answers()).toEqual([saved]);
		expect((await progress(T0 + 2))[1]).toMatchObject({ state: "available", right: 0 });
	});

	test("a grade from a judge that was measured counts next to a question with a key", async () => {
		const { answer, progress } = await underWay();
		await answer(choice, T0 + 1);
		await answer(open, T0 + 2, { review: async ({ id }) => judged(id, 1, true) });
		expect((await progress(T0 + 3))[1]).toMatchObject({ state: "done", right: 2 });
	});

	test("part of the credit is a part, and not a pass", async () => {
		const { answer } = await underWay();
		expect(await answer(open, T0 + 1, { review: async ({ id }) => judged(id, 0.5, true) })).toMatchObject({ verdict: "partly", by: "model" });
	});

	test("without a judge the learner compares for themselves, which is help at most", async () => {
		const { store, answer, options, heard, progress } = await underWay();
		const saved = await answer(open, T0 + 1);
		expect([saved.verdict, saved.judgement]).toEqual([undefined, undefined]);
		const compared = await compareAnswer(store, saved, "met", options(T0 + 2));
		expect(compared).toMatchObject({ id: saved.id, verdict: "met", by: "learner", kind: "assisted" });
		// Their own opinion is not a grade in their history either.
		expect(heard.at(-1)![2]).toBeUndefined();
		expect((await progress(T0 + 3))[1]).toMatchObject({ state: "available", right: 0 });
	});
});

describe("answers that cannot be taken", () => {
	test("a closed activity, an empty answer and a question that is gone leave no trace", async () => {
		const { store, answer, answers, options, heard } = await underWay();
		let saved = 0;
		const count = { onSaved: () => { saved += 1; } };
		await expect(answer(materialFor("apply").questions[0]!, T0 + 1, count, none, "apply")).rejects.toThrow(/not open yet/);
		await expect(answer(materialFor("recall").questions[0]!, T0 + 1, count, none, "recall")).rejects.toThrow(/not open yet/);
		await expect(submitAnswer(store, { courseId: "c1", activityId: "practice", response: inWords(open, "   "), help: none }, material, options(T0 + 1, count))).rejects.toThrow(/Write an answer/);
		await expect(submitAnswer(store, { courseId: "c1", activityId: "practice", response: inWords({ id: "nope" }, "x"), help: none }, material, options(T0 + 1, count))).rejects.toThrow(/no longer part/);
		await expect(submitAnswer(store, { courseId: "gone", activityId: "practice", response: inWords(open, "x"), help: none }, material, options(T0 + 1, count))).rejects.toThrow(/no longer part/);
		expect([saved, (await answers()).length, heard.length]).toEqual([0, 0, 0]);
	});

	test("an answer that does not reach the learner's history is still in the course", async () => {
		const { answer, answers } = await underWay();
		await answer(choice, T0 + 1, { remember: async () => { throw new Error("the other database is full"); } });
		expect(await answers()).toMatchObject([{ verdict: "met" }]);
	});
});

describe("an exercise", () => {
	const challenge: UiDocumentNode = { type: "coding-challenge", id: "practice-do-1", title: "Write the weights", prompt: "Return the weights.", language: "javascript", entrypoint: "weights", starterCode: "function weights() {}", tests: [{ id: "t1", label: "Two", args: [[2, 2]], expected: [0.5, 0.5] }] };

	test("with tests settles itself, and trying again is how it is done, not help", async () => {
		const { store, options, answer, progress } = await underWay();
		const run = (credit: number, now: number) => recordOutcome(store, { courseId: "c1", activityId: "practice", help: none, outcome: { answer: "function weights(s) { return s; }", credit } }, challenge, options(now));
		expect(await run(0, T0 + 1)).toMatchObject({ verdict: "not-met", kind: "independent", by: "key", questionId: "practice-do-1", prompt: "Write the weights" });
		expect(await run(1, T0 + 2)).toMatchObject({ verdict: "met", kind: "independent" });
		await answer(choice, T0 + 3);
		expect((await progress(T0 + 4))[1]).toMatchObject({ state: "done", right: 2 });
	});

	test("whose answer was on screen does not count when it is given back", async () => {
		const { store, options } = await underWay();
		const node: UiDocumentNode = { type: "question", ...choice };
		const outcome = (credit: number, now: number) => recordOutcome(store, { courseId: "c1", activityId: "practice", help: none, outcome: { answer: "An answer", credit } }, node, options(now));
		await outcome(0, T0 + 1);
		expect(await outcome(1, T0 + 2)).toMatchObject({ verdict: "met", kind: "assisted" });
	});

	test("without a right answer is kept as work and settles nothing", async () => {
		const { store, options } = await underWay();
		const saved = await recordOutcome(store, { courseId: "c1", activityId: "practice", help: none, outcome: { answer: "I set the size to 64." } }, challenge, options(T0 + 1));
		expect([saved.verdict, saved.by]).toEqual([undefined, undefined]);
	});
});

describe("other questions", () => {
	const written = (prompt: string) => ({ ...WRITTEN, questions: WRITTEN.questions.map((question) => ({ ...question, prompt: `${prompt} ${question.prompt}` })) });

	test("replace the ones that are there once they have come, and the answers stay", async () => {
		const { store, course, answer, answers } = await underWay();
		await store.putMaterial(material);
		await answer(choice, T0 + 1);
		await prepareAgain(store, course, "practice", T0 + 2);
		expect((await store.listMaterials("c1"))[0]).toEqual(material);

		const requests: string[] = [];
		const complete: Complete = async ({ messages }) => { requests.push(JSON.stringify(messages)); return { text: JSON.stringify(written("Again:")), tokens: 700, model: "m" }; };
		expect(await runCoursePreparation({ store, courseId: "c1", prepare: createPrepare(store, complete), exclusive, now: () => T0 + 3 })).toBe("drained");
		const [next] = await store.listMaterials("c1");
		expect(next!.questions.every(({ prompt }) => prompt.startsWith("Again:"))).toBe(true);
		// The model was told what the learner has seen, and no old answer is taken for one to a new question.
		for (const { prompt } of material.questions) expect(requests[0]).toContain(prompt.replace(/"/g, '\\"'));
		expect(next!.questions.some(({ id }) => id === choice.id)).toBe(false);
		expect(await answers()).toMatchObject([{ questionId: choice.id, prompt: choice.prompt, verdict: "met" }]);
		expect((await store.getCourse("c1"))!.budget.usedTokens).toBe(700);
		// Done is done: the queue does not go round again.
		expect(await runCoursePreparation({ store, courseId: "c1", prepare: createPrepare(store, complete), exclusive, now: () => T0 + 4 })).toBe("idle");
	});

	test("that cannot be made leave the old ones in place", async () => {
		const { store, course } = await underWay();
		await store.putMaterial(material);
		await prepareAgain(store, course, "practice", T0 + 2);
		const failing: Complete = async () => { throw new Error("rate limited"); };
		await runCoursePreparation({ store, courseId: "c1", prepare: createPrepare(store, failing), exclusive, now: () => T0 + 3 });
		expect(await store.listMaterials("c1")).toEqual([material]);
		expect((await store.listJobs("c1"))[0]).toMatchObject({ status: "failed", error: "rate limited" });
	});
});

test("answers reach the learner's own history under what the course is about, once each, and say when there was help", async () => {
	const { store, answer } = await underWay();
	const course = selfPacedCourse({ source: { kind: "paper", title: "A paper of this test" } });
	await store.putCourse(course);
	const keep: AnswerOptions = { remember };
	await answer(choice, T0 + 1, keep);
	await answer(gap, T0 + 2, keep, { hintShown: true, materialVisible: false });
	const saved = await answer(open, T0 + 3, keep);
	const checks = async () => (await (await import("../hooks/keating-storage")).keatingStorage.getQuestionChecks("A paper of this test")).sort((a, b) => a.createdAt - b.createdAt)
		.map(({ question, score, grading, assisted, createdAt }) => ({ question, score, grading, assisted, createdAt }));
	expect(await checks()).toEqual([
		{ question: choice.prompt, score: 1, grading: "auto", assisted: undefined, createdAt: T0 + 1 },
		{ question: gap.prompt, score: 1, grading: "auto", assisted: true, createdAt: T0 + 2 },
		{ question: open.prompt, score: undefined, grading: "pending", assisted: undefined, createdAt: T0 + 3 },
	]);
	await reviewAnswer(store, saved, open, { now: T0 + 4, remember, review: async () => judged(saved.id, 0.5, true) });
	expect((await checks()).slice(2)).toEqual([{ question: open.prompt, score: 0.5, grading: "model", assisted: undefined, createdAt: T0 + 3 }]);
});

test("a question out of a repository's bank tells its repository as well", async () => {
	const { store, course } = await underWay();
	const about = { id: choice.id, kind: "read", difficulty: "easy", module: "src", stopId: null, citations: [] } as unknown as BankEntry;
	const heard: unknown[] = [];
	await submitAnswer(store, { courseId: course.id, activityId: "practice", response: keyedResponse(choice)!, help: none }, { ...material, questions: [{ ...choice, about }] }, { now: T0 + 1, remember: async (...told) => { heard.push(told[3]); } });
	expect(heard).toEqual([about]);
});
