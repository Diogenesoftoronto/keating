import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LANGUAGE_PRACTICE_ROUNDS_FIXTURE, type UiDocument, type UiLanguagePracticeNode, type UiQuestion } from "@keating/learner-contracts";

import { EXAM_FIXTURE_DOCUMENT } from "../components/exam/fixtures";
import { languageRoundHasWork } from "../components/language/game";
import { LanguagePractice } from "../components/LanguagePractice";
import { QuizRenderer } from "../components/QuizRenderer";
import { RunnableCodeBlock } from "../components/RunnableCodeBlock";
import type { Quiz, QuizQuestion } from "../keating/core";
import { Question, questionResponseHasWork, SharedUiDocumentRenderer } from "../keating/openui/shared-renderer";

// Learner work that lives only in component state carries data-open-work, which
// stale-build recovery reads before it reloads (lib/stale-build-recovery.ts).
// A marker that is always on would block recovery on every page with that
// activity, so untouched surfaces must render without it.
const marked = (html: string) => html.includes("data-open-work");

const text: UiQuestion = { id: "why", prompt: "Why does ice float?" };
const choice: UiQuestion = { id: "pick", prompt: "Pick one", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
const order: UiQuestion = { id: "order", prompt: "Order these", kind: "ordering", items: ["first", "second", "third"] };
const rows: UiQuestion = { id: "rows", prompt: "Sort these", kind: "classification", items: ["ice"], choices: [{ id: "solid", label: "Solid" }] };
const blanks: UiQuestion = { id: "blanks", prompt: "Water boils at ___ degrees", kind: "blanks" };
const slider: UiQuestion = { id: "slide", prompt: "How sure are you?", kind: "slider", min: 0, max: 10 } as UiQuestion;

describe("which responses are the learner's work", () => {
	test("what a question reports on mount is not work", () => {
		expect(questionResponseHasWork(text, undefined)).toBe(false);
		expect(questionResponseHasWork(text, { questionId: "why", type: "text", answer: "  " })).toBe(false);
		expect(questionResponseHasWork(slider, { questionId: "slide", type: "text", answer: "" })).toBe(false);
		expect(questionResponseHasWork(choice, { questionId: "pick", type: "choice", optionIds: [], text: "" })).toBe(false);
		expect(questionResponseHasWork(order, { questionId: "order", type: "order", items: ["first", "second", "third"] })).toBe(false);
		expect(questionResponseHasWork(rows, { questionId: "rows", type: "rows", rows: [{ item: "ice", optionId: "" }] })).toBe(false);
		expect(questionResponseHasWork(blanks, { questionId: "blanks", type: "blanks", answers: [""] })).toBe(false);
	});

	test("typed text, a chosen option, a moved slider, a reordering, a row and a blank are work", () => {
		expect(questionResponseHasWork(text, { questionId: "why", type: "text", answer: "it is less dense" })).toBe(true);
		expect(questionResponseHasWork(slider, { questionId: "slide", type: "text", answer: "0" })).toBe(true);
		expect(questionResponseHasWork(choice, { questionId: "pick", type: "choice", optionIds: ["b"] })).toBe(true);
		expect(questionResponseHasWork(choice, { questionId: "pick", type: "choice", optionIds: [], text: "neither" })).toBe(true);
		expect(questionResponseHasWork(order, { questionId: "order", type: "order", items: ["second", "first", "third"] })).toBe(true);
		expect(questionResponseHasWork(rows, { questionId: "rows", type: "rows", rows: [{ item: "ice", optionId: "solid" }] })).toBe(true);
		expect(questionResponseHasWork(rows, { questionId: "rows", type: "rows", rows: [{ item: "ice", optionId: "", reason: "cold" }] })).toBe(true);
		expect(questionResponseHasWork(blanks, { questionId: "blanks", type: "blanks", answers: ["100"] })).toBe(true);
	});
});

describe("a language round in progress", () => {
	// The practice frame is marked only after a finished round, so a first or only
	// round must mark itself: tapped words are buttons, not fields.
	const untouched = { selected: [], text: "", attempts: 0, recordingState: "idle" };
	test("an untouched round holds no work", () => {
		expect(languageRoundHasWork(untouched)).toBe(false);
		expect(languageRoundHasWork({ ...untouched, text: "   " })).toBe(false);
	});
	test("tapped words, typed text, a checked attempt or a recording are work", () => {
		expect(languageRoundHasWork({ ...untouched, selected: ["want"] })).toBe(true);
		expect(languageRoundHasWork({ ...untouched, text: "Buenos días" })).toBe(true);
		expect(languageRoundHasWork({ ...untouched, attempts: 1 })).toBe(true);
		expect(languageRoundHasWork({ ...untouched, recordingState: "recording" })).toBe(true);
		expect(languageRoundHasWork({ ...untouched, recordingUrl: "blob:recording" })).toBe(true);
	});
});

describe("rendered surfaces", () => {
	test("a standalone shared question is marked while it holds an unsent answer", () => {
		const answered = { questionId: "why", type: "text", answer: "it is less dense" } as const;
		expect(marked(renderToStaticMarkup(<Question node={text} disabled={false} groupResponse={answered} />))).toBe(true);
		expect(marked(renderToStaticMarkup(<Question node={order} disabled={false} groupResponse={{ questionId: "order", type: "order", items: ["third", "second", "first"] }} />))).toBe(true);
		expect(marked(renderToStaticMarkup(<Question node={text} disabled={false} />))).toBe(false);
		expect(marked(renderToStaticMarkup(<Question node={order} disabled={false} />))).toBe(false);
		// Saved, or inside a group, quiz or exam, which mark (or save) their own responses.
		expect(marked(renderToStaticMarkup(<Question node={text} disabled={false} completed groupResponse={answered} />))).toBe(false);
		expect(marked(renderToStaticMarkup(<Question node={text} disabled={false} hideSubmit groupResponse={answered} />))).toBe(false);
	});

	test("untouched shared quick checks, quizzes and language practice are not marked", () => {
		const document: UiDocument = { ...EXAM_FIXTURE_DOCUMENT, nodes: [
			{ type: "question", ...text },
			{ type: "question-group", id: "group", title: "Quick check", questions: [text, choice, order] },
			{ type: "quiz", id: "quiz", title: "Density", questions: [choice, text] },
		] } as UiDocument;
		const html = renderToStaticMarkup(<SharedUiDocumentRenderer document={document} />);
		expect(html).toContain('data-question-group="group"');
		expect(html).toContain('data-quiz="quiz"');
		expect(marked(html)).toBe(false);
		const practice: UiLanguagePracticeNode = { type: "language-practice", id: "language", title: "Spanish", language: "Spanish", rounds: LANGUAGE_PRACTICE_ROUNDS_FIXTURE };
		expect(marked(renderToStaticMarkup(<LanguagePractice node={practice} />))).toBe(false);
		// A first and only round of each kind, untouched: the round marker is off too.
		for (const round of LANGUAGE_PRACTICE_ROUNDS_FIXTURE) {
			const html = renderToStaticMarkup(<LanguagePractice node={{ ...practice, rounds: [round] }} />);
			expect(html).toContain(`data-kind="${round.kind}"`);
			expect(marked(html)).toBe(false);
		}
	});

	test("an untouched scored quiz and an unedited code block are not marked", () => {
		const question = { id: "q1", question: "Pick one", type: "multiple_choice", level: "recall", correctAnswer: "B", options: ["A", "B"], explanation: "Because B." } as QuizQuestion;
		const quiz = { topic: "Density", slug: "density", generatedAt: "2026-12-04T00:00:00.000Z", questions: [question], totalPoints: 1 } as unknown as Quiz;
		const quizHtml = renderToStaticMarkup(<QuizRenderer quiz={quiz} />);
		expect(quizHtml).toContain("quiz-frame");
		expect(marked(quizHtml)).toBe(false);
		const codeHtml = renderToStaticMarkup(<RunnableCodeBlock code={"console.log(1)"} language="js"><pre>console.log(1)</pre></RunnableCodeBlock>);
		expect(codeHtml).toContain("ch-code");
		expect(marked(codeHtml)).toBe(false);
	});
});
