import { Fragment, memo, useMemo, type ReactNode } from "react";
import { cutText, findQuote, type Block, type MentionReader, type PaperPage, type Span } from "../../../../shared/papers/index.js";
import type { PdfPages } from "../../keating/documents/pdf-pages";
import type { SavedPassage } from "../../keating/papers/progress";
import { quoteAttributes, type Hit } from "../../keating/papers/reading";
import { Picture } from "./Picture";
import { SectionEnd } from "./SectionEnd";

export const pageId = (page: number) => `p${page}`;
export const blockId = (page: number, block: number) => `p${page}-b${block}`;
export const sectionAnchor = (index: number) => `section-${index}`;

type Mark = Span & (
	| { is: "raised" | "lowered" | "found" }
	| { is: "saved"; as: SavedPassage["kind"] }
	| { is: "mention"; kind: "reference" | "figure"; page: number; block: number }
);
/** From the inside out: a raised number can be a link, and a marked sentence can hold one. */
const DEPTH: Record<Mark["is"], number> = { raised: 0, lowered: 0, mention: 1, found: 2, saved: 3 };

function dressed(mark: Mark, inside: ReactNode): ReactNode {
	switch (mark.is) {
		case "raised": return <sup>{inside}</sup>;
		case "lowered": return <sub>{inside}</sub>;
		case "found": return <mark data-highlight="find">{inside}</mark>;
		case "saved": return <mark data-highlight={mark.as}>{inside}</mark>;
		// The paragraph is the tab stop. Its links join the order once it has the focus.
		case "mention": return <a className="pp-mention" data-kind={mark.kind} data-to={`${mark.page}.${mark.block}`} tabIndex={-1} href={`#${blockId(mark.page, mark.block)}`}>{inside}</a>;
	}
}

/** Where a saved passage lies in one block. One that runs over several blocks covers the whole of those in its middle. */
function spanIn(text: string, exact: string): Span | undefined {
	const own = findQuote(text, exact);
	if (own) return own;
	if (exact.length < 40 || text.length < 20) return undefined;
	if (findQuote(exact, text)) return { start: 0, end: text.length };
	const opening = findQuote(text, exact.slice(0, 40));
	const ending = findQuote(text, exact.slice(-40));
	return opening ? { start: opening.start, end: text.length } : ending && { start: 0, end: ending.end };
}

interface BlockProps { page: PaperPage; at: number; block: Block; pdf: PdfPages; mentions: MentionReader; saved: readonly SavedPassage[]; hit?: Hit }

function BlockView({ page, at, block, pdf, mentions, saved, hit }: BlockProps) {
	const { kind, text, raised, lowered, label } = block;
	const words = useMemo(() => {
		if (kind === "figure" || kind === "table" || kind === "equation") return null;
		const marks: Mark[] = [
			...(raised ?? []).map(([start, end]): Mark => ({ is: "raised", start, end })), ...(lowered ?? []).map(([start, end]): Mark => ({ is: "lowered", start, end })),
			...(kind === "paragraph" || kind === "item" || kind === "caption" || kind === "note" ? mentions(text, raised).filter(({ start, kind: what }) => kind !== "caption" || start > 0 || what !== "figure").map(({ start, end, kind: what, page: to, block: place }): Mark => ({ is: "mention", start, end, kind: what, page: to, block: place })) : []),
			...(hit ? [{ is: "found" as const, start: hit.start, end: hit.end }] : []),
			...saved.flatMap((passage): Mark[] => { const span = spanIn(text, passage.quote.exact); return span ? [{ ...span, is: "saved", as: passage.kind }] : []; }),
		];
		return cutText(text, marks).map((piece) => <Fragment key={piece.start}>{[...piece.marks].sort((a, b) => DEPTH[a.is] - DEPTH[b.is]).reduce<ReactNode>((inside, mark) => dressed(mark, inside), piece.text)}</Fragment>);
	}, [kind, text, raised, lowered, mentions, saved, hit]);

	if (words === null) return <div id={blockId(page.number, at)} data-block={at} className="pp-figure" data-quote-exclude=""><Picture pdf={pdf} page={page} area={block.box} name={label} formula={kind === "equation" ? text : undefined} /></div>;
	const Tag = kind === "title" ? "h1" : kind === "heading" ? (["h2", "h3", "h4"] as const)[(block.level ?? 1) - 1]! : "p";
	return <>
		<Tag id={blockId(page.number, at)} data-block={at} data-kind={kind} data-continues={block.continues || undefined} tabIndex={-1} aria-keyshortcuts="Enter">{words}</Tag>
		{block.formulas && <div className="pp-printed" data-quote-exclude="">
			<p>Part of this does not come through as text. As printed:</p>
			{block.formulas.map((area, index) => <Picture key={index} pdf={pdf} page={page} area={area} formula="" />)}
		</div>}
	</>;
}

export interface PageTextProps {
	page: PaperPage;
	paperKey: string;
	/** Name of the section the page begins in. */
	section: string;
	/** Sections that begin on this page, and where. */
	starts: ReadonlyArray<{ index: number; block: number }>;
	/** The last section, on the page that ends it. */
	ends?: number;
	pdf: PdfPages;
	mentions: MentionReader;
	saved: readonly SavedPassage[];
	hit?: Hit;
}

/** One page as text that fits the screen, in the paper's own words. Scrolling and answering do not draw it again. */
export const PageText = memo(function PageText({ page, paperKey, section, starts, ends, pdf, mentions, saved, hit }: PageTextProps) {
	return <article id={pageId(page.number)} data-page={page.number} data-reader-page="" aria-label={`Page ${page.number}`} {...quoteAttributes(paperKey, page.number, section)}>
		<div className="pp-folio" data-quote-exclude="" aria-hidden="true">p. {page.number}</div>
		{page.blocks.map((block, at) => <Fragment key={at}>
			{starts.filter((start) => start.block === at).map(({ index }) => <Fragment key={index}>
				{index > 0 && <SectionEnd index={index - 1} />}
				<span id={sectionAnchor(index)} className="pp-anchor" />
			</Fragment>)}
			<BlockView page={page} at={at} block={block} pdf={pdf} mentions={mentions} saved={saved} hit={hit?.block === at ? hit : undefined} />
		</Fragment>)}
		{ends !== undefined && <SectionEnd index={ends} />}
	</article>;
});
