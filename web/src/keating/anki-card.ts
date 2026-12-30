/**
 * What a card from Anki says, as plain text.
 *
 * Anki keeps notes, which are lists of fields, and makes cards of them with templates. Nothing of a template
 * runs here. Its scripts and styles are cut out, its words stay, and its fields are filled in.
 */

export interface CardSides {
	front: string;
	back: string;
}

/** Each side is a template cut at the names in it: words, name, words, name, words. */
interface AnkiTemplate {
	question: string[];
	answer: string[];
}

export interface AnkiNoteType {
	fieldNames: string[];
	templates: AnkiTemplate[];
}

/** Comments, scripts and styles, each with its end. One without an end is no such thing, but still read only once. */
const UNSEEN = /<!--[\s\S]*?(?:(-->)|$)|<(script|style)\b[\s\S]*?(?:(<\/\2\s*>)|$)/gi;
const TAG = /<(?:[!?]|\/?([a-z][a-z0-9]*)\b)[^>]*>/gi;
/** These stand on lines of their own. */
const BLOCKS = "address|article|aside|blockquote|center|d[dlt]|div|fieldset|figcaption|figure|footer|form|h[1-6r]|header|li|main|nav|[ou]l|p|pre|section|table|tr";
const BLOCK = new RegExp(`^(?:${BLOCKS})$`);
const BLANK_AT_LINE_START = new RegExp(`(</?(?:br|${BLOCKS})\\b[^<>]*>) `, "gi");
/** What stands for a <br> and for the edge of a block, until the lines are put together. */
const BREAK = "\f";
const EDGE = "\v";

function withoutUnseen(html: string): string {
	return html.replace(UNSEEN, (part: string, commentEnd?: string, _name?: string, end?: string) => commentEnd || end ? "" : part);
}

function tagToText(tag: string, name = ""): string {
	const kind = name.toLowerCase();
	if (kind === "br") return BREAK;
	if (kind === "td" || kind === "th") return tag.startsWith("</") ? " " : "";
	if (kind === "img") return /\balt=(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find(Boolean) ?? "";
	return BLOCK.test(kind) ? EDGE : "";
}

function decodeHtmlEntities(value: string): string {
	if (!value.includes("&")) return value;
	if (typeof document !== "undefined") {
		const textarea = document.createElement("textarea");
		textarea.innerHTML = value;
		return textarea.value;
	}
	const named: Record<string, string> = {
		amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
	};
	return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
		if (entity[0] !== "#") return named[entity.toLowerCase()] ?? match;
		const radix = entity[1]?.toLowerCase() === "x" ? 16 : 10;
		const digits = radix === 16 ? entity.slice(2) : entity.slice(1);
		const codePoint = Number.parseInt(digits, radix);
		return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
	});
}

export function ankiHtmlToText(value: string): string {
	const seen = withoutUnseen(value).replace(/\[sound:[^[\]<>\n]*\]/gi, "");
	const lastTagEnd = seen.lastIndexOf(">") + 1;
	const marked = seen.slice(0, lastTagEnd).replace(TAG, tagToText) + seen.slice(lastTagEnd);
	const text = marked
		.split(EDGE)
		// Blanks between two blocks are nothing, and a <br> before the end of a block only ends the same line.
		.filter((part) => /[^ \t\r\n]/.test(part))
		.map((part) => part.replace(/\f[ \t\r\n]*$/, "").replaceAll(BREAK, "\n"))
		.join("\n");
	return decodeHtmlEntities(text)
		.replace(/\r/g, "")
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** The numbers of the gaps in a text, such as {{c1::Paris}}. Anki makes one card for each. */
export function gapNumbers(text: string): number[] {
	const numbers = Array.from(text.matchAll(/{{c([\d,]+)::/gi), ([, own]) => own.split(",").map(Number)).flat();
	return [...new Set(numbers)].filter((number) => number > 0).sort((left, right) => left - right);
}

/** The text on the card of one gap: on the front it is empty or holds its hint, and the other gaps are filled in. */
function withGaps(text: string, number: number, isAnswer: boolean): string {
	const open: { isAsked: boolean; words: string; hint?: string }[] = [{ isAsked: false, words: "" }];
	for (const [index, part] of text.split(/({{c[\d,]+::|}})/i).entries()) {
		const gap = open.at(-1)!;
		const isInGap = open.length > 1;
		if (index % 2 === 1 && part !== "}}") {
			open.push({ isAsked: part.slice(3, -2).split(",").some((own) => Number(own) === number), words: "" });
		} else if (index % 2 === 1 && isInGap) {
			open.pop();
			open.at(-1)!.words += gap.isAsked && !isAnswer ? `[${gap.hint || "…"}]` : gap.words;
		} else if (isInGap && part.includes("::")) {
			gap.words += part.slice(0, part.indexOf("::"));
			gap.hint = part.slice(part.indexOf("::") + 2);
		} else {
			gap.words += part;
		}
	}
	return open.map((gap) => gap.words).join("");
}

/** What a field shows on the card of a gap. A field without this gap shows nothing, and one that covers parts of a picture has no words. */
function gapField(text: string, number: number, isAnswer: boolean): string {
	return gapNumbers(text).includes(number) && !text.includes("::image-occlusion:") ? withGaps(text, number, isAnswer) : "";
}

const isGapFilter = (filter: string) => filter.startsWith("cloze");
/** {{cloze:Text}} asks for a gap. The last part is the name of the field, whatever that begins with. */
const isGapName = (name: string) => name.split(":").slice(0, -1).some((filter) => isGapFilter(filter.trim()));

/** 漢字[かんじ] is a word with its reading, and a template can ask for one of the two. */
const WORD_WITH_READING = / ?([^ >[\]]{1,60})\[(?!sound:)([^[\]]+)\]/g;

function fieldText(text: string, filters: string[], gap: number, isAnswer: boolean): string {
	if (filters.includes("kanji")) return text.replace(WORD_WITH_READING, "$1");
	if (filters.includes("kana")) return text.replace(WORD_WITH_READING, "$2");
	return filters.some(isGapFilter) ? gapField(text, gap, isAnswer) : text;
}

/** The words of a template and the names in it, by turns. Its line breaks are blanks, as in any HTML. */
function cutAtNames(template: string): string[] {
	return withoutUnseen(template).replace(/\s+/g, " ").replace(BLANK_AT_LINE_START, "$1").split(/{{([^{}]*)}}/);
}

export function ankiNoteType(fieldNames: string[], templates: { question: string; answer: string }[]): AnkiNoteType {
	return {
		fieldNames,
		templates: templates.map(({ question, answer }) => {
			// A hint that the front only offers to open belongs to the back.
			const hints = Array.from(question.matchAll(/{{hint:([^{}:]+)}}/g), ([, name]) => name)
				.filter((name) => !answer.includes(`${name}}}`))
				.map((name) => `<div>{{${name}}}</div>`);
			return { question: cutAtNames(question), answer: cutAtNames(answer + hints.join("")) };
		}),
	};
}

/** More letters than a person reads on one side of a card. A template can name a long field again and again. */
const MAX_SIDE = 1_000_000;

/** Fills a template in. `spoken` are the names in it that brought words of the note. */
function fill(template: string[], fields: ReadonlyMap<string, string>, gap: number, isAnswer: boolean): { text: string; spoken: Set<string> } {
	const spoken = new Set<string>();
	const filled = new Set([...fields].filter(([, html]) => html.replace(/<\/?(?:br|div)\s*\/?>/gi, "").trim()).map(([name]) => name));
	// {{#c2}} is for the card of the second gap alone, unless a field has this name.
	if (!fields.has(`c${gap}`)) filled.add(`c${gap}`);
	/** Whether each section that is open is shown. {{#Field}} shows it when there is something in the field, {{^Field}} when not. */
	const sections = [true];
	let room = MAX_SIDE;
	const html = template.map((part, index) => {
		const isShown = sections.at(-1)!;
		if (index % 2 === 0) return isShown ? part : "";
		const name = part.trim();
		if (name.startsWith("#") || name.startsWith("^")) {
			sections.push(isShown && filled.has(name.slice(1).trim()) === name.startsWith("#"));
			return "";
		}
		if (name.startsWith("/")) {
			if (sections.length > 1) sections.pop();
			return "";
		}
		const filters = name.split(":").map((filter) => filter.trim());
		const text = fields.get(filters.pop()!);
		const isGap = filters.some(isGapFilter);
		// The front does not give away what is to be typed, or a hint. The back has the whole sentence of a gap already.
		if (!isShown || !text || (!isAnswer && filters.includes("hint")) || (filters.includes("type") && (isGap || !isAnswer))) return "";
		if (text.length > room || filters.some((filter) => filter.startsWith("tts "))) return "";
		room -= text.length;
		const shown = fieldText(text, filters, gap, isAnswer);
		if (ankiHtmlToText(shown)) spoken.add(isGap && isAnswer ? `${name} filled` : name);
		return shown;
	}).join("");
	return { text: ankiHtmlToText(html), spoken };
}

/** A note without a template that can be read: its first field asks, and the others answer. */
export function plainSides(fields: string[], gap: number, toText = ankiHtmlToText): CardSides | null {
	const [first = "", ...others] = fields;
	const hasGaps = gapNumbers(first).length > 0;
	const front = toText(hasGaps ? gapField(first, gap, false) : first);
	const answers = hasGaps ? [gapField(first, gap, true), ...others] : others;
	const back = answers.map((field) => toText(field)).filter(Boolean).join("\n\n");
	return front && back ? { front, back } : null;
}

/**
 * The two sides of a card as its template shows them, or null when one of them has no words of the note.
 * `ord` says which template made the card, or which gap it asks for, both counted from 0.
 */
export function cardSides(fields: string[], type: AnkiNoteType, ord: number): CardSides | null {
	// The cards of all gaps share one template.
	const template = type.templates[ord] ?? type.templates[0];
	if (!template) return null;
	const byName = new Map(type.fieldNames.map((name, index) => [name, fields[index] ?? ""]));
	const question = fill(template.question, byName, ord + 1, false);
	const answer = fill(template.answer, byName, ord + 1, true);
	const back = answer.text.startsWith(`${question.text}\n`) ? answer.text.slice(question.text.length).trim() : answer.text;
	const asksForGap = template.question.some((name, index) => index % 2 === 1 && isGapName(name));
	const isAsking = asksForGap ? [...question.spoken].some(isGapName) : question.spoken.size > 0;
	const isAnswering = [...answer.spoken].some((name) => !question.spoken.has(name));
	return isAsking && isAnswering ? { front: question.text, back } : null;
}
