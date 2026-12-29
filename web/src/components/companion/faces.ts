/**
 * Redraws the face on his glass in another set. The sheets come with one face drawn in every frame, and the rig knows
 * where its eyes and mouth are, so a new set follows the acting that is already there: it smiles, talks and blinks in
 * the same frames, turns with his head, and passes behind whatever he holds up in front of it.
 *
 * Marks are laid out on a glass 64 units wide and 48 tall. `live-face.ts` puts the same ones on the blank screens.
 */
import { PART, type Pixels, type Point, type RGB } from "./bot-paint";
import type { Mark, Quad, RigFrame } from "./rig";

export const WIDE = 64, TALL = 48;
/** The ink of the drawn faces, and the light an eye catches. */
const INK: RGB = [24, 27, 19], CATCH_LIGHT: RGB = [240, 255, 240], TONGUE: RGB = [203, 41, 52];

/** One mark of a face: a bar or a dot with rounded corners, a ring, or a line through points. */
export type Stroke = { color: RGB } & (
	| { kind: "block"; x: number; y: number; width: number; height: number; corner: number }
	| { kind: "ring"; x: number; y: number; radius: number; thick: number }
	| { kind: "line"; points: readonly Point[]; thick: number }
);

const block = (x: number, y: number, width: number, height: number, corner = Math.min(width, height) / 2, color = INK): Stroke => ({ kind: "block", x, y, width, height, corner, color });
const ring = (x: number, y: number, radius: number, thick: number): Stroke => ({ kind: "ring", x, y, radius, thick, color: INK });
const line = (points: readonly Point[], thick: number): Stroke => ({ kind: "line", points, thick, color: INK });

/** Where his eyes are, level with each other. A covered face falls back on where they usually sit. */
function eyesOf({ eyes }: Drawn) {
	const [left, right] = eyes ?? [{ x: 0.27, y: 0.42 }, { x: 0.73, y: 0.42 }];
	return { left: left.x * WIDE, right: right.x * WIDE, y: (left.y + right.y) / 2 * TALL };
}
const mouthOf = ({ mouth }: Drawn): Mark => mouth ?? { x: 0.5, y: 0.72, width: 0.28, height: 0.1 };
/** Eyes and mouth for a set that draws both afresh. When he looks down his own mouth is at the very edge, which leaves no room for another. */
function features(frame: Drawn) {
	const { left, right, y } = eyesOf(frame), mouth = mouthOf(frame), eyeLine = Math.min(27, y);
	return { left, right, y: eyeLine, mouth: { x: mouth.x * WIDE, y: Math.min(41, Math.max(eyeLine + 11.5, mouth.y * TALL)), width: mouth.width * WIDE, height: mouth.height * TALL } };
}

/** The dot matrix prints on a grid of 20 pins by 15. # is ink and r the red half of the ribbon. */
const PIN = WIDE / 20;
const GLYPHS: Record<string, readonly string[]> = {
	open: ["###", "###", "###", "###"], arch: [".##.", "#..#", "#..#"], lid: ["#..#", ".##."], bar: ["####"],
	right: ["#..", ".##", "#.."], left: ["..#", "##.", "..#"], round: [".###.", "#...#", "#.#.#", "#...#", ".###."], crossed: ["#.#", ".#.", "#.#"],
	grin: ["########", ".##rr##.", "..rrrr.."], smile: ["#......#", ".######."], frown: [".######.", "#......#"], gasp: [".##.", "#..#", ".##."],
};
const EYES: Record<string, readonly [string, string]> = {
	a: ["arch", "arch"], w: ["bar", "arch"], o: ["open", "open"], l: ["open", "open"], d: ["lid", "lid"], b: ["bar", "bar"], x: ["right", "left"], r: ["round", "round"], s: ["crossed", "crossed"],
};
function strike(glyph: string, cx: number, cy: number): Stroke[] {
	const rows = GLYPHS[glyph]!, left = Math.round(cx / PIN - rows[0]!.length / 2), top = Math.round(cy / PIN - rows.length / 2);
	return rows.flatMap((row, y) => [...row].flatMap((pin, x) => (pin === "." ? [] : [block((left + x + 0.5) * PIN, (top + y + 0.5) * PIN, PIN * 0.92, PIN * 0.92, undefined, pin === "r" ? TONGUE : INK)])));
}

/** The face a set starts from: the expression, as a letter from the rig, and where its eyes and mouth are. No sheet draws his mouth turned down, but a live face can be sad. */
export type Drawn = Pick<RigFrame, "expression" | "eyes" | "mouth"> & { sad?: boolean };
/** What a set does with it: how much of the drawn face goes, and what is drawn in its place. */
export interface Redraw { wipe: "all" | "eyes" | "none"; strokes: Stroke[] }

const SETS: Record<string, (frame: Drawn, beat: number) => Redraw | null> = {
	"face:dotmatrix": frame => {
		const { left, right, y, mouth } = features(frame), [first, second] = EYES[frame.expression] ?? EYES.a!;
		const says = frame.sad ? "frown" : mouth.width < 11 ? "gasp" : mouth.height > 7 ? "grin" : "smile";
		return { wipe: "all", strokes: [...strike(first, left, y), ...strike(second, right, y), ...strike(says, mouth.x, mouth.y)] };
	},
	// Tall eyes with a catch-light in every frame where his own are open or smiling. Blinks and alarm stay as drawn.
	"face:brighteyed": frame => {
		if (!"awo".includes(frame.expression) || !frame.eyes) return null;
		const { left, right, y } = eyesOf(frame);
		return { wipe: "eyes", strokes: [left, right].flatMap(x => [block(x, y, 9.5, 15.5), block(x + 1.5, y - 3.6, 4.2, 4.8, undefined, CATCH_LIGHT)]) };
	},
	"face:deadpan": frame => {
		const { left, right, y, mouth } = features(frame), shut = "dbx".includes(frame.expression), alarmed = "rs".includes(frame.expression);
		return { wipe: "all", strokes: [...[left, right].map(x => block(x, y, 12, shut ? 2 : alarmed ? 6 : 4, 0.8)), block(mouth.x, mouth.y, 15, 2.8, 0.8)] };
	},
	"face:spectacles": frame => {
		const { left, right, y } = eyesOf(frame), radius = Math.min(10.5, (right - left) / 2 - 2.2);
		return { wipe: "none", strokes: [ring(left, y, radius, 2), ring(right, y, radius, 2), line([[left + radius, y - 1.5], [right - radius, y - 1.5]], 2),
			line([[left - radius, y - 1.5], [0, y - 3.5]], 1.8), line([[right + radius, y - 1.5], [WIDE, y - 3.5]], 1.8)] };
	},
	// The wider his mouth, the taller the wave. A blink flattens it.
	"face:oscilloscope": (frame, beat) => {
		const open = "dbx".includes(frame.expression) ? 0 : mouthOf(frame).height * TALL, swing = Math.min(11, 1.5 + open * 0.75);
		const points = Array.from({ length: 41 }, (_, step): Point => {
			const along = step / 40, envelope = Math.sin(along * Math.PI) ** 1.4;
			return [5 + along * (WIDE - 10), TALL / 2 + 1 - Math.sin(along * Math.PI * 6 + beat * Math.PI / 2) * envelope * swing];
		});
		return { wipe: "all", strokes: [line(points, 2.8)] };
	},
};
/** How a set redraws a face, or null to leave it as it was drawn. `beat` counts frames, for a set that keeps moving. */
export const redrawFace = (face: string, frame: Drawn, beat: number): Redraw | null => SETS[face]?.(frame, beat) ?? null;

const clamp = (value: number, low = 0, high = 1) => (value < low ? low : value > high ? high : value);
/** How far a point is outside a rounded box. Negative inside. */
function outsideBox(x: number, y: number, cx: number, cy: number, width: number, height: number, corner: number): number {
	const dx = Math.abs(x - cx) - width / 2 + corner, dy = Math.abs(y - cy) - height / 2 + corner;
	return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;
}
/** How far a point is outside a stroke, in glass units. */
function outside(stroke: Stroke, x: number, y: number): number {
	switch (stroke.kind) {
		case "block": return outsideBox(x, y, stroke.x, stroke.y, stroke.width, stroke.height, stroke.corner);
		case "ring": return Math.abs(Math.hypot(x - stroke.x, y - stroke.y) - stroke.radius) - stroke.thick / 2;
		case "line": {
			let nearest = Infinity;
			for (let i = 1; i < stroke.points.length; i++) {
				const [ax, ay] = stroke.points[i - 1]!, dx = stroke.points[i]![0] - ax, dy = stroke.points[i]![1] - ay;
				const along = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
				nearest = Math.min(nearest, Math.hypot(x - ax - dx * along, y - ay - dy * along));
			}
			return nearest - stroke.thick / 2;
		}
	}
}

/** The part of one frame that is glass, each pixel with its place on the flat 64 by 48 screen. */
interface Glass {
	left: number; top: number; width: number; height: number;
	/** Glass units across and down, or -1 off the glass. */
	x: Float32Array; y: Float32Array;
	/** Pixels to a glass unit. */
	scale: number;
}

function readGlass(sheet: Pixels, parts: Uint8Array, cellX: number, cellY: number, cell: number, [tl, tr, br, bl]: Quad): Glass {
	const xs = [tl[0], tr[0], br[0], bl[0]], ys = [tl[1], tr[1], br[1], bl[1]];
	const left = Math.max(0, Math.floor(Math.min(...xs)) - 1), top = Math.max(0, Math.floor(Math.min(...ys)) - 1);
	const width = Math.min(cell, Math.ceil(Math.max(...xs)) + 1) - left, height = Math.min(cell, Math.ceil(Math.max(...ys)) + 1) - top;
	const x = new Float32Array(width * height).fill(-1), y = new Float32Array(width * height).fill(-1);
	const ex = tr[0] - tl[0], ey = tr[1] - tl[1], fx = bl[0] - tl[0], fy = bl[1] - tl[1], gx = tl[0] - tr[0] + br[0] - bl[0], gy = tl[1] - tr[1] + br[1] - bl[1];
	for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
		if (parts[(cellY + top + row) * sheet.width + cellX + left + column] !== PART.glass) continue;
		const px = left + column + 0.5 - tl[0], py = top + row + 0.5 - tl[1];
		// The corners are almost a parallelogram, so a few of Newton's steps find the place that lands on this pixel.
		let u = 0.5, v = 0.5;
		for (let step = 0; step < 4; step++) {
			const dx = u * ex + v * fx + u * v * gx - px, dy = u * ey + v * fy + u * v * gy - py;
			const a = ex + v * gx, b = fx + u * gx, c = ey + v * gy, d = fy + u * gy, area = a * d - b * c || 1;
			u -= (dx * d - dy * b) / area; v -= (dy * a - dx * c) / area;
		}
		// The tube has round corners.
		if (outsideBox(u, v, 0.5, 0.5, 1, 1, 0.16) > 0) continue;
		x[row * width + column] = u * WIDE; y[row * width + column] = v * TALL;
	}
	return { left: cellX + left, top: cellY + top, width, height, x, y, scale: Math.hypot(ex, ey) / WIDE };
}

/**
 * Takes drawn marks off the glass. Their place is filled in from the light around them, the way a sheet of rubber
 * stretched over the gap would lie, so the shine of the tube survives.
 */
function refill(light: Float32Array, hole: Uint8Array, source: Uint8Array, width: number) {
	const gaps: number[] = [], beside: number[][] = [], mean = [0, 0, 0];
	let known = 0;
	for (let i = 0; i < hole.length; i++) {
		if (hole[i]) {
			const column = i % width;
			gaps.push(i);
			beside.push([column > 0 ? i - 1 : -1, column < width - 1 ? i + 1 : -1, i - width, i + width].filter(n => n >= 0 && n < hole.length && (hole[n] || source[n])));
		} else if (source[i]) { known++; for (let c = 0; c < 3; c++) mean[c]! += light[i * 3 + c]!; }
	}
	if (!known) return;
	for (const i of gaps) for (let c = 0; c < 3; c++) light[i * 3 + c] = mean[c]! / known;
	for (let pass = 0; pass < 60; pass++) for (let step = 0; step < gaps.length; step++) {
		const at = pass % 2 ? gaps.length - 1 - step : step, i = gaps[at]! * 3, around = beside[at]!;
		let r = 0, g = 0, b = 0;
		for (const n of around) { r += light[n * 3]!; g += light[n * 3 + 1]!; b += light[n * 3 + 2]!; }
		if (!around.length) continue;
		light[i]! += 1.6 * (r / around.length - light[i]!);
		light[i + 1]! += 1.6 * (g / around.length - light[i + 1]!);
		light[i + 2]! += 1.6 * (b / around.length - light[i + 2]!);
	}
}

/** Nothing on the glass or its bezel is red but his tongue. */
const red = (r: number, g: number) => r > 90 && r > g * 2.2;

/** Redraws the face in every frame of a stock sheet, in place, before it is painted. An unknown set leaves it as drawn. */
export function drawFaces(sheet: Pixels, parts: Uint8Array, rig: readonly RigFrame[], face: string, columns: number) {
	if (!SETS[face]) return;
	const { data } = sheet, cell = sheet.width / columns;
	for (const [index, frame] of rig.entries()) {
		if (!frame.glass || "-.".includes(frame.expression)) continue;
		const next = redrawFace(face, frame, index);
		if (!next) continue;
		const glass = readGlass(sheet, parts, index % columns * cell, Math.floor(index / columns) * cell, cell, frame.glass), { width, height, x, y, scale } = glass, count = width * height;
		const at = (i: number) => ((glass.top + Math.floor(i / width)) * sheet.width + glass.left + i % width) * 4;
		const light = new Float32Array(count * 3), depth = new Float32Array(count), greens: number[] = [];
		for (let i = 0; i < count; i++) {
			if (x[i]! < 0) continue;
			for (let c = 0; c < 3; c++) light[i * 3 + c] = data[at(i) + c]!;
			depth[i] = -outsideBox(x[i]!, y[i]!, WIDE / 2, TALL / 2, WIDE, TALL, 9) * scale;
			if (light[i * 3 + 1]! > 90 && light[i * 3 + 1]! > light[i * 3]! * 1.2) greens.push(light[i * 3 + 1]!);
		}
		const lit = greens.sort((a, b) => a - b)[greens.length >> 1] ?? 200;

		// What is drawn on the glass, and which of its pixels are clean enough to say how it is lit.
		const { left, right, y: eyeLine } = eyesOf(frame), mouth = mouthOf(frame), wideEyed = "lr".includes(frame.expression);
		const drawn = new Uint8Array(count), source = new Uint8Array(count), hole = new Uint8Array(count), bezel: number[] = [];
		const beside = (i: number) => { const column = i % width; return [column > 0 ? i - 1 : -1, column < width - 1 ? i + 1 : -1, i - width, i + width < count ? i + width : -1]; };
		const marks = [...(frame.eyes ?? []), mouth], marked = (i: number) => marks.some(mark => Math.abs(x[i]! / WIDE - mark.x) < mark.width / 2 + 0.03 && Math.abs(y[i]! / TALL - mark.y) < mark.height / 2 + 0.03);
		// Side on, the glass runs out to the soft edge of his outline. That edge is his shape and stays as it is.
		const sheer = (i: number) => data[at(i) + 3]! < 250, outline = new Uint8Array(count), rim: number[] = [];
		for (let i = 0; i < count; i++) if (sheer(i) && (x[i]! < 0 || beside(i).includes(-1))) { outline[i] = 1; rim.push(i); }
		for (let step = 0; step < rim.length; step++) for (const n of beside(rim[step]!)) if (n >= 0 && !outline[n] && sheer(n)) { outline[n] = 1; rim.push(n); }
		for (let i = 0; i < count; i++) {
			if (x[i]! < 0 || outline[i]) continue;
			const r = light[i * 3]!, g = light[i * 3 + 1]!, b = light[i * 3 + 2]!, tongue = r > 80 && r > g * 1.1, dark = g < lit * 0.56;
			// The outermost ring blends into the bezel or into a hand in front of the glass. A mouth drawn right at the edge still goes.
			if ((depth[i]! < 1.6 || beside(i).some(n => n < 0 || x[n]! < 0)) && !(depth[i]! > 0.5 && marked(i)) && !red(r, g)) { if (dark && !tongue) bezel.push(i); continue; }
			source[i] = 1;
			const onEye = wideEyed && Math.min(Math.abs(x[i]! - left), Math.abs(x[i]! - right)) < 14 && Math.abs(y[i]! - eyeLine) < 14;
			const onMouth = Math.abs(x[i]! / WIDE - mouth.x) < mouth.width / 2 + 0.1 && Math.abs(y[i]! / TALL - mouth.y) < mouth.height / 2 + 0.1;
			// A few mouths were cut out of the sheet with a pinhole in them.
			if (dark || tongue || (onEye || onMouth) && Math.min(r, b) > g * 0.66 || sheer(i)) drawn[i] = 1;
		}
		// Dark pixels that run in from the edge belong to the bezel, not to the face, unless an eye or the mouth reaches that far.
		for (let step = 0; step < bezel.length; step++) for (const n of beside(bezel[step]!)) {
			if (n >= 0 && drawn[n] && depth[n]! < 5 && light[n * 3]! < 80 && !marked(n)) { drawn[n] = 0; source[n] = 0; bezel.push(n); }
		}
		const above = next.wipe === "eyes" ? (mouth.y - mouth.height / 2) * TALL - 1.5 : Infinity;
		if (next.wipe !== "none") for (let i = 0; i < count; i++) {
			if (!drawn[i] || y[i]! > above) continue;
			const row = Math.floor(i / width), column = i % width;
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
				if (dx * dx + dy * dy > 5 || row + dy < 0 || row + dy >= height || column + dx < 0 || column + dx >= width) continue;
				const near = i + dy * width + dx;
				if (source[near] && y[near]! <= above + 1) hole[near] = 1;
			}
		}
		refill(light, hole, source, width);

		for (let i = 0; i < count; i++) {
			const p = at(i), edge = clamp(depth[i]! - 0.4);
			// In a wide yawn his tongue lies over the bezel, which is as black as ink.
			if (x[i]! < 0) { if (next.wipe === "all" && parts[p / 4] === PART.glass && red(data[p]!, data[p + 1]!)) for (let c = 0; c < 3; c++) data[p + c] = INK[c]!; continue; }
			if (hole[i]) { for (let c = 0; c < 3; c++) data[p + c] = light[i * 3 + c]!; data[p + 3] = 255; }
			for (const stroke of next.strokes) {
				const cover = clamp(0.5 - outside(stroke, x[i]!, y[i]!) * scale / 1.2) * edge;
				if (cover > 0) for (let c = 0; c < 3; c++) data[p + c] = data[p + c]! + (stroke.color[c]! - data[p + c]!) * cover;
			}
		}
	}
}
