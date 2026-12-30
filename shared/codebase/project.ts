/** An index together with the text of its files: what a range of lines holds, what a name stands for, and what a function calls. */
import { analyseText, type Analysis } from "./analyse/index.js";
import { commentLines, firstSentence, plainWords } from "./analyse/source-text.js";
import { baseName, directoryOf, homeOf, isExamplePath } from "./classify.js";
import { BARE_FIELDS, closing, isGiven, membersOf, NOT_A_TYPE, phpTypeOf, rubyClassOf, staysInBox } from "./fields.js";
import { normaliseNewlines, shortHash } from "./hash.js";
import { lineAt, splitLines } from "./lex.js";
import { MAX_NAMES, qualifiersOf } from "./link.js";
import type { Citation, CodebaseIndex, FileTexts, IndexedFile, IndexedSymbol, SymbolKind } from "./types.js";
import { MAX_EXCERPT_LINES } from "./validate.js";

/** A symbol and the file that declares it. */
export interface Declared {
  file: number;
  symbol: IndexedSymbol;
}

/** One place where a declaration makes use of another. */
export interface Reference {
  to: Declared;
  line: number;
  /** Offset of the name in the file. */
  at: number;
  how: "calls" | "creates" | "renders" | "uses";
  /** False when the target was chosen among several declarations of that name, or the type of an object was guessed. */
  certain: boolean;
}

const CALLABLE: ReadonlySet<SymbolKind> = new Set<SymbolKind>(["function", "method", "macro"]);
const TYPES: ReadonlySet<SymbolKind> = new Set<SymbolKind>(["class", "interface", "struct", "enum", "trait", "type"]);
export const isCallable = ({ kind }: IndexedSymbol): boolean => CALLABLE.has(kind);
export const isType = ({ kind }: IndexedSymbol): boolean => TYPES.has(kind);
export const spanOf = ({ line, endLine }: { line: number; endLine: number }): number => endLine - line + 1;
export const sameSymbol = (a: Declared, b: Declared): boolean => a.file === b.file && a.symbol.line === b.symbol.line && a.symbol.name === b.symbol.name;

export const article = (name: string): string => /^[AEIOU]/i.test(name) ? "an" : "a";
/** "calls `find`", "creates a `Note`": what a reference does, with the name as a reader should see it. */
export const doing = ({ how, to }: Pick<Reference, "how" | "to">, name: string): string => `${how === "creates" ? `creates ${article(to.symbol.name)}` : how} ${name}`;
/** The same about something just named: "calls it". */
export const doingIt = ({ how }: Pick<Reference, "how">): string => how === "creates" ? "creates one" : `${how} it`;

/** Languages in which a method may call another of its class without saying `this`. */
const IMPLICIT_SELF = new Set(["java", "kotlin", "csharp", "cpp", "swift", "ruby", "groovy", "scala"]);
/** Languages in which the methods of a type need not stand in the file that declares it. */
const APART = new Set(["cpp", "go", "rust", "csharp", "swift"]);
/** Languages in which a field may be called like a method of its type; only brackets tell which of the two is meant. */
const NAMESAKES = new Set(["java", "kotlin", "rust"]);
const SELF = /^(?:\$?this|self|Self|cls|static)$/;
const WORD = /[A-Za-z_$][\w$]*[!?]?/g;
/** The longest documentation shown above a declaration; more would push the code out of sight. */
const MAX_LEADING_LINES = 12;

/** Languages with a form of comment that documents what comes next. A plain `//` there may be about anything. */
const DOCUMENTED = new Set(["typescript", "javascript", "vue", "svelte", "astro", "rust", "java", "kotlin", "csharp", "swift", "php"]);
/** How a sentence starts that says what a function does: with a verb and what it is done to. */
const DOES = new RegExp([
  "^(?:Whether\\b|(?:Add|Append|Appl(?:y|ie)|Build|Calculate|Check|Clean|Clear|Clone|Close|Collect|Compare|Compute|Convert|Cop(?:y|ie)|Count|Create|Decode|Delete|Download|Draw|Encode|Execute|Fetch|Filter|Find|Format|Generate|Get|Handle|Initiali[sz]e|Insert|Join|Load|Merge|Move|Normali[sz]e|Open|Parse|Print|Process|Read|Register|Remove|Render|Replace|Resolve|Retrieve|Return|Run|Save|Search|Send|Set|Sort|Split|Start|Stop|Store|Strip|Transform|Trim|Update|Validate|Verif(?:y|ie)|Wait|Wrap|Write)(?:e?s)?\\b(?! (?:are|is|was|were|must|can|may|should|will|do|does|have|has|never|always|only)\\b)",
  "(?!(?:About|Above|After|All|Also|As|At|Before|Below|Between|Both|But|By|Despite|During|Either|Even|For|From|If|In|Inside|Into|Like|Neither|Not|Of|On|Once|Only|Outside|Over|Per|Same|Since|Than|Then|To|Under|Unless|Until|When|Where|While|With|Without|\\w+ing)\\b)[A-Z][a-z]+ (?:(?:the|an?|its|all|each|every|any|one|two|this|whether|what|how|out|up|back|into|like)\\b|[`“\"]))",
].join("|"));
const NAMES_IT = /^(?:An?|The) (?!.*\b(?:is|are|was|were|must|not)\b)/;
/** How a sentence starts that tells what a function does not do, or what is wrong with it. */
const ASIDE = /^(?:No|Not|Other|Personal|But|And|Because|Since|Also|Mutants)\b|^(?:The|An?) .*\b(?:is|are) not\b/;
/** A sentence that stops where an example or a list begins, and words that help no learner. */
const UNFIT = /(?<!-)\b(?:like|the|an?|following)$|\b(?:shit\w*|fuck\w*|crap\w*|damn\w*|bullshit)\b/i;

interface Imported {
  target: Declared;
  certain: boolean;
}

/** What the index builder found out about its texts, so that nothing made from them has to read them again. */
const ANALYSED = new WeakMap<FileTexts, ReadonlyMap<string, { text: string; analysis: Analysis }>>();
export function keepAnalyses(texts: FileTexts, analyses: ReadonlyMap<string, Analysis>): void {
  ANALYSED.set(texts, new Map([...analyses].flatMap(([path, analysis]) => { const text = texts.get(path); return text === undefined ? [] : [[path, { text, analysis }] as const]; })));
}

export class Project {
  private readonly positions: ReadonlyMap<string, number>;
  private readonly analyses = new Map<number, Analysis | null>();
  private readonly split = new Map<number, readonly string[]>();
  private readonly whole = new Map<number, string>();
  private readonly tops = new Map<number, Map<string, { symbol: IndexedSymbol; count: number }>>();
  private readonly importedBy = new Map<number, Map<string, Imported>>();
  private readonly members = new Map<number, Map<string, IndexedSymbol[]>>();
  private readonly counts = new Map<number, Map<string, number>>();
  private readonly fields = new Map<string, Imported | undefined>();
  private readonly builders = new Map<string, readonly Declared[]>();
  private readonly own: readonly boolean[];
  private readonly hashes = new Map<string, string>();
  private readonly found = new Map<string, readonly Reference[]>();
  private readonly apart = new Map<string, Map<string, Declared[]>>();
  private readonly vocabulary = new Map<number, readonly string[]>();
  /** Every method name in the project; undefined when the index had to leave some out. */
  private readonly methodNames: ReadonlySet<string> | undefined;
  private incoming: ReadonlyArray<ReadonlyArray<{ from: number; line: number; names: readonly string[]; loose: boolean }>> | undefined;

  constructor(readonly index: CodebaseIndex, readonly texts: FileTexts) {
    this.positions = new Map(index.files.map(({ path }, at) => [path, at]));
    const home = homeOf(index.files, index.repo.subpath);
    this.own = index.files.map(({ category, path }) => category === "source" && !isExamplePath(path, home));
    this.methodNames = index.files.some(({ symbolsOmitted }) => symbolsOmitted) ? undefined : new Set(index.files.flatMap(({ symbols }) => symbols.filter((symbol) => symbol.parent !== undefined && isCallable(symbol)).map(({ name }) => name)));
  }

  at(path: string): number | undefined { return this.positions.get(path); }
  file(file: number): IndexedFile { return this.index.files[file]!; }
  /** Whether a file is the project's own source, rather than a test, an example or a setting. */
  isMain(file: number): boolean { return this.own[file]!; }

  /** What the analyser says about a file, or null when its text is missing or is not the indexed version. */
  analysis(file: number): Analysis | null {
    const known = this.analyses.get(file);
    if (known !== undefined) return known;
    const { path, hash } = this.file(file);
    const raw = this.texts.get(path);
    const text = raw === undefined ? undefined : normaliseNewlines(raw);
    const made = ANALYSED.get(this.texts)?.get(path);
    const analysis = text === undefined ? null : made?.text === text ? made.analysis : shortHash(text) === hash ? analyseText(path, text) : null;
    this.analyses.set(file, analysis);
    this.split.set(file, analysis ? splitLines(text!) : []);
    return analysis;
  }

  /** A file's text as the index read it, at the same offsets as its masked code; "" when it is missing. */
  text(file: number): string {
    const known = this.whole.get(file) ?? this.lines(file).join("\n");
    this.whole.set(file, known);
    return known;
  }

  /** Lines of a file; empty when its text is missing. */
  lines(file: number): readonly string[] { this.analysis(file); return this.split.get(file)!; }

  /** The code of some lines, with comments and strings blanked. */
  code(file: number, startLine: number, endLine: number): string {
    const analysis = this.analysis(file);
    return analysis ? analysis.masked.slice(analysis.lineStarts[startLine - 1] ?? analysis.masked.length, analysis.lineStarts[endLine] ?? analysis.masked.length) : "";
  }

  symbols(file: number): readonly IndexedSymbol[] { return this.analysis(file)?.facts.symbols ?? this.file(file).symbols; }

  /** How many other files take a symbol by name. */
  uses(file: number, symbol: IndexedSymbol): number {
    let counts = this.counts.get(file);
    if (!counts) { counts = new Map(this.file(file).symbols.flatMap(({ name, line, uses }) => uses ? [[`${line} ${name}`, uses] as const] : [])); this.counts.set(file, counts); }
    return counts.get(`${symbol.line} ${symbol.name}`) ?? 0;
  }

  cite(file: number, startLine: number, endLine: number): Citation {
    const lines = this.lines(file);
    const { path } = this.file(file);
    if (startLine < 1 || startLine > endLine || endLine > lines.length) throw new RangeError(`${path} has no lines ${startLine}-${endLine}.`);
    const key = `${file} ${startLine} ${endLine}`;
    const excerptHash = this.hashes.get(key) ?? shortHash(lines.slice(startLine - 1, endLine).join("\n"));
    this.hashes.set(key, excerptHash);
    return { path, startLine, endLine, sha: this.index.repo.sha, excerptHash };
  }
  /** The cited lines, cut to the most a document may carry. */
  excerpt(file: number, startLine: number, endLine: number): string { return this.lines(file).slice(startLine - 1, Math.min(endLine, startLine - 1 + MAX_EXCERPT_LINES)).join("\n"); }

  /** The first sentence of a declaration's documentation, whole where the index had to cut it. */
  doc(file: number, symbol: IndexedSymbol): string {
    const { doc = "" } = symbol;
    if (!doc.endsWith("…")) return doc;
    const { startLine } = this.range(file, symbol);
    const lines = commentLines(this.lines(file).slice(startLine - 1, symbol.line + 14).map((line, row) => /\w/.test(this.code(file, startLine + row, startLine + row)) ? "" : line).join("\n"));
    const opening = doc.slice(0, -1).trimEnd();
    // The paragraph that the index quotes ends at an empty line, at a tag such as `@param`, and at an example.
    for (let from = 0, to = 0; from < lines.length; from = to + 1) {
      for (to = from; to < lines.length && lines[to] && (to === from || !/^(?:[@\\]\w|```|~~~)/.test(lines[to]!)); to += 1);
      const words = plainWords(lines.slice(from, to).join(" "));
      const at = words.indexOf(opening);
      if (at >= 0) return firstSentence(words.slice(at), 320) || doc;
    }
    return doc;
  }

  /** What a declaration is for, by its own comment; "" when that is a remark on how it is written rather than what it does. */
  purpose(file: number, symbol: IndexedSymbol): string {
    const doc = this.doc(file, symbol);
    if (!doc || !(isCallable(symbol) || isType(symbol))) return doc;
    if (UNFIT.test(doc.replace(/`[^`]*`/g, "x").replace(/[.…]+$/, "")) || (isCallable(symbol) && ASIDE.test(doc))) return "";
    if (!DOCUMENTED.has(this.file(file).language ?? "")) return doc;
    const { startLine } = this.range(file, symbol);
    const last = this.lines(file).slice(startLine - 1, symbol.line - 1).filter((_, row) => !this.code(file, startLine + row, startLine + row).trim()).at(-1) ?? "";
    return !/^\s*\/\/(?![/!])/.test(last) || (DOES.test(doc) || (isType(symbol) && NAMES_IT.test(doc))) ? doc : "";
  }

  /** Lines of a declaration, with the comment and decorators directly above it. */
  range(file: number, symbol: IndexedSymbol): { startLine: number; endLine: number } {
    const lines = this.lines(file);
    const analysis = this.analysis(file);
    const endLine = Math.min(symbol.endLine, Math.max(symbol.line, lines.length));
    if (!analysis) return { startLine: symbol.line, endLine };
    let start = symbol.line;
    while (start > 1) {
      const text = lines[start - 2]!;
      const code = this.code(file, start - 1, start - 1).trim();
      if (!text.trim() || (code && !/^(?:@|#\[|\[\w)/.test(code))) break;
      start -= 1;
    }
    return { startLine: symbol.line - start > MAX_LEADING_LINES ? symbol.line : start, endLine };
  }

  /** Names a file declares at its top level, or in a namespace of its own. */
  private top(file: number): Map<string, { symbol: IndexedSymbol; count: number }> {
    const known = this.tops.get(file);
    if (known) return known;
    const symbols = this.symbols(file);
    const spaces = new Set(symbols.filter(({ kind }) => kind === "module").map(({ name }) => name));
    // Elsewhere, a function in a namespace or module has to be named together with it.
    const isOpen = /^(?:csharp|php|cpp)$/.test(this.file(file).language ?? "");
    const names = new Map<string, { symbol: IndexedSymbol; count: number }>();
    for (const symbol of symbols) {
      if (symbol.kind === "heading" || (symbol.parent && !(spaces.has(symbol.parent) && (isOpen || !isCallable(symbol))))) continue;
      const same = names.get(symbol.name);
      if (!same) names.set(symbol.name, { symbol, count: 1 });
      else { same.count += 1; if (spanOf(symbol) > spanOf(same.symbol)) same.symbol = symbol; }
    }
    this.tops.set(file, names);
    return names;
  }

  topLevel(file: number, name: string): IndexedSymbol | undefined { return this.top(file).get(name)?.symbol; }
  methods(file: number, parent: string, name: string): readonly IndexedSymbol[] {
    let members = this.members.get(file);
    if (!members) {
      members = new Map();
      for (const symbol of this.symbols(file)) if (symbol.parent !== undefined && isCallable(symbol)) { const key = `${symbol.parent} ${symbol.name}`; const same = members.get(key); if (same) same.push(symbol); else members.set(key, [symbol]); }
      this.members.set(file, members);
    }
    return members.get(`${parent} ${name}`) ?? [];
  }

  /** A method written in another file than its type, as C++ has it below a header, and Go, Rust, Swift and C# allow it. */
  private written(file: number, parent: string, name: string): Imported | undefined {
    // A header is C by its name, whatever it is a header of.
    const kin = (at: number) => { const { language } = this.file(at); return language === "c" ? "cpp" : language ?? ""; };
    const language = kin(file);
    if (!APART.has(language)) return undefined;
    let known = this.apart.get(language);
    if (!known) {
      known = new Map();
      for (let at = 0; at < this.index.files.length; at += 1) if (kin(at) === language && this.isMain(at)) for (const symbol of this.symbols(at)) if (symbol.parent !== undefined && isCallable(symbol)) {
        const key = `${symbol.parent} ${symbol.name}`;
        const same = known.get(key);
        if (same) same.push({ file: at, symbol }); else known.set(key, [{ file: at, symbol }]);
      }
      this.apart.set(language, known);
    }
    const all = known.get(`${parent} ${name}`) ?? [];
    // Two types of one name are told apart by where they live.
    const near = all.length > 1 ? all.filter((one) => directoryOf(this.file(one.file).path) === directoryOf(this.file(file).path)) : all;
    return near.length === 1 ? { target: near[0]!, certain: true } : undefined;
  }

  /** The innermost declaration around a line. */
  enclosing(file: number, line: number): IndexedSymbol | undefined {
    return this.symbols(file).filter((symbol) => symbol.kind !== "heading" && symbol.line <= line && line <= symbol.endLine).sort((a, b) => spanOf(a) - spanOf(b))[0];
  }

  /** Where a name that a file offers is declared, seen past files that only hand it on. */
  declaration(file: number, name: string, depth = 0): Declared | null {
    const own = this.top(file).get(name);
    if (own) return { file, symbol: own.symbol };
    // `export { Hono as HonoBase }`
    for (const [local, exported] of this.analysis(file)?.facts.aliases ?? []) { const renamed = exported === name ? this.top(file).get(local) : undefined; if (renamed) return { file, symbol: renamed.symbol }; }
    if (depth > 5) return null;
    const edges = this.file(file).imports.filter(({ reference }) => !reference);
    for (const { to } of [...edges.filter(({ names }) => names?.includes(name)), ...edges.filter(({ names }) => !names)]) {
      const found = this.declaration(to, name, depth + 1);
      if (found) return found;
    }
    return null;
  }

  /** What a file calls the things it takes from others: plain names, and `module.name` for modules taken whole. */
  imported(file: number): ReadonlyMap<string, Imported> {
    const known = this.importedBy.get(file);
    if (known) return known;
    const names = new Map<string, Imported>();
    const add = (local: string, target: Declared | null) => {
      if (!target) return;
      const same = names.get(local);
      if (!same) names.set(local, { target, certain: true });
      else if (!sameSymbol(same.target, target)) {
        // A header and the file with the body both offer the name; the body says more.
        const [short, long] = spanOf(target.symbol) > spanOf(same.target.symbol) ? [same.target, target] : [target, same.target];
        names.set(local, { target: long, certain: spanOf(short.symbol) === 1 && spanOf(long.symbol) > 1 && same.certain });
      }
    };
    const facts = this.analysis(file)?.facts.imports ?? [];
    const language = this.file(file).language ?? "";
    for (const edge of this.file(file).imports) {
      const written = facts.filter(({ line }) => line === edge.line);
      const renamed = new Map(facts.flatMap((fact) => fact.names.filter(({ name, local }) => name !== local && name !== "*" && local !== "*").map(({ name, local }) => [name, local] as const)));
      const said = written.flatMap((fact) => fact.names.map(({ name }) => name).filter((name) => name !== "*" && name !== "default"));
      // The index keeps only so many names of an edge. Where no statement lists them, the code itself says which others it uses.
      const more = edge.names?.length === MAX_NAMES && !said.length ? this.words(file).filter((name) => this.top(edge.to).has(name)) : [];
      const all = new Set([...(edge.names ?? []), ...said, ...more]);
      // `use crate::server;` and `from . import utils` bring in a file under its own name.
      const { path } = this.file(edge.to);
      const isModule = (local: string) => language === "go" || ((language === "rust" || language === "python") && (local === stemOf(path) || path.includes(`/${local}/`)));
      const qualifiers = written.flatMap((fact) => [...qualifiersOf(language, fact, fact.names), ...fact.names.map(({ local }) => local).filter(isModule)]);
      for (const name of all) {
        const target = this.declaration(edge.to, name);
        add(renamed.get(name) ?? name, target);
        for (const qualifier of qualifiers) if (qualifier !== "*") add(`${qualifier.split(/\.|::/).pop()}.${name}`, target);
      }
      // `import app from "./app"` may call a default export anything.
      for (const { name, local } of written.flatMap((fact) => fact.names)) if (name === "default" && edge.names?.length === 1) add(local, this.declaration(edge.to, edge.names[0]!));
    }
    this.importedBy.set(file, names);
    return names;
  }

  /**
   * The project's own answers to a type that others build on: the classes that
   * name it in their head, and in Rust the first method of each type it is
   * implemented for. Best known through the files that use the type.
   */
  implementers(file: number, type: IndexedSymbol): readonly Declared[] {
    const key = `${file} ${type.line} ${type.name}`;
    const known = this.builders.get(key);
    if (known) return known;
    const found: Declared[] = [];
    const isNamed = new RegExp(`(?<![\\w$])${type.name.replace(/\$/g, "\\$")}(?![\\w$])`);
    const near = [file, ...this.users(file).filter(({ from, names }) => this.isMain(from) && (!names.length || names.includes(type.name) || names.length === MAX_NAMES)).map(({ from }) => from)];
    for (const at of [...new Set(near)].sort((a, b) => a - b)) {
      const analysis = this.analysis(at);
      if (!analysis?.masked || !isNamed.test(analysis.masked)) continue;
      const symbols = this.symbols(at);
      if (analysis.language === "rust") {
        for (const match of analysis.masked.matchAll(new RegExp(`\\bimpl\\b[^{;]*?(?<![\\w$])${type.name}(?:<[^{;]*?>)?\\s+for\\s+(?:&(?:mut\\s+)?)?(?:\\w+::)*([A-Z]\\w*)`, "g"))) {
          const line = lineAt(analysis.lineStarts, match.index);
          const end = this.lines(at).findIndex((text, row) => row >= line && /^\}/.test(text)) + 1;
          const methods = symbols.filter((symbol) => isCallable(symbol) && symbol.parent === match[1] && symbol.line >= line && symbol.line <= end);
          found.push(...methods.map((symbol) => ({ file: at, symbol })));
        }
        continue;
      }
      for (const symbol of symbols) {
        if (!isType(symbol) || (at === file && symbol.line === type.line)) continue;
        const text = this.code(at, symbol.line, Math.min(symbol.endLine, symbol.line + 5));
        const own = text.search(new RegExp(`(?<![\\w$])${symbol.name.replace(/\$/g, "\\$")}(?![\\w$])`));
        const head = own < 0 ? "" : /^[^{\n]*(?:\n\s+[^{\n]*)*/.exec(text.slice(own + symbol.name.length))![0].split(analysis.language === "python" ? /:\s*\n/ : "{")[0]!;
        if (isNamed.test(head)) found.push({ file: at, symbol });
      }
    }
    this.builders.set(key, found);
    return found;
  }

  /** The names in a file's code, each once. */
  private words(file: number): readonly string[] {
    const known = this.vocabulary.get(file) ?? [...new Set((this.analysis(file)?.masked ?? "").match(WORD))];
    this.vocabulary.set(file, known);
    return known;
  }

  /** Who uses a file, with the line and names of each. */
  users(file: number): ReadonlyArray<{ from: number; line: number; names: readonly string[]; loose: boolean }> {
    if (!this.incoming) {
      const incoming = this.index.files.map((): Array<{ from: number; line: number; names: readonly string[]; loose: boolean }> => []);
      this.index.files.forEach(({ imports }, from) => { for (const { to, line, names, loose } of imports) incoming[to]!.push({ from, line, names: names ?? [], loose: loose === true }); });
      this.incoming = incoming;
    }
    return this.incoming[file]!;
  }

  /** Everything of the project that a declaration refers to, in the order written. */
  references(file: number, symbol: IndexedSymbol): readonly Reference[] {
    const key = `${file} ${symbol.line} ${symbol.name}`;
    const known = this.found.get(key);
    if (known) return known;
    const references = this.readReferences(file, symbol);
    this.found.set(key, references);
    return references;
  }

  private readReferences(file: number, symbol: IndexedSymbol): Reference[] {
    const analysis = this.analysis(file);
    if (!analysis?.masked) return [];
    const { masked, lineStarts, language } = analysis;
    const [from, to] = [lineStarts[symbol.line - 1]!, lineStarts[symbol.endLine] ?? masked.length];
    const body = masked.slice(from, to);
    const self = isType(symbol) ? symbol.name : symbol.parent;
    const imported = this.imported(file);
    const references: Reference[] = [];
    const types = new Map<string, Imported | undefined>();
    const typeOf = (variable: string, isField: boolean) => { const key = `${isField} ${variable}`; if (!types.has(key)) types.set(key, this.typeOf(file, variable, body, isField)); return types.get(key); };
    // `use Command::*` makes every case of an enum a name of its own, whatever else is called that.
    const isCrowded = language === "rust" && /\buse\s+[\w:]+::\*\s*;/.test(body);
    const isLocal = localsOf(body, isCallable(symbol) || isType(symbol));
    // `func (mx *Mux) handle(…)`: what other languages call `this` has a name of its own in Go.
    const receiver = language === "go" ? /^func\s*\(\s*(\w+)\s/.exec(body)?.[1] : undefined;
    const isSelf = (name: string | undefined) => name !== undefined && (SELF.test(name) || name === receiver);
    const isScript = language === "typescript" || language === "javascript";
    // Where a type declares its members it names them, and its head names the types it builds on.
    const members = isType(symbol) ? new Set(this.symbols(file).filter(({ line, endLine }) => line >= symbol.line && endLine <= symbol.endLine).map(({ line, name }) => `${line} ${name}`)) : undefined;
    const brace = body.indexOf("{");
    const headEnd = !isType(symbol) ? 0 : brace >= 0 ? brace : language === "kotlin" ? body.length : 0;
    const add = (target: Declared, offset: number, certain: boolean) => {
      if (target.file === file && target.symbol.line === symbol.line && target.symbol.name === symbol.name) return;
      const line = lineAt(lineStarts, from + offset);
      if (target.file === file && members?.has(`${line} ${target.symbol.name}`)) return;
      const before = body.slice(Math.max(0, offset - 40), offset);
      // Ruby and the shell call a function by naming it, the shell only where a command can stand.
      if (language === "shell" && !/(?:^|[\n;&|({!]|\b(?:then|do|else|elif|if|while|until|exec|time|command|run))[ \t]*$/.test(before)) return;
      const isBare = language === "ruby" || language === "shell";
      const isCall = isBare || /^#?[\w$!?]*\s*(?:(?:::)?<[^<>()]*(?:<[^<>()]*>)?[^<>()]*>)?\s*\(/.test(body.slice(offset, offset + 160)) || /\bnew\s+$/.test(before);
      // `Reply{…}` and `Reply { … }` build a value in Go, Rust and C++; after `)` it is what a function returns.
      const isBuilt = offset < headEnd ? false : language === "ruby" ? /^[\w:]+\.new\b/.test(body.slice(offset, offset + 80)) : (language === "go" ? /\bnew\(\s*$/.test(before) : isCall) || (/^[\w$]+\s*\{/.test(body.slice(offset, offset + 80)) && /(?:[=(,]|(?<!->\s*|\bfor\s*)&|(?<!\)\s*):|\breturn)\s*&?\s*$/.test(before) && !(language === "rust" && isTakenApart(before, body.slice(offset, offset + 200))));
      // `<Panel …>` draws a component; `Map<Panel>` names a type.
      const isDrawn = isScript && /(?:^|[^\w$)\]])<$/.test(before) && (!isType(target.symbol) || target.symbol.kind === "class");
      references.push({ to: target, line, at: from + offset, how: isDrawn ? "renders" : isType(target.symbol) ? isBuilt ? "creates" : "uses" : isCall && isCallable(target.symbol) ? "calls" : "uses", certain });
    };
    const own = (name: string) => { const found = this.top(file).get(name); return found ? { target: { file, symbol: found.symbol }, certain: found.count === 1 } : undefined; };
    const method = (at: number, parent: string, name: string) => {
      const [first, ...others] = this.methods(at, parent, name);
      return first ? { target: { file: at, symbol: first }, certain: !others.length } : this.written(at, parent, name);
    };

    // `app.use = function use(` names itself first; what a function refers to starts after its own name.
    const named = body.slice(0, (body.indexOf("\n") + 1 || body.length) - 1).lastIndexOf(symbol.name);
    const start = named < 0 ? 0 : named + symbol.name.length;
    for (const match of body.matchAll(WORD)) {
      const offset = match.index;
      if (offset < start) continue;
      // Cases of an enum are its own, whatever else has the same name.
      if (symbol.kind === "enum" && /(?:^|\n)[ \t]*(?:case[ \t]+)?$/.test(body.slice(Math.max(0, offset - 60), offset))) continue;
      const name = language === "ruby" || language === "rust" ? match[0].replace(language === "rust" ? /[!?]$/ : /$^/, "") : match[0].replace(/[!?]$/, "");
      // So are the methods an interface lists.
      if (symbol.kind === "interface" && body[offset + name.length] === "(" && /\n[ \t]*$/.test(body.slice(Math.max(0, offset - 60), offset))) continue;
      // `ky.#run()` can only mean the class that these lines are in, whatever stands before the dot.
      if (isScript && body[offset - 1] === "#") {
        const hidden = self === undefined ? undefined : method(file, self, `#${name}`);
        if (hidden) add(hidden.target, offset - 1, hidden.certain);
        continue;
      }
      const after = body.slice(offset + name.length, offset + name.length + 3).trimStart();
      // `name =` gives a local or an argument its value; `name:` in an object or call names a field.
      if (/^=(?![=>~])/.test(after) || (/^:(?!:)/.test(after) && /[{,(]\s*$/.test(body.slice(Math.max(0, offset - 40), offset)))) continue;
      const chain = receiversBefore(body, offset);
      if (!chain) {
        // `new Reader(file).lines()`, `Reader(file).lines()`, `Reader::new(file).lines()`
        const made = /^\(/.test(after) ? madeBefore(body, offset) : undefined;
        const holder = made === undefined || isLocal(made) ? undefined : this.typeNamed(file, made);
        const found = holder && method(holder.target.file, holder.target.symbol.name, name);
        if (found) add(found.target, offset, found.certain && holder.certain);
        continue;
      }
      const [near, further] = chain;
      let hit: { target: Declared; certain: boolean } | undefined;
      if (near === undefined) {
        const isBare = language === "ruby" || /^\(/.test(after);
        hit = (self !== undefined && isBare && IMPLICIT_SELF.has(language ?? "") ? method(file, self, name) : undefined) ?? own(name) ?? imported.get(name);
        if (hit && (isLocal(name) || (isCrowded && /^[A-Z]/.test(name)))) continue;
      } else if (SELF.test(near) && chain.length === 1) {
        const isField = NAMESAKES.has(language ?? "") && /[.]\s*$/.test(body.slice(Math.max(0, offset - 40), offset)) && !/^(?:\(|::<|<)/.test(after);
        hit = self === undefined || isField ? undefined : method(file, self, name);
        // `self.path = path` in Python makes a field that hides a method.
        if (hit && language === "python" && !/^\(/.test(after) && new RegExp(`\\bself\\.${name}\\s*(?::[^=\\n]*)?=(?!=)`).test(masked)) hit = { ...hit, certain: false };
      }
      else if (chain.length === 1 || (isSelf(further) && chain.length === 2)) {
        hit = chain.length === 1 ? imported.get(`${near}.${name}`) : undefined;
        // Ruby runs a method that it names, with brackets or without, unless it gives it a value.
        const isRun = language === "ruby" ? !/^(?:=(?![=~>])|(?:\|\||&&|[-+*/|&])=)/.test(after) : /^(?:\(|<|::<)/.test(after);
        if (!hit && isRun && this.methodNames?.has(name) !== false) {
          const isField = chain.length === 2;
          const type = !isField && !isLocal(near) ? own(near) ?? imported.get(near) : undefined;
          const holder = type && isType(type.target.symbol) ? type
            : language === "ruby" ? this.madeInRuby(file, near, isField, body)
              : language === "php" && isField ? this.fieldOf(file, self, near)
                : (language === "rust" && !isField ? this.unwrapped(file, near, body.slice(Math.max(0, offset - 400), offset), self) : undefined) ?? typeOf(near, isField)
                  ?? (!isField && BARE_FIELDS.has(language ?? "") && !isLocal(near) && !isGiven(body, near, language) ? this.fieldOf(file, self, near) : undefined);
          if (holder && !(language === "rust" && staysInBox(isField ? masked : body, near, name))) { const found = method(holder.target.file, holder.target.symbol.name, name); hit = found && { target: found.target, certain: found.certain && holder.certain }; }
        }
      }
      if (hit) add(hit.target, offset, hit.certain);
    }
    return references;
  }

  /** The type of a variable, parameter or field, where the code says so. */
  private typeOf(file: number, variable: string, body: string, isField: boolean): Imported | undefined {
    if (!isField) return this.readType(file, variable, body);
    const key = `${file} ${variable}`;
    if (!this.fields.has(key)) this.fields.set(key, this.readType(file, variable, this.analysis(file)!.masked));
    return this.fields.get(key);
  }

  /** The type of a field by what its class declares, whatever else in the file is called that. */
  private fieldOf(file: number, parent: string | undefined, field: string): Imported | undefined {
    if (parent === undefined) return undefined;
    const key = `${file} ${parent}.${field}`;
    if (this.fields.has(key)) return this.fields.get(key);
    const [here, ...others] = this.symbols(file).filter((symbol) => isType(symbol) && symbol.name === parent);
    // C++ declares the class in a header, and Swift and C# may write a part of it in another file.
    const holder: Imported | undefined = others.length ? undefined : here ? { target: { file, symbol: here }, certain: true } : this.typeNamed(file, parent);
    let found: Imported | undefined;
    if (holder) {
      const { file: at, symbol } = holder.target;
      const members = membersOf(this.code(at, symbol.line, symbol.endLine), symbol.name);
      const type = this.file(at).language === "php" ? phpTypeOf(members, field) : undefined;
      found = this.file(at).language !== "php" ? this.readType(at, field, members) : type === undefined ? undefined : this.typeNamed(at, type);
      if (found) found = { target: found.target, certain: found.certain && holder.certain };
    }
    this.fields.set(key, found);
    return found;
  }

  private madeInRuby(file: number, variable: string, isField: boolean, body: string): Imported | undefined {
    const key = `${file} @${variable}`;
    if (isField && this.fields.has(key)) return this.fields.get(key);
    const type = rubyClassOf(isField ? this.analysis(file)!.masked : body, variable, isField);
    const found = type === undefined ? undefined : this.typeNamed(file, type);
    if (isField) this.fields.set(key, found);
    return found;
  }

  private readType(file: number, variable: string, whole: string): Imported | undefined {
    const text = linesWith(whole, variable, 1);
    const word = variable.replace(/\$/g, "\\$");
    // In Go a small first letter only says that a type is private to its package.
    const type = this.file(file).language === "go" ? "[A-Za-z]\\w*" : "[A-Z]\\w*";
    // `Box<dyn Worker>` and `impl Worker` keep the promises of the trait.
    const held = this.file(file).language === "rust" ? "(?:(?:\\w+::)*(?:Box|Rc|Arc)\\s*<\\s*)?(?:(?:dyn|impl)\\s+)?(?:\\w+::)*" : "";
    const patterns = [
      `(?<![\\w$.])${word}\\s*[?!]?\\s*:\\s*(?:&(?:'\\w+\\s+)?(?:mut\\s+)?|\\*|\\w+\\.)?${held}([A-Z]\\w*)`, `(?<![\\w$])${word}\\s*(?::[^=\\n]*)?(?::=|=)\\s*(?:await\\s+)?(?:new\\s+|&)?(${type})\\s*(?:<[^()\\n]*>)?[({]`,
      `(?<![\\w$.])([A-Z]\\w*)(?:<[^;()\\n]*>)?\\s*[*&]?\\s+[*&]?${word}\\s*[;=,)({]`, `(?<![\\w$.])${word}\\s+\\*?(?:\\w+\\.)?(${type})\\s*[,)\\n]`,
    ];
    const found = patterns.map((pattern) => [...text.matchAll(new RegExp(pattern, "g"))].map((match) => match[1]!));
    // `Store store = new MemoryStore()`: what may be called is what the declaration promises.
    const declared = [...found[0]!, ...found[2]!];
    const named = new Set(declared.some((name) => this.typeNamed(file, name)) ? declared : found.flat());
    // `fn run<W: Worker>(o: W)` and `<T extends Shape>(shape: T)`: what may stand for the letter.
    const names = new Set([...named].map((name) => /^[A-Z]\d?$/.test(name) ? new RegExp(`(?<![\\w$])${name}\\s*(?::|\\bextends\\b)\\s*(?:\\w+(?:::|\\.))*([A-Z]\\w+)`).exec(whole)?.[1] ?? name : name));
    const types = [...names].flatMap((name) => this.typeNamed(file, name) ?? []);
    if (types.length) return types.length === 1 ? { ...types[0]!, certain: types[0]!.certain && names.size === 1 } : undefined;
    // `cmd = Command::parse(…)`: whatever the called function says it returns.
    const made = [...text.matchAll(new RegExp(`(?<![\\w$.])${word}\\s*(?::=|=)\\s*(?:await\\s+|try[!?]?\\s+)?(?:([A-Za-z_]\\w*)(?:::|\\.))?([A-Za-z_]\\w*)\\s*\\(`, "g"))];
    const [first, ...others] = made.map(([, holder, name]) => this.returned(file, holder, name!));
    return first && others.every((other) => other && sameSymbol(other.target, first.target)) ? first : undefined;
  }

  /** The type a file knows by a name. */
  private typeNamed(file: number, name: string): Imported | undefined {
    const own = this.top(file).get(name);
    const found = own ? { target: { file, symbol: own.symbol }, certain: own.count === 1 } : this.imported(file).get(name);
    return found && isType(found.target.symbol) ? found : undefined;
  }

  /** What Rust's `Command::Get(cmd) =>` takes out of an enum, for the lines right after it. */
  private unwrapped(file: number, variable: string, before: string, self: string | undefined): Imported | undefined {
    const arms = [...before.matchAll(new RegExp(`(?:([A-Za-z_]\\w*)::)?([A-Z]\\w*)\\s*\\(\\s*(?:(?:ref|mut)\\s+|&)*${variable}\\s*\\)\\s*(?:if\\s[^\\n]*)?=>`, "g"))];
    const [, written, variant] = arms.at(-1) ?? [];
    if (!variant) return undefined;
    const names = written && written !== "Self" ? [written] : self === undefined ? [] : [self];
    const [holder] = names.flatMap((name) => { const found = this.typeNamed(file, name); return found?.target.symbol.kind === "enum" ? [found] : []; });
    if (!holder) return undefined;
    const { file: at, symbol } = holder.target;
    const payload = new RegExp(`(?<![\\w])${variant}\\s*\\(\\s*(?:(?:Box|Arc|Rc)\\s*<\\s*)?(?:\\w+::)*([A-Z]\\w*)\\s*>?\\s*,?\\s*\\)`).exec(this.code(at, symbol.line, symbol.endLine))?.[1];
    const type = payload ? this.typeNamed(at, payload) : undefined;
    return type && { target: type.target, certain: type.certain && holder.certain };
  }

  /** The one type of the project that a function hands back, by its signature. */
  private returned(file: number, holder: string | undefined, name: string): Imported | undefined {
    const parent = holder === undefined ? undefined : this.typeNamed(file, holder);
    // What a macro wrote for a type stands nowhere, but these make one of it by custom.
    if (parent && this.file(file).language === "rust" && /^(?:new|default|parse|try_parse|from)$/.test(name) && !this.methods(parent.target.file, parent.target.symbol.name, name).length) return parent;
    const own = holder === undefined ? this.top(file).get(name) : undefined;
    const method = parent && this.methods(parent.target.file, parent.target.symbol.name, name);
    const made: Imported | undefined = method ? method.length === 1 ? { target: { file: parent.target.file, symbol: method[0]! }, certain: parent.certain } : undefined
      : own ? { target: { file, symbol: own.symbol }, certain: own.count === 1 } : this.imported(file).get(holder === undefined ? name : `${holder}.${name}`);
    const signature = made && isCallable(made.target.symbol) ? made.target.symbol.signature : undefined;
    if (!made || !signature) return undefined;
    const tail = signature.slice(closing(signature, signature.indexOf("(", signature.indexOf(name))));
    if (/\[|\b(?:Vec|List|Array|Set|Map|HashMap|Iterator|Iterable|Sequence|Dict|Tuple|fn|func|Fn\w*)\b/.test(tail)) return undefined;
    const types = [...new Set(tail.match(/\b[A-Z]\w*/g) ?? [])].flatMap((type) => type === "Self" && parent ? [parent] : this.typeNamed(made.target.file, type) ?? []);
    const named = types.filter(({ target }) => !/(?:Error|Result)$/.test(target.symbol.name));
    return named.length === 1 ? { target: named[0]!.target, certain: made.certain && named[0]!.certain } : undefined;
  }
}

const READ = new WeakMap<FileTexts, { index: CodebaseIndex; size: number; project: Project }>();
/** An index with its texts, read once however many tours, banks and searches are made from them. */
export function projectOf(index: CodebaseIndex, texts: FileTexts): Project {
  const known = READ.get(texts);
  // Texts may arrive one by one, so a map that has grown is read afresh.
  if (known?.index === index && known.size === texts.size) return known.project;
  const project = new Project(index, texts);
  READ.set(texts, { index, size: texts.size, project });
  return project;
}

const isSpace = (code: number) => code === 32 || (code >= 9 && code <= 13);
/** Whether a character can be part of a name, by its code; NaN, past either end of a text, cannot. */
export const isWordCode = (code: number): boolean => (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95 || code === 36;

/** Where the dot, arrow or double colon in front of a name starts, with the space around it; -1 when there is none. */
function linkBefore(code: string, end: number): number {
  let at = end;
  while (isSpace(code.charCodeAt(at - 1))) at -= 1;
  const [last, before] = [code[at - 1], code[at - 2]];
  if (last === ".") at -= before === "?" || before === "!" || before === "&" ? 2 : 1;
  else if ((last === ":" && before === ":") || (last === ">" && before === "-")) at -= 2;
  else return -1;
  while (isSpace(code.charCodeAt(at - 1))) at -= 1;
  return at;
}

/** The names before a dot: for `this.notes.push`, "notes" and "this". Null when the receiver is itself a computed value. */
function receiversBefore(code: string, at: number): string[] | null {
  const found: string[] = [];
  for (let end = at; ;) {
    if (code[end - 1] === "@") { found.push("self"); return found; }
    const link = linkBefore(code, end);
    if (link < 0) return found;
    let start = link;
    while (isWordCode(code.charCodeAt(start - 1))) start -= 1;
    while (start < link && /\d/.test(code[start]!)) start += 1;
    // A leading dot is Swift's or a spread's; a closing bracket ends a call whose result nobody named.
    if (start === link) return null;
    found.push(code.slice(start, link));
    end = start;
  }
}

/** Whether Rust's `Point { x, y }` takes a value apart, as after `let` and in the arm of a `match`, and builds none. */
const isTakenApart = (before: string, after: string): boolean => /\blet\b[^=;]*$/.test(before) || /^[\w$]+\s*\{[^{}]*\}[\s)]*(?:=>|\|(?!\|)|if\b)/.test(after);

/** The type whose new object a method is called on, when the object is made right there. */
function madeBefore(code: string, at: number): string | undefined {
  const link = linkBefore(code, at);
  if (link < 1 || code[link - 1] !== ")") return undefined;
  let open = link - 1;
  for (let depth = 0; open >= 0; open -= 1) {
    if (code[open] === ")") depth += 1; else if (code[open] === "(") { depth -= 1; if (!depth) break; }
  }
  const before = code.slice(Math.max(0, open - 120), Math.max(0, open));
  return /(?:^|[^\w$.:])(?:new\s+)?([A-Z]\w*)(?:<[^<>()]*>)?(?:(?:::|\.)(?:new|default))?\s*$/.exec(before)?.[1];
}

/** The lines of a text that hold a name, each with as many of the lines after it as asked. */
function linesWith(text: string, name: string, more = 0): string {
  const parts: string[] = [];
  let done = 0;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, Math.max(at + 1, done))) {
    if (isWordCode(text.charCodeAt(at - 1)) || isWordCode(text.charCodeAt(at + name.length))) continue;
    let end = at;
    for (let line = 0; line <= more && end < text.length; line += 1) { const next = text.indexOf("\n", end); end = next < 0 ? text.length : next + 1; }
    parts.push(text.slice(Math.max(done, text.lastIndexOf("\n", at) + 1), end));
    done = end;
  }
  // Lines that were apart must not read as one.
  return parts.join("\u0000\n");
}

/** Whole names in a piece of code, but not the members of something else. */
const NAMES = /(?<![\w$.])[A-Za-z_$][\w$]*/g;
const TYPED = new RegExp(`(?:^|[;{(,])\\s*(?!(?:${NOT_A_TYPE})\\b)[A-Za-z_][\\w:<>,\\[\\].]*(?:\\s*[*&]+\\s*|\\s+)(?!(?:${NOT_A_TYPE})\\b)([\\w$]+)\\s*(?=[=;:])`, "gm");

/** The names a declaration gives to its own parameters and variables, in any of the languages read here; they hide whatever the file knows by them. */
function localsOf(body: string, hasParameters: boolean): (name: string) => boolean {
  const found = new Set<string>();
  const add = (text: string) => { for (const [name] of text.matchAll(NAMES)) found.add(name); };
  for (const [, name] of body.matchAll(/\b(?:const|let|var|val|auto|mut|fn|func|def|function|class|as)\s+(?=([\w$]+))/g)) found.add(name!);
  // `const { a, b: c } = …`
  for (const [, names] of body.matchAll(/\b(?:const|let|var)\s*[{[]([^=;]*)[}\]]\s*(?==)/g)) for (const [name] of names!.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*/g)) found.add(name);
  // Types and constants start with a capital in every language read here, and are not assigned in passing.
  const certain = new Set(found);
  // The first bracket of a value is a call: `const router = createRouter({ routes })`.
  const open = hasParameters ? body.indexOf("(") : -1;
  if (open >= 0) for (const [, name] of body.slice(open, closing(body, open)).matchAll(/(?<![\w$.])(?<![:=]\s*)([\w$]+)\s*(?=[,:)=?])/g)) found.add(name!);
  // `a, b := …` and `a, b = …`
  if (body.includes(":=")) for (const [, names] of body.matchAll(/(?<![\w$.])([\w$]+(?:\s*,\s*[\w$]+)*)\s*:=/g)) add(names!);
  for (const [, names] of body.matchAll(/^\s*([\w$]+(?:\s*,\s*[\w$]+)*)\s*(?::[^=\n]+)?=(?![=>~])/gm)) add(names!);
  for (const [, head] of body.matchAll(/\bfor\b\s*\(?([^;{\n]*(?:\n[\s\w$,)\]}]*[:=]?)?)/g)) for (const [, names] of head!.matchAll(/([\s\w$,)\]}]*)(?:\bof\b|\bin\b|:|=|\brange\b)/g)) add(names!);
  if (body.includes("|")) for (const line of body.split("\n")) if (line.includes("|")) for (const part of line.split("|").slice(1, -1)) add(part);
  if (body.includes("=>")) {
    for (const [, name] of body.matchAll(/(?<![\w$.])([\w$]+)\s*=>/g)) found.add(name!);
    for (const [, names] of body.matchAll(/\(([^()]*)\)\s*(?::[^=\n]*)?=>/g)) add(names!);
  }
  for (const [, name] of body.matchAll(TYPED)) found.add(name!);
  return (name) => (/^[A-Z]/.test(name) ? certain : found).has(name);
}

export const stemOf = (path: string): string => baseName(path).replace(/\.[^.]+$/, "");
/** What a symbol is called where its class matters: `Notebook.find`. */
export function fullName(symbol: IndexedSymbol, language: string | null): string {
  const { name, parent, kind } = symbol;
  if (!parent || kind === "heading") return name;
  return `${parent}${language === "rust" || language === "cpp" || language === "php" || (language === "ruby" && !isCallable(symbol)) ? "::" : language === "ruby" ? "#" : "."}${name}`;
}

/** What stands between the brackets of a signature: where they are and each part as written. Null when there are none, or it was cut. */
function partsOf({ name, signature }: IndexedSymbol): { open: number; end: number; parts: string[] } | null {
  if (!signature || signature.endsWith("…")) return null;
  const open = signature.indexOf("(", Math.max(0, signature.indexOf(name)));
  const end = open < 0 ? 0 : closing(signature, open) - 1;
  if (open < 0 || signature[end] !== ")") return null;
  const parts: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let at = open + 1; at <= end; at += 1) {
    const char = signature[at]!;
    if ((char === "," && depth === 0) || at === end) { parts.push(signature.slice(from, at).trim()); from = at + 1; } else if ("([{<".includes(char)) depth += 1;
    else if (")]}".includes(char) || (char === ">" && !/[=-]/.test(signature[at - 1]!))) depth -= 1;
  }
  return { open, end, parts: parts.filter(Boolean) };
}
/** What stands among the parameters and is none that a call passes. */
const SILENT = /^(?:void|\*|\/|&?\s*(?:mut\s+)?self|cls|this)$/;

/** A function's parameters as its signature writes them; null when there is none, or it was cut. */
export const parameterTexts = (symbol: IndexedSymbol): string[] | null => partsOf(symbol)?.parts.filter((part) => !SILENT.test(part)) ?? null;

/** Whether a call may leave a parameter out, by how it is written: with a default, a question mark, or taking what is left over. */
export function canLeaveOut(parameter: string, language: string | null): boolean {
  let flat = parameter;
  for (let last = ""; last !== flat;) { last = flat; flat = flat.replace(/\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}|<[^<>]*>/g, ""); }
  return /(?<![=!<>])=(?![=>])|\.\.\.|^\*|[\w$]\?\s*:|^(?:params|vararg)\b/.test(flat) || (language === "ruby" && /^&|^\w+:\s*\S/.test(flat));
}

/** The signature with its parameters put down another way; null when it cannot be taken apart. */
export function headWith(symbol: IndexedSymbol, rewrite: (texts: readonly string[]) => readonly string[]): string | null {
  const found = partsOf(symbol);
  if (!found || found.parts.some((part) => part === "*" || part === "/")) return null;
  const { open, end, parts } = found;
  const texts = [...parts.filter((part) => SILENT.test(part) && part !== "void"), ...rewrite(parts.filter((part) => !SILENT.test(part)))];
  return `${symbol.signature!.slice(0, open + 1)}${texts.join(", ")}${symbol.signature!.slice(end)}`;
}

/** Names of a function's parameters by its signature; null when there is none, or it was cut or takes values apart. */
export function parametersOf(symbol: IndexedSymbol, language: string | null): string[] | null {
  const isTypeFirst = /^(?:java|csharp|c|cpp|groovy|dart|objectivec)$/.test(language ?? "");
  const names = parameterTexts(symbol)?.map((part) => {
    const plain = part.replace(/\s*=(?!>)[\s\S]*$/, "").replace(/^(?:(?:@\w+(?:\([^)]*\))?|public|private|protected|readonly|override|mut|const|final|vararg|crossinline|noinline)\s+)*/, "");
    if (language === "php") return /\$(\w+)/.exec(plain)?.[1];
    if (language === "swift") return /^(?:\w+\s+)?(\w+)\s*:/.exec(plain)?.[1];
    if (isTypeFirst) return /([A-Za-z_]\w*)\s*(?:\[[^\]]*\])*$/.exec(plain)?.[1];
    return /^(?:\.\.\.|\*{1,2}|&)?([A-Za-z_$][\w$]*)/.exec(plain)?.[1];
  });
  return names?.every((one) => one !== undefined) ? names as string[] : null;
}
