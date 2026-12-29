import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { UiAction, UiDocument, UiQuestion, UiQuestionGroupResponse } from "@keating/learner-contracts";
import { KeatingStorage, type QuestionCheckRecord } from "../keating/storage";

const AT = "2026-08-11T00:00:00.000Z";
const options = (...ids: string[]) => ids.map((id) => ({ id, label: `Label ${id}` }));
const ORDERING: UiQuestion = { id: "steps", kind: "ordering", prompt: "Put the request in order.",
	items: ["the cache answers, or misses", "the client asks", "the database replies"],
	correctAnswers: ["the client asks", "the cache answers, or misses", "the database replies"] };
const BLANKS: UiQuestion = { id: "gaps", kind: "blanks", prompt: "The ___ maps to a ___.", blanks: [{}, {}], correctAnswers: ["key", "value"] };
const STATES: UiQuestion = { id: "states", kind: "classification", prompt: "Sort the forms of water.", items: ["ice", "snow", "steam"],
	choices: options("solid", "gas"), correctAnswers: ["solid", "solid", "gas"] };
const CHOICE: UiQuestion = { id: "pick", kind: "choice", prompt: "Which property applies?", choices: options("atomic", "eventual"),
	correctAnswer: "atomic", allowText: true };

function document(node: UiDocument["nodes"][number]): UiDocument {
	return { schemaVersion: 1, id: "lesson", revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], nodes: [node], createdAt: AT, updatedAt: AT };
}

/** The records one submission leaves in a new learner's storage. */
async function saved(action: Record<string, unknown>, node: UiDocument["nodes"][number]): Promise<QuestionCheckRecord[]> {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	const storage = new KeatingStorage();
	await storage.materializeCanonicalOpenUiAction({ schemaVersion: 1, documentId: "lesson", documentRevision: 0, idempotencyKey: "once", ...action } as UiAction,
		document(node), AT);
	return storage.getQuestionChecks();
}

const alone = async (question: UiQuestion, answer: unknown) =>
	(await saved({ type: "submit-answer", nodeId: question.id, answer }, { ...question, type: "question" }))[0]!;
const grouped = async (question: UiQuestion, response: Record<string, unknown>) =>
	(await saved({ type: "submit-question-group", nodeId: "group", responses: [{ questionId: question.id, ...response }] as UiQuestionGroupResponse[] },
		{ type: "question-group", id: "group", questions: [question] }))[0]!;

describe("the saved grade of a structured answer", () => {
	test("only the key's order is right, alone or in a group", async () => {
		const right = ORDERING.correctAnswers!, wrong = ORDERING.items!;
		expect(await alone(ORDERING, right)).toMatchObject({ grading: "auto", score: 1 });
		expect(await alone(ORDERING, wrong)).toMatchObject({ grading: "auto", score: 0 });
		expect(await grouped(ORDERING, { type: "order", items: right })).toMatchObject({ grading: "auto", score: 1 });
		expect(await grouped(ORDERING, { type: "order", items: wrong })).toMatchObject({ grading: "auto", score: 0 });
	});

	test("swapped blanks are wrong", async () => {
		expect(await alone(BLANKS, ["Key ", "value"])).toMatchObject({ grading: "auto", score: 1 });
		expect(await alone(BLANKS, ["value", "key"])).toMatchObject({ grading: "auto", score: 0 });
		expect(await grouped(BLANKS, { type: "blanks", answers: ["value", "key"] })).toMatchObject({ grading: "auto", score: 0 });
	});

	test("a wrong row is wrong even when its option is right elsewhere", async () => {
		const rows = (...ids: string[]) => ids.map((optionId, index) => ({ item: STATES.items![index]!, optionId }));
		expect(await alone(STATES, rows("solid", "solid", "gas"))).toMatchObject({ grading: "auto", score: 1 });
		expect(await alone(STATES, rows("solid", "gas", "gas"))).toMatchObject({ grading: "auto", score: 0 });
		expect(await grouped(STATES, { type: "rows", rows: rows("solid", "gas", "gas") })).toMatchObject({ grading: "auto", score: 0 });
	});

	test("words the learner wrote instead of choosing wait for the teacher", async () => {
		const check = await grouped(CHOICE, { type: "choice", optionIds: [], text: "Both can hold at once." });
		expect(check).toMatchObject({ answer: "Both can hold at once.", grading: "pending" });
		expect(check.score).toBeUndefined();
	});

	test("a key that names no possible order never marks the learner wrong", async () => {
		const broken = { ...ORDERING, correctAnswers: ["the client asks", "the server restarts", "the database replies"] };
		expect((await alone(broken, broken.items)).grading).toBe("pending");
	});
});

describe("the saved grades of a finished quiz", () => {
	const questions: UiQuestion[] = [ORDERING, STATES, CHOICE, { id: "why", kind: "short_answer", prompt: "Why cache?", correctAnswer: "Reads repeat." }];
	const finish = (answers: Record<string, string>, claimed: Record<string, unknown>) => saved({
		type: "complete-quiz", nodeId: "quiz", resultId: "quiz-result",
		answers: questions.flatMap(({ id }) => answers[id] === undefined ? [] : [{ questionId: id, answer: answers[id] }]),
		score: 0, partialCreditPoints: 0, partialCredits: {}, timing: { totalMs: 0, perQuestionMs: {} },
		flaggedQuestionIds: [], pendingGradeQuestionIds: [], skippedQuestionIds: [], ...claimed,
	}, { type: "quiz", id: "quiz", title: "Caching", questions });
	const outcome = (checks: QuestionCheckRecord[]) =>
		Object.fromEntries(questions.map(({ id, prompt }) => {
			const check = checks.find((candidate) => candidate.question === prompt)!;
			return [id, check.score ?? check.grading];
		}));

	test("are worked out from the answers, not from the credit a client claims", async () => {
		const checks = await finish({ steps: ORDERING.items!.join(","), states: "ice:solid; snow:solid; steam:gas", pick: "eventual", why: "It is faster." },
			{ score: 4, partialCreditPoints: 4, partialCredits: { steps: 1, states: 0, pick: 1, why: 1 } });
		expect(outcome(checks)).toEqual({ steps: 0, states: 1, pick: 0, why: "pending" });
	});

	test("count a skipped question as not known, and a repeated reference answer as known", async () => {
		const checks = await finish({ steps: ORDERING.correctAnswers!.join(","), states: "ice:solid; snow:gas; steam:gas", why: "reads repeat." },
			{ skippedQuestionIds: ["pick"], pendingGradeQuestionIds: ["why"] });
		expect(outcome(checks)).toEqual({ steps: 1, states: 0, pick: 0, why: 1 });
	});
});
