import { attachmentText, escapeAttachmentMarkup } from "./attachment-text";
import { PdfDecoders } from "./documents/pdf-decoders";

/**
 * Reads an attached PDF on this device: its text for the model, and a small
 * picture of page 1 for the chat. Nothing leaves the device here, and no OCR
 * runs: a scanned PDF with no text layer is refused with a plain message.
 */

/** Long edge of the drawn first page, in CSS pixels at 2x: crisp at 3.25rem, about 10–30 KB as JPEG. */
const PREVIEW_WIDTH = 240;
// The preview runs after selection and can spend time starting a cold PDF worker.
const PREVIEW_BUDGET_MS = 5_000;

interface PreviewCanvas {
	width: number;
	height: number;
	getContext(type: "2d"): unknown;
	toDataURL(type: string, quality?: number): string;
}
export type CreatePreviewCanvas = (width: number, height: number) => PreviewCanvas;

const browserCanvas: CreatePreviewCanvas = (width, height) => {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	return canvas;
};

interface PdfPage {
	getViewport(options: { scale: number }): { width: number; height: number };
	render(options: Record<string, unknown>): { promise: Promise<unknown>; cancel(): void };
}

/** Page 1 as a small JPEG. Optional: a page that will not draw leaves the attachment without a picture. */
async function drawFirstPage(page: PdfPage, createCanvas: CreatePreviewCanvas, signal: AbortSignal): Promise<string | undefined> {
	try {
		signal.throwIfAborted();
		const base = page.getViewport({ scale: 1 });
		const viewport = page.getViewport({ scale: Math.min(2, PREVIEW_WIDTH / Math.max(1, base.width, base.height)) });
		const canvas = createCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
		const context = canvas.getContext("2d");
		if (!context) return undefined;
		const render = page.render({ canvas, canvasContext: context, viewport, background: "#ffffff" });
		const cancel = () => render.cancel();
		signal.addEventListener("abort", cancel, { once: true });
		try {
			await render.promise;
		} finally {
			signal.removeEventListener("abort", cancel);
		}
		const preview = canvas.toDataURL("image/jpeg", 0.72);
		return preview.startsWith("data:image/jpeg;base64,") ? preview : undefined;
	} catch {
		return undefined;
	}
}

async function loadPdf(file: Blob, signal?: AbortSignal) {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	pdfjs.GlobalWorkerOptions.workerSrc ||= new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();
	const data = new Uint8Array(await file.arrayBuffer());
	signal?.throwIfAborted();
	return pdfjs.getDocument({ data, BinaryDataFactory: PdfDecoders });
}

/** The composer can request a preview while the learner is preparing the message. */
export async function readPdfPreview(file: Blob, options: { signal: AbortSignal; createCanvas?: CreatePreviewCanvas }): Promise<string | undefined> {
	const signal = AbortSignal.any([options.signal, AbortSignal.timeout(PREVIEW_BUDGET_MS)]);
	try {
		const task = await loadPdf(file, signal);
		let stopping: Promise<void> | undefined;
		const stop = () => stopping ??= task.destroy().catch(() => {});
		const cancelLoad = () => { void stop(); };
		signal.addEventListener("abort", cancelLoad, { once: true });
		try {
			signal.throwIfAborted();
			const page = await (await task.promise).getPage(1);
			// During render, let PDF.js cancel the canvas work before destroying the worker.
			signal.removeEventListener("abort", cancelLoad);
			return await drawFirstPage(page as unknown as PdfPage, options.createCanvas ?? browserCanvas, signal);
		} finally {
			signal.removeEventListener("abort", cancelLoad);
			await stop();
		}
	} catch {
		return undefined;
	}
}

interface PdfTextTask {
	promise: Promise<{
		numPages: number;
		getPage(number: number): Promise<{
			getTextContent(): Promise<{ items: object[] }>;
			cleanup(): unknown;
		}>;
	}>;
	destroy(): Promise<void>;
}

export async function readPdfAttachment(
	file: Blob & { name: string },
	{ signal, open = loadPdf }: {
		signal?: AbortSignal;
		open?: (file: Blob, signal?: AbortSignal) => Promise<PdfTextTask>;
	} = {},
): Promise<{ text: string }> {
	const emptyMessage = `${file.name} is empty. Attach a PDF that contains pages.`;
	if (!file.size && !signal?.aborted) throw new Error(emptyMessage);
	let task: PdfTextTask | undefined;
	let stopping: Promise<void> | undefined;
	const stop = () => stopping ??= Promise.resolve().then(() => task?.destroy()).catch(() => {});
	const abort = () => { void stop(); };
	let extractedText = `<pdf filename="${escapeAttachmentMarkup(file.name)}">`;
	const unreadable: number[] = [];
	const failed: number[] = [];
	let hasReadableText = false;
	let pageCount = 0;
	try {
		signal?.throwIfAborted();
		task = await open(file, signal);
		signal?.addEventListener("abort", abort, { once: true });
		signal?.throwIfAborted();
		const pdf = await task.promise;
		pageCount = pdf.numPages;
		for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
			let page: Awaited<ReturnType<typeof pdf.getPage>> | undefined;
			let pageText = "";
			try {
				page = await pdf.getPage(pageNumber);
				const content = await page.getTextContent();
				signal?.throwIfAborted();
				pageText = content.items.flatMap(item => "str" in item && typeof item.str === "string" && item.str.trim() ? [item.str] : []).join(" ");
			} catch (error) {
				signal?.throwIfAborted();
				if (error instanceof RangeError) throw error;
				failed.push(pageNumber);
			} finally {
				try { page?.cleanup(); } catch { /* Cleanup does not affect extracted text. */ }
			}
			if (pageText) hasReadableText = true;
			else if (failed.at(-1) !== pageNumber) unreadable.push(pageNumber);
			extractedText += `\n<page number="${pageNumber}">\n${escapeAttachmentMarkup(pageText)}\n</page>`;
		}
		signal?.throwIfAborted();
	} catch (error) {
		if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
			throw new Error(`${file.name} was cancelled. Attach it again to include it.`);
		}
		if (error instanceof Error && error.name === "PasswordException") {
			throw new Error(`${file.name} is password-protected. Unlock it or export a copy without a password, then attach it again.`);
		}
		if (error instanceof RangeError) {
			throw new Error(`${file.name} is too large to open on this device. Split it into smaller PDFs and attach them again.`);
		}
		throw new Error(`${file.name} could not be opened. Export it as a new PDF and attach the new file.`);
	} finally {
		signal?.removeEventListener("abort", abort);
		await stop();
	}
	if (!pageCount) throw new Error(emptyMessage);
	extractedText += "\n</pdf>";

	if (!hasReadableText) {
		if (failed.length) throw new Error(`${file.name} could not be read. Try exporting the PDF again or use OCR for scanned pages.`);
		throw new Error(`${file.name} did not contain readable PDF text. Scanned PDFs need OCR before attaching.`);
	}
	const warnings = [
		unreadable.length ? `Pages without readable text in ${file.name}: ${unreadable.join(", ")}. Use OCR if those pages are scanned.` : "",
		failed.length ? `Could not extract pages ${failed.join(", ")} from ${file.name}. Try exporting the PDF again.` : "",
	].filter(Boolean);
	const context = [extractedText, ...warnings.map(warning => `<attachment-warning>${escapeAttachmentMarkup(warning)}</attachment-warning>`)];
	return { text: attachmentText(file.name, "application/pdf", context.join("\n"), "xml") };
}
