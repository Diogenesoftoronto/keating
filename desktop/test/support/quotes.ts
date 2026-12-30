/** The rules for quotes that a learner is still collecting, seen as the Rust app sees them. */
import { createPassageQuote, resolveQuote, truncateQuoteForPreview, type PassageQuote } from "../../../shared/passage-quote.js";
import { addDraftQuote, getDraftQuotes, removeDraftQuote, resetDraftQuoteMemory, setDraftQuoteComment } from "../../../web/src/keating/passage-quote-draft.js";

export const made = (quote: PassageQuote) => createPassageQuote(quote);

/** The passage as it stands in the text now, up to where its first letter and its last one are. */
export function found(quote: PassageQuote, text: string) {
  const place = resolveQuote(quote, text);
  return place.status === "found" ? { start: place.start, end: place.end } : null;
}

export const preview = (quote: PassageQuote, limit: number) => truncateQuoteForPreview(quote.exact, limit);

/** What waits after some steps. A quote is named by its place in the list. */
export function drafted(steps: Array<{ add?: PassageQuote; remove?: number; comment?: [number, string] }>) {
  resetDraftQuoteMemory();
  const id = (place: number) => getDraftQuotes("chat")[place]?.draftId ?? "none";
  const results = steps.map(({ add, remove, comment }) => {
    const made = add && createPassageQuote(add);
    if (made) return addDraftQuote("chat", made.quote, made.truncated);
    if (remove !== undefined) removeDraftQuote("chat", id(remove));
    if (comment) setDraftQuoteComment("chat", id(comment[0]), comment[1]);
    return null;
  });
  return { results, waiting: getDraftQuotes("chat").map(({ draftId: _, truncated, ...quote }) => ({ quote, truncated: truncated ?? false })) };
}
