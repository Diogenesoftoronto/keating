import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { QuestionRenderer, type QuestionField } from "../components/QuestionRenderer";
import {
	hasAnyAnswer,
	setBlankAnswer,
	setClassificationAnswer,
	setMatchingAnswer,
	setTextAnswer,
	toggleChoiceAnswer,
} from "../components/question/question-answers";
import { createQuestionInteractionState, questionInteractionReducer } from "../components/question/question-state";

// Quick check answers live only in the renderer's reducer: choice tiles are
// buttons (no input or change event) and Next unmounts a typed answer. The
// frame carries data-open-work while any answer is unsubmitted, which stale-build
// recovery treats as work it must not reload over.
const choice: QuestionField = { question: "Pick one", choices: ["a", "b"] };
const open: QuestionField = { question: "Explain why" };
const blanks: QuestionField = { question: "x ___ y" };
const matching: QuestionField = { question: "Match", type: "matching", items: ["a", "b"], choices: ["X", "Y"] };
const classify: QuestionField = { question: "Sort", type: "classification", items: ["a"], choices: ["X", "Y"] };

describe("unsubmitted Quick check answers are open work", () => {
	test("a fresh quiz holds no work, and its frame is not marked", () => {
		const state = createQuestionInteractionState([choice, open, blanks, matching, classify]);
		expect(hasAnyAnswer(state.answers)).toBe(false);
		expect(renderToStaticMarkup(<QuestionRenderer data={{ questions: [choice, open] }} />)).not.toContain("data-open-work");
	});

	test("a chosen tile counts", () => {
		let state = createQuestionInteractionState([choice, open]);
		state = questionInteractionReducer(state, { type: "update-answers", update: (answers) => toggleChoiceAnswer(answers, 0, "a", false) });
		expect(hasAnyAnswer(state.answers)).toBe(true);
		// Re-picking clears a single-select answer: nothing left to lose.
		state = questionInteractionReducer(state, { type: "update-answers", update: (answers) => toggleChoiceAnswer(answers, 0, "a", false) });
		expect(hasAnyAnswer(state.answers)).toBe(false);
	});

	test("a typed answer still counts after Next unmounts its field", () => {
		let state = createQuestionInteractionState([open, choice]);
		state = questionInteractionReducer(state, { type: "update-answers", update: (answers) => setTextAnswer(answers, 0, "because of friction") });
		state = questionInteractionReducer(state, { type: "navigate", current: 1 });
		expect(state.current).toBe(1);
		expect(hasAnyAnswer(state.answers)).toBe(true);
	});

	test("blanks, matches and classifications count; whitespace does not", () => {
		const fresh = () => createQuestionInteractionState([open, blanks, matching, classify]).answers;
		expect(hasAnyAnswer(setTextAnswer(fresh(), 0, "   "))).toBe(false);
		expect(hasAnyAnswer(setBlankAnswer(fresh(), 1, 0, "42"))).toBe(true);
		expect(hasAnyAnswer(setMatchingAnswer(fresh(), 2, 0, "X", true))).toBe(true);
		expect(hasAnyAnswer(setClassificationAnswer(fresh(), 3, 0, "reason", "it floats"))).toBe(true);
	});
});
