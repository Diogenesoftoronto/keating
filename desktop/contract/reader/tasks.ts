/**
 * Everything the course and practice can ask, as an app draws it, and what it says once there is an answer. What a
 * step holds is taken from the activity as it is, and the sentences are those of the web app's components.
 */
import type { UiQuestion } from "../../../packages/learner-contracts/src/ui.js";
import type { CheckedActivity, CodeActivity, CodebaseQuestion, StoryPerson, TraceStep } from "../../../shared/codebase/index.js";
import { EVIDENCE_LABELS, type EvidenceKind } from "../../../shared/evidence.js";
import { ago } from "../../../web/src/components/codebase/labels.js";
import { capital, inWords, withoutCodeSpans } from "../../../web/src/components/codebase/course/words.js";
import type { Answer, Arrow } from "../../../web/src/keating/codebase/course-answers.js";
import { QUESTION_KIND_LABELS } from "../../../web/src/keating/codebase/practice.js";
import { deckOf } from "../../../web/src/keating/codebase/topic.js";
import { ROLES } from "../../../web/src/keating/codebase/story.js";
import { askFor, code, codeAt, plain, some, spans, type Action, type Block } from "./blocks.js";
import type { Study } from "./desk.js";
import { excerpt, filled, snippet, textOf, type CodeRow, type Excerpt, type LineTone } from "./excerpt.js";
import { linesOf, prose, sources, wrote, type Lines } from "./taught.js";
import { splitSource } from "../../../web/src/keating/codebase/text.js";

/** A question with the shared controls. In a bug hunt every line of the code is a choice: `lines` says which. */
export interface Ask { t: "question"; id: string; name: string; question: UiQuestion; code?: Excerpt; lines?: Array<[number, string]> }
export interface TracedStep { symbol: string; go: string; path: string; says: string; code: Excerpt; told: Excerpt; ask: Ask; right: string; md: string }
export type Task =
	| Ask
	| { t: "arrange"; id: string; md: string; symbol: string; head: CodeRow[]; tail: CodeRow[]; blocks: Array<{ id: string; rows: CodeRow[] }> }
	| { t: "wire"; id: string; md: string; nodes: Array<{ id: string; label: string; md: string }>; given: Arrow[]; missing: number }
	| { t: "impact"; id: string; md: string; files: FileRow[]; hint?: string }
	| { t: "trace"; id: string; md: string; steps: TracedStep[]; end: { symbol: string; go: string } }
	| { t: "try"; id: string; md: string; symbol: string }
	| { t: "explain"; id: string; md: string; points: Array<{ blocks: Block[] }>; enough: number }
	| { t: "cards"; id: string; md: string; /** Where they are kept. */ deck: ReturnType<typeof deckOf>; cards: Array<{ id: string; md: string; blocks: Block[]; front: string; back: string }> }
	| { t: "change"; id: string }
	| { t: "account"; id: string; blocks: Block[]; actions: Action[] }
	| { t: "read"; id: string; md: string; why: string; go: string; lines: Lines; changed?: true; ask: string };
export interface FileRow { path: string; md: string }

/** What is said about an answer, and what settles it. */
export interface Told {
	credit: number;
	result: "right" | "wrong";
	glyph: "check" | "x" | "bulb";
	/** "Right." and its like, before the reason. Empty where the answer alone is shown. */
	says: string;
	md: string;
	/** The right answer in words, for controls that cannot show it. */
	key: Array<{ md: string; note?: string }>;
	blocks: Block[];
	/** The function as it is written. */
	excerpt?: Excerpt;
	/** The code of the question with the answer in it. */
	code?: Excerpt;
	/** Why it counts for less. */
	aside?: string;
	/** Addresses that put it to the tutor. */
	ask?: string[];
	order?: string[];
	arrows?: Array<Arrow & { look: "right" | "wrong" | "missed"; says: string; line?: string; go?: string }>;
	files?: Array<{ path: string; result: "right" | "wrong" | "left"; says?: string; line?: string; go?: string }>;
}

/* What is asked */

/** Lines that a question can be answered with by pointing at them, when its choices are lines. */
function lineChoices({ kind, code: shown, question }: CodebaseQuestion): Array<[number, string]> | undefined {
	if (kind !== "bug-hunt" || !shown) return undefined;
	const lines = (question.choices ?? []).map((choice): [number, string] => [Number(/(\d+)/.exec(choice.id)?.[1]), choice.id]);
	return lines.length && lines.every(([line]) => line) ? lines : undefined;
}

/** The right answer is told by the page around the question, with the reason and the lines, so the controls get neither. */
export async function questionTask(study: Study, one: CodebaseQuestion, isCheck = false): Promise<Ask> {
	const { explanation: _, citations: __, hint, ...question } = one.question as UiQuestion;
	const lines = lineChoices(one);
	return {
		t: "question", id: one.id, name: QUESTION_KIND_LABELS[one.kind].name, question: { ...question, ...(hint && !isCheck ? { hint } : {}) } as UiQuestion,
		...(one.code ? { code: await excerpt(study, one.code, lines ? withoutCodeSpans(one.question.prompt) : `Code for this question, from ${one.code.path}`) } : {}), ...(lines ? { lines } : {}),
	};
}

async function traced(study: Study, id: string, step: TraceStep, at: number, of: number): Promise<TracedStep> {
	return {
		symbol: step.symbol, go: codeAt(step.citation), path: step.code.path, says: `${capital(inWords(at + 1))} of ${inWords(of)}`, right: step.answer, md: prose(study, step.explanation, { path: step.citation.path, startLine: step.line }),
		code: await excerpt(study, step.code, `${step.symbol}, with the name of what it calls taken out`), told: await filled(study, step.code, `${step.symbol}, with what it calls`, new Map([[step.line, "cited"]])),
		ask: { t: "question", id: `${id}-${at}`, name: "", question: { id: `${id}-${at}`, kind: "multiple_choice", prompt: `What does \`${step.symbol}\` call next, where the name is missing?`, choices: step.choices, correctAnswer: step.answer } as UiQuestion },
	};
}

const KINDS: Record<StoryPerson["kind"], string | undefined> = { person: undefined, agent: "A coding agent", bot: "A bot" };
const person = ({ name, kind, roles, latest, areas }: StoryPerson, now: number): Block[] => some<Block>(
	{ t: "text", md: `**${plain(name)}**`, tone: "soft" },
	{ t: "text", tone: "faint", md: plain([KINDS[kind], roles.map((role) => ROLES[role]).join(", "), latest && `last seen here ${ago(latest, now)}`].filter(Boolean).join(" · ")) },
	areas.length > 0 && { t: "text", tone: "faint", md: `Knows ${areas.map((path) => code(path === "." ? "the top folder" : path)).join(", ")}` },
);

export interface Around { now: number; views: ReadonlySet<string>; changed: readonly string[]; isCheck?: boolean }

export async function taskOf(study: Study, activity: CodeActivity, { now, views, changed, isCheck = false }: Around): Promise<Task> {
	const { id } = activity;
	switch (activity.kind) {
		case "question": return { ...await questionTask(study, activity.question, isCheck), id };
		case "arrange": {
			const source = { path: activity.citation.path, language: activity.language };
			const rows = (text: string) => text ? snippet(text, source) : [];
			return { t: "arrange", id, md: spans(activity.prompt), symbol: activity.symbol, head: rows(activity.head), tail: rows(activity.tail), blocks: activity.blocks.map((block) => ({ id: block.id, rows: rows(block.text) })) };
		}
		case "wire": return { t: "wire", id, md: spans(activity.prompt), nodes: activity.nodes.map(({ id: node, label, about }) => ({ id: node, label, md: spans(about) })), given: activity.given.map(({ from, to }) => ({ from, to })), missing: activity.missing.length };
		case "impact": return { t: "impact", id, md: spans(activity.prompt), files: activity.candidates.map(({ path, about }) => ({ path, md: spans(about) })), ...(isCheck ? {} : { hint: activity.hint }) };
		case "trace": return { t: "trace", id, md: spans(activity.prompt), steps: await Promise.all(activity.steps.map((step, at) => traced(study, id, step, at, activity.steps.length))), end: { symbol: activity.end.symbol, go: codeAt(activity.end.citation) } };
		case "try": return { t: "try", id, md: spans(activity.prompt), symbol: activity.symbol };
		case "explain": return {
			t: "explain", id, md: spans(activity.prompt), enough: 6,
			points: activity.points.map(({ text, citation, quote }) => ({ blocks: some<Block>({ t: "text", md: `${prose(study, text, citation)}${citation ? ` [${code(`${citation.path.split("/").pop()}:${citation.startLine}`)}](${codeAt(linesOf(citation))})` : ""}` }, quote && wrote(quote, now)) })),
		};
		case "cards": return {
			t: "cards", id, md: spans(activity.title), deck: deckOf(study.codebase.repo),
			cards: activity.cards.map(({ id: card, front, back, citation, quote }) => ({ id: card, md: spans(front), front: withoutCodeSpans(front), back: withoutCodeSpans(back), blocks: some<Block>({ t: "text", md: prose(study, back, citation) }, quote && wrote(quote, now)) })),
		};
		case "change": return { t: "change", id };
		case "account": {
			const { title, text, basis, quotes, people, citation, change } = activity;
			const walk = change && views.has("changes") ? `review:${"commit" in change ? `commit:${change.commit}` : `pull:${change.pull}`}` : undefined;
			return {
				t: "account", id, blocks: some<Block>(
					{ t: "title", md: spans(title), level: 3 }, basis === "inferred" && { t: "text", tone: "faint", md: "*Keating’s guess.* Nobody wrote this down\\. It is read from the changes themselves\\." },
					{ t: "text", tone: "lede", md: prose(study, text, citation) }, quotes.map((quote) => wrote(quote, now)), people && people.length > 0 && { t: "list", items: people.map((one) => person(one, now)) },
				),
				actions: some<Action>(citation && { label: "The code it led to", glyph: "code", go: codeAt(linesOf(citation)) }, walk && { label: "Walk through the change", glyph: "compare", go: walk }),
			};
		}
		case "read": {
			const lines = linesOf(activity.citation);
			return { t: "read", id, md: prose(study, activity.title, lines), why: prose(study, activity.why, lines), go: codeAt(lines), lines, ...(activity.stopId && changed.includes(activity.stopId) ? { changed: true as const } : {}), ask: codeAt(lines, "lines") };
		}
	}
}

/* What settles it */

function keyOf({ kind, items, choices, correctAnswers, correctMatches }: UiQuestion): Told["key"] {
	if (kind === "ordering" || kind === "fill_in" || kind === "blanks") return (correctAnswers ?? []).map((item) => ({ md: spans(item) }));
	if (kind !== "matching") return [];
	return (items ?? []).map((item, at) => ({ md: spans(item), note: spans(choices?.find((choice) => choice.id === correctMatches?.[at])?.label ?? "") }));
}

const proofOf = ({ mutation, quotes = [], citations }: CodebaseQuestion, now: number): Block[] => some<Block>(
	mutation && { t: "facts", rows: [{ name: "Written as", md: code(mutation.original.trim()) }, { name: "Changed to", md: code(mutation.mutated.trim()) }] },
	quotes.map((quote) => wrote(quote, now)), sources(citations.map(linesOf)),
);

/** A function as the repository has it. Without its file the statements stand in order without line numbers, which blank lines would make wrong. */
async function asWritten(study: Study, { head, tail, blocks, order, language, symbol, citation: { path, startLine, endLine } }: Extract<CodeActivity, { kind: "arrange" }>): Promise<Excerpt> {
	const file = await textOf(study, path);
	const label = `${symbol} as it is written`;
	if (file !== undefined) return excerpt(study, { text: splitSource(file).slice(startLine - 1, endLine).join("\n"), startLine, path, language }, label);
	return { label, rows: snippet([head, ...order.map((id) => blocks.find((block) => block.id === id)!.text), tail].filter(Boolean).join("\n"), { path, language }) };
}

const wrongWords = (credit: number, skipped: boolean) => skipped ? "Here is the answer." : credit > 0 ? "Partly right." : "Not quite.";
const verdict = (credit: number, skipped: boolean, says: string): Pick<Told, "credit" | "result" | "glyph" | "says"> => ({ credit, result: credit >= 1 ? "right" : "wrong", glyph: credit >= 1 ? "check" : skipped ? "bulb" : "x", says });
const withTutor = (lines: Lines | undefined, text: string): string[] => some<string>(lines && codeAt(linesOf(lines), "lines"), askFor(text));

/** What a question says once it is answered. `answer` is missing when the learner did not know, or answered on another day. */
export async function toldOfQuestion(study: Study, one: CodebaseQuestion, { answer, credit, skipped = false, helped, now }: { answer?: Answer | undefined; credit: number; skipped?: boolean; helped?: string | undefined; now: number }): Promise<Told> {
	const { question, citations, mutation, code: shown, quotes } = one;
	const [proof] = citations;
	const right = credit >= 1;
	const picked = answer?.kind === "question" && answer.response.type === "choice" ? lineChoices(one)?.find(([, id]) => answer.response.type === "choice" && answer.response.optionIds[0] === id)?.[0] : undefined;
	const tones = new Map<number, LineTone>(mutation ? [...(picked && picked !== mutation.line ? [[picked, "wrong"] as const] : []), [mutation.line, "right"]] : []);
	const label = shown && (mutation ? withoutCodeSpans(question.prompt) : `Code for this question, from ${shown.path}`);
	return {
		...verdict(credit, skipped, right ? "Right." : wrongWords(credit, skipped)), md: question.explanation ? prose(study, question.explanation, proof) : "", key: right ? [] : keyOf(question), blocks: proofOf(one, now),
		...(shown ? { code: mutation ? await excerpt(study, shown, label!, tones) : await filled(study, shown, label!, tones) } : {}),
		...(helped && right ? { aside: `${helped}, so this counts as answered with help.` } : {}),
		...(right ? {} : { ask: withTutor(proof, `I was asked: "${question.prompt}" ${skipped ? "I did not know." : "I got it wrong."} Help me see it from ${proof ? `${proof.path}:${proof.startLine}${proof.endLine === proof.startLine ? "" : `-${proof.endLine}`}` : quotes ? "what its makers wrote" : "the code"}, one step at a time.`) }),
	};
}

type Board = Exclude<CheckedActivity, { kind: "question" }>;
export interface Given {
	answer?: Answer | undefined;
	credit: number;
	skipped?: boolean;
	/** It was answered on an earlier visit. */
	before?: boolean;
	counts?: EvidenceKind | undefined;
	now: number;
}

/** Sentences for how an answer went that was given in the course. */
export const courseVerdict = ({ credit, skipped = false, before = false, counts }: Omit<Given, "now">): Pick<Told, "credit" | "result" | "glyph" | "says" | "aside"> => ({
	...verdict(credit, skipped, before ? credit >= 1 ? "You had this right." : credit > 0 ? "You had part of this." : "You missed this one." : credit >= 1 ? "Right." : wrongWords(credit, skipped)),
	...(credit >= 1 && counts === "assisted" && !before ? { aside: `Something that helps was in view, or you saw the answer not long ago, so this counts as ${EVIDENCE_LABELS.assisted.toLowerCase()}.` } : {}),
});

/** What each arrow, file or statement was, held against the answer. */
export function marksOf(activity: Board, answer: Answer | undefined): Pick<Told, "order" | "arrows" | "files"> {
	if (activity.kind === "arrange") return { order: activity.order };
	if (activity.kind === "impact") {
		const chosen = answer?.kind === "impact" ? answer.paths : [];
		return { files: activity.candidates.map(({ path, use }) => {
			const picked = chosen.includes(path);
			const result = picked === Boolean(use) ? use ? "right" : "left" : "wrong";
			return { path, result, ...(result === "wrong" ? { says: use ? "You left this one out." : "You chose this one, and it does not." } : {}), ...(use ? { line: `line ${use.startLine}`, go: codeAt(linesOf(use)) } : {}) };
		}) };
	}
	const drawn = answer?.kind === "wire" ? answer.arrows : [];
	const same = (one: Arrow, other: Arrow) => one.from === other.from && one.to === other.to;
	const row = ({ from, to }: Arrow, look: "right" | "wrong" | "missed", says: string) => {
		const proof = activity.missing.find((one) => same(one, { from, to }))?.citation;
		return { from, to, look, says, ...(proof ? { line: `line ${proof.startLine}`, go: codeAt(linesOf(proof)) } : {}) };
	};
	return { arrows: [
		...drawn.map((arrow) => activity.missing.some((one) => same(one, arrow)) ? row(arrow, "right", "right") : row(arrow, "wrong", "there is no such arrow")),
		...activity.missing.filter((arrow) => !drawn.some((one) => same(one, arrow))).map((arrow) => row(arrow, "missed", "you left this out")),
	] };
}

/** What a board says once it is answered in a lesson. */
export async function toldOfBoard(study: Study, activity: Board, given: Given): Promise<Told> {
	const [proof] = activity.kind === "wire" ? activity.missing.map((arrow) => arrow.citation) : [activity.citation];
	const text = activity.kind === "wire" ? `${capital(inWords(activity.missing.length))} ${activity.missing.length === 1 ? "arrow was" : "arrows were"} missing. Each one is an import you can open.` : activity.explanation;
	return {
		...courseVerdict(given), md: prose(study, text, proof), key: [], ...marksOf(activity, given.answer), blocks: activity.kind === "wire" ? [] : sources([linesOf(activity.citation)]),
		...(activity.kind === "arrange" && given.credit < 1 ? { excerpt: await asWritten(study, activity) } : {}),
		...(given.credit < 1 ? { ask: withTutor(proof, `I was asked: "${withoutCodeSpans(activity.prompt)}" ${given.skipped ? "I did not know." : "I did not get all of it."} Help me see it from the code, one step at a time.`) } : {}),
	};
}

/** What the end of a chain of calls says. */
export const toldOfTrace = (study: Study, { steps, end }: Extract<CodeActivity, { kind: "trace" }>, given: Given): Told => ({
	...courseVerdict(given), md: prose(study, end.note, end.citation), key: [], blocks: [],
	...(given.credit < 1 ? { ask: withTutor(steps[0]!.citation, `I followed the calls from ${steps[0]!.symbol} to ${end.symbol} and lost my way. Take me through it, one call at a time.`) } : {}),
});

/** The right answer to something a checkpoint asked, and the lines that settle it. */
export async function solution(study: Study, activity: CheckedActivity, credit: number, now: number): Promise<Told> {
	const bare = verdict(credit, false, "");
	switch (activity.kind) {
		case "question": {
			const { question, mutation, citations } = activity.question;
			const { choices = [], correctAnswer, correctAnswers } = question;
			const right = mutation ? [] : choices.filter((choice) => choice.id === correctAnswer || correctAnswers?.includes(choice.id)).map(({ label }) => ({ md: spans(label) }));
			return { ...bare, md: question.explanation ? prose(study, question.explanation, citations[0]) : "", key: [...right, ...keyOf(question)], blocks: proofOf(activity.question, now) };
		}
		case "arrange": return { ...bare, md: prose(study, activity.explanation, activity.citation), key: [], excerpt: await asWritten(study, activity), blocks: sources([linesOf(activity.citation)]) };
		case "wire": {
			const label = (id: string) => activity.nodes.find((node) => node.id === id)?.label ?? id;
			return { ...bare, md: "", key: [], blocks: [{ t: "links", rows: activity.missing.map(({ from, to, citation }) => ({ md: `**${plain(label(from))}** uses **${plain(label(to))}**`, note: `${citation.path}:${citation.startLine}`, go: codeAt(linesOf(citation)) })) }] };
		}
		case "impact": return { ...bare, md: prose(study, activity.explanation, activity.citation), key: [], blocks: sources(activity.candidates.flatMap(({ use }) => use ? [linesOf(use)] : [])) };
	}
}
