import { expect, test } from "bun:test";
import { gradeQuestionResponse, responseForQuestionAction, validateUiActionAgainstDocument, type UiAction, type UiDocument, type UiQuestion } from "../src/index.js";

const document = (nodes: unknown[]) => ({ schemaVersion: 1, id: "doc", title: "Check", revision: 0, lifecycle: "ready", supportedSurfaces: ["terminal", "web"], createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", nodes }) as unknown as UiDocument;
const choices = [{ id: "a", label: "Evidence" }, { id: "b", label: "Typography" }];
const submit = (answer: string) => ({ schemaVersion: 1, type: "submit-answer", documentId: "doc", documentRevision: 0, nodeId: "q", answer, idempotencyKey: "k" }) as Extract<UiAction, { type: "submit-answer" }>;

test("an answer in one's own words is taken where the question allows it, and waits for a reader", () => {
  const question: UiQuestion = { id: "q", kind: "choice", prompt: "What changes it?", choices, correctAnswer: "a", allowText: true };
  const action = submit("Something neither of these says.");
  expect(validateUiActionAgainstDocument(action, document([{ ...question, type: "question" }]))).toBe(true);
  const response = responseForQuestionAction(action, question);
  expect(response).toEqual({ questionId: "q", type: "choice", optionIds: [], text: "Something neither of these says." });
  expect(gradeQuestionResponse(question, response)).toBeUndefined();
  expect(validateUiActionAgainstDocument(action, document([{ ...question, allowText: false, type: "question" }]))).toBe(false);
});

test("a group takes words for a question that offers nothing to choose from", () => {
  const question: UiQuestion = { id: "own", kind: "choice", prompt: "Which would you pick?", allowText: true, correctAnswer: "The first" };
  const response = { questionId: "own", type: "text" as const, answer: "Neither." };
  const action = { schemaVersion: 1, type: "submit-question-group", documentId: "doc", documentRevision: 0, nodeId: "g", responses: [response], idempotencyKey: "k" } as UiAction;
  expect(validateUiActionAgainstDocument(action, document([{ type: "question-group", id: "g", questions: [question] }]))).toBe(true);
  expect(gradeQuestionResponse(question, response)).toBeUndefined();
});
