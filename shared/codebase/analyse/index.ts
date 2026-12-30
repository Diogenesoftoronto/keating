/** Turns one file's text into symbols, imports and simple measurements, whatever its language. */
import { languageOfPath, languageOfShebang } from "../classify.js";
import { normaliseNewlines } from "../hash.js";
import { lineAt, splitLines } from "../lex.js";
import type { IndexedSymbol } from "../types.js";
import { analyseC } from "./c.js";
import { analyseClasses } from "./classes.js";
import { analyseGo } from "./go.js";
import { analyseDocument } from "./markdown.js";
import { analysePython } from "./python.js";
import { analyseRuby } from "./ruby.js";
import { analyseRust } from "./rust.js";
import { analyseScript } from "./script.js";
import { analyseShell } from "./shell.js";
import { readSource, type FileFacts, type SourceText } from "./source-text.js";

/** Register an analyser here to give a language symbols and imports. */
const ANALYSERS: Readonly<Record<string, (source: SourceText) => FileFacts>> = {
  typescript: analyseScript, javascript: analyseScript, vue: analyseScript, svelte: analyseScript, astro: analyseScript,
  python: analysePython, go: analyseGo, rust: analyseRust, c: analyseC, cpp: analyseC,
  java: analyseClasses, kotlin: analyseClasses, csharp: analyseClasses, php: analyseClasses, swift: analyseClasses,
  ruby: analyseRuby, shell: analyseShell,
};

/** Languages whose files are documents, read as headings rather than code. */
const DOCUMENTS = new Set(["markdown", "restructuredtext"]);

/** What counts as a branch point, by language. */
const C_BRANCH = /\b(?:if|for|while|case|catch)\b|&&|\|\||\?(?![.:?),;=>(\]])/g;
const BRANCHES: Readonly<Record<string, RegExp>> = {
  typescript: /\b(?:if|for|while|case|catch)\b|&&|\|\||\?\?|(?<!\?)\?(?![.:?),;=>(\]])/g,
  python: /\b(?:if|elif|for|while|except|case|and|or)\b/g,
  go: /\b(?:if|for|case)\b|&&|\|\|/g,
  rust: /\b(?:if|for|while|loop)\b|&&|\|\||=>/g,
  kotlin: /\b(?:if|for|while|when|catch)\b|&&|\|\||\?:/g,
  swift: /\b(?:if|guard|for|while|case|catch)\b|&&|\|\||\?\?|\s\?\s/g,
  ruby: /\b(?:if|elsif|unless|for|while|until|when|rescue|and|or)\b|&&|\|\||\s\?\s/g,
  shell: /\b(?:if|elif|for|while|until)\b|&&|\|\||;;/g,
};

/** How many branch points some code has whose comments and strings are blanked. */
export function branchesIn(code: string, language: string | null): number {
  const rule = BRANCHES[/^(?:javascript|vue|svelte|astro)$/.test(language ?? "") ? "typescript" : language ?? ""] ?? C_BRANCH;
  return code.match(rule)?.length ?? 0;
}

/** One file's analysis, before its imports are resolved. */
export interface Analysis {
  language: string | null;
  lines: number;
  code: number;
  comments: number;
  complexity: number;
  facts: FileFacts;
  /** The text with comments and string contents blanked, for finding references; "" for files that are not code. */
  masked: string;
  lineStarts: number[];
}

/** The language a file is written in, from its name or, failing that, its `#!` line. */
export function languageOf(path: string, text: string): string | null {
  return languageOfPath(path) ?? languageOfShebang(text);
}

/** Read code the way its analyser does. Markup is only possible in some script files. */
export function readCode(path: string, text: string, language: string): SourceText {
  return readSource(path, text, language, language === "javascript" || /\.tsx$/i.test(path));
}

export function analyseText(path: string, input: string, language = languageOf(path, input)): Analysis {
  const analyser = language === null ? undefined : ANALYSERS[language];
  if (language !== null && DOCUMENTS.has(language)) {
    const text = normaliseNewlines(input);
    const lines = splitLines(text);
    return { language, lines: lines.length, code: lines.filter((line) => line.trim()).length, comments: 0, complexity: 1, facts: analyseDocument(text, language), masked: "", lineStarts: [] };
  }
  const source = readCode(path, input, language ?? "text");
  const { code, comments } = countLines(source);
  const branches = analyser ? branchesIn(source.code, language) : 0;
  return {
    language, lines: splitLines(source.text).length, code, comments, complexity: branches + 1,
    facts: analyser ? analyser(source) : { symbols: [], imports: language === "html" ? pageScripts(source) : [] },
    masked: analyser ? source.code : "", lineStarts: analyser ? source.lineStarts : [],
  };
}

/** The scripts a web page loads from its own site: for a web app, that is where the program starts. */
function pageScripts({ text, lineStarts }: SourceText): FileFacts["imports"] {
  return [...text.matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']([^"'?#\s{}<>]+)/gi)].filter(([, target]) => !/^(?:[\w.+-]+:|\/\/)/.test(target!))
    .map((match) => ({ specifier: /^[./]/.test(match[1]!) ? match[1]! : `./${match[1]}`, line: lineAt(lineStarts, match.index), names: [], form: "module" as const }));
}

/** Lines holding code, and lines holding nothing but comment. */
function countLines({ text, comments, lineStarts }: SourceText): { code: number; comments: number } {
  let code = 0;
  let commented = 0;
  let next = 0;
  for (let row = 0; row < lineStarts.length; row += 1) {
    const from = lineStarts[row]!;
    const to = lineStarts[row + 1] ?? text.length;
    while (next < comments.length && comments[next]!.end <= from) next += 1;
    let hasCode = false;
    let hasComment = false;
    let at = from;
    for (let index = next; index < comments.length && comments[index]!.start < to; index += 1) {
      const { start, end } = comments[index]!;
      if (start > at && /\S/.test(text.slice(at, start))) hasCode = true;
      if (/\S/.test(text.slice(Math.max(from, start), Math.min(to, end)))) hasComment = true;
      at = Math.max(at, end);
    }
    if (at < to && /\S/.test(text.slice(at, to))) hasCode = true;
    if (hasCode) code += 1; else if (hasComment) commented += 1;
  }
  return { code, comments: commented };
}

/** One file's outline: every symbol it defines, with nothing dropped for size. */
export interface FileOutline {
  language: string | null;
  lines: number;
  code: number;
  comments: number;
  complexity: number;
  summary?: string;
  symbols: IndexedSymbol[];
}

/**
 * Outline a single file from its text. An index drops the least important
 * symbols of a large repository to stay small; this gives them back when a
 * reader opens the file. Usage counts (`uses`) need the whole repository and
 * are absent here.
 */
export function analyseFile(path: string, text: string): FileOutline {
  const { language, lines, code, comments, complexity, facts } = analyseText(path, text);
  return { language, lines, code, comments, complexity, ...(facts.summary ? { summary: facts.summary } : {}), symbols: facts.symbols };
}
