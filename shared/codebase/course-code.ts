/**
 * Reads an index and its texts the way a course needs them: which function calls
 * which, who takes a name, what a body is made of, and citations for all of it.
 * It answers only what the text settles. A call it cannot place is left out
 * rather than guessed, because a lesson would teach the guess.
 */
import { analyseFile, readCode } from "./analyse/index.js";
import { headText, type SourceText } from "./analyse/source-text.js";
import { baseName, directoryOf } from "./classify.js";
import { GAP } from "./course-types.js";
import { shortHash } from "./hash.js";
import { lineAt, splitLines } from "./lex.js";
import type { Citation, CodebaseIndex, FileTexts, IndexedFile, IndexedSymbol, QuestionCode } from "./types.js";
import { MAX_EXCERPT_LINES } from "./validate.js";

/** One declaration: a file by its position in the index, and a symbol in it. */
export interface Site {
  file: number;
  symbol: IndexedSymbol;
}

export interface Call {
  /** What is called, as it is written there. */
  name: string;
  line: number;
  target: Site;
}

export interface Use {
  file: number;
  /** The line that uses the name; the import when nothing else does. */
  line: number;
}

/** A function taken apart into the statements of its body. */
export interface Body {
  /** The lines that open it, without a docstring. */
  head: string;
  statements: string[];
  /** The statements with comments and strings blanked. */
  code: string[];
  tail: string;
}

/** Languages in which a method calls its neighbours without naming the object. */
const IMPLICIT_SELF = new Set(["java", "kotlin", "csharp", "swift", "ruby", "cpp"]);
const SELF = new Set(["this", "self", "Self", "cls", "$this", "static"]);
const NOT_CALLS = new Set([
  "if", "for", "while", "switch", "return", "catch", "function", "func", "fun", "fn", "def", "typeof", "await", "sizeof", "super", "elif", "else", "raise", "throw", "yield",
  "lambda", "defer", "go", "case", "unless", "until", "async", "import", "require", "using", "foreach", "not", "and", "or", "in",
]);
const CONSTRUCTORS = new Set(["constructor", "__init__", "initialize", "init", "__construct", "new"]);
/** Files a re-exported name is followed through. */
const MAX_HOPS = 6;
const NO_BODY: [number, number] = [0, 0];

const patterns = new Map<string, RegExp>();
/** A whole name, in code or in prose. */
export function wordOf(name: string): RegExp {
  let pattern = patterns.get(name);
  if (!pattern) {
    if (patterns.size > 5000) patterns.clear();
    patterns.set(name, pattern = new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`));
  }
  return pattern;
}
export const everyWord = (name: string) => new RegExp(wordOf(name).source, "g");
export const isFunction = (symbol: IndexedSymbol) => symbol.kind === "function" || symbol.kind === "method";
const isType = (symbol: IndexedSymbol) => symbol.kind === "class" || symbol.kind === "struct" || symbol.kind === "interface" || symbol.kind === "trait" || symbol.kind === "enum";

/** Take a name out of code, comments and strings alike, so nothing on the screen gives it away. */
export const hide = (text: string, name: string) => text.replace(everyWord(name), GAP);

export class CourseCode {
  readonly files: readonly IndexedFile[];
  readonly #texts: FileTexts;
  readonly #lines = new Map<number, string[] | null>();
  readonly #sources = new Map<number, SourceText | null>();
  readonly #symbols = new Map<number, IndexedSymbol[]>();
  readonly #taken = new Map<number, Map<string, Site | null>>();
  readonly #calls = new Map<string, Call[]>();
  readonly #at: Map<string, number>;
  readonly #importers: number[][];
  readonly #modules: number[][];
  #takers: Map<string, Array<{ file: number; to: number; line: number }>> | undefined;

  constructor(readonly index: CodebaseIndex, texts: FileTexts) {
    this.files = index.files;
    this.#texts = texts;
    this.#at = new Map(index.files.map((file, at) => [file.path, at]));
    this.#importers = index.files.map(() => []);
    this.#modules = index.modules.map(() => []);
    index.files.forEach((file, at) => {
      this.#modules[file.module]!.push(at);
      for (const edge of file.imports) this.#importers[edge.to]!.push(at);
    });
  }

  /** Files that depend on a file. */
  importers(file: number): readonly number[] { return this.#importers[file]!; }
  filesOf(module: number): readonly number[] { return this.#modules[module]!; }

  file(path: string): number | undefined { return this.#at.get(path); }

  /** The lines of a file, or null when its text is not at hand. */
  lines(file: number): string[] | null {
    let lines = this.#lines.get(file);
    if (lines === undefined) {
      const text = this.#texts.get(this.files[file]!.path);
      lines = text === undefined ? null : splitLines(text);
      this.#lines.set(file, lines);
    }
    return lines;
  }

  /** The text with comments and strings blanked, for files that are code. */
  source(file: number): SourceText | null {
    let source = this.#sources.get(file);
    if (source === undefined) {
      const { path, language } = this.files[file]!;
      const text = this.#texts.get(path);
      source = text === undefined || language === null ? null : readCode(path, text, language);
      this.#sources.set(file, source);
    }
    return source;
  }

  /** Every symbol of a file. A large index leaves out comments, then symbols, which the text gives back. */
  symbols(file: number): IndexedSymbol[] {
    let symbols = this.#symbols.get(file);
    if (!symbols) {
      const entry = this.files[file]!;
      const text = entry.symbolsOmitted || !entry.symbols.some((symbol) => symbol.doc || symbol.signature) ? this.#texts.get(entry.path) : undefined;
      const uses = new Map(entry.symbols.map((symbol) => [`${symbol.name}:${symbol.line}`, symbol.uses]));
      symbols = text === undefined ? entry.symbols : analyseFile(entry.path, text).symbols.map((symbol) => {
        const count = uses.get(`${symbol.name}:${symbol.line}`);
        return count ? { ...symbol, uses: count } : symbol;
      });
      this.#symbols.set(file, symbols);
    }
    return symbols;
  }

  cite(file: number, startLine: number, endLine: number): Citation | null {
    const lines = this.lines(file);
    if (!lines || startLine < 1 || endLine < startLine || endLine > lines.length) return null;
    return { path: this.files[file]!.path, startLine, endLine, sha: this.index.repo.sha, excerptHash: shortHash(lines.slice(startLine - 1, endLine).join("\n")) };
  }

  /** A declaration's own lines, cut to what an excerpt may hold. */
  citeSite({ file, symbol }: Site): Citation | null {
    return this.cite(file, symbol.line, Math.min(symbol.endLine, symbol.line + MAX_EXCERPT_LINES - 1));
  }

  excerpt(file: number, startLine: number, endLine: number): QuestionCode | null {
    const lines = this.lines(file);
    if (!lines || startLine < 1 || endLine > lines.length) return null;
    const { path, language } = this.files[file]!;
    return { path, startLine, language, text: lines.slice(startLine - 1, endLine).join("\n") };
  }

  /** Functions and methods of a file, in order. */
  functions(file: number): Site[] {
    return this.symbols(file).filter(isFunction).map((symbol) => ({ file, symbol }));
  }

  /** The innermost function a line belongs to. */
  functionAt(file: number, line: number): Site | null {
    let found: IndexedSymbol | null = null;
    for (const symbol of this.symbols(file)) if (isFunction(symbol) && symbol.line <= line && symbol.endLine >= line && (!found || symbol.line >= found.line)) found = symbol;
    return found && { file, symbol: found };
  }

  /** Masked code of a declaration, with the offset it starts at. */
  masked({ file, symbol }: Site): { code: string; from: number } | null {
    const source = this.source(file);
    const from = source?.lineStarts[symbol.line - 1];
    if (!source || from === undefined) return null;
    return { code: source.code.slice(from, source.lineStarts[symbol.endLine] ?? source.code.length), from };
  }

  /** Where a file's name is declared, following files that only pass it on. */
  declaration(file: number, name: string, hops = 0): Site | null {
    const symbols = this.symbols(file).filter((symbol) => symbol.name === name && !symbol.parent && symbol.kind !== "heading");
    const own = symbols.find((symbol) => symbol.exported) ?? symbols[0];
    if (own) return { file, symbol: own };
    if (hops >= MAX_HOPS) return null;
    for (const edge of this.files[file]!.imports) {
      if (!edge.names?.includes(name)) continue;
      const found = this.declaration(edge.to, name, hops + 1);
      if (found) return found;
    }
    return null;
  }

  /** Names a file takes from others, by the name it calls them; null where two files offer the same one. */
  taken(file: number): Map<string, Site | null> {
    let taken = this.#taken.get(file);
    if (!taken) {
      taken = new Map();
      for (const edge of this.files[file]!.imports) for (const name of edge.names ?? []) {
        const site = this.declaration(edge.to, name);
        const known = taken.get(name);
        if (site) taken.set(name, known === undefined || (known && same(known, site)) ? site : null);
      }
      this.#taken.set(file, taken);
    }
    return taken;
  }

  /** Files that take a declaration by name, tests included, best connected first. */
  users(site: Site): Use[] {
    if (!this.#takers) {
      this.#takers = new Map();
      this.files.forEach((file, at) => {
        for (const edge of file.imports) for (const name of edge.names ?? []) {
          const list = this.#takers!.get(name);
          const entry = { file: at, to: edge.to, line: edge.line };
          if (list) list.push(entry); else this.#takers!.set(name, [entry]);
        }
      });
    }
    const users = new Map<number, number>();
    for (const { file, to, line } of this.#takers.get(site.symbol.name) ?? []) {
      if (file === site.file || users.has(file)) continue;
      const declared = to === site.file ? site : this.declaration(to, site.symbol.name);
      if (declared && same(declared, site)) users.set(file, line);
    }
    return [...users].map(([file, line]) => ({ file, line: this.useLine(file, site.symbol.name) ?? line }))
      .sort((a, b) => this.files[b.file]!.rank - this.files[a.file]!.rank || a.file - b.file);
  }

  /** Whether a file's code writes a name at all. Unknown text counts as yes, so nothing is claimed about it. */
  mentions(file: number, name: string): boolean {
    const source = this.source(file);
    return !source || wordOf(name).test(source.code);
  }

  /** The first line that puts a name to use, past the import that brought it in. */
  useLine(file: number, name: string): number | null {
    const source = this.source(file);
    if (!source) return null;
    const brought = Math.max(0, ...this.files[file]!.imports.filter((edge) => !edge.reference).map((edge) => edge.line));
    let first: number | null = null;
    for (const match of source.code.matchAll(everyWord(name))) {
      const line = lineAt(source.lineStarts, match.index);
      if (line > brought || /^\s*(?:::)?[(<]/.test(source.code.slice(match.index + name.length, match.index + name.length + 6))) return line;
      first ??= line;
    }
    return first;
  }

  /** The calls inside a function whose target the text settles, in the order they are written. */
  calls(site: Site): Call[] {
    const key = `${site.file}:${site.symbol.line}:${site.symbol.name}`;
    const known = this.#calls.get(key);
    if (known) return known;
    const calls: Call[] = [];
    this.#calls.set(key, calls);
    const view = this.masked(site);
    const source = this.source(site.file);
    if (!view || !source) return calls;
    const { code, from } = view;
    const receivers = this.#receivers(site, code);
    const bound = boundIn(code);
    for (const match of code.matchAll(/(?<![\w$.]|::|->)(?:(\$?[A-Za-z_][\w$]*)\s*(\?\.|\.|::|->)\s*)?(#?[A-Za-z_$][\w$]*[!?]?)\s*(?:(?:::)?<[^<>(){};]{0,80}>)?\s*\(/g)) {
      const [, qualifier, , name] = match as unknown as [string, string | undefined, string | undefined, string];
      const at = match.index + match[0].lastIndexOf(name);
      if (NOT_CALLS.has(name) || /\b(?:function|func|fun|fn|def|sub)\s+$/.test(code.slice(Math.max(0, match.index - 12), match.index))) continue;
      const line = lineAt(source.lineStarts, from + at);
      if (line === site.symbol.line && name === site.symbol.name) continue;
      const target = this.#resolve(site, bound, name, qualifier, receivers);
      // A function declared inside this one is already on the screen.
      if (target && !(target.file === site.file && target.symbol.line >= site.symbol.line && target.symbol.endLine <= site.symbol.endLine)) calls.push({ name, line, target });
    }
    if (source.language === "ruby" && site.symbol.parent) {
      // Ruby needs no brackets to call a method. Its own name is enough, unless the function binds it, or it differs from another in its last mark only.
      const methods = this.symbols(site.file).filter((symbol) => symbol.parent === site.symbol.parent && isFunction(symbol));
      const beside = new Map(methods.filter(({ name }) => name !== site.symbol.name && !methods.some((other) => other.name === `${name}!` || other.name === `${name}?`)).map((symbol) => [symbol.name, symbol]));
      for (const { 1: name, index } of code.matchAll(/(?<![\w$.@:&])(?:self\.)?([a-z_]\w*[!?]?)(?![\w(:!?]|\s*(?:=(?![=~])|[-+*/|&]{1,2}=))/g)) {
        const symbol = beside.get(name!);
        if (symbol && !bound.has(name!)) calls.push({ name: name!, line: lineAt(source.lineStarts, from + index), target: { file: site.file, symbol } });
      }
      calls.sort((a, b) => a.line - b.line);
    }
    return calls;
  }

  #resolve(site: Site, bound: ReadonlySet<string>, name: string, qualifier: string | undefined, receivers: ReadonlyMap<string, Site>): Site | null {
    const { file, symbol } = site;
    const language = this.files[file]!.language ?? "";
    const own = this.symbols(file);
    const method = (owner: Site) => {
      const found = this.symbols(owner.file).find((one) => one.name === name && one.parent === owner.symbol.name && isFunction(one));
      return found ? { file: owner.file, symbol: found } : null;
    };
    if (qualifier === undefined) {
      if (bound.has(name)) return null;
      const top = own.find((one) => one.name === name && !one.parent && (isFunction(one) || isType(one)));
      if (top) return { file, symbol: top };
      if (symbol.parent && IMPLICIT_SELF.has(language)) {
        const beside = own.find((one) => one.name === name && one.parent === symbol.parent && isFunction(one));
        if (beside) return { file, symbol: beside };
      }
      const taken = this.taken(file).get(name) ?? null;
      return taken && (isFunction(taken.symbol) || isType(taken.symbol)) ? taken : null;
    }
    if (SELF.has(qualifier) && symbol.parent) return method({ file, symbol: { ...symbol, name: symbol.parent } });
    const receiver = receivers.get(qualifier);
    if (receiver) return method(receiver);
    const type = own.find((one) => one.name === qualifier && isType(one));
    if (type) return method({ file, symbol: type });
    const taken = this.taken(file).get(qualifier);
    if (taken && isType(taken.symbol)) return method(taken);
    if (bound.has(qualifier)) return null;
    // `config.load(` where the file imports `config` and takes `load` from it.
    const lines = this.lines(file);
    const through = this.files[file]!.imports.filter((edge) => edge.names?.includes(name) && !edge.reference
      && (wordOf(qualifier).test(lines?.[edge.line - 1] ?? "") || [baseName(this.files[edge.to]!.path).replace(/\.\w+$/, ""), baseName(directoryOf(this.files[edge.to]!.path))].includes(qualifier)));
    const found = [...new Set(through.map((edge) => this.declaration(edge.to, name)))].filter((one) => one !== null);
    const [first] = found;
    return first && found.every((one) => same(one, first)) && (isFunction(first.symbol) || isType(first.symbol)) ? first : null;
  }

  /** Local names whose class the function itself states: `const app = new App()`, `app: App`, `func (s *Server)`. */
  #receivers({ file, symbol }: Site, code: string): Map<string, Site> {
    const found = new Map<string, Site>();
    const types = new Map<string, Site | null>();
    const typeOf = (name: string): Site | null => {
      if (!types.has(name)) {
        const own = this.symbols(file).find((one) => one.name === name && isType(one));
        const taken = this.taken(file).get(name);
        types.set(name, own ? { file, symbol: own } : taken && isType(taken.symbol) ? taken : null);
      }
      return types.get(name)!;
    };
    const add = (name: string | undefined, type: string | undefined) => { const site = name && type ? typeOf(type) : null; if (site) found.set(name!, site); };
    for (const [, name, type] of code.matchAll(/\b(\w+)\s*(?::[^=;(){}]{1,80})?=\s*(?:await\s+)?new\s+([A-Z]\w*)\s*[(<]/g)) add(name, type);
    for (const [, name, type] of code.matchAll(/\b(\w+)\s*:\s*&?(?:mut\s+)?([A-Z]\w*)\b(?!\s*[.<:|&[])/g)) add(name, type);
    if (this.files[file]!.language === "python") for (const [, name, type] of code.matchAll(/^\s*(\w+)\s*(?::[^=\n]{1,80})?=\s*([A-Z]\w*)\(/gm)) add(name, type);
    if (this.files[file]!.language === "rust") for (const [, name, type] of code.matchAll(/\blet\s+(?:mut\s+)?(\w+)\s*=\s*([A-Z]\w*)::\w+\(/g)) add(name, type);
    if (this.files[file]!.language === "go") {
      const receiver = /^\s*func\s*\(\s*(\w+)\s+\*?(\w+)/.exec(code);
      // Go methods sit beside their type under the type's name, wherever the type itself is declared.
      if (receiver && symbol.parent) found.set(receiver[1]!, { file, symbol: { ...symbol, name: symbol.parent } });
      for (const [, name, type] of code.matchAll(/\b(\w+)\s*:=\s*&?([A-Z]\w*)\{/g)) add(name, type);
    }
    return found;
  }

  /** The function to step into when a class is called: its constructor, when it writes one. */
  entered({ file, symbol }: Site): Site | null {
    if (isFunction(symbol)) return { file, symbol };
    const made = this.symbols(file).find((one) => one.parent === symbol.name && CONSTRUCTORS.has(one.name) && one.line >= symbol.line && one.endLine <= symbol.endLine);
    return made ? { file, symbol: made } : null;
  }

  /** Lines of the declarations a function's early ends are written on: `throw`, `raise`, a returned error. */
  exits(site: Site): number[] {
    const view = this.masked(site);
    const source = this.source(site.file);
    if (!view || !source) return [];
    return [...view.code.matchAll(/(?<![\w$.])(?:throw|raise|panic!?|bail!)(?=\s|\()/g)].map((match) => lineAt(source.lineStarts, view.from + match.index));
  }

  /** The declaration head as one line, without what the index already cut away. */
  signature({ file, symbol }: Site): string {
    if (symbol.signature) return symbol.signature;
    const source = this.source(file);
    const from = source?.lineStarts[symbol.line - 1];
    return source && from !== undefined ? headText(source, from, source.lineStarts[symbol.line] ?? source.text.length).replace(/[\s{:]+$/, "") : symbol.name;
  }

  /**
   * Take a function apart into the statements at the first level of its body.
   * Null when the body is an expression, or is laid out in a way that leaves
   * the cut in doubt.
   */
  body({ file, symbol }: Site): Body | null {
    const source = this.source(file);
    const lines = this.lines(file);
    if (!source || !lines) return null;
    const { language } = source;
    const [headEnd, first] = language === "python" ? this.#pythonBody(source, symbol) : language === "ruby" ? [symbol.line, symbol.line + 1] : this.#braceBody(source, symbol);
    if (!first) return null;
    const last = language === "python" ? symbol.endLine : symbol.endLine - 1;
    if (last < first) return null;
    const code = source.code.split("\n").slice(first - 1, last);
    const written = lines.slice(first - 1, last);
    const indent = (line: string) => /^\s*/.exec(line)![0];
    const base = indent(written.find((line) => line.trim()) ?? "");
    const statements: string[][] = [];
    const maskedStatements: string[][] = [];
    /** Comment lines waiting for the statement they introduce. */
    let waiting: string[] = [];
    let depth = 0;
    let open = false;
    for (let at = 0; at < written.length; at += 1) {
      const line = written[at]!;
      const masked = code[at]!.trim();
      if (!line.trim()) { if (depth > 0) statements.at(-1)?.push(""); continue; }
      if (!line.startsWith(base)) return null;
      const continues = depth > 0 || open || (statements.length > 0 && (indent(line).length > base.length || /^(?:[}\])]|\.(?!\.)|\?|:(?!:)|&&|\|\||[+*/%|]|-(?!-)|,|else\b|catch\b|finally\b|elif\b|except\b|rescue\b|ensure\b|elsif\b|end\b)/.test(masked)));
      if (!masked && !continues) { waiting.push(line); continue; }
      if (!continues) { statements.push([]); maskedStatements.push([]); }
      if (!statements.length) return null;
      if (waiting.length) { statements.at(-1)!.push(...waiting); waiting = []; }
      statements.at(-1)!.push(line);
      maskedStatements.at(-1)!.push(code[at]!);
      for (const char of masked) { if (char === "(" || char === "[" || char === "{") depth += 1; else if (char === ")" || char === "]" || char === "}") depth -= 1; }
      if (depth < 0) return null;
      open = depth === 0 && masked !== "" && (/(?:[=+\-*/%&|<,(?]|=>|\\)$/.test(masked) || (language !== "python" && language !== "ruby" && masked.endsWith(":"))) && !/(?:\+\+|--)$/.test(masked);
    }
    if (depth !== 0 || waiting.length) return null;
    return {
      head: lines.slice(symbol.line - 1, headEnd).join("\n"),
      statements: statements.map((statement) => { while (!statement.at(-1)) statement.pop(); return statement.join("\n"); }),
      code: maskedStatements.map((statement) => statement.join("\n")),
      tail: lines.slice(last, symbol.endLine).join("\n"),
    };
  }

  /** Last line of the head and first of the body, for a function whose braces stand at the end and the start of their lines. */
  #braceBody(source: SourceText, symbol: IndexedSymbol): [number, number] {
    const from = source.lineStarts[symbol.line - 1]!;
    const to = source.lineStarts[symbol.endLine] ?? source.code.length;
    for (let at = from; at < to; at += 1) {
      if (source.code[at] !== "{") continue;
      const close = source.partner[at]!;
      if (close < 0 || lineAt(source.lineStarts, close) !== symbol.endLine) continue;
      const line = lineAt(source.lineStarts, at);
      const after = source.code.slice(at + 1, source.lineStarts[line] ?? to).trim();
      const before = source.code.slice(source.lineStarts[symbol.endLine - 1]!, close).trim();
      return after || before || line >= symbol.endLine ? NO_BODY : [line, line + 1];
    }
    return NO_BODY;
  }

  /** The same for Python, whose body starts past the docstring. */
  #pythonBody(source: SourceText, symbol: IndexedSymbol): [number, number] {
    let at = source.lineStarts[symbol.line - 1]!;
    const end = source.lineStarts[symbol.endLine] ?? source.code.length;
    while (at < end && source.code[at] !== ":") at = source.code[at] === "(" || source.code[at] === "[" || source.code[at] === "{" ? Math.max(at, source.partner[at]!) + 1 : at + 1;
    const line = lineAt(source.lineStarts, at);
    if (at >= end || source.code.slice(at + 1, source.lineStarts[line] ?? end).trim() || line >= symbol.endLine) return NO_BODY;
    const next = source.code.slice(source.lineStarts[line]!, end);
    const doc = /^\s*[rRbBuU]*("""|'''|"|')/.exec(next);
    if (!doc) return [line, line + 1];
    const close = next.indexOf(doc[1]!, doc[0].length);
    if (close < 0) return NO_BODY;
    const last = lineAt(source.lineStarts, source.lineStarts[line]! + close);
    return last >= symbol.endLine ? NO_BODY : [line, last + 1];
  }
}

export const same = (a: Site, b: Site) => a.file === b.file && a.symbol.line === b.symbol.line && a.symbol.name === b.symbol.name;

/** Names a function may give a meaning of its own, as a parameter or a variable. Errs on the side of too many. */
function boundIn(code: string): Set<string> {
  const found = new Set<string>();
  for (const [, name] of code.matchAll(/(?:\b(?:const|let|var|val|auto|mut|for|as)\s+|[{,([|]\s*(?:\.\.\.|\*{1,2}|&)?)([A-Za-z_$][\w$]*)(?=\s*(?:[,)\]}:=|]|\?:)|\s+(?:in|of)\b)/g)) found.add(name!);
  for (const [, names] of code.matchAll(/(?:^|[;\n])[ \t]*(?:var[ \t]+)?([A-Za-z_$][\w$]*(?:[ \t]*,[ \t]*[A-Za-z_$][\w$]*)*)[ \t]*(?::=|=(?![=>]))/g)) for (const name of names!.split(",")) found.add(name.trim());
  return found;
}
