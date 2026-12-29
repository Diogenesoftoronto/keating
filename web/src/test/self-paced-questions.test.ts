import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { gradeQuestionResponse, type UiCodingChallengeNode, type UiDocumentNode, type UiQuestion } from "@keating/learner-contracts";
import type { CodingRunResult } from "../components/labs/coding-runner";
import { canSettle, documentOf, isKeyed, keyedResponse, outcomeOf, readComponents, readQuestions, verdictOf, type Runner } from "../keating/self-paced/questions";

const read = (value: unknown, passages: Parameters<typeof readQuestions>[2] = []) => readQuestions([value], "practice", passages);
const one = (value: unknown) => {
	const [question] = read(value);
	if (!question) throw new Error("The question was left out.");
	return question;
};
const labels = (question: UiQuestion, ids: readonly string[]) => ids.map((id) => question.choices!.find((choice) => choice.id === id)!.label);

const CHOICE = { kind: "multiple_choice", prompt: "Why is it scaled?", choices: ["To keep gradients usable", "To save memory", "To sort the keys"], answer: "To keep gradients usable", explanation: "Softmax saturates.", hint: "Think of softmax." };

describe("questions a model wrote", () => {
	test("each kind keeps its right answer, wherever the choices end up", () => {
		const choice = one(CHOICE);
		expect(labels(choice, [choice.correctAnswer!])).toEqual(["To keep gradients usable"]);
		expect(choice).toMatchObject({ kind: "multiple_choice", explanation: "Softmax saturates.", hint: "Think of softmax." });

		const several = one({ kind: "multi_select", prompt: "Which take part?", choices: ["Query", "Key", "Value", "Loss"], answers: ["Query", "Key", "Value"] });
		expect(labels(several, several.correctAnswers!).sort()).toEqual(["Key", "Query", "Value"]);

		const steps = ["Multiply", "Scale", "Softmax", "Weigh the values"];
		const order = one({ kind: "ordering", prompt: "Put the steps in order.", items: steps });
		expect(order.correctAnswers).toEqual(steps);
		expect(order.items).not.toEqual(steps);
		expect([...order.items!].sort()).toEqual([...steps].sort());

		const pairs = one({ kind: "matching", prompt: "Match them.", pairs: [{ item: "Query", match: "What is looked for" }, { item: "Key", match: "What is offered" }] });
		expect(labels(pairs, pairs.correctMatches!)).toEqual(["What is looked for", "What is offered"]);

		const gaps = one({ kind: "fill_in", prompt: "Divide by the root of ____, then take the ____.", answers: ["d_k", "softmax"] });
		expect(gradeQuestionResponse(gaps, { questionId: gaps.id, type: "blanks", answers: ["d_k", "softmax"] })).toBe(1);

		const open = one({ kind: "open", prompt: "Explain the scaling.", rubric: "Large dot products push softmax into flat regions." });
		expect(open).toMatchObject({ rubric: "Large dot products push softmax into flat regions." });
		expect(isKeyed(open)).toBe(false);
		for (const question of [choice, several, order, pairs, gaps]) expect(isKeyed(question)).toBe(true);
	});

	test("the shared grader gives the key full credit, and other choices none, whatever the words", () => {
		// Choices that all begin with their own letter are read as "a) …"; that has a test of its own.
		const text = fc.string({ minLength: 1, maxLength: 30 }).filter((value) => value.trim() === value && !/^[a-p]($|[).:]\s)/i.test(value));
		fc.assert(fc.property(fc.uniqueArray(text, { minLength: 2, maxLength: 8, selector: (value) => value.toLocaleLowerCase() }), fc.nat(), (choices, pick) => {
			const answer = choices[pick % choices.length]!;
			const question = one({ kind: "multiple_choice", prompt: "Which?", choices, answer });
			for (const { id, label } of question.choices!) expect(gradeQuestionResponse(question, { questionId: question.id, type: "choice", optionIds: [id] })).toBe(label === answer ? 1 : 0);
			expect(gradeQuestionResponse(question, keyedResponse(question)!)).toBe(1);
			expect(question.choices!.map(({ label }) => label).sort()).toEqual([...choices].sort());
		}), { numRuns: 200 });
	});

	test("a question that nobody could answer rightly is left out", () => {
		const unsound = [
			{ ...CHOICE, answer: "Something else" },
			{ ...CHOICE, choices: ["Same", "same", "Other"], answer: "Other" },
			{ ...CHOICE, prompt: "  " },
			{ ...CHOICE, kind: "essay" },
			{ kind: "multi_select", prompt: "Which?", choices: ["A thing", "Another", "A third"], answers: ["A thing", "Not there"] },
			{ kind: "multi_select", prompt: "Which?", choices: ["A thing", "Another", "A third"], answers: [] },
			{ kind: "ordering", prompt: "Order these.", items: ["First", "Second"] },
			{ kind: "ordering", prompt: "Order these.", items: ["Twice", "Once", "Twice"] },
			{ kind: "matching", prompt: "Match.", pairs: [{ item: "A", match: "Same" }, { item: "B", match: "Same" }] },
			{ kind: "fill_in", prompt: "There is no gap here.", answers: ["gap"] },
			{ kind: "fill_in", prompt: "One ____ here.", answers: ["gap", "too many"] },
			{ kind: "open", prompt: "What does a good answer hold?" },
			"not a question", null, 7,
		];
		for (const value of unsound) expect({ value, read: read(value) }).toEqual({ value, read: [] });
		expect(readQuestions("nothing", "practice", [])).toEqual([]);
		// One bad question does not take the good ones along.
		expect(readQuestions([unsound[0], CHOICE], "practice", [])).toHaveLength(1);
	});

	test("choices that carry letters lose them, and an answer that is only a letter is understood", () => {
		const question = one({ ...CHOICE, choices: ["A) To keep gradients usable", "B) To save memory", "C) To sort the keys"], answer: "B" });
		expect(question.choices!.map(({ label }) => label).sort()).toEqual(["To keep gradients usable", "To save memory", "To sort the keys"]);
		expect(labels(question, [question.correctAnswer!])).toEqual(["To save memory"]);
		// Where one of the choices is itself a letter, it means what it says.
		const vitamin = one({ ...CHOICE, prompt: "Which vitamin?", choices: ["C", "A", "D"], answer: "A" });
		expect(labels(vitamin, [vitamin.correctAnswer!])).toEqual(["A"]);
	});

	test("an id depends on the words, so a new question never takes over the answers to an old one", () => {
		expect(one(CHOICE).id).toBe(one({ ...CHOICE, choices: [...CHOICE.choices, "To look clever"] }).id);
		expect(one(CHOICE).id).not.toBe(one({ ...CHOICE, prompt: "Why is it divided?" }).id);
		expect(readQuestions([CHOICE, CHOICE], "practice", [])).toHaveLength(1);
		expect(readQuestions(Array.from({ length: 9 }, (_, at) => ({ ...CHOICE, prompt: `Question ${at}` })), "practice", [])).toHaveLength(4);
	});

	test("a question can only point at passages the model was given", () => {
		const passages = [{ id: "p1", place: "Abstract", text: "…" }, { id: "p2", place: "Method", text: "…" }];
		expect(read({ ...CHOICE, from: ["p2", "[p1]", "p9", "p2", "../secrets"] }, passages)[0]!.from).toEqual(["p2", "p1"]);
		expect(read({ ...CHOICE, from: "p1" }, passages)[0]).not.toHaveProperty("from");
	});
});

const CHALLENGE = {
	type: "coding-challenge", title: "Scale the scores", prompt: "Write `scale`.", language: "javascript", entrypoint: "scale",
	starterCode: "function scale(score, size) {\n  return score;\n}", solution: "function scale(score, size) { return score / Math.sqrt(size); }",
	tests: [{ label: "Four", args: [2, 4], expected: 1 }, { label: "Nine", args: [3, 9], expected: 1 }],
};
const SIMULATION = {
	type: "simulation", title: "Softmax of two scores", brief: "Raise the gap and watch the weight.",
	parameters: [{ id: "gap", label: "Gap", min: 0, max: 10, step: 1, value: 40 }], readouts: [{ id: "double", label: "Twice the gap", expr: "gap * 2" }],
};
/** Runs the code as it is, which is safe for code that stands in this file. */
const runs: string[] = [];
const run: Runner = async (node, source): Promise<CodingRunResult> => {
	runs.push(source);
	const solve = new Function(`${source}\nreturn ${node.entrypoint};`)() as (...args: unknown[]) => unknown;
	return { cases: node.tests.map(({ id, args, expected }) => ({ id, passed: solve(...args) === expected, actual: solve(...args) })), durationMs: 1 } as unknown as CodingRunResult;
};

describe("exercises a model wrote", () => {
	test("a function to write is kept when the model's own solution passes and the starting code does not", async () => {
		const [kept] = await readComponents([CHALLENGE], "practice", { run });
		expect(kept).toMatchObject({ type: "coding-challenge", title: "Scale the scores", starterCode: CHALLENGE.starterCode });
		expect(JSON.stringify(kept)).not.toContain("Math.sqrt");
		// A wrong test would call right work wrong.
		expect(await readComponents([{ ...CHALLENGE, tests: [...CHALLENGE.tests, { label: "Wrong", args: [4, 4], expected: 9 }] }], "practice", { run })).toEqual([]);
		expect(await readComponents([{ ...CHALLENGE, starterCode: CHALLENGE.solution }], "practice", { run })).toEqual([]);
		expect(await readComponents([{ ...CHALLENGE, solution: "function scale( {" }], "practice", { run })).toEqual([]);
		runs.length = 0;
		expect(await readComponents([{ ...CHALLENGE, tests: [] }, { type: "html", html: "<script>" }, 4], "practice", { run })).toEqual([]);
		expect(runs).toEqual([]);
	});

	test("a model to play with stays within its own limits, and one with a formula that cannot be worked out is left out", async () => {
		expect((await readComponents([SIMULATION], "practice"))[0]).toMatchObject({ type: "simulation", parameters: [{ id: "gap", min: 0, max: 10, value: 10 }] });
		expect(await readComponents([{ ...SIMULATION, readouts: [{ id: "x", label: "X", expr: "fetch('/')" }] }], "practice")).toEqual([]);
		expect(await readComponents([{ ...SIMULATION, readouts: [{ id: "x", label: "X", expr: "unknown * 2" }] }], "practice")).toEqual([]);
	});

	test("one exercise is enough, and stopping stops", async () => {
		expect(await readComponents([SIMULATION, CHALLENGE], "practice", { run })).toHaveLength(1);
		const controller = new AbortController();
		await expect(readComponents([CHALLENGE], "practice", { signal: controller.signal, run: async (...args) => { controller.abort(new Error("Stopped.")); return run(...args); } })).rejects.toThrow("Stopped.");
	});

	test("what was done with an exercise is worth what the shared rules say", async () => {
		const [node] = await readComponents([CHALLENGE], "practice", { run }) as [UiCodingChallengeNode];
		const ran = (...passed: boolean[]) => outcomeOf(node, { type: "run-coding-challenge", nodeId: node.id, runId: "r", code: "code", durationMs: 1, cases: passed.map((ok, at) => ({ testId: `t${at + 1}`, passed: ok })) }, "Ran it");
		expect(ran(true, true)).toEqual({ answer: "code", credit: 1 });
		expect(ran(true, false)).toEqual({ answer: "code", credit: 0.5 });
		expect([1, 0.5, 0].map(verdictOf)).toEqual(["met", "partly", "not-met"]);

		const question = { type: "question", ...one(CHOICE) } as Extract<UiDocumentNode, { type: "question" }>;
		expect(outcomeOf(question, { type: "choose-option", nodeId: question.id, optionIds: [question.correctAnswer!] }, "Answered")).toEqual({ answer: "Answered", credit: 1 });
		expect(outcomeOf(question, { type: "retry" }, "Again")).toBeUndefined();
	});

	test("an activity can be completed by anybody only when two things in it settle themselves", async () => {
		const [code] = await readComponents([CHALLENGE], "practice", { run });
		const [play] = await readComponents([SIMULATION], "practice");
		const keyed = one(CHOICE);
		const open = one({ kind: "open", prompt: "Explain.", rubric: "Why." });
		expect(canSettle({ questions: [keyed, open] })).toBe(false);
		expect(canSettle({ questions: [keyed, one({ ...CHOICE, prompt: "Another" })] })).toBe(true);
		expect(canSettle({ questions: [keyed, open], components: [code!] })).toBe(true);
		expect(canSettle({ questions: [keyed, open], components: [play!] })).toBe(false);
		expect(documentOf(code!, "d", 0)).toMatchObject({ lifecycle: "ready", retention: "ephemeral", nodes: [code] });
	});
});
