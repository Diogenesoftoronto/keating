/**
 * Pages of code too small to read, drawn from the real lines: what a film is
 * about to open. Its title card shows them, and so does anything that offers the
 * film before it plays.
 */
import type { CodeExplainerSpec, CodeExplainerWindow } from "../../packages/learner-contracts/src/code-explainer.js";
import { windowRows } from "./pane.js";
import { round } from "./text.js";
import { TOKEN_COLOURS } from "./theme.js";

/** The page, in the units its marks are drawn in. */
export const SHEET = { width: 464, rows: 32, rowHeight: 15 } as const;
const COLUMNS = 72;
const COLUMN_WIDTH = 6.2;
const MARK = 7;

export interface CodeSheet {
  path: string;
  /** How many lines the film shows of it, which can be more than fit on the page. */
  lines: number;
  /** One path for each colour of code. */
  marks: Array<{ colour: string; d: string }>;
}

const linesOf = (window: CodeExplainerWindow): number => window.endLine - window.startLine + 1;

/** The fullest windows of code an explainer shows, one per file, ending with the fullest. */
function fullestWindows(spec: CodeExplainerSpec, count: number): CodeExplainerWindow[] {
  const windows = spec.scenes.flatMap(({ layout }): CodeExplainerWindow[] => layout.type === "code" ? [layout] : layout.type === "split" ? [layout.code]
    : layout.type === "diff" ? layout.after ? [layout.after] : [{ ...layout.before!, revision: "before" }] : []);
  return windows.sort((left, right) => linesOf(right) - linesOf(left))
    .filter((window, index, all) => all.findIndex((other) => other.path === window.path) === index).slice(0, count).reverse();
}

/** The files a film opens with, the one with the most to see last, which is the one on top. */
export function openingSheets(spec: CodeExplainerSpec, count = 3): CodeSheet[] {
  return fullestWindows(spec, count).map((window) => {
    const shapes = new Map<string, string>();
    windowRows(spec.files, window).slice(0, SHEET.rows).forEach((row, line) => {
      let column = 0;
      for (const token of row.tokens) {
        for (const part of token.text.replace(/\t/g, "  ").split(/(\s+)/)) {
          if (part.trim() && column < COLUMNS) {
            const colour = TOKEN_COLOURS[token.kind ?? ""] ?? "#dcefe0";
            const width = Math.min(part.length, COLUMNS - column) * COLUMN_WIDTH - 2;
            shapes.set(colour, `${shapes.get(colour) ?? ""}M${round(column * COLUMN_WIDTH, 1)} ${line * SHEET.rowHeight}h${round(width, 1)}v${MARK}h${round(-width, 1)}z`);
          }
          column += part.length;
        }
      }
    });
    return { path: window.path, lines: linesOf(window), marks: [...shapes].map(([colour, d]) => ({ colour, d })) };
  });
}
