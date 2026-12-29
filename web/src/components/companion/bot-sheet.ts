/**
 * Dresses a whole sprite sheet: his face in the chosen set, his paint, and whatever is plugged into his head. Like the
 * painter it works on plain pixels, so the worker, the page and the tests all run the same code.
 */
import { PART, paintSheet, type PaintColors, type Pixels, type Point } from "./bot-paint";
import { drawFaces } from "./faces";
import { rigFor, type RigFrame } from "./rig";

/** Clear space above each frame of a body sheet that wears something. Head sheets have room to spare already. */
export const HEADROOM = 48;
/** Head sheets stop at his chin, this far down the frame. Nothing he wears may hang below it. */
const CHIN = 200;

/** Where a piece of kit meets him, as fractions of its own picture. */
export interface Seat {
	x: number;
	y: number;
	/** How wide the whole picture is drawn, in heights of his screen. */
	size: number;
	/** How far about the seat the piece lies in front of his head, in the same measure. Past that his arms pass over it. Props always do. */
	front: number;
}
export interface Fitting { art: Pixels; seat: Seat }
export interface SheetLook {
	/** A face id from the catalogue. */
	face: string;
	colors: PaintColors;
	/** Plugged into the hatch on top of his head. */
	topper: Fitting | null;
	/** Worn on the end of his antenna, over the ball. */
	antenna: Fitting | null;
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** How tall his screen is in this sheet. One figure serves every frame, so a hat never changes size as he moves. */
function screenHeight(rig: readonly RigFrame[]): number {
	const heights = rig.flatMap(({ glass }) => (glass ? [(distance(glass[0], glass[3]) + distance(glass[1], glass[2])) / 2] : [])).sort((a, b) => a - b);
	return heights[heights.length >> 1] ?? 48;
}

/** One frame of the sheet being dressed. `prop` says whether something he holds is drawn at a pixel. */
interface Stage { canvas: Pixels; left: number; top: number; right: number; bottom: number; prop(x: number, y: number): boolean }

/** Draws one piece into a frame, turned about its seat. It never leaves the frame it belongs to. */
function fit({ canvas, prop, ...frame }: Stage, { art, seat }: Fitting, at: Point, lean: number, screen: number) {
	const angle = lean * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle), scale = art.width / (screen * seat.size);
	const cx = seat.x * art.width, cy = seat.y * art.height, reach = Math.hypot(Math.max(cx, art.width - cx), Math.max(cy, art.height - cy)) / scale;
	const { data } = canvas, source = art.data;
	for (let y = Math.max(frame.top, Math.floor(at[1] - reach)); y < Math.min(frame.bottom, at[1] + reach); y++) {
		for (let x = Math.max(frame.left, Math.floor(at[0] - reach)); x < Math.min(frame.right, at[0] + reach); x++) {
			let r = 0, g = 0, b = 0, a = 0;
			// Kit art is shrunk to fit him, so each pixel takes four samples of it.
			for (let sample = 0; sample < 4; sample++) {
				const dx = x + (sample & 1 ? 0.75 : 0.25) - at[0], dy = y + (sample & 2 ? 0.75 : 0.25) - at[1];
				const u = (dx * cos + dy * sin) * scale + cx - 0.5, v = (dy * cos - dx * sin) * scale + cy - 0.5, u0 = Math.floor(u), v0 = Math.floor(v);
				for (let corner = 0; corner < 4; corner++) {
					const sx = u0 + (corner & 1), sy = v0 + (corner >> 1);
					if (sx < 0 || sy < 0 || sx >= art.width || sy >= art.height) continue;
					const p = (sy * art.width + sx) * 4, share = (corner & 1 ? u - u0 : 1 - u + u0) * (corner >> 1 ? v - v0 : 1 - v + v0) * source[p + 3]! / 1020;
					r += source[p]! * share; g += source[p + 1]! * share; b += source[p + 2]! * share; a += share;
				}
			}
			if (a < 0.004) continue;
			const p = (y * canvas.width + x) * 4, under = data[p + 3]! / 255, along = (x + 0.5 - at[0]) * cos + (y + 0.5 - at[1]) * sin, rise = (x + 0.5 - at[0]) * sin - (y + 0.5 - at[1]) * cos;
			const inFront = Math.abs(along) < seat.front * screen && rise < 0.16 * screen && !prop(x, y), out = a + under * (1 - a), mine = inFront ? 1 : 1 - under, his = (inFront ? 1 - a : 1) * under;
			data[p] = (r * mine + data[p]! * his) / out;
			data[p + 1] = (g * mine + data[p + 1]! * his) / out;
			data[p + 2] = (b * mine + data[p + 2]! * his) / out;
			data[p + 3] = out * 255;
		}
	}
}

/** Dresses one stock sheet, which it changes. `headroom` says how much clear space, in frame pixels, now stands above each frame. */
export function dressSheet(name: string, sheet: Pixels, parts: Uint8Array, look: SheetLook): { pixels: Pixels; headroom: number } {
	const rig = rigFor(name);
	if (rig) drawFaces(sheet, parts, rig, look.face);
	paintSheet(sheet, parts, look.colors);
	if (!rig || !look.topper && !look.antenna) return { pixels: sheet, headroom: 0 };

	const cell = sheet.width / 4, isHead = name.startsWith("head-"), headroom = isHead ? 0 : HEADROOM, row = cell + headroom;
	const pixels: Pixels = { data: new Uint8ClampedArray(sheet.width * row * 2 * 4), width: sheet.width, height: row * 2 };
	for (let line = 0; line < 2; line++) pixels.data.set(sheet.data.subarray(line * cell * sheet.width * 4, (line + 1) * cell * sheet.width * 4), (line * row + headroom) * sheet.width * 4);
	const screen = screenHeight(rig);
	for (const [index, { hatch, tip, lean }] of rig.entries()) {
		const line = Math.floor(index / 4), left = index % 4 * cell, top = line * row;
		const prop = (x: number, y: number) => y >= top + headroom && parts[(y - (line + 1) * headroom) * sheet.width + x] === PART.other;
		const stage: Stage = { canvas: pixels, left, top, right: left + cell, bottom: top + (isHead ? CHIN : row), prop };
		const from = ([x, y]: Point): Point => [left + x, top + headroom + y];
		if (look.topper && hatch) fit(stage, look.topper, from(hatch), lean, screen);
		if (look.antenna && tip) fit(stage, look.antenna, from(tip), lean, screen);
	}
	return { pixels, headroom };
}

/** Cuts one square cell out of a kit sheet four cells wide. `depth` leaves off whatever is hidden once the piece is plugged in. */
export function cutCell(sheet: Pixels, cell: number, depth = 1): Pixels {
	const size = sheet.width / 4, left = cell % 4 * size, top = Math.floor(cell / 4) * size, data = new Uint8ClampedArray(size * size * 4);
	for (let y = 0; y < size * depth; y++) data.set(sheet.data.subarray(((top + y) * sheet.width + left) * 4, ((top + y) * sheet.width + left + size) * 4), y * size * 4);
	return { data, width: size, height: size };
}
