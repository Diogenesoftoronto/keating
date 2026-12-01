import { describe, expect, test } from "bun:test";
import type { JudgementCaller, JudgementOutcome, JudgementRequest } from "../src/judgement/contracts.js";
import {
  createQuestionFeedbackChecker,
  decideQuestionFeedback,
  judgeQuestion,
  QUESTION_FEEDBACK_CATEGORIES,
  QUESTION_FEEDBACK_MAX_CHARS,
  questionFeedbackAccessibleLabel,
  questionFeedbackRequest,
  questionFeedbackTip,
  type QuestionFeedbackCategory,
  type QuestionFeedbackState,
} from "../src/question-feedback.js";
import { judgementRequestProblem } from "../src/judgement/contracts.js";

const words = (text: string) => text.trim().split(/\s+/).length;
const choice = (value: string) => ({ type: "choice" as const, choice: value, probabilities: { [value]: 0.9 }, confidence: 0.9 });
const answered = (states: Record<string, string>): JudgementOutcome => ({
  ok: true,
  response: {
    answers: Object.fromEntries(Object.entries(states).map(([key, value]) => [key, choice(value)])),
    backend: { backend: "fixture", model: "fixture", calibrationSha256: null },
  },
});
const judgeWith = (states: Record<string, string>) => {
  const requests: JudgementRequest[] = [];
  const judge: JudgementCaller = async (request) => { requests.push(request); return answered(states); };
  return { judge, requests };
};

describe("questionFeedbackRequest", () => {
  test("nothing is sent for an empty or trivial draft", () => {
    expect(questionFeedbackRequest("")).toBeNull();
    expect(questionFeedbackRequest("   ")).toBeNull();
    expect(questionFeedbackRequest("explain it")).toBeNull();
  });

  test("asks one valid Choice per category whose options are its states", () => {
    const request = questionFeedbackRequest("  Can you explain this step?  ")!;
    expect(judgementRequestProblem(request)).toBeNull();
    expect(request.state).toEqual({ draft: "Can you explain this step?" });
    expect(Object.keys(request.questions)).toEqual([...QUESTION_FEEDBACK_CATEGORIES]);
    const options = Object.fromEntries(Object.entries(request.questions).map(([key, question]) =>
      [key, question.type === "choice" ? Object.keys(question.criteria) : []]));
    expect(options).toEqual({
      focus: ["missing", "partial", "covered"],
      context: ["missing", "partial", "covered", "optional"],
      goal: ["missing", "partial", "covered"],
    });
  });

  test("a long draft is bounded", () => {
    const request = questionFeedbackRequest("why ".repeat(2_000))!;
    expect((request.state as { draft: string }).draft.length).toBeLessThanOrEqual(QUESTION_FEEDBACK_MAX_CHARS);
  });
});

describe("decideQuestionFeedback", () => {
  test("the first gap sets the priority and nudge", () => {
    const feedback = decideQuestionFeedback(answered({ focus: "partial", context: "optional", goal: "missing" }))!;
    expect(feedback.states).toEqual({ focus: "partial", context: "optional", goal: "missing" });
    expect(feedback.priority).toBe("focus");
    expect(feedback.nudge).toBe("Narrow the topic");
  });

  test("a clear draft needs no nudge", () => {
    const feedback = decideQuestionFeedback(answered({ focus: "covered", context: "optional", goal: "covered" }))!;
    expect(feedback.priority).toBeNull();
    expect(feedback.nudge).toBeNull();
  });

  test("a failed, partial or off-vocabulary judgement shows nothing", () => {
    expect(decideQuestionFeedback({ ok: false, error: { code: "backend-unavailable", retryable: true } })).toBeNull();
    expect(decideQuestionFeedback(answered({ focus: "covered", context: "optional" }))).toBeNull();
    expect(decideQuestionFeedback(answered({ focus: "covered", context: "optional", goal: "optional" }))).toBeNull();
  });
});

describe("judgeQuestion and the checker", () => {
  test("judges through the given caller", async () => {
    const { judge, requests } = judgeWith({ focus: "missing", context: "missing", goal: "partial" });
    const feedback = await judgeQuestion("Can you explain this step?", judge);
    expect(requests).toHaveLength(1);
    expect(feedback?.nudge).toBe("Say what you mean");
  });

  test("a throwing judge or a short draft yields nothing", async () => {
    const throwing: JudgementCaller = async () => { throw new Error("offline"); };
    expect(await judgeQuestion("Why is the sky blue?", throwing)).toBeNull();
    const { judge, requests } = judgeWith({ focus: "covered", context: "optional", goal: "covered" });
    expect(await judgeQuestion("hi", judge)).toBeNull();
    expect(requests).toHaveLength(0);
  });

  test("the checker reuses a usable answer and retries an unavailable one", async () => {
    const { judge, requests } = judgeWith({ focus: "covered", context: "optional", goal: "covered" });
    const check = createQuestionFeedbackChecker(() => judge);
    await check("Why is the sky blue?");
    await check("  Why is the sky blue?  ");
    expect(requests).toHaveLength(1);

    let calls = 0;
    const down = createQuestionFeedbackChecker(() => async () => { calls += 1; return { ok: false, error: { code: "backend-unavailable", retryable: true } }; });
    expect(await down("Why is the sky blue?")).toBeNull();
    expect(await down("Why is the sky blue?")).toBeNull();
    expect(calls).toBe(2);
  });
});

describe("question feedback copy", () => {
  const states: QuestionFeedbackState[] = ["missing", "partial", "covered", "optional"];

  test("every tip and nudge stays at five words or fewer", () => {
    for (const category of QUESTION_FEEDBACK_CATEGORIES) {
      for (const state of states) expect(words(questionFeedbackTip(category, state))).toBeLessThanOrEqual(5);
      for (const state of ["missing", "partial"] as const) {
        const others = Object.fromEntries(QUESTION_FEEDBACK_CATEGORIES.map(key => [key, key === category ? state : "covered"])) as Record<QuestionFeedbackCategory, string>;
        const nudge = decideQuestionFeedback(answered(others))!.nudge!;
        expect(words(nudge)).toBeLessThanOrEqual(5);
      }
    }
  });

  test("accessible labels name the category and state", () => {
    expect(questionFeedbackAccessibleLabel("focus", "partial")).toBe("Focus, partial");
  });
});
