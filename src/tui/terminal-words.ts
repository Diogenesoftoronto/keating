/**
 * The words of an answer: whatever stands in a line of Markdown besides its
 * letters. `setWords` writes them for the page, with formulas typeset and links
 * in one form, in a stricter Markdown than it reads. There a mark is always a
 * mark, because anything else that looks like one has a backslash before it. So
 * the brackets of an interval, the star of a product and the tilde of "about"
 * stay on the page, and `marksIn` reads the marks back without guessing.
 */
import type { TerminalGlyphMode } from "./design-contract.js";
import { mathLine } from "./math.js";
import { sacredTextWidth } from "./sacred.js";

export interface WordsPage {
  glyphMode: TerminalGlyphMode;
  /** The terminal opens links itself, so their addresses need not be printed. */
  links?: boolean;
  /** More is to come: what has begun but not ended is closed, or held back until it can be read. */
  arriving?: boolean;
  /** One row of a table, whose bars part its cells. */
  inTable?: boolean;
}

const anyOf = (parts: readonly RegExp[], flags: string) => new RegExp(parts.map(({ source }) => source).join("|"), flags);

const CODE = /(?<ticks>`+)(?!`)(?<code>[^]*?[^`])\k<ticks>(?!`)/;
/** An address ends before the punctuation of the sentence it stands in. */
const ADDRESS = /(?<bare>https?:\/\/(?:\([^\s<>`()]*\)|[^\s<>`()])*(?:\([^\s<>`()]*\)|[^\s<>`()*_~.,:;!?'"\]}|]))/;

/** What is set as it is, or as a formula: no mark counts inside it. */
const SPANS = [
  CODE,
  /\$\$(?<doubled>[^]+?)\$\$|\\\[(?<bracketed>[^]+?)\\\]|\\\((?<parenthesised>[^]+?)\\\)/,
  // A dollar opens a formula when something follows it at once, and closes one
  // when no digit follows it, so that prices stay prices.
  /(?<![\\\w$])\$(?<single>(?=[^\s$])(?:\\.|[^$\\\n])*?(?<=\S))\$(?!\d)/,
];

/** What may still turn into a span or a link, at the end of words that are arriving. */
const UNFINISHED = [
  /(?<openTicks>`+)(?<openCode>[^`]*)$/,
  /(?<held>\$\$[^$]{0,400}\$?$|(?<![\\\w$])\$(?=[^\s\d]|$)[^$\n]{0,160}$|\\[([][^]{0,400}$|\|\|(?=\S|$)[^|\n]{0,400}\|?$)/,
  /!?\[(?<openLabel>[^[\]]*)\]\([^)\n]{0,400}$/,
];

/** Everything else in a line of Markdown that is not simply printed. */
const MARKUP = [
  /(?<escape>\\[!-/:-@[-`{-~])/,
  /(?<image>!)?\[(?<label>(?:\\.|`[^`]*`|\[[^[\]]*\]|[^[\]\\`])*)\]\(\s*<?(?<target>(?:\([^\s()<>]*\)|[^\s()<>])*)>?(?:\s+["'(][^)]*)?\)/,
  /\[\^(?<note>[^\s[\]]+)\]/,
  /<(?<enclosed>(?:https?|mailto|file):[^\s<>]+)>|<(?<mail>[\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/,
  ADDRESS,
  /\|\|(?<spoiler>(?=\S)[^|]+(?<=\S))\|\|/,
  /(?<break><br\s*\/?>)|(?<wrapper><\/?(?:details|div|p|center)(?:\s[^<>]*)?>)/,
  /<(?<tag>su[bp]|kbd|code|b|strong|summary|i|em|u|mark|small|span)(?:\s[^<>]*)?>(?<tagged>[^]*?)<\/\k<tag>>/,
  /&(?<entity>#\d+|#x[\da-fA-F]+|[a-zA-Z]+);/,
  // `__init__` is a name, and so is `snake_case`.
  /(?<name>(?<![\p{L}\p{N}_])__[a-z][a-z\d_]*__(?![\p{L}\p{N}_]))/u,
  /(?<run>\*+|~+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}]))/u,
];

const WHOLE = anyOf([...SPANS, ...MARKUP], "gu");
const ARRIVING = anyOf([...SPANS, ...UNFINISHED, ...MARKUP], "gu");

const ENTITIES: Readonly<Record<string, string>> = {
  nbsp: "\u00a0", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", ndash: "–", mdash: "—", hellip: "…",
  times: "×", divide: "÷", middot: "·", deg: "°", rarr: "→", larr: "←", le: "≤", ge: "≥", ne: "≠",
};

/** Set some words, which may run over several lines, for the page. */
export function setWords(text: string, page: WordsPage): string {
  const parts: Array<string | Run> = [];
  let from = 0;
  for (const match of text.matchAll(page.arriving ? ARRIVING : WHOLE)) {
    const { index, 0: { length } } = match;
    parts.push(escaped(text.slice(from, index)));
    parts.push(match.groups?.run ? runAt(text, index, match[0]) : made(match, page));
    from = index + length;
  }
  parts.push(escaped(text.slice(from)));
  const open = paired(parts, page.inTable === true);
  if (page.arriving) {
    const last = parts.at(-2);
    if (parts.at(-1) === "" && typeof last === "object") last.size = last.used;
    for (const run of open.reverse()) {
      parts.push(markOf(run).repeat(run.size - run.used));
      run.used = run.size;
    }
  }
  return parts.map((part) => {
    if (typeof part === "string") return part;
    const [marks, plain] = [markOf(part).repeat(part.used), `\\${part.sign}`.repeat(part.size - part.used)];
    return part.ends ? marks + plain : plain + marks;
  }).join("");
}

/** The words alone, for a place that prints them as they are: a question, the face of a card. */
export function readable(text: string, glyphMode: TerminalGlyphMode): string {
  return shown(setWords(text, { glyphMode }));
}

/** Text that says what it says: whatever in it could be read as a mark gets a backslash. */
const escaped = (text: string) => text.replace(/[`*~[\]]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&");

/** Text as code, whatever ticks it holds. */
export function code(text: string): string {
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
}

const inOneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");

/** A span, a link or the like, as the page has it. */
function made({ 0: match, groups }: RegExpMatchArray, page: WordsPage): string {
  const found = groups as Partial<Record<string, string>>;
  const { glyphMode, links, inTable } = page;
  const words = (text: string) => setWords(text, { ...page, arriving: false });
  const cell = (text: string) => (inTable ? text.replace(/(?<!\\)\|/g, "\\|") : text);
  if (found.code !== undefined) return cell(inOneLine(match));
  if (found.escape || found.enclosed || found.bare) return match;
  if (found.name) return escaped(match);
  if (found.openCode !== undefined) return found.openCode && code(inOneLine(found.openCode));
  if (found.held !== undefined) return "";
  if (found.openLabel !== undefined) return words(found.openLabel);
  const tex = found.doubled ?? found.bracketed ?? found.parenthesised ?? found.single;
  if (tex !== undefined) {
    // `$30, or US$` is no formula.
    if (found.single && /^\d[\d.,]*\s+[a-z]{2,}/i.test(tex) && !tex.includes("\\")) return escaped(match);
    const formula = mathLine(tex, glyphMode) ?? tex.replace(/\s+/g, " ").trim();
    return formula && code(cell(formula));
  }
  if (found.label !== undefined) {
    const label = found.image ? escaped(found.label ? `image: ${found.label}` : "image") : words(inOneLine(found.label));
    const target = found.target ?? "";
    // `f[x](y)` calls a function.
    if (!/[/.:#]/.test(target)) return `\\[${label}\\](${escaped(target)})`;
    if (target.startsWith("#")) return label;
    const opens = /^(?:https?|mailto|file):/.test(target);
    const address = opens ? `<${target}>` : escaped(target);
    if (shown(label) === target) return address;
    return inTable || (links && opens) ? `[${label}](<${target}>)` : `[${label}] (${address})`;
  }
  if (found.note) return `\\[${found.note}\\]`;
  if (found.mail) return escaped(found.mail);
  if (found.spoiler) return inTable ? words(found.spoiler) : `**Spoiler (revealed in terminal):** ${words(found.spoiler)}`;
  if (found.break) return inTable ? " / " : "\n";
  if (found.wrapper) return "";
  if (found.tag) return tagged(found.tag, found.tagged!, glyphMode, words);
  return cell(escaped(ENTITIES[found.entity!] ?? numbered(found.entity!) ?? match));
}

/** The few HTML tags that turn up in answers, by what they do to their words. */
function tagged(tag: string, inside: string, glyphMode: TerminalGlyphMode, words: (text: string) => string): string {
  switch (tag) {
    case "sub": case "sup":
      return (inside.length <= 24 ? mathLine(`${tag === "sub" ? "_" : "^"}{${inside}}`, glyphMode) : null) ?? words(inside);
    case "kbd": case "code": return inside && code(inside);
    case "b": case "strong": case "summary": return `**${words(inside)}**`;
    case "i": case "em": return `*${words(inside)}*`;
    default: return words(inside);
  }
}

function numbered(entity: string): string | undefined {
  const point = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  return entity.startsWith("#") && point >= 32 && point <= 0x10ffff ? String.fromCodePoint(point) : undefined;
}

// --- emphasis ------------------------------------------------------------------

/** Stars, underscores or tildes in a row, and how many of them turned out to mark something. */
interface Run {
  sign: string;
  size: number;
  used: number;
  opens: boolean;
  closes: boolean;
  /** It ended something, so what it has left over comes after its marks. */
  ends: boolean;
}

/** Emphasis has one sign here, and struck words another. */
const markOf = ({ sign }: Run) => (sign === "_" ? "*" : sign);

const isBlank = (letter: string) => letter === "" || /\s/.test(letter);
const isSign = (letter: string) => /[\p{P}\p{S}]/u.test(letter);

function runAt(text: string, index: number, run: string): Run {
  const [sign, size] = [run[0]!, run.length];
  const [before, after] = [text.slice(Math.max(0, index - 24), index), text.slice(index + size, index + size + 24)];
  const [previous, next] = [before.slice(-1), after.slice(0, 1)];
  // 5*3, width*height and x**2 are sums, but un**believ**able is stressed.
  const isSum = /\w/.test(previous) && /\w/.test(next)
    && (size === 1 || (/(?<!\w)(?:\d+|[a-z])$/i.test(before) && /^(?:\d+|[a-z])(?!\w)/i.test(after)));
  const plain = isSum || size > 3 || (sign === "~" && size !== 2);
  return {
    sign, size, used: 0, ends: false,
    // One star keeps to the rules of Markdown. Two are never typed for anything
    // else, so `**Note:**text` is stressed as well, though strictly it is not.
    opens: !plain && !isBlank(next) && (size > 1 || !isSign(next) || isBlank(previous) || isSign(previous)),
    closes: !plain && !isBlank(previous) && (size > 1 || !isSign(previous) || isBlank(next) || isSign(next)),
  };
}

/** Find the runs that belong together. Returns those that opened something nothing has closed. */
function paired(parts: ReadonlyArray<string | Run>, inTable: boolean): Run[] {
  let open: Run[] = [];
  for (const run of parts) {
    if (typeof run === "string") {
      if (inTable && /(?<!\\)\|/.test(run)) open = [];
      continue;
    }
    while (run.closes && run.used < run.size) {
      const left = run.size - run.used;
      // Three stars are one and two, in either order.
      const fits = ({ sign, size, used }: Run) => sign === run.sign && (size - used === left || size - used === 3 || left === 3);
      let at = open.length - 1;
      while (at >= 0 && !fits(open[at]!)) at -= 1;
      if (at < 0) break;
      const opener = open[at]!;
      const marks = Math.min(left, opener.size - opener.used, 2);
      opener.used += marks;
      run.used += marks;
      run.ends = true;
      open.length = opener.used < opener.size ? at + 1 : at;
    }
    if (run.opens && run.used < run.size) open.push(run);
  }
  return open;
}

// --- reading it back -----------------------------------------------------------

/** A stretch of set Markdown: printed in an ink of its own, or hidden when it has none. */
export interface SetMark {
  start: number;
  end: number;
  ink?: string;
}

/** Everything `setWords` and `prepareTerminalMarkdown` write that is not simply printed. */
const SET = anyOf([
  /^ {0,3}(?<level>#{1,6}) +/,
  // Only a quotation still holds its code between fences.
  /^(?<opening> {0,3}(?:`{3,}|~{3,})[^`\n]*\n)(?<block>[^]*?)(?<closing>^ {0,3}(?:`{3,}|~{3,}) *$|(?![^]))/,
  /^[ \u00a0]*(?:(?<checked>✓|\\\[x\\\])|(?<unchecked>○|\\\[ \\\])|(?<item>[•◦]|\\-|\d{1,9}\\[.)]))(?= |$)/,
  CODE,
  /\\(?<kept>[!-/:-@[-`{-~])/,
  /\]\(<(?<target>[^<>]*)>\)/,
  /<(?<enclosed>(?:https?|mailto|file):[^\s<>]+)>/,
  ADDRESS,
  /(?<star>\*{1,3})|(?<strike>~~)|(?<bracket>[[\]])/,
], "gmu");

export function marksIn(set: string): SetMark[] {
  const marks: SetMark[] = [];
  const begun = new Map<string, number>();
  const hide = (start: number, end: number) => { marks.push({ start, end }); };
  const print = (start: number, end: number, ink: string) => { marks.push({ start, end, ink }); };
  /** A mark that begins something the first time and ends it the second. */
  const turn = (ink: string, start: number, end: number) => {
    const from = begun.get(ink);
    if (from === undefined) {
      begun.set(ink, end);
    } else {
      print(from, start, ink);
      begun.delete(ink);
    }
  };
  for (const { index: start, 0: match, groups } of set.matchAll(SET)) {
    const found = groups as Partial<Record<string, string>>;
    const end = start + match.length;
    const mark = found.checked ?? found.unchecked ?? found.item;
    if (found.level) {
      hide(start, end);
      const line = set.indexOf("\n", end);
      print(end, line < 0 ? set.length : line, `markup.heading.${found.level.length}`);
    } else if (found.opening !== undefined) {
      hide(start, start + found.opening.length);
      print(start + found.opening.length, end - found.closing!.length, "markup.raw.block");
      hide(end - found.closing!.length, end);
    } else if (mark !== undefined) {
      print(end - mark.length, end, found.checked ? "markup.list.checked" : found.unchecked ? "markup.list.unchecked" : "markup.list");
      for (const { index } of mark.matchAll(/\\/g)) hide(end - mark.length + index, end - mark.length + index + 1);
    } else if (found.code !== undefined) {
      // Code that begins or ends with a tick is held off its marks by a blank.
      const ticks = found.ticks!.length + (/^ [^]*\S[^]* $/.test(found.code) ? 1 : 0);
      hide(start, start + ticks);
      print(start + ticks, end - ticks, "markup.raw");
      hide(end - ticks, end);
    } else if (found.kept) {
      hide(start, start + 1);
    } else if (found.target !== undefined) {
      turn("markup.link.label", start, end);
      hide(start, end);
      print(start + 3, end - 2, "markup.link.url");
    } else if (found.enclosed) {
      hide(start, start + 1);
      print(start + 1, end - 1, "markup.link.url");
      hide(end - 1, end);
    } else if (found.bare) {
      print(start, end, "markup.link.url");
    } else {
      hide(start, end);
      if (found.bracket) turn("markup.link.label", start, end);
      else if (found.strike) turn("markup.strikethrough", start, end);
      else {
        if (match.length !== 1) turn("markup.strong", start, end);
        if (match.length !== 2) turn("markup.italic", start, end);
      }
    }
  }
  return marks;
}

/** Set Markdown as it shows once its marks are hidden. */
export function shown(set: string): string {
  if (!/[\\`*~[\]<#]/.test(set)) return set;
  let [text, from] = ["", 0];
  for (const { start, end, ink } of marksIn(set)) {
    if (ink !== undefined) continue;
    text += set.slice(from, start);
    from = end;
  }
  return text + set.slice(from);
}

// --- lines -----------------------------------------------------------------------

interface Word {
  source: string;
  width: number;
  /** A blank goes before it, unless it starts a line. */
  spaced: boolean;
}

/** Scripts that put no blanks between words; a line may break before any of these. */
const UNSPACED = "\\u2e80-\\u303f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef";
/** Except before what closes a phrase. */
const CLOSING = /[、。，．・：；？！”」』）］｝〉》】〕ーぁぃぅぇぉっゃゅょァィゥェォッャュョ]/u;
const PIECE = new RegExp(`(?<span>(?<ticks>\`+)(?!\`)[^]*?[^\`]\\k<ticks>(?!\`))|(?<blank>\\s+)|(?<sign>[${UNSPACED}])|(?:\\\\.|[^\\s\`\\\\${UNSPACED}])+|[\`\\\\]`, "gu");
/** At the start of a line Markdown would take these for the start of a block. */
const BLOCK_START = /^(?:[-+*]|\d{1,9}[.)]|#{1,6}|>.*|=+|\|.*)$/;
const INSIDE_BLANK = /(?<=[^`\s]) +(?=[^`\s])/;
const BEFORE_RELATION = /(?<=[^`\s]) +(?=(?:[=≠≤≥<>≈≡≅∼∝∈⊂⊆→⇒⇔]|<=|>=|!=|~=|->|=>|<=>) )/;

const shownWidth = (set: string) => sacredTextWidth(shown(set));
const spanWidth = (span: string) => sacredTextWidth(span.replace(/^`+|`+$/g, ""));

function wordsOf(set: string, columns: number): Word[] {
  const words: Word[] = [];
  let open = false;
  let spaced = false;
  const add = (source: string, width: number) => {
    const last = words.at(-1);
    if (last && open) {
      last.source += source;
      last.width += width;
    } else if (last && spaced && BLOCK_START.test(source)) {
      last.source += ` ${source}`;
      last.width += width + 1;
    } else {
      words.push({ source, width, spaced });
    }
    [open, spaced] = [true, false];
  };
  const part = () => { [open, spaced] = [false, true]; };
  for (const { 0: piece, groups } of set.matchAll(PIECE)) {
    const { span, blank, sign } = groups!;
    if (blank) {
      part();
    } else if (span) {
      // Code and formulas stay whole unless that would leave half a line empty,
      // and then break before a relation sooner than anywhere else.
      const pieces = (text: string, at: RegExp) => (spanWidth(text) > columns / 2 ? text.split(at) : [text]);
      for (const [index, source] of pieces(span, BEFORE_RELATION).flatMap((text) => pieces(text, INSIDE_BLANK)).entries()) {
        if (index > 0) part();
        add(source, spanWidth(source));
      }
    } else if (sign) {
      open &&= CLOSING.test(sign);
      add(sign, sacredTextWidth(sign));
      open = false;
    } else {
      add(piece, shownWidth(piece));
    }
  }
  return words;
}

/** Set words in lines broken between them, the first after `first` and the others after `rest`. */
export function wrapped(set: string, first: string, rest: string, columns: number): string[] {
  const words = wordsOf(set, columns);
  const widthOf = (word: Word) => word.width + (word.spaced ? 1 : 0);
  // A line that fits keeps whatever spacing it was typed with.
  if (shownWidth(first) + words.reduce((sum, word) => sum + widthOf(word), 0) <= columns) return [`${first}${set.trim()}`.trimEnd()];
  const rows: string[] = [];
  let [row, used, empty] = [first, shownWidth(first), true];
  for (const word of words) {
    if (!empty && used + widthOf(word) > columns) {
      rows.push(row);
      [row, used, empty] = [rest, rest.length, true];
    }
    row += `${word.spaced && !empty ? " " : ""}${word.source}`;
    used += empty ? word.width : widthOf(word);
    empty = false;
  }
  return [...rows, row];
}
