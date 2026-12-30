import { readText, type PdfTextSource } from "../../../../shared/papers/pdf-text.js";
import type { TextPdfPages } from "./pdf-pages";

/**
 * Reads the text of a PDF where there is no page and no worker: in the program
 * that reads papers for the desktop apps. They draw the pages themselves.
 */
export async function openPdfInProcess(bytes: Uint8Array): Promise<Pick<TextPdfPages, "pageCount" | "text" | "close">> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	// Without this, pdf.js looks for its worker as a file beside itself, and a bundle has none.
	// @ts-ignore It has no types, and only pdf.js looks at it.
	(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
	const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
	const pdf = await task.promise;
	return { pageCount: pdf.numPages, text: (onPage) => readText(pdf as unknown as PdfTextSource, onPage), close: () => void task.destroy() };
}
