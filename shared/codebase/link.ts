/** Connects analysed files: which depends on which, by what names, and which tests exercise which source. */
import type { Analysis } from "./analyse/index.js";
import type { ImportedName, ImportFact } from "./analyse/source-text.js";
import { baseName, directoryOf } from "./classify.js";
import { components } from "./graph.js";
import { lineAt } from "./lex.js";
import type { Resolver } from "./resolve.js";
import type { AnalysedCategory, FileEdge } from "./types.js";

export interface LinkFile {
  path: string;
  category: AnalysedCategory;
  analysis: Analysis;
  /** Shows, measures or documents the project, and is no part of it. */
  isExample?: boolean;
}

export interface Links {
  /** Per file, sorted by line then target. */
  edges: FileEdge[][];
  external: string[][];
  unresolved: string[][];
  /** Per file, how many other files take each symbol, by symbol position. */
  uses: Array<Map<number, number>>;
  covers: number[][];
  /** Per file, the files that declare what it uses, past any re-export, with how many names it takes from each. */
  reaches: ReadonlyArray<ReadonlyMap<number, number>>;
}

/** Where a name is really declared, after following re-exports. */
export interface Declared {
  file: number;
  symbol: number;
}

const SCRIPTS = new Set(["typescript", "javascript", "vue", "svelte", "astro"]);
/** How a member of an imported module is written. */
const MEMBER: Readonly<Record<string, string>> = { rust: "::", ruby: "::" };
export const MAX_NAMES = 8;
const MAX_COVERS = 12;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function linkFiles(files: readonly LinkFile[], resolver: Resolver): Links {
  const position = new Map(files.map((file, at) => [file.path, at]));
  const language = (at: number) => files[at]!.analysis.language ?? "";

  /** Top-level symbols by name; where a name repeats, the exported one stands for it. */
  const tops = files.map(({ analysis }) => {
    const found = new Map<string, number>();
    const { symbols } = analysis.facts;
    symbols.forEach((symbol, at) => {
      if (symbol.parent || symbol.kind === "heading") return;
      const other = found.get(symbol.name);
      if (other === undefined || (symbol.exported && !symbols[other]!.exported)) found.set(symbol.name, at);
    });
    return found;
  });
  /** The local name behind each exported one, where the two differ. */
  const exportedAs = files.map(({ analysis }) => new Map([...analysis.facts.aliases ?? []].map(([local, exported]) => [exported, local])));

  // Every page of a generated manual loads the same few scripts, which says nothing about the project.
  const resolved = files.map(({ path, category, analysis }) => category === "docs" && analysis.language === "html" ? [] : analysis.facts.imports.map((fact) => ({ fact, result: resolver.resolve(path, analysis.language ?? "", fact) })));

  /** Follow a name through re-exports to the file and symbol that declare it. */
  const definition = (file: number, name: string, seen = new Set<string>()): Declared | null => {
    const key = `${file}\0${name}`;
    if (seen.has(key) || seen.size > 200) return null;
    seen.add(key);
    const local = exportedAs[file]!.get(name) ?? name;
    const symbol = tops[file]!.get(local) ?? tops[file]!.get(name);
    if (symbol !== undefined) return { file, symbol };
    const through = (fact: ImportFact, inner: string): Declared | null => {
      const entry = resolved[file]!.find((one) => one.fact === fact)!;
      for (const match of entry.result.matches) {
        const target = position.get(match.path);
        if (target === undefined || target === file) continue;
        const found = definition(target, inner, seen);
        if (found) return found;
      }
      return null;
    };
    const { imports } = files[file]!.analysis.facts;
    for (const fact of imports) for (const taken of fact.names) {
      if (taken.name !== "*" && (taken.local === local || taken.local === name)) { const found = through(fact, taken.name); if (found) return found; }
    }
    for (const fact of imports) if ((fact.reexport || language(file) === "python") && fact.names.some((taken) => taken.name === "*" && taken.local === "*")) { const found = through(fact, name); if (found) return found; }
    return null;
  };

  /** Every name written in a file with the line it first appears on, leaving out members of something else and keys. */
  const wordsOf = new Map<number, Map<string, number>>();
  const words = (file: number): Map<string, number> => {
    const known = wordsOf.get(file);
    if (known) return known;
    const { masked, lineStarts } = files[file]!.analysis;
    const code = language(file) === "go" ? withoutGoFields(masked.replace(/^\s*package[ \t]+\w+/m, (clause) => clause.replace(/\S/g, " "))) : masked;
    const found = new Map<string, number>();
    if (language(file) === "shell") {
      // A function is called where a command stands, or handed to another command by a name no plain word would be.
      for (const match of code.matchAll(/(^|[;&|({!`]|\b(?:then|do|else|elif|if|while|until|run|trap|exec|time|command|eval)\b)?([ \t]*)(?<![\w$./-])([A-Za-z_][\w-]*)(?![\w./=-]|\))/gm)) {
        const name = match[3]!;
        if (!found.has(name) && (match[1] !== undefined || /[a-z\d]_[a-z\d]/i.test(name))) found.set(name, lineAt(lineStarts, match.index + match[0].length - name.length));
      }
      wordsOf.set(file, found);
      return found;
    }
    for (const match of code.matchAll(/(?<![\w$]|[^.]\.|->|\$)[A-Za-z_][\w]*/g)) {
      if (found.has(match[0])) continue;
      // `Handler: h` in a literal names a field, not the type `Handler`.
      if (language(file) === "go" && /^\s*:(?!=)/.test(code.slice(match.index + match[0].length, match.index + match[0].length + 4))) continue;
      found.set(match[0], lineAt(lineStarts, match.index));
    }
    wordsOf.set(file, found);
    return found;
  };

  /** What a file takes from the modules it names: `path.join` gives "join" for the qualifier "path". */
  const membersOf = (file: number, qualifiers: readonly string[]): Map<string, string[]> => {
    const found = new Map<string, string[]>();
    if (!qualifiers.length) return found;
    const separator = MEMBER[language(file)] ?? ".";
    const names = [...new Set(qualifiers)].sort((a, b) => b.length - a.length).map(escaped).join("|");
    const pattern = new RegExp(`(?<![\\w$.]|::)(${names})\\s*(?:${escaped(separator)}|\\?\\.)\\s*([A-Za-z_$][\\w$]*[!?]?)`, "g");
    for (const [, qualifier, member] of files[file]!.analysis.masked.matchAll(pattern)) {
      const list = found.get(qualifier!);
      if (!list) found.set(qualifier!, [member!]); else if (!list.includes(member!)) list.push(member!);
    }
    return found;
  };

  const usedBy = files.map(() => new Map<number, Set<number>>());
  const markUse = (by: number, declared: Declared) => {
    if (declared.file === by) return;
    const users = usedBy[declared.file]!.get(declared.symbol);
    if (users) users.add(by); else usedBy[declared.file]!.set(declared.symbol, new Set([by]));
  };

  interface Draft { line: number; names: string[]; reference: boolean; loose: boolean; deferred: boolean; late?: true }
  const drafts = files.map(() => new Map<number, Draft>());
  const reaches = files.map(() => new Map<number, number>());
  const connect = (from: number, to: number, line: number, names: readonly string[], reference: boolean, loose = false, deferred = false) => {
    if (from === to) return;
    const known = drafts[from]!.get(to);
    if (!known) { drafts[from]!.set(to, { line, names: [...new Set(names)], reference, loose, deferred }); return; }
    known.loose &&= loose;
    // Only another import statement says when the file is loaded; a later use of its names does not.
    if (!reference) known.deferred = deferred && (known.reference || known.deferred);
    for (const name of names) if (!known.names.includes(name)) known.names.push(name);
    if (known.reference && !reference) { known.reference = false; known.line = line; } else if (known.reference === reference) known.line = Math.min(known.line, line);
  };

  const external = files.map(() => new Set<string>());
  const unresolved = files.map(() => new Set<string>());

  files.forEach(({ path }, from) => {
    const kind = language(from);
    /** The names a file takes from one target, as the target spells them, following each to its declaration. */
    const take = (to: number, names: readonly ImportedName[], members: ReadonlyMap<string, string[]>): string[] => {
      const taken: string[] = [];
      const add = (name: string) => {
        const declared = definition(to, name);
        if (declared) { markUse(from, declared); if (declared.file !== from) reaches[from]!.set(declared.file, (reaches[from]!.get(declared.file) ?? 0) + 1); }
        const spelled = name === "default" && declared ? files[declared.file]!.analysis.facts.symbols[declared.symbol]!.name : name;
        if (spelled !== "default" && !taken.includes(spelled)) taken.push(spelled);
      };
      for (const { name, local } of names) {
        if (name !== "*") { if (name !== "default" || definition(to, "default")) add(name); continue; }
        // Any file may reopen a Ruby module, so naming one says nothing about where it is.
        if (local === "*") { for (const [word, symbol] of tops[to]!) if (words(from).has(word) && !tops[from]!.has(word) && !(kind === "ruby" && files[to]!.analysis.facts.symbols[symbol]!.kind === "module")) add(word); continue; }
        // A member counts only when the target offers it: `utils.name.length` must not invent `name`.
        for (const member of members.get(local) ?? []) if (definition(to, member)) add(member);
      }
      return taken;
    };

    const entries = resolved[from]!;
    const qualifiers = entries.flatMap(({ fact, result }) => result.matches.length ? qualifiersOf(kind, fact, result.matches.flatMap((match) => match.names)) : []);
    const members = membersOf(from, qualifiers);

    for (const { fact, result } of entries) {
      if (result.external !== undefined) { const name = result.external.slice(0, 200); if (name) external[from]!.add(name); continue; }
      const targets = result.matches.flatMap((match) => { const to = position.get(match.path); return to === undefined || to === from ? [] : [{ to, names: match.names }]; });
      if (!targets.length) {
        // Missing altogether, or left out of the index: either way there is no file here to lead to.
        if (result.missing || (result.matches.length > 0 && !result.matches.some((match) => position.has(match.path)))) unresolved[from]!.add(fact.specifier.slice(0, 400));
        continue;
      }

      if (kind === "go" || (fact.form === "wildcard" && kind !== "rust")) {
        // The import names a package of several files; the ones that count are those whose names are used.
        const local = fact.names[0]?.local ?? "*";
        const used = kind === "go" && local !== "*" ? members.get(local) ?? [] : [...words(from).keys()];
        const hits = targets.map(({ to }) => ({ to, names: used.filter((name) => tops[to]!.has(name) && !tops[from]!.has(name)) })).filter(({ names }) => names.length);
        for (const { to, names } of hits) connect(from, to, fact.line, take(to, names.map((name) => ({ name, local: name })), members), false);
        if (!hits.length && kind === "go") connect(from, targets.map(({ to }) => to).sort((a, b) => Number(Boolean(files[b]!.analysis.facts.summary)) - Number(Boolean(files[a]!.analysis.facts.summary)) || a - b)[0]!, fact.line, [], false);
        continue;
      }
      for (const { to, names } of targets) {
        // Headers, `require` and `source` name no names: what the file goes on to use of the target is what it takes.
        const wanted = fact.runs ? [] : names.length || !["c", "cpp", "ruby", "shell", "php"].includes(kind)
          ? kind === "rust" && fact.form === "path" ? [{ name: "*", local: fact.specifier }] : kind === "python" ? names.map((name) => name.name === "*" && fact.specifier.includes(".") && name.local === fact.specifier.split(".")[0] ? { ...name, local: fact.specifier } : name) : names
          : [{ name: "*", local: "*" }];
        // A Rust path written out in full reaches a module; the crate root that merely declares it is not a dependency.
        if (kind === "rust" && fact.form === "wildcard" && resolved[to]!.some((entry) => entry.fact.form === "path" && entry.result.matches.some((match) => match.path === path))) continue;
        const target = kind === "rust" ? throughRust(to, wanted) : [{ to, names: wanted }];
        for (const one of target) if (one.to !== from) {
          const taken = take(one.to, one.names, members);
          const isPassedOn = kind === "rust" && (fact.form === "path" ? !taken.length : fact.reexport === true && !taken.some((name) => writtenTwice(files[from]!.analysis.masked, name)));
          connect(from, one.to, fact.line, taken, false, fact.typeOnly === true || isPassedOn, fact.deferred);
        }
      }
    }
  });

  /**
   * `use crate::Frame` is a path through the module tree, not an import of the
   * file that re-exports `Frame`, so it leads to the file that declares it.
   */
  function throughRust(to: number, names: readonly ImportedName[]): Array<{ to: number; names: ImportedName[] }> {
    const byFile = new Map<number, ImportedName[]>();
    for (const name of names) {
      const declared = name.name === "*" ? null : definition(to, name.name);
      const target = declared?.file ?? to;
      const spelled = declared ? { name: files[declared.file]!.analysis.facts.symbols[declared.symbol]!.name, local: name.local } : name;
      const list = byFile.get(target);
      if (list) list.push(spelled); else byFile.set(target, [spelled]);
    }
    return [...byFile].map(([file, list]) => ({ to: file, names: list }));
  }

  /** Ruby classes and modules by their full name, such as "Sinatra::Base", with every file that opens them. */
  let constants: Map<string, Declared[]> | undefined;
  const rubyNames = new Map<number, Map<number, string>>();
  const rubyNamesOf = (file: number): Map<number, string> => {
    const known = rubyNames.get(file);
    if (known) return known;
    const found = new Map<number, string>();
    const open: Array<{ name: string; end: number }> = [];
    files[file]!.analysis.facts.symbols.forEach((symbol, at) => {
      if (symbol.kind !== "class" && symbol.kind !== "module") return;
      while (open.length && open.at(-1)!.end < symbol.line) open.pop();
      // `class Rack::Builder` opens a class inside another module by its path.
      const written = /^(?:class|module)\s+([\w:]+)/.exec(symbol.signature ?? "")?.[1]?.replace(/^::/, "") ?? symbol.name;
      const name = open.length ? `${open.at(-1)!.name}::${written}` : written;
      found.set(at, name);
      open.push({ name, end: symbol.endLine });
    });
    rubyNames.set(file, found);
    return found;
  };

  /** The Ruby classes and modules a file mentions that one other file is the home of. */
  function rubyConstants(from: number): Array<Declared & { name: string; line: number }> {
    if (!constants) {
      constants = new Map();
      files.forEach(({ category }, file) => {
        if (category !== "source" || language(file) !== "ruby") return;
        for (const [symbol, name] of rubyNamesOf(file)) { const same = constants!.get(name); if (!same) constants!.set(name, [{ file, symbol }]); else if (same.at(-1)!.file !== file) same.push({ file, symbol }); }
      });
    }
    const flat = (text: string) => text.replace(/\.\w+$/, "").replace(/[^A-Za-z\d]/g, "").toLowerCase();
    /** The file named after the constant; failing that, the only one that opens it, if it is about the same thing. */
    const home = (name: string): Declared | null => {
      const all = constants!.get(name);
      if (!all) return null;
      const named = all.filter(({ file }) => flat(files[file]!.path).endsWith(flat(name)));
      if (named.length) return named.sort((a, b) => files[a.file]!.path.length - files[b.file]!.path.length)[0]!;
      const [only] = all;
      const isPlainClass = !name.includes("::") && files[only!.file]!.analysis.facts.symbols[only!.symbol]!.kind === "class";
      return all.length === 1 && (isPlainClass || flat(files[only!.file]!.path).includes(flat(name.split("::")[0]!))) ? only! : null;
    };
    const { masked, lineStarts } = files[from]!.analysis;
    const own = new Set(rubyNamesOf(from).values());
    const scopes = [...new Set([...own].flatMap((name) => name.split("::").map((_, at, parts) => parts.slice(0, parts.length - at).join("::"))))].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
    const seen = new Set<string>();
    const found: Array<Declared & { name: string; line: number }> = [];
    for (const match of masked.matchAll(/(?<![\w:.@$])(::)?([A-Z]\w*(?:::[A-Z]\w*)*)/g)) {
      if (seen.has(match[0])) continue;
      seen.add(match[0]);
      const parts = match[2]!.split("::");
      search: for (let length = parts.length; length > 0; length -= 1) {
        const written = parts.slice(0, length).join("::");
        for (const scope of match[1] ? [""] : [...scopes, ""]) {
          const name = scope ? `${scope}::${written}` : written;
          if (own.has(name)) break search;
          const declared = home(name);
          if (!declared) continue;
          if (declared.file !== from) found.push({ ...declared, name: parts[length - 1]!, line: lineAt(lineStarts, match.index) });
          break search;
        }
      }
    }
    return found;
  }

  linkByReference();

  /** Languages where files of one package, module or program see each other without an import. */
  function linkByReference(): void {
    /** Declarations that only one file in the repository makes, for languages with one shared space. */
    const unique = new Map<string, Map<string, { file: number; symbol: number } | null>>();
    const offer = (space: string, name: string, file: number, symbol: number) => {
      let names = unique.get(space);
      if (!names) unique.set(space, names = new Map());
      const known = names.get(name);
      names.set(name, known === undefined ? { file, symbol } : known && known.file === file ? known : null);
    };
    const scripts = new Map<string, number | null>();
    files.forEach(({ path, category, analysis }, file) => {
      const kind = language(file);
      const { symbols, package: space } = analysis.facts;
      if (category !== "source") return;
      symbols.forEach((symbol, at) => {
        if (kind === "go" && !symbol.parent) offer(`go ${directoryOf(path)} ${space ?? ""}`, symbol.name, file, at);
        else if (["java", "kotlin", "csharp", "php"].includes(kind) && !symbol.parent) offer(`${kind === "kotlin" ? "java" : kind} ${space ?? ""}`, symbol.name, file, at);
        else if (kind === "swift" && !symbol.parent) offer("swift", symbol.name, file, at);
        else if (kind === "shell" && symbol.kind === "function") offer("shell", symbol.name, file, at);
        // A header declares; the file with the body is what a call reaches.
        else if ((kind === "c" || kind === "cpp") && /\.(?:c|cc|cpp|cxx)$/i.test(path) && symbol.exported && (symbol.kind === "function" || (symbol.kind === "method" && symbol.parent && !symbol.name.startsWith("operator")))) offer("c", symbol.parent ? `${symbol.parent}::${symbol.name}` : symbol.name, file, at);
      });
      if (kind === "shell") { const name = baseName(path); scripts.set(name, scripts.has(name) ? null : file); }
    });

    /** For each C++ class, the file that holds most of its methods' bodies. */
    const bodies = new Map<string, Map<number, { count: number; symbol: number }>>();
    files.forEach(({ path, category, analysis }, file) => {
      if (category !== "source" || language(file) !== "cpp" || !/\.(?:cc|cpp|cxx)$/i.test(path)) return;
      analysis.facts.symbols.forEach((symbol, at) => {
        if (symbol.kind !== "method" || !symbol.parent) return;
        let homes = bodies.get(symbol.parent);
        if (!homes) bodies.set(symbol.parent, homes = new Map());
        const known = homes.get(file);
        if (known) known.count += 1; else homes.set(file, { count: 1, symbol: at });
      });
    });

    files.forEach(({ path, analysis }, from) => {
      const kind = language(from);
      const { package: space } = analysis.facts;
      const own = new Set(analysis.facts.symbols.map((symbol) => symbol.name));
      const reach = (to: number, symbol: number, name: string, line: number) => {
        if (to === from) return;
        connect(from, to, line, [name], true);
        markUse(from, { file: to, symbol });
        reaches[from]!.set(to, (reaches[from]!.get(to) ?? 0) + 1);
      };
      const lookUp = (space: string, accept: (name: string) => boolean = () => true) => {
        const names = unique.get(space);
        if (!names) return;
        for (const [word, line] of words(from)) {
          const found = names.get(word);
          if (found && found.file !== from && !own.has(word) && accept(word)) reach(found.file, found.symbol, word, line);
        }
      };
      const called = (name: string) => new RegExp(`(?<![\\w.>])${escaped(name)}\\s*[(<]`).test(analysis.masked);
      if (kind === "go") lookUp(`go ${directoryOf(path)} ${(space ?? "").replace(/_test$/, "")}`, (name) => /^[A-Z]/.test(name) || !shadowed(analysis.masked, name));
      else if (kind === "java" || kind === "kotlin") lookUp(`java ${space ?? ""}`, (name) => /^[A-Z]/.test(name) || called(name));
      else if (kind === "php") lookUp(`php ${space ?? ""}`, (name) => /^[A-Z]/.test(name) || called(name));
      else if (kind === "csharp") {
        // A type sees its own namespace and the ones around it.
        const parts = (space ?? "").split(".");
        for (let length = parts.length; length > 0; length -= 1) lookUp(`csharp ${parts.slice(0, length).join(".")}`, (name) => /^[A-Z]/.test(name));
      } else if (kind === "swift") lookUp("swift", (name) => /^[A-Z]/.test(name) || called(name));
      else if (kind === "ruby") {
        for (const { file, symbol, name, line } of rubyConstants(from)) reach(file, symbol, name, line);
      } else if (kind === "shell") {
        lookUp("shell");
        for (const match of analysis.masked.matchAll(/(?<![\w.$-])[\w.-]*[\w]-[\w.-]+|(?<![\w.$-])[\w-]+\.(?:sh|bash)\b/g)) {
          const to = scripts.get(match[0]);
          if (to !== undefined && to !== null && to !== from) connect(from, to, lineAt(analysis.lineStarts, match.index), [], true);
        }
      } else if (kind === "c" || kind === "cpp") {
        // Using a class declared in a header is using the file its methods are written in.
        if (/\.(?:cc|cpp|cxx)$/i.test(path)) for (const { line, names } of [...drafts[from]!.values()]) for (const name of names) {
          const [home] = [...bodies.get(name) ?? []].sort((a, b) => b[1].count - a[1].count || a[0] - b[0]);
          if (home && home[0] !== from && !bodies.get(name)!.has(from)) reach(home[0], home[1].symbol, name, line);
        }
        const names = unique.get("c");
        if (!names) return;
        for (const match of analysis.masked.matchAll(/(?<![\w.]|->)((?:[A-Za-z_]\w*::)?[A-Za-z_]\w*)\s*\(/g)) {
          const found = names.get(match[1]!);
          const line = lineAt(analysis.lineStarts, match.index);
          // The definition itself looks like a call.
          if (found && found.file !== from && !own.has(match[1]!) && !analysis.facts.symbols.some((symbol) => symbol.line === line && match[1]!.endsWith(symbol.name))) reach(found.file, found.symbol, match[1]!.split("::").pop()!, line);
        }
      }
    });
  }

  // Putting an import off until it is needed is how a program gets out of a circle of imports.
  const circle = new Map<number, number>();
  components(drafts.map((targets) => [...targets].map(([to, { loose }]) => loose ? { to, loose } : { to }))).forEach((group, at) => { for (const file of group) circle.set(file, at); });
  drafts.forEach((targets, from) => { for (const [to, draft] of targets) if (draft.deferred && !draft.loose && circle.get(from) === circle.get(to)) draft.loose = draft.late = true; });

  const edges = drafts.map((targets) => [...targets].map(([to, { line, names, reference, loose, late }]): FileEdge => ({
    to, line, ...(names.length ? { names: names.slice(0, MAX_NAMES).map((name) => name.slice(0, 200)) } : {}), ...(reference ? { reference: true as const } : {}), ...(loose ? { loose: true as const } : {}), ...(late ? { late: true as const } : {}),
  })).sort((a, b) => a.line - b.line || a.to - b.to));

  return {
    edges,
    external: external.map((names) => [...names].sort()),
    unresolved: unresolved.map((names) => [...names].sort()),
    uses: usedBy.map((symbols) => new Map([...symbols].map(([symbol, users]) => [symbol, users.size]))),
    covers: coverage(files, edges, reaches), reaches,
  };
}

function writtenTwice(code: string, name: string): boolean {
  return (code.match(new RegExp(`\\b${escaped(name)}\\b`, "g"))?.length ?? 0) > 1;
}

/** Names that stand for a whole module in this file, so what follows them is taken from it. */
export function qualifiersOf(kind: string, fact: ImportFact, names: readonly ImportedName[]): string[] {
  const wholes = names.filter(({ name, local }) => name === "*" && local !== "*").map(({ local }) => local);
  if (kind === "python" && fact.specifier.includes(".")) return [...wholes, fact.specifier];
  if (kind === "rust" && fact.form === "path") return [fact.specifier];
  return wholes;
}

/** Go code with field names, interface methods and parameters' names in type declarations blanked: they are not uses. */
function withoutGoFields(code: string): string {
  return code.replace(/\b(?:struct|interface)\s*\{[^{}]*\}/g, (body) => body.replace(/(^|\n)([ \t]*)([\w, \t]+?)(?=[ \t]+[\w*[\]("`]|\()/g, (_, start: string, space: string, names: string) => `${start}${space}${" ".repeat(names.length)}`));
}

/** Whether a lower-case Go name is also declared inside this file's functions, which would make it something else there. */
function shadowed(code: string, name: string): boolean {
  if (name.length < 3) return true;
  return new RegExp(`\\b${name}\\b(?:\\s*,\\s*\\w+)*\\s*:=|,\\s*${name}\\b(?:\\s*,\\s*\\w+)*\\s*:=|\\bvar\\s+${name}\\b|[(,]\\s*${name}(?:\\s*,\\s*\\w+)*\\s+(?:\\*|\\[|\\w|func\\b)`).test(code);
}

/** A test file's name without what marks it as a test: `test_app.py`, `app.test.ts` and `AppTest.java` are all "app". */
function subject(path: string): string {
  return baseName(path).replace(/\.\w+$/, "").replace(/^test[_-]|[._-](?:test|tests|spec|e2e|bench)$|(?<=[a-z0-9])(?:Tests?|TestCase|IT|Spec)$/g, "").replace(/[-_]/g, "").toLowerCase();
}

/** For each test, the source files it exercises: those named like it first, then those it takes the most names from. */
function coverage(files: readonly LinkFile[], edges: ReadonlyArray<readonly FileEdge[]>, reaches: ReadonlyArray<ReadonlyMap<number, number>>): number[][] {
  const isSubject = (at: number) => files[at]!.category === "source" && !files[at]!.isExample;
  const named = new Map<string, number[]>();
  files.forEach(({ path, analysis }, at) => {
    if (!isSubject(at) || !analysis.masked) return;
    const name = subject(path);
    const same = named.get(name);
    if (same) same.push(at); else named.set(name, [at]);
  });
  return files.map(({ path, category, analysis }, at) => {
    if (category !== "test" || !analysis.masked) return [];
    const score = new Map<number, number>();
    for (const { to, names } of edges[at]!) if (isSubject(to)) score.set(to, 1 + (names?.length ?? 0));
    for (const [to, count] of reaches[at]!) if (isSubject(to)) score.set(to, Math.max(score.get(to) ?? 0, 1 + count));
    const sameName = (named.get(subject(path)) ?? []).filter((to) => SCRIPTS.has(files[to]!.analysis.language ?? "") === SCRIPTS.has(analysis.language ?? ""));
    // Several files share common names such as "index"; only one the test already reaches, or the only one, is meant.
    const twin = sameName.find((to) => score.has(to)) ?? (sameName.length === 1 ? sameName[0] : undefined);
    if (twin !== undefined) score.set(twin, (score.get(twin) ?? 0) + 1000);
    return [...score].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_COVERS).map(([to]) => to);
  });
}
