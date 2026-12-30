/** What every language analyser reports, and the text helpers they share. */
import { lex, lineAt, matchBrackets, type Lexed } from "../lex.js";
import type { IndexedSymbol, SymbolKind } from "../types.js";

export interface SourceText extends Lexed {
  path: string;
  language: string;
  /** For each bracket in `code`, the offset of its partner; -1 elsewhere. */
  partner: Int32Array;
}

/** One name taken from another file. */
export interface ImportedName {
  /** As the target spells it: "default" for a default export, "*" for the module as a whole. */
  name: string;
  /** What this file calls it. */
  local: string;
}

export interface ImportFact {
  /** As written: a relative path, package, module path or qualified name. */
  specifier: string;
  line: number;
  names: ImportedName[];
  /** Set when the file passes these names on to whoever imports it. */
  reexport?: true;
  /** Set when only types are taken, so nothing of the target is needed while the program runs. */
  typeOnly?: true;
  /** Set when the import waits until a function runs. */
  deferred?: true;
  /** Set when the file is started as a program of its own, which shares no names with the one that starts it. */
  runs?: true;
  /** How the target is named, which decides how it is resolved. */
  form: "module" | "path" | "name" | "wildcard";
}

export interface FileFacts {
  symbols: IndexedSymbol[];
  imports: ImportFact[];
  /** Go package, Java or Kotlin package, C# or PHP namespace. */
  package?: string;
  /** Line of the program's entry: a `main` function or a `__main__` guard. */
  mainLine?: number;
  summary?: string;
  /** Local names the file exports under another name, such as `default`. */
  aliases?: ReadonlyMap<string, string>;
}

/** A declaration as an analyser finds it, by offset. */
export interface Declaration {
  name: string;
  kind: SymbolKind;
  /** Offset of the declaration, after any decorators or attributes. */
  at: number;
  /** Offset just past its last character. */
  end: number;
  /** Where its head stops: the start of its body, or `end`. */
  head?: number;
  /** Where to look for a leading comment when decorators come before `at`. */
  docAt?: number;
  /** The doc text itself, for languages that write it inside the body. */
  doc?: string;
  exported?: boolean;
  parent?: string;
}

const MAX_SIGNATURE = 160;
const MAX_DOC = 160;

export function readSource(path: string, input: string, language: string, jsx = false): SourceText {
  const lexed = lex(input, language, jsx);
  return { ...lexed, path, language, partner: matchBrackets(lexed.code) };
}

/** The next offset at or after `from` that holds something other than white space. */
export function skipSpace(code: string, from: number): number {
  let at = from;
  while (at < code.length && code.charCodeAt(at) <= 32) at += 1;
  return at;
}

/** The last offset before `from` that holds something other than white space, or -1. */
export function lastBefore(code: string, from: number): number {
  let at = from - 1;
  while (at >= 0 && code.charCodeAt(at) <= 32) at -= 1;
  return at;
}

/** Match a sticky pattern at one offset. */
export function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Offset past the bracket pair that opens at `at`; the end of the file when it never closes. */
export function afterPair(source: SourceText, at: number): number {
  const close = source.partner[at]!;
  return close > at ? close + 1 : source.code.length;
}

/** Declarations nested deeper than this are not looked into; real code stays far below it. */
const MAX_NESTING = 24;

/** Run a scanner that calls itself for nested bodies, without letting a hostile file exhaust the stack. */
export function nesting<Args extends unknown[]>(scan: (...args: Args) => void): (...args: Args) => void {
  let depth = 0;
  return (...args) => {
    if (depth >= MAX_NESTING) return;
    depth += 1;
    scan(...args);
    depth -= 1;
  };
}

/** Longest type list worth following. A stray `<` must not cost a walk through the rest of the file. */
const MAX_TYPE_LIST = 2000;
/** Most of a comment, paragraph or heading that is looked at: far more than one sentence needs. */
export const MAX_PROSE = 2000;

/** Offset past the angle brackets that open at `at`, or `at` when they are not a type list. */
export function afterAngles(source: SourceText, at: number): number {
  const { code } = source;
  const limit = Math.min(code.length, at + MAX_TYPE_LIST);
  let depth = 0;
  for (let index = at; index < limit; index += 1) {
    const char = code[index];
    if (char === "<") depth += 1;
    else if (char === ">" && code[index - 1] !== "=" && code[index - 1] !== "-") { depth -= 1; if (depth === 0) return index + 1; }
    else if (char === "(" || char === "[" || char === "{") index = afterPair(source, index) - 1;
    else if (char === ";" || char === ")" || char === "}") return at;
  }
  return at;
}

/** Cut text at a word boundary, marking the cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Source text between two offsets on one line, without its comments. */
export function headText(source: SourceText, from: number, to: number): string {
  let out = "";
  let at = from;
  for (const comment of source.comments) {
    if (comment.start >= to) break;
    if (comment.end <= at) continue;
    out += source.text.slice(at, Math.max(at, comment.start)) + " ";
    at = comment.end;
  }
  return (out + source.text.slice(at, to)).replace(/\s+/g, " ").trim();
}

const DIRECTIVE = /^(?:eslint|jshint|jslint|tslint|biome|prettier|istanbul|c8|v8|webpack|vite|noinspection|pylint|flake8|noqa|type:|mypy:|fmt:|isort:|yapf:|rubocop|frozen_string_literal|encoding:|coding[:=]|-\*-|shellcheck|clang-format|nolint|golangci|go:|\+build|line |region|endregion|@ts-|@flow|@format|@jsx|use strict|global |globals |exported |sourcemappingurl|vim:|swiftlint|swift-format|ktlint|spotless)/i;
const LICENCE = /\b(?:copyright|\(c\) \d{4}|©|spdx-license|licen[cs]ed (?:to|under)|all rights reserved|permission is hereby granted|mit licen[cs]e|apache licen[cs]e|bsd-style|gnu (?:lesser )?general public|mozilla public|see (?:the )?licen[cs]e|(?:the )?accompanying licen[cs]e|redistribution and use|licen[cs]e that can be found)\b/i;
const SEPARATOR = /^[-=*#~_+/\\<>|\s.]*$/;
/** Section labels that say nothing about the code under them. */
const LABEL = /^(?:module (?:dependencies|exports|variables)|dependencies|exports?|exposed?(?: .{1,40})?|constants?|(?:(?:external|internal|stdlib|standard|standard library|third[- ]party|local|other) )?(?:imports?|dependencies|modules|packages|libraries)|variables|types|helpers?|utils?|utilities|private|public|public api|internal|locals?|globals?|prototype|methods?|init|main|end|todo.*|fixme.*|xxx.*|hack.*|n\.?b\.?|noop|same as above|deprecated|ignore)[.:]?$/i;

/** Headers that only repeat the file's name. */
const FILE_NAME = /^[\w+@./-]+\.\w{1,8}$/;

/** The words of a comment, line by line, without comment markers. */
export function commentLines(raw: string): string[] {
  return raw.split("\n").map((line) => line.trim()
    .replace(/^(?:\/\*[*!]*|\/\/[/!]*|#+!?|--+|;+|"""|'''|=begin|=end)(?=\s|$|[^\s])/, "")
    .replace(/\*+\/$/, "").replace(/^\s*\*+(?!\*)(?=\s|$|[^*])/, "").trim());
}

const ENTITIES: Readonly<Record<string, string>> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

/** `*voice*`, `_voice_`, `**voice**` and `~~voice~~` without their marks; `snake_case`, `__init__`, `2 * 3` and anything in a code span stay. */
function withoutEmphasis(text: string): string {
  return text.split(/(`[^`]*`)/).map((part, at) => at % 2 ? part : part
    .replace(/(\*\*|__(?![a-z]+__)|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*\\])\*(?=[^\s*])([^*]*[^\s*])\*(?![\w*])/g, "$1")
    .replace(/(?<![\w\\])_(?=[^\s_])([^_]*[^\s_])_(?!\w)/g, "$1")).join("");
}

/** Mark-up that needs no closing tag to be told from a placeholder such as `<name>` or a type list such as `Map<K, V>`. */
const HTML = /^(?:a|abbr|b|big|blockquote|br|center|code|dd|del|details|div|dl|dt|em|figcaption|figure|font|footer|h[1-6]|header|hr|i|img|ins|kbd|li|mark|nobr|ol|p|para|picture|pre|q|remarks|s|samp|section|small|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|tt|u|ul|wbr)$/i;

/** Text without HTML and XML tags. What only looks like one stays, and so does anything in a code span. */
export function withoutTags(text: string): string {
  return text.split(/(`[^`]*`)/).map((part, at) => at % 2 ? part : part
    .replace(/<(\/?)([a-zA-Z][\w:-]*)((?:\s[^<>]*)?)\/?>/g, (tag, closing: string, name: string, attributes: string) => closing || HTML.test(name) || /=/.test(attributes) || text.includes(`</${name}>`) ? " " : tag)).join("");
}

/** What `{@link Vet#visits the visits}` and its like stand for: the label, or else the name as code. */
function inlineTag(tag: string, inner: string): string {
  const [, target = "", label = ""] = /^([^\s|(]+(?:\([^)]*\))?)[\s|]*([\s\S]*)$/.exec(inner.trim()) ?? [];
  if (/^(?:code|literal)$/i.test(tag)) return inner.includes("`") ? inner.trim() : `\`${inner.trim()}\``;
  const name = target.replace(/^#/, "").replace(/#/g, ".");
  return label.trim() || (/^https?:/.test(target) || name.includes("`") ? name : `\`${name}\``);
}

/** Characters nobody can see, other than the ones that end a line or stand for a space. */
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f]+/g;

/** Plain words from the mark-up used in documents and doc comments: only code spans stay. */
export function plainWords(text: string): string {
  return withoutEmphasis(withoutTags(text.slice(0, MAX_PROSE).replace(CONTROLS, "")
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, entity: string) => ENTITIES[entity]!)
    .replace(/\{?@inheritdoc\}?|<inheritdoc\s*\/>/gi, "")
    .replace(/\{@(link|linkcode|linkplain|code|literal|see|value)\s+([^{}]+)\}/g, (_, tag: string, inner: string) => inlineTag(tag, inner))
    .replace(/<see(?:also)?\s+cref="(?:[A-Z]:)?([^"]+)"\s*\/?>/g, "$1").replace(/<(?:paramref|typeparamref)\s+name="([^"]+)"\s*\/?>/g, "$1")
    .replace(/:(?:[a-z]+:)?[a-z]+:`~?([^`<]+?)(?:\s*<[^>]*>)?`/g, "`$1`").replace(/``([^`]+)``/g, "`$1`"))
    .replace(/\[!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])?\](?:\([^)]*\)|\[[^\]]*\])?|!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])?/g, " ").replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, "$1").replace(/\[([^[\]]+)\]\[[^[\]]*\]/g, "$1").replace(/\[(`[^`]+`|[\w:]+)\]/g, "$1").replace(/\[([A-Za-z_]\w+(?:\.[A-Za-z_]\w+)+)\]/g, "`$1`"))
    .replace(/\s+/g, " ").replace(/ (?=[.,;](?: |$))/g, "").trim();
}

/** Words that help no learner. A sentence with one of them is not quoted, in a list as little as in a question. */
const CRUDE = /\b(?:shit\w*|fuck\w*|crap\w*|damn\w*|bullshit|bitch\w*|asshole\w*|wtf)\b/i;

const ABBREVIATION = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|incl|resp|esp|Dr|Mr|Ms|St|No|Fig|Inc|Ltd|al)|\b[A-Z])\.$/;

/** The first sentence of some prose, at most `max` characters; empty when it holds no sentence worth showing. */
export function firstSentence(text: string, max = MAX_DOC): string {
  const words = plainWords(text);
  let end = words.length;
  // Whoever starts a comment with a small letter starts its other sentences with one too.
  for (const match of words.matchAll(/^[a-z]/.test(words) ? /[.!?]["')\]]?(?=\s|$)/g : /[.!?]["')\]]?(?=\s+["'(`[]?[A-Z0-9`]|$)/g)) {
    const upTo = match.index + match[0].length;
    if (upTo < 12 || ABBREVIATION.test(words.slice(0, match.index + 1))) continue;
    end = upTo;
    break;
  }
  const sentence = words.slice(0, end).replace(/[\s:;,-]+$/, "").trim();
  return sentence.length < 3 || !/[A-Za-zÀ-￿]{2}/.test(sentence) || LABEL.test(sentence) || FILE_NAME.test(sentence) || CRUDE.test(sentence) ? "" : clip(sentence, max);
}

/** The first useful sentence of a comment, or "" for licences, linter directives, separators and tag-only blocks. */
export function commentSentence(raw: string): string {
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(raw);
  const lines = commentLines(summary ? summary[1]! : raw);
  const paragraph: string[] = [];
  for (let line of lines) {
    const tag = /^[@\\](\w+)\b[:\s]*(.*)$/.exec(line);
    if (tag) {
      if (!/^(?:brief|description|desc|file|fileoverview|overview|summary|module|short|abstract|packagedocumentation)$/i.test(tag[1]!)) { if (paragraph.length) break; else continue; }
      if (tag[1] === "module" || tag[1]!.toLowerCase() === "packagedocumentation") continue;
      line = tag[2]!;
    }
    line = line.replace(/^MARK:\s*-?\s*/, "");
    if (!line || SEPARATOR.test(line) || DIRECTIVE.test(line) || (!paragraph.length && FILE_NAME.test(line))) { if (paragraph.length) break; else continue; }
    // Below its first line, the header of a file of types lists who wrote it, by name and address.
    if (paragraph.length && /^(?:original )?(?:definitions|project|authors?|maintainers?|contributors?)(?: by)?:/i.test(line)) break;
    // A fenced or indented example is not prose.
    if (/^(?:```|~~~|>>>|\$ )/.test(line)) { if (paragraph.length) break; else continue; }
    paragraph.push(line);
  }
  const text = paragraph.join(" ");
  // Commented-out code is not a description.
  if (LICENCE.test(text) || /[;{}]$|\)\s*\{|=>/.test(text)) return "";
  return firstSentence(text);
}

/** Index of the last comment that ends at or before `offset`, or -1. */
function commentBefore(source: SourceText, offset: number): number {
  const { comments } = source;
  let low = 0, high = comments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (comments[middle]!.end <= offset) low = middle + 1; else high = middle;
  }
  return low - 1;
}

/** The comment that sits directly above `offset`: a block, or a run of line comments with no gap. */
export function leadingComment(source: SourceText, offset: number): { start: number; text: string } | null {
  const { text, comments } = source;
  let at = commentBefore(source, offset);
  const last = comments[at];
  if (!last?.own) return null;
  const gap = text.slice(last.end, offset);
  // A blank line after a `/** … */` block is a habit of some projects; at the top of a file it sets the file's own comment apart.
  const isLoose = text.startsWith("/**", last.start) && /^[ \t]*\n[ \t]*\n[ \t]*$/.test(gap) && /\S/.test(source.code.slice(0, last.start));
  if (!isLoose && !/^[ \t]*\n?[ \t]*$/.test(gap)) return null;
  let start = last.start;
  if (!text.startsWith("/*", last.start)) {
    while (at > 0 && comments[at - 1]!.own && !text.startsWith("/*", comments[at - 1]!.start) && /^\n[ \t]*$/.test(text.slice(comments[at - 1]!.end, start))) { at -= 1; start = comments[at]!.start; }
  }
  return { start, text: text.slice(start, last.end) };
}

export function docBefore(source: SourceText, offset: number): string {
  const comment = leadingComment(source, offset);
  return comment ? commentSentence(comment.text) : "";
}

/**
 * The file's own description: a comment before any code that is not attached to
 * the first declaration. `isDeclaration` says whether the code at an offset
 * would own a comment directly above it, and `isClaimed` whether something that
 * is no code, such as a condition for the compiler, owns the comment between them.
 */
export function fileSummary(source: SourceText, isDeclaration: (offset: number) => boolean, isClaimed: (start: number, end: number) => boolean = () => false): string {
  const { text, code, comments } = source;
  let firstCode = skipSpace(code, 0);
  const strict = /^(["'])\s*\1;?/.exec(code.slice(firstCode, firstCode + 40));
  if (strict && /^["']use \w+["']/.test(text.slice(firstCode))) firstCode = skipSpace(code, firstCode + strict[0].length);
  let at = 0;
  while (at < comments.length && comments[at]!.start < firstCode) {
    // Take a run of adjacent line comments as one.
    const { start } = comments[at]!;
    let { end } = comments[at]!;
    const isBlock = text.startsWith("/*", start);
    while (!isBlock && at + 1 < comments.length && comments[at + 1]!.start < firstCode && !text.startsWith("/*", comments[at + 1]!.start) && /^\n[ \t]*$/.test(text.slice(end, comments[at + 1]!.start))) { at += 1; end = comments[at]!.end; }
    at += 1;
    // What a Python script needs to run is written as a comment, and says nothing about it.
    const raw = text.slice(start, end).replace(/^# \/\/\/ [\w-]+\n(?:#.*\n)*?# \/\/\/[ \t]*$/m, "");
    if (isClaimed(start, end)) continue;
    const attached = end <= firstCode && /^[ \t]*\n?[ \t]*$/.test(text.slice(end, firstCode)) && isDeclaration(firstCode);
    if (attached && !/@(?:fileoverview|file|module|overview|packageDocumentation)\b/.test(raw)) continue;
    const sentence = raw.startsWith("#!") && !raw.includes("\n") ? "" : commentSentence(raw.replace(/^#!.*\n/, ""));
    // One or two words label a group of lines; they do not describe a file.
    if (sentence.split(" ").length > 2) return sentence;
  }
  return "";
}

/** Collects declarations and turns offsets into the lines, signature and doc of an `IndexedSymbol`. */
export function createOutline(source: SourceText): { add(found: Declaration): IndexedSymbol; symbols: IndexedSymbol[] } {
  const symbols: IndexedSymbol[] = [];
  return {
    symbols,
    add(found) {
      const { name, kind, at, end, parent } = found;
      const line = lineAt(source.lineStarts, at);
      const endLine = Math.max(line, lineAt(source.lineStarts, Math.max(at, lastBefore(source.code, Math.min(end, source.code.length)))));
      const signature = signatureOf(headText(source, at, Math.min(found.head ?? end, at + 2000)), name, kind);
      const doc = found.doc ?? (docBefore(source, found.docAt ?? at) || (found.docAt === undefined ? "" : docBefore(source, at)));
      const symbol: IndexedSymbol = {
        name: clip(name, 200), kind, line, endLine,
        ...(found.exported ? { exported: true as const } : {}),
        ...(parent ? { parent: clip(parent, 200) } : {}),
        ...(signature ? { signature } : {}),
        ...(doc ? { doc } : {}),
      };
      symbols.push(symbol);
      return symbol;
    },
  };
}

/** Words that repeat what `kind` and `exported` already say. */
const HEAD_NOISE = /^(?:export\s+(?:default\s+)?|declare\s+)+/;
/** `const View = memo(function View(…) {`: the function says it all. */
const WRAPPED = /^(?:const|let|var)\s+\w+\s*=\s*[\w.]+(?:<[^(]*>)?\((?=(?:async\s+)?function\b)/;
const BARE_HEAD = /^(?:(?:pub(?:\([^)]*\))?|public|private|protected|internal|fileprivate|open|static|final|abstract|const|let|var|readonly|class|struct|enum|trait|interface|protocol|module|mod|type|typedef|union|object|namespace|record|function|func|fn|def|fun)\s+)*/;

function signatureOf(head: string, name: string, kind: SymbolKind): string {
  if (kind === "heading") return "";
  // A head spread over several lines reads as if it had been written on one, and what nobody can see is left out.
  const text = head.replace(CONTROLS, "").replace(HEAD_NOISE, "").replace(/(?:\s|=>|[{=:,])+$/, "").replace(WRAPPED, "").replace(/([([])\s+/g, "$1").replace(/,?\s+([)\]])/g, "$1").trim();
  const rest = text.replace(BARE_HEAD, "");
  return rest === name || rest === "" || rest === `${name} struct` || rest === `${name} interface` ? "" : clip(text, MAX_SIGNATURE);
}
