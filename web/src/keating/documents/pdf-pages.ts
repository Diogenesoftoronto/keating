import { readBookmarks, readPageText } from "../../../../shared/papers/pdf-text.js";
import type { Bookmark, Box, PageText } from "../../../../shared/papers/types.js";
import type { ReadLine, ReadPage } from "./types";

/** Shared PDF rendering. The paper reader can also ask for a selectable layer, one area of a page, and the text with its place. */
export interface PdfPages {
	pageCount: number;
	/** Paints one page into `canvas`, `width` CSS pixels wide. */
	draw(pageNumber: number, canvas: HTMLCanvasElement, width: number, pixelRatio?: number, layer?: HTMLDivElement): Promise<void>;
	/** Paints one area of a page, such as a figure, without the white around it. Gives the size it was painted at, in points of the page. */
	drawArea(pageNumber: number, canvas: HTMLCanvasElement, area: Box, scale: number): Promise<{ width: number; height: number }>;
	close(): void;
}

export interface TextPdfPages extends PdfPages {
	read(pageNumber: number): Promise<ReadPage>;
	text(pageNumber: number): Promise<PageText>;
	/** The file's own table of contents. */
	bookmarks(): Promise<Bookmark[]>;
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
		text: (number) => readPageText(pdf, number),
		bookmarks: () => readBookmarks(pdf),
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
		async drawArea(pageNumber, canvas, area, scale) {
			const page = await pdf.getPage(pageNumber);
			try {
				const viewport = page.getViewport({ scale, offsetX: -area.x * scale, offsetY: -area.y * scale });
				const sheet = document.createElement("canvas");
				sheet.width = Math.max(1, Math.round(area.width * scale));
				sheet.height = Math.max(1, Math.round(area.height * scale));
				const context = sheet.getContext("2d", { willReadFrequently: true });
				if (!context) throw new Error("This browser could not draw the page.");
				await page.render({ canvas: sheet, canvasContext: context, viewport, background: "#ffffff" }).promise;
				const ink = inkOf(context.getImageData(0, 0, sheet.width, sheet.height), Math.round(4 * scale));
				canvas.width = ink.width;
				canvas.height = ink.height;
				canvas.getContext("2d")!.drawImage(sheet, -ink.x, -ink.y);
				return { width: ink.width / scale, height: ink.height / scale };
			} finally {
				page.cleanup();
			}
		},
		close: () => void task.destroy(),
	};
}

/** The part of a picture that is not white, with a margin around it. All of it when it is blank. */
export function inkOf({ data, width, height }: Pick<ImageData, "data" | "width" | "height">, margin: number): Box {
	let [left, top, right, bottom] = [width, height, -1, -1];
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const at = (y * width + x) * 4;
			if (data[at]! > 244 && data[at + 1]! > 244 && data[at + 2]! > 244) continue;
			if (x < left) left = x;
			if (x > right) right = x;
			if (y < top) top = y;
			bottom = y;
		}
	}
	if (right < 0) return { x: 0, y: 0, width, height };
	const [x, y] = [Math.max(0, left - margin), Math.max(0, top - margin)];
	return { x, y, width: Math.min(width, right + 1 + margin) - x, height: Math.min(height, bottom + 1 + margin) - y };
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
