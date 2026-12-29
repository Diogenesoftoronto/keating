/**
 * Cell encodings: how a grid of samples becomes terminal glyphs. Each encoding
 * names how many samples one cell holds, so a caller sizes its sample grid as
 * `cells * samples` and never thinks about glyph tables.
 */
import type { SampleGrid } from "./raster.js";

/**
 * braille:  2 x 4 dots per cell, the sharpest edge a text terminal can draw.
 * quadrant: 2 x 2 block quarters, solid where Braille reads as a dot matrix.
 * half:     1 x 2 block halves, for fonts without quadrant glyphs.
 * ascii:    2 x 2 samples set in the `8 d b P Y` alphabet of classic ASCII art.
 */
export type CellEncoding = "braille" | "quadrant" | "half" | "ascii";

export interface CellSamples {
  readonly x: number;
  readonly y: number;
}

export const CELL_SAMPLES: Readonly<Record<CellEncoding, CellSamples>> = {
  braille: { x: 2, y: 4 },
  quadrant: { x: 2, y: 2 },
  half: { x: 1, y: 2 },
  ascii: { x: 2, y: 2 },
};

/** Terminal cells are about twice as tall as wide. */
export const CELL_ASPECT = 0.5;

const codePoints = (glyphs: string): readonly number[] => Array.from(glyphs, (glyph) => glyph.codePointAt(0)!);

// Dot bits of U+2800..U+28FF, row by row, left column first.
const BRAILLE_BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80] as const;
const BRAILLE_BLANK = 0x2800;
const SPACE = 32;

// Indexed by bit mask: 1 top-left, 2 top-right, 4 bottom-left, 8 bottom-right.
const QUADRANTS = codePoints(" ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█");
const ASCII_EDGES = codePoints(" `'\".l/P.\\jYobd8");
// Indexed by bit mask: 1 top, 2 bottom.
const HALVES = codePoints(" ▀▄█");

/** Seven-bit fill for a wholly covered cell, dimmest first. A mark at rest is all 8s. */
const ASCII_FILL = codePoints(".:-=+oO8#");
const ASCII_REST = 7;
const ASCII_REST_LIGHT = 0.58;

/**
 * Ordered-dither thresholds. A terminal without colour cannot show light, so
 * there a dimmer sample is drawn by leaving more of its neighbours out.
 */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

/** Samples at least this bright are always inked, dithered or not. */
const SOLID = 0.7;

export interface CellGrid {
  readonly width: number;
  readonly height: number;
  /** One code point per cell, row-major. */
  readonly glyphs: Uint32Array;
  /** Mean light of the inked samples in each cell, 0 where nothing is inked. */
  readonly light: Float32Array;
}

/**
 * Pack a grid of light values into cells. Any sample above zero is inked and
 * its light carried to the cell. When `tonal` is false the light is dithered
 * into the shape instead, except in ASCII, whose fill characters already run
 * from light to dark. The grid is read in whole cells.
 */
export function encodeCells(grid: SampleGrid, encoding: CellEncoding, tonal = true): CellGrid {
  const samples = CELL_SAMPLES[encoding];
  const dither = !tonal && encoding !== "ascii";
  const width = Math.floor(grid.width / samples.x);
  const height = Math.floor(grid.height / samples.y);
  const glyphs = new Uint32Array(width * height).fill(SPACE);
  const light = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      let bits = 0;
      let lit = 0;
      let total = 0;
      for (let y = 0; y < samples.y; y += 1) {
        const sampleY = (row * samples.y) + y;
        for (let x = 0; x < samples.x; x += 1) {
          const sampleX = (column * samples.x) + x;
          const value = grid.data[(sampleY * grid.width) + sampleX]!;
          if (value <= 0) continue;
          if (dither && value < SOLID && value <= ((BAYER[((sampleY & 3) << 2) | (sampleX & 3)]! + 0.5) / 16) * SOLID) continue;
          lit += 1;
          total += value;
          const sample = (y * samples.x) + x;
          bits |= encoding === "braille" ? BRAILLE_BITS[sample]! : 1 << sample;
        }
      }
      if (lit === 0) continue;
      const mean = total / lit;
      const index = (row * width) + column;
      light[index] = mean;
      glyphs[index] = encoding === "braille" ? BRAILLE_BLANK + bits
        : encoding === "quadrant" ? QUADRANTS[bits]!
          : encoding === "half" ? HALVES[bits]!
            : bits === 15 ? asciiFill(mean) : ASCII_EDGES[bits]!;
    }
  }
  return { width, height, glyphs, light };
}

function asciiFill(light: number): number {
  return ASCII_FILL[light > 0.94 ? ASCII_REST + 1 : Math.min(ASCII_REST, Math.floor((light / ASCII_REST_LIGHT) * ASCII_REST))]!;
}
