/**
 * Draws pages of a PDF for people to look at: the small picture on an
 * attachment and the page beside its text in the reader. Reading the text is
 * LiteParse's job (read-document.ts); pdf.js only paints.
 */

export interface PdfPages {
	pageCount: number;
	/** Paints one page into `canvas`, `width` CSS pixels wide. */
	draw(pageNumber: number, canvas: HTMLCanvasElement, width: number, pixelRatio?: number): Promise<void>;
	close(): void;
}

export async function openPdfPages(bytes: Uint8Array): Promise<PdfPages> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	pdfjs.GlobalWorkerOptions.workerSrc ||= new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();
	// pdf.js takes ownership of the buffer it is given, so hand it a copy.
	const task = pdfjs.getDocument({ data: bytes.slice() });
	const pdf = await task.promise;
	return {
		pageCount: pdf.numPages,
		async draw(pageNumber, canvas, width, pixelRatio = 1) {
			const page = await pdf.getPage(pageNumber);
			try {
				const base = page.getViewport({ scale: 1 });
				const viewport = page.getViewport({ scale: (width * pixelRatio) / Math.max(1, base.width) });
				canvas.width = Math.max(1, Math.round(viewport.width));
				canvas.height = Math.max(1, Math.round(viewport.height));
				const context = canvas.getContext("2d");
				if (!context) throw new Error("This browser could not draw the page.");
				await page.render({ canvas, canvasContext: context, viewport, background: "#ffffff" }).promise;
			} finally {
				page.cleanup();
			}
		},
		close: () => void task.destroy(),
	};
}

/** Page 1 as a small JPEG data URL for the chat, or nothing when the page will not draw. */
export async function drawPdfPreview(bytes: Uint8Array, width = 240): Promise<string | undefined> {
	let pages: PdfPages | undefined;
	try {
		pages = await openPdfPages(bytes);
		const canvas = document.createElement("canvas");
		await pages.draw(1, canvas, width);
		const preview = canvas.toDataURL("image/jpeg", 0.72);
		return preview.startsWith("data:image/jpeg;base64,") ? preview : undefined;
	} catch {
		return undefined;
	} finally {
		pages?.close();
	}
}
