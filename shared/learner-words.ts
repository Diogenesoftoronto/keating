/**
 * What the learner wrote in a saved learner turn. The turn can also hold
 * attached files, passages quoted from the tutor or a document, a report the
 * app wrote after an activity, or context imported from other people's work.
 * None of that may be recalled, remembered or read as something the learner said.
 */
import { textOutsideAttachments } from "./attachment-markup.js";
import { quotedTurnWords } from "./passage-quote.js";

/** The kind of session entry in which the terminal sends a finished activity to the tutor, as `{ activity, response }`. */
export const LEARNER_ACTIVITY_MESSAGE = "keating-ui-submission";

export interface TextRange { start: number; end: number }

/**
 * A turn the web or mobile app wrote for the learner: card answers, a finished
 * quiz, a result shared from an interactive page, or a request behind a button.
 * It repeats questions, reference answers and grading instructions.
 */
const ACTIVITY_REPORT = [
	/^\s*<keating-learner-response\b/,
	/^I finished the quiz\b[\s\S]*<keating-quiz-result json=/,
	/^I finished the quiz on [^\n]*\. Score: \d[^\n]* guide what to study next\.\s*$/,
	/^(?:I'm submitting my work on the interactive assignment|I finished the interactive exercise|Here is what I found in the interactive page) “[^\n]*”\.\n\nResult: /,
	/^I finished the [^\n]* quiz: \d+\/\d+ correct(?: \(\d+% with partial credit\)\.|(?:, \d+ for you to judge)?\.\n)/,
	/^I need help with "[^\n]*" level questions on "[^\n]*"\. Please generate targeted review material for this area\.\s*$/,
	/^Please reframe question "[^\n]*" in "[^\n]*" mode for "[^\n]*"\.\s*$/,
	/^I'm ready for the next question\.\s*$/,
	/^Here are my answers(?: about [^\n]*)?:\n\n- [\s\S]*\n\nUse these to pitch the next step at the right level\.\s*$/,
];

/** Detect explicit metadata only. A damaged source must still stay out of assessment. */
export function isPrivateForkContextMessage(message: unknown): boolean {
	if (!message || typeof message !== "object") return false;
	const marker = (message as { keatingPrivateFork?: unknown }).keatingPrivateFork;
	return !!marker && typeof marker === "object"
		&& (marker as { version?: unknown }).version === 1
		&& (marker as { kind?: unknown }).kind === "imported-context";
}

/** Exact UTF-16 ranges inside one text part of a learner message that is not imported context. */
export function learnerWordRanges(text: string): TextRange[] {
	if (/^\[file: [^\n]*\]\n/.test(text) || ACTIVITY_REPORT.some((pattern) => pattern.test(text))) return [];
	if (text.includes("<!-- keating-quotes")) return quotedTurnWords(text);
	return textOutsideAttachments(text);
}

/** One saved learner message as a single text, its parts on separate lines, and the exact ranges of it the learner wrote. */
export function learnerMessage(message: { content?: unknown }): { text: string; words: TextRange[] } {
	const parts = (Array.isArray(message.content) ? message.content : [message.content]).flatMap((part) => {
		const text = typeof part === "string" ? part : (part as { text?: unknown } | null | undefined)?.text;
		return typeof text === "string" ? [text] : [];
	});
	let from = 0;
	const words = isPrivateForkContextMessage(message) ? [] : parts.flatMap((part) => {
		const at = from;
		from += part.length + 1;
		return learnerWordRanges(part).map(({ start, end }) => ({ start: at + start, end: at + end }));
	});
	return { text: parts.join("\n"), words };
}

/**
 * Whether one learner message holds this exact quote in words the learner wrote.
 * A quote may not run on into an attached file or a quoted passage. Every client
 * asks this before it keeps something about the learner.
 */
export function quotesLearner(message: { text: string; words: readonly TextRange[] }, quote: string): boolean {
	return quote.trim() !== "" && message.words.some(({ start, end }) => message.text.slice(start, end).includes(quote));
}

/** The learner's own words in one saved learner message; empty when it holds none. */
export function learnerWords(message: { content?: unknown }): string {
	const { text, words } = learnerMessage(message);
	return words.map(({ start, end }) => text.slice(start, end).trim()).join("\n");
}
