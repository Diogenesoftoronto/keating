/**
 * The questions and exercises of an activity: read from what a model wrote, and
 * what an answer to them is worth.
 *
 * A model gives the right answer in words. Which choice that is, and in what
 * order the choices are shown, is worked out here, so a key can never point at a
 * choice that is not there. Whatever does not hold together is left out, because
 * nobody could answer it rightly.
 */
import {
	gradeQuestionResponse, responseForQuestionAction, responseHasAnswer, UI_CONTRACT_VERSION, validateUiDocument,
	type UiCodingChallengeNode, type UiDocument, type UiDocumentNode, type UiOption, type UiQuestion, type UiQuestionGroupResponse,
} from "@keating/learner-contracts";
import { seededRandom, shortHash, shuffled } from "../../../../shared/codebase/hash.js";
import type { CodingRunResult } from "../../components/labs/coding-runner";
import type { SharedUiActionIntent } from "../openui/shared-actions";
import { RIGHT_ANSWERS, type MaterialQuestion, type Passage, type Verdict } from "./contract";

// ---- Keys ----

/** What somebody who knows would answer, or undefined for a question that only a reader can judge. */
export function keyedResponse(question: UiQuestion): UiQuestionGroupResponse | undefined {
	const { id: questionId, kind, items = [], choices, correctAnswer, correctAnswers = [], correctMatches = [] } = question;
	const key = correctAnswers.length ? correctAnswers : correctAnswer ? [correctAnswer] : [];
	if (kind === "matching" || kind === "classification") {
		const matches = correctMatches.length ? correctMatches : correctAnswers;
		return { questionId, type: "rows", rows: items.map((item, at) => ({ item, optionId: matches[at] ?? "" })) };
	}
	if (kind === "ordering") return { questionId, type: "order", items: key };
	if (kind === "blanks" || kind === "fill_in") return { questionId, type: "blanks", answers: key };
	if (choices) return { questionId, type: "choice", optionIds: question.multiSelect || kind === "multi_select" ? key : key.slice(0, 1) };
	return key.length ? { questionId, type: "text", answer: key[0]! } : undefined;
}

/** Whether the shared grader can settle an answer to this question: it has a key, and the key is right by its own rules. */
export function isKeyed(question: UiQuestion): boolean {
	const response = keyedResponse(question);
	return response !== undefined && gradeQuestionResponse(question, response) === 1;
}

export const verdictOf = (credit: number): Verdict => credit >= 1 ? "met" : credit > 0 ? "partly" : "not-met";

// ---- What a model wrote ----

const LONGEST = { prompt: 1_500, choice: 300, note: 1_500, hint: 600 } as const;
const clean = (value: unknown, most: number): string => typeof value === "string" ? value.trim().slice(0, most) : typeof value === "number" ? String(value) : "";
const words = (value: unknown, most: number = LONGEST.choice): string[] => Array.isArray(value) ? value.map((one) => clean(one, most)).filter(Boolean) : [];
const isDistinct = (texts: readonly string[]): boolean => new Set(texts.map((text) => text.toLocaleLowerCase())).size === texts.length;
const LETTERS = "abcdefghijklmnop";

/** The text of a question as the shared components take it: a gap is three underscores or more. */
const GAP = /_{3,}/g;

/** The kinds a model may write, as they are described to it. */
export const KEYED_SHAPES = [
	'{"kind":"multiple_choice","prompt":string,"choices":string[] (3 to 5, one of them right),"answer":string (the right choice, word for word)}',
	'{"kind":"multi_select","prompt":string,"choices":string[] (4 to 6),"answers":string[] (every right choice, word for word)}',
	'{"kind":"ordering","prompt":string,"items":string[] (3 to 6 steps, in the RIGHT order)}',
	'{"kind":"matching","prompt":string,"pairs":[{"item":string,"match":string}] (3 to 5, no match used twice)}',
	'{"kind":"fill_in","prompt":string (with ____ where a word or number is missing),"answers":string[] (one for each gap, a single word or number that nothing else could replace)}',
];
export const OPEN_SHAPE = '{"kind":"open","prompt":string,"rubric":string (what a right answer must contain, specifically enough to mark against)}';

/** The part of a question that depends on its kind, or undefined when it does not add up. */
function keyed(raw: Record<string, unknown>, prompt: string, id: string): Partial<UiQuestion> | undefined {
	const random = seededRandom(id);
	/** Models tend to put the right answer first. */
	const lettered = (texts: readonly string[]): UiOption[] => shuffled(texts, random).map((label, at) => ({ id: LETTERS[at]!, label }));
	const written = words(raw.choices);
	// Some write "A) …" in front of every choice, and then answer with the letter alone.
	const isMarked = written.length > 0 && written.every((label, at) => new RegExp(`^${LETTERS[at]}[).:]\\s`, "i").test(label));
	const unmarked = (label: string) => isMarked ? label.replace(/^[a-p][).:]\s+/i, "") : label;
	const choices = written.map(unmarked);
	const named = (answer: string) => choices.includes(unmarked(answer)) ? unmarked(answer) : /^[a-p]$/i.test(answer) ? choices[LETTERS.indexOf(answer.toLowerCase())] ?? answer : answer;
	const answers = words(raw.answers);
	const fits = (texts: readonly string[], least: number, most: number) => texts.length >= least && texts.length <= most && isDistinct(texts);
	switch (raw.kind) {
		case "multiple_choice": {
			const options = lettered(choices);
			const right = options.find(({ label }) => label === named(clean(raw.answer, LONGEST.choice)));
			return right && fits(choices, 2, 8) ? { kind: "multiple_choice", choices: options, correctAnswer: right.id } : undefined;
		}
		case "multi_select": {
			const options = lettered(choices);
			const wanted = new Set(answers.map(named));
			const right = options.filter(({ label }) => wanted.has(label));
			return fits(choices, 3, 10) && right.length === wanted.size && right.length > 0 ? { kind: "multi_select", multiSelect: true, choices: options, correctAnswers: right.map((option) => option.id) } : undefined;
		}
		case "ordering": {
			const items = words(raw.items);
			if (!fits(items, 3, 8)) return undefined;
			let shown = shuffled(items, random);
			// Shown in the right order, there would be nothing to do.
			while (shown.every((item, at) => item === items[at])) shown = shuffled(items, random);
			return { kind: "ordering", items: shown, correctAnswers: items };
		}
		case "matching": {
			const pairs = (Array.isArray(raw.pairs) ? raw.pairs : []).flatMap((pair: unknown) => {
				const { item, match } = (pair && typeof pair === "object" ? pair : {}) as Record<string, unknown>;
				return clean(item, LONGEST.choice) && clean(match, LONGEST.choice) ? [{ item: clean(item, LONGEST.choice), match: clean(match, LONGEST.choice) }] : [];
			});
			if (!fits(pairs.map(({ item }) => item), 2, 8) || !isDistinct(pairs.map(({ match }) => match))) return undefined;
			const options = lettered(pairs.map(({ match }) => match));
			return { kind: "matching", items: pairs.map(({ item }) => item), choices: options, correctMatches: pairs.map(({ match }) => options.find(({ label }) => label === match)!.id) };
		}
		case "fill_in": {
			const gaps = prompt.match(GAP)?.length ?? 0;
			return gaps > 0 && gaps === answers.length ? { kind: "fill_in", blanks: answers.map(() => ({})), correctAnswers: answers } : undefined;
		}
		default: return undefined;
	}
}

/** A document of one component, which is what the shared renderer and validator take. */
export function documentOf(node: UiDocumentNode, id: string, at: number): UiDocument {
	const time = new Date(at).toISOString();
	return { schemaVersion: UI_CONTRACT_VERSION, id, revision: 1, lifecycle: "ready", retention: "ephemeral", supportedSurfaces: ["web"], nodes: [node], createdAt: time, updatedAt: time };
}
const isSound = (node: UiDocumentNode): boolean => validateUiDocument(documentOf(node, "check", 0));

/** The marks among these that belong to a passage the model was given. It cannot point anywhere else. */
export const marksIn = (value: unknown, passages: readonly Passage[]): string[] => [...new Set(words(value, 12).map((mark) => mark.replace(/^\[|\]$/g, "")))].filter((mark) => passages.some(({ id }) => id === mark)).slice(0, 6);

/** Questions out of a model's reply, as many as hold together, up to `most`. The id depends on the words, so a new question never takes over old answers. */
export function readQuestions(value: unknown, activityId: string, passages: readonly Passage[], most = 4): MaterialQuestion[] {
	const seen = new Set<string>();
	return (Array.isArray(value) ? value : []).flatMap((item: unknown): MaterialQuestion[] => {
		if (!item || typeof item !== "object") return [];
		const raw = item as Record<string, unknown>;
		const prompt = clean(raw.prompt, LONGEST.prompt);
		const rubric = clean(raw.rubric, LONGEST.note);
		const id = `${activityId.slice(0, 48)}-${shortHash(`${String(raw.kind)}\n${prompt}`).slice(0, 8)}`;
		if (!prompt || seen.has(id)) return [];
		const key = keyed(raw, prompt, id);
		if (!key && !rubric) return [];
		const [explanation, hint] = [clean(raw.explanation, LONGEST.note), clean(raw.hint, LONGEST.hint)];
		const question: UiQuestion = { id, prompt, ...(key ?? { rubric }), ...(hint ? { hint } : {}), ...(key && explanation ? { explanation } : {}) };
		if (!isSound({ type: "question", ...question }) || (key && !isKeyed(question))) return [];
		seen.add(id);
		const from = marksIn(raw.from, passages);
		return [from.length ? { ...question, from } : question];
	}).slice(0, most);
}

export type Runner = (node: UiCodingChallengeNode, source: string, signal?: AbortSignal) => Promise<CodingRunResult>;

/** Exercises a model may add, as they are described to it. */
export const COMPONENT_SHAPES = {
	code: '{"type":"coding-challenge","title":string,"prompt":string,"language":"javascript"|"typescript","entrypoint":string (name of the function to write),"starterCode":string (compiles, but does not solve it),"solution":string (complete code that passes every test),"tests":[{"label":string,"args":any[],"expected":any}] (3 to 5, plain JSON values)}',
	model: '{"type":"simulation","title":string,"brief":string (what to try and what to watch for),"parameters":[{"id":string,"label":string,"unit":string,"min":number,"max":number,"step":number,"value":number}],"readouts":[{"id":string,"label":string,"unit":string,"expr":string (only + - * / % ^, numbers, parentheses and parameter ids)}]}',
};

const slug = (value: unknown, fallback: string): string => clean(value, 48).replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || fallback;
const finite = (value: unknown, fallback: number): number => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const records = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value : []).filter((one): one is Record<string, unknown> => one !== null && typeof one === "object");

function simulation(raw: Record<string, unknown>, id: string): UiDocumentNode {
	const brief = clean(raw.brief, LONGEST.note);
	const named = (one: Record<string, unknown>, fallback: string) => {
		const unit = clean(one.unit, 24);
		return { id: slug(one.id, fallback), label: clean(one.label, 120), ...(unit ? { unit } : {}) };
	};
	return {
		type: "simulation", id, title: clean(raw.title, 200), ...(brief ? { brief } : {}),
		parameters: records(raw.parameters).slice(0, 6).map((one, at) => {
			const [min, max, step] = [finite(one.min, 0), finite(one.max, 1), finite(one.step, 0)];
			return { ...named(one, `p${at + 1}`), min, max, ...(step > 0 ? { step } : {}), value: Math.min(max, Math.max(min, finite(one.value, min))) };
		}),
		readouts: records(raw.readouts).slice(0, 6).map((one, at) => ({ ...named(one, `r${at + 1}`), expr: clean(one.expr, 512) })),
	};
}

/**
 * Exercises out of a model's reply. A function to write is only kept when the
 * model's own solution passes its tests and the code the learner starts from
 * does not: a test that is wrong would call right work wrong.
 */
export async function readComponents(value: unknown, activityId: string, options: { run?: Runner; signal?: AbortSignal } = {}): Promise<UiDocumentNode[]> {
	const found: UiDocumentNode[] = [];
	for (const raw of records(value).slice(0, 2)) {
		const id = `${activityId.slice(0, 48)}-do-${shortHash(clean(raw.title, 200) + clean(raw.prompt, LONGEST.note)).slice(0, 8)}`;
		if (raw.type === "simulation") {
			const node = simulation(raw, id);
			if (isSound(node)) found.push(node);
		}
		if (raw.type !== "coding-challenge") continue;
		const node: UiCodingChallengeNode = {
			type: "coding-challenge", id, title: clean(raw.title, 200), prompt: clean(raw.prompt, 4_000), language: raw.language === "typescript" ? "typescript" : "javascript",
			entrypoint: clean(raw.entrypoint, 80), starterCode: clean(raw.starterCode, 8_000),
			tests: records(raw.tests).slice(0, 6).map((one, at) => ({ id: `t${at + 1}`, label: clean(one.label, 200) || `Sample ${at + 1}`, args: (Array.isArray(one.args) ? one.args : []) as UiCodingChallengeNode["tests"][number]["args"], expected: one.expected as UiCodingChallengeNode["tests"][number]["expected"] })),
		};
		if (!isSound(node)) continue;
		const run = options.run ?? (await import("../../components/labs/coding-runner")).runCodingChallenge;
		const passes = async (source: string) => (await run(node, source, options.signal)).cases.every((one) => one.passed);
		const isSolved = await passes(clean(raw.solution, 16_000)).catch(() => false);
		options.signal?.throwIfAborted();
		if (isSolved && !await passes(node.starterCode).catch(() => false)) found.push(node);
		options.signal?.throwIfAborted();
	}
	return found.slice(0, 1);
}

// ---- What was done with a component ----

export interface Outcome {
	/** What the learner did, in words. */
	answer: string;
	/** From 0 to 1, by the rules the chat grades with. Undefined where only a reader could tell. */
	credit?: number;
}

const share = (credits: readonly number[]): number => credits.length ? credits.reduce((sum, credit) => sum + credit, 0) / credits.length : 0;

/** Reads a learner's action on a component. Undefined for one that is not work, such as moving on. */
export function outcomeOf(node: UiDocumentNode, intent: SharedUiActionIntent, says: string): Outcome | undefined {
	switch (intent.type) {
		case "run-coding-challenge": return { answer: intent.code, credit: share(intent.cases.map(({ passed }) => passed ? 1 : 0)) };
		case "submit-answer": case "choose-option": {
			if (node.type !== "question") return undefined;
			const credit = gradeQuestionResponse(node, responseForQuestionAction(intent as Parameters<typeof responseForQuestionAction>[0], node));
			return { answer: says, ...(credit === undefined ? {} : { credit }) };
		}
		case "submit-question-group": {
			if (node.type !== "question-group") return undefined;
			const credits = node.questions.map((question) => {
				const response = intent.responses.find(({ questionId }) => questionId === question.id);
				return response && responseHasAnswer(response) ? gradeQuestionResponse(question, response) : 0;
			});
			return { answer: says, ...(credits.some((credit) => credit === undefined) ? {} : { credit: share(credits as number[]) }) };
		}
		case "complete-quiz": return { answer: says, ...(node.type !== "quiz" || intent.pendingGradeQuestionIds.length ? {} : { credit: intent.partialCreditPoints / Math.max(1, node.questions.length) }) };
		case "complete-language-practice": return { answer: says, ...(intent.objectiveTotal ? { credit: intent.correct / intent.objectiveTotal } : {}) };
		case "observe-lab": return { answer: intent.evidence, credit: intent.passed ? 1 : 0 };
		case "share-simulation": case "share-manipulative": case "share-interactive": case "submit-task": return { answer: says };
		default: return undefined;
	}
}

/** Components that say for themselves whether the work is right. */
const SETTLED: ReadonlySet<UiDocumentNode["type"]> = new Set(["coding-challenge", "lab", "language-practice", "question", "question-group", "quiz"]);

/** Whether enough in here can be settled without a judge, so that anybody can complete the activity. */
export const canSettle = ({ questions, components = [] }: { questions: readonly UiQuestion[]; components?: readonly UiDocumentNode[] }): boolean =>
	questions.filter(isKeyed).length + components.filter(({ type }) => SETTLED.has(type)).length >= RIGHT_ANSWERS;
