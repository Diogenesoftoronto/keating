/** Markdown and reStructuredText: headings are symbols, each covering the text up to the next heading of its own level or above. */
import { splitLines } from "../lex.js";
import type { IndexedSymbol } from "../types.js";
import { clip, firstSentence, MAX_PROSE, plainWords, withoutTags, type FileFacts } from "./source-text.js";

export interface Heading {
  title: string;
  level: number;
  /** 1-based, with the last line of the section. */
  line: number;
  endLine: number;
}

/** A heading's words without inline mark-up, anchors or badges. */
function headingText(raw: string): string {
  return clip(plainWords(raw.slice(0, MAX_PROSE).replace(/\s+#+\s*$/, "").replace(/\s*\{#[^}]*\}\s*$/, "").replace(/<a\s[^>]*>\s*<\/a>/g, "")).replace(/`/g, ""), 200);
}

/** Which lines are prose: false inside front matter, fenced code and HTML comments. */
function proseLines(lines: readonly string[]): boolean[] {
  let fence = "";
  let comment = false;
  let matter = lines[0]?.trim() === "---" && lines.slice(1, 60).some((line) => line.trim() === "---");
  return lines.map((line, at) => {
    if (matter) { if (at > 0 && line.trim() === "---") matter = false; return false; }
    if (comment) { if (line.includes("-->")) comment = false; return false; }
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length).trim()) fence = ""; return false; }
    if (mark) { fence = mark; return false; }
    if (/^\s*<!--/.test(line)) { comment = !line.includes("-->"); return false; }
    return true;
  });
}

export function markdownHeadings(text: string): Heading[] {
  const lines = splitLines(text);
  const isProse = proseLines(lines);
  const found: Array<Omit<Heading, "endLine">> = [];
  lines.forEach((line, at) => {
    if (!isProse[at]) return;
    const hashes = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    const html = hashes ? null : /^\s*<h([1-6])[^>]*>(.*?)(?:<\/h\1>\s*)?$/i.exec(line);
    // A line of "=" or "-" under a paragraph line makes it a heading.
    const under = !hashes && !html && at > 0 && isProse[at - 1] ? /^ {0,3}(=+|-{2,})[ \t]*$/.exec(line)?.[1] : undefined;
    if (under) {
      const above = lines[at - 1]!;
      if (above.trim() && !/^\s*(?:[-*+>|#]|\d+[.)]\s|<)/.test(above) && !above.includes("|") && (at < 2 || !lines[at - 2]!.trim() || !isProse[at - 2])) {
        const title = headingText(above);
        if (title) found.push({ title, level: under[0] === "=" ? 1 : 2, line: at });
      }
      return;
    }
    const title = headingText(hashes?.[2] ?? html?.[2] ?? "");
    if (title) found.push({ title, level: hashes ? hashes[1]!.length : Number(html![1]), line: at + 1 });
  });
  return withEnds(found, lines);
}

function withEnds(found: ReadonlyArray<Omit<Heading, "endLine">>, lines: readonly string[]): Heading[] {
  return found.map((heading, at) => {
    let next = at + 1;
    while (next < found.length && found[next]!.level > heading.level) next += 1;
    let endLine = next < found.length ? found[next]!.line - 1 : lines.length;
    while (endLine > heading.line && !lines[endLine - 1]!.trim()) endLine -= 1;
    return { ...heading, endLine };
  });
}

/** reStructuredText marks a title by a line of punctuation under it, and sometimes over it; levels follow first use. */
export function restructuredHeadings(text: string): Heading[] {
  const lines = splitLines(text);
  const styles: string[] = [];
  const found: Array<Omit<Heading, "endLine">> = [];
  for (let at = 1; at < lines.length; at += 1) {
    const under = /^([=\-`:'"~^_*+#<>.])\1{2,}\s*$/.exec(lines[at]!);
    const title = lines[at - 1]!;
    if (!under || !/^\S.*\w/.test(title) || title.startsWith("..") || lines[at]!.trim().length < Math.min(title.trim().length, 4)) continue;
    const over = lines[at - 2]?.trim() === lines[at]!.trim();
    if (at > 1 && !over && lines[at - 2]!.trim()) continue;
    const style = `${under[1]}${over ? 2 : 1}`;
    if (!styles.includes(style)) styles.push(style);
    found.push({ title: clip(plainWords(title).replace(/`/g, ""), 200), level: styles.indexOf(style) + 1, line: at });
    at += 1;
  }
  return withEnds(found, lines);
}

/** Headings, list items, tables, quotes, link definitions and directives. */
const NOT_PROSE = /^(?:#{1,6}(?:\s|$)|<h[1-6]|[-*+]\s|\d+[.)]\s|[|>]|:::|import\s|export\s|\[[^\]]+\]:|={2,}|-{2,}|\.\.\s|:\w+:)/i;

/** Lines read of a paragraph. Nobody quotes more of one. */
const MOST_LINES = 60;
/** A tag on a line of its own, whose text stands indented on the next one. */
const OPENS_A_BLOCK = /^\s*<(?:p|div|center|h[1-6]|blockquote)\b[^>]*>\s*$/i;

/** A paragraph joined into one line, and the lines it stands on. */
export interface Paragraph {
  words: string;
  startLine: number;
  endLine: number;
}

/**
 * The opening prose of a document: its first paragraphs that are not a badge
 * row, list, table, quote or raw HTML, each with its lines.
 */
export function proseParagraphs(text: string, limit: number): Paragraph[] {
  const lines = splitLines(text);
  const isProse = proseLines(lines);
  const found: Paragraph[] = [];
  const paragraph: string[] = [];
  const close = (after: number) => {
    const startLine = after - paragraph.length + 1;
    // Read as one text, because a link may begin on one line and end on the next.
    const words = plainWords(withoutTags(paragraph.slice(0, MOST_LINES).join(" "))).replace(/\s+/g, " ").trim();
    paragraph.length = 0;
    // A row of links is navigation, not a description.
    if (words && /[.!?:]|\w+\s+\w+\s+\w+\s+\w+/.test(words) && !/^(?:[^.]{1,40}[|•·]){2}/.test(words)) found.push({ words, startLine, endLine: after });
  };
  /** Whether a quoted line or two are the motto that many projects have under their title, and not a note, a poem or somebody's words. */
  const isMotto = (at: number) => {
    const isQuoted = (row: number) => /^\s{0,3}>/.test(lines[row] ?? "");
    if (found.length || !isQuoted(at)) return false;
    const first = isQuoted(at - 1) ? at - 1 : at;
    return !isQuoted(first - 1) && !isQuoted(first + 2) && /^\s*>\s*(?!(?:note|warning|tip|important|caution|info)\b)[^\s>[!"'“”*_]/i.test(lines[first]!);
  };
  for (let at = 0; at < lines.length && found.length < limit; at += 1) {
    const written = lines[at]!.slice(0, MAX_PROSE).trim();
    const line = isMotto(at) ? written.replace(/^>\s*/, "") : written;
    const words = plainWords(withoutTags(line));
    const isPlain = isProse[at] && /[A-Za-zÀ-￿]{2}/.test(words) && !NOT_PROSE.test(line) && !/^ {0,3}(?:=+|-{2,}|~{3,})\s*$/.test(lines[at + 1] ?? "")
      && (paragraph.length > 0 || !/^\s{2,}/.test(lines[at]!) || line.startsWith("<") || OPENS_A_BLOCK.test(lines[at - 1] ?? ""));
    if (isPlain) paragraph.push(line); else close(at);
  }
  close(lines.length);
  return found.slice(0, limit);
}

export function openingParagraph(text: string): string {
  return proseParagraphs(text, 1)[0]?.words ?? "";
}

/** A name that is also such a word, as in "Click is a Python package", is followed by what the thing is. */
const isPointer = (words: string): boolean => /^(?:(?:see|note|check|visit|read|click|looking|want|warning|important|download|latest|follow|join)\b(?! (?:is|are) (?:an?|the)\b)|(?:please|make sure|be sure|if you|for (?:more|the)|to (?:install|get|run)|this (?:readme|page|document)|welcome|english|deprecated|you can|located|available (?:at|on|from))\b)/i.test(words) || /https?:\/\/\S+$/.test(words) || (/:$/.test(words) && !/\b(?:is|are) (?:an?|the)\b/.test(words)) || words.length < 20;
/** "Welcome to Mustermann." before a sentence that says what Mustermann is. */
const WELCOME = /^Welcome to [^.!]{1,80}[.!] +(?=[A-Z`"'“])/;
const SAYS_WHAT = /\b(?:is|are|provides?|implements?|helps?|lets?|makes?|enables?|offers?|contains?|aims?|brings?|gives?|for)\b/i;

/**
 * The paragraphs that say what the thing is, the first of them being the one to
 * quote: one of the first two that is not a pointer elsewhere, or else the first
 * that describes something. What directly follows it is kept when it goes on
 * describing.
 */
export function describingParagraphs(text: string): Paragraph[] {
  const paragraphs = proseParagraphs(text, 8).map((paragraph) => ({ ...paragraph, words: paragraph.words.replace(WELCOME, "") }));
  const first = paragraphs.slice(0, 2).find(({ words }) => !isPointer(words)) ?? paragraphs.find(({ words }) => !isPointer(words) && SAYS_WHAT.test(words)) ?? paragraphs[0];
  if (!first) return [];
  const found = [first];
  for (const next of paragraphs.slice(paragraphs.indexOf(first) + 1)) {
    if (found.length === 3 || next.startLine - found.at(-1)!.endLine > 2 || next.endLine - first.startLine >= 12 || isPointer(next.words) || !SAYS_WHAT.test(next.words)) break;
    found.push(next);
  }
  return found;
}

/** The first of them, as a text of its own. */
export function describingParagraph(text: string): string {
  return (describingParagraphs(text)[0]?.words ?? "").replace(/:$/, ".");
}

export function analyseDocument(text: string, language: string): FileFacts {
  const headings = language === "restructuredtext" ? restructuredHeadings(text) : markdownHeadings(text);
  const open: Heading[] = [];
  const symbols: IndexedSymbol[] = headings.map((heading) => {
    while (open.length && open.at(-1)!.level >= heading.level) open.pop();
    const parent = open.at(-1)?.title;
    open.push(heading);
    return { name: heading.title, kind: "heading", line: heading.line, endLine: heading.endLine, ...(parent ? { parent } : {}) };
  });
  const summary = firstSentence(openingParagraph(text));
  return { symbols, imports: [], ...(summary ? { summary } : {}) };
}
