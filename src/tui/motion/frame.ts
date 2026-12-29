/**
 * A picture in terminal cells. Everything the TUI draws or animates (the mark,
 * the activity signal, a celebration) is a pure function that returns a
 * `Frame`; `paint.ts` is the only place light becomes colour. Keeping the two
 * apart is what lets an animation be tested as data.
 */

/** Theme colours a frame can ask for. */
export const INKS = ["accent", "text", "muted", "focus", "warning", "danger"] as const;
export type Ink = (typeof INKS)[number];

/**
 * Named points on the light scale, 0 (unlit) to 1 (over-driven). `rest` is an
 * ink at its own colour. Below it the ink sinks into the surface; above it the
 * ink burns towards white on a dark screen and towards black on paper.
 */
export const LIGHT = { ghost: 0.22, dim: 0.45, rest: 0.75, bright: 0.88, hot: 1 } as const;

const SPACE = 32;
/** A cell drawn empty on purpose: it covers what lies underneath, where a space lets it through. */
export const BLANK = 0xa0;

export interface Frame {
  readonly width: number;
  readonly height: number;
  /** One single-width code point per cell, row-major; a space is an empty cell. */
  readonly glyphs: Uint32Array;
  /** Light of each glyph, 0 to 255. */
  readonly light: Uint8Array;
  /** Light spilt on each cell's background, 0 to 255. */
  readonly glow: Uint8Array;
  /** Index into `INKS` for each cell. */
  readonly ink: Uint8Array;
  readonly bold: Uint8Array;
}

function toByte(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 255);
}

/** Mutable frame that generators draw into. Writes outside it are dropped, so callers may overscan. */
export class FrameCanvas implements Frame {
  readonly width: number;
  readonly height: number;
  readonly glyphs: Uint32Array;
  readonly light: Uint8Array;
  readonly glow: Uint8Array;
  readonly ink: Uint8Array;
  readonly bold: Uint8Array;

  constructor(width: number, height: number) {
    this.width = Math.max(0, Math.floor(width));
    this.height = Math.max(0, Math.floor(height));
    const cells = this.width * this.height;
    this.glyphs = new Uint32Array(cells).fill(SPACE);
    this.light = new Uint8Array(cells);
    this.glow = new Uint8Array(cells);
    this.ink = new Uint8Array(cells);
    this.bold = new Uint8Array(cells);
  }

  private index(x: number, y: number): number {
    return x < 0 || y < 0 || x >= this.width || y >= this.height ? -1 : (y * this.width) + x;
  }

  set(x: number, y: number, glyph: string | number, light: number = LIGHT.rest, ink: Ink = "accent", bold = false): void {
    const index = this.index(x, y);
    if (index < 0) return;
    this.glyphs[index] = typeof glyph === "number" ? glyph : glyph.codePointAt(0) ?? SPACE;
    this.light[index] = toByte(light);
    this.ink[index] = INKS.indexOf(ink);
    this.bold[index] = bold ? 1 : 0;
  }

  /** Write single-width text left to right from (`x`, `y`). Its spaces cover what they lie on. */
  text(x: number, y: number, value: string, light: number = LIGHT.rest, ink: Ink = "accent", bold = false): void {
    let column = x;
    for (const glyph of value) {
      this.set(column, y, glyph === " " ? BLANK : glyph, light, ink, bold);
      column += 1;
    }
  }

  /** Spill light on a cell's background; overlapping spills keep the stronger one. */
  spill(x: number, y: number, amount: number): void {
    const index = this.index(x, y);
    if (index >= 0) this.glow[index] = Math.max(this.glow[index]!, toByte(amount));
  }
}

/** The frame's characters, one string per row: what a test or a colourless log sees. */
export function frameLines(frame: Frame): string[] {
  return Array.from({ length: frame.height }, (_, y) => (
    String.fromCodePoint(...frame.glyphs.subarray(y * frame.width, (y + 1) * frame.width)).replaceAll("\u00a0", " ")
  ));
}

/** Light of the glyph at (`x`, `y`), 0 where the cell is empty. */
export function frameLight(frame: Frame, x: number, y: number): number {
  const index = (y * frame.width) + x;
  return frame.glyphs[index] === SPACE || frame.glyphs[index] === BLANK ? 0 : frame.light[index]! / 255;
}

/** Same picture, cell for cell. The painter uses it to skip repaints that would change nothing. */
export function sameFrame(left: Frame, right: Frame): boolean {
  if (left === right) return true;
  if (left.width !== right.width || left.height !== right.height) return false;
  for (let index = 0; index < left.glyphs.length; index += 1) {
    if (
      left.glyphs[index] !== right.glyphs[index]
      || left.light[index] !== right.light[index]
      || left.glow[index] !== right.glow[index]
      || left.ink[index] !== right.ink[index]
      || left.bold[index] !== right.bold[index]
    ) return false;
  }
  return true;
}
