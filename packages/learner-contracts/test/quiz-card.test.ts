import { expect, test } from "bun:test";
import { quizCardCredit, quizCardSelection, type QuizCardQuestion } from "../src/index.js";

const card = (overrides: Partial<QuizCardQuestion>): QuizCardQuestion => ({ id: "q", type: "multiple_choice", question: "Q?", options: ["A", "B", "C"], correctAnswer: "B", ...overrides });

test("a choice is right or not, whatever its case and spacing", () => {
  expect(quizCardCredit(card({}), " b ")).toBe(1);
  expect(quizCardCredit(card({}), "A")).toBe(0);
  expect(quizCardCredit(card({}), "")).toBe(0);
  expect(quizCardCredit(card({ type: "true_false", options: undefined, correctAnswer: "true" }), "True")).toBe(1);
  expect(quizCardCredit(card({ type: "true_false", options: [], correctAnswer: "true" }), "False")).toBe(0);
  expect(quizCardCredit(card({ type: "dropdown" }), "B")).toBe(1);
});

test("options that differ only in capitals are different answers", () => {
  const genes = card({ options: ["AA", "Aa", "aa"], correctAnswer: "Aa" });
  expect(["AA", "Aa", "aa"].map((answer) => quizCardCredit(genes, answer))).toEqual([0, 1, 0]);
  const metals = card({ type: "multi_select", options: ["CO", "Co", "Fe"], correctAnswer: "Co", correctAnswers: ["Co", "Fe"] });
  expect(quizCardSelection(metals, "Co,fe")).toEqual(["Co", "Fe"]);
  expect(quizCardCredit(metals, "Co,Fe")).toBe(1);
  expect(quizCardCredit(metals, "CO,Fe")).toBe(0);
  // A key that could be either is the author's mistake, and never the learner's.
  expect(quizCardCredit(card({ options: ["AA", "Aa"], correctAnswer: "aa" }), "Aa")).toBeUndefined();
});

test("several choices are right only together, and may hold commas", () => {
  const colours = card({ type: "multi_select", options: ["red", "red, green", "blue"], correctAnswer: "red, green", correctAnswers: ["red, green", "blue"] });
  expect(quizCardSelection(colours, "blue,red, green")).toEqual(["blue", "red, green"]);
  expect(quizCardCredit(colours, "blue,red, green")).toBe(1);
  expect(quizCardCredit(colours, "blue")).toBe(0);
  expect(quizCardCredit(colours, "blue,red")).toBe(0);
  expect(quizCardSelection(colours, "blue,violet")).toEqual(["blue", "violet"]);
});

test("blanks are read at their bars, each in its place", () => {
  const blanks = card({ type: "fill_in", options: undefined, blanks: [{}, {}], correctAnswer: "x|y", correctAnswers: ["x", "y"] });
  expect(quizCardCredit(blanks, "X | y")).toBe(1);
  expect(quizCardCredit(blanks, "y|x")).toBe(0);
});

test("a slider answer is the number or it is not", () => {
  const slider = card({ type: "slider", options: undefined, correctAnswer: "50", min: 0, max: 100, step: 1 });
  expect(quizCardCredit(slider, "50")).toBe(1);
  expect(quizCardCredit(slider, "54")).toBe(0);
});

test("written answers and broken answer keys are left to a teacher", () => {
  for (const type of ["short_answer", "transfer", "fill_in"] as const)
    expect(quizCardCredit(card({ type, options: undefined, correctAnswer: "friction slows it" }), "friction slows it")).toBeUndefined();
  expect(quizCardCredit(card({ correctAnswer: "D" }), "A")).toBeUndefined();
});

test("a checked calculation is verified, not compared as text", () => {
  const sum = card({ type: "short_answer", options: undefined, correctAnswer: "4", mathProblem: { kind: "arithmetic", expression: "2+2" } });
  expect(quizCardCredit(sum, "8/2")).toBe(1);
  expect(quizCardCredit(sum, "5")).toBe(0);
  expect(quizCardCredit(sum, "probably four")).toBeUndefined();
  expect(quizCardCredit(card({ options: ["3", "4"], correctAnswer: "4", mathProblem: { kind: "arithmetic", expression: "2+2" } }), "4")).toBe(1);
});
