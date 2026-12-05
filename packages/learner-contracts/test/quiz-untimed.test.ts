/** KQ-028: `timeLimit: 0` means untimed, on a quiz question and on the whole quiz, as the tutor guidance promises. */
import { describe, expect, test } from "bun:test";
import { compileOpenUISourceToSharedDocument, tryCompileOpenUISourceToSharedDocument, validateUiDocument, type UiDocument } from "../src/index.js";

const options = { documentId: "untimed-lesson", createdAt: "2026-12-04T00:00:00.000Z" };
const transfer = { id: "design", type: "transfer", level: "transfer", question: "Design a cache for a slow API.", correctAnswer: "Keys, expiry and invalidation", explanation: "A strong answer names all three." };
const recall = { id: "ttl", type: "multiple_choice", level: "recall", question: "What limits a cached answer?", options: ["Its time to live", "Its size"], correctAnswer: "Its time to live", explanation: "TTL." };
// The positional form the tutor streams: Quiz(id, topic, questions, lifecycle, timeLimit).
const quiz = (questions: unknown[], timeLimit?: number) =>
  `root = LearningSurface([check])\ncheck = Quiz("cache-check", "Caching", ${JSON.stringify(questions)}, "resumable"${timeLimit === undefined ? "" : `, ${timeLimit}`})`;
const quizNode = (document: UiDocument) => {
  const node = document.nodes.find((candidate) => candidate.type === "quiz");
  if (!node || node.type !== "quiz") throw new Error("no quiz node");
  return node;
};

describe("untimed quiz questions", () => {
  test("a question with timeLimit 0 builds, and keeps 0 as its limit", () => {
    const result = tryCompileOpenUISourceToSharedDocument(quiz([{ ...transfer, timeLimit: 0 }, recall]), options);
    expect(result.ok).toBe(true);
    const node = quizNode(compileOpenUISourceToSharedDocument(quiz([{ ...transfer, timeLimit: 0 }, recall]), options));
    expect(node.questions.map((question) => question.timeLimit)).toEqual([0, undefined]);
  });

  test("a quiz with timeLimit 0 keeps 0 as its per-question default", () => {
    const node = quizNode(compileOpenUISourceToSharedDocument(quiz([transfer, recall], 0), options));
    expect(node.timeLimit).toBe(0);
    expect(node.questions.map((question) => question.timeLimit)).toEqual([undefined, undefined]);
  });

  test("a question can still set its own clock inside an untimed quiz", () => {
    const node = quizNode(compileOpenUISourceToSharedDocument(quiz([{ ...recall, timeLimit: 45 }, transfer], 0), options));
    expect([node.timeLimit, ...node.questions.map((question) => question.timeLimit)]).toEqual([0, 45, undefined]);
  });

  test("negative and fractional question limits are still rejected", () => {
    const document = compileOpenUISourceToSharedDocument(quiz([transfer, recall]), options);
    for (const timeLimit of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "0"]) {
      const changed = structuredClone(document);
      (quizNode(changed).questions[0] as { timeLimit?: unknown }).timeLimit = timeLimit;
      expect(validateUiDocument(changed)).toBe(false);
    }
    expect(tryCompileOpenUISourceToSharedDocument(quiz([{ ...transfer, timeLimit: -5 }]), options).ok).toBe(false);
  });
});
