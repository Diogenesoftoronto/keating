import { beforeEach, describe, expect, test } from "bun:test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { UiAction, UiDocument } from "@keating/learner-contracts";
import { artifactSourcesFromSavedWork } from "../courses/course-assembly";
import { createAssessmentTools, createOutcomeCollector } from "../keating/browser-tools/assessment";
import { createImprovementTools } from "../keating/browser-tools/improvement";
import { quizRecordsToOutcomes } from "../keating/core";
import { buildWebFineTuneExportFromSources } from "../keating/export";
import { quizResultId } from "../keating/openui/quiz-progress";
import { buildKtoExamples, computeSessionRewardedTurns } from "../keating/reward";
import { KeatingStorage, quizEvidenceScore, type QuizResultRecord } from "../keating/storage";

const AT = Date.parse("2026-08-11T00:00:00.000Z");
let storage: KeatingStorage;

beforeEach(() => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	globalThis.IDBKeyRange ??= IDBKeyRange;
	storage = new KeatingStorage();
	storage.setCurrentSessionId("chat");
});

const quiz = (fields: Partial<QuizResultRecord>): QuizResultRecord => ({ id: "quiz-1", topic: "tides", createdAt: AT + 1_000, score: 0, totalQuestions: 0, sessionId: "chat", ...fields });
/** Two open questions, handed in and not graded yet. */
const ungraded = quiz({ pendingGradeQuestionIds: ["q1", "q2"], partialCreditPoints: 0 });
const graded = quiz({ score: 1, totalQuestions: 1, openEndedGrades: [{ questionId: "q1", verdict: "incorrect" }] });
const messages = [
	{ role: "user" as const, content: "Teach me tides", timestamp: AT - 1_000 },
	{ role: "assistant" as const, content: "The moon pulls the sea into two bulges.", timestamp: AT },
];
const rewarded = (quizResults: QuizResultRecord[]) => computeSessionRewardedTurns({ sessionId: "chat", title: "Tides", messages, feedback: [], quizResults, usedFeedbackIds: new Set() });

/** A lesson quiz of one choice (answered right) and one open question, handed in one second after the tutor's reply. */
async function submitLessonQuiz() {
	const at = new Date(AT + 1_000).toISOString();
	const source: UiDocument = { schemaVersion: 1, id: "lesson", revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: at, updatedAt: at,
		nodes: [{ type: "quiz", id: "quiz", title: "Tides", questions: [
			{ id: "q1", kind: "true_false", prompt: "Two tides a day?", choices: [{ id: "true", label: "True" }, { id: "false", label: "False" }], correctAnswer: "true" },
			{ id: "q2", kind: "short_answer", prompt: "Why two?", correctAnswer: "There are two bulges." },
		] }] };
	const resultId = quizResultId(source.id, "quiz");
	await storage.materializeCanonicalOpenUiAction({ schemaVersion: 1, type: "complete-quiz", documentId: source.id, documentRevision: 0, nodeId: "quiz", resultId, idempotencyKey: "submit",
		answers: [{ questionId: "q1", answer: "true" }, { questionId: "q2", answer: "One bulge" }], score: 1, partialCreditPoints: 1, partialCredits: { q1: 1 },
		timing: { totalMs: 0, perQuestionMs: {} }, flaggedQuestionIds: [], pendingGradeQuestionIds: ["q2"], skippedQuestionIds: [] } as UiAction, source, at);
	return resultId;
}

describe("what a quiz says about the learner", () => {
	test("nothing while no answer is graded, and nothing when the numbers cannot be true", () => {
		expect(quizEvidenceScore(ungraded)).toBeUndefined();
		expect(quizEvidenceScore(graded)).toBe(0.5);
		for (const impossible of [{ score: 6, totalQuestions: 5 }, { score: -1, totalQuestions: 5 }, { score: Infinity, totalQuestions: 5 }, { score: 1, totalQuestions: Infinity }]) {
			expect(quizEvidenceScore(quiz(impossible))).toBeUndefined();
		}
		// An early version added its estimate for the open answers to the points for the keyed ones.
		expect(quizEvidenceScore(quiz({ score: 1, totalQuestions: 1, partialCreditPoints: 1.8, openEndedGrades: [{ questionId: "q1", verdict: "incorrect" }] }))).toBe(0.5);
	});

	test("the training export does not label a reply bad because its quiz is still ungraded", () => {
		const turns = rewarded([ungraded]);
		expect(turns[0]).toMatchObject({ scored: false, signals: {} });
		expect(buildKtoExamples(turns)).toEqual([]);
	});

	test("the export and the benchmark count the teacher's grades as the profile does", async () => {
		expect(rewarded([graded])[0].signals.quiz?.score).toBe(0.5);
		expect(quizRecordsToOutcomes([graded, ungraded])).toMatchObject([{ quizScore: 0.5, outcomeScore: 0.5 }]);
	});

	test("a lesson quiz reaches the benchmark and the export, with its teacher's grade", async () => {
		const resultId = await submitLessonQuiz();
		await storage.gradeQuizSubmission(resultId, [{ questionId: "q2", verdict: "incorrect" }]);
		expect(await createOutcomeCollector(storage)()).toMatchObject([{ topic: "tides", quizScore: 0.5, evidenceKind: "graded-assessment" }]);
		const files = await buildWebFineTuneExportFromSources({
			sessions: [{ id: "chat", title: "Tides", createdAt: new Date(AT).toISOString(), messages } as never],
			feedback: [], quizResults: [], questionChecks: await storage.getQuestionChecks(),
		}, { source: "sessions", format: "both", minAssistantChars: 1, redact: false } as never);
		expect(JSON.parse(files.rewardedJsonl!.trim()).signals.quiz.score).toBe(0.5);
	});
});

describe("the benchmark tool", () => {
	test("counts one remark once, as an inferred reaction", async () => {
		const remark = { role: "user", content: "I'm lost", timestamp: AT };
		await storage.recordLearnerTurnFeedback([remark], { sessionId: "chat", title: "Tides" });
		await storage.recordFeedback("Tides", "thumbs-up", { sessionId: "chat" });
		const kinds = async (samples?: Array<{ id: string; title: string; messages: unknown[] }>) =>
			(await createOutcomeCollector(storage, samples && (async () => samples))()).map((outcome) => outcome.evidenceKind).sort();
		expect(await kinds([{ id: "chat", title: "Tides", messages: [remark] }])).toEqual(["explicit-feedback", "inferred-feedback"]);
		expect(await kinds()).toEqual(["explicit-feedback", "inferred-feedback"]);
	});

	test("reports and saves an unknown score as unknown", async () => {
		const bench = createAssessmentTools(storage, async () => []).find((tool) => tool.name === "bench")!;
		const text = (await bench.execute("call", {})).content.map((part) => part.type === "text" ? part.text : "").join("");
		expect(text).toContain("**Overall Score:** unknown");
		expect((await storage.getBenchmarks())[0]?.score).toBeNull();
	});

	test("lists a benchmark with an unknown score wherever saved work is shown", async () => {
		await storage.saveBenchmark(null, "Nothing to score yet.", "tides");
		const traces = createImprovementTools(storage, {}, async () => []).find((tool) => tool.name === "trace")!;
		expect(JSON.stringify((await traces.execute("call", {})).content)).toContain("- tides: unknown (");
		expect((await storage.listArtifacts()).map((artifact) => artifact.label)).toEqual(["Benchmark: tides (unknown)"]);
		const course = artifactSourcesFromSavedWork({ plans: [], maps: [], animations: [], verifications: [], evolutions: [], promptEvolutions: [], benchmarks: await storage.getBenchmarks() });
		expect(course[0]?.description).toBe("Saved teaching benchmark · score unknown.");
	});
});
