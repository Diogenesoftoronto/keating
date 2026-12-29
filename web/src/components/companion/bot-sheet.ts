/**
 * Dresses a whole sprite sheet: his face in the chosen set, his paint, and whatever is plugged into his head. Like the
 * painter it works on plain pixels, so the worker, the page and the tests all run the same code.
 */
import { PART, paintSheet, type PaintColors, type Pixels, type Point } from "./bot-paint";
import { drawFaces } from "./faces";
import { rigFor, type RigFrame } from "./rig";

/**
 * How a sheet is laid out, and the clear space its frames get, in frames, once he wears something. A body sheet needs it
 * above him, and a head sheet has room to spare already. In flight he turns head over heels, so there it goes all round.
 */
interface Layout { columns: number; above: number; around: number }
const layoutOf = (name: string): Layout =>
	name === "flight" ? { columns: 8, above: 1 / 8, around: 1 / 8 } : { columns: 4, above: name.startsWith("head-") ? 0 : 3 / 16, around: 0 };
/** Head sheets stop at his chin, this far down the frame. Nothing he wears may hang below it. */
const CHIN = 25 / 32;

/** Where a piece of kit meets him, as fractions of its own picture. */
export interface Seat {
	x: number;
	y: number;
	/** How wide the whole picture is drawn, in heights of his screen. */
	size: number;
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

/** One frame of the sheet being dressed. `ahead` says whether what is drawn at a pixel stands before anything he wears. */
interface Stage { canvas: Pixels; left: number; top: number; right: number; bottom: number; ahead(x: number, y: number): boolean }

/** Draws one piece into a frame, turned about its seat. It never leaves the frame it belongs to. */
function fit({ canvas, ahead, ...frame }: Stage, { art, seat }: Fitting, at: Point, lean: number, screen: number) {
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
			const p = (y * canvas.width + x) * 4, under = data[p + 3]! / 255, behind = ahead(x, y);
			const out = a + under * (1 - a), mine = behind ? 1 - under : 1, his = (behind ? 1 : 1 - a) * under;
			data[p] = (r * mine + data[p]! * his) / out;
			data[p + 1] = (g * mine + data[p + 1]! * his) / out;
			data[p + 2] = (b * mine + data[p + 2]! * his) / out;
			data[p + 3] = out * 255;
		}
	}
}

/** Dresses one stock sheet, which it changes. `headroom` is the clear space that now stands above each frame, as a share of the frame. */
export function dressSheet(name: string, sheet: Pixels, parts: Uint8Array, look: SheetLook): { pixels: Pixels; headroom: number } {
	const { columns, ...room } = layoutOf(name), cell = sheet.width / columns, rig = rigFor(name, cell);
	if (rig) drawFaces(sheet, parts, rig, look.face, columns);
	paintSheet(sheet, parts, look.colors);
	if (!rig || !look.topper && !look.antenna) return { pixels: sheet, headroom: 0 };

	const above = room.above * cell, around = room.around * cell, wide = cell + 2 * around, tall = above + cell + around;
	const width = columns * wide, height = sheet.height / cell * tall, pixels: Pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
	for (let y = 0; y < sheet.height; y++) for (let column = 0; column < columns; column++) {
		const from = (y * sheet.width + column * cell) * 4, to = ((Math.floor(y / cell) * tall + above + y % cell) * width + column * wide + around) * 4;
		pixels.data.set(sheet.data.subarray(from, from + cell * 4), to);
	}
	const screen = screenHeight(rig);
	for (const [index, { hatch, tip, lean }] of rig.entries()) {
		const column = index % columns, line = Math.floor(index / columns), left = column * wide, top = line * tall;
		const ahead = (x: number, y: number) => {
			const across = Math.floor(x) - left - around, down = Math.floor(y) - top - above, i = (line * cell + down) * sheet.width + column * cell + across;
			return across >= 0 && across < cell && down >= 0 && down < cell && parts[i] === PART.other && sheet.data[i * 4 + 3]! > 0;
		};
		const stage: Stage = { canvas: pixels, left, top, right: left + wide, bottom: top + (name.startsWith("head-") ? CHIN * cell : tall), ahead };
		const from = ([x, y]: Point): Point => [left + around + x, top + above + y];
		const plug = () => { if (look.topper && hatch) fit(stage, look.topper, from(hatch), lean, screen); };
		if (!look.antenna || !tip) { plug(); continue; }
		// Where his antenna stands before his hat, so does the piece on the end of it, and the piece still covers the ball.
		const end = from(tip), nearer = ahead(...end), ball = 0.2 * screen;
		if (nearer) plug();
		fit({ ...stage, ahead: (x, y) => ahead(x, y) && !(nearer && Math.hypot(x - end[0], y - end[1]) < ball) }, look.antenna, end, lean, screen);
		if (!nearer) plug();
	}
	return { pixels, headroom: room.above };
}

/** Cuts one square cell out of a kit sheet four cells wide. `depth` leaves off whatever is hidden once the piece is plugged in. */
export function cutCell(sheet: Pixels, cell: number, depth = 1): Pixels {
	const size = sheet.width / 4, left = cell % 4 * size, top = Math.floor(cell / 4) * size, data = new Uint8ClampedArray(size * size * 4);
	for (let y = 0; y < size * depth; y++) data.set(sheet.data.subarray(((top + y) * sheet.width + left) * 4, ((top + y) * sheet.width + left + size) * 4), y * size * 4);
	return { data, width: size, height: size };
}
