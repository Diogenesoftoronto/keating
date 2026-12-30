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
/** HTML that goes on up to the next empty line, and in which text may stand indented. */
const OPENS_HTML = /^\s*<(?:p|div|center|h[1-6]|blockquote|section|header)\b/i;

/** Tables laid out in HTML, which hold sponsors and pictures, and tags that go on over several lines keep their lines and lose what stands on them. */
function withoutLayout(text: string): string {
  const blank = (part: string) => part.replace(/[^\n]/g, " ");
  return text.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, blank)
    .replace(/<\/?[a-z][\w-]*\s[^<>`]*>/gi, (tag) => tag.includes("\n") && !/\n\s*\n/.test(tag) ? blank(tag) : tag);
}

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
  const lines = splitLines(withoutLayout(text));
  const isProse = proseLines(lines);
  let isHtml = false;
  /** A heading in HTML ends with its tag, which can be some lines further down. */
  let isHeading = false;
  const found: Paragraph[] = [];
  const paragraph: string[] = [];
  const close = (after: number) => {
    const startLine = after - paragraph.length + 1;
    // Read as one text, because a link may begin on one line and end on the next.
    const words = plainWords(withoutTags(paragraph.slice(0, MOST_LINES).join(" "))).replace(/\s+/g, " ").trim();
    paragraph.length = 0;
    // A row of links is navigation, not a description.
    if (words && (/[.!?:]|\w+\s+\w+\s+\w+\s+\w+/.test(words) || (words.match(/(?<![\w'’])[a-z]{2,}/g)?.length ?? 0) > 4) && !/^(?:[^.]{1,40}[|•·]){2}/.test(words)) found.push({ words, startLine, endLine: after });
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
    if (!written) isHtml = isHeading = false; else if (isProse[at] && OPENS_HTML.test(line)) isHtml = true;
    if (isHtml && /<h[1-6]\b/i.test(line)) isHeading = true;
    const isPlain = isProse[at] && !isHeading && /[A-Za-zÀ-￿]{2}/.test(words) && !NOT_PROSE.test(line) && !/^ {0,3}(?:=+|-{2,}|~{3,})\s*$/.test(lines[at + 1] ?? "")
      && (paragraph.length > 0 || isHtml || !/^\s{2,}/.test(lines[at]!) || line.startsWith("<"));
    if (/<\/h[1-6]>/i.test(line)) isHeading = false;
    if (isPlain) paragraph.push(line); else close(at);
  }
  close(lines.length);
  return found.slice(0, limit);
}

export function openingParagraph(text: string): string {
  return proseParagraphs(text, 1)[0]?.words ?? "";
}

/** A name that is also such a word, as in "Click is a Python package", is followed by what the thing is. */
const isPointer = (words: string): boolean => /^(?:(?:see|note|check|visit|read|click|looking|want|warning|important|download|latest|follow|join)\b(?! (?:is|are) (?:an?|the)\b)|(?:please|make sure|be sure|if you|for (?:more|the)|to (?:install|get|run|build)|this (?:readme|page|document)|welcome|english|deprecated|you can|located|available (?:at|on|from))\b)/i.test(words) || /https?:\/\/\S+$/.test(words) || (/:$/.test(words) && !SAYS_BEFORE_LIST.test(words)) || IS_NEWS.test(words);
/** Leads to a list, but says what the thing is before it does: "This folder holds documents from the following sources:". */
const SAYS_BEFORE_LIST = /\b(?:is|are) (?:an?|the)\b|^(?:this|the) (?:directory|folder|package|module|crate|library|project|repo(?:sitory)?) (?:contains|holds|provides|implements) (?!(?:the following|these|this|some|all)\b)/i;
/** News, notes in brackets and the sayings of others. */
const IS_NEWS = /^(?:(?:we['’]re|we are|i['’]m|i am)\s(?:\w+\s)?(?:excited|happy|proud|pleased|thrilled|delighted|glad|hiring|looking\sfor|moving)\b|(?:update|edit|news)\b[\s:(]*(?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|:)|meetings?\s(?:are|is|minutes)\b|work in progress\b|(?:still |currently )?under (?:active |heavy )?development\b|\(|["“][^"“”]*["”])/i;
/** Too short to say anything, unless it is a sentence of its own: "Little git extras." */
const isShort = (words: string): boolean => words.length < 20 && !(/[.!]$/.test(words) && words.split(/\s+/).length > 2);
/** "Welcome to Mustermann." before a sentence that says what Mustermann is. */
const WELCOME = /^Welcome to [^.!]{1,80}[.!] +(?=[A-Z`"'“])/;
const SAYS_WHAT = /\b(?:is|are|provides?|implements?|helps?|lets?|makes?|enables?|offers?|contains?|aims?|brings?|gives?|for)\b/i;
/** Headings of the parts that say what the thing is. */
const ABOUT = /\b(?:about|overview|introduction|intro|what|why|description|summary|pitch|features?|goals?|motivation|background|purpose)\b/i;
/** Headings of the parts about getting it, building it, its news and its people. What stands there is about that, and not about the thing. */
const ELSEWHERE = /\b(?:(?:un)?install\w*|set ?up|usage|us(?:e|ing)|start(?:ed|ing)|quick ?start|build\w*|compil\w+|requirements?|prerequisites?|dependenc\w+|versions?|support\w*|sponsor\w*|backers?|fund\w*|donat\w*|contribut\w*|develop(?:ment|ing)|test(?:s|ing)?|licen[cs]\w*|copyright|releas\w+|available|change ?log|changes|news|announc\w*|updates?|upgrad\w*|migrat\w*|download\w*|documentation|docs|links?|resources|community|contact|credits?|authors?|maintainers?|acknowledge?ments?|thanks|commands?|examples?|config\w*|faq|questions|screen ?(?:shots?|casts?)|demos?|meta|status|contents|security|roadmap|meetings?)\b/i;

/** Whether a paragraph opens with the name of the thing and goes on to say what that is. */
function namesIt(names: readonly string[]): (words: string) => boolean {
  const known = [...new Set(names.flatMap((name) => { const whole = name.split(/\s*[:|–—]\s|\s-\s/)[0]!.trim(); return [whole, whole.split(/\s+/)[0]!]; }))].filter((name) => name.length > 1 && !/^(?:the|an?|this|my|your)$/i.test(name));
  if (!known.length) return () => false;
  const spelled = known.map((name) => name.replace(/[^\w\s]/g, (sign) => /[-.]/.test(sign) ? "[-. ]?" : `\\${sign}`).replace(/_/g, "[-_ ]?").replace(/\s+/g, "\\s+"));
  const opens = new RegExp(`^(?:the )?["'\`“]?(?:${spelled.join("|")})["'\`”]?(?: \\([^)]{1,60}\\))?,?(?: \\w+ly)? (?:is|are|provides?|implements?|helps?|lets?|makes?|enables?|offers?|contains?|aims?|brings?|gives?|turns?|reads?|runs?)\\b`, "i");
  return (words) => opens.test(words);
}

/**
 * The paragraphs that say what the thing is, the first of them being the one to
 * quote: the one its package describes itself with too, one of the first two under
 * the title that is not a pointer elsewhere, or else one that opens with its name,
 * or the first that describes something. What directly follows it is kept when it
 * goes on describing. None when the document only tells how to get and use it.
 */
export function describingParagraphs(text: string, name = "", description = ""): Paragraph[] {
  const paragraphs = proseParagraphs(text, 12).map((paragraph) => ({ ...paragraph, words: paragraph.words.replace(WELCOME, "") }));
  const headings = markdownHeadings(text);
  const title = headings[0]?.level === 1 ? headings[0] : undefined;
  const sectionOf = ({ startLine }: Paragraph): string => { const last = headings.filter(({ line }) => line < startLine).at(-1); return !last || last === title ? "" : last.title; };
  const isAbout = (paragraph: Paragraph) => !ELSEWHERE.test(sectionOf(paragraph));
  const isDescribing = ({ words }: Paragraph) => !isPointer(words) && !isShort(words);
  const opening = paragraphs.filter((paragraph) => { const section = sectionOf(paragraph); return !section || (ABOUT.test(section) && !ELSEWHERE.test(section)); });
  const opens = namesIt([name, title?.title ?? ""]);
  const letters = (words: string) => words.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const own = letters(description);
  const first = (own.length > 15 ? paragraphs.find(({ words }) => letters(words).startsWith(own)) : undefined) ?? opening.slice(0, 2).find(isDescribing) ?? paragraphs.find((paragraph) => isDescribing(paragraph) && opens(paragraph.words))
    ?? paragraphs.slice(0, 8).find((paragraph) => isAbout(paragraph) && isDescribing(paragraph) && SAYS_WHAT.test(paragraph.words)) ?? opening.find(({ words }) => !isPointer(words));
  if (!first) return [];
  const found = [first];
  for (const next of paragraphs.slice(paragraphs.indexOf(first) + 1)) {
    if (found.length === 3 || next.startLine - found.at(-1)!.endLine > 2 || next.endLine - first.startLine >= 12 || !isDescribing(next) || !SAYS_WHAT.test(next.words)) break;
    found.push(next);
  }
  return found;
}

/** The first of them, as a text of its own. */
export function describingParagraph(text: string, name = "", description = ""): string {
  return (describingParagraphs(text, name, description)[0]?.words ?? "").replace(/:$/, ".");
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
