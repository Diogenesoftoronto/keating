/**
 * Finding a quoted passage again. Only letters and digits are compared, so a
 * quote survives a different hyphen, a line break or a typeset "fi", but not a
 * changed word.
 */
import type { Block, PaperPage, Passage } from "./types.js";

export interface Span { start: number; end: number }

/** The letters and digits of a text, and where each of them stands in it. */
export function folded(text: string): { text: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  let index = 0;
  for (const char of text) {
    for (const plain of char.normalize("NFKD").toLowerCase()) {
      // A lone "ˆ" is an accent, whether or not the file drew it over its letter.
      if (/[\p{L}\p{N}]/u.test(plain) && !/\p{Lm}/u.test(plain)) { out += plain; for (let unit = 0; unit < plain.length; unit += 1) at.push(index); }
    }
    index += char.length;
  }
  return { text: out, at };
}

/** Where a quote stands in a text, or undefined when the text does not have those words in that order. */
export function findQuote(text: string, quote: string): Span | undefined {
  const needle = folded(quote).text;
  if (!needle) return undefined;
  const hay = folded(text);
  const from = hay.text.indexOf(needle);
  if (from < 0) return undefined;
  const last = hay.at[from + needle.length - 1]!;
  let end = last + String.fromCodePoint(text.codePointAt(last)!).length;
  // Take the mark that ends the sentence along with it, when the quote had one.
  while (end < text.length && /[.?!)\]”"’%]/.test(text[end]!) && quote.trimEnd().endsWith(text[end]!)) end += 1;
  return { start: hay.at[from]!, end };
}

/** Blocks with words of the paper in them. A picture has none, and its caption is a block of its own. */
export const isWritten = (block: Block): boolean => block.text !== "" && block.kind !== "equation";

export interface PlacedQuote extends Span { page: number; block: number; text: string }

/** Finds a passage on the page it names. */
export function locatePassage(pages: readonly PaperPage[], { page, quote }: Passage): PlacedQuote | undefined {
  const blocks = pages[page - 1]?.blocks ?? [];
  for (const [block, { text }] of blocks.entries()) {
    const span = isWritten(blocks[block]!) ? findQuote(text, quote) : undefined;
    if (span) return { page, block, ...span, text: text.slice(span.start, span.end) };
  }
  return undefined;
}

/** The sentences of a paragraph. "et al." and "Fig. 2" do not end one. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  // The number of a note may stand right after the full stop.
  for (const match of text.matchAll(/[.?!]["”’)\]]*(?:(?<=\p{L}[.?!]["”’)\]]*)\d{1,3}(?:[,–-]\d{1,3})*)?\s+(?=["“‘([]*[\p{Lu}\d])|(?:[。！？]|．(?!\d))[」』）”’)]*\s*/gu)) {
    const before = text.slice(from, match.index + 1);
    if (/(?:\b(?:al|Fig|Figs|Eq|Eqs|Ref|Refs|Sec|Tab|vs|cf|e\.g|i\.e|etc|resp|approx|ca|Dr|Prof|St|No|Vol|pp|ed|eds)|(?:^|[\s(])\p{Lu})\.$/u.test(before)) continue;
    out.push(text.slice(from, match.index + match[0].length).trim());
    from = match.index + match[0].length;
  }
  out.push(text.slice(from).trim());
  return out.filter(Boolean);
}
