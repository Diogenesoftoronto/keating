import { OWN_PAPER, paperKey, sectionAt, sentencesOf, type PaperPage, type PaperSection } from "../../../../shared/papers/index.js";
import { createPassageQuote, type PassageQuote } from "../passage-quote";

/** Small tools of the reader: where a quote comes from, finding words, and what a reply asks or cites. */

const OWN = paperKey(OWN_PAPER);
const LABEL_LENGTH = 80;
/** A quote's source has 200 characters for its name. Of a long address the end says most. */
const KEY_LENGTH = 180;

/** Names a page as the source of a quote. Keating's own paper keeps the name its first quotes were saved under. */
export const pageSource = (key: string, page: number) => key === OWN ? `keating-paper:p${page}` : `paper:${key.slice(-KEY_LENGTH)}:p${page}`;

/** The page of this paper that a quote came from, or nothing when it is from elsewhere. */
export function pageOfSource(key: string, id: string): number | undefined {
	const page = Number(/:p([1-9]\d{0,3})$/.exec(id)?.[1]);
	return page && pageSource(key, page) === id ? page : undefined;
}

/** A page's size as the file prints it. One that was turned to be read is printed the other way round. */
export const printedSize = ({ number, width, height, turned }: PaperPage) => turned ? { number, width: height, height: width } : { number, width, height };

/** How far down its printed page a block begins, from 0 to 1. On a page that was turned the top is as good a place as any. */
export const depthOf = (page: PaperPage, block: number) => page.turned ? 0 : (page.blocks[block]?.box.y ?? 0) / page.height;

export const placeLabel = (page: number, section: string) => `p. ${page} · ${section}`.slice(0, LABEL_LENGTH);

/** Marks a page as a source, so that words selected in it know where they are from. */
export function quoteAttributes(key: string, page: number, section: string) {
	return { "data-quote-source-kind": "document", "data-quote-source-id": pageSource(key, page), "data-quote-source-label": placeLabel(page, section) };
}

/** A quote of words that are in the paper, for passages the reader did not select by hand. */
export function quoteFrom(key: string, page: number, section: string, exact: string): PassageQuote | undefined {
	return createPassageQuote({ source: { kind: "document", id: pageSource(key, page), label: placeLabel(page, section) }, exact })?.quote;
}

/** What a section is called in a sentence: "§3 Methods" with its printed number, or its title. */
export const sectionName = ({ number, title }: Pick<PaperSection, "number" | "title">) => number ? `${number}${/^[IVXLC]+$/.test(number) ? "." : ""} ${title}` : title;

/** The section a quote was taken from. */
export function sectionOfQuote(key: string, quote: PassageQuote, pages: readonly PaperPage[], sections: readonly PaperSection[]): number | undefined {
	const page = pageOfSource(key, quote.source.id);
	if (!page) return undefined;
	const named = sections.findIndex((section) => quote.source.label === placeLabel(page, sectionName(section)));
	if (named >= 0) return named;
	const block = pages[page - 1]?.blocks.findIndex((candidate) => candidate.text.includes(quote.exact.slice(0, 60))) ?? -1;
	return sectionAt(sections, page, block < 0 ? 0 : block);
}

export interface Hit { page: number; block: number; start: number; end: number }

/** Every place that has these words. Spaces, quotation marks and hyphens match however they were set. */
export function findWords(pages: readonly PaperPage[], query: string): Hit[] {
	const words = query.trim();
	if (!words) return [];
	const pattern = new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+").replace(/['’‘]/g, "['’‘]").replace(/["“”]/g, "[\"“”]").replace(/[-‐‑–]/g, "[-‐‑–]"), "giu");
	return pages.flatMap((page) => page.blocks.flatMap((block, at) => [...block.text.matchAll(pattern)].map((match) => ({ page: page.number, block: at, start: match.index, end: match.index + match[0].length }))));
}

/** The question a reply ends on, for the buttons that offer a hint. */
export function questionIn(reply: string): string {
	return reply.split(/\n+/).findLast((line) => line.includes("?"))?.trim() ?? "";
}

/** Links `[p. 4]` to page 4, when the paper has one. */
export function pageReferences(text: string, count: number): string {
	return text.replace(/\[p\. ([1-9]\d*)\](?!\()/g, (token, page) => Number(page) <= count ? `[p. ${page}](#paper-page-${page})` : token);
}

/** Where an abstract stops asking and starts to answer. */
const ANSWERS = /\b(?:we (?:also |then |now )?(?:find|found|show|showed|report|demonstrate|observed?|conclude|estimate)|results? (?:show|suggest|indicate)|here we|this (?:suggests|shows)|our (?:results|findings|analys[ie]s)|(?:was|were) (?:significantly|associated)|conclusions?:|findings:|results:)/i;

/** An abstract in two parts, so that a reader can guess what was found before being told. Without a second part it gives nothing away, or everything at once. */
export function untilTheResult(abstract: string): { opening: string; rest: string } {
	const sentences = sentencesOf(abstract);
	const at = sentences.findIndex((sentence) => ANSWERS.test(sentence));
	return at < 1 ? { opening: "", rest: abstract } : { opening: sentences.slice(0, at).join(" "), rest: sentences.slice(at).join(" ") };
}
