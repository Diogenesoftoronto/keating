/** KQ-028: a tutor quiz with `timeLimit: 0`, on a question or on the quiz, builds and shows no clock. */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createParser } from "@openuidev/react-lang";
import { compileOpenUISourceToSharedDocument } from "@keating/learner-contracts";
import { keatingOpenUILibrary } from "../keating/openui/library";
import { SharedUiDocumentRenderer } from "../keating/openui/shared-renderer";

const transfer = { id: "design", type: "transfer", level: "transfer", question: "Design a cache for a slow API.", correctAnswer: "Keys, expiry and invalidation", explanation: "A strong answer names all three." };
const recall = { id: "ttl", type: "multiple_choice", level: "recall", question: "What limits a cached answer?", options: ["Its time to live", "Its size"], correctAnswer: "Its time to live", explanation: "TTL." };
const quiz = (questions: unknown[], timeLimit?: number) =>
	`root = LearningSurface([check])\ncheck = Quiz("cache-check", "Caching", ${JSON.stringify(questions)}, "resumable"${timeLimit === undefined ? "" : `, ${timeLimit}`})`;
const rendered = (source: string) => renderToStaticMarkup(<SharedUiDocumentRenderer document={compileOpenUISourceToSharedDocument(source, { documentId: "untimed", createdAt: "2026-12-04T00:00:00.000Z" })} />);
const clock = (html: string) => /role="timer"/u.test(html) ? /quiz-countdown__digits">(?:<[^>]*>)*?(\d+:\d\d)</u.exec(html)?.[1] ?? "timer" : undefined;

describe("untimed tutor quizzes", () => {
	test("the tutor grammar accepts timeLimit 0 on a quiz question, as its guidance says", () => {
		const result = createParser(keatingOpenUILibrary.toJSONSchema()).parse(quiz([{ ...transfer, timeLimit: 0 }, recall]));
		expect(result.meta.errors).toEqual([]);
		expect(result.root?.typeName).toBe("LearningSurface");
		// The published schema must not forbid what the guidance offers.
		const schema = JSON.stringify(keatingOpenUILibrary.toJSONSchema());
		const limits = [...schema.matchAll(/"timeLimit":(\{[^}]*\})/gu)].map((match) => JSON.parse(match[1]!) as { minimum?: number; exclusiveMinimum?: number });
		expect(limits.length).toBeGreaterThan(0);
		for (const limit of limits) {
			expect(limit.exclusiveMinimum).toBeUndefined();
			if (limit.minimum !== undefined) expect(limit.minimum).toBe(0);
		}
	});

	test("a question with timeLimit 0 renders without a clock", () => {
		expect(clock(rendered(quiz([{ ...transfer, timeLimit: 0 }, recall])))).toBeUndefined();
	});

	test("a quiz with timeLimit 0 renders without a clock, not with the 120 second default", () => {
		expect(clock(rendered(quiz([transfer, recall])))).toBe("2:00");
		expect(clock(rendered(quiz([transfer, recall], 0)))).toBeUndefined();
		expect(clock(rendered(quiz([{ ...recall, timeLimit: 45 }, transfer], 0)))).toBe("0:45");
	});
});
