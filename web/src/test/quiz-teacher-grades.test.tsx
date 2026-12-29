import { beforeEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiAction, UiActionReceipt, UiDocument } from "@keating/learner-contracts";
import { buildExamCompletion } from "../components/exam/attempt";
import { QuizGradesContext } from "../components/quiz-grades-context";
import { createAssessmentTools } from "../keating/browser-tools/assessment";
import type { QuizGradePayload } from "../keating/core";
import { teachingDraftEvidence } from "../keating/judgement/draft-evidence";
import { quizResultId } from "../keating/openui/quiz-progress";
import { SharedUiDocumentRenderer } from "../keating/openui/shared-renderer";
import { loadCompleteLearnerStartupContext } from "../keating/session-start-hooks";
import { KeatingStorage } from "../keating/storage";

const AT = Date.parse("2026-08-11T00:00:00.000Z");
let storage: KeatingStorage;

beforeEach(() => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	storage = new KeatingStorage();
	storage.setCurrentSessionId("chat");
});

/** Lessons name their own quiz, and most of them name it `quiz`. */
function lesson(id: string, title: string): UiDocument {
	return { schemaVersion: 1, id, revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: new Date(AT).toISOString(), updatedAt: new Date(AT).toISOString(),
		nodes: [{ type: "quiz", id: "quiz", title, questions: [
			{ id: "q1", kind: "true_false", prompt: "Is the cache a copy?", choices: [{ id: "true", label: "True" }, { id: "false", label: "False" }], correctAnswer: "true" },
			{ id: "q2", kind: "short_answer", prompt: "Why does the cache expire?", correctAnswer: "Entries go stale." },
		] }] };
}

async function submit(source: UiDocument, minute: number, resultId = quizResultId(source.id, "quiz")): Promise<UiActionReceipt> {
	const action = { schemaVersion: 1, type: "complete-quiz", documentId: source.id, documentRevision: 0, nodeId: "quiz", resultId, idempotencyKey: `submit-${source.id}`,
		answers: [{ questionId: "q1", answer: "true" }, { questionId: "q2", answer: "It frees memory." }], score: 1, partialCreditPoints: 1, partialCredits: { q1: 1 },
		timing: { totalMs: 0, perQuestionMs: {} }, flaggedQuestionIds: [], pendingGradeQuestionIds: ["q2"], skippedQuestionIds: [] } as UiAction;
	return (await storage.materializeCanonicalOpenUiAction(action, source, new Date(AT + minute * 60_000).toISOString())).receipt;
}

async function grade(resultId: string, verdicts: Record<string, string>): Promise<{ text: string; payload?: QuizGradePayload }> {
	const tool = createAssessmentTools(storage, async () => []).find(({ name }) => name === "grade_quiz")!;
	const result = await tool.execute("call", { result_id: resultId, grades: Object.entries(verdicts).map(([question_id, verdict]) => ({ question_id, verdict })) });
	const text = result.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
	const tag = /<keating-quiz-grade json=(".*") \/>/.exec(text);
	return { text, payload: tag ? JSON.parse(JSON.parse(tag[1]!)) : undefined };
}

const open = async () => Object.fromEntries((await storage.getQuestionChecks()).filter(({ question }) => question.startsWith("Why")).map(({ topic, grading, score }) => [topic, score ?? grading]));

test("the teacher's verdict on a lesson quiz reaches the learner's record", async () => {
	const { action } = await submit(lesson("first", "Caching"), 0);
	expect(await open()).toEqual({ Caching: "pending" });
	const before = (await storage.getLearnerState()).topicProfiles[0]!.mastery;
	expect((await grade((action as { resultId: string }).resultId, { q2: "partial" })).text).toContain("Recorded 1 open-ended grade");
	expect(await open()).toEqual({ Caching: 0.5 });
	expect((await storage.getLearnerState()).topicProfiles[0]!.mastery).toBeLessThan(before!);
});

test("two quizzes in one chat keep their own verdicts, on the record and on their cards", async () => {
	const [first, second] = [lesson("first", "Caching"), lesson("second", "Queues")];
	const receipts = [await submit(first, 0), await submit(second, 5)];
	const { payload } = await grade(quizResultId("first", "quiz"), { q2: "correct" });
	expect(await open()).toEqual({ Caching: 1, Queues: "pending" });
	const card = (source: UiDocument, receipt: UiActionReceipt) => renderToStaticMarkup(<QuizGradesContext.Provider value={{ grades: { [payload!.resultId]: payload!.grades }, applyGrades() {} }}>
		<SharedUiDocumentRenderer document={source} receipts={[receipt]} />
	</QuizGradesContext.Provider>);
	expect(card(first, receipts[0]!)).not.toContain("awaiting grading");
	expect(card(second, receipts[1]!)).toContain("1 awaiting grading");
});

test("a quiz submitted under the old shared id takes the verdict meant for the newest one", async () => {
	const records = storage as unknown as { put(store: string, record: object): Promise<string> };
	for (const [index, topic] of ["Caching", "Queues", "Logs"].entries()) {
		storage.setCurrentSessionId(topic === "Logs" ? "another chat" : "chat");
		await submit(lesson(topic, topic), index * 5, "quiz-result");
	}
	storage.setCurrentSessionId("chat");
	for (const { quiz: _, ...saved } of await storage.getQuestionChecks()) await records.put("question-checks", saved);
	await grade("quiz-result", { q2: "correct" });
	expect(await open()).toEqual({ Caching: "pending", Queues: 1, Logs: "pending" });
});

test("a verdict cannot replace a score that was worked out from the key", async () => {
	await submit(lesson("first", "Caching"), 0);
	const { text, payload } = await grade(quizResultId("first", "quiz"), { q1: "incorrect", q2: "correct" });
	expect(payload!.grades.map(({ questionId }) => questionId)).toEqual(["q2"]);
	expect(text).toContain("Recorded 1 open-ended grade");
	expect(text).toContain("q1");
	expect((await storage.getQuestionChecks()).map(({ grading, score }) => [grading, score])).toEqual([["auto", 1], ["model", 1]]);
});

test("a grade for a quiz nobody submitted does not claim to have been recorded", async () => {
	const { text, payload } = await grade("quiz-result", { q2: "correct" });
	expect(text).not.toContain("Recorded");
	expect(payload).toBeUndefined();
});

test("a reviewed draft is offered grade_quiz while a lesson quiz waits, addressed as the learner's message says", async () => {
	await submit(lesson("first", "Caching"), 0);
	const pending = async () => teachingDraftEvidence(await loadCompleteLearnerStartupContext(storage), "chat").pendingSubmissions;
	expect(await pending()).toEqual([{ kind: "quiz", id: quizResultId("first", "quiz"), topic: "Caching", questionIds: ["q2"] }]);
	await grade(quizResultId("first", "quiz"), { q2: "correct" });
	expect(await pending()).toEqual([]);
});

test("exams name their result after their lesson too", () => {
	const node = { ...lesson("first", "Caching").nodes[0], mode: "exam" } as Parameters<typeof buildExamCompletion>[0]["node"];
	const completion = (documentId: string) => buildExamCompletion({ documentId, node, answers: {}, flagged: [], ready: {}, timing: { totalMs: 0, perQuestionMs: {} }, timedOut: false });
	expect(completion("first").resultId).toBe(quizResultId("first", "quiz"));
	expect(completion("first").resultId).not.toBe(completion("second").resultId);
});

test("result ids stay valid however long a lesson's names are", () => {
	expect(quizResultId("d".repeat(128), "n".repeat(128))).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
});

test("a graded quiz result keeps both verdicts when two arrive together, and never scores a question twice", async () => {
	await storage.saveQuizResult(1, 1, 1, "Caching", { resultId: "card", answers: { q1: "true", q2: "a", q3: "b" }, partialCredits: { q1: 1 }, pendingGradeQuestionIds: ["q2", "q3"] });
	await Promise.all([grade("card", { q2: "correct" }), grade("card", { q1: "incorrect", q3: "partial" })]);
	const [result] = await storage.getQuizResults();
	expect(result!.openEndedGrades!.map(({ questionId, verdict }) => [questionId, verdict]).sort()).toEqual([["q2", "correct"], ["q3", "partial"]]);
	expect(result!.pendingGradeQuestionIds).toEqual([]);
});
