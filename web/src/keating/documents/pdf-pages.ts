import type { ReadPage, ReadLine } from "./types";

/** Shared PDF rendering. The bundled paper can also request a selectable layer and reflowed text. */
export interface PdfPages {
	pageCount: number;
	/** Paints one page into `canvas`, `width` CSS pixels wide. */
	draw(pageNumber: number, canvas: HTMLCanvasElement, width: number, pixelRatio?: number, layer?: HTMLDivElement): Promise<void>;
	close(): void;
}

export interface TextPdfPages extends PdfPages {
	read(pageNumber: number): Promise<ReadPage>;
}

export async function openPdfPages(bytes: Uint8Array): Promise<TextPdfPages> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	pdfjs.GlobalWorkerOptions.workerSrc ||= new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();
	// pdf.js takes ownership of the buffer it is given, so hand it a copy.
	const task = pdfjs.getDocument({ data: bytes.slice() });
	const pdf = await task.promise;
	return {
		pageCount: pdf.numPages,
		async read(number) {
			const page = await pdf.getPage(number);
			const { width, height } = page.getViewport({ scale: 1 });
			const lines: ReadLine[] = [];
			for (const item of (await page.getTextContent()).items) {
				if (!("str" in item) || !item.str.trim()) continue;
				const x = item.transform[4];
				const y = height - item.transform[5];
				const last = lines.at(-1);
				if (last && Math.abs(last.y - y) < 2) {
					last.text += (x - last.x - last.width > 1 ? " " : "") + item.str;
					last.width = x + item.width - last.x;
				} else {
					lines.push({ text: item.str, x, y, width: item.width, height: item.height });
				}
			}
			const paragraphs: string[] = [];
			for (const [i, line] of lines.entries()) {
				const prev = lines[i - 1];
				if (!prev || line.y - prev.y > 16 || prev.width < width * .63 || prev.height !== line.height) {
					paragraphs.push(line.text);
				} else {
					const tail = paragraphs.length - 1;
					paragraphs[tail] += (prev.text.endsWith("-") ? "" : " ") + line.text;
				}
			}
			return { number, width, height, lines, source: "text", markdown: paragraphs.join("\n\n") };
		},
		async draw(pageNumber, canvas, width, pixelRatio = 1, layer) {
			const page = await pdf.getPage(pageNumber);
			try {
				const base = page.getViewport({ scale: 1 });
				const viewport = page.getViewport({ scale: (width * pixelRatio) / Math.max(1, base.width) });
				canvas.width = Math.max(1, Math.round(viewport.width));
				canvas.height = Math.max(1, Math.round(viewport.height));
				const context = canvas.getContext("2d");
				if (!context) throw new Error("This browser could not draw the page.");
				if (layer) {
					const scale = width / base.width;
					layer.style.setProperty("--total-scale-factor", String(scale));
					await new pdfjs.TextLayer({
						container: layer,
						viewport: page.getViewport({ scale }),
						textContentSource: await page.getTextContent(),
					}).render();
					// A BR has no text node. Preserve the boundary for DOM range quotes.
					for (const br of layer.querySelectorAll("br")) br.before(" ");
				}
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
