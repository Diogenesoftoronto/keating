/**
 * Which logo to draw in a given box, and how. A `LogoPlan` names the variant,
 * its size in cells and how the wordmark is set; `drawLogo` turns a plan and
 * some light into cells. Every size comes from `shape.ts`, so the home screen,
 * the side panel and the tour cannot drift apart.
 */
import type { TerminalColorMode, TerminalGlyphMode } from "../design-contract.js";
import { FrameCanvas, LIGHT, type Frame } from "../motion/frame.js";
import { lerp } from "../motion/curve.js";
import { CELL_ASPECT, CELL_SAMPLES, encodeCells, type CellEncoding } from "./cells.js";
import { createGrid, rasterizeLogo, type LogoRaster, type SampleGrid } from "./raster.js";
import { LOCKUP_HEIGHT, LOCKUP_WIDTH, logoArtwork, logoAspect, type LogoArtwork, type LogoVariant } from "./shape.js";

const ENCODING_OVERRIDES: Readonly<Record<string, CellEncoding>> = {
  braille: "braille",
  quadrant: "quadrant",
  half: "half",
  ascii: "ascii",
};

/**
 * Pick the densest encoding the terminal can be trusted to draw. Braille is
 * the default; the Linux console font has block halves but no Braille, and
 * `KEATING_LOGO_STYLE` (braille, quadrant, half, ascii) overrides the guess
 * for fonts this cannot detect. ASCII mode always wins.
 */
export function logoEncoding(
  glyphMode: TerminalGlyphMode,
  env: Readonly<Record<string, string | undefined>> = process.env,
): CellEncoding {
  if (glyphMode === "ascii") return "ascii";
  const override = ENCODING_OVERRIDES[env.KEATING_LOGO_STYLE?.toLowerCase() ?? ""];
  if (override) return override;
  return env.TERM?.toLowerCase() === "linux" ? "half" : "braille";
}

/**
 * How KEATING is set inside a lockup: rasterised from the letter outlines when
 * they are tall enough to read, otherwise typed in the gap between the arms.
 */
export type WordmarkSetting = "raster" | "type" | "none";

export interface LogoPlan {
  /** `label` is one line of type for boxes too small for any drawing. */
  readonly kind: "lockup" | "mark" | "wordmark" | "label";
  readonly encoding: CellEncoding;
  /** Size in cells. */
  readonly width: number;
  readonly height: number;
  readonly wordmark: WordmarkSetting;
}

/** Cap height in samples below which rasterised letters stop reading as letters. */
const RASTER_WORDMARK_MIN_SAMPLES = 7;
const LETTER_HEIGHT = 120;
const WORDMARK_BOX = { left: 894, right: 1636, top: 357, bottom: 479 } as const;
const SPACED_WORDMARK = "K E A T I N G";
const TIGHT_WORDMARK = "KEATING";

/** Largest size, in cells, with the variant's proportions that fits the box. */
function fitCells(variant: LogoVariant, maxWidth: number, maxHeight: number): { width: number; height: number } {
  // A cell is half as wide as it is tall, so a shape of aspect A spans W x W / (2A) cells.
  const cellsPerRow = logoAspect(variant) / CELL_ASPECT;
  const width = Math.max(0, Math.min(Math.floor(maxWidth), Math.floor(maxHeight * cellsPerRow)));
  return { width, height: Math.max(1, Math.min(Math.floor(maxHeight), Math.round(width / cellsPerRow))) };
}

/** One-line brand label for boxes with no room to draw. */
export function keatingLabel(glyphMode: TerminalGlyphMode): string {
  return glyphMode === "ascii" ? "KEATING" : "◆ KEATING";
}

const glyphModeOf = (encoding: CellEncoding): TerminalGlyphMode => encoding === "ascii" ? "ascii" : "unicode";

/**
 * Choose the richest treatment that fits `maxWidth` x `maxHeight` cells
 * without clipping: the full lockup, then the letters alone (short, wide
 * boxes), then the monogram (narrow boxes), then a one-line label.
 */
export function planLogo(maxWidth: number, maxHeight: number, encoding: CellEncoding): LogoPlan {
  const samples = CELL_SAMPLES[encoding];
  const fine = encoding === "braille";
  const lockup = fitCells("lockup", Math.min(maxWidth, 80), maxHeight);
  if (lockup.width >= (fine ? 34 : 48)) {
    const capSamples = (LETTER_HEIGHT / LOCKUP_HEIGHT) * lockup.height * samples.y;
    const boxCells = Math.floor(((WORDMARK_BOX.right - WORDMARK_BOX.left) / LOCKUP_WIDTH) * lockup.width);
    const wordmark: WordmarkSetting = capSamples >= RASTER_WORDMARK_MIN_SAMPLES
      ? "raster"
      : boxCells >= TIGHT_WORDMARK.length ? "type" : "none";
    return { kind: "lockup", encoding, ...lockup, wordmark };
  }
  // Letters need about three Braille rows (five block rows) to stay legible.
  const wordmark = fitCells("wordmark", Math.min(maxWidth, fine ? 56 : 72), Math.min(maxHeight, fine ? 5 : 7));
  if (wordmark.height >= (fine ? 3 : 5) && wordmark.width >= (fine ? 32 : 50)) {
    return { kind: "wordmark", encoding, ...wordmark, wordmark: "raster" };
  }
  const mark = fitCells("mark", Math.min(maxWidth, 24), Math.min(maxHeight, 12));
  if (mark.height >= (fine ? 5 : 7)) return { kind: "mark", encoding, ...mark, wordmark: "none" };
  const label = keatingLabel(glyphModeOf(encoding));
  return { kind: "label", encoding, width: Math.min(Math.max(0, Math.floor(maxWidth)), label.length), height: 1, wordmark: "type" };
}

/** The monogram at a fixed number of rows, for the side panel and the tour. */
export function planMark(rows: number, encoding: CellEncoding): LogoPlan {
  return { kind: "mark", encoding, ...fitCells("mark", rows * 2, rows), wordmark: "none" };
}

/** The plan's variant sampled at the plan's size. */
export function planRaster(plan: LogoPlan): LogoRaster {
  const samples = CELL_SAMPLES[plan.encoding];
  return rasterizeLogo(plan.kind === "label" ? "wordmark" : plan.kind, plan.width * samples.x, plan.height * samples.y);
}

export function planArtwork(plan: LogoPlan): LogoArtwork {
  return logoArtwork(plan.kind === "label" ? "wordmark" : plan.kind);
}

export function hasTone(colorMode: TerminalColorMode): boolean {
  return colorMode !== "none";
}

/**
 * Light of the mark at rest: lit from above, a little deeper towards the foot.
 * Only truecolour can carry the gradient; elsewhere it would band.
 */
export function restingLight(row: number, rows: number, colorMode: TerminalColorMode): number {
  if (colorMode !== "truecolor" || rows <= 1) return LIGHT.rest;
  return lerp(0.86, 0.6, row / (rows - 1));
}

/**
 * Fill a grid the size of the plan by asking `light` about every inked sample.
 * `form` is 1-based as in `LogoRaster.forms`. Letters that are typed rather
 * than drawn are skipped.
 */
export function lightLogo(plan: LogoPlan, light: (x: number, y: number, form: number) => number): SampleGrid {
  const raster = planRaster(plan);
  const grid = createGrid(raster.width, raster.height);
  const { markForms } = planArtwork(plan);
  const drawnForms = plan.kind === "lockup" && plan.wordmark !== "raster" ? markForms : Infinity;
  for (let y = 0; y < raster.height; y += 1) {
    for (let x = 0; x < raster.width; x += 1) {
      const index = (y * raster.width) + x;
      const form = raster.forms[index]!;
      if (form > 0 && form <= drawnForms) grid.data[index] = light(x, y, form);
    }
  }
  return grid;
}

export interface TypesetWordmark {
  /** Cell position relative to the logo's top-left corner. */
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

/** Where typed letters sit in a lockup whose wordmark is too small to rasterise. */
export function typesetWordmark(plan: LogoPlan): TypesetWordmark | null {
  if (plan.kind !== "lockup" || plan.wordmark !== "type") return null;
  const left = (WORDMARK_BOX.left / LOCKUP_WIDTH) * plan.width;
  const right = (WORDMARK_BOX.right / LOCKUP_WIDTH) * plan.width;
  const text = right - left >= SPACED_WORDMARK.length ? SPACED_WORDMARK : TIGHT_WORDMARK;
  const middle = (((WORDMARK_BOX.top + WORDMARK_BOX.bottom) / 2) / LOCKUP_HEIGHT) * plan.height;
  return {
    x: Math.max(0, Math.min(plan.width - text.length, Math.round(((left + right) / 2) - (text.length / 2)))),
    y: Math.max(0, Math.min(plan.height - 1, Math.floor(middle))),
    text,
  };
}

/** Cells of the background a lit cell spills onto, and how far. */
const SPILL_COLUMNS = 5;
const SPILL_ROWS = 2;

/**
 * Lay a light grid into `canvas` with its top-left cell at (`x`, `y`). `spill`
 * scales the light the ink throws on the screen around it; only truecolour
 * shows it.
 */
export function drawLight(
  canvas: FrameCanvas,
  grid: SampleGrid,
  encoding: CellEncoding,
  colorMode: TerminalColorMode,
  x: number,
  y: number,
  spill = 0,
): void {
  const cells = encodeCells(grid, encoding, hasTone(colorMode));
  for (let row = 0; row < cells.height; row += 1) {
    for (let column = 0; column < cells.width; column += 1) {
      const index = (row * cells.width) + column;
      if (cells.light[index]! > 0) canvas.set(x + column, y + row, cells.glyphs[index]!, cells.light[index]!);
    }
  }
  if (spill <= 0 || colorMode !== "truecolor") return;
  // A box blur per axis is enough at this size: the eye only needs a falloff.
  const across = new Float32Array(canvas.width * cells.height);
  for (let row = 0; row < cells.height; row += 1) {
    for (let column = 0; column < canvas.width; column += 1) {
      let sum = 0;
      for (let reach = -SPILL_COLUMNS; reach <= SPILL_COLUMNS; reach += 1) {
        const source = column - x + reach;
        if (source < 0 || source >= cells.width) continue;
        sum += cells.light[(row * cells.width) + source]! * (1 - (Math.abs(reach) / (SPILL_COLUMNS + 1)));
      }
      across[(row * canvas.width) + column] = sum / (SPILL_COLUMNS + 1);
    }
  }
  for (let row = -SPILL_ROWS; row < cells.height + SPILL_ROWS; row += 1) {
    for (let column = 0; column < canvas.width; column += 1) {
      let sum = 0;
      for (let reach = -SPILL_ROWS; reach <= SPILL_ROWS; reach += 1) {
        const source = row + reach;
        if (source < 0 || source >= cells.height) continue;
        sum += across[(source * canvas.width) + column]! * (1 - (Math.abs(reach) / (SPILL_ROWS + 1)));
      }
      canvas.spill(column, y + row, (sum / (SPILL_ROWS + 1)) * spill);
    }
  }
}

/** Type whatever part of the brand the plan sets in type; `light` is asked per character. */
export function drawType(canvas: FrameCanvas, plan: LogoPlan, x: number, y: number, light: (index: number) => number): void {
  const type = plan.kind === "label"
    ? { x: 0, y: 0, text: keatingLabel(glyphModeOf(plan.encoding)).slice(0, plan.width) }
    : typesetWordmark(plan);
  if (!type) return;
  Array.from(type.text).forEach((glyph, index) => {
    const value = light(index);
    if (glyph !== " " && value > 0) canvas.set(x + type.x + index, y + type.y, glyph, value, "accent", true);
  });
}

/** How strongly the resting mark lights the screen around it. */
export const RESTING_SPILL = 0.55;

/** The plan at rest, centred in a field of `width` x `height` cells: where every animation of it ends. */
export function logoFrame(plan: LogoPlan, colorMode: TerminalColorMode, width = plan.width, height = plan.height): Frame {
  const canvas = new FrameCanvas(width, height);
  const x = Math.floor((width - plan.width) / 2);
  const y = Math.floor((height - plan.height) / 2);
  if (plan.kind !== "label") {
    const rows = planRaster(plan).height;
    drawLight(canvas, lightLogo(plan, (_, row) => restingLight(row, rows, colorMode)), plan.encoding, colorMode, x, y, RESTING_SPILL);
  }
  drawType(canvas, plan, x, y, () => LIGHT.bright);
  return canvas;
}

/**
 * The header's mark. One row holds four dots, too few to rasterise a K, so
 * this single size is set by hand: a stem and the two arms meeting it.
 */
export function headerMark(glyphMode: TerminalGlyphMode): string {
  return glyphMode === "ascii" ? "K" : "⡇⢎";
}
