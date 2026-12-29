/**
 * Repaints Keating Bot without redrawing him. Every sheet shares one palette: a cream housing, green trim, a brighter
 * green screen and black joints. A pixel keeps the light and shade it was drawn with and takes the new colour.
 *
 * Nothing here touches the DOM. The same code paints in a worker, on the page, in tests and in the part-map build.
 */
export type RGB = readonly [number, number, number];
export type Point = readonly [x: number, y: number];
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/**
 * How a coat takes the light. Contrast above 1 deepens the shading and gloss adds a white highlight. A polish makes
 * metal of it: the coat's own colour flares where the light falls hardest and drops away just short of it.
 */
export interface Finish { contrast: number; gloss: number; polish: number }
export const FINISHES = {
	satin: { contrast: 1, gloss: 0.12, polish: 0 },
	matte: { contrast: 0.86, gloss: 0, polish: 0 },
	enamel: { contrast: 1.15, gloss: 0.5, polish: 0 },
	metal: { contrast: 1.5, gloss: 0.35, polish: 1 },
} as const satisfies Record<string, Finish>;
export interface Coat { color: RGB; finish: Finish }

/** The colour for each part. Null leaves the part as it was drawn. */
export interface PaintColors { housing: Coat | null; boots: Coat | null; trim: RGB | null; screen: RGB | null }

/** What a pixel belongs to. A part map holds one of these for every pixel of its sheet. `other` is never painted, and stands before anything he wears. */
export const PART = { other: 0, body: 1, boots: 2, glass: 3 } as const;

/** The middle tone of each part as the sheets are drawn. */
export const STOCK = { housing: [227, 204, 171], trim: [41, 153, 59], screen: [79, 232, 82] } as const satisfies Record<string, RGB>;

export function parseColor(hex: string): RGB {
	const value = Number.parseInt(hex.slice(1), 16);
	return [value >> 16, (value >> 8) & 255, value & 255];
}

const clamp = (value: number, low = 0, high = 1) => (value < low ? low : value > high ? high : value);
const smooth = (from: number, to: number, value: number) => {
	const t = clamp((value - from) / (to - from));
	return t * t * (3 - 2 * t);
};

function hueOf(r: number, g: number, b: number, max: number, delta: number): number {
	if (delta === 0) return 0;
	return 60 * (max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4);
}

/** 1 for a green pixel of the trim or the screen, falling to 0 for anything else. A deep green leans to olive in the shade, where cream is never that strong. */
const greenness = (hue: number, saturation: number) => {
	const olive = smooth(0.42, 0.62, saturation);
	return smooth(68 - 14 * olive, 92 - 24 * olive, hue) * (1 - smooth(165, 185, hue)) * smooth(0.18, 0.36, saturation);
};
/** 1 for a cream pixel. A dark grey one is a glint on a black joint, so the paler the colour, the lighter it has to be. */
const creamness = (hue: number, saturation: number, value: number) => {
	const least = 0.12 + 0.46 * (1 - clamp(saturation / 0.34));
	return smooth(4, 16, hue) * (1 - smooth(62, 78, hue)) * (1 - smooth(0.5, 0.64, saturation)) * smooth(least, least + 0.14, value);
};

/** Two readers that say how much of each colour goes into a mixture of them (least squares, on 0–255 channels). */
function unmixer(first: RGB, second: RGB): [RGB, RGB] {
	const dot = (a: RGB, b: RGB) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
	const aa = dot(first, first), ab = dot(first, second), bb = dot(second, second), scale = aa * bb - ab * ab;
	const read = (a: RGB, b: RGB, p: number, q: number): RGB => [(a[0] * p - b[0] * q) / scale, (a[1] * p - b[1] * q) / scale, (a[2] * p - b[2] * q) / scale];
	return [read(first, second, bb, ab), read(second, first, aa, ab)];
}
const amount = (reader: RGB, r: number, g: number, b: number) => Math.max(0, reader[0] * r + reader[1] * g + reader[2] * b);

/** What a pixel could belong to, until the region round it has been measured. */
const HINT = { green: 1, glow: 2 } as const;

/**
 * Tells the screen from the trim in a sheet that has no part map: the screen is the large, bright, solid green region
 * of each frame, with the face drawn on it. A lit bulb is left alone. Everything else counts as body, props included.
 */
export function guessParts({ data, width, height }: Pixels, columns: number, rows: number): Uint8Array {
	const count = width * height, cellWidth = width / columns, cellHeight = height / rows, area = cellWidth * cellHeight;
	const parts = new Uint8Array(count).fill(PART.body), hints = new Uint8Array(count);
	for (let i = 0, p = 0; i < count; i++, p += 4) {
		if (data[p + 3]! < 8) continue;
		const r = data[p]!, g = data[p + 1]!, b = data[p + 2]!, max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
		if (max <= 30 || delta / max < 0.22) continue;
		const hue = hueOf(r, g, b, max, delta);
		if (greenness(hue, delta / max) > 0.5) hints[i] = HINT.green;
		// More than a speck of his housing is never this yellow and this bright at once.
		else if (max > 216 && delta / max > 0.27 && hue > 38 && hue < 62) hints[i] = HINT.glow;
	}
	const regions: Array<{ cell: number; pixels: number[]; weight: number }> = [];
	for (let start = 0; start < count; start++) {
		const hint = hints[start]!;
		if (!hint) continue;
		const cellX = Math.floor((start % width) / cellWidth), cellY = Math.floor(Math.floor(start / width) / cellHeight);
		const left = cellX * cellWidth, top = cellY * cellHeight, pixels: number[] = [];
		let brightness = 0;
		const take = (i: number) => {
			if (hints[i] !== hint) return;
			hints[i] = 0;
			pixels.push(i);
			brightness += data[i * 4 + 1]!;
		};
		take(start);
		for (let next = 0; next < pixels.length; next++) {
			const i = pixels[next]!, x = i % width, y = (i - x) / width;
			if (x > left) take(i - 1);
			if (x < left + cellWidth - 1) take(i + 1);
			if (y > top) take(i - width);
			if (y < top + cellHeight - 1) take(i + width);
		}
		if (hint === HINT.green && pixels.length >= area * 0.012) regions.push({ cell: cellY * columns + cellX, pixels, weight: brightness ** 2 / pixels.length });
		// The halo at the edge of a bulb is paler, so take a little more than was found.
		if (hint === HINT.glow && pixels.length >= area * 0.005) for (const i of pixels) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
			const near = i + y * width + x;
			if (near >= 0 && near < count) parts[near] = PART.other;
		}
	}
	// Judging against the sheet's best screen keeps an ear cap from standing in for one when he has turned away.
	const best = Math.max(0, ...regions.map(region => region.weight)), screens = new Map<number, number[]>();
	for (const { cell, pixels, weight } of regions) if (weight >= best * 0.2 && pixels.length > (screens.get(cell)?.length ?? 0)) screens.set(cell, pixels);
	for (const [cell, pixels] of screens) {
		for (const i of pixels) parts[i] = PART.glass;
		// Eyes and mouth are drawn on the glass, and a wide mouth runs into the bezel. No edge of the glass turns inwards, so a short gap in it is the face.
		const corner = Math.floor(cell / columns) * cellHeight * width + cell % columns * cellWidth, widest = Math.sqrt(pixels.length) * 0.4;
		for (const [step, stride, length, lines] of [[1, width, cellWidth, cellHeight], [width, 1, cellHeight, cellWidth]] as const) {
			for (let line = 0; line < lines; line++) for (let at = 0, last = Infinity; at < length; at++) {
				const i = corner + line * stride + at * step;
				if (parts[i] !== PART.glass) continue;
				if (at - last <= widest) for (let gap = last + 1; gap < at; gap++) parts[i - (at - gap) * step] = PART.glass;
				last = at;
			}
		}
	}
	return parts;
}

const [CREAM_IN, TRIM_IN] = unmixer(STOCK.housing, STOCK.trim);
const [LIGHT_IN, GLARE_IN] = unmixer(STOCK.screen, [255, 255, 255]);
/** How much brighter or darker than satin a polished coat is, for a pixel this well lit. 1 is his housing in plain light. */
const FLARE: readonly Point[] = [[0, -0.1], [0.6, -0.26], [0.88, -0.24], [1, -0.1], [1.07, 0], [1.12, 0.42]];
function flare(shade: number): number {
	const next = FLARE.findIndex(([at]) => at > shade);
	if (next <= 0) return next ? FLARE.at(-1)![1] : FLARE[0]![1];
	const [x0, y0] = FLARE[next - 1]!, [x1, y1] = FLARE[next]!;
	return y0 + (y1 - y0) * smooth(x0, x1, shade);
}

/** What a pixel is plainly made of. The unsure ones sit on an edge or in a highlight and are settled by their neighbours. */
const PLAIN = { unsure: 0, cream: 1, green: 2, neither: 3 } as const;

/** Repaints a sheet in place. */
export function paintSheet({ data, width, height }: Pixels, parts: Uint8Array, colors: PaintColors) {
	if (!colors.housing && !colors.boots && !colors.trim && !colors.screen) return;
	const plain = new Uint8Array(parts.length);
	// The part map is drawn at half size, so along the bezel a sliver of housing can land on the glass's side of the line.
	const nearRim = (i: number) => parts[i - 4] !== PART.glass || parts[i + 4] !== PART.glass || parts[i - 4 * width] !== PART.glass || parts[i + 4 * width] !== PART.glass;
	for (let i = 0, p = 0; i < parts.length; i++, p += 4) {
		if (parts[i] === PART.other || parts[i] === PART.glass && !nearRim(i) || data[p + 3]! < 4) { plain[i] = PLAIN.neither; continue; }
		const r = data[p]!, g = data[p + 1]!, b = data[p + 2]!, max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
		if (max < 40) { plain[i] = PLAIN.neither; continue; }
		const hue = hueOf(r, g, b, max, delta), saturation = delta / max;
		if (saturation > 0.1 && creamness(hue, saturation, max / 255) > 0.95 && hue < 50) plain[i] = PLAIN.cream;
		else if (saturation > 0.5 && greenness(hue, saturation) > 0.95) plain[i] = PLAIN.green;
	}
	// Where the light falls hardest his housing is all but white. The cream it runs into tells it from a glint on anything else.
	const runs: number[] = [];
	for (let i = 0; i < plain.length; i++) if (plain[i] === PLAIN.cream) runs.push(i);
	const follow = (i: number) => {
		if (plain[i] !== PLAIN.unsure) return;
		const r = data[i * 4]!, g = data[i * 4 + 1]!, b = data[i * 4 + 2]!;
		if (Math.min(r, g, b) > 165 && g - r < 10 && b <= g) { plain[i] = PLAIN.cream; runs.push(i); }
	};
	while (runs.length) {
		const i = runs.pop()!, x = i % width;
		if (x > 0) follow(i - 1);
		if (x < width - 1) follow(i + 1);
		if (i >= width) follow(i - width);
		if (i + width < plain.length) follow(i + width);
	}
	const beside = (i: number, kind: number) => {
		const x = i % width, y = (i - x) / width;
		for (let row = Math.max(0, y - 2); row <= Math.min(height - 1, y + 2); row++) {
			for (let column = Math.max(0, x - 2); column <= Math.min(width - 1, x + 2); column++) if (plain[row * width + column] === kind) return true;
		}
		return false;
	};
	const trimReach = colors.trim ? 1.05 - 0.55 * (Math.max(...colors.trim) / 255) : 1;
	const screenReach = colors.screen ? 1 - 0.35 * (Math.max(...colors.screen) / 255) : 1;
	const mixed: [number, number, number] = [0, 0, 0], lit = new Float64Array(3);
	for (let i = 0, p = 0; i < parts.length; i++, p += 4) {
		const part = parts[i]!;
		if (part === PART.other || data[p + 3]! < 4) continue;
		const r = data[p]!, g = data[p + 1]!, b = data[p + 2]!;
		if (part === PART.glass && plain[i] !== PLAIN.cream) {
			if (!colors.screen || (r > g * 1.15 && r > 60)) continue;
			// A pale target has no room above it, so its shading is squeezed rather than clipped.
			const light = (amount(LIGHT_IN, r, g, b)) ** screenReach, glare = amount(GLARE_IN, r, g, b) * 255;
			for (let c = 0; c < 3; c++) data[p + c] = Math.min(255, colors.screen[c]! * light) + glare;
			continue;
		}
		const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
		if (max < 24) continue;
		const value = max / 255, saturation = delta / max, hue = hueOf(r, g, b, max, delta);
		const known = plain[i] === PLAIN.unsure && value > 0.2;
		const byCream = known && beside(i, PLAIN.cream), byGreen = known && beside(i, PLAIN.green);
		let green = greenness(hue, saturation), cream = plain[i] === PLAIN.cream ? 1 : creamness(hue, saturation, value), greenShade = value / 0.6, creamShade = value / 0.89, glint = 0;
		if (byCream && (byGreen || saturation > 0.12 && hue > 72 && hue < 165)) {
			// The line between two paints, or a stud too small to have a middle: split the pixel into both, and paint each share.
			// The art lights some of these edges from both sides, which would show as a pale thread between two dark paints.
			const creamPart = amount(CREAM_IN, r, g, b), greenPart = amount(TRIM_IN, r, g, b), share = smooth(0.12, 0.88, greenPart / Math.max(0.001, greenPart + creamPart));
			const sure = smooth(0.2, 0.45, creamPart + greenPart);
			green = share * sure; cream = (1 - share) * sure;
			greenShade = creamShade = Math.min(1, creamPart + greenPart);
		} else if (byGreen && !byCream && green + cream < 1) {
			green = smooth(0.3, 0.5, value); cream = 0;
		} else if (byCream && saturation < 0.1) {
			cream = smooth(0.5, 0.66, value);
		} else if (byCream && saturation < 0.5 && hue > 40 && hue <= 72) {
			// His housing with a little of the green thrown on it.
			cream = Math.max(cream, smooth(0.34, 0.5, value)); green = 0;
		}
		if (green > 0 && value > 0.6 && !byCream) glint = clamp((0.58 - saturation) / 0.58) * 0.8;
		mixed[0] = r; mixed[1] = g; mixed[2] = b;
		const both = Math.max(1, green + cream);
		green /= both; cream /= both;
		const left = 1 - green - cream;
		const coat = part === PART.boots ? colors.boots ?? colors.housing : colors.housing;
		const keep = left + (colors.trim ? 0 : green) + (coat ? 0 : cream);
		for (let c = 0; c < 3; c++) mixed[c]! *= keep;
		if (green > 0 && colors.trim) {
			const shade = greenShade ** trimReach;
			for (let c = 0; c < 3; c++) { const tone = Math.min(255, colors.trim[c]! * shade); mixed[c]! += (tone + (255 - tone) * glint) * green; }
		}
		if (cream > 0 && coat) {
			const { contrast, gloss, polish } = coat.finish;
			const shade = creamShade ** (contrast - 1) * (1 + polish * flare(creamShade)), shine = smooth(0.93, 1, value) * (1 - smooth(0.1, 0.24, saturation)) * gloss;
			const split = green > 0;
			for (let c = 0; c < 3; c++) lit[c] = ((split ? STOCK.housing[c]! * creamShade : data[p + c]!) * coat.color[c]! / STOCK.housing[c]!) * shade;
			// Metal lit past full brightness pales. Cut off one channel at a time, gold would turn to lemon.
			const over = polish * Math.max(0, Math.max(lit[0]!, lit[1]!, lit[2]!) / 255 - 1), glare = Math.min(0.7, shine + over * 0.8);
			for (let c = 0; c < 3; c++) {
				const tone = Math.min(255, lit[c]! / (1 + over));
				mixed[c]! += (tone + (255 - tone) * glare) * cream;
			}
		}
		data[p] = mixed[0]; data[p + 1] = mixed[1]; data[p + 2] = mixed[2];
	}
}

/** What one flat colour of his becomes, for a bot who is modelled instead of drawn. */
export function paintColor(color: RGB, part: number, colors: PaintColors): RGB {
	const data = new Uint8ClampedArray([...color, 255]);
	paintSheet({ data, width: 1, height: 1 }, Uint8Array.of(part), colors);
	return [data[0]!, data[1]!, data[2]!];
}
