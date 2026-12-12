/**
 * A document the learner gave Keating, as read on their device.
 *
 * Pages with a text layer are read directly. Scanned pages have none, so they
 * are read by OCRia-nano-1.5 (LlamaIndex) running in WebAssembly through
 * LiteParse. Nothing is uploaded: the file, the model and the result all stay
 * in this browser.
 */

/** One line of text and where it sits on its page: 72 units per inch, origin at the top left. */
export interface ReadLine {
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	/** How sure the model was, 0–1. Present only for lines read from a scan. */
	confidence?: number;
}

export interface ReadPage {
	/** 1-based position in the document. */
	number: number;
	width: number;
	height: number;
	/** The page as Markdown: headings, lists and tables as the reader understood them. */
	markdown: string;
	/** "text": from the file's text layer. "ocr": read from the page image. "pending": a scan not read yet. */
	source: "text" | "ocr" | "pending";
	lines: ReadLine[];
}

export interface StoredDocument {
	/** Hash of the file's bytes, so attaching the same file twice reads it once. */
	id: string;
	name: string;
	type: string;
	size: number;
	addedAt: string;
	pages: ReadPage[];
}

export type ReadProgress =
	| { stage: "opening" }
	/** Fetching the reading model; happens once, then the browser keeps it. */
	| { stage: "model" }
	| { stage: "reading"; done: number; of: number };

/** Why LiteParse thinks a page has no usable text layer. Sparse text and embedded pictures are left alone. */
const UNREADABLE = new Set(["scanned", "no-text", "garbled", "vector-text"]);

/** Whether a page must be read from its image. `reasons` are LiteParse's, from its text-layer check. */
export function pageNeedsOcr(page: { needsOcr: boolean; reasons: readonly string[] }, text: string): boolean {
	if (!page.needsOcr) return false;
	return !text.trim() || page.reasons.some((reason) => UNREADABLE.has(reason));
}

/** "Reading page 3 of 12", for the attachment chip and the reader. */
export function progressLabel(progress: ReadProgress): string {
	if (progress.stage === "opening") return "Opening";
	if (progress.stage === "model") return "Getting the reading model";
	return `Reading page ${Math.min(progress.of, progress.done + 1)} of ${progress.of}`;
}
