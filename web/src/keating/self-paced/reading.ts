/**
 * What a model gets to read of a course's source. A text that fits goes along
 * whole. Of a longer one, and of a repository, every request gets an outline of
 * all of it and the passages that fit that request best. Each passage carries a
 * mark, so that a reply can point at what it rests on and the learner can read
 * it there.
 *
 * No model is asked anything here: the same source and the same words always
 * give the same passages.
 */
import { citeLines, searchCodebase, type CodebaseIndex, type CodebaseQuestion, type CodebaseTour, type FileTexts, type QuestionBank } from "../../../../shared/codebase/index.js";
import { splitSource } from "../codebase/text";
import type { CourseSource, Passage } from "./contract";

export interface Reading {
	/** Everything the source holds, as a list of its parts. Empty when the passages are all there is. */
	outline: string;
	/** In the order of the source. Of a repository, the best fit comes first. */
	passages: Passage[];
}

/** Characters of a source that go along with one request. A plan has to see more of it than a single activity. */
export const READING_ROOM = { plan: 24_000, activity: 14_000 } as const;
/** Up to this length a text goes along whole. */
const WHOLE = 24_000;
const OUTLINE = 5_000;
/** Long enough to hold one idea, short enough that several fit. */
const PASSAGE = 1_200;

// ---- Cutting a text into passages ----

const MARKED = /^(#{1,6})\s+(\S.{0,117})$/;
/** "3.2 Attention", "Chapter 4 Heat", "A.1 Proofs". */
const NUMBERED = /^(?:(?:chapter|section|part|appendix)\s+)?(\d{1,2}(?:\.\d{1,2}){0,3}|[A-Z]\.\d{1,2})[.:]?\s+\p{Lu}[^.!?;]{1,90}$/iu;
const NAMED = /^(?:abstract|introduction|background|related work|preliminaries|methods?|methodology|experiments?|evaluation|results(?: and discussion)?|discussion|limitations|conclusions?|references|bibliography|acknowledge?ments|appendix(?:\s.{1,60})?)$/i;

/** A line that names what follows it. Text copied out of a PDF has no marks for that, so there the line before has to have ended. */
function headingOf(line: string, before: string): { level: number; title: string } | undefined {
	const text = line.trim();
	const marked = MARKED.exec(text);
	if (marked) return { level: marked[1]!.length, title: marked[2]!.replace(/\s*#+$/, "").replace(/^(\*\*|__)(.+)\1$/, "$2") };
	if (text.length > 100 || !/^$|[.!?:;)\]]$/.test(before)) return undefined;
	const numbered = NUMBERED.exec(text);
	if (numbered && /\p{Lu}/u.test(text.replace(/^\P{L}*(?:chapter|section|part|appendix)?\P{L}*/iu, "")[0] ?? "")) return { level: numbered[1]!.split(".").length, title: text };
	return NAMED.test(text) ? { level: 1, title: text } : undefined;
}

/** Cuts a long run of text where it hurts least: between paragraphs, else after a sentence, else at the end of a line, else between words. */
function pieces(text: string): string[] {
	const out: string[] = [];
	let rest = text.trim();
	while (rest.length > PASSAGE * 1.25) {
		const room = rest.slice(0, PASSAGE);
		const last = (boundary: RegExp) => Array.from(room.matchAll(boundary), (match) => match.index + match[0].length).findLast((at) => at > PASSAGE / 2);
		const at = last(/\n\s*\n/g) ?? last(/[.!?。！？]["”')\]]?(?:\s|(?<=[。！？]))/g) ?? last(/\n/g) ?? last(/\s/g) ?? PASSAGE;
		out.push(rest.slice(0, at).trim());
		rest = rest.slice(at).trim();
	}
	return rest ? [...out, rest] : out;
}

interface Section { titles: string[]; pieces: string[] }

function sectionsOf(text: string): Section[] {
	const above: Array<{ level: number; title: string }> = [];
	const sections: Section[] = [];
	let lines: string[] = [];
	let before = "";
	let isCode = false;
	const close = () => {
		sections.push({ titles: above.map(({ title }) => title), pieces: pieces(lines.join("\n")) });
		lines = [];
	};
	for (const line of text.split(/\r?\n/)) {
		if (/^\s*(?:```|~~~)/.test(line)) isCode = !isCode;
		const heading = isCode ? undefined : headingOf(line, before);
		if (heading) {
			close();
			while (above.length && above.at(-1)!.level >= heading.level) above.pop();
			above.push(heading);
		} else lines.push(line);
		before = heading ? "" : line.trim();
	}
	close();
	return sections;
}

/** All of a text as passages, in order. The same text always gives the same ones. */
export function passagesOf(text: string): Passage[] {
	const sections = sectionsOf(text).filter(({ pieces }) => pieces.length > 0);
	const total = sections.reduce((sum, section) => sum + section.pieces.length, 0);
	// The title of the whole stands above everything, so it says nothing about any one place.
	const title = sections.at(-1)?.titles[0];
	if (sections.length > 1 && sections.every(({ titles }) => titles[0] === title)) for (const section of sections) if (section.titles.length > 1) section.titles.shift();
	const passages: Passage[] = [];
	for (const { titles, pieces } of sections) for (const [at, piece] of pieces.entries()) {
		const part = titles.length ? pieces.length > 1 ? `, part ${at + 1} of ${pieces.length}` : "" : `Part ${passages.length + 1} of ${total}`;
		passages.push({ id: `p${passages.length + 1}`, place: titles.join(" › ") + part, text: piece });
	}
	return passages;
}

function outlineOf(passages: readonly Passage[]): string {
	const parts = new Map<string, Passage[]>();
	for (const passage of passages) {
		const name = passage.place.replace(/, part \d+ of \d+$/, "");
		parts.set(name, [...parts.get(name) ?? [], passage]);
	}
	const rows = [...parts].map(([name, held]) => `${held.length > 1 ? `${held[0]!.id}-${held.at(-1)!.id}` : held[0]!.id} ${/^Part \d+ of \d+$/.test(name) ? `${held[0]!.text.replace(/\s+/g, " ").slice(0, 60)}…` : name}`);
	// Of a book with hundreds of parts, every so many are named.
	const step = Math.ceil(rows.join("\n").length / OUTLINE);
	return rows.filter((_, at) => at % step === 0).join("\n");
}

// ---- Choosing among them ----

/** A character of Chinese, Japanese or Korean stands for itself: there are no spaces to go by. */
const WORD = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[\p{L}\p{N}]+/gu;
const wordsOf = (text: string): string[] => Array.from(text.toLowerCase().matchAll(WORD), ([word]) => word.replace(/(?<=\w{4})(?:ations?|ions?|ings?|ed|es|s|e)$/, ""));
/** A word in a heading says more about a passage than one in its text. */
const IN_HEADING = 4;
/** What it adds to stand in a section that was asked for by its number. */
const BY_NUMBER = 12;

/** A table of contents holds every word and explains none. */
function isContents(text: string): boolean {
	const lines = text.split("\n").filter((line) => line.trim());
	return lines.length > 3 && lines.filter((line) => /^\s*(?:[-*+]|\d+\.)\s*\[[^\]]+\]\(#|\.{4,}\s*\d+\s*$/.test(line)).length > lines.length / 2;
}

/** How well each passage fits what is asked for: BM25 over its text and the headings above it. */
function fits(passages: readonly Passage[], about: string): number[] {
	const held = passages.map(({ place, text }) => {
		const counts = new Map<string, number>();
		for (const [words, weight] of [[wordsOf(text), 1], [wordsOf(place), IN_HEADING]] as const) for (const word of words) counts.set(word, (counts.get(word) ?? 0) + weight);
		return counts;
	});
	const lengths = held.map((counts) => [...counts.values()].reduce((sum, count) => sum + count, 0));
	const usual = lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, lengths.length);
	const asked = [...new Set(wordsOf(about))].map((word) => {
		const inside = held.filter((counts) => counts.has(word)).length;
		return { word, weight: Math.log(1 + (held.length - inside + 0.5) / (inside + 0.5)) };
	});
	const numbers = Array.from(about.matchAll(/\b(?:\d{1,2}|[A-Z])(?:\.\d{1,2})+\b|(?<=\b(?:section|chapter|part|appendix)\s)(?:\d{1,2}|[A-Z])\b/gi), ([number]) => number.toUpperCase());
	return passages.map(({ place }, at) => {
		const counts = held[at]!;
		const isNumbered = numbers.some((number) => place.split(" › ").some((title) => new RegExp(`^(?:\\w+\\s+)?${number.replace(/\./g, "\\.")}(?![\\w])`, "i").test(title)));
		return asked.reduce((sum, { word, weight }) => {
			const count = counts.get(word) ?? 0;
			return sum + weight * count * 2.2 / (count + 1.2 * (0.5 + 0.5 * lengths[at]! / usual));
		}, isNumbered ? BY_NUMBER : 0);
	});
}

/** The passages that fit best, as many as there is room for, in the order they stand in. */
function choose(passages: readonly Passage[], about: string, room: number, withOpening: boolean): Passage[] {
	const scores = fits(passages, about);
	const chosen = new Set<number>();
	let left = room;
	const take = (at: number) => {
		const { text } = passages[at]!;
		if (!chosen.has(at) && text.length <= left && !isContents(text)) { chosen.add(at); left -= text.length; }
	};
	if (withOpening) for (const at of [0, 1, 2]) if (at < passages.length) take(at);
	for (const at of scores.map((_, at) => at).filter((at) => scores[at]! > 0).sort((a, b) => scores[b]! - scores[a]! || a - b)) take(at);
	// Few words of the request occur in it, as when it is in another language: the rest is spread over the whole.
	const stride = Math.max(1, Math.floor(passages.length * PASSAGE / Math.max(PASSAGE, left)));
	for (let at = 0; at < passages.length; at += stride) take(at);
	return passages.filter((_, at) => chosen.has(at));
}

/** Reads a text for one request: all of it when it fits, else what fits the request. */
export function readText(text: string, about: string, use: keyof typeof READING_ROOM): Reading {
	const passages = passagesOf(text);
	if (text.length <= WHOLE) return { outline: "", passages };
	return { outline: outlineOf(passages), passages: choose(passages, about, READING_ROOM[use], use === "plan") };
}

// ---- A repository ----

/** A repository as it is kept on this device, with the text of its files. */
export interface OpenRepository {
	index: CodebaseIndex;
	tour: CodebaseTour;
	questions: QuestionBank;
	files: FileTexts;
	/** What there is in it, for a model that has to find its way. */
	map: string;
}

/** Lines of one place that go along. A longer function is known by its beginning. */
const LONGEST = 70;

/** The places in the code that fit a request best, each with its exact lines. */
export function readCode({ index, files, map }: OpenRepository, about: string, use: keyof typeof READING_ROOM): Reading {
	const passages: Passage[] = [];
	let left: number = READING_ROOM[use];
	for (const { path, startLine, endLine, symbol } of searchCodebase(index, about, { files, limit: 40 })) {
		const text = files.get(path);
		if (text === undefined) continue;
		const lines = splitSource(text);
		const end = Math.min(endLine, startLine + LONGEST - 1, lines.length);
		const code = lines.slice(startLine - 1, end).join("\n");
		if (startLine > end || code.length > left || passages.some(({ lines: held }) => held!.path === path && held!.startLine <= end && held!.endLine >= startLine)) continue;
		left -= code.length;
		passages.push({ id: `c${passages.length + 1}`, place: `${symbol ? `\`${symbol}\` in ` : ""}${path}, ${startLine === end ? `line ${end}` : `lines ${startLine} to ${end}`}`, text: code, lines: citeLines(index, path, text, startLine, end) });
	}
	return { outline: map, passages };
}

/** Questions of the repository's own bank about the passages, the best fitting first and of different kinds before more of one. */
export function questionsAbout({ questions }: OpenRepository, passages: readonly Passage[], count: number, isUsed: (id: string) => boolean): CodebaseQuestion[] {
	const touches = (question: CodebaseQuestion) => passages.findIndex(({ lines }) => lines && question.citations.some(({ path, startLine, endLine }) => path === lines.path && startLine <= lines.endLine && endLine >= lines.startLine));
	const near = questions.questions.map((question) => ({ question, at: touches(question) })).filter(({ question, at }) => at >= 0 && !isUsed(question.id)).sort((a, b) => a.at - b.at).map(({ question }) => question);
	const kinds = new Set<string>();
	const varied = near.filter(({ kind }) => !kinds.has(kind) && kinds.add(kind));
	return [...varied, ...near.filter((question) => !varied.includes(question))].slice(0, count);
}

// ---- In a request ----

/** Text of a stranger inside a fence that it cannot close. */
export const fenced = (tag: "source" | "answer", text: string): string => `<${tag}>\n${text.replace(/<(?=\/?(?:source|answer)\b)/gi, "&lt;")}\n</${tag}>`;

/** The source as it stands in a request. */
export function sourceBlock(source: CourseSource, reading: Reading | undefined): string {
	const name = `Source: ${source.title}${source.url ? ` (${source.url})` : ""}`;
	if (!reading) return `${name}\nNo source text was supplied. Work from what you reliably know about this source, and do not invent section numbers, figures or quotations.`;
	const { outline, passages } = reading;
	const body = passages.map(({ id, place, text }) => `[${id}] ${place}\n${text}`).join("\n\n");
	return [
		name,
		outline ? "It is too long to send whole. Between the tags is an outline of all of it, then the passages that fit this request. What they do not say you do not know: never guess at the rest." : "Between the tags is all of it, in passages.",
		fenced("source", outline ? `Outline:\n${outline}\n\nPassages:\n${body}` : body),
	].join("\n");
}
