import { describe, expect, it } from "bun:test";
import { createParser } from "@openuidev/react-lang";

import {
	keatingOpenUILibrary,
	keatingOpenUIPrompt,
	keatingOpenUIQuestionExampleProgram,
	keatingOpenUIQuestionTypeGuide,
	keatingOpenUIQuestionVarietyExampleProgram,
	keatingOpenUIStudyPlanExampleProgram,
} from "../keating/openui/library";
import {
	loadOpenUIState,
	openUIStateKey,
	saveOpenUIState,
} from "../keating/openui/renderer";
import { normalizeQuestionForm } from "../components/QuestionRenderer";
import {
	OPENUI_SOURCE_PARITY_FIXTURE,
	UI_QUESTION_TYPES,
	WEB_OPENUI_COMPONENTS,
} from "../../../packages/learner-contracts/src/index";

const QUESTION_TYPES = ["choice", "text", "blanks", "classification", "matching", "ordering"] as const;
const QUIZ_TYPES = ["multiple_choice", "multi_select", "true_false", "fill_in", "short_answer", "transfer", "slider", "dropdown", "ordering"] as const;

class MemoryStorage {
	private readonly values = new Map<string, string>();
	getItem(key: string) { return this.values.get(key) ?? null; }
	setItem(key: string, value: string) { this.values.set(key, value); }
}

describe("Keating OpenUI library", () => {
	it("parses a streamed learning surface with forward references", () => {
		const parser = createParser(keatingOpenUILibrary.toJSONSchema());
		const result = parser.parse([
			'root = LearningSurface([explanation, check], "Fractions", "Build a visual model", "resumable")',
			'explanation = Explanation("A fraction names equal parts of a whole.")',
			'check = Question([{question: "Which is one half?", choices: ["1/2", "1/3"], type: "choice"}], "ephemeral", "fractions", "Try one")',
		].join("\n"));

		expect(result.root?.typeName).toBe("LearningSurface");
		expect(result.meta.errors).toEqual([]);
		expect(result.meta.unresolved).toEqual([]);
	});

	it("generates prompt instructions for the curated grammar", () => {
		expect(keatingOpenUIPrompt).toContain("LearningSurface");
		expect(keatingOpenUIPrompt).toContain("Question(");
		expect(keatingOpenUIPrompt).toContain("lifecycle=ephemeral|resumable|workspace");
		expect(keatingOpenUIPrompt).toContain("## Question type catalog");
		expect(keatingOpenUIPrompt).toContain("Choose the format from the learning operation");
		expect(keatingOpenUIPrompt).toContain("Question` and `Quiz` use different type names");
		expect(keatingOpenUIPrompt).toContain("## Canonical Question interaction");
		expect(keatingOpenUIPrompt).toContain("stop and wait for the learner's submitted answer");
		expect(keatingOpenUIPrompt).toContain("```openui lifecycle=ephemeral id=dns-caching-check");
		expect(keatingOpenUIPrompt).toContain("```openui lifecycle=ephemeral id=dns-question-variety");
		expect(keatingOpenUIPrompt).toContain("## Canonical detailed lesson plan");
		expect(keatingOpenUIPrompt).toContain("No fixed section count or nesting depth is required");
		expect(keatingOpenUIPrompt).toContain("expandable dependency graph");
		expect(keatingOpenUIPrompt).toContain("relatedPlans");
	});

	it("keeps the canonical question example valid against the live component grammar", () => {
		const parser = createParser(keatingOpenUILibrary.toJSONSchema());
		const result = parser.parse(keatingOpenUIQuestionExampleProgram);

		expect(result.root?.typeName).toBe("LearningSurface");
		expect(result.meta.errors).toEqual([]);
		expect(result.meta.unresolved).toEqual([]);
	});

	it("documents every available Question and Quiz format for the model", () => {
		const [conversational, scored] = keatingOpenUIQuestionTypeGuide
			.split("Conversational `Question` types:")[1]!
			.split("Scored `Quiz` types:") as [string, string];
		for (const type of QUESTION_TYPES) expect(conversational).toContain(`\`${type}\``);
		for (const type of QUIZ_TYPES) expect(scored).toContain(`\`${type}\``);

		const generatedGrammar = keatingOpenUILibrary.prompt({
			inlineMode: true,
			toolCalls: false,
			bindings: true,
		});
		expect(generatedGrammar).toContain("itemLabel?: string");
		expect(generatedGrammar).toContain("choiceLabel?: string");
		expect(generatedGrammar).toContain("reasonLabel?: string");
		expect(generatedGrammar).toContain("uniqueMatches?: boolean");
	});

	it("accepts every format the shared learner contract can render", () => {
		expect([...new Set([...QUESTION_TYPES, ...QUIZ_TYPES])].sort()).toEqual([...UI_QUESTION_TYPES].sort());
		const parser = createParser(keatingOpenUILibrary.toJSONSchema());
		const errors = (component: string) => {
			const result = parser.parse(`root = LearningSurface([check])\ncheck = ${component}`);
			return [...result.meta.errors, ...result.meta.unresolved];
		};
		for (const type of QUESTION_TYPES) {
			expect(errors(`Question([{ question: "Try ___", type: "${type}", items: ["a", "b"], choices: ["x", "y"] }])`)).toEqual([]);
		}
		for (const type of QUIZ_TYPES) {
			expect(errors(`Quiz("q", "Topic", [{ id: "one", type: "${type}", level: "recall", question: "Try", options: ["x", "y"], items: ["a", "b"], correctAnswer: "x", correctAnswers: ["x"], explanation: "Because." }])`)).toEqual([]);
		}
		expect(errors('Question([{ question: "Try", type: "short_answer" }])')).not.toEqual([]);
		expect(errors('Quiz("q", "Topic", [{ id: "one", type: "text", level: "recall", question: "Try", correctAnswer: "x", explanation: "Because." }])')).not.toEqual([]);
	});

	it("holds an ordering question to rows and a key the learner can reach", () => {
		const question = keatingOpenUILibrary.components.Question!.props;
		const quiz = keatingOpenUILibrary.components.Quiz!.props;
		const ask = (fields: object) => question.safeParse({ questions: [{ question: "Order these", type: "ordering", ...fields }] }).success;
		const score = (fields: object) => quiz.safeParse({
			id: "q", topic: "Topic",
			questions: [{ id: "one", type: "ordering", level: "recall", question: "Order these", correctAnswer: "a", explanation: "Because.", ...fields }],
		}).success;
		expect(ask({ items: ["b", "a"], correctAnswers: ["a", "b"] })).toBe(true);
		expect(ask({ items: ["b", "a"] })).toBe(true);
		expect(ask({})).toBe(false);
		expect(ask({ items: ["a"] })).toBe(false);
		expect(ask({ items: ["b", "a"], correctAnswers: ["a", "c"] })).toBe(false);
		// A scored round cannot leave the right order out: nothing else could grade it.
		expect(score({ items: ["b", "a"], correctAnswers: ["a", "b"] })).toBe(true);
		expect(score({ items: ["b", "a"] })).toBe(false);
		expect(score({ items: ["b", "a"], correctAnswers: ["a"] })).toBe(false);
	});

	it("keeps the all-types Question example valid against the live component grammar", () => {
		const parser = createParser(keatingOpenUILibrary.toJSONSchema());
		const result = parser.parse(keatingOpenUIQuestionVarietyExampleProgram);

		expect(result.root?.typeName).toBe("LearningSurface");
		expect(result.meta.errors).toEqual([]);
		expect(result.meta.unresolved).toEqual([]);
	});

	it("normalizes a text question to include an answer control", () => {
		const data = normalizeQuestionForm({
			questions: [{ question: "What changed?", type: "text" }],
		});
		expect(data?.questions[0]?.allowText).toBe(true);
	});

	it("keeps the nested lesson-plan example valid against the live component grammar", () => {
		const parser = createParser(keatingOpenUILibrary.toJSONSchema());
		const result = parser.parse(keatingOpenUIStudyPlanExampleProgram);

		expect(result.root?.typeName).toBe("LearningSurface");
		expect(result.meta.errors).toEqual([]);
		expect(result.meta.unresolved).toEqual([]);
		expect(keatingOpenUIStudyPlanExampleProgram).toContain('planId: "dns-observability-lab"');
		expect(keatingOpenUIStudyPlanExampleProgram).toContain('planId: "dns-resolution-core"');
	});

	it("parses the shared cross-surface fixture with every registered component", () => {
		const parser = createParser(keatingOpenUILibrary.toJSONSchema());
		const result = parser.parse(OPENUI_SOURCE_PARITY_FIXTURE);

		expect(result.root?.typeName).toBe("LearningSurface");
		expect(result.meta.errors).toEqual([]);
		expect(result.meta.unresolved).toEqual([]);
		for (const component of WEB_OPENUI_COMPONENTS) {
			expect(OPENUI_SOURCE_PARITY_FIXTURE).toContain(`${component}(`);
		}
	});

	it("persists resumable state and skips ephemeral state", () => {
		const storage = new MemoryStorage();
		const resumable = { id: "quiz-1", lifecycle: "resumable" as const, revision: 0 };
		const ephemeral = { id: "question-1", lifecycle: "ephemeral" as const, revision: 0 };

		expect(saveOpenUIState(storage, resumable, { answer: "1/2" })).toBe(true);
		expect(loadOpenUIState(storage, resumable)).toEqual({ answer: "1/2" });
		expect(storage.getItem(openUIStateKey(resumable.id))).not.toBeNull();
		expect(saveOpenUIState(storage, ephemeral, { answer: "temporary" })).toBe(false);
		expect(loadOpenUIState(storage, ephemeral)).toEqual({});
	});

	it("migrates legacy state to a session-scoped document id", () => {
		const storage = new MemoryStorage();
		const legacy = { id: "message-1-document", lifecycle: "resumable" as const, revision: 0 };
		const scoped = {
			id: "session-1-message-1-document",
			lifecycle: "resumable" as const,
			revision: 0,
			legacyIds: [legacy.id],
		};
		saveOpenUIState(storage, legacy, { notes: "keep this" });

		expect(loadOpenUIState(storage, scoped)).toEqual({ notes: "keep this" });
		expect(storage.getItem(openUIStateKey(scoped.id))).toBe(
			storage.getItem(openUIStateKey(legacy.id)),
		);
	});
});
