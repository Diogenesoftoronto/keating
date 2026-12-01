import { describe, expect, test } from "bun:test";
import {
  assessQuestion,
  QUESTION_FEEDBACK_CATEGORIES,
  questionFeedbackAccessibleLabel,
  questionFeedbackTip,
  type QuestionFeedbackState,
} from "../src/question-feedback.js";

const words = (text: string) => text.trim().split(/\s+/).length;

describe("assessQuestion", () => {
  test("shows nothing for an empty or trivial draft", () => {
    expect(assessQuestion("")).toBeNull();
    expect(assessQuestion("   ")).toBeNull();
    expect(assessQuestion("hi")).toBeNull();
  });

  test("a broad topic asks for a narrower focus and points at the topic", () => {
    const feedback = assessQuestion("Explain inflation")!;
    expect(feedback.states.focus).toBe("partial");
    expect(feedback.priority).toBe("focus");
    expect(feedback.nudge).toBe("Narrow the topic");
    expect(feedback.span).toEqual({ text: "inflation", start: 8 });
  });

  test("an unclear reference is a missing focus and missing context", () => {
    const feedback = assessQuestion("Can you explain this step?")!;
    expect(feedback.states.focus).toBe("missing");
    expect(feedback.states.context).toBe("missing");
    expect(feedback.nudge).toBe("What’s “this step”?");
    expect(feedback.span?.text).toBe("this step");
  });

  test("a focused why-question needs no nudge", () => {
    const feedback = assessQuestion("Why do grocery prices rise faster than overall inflation?")!;
    expect(feedback.states).toEqual({ focus: "covered", context: "optional", goal: "covered" });
    expect(feedback.priority).toBeNull();
    expect(feedback.nudge).toBeNull();
  });

  test("background and a goal cover every category", () => {
    const feedback = assessQuestion("I know inflation tracks average prices. Why can grocery prices rise faster? I want to compare two receipts.")!;
    expect(feedback.states).toEqual({ focus: "covered", context: "covered", goal: "covered" });
  });

  test("a stuck learner gets partial context", () => {
    expect(assessQuestion("I'm stuck on derivatives")!.states.context).toBe("partial");
  });

  test("the span indexes the trimmed draft", () => {
    const draft = "   Explain photosynthesis  ";
    const feedback = assessQuestion(draft)!;
    expect(draft.trim().slice(feedback.span!.start, feedback.span!.start + feedback.span!.text.length)).toBe("photosynthesis");
  });
});

describe("question feedback copy", () => {
  const states: QuestionFeedbackState[] = ["missing", "partial", "covered", "optional"];

  test("every tip and nudge stays at five words or fewer", () => {
    for (const category of QUESTION_FEEDBACK_CATEGORIES) {
      for (const state of states) expect(words(questionFeedbackTip(category, state))).toBeLessThanOrEqual(5);
    }
    for (const draft of ["Explain inflation", "Can you explain this step?", "help", "I'm stuck on this", "learn calculus"]) {
      const nudge = assessQuestion(draft)?.nudge;
      if (nudge) expect(words(nudge)).toBeLessThanOrEqual(5);
    }
  });

  test("accessible labels name the category and state", () => {
    expect(questionFeedbackAccessibleLabel("focus", "partial")).toBe("Focus, partial");
  });
});
