/**
 * Scanline rasteriser for the brand geometry. It turns contours into coverage
 * on a grid of samples; `cells.ts` then packs samples into terminal cells.
 * Pure arithmetic on typed arrays, so every logo size and animation frame can
 * be produced (and tested) without a renderer.
 */
import { LETTER_LINES, logoArtwork, type Contour, type LogoArtwork, type LogoVariant } from "./shape.js";

/** Row-major grid of samples, each a light value: 0 is unlit, 1 over-driven. */
export interface SampleGrid {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

export function createGrid(width: number, height: number): SampleGrid {
  const safeWidth = Math.max(0, Math.floor(width));
  const safeHeight = Math.max(0, Math.floor(height));
  return { width: safeWidth, height: safeHeight, data: new Float32Array(safeWidth * safeHeight) };
}

/** Sub-scanlines per sample row; four is enough once a glyph thresholds the result. */
const SUBSCANS = 4;

/**
 * Walk the even-odd coverage of `contours` (already in grid coordinates) one
 * row at a time. `visit` receives a scratch row of coverage in [0, 1] for each
 * row the contours touch; it must not keep the array.
 */
export function scanContours(
  contours: readonly Contour[],
  width: number,
  height: number,
  visit: (y: number, coverage: Float32Array) => void,
): void {
  if (width <= 0 || height <= 0) return;
  const edges: number[] = [];
  let top = Infinity;
  let bottom = -Infinity;
  for (const contour of contours) {
    for (let index = 0; index < contour.length; index += 1) {
      const [x0, y0] = contour[index]!;
      const [x1, y1] = contour[(index + 1) % contour.length]!;
      if (y0 === y1) continue;
      edges.push(x0, y0, x1, y1);
      top = Math.min(top, y0, y1);
      bottom = Math.max(bottom, y0, y1);
    }
  }
  if (edges.length === 0) return;
  const firstRow = Math.max(0, Math.floor(top));
  const lastRow = Math.min(height - 1, Math.ceil(bottom) - 1);
  const row = new Float32Array(width);
  const crossings: number[] = [];
  const weight = 1 / SUBSCANS;
  for (let y = firstRow; y <= lastRow; y += 1) {
    row.fill(0);
    let touched = false;
    for (let sub = 0; sub < SUBSCANS; sub += 1) {
      const scanY = y + ((sub + 0.5) / SUBSCANS);
      crossings.length = 0;
      for (let edge = 0; edge < edges.length; edge += 4) {
        const y0 = edges[edge + 1]!;
        const y1 = edges[edge + 3]!;
        if ((y0 <= scanY) === (y1 <= scanY)) continue;
        const x0 = edges[edge]!;
        crossings.push(x0 + (((scanY - y0) * (edges[edge + 2]! - x0)) / (y1 - y0)));
      }
      if (crossings.length < 2) continue;
      crossings.sort((left, right) => left - right);
      for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
        const from = Math.max(0, crossings[pair]!);
        const to = Math.min(width, crossings[pair + 1]!);
        if (to <= from) continue;
        touched = true;
        const firstCell = Math.floor(from);
        const lastCell = Math.min(width - 1, Math.floor(to));
        for (let cell = firstCell; cell <= lastCell; cell += 1) {
          const overlap = Math.min(to, cell + 1) - Math.max(from, cell);
          if (overlap > 0) row[cell] = row[cell]! + (overlap * weight);
        }
      }
    }
    if (touched) visit(y, row);
  }
}

/**
 * Map the artwork's forms onto a grid that its bounds fill exactly. The letters
 * are set as a word: every one takes the whole number of samples nearest to its
 * width and height, which keeps their stems equally thick, and a blank sample
 * parts it from the next. They are placed from the right, because the paper
 * that can give way is on their left.
 */
export function fitForms({ forms, markForms, bounds }: LogoArtwork, width: number, height: number): readonly Contour[][] {
  const across = (x: number) => (x - bounds.x) * (width / bounds.width);
  const down = (y: number) => (y - bounds.y) * (height / bounds.height);
  const fitted = forms.map(({ contours }) => contours.map((contour) => contour.map(([x, y]) => [across(x), down(y)] as const)));
  const top = Math.round(down(LETTER_LINES.top));
  const rows = Math.max(1, Math.round(down(LETTER_LINES.foot) - down(LETTER_LINES.top)));
  const stretch = rows / (down(LETTER_LINES.foot) - down(LETTER_LINES.top));
  // Where the letter to the right begins: on the grid, and before it was moved there.
  let next = { start: Infinity, left: Infinity };
  for (let form = forms.length - 1; form >= markForms; form -= 1) {
    const columns = fitted[form]!.flat().map(([x]) => x);
    const left = Math.min(...columns);
    const right = Math.max(...columns);
    const samples = Math.max(1, Math.round(right - left));
    // A letter whose foot reaches under its neighbour, as A does under T, may go on doing so.
    const gap = next.left < right ? Math.round(next.left - right) : 1;
    const start = Math.min(Math.round(right), next.start - gap) - samples;
    fitted[form] = fitted[form]!.map((contour) => contour.map(([x, y]) => [
      start + (((x - left) / (right - left)) * samples),
      top + ((y - down(LETTER_LINES.top)) * stretch),
    ] as const));
    next = { start, left };
  }
  return fitted;
}

/** A logo variant sampled at one size. */
export interface LogoRaster {
  readonly width: number;
  readonly height: number;
  /** Which form inks each sample, row-major: 0 for paper, else 1 + the form's index in the artwork. */
  readonly forms: Uint8Array;
}

const rasterCache = new Map<string, LogoRaster>();
const RASTER_CACHE_LIMIT = 24;

/**
 * Sample a logo variant on a `width` x `height` grid. A sample is inked when a
 * form covers at least half of it. Results are cached: the same few sizes are
 * asked for on every repaint and animation frame.
 */
export function rasterizeLogo(variant: LogoVariant, width: number, height: number): LogoRaster {
  const safeWidth = Math.max(0, Math.floor(width));
  const safeHeight = Math.max(0, Math.floor(height));
  const key = `${variant}:${safeWidth}x${safeHeight}`;
  const cached = rasterCache.get(key);
  if (cached) return cached;
  const forms = new Uint8Array(safeWidth * safeHeight);
  fitForms(logoArtwork(variant), safeWidth, safeHeight).forEach((contours, form) => {
    scanContours(contours, safeWidth, safeHeight, (y, coverage) => {
      for (let x = 0; x < safeWidth; x += 1) {
        if (coverage[x]! >= 0.5) forms[(y * safeWidth) + x] = form + 1;
      }
    });
  });
  const raster: LogoRaster = { width: safeWidth, height: safeHeight, forms };
  if (rasterCache.size >= RASTER_CACHE_LIMIT) rasterCache.delete(rasterCache.keys().next().value!);
  rasterCache.set(key, raster);
  return raster;
}
