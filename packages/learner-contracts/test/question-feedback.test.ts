import { describe, expect, test } from "bun:test";
import type { JudgementCaller, JudgementOutcome, JudgementRequest } from "../src/judgement/contracts.js";
import {
  createQuestionFeedbackChecker,
  decideQuestionFeedback,
  judgeQuestion,
  QUESTION_FEEDBACK_CATEGORIES,
  QUESTION_FEEDBACK_MAX_CHARS,
  questionFeedbackAccessibleLabel,
  questionFeedbackExtraction,
  questionFeedbackPhrases,
  questionFeedbackTipFor,
  withQuestionFeedbackPhrases,
  questionFeedbackRequest,
  questionFeedbackTip,
  type QuestionFeedbackCategory,
  type QuestionFeedbackState,
} from "../src/question-feedback.js";
import { judgementRequestProblem } from "../src/judgement/contracts.js";
import { validRequest, type ExtractionOutcome } from "../src/learning-extraction-contract.js";

const extracted = (values: Record<string, string | null>): ExtractionOutcome => ({
  ok: true, model: "fixture", truncated: false,
  answers: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { type: "text" as const, value }])),
});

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

describe("learner-worded tips from extraction", () => {
  const vague = decideQuestionFeedback(answered({ focus: "missing", context: "missing", goal: "partial" }))!;
  const broad = decideQuestionFeedback(answered({ focus: "partial", context: "optional", goal: "missing" }))!;

  test("the extraction request is valid and bounded like the judgement", () => {
    expect(questionFeedbackExtraction("hi", 0.25)).toBeNull();
    const request = questionFeedbackExtraction("  Can you explain this step?  ", 0.25)!;
    expect(validRequest(request)).toBe(true);
    expect(request.state).toBe("Can you explain this step?");
    expect(Object.keys(request.fields)).toEqual(["reference", "topic"]);
  });

  test("only short phrases are kept, without trailing punctuation", () => {
    expect(questionFeedbackPhrases(extracted({ reference: "this step?", topic: "the whole history of the Roman empire" })))
      .toEqual({ reference: "this step" });
    expect(questionFeedbackPhrases({ ok: false, error: "unavailable" })).toEqual({});
  });

  test("an unclear reference is quoted in the nudge and both tips", () => {
    const feedback = withQuestionFeedbackPhrases(vague, { reference: "this step" });
    expect(feedback.nudge).toBe("What’s “this step”?");
    expect(questionFeedbackTipFor(feedback, "focus")).toBe("Name “this step” exactly");
    expect(questionFeedbackTipFor(feedback, "context")).toBe("Paste “this step” here");
    expect(questionFeedbackTipFor(feedback, "goal")).toBe("Name the outcome");
  });

  test("a broad topic is quoted; states never change", () => {
    const feedback = withQuestionFeedbackPhrases(broad, { topic: "inflation", reference: "it" });
    expect(feedback.states).toEqual(broad.states);
    expect(feedback.nudge).toBe("Narrow “inflation”");
    expect(questionFeedbackTipFor(feedback, "focus")).toBe("Narrow down “inflation”");
  });

  test("without phrases the stock wording stays", () => {
    expect(withQuestionFeedbackPhrases(vague, {})).toEqual(vague);
    expect(questionFeedbackTipFor(vague, "focus")).toBe("Name the exact topic");
  });

  test("the checker merges phrases and shares one request between views", async () => {
    const { judge, requests } = judgeWith({ focus: "partial", context: "optional", goal: "covered" });
    let extractions = 0;
    const check = createQuestionFeedbackChecker(() => judge, { phrases: async () => { extractions += 1; return { topic: "inflation" }; } });
    const [a, b] = await Promise.all([check("Explain inflation to me"), check("Explain inflation to me")]);
    expect(requests).toHaveLength(1);
    expect(extractions).toBe(1);
    expect(a?.nudge).toBe("Narrow “inflation”");
    expect(b).toBe(a);
  });

  test("one view letting go does not cancel the other", async () => {
    const { judge } = judgeWith({ focus: "covered", context: "optional", goal: "covered" });
    const check = createQuestionFeedbackChecker(() => judge);
    const gone = new AbortController();
    const first = check("Why is the sky blue?", gone.signal);
    const second = check("Why is the sky blue?");
    gone.abort();
    expect(await second).not.toBeNull();
    await first;
  });

  test("a failing or slow extraction falls back to stock tips", async () => {
    const { judge } = judgeWith({ focus: "partial", context: "optional", goal: "covered" });
    const failing = createQuestionFeedbackChecker(() => judge, { phrases: async () => { throw new Error("down"); } });
    expect((await failing("Explain inflation to me"))?.nudge).toBe("Narrow the topic");
    const slow = createQuestionFeedbackChecker(() => judge, { phrases: () => new Promise(() => {}) });
    const started = Date.now();
    expect((await slow("Explain inflation please"))?.nudge).toBe("Narrow the topic");
    expect(Date.now() - started).toBeLessThan(3_000);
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

  test("quoted tips and nudges stay at five words with the longest allowed phrase", () => {
    const phrase = { reference: "that second step", topic: "supply and demand" };
    for (const focus of ["missing", "partial"]) {
      const feedback = withQuestionFeedbackPhrases(decideQuestionFeedback(answered({ focus, context: "missing", goal: "covered" }))!, phrase);
      expect(words(feedback.nudge!)).toBeLessThanOrEqual(5);
      for (const category of QUESTION_FEEDBACK_CATEGORIES) expect(words(questionFeedbackTipFor(feedback, category))).toBeLessThanOrEqual(5);
    }
  });

  test("accessible labels name the category and state", () => {
    expect(questionFeedbackAccessibleLabel("focus", "partial")).toBe("Focus, partial");
  });
});
