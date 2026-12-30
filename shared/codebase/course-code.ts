/**
 * Reads an index and its texts the way a course needs them: which function calls
 * which, who takes a name, what a body is made of, and citations for all of it.
 * It answers only what the text settles. A call it cannot place is left out
 * rather than guessed, because a lesson would teach the guess.
 */
import { readCode } from "./analyse/index.js";
import { headText, type SourceText } from "./analyse/source-text.js";
import { baseName, directoryOf } from "./classify.js";
import { GAP } from "./course-types.js";
import { shortHash } from "./hash.js";
import { lineAt, splitLines } from "./lex.js";
import { projectOf, type Declared, type Project } from "./project.js";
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
  /** `new Reader()` creates one, and `<Panel />` renders one. */
  how: "calls" | "creates" | "renders";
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

const CONSTRUCTORS = new Set(["constructor", "__init__", "initialize", "init", "__construct", "new"]);
/** How web frameworks know the functions they hand a request to: by file and name, by what stands above them, or by what they take. */
const HANDLERS: ReadonlyArray<{ languages: string; path?: RegExp; name?: RegExp; above?: RegExp; head?: RegExp }> = [
  { languages: "typescript javascript", path: /(?:^|\/)(?:route|\+server)\.[cm]?[jt]sx?$/, name: /^(?:GET|POST|PUT|PATCH|DELETE)$/ },
  { languages: "typescript javascript", path: /(?:^|\/)routes\/.+\.[jt]sx?$/, name: /^(?:loader|action)$/ },
  { languages: "typescript javascript", path: /(?:^|\/)pages\/api\/.+\.[jt]sx?$/, name: /^(?:default|handler)$/ },
  { languages: "typescript", above: /^\s*@(?:Get|Post|Put|Patch|Delete|All)\(/ },
  { languages: "python", above: /^\s*@[\w.]+\.(?:route|get|post|put|patch|delete)\(/ },
  { languages: "python", path: /(?:^|\/)views?(?:\.py$|\/)/, head: /\(\s*(?:self\s*,\s*)?request\b/ },
  { languages: "ruby", path: /(?:^|\/)controllers\//, name: /^(?:index|show|create|update|destroy)$/ },
  { languages: "php", path: /(?:^|\/)Controllers\//, name: /^(?:index|show|store|update|destroy)$/ },
  { languages: "go", head: /\bhttp\.ResponseWriter\b|\bgin\.Context\b|\becho\.Context\b|\bfiber\.Ctx\b/ },
  { languages: "java kotlin", above: /^\s*@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b/ },
  { languages: "csharp", above: /^\s*\[Http(?:Get|Post|Put|Patch|Delete)\b/ },
  { languages: "rust", above: /^\s*#\[(?:\w+::)?(?:get|post|put|patch|delete)\(/ },
];
/** What the index calls an export that has no name of its own. Elsewhere, and inside a class, "default" is a name like any other. */
const NAMELESS = "default";
export const SCRIPTS = new Set(["typescript", "javascript", "vue", "svelte", "astro"]);
/** Files called the same in every folder: the folder says which one is meant. */
const EVERYWHERE = /^(?:index|main|mod|init|default)$/;
const TOP_FOLDERS = /^(?:|src|lib|dist|source|app)$/;
/** A header of C or C++. */
const IS_HEADER = /\.(?:h|hh|hpp|hxx)$/i;
/** Calls that belong to the language or to a test, whoever else has a function of that name. */
const BUILT_IN = /^(?:print\w*|open|require|import|len|str|int|list|dict|set|map|filter|range|super|assert\w*|describe|it|test|expect|log|eval|exec|run|main|new|if|for|while|switch|function|func|fn|def)$/;
/** Functions looked through to tell how much work one sets off, and how many calls deep. */
const MOST_BEHIND = 300;
const DEEPEST = 8;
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

/** Take a name out of code, comments and strings alike, so nothing on the screen gives it away. */
export const hide = (text: string, name: string) => text.replace(everyWord(name), GAP);

export class CourseCode {
  readonly files: readonly IndexedFile[];
  readonly #project: Project;
  readonly #texts: FileTexts;
  readonly #lines = new Map<number, string[] | null>();
  readonly #sources = new Map<number, SourceText | null>();
  readonly #symbols = new Map<number, IndexedSymbol[]>();
  /** The symbols as a course names them, by the ones the project knows, and back. */
  readonly #shown = new WeakMap<IndexedSymbol, IndexedSymbol>();
  readonly #written = new WeakMap<IndexedSymbol, IndexedSymbol>();
  readonly #nameless = new Map<number, string>();
  readonly #taken = new Map<number, Map<string, Site>>();
  readonly #calls = new WeakMap<IndexedSymbol, Call[]>();
  readonly #work = new WeakMap<IndexedSymbol, number>();
  readonly #called = new Map<number, Map<string, number>>();
  readonly #packages = new Map<string, number[]>();
  #declared: Map<string, number> | undefined;
  #shownOff: Set<string> | undefined;
  readonly #at: Map<string, number>;
  readonly #importers: number[][];
  readonly #modules: number[][];
  #takers: Map<string, Array<{ file: number; to: number; line: number }>> | undefined;

  constructor(readonly index: CodebaseIndex, texts: FileTexts) {
    this.files = index.files;
    this.#project = projectOf(index, texts);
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

  /** Every symbol of a file. An export without a name of its own goes by the name of its file. */
  symbols(file: number): IndexedSymbol[] {
    let symbols = this.#symbols.get(file);
    if (!symbols) {
      const written = this.#project.symbols(file);
      const unnamed = SCRIPTS.has(this.files[file]!.language ?? "") ? written.find((symbol) => symbol.name === NAMELESS && !symbol.parent) : undefined;
      const name = unnamed && this.#nameFor(file, written);
      if (name) this.#nameless.set(file, name);
      symbols = written.map((symbol) => {
        const uses = this.#project.uses(file, symbol);
        const shown = { ...symbol, ...(uses ? { uses } : {}), ...(name && symbol === unnamed ? { name } : {}), ...(name && symbol.parent === NAMELESS ? { parent: name } : {}) };
        this.#shown.set(symbol, shown);
        this.#written.set(shown, symbol);
        return shown;
      });
      this.#symbols.set(file, symbols);
    }
    return symbols;
  }

  /** What to call an export without a name: `parse` for the one in `parse.js`, and for one in `button/index.js` the folder. */
  #nameFor(file: number, symbols: readonly IndexedSymbol[]): string {
    const { path } = this.files[file]!;
    const base = baseName(path);
    const stem = base.replace(/\.\w+$/, "") || base;
    const beside = baseName(directoryOf(path));
    const name = !EVERYWHERE.test(stem) ? stem : TOP_FOLDERS.test(beside) ? this.index.repo.name : beside;
    return symbols.some((symbol) => symbol.name === name && !symbol.parent) ? base : name;
  }

  /** Whether the program declares a name in one place only, so that it says which declaration is meant. */
  isOnlyOne({ symbol }: Site): boolean {
    const key = (one: IndexedSymbol) => `${one.parent ?? ""} ${one.name}`;
    if (!this.#declared) {
      this.#declared = new Map();
      this.files.forEach((file, at) => {
        if (file.category === "source") for (const name of new Set(this.#project.symbols(at).map(key))) this.#declared!.set(name, (this.#declared!.get(name) ?? 0) + 1);
      });
    }
    return (this.#declared.get(key(this.#written.get(symbol) ?? symbol)) ?? 0) <= 1;
  }

  /** Whether a declaration has no name of its own and goes by that of its file. */
  isNameless({ file, symbol }: Site): boolean { return !symbol.parent && this.#written.get(symbol)?.name === NAMELESS && this.#nameless.has(file); }

  /** What the export without a name of a file is called here, if it has one. */
  namelessOf(file: number): string | undefined { this.symbols(file); return this.#nameless.get(file); }

  #site({ file, symbol }: Declared): Site | null {
    this.symbols(file);
    const shown = this.#shown.get(symbol);
    return shown ? { file, symbol: shown } : null;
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

  /** Functions and methods that a file holds, in order. What a header only announces is written elsewhere. */
  functions(file: number): Site[] {
    return this.symbols(file).filter(isFunction).map((symbol) => ({ file, symbol })).filter((site) => !this.isOnlyAnnounced(site));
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

  /** Whether a header only says that there is such a function. Its body, and all there is to explain, stands elsewhere. */
  isOnlyAnnounced(site: Site): boolean {
    return IS_HEADER.test(this.files[site.file]!.path) && isFunction(site.symbol) && !this.masked(site)?.code.includes("{");
  }

  /** Declarations of a file with something inside to explain: its functions, and in a header the shapes of data too. */
  telling(file: number): Site[] {
    const isShape = ({ kind, line, endLine }: IndexedSymbol) => IS_HEADER.test(this.files[file]!.path) && (kind === "struct" || kind === "class") && endLine > line;
    return [...this.functions(file), ...this.symbols(file).filter(isShape).map((symbol) => ({ file, symbol }))];
  }

  /** What a file calls the nameless exports it takes: `const parse = require("./parse")`. */
  #given(file: number): Array<[local: string, site: Site]> {
    const facts = this.#project.analysis(file)?.facts.imports ?? [];
    return this.files[file]!.imports.flatMap((edge) => {
      const local = edge.names?.length ? undefined : facts.find((fact) => fact.line === edge.line)?.names.find(({ name }) => name === NAMELESS)?.local;
      const symbol = local && local !== NAMELESS ? this.symbols(edge.to).find((one) => this.isNameless({ file: edge.to, symbol: one })) : undefined;
      return symbol ? [[local!, { file: edge.to, symbol }] as [string, Site]] : [];
    });
  }

  /** What a file takes from others, by the name it writes for each. A name that two files offer is left out. */
  taken(file: number): ReadonlyMap<string, Site> {
    let taken = this.#taken.get(file);
    if (!taken) {
      taken = new Map(this.#given(file));
      const unsure = new Set<string>();
      for (const [local, { target, certain }] of this.#project.imported(file)) {
        // `module.name` for what a file reaches through the module.
        const name = local.slice(local.lastIndexOf(".") + 1);
        const site = certain ? this.#site(target) : null;
        const known = taken.get(name);
        if (!site || (known && !same(known, site))) unsure.add(name); else taken.set(name, site);
      }
      for (const name of unsure) taken.delete(name);
      this.#taken.set(file, taken);
    }
    return taken;
  }

  /** What a file writes for something it takes: its own name, unless the import gives it another. */
  nameIn(file: number, site: Site): string {
    const names = [...this.taken(file)].flatMap(([name, one]) => same(one, site) ? [name] : []);
    return names.length && !names.includes(site.symbol.name) ? names[0]! : site.symbol.name;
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
    if (this.isNameless(site)) {
      for (const file of this.#importers[site.file]!) if (this.#given(file).some(([, one]) => same(one, site))) users.set(file, this.files[file]!.imports.find((edge) => edge.to === site.file)!.line);
    } else for (const { file, to, line } of this.#takers.get(site.symbol.name) ?? []) {
      if (file === site.file || users.has(file)) continue;
      const found = to === site.file ? null : this.#project.declaration(to, site.symbol.name);
      const declared = to === site.file ? site : found && this.#site(found);
      if (declared && same(declared, site)) users.set(file, line);
    }
    return [...users].map(([file, line]) => ({ file, line: this.useLine(file, this.nameIn(file, site)) ?? line }))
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

  /** A method of a Go type, which any file of its folder may hold. */
  #beside(file: number, type: string, name: string): Site | null {
    const folder = directoryOf(this.files[file]!.path);
    if (!this.#packages.has(folder)) this.#packages.set(folder, this.files.flatMap(({ path, language }, at) => language === "go" && directoryOf(path) === folder ? [at] : []));
    for (const at of this.#packages.get(folder)!) { const symbol = this.symbols(at).find((one) => one.parent === type && one.name === name && isFunction(one)); if (symbol) return { file: at, symbol }; }
    return null;
  }

  /** The calls inside a function whose target the text settles, in the order they are written. */
  calls(site: Site): Call[] {
    const known = this.#calls.get(site.symbol);
    if (known) return known;
    const { file, symbol } = site;
    const { language } = this.files[file]!;
    const analysis = this.#project.analysis(file);
    const calls: Call[] = [];
    this.#calls.set(symbol, calls);
    if (!analysis?.masked) return calls;
    const { masked, lineStarts } = analysis;
    const placed = new Set<number>();
    /** Each name counts once, whoever found it. A function declared inside this one is already on the screen. */
    const add = (at: number, call: Omit<Call, "line">) => {
      if (placed.has(at) || (call.target.file === file && call.target.symbol.line >= symbol.line && call.target.symbol.endLine <= symbol.endLine)) return;
      placed.add(at);
      calls.push({ ...call, line: lineAt(lineStarts, at) });
    };
    for (const { to, at, how, certain } of this.#project.references(file, this.#written.get(symbol) ?? symbol)) {
      const target = certain && how !== "uses" ? this.#site(to) : null;
      // `filter! :before` hands over a name; it does not call `before`.
      if (!target || how === "uses" || (language === "ruby" && /(?<!:):$/.test(masked.slice(Math.max(0, at - 2), at)))) continue;
      const written = /^#?[\w$]+/.exec(masked.slice(at, at + 200))?.[0] ?? "";
      const name = language === "ruby" && /^[!?](?!=)/.test(masked.slice(at + written.length)) ? written + masked[at + written.length] : written;
      // `Reply{…}` fills in a value; nothing runs.
      if (how === "creates" && language !== "ruby" && !/^\s*(?:<[^<>(){};]{0,80}>)?\s*\(/.test(masked.slice(at + name.length, at + name.length + 100)) && !/\bnew\s+$/.test(masked.slice(Math.max(0, at - 12), at))) continue;
      if (name) add(at, { name, how, target });
    }
    const from = lineStarts[symbol.line - 1]!;
    const code = masked.slice(from, lineStarts[symbol.endLine] ?? masked.length);
    // `app, err := NewApp(…)` and then `app.Run(…)`: a method of the type that `NewApp` says it returns.
    if (language === "go") for (const { 1: local, 2: maker } of code.matchAll(/(?<![\w.])(\w+)\s*,\s*\w+\s*:=\s*(?:\w+\.)?(\w+)\(/g)) {
      const made = this.taken(file).get(maker!) ?? this.symbols(file).filter((one) => one.name === maker && !one.parent).map((one) => ({ file, symbol: one }))[0];
      const type = made && /\)\s*\(\s*(?:\w+\s+)?\*?(\w+)\s*,/.exec(made.symbol.signature ?? "")?.[1];
      if (type) for (const { 1: name, index } of code.matchAll(new RegExp(`(?<![\\w.])${local}\\.(\\w+)\\(`, "g"))) {
        const target = this.#beside(made.file, type, name!);
        if (target) add(from + index + local!.length + 1, { name: name!, how: "calls", target });
      }
    }
    for (const [local, target] of this.#given(file)) if (isFunction(target.symbol) && wordOf(local).test(code) && !boundIn(code).has(local)) {
      for (const { index } of code.matchAll(everyWord(local))) if (!/[.#]\s*$/.test(code.slice(Math.max(0, index - 4), index)) && /^\s*\(/.test(code.slice(index + local.length, index + local.length + 20))) add(from + index, { name: local, how: "calls", target });
    }
    calls.sort((a, b) => a.line - b.line);
    return calls;
  }

  /** How much work a function sets off, in lines: its own, and those of what it calls, which count for less the further away they are. */
  work(site: Site): number {
    const known = this.#work.get(site.symbol);
    if (known !== undefined) return known;
    const seen = new Set([site.symbol]);
    let total = 0;
    let front = [site];
    for (let depth = 0; front.length && depth <= DEEPEST; depth += 1) {
      total += front.reduce((sum, { symbol }) => sum + Math.min(150, symbol.endLine - symbol.line + 1), 0) * 0.85 ** depth;
      front = front.flatMap((one) => this.calls(one)).flatMap(({ target }) => {
        const next = this.entered(target);
        if (!next || seen.has(next.symbol) || seen.size >= MOST_BEHIND) return [];
        seen.add(next.symbol);
        return [next];
      });
    }
    this.#work.set(site.symbol, total);
    return total;
  }

  /** In how many places a function is called, going by its name: those in its own file, and the files that take it. */
  demand({ file, symbol }: Site): number {
    let called = this.#called.get(file);
    if (!called) {
      called = new Map();
      for (const [, name] of (this.source(file)?.code ?? "").matchAll(/([A-Za-z_$][\w$]*[!?]?)\s*\(/g)) called.set(name!, (called.get(name!) ?? 0) + 1);
      this.#called.set(file, called);
    }
    return Math.max(0, (called.get(symbol.name) ?? 0) - 1) + (symbol.uses ?? 0);
  }

  /** Whether a web framework calls a function with the requests that come in. */
  answersRequests(site: Site): boolean {
    const { path, language } = this.files[site.file]!;
    const name = this.#written.get(site.symbol)?.name ?? site.symbol.name;
    return HANDLERS.some((sort) => sort.languages.split(" ").includes(language ?? "") && (!sort.path || sort.path.test(path)) && (!sort.name || sort.name.test(name)) && (!sort.head || sort.head.test(this.signature(site)))
      && (!sort.above || (this.lines(site.file) ?? []).slice(Math.max(0, site.symbol.line - 6), site.symbol.line).some((line) => sort.above!.test(line))));
  }

  /** Whether the README's code calls a function of this name: that is where its users come in. */
  isShownOff(name: string): boolean {
    if (!this.#shownOff) {
      const readme = this.index.readme && this.file(this.index.readme.path);
      const text = readme === undefined || readme === null ? "" : (this.lines(readme) ?? []).join("\n");
      this.#shownOff = new Set([...text.matchAll(/^ {0,3}(```+|~~~+)[^\n]*\n([\s\S]*?)^ {0,3}\1/gm), ...text.matchAll(/(`)([^`\n]+)`/g)].flatMap((block) => [...block[2]!.matchAll(/([A-Za-z_$][\w$]*[!?]?)\s*\(/g)].map((match) => match[1]!)));
    }
    return this.#shownOff.has(name) && !BUILT_IN.test(name);
  }

  /** The function to step into when a class is called: its constructor, when it writes one. */
  entered({ file, symbol }: Site): Site | null {
    if (isFunction(symbol)) return { file, symbol };
    const made = this.symbols(file).find((one) => one.parent === symbol.name && (CONSTRUCTORS.has(one.name) || one.name === symbol.name) && isFunction(one) && one.line >= symbol.line && one.endLine <= symbol.endLine);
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
