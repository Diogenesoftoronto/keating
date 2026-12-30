/**
 * What a page about a codebase is made of, and how it is set for the width
 * there is: words, headings, code with its line numbers, and what strangers
 * wrote. Pure text in and coloured lines out; `host/codebase-screen.ts` shows
 * them.
 *
 * Nothing that came from a repository is taken for Markdown or for a terminal's
 * own commands. A line of code that is too long goes on in the next row, with a
 * mark in the margin that says so; it is never cut.
 */
import { plainText } from "../../../shared/codebase/plain.js";
import { spansFor, spansWidth, type ChromeSpan } from "../chrome.js";
import type { TerminalGlyphMode } from "../design-contract.js";
import { codeHighlights } from "../highlighter.js";
import type { TuiColorRole } from "../palette.js";
import { asciiText, sacredTextWidth, sacredWrapText } from "../sacred.js";

export type LineMark = "here" | "added" | "removed" | "right" | "wrong";

export interface CodeBlock {
  readonly kind: "code";
  /** Printed above the lines with their numbers; left out where it would give an answer away. */
  readonly path?: string;
  readonly startLine: number;
  readonly text: string;
  readonly language: string | null;
  /** Marks beside lines, by the number of the line. */
  readonly marks?: ReadonlyMap<number, LineMark>;
}

/** Two states of the same lines, the one above the other where they differ. */
export interface DiffBlock {
  readonly kind: "diff";
  readonly path: string;
  readonly language: string | null;
  readonly before?: { readonly text: string; readonly startLine: number };
  readonly after?: { readonly text: string; readonly startLine: number };
}

export type PageBlock =
  /** Words with `code` spans. `mark` hangs in front of the first line. */
  | { readonly kind: "words"; readonly text: string; readonly ink?: TuiColorRole; readonly bold?: boolean; readonly mark?: string; readonly markInk?: TuiColorRole }
  | { readonly kind: "heading"; readonly text: string; readonly note?: string }
  /** What somebody wrote, word for word, and who and where. */
  | { readonly kind: "quote"; readonly text: string; readonly from: string }
  | { readonly kind: "drawing"; draw(width: number, glyphMode: TerminalGlyphMode): readonly (readonly ChromeSpan[])[] }
  | CodeBlock
  | DiffBlock
  | { readonly kind: "gap" };

export interface SetPage {
  readonly lines: readonly (readonly ChromeSpan[])[];
  /** The row each block begins in. */
  readonly rows: readonly number[];
}

const GLYPHS = {
  unicode: { bar: "▏", goesOn: "↪", here: "▌", added: "+", removed: "-", right: "✓", wrong: "✗" },
  ascii: { bar: "|", goesOn: "\\", here: ">", added: "+", removed: "-", right: "v", wrong: "x" },
} as const;
const MARK_INK: Readonly<Record<LineMark, TuiColorRole>> = { here: "accent", added: "success", removed: "danger", right: "success", wrong: "danger" };

/** Names the index has for a language, as the highlighter knows them. */
const FILETYPES: Readonly<Record<string, string>> = { shell: "bash", vue: "typescript", svelte: "typescript", astro: "typescript" };
/** `HIGHLIGHTS` of the theme's Markdown style, as roles. */
const CODE_INK: Readonly<Record<string, { ink: TuiColorRole; bold?: boolean }>> = {
  keyword: { ink: "info" }, string: { ink: "accent" }, number: { ink: "accent" }, comment: { ink: "muted" }, function: { ink: "text", bold: true },
};

/** Words with their code spans picked out. */
export function wordSpans(text: string, ink: TuiColorRole = "text", bold = false): ChromeSpan[] {
  return plainText(text).replace(/\s+/g, " ").trim().split(/(`[^`]+`)/).filter(Boolean)
    .map((part): ChromeSpan => part.length > 2 && part.startsWith("`") && part.endsWith("`")
      ? { text: part.slice(1, -1), ink: ink === "muted" ? "text" : "info" }
      : { text: part, ink, ...(bold ? { bold } : {}) });
}

/** Spans in lines of at most `width` cells, broken at spaces. */
export function wrapToLines(spans: readonly ChromeSpan[], width: number): ChromeSpan[][] {
  const text = spans.map((span) => span.text).join("");
  let end = 0;
  return sacredWrapText(text, width).map((line) => {
    const from = text.indexOf(line, end);
    end = from + line.length;
    let start = 0;
    const pieces: ChromeSpan[] = [];
    for (const span of spans) {
      const piece = span.text.slice(Math.max(0, from - start), Math.max(0, end - start));
      if (piece) pieces.push({ ...span, text: piece });
      start += span.text.length;
    }
    return pieces;
  });
}

const splitLines = (text: string) => {
  const lines = plainText(text).split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
};

/** The coloured pieces of each line of some code. A string or a remark over several lines stays one. */
function colored(lines: readonly string[], language: string | null): ChromeSpan[][] {
  const text = lines.join("\n");
  const found = codeHighlights(text, FILETYPES[language ?? ""] ?? language ?? "");
  let start = 0;
  let next = 0;
  return lines.map((line) => {
    const end = start + line.length;
    const spans: ChromeSpan[] = [];
    let at = start;
    while (next < found.length && found[next]![1] <= start) next += 1;
    for (let one = next; one < found.length && found[one]![0] < end; one += 1) {
      const [from, to, group] = [Math.max(start, found[one]![0]), Math.min(end, found[one]![1]), found[one]![2]];
      if (from > at) spans.push({ text: text.slice(at, from), ink: "text" });
      if (to > from) spans.push({ text: text.slice(from, to), ...(CODE_INK[group] ?? { ink: "text" }) });
      at = Math.max(at, to);
    }
    if (at < end) spans.push({ text: text.slice(at, end), ink: "text" });
    start = end + 1;
    return spans;
  });
}

const spread = (line: string, tab: number) => {
  let out = "";
  for (const character of line) out += character === "\t" ? " ".repeat(tab - (out.length % tab)) : character;
  return out;
};

/** Cuts a line of code into rows of `width` cells. Rows after the first stand under the beginning of the code. */
function rowsOf(spans: readonly ChromeSpan[], width: number): ChromeSpan[][] {
  if (spansWidth(spans) <= width) return [[...spans]];
  const indent = Math.min(/^ */.exec(spans.map(({ text }) => text).join(""))![0].length, Math.floor(width / 3));
  const rows: ChromeSpan[][] = [[]];
  let room = width;
  for (const span of spans) {
    let piece = "";
    const push = () => { if (piece) rows.at(-1)!.push({ ...span, text: piece }); piece = ""; };
    for (const character of span.text) {
      const cells = sacredTextWidth(character);
      if (cells > room) {
        push();
        rows.push(indent ? [{ text: " ".repeat(indent), ink: "text" }] : []);
        room = width - indent;
      }
      piece += character;
      room -= cells;
    }
    push();
  }
  return rows;
}

interface Numbered { number: number | null; spans: readonly ChromeSpan[]; mark?: LineMark }

function setCode(numbered: readonly Numbered[], width: number, glyphMode: TerminalGlyphMode): ChromeSpan[][] {
  const glyphs = GLYPHS[glyphMode];
  const digits = String(Math.max(1, ...numbered.map(({ number }) => number ?? 0))).length;
  // The number, a cell for a mark, and a cell of air.
  const room = Math.max(8, width - digits - 3);
  // Keep the original offsets for highlighting, then measure the glyphs that will be printed.
  return numbered.flatMap(({ number, spans, mark }) => rowsOf(spansFor(glyphMode, spans), room).map((row, at): ChromeSpan[] => [
    { text: `${(at === 0 && number !== null ? String(number) : "").padStart(digits)} `, ink: mark ? MARK_INK[mark] : "border" },
    at === 0 ? { text: mark ? glyphs[mark] : " ", ink: mark ? MARK_INK[mark] : "rule", bold: true } : { text: glyphs.goesOn, ink: "border" },
    { text: " ", ink: "text" }, ...row,
  ]));
}

const captioned = (path: string | undefined, first: number, last: number, glyphMode: TerminalGlyphMode): ChromeSpan[][] => (
  path === undefined ? [] : [spansFor(glyphMode, [{ text: plainText(path), ink: "muted" }, { text: last > first ? `  ${first}–${last}` : `  ${first}`, ink: "border" }])]
);

/** Which lines two texts share, in order: the longest such list. */
function sameLines(before: readonly string[], after: readonly string[]): Array<[number, number]> {
  const lengths = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let a = before.length - 1; a >= 0; a -= 1) for (let b = after.length - 1; b >= 0; b -= 1) {
    lengths[a]![b] = before[a] === after[b] ? lengths[a + 1]![b + 1]! + 1 : Math.max(lengths[a + 1]![b]!, lengths[a]![b + 1]!);
  }
  const pairs: Array<[number, number]> = [];
  for (let a = 0, b = 0; a < before.length && b < after.length;) {
    if (before[a] === after[b]) pairs.push([a++, b++]);
    else if (lengths[a + 1]![b]! >= lengths[a]![b + 1]!) a += 1;
    else b += 1;
  }
  return pairs;
}

function setDiff({ path, language, before, after }: DiffBlock, width: number, glyphMode: TerminalGlyphMode, tab: number): ChromeSpan[][] {
  const side = (given: DiffBlock["before"]) => {
    const raw = given ? splitLines(given.text).map((line) => spread(line, tab)) : [];
    return { raw, spans: colored(raw, language), first: given?.startLine ?? 1 };
  };
  const [old, now] = [side(before), side(after)];
  const lines: Numbered[] = [];
  let [a, b] = [0, 0];
  for (const [same, also] of [...sameLines(old.raw, now.raw), [old.raw.length, now.raw.length] as const]) {
    for (; a < same; a += 1) lines.push({ number: old.first + a, spans: old.spans[a]!, mark: "removed" });
    for (; b < also; b += 1) lines.push({ number: now.first + b, spans: now.spans[b]!, mark: "added" });
    if (b < now.raw.length) lines.push({ number: now.first + b, spans: now.spans[b]! });
    a += 1;
    b += 1;
  }
  const seen = after ? now : old;
  return [...captioned(path, seen.first, seen.first + Math.max(0, seen.raw.length - 1), glyphMode), ...setCode(lines, width, glyphMode)];
}

function setBlock(block: PageBlock, width: number, glyphMode: TerminalGlyphMode): ChromeSpan[][] {
  const glyphs = GLYPHS[glyphMode];
  const tab = width >= 80 ? 4 : 2;
  const wrap = (spans: readonly ChromeSpan[], room: number) => wrapToLines(spansFor(glyphMode, spans), room);
  switch (block.kind) {
    case "gap": return [[]];
    case "heading": return wrap([{ text: plainText(block.text), ink: "accent", bold: true }, ...(block.note ? [{ text: `  ${plainText(block.note)}`, ink: "muted" } as const] : [])], width);
    case "words": {
      const mark = block.mark ? `${glyphMode === "ascii" ? asciiText(block.mark) : block.mark} ` : "";
      const hang = sacredTextWidth(mark);
      return wrap(wordSpans(block.text, block.ink, block.bold), width - hang)
        .map((line, at) => (mark ? [{ text: at === 0 ? mark : " ".repeat(hang), ink: block.markInk ?? "accent" }, ...line] : line));
    }
    case "quote": {
      const said = wrap([{ text: `“${plainText(block.text).replace(/\s+/g, " ").trim()}”`, ink: "text" }], width - 2);
      const from = wrap([{ text: plainText(block.from), ink: "muted" }], width - 2);
      return [...said, ...from].map((line) => [{ text: `${glyphs.bar} `, ink: "border" }, ...line]);
    }
    case "drawing": return block.draw(width, glyphMode).map((line) => spansFor(glyphMode, line));
    case "code": {
      const raw = splitLines(block.text).map((line) => spread(line, tab));
      const { startLine, marks } = block;
      const lines = colored(raw, block.language).map((spans, at): Numbered => ({ number: startLine + at, spans, mark: marks?.get(startLine + at) }));
      return [...captioned(block.path, startLine, startLine + raw.length - 1, glyphMode), ...setCode(lines, width, glyphMode)];
    }
    case "diff": return setDiff(block, width, glyphMode, tab);
  }
}

/** Sets blocks one under the other, in lines of at most `width` cells. */
export function setBlocks(blocks: readonly PageBlock[], width: number, glyphMode: TerminalGlyphMode): SetPage {
  const lines: ChromeSpan[][] = [];
  const rows = blocks.map((block) => {
    const row = lines.length;
    lines.push(...setBlock(block, Math.max(16, width), glyphMode));
    return row;
  });
  return { lines, rows };
}

/** The lines of a page as plain text, for a test or a question about them. */
export const plainLines = ({ lines }: SetPage): string[] => lines.map((line) => line.map(({ text }) => text).join("").trimEnd());
