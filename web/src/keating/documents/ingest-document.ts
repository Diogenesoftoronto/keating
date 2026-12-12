import { attachmentText, escapeAttachmentMarkup } from "../attachment-text";
import { documentId, loadDocument, saveDocument, saveDocumentPages } from "./document-store";
import { drawPdfPreview } from "./pdf-pages";
import { readAttachedScans, readDocument, type ReadOptions } from "./read-document";
import type { ReadPage } from "./types";

/**
 * Takes a PDF the learner attached and returns what the chat needs: the text
 * for the model, a picture of page 1, and an id that opens the document again.
 * The original and what was read from it are stored on this device.
 */

/** About 50,000 tokens. A longer document is cut at a page boundary and the model is told which pages are missing. */
export const MODEL_TEXT_BUDGET = 200_000;

export interface IngestedDocument {
	id: string;
	name: string;
	pages: ReadPage[];
	/** The document as text for the model, in the `<attachment>` wrapper the chat saves. */
	text: string;
	preview?: string;
	/** False when the browser would not store the file; the chat still gets its text. */
	saved: boolean;
}

/** "2, 5–7" for [2, 5, 6, 7]. */
export function pageRanges(numbers: readonly number[]): string {
	const ranges: string[] = [];
	for (let index = 0; index < numbers.length; index += 1) {
		const first = numbers[index];
		while (index + 1 < numbers.length && numbers[index + 1] === numbers[index] + 1) index += 1;
		ranges.push(numbers[index] === first ? String(first) : `${first}–${numbers[index]}`);
	}
	return ranges.join(", ");
}

/** The `<pdf>` block the model reads. Notes say which pages came from OCR, which are unread, and which were cut for length. */
export function documentModelText(name: string, pages: readonly ReadPage[], budget = MODEL_TEXT_BUDGET): string {
	const body: string[] = [];
	const cut: number[] = [];
	let used = 0;
	for (const page of pages) {
		if (page.source === "pending") continue;
		// Always send at least the first readable page, however long it is.
		if (used > 0 && used + page.markdown.length > budget) {
			cut.push(page.number);
			continue;
		}
		used += page.markdown.length;
		body.push(`<page number="${page.number}">\n${escapeAttachmentMarkup(page.markdown)}\n</page>`);
	}
	const numbersOf = (source: ReadPage["source"]) => pages.filter((page) => page.source === source).map((page) => page.number);
	const scanned = numbersOf("ocr");
	const pending = numbersOf("pending");
	const notes = [
		scanned.length ? `Read from scanned pages by OCR, so small misreadings are possible: ${pageRanges(scanned)}.` : "",
		pending.length ? `Scanned and not read yet, so not included: ${pageRanges(pending)}.` : "",
		cut.length ? `Left out because the document is long: ${pageRanges(cut)}. Ask the learner which of these pages matter.` : "",
	].filter(Boolean);
	const note = notes.length ? `\n<note>\n${notes.join("\n")}\n</note>` : "";
	return `<pdf filename="${escapeAttachmentMarkup(name)}" pages="${pages.length}">${note}\n${body.join("\n")}\n</pdf>`;
}

export async function ingestDocument(file: Blob & { name: string }, options: ReadOptions & { preview?: boolean } = {}): Promise<IngestedDocument> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	const id = await documentId(bytes);
	const stored = await loadDocument(id).catch(() => undefined);
	const pages = stored ? await readAttachedScans(bytes, stored.pages, options) : await readDocument(bytes, options);
	if (!pages.some((page) => page.markdown.trim() || page.source === "pending")) {
		throw new Error(`${file.name} has no text Keating could read, even from its page images.`);
	}
	const saved = stored
		? (stored.pages === pages || await saveDocumentPages(id, pages).then(() => true, () => false))
		: await saveDocument({ id, name: file.name, type: "application/pdf", size: bytes.byteLength, addedAt: new Date().toISOString(), pages }, file)
			.then(() => true, () => false);
	return {
		id,
		name: file.name,
		pages,
		text: attachmentText(file.name, "application/pdf", documentModelText(file.name, pages), "xml"),
		preview: options.preview === false ? undefined : await drawPdfPreview(bytes),
		saved,
	};
}
