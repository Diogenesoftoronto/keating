/**
 * The mark beside lines that do not all fit. Only the thumb is drawn, never a
 * track, so where everything is in view there is nothing to see.
 */
import type { OptimizedBuffer } from "@opentui/core";
import type { TuiTheme } from "./host/theme.js";
import type { TuiColorRole } from "./palette.js";

const GLYPH = { unicode: "▐", ascii: "|" } as const;

export interface ScrolledLines {
  /** Index of the first line in view. */
  readonly first: number;
  /** How many are in view. */
  readonly visible: number;
  readonly total: number;
}

/** The rows the thumb covers, counted from the first in view; null when every line is. */
export function scrollThumb({ first, visible, total }: ScrolledLines): { readonly top: number; readonly rows: number } | null {
  if (total <= visible) return null;
  const rows = Math.max(1, Math.round((visible / total) * visible));
  return { top: Math.round((first / (total - visible)) * (visible - rows)), rows };
}

/** Draw the thumb in column `x`, with the first line in view at `y`. It brings the page's ground, so that a band ends in one line beside it. */
export function paintThumb(buffer: OptimizedBuffer, theme: TuiTheme, x: number, y: number, lines: ScrolledLines, ink: TuiColorRole = "border"): void {
  const thumb = scrollThumb(lines);
  if (!thumb) return;
  const { fg, attributes } = theme.type(ink);
  const surface = theme.ground("surface");
  const glyph = GLYPH[theme.profile.design.glyphMode];
  for (let row = 0; row < thumb.rows; row += 1) buffer.drawText(glyph, x, y + thumb.top + row, fg, surface, attributes);
}
