/**
 * What the learner wrote in a saved learner turn. The turn can also hold
 * attached files, passages quoted from the tutor or a document, a structured
 * card answer, or context imported from other people's work. None of that may
 * be recalled or remembered as something the learner said.
 */
import { textOutsideAttachments } from "./attachment-text";
import { parseLearnerResponse } from "./learner-response";
import { quotedTurnWords } from "./passage-quote";
import { isPrivateForkContextMessage } from "./private-fork-provenance";

export interface TextRange { start: number; end: number }
export { isPrivateForkContextMessage };

/** Exact UTF-16 ranges inside one text part of a learner message that is not imported context. */
export function learnerWordRanges(text: string): TextRange[] {
	if (/^\[file: [^\n]*\]\n/.test(text) || parseLearnerResponse(text)) return [];
	if (text.includes("<!-- keating-quotes")) return quotedTurnWords(text);
	return textOutsideAttachments(text);
}
