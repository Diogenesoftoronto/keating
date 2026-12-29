import { IDBFactory } from "fake-indexeddb";
import type { UiQuestionGroupResponse } from "@keating/learner-contracts";
import type { BrowserQuestionJudgement } from "../../keating/judgement/browser-grading";
import { createCourse, validateCourseSource, type ActivityMaterial, type MaterialQuestion, type SelfPacedCourse } from "../../keating/self-paced/contract";
import type { PreparedMaterial } from "../../keating/self-paced/jobs";
import { readQuestions } from "../../keating/self-paced/questions";
import { createSelfPacedStore, type SelfPacedStore } from "../../keating/self-paced/store";

export const HOUR = 3_600_000;
export const T0 = Date.parse("2026-11-10T09:00:00Z");

export const PLAN = {
	title: "Scaled dot-product attention",
	promise: "Implement attention and explain why it is scaled.",
	prerequisites: ["Matrix multiplication", "Softmax"],
	activities: [
		{ id: "idea", title: "The idea of attention", kind: "learn", purpose: "Explain what query, key and value are.", source: { label: "Section 3.2" }, dependsOn: [] },
		{ id: "practice", title: "Compute a small example", kind: "practice", purpose: "Compute attention weights by hand.", source: { label: "Section 3.2.1" }, dependsOn: ["idea"] },
		{ id: "recall", title: "Recall the formula", kind: "recall", purpose: "State the formula from memory.", source: { label: "Equation 1" }, dependsOn: ["practice"] },
		{ id: "apply", title: "Attention over a new sequence", kind: "transfer", purpose: "Apply attention to an unseen case.", source: { label: "Section 3.2.1" }, dependsOn: ["practice"] },
	],
};
export const SOURCE = validateCourseSource({ kind: "paper", title: "Attention Is All You Need", url: "https://arxiv.org/abs/1706.03762", excerpt: "We propose the Transformer…" });

/** The course, approved and under way. */
export function selfPacedCourse(overrides: Partial<SelfPacedCourse> = {}): SelfPacedCourse {
	return { ...createCourse(PLAN, SOURCE, { id: "c1", now: T0, by: "agent", status: "active" }), ...overrides };
}

let stores = 0;
/** A store of its own for every test. */
export const freshStore = (): SelfPacedStore => createSelfPacedStore(new IDBFactory(), `self-paced-test-${++stores}`);

/** What a model writes for one activity: two questions with a key and one that only words can answer. */
export const WRITTEN = {
	explanation: "An explanation.",
	questions: [
		{ kind: "multiple_choice", prompt: "Why are the scores divided by the root of d_k?", choices: ["Large scores push softmax into flat regions", "It makes the sums exact", "It orders the keys"], answer: "Large scores push softmax into flat regions", explanation: "There the gradient is tiny.", hint: "Think about softmax." },
		{ kind: "fill_in", prompt: "Scores 2 and 2 give each value a weight of ____.", answers: ["0.5"], explanation: "Equal scores share the weight.", hint: "The weights add up to 1." },
		{ kind: "open", prompt: "Why does the size of the keys matter?", rubric: "Mentions large dot products and small gradients.", hint: "Think about variance." },
	],
};

export const questionsFor = (activityId: string): MaterialQuestion[] => readQuestions(WRITTEN.questions, activityId, []);

export const prepared = (tokens = 1_000, activityId = "practice"): PreparedMaterial =>
	({ explanation: WRITTEN.explanation, questions: questionsFor(activityId), groundedIn: "excerpt", model: "test-model", tokens });

export const materialFor = (activityId: string, rest: Partial<ActivityMaterial> = {}): ActivityMaterial =>
	({ id: `c1:${activityId}`, courseId: "c1", activityId, fingerprint: "f", ...prepared(1_000, activityId), preparedAt: T0, ...rest });

export const inWords = (question: { id: string }, answer: string): UiQuestionGroupResponse => ({ questionId: question.id, type: "text", answer });

/** What the judge says: a grade it was measured for, or an estimate that settles nothing. */
export const judged = (id: string, credit: number, isMeasured: boolean): BrowserQuestionJudgement => {
	const verdict = credit === 1 ? "correct" : credit === 0 ? "incorrect" : "partial";
	return {
		final: { id, verdict: isMeasured ? verdict : "abstain", credit: isMeasured ? credit : null, grading: isMeasured ? "model" : "pending", tier: "typed-judgement", source: "proxy", evidenceQuote: null, rubricSource: "authored", attempts: [] } as unknown as BrowserQuestionJudgement["final"],
		proposal: isMeasured ? null : { verdict, credit, evidenceQuote: null, backend: { model: "test-judge" } } as unknown as BrowserQuestionJudgement["proposal"],
		evidenceKind: isMeasured ? "calibrated-model-grade" : "model-estimate",
	};
};
