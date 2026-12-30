import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLearnerState } from "../src/core/learner-state.js";
import { learnerStatePath } from "../src/core/paths.js";
import { teachingTools } from "../src/pi/hyper-teacher/tools/teaching.js";
import { pendingQuizResults, setActiveCtx } from "../src/pi/hyper-teacher/tools/shared.js";

let cwd: string;
beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(), "keating-quiz-grades-")); setActiveCtx({ cwd }); });
afterEach(async () => { pendingQuizResults.clear(); setActiveCtx(null); await rm(cwd, { recursive: true, force: true }); });

const quizTool = teachingTools.find((tool) => tool.name === "quiz")!;
const gradeTool = teachingTools.find((tool) => tool.name === "grade_quiz")!;
const questions = [
  { question: "Untrusted prose", correctAnswer: "4", explanation: "Compute exactly.", mathProblem: { kind: "arithmetic", expression: "2+2" } },
  { question: "Explain why practice helps you remember a concept.", correctAnswer: "Retrieval strengthens memory.", explanation: "Practice retrieves knowledge.", type: "short_answer" },
];

test("native quiz verifies authored math before showing it", async () => {
  const valid = await quizTool.execute("quiz", { topic: "Arithmetic", questions }, undefined, undefined, {});
  expect(valid.isError).toBeUndefined();
  const quiz = (valid.details as any).quiz;
  expect(quiz.questions[0].mathProblem).toEqual(questions[0].mathProblem);
  expect(quiz.questions[0].question).not.toContain("Untrusted prose");
  const invalid = await quizTool.execute("quiz", { topic: "Arithmetic", questions: [{ ...questions[0], correctAnswer: "5" }, questions[1]] }, undefined, undefined, {});
  expect(invalid.isError).toBe(true);
});

test("native quiz excludes unsupported math and refuses model overrides", async () => {
  const initial = await quizTool.execute("quiz", { topic: "Arithmetic", questions }, undefined, undefined, {});
  const quiz = (initial.details as any).quiz;
  const mathId = quiz.questions.find((question: any) => question.mathProblem).id;
  const openId = quiz.questions.find((question: any) => !question.mathProblem).id;
  const result = await quizTool.execute("quiz", { topic: "Arithmetic", questions }, undefined, undefined, {
    hasUI: true, ui: { custom: async () => ({ [mathId]: "probably four", [openId]: "Practice retrieves knowledge." }) },
  });
  const details = result.details as any;
  try {
    expect(details.pendingMathIds).toEqual([mathId]);
    expect(details.objectiveResults[mathId]).toBeUndefined();
    const override = await gradeTool.execute("grade", { result_id: details.resultId, grades: [
      { question_id: mathId, verdict: "incorrect" }, { question_id: "invented-id", verdict: "correct" },
    ] }, undefined, undefined, {});
    expect(override.isError).toBe(true);
    expect(pendingQuizResults.has(details.resultId)).toBe(true);
    const reviewed = await gradeTool.execute("grade", { result_id: details.resultId, grades: [
      { question_id: mathId, verdict: "correct" }, { question_id: openId, verdict: "correct" },
    ] }, undefined, undefined, {});
    expect(reviewed.isError).toBeUndefined();
    expect((reviewed.details as any).openEndedGrades[mathId].note).toContain("Not independently checked");
    expect(pendingQuizResults.has(details.resultId)).toBe(false);
  } finally { pendingQuizResults.delete(details.resultId); }
});

test("the score the learner is told is the score that is recorded", async () => {
  const authored = [questions[1]!, { ...questions[1]!, question: "Explain why spacing helps you remember a concept." }];
  const generated = await quizTool.execute("quiz", { topic: "Memory", questions: authored }, undefined, undefined, {});
  const [first, second] = (generated.details as any).quiz.questions.map((question: any) => question.id);
  const taken = await quizTool.execute("quiz", { topic: "Memory", questions: authored }, undefined, undefined, {
    hasUI: true, ui: { custom: async () => ({ [first]: "It retrieves knowledge.", [second]: "Something about time." }) },
  });
  const { resultId } = taken.details as any;
  const grade = (grades: unknown[]) => gradeTool.execute("grade", { result_id: resultId, grades }, undefined, undefined, {});

  const unfinished = await grade([{ question_id: first, verdict: "correct" }]);
  expect(unfinished.isError).toBe(true);
  expect(JSON.stringify(unfinished.content)).toContain(second);
  expect((await loadLearnerState(learnerStatePath(cwd))).quizResults).toEqual([]);

  const finished = await grade([{ question_id: first, verdict: "correct", misconception: "Not one: the answer was right." },
    { question_id: second, verdict: "partial", misconception: "Any pause helps, whether or not something is recalled after it." }]);
  expect(JSON.stringify(finished.content)).toContain("1.5/2");
  expect((await loadLearnerState(learnerStatePath(cwd))).quizResults).toMatchObject([{ correct: 1.5, total: 2 }]);
  expect((await loadLearnerState(learnerStatePath(cwd))).identifiedMisconceptions).toMatchObject([
    { topic: "memory", misconception: "Any pause helps, whether or not something is recalled after it.", evidence: "Something about time.", addressed: false },
  ]);
});

test("a quiz the learner closes is not scored as wrong answers", async () => {
  const authored = [questions[1]!, { ...questions[1]!, question: "Explain why spacing helps you remember a concept." }];
  const typed = ["Practice retrieves knowledge.", undefined];
  const turnedAway = [{ custom: async () => ({}) }, { custom: async () => undefined, input: async () => typed.shift() }];
  for (const [given, ui] of turnedAway.entries()) {
    const closed = await quizTool.execute("quiz", { topic: "Memory", questions: authored }, undefined, undefined, { hasUI: true, ui });
    expect(closed.isError).toBeUndefined();
    expect(JSON.stringify(closed.content)).toContain(`closed the quiz after ${given} of 2 answers`);
  }
  expect(pendingQuizResults.size).toBe(0);
  expect((await loadLearnerState(learnerStatePath(cwd))).quizResults).toEqual([]);
});
