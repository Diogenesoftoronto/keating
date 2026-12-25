import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { answerForQuizResponse, gradeQuestionResponse, gradeSubmittedAnswer, isSemanticAssessmentQuestion, objectiveCredit, quizResponseForAnswer, responseForQuestionAction, responseHasAnswer,
  type UiQuestion, type UiQuestionGroupResponse } from "../src/index.js";

const question = (fields: Partial<UiQuestion>): UiQuestion => ({ id: "item", prompt: "Answer this", ...fields });
const options = (...ids: string[]) => ids.map((id) => ({ id, label: `Label ${id}` }));

describe("credit for a saved quiz answer", () => {
  test("an arrangement whose items contain commas is right only in the key's order", () => {
    const ordering = question({ kind: "ordering", items: ["b, then c", "a"], correctAnswers: ["a", "b, then c"] });
    expect(objectiveCredit(ordering, "a,b, then c")).toBe(1);
    expect(objectiveCredit(ordering, "b, then c,a")).toBe(0);
    expect(objectiveCredit(ordering, "")).toBe(0);
  });

  test("an arrangement typed with spaces after its commas still counts", () => {
    const ordering = question({ kind: "ordering", items: ["check", "plan", "do"], correctAnswers: ["plan", "do", "check"] });
    expect(objectiveCredit(ordering, "plan, do, check")).toBe(1);
    expect(objectiveCredit(ordering, "plan, check, do")).toBe(0);
  });

  test("when one saved string fits two arrangements, the learner gets the benefit of the doubt", () => {
    const ordering = question({ kind: "ordering", items: ["x", "x,y", "y"], correctAnswers: ["x", "y", "x,y"] });
    expect(objectiveCredit(ordering, ["x", "y", "x,y"].join(","))).toBe(1);
  });

  test("a blank can hold commas", () => {
    const one = question({ kind: "fill_in", blanks: [{}], correctAnswer: "1,000" });
    expect(objectiveCredit(one, "1,000")).toBe(1);
    expect(objectiveCredit(one, "1000")).toBe(0);
    const two = question({ kind: "fill_in", blanks: [{}, {}], correctAnswers: ["foo(a, b)", "TTL"] });
    expect(objectiveCredit(two, "Foo(a, b), ttl ")).toBe(1);
    expect(objectiveCredit(two, "TTL,foo(a, b)")).toBe(0);
    expect(objectiveCredit(two, "foo,ttl")).toBe(0);
  });

  test("matching and classification answers are compared row by row", () => {
    const matching = question({ kind: "matching", items: ["A", "B"], choices: options("one", "two"), correctMatches: ["two", "one"] });
    expect(objectiveCredit(matching, "A:two; B:one")).toBe(1);
    expect(objectiveCredit(matching, "A:one; B:two")).toBe(0);
    const classification = question({ kind: "classification", items: ["ice", "steam", "snow"], choices: options("solid", "gas"),
      correctAnswers: ["solid", "gas", "solid"] });
    expect(objectiveCredit(classification, "ice:solid (it holds; steam: shape); steam:gas; snow:solid")).toBe(1);
    expect(objectiveCredit(classification, "ice:solid; steam:gas; snow:gas")).toBe(0);
  });

  test("several choices count as a set however the question is keyed", () => {
    const choices = options("a", "b", "c");
    const both = question({ kind: "choice", multiSelect: true, choices, correctAnswers: ["a", "b"] });
    expect(objectiveCredit(both, "b,a")).toBe(1);
    expect(objectiveCredit(both, "a")).toBe(0);
    const single = question({ kind: "multi_select", multiSelect: true, choices, correctAnswer: "a" });
    expect(objectiveCredit(single, "a")).toBe(1);
    expect(objectiveCredit(single, "a,b")).toBe(0);
  });

  test("a slider compares numbers, not their spelling", () => {
    const slider = question({ kind: "slider", min: 0, max: 100, step: 5, correctAnswer: "50" });
    expect(objectiveCredit(slider, "50.0")).toBe(1);
    expect(objectiveCredit(slider, "55")).toBe(0);
    expect(objectiveCredit(slider, "")).toBe(0);
    expect(objectiveCredit({ ...slider, correctAnswer: "0" }, "")).toBe(0);
  });

  test("a key that cannot belong to its question leaves the answer ungraded", () => {
    const choices = options("a", "b");
    expect(objectiveCredit(question({ kind: "multiple_choice", choices, correctAnswer: "missing" }), "a")).toBeUndefined();
    expect(objectiveCredit(question({ kind: "multi_select", choices, correctAnswers: ["a", "missing"] }), "a")).toBeUndefined();
    expect(objectiveCredit(question({ kind: "ordering", items: ["a", "b"], correctAnswers: ["a", "c"] }), "a,b")).toBeUndefined();
    expect(objectiveCredit(question({ kind: "matching", items: ["A", "B"], choices, correctAnswers: ["a"] }), "A:a; B:b")).toBeUndefined();
    expect(objectiveCredit(question({ kind: "fill_in", blanks: [{}, {}], correctAnswer: "TTL and 300" }), "TTL,300")).toBeUndefined();
    expect(objectiveCredit(question({ kind: "slider", min: 0, max: 100, step: 5, correctAnswer: "37" }), "35")).toBeUndefined();
  });

  test("words a learner wrote need a reader, not a string comparison", () => {
    const own = question({ kind: "choice", choices: options("a", "b"), correctAnswer: "a", allowText: true });
    expect(objectiveCredit(own, "Neither, because the cache is cold")).toBeUndefined();
    expect(objectiveCredit(own, "a")).toBe(1);
    expect(objectiveCredit(question({ kind: "text", correctAnswer: "It commits together" }), "Everything or nothing")).toBeUndefined();
    expect(objectiveCredit(question({ correctAnswer: "It commits together" }), "Everything or nothing")).toBeUndefined();
  });
});

describe("credit for a structured answer", () => {
  const grade = (item: UiQuestion, response: Record<string, unknown>) =>
    gradeQuestionResponse(item, { questionId: item.id, ...response } as UiQuestionGroupResponse);

  test("a swapped order, blank or row is not the same answer", () => {
    const ordering = question({ kind: "ordering", items: ["src/b.ts, then c", "src/a.ts"], correctAnswers: ["src/a.ts", "src/b.ts, then c"] });
    expect(grade(ordering, { type: "order", items: ["src/a.ts", "src/b.ts, then c"] })).toBe(1);
    expect(grade(ordering, { type: "order", items: ["src/b.ts, then c", "src/a.ts"] })).toBe(0);
    const blanks = question({ kind: "blanks", blanks: [{}, {}], correctAnswers: ["key", "value"] });
    expect(grade(blanks, { type: "blanks", answers: [" Key ", "VALUE"] })).toBe(1);
    expect(grade(blanks, { type: "blanks", answers: ["value", "key"] })).toBe(0);
    // Two rows share an option, so comparing the options as a set would accept the wrong row.
    const classification = question({ kind: "classification", items: ["ice", "snow", "steam"], choices: options("solid", "gas"),
      correctAnswers: ["solid", "solid", "gas"] });
    const rows = (...ids: string[]) => ({ type: "rows", rows: ids.map((optionId, index) => ({ item: classification.items![index], optionId })) });
    expect(grade(classification, rows("solid", "solid", "gas"))).toBe(1);
    expect(grade(classification, rows("solid", "gas", "gas"))).toBe(0);
    expect(grade(classification, rows("solid", "solid"))).toBe(0);
  });

  test("choices are compared by id, and the learner's own words wait for a reader", () => {
    const single = question({ kind: "choice", choices: options("a", "A", "b"), correctAnswers: ["a"], allowText: true });
    expect(grade(single, { type: "choice", optionIds: ["a"], text: "because it commits" })).toBe(1);
    expect(grade(single, { type: "choice", optionIds: ["A"] })).toBe(0);
    expect(grade(single, { type: "choice", optionIds: [] })).toBe(0);
    expect(grade(single, { type: "choice", optionIds: [], text: "both, for different reasons" })).toBeUndefined();
    const alternatives = question({ kind: "multiple_choice", choices: options("a", "b", "c"), correctAnswer: "a", correctAnswers: ["a", "b"] });
    expect(["a", "b", "c"].map((id) => grade(alternatives, { type: "choice", optionIds: [id] }))).toEqual([1, 1, 0]);
  });

  test("open and keyless questions are never graded here", () => {
    for (const kind of ["short_answer", "transfer", "text"] as const) {
      expect(grade(question({ kind, correctAnswer: "TTL" }), { type: "text", answer: "TTL" })).toBeUndefined();
    }
    expect(grade(question({ kind: "fill_in", correctAnswers: ["TTL"] }), { type: "blanks", answers: ["TTL"] })).toBeUndefined();
    expect(grade(question({ kind: "blanks", blanks: [{}] }), { type: "blanks", answers: ["TTL"] })).toBeUndefined();
    expect(grade(question({ kind: "choice", choices: options("a") }), { type: "choice", optionIds: ["a"] })).toBeUndefined();
    expect(grade(question({ kind: "matching", items: ["A"], choices: options("a") }), { type: "rows", rows: [{ item: "A", optionId: "a" }] })).toBeUndefined();
    expect(grade(question({ kind: "ordering", items: ["a", "b"] }), { type: "order", items: ["a", "b"] })).toBeUndefined();
  });

  test("maths is verified exactly, from typed numbers and from option labels", () => {
    const mathProblem = { kind: "arithmetic", expression: "2000/2" } as const;
    const typed = question({ kind: "short_answer", mathProblem, correctAnswer: "1000" });
    expect(grade(typed, { type: "text", answer: "500*2" })).toBe(1);
    expect(grade(typed, { type: "text", answer: "900" })).toBe(0);
    expect(grade(typed, { type: "text", answer: "about a thousand" })).toBeUndefined();
    const picked = question({ kind: "multiple_choice", mathProblem, correctAnswer: "1000", choices: [{ id: "x", label: "1000" }, { id: "y", label: "900" }] });
    expect(["x", "y"].map((id) => grade(picked, { type: "choice", optionIds: [id] }))).toEqual([1, 0]);
  });

  test("an action on a single question carries the same structure as a group response", () => {
    const action = { schemaVersion: 1, documentId: "doc", documentRevision: 0, nodeId: "item", idempotencyKey: "once" } as const;
    const submit = (item: UiQuestion, answer: Extract<Parameters<typeof responseForQuestionAction>[0], { type: "submit-answer" }>["answer"]) =>
      responseForQuestionAction({ ...action, type: "submit-answer", answer }, item);
    expect(submit(question({ kind: "ordering" }), ["b", "a"])).toEqual({ questionId: "item", type: "order", items: ["b", "a"] });
    expect(submit(question({ kind: "fill_in" }), ["b", "a"])).toEqual({ questionId: "item", type: "blanks", answers: ["b", "a"] });
    expect(submit(question({ kind: "matching" }), [{ item: "A", optionId: "a" }])).toEqual({ questionId: "item", type: "rows", rows: [{ item: "A", optionId: "a" }] });
    expect(submit(question({ kind: "short_answer" }), "TTL")).toEqual({ questionId: "item", type: "text", answer: "TTL" });
    expect(responseForQuestionAction({ ...action, type: "choose-option", optionIds: ["a"] }, question({}))).toEqual({ questionId: "item", type: "choice", optionIds: ["a"] });
  });
});

describe("the grade an answer is saved with", () => {
  const text = (answer: string): UiQuestionGroupResponse => ({ questionId: "item", type: "text", answer });
  const pending = { grading: "pending" } as const;
  const auto = (score: number) => ({ grading: "auto", score }) as const;

  test("an open answer waits for a reader unless it is blank or repeats a reference", () => {
    const open = question({ kind: "short_answer", correctAnswers: ["It commits together.", "All or nothing"] });
    expect(gradeSubmittedAnswer(open, text("Every write lands or none does."))).toEqual(pending);
    expect(gradeSubmittedAnswer(open, text(" all or nothing "))).toEqual(auto(1));
    expect(gradeSubmittedAnswer(open, text("  "))).toEqual(auto(0));
    const gaps = question({ kind: "fill_in", correctAnswers: ["TTL", "300"] });
    expect(gradeSubmittedAnswer(gaps, { questionId: "item", type: "blanks", answers: ["ttl", "300"] })).toEqual(auto(1));
    expect(gradeSubmittedAnswer(gaps, { questionId: "item", type: "blanks", answers: ["time to live", "300"] })).toEqual(pending);
  });

  test("a question with nothing to judge against stays ungraded, even when it is left blank", () => {
    const preference = question({ prompt: "What would you like to learn?" });
    expect(isSemanticAssessmentQuestion(preference)).toBe(false);
    expect(gradeSubmittedAnswer(preference, text(""))).toEqual(pending);
    expect(gradeSubmittedAnswer(preference, text("Chess"))).toEqual(pending);
    expect(isSemanticAssessmentQuestion(question({ rubric: "Names both sides of the trade." }))).toBe(true);
  });

  test("objective answers are settled at once", () => {
    const choice = question({ kind: "choice", choices: options("a", "b"), correctAnswer: "a", allowText: true });
    expect(gradeSubmittedAnswer(choice, { questionId: "item", type: "choice", optionIds: ["b"] })).toEqual(auto(0));
    expect(gradeSubmittedAnswer(choice, { questionId: "item", type: "choice", optionIds: [], text: "Neither." })).toEqual(pending);
  });
});

describe("reading a saved quiz answer back", () => {
  // Short words over a small alphabet that includes the separators make collisions common.
  const word = fc.string({ unit: fc.constantFrom("a", "b", ",", ":", ";", " ", "("), minLength: 1, maxLength: 6 })
    .map((text) => text.trim()).filter((text) => text.length > 0);
  const round = (item: UiQuestion, response: UiQuestionGroupResponse) => quizResponseForAnswer(item, answerForQuizResponse(response));

  test("an answer that earns credit keeps it after it is saved", () => {
    fc.assert(fc.property(fc.uniqueArray(word, { minLength: 1, maxLength: 5 }), fc.boolean(), (texts, blanks) => {
      const item = blanks
        ? question({ kind: "fill_in", blanks: texts.map(() => ({})), correctAnswers: texts })
        : question({ kind: "ordering", items: [...texts].reverse(), correctAnswers: texts });
      const response: UiQuestionGroupResponse = blanks
        ? { questionId: "item", type: "blanks", answers: texts } : { questionId: "item", type: "order", items: texts };
      expect(gradeQuestionResponse(item, response)).toBe(1);
      expect(objectiveCredit(item, answerForQuizResponse(response))).toBe(1);
      expect(round(item, response)).toEqual(response);
    }));
  });

  test("a restored arrangement always holds the question's own items", () => {
    fc.assert(fc.property(fc.uniqueArray(word, { minLength: 1, maxLength: 5 }), (items) => {
      const restored = round(question({ kind: "ordering", items: [...items].sort() }), { questionId: "item", type: "order", items });
      expect(restored.type === "order" && [...restored.items].sort()).toEqual([...items].sort());
    }));
  });

  test("choices, their own words, and rows with reasons come back as they were given", () => {
    const own = question({ kind: "choice", choices: options("a", "b"), allowText: true });
    expect(round(own, { questionId: "item", type: "choice", optionIds: ["b"] })).toEqual({ questionId: "item", type: "choice", optionIds: ["b"] });
    expect(round(own, { questionId: "item", type: "choice", optionIds: [], text: "a, but only at first" }))
      .toEqual({ questionId: "item", type: "choice", optionIds: [], text: "a, but only at first" });
    const sorting = question({ kind: "classification", items: ["ice", "steam", "fog: thick"], choices: options("solid", "gas") });
    const rows: UiQuestionGroupResponse = { questionId: "item", type: "rows", rows: [
      { item: "ice", optionId: "solid", reason: "it holds (mostly); steam: does not" }, { item: "steam", optionId: "" }, { item: "fog: thick", optionId: "gas" }] };
    expect(round(sorting, rows)).toEqual(rows);
  });

  test("only an untouched response counts as no answer", () => {
    const has = (response: Record<string, unknown>) => responseHasAnswer({ questionId: "item", ...response } as UiQuestionGroupResponse);
    expect([{ type: "text", answer: " " }, { type: "choice", optionIds: [], text: "" }, { type: "blanks", answers: ["", " "] },
      { type: "order", items: [] }, { type: "rows", rows: [{ item: "ice", optionId: "" }] }].map(has)).toEqual([false, false, false, false, false]);
    expect([{ type: "text", answer: "0" }, { type: "choice", optionIds: [], text: "Neither" }, { type: "blanks", answers: ["", "b"] },
      { type: "order", items: ["a"] }, { type: "rows", rows: [{ item: "ice", optionId: "", reason: "unsure" }] }].map(has)).toEqual([true, true, true, true, true]);
  });

  test("an old string that names no arrangement is still shown, and still wrong", () => {
    const ordering = question({ kind: "ordering", items: ["plan", "do"], correctAnswers: ["plan", "do"] });
    expect(quizResponseForAnswer(ordering, "plan,did")).toEqual({ questionId: "item", type: "order", items: ["plan", "did"] });
    expect(objectiveCredit(ordering, "plan,did")).toBe(0);
  });

  test("items built from each other's prefixes cannot stall the search", () => {
    // Without a bound, disproving every arrangement of these would outlast the test run.
    const items = Array.from({ length: 32 }, (_, index) => Array.from({ length: index + 1 }, () => "a").join(","));
    const answer = `${items.join(",").slice(0, -1)}b`;
    expect(quizResponseForAnswer(question({ kind: "ordering", items }), answer)).toEqual({ questionId: "item", type: "order", items: answer.split(",") });
  });
});
