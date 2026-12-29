/**
 * Fetches a sheet, dresses it and hands back a finished picture. `dresser.worker.ts` runs these jobs away from the page.
 * Where a worker will not start, `wardrobe.ts` runs the same code on the page.
 */
import { PART, guessParts, paintSheet, type PaintColors, type Pixels } from "./bot-paint";
import { cutCell, dressSheet, type Fitting } from "./bot-sheet";
import type { KitFit } from "../habits/kit-art";

/** One piece of kit to fit: a cell of a kit sheet and how it goes on him. */
export interface KitCell extends KitFit { url: string; cell: number }
/** Plain data, so a job can be posted to a worker. */
export type DressJob =
	/** One of the sheets that has a rig, such as "body-idle", dressed in full. */
	| { kind: "sheet"; sheet: string; url: string; parts: string; face: string; colors: PaintColors; topper: KitCell | null; antenna: KitCell | null }
	/** Any other picture of him, painted by eye. A sheet of frames says how many it holds each way. */
	| { kind: "picture"; url: string; columns: number; rows: number; colors: PaintColors }
	/** A sheet of loose kit. Only the cells named here are moulded in his plastic. */
	| { kind: "kit"; url: string; cells: readonly number[]; colors: PaintColors };
export interface Dressed {
	picture: Blob;
	/** Clear space added above each frame, as a share of the frame. */
	headroom: number;
}

type Surface = OffscreenCanvas | HTMLCanvasElement;
function surface(width: number, height: number): Surface {
	return typeof OffscreenCanvas === "undefined" ? Object.assign(document.createElement("canvas"), { width, height }) : new OffscreenCanvas(width, height);
}
function pen(canvas: Surface): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
	const context = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
	if (!context) throw new Error("There is no canvas to paint on.");
	return context;
}

/** Decoded art, newest last. The workshop paints one sheet over and over, and a sheet takes 2 MB. */
const decoded = new Map<string, Promise<Pixels>>();
const KEPT = 10;
function decode(url: string): Promise<Pixels> {
	let art = decoded.get(url);
	if (!art) {
		art = (async () => {
			const response = await fetch(url);
			if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
			const bitmap = await createImageBitmap(await response.blob()), context = pen(surface(bitmap.width, bitmap.height));
			context.drawImage(bitmap, 0, 0);
			const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
			bitmap.close();
			return { data, width, height };
		})();
		art.catch(() => decoded.delete(url));
	}
	decoded.delete(url);
	decoded.set(url, art);
	for (const oldest of decoded.keys()) { if (decoded.size <= KEPT) break; decoded.delete(oldest); }
	return art;
}
/** The painter works in place, so each job gets its own copy. */
const copy = async (url: string): Promise<Pixels> => { const { data, width, height } = await decode(url); return { data: data.slice(), width, height }; };
const allBody = ({ width, height }: Pixels) => new Uint8Array(width * height).fill(PART.body);
/** Kit sheets are four cells across and two down. */
function moulded({ width, height }: Pixels, cells: readonly number[]): Uint8Array {
	const parts = new Uint8Array(width * height);
	for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
		if (cells.includes(Math.floor(y / height * 2) * 4 + Math.floor(x / width * 4))) parts[i] = PART.body;
	}
	return parts;
}

/** A part map is a grey picture with a step of 85 for each part. The stop-motion ones are half the size of their sheets. */
async function partsOf(url: string, { width, height }: Pixels): Promise<Uint8Array> {
	const map = await decode(url), parts = new Uint8Array(width * height), scale = map.width / width;
	for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) parts[i] = Math.round(map.data[(Math.floor(y * scale) * map.width + Math.floor(x * scale)) * 4]! / 85);
	return parts;
}

async function fitting(kit: KitCell | null, colors: PaintColors): Promise<Fitting | null> {
	if (!kit) return null;
	const art = cutCell(await decode(kit.url), kit.cell, kit.depth);
	if (kit.painted) paintSheet(art, allBody(art), colors);
	return { art, seat: kit.seat };
}

async function paint(job: DressJob): Promise<{ pixels: Pixels; headroom: number }> {
	const pixels = await copy(job.url);
	if (job.kind === "sheet") {
		const [parts, topper, antenna] = await Promise.all([partsOf(job.parts, pixels), fitting(job.topper, job.colors), fitting(job.antenna, job.colors)]);
		return dressSheet(job.sheet, pixels, parts, { face: job.face, colors: job.colors, topper, antenna });
	}
	paintSheet(pixels, job.kind === "kit" ? moulded(pixels, job.cells) : guessParts(pixels, job.columns, job.rows), job.colors);
	return { pixels, headroom: 0 };
}

export async function dress(job: DressJob): Promise<Dressed> {
	const { pixels: { data, width, height }, headroom } = await paint(job), canvas = surface(width, height);
	pen(canvas).putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
	const type = "image/webp", quality = 0.92;
	const picture = "convertToBlob" in canvas ? await canvas.convertToBlob({ type, quality }) : await new Promise<Blob | null>(done => canvas.toBlob(done, type, quality));
	if (!picture) throw new Error("The painted picture could not be saved.");
	return { picture, headroom };
}
