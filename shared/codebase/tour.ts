/**
 * A guided tour of an indexed repository: what it is for, how it is laid out,
 * where it starts, the chain of code that does its main work, the parts beside
 * that chain, how it is tested, and where one would change it. Every stop is a
 * range of real lines, and every connection between stops is one the code makes.
 */
import { clip } from "./analyse/source-text.js";
import { readCode } from "./analyse/index.js";
import { baseName, directoryOf } from "./classify.js";
import { compareText, shortHash } from "./hash.js";
import { lineAt } from "./lex.js";
import { aboutSymbol, lower, sentenceList } from "./modules.js";
import { fullName, isCallable, isType, parametersOf, Project, sameSymbol, spanOf, stemOf, type Declared, type Reference } from "./project.js";
import { CODEBASE_SCHEMA_VERSION, type CodebaseIndex, type CodebaseTour, type FileTexts, type IndexedSymbol, type IndexReference, type TourEdge, type TourStop, type TourStopKind } from "./types.js";
import { MAX_EXCERPT_LINES, MAX_EXCERPT_TEXT } from "./validate.js";

export interface BuildTourOptions {
  /** Most stops to make; by default 8 to 20, by the size of the repository. */
  maxStops?: number;
}

/** A stop before it is connected to the others and written down. */
interface Draft {
  kind: TourStopKind;
  file: number;
  startLine: number;
  endLine: number;
  lead?: IndexedSymbol;
  title: string;
  /** What to say before and after the sentence about how the tour got here. */
  opening: string[];
  closing: string[];
  /** The stop whose code leads here. */
  from?: Draft;
}

const tick = (text: string) => `\`${text.replaceAll("`", "'")}\``;
const plainly = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** Names that say nothing about what a function does. */
const PLAIN_NAMES = /^(?:constructor|init|new|initialize|__\w+__|toString|to_s|String|equals|hashCode|clone|dispose|close|default|Default|fmt|drop|inspect|describe|get|set|clear|reset|size|length|empty)$/;

/** Methods that classes of any purpose have. */
const COMMON_METHODS = /^(?:copy|update|add|remove|delete|find|create|build|run|start|stop|open|read|write|load|save|name|type|value|keys|values|items|get\w*|set\w*|is\w*|has\w*|validate|parse|format|render)$/;

export function referenceTo(index: CodebaseIndex): IndexReference {
  const { owner, name, sha } = index.repo;
  return { owner, name, sha };
}

/** Build the tour. `files` holds the text of the files; a file without text is passed over. */
export function buildTour(index: CodebaseIndex, files: FileTexts, options: BuildTourOptions = {}): CodebaseTour {
  const project = new Project(index, files);
  const main = index.files.map((_, at) => at).filter((at) => project.isMain(at) && index.files[at]!.code > 0);
  const code = main.reduce((sum, at) => sum + index.files[at]!.code, 0);
  const size = main.length > 300 ? 20 : main.length > 60 ? 18 : main.length > 12 ? 15 : main.length > 3 || code > 800 ? 12 : 10;
  const most = Math.max(1, Math.min(64, Math.floor(options.maxStops ?? size)));
  const drafts = planTour(project, main, most);
  return { schemaVersion: CODEBASE_SCHEMA_VERSION, repo: referenceTo(index), stops: connect(project, drafts) };
}

// ---- Choosing the stops ----

function planTour(project: Project, main: readonly number[], most: number): Draft[] {
  // What the other parts leave unused goes to the spine: a program in one file is nothing but its calls.
  let drafts: Draft[] = [];
  for (let extra = 0, round = 0; round < 4; round += 1) {
    const plan = planWith(project, main, most, extra);
    if (plan.length <= drafts.length) break;
    drafts = plan;
    if (drafts.length >= most) break;
    extra += most - drafts.length;
  }
  return drafts;
}

function planWith(project: Project, main: readonly number[], most: number, extra: number): Draft[] {
  const { index } = project;
  const guide = new Guide(project, main);
  const orientation = orient(project);
  const [path] = index.hotPaths;
  const entry = index.entryPoints[path?.entry ?? 0];
  const start = entry && project.lines(entry.file).length ? guide.entryStop(entry) : null;
  const layout = lay(project, entry?.file);
  const before = [orientation, layout].filter((draft): draft is Draft => draft !== null);
  if (start) guide.visit(start);

  const modules = new Set(main.map((at) => index.files[at]!.module));
  const room = Math.max(0, most - before.length - Number(start !== null) - 2);
  const forModules = Math.min(Math.max(0, modules.size - 1), Math.floor(room * 0.35));
  const forShared = room >= 12 ? 2 : room >= 4 ? 1 : 0;
  const spine = start ? guide.follow(start, path?.files ?? [], Math.min(room, Math.max(0, room - forModules - forShared) + extra)) : [];
  const shared = guide.sharedCode(forShared);
  const beside = guide.keyPlaces(Math.max(forModules, room - spine.length - shared.length));
  const tests = guide.testStop([...(start ? [start] : []), ...spine, ...beside, ...shared]);
  const change = guide.changeStops(most - before.length - Number(start !== null) - spine.length - beside.length - shared.length - Number(tests !== null));
  return [...before, ...(start ? [start] : []), ...spine, ...beside, ...shared, ...(tests ? [tests] : []), ...change]
    .filter((draft) => project.excerpt(draft.file, draft.startLine, draft.endLine).length <= MAX_EXCERPT_TEXT).slice(0, most);
}

/** The opening of the README. */
function orient(project: Project): Draft | null {
  const { index } = project;
  const { readme, repo, stats, license } = index;
  const file = readme ? project.at(readme.path) : undefined;
  if (!readme || file === undefined) return null;
  const lines = project.lines(file);
  if (!lines.length) return null;
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const wanted = plain(readme.summary).slice(0, 24);
  const at = wanted ? lines.findIndex((line, row) => plain(line) !== "" && plain(lines.slice(row, row + 3).join(" ").replace(/\]\([^)]*\)|<[^>]*>/g, "")).startsWith(wanted)) : -1;
  const title = lines.findIndex((line) => /\S/.test(line));
  let end = Math.max(at, title, 0);
  while (end + 1 < lines.length && lines[end + 1]!.trim() && end - Math.max(at, 0) < 12) end += 1;
  const isFar = at - title > 20 || lines.slice(Math.max(0, title), Math.max(0, at)).filter((line) => /!\[|<img|badge/.test(line)).length > 3;
  const start = at >= 0 && isFar ? at : Math.max(0, title);
  const first = stats.languages.find(({ language }) => !/^(?:css|scss|sass|less|html|xml|json|yaml|toml|markdown|restructuredtext|svg|template)$/.test(language)) ?? stats.languages[0];
  const summary = readme.summary.endsWith("…") ? readme.summary.replace(/(?<=[.!?]) [^.!?]*…$/, "") : readme.summary;
  const size = first ? `Most of it is ${languageName(first.language)}: ${plural(first.files, "file")} and ${first.lines.toLocaleString("en-US")} lines.` : "";
  return {
    kind: "orientation", file, startLine: start + 1, endLine: end + 1, title: `What ${tick(repo.name)} is for`,
    opening: [summary && !/[.!?…)]$/.test(summary) ? `${summary}.` : summary, size, license?.spdx ? `Anyone may use it under the ${license.spdx} licence.` : ""].filter(Boolean), closing: [],
  };
}

const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  typescript: "TypeScript", javascript: "JavaScript", php: "PHP", csharp: "C#", cpp: "C++", html: "HTML", css: "CSS", json: "JSON", yaml: "YAML", sql: "SQL", ocaml: "OCaml", fsharp: "F#", graphql: "GraphQL", xml: "XML", scss: "SCSS",
};
export const languageName = (language: string) => LANGUAGE_NAMES[language] ?? language[0]!.toUpperCase() + language.slice(1);

/** Lines worth reading in the file that names a package, and the one that names it. */
const MANIFEST_LINE = /^\s*"(?:name|description|main|module|exports|bin|scripts|start|dev|build|test|workspaces|dependencies)"\s*:|^\s*(?:name|description|version|scripts|requires-python|dependencies|gui-scripts|entry_points|packages|py_modules)\s*=|^\s*\[\[?(?!tool\.)[\w.-]+\]\]?|<(?:artifactId|name|description|module|mainClass|TargetFrameworks?|PackageId|Description)>|^(?:module|require|go) |\.(?:name|summary|description|files|executables|add_\w*dependency)\b|^(?:project|add_executable|add_library)\s*\(|^[\w./-]+\s*:(?!=)|\b(?:name|products|targets):|^\s*(?:id|application|implementation|api)\b/i;
const NAMING_LINE = /^\s*"name"\s*:|^\s*name\s*=|^\s*\[(?:package|project)\]|<artifactId>|^module |\.name\b|^project\s*\(|\bname:/i;

/** Where things are, shown with the file that names the package. */
function lay(project: Project, entry: number | undefined): Draft | null {
  const { index } = project;
  const home = entry === undefined ? "" : directoryOf(index.files[entry]!.path);
  const holds = (path: string) => { const dir = directoryOf(path); return !dir || home === dir || home.startsWith(`${dir}/`); };
  const manifest = index.packages.filter(({ path }) => holds(path)).sort((a, b) => b.path.split("/").length - a.path.split("/").length || Number(b.name !== null) - Number(a.name !== null))[0]?.path
    ?? index.files.find(({ path, category }) => category === "build" && /^(?:makefile|cmakelists\.txt|setup\.py|meson\.build|build\.gradle(?:\.kts)?)$/i.test(path))?.path;
  const file = manifest === undefined ? undefined : project.at(manifest);
  const lines = file === undefined ? [] : project.lines(file);
  if (file === undefined || !lines.length) return null;
  const first = Math.max(0, lines.findIndex((line) => NAMING_LINE.test(line)));
  const tail = lines.slice(first, first + 28).map((line, row) => MANIFEST_LINE.test(line) ? row : 0);
  const window = { startLine: first + 1, endLine: Math.min(lines.length, first + 1 + Math.max(9, ...tail)) };

  const parts = index.modules.map((module, at) => ({ ...module, at })).sort((a, b) => b.lines - a.lines || a.at - b.at);
  const inside = (kind: string) => parts.filter((part) => part.kind === kind && part.path !== ".").map(({ path }) => path);
  const places = (kind: string) => inside(kind).map(tick);
  // Below `src/main/java` every path starts with the same long name.
  const shared = inside("source").reduce((common, path) => { while (common && path !== common && !path.startsWith(`${common}/`)) common = directoryOf(common); return common; }, inside("source")[0] ?? "");
  const under = shared.split("/").length > 2 && inside("source").length > 1 ? shared : "";
  const top = parts.find(({ path, kind }) => path === "." && kind === "source");
  const isTop = top !== undefined && top.lines * 10 > parts.reduce((sum, { kind, lines: size }) => sum + (kind === "source" ? size : 0), 0);
  const some = (items: readonly string[], limit: number) => items.length > limit + 1 ? `${items.slice(0, limit).join(", ")} and ${items.length - limit} more places` : sentenceList(items);
  const source = under ? inside("source").filter((path) => path !== under).map((path) => tick(path.slice(under.length + 1))) : places("source");
  const besides = ([["test", "tests"], ["example", "examples"], ["docs", "documents"]] as const).flatMap(([kind, what]) => places(kind).length ? [`${what} in ${some(places(kind), 2)}`] : []);
  const said = parts.filter(({ kind, purposeSource, path }) => kind === "source" && path !== "." && purposeSource !== "derived").slice(0, 2).map(({ path, purpose }) => `${tick(under && path !== under ? path.slice(under.length + 1) : path)}: ${lower(purpose)}`);
  return {
    kind: "layout", file, ...window, title: "How the repository is laid out",
    opening: [
      source.length ? `The code is ${isTop ? "at the top level and " : ""}in ${some(source, 3)}${under ? ` under ${tick(under)}` : ""}${besides.length ? `, ${sentenceList(besides)}` : ""}.` : besides.length ? `The code sits at the top level, ${sentenceList(besides)}.` : "All of the code sits at the top level.",
      ...said.map((text) => clip(text, 220)),
      /package\.json|cargo\.toml|pyproject|setup\.py/i.test(manifest!) ? `${tick(manifest!)} names the project and says how it is started, built and tested.` : /go\.mod$/.test(manifest!) ? `${tick(manifest!)} names the module and what it needs.` : `${tick(manifest!)} says how the project is built.`,
    ],
    closing: [],
  };
}

/** The run of at most `size` lines with the highest total score, trimmed to the lines that score; null when none does. */
export function bestWindow(lines: readonly string[], score: (line: string, row: number) => number, size: number): { startLine: number; endLine: number } | null {
  const scores = lines.map(score);
  let best: { from: number; to: number; total: number } | null = null;
  scores.forEach((value, from) => {
    if (value <= 0) return;
    let total = 0;
    let to = from;
    for (let at = from; at < Math.min(lines.length, from + size); at += 1) if (scores[at]! > 0) { total += scores[at]!; to = at; }
    if (!best || total > best.total) best = { from, to, total };
  });
  if (!best) return null;
  const { from, to } = best as { from: number; to: number };
  return { startLine: from + 1, endLine: to + 1 };
}

/** Finds subjects worth a stop and remembers what has been shown. */
class Guide {
  private readonly seen: Draft[] = [];
  private readonly calledWithin = new Map<number, Map<string, number>>();
  private readonly reached = new Map<string, number>();

  constructor(private readonly project: Project, private readonly main: readonly number[]) {}

  visit(draft: Draft): Draft { this.seen.push(draft); return draft; }
  private isSeen(file: number, startLine: number, endLine: number): boolean { return this.seen.some((draft) => draft.file === file && draft.startLine <= endLine && startLine <= draft.endLine); }
  private hasSeenFile(file: number): boolean { return this.seen.some((draft) => draft.file === file); }

  /** How many other declarations of the same file call each one. */
  private callers(file: number): Map<string, number> {
    const known = this.calledWithin.get(file);
    if (known) return known;
    const count = new Map<string, number>();
    for (const symbol of this.project.symbols(file)) {
      if (!isCallable(symbol)) continue;
      for (const key of new Set(this.project.references(file, symbol).filter(({ to }) => to.file === file).map(({ to }) => `${to.symbol.line}`))) count.set(key, (count.get(key) ?? 0) + 1);
    }
    this.calledWithin.set(file, count);
    return count;
  }

  /** The lines to show for a declaration: all of it, or for a long class its fields and first method. */
  private linesOf(file: number, symbol: IndexedSymbol): { startLine: number; endLine: number } {
    const range = this.project.range(file, symbol);
    if (!isType(symbol) || range.endLine - range.startLine < MAX_EXCERPT_LINES) return range;
    const members = this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && member.line > symbol.line && member.endLine <= symbol.endLine);
    const builder = members.find(({ name }) => /^(?:constructor|__init__|initialize|init|new|__construct)$/.test(name) || name === symbol.name) ?? members[0];
    const last = range.startLine + MAX_EXCERPT_LINES - 1;
    if (builder && builder.endLine <= last) return { startLine: range.startLine, endLine: builder.endLine };
    const [first] = members;
    return { startLine: range.startLine, endLine: first && first.line - 1 > symbol.line + 2 ? Math.min(last, this.project.range(file, first).startLine - 1) : last };
  }

  /** How much a declaration has to teach. `wanted` holds names someone came for, `called` lines of declarations just called. */
  private worth(file: number, symbol: IndexedSymbol, wanted: ReadonlySet<string>, called: ReadonlySet<number>, isAtWork: boolean): number {
    const span = spanOf(symbol);
    let value = (symbol.doc ? 2 : 0) + (symbol.exported ? 1 : 0);
    // What everything calls is a helper: worth a stop of its own, but not the way the work goes.
    if (!isAtWork) value += Math.min(6, this.project.uses(file, symbol)) + Math.min(3, this.callers(file).get(`${symbol.line}`) ?? 0);
    if (wanted.has(symbol.name)) value += 6;
    if (called.has(symbol.line)) value += 6;
    else if (/^_/.test(symbol.name)) value -= 4;
    if (!isAtWork && this.isLike(file, symbol, this.seen)) value -= 6;
    if (symbol.kind === "interface" || symbol.kind === "type") value -= isAtWork ? 6 : 3;
    if (isType(symbol)) {
      const methods = this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && !PLAIN_NAMES.test(member.name)).length;
      // On the way through the program a type with work of its own is better shown at work.
      return value + (isAtWork ? methods > 3 ? -4 : 0 : Math.min(5, methods)) + (span > 5 ? 2 : methods ? 0 : span > 2 ? -6 : -12);
    }
    if (!isCallable(symbol)) return -10;
    if (symbol.parent && wanted.has(symbol.parent)) value += symbol.exported ? 5 : 2;
    const direct = new Set(this.project.references(file, symbol).filter(({ how }) => how !== "uses").map(({ to }) => `${to.file} ${to.symbol.line}`)).size;
    value += isAtWork ? Math.min(3, direct) + this.reach(file, symbol) : Math.min(5, direct);
    if (PLAIN_NAMES.test(symbol.name) || symbol.name === symbol.parent) value -= 5;
    // Failures and housekeeping are beside the way.
    if (isAtWork && /(?:exception|error|fail|abort|debug|warn|deprecat|usage|assert|logg?(?:er|ing)?$|^log|free$|cleanup|shutdown)/i.test(symbol.name)) value -= 4;
    return value + (span < 4 ? direct > 1 ? -3 : -9 : span <= 45 ? 3 : span <= 90 ? 1 : span <= 150 ? 0 : span <= 300 ? -3 : -6);
  }

  /** About how much work a function sets off: -2 when it calls nothing of the project, up to 6 when it leads to dozens of others. */
  private reach(file: number, symbol: IndexedSymbol): number {
    const key = `${file} ${symbol.line} ${symbol.name}`;
    const known = this.reached.get(key);
    if (known !== undefined) return known;
    const seen = new Set([key]);
    for (let front: Declared[] = [{ file, symbol }]; front.length && seen.size < 40;) {
      const next: Declared[] = [];
      for (const at of front) for (const { to, how, certain } of this.project.references(at.file, at.symbol)) {
        const id = `${to.file} ${to.symbol.line} ${to.symbol.name}`;
        if (how === "uses" || !certain || seen.has(id) || !this.project.isMain(to.file)) continue;
        seen.add(id);
        if (isCallable(to.symbol)) next.push(to);
      }
      front = next;
    }
    const found = seen.size - 1;
    const value = found >= 32 ? 6 : found >= 16 ? 5 : found >= 8 ? 4 : found >= 4 ? 3 : found >= 2 ? 2 : found ? 1 : -2;
    this.reached.set(key, value);
    return value;
  }

  /** The function of the same file whose work a function is part of, as long as it does more than pass the call on. */
  private root(file: number, symbol: IndexedSymbol): IndexedSymbol {
    const passed = new Set([symbol]);
    for (let at = symbol; ;) {
      const [caller] = this.project.symbols(file).filter((from) => isCallable(from) && from.exported && !passed.has(from) && !PLAIN_NAMES.test(from.name) && spanOf(from) <= 150 && !this.isSeen(file, from.line, from.endLine))
        .map((from) => ({ from, calls: this.project.references(file, from).filter(({ how, certain }) => certain && how !== "uses") }))
        .filter(({ calls }) => calls.some(({ to }) => sameSymbol(to, { file, symbol: at })) && new Set(calls.map(({ to }) => to.symbol.name)).size > 1)
        .sort((a, b) => this.reach(file, b.from) - this.reach(file, a.from) || a.from.line - b.from.line);
      if (!caller) return at;
      at = caller.from;
      passed.add(at);
    }
  }

  /** Names to look for in a file, with the functions that one-line wrappers of them stand for: `export const persist = persistImpl`. */
  private behind(file: number, wanted: ReadonlySet<string>): ReadonlySet<string> {
    const names = new Set(wanted);
    for (const name of wanted) {
      const symbol = this.project.topLevel(file, name);
      if (symbol && spanOf(symbol) <= 3 && !isType(symbol)) for (const { to } of this.project.references(file, symbol)) if (to.file === file && isCallable(to.symbol)) names.add(to.symbol.name);
    }
    return names;
  }

  /** The second of a kind teaches little: `Set.parse` after `Get.parse`, or `compileTrust` after `compileETag`. */
  private isLike(file: number, symbol: IndexedSymbol, others: readonly Draft[]): boolean {
    const first = (name: string) => /^(?:[A-Z]?[a-z]{4,}(?=[A-Z_])|[a-z]{4,}(?=_))/.exec(name)?.[0];
    const start = first(symbol.name);
    const callables = this.project.symbols(file).filter(isCallable);
    const isPrefix = start !== undefined && callables.filter(({ name }) => first(name) === start).length * 2 > callables.length;
    return others.some(({ lead, file: at }) => lead !== undefined && isCallable(lead) === isCallable(symbol) && (lead.name === symbol.name && (at !== file || lead.parent !== symbol.parent) || (at === file && start !== undefined && !isPrefix && first(lead.name) === start)));
  }

  /** The best thing to show in a file, or null when all it has was shown or says little. */
  private subject(file: number, names: ReadonlySet<string>, called: ReadonlySet<number> = new Set(), isAtWork = false): { symbol: IndexedSymbol; value: number } | null {
    if (!this.project.lines(file).length) return null;
    const wanted = this.behind(file, names);
    const found = this.project.symbols(file).filter((symbol) => symbol.kind !== "heading" && symbol.kind !== "module").map((symbol) => ({ symbol, value: this.worth(file, symbol, wanted, called, isAtWork) }))
      .filter(({ symbol, value }) => { const { startLine, endLine } = this.linesOf(file, symbol); return value > 0 && !this.isSeen(file, startLine, endLine); })
      .sort((a, b) => b.value - a.value || a.symbol.line - b.symbol.line);
    return found[0] ?? null;
  }

  /** What a declaration is, in one sentence, from its own comment or its shape. */
  about(file: number, symbol: IndexedSymbol): string {
    const { language } = this.project.file(file);
    const name = fullName(symbol, language);
    if (symbol.doc) { const said = aboutSymbol(symbol.name, this.project.doc(file, symbol)); if (said) return said.replace(tick(symbol.name), tick(name)); }
    if (isType(symbol)) {
      const methods = [...new Set(this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && !PLAIN_NAMES.test(member.name) && member.name !== symbol.name).map((member) => tick(member.name)))];
      const kind = symbol.kind === "type" ? "type" : symbol.kind;
      return methods.length ? `The ${kind} ${tick(name)} can ${methods.length > 4 ? `do ${methods.length} things, among them ${sentenceList(methods.slice(0, 3))}` : sentenceList(methods)}.` : `${tick(name)} is ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}.`;
    }
    return "";
  }

  /** What the lines hand over to, with the line of each. */
  private handsOver(draft: Pick<Draft, "file" | "startLine" | "endLine" | "lead">): string {
    if (!draft.lead) return "";
    const found: Reference[] = [];
    for (const reference of this.project.references(draft.file, draft.lead)) {
      if (reference.how === "uses" || !reference.certain || reference.line < draft.startLine || reference.line > draft.endLine || found.some(({ to }) => sameSymbol(to, reference.to)) || PLAIN_NAMES.test(reference.to.symbol.name)) continue;
      if (reference.how === "creates" && reference.to.symbol.name === draft.lead.parent) continue;
      // What a class does with its own methods is told by its methods; macros in capitals are annotations.
      if ((isType(draft.lead) && reference.to.symbol.parent === draft.lead.name) || /^[A-Z][A-Z0-9_]+$/.test(reference.to.symbol.name)) continue;
      found.push(reference);
    }
    if (!found.length) return "";
    const { lead } = draft;
    const called = (symbol: IndexedSymbol, file: number) => symbol.parent && symbol.parent !== (lead.parent ?? lead.name) ? fullName(symbol, this.project.file(file).language) : symbol.name;
    const said = found.slice(0, 3).map(({ to, line, how }) => `${how === "creates" ? "a new " : ""}${tick(called(to.symbol, to.file))} (line ${line})`);
    return `The work goes on in ${sentenceList(said)}.`;
  }

  /** How many files depend on a declaration, when that is worth knowing. */
  private reliance(file: number, symbol: IndexedSymbol): string {
    const uses = this.project.uses(file, symbol);
    return uses >= 3 ? `${uses} other files use it.` : "";
  }

  private draft(kind: TourStopKind, file: number, symbol: IndexedSymbol, title: string, opening: string[], from?: Draft): Draft {
    const draft: Draft = { kind, file, ...this.linesOf(file, symbol), lead: symbol, title, opening, closing: [], ...(from ? { from } : {}) };
    // What the title says in full need not be said twice.
    draft.opening = opening.filter((text) => text && plainly(text) !== plainly(title));
    draft.closing = [this.reliance(file, symbol), this.methodsOf(file, symbol), this.handsOver(draft)].filter((text) => text && !draft.opening.includes(text));
    return this.visit(draft);
  }

  /** What one can ask of a type, by the names of its methods. */
  private methodsOf(file: number, symbol: IndexedSymbol): string {
    if (!isType(symbol) || !symbol.doc) return "";
    const names = [...new Set(this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && !PLAIN_NAMES.test(member.name) && member.name !== symbol.name && !/^_/.test(member.name)).sort((a, b) => this.project.uses(file, b) - this.project.uses(file, a) || a.line - b.line).map(({ name }) => tick(name)))];
    return names.length > 1 ? `Its methods ${names.length > 4 ? "include" : "are"} ${sentenceList(names.slice(0, 4))}.` : "";
  }

  entryStop({ file, kind, name, reason, line }: CodebaseIndex["entryPoints"][number]): Draft {
    const lines = this.project.lines(file);
    const title = kind === "exports" ? `What ${tick(name)} offers its users` : kind === "convention" && /\bcontroller\b/i.test(reason) ? "Where web requests come in" : kind === "convention" && /\bpage\b/.test(reason) ? "Where the page starts running code" : `Where ${tick(name)} starts`;
    // For a library the reason names everything the file offers; any of it may be the best to start with.
    const offered = kind === "exports" ? new Set([...reason.matchAll(/`(?:[^`]*(?:::|\.))?([\w$]+)`/g)].map((match) => match[1]!)) : new Set<string>();
    const named = line === undefined || offered.size > 1 ? undefined : this.project.symbols(file).filter((symbol) => symbol.line === line && symbol.kind !== "heading").sort((a, b) => spanOf(a) - spanOf(b))[0];
    const symbol = named ?? (lines.length > MAX_EXCERPT_LINES || kind !== "exports" ? this.subject(file, new Set([...offered, "main", "run", "start", "cli", "App", "app"]), undefined, true)?.symbol : undefined);
    const range = symbol ? this.linesOf(file, symbol) : line !== undefined ? { startLine: line, endLine: Math.min(lines.length, line + MAX_EXCERPT_LINES - 1) } : this.opening(file);
    const draft: Draft = { kind: "entry", file, ...range, ...(symbol ? { lead: symbol } : {}), title, opening: [reason], closing: [] };
    if (symbol) draft.opening.push(this.about(file, symbol));
    else {
      const names = [...new Set(this.project.file(file).imports.filter(({ line: at, loose }) => at >= range.startLine && at <= range.endLine && !loose).flatMap(({ names: taken }) => taken ?? []))].filter((one) => !/^_/.test(one));
      if (names.length) draft.opening.push(kind === "exports" ? `It hands on ${sentenceList(names.slice(0, 4).map(tick))}${names.length > 4 ? " among others" : ""} from the files behind it.` : `It brings in ${sentenceList(names.slice(0, 4).map(tick))} from the rest of the project.`);
    }
    draft.opening = draft.opening.filter(Boolean);
    draft.closing = [this.handsOver(draft)].filter(Boolean);
    return draft;
  }

  /** The first lines of a file that hold code. */
  private opening(file: number): { startLine: number; endLine: number } {
    const lines = this.project.lines(file);
    if (lines.length <= MAX_EXCERPT_LINES) return { startLine: 1, endLine: lines.length };
    const first = lines.findIndex((_, row) => this.project.code(file, row + 1, row + 1).trim() !== "");
    const start = Math.max(0, first);
    return { startLine: start + 1, endLine: Math.min(lines.length, start + MAX_EXCERPT_LINES) };
  }

  /** Names one file takes from another, whichever way round they reach it. */
  private taken(from: number, to: number): Set<string> {
    const names = new Set(this.project.file(from).imports.filter((edge) => edge.to === to).flatMap((edge) => edge.names ?? []));
    for (const { target } of this.project.imported(from).values()) if (target.file === to) names.add(target.symbol.parent ?? target.symbol.name);
    return names;
  }

  private stopTitle(file: number, symbol: IndexedSymbol): string {
    const name = tick(fullName(symbol, this.project.file(file).language));
    const [, said = "", isVerb] = /^`[^`]*`(?:: (.*)|( .*))$/.exec(aboutSymbol(symbol.name, symbol.doc ?? "").replace(/\s*\([^()]*\)/g, "").replace(/[.…]+$/, "")) ?? [];
    const text = said || (isVerb ?? "").trim();
    const short = text.length <= 88 ? text : /^((?:\S+ ){2,}?\S+?)(?:,| and | that | which | so | when | if | using | starting | because |; |\. )/.exec(text.slice(0, 96))?.[1] ?? "";
    return short && short.split("`").length % 2 === 1 ? `${name}: ${short}` : name;
  }

  /**
   * The spine: the calls made from the start on, and where the code gives no call
   * to follow, the next file on the main path of the project. Stops come in the
   * order a reader would follow the calls.
   */
  follow(start: Draft, path: readonly number[], count: number): Draft[] {
    const { project } = this;
    interface Node { draft: Draft; line: number; depth: number; next: Node[] }
    interface Option { node: Node; file: number; symbol: IndexedSymbol; line: number; value: number }
    const root: Node = { draft: start, line: 0, depth: 0, next: [] };
    const nodes = [root];
    const calledFrom = (draft: Draft) => draft.lead ? project.references(draft.file, draft.lead).filter(({ to, how, certain }) => certain && how !== "uses" && project.isMain(to.file) && project.lines(to.file).length > 0) : [];
    // From a type the way goes on into its methods.
    const methodsOf = ({ file, lead }: Draft) => lead && isType(lead) ? project.symbols(file).filter((member) => member.parent === lead.name && isCallable(member) && member.name !== lead.name).map((symbol) => ({ to: { file, symbol }, line: symbol.line })) : [];
    // In a project of many files a tour that stays in one of them misses the rest.
    const crowd = (file: number) => this.main.length < 4 ? 0 : 1.5 * Math.max(0, nodes.filter(({ draft }) => draft.file === file).length - 2);
    let ahead = path.slice(1);
    let last = root;
    while (nodes.length <= count) {
      const options: Option[] = nodes.flatMap((node) => [...calledFrom(node.draft), ...methodsOf(node.draft)].flatMap(({ to: { file, symbol }, line }) => {
        const { startLine, endLine } = this.linesOf(file, symbol);
        if (this.isSeen(file, startLine, endLine)) return [];
        const value = this.worth(file, symbol, new Set(), new Set([symbol.line]), true) + (this.hasSeenFile(file) ? 0 : 3) + (node === nodes.at(-1) ? 2 : 0) - node.next.length - Math.max(0, node.depth - 2) - crowd(file)
          - (this.isLike(file, symbol, node.next.map(({ draft }) => draft)) ? 6 : 0);
        return value >= 7 ? [{ node, file, symbol, line, value }] : [];
      }));
      ahead = ahead.filter((file) => !this.hasSeenFile(file));
      const [file] = ahead;
      if (file !== undefined) {
        // The files that lead here: the latest one on the path, or whichever stop takes something from it.
        const node = [last, ...[...nodes].reverse()].find((one) => this.taken(one.draft.file, file).size > 0 || project.file(one.draft.file).imports.some(({ to }) => to === file));
        const calls = new Set(node ? calledFrom(node.draft).filter(({ to }) => to.file === file).map(({ to }) => to.symbol.line) : []);
        const best = node && this.subject(file, this.taken(node.draft.file, file), calls, true);
        if (!node || !best) { ahead = ahead.slice(1); continue; }
        if (!calls.has(best.symbol.line) && isCallable(best.symbol)) best.symbol = this.root(file, best.symbol);
        const line = this.lineOf(node.draft, { file, symbol: best.symbol });
        options.push({ node, file, symbol: best.symbol, line: line ?? Infinity, value: best.value - (line === undefined ? 8 : 0) });
      }
      const [best] = options.sort((a, b) => b.value - a.value || nodes.indexOf(a.node) - nodes.indexOf(b.node) || a.line - b.line);
      if (!best) break;
      const node: Node = { draft: this.draft("spine", best.file, best.symbol, this.stopTitle(best.file, best.symbol), [this.about(best.file, best.symbol)], best.node.draft), line: best.line, depth: best.node.depth + 1, next: [] };
      best.node.next.push(node);
      nodes.push(node);
      if (path.includes(best.file)) last = node;
    }
    const inOrder = (node: Node): Draft[] => [node.draft, ...[...node.next].sort((a, b) => a.line - b.line).flatMap(inOrder)];
    return inOrder(root).slice(1);
  }

  /** Where a stop's lines mention a declaration. */
  private lineOf(draft: Draft, to: Declared): number | undefined {
    return draft.lead ? this.project.references(draft.file, draft.lead).find((reference) => sameSymbol(reference.to, to) || (to.symbol.parent !== undefined && reference.to.file === to.file && reference.to.symbol.name === to.symbol.parent))?.line : undefined;
  }

  /** The most important places the spine did not pass: first modules not seen yet, then files. */
  keyPlaces(count: number): Draft[] {
    const { project, main } = this;
    const { index } = project;
    const importance = (at: number) => index.files[at]!.rank + 2000 * Math.sqrt(index.files[at]!.code);
    const chosen: Draft[] = [];
    const modules = index.modules.map((module, at) => ({ module, at, weight: main.filter((file) => index.files[file]!.module === at).reduce((sum, file) => sum + importance(file), 0) }))
      .filter(({ module, at }) => module.kind === "source" && !this.seen.some((draft) => index.files[draft.file]!.module === at)).sort((a, b) => b.weight - a.weight || a.at - b.at);
    for (const { module, at } of modules) {
      if (chosen.length >= count) break;
      const files = main.filter((file) => index.files[file]!.module === at).sort((a, b) => importance(b) - importance(a) || a - b).slice(0, 4);
      const best = files.map((file, place) => { const found = this.subject(file, this.wantedBy(file)); return found && { file, ...found, value: found.value - place }; }).filter((one) => one !== null).sort((a, b) => b.value - a.value || a.file - b.file)[0];
      if (!best) continue;
      const purpose = module.purposeSource === "derived" ? "" : module.purpose;
      const title = module.path === "." ? "At the top level" : purpose && purpose.length <= 64 ? `${tick(module.name)}: ${purpose.replace(/\.$/, "").replace(/^[A-Z](?=[a-z]+s?\s)/, (letter) => letter.toLowerCase())}` : `Inside ${tick(module.name)}`;
      chosen.push(this.draft("module", best.file, best.symbol, title, [purpose && title.startsWith("Inside") ? purpose : "", this.about(best.file, best.symbol)]));
    }
    if (chosen.length < count) {
      const files = main.filter((file) => !this.hasSeenFile(file)).sort((a, b) => importance(b) - importance(a) || a - b);
      for (const file of files.slice(0, 24)) {
        if (chosen.length >= count) break;
        const best = this.subject(file, this.wantedBy(file));
        if (!best || best.value < 8) continue;
        chosen.push(this.draft("module", file, best.symbol, this.stopTitle(file, best.symbol), [project.file(file).summary ?? "", this.about(file, best.symbol)].filter((text, at, all) => all.indexOf(text) === at)));
      }
    }
    // A project of a few files has more than one thing to see in each.
    if (main.length <= 12) for (const file of [...main].sort((a, b) => importance(b) - importance(a) || a - b).flatMap((one) => [one, one])) {
      if (chosen.length >= count) break;
      const best = this.subject(file, this.wantedBy(file));
      if (best && best.value >= (main.length <= 3 ? 4 : 8)) chosen.push(this.draft("module", file, best.symbol, this.stopTitle(file, best.symbol), [this.about(file, best.symbol)]));
    }
    return chosen;
  }

  /** The names others take from a file. */
  private wantedBy(file: number): Set<string> { return new Set(this.project.users(file).flatMap(({ names }) => names)); }

  /** Files that parts all over the project depend on. */
  sharedCode(count: number): Draft[] {
    const { project, main } = this;
    const { index } = project;
    const isIn = new Set(main);
    const spread = main.filter((file) => !this.hasSeenFile(file)).map((file) => {
      const users = [...new Set(project.users(file).filter(({ from, loose }) => !loose && isIn.has(from)).map(({ from }) => from))];
      return { file, users, modules: new Set(users.map((from) => index.files[from]!.module)) };
    }).filter(({ file, users }) => users.length >= 3 && index.files[file]!.code >= 12 && project.symbols(file).length > 1).sort((a, b) => b.modules.size * 3 + b.users.length - a.modules.size * 3 - a.users.length || a.file - b.file);
    const chosen: Draft[] = [];
    for (const { file, users, modules } of spread.slice(0, 8)) {
      if (chosen.length >= count) break;
      const best = this.subject(file, this.wantedBy(file));
      const values = this.sharedValues(file);
      if (!values && (!best || best.value < 8)) continue;
      const isAlone = (name: string) => index.modules.filter((module) => module.name === name).length === 1;
      const places = [...modules].map((at) => index.modules[at]!).filter(({ path }) => path !== ".").map(({ name, path }) => path.length > 30 && isAlone(name) ? name : path);
      const reach = modules.size > 1 && places.length ? `Code in ${places.length > 4 ? `${places.slice(0, 3).map(tick).join(", ")} and ${places.length - 3} more places` : sentenceList(places.map(tick))} depends on this file, so its names turn up everywhere.` : "";
      const title = `${tick(baseName(project.file(file).path))}: shared by ${users.length} files`;
      if (values) { chosen.push(this.visit({ kind: "cross-cutting", file, startLine: values.startLine, endLine: values.endLine, title, opening: [project.file(file).summary ?? "", `It holds ${sentenceList(values.names.slice(0, 4).map(tick))}${values.names.length > 4 ? " among others" : ""}.`, reach].filter(Boolean), closing: [] })); continue; }
      const draft = this.draft("cross-cutting", file, best!.symbol, title, [this.about(file, best!.symbol), reach]);
      draft.closing = draft.closing.filter((text) => !/other files use it/.test(text));
      chosen.push(draft);
    }
    return chosen;
  }

  /** The lines of a file where the values most others take from it are set, when it is values they take rather than functions. */
  private sharedValues(file: number): { startLine: number; endLine: number; names: string[] } | null {
    const count = new Map<string, number>();
    for (const { names } of this.project.users(file)) for (const name of names) count.set(name, (count.get(name) ?? 0) + 1);
    const taken = [...count].flatMap(([name, uses]) => { const symbol = this.project.topLevel(file, name); return symbol ? [{ name, uses, symbol }] : []; });
    const values = taken.filter(({ symbol }) => symbol.kind === "constant" || symbol.kind === "variable");
    const total = (all: typeof taken) => all.reduce((sum, { uses }) => sum + uses, 0);
    if (values.length < 2 || total(values) * 2 < total(taken)) return null;
    const lines = this.project.lines(file);
    const place = bestWindow(lines, (_, row) => values.filter(({ symbol }) => symbol.line === row + 1).reduce((sum, { uses }) => sum + uses, 0), MAX_EXCERPT_LINES - 8);
    if (!place) return null;
    const shown = values.filter(({ symbol }) => symbol.line >= place.startLine && symbol.line <= place.endLine);
    const first = this.project.range(file, shown.sort((a, b) => a.symbol.line - b.symbol.line)[0]!.symbol).startLine;
    const last = Math.max(place.endLine, Math.min(shown.at(-1)!.symbol.endLine, first + MAX_EXCERPT_LINES - 1));
    return this.isSeen(file, first, last) ? null : { startLine: first, endLine: last, names: shown.sort((a, b) => b.uses - a.uses || a.symbol.line - b.symbol.line).map(({ name }) => name) };
  }

  /** One test, chosen for how directly it exercises a stop already made. */
  testStop(stops: readonly Draft[]): Draft | null {
    const { project } = this;
    const { index } = project;
    const options = index.files.flatMap((file, at) => {
      if (file.category !== "test" || !file.covers?.length || !project.lines(at).length) return [];
      return stops.flatMap((stop, order) => {
        const place = file.covers!.indexOf(stop.file);
        if (place < 0 || !stop.lead) return [];
        const block = this.testBlock(at, stop.lead);
        return [{ at, stop, block, value: (place === 0 ? 6 : 2) + (block?.mentions ? 8 : 0) + (block ? 4 : 0) - order * 0.5 - Math.min(4, file.lines / 300) }];
      });
    }).sort((a, b) => b.value - a.value || a.at - b.at);
    const [best] = options;
    if (!best) return null;
    const { path, lines } = index.files[best.at]!;
    const range = best.block ?? { startLine: 1, endLine: Math.min(lines, MAX_EXCERPT_LINES) };
    const count = index.files.filter(({ category, language }) => category === "test" && language !== null).length;
    const target = tick(fullName(best.stop.lead!, index.files[best.stop.file]!.language));
    return this.visit({
      kind: "tests", file: best.at, startLine: range.startLine, endLine: range.endLine, ...(best.block?.symbol ? { lead: best.block.symbol } : {}), title: `How ${target} is tested`,
      opening: [best.block?.mentions ? `This test calls ${target} the way its users do and says what must come out.` : `${tick(path)} takes the code of ${tick(index.files[best.stop.file]!.path)} and says what must come out of it.`,
        "Reading a test is often the quickest way to see what code promises.", count > 1 ? `The project has ${count} test files.` : ""].filter(Boolean),
      closing: [], from: best.stop,
    });
  }

  /** The shortest test in a file that mentions a declaration. */
  private testBlock(file: number, lead: IndexedSymbol): { startLine: number; endLine: number; symbol?: IndexedSymbol; mentions: boolean } | null {
    const { project } = this;
    const { path, language } = project.file(file);
    const lines = project.lines(file);
    const blocks: Array<{ startLine: number; endLine: number; symbol?: IndexedSymbol }> = project.symbols(file)
      .filter((symbol) => isCallable(symbol) && (/^(?:test|should|it_|Test|Benchmark|Example)/.test(symbol.name) || (/^(?:java|kotlin|csharp|php|swift|rust)$/.test(language ?? "") && /@Test\b|\[(?:Fact|Theory|Test)\b|#\[(?:\w+::)?test\b/.test(lines.slice(Math.max(0, symbol.line - 5), symbol.line).join("\n")))))
      .map((symbol) => ({ ...project.range(file, symbol), symbol }));
    if (/^(?:javascript|typescript|ruby)$/.test(language ?? "")) {
      const source = readCode(path, lines.join("\n"), language!);
      for (const match of source.code.matchAll(/(?:^|[\s;{])(?:it|test|specify)(?:\.\w+)?\s*(\(|(?=["' ]))/g)) {
        const open = match.index + match[0].length - 1;
        const startLine = lineAt(source.lineStarts, match.index + match[0].search(/\w/));
        if (match[1]) { const close = source.partner[open]!; if (close > open) blocks.push({ startLine, endLine: lineAt(source.lineStarts, close) }); } else {
          const indent = /^\s*/.exec(lines[startLine - 1]!)![0];
          const end = lines.findIndex((line, row) => row >= startLine && line.startsWith(`${indent}end`));
          if (end > 0) blocks.push({ startLine, endLine: end + 1 });
        }
      }
    }
    if (language === "shell") lines.forEach((line, row) => {
      const end = /^@test\s.*\{\s*$/.test(line) ? lines.findIndex((other, at) => at > row && /^\}/.test(other)) : -1;
      if (end > 0) blocks.push({ startLine: row + 1, endLine: end + 1 });
    });
    const names = new RegExp(`(?<![\\w$])(?:${[lead.name, ...(lead.parent && PLAIN_NAMES.test(lead.name) ? [lead.parent] : [])].map((name) => name.replace(/[$?!^+*().[\]{}|\\<>=~/-]/g, "\\$&")).join("|")})(?![\\w$])`);
    // `read` says little about which `read` is meant, unless there is only one or its class is named as well.
    const isSure = !lead.parent || new RegExp(`(?<![\\w$])${lead.parent.replace(/[^\w]/g, "\\$&")}(?![\\w$])`).test(project.code(file, 1, lines.length)) || project.index.files.filter(({ symbols }) => symbols.some(({ name }) => name === lead.name)).length === 1;
    const found = blocks.map((block) => ({ ...block, mentions: isSure && names.test(project.code(file, block.startLine, block.endLine)), span: block.endLine - block.startLine + 1 }))
      .filter(({ span }) => span >= 3 && span <= 2 * MAX_EXCERPT_LINES).sort((a, b) => Number(b.mentions) - Number(a.mentions) || Math.abs(a.span - 12) - Math.abs(b.span - 12) || a.startLine - b.startLine)[0];
    return found ? { startLine: found.startLine, endLine: found.endLine, mentions: found.mentions, ...(found.symbol ? { symbol: found.symbol } : {}) } : null;
  }

  /** Where one would add to the project, and what a change to its most used function touches. */
  changeStops(count: number): Draft[] {
    const chosen: Draft[] = [];
    const registry = count > 0 ? this.registry() : null;
    if (registry) chosen.push(this.visit(registry));
    const impact = chosen.length < Math.min(count, 2) ? this.impact() : null;
    if (impact) chosen.push(this.visit(impact));
    return chosen;
  }

  /** A file that names a row of similar files which hardly anything else uses: the place where a new one is added. */
  private registry(): Draft | null {
    const { project, main } = this;
    const { index } = project;
    const isIn = new Set(main);
    const families = main.flatMap((file) => {
      const groups = new Map<string, number[]>();
      for (const { to, loose, names } of index.files[file]!.imports) {
        if (!isIn.has(to) || (loose && !names) || !project.lines(to).length) continue;
        const key = `${directoryOf(index.files[to]!.path)} ${index.files[to]!.language}`;
        const group = groups.get(key);
        if (group) group.push(to); else groups.set(key, [to]);
      }
      return [...groups].flatMap(([key, all]) => {
        const near = [...new Set(all)].filter((to) => new Set(project.users(to).filter(({ from }) => isIn.has(from) && directoryOf(index.files[from]!.path) !== directoryOf(index.files[to]!.path) || from === file).map(({ from }) => from)).size <= 2);
        if (near.length < 3 || !project.lines(file).length) return [];
        const family = this.family(near);
        const directory = key.slice(0, key.lastIndexOf(" "));
        return family ? [{ file, directory, ...family, value: Math.min(family.members.length, 12) + (directoryOf(index.files[file]!.path) === directory ? 2 : 0) }] : [];
      });
    }).sort((a, b) => b.value - a.value || a.file - b.file);
    const [best] = families;
    if (!best) return null;
    const names = best.members.flatMap((member) => { const lead = this.principal(member); return lead ? [lead.name] : []; });
    const pattern = new RegExp(`(?<![\\w$])(?:${names.map((name) => name.replace(/[$?!]/g, "\\$&")).join("|")})(?![\\w$])`, "g");
    const imports = new Set(index.files[best.file]!.imports.map(({ line }) => line));
    const lines = project.lines(best.file);
    const place = bestWindow(lines, (_, row) => { const count = new Set(project.code(best.file, row + 1, row + 1).match(pattern) ?? []).size; return imports.has(row + 1) ? count * 0.3 : count; }, 30);
    if (!place || this.isSeen(best.file, place.startLine, place.endLine) && place.endLine - place.startLine < 2) return null;
    const shown = [...new Set(project.code(best.file, place.startLine, place.endLine).match(pattern) ?? [])];
    if (shown.length < 2) return null;
    const holder = project.enclosing(best.file, place.startLine);
    const range = holder && spanOf(holder) <= MAX_EXCERPT_LINES ? project.range(best.file, holder) : place;
    const usual = best.members.filter((member) => !/^(?:unknown|default|base|abstract|common|index|mod|util|utils|helpers?|types?)$/i.test(stemOf(index.files[member]!.path)) && index.files[member]!.code >= 8);
    const shortest = usual.sort((a, b) => index.files[a]!.code - index.files[b]!.code || a - b)[0] ?? best.members[0]!;
    const siblings = best.members.slice(0, 3).map((member) => tick(baseName(index.files[member]!.path)));
    const folder = best.directory || ".";
    return {
      kind: "change", file: best.file, ...range, ...(holder ? { lead: holder } : {}), title: `Where you would add to ${best.directory ? tick(best.directory) : "the project"}`,
      opening: [
        `${best.members.length > 3 ? `${siblings.join(", ")} and ${best.members.length - 3} more files` : sentenceList(siblings)} in ${best.directory ? tick(folder) : "the top level"} are built alike: ${best.common}.`,
        `To add another, write a file beside them and name it here, as these lines do for ${sentenceList(shown.slice(0, 2).map(tick))}.`,
        `${tick(baseName(index.files[shortest]!.path))} is the shortest one to learn from.`,
      ],
      closing: [],
    };
  }

  /** The files of a group that are built to one pattern, and what the pattern is; null when they only share a directory. */
  private family(files: readonly number[]): { members: number[]; common: string } | null {
    const { project } = this;
    const holders = new Map<string, number[]>();
    for (const file of files) {
      const features = new Set<string>();
      const lead = this.principal(file);
      const language = project.file(file).language ?? "";
      for (const symbol of project.symbols(file)) {
        if (symbol.kind === "class" || symbol.kind === "struct") {
          const head = project.code(file, symbol.line, Math.min(symbol.endLine, symbol.line + 3)).split("{")[0]!;
          for (const [name] of head.slice(head.indexOf(symbol.name) + symbol.name.length).matchAll(/(?<![\w$.])[A-Z]\w+/g)) if (name !== symbol.name && !/^(?:Object|Exception|Error|Override|T|String|Self|Any|ABC|Generic|Serializable|Sendable)$/.test(name)) features.add(`base ${name}`);
        }
        if (language === "rust") for (const [, name] of project.code(file, symbol.line, symbol.line).matchAll(/\bimpl(?:<[^>]*>)?\s+([A-Z]\w+)\s+for\b/g)) features.add(`base ${name}`);
        if (isCallable(symbol) && symbol.parent && !PLAIN_NAMES.test(symbol.name) && !COMMON_METHODS.test(symbol.name) && symbol.name !== symbol.parent) features.add(`method ${symbol.name}`);
      }
      const words = lead?.name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? [];
      if (words.length > 1) { if (words.at(-1)!.length > 3) features.add(`ending ${words.at(-1)}`); if (words[0]!.length > 3) features.add(`start ${words[0]}`); }
      for (const feature of features) { const holding = holders.get(feature); if (holding) holding.push(file); else holders.set(feature, [file]); }
    }
    const strength = (feature: string) => feature.startsWith("base ") ? 3 : feature.startsWith("method ") ? 2 : 1;
    const shared = [...holders].filter(([, holding]) => holding.length >= 3 && holding.length >= files.length * 0.6).sort((a, b) => b[1].length - a[1].length || strength(b[0]) - strength(a[0]) || compareText(a[0], b[0]));
    const [first] = shared;
    if (!first) return null;
    const word = (feature: string) => feature.slice(feature.indexOf(" ") + 1);
    const kind = first[0].slice(0, first[0].indexOf(" "));
    const methods = shared.filter(([feature, holding]) => feature.startsWith("method ") && holding.length === first[1].length).map(([feature]) => tick(word(feature)));
    // Three files that happen to share one method are no pattern.
    if (kind === "method" && methods.length < 2 && first[1].length < 4) return null;
    return { members: first[1], common: kind === "base" ? `each builds on ${tick(word(first[0]))}` : kind === "method" ? `each has ${sentenceList(methods.slice(0, 3))}` : kind === "ending" ? `each name ends in ${tick(word(first[0]))}` : `each name starts with ${tick(word(first[0]))}` };
  }

  /** The declaration a file is mainly there for. */
  private principal(file: number): IndexedSymbol | undefined {
    const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
    const own = this.project.symbols(file).filter((symbol) => !symbol.parent || this.project.symbols(file).some(({ kind, name }) => kind === "module" && name === symbol.parent)).filter(({ kind }) => kind !== "heading" && kind !== "module");
    const stem = plain(stemOf(this.project.file(file).path));
    return own.find(({ name, exported }) => exported && plain(name) === stem) ?? own.filter(({ exported }) => exported).sort((a, b) => this.project.uses(file, b) - this.project.uses(file, a) || spanOf(b) - spanOf(a) || a.line - b.line)[0];
  }

  /** The function most of the project would notice a change to. */
  private impact(): Draft | null {
    const { project } = this;
    const { index } = project;
    const [best] = this.main.flatMap((file) => project.lines(file).length ? project.symbols(file).filter((symbol) => isCallable(symbol) && !symbol.parent && spanOf(symbol) >= 3 && spanOf(symbol) <= 80).map((symbol) => ({ file, symbol, uses: project.uses(file, symbol) })) : [])
      .map((one) => ({ ...one, callers: one.uses >= 2 ? [] : this.callersOf(one.file, one.symbol) }))
      .filter(({ uses, callers }) => uses >= 2 || callers.length >= 3)
      .sort((a, b) => b.uses - a.uses || b.callers.length - a.callers.length || a.file - b.file || a.symbol.line - b.symbol.line)
      .filter(({ file, symbol }) => { const { startLine, endLine } = this.linesOf(file, symbol); return !this.isSeen(file, startLine, endLine); });
    if (!best) return null;
    const { file, symbol, uses, callers } = best;
    const users = [...new Set(project.users(file).filter(({ from, names }) => names.includes(symbol.name) && from !== file).sort((a, b) => Number(project.isMain(b.from)) - Number(project.isMain(a.from)) || index.files[b.from]!.rank - index.files[a.from]!.rank || a.from - b.from).map(({ from }) => from))];
    const shown = uses >= 2 ? users.slice(0, 3).map((from) => tick(index.files[from]!.path)) : callers.slice(0, 3).map(tick);
    const who = uses >= 2 ? `${uses} other files use it` : `${callers.length} functions in this file call it`;
    return {
      kind: "change", file, ...this.linesOf(file, symbol), lead: symbol, title: `Before you change ${tick(symbol.name)}`,
      opening: [this.about(file, symbol), `${who}${shown.length ? `, among them ${sentenceList(shown)}` : ""}.`, "If you change what it takes or returns, each of them has to follow, so look there before you start."].filter(Boolean),
      closing: [],
    };
  }

  /** Names of the functions of a file that call another of the same file. */
  private callersOf(file: number, symbol: IndexedSymbol): string[] {
    if (!this.callers(file).get(`${symbol.line}`)) return [];
    return this.project.symbols(file).filter((from) => isCallable(from) && from !== symbol && this.project.references(file, from).some(({ to, how }) => how === "calls" && to.file === file && to.symbol.line === symbol.line)).map(({ name }) => name);
  }
}

// ---- Connecting the stops and writing them down ----

function connect(project: Project, drafts: readonly Draft[]): TourStop[] {
  const { index } = project;
  const ids = new Set<string>();
  const idOf = new Map<Draft, string>();
  for (const draft of drafts) {
    const { path } = index.files[draft.file]!;
    const subject = draft.lead ? fullName(draft.lead, null) : "";
    const words = `${stemOf(path)} ${subject}`.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    let id = `${draft.kind}-${words ? `${words}-` : ""}${shortHash(`${draft.kind}\n${path}\n${subject}`).slice(0, 6)}`;
    while (ids.has(id)) id = `${id}x`;
    ids.add(id);
    idOf.set(draft, id);
  }

  const links = drafts.map((from, at) => drafts.slice(at + 1).flatMap((to) => { const link = relation(project, from, to); return link ? [{ to, ...link }] : []; }));
  const first = drafts.find(({ kind }) => kind === "entry");
  return drafts.map((draft, at): TourStop => {
    const { path, module } = index.files[draft.file]!;
    const { startLine, endLine } = draft;
    const earlier = drafts.slice(0, at);
    const leading = earlier.map((from) => ({ from, link: links[drafts.indexOf(from)]!.find(({ to }) => to === draft) })).filter(({ link }) => link !== undefined).sort((a, b) => a.link!.distance - b.link!.distance || drafts.indexOf(a.from) - drafts.indexOf(b.from));
    const origin = (draft.from && earlier.includes(draft.from) ? draft.from : undefined) ?? (draft.kind === "change" ? [...earlier].reverse().find(({ file, kind }) => file === draft.file && kind !== "layout") : undefined) ?? leading.find(({ from }) => from.kind !== "layout" && from.kind !== "orientation")?.from;
    const behind = draft.kind === "orientation" ? [] : draft.kind === "layout" || draft.kind === "entry" ? earlier.slice(-1) : origin ? [origin] : first && first !== draft && earlier.includes(first) ? [first] : earlier.slice(-1);
    const arrival = origin && /^(?:spine|module|cross-cutting)$/.test(draft.kind) ? arrivalSentence(project, origin, draft) : "";
    const inside = project.symbols(draft.file).filter((symbol) => symbol.line >= startLine && symbol.line <= endLine && symbol !== draft.lead).sort((a, b) => a.line - b.line);
    const nearest = links[at]!.sort((a, b) => Number(b.to.from === draft) - Number(a.to.from === draft) || a.distance - b.distance || drafts.indexOf(a.to) - drafts.indexOf(b.to));
    // An import of the file as a whole is worth following only when the lines shown lead nowhere.
    const next = nearest.filter(({ to, distance, isFile }, place) => (to.from === draft || distance < 3 || (place === 0 && draft.kind !== "change")) && !nearest.slice(0, place).some((other) => other.via === nearest[place]!.via || (isFile && other.to.file === to.file))).slice(0, 4).sort((a, b) => drafts.indexOf(a.to) - drafts.indexOf(b.to));
    const said = [...draft.opening, ...(arrival ? [arrival] : []), ...draft.closing];
    const reasons = said.length ? said : [bare(project, draft)];
    return {
      id: idOf.get(draft)!, kind: draft.kind, title: clip(draft.title, 200), path, startLine, endLine,
      symbols: [...new Set([...(draft.lead ? [draft.lead.name] : []), ...inside.map(({ name }) => name)])].slice(0, 24),
      why: reasons.join(" "),
      module: index.modules[module]!.path,
      prerequisites: behind.map((stop) => idOf.get(stop)!),
      next: next.map(({ to, via, line }): TourEdge => ({ to: idOf.get(to)!, via: clip(via, 300), ...(line ? { line } : {}) })),
      citation: project.cite(draft.file, startLine, endLine), excerpt: project.excerpt(draft.file, startLine, endLine),
    };
  });
}

/** What there is to say about lines whose code says nothing about itself. */
function bare(project: Project, { file, lead }: Draft): string {
  const { language, path, code } = project.file(file);
  const takes = lead && isCallable(lead) ? parametersOf(lead, language) : null;
  if (takes) return takes.length ? `It takes ${takes.length > 5 ? `${takes.length} arguments, among them ${sentenceList(takes.slice(0, 3).map(tick))}` : sentenceList(takes.map(tick))}.` : "It takes no arguments.";
  return `${tick(path)} has ${plural(code, "line")} of code, and these are the ones to start with.`;
}

interface Link {
  via: string;
  line?: number;
  /** 0 when the shown lines make the connection, more when it is less direct. */
  distance: number;
  /** Set when all that is known is that one file imports the other. */
  isFile?: true;
}

/** The connection the code makes from one stop to another, if any. */
function relation(project: Project, from: Draft, to: Draft): Link | null {
  const { index } = project;
  if (from.kind === "orientation") return null;
  if (from.kind === "layout") {
    if (to.kind !== "entry") return null;
    const { path } = index.files[to.file]!;
    const base = baseName(path);
    const isDeclared = index.entryPoints.some(({ file, kind }) => file === to.file && kind !== "main-function" && kind !== "convention");
    const at = isDeclared ? project.lines(from.file).findIndex((line) => (line.includes(base) || line.includes(`${stemOf(base)}.`)) && /["'=]/.test(line) && !/^\s*"[^":]*",?\s*$/.test(line)) : -1;
    return { via: `leads to ${tick(path)}`, ...(at >= 0 ? { line: at + 1 } : {}), distance: at >= 0 ? 0 : 3 };
  }
  if (to.kind === "tests") return index.files[to.file]!.covers?.includes(from.file) && to.from === from ? { via: `is tested in ${tick(index.files[to.file]!.path)}`, distance: 2 } : null;
  if (from.kind === "tests") return null;
  const isShown = (line: number) => line >= from.startLine && line <= from.endLine;
  const target = to.lead;
  if (from.lead && target) {
    if (isType(from.lead) && from.file === to.file && target.parent === from.lead.name && isCallable(target)) return { via: `has the method ${tick(target.name)}`, line: target.line, distance: 0 };
    const direct = project.references(from.file, from.lead).filter((reference) => sameSymbol(reference.to, { file: to.file, symbol: target }));
    const best = direct.find(({ line, how }) => isShown(line) && how !== "uses") ?? direct.find(({ line }) => isShown(line)) ?? direct[0];
    if (best) return { via: `${VERBS[best.how]} ${tick(target.name)}`, line: best.line, distance: isShown(best.line) ? 0 : 1 };
    const near = project.references(from.file, from.lead).find((reference) => reference.to.file === to.file && (reference.to.symbol.parent === target.name || reference.to.symbol.name === target.parent));
    if (near) return { via: `${VERBS[near.how]} ${tick(near.to.symbol.name)}`, line: near.line, distance: isShown(near.line) ? 1 : 2 };
  }
  if (from.file === to.file) return null;
  const edge = index.files[from.file]!.imports.find((one) => one.to === to.file && !one.loose);
  if (!edge) return null;
  return { via: edge.names?.length ? `takes ${sentenceList(edge.names.slice(0, 3).map(tick))} from ${tick(index.files[to.file]!.path)}` : `loads ${tick(index.files[to.file]!.path)}`, line: edge.line, distance: isShown(edge.line) ? 1 : 3, isFile: true };
}

const VERBS: Readonly<Record<Reference["how"], string>> = { calls: "calls", creates: "creates a", uses: "uses" };

/** "`main` calls it on line 10 of `src/cli.ts`." */
function arrivalSentence(project: Project, origin: Draft, draft: Draft): string {
  const link = relation(project, origin, draft);
  if (!link || !draft.lead || link.line === undefined || origin.kind === "layout") return "";
  const { path } = project.file(origin.file);
  const isOwnFile = origin.file === draft.file;
  if (link.via.startsWith("has the method")) return `It is one of the methods of ${tick(origin.lead!.name)}.`;
  if (link.isFile) return `${tick(path)} ${link.via.replace(/ from `[^`]*`$/, " from this file").replace(/^loads `[^`]*`$/, "loads this file")} on line ${link.line}.`;
  const who = origin.lead ? tick(fullName(origin.lead, project.file(origin.file).language)) : tick(path);
  const where = isOwnFile ? `line ${link.line}` : `line ${link.line} of ${tick(path)}`;
  if (!link.via.endsWith(tick(draft.lead.name))) return `You come here from ${who}, which ${link.via} on ${where}.`;
  return `${who} ${link.via.startsWith("calls") ? "calls it" : link.via.startsWith("creates") ? "creates one" : "uses it"} on ${where}.`;
}
