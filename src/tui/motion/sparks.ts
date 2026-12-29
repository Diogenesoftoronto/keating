/**
 * How a celebration plays out, in under two seconds. Light runs from its words
 * along the upper edge of the composer's frame and strikes the marks it passes;
 * each mark that earned it throws sparks, which drift up the page as embers and
 * go out. When something is finished for good the embers gather into Keating's
 * mark first, and hold it for a moment.
 *
 * The edge lies on the frame. The sky is drawn behind the words of the page,
 * so nothing that is being read is ever covered; only for the mark does the
 * page step back, and the words where it stands go out until it has gone.
 */
import { CELL_SAMPLES, encodeCells, type CellEncoding } from "../brand/cells.js";
import { hasTone, planMark, planRaster } from "../brand/logo.js";
import { createGrid, type SampleGrid } from "../brand/raster.js";
import type { Celebration } from "../celebration.js";
import type { TerminalColorMode, TerminalGlyphMode } from "../design-contract.js";
import { PAGE_WORDS } from "../page.js";
import { asciiText, sacredTextWidth, sacredTruncateText } from "../sacred.js";
import { clamp01, decay, easeInOut, easeOut, lerp, speckle, stage } from "./curve.js";
import { FrameCanvas, LIGHT, type Frame } from "./frame.js";

export interface SparkField {
  /** Width of the composer's frame. */
  readonly width: number;
  /** Rows of the page above it. */
  readonly sky: number;
  readonly encoding: CellEncoding;
  readonly colorMode: TerminalColorMode;
}

/** The light reaches the far corner after this long. */
const RUN_MS = 560;
const EMBER_MS = 950;
/** Words and marks go out together at the end. */
const FADE_MS = 180;
/** Long enough to read the words once. */
const PLAIN_MS = 1_800;

const GATHER_MS = 860;
const RELEASE_AT = 1_400;
const FINALE_MS = 1_950;

export function celebrationDuration({ finale }: Celebration): number {
  return finale ? FINALE_MS : PLAIN_MS;
}

const glyphModeOf = (encoding: CellEncoding): TerminalGlyphMode => (encoding === "ascii" ? "ascii" : "unicode");

const EDGE = {
  unicode: { line: "─", heavy: "━", left: "╭", right: "╮", lit: "✓", unlit: "·" },
  ascii: { line: "-", heavy: "=", left: "+", right: "+", lit: "+", unlit: "." },
} as const;

/** Fewest cells between two marks, and most; weekdays stand closer, to be read as a row. */
const PITCH = { least: 2, most: 9, letters: 4 } as const;

interface PlacedMark {
  readonly x: number;
  readonly lit: boolean;
  readonly old: boolean;
  readonly glyph: string | undefined;
}

/** Where the words end and the marks go. More marks than there is room for are thinned out evenly. */
function layOut({ width, encoding }: SparkField, { label, note, marks }: Celebration): { label: string; note: string; end: number; marks: PlacedMark[] } {
  const glyphMode = glyphModeOf(encoding);
  const plain = (text: string) => (glyphMode === "ascii" ? asciiText(text) : text);
  // A corner and two cells of line stay to the right of everything.
  const room = width - PAGE_WORDS - 4;
  const title = sacredTruncateText(plain(label), Math.max(1, room), glyphMode);
  const rest = note ? plain(` · ${note}`) : "";
  const shown = sacredTextWidth(title) + sacredTextWidth(rest) <= room ? rest : "";
  const end = PAGE_WORDS + sacredTextWidth(title) + sacredTextWidth(shown) + 1;
  const free = width - 4 - (end + 2);
  const count = Math.min(marks.length, Math.max(0, Math.floor(free / PITCH.least) + 1));
  const letters = marks.some((mark) => mark.glyph);
  const pitch = count > 1 ? Math.min(letters ? PITCH.letters : PITCH.most, Math.floor(free / (count - 1))) : 0;
  // Ticks spread over the edge from its middle; letters follow the words they belong to.
  const first = letters ? end + 2 : end + 2 + Math.floor((free - (pitch * (count - 1))) / 2);
  return {
    label: title,
    note: shown,
    end,
    marks: Array.from({ length: count }, (_, index) => {
      const mark = marks[Math.floor((index * marks.length) / count)]!;
      return { x: first + (index * pitch), lit: mark.lit, old: mark.old === true, glyph: mark.glyph };
    }),
  };
}

/** When the light gets to column `x`. */
function strikeAt(x: number, { width }: SparkField, end: number): number {
  return RUN_MS * clamp01((x - end) / Math.max(1, width - 1 - end));
}

/** One row: the composer's upper edge. With motion off (`null`) it shows what has been lit. */
export function celebrationEdge(field: SparkField, celebration: Celebration, elapsed: number | null): Frame {
  const { width, encoding } = field;
  const canvas = new FrameCanvas(width, 1);
  if (width < 12) return canvas;
  const glyphs = EDGE[glyphModeOf(encoding)];
  const { label, note, end, marks } = layOut(field, celebration);
  const at = elapsed ?? RUN_MS * 4;
  const going = elapsed === null ? 0 : stage(elapsed, celebrationDuration(celebration) - FADE_MS, FADE_MS);
  const light = (value: number) => lerp(value, LIGHT.ghost, going);
  const head = lerp(end, width + 24, at / (RUN_MS * 1.25));
  for (let x = 0; x < width; x += 1) {
    if (x > head) break;
    const flash = x < end ? 0 : decay(head - x, 5);
    const glyph = x === 0 ? glyphs.left : x === width - 1 ? glyphs.right : flash > 0.4 ? glyphs.heavy : glyphs.line;
    canvas.set(x, 0, glyph, light(lerp(LIGHT.rest, LIGHT.hot, flash)), "accent");
  }
  canvas.text(PAGE_WORDS - 1, 0, ` ${label}`, light(lerp(LIGHT.rest, LIGHT.hot, decay(at, 160))), "accent", true);
  canvas.text(PAGE_WORDS + sacredTextWidth(label), 0, `${note} `, light(LIGHT.rest), "text");
  for (const mark of marks) {
    const since = at - strikeAt(mark.x, field, end);
    if (since < 0) continue;
    const flash = decay(since, 120);
    canvas.text(mark.x - 1, 0, " ", 0);
    canvas.text(mark.x + 1, 0, " ", 0);
    const glyph = mark.glyph ?? (mark.lit ? glyphs.lit : glyphs.unlit);
    canvas.set(mark.x, 0, glyph, light(mark.lit ? lerp(LIGHT.rest, LIGHT.hot, flash) : LIGHT.rest), mark.lit ? "accent" : "muted", mark.lit);
  }
  return canvas;
}

// --- embers -------------------------------------------------------------------

/** Embers in the air, shared among the marks that throw them. */
const EMBERS = 170;
/** How far to either side of straight up a spark may leave, in radians. */
const SPREAD = 1.15;
/** Dots per second a spark leaves with, and how quickly the air slows it. */
const SPEED = { least: 50, most: 190 } as const;
const DRAG = 4.6;
/** Dots per second an ember rises by itself. */
const RISE = 15;
const DIMMEST = 0.2;

/** Samples across and down for a dot, which is square: half a cell wide and a quarter of one high. */
const scaleOf = (encoding: CellEncoding) => ({ x: CELL_SAMPLES[encoding].x / 2, y: CELL_SAMPLES[encoding].y / 4 });

function light(grid: SampleGrid, x: number, y: number, value: number): void {
  const column = Math.floor(x);
  const row = Math.floor(y);
  if (value < DIMMEST || column < 0 || row < 0 || column >= grid.width || row >= grid.height) return;
  const index = (row * grid.width) + column;
  grid.data[index] = Math.max(grid.data[index]!, clamp01(value));
}

/** Sparks struck from column `x` (in dots) at the foot of the grid, `since` milliseconds ago. */
function throwSparks(grid: SampleGrid, encoding: CellEncoding, x: number, since: number, count: number, seed: number): void {
  const scale = scaleOf(encoding);
  for (let index = 0; index < count; index += 1) {
    const at = since - (speckle(index, seed, 1) * 110);
    const life = lerp(0.45, 1, speckle(index, seed, 2)) * EMBER_MS;
    if (at < 0 || at >= life) continue;
    const angle = (speckle(index, seed, 3) - 0.5) * 2 * SPREAD;
    const speed = lerp(SPEED.least, SPEED.most, speckle(index, seed, 4) ** 1.6);
    const place = (time: number) => {
      const t = Math.max(0, time) / 1_000;
      const thrown = (speed / DRAG) * (1 - Math.exp(-DRAG * t));
      const sway = Math.sin((t * 7) + (index * 2.4)) * t * 6;
      return [(x + (Math.sin(angle) * thrown) + sway) * scale.x, grid.height - 1 - (((Math.cos(angle) * thrown) + (RISE * t)) * scale.y)] as const;
    };
    const flicker = 0.82 + (0.18 * speckle(index, Math.floor(at / 70), seed));
    const glow = lerp(LIGHT.hot, DIMMEST, (at / life) ** 1.4) * flicker;
    light(grid, ...place(at), glow);
    // A fast spark is a streak: the eye keeps where it has just been.
    if (at < 260) light(grid, ...place(at - 16), glow * 0.7);
    if (at < 140) light(grid, ...place(at - 32), glow * 0.45);
  }
}

// --- finale -------------------------------------------------------------------

/** The mark is this tall at most, and stays away where it would be smaller than it can be read. */
const MARK_ROWS = { least: 6, most: 13 } as const;

const markRows = (sky: number) => Math.min(MARK_ROWS.most, sky - 3);

/** Whether the embers have the room, and the page the colours, to gather into the mark. */
export function hasFinale({ sky, colorMode }: SparkField, { finale }: Celebration): boolean {
  return finale === true && colorMode === "truecolor" && markRows(sky) >= MARK_ROWS.least;
}

export interface CellBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const within = (box: CellBox, column: number, row: number) => (
  column >= box.x && column < box.x + box.width && row >= box.y && row < box.y + box.height
);

/** Where the mark comes together in the sky, in cells. */
export function finaleBox({ width, sky, encoding }: SparkField): CellBox {
  const plan = planMark(markRows(sky), encoding);
  return {
    x: Math.floor((width - plan.width) / 2),
    y: Math.max(1, Math.floor((sky - plan.height) * 0.45)),
    width: plan.width,
    height: plan.height,
  };
}

/** How far the page has stepped back for the mark, 0 to 1. Always 0 for a celebration without one. */
export function finaleShade(field: SparkField, celebration: Celebration, elapsed: number | null): number {
  if (elapsed === null || !hasFinale(field, celebration)) return 0;
  return easeOut(stage(elapsed, 120, 420)) * (1 - easeInOut(stage(elapsed, RELEASE_AT, FINALE_MS - RELEASE_AT)));
}

/** Embers fly from all along the edge to their places in the mark, hold it, and drift off. */
function gatherMark(grid: SampleGrid, field: SparkField, elapsed: number): void {
  const raster = planRaster(planMark(markRows(field.sky), field.encoding));
  const samples = CELL_SAMPLES[field.encoding];
  const box = finaleBox(field);
  const [left, top] = [box.x * samples.x, box.y * samples.y];
  const glint = lerp(-0.2, 1.2, stage(elapsed, GATHER_MS, RELEASE_AT - GATHER_MS));
  for (let y = 0; y < raster.height; y += 1) {
    for (let x = 0; x < raster.width; x += 1) {
      if (raster.forms[(y * raster.width) + x] === 0) continue;
      const own = speckle(x, y, 5);
      const flight = easeInOut(stage(elapsed, 60 + (own * 260), GATHER_MS - 320));
      if (flight <= 0) continue;
      const release = stage(elapsed, RELEASE_AT + (speckle(x, y, 6) * 260), FINALE_MS - RELEASE_AT - 260);
      const from = speckle(x, y, 7) * grid.width;
      const curl = Math.sin(flight * Math.PI) * (own - 0.5) * grid.width * 0.16;
      const band = Math.exp(-((((x + (y * 0.5)) / (raster.width + (raster.height * 0.5))) - glint) ** 2) / 0.006);
      const resting = lerp(0.88, 0.62, y / raster.height);
      light(
        grid,
        lerp(from, left + x, flight) + curl,
        lerp(grid.height - 1, top + y, flight) - (release * samples.y * lerp(1, 5, own)),
        (flight < 1 ? lerp(0.55, resting, flight) : lerp(resting, LIGHT.hot, band * 0.9)) * (1 - release),
      );
    }
  }
}

/**
 * A spark in ASCII is a point. The letters that draw the edges of the mark would
 * read as words out among the words of the page.
 */
function asciiSpark(grid: SampleGrid, column: number, row: number, value: number): string {
  if (value > 0.8) return "*";
  const samples = CELL_SAMPLES.ascii;
  const lit = (y: number) => {
    const from = (((row * samples.y) + y) * grid.width) + (column * samples.x);
    return grid.data.subarray(from, from + samples.x).some((sample) => sample > 0);
  };
  return lit(0) ? (lit(1) ? ":" : "'") : ".";
}

/** The page above the frame: what the marks threw up, or the mark they gathered into. Empty with motion off. */
export function celebrationSky(field: SparkField, celebration: Celebration, elapsed: number | null): Frame {
  const { width, sky, encoding, colorMode } = field;
  const canvas = new FrameCanvas(width, Math.max(0, sky));
  if (elapsed === null || sky <= 0 || width < 12) return canvas;
  const samples = CELL_SAMPLES[encoding];
  const grid = createGrid(width * samples.x, sky * samples.y);
  const box = hasFinale(field, celebration) ? finaleBox(field) : null;
  if (box) gatherMark(grid, field, elapsed);
  else {
    const { end, marks } = layOut(field, celebration);
    const thrown = marks.filter((mark) => mark.lit && !mark.old);
    const each = Math.max(8, Math.min(44, Math.round(EMBERS / Math.max(1, thrown.length))));
    thrown.forEach((mark, index) => throwSparks(grid, encoding, (mark.x * 2) + 1, elapsed - strikeAt(mark.x, field, end), each, index));
  }
  const cells = encodeCells(grid, encoding, hasTone(colorMode));
  for (let index = 0; index < cells.glyphs.length; index += 1) {
    const value = cells.light[index]!;
    if (value <= 0) continue;
    const [column, row] = [index % cells.width, Math.floor(index / cells.width)];
    const spark = encoding === "ascii" && !(box && within(box, column, row));
    canvas.set(column, row, spark ? asciiSpark(grid, column, row, value) : cells.glyphs[index]!, value);
  }
  return canvas;
}
