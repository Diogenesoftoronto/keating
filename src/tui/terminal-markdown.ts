/**
 * An answer, made ready for a terminal. OpenTUI draws Markdown from its source,
 * which serves headings, quotations, tables and code. But it knows nothing of
 * formulas, breaks lines after brackets and slashes, starts every line of an
 * item under its bullet, and loses its place when an item holds a table or
 * code. So the source is set for the page first: formulas typeset, lines broken
 * between words, items hung from marks of their own. What leaves here is
 * Markdown still, in which lists have become plain paragraphs and the words are
 * as `terminal-words.ts` sets them; `highlighter.ts` tells OpenTUI how to read it.
 *
 * An answer that is still arriving never shows half a mark: what has begun but
 * not ended is closed, or held back until it can be read.
 */
import type { TerminalGlyphMode } from "./design-contract.js";
import { mathRows } from "./math.js";
import { sacredTextWidth } from "./sacred.js";
import { code, setWords, shown, wrapped } from "./terminal-words.js";

export interface TerminalPage {
  glyphMode: TerminalGlyphMode;
  /** Cells in a line of words. */
  columns: number;
  /** Stands at the end of an answer that is still arriving. Without one, the answer is complete. */
  caret?: string;
  /** The terminal opens links itself, so their addresses need not be printed. */
  links?: boolean;
}

/** What items hang from. ASCII has only marks that Markdown would take for its own, so those are escaped. */
const MARKS: Readonly<Record<TerminalGlyphMode, { bullets: readonly string[]; open: string; done: string }>> = {
  unicode: { bullets: ["•", "◦"], open: "○", done: "✓" },
  ascii: { bullets: ["\\-"], open: "\\[ \\]", done: "\\[x\\]" },
};

/** Cells a formula on rows of its own stands in from the words around it. */
const DISPLAY_INDENT = 4;
/** Any further in, Markdown would take a line for code. */
const MOST_INDENT = 3;

const FENCE = /^(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const FORMULA_FENCES = new Set(["math", "latex", "tex", "katex"]);
const ITEM = /^([-*+]|\d{1,9}[.)])(?:\s+(.*))?$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?$/;
const RULE = /^([-*_])(?:\s*\1){2,}$/;
const QUOTE = /^\s*> ?/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const DISPLAY = /^(?:\$\$|\\\[|(?=\\begin\{(?:align|aligned|equation|gather|gathered|cases)\*?\}))/;
/** The most of a formula that is held back until its end arrives. */
const LONGEST_FORMULA = 1200;
/** Nothing but marks, whose meaning depends on what comes next. */
const ONLY_MARKS = /^(?:[-*+_`~$#>|=[\]!\\]+|\d+[.)]?)$/;
/** What a footnote or a numbered source says, given apart from where it is named. */
const DEFINITION = /^\[(?:\^([^[\]]+)\]:\s+|([^[\]]+)\]:\s+(?=<?(?:https?:|[/.#])))/;

export function prepareTerminalMarkdown(source: string, page: TerminalPage): string {
  return new PageSetter(page).set(page.caret === undefined ? source : source.trimEnd());
}

/** An item that is still open: where its mark was typed, and the column its words hang from here. */
interface Level {
  typed: number;
  hang: number;
  bulleted: boolean;
}

class PageSetter {
  private readonly rows: string[] = [];
  private levels: Level[] = [];
  /** What the last row belongs to; the next line of a paragraph goes on from it. */
  private last: "words" | "code" | "block" = "block";
  /** The caret has been set, or belongs to a part that sets its own. */
  private finished: boolean;

  constructor(private readonly page: TerminalPage) {
    this.finished = page.caret === undefined;
  }

  set(source: string): string {
    const lines = withSources(source).split("\n");
    for (let at = 0; at < lines.length;) at = this.block(lines, at);
    if (!this.finished) {
      // After code, a table or a formula the answer goes on below it.
      if (this.last === "code" && !FENCE.test(this.rows.at(-1)!.trim())) this.rows.push(`${this.rows.pop()!}${this.page.caret}`);
      else if (this.last === "code") this.rows.push(this.page.caret!);
      else this.push([`${blank(this.hang)}${this.page.caret}`]);
    }
    while (this.rows.at(-1) === "") this.rows.pop();
    return this.rows.join("\n");
  }

  private get hang(): number {
    return this.levels.at(-1)?.hang ?? 0;
  }

  /** Whether the line at `at` is the one still being written. */
  private arriving(lines: readonly string[], at: number): boolean {
    return this.page.caret !== undefined && at >= lines.length - 1;
  }

  /** Set the block that begins at `at`, and return where the next one does. */
  private block(lines: readonly string[], at: number): number {
    const line = lines[at]!;
    let text = line.trim();
    if (text === "") {
      this.air();
      return at + 1;
    }
    let mark = "";
    const item = RULE.test(text) ? null : ITEM.exec(text);
    if (item && !(this.arriving(lines, at) && !item[2])) {
      ({ mark, text } = this.item(indentOf(line), item[1]!, item[2] ?? ""));
    } else if (this.last !== "words" || !goesOn(lines, at)) {
      this.close(indentOf(line));
    }

    const fence = FENCE.exec(text);
    if (fence) return this.fence(lines, at, fence[1]!, fence[2]!.toLowerCase(), text, mark);
    if (DISPLAY.test(text) && (!mark || text.length === 2)) {
      const next = this.display(lines, at, text, mark);
      if (next !== null) return next;
    }
    if (mark) return this.paragraph(lines, at, text, mark);
    if (isTable(lines, at)) return this.table(lines, at);
    if (QUOTE.test(text)) return this.quote(lines, at);
    if (RULE.test(text)) {
      // Three stars may yet turn out to stress what follows them.
      if (!this.arriving(lines, at)) this.apart(["---"]);
      return at + 1;
    }
    // Four cells in from the margin, and part of nothing above it: code without a fence.
    if (this.hang === 0 && this.last !== "words" && indentOf(line) > MOST_INDENT) {
      this.rows.push(line);
      return at + 1;
    }
    return this.paragraph(lines, at, text, mark);
  }

  /** Close the items that a line typed this far in no longer belongs to. */
  private close(indent: number): void {
    this.levels = this.levels.filter(({ typed }) => indent >= typed + 2);
  }

  /** Open an item, and return its mark and its words. */
  private item(typed: number, sign: string, words: string): { mark: string; text: string } {
    this.close(typed);
    const marks = MARKS[this.page.glyphMode];
    const task = TASK.exec(words);
    const bulleted = !/\d/.test(sign);
    const depth = this.levels.filter((level) => level.bulleted).length;
    const mark = task ? marks[task[1] === " " ? "open" : "done"]
      : bulleted ? marks.bullets[Math.min(depth, marks.bullets.length - 1)]! : `${sign.slice(0, -1)}\\${sign.slice(-1)}`;
    const from = this.hang;
    this.levels.push({ typed, hang: from + sacredTextWidth(shown(mark)) + 1, bulleted });
    if (this.last !== "words") this.air();
    return { mark: `${blank(from)}${mark} `, text: task?.[2] ?? words };
  }

  // --- blocks ---

  private fence(lines: readonly string[], at: number, ticks: string, language: string, opening: string, mark: string): number {
    const close = new RegExp(`^\\s*${ticks[0]}{${ticks.length},}\\s*$`);
    const end = lines.findIndex((line, index) => index > at && close.test(line));
    const inside = lines.slice(at + 1, end < 0 ? lines.length : end);
    const next = end < 0 ? lines.length : end + 1;
    const open = end < 0 && this.page.caret !== undefined;
    if (mark) this.push([mark.trimEnd()]);
    if (FORMULA_FENCES.has(language)) {
      if (!open) this.formula(inside.join("\n"));
      return next;
    }
    // The first ticks of the closing fence are no part of the code.
    if (open && /^\s*`{1,2}$/.test(inside.at(-1) ?? "")) inside.pop();
    const [lead, typed] = [blank(Math.min(this.hang, MOST_INDENT)), indentOf(lines[at]!)];
    const code = inside.map((line) => `${lead}${line.slice(Math.min(typed, indentOf(line)))}`);
    this.apart([`${lead}${opening}`, ...code, ...(open ? [] : [`${lead}${ticks}`])]);
    if (open) this.last = "code";
    else if (language === "mermaid") {
      this.apart(["> Mermaid source is preserved above. Open the same session on web or desktop for the graphical diagram."]);
    }
    return next;
  }

  /** A formula on lines of its own. One that never ends is not a formula, unless the end has yet to arrive. */
  private display(lines: readonly string[], at: number, text: string, mark: string): number | null {
    const opening = DISPLAY.exec(text)![0];
    const environment = /^\\begin\{(\w+\*?)\}/.exec(text)?.[1];
    const closing = environment ? `\\end{${environment}}` : opening === "$$" ? "$$" : "\\]";
    const rest = [text.slice(opening.length), ...lines.slice(at + 1)];
    const end = rest.findIndex((line) => line.includes(closing));
    if (end < 0) return this.page.caret !== undefined && rest.join("\n").length < LONGEST_FORMULA ? lines.length : null;
    const cut = rest[end]!.indexOf(closing);
    const after = rest[end]!.slice(cut + closing.length).trim();
    // Words after it on its last line make it part of a sentence.
    if (/\w/.test(after)) return null;
    if (mark) this.push([mark.trimEnd()]);
    const tex = [...rest.slice(0, end), rest[end]!.slice(0, cut)].join("\n");
    this.formula(environment ? `${tex}${closing}` : `${tex}${after}`);
    return at + end + 1;
  }

  private formula(tex: string): void {
    const { columns, glyphMode } = this.page;
    const room = columns - this.hang;
    const lead = room < 48 ? 2 : DISPLAY_INDENT;
    const rows = mathRows(tex, glyphMode, room - lead) ?? tex.split("\n").map((line) => line.trim()).filter(Boolean);
    this.apart(rows.map((row) => row && `${blank(this.hang)}${code(`${blank(lead)}${row}`)}`));
  }

  private table(lines: readonly string[], at: number): number {
    let end = at + 2;
    while (end < lines.length && lines[end]!.includes("|")) end += 1;
    const rows = lines.slice(at, end).map((row) => row.trim());
    if (this.arriving(lines, end - 1)) {
      // A row still being written would keep changing the widths of the others,
      // and one of the first two would print as bars and dashes.
      if (!/(?<!\\)\|$/.test(rows.at(-1)!)) rows.pop();
      if (rows.length < 2 || cellsIn(rows[0]!) !== cellsIn(rows[1]!)) return end;
    }
    const lead = blank(Math.min(this.hang, MOST_INDENT));
    this.apart(rows.map((row, index) => `${lead}${index === 1 ? row : setWords(row, { ...this.page, inTable: true })}`));
    return end;
  }

  private quote(lines: readonly string[], at: number): number {
    let end = at + 1;
    while (end < lines.length && QUOTE.test(lines[end]!)) end += 1;
    const lead = blank(Math.min(this.hang, MOST_INDENT));
    const inside = lines.slice(at, end).map((line) => line.replace(QUOTE, "").replace(/^\[!(\w)(\w*)\]\s*$/, (_, first: string, others: string) => `**${first}${others.toLowerCase()}**`));
    const caret = end === lines.length ? this.page.caret : undefined;
    const set = prepareTerminalMarkdown(inside.join("\n"), { ...this.page, columns: this.page.columns - lead.length - 2, caret });
    this.apart(set.split("\n").map((line) => `${lead}> ${line}`.trimEnd()));
    if (caret !== undefined) this.finished = true;
    return end;
  }

  /** A heading, or words up to the next blank line or block. */
  private paragraph(lines: readonly string[], at: number, text: string, mark: string): number {
    const heading = mark ? null : HEADING.exec(text);
    let end = at + 1;
    while (!heading && end < lines.length && goesOn(lines, end)) end += 1;
    const said = [heading?.[2] ?? text, ...lines.slice(at + 1, end).map((line) => line.trim())].map((line) => line.replace(DEFINITION, "[$1$2] "));
    const arriving = this.arriving(lines, end - 1);
    if (arriving && !heading) {
      if (ONLY_MARKS.test(said.at(-1)!)) said.pop();
      // Half a table's first rows would print as bars and dashes.
      while (/^\|(?!\|)/.test(said.at(-1) ?? "")) said.pop();
      if (said.length === 0 && !mark) return end;
    }
    let set = setWords(said.join("\n"), { ...this.page, arriving });
    if (arriving) {
      set += this.page.caret;
      this.finished = true;
    }
    if (heading) this.push([`${blank(Math.min(this.hang, MOST_INDENT))}${heading[1]} ${set.replace(/\n/g, " ")}`]);
    else this.words(set, mark);
    return end;
  }

  private words(set: string, mark: string): void {
    const rest = blank(this.hang);
    for (const [index, line] of set.split("\n").entries()) {
      const first = index === 0 ? mark : "";
      // A line of an answer stays a line, whether or not a backslash asked for
      // that; one that held only a tag is gone with it.
      if (line.trim() || first) this.push(wrapped(line.replace(/\\$/, ""), first || rest, rest, this.page.columns));
    }
  }

  // --- rows ---

  /** One blank row, however many were asked for. */
  private air(): void {
    if (this.rows.length > 0 && this.rows.at(-1) !== "") this.rows.push("");
    this.last = "block";
  }

  private push(rows: readonly string[]): void {
    if (this.last !== "words") this.air();
    // A paragraph that starts too far in would be code, so its first blank is one that does not count.
    if (this.last !== "words" && /^ {4}/.test(rows[0]!)) this.rows.push(`\u00a0${rows[0]!.slice(1)}`, ...rows.slice(1));
    else this.rows.push(...rows);
    this.last = "words";
  }

  /** Rows with air above and below them. */
  private apart(rows: readonly string[]): void {
    this.air();
    this.push(rows);
    this.last = "block";
  }
}

const blank = (width: number) => " ".repeat(Math.max(0, width));
const indentOf = (line: string) => /^\s*/.exec(line)![0].replace(/\t/g, "    ").length;
const cellsIn = (row: string) => row.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).length;

const startsBlock = (text: string) => FENCE.test(text) || HEADING.test(text) || RULE.test(text) || QUOTE.test(text) || DISPLAY.test(text);

function isTable(lines: readonly string[], at: number): boolean {
  const [head, rule] = [lines[at]!, lines[at + 1] ?? ""];
  return head.includes("|") && rule.includes("|") && TABLE_RULE.test(rule);
}

/** Whether the line at `at` goes on with the paragraph above it. */
function goesOn(lines: readonly string[], at: number): boolean {
  const text = lines[at]!.trim();
  return text !== "" && !ITEM.test(text) && !startsBlock(text) && !isTable(lines, at);
}

/** `[words][label]` names a source that is given further down, where it can be found by its label. */
function withSources(source: string): string {
  const labels = new Set(Array.from(source.matchAll(/^ {0,3}\[([^\]^][^\]]*)\]:\s/gm), ([, label]) => label!.toLowerCase()));
  if (labels.size === 0) return source;
  return source.replace(/\[([^[\]\n]+)\]\[([^[\]\n]*)\]/g, (match, words: string, label: string) => {
    if (!labels.has((label || words).toLowerCase())) return match;
    return label ? `${words} [${label}]` : `[${words}]`;
  });
}
