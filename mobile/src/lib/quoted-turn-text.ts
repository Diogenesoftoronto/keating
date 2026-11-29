/**
 * Learner turns quoted on the web end with an HTML comment carrying the quote
 * anchors (web/src/keating/passage-quote.ts). The readable part above it —
 * "From Keating's reply:\n> passage\nComment: …" — already reads naturally, so
 * the phone shows that and drops the anchors.
 */
const QUOTE_ANCHORS = /\n*<!-- keating-quotes[\s\S]*?-->\s*/g;

export function learnerDisplayText(text: string): string {
  return text.includes("<!-- keating-quotes") ? text.replace(QUOTE_ANCHORS, "\n").trim() : text;
}
