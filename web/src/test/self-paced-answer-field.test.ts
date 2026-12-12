import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, test } from "bun:test";
import type { Complete } from "../keating/self-paced/agent";
import { createCourse, validateCourseSource, type ActivityMaterial } from "../keating/self-paced/contract";
import { answerFieldAfterSubmit, recordRead, submitAnswer } from "../keating/self-paced/controller";
import { createSelfPacedStore } from "../keating/self-paced/store";

// The self-paced page keeps one answer field per question. While an answer is being marked
// ("Marking…") the field stays editable. What the field holds once the submit settles is
// answerFieldAfterSubmit(submitted, current, saved), where `saved` is set by submitAnswer's onSaved.

const T0 = Date.parse("2026-11-10T09:00:00Z");
const plan = {
	title: "Scaled dot-product attention",
	promise: "Implement attention and explain why it is scaled.",
	prerequisites: [],
	activities: [
		{ id: "idea", title: "The idea of attention", kind: "learn", purpose: "Explain query, key and value.", source: { label: "Section 3.2" }, dependsOn: [] },
		{ id: "practice", title: "Compute a small example", kind: "practice", purpose: "Compute attention weights by hand.", source: { label: "Section 3.2.1" }, dependsOn: ["idea"] },
		{ id: "apply", title: "Attention over a new sequence", kind: "transfer", purpose: "Apply attention to an unseen case.", source: { label: "Section 3.2.1" }, dependsOn: ["practice"] },
	],
};
const source = validateCourseSource({ kind: "paper", title: "Attention Is All You Need", url: "https://arxiv.org/abs/1706.03762", excerpt: "We propose the Transformer…" });
const material: ActivityMaterial = {
	id: "c1:practice", courseId: "c1", activityId: "practice", fingerprint: "f", preparedAt: T0, model: "test-model", tokens: 100, groundedIn: "excerpt",
	explanation: "An explanation.", questions: [{ id: "q1", prompt: "Why scale?", rubric: "Mentions large dot products.", hint: "Think about softmax." }],
};
const none = { hintShown: false, materialVisible: false };
const verdict: Complete = async () => ({ text: JSON.stringify({ verdict: "met", feedback: "Feedback." }), tokens: 50, model: "m" });

let dbCount = 0;
async function openPractice() {
	const store = createSelfPacedStore(new IDBFactory(), `self-paced-answer-field-${++dbCount}`);
	await store.putCourse(createCourse(plan, source, { id: "c1", now: T0, by: "agent", status: "active" }));
	await recordRead(store, "c1", "idea", T0);
	return store;
}

/** Submits `submitted` as the page does and returns the field afterwards plus what was stored. */
async function submitFromField(submitted: string, complete: Complete, typeWhileMarking?: string, activityId = "practice") {
	const store = await openPractice();
	let field = submitted;
	let saved = false;
	const marking: Complete = async (context, options) => {
		if (typeWhileMarking !== undefined) field = typeWhileMarking;
		return complete(context, options);
	};
	const failure = await submitAnswer(store, { courseId: "c1", activityId, questionId: "q1", answer: submitted, help: none }, material, marking, { now: T0 + 1, onSaved: () => { saved = true; } })
		.then(() => undefined, (error: unknown) => error);
	field = answerFieldAfterSubmit(submitted, field, saved);
	const attempts = (await store.listEvidence("c1")).filter(record => record.questionId === "q1");
	return { field, saved, failure, attempts };
}

describe("the self-paced answer field after a submit", () => {
	test("text typed while the answer is being marked stays in the field", async () => {
		const result = await submitFromField("weights 0.5 and 0.5", verdict, "weights 0.5 and 0.5, because the keys match");
		expect(result.field).toBe("weights 0.5 and 0.5, because the keys match");
		expect(result.attempts).toMatchObject([{ answer: "weights 0.5 and 0.5", verdict: "met" }]);
	});

	test("a marked answer the learner left alone empties the field", async () => {
		const result = await submitFromField("weights 0.5 and 0.5", verdict);
		expect(result).toMatchObject({ field: "", saved: true, failure: undefined });
		expect(result.attempts).toMatchObject([{ answer: "weights 0.5 and 0.5", verdict: "met" }]);
	});

	test("an answer saved but not marked empties the field; the saved attempt keeps the text for marking later", async () => {
		const result = await submitFromField("weights 0.5 and 0.5", async () => { throw new Error("marking code missing after a deploy"); });
		expect(result.failure).toBeInstanceOf(Error);
		expect(result).toMatchObject({ field: "", saved: true });
		expect(result.attempts).toHaveLength(1);
		expect(result.attempts[0]).toMatchObject({ answer: "weights 0.5 and 0.5" });
		expect(result.attempts[0]!.verdict).toBeUndefined();
	});

	test("an answer that was not saved stays in the field", async () => {
		const result = await submitFromField("my answer", verdict, undefined, "apply");
		expect(String(result.failure)).toMatch(/not open yet/);
		expect(result).toMatchObject({ field: "my answer", saved: false });
		expect(result.attempts).toHaveLength(0);
	});
});
