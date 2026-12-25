/**
 * Rows of source for a code or diff pane: coloured, dedented, wrapped where the
 * pane ends, and placed at known heights so a highlight is only ever a move.
 */
import {
  codeExplainerSourceLines, findCodeExplainerFile, type CodeExplainerDiffLayout, type CodeExplainerFile, type CodeExplainerLineRange, type CodeExplainerWindow,
} from "../../packages/learner-contracts/src/code-explainer.js";
import { codeLines, type CodeLine } from "../code-highlight/index.js";
import { columnsOf, escapeHtml, revealHidden, splitCharacters } from "./text.js";

export interface SourceRow {
  /** Which side of a change the row is on. A context row is on both. */
  side: "context" | "removed" | "added";
  /** Line number in the current file, or in the old one for a removed row. */
  line: number;
  /** Line number in the old file, for rows of a diff that are in both. */
  oldLine?: number;
  tokens: CodeLine;
}

const TAB = 2;

/** Coloured lines of a window, with the indent they all share removed. */
export function windowRows(files: readonly CodeExplainerFile[], window: CodeExplainerWindow): SourceRow[] {
  const file = findCodeExplainerFile(files, window);
  if (!file) throw new Error(`${window.path} has no bundled lines ${window.startLine}-${window.endLine}.`);
  const first = file.startLine ?? 1;
  const lines = colouredLines(file).slice(window.startLine - first, window.endLine - first + 1);
  return lines.map((tokens, index) => ({ side: "context", line: window.startLine + index, tokens }));
}

function colouredLines(file: CodeExplainerFile): CodeLine[] {
  // An excerpt can open in the middle of a documentation comment, which only its first line gives away.
  const inside = (file.startLine ?? 1) > 1 && /^\s*\*(?:\s|\/|$)/.test(file.source);
  const lines = codeLines(inside ? `/*${file.source}` : file.source, file.language, file.path).slice(0, codeExplainerSourceLines(file.source).length);
  const [opening] = lines[0] ?? [];
  if (inside && opening) lines[0] = [{ ...opening, text: opening.text.slice(2) }, ...lines[0]!.slice(1)].filter((token) => token.text);
  return lines;
}

const textOf = (row: SourceRow): string => row.tokens.map((token) => token.text).join("");

/** Lines the two versions share, by the longest common subsequence. */
function matchLines(before: readonly string[], after: readonly string[]): Array<[number, number]> {
  const lengths = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let left = before.length - 1; left >= 0; left--) {
    for (let right = after.length - 1; right >= 0; right--) {
      lengths[left]![right] = before[left] === after[right] ? lengths[left + 1]![right + 1]! + 1 : Math.max(lengths[left + 1]![right]!, lengths[left]![right + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let left = 0, right = 0; left < before.length && right < after.length;) {
    if (before[left] === after[right]) pairs.push([left++, right++]);
    else if (lengths[left + 1]![right]! >= lengths[left]![right + 1]!) left++;
    else right++;
  }
  return pairs;
}

/** One list of rows for both versions, with what was removed above what replaced it. */
export function diffRows(files: readonly CodeExplainerFile[], layout: Pick<CodeExplainerDiffLayout, "before" | "after">): SourceRow[] {
  const before = layout.before ? windowRows(files, { ...layout.before, revision: "before" }) : [];
  const after = layout.after ? windowRows(files, layout.after) : [];
  const rows: SourceRow[] = [];
  let left = 0;
  let right = 0;
  for (const [oldIndex, newIndex] of [...matchLines(before.map(textOf), after.map(textOf)), [before.length, after.length] as const]) {
    for (; left < oldIndex; left++) rows.push({ ...before[left]!, side: "removed" });
    for (; right < newIndex; right++) rows.push({ ...after[right]!, side: "added" });
    if (left < before.length && right < after.length) rows.push({ ...after[right++]!, oldLine: before[left++]!.line });
  }
  return rows;
}

interface Cell { text: string; columns: number; kind?: string }

/** The characters of a row, with tabs opened out and anything invisible made visible. */
function cellsOf(row: SourceRow): Cell[] {
  const cells: Cell[] = [];
  let column = 0;
  for (const token of row.tokens) {
    for (const character of splitCharacters(revealHidden(token.text))) {
      const columns = character === "\t" ? TAB - column % TAB : columnsOf(character);
      if (character === "\t") for (let index = 0; index < columns; index++) cells.push({ text: " ", columns: 1 });
      else cells.push({ text: character, columns, kind: token.kind });
      column += columns;
    }
  }
  while (cells.at(-1)?.text === " ") cells.pop();
  return cells;
}

const indentOf = (cells: readonly Cell[]): number => {
  const index = cells.findIndex((cell) => cell.text !== " ");
  return index < 0 ? cells.length : index;
};

interface WrappedRow { lines: Cell[][]; hang: number }

const PROSE = new Set(["string", "comment"]);

/** How awkward it is to start a new line at `at`; lower is better. */
function breakCost(cells: readonly Cell[], at: number): number {
  const [before, after] = [cells[at - 1]!, cells[at]!];
  if (before.text === " ") {
    if (PROSE.has(before.kind ?? "")) return 30;
    if (/[,;]/.test(cells[at - 2]?.text ?? "")) return 0;
    return /[&|?:+*=.<>-]/.test(after.text) ? 8 : 20;
  }
  return /[,;(){}[\]|&=+*/?:>]/.test(before.text) && !/[)\],;]/.test(after.text) ? 45 : 200;
}

/** Where to end a line that has room up to `to`: at the most natural place that does not leave it half empty. */
function breakBefore(cells: readonly Cell[], from: number, to: number): number {
  let best = { at: to, cost: Infinity };
  for (let at = to; at > from + (to - from) * 0.45; at--) {
    const cost = breakCost(cells, at) + (to - at) / (to - from) * 80;
    if (cost < best.cost) best = { at, cost };
  }
  return best.at;
}

const MAXIMUM_WRAPS = 5;

function wrapCells(cells: readonly Cell[], columns: number): WrappedRow {
  const width = (from: number, to: number) => cells.slice(from, to).reduce((sum, cell) => sum + cell.columns, 0);
  if (width(0, cells.length) <= columns) return { lines: [[...cells]], hang: 0 };
  const hang = Math.min(indentOf(cells) + 4, Math.floor(columns / 2));
  const lines: Cell[][] = [];
  for (let from = 0; from < cells.length;) {
    const room = columns - (lines.length ? hang : 0);
    let to = from;
    for (let used = 0; to < cells.length && used + cells[to]!.columns <= room; to++) used += cells[to]!.columns;
    if (lines.length === MAXIMUM_WRAPS - 1 && to < cells.length) {
      lines.push([...cells.slice(from, to - 1), { text: "…", columns: 1, kind: "comment" }]);
      break;
    }
    if (to < cells.length) to = breakBefore(cells, from, to);
    let end = to;
    while (cells[end - 1]!.text === " ") end--;
    lines.push(cells.slice(from, end));
    from = to;
    while (from < cells.length && cells[from]!.text === " ") from++;
  }
  return { lines, hang };
}

/** Characters the embedded code face covers. Others get a cell of their own so a fallback face cannot shift the line. */
const COVERED = /^[ -~\u00a0-\u00ff\u2013\u2014\u2018-\u201a\u201c-\u201e\u2022\u2026]$/;

function cellsHtml(cells: readonly Cell[]): string {
  let html = "";
  for (let index = 0; index < cells.length;) {
    const { kind } = cells[index]!;
    let inner = "";
    for (; index < cells.length && cells[index]!.kind === kind; index++) {
      const { text, columns } = cells[index]!;
      inner += COVERED.test(text) ? escapeHtml(text) : `<i style="width:${columns}ch">${escapeHtml(text)}</i>`;
    }
    html += kind ? `<span class="t-${kind}">${inner}</span>` : inner;
  }
  return html;
}

export interface PaneRow {
  side: SourceRow["side"];
  line: number;
  oldLine?: number;
  height: number;
  html: string;
}

export interface PlacedPane {
  /** Type size of the code. */
  size: number;
  lineHeight: number;
  /** Width of the line-number column, its margins included. */
  gutter: number;
  /** How many rows had to break. */
  wrapped: number;
  rows: PaneRow[];
  height: number;
}

const SIZES = [34, 32, 30, 28, 26];
const CODE_ADVANCE = 0.6;
export const PANE_PADDING = 28;
/** Space on both sides of the line numbers; the left part also keeps them clear of the highlight's edge. */
const GUTTER_MARGINS = 22 + 24;

/**
 * Sets rows at the largest type that shows all of them, and otherwise at a size
 * that still reads well, leaving long lines to wrap and long windows to scroll.
 */
export function placePane(rows: readonly SourceRow[], area: { width: number; height: number }, signs: boolean): PlacedPane {
  const cells = rows.map(cellsOf);
  const shared = Math.min(...cells.filter((row) => row.length).map(indentOf));
  const dedented = Number.isFinite(shared) ? cells.map((row) => row.slice(Math.min(shared, row.length))) : cells;
  const digits = Math.max(2, ...rows.map((row) => String(Math.max(row.line, row.oldLine ?? 0)).length));
  const at = (size: number): PlacedPane => {
    const lineHeight = Math.round(size * 1.5);
    const gutter = Math.ceil((digits + (signs ? 2 : 0)) * CODE_ADVANCE * size * 0.85 + GUTTER_MARGINS);
    const columns = Math.floor((area.width - gutter - PANE_PADDING) / (CODE_ADVANCE * size));
    const wrapped = dedented.map((row) => wrapCells(row, columns));
    const placed = rows.map((row, index): PaneRow => {
      const { lines, hang } = wrapped[index]!;
      return {
        side: row.side, line: row.line, ...(row.oldLine === undefined ? {} : { oldLine: row.oldLine }),
        height: lines.length * lineHeight,
        html: lines.map((line, position) => position ? `<span class="wrap" style="padding-left:${hang}ch">${cellsHtml(line)}</span>` : cellsHtml(line)).join(""),
      };
    });
    return { size, lineHeight, gutter, rows: placed, height: placed.reduce((sum, row) => sum + row.height, 0), wrapped: wrapped.filter((row) => row.lines.length > 1).length };
  };
  const options = SIZES.map(at);
  return options.find((option) => !option.wrapped && option.height <= area.height)
    ?? options.find((option) => !option.wrapped && option.size <= 30)
    ?? options.find((option) => option.height <= area.height && option.size <= 30)
    ?? options.at(-1)!;
}

/** Indexes of the rows a set of line ranges names on one side of the pane. */
export function rowsInRanges(rows: readonly PaneRow[], ranges: readonly CodeExplainerLineRange[], side: "before" | "after" = "after"): number[] {
  return rows.flatMap((row, index) => {
    const line = side === "after" ? row.side === "removed" ? undefined : row.line : row.side === "added" ? undefined : row.oldLine ?? row.line;
    return line !== undefined && ranges.some((range) => line >= range.startLine && line <= range.endLine) ? [index] : [];
  });
}
