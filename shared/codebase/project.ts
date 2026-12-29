/** An index together with the text of its files: what a range of lines holds, what a name stands for, and what a function calls. */
import { analyseText, type Analysis } from "./analyse/index.js";
import { commentLines, firstSentence, plainWords } from "./analyse/source-text.js";
import { baseName, isExamplePath } from "./classify.js";
import { normaliseNewlines, shortHash } from "./hash.js";
import { lineAt, splitLines } from "./lex.js";
import { qualifiersOf } from "./link.js";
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
  how: "calls" | "creates" | "uses";
  /** False when the target was chosen among several declarations of that name, or the type of an object was guessed. */
  certain: boolean;
}

const CALLABLE: ReadonlySet<SymbolKind> = new Set<SymbolKind>(["function", "method", "macro"]);
const TYPES: ReadonlySet<SymbolKind> = new Set<SymbolKind>(["class", "interface", "struct", "enum", "trait", "type"]);
export const isCallable = ({ kind }: IndexedSymbol): boolean => CALLABLE.has(kind);
export const isType = ({ kind }: IndexedSymbol): boolean => TYPES.has(kind);
export const spanOf = ({ line, endLine }: { line: number; endLine: number }): number => endLine - line + 1;
export const sameSymbol = (a: Declared, b: Declared): boolean => a.file === b.file && a.symbol.line === b.symbol.line && a.symbol.name === b.symbol.name;

/** Languages in which a method may call another of its class without saying `this`. */
const IMPLICIT_SELF = new Set(["java", "kotlin", "csharp", "cpp", "swift", "ruby", "groovy", "scala"]);
const SELF = /^(?:this|self|Self|cls|static)$/;
const WORD = /[A-Za-z_$][\w$]*[!?]?/g;
/** The longest documentation shown above a declaration; more would push the code out of sight. */
const MAX_LEADING_LINES = 12;

interface Imported {
  target: Declared;
  certain: boolean;
}

export class Project {
  private readonly positions: ReadonlyMap<string, number>;
  private readonly analyses = new Map<number, Analysis | null>();
  private readonly split = new Map<number, readonly string[]>();
  private readonly whole = new Map<number, string>();
  private readonly tops = new Map<number, Map<string, { symbol: IndexedSymbol; count: number }>>();
  private readonly importedBy = new Map<number, Map<string, Imported>>();
  private readonly found = new Map<string, readonly Reference[]>();
  /** Every method name in the project; undefined when the index had to leave some out. */
  private readonly methodNames: ReadonlySet<string> | undefined;
  private incoming: ReadonlyArray<ReadonlyArray<{ from: number; line: number; names: readonly string[]; loose: boolean }>> | undefined;

  constructor(readonly index: CodebaseIndex, readonly texts: FileTexts) {
    this.positions = new Map(index.files.map(({ path }, at) => [path, at]));
    this.methodNames = index.files.some(({ symbolsOmitted }) => symbolsOmitted) ? undefined : new Set(index.files.flatMap(({ symbols }) => symbols.filter((symbol) => symbol.parent !== undefined && isCallable(symbol)).map(({ name }) => name)));
  }

  at(path: string): number | undefined { return this.positions.get(path); }
  file(file: number): IndexedFile { return this.index.files[file]!; }
  /** Whether a file is the project's own source, rather than a test, an example or a setting. */
  isMain(file: number): boolean { const { category, path } = this.file(file); return category === "source" && !isExamplePath(path); }

  /** What the analyser says about a file, or null when its text is missing or is not the indexed version. */
  analysis(file: number): Analysis | null {
    const known = this.analyses.get(file);
    if (known !== undefined) return known;
    const { path, hash } = this.file(file);
    const raw = this.texts.get(path);
    const text = raw === undefined ? undefined : normaliseNewlines(raw);
    const analysis = text !== undefined && shortHash(text) === hash ? analyseText(path, text) : null;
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
    return this.file(file).symbols.find(({ name, line }) => line === symbol.line && name === symbol.name)?.uses ?? 0;
  }

  cite(file: number, startLine: number, endLine: number): Citation {
    const lines = this.lines(file);
    const { path } = this.file(file);
    if (startLine < 1 || startLine > endLine || endLine > lines.length) throw new RangeError(`${path} has no lines ${startLine}-${endLine}.`);
    return { path, startLine, endLine, sha: this.index.repo.sha, excerptHash: shortHash(lines.slice(startLine - 1, endLine).join("\n")) };
  }
  /** The cited lines, cut to the most a document may carry. */
  excerpt(file: number, startLine: number, endLine: number): string { return this.lines(file).slice(startLine - 1, Math.min(endLine, startLine - 1 + MAX_EXCERPT_LINES)).join("\n"); }

  /** The first sentence of a declaration's documentation, whole where the index had to cut it. */
  doc(file: number, symbol: IndexedSymbol): string {
    const { doc = "" } = symbol;
    if (!doc.endsWith("…")) return doc;
    const words = plainWords(commentLines(this.lines(file).slice(this.range(file, symbol).startLine - 1, symbol.line + 14).join("\n")).join(" "));
    const at = words.indexOf(doc.slice(0, -1).trimEnd());
    return at < 0 ? doc : firstSentence(words.slice(at), 320) || doc;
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
  methods(file: number, parent: string, name: string): IndexedSymbol[] { return this.symbols(file).filter((symbol) => symbol.parent === parent && symbol.name === name && isCallable(symbol)); }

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
      const all = new Set([...(edge.names ?? []), ...written.flatMap((fact) => fact.names.map(({ name }) => name).filter((name) => name !== "*" && name !== "default"))]);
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
    const locals = new Map<string, boolean>();
    const isLocal = (name: string) => { const answer = locals.get(name) ?? isDeclaredWithin(body, name); locals.set(name, answer); return answer; };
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
      const isCall = isBare || /^[\w$!?]*\s*(?:(?:::)?<[^<>()]*(?:<[^<>()]*>)?[^<>()]*>)?\s*\(/.test(body.slice(offset, offset + 160)) || /\bnew\s+$/.test(before);
      // `Reply{…}` and `Reply { … }` build a value in Go, Rust and C++; after `)` it is what a function returns.
      const isBuilt = offset < headEnd ? false : language === "ruby" ? /^[\w:]+\.new\b/.test(body.slice(offset, offset + 80)) : (language === "go" ? /\bnew\(\s*$/.test(before) : isCall) || (/^[\w$]+\s*\{/.test(body.slice(offset, offset + 80)) && /(?:[=(,&]|(?<!\)\s*):|\breturn)\s*&?\s*$/.test(before));
      references.push({ to: target, line, at: from + offset, how: isType(target.symbol) ? isBuilt ? "creates" : "uses" : isCall && isCallable(target.symbol) ? "calls" : "uses", certain });
    };
    const own = (name: string) => { const found = this.top(file).get(name); return found ? { target: { file, symbol: found.symbol }, certain: found.count === 1 } : undefined; };
    const method = (at: number, parent: string, name: string) => { const [first, ...others] = this.methods(at, parent, name); return first ? { target: { file: at, symbol: first }, certain: !others.length } : undefined; };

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
      const after = body.slice(offset + name.length, offset + name.length + 3).trimStart();
      // `name =` gives a local or an argument its value; `name:` in an object or call names a field.
      if (/^=(?![=>~])/.test(after) || (/^:(?!:)/.test(after) && /[{,(]\s*$/.test(body.slice(Math.max(0, offset - 40), offset)))) continue;
      const chain = receiversBefore(body, offset);
      if (!chain) continue;
      const [near, further] = chain;
      let hit: { target: Declared; certain: boolean } | undefined;
      if (near === undefined) {
        const isBare = language === "ruby" || /^\(/.test(after);
        hit = (self !== undefined && isBare && IMPLICIT_SELF.has(language ?? "") ? method(file, self, name) : undefined) ?? own(name) ?? imported.get(name);
        if (hit && (isLocal(name) || (isCrowded && /^[A-Z]/.test(name)))) continue;
      } else if (SELF.test(near) && chain.length === 1) hit = self === undefined ? undefined : method(file, self, name);
      else if (chain.length === 1 || (SELF.test(further ?? "") && chain.length === 2)) {
        hit = chain.length === 1 ? imported.get(`${near}.${name}`) : undefined;
        if (!hit && /^(?:\(|<|::<)/.test(after) && this.methodNames?.has(name) !== false) {
          const type = chain.length === 1 && !isLocal(near) ? own(near) ?? imported.get(near) : undefined;
          const holder = type && isType(type.target.symbol) ? type : typeOf(near, chain.length === 2);
          if (holder) { const found = method(holder.target.file, holder.target.symbol.name, name); hit = found && { target: found.target, certain: found.certain && holder.certain }; }
        }
      }
      if (hit) add(hit.target, offset, hit.certain);
    }
    return references;
  }

  /** The type of a variable, parameter or field, where the code says so. */
  private typeOf(file: number, variable: string, body: string, isField: boolean): Imported | undefined {
    const text = isField ? this.analysis(file)!.masked : body;
    const word = variable.replace(/\$/g, "\\$");
    const patterns = [
      `(?<![\\w$.])${word}\\s*[?!]?\\s*:\\s*(?:&(?:'\\w+\\s+)?(?:mut\\s+)?|\\*|\\w+\\.)?([A-Z]\\w*)`, `(?<![\\w$])${word}\\s*(?::[^=\\n]*)?(?::=|=)\\s*(?:await\\s+)?(?:new\\s+|&)?([A-Z]\\w*)\\s*(?:<[^()\\n]*>)?[({]`,
      `(?<![\\w$.])([A-Z]\\w*)(?:<[^;()\\n]*>)?\\s*[*&]?\\s+[*&]?${word}\\s*[;=,)({]`, `(?<![\\w$.])${word}\\s+\\*?(?:\\w+\\.)?([A-Z]\\w*)\\s*[,)\\n]`,
    ];
    const names = new Set(patterns.flatMap((pattern) => [...text.matchAll(new RegExp(pattern, "g"))].map((match) => match[1]!)));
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

  /** The one type of the project that a function hands back, by its signature. */
  private returned(file: number, holder: string | undefined, name: string): Imported | undefined {
    const parent = holder === undefined ? undefined : this.typeNamed(file, holder);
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

/** The names before a dot: for `this.notes.push`, "notes" and "this". Null when the receiver is itself a computed value. */
function receiversBefore(code: string, at: number): string[] | null {
  const found: string[] = [];
  for (let end = at; ;) {
    const link = /(?:\s*(?:\?\.|!\.|&\.|\.|::|->)\s*|@)$/.exec(code.slice(Math.max(0, end - 60), end));
    if (!link) return found;
    end -= link[0].length;
    if (link[0] === "@") { found.push("self"); return found; }
    const word = /[A-Za-z_$][\w$]*$/.exec(code.slice(Math.max(0, end - 100), end));
    // A leading dot is Swift's or a spread's; a closing bracket ends a call whose result nobody named.
    if (!word) return null;
    found.push(word[0]);
    end -= word[0].length;
  }
}

/** Words that can stand before a name without being its type. */
const NOT_A_TYPE = "return|new|throw|delete|else|case|goto|await|yield|in|of|not|and|or|is|do|typeof|instanceof|raise|assert|echo|print|defer|go|move|ref";

/** Whether a declaration has a parameter or local variable of this name, which hides whatever the file knows by it. */
export function isDeclaredWithin(body: string, name: string): boolean {
  const word = name.replace(/[$!?]/g, "\\$&");
  const has = (pattern: string) => new RegExp(pattern, "m").test(body);
  if (has(`\\b(?:const|let|var|val|auto|mut|fn|func|def|function|class|as)\\s+${word}(?![\\w$])`) || has(`\\b(?:const|let|var)\\s*[{[][^=;]*(?<![\\w$])${word}(?![\\w$])[^=;]*[}\\]]\\s*=`)) return true;
  // Types and constants start with a capital in every language read here, and are not assigned in passing.
  if (/^[A-Z]/.test(name)) return false;
  const open = body.indexOf("(");
  const head = open < 0 ? "" : body.slice(open, closing(body, open));
  if (new RegExp(`(?<![\\w$.])(?<![:=]\\s*)${word}\\s*[,:)=?]`).test(head)) return true;
  return has(`(?<![\\w$.])${word}(?:\\s*,\\s*[\\w$]+)*\\s*:=`) || has(`^\\s*(?:[\\w$]+\\s*,\\s*)*${word}\\s*(?:,\\s*[\\w$]+\\s*)*(?::[^=\\n]+)?=(?![=>~])`)
    || has(`\\bfor\\b\\s*\\(?[^;{\\n]*(?<![\\w$.])${word}\\b[\\s\\w$,)\\]}]*(?:\\bof\\b|\\bin\\b|:|=|\\brange\\b)`)
    || has(`\\|[^|\\n]*(?<![\\w$.])${word}\\b[^|\\n]*\\|`) || has(`(?<![\\w$.])${word}\\s*=>`) || has(`\\([^()]*(?<![\\w$.])${word}\\b[^()]*\\)\\s*(?::[^=\\n]*)?=>`)
    || has(`(?:^|[;{(,])\\s*(?!(?:${NOT_A_TYPE})\\b)[A-Za-z_][\\w:<>,\\[\\].]*(?:\\s*[*&]+\\s*|\\s+)(?!(?:${NOT_A_TYPE})\\b)${word}\\s*[=;:]`);
}

/** Offset just past the bracket that closes the one at `open`. */
export function closing(code: string, open: number): number {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === "(") depth += 1;
    else if (code[at] === ")") { depth -= 1; if (!depth) return at + 1; }
  }
  return code.length;
}

export const stemOf = (path: string): string => baseName(path).replace(/\.[^.]+$/, "");
/** What a symbol is called where its class matters: `Notebook.find`. */
export function fullName(symbol: IndexedSymbol, language: string | null): string {
  const { name, parent, kind } = symbol;
  if (!parent || kind === "heading") return name;
  return `${parent}${language === "rust" || language === "cpp" || language === "php" || (language === "ruby" && !isCallable(symbol)) ? "::" : language === "ruby" ? "#" : "."}${name}`;
}

/** A function's parameters as its signature writes them; null when there is none, or it was cut. */
export function parameterTexts({ name, signature }: IndexedSymbol): string[] | null {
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
  return parts.filter((part) => part && !/^(?:void|\*|\/|&?\s*(?:mut\s+)?self|cls|this)$/.test(part));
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
