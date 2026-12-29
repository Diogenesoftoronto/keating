import { memo } from "react";
import type { PaperPage } from "../../../../shared/papers/index.js";
import type { PdfPages } from "../../keating/documents/pdf-pages";
import { depthOf, printedSize, quoteAttributes } from "../../keating/papers/reading";
import { DocumentReader } from "../documents/DocumentReader";
import { SectionEnd } from "./SectionEnd";
import { pageId, sectionAnchor } from "./PaperText";

/** The pages as the file prints them, with words that can be selected. */
export const PageSheets = memo(function PageSheets({ pages, paperKey, pdf, names, starts, ends }: {
	pages: readonly PaperPage[]; paperKey: string; pdf: PdfPages;
	/** Name of the section each page begins in. */
	names: readonly string[];
	starts: ReadonlyMap<number, ReadonlyArray<{ index: number; block: number }>>;
	/** Sections that end on each page. Their cards stand below it, because nothing fits inside a printed page. */
	ends: ReadonlyMap<number, readonly number[]>;
}) {
	return pages.map((page, at) => <article key={page.number} id={pageId(page.number)} data-page={page.number} data-reader-page="" aria-label={`Page ${page.number}`} {...quoteAttributes(paperKey, page.number, names[at]!)}>
		{(starts.get(page.number) ?? []).map(({ index, block }) => <span key={index} id={sectionAnchor(index)} className="pp-anchor" style={{ position: "absolute", top: `${depthOf(page, block) * 100}%` }} />)}
		<DocumentReader pages={pdf} page={printedSize(page)} />
		{(ends.get(page.number) ?? []).map((index) => <SectionEnd key={index} index={index} />)}
	</article>);
});
