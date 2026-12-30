/**
 * A guided tour of an indexed repository: what it is for, how it is laid out,
 * where it starts, the chain of code that does its main work, the parts beside
 * that chain, how it is tested, and where one would change it. Every stop is a
 * range of real lines, and every connection between stops is one the code makes.
 */
import { clip } from "./analyse/source-text.js";
import { branchesIn, readCode } from "./analyse/index.js";
import { describingParagraphs } from "./analyse/markdown.js";
import { baseName, directoryOf, isHelperPath, PROGRAMMING_LANGUAGES, spokenName, unreadLanguage } from "./classify.js";
import { carriedFrom, distancesFrom } from "./graph.js";
import { compareText, shortHash } from "./hash.js";
import { lineAt } from "./lex.js";
import { aboutSymbol, lower, sentenceList, tick } from "./modules.js";
import { plainText } from "./plain.js";
import { doing, doingIt, fullName, isCallable, isType, parametersOf, projectOf, sameSymbol, spanOf, stemOf, type Declared, type Project, type Reference } from "./project.js";
import { aboutOf, ownPackage, rootOf, talkOf, wordsOf, type Talk } from "./readme.js";
import { CODEBASE_SCHEMA_VERSION, type CodebaseIndex, type CodebaseTour, type FileTexts, type IndexedSymbol, type IndexReference, type TourEdge, type TourStop, type TourStopKind } from "./types.js";
import { MAX_EXCERPT_LINES, MAX_EXCERPT_TEXT } from "./validate.js";

export interface BuildTourOptions {
  /** Most stops to make; by default 10 to 22, by the size of the repository. */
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
  /** Which program these lines belong to, when the tour goes through more than one. */
  program?: string;
}

/** A way into the project with much of its code behind it. */
interface Program {
  entry: CodebaseIndex["entryPoints"][number];
  /** What a reader would call it: "the `keating` command". */
  name: string;
  /** The files it reaches, each with the code reached through that file alone. */
  carried: ReadonlyMap<number, number>;
  /** The chain of files the index found most worth following from here. */
  path: readonly number[];
  /** How much of the program hangs on a declaration, as far as asked. */
  shares: Map<string, number>;
}

const plainly = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const hasName = (code: string, name: string): boolean => new RegExp(`(?<![\\w$])${name.replace(/[^\w]/g, "\\$&")}(?![\\w$])`).test(code);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** Names that say nothing about what a function does. What Python calls for `+`, `*` or `()` is often the heart of a class. */
const PLAIN_NAMES = /^(?:constructor|init|new|initialize|__(?:init|init_subclass|post_init|new|del|repr|str|format|bytes|len|sizeof|eq|ne|lt|le|gt|ge|hash|bool|copy|deepcopy|dir|doc|slots|class_getitem|subclasshook|getstate|setstate|reduce|reduce_ex)__|__(?:construct|destruct|toString|get|set|isset|unset|clone|debugInfo|serialize|unserialize)|toString|to_s|String|equals|hashCode|clone|dispose|close|default|Default|fmt|drop|inspect|describe|get|set|clear|reset|size|length|empty)$/;

/** What a constructor is called, where it does not have the name of its class. */
const BUILDS = /^(?:constructor|__init__|initialize|init|new|__construct)$/;
/** Names of functions that prepare the ground for any work: they are called from everywhere and explain none of it. */
const GROUNDWORK = /^(?:ensure|mkdir)(?=$|[A-Z_])|^(?:make|create)_?[A-Za-z]*(?:Dir|Dirs|Directory|Directories|_dirs?|_director(?:y|ies))$|^(?:load|read|get|fetch)_?[A-Za-z]*(?:State|_state)$|(?:^|[a-z]|_)(?:[Cc]onfig|[Cc]onfiguration|[Ss]ettings|[Dd]efaults)$/;
/** Files that write down what happens. */
const LOGGING = /^(?:log|logs|logger|logging|trace|tracing)$/i;

/** Methods that classes of any purpose have. */
const COMMON_METHODS = /^(?:copy|update|add|remove|delete|find|create|build|run|start|stop|open|read|write|load|save|name|type|value|keys|values|items|get\w*|set\w*|is\w*|has\w*|validate|parse|format|render)$/;

export function referenceTo(index: CodebaseIndex): IndexReference {
  const { owner, name, sha } = index.repo;
  return { owner, name, sha };
}

/** Build the tour. `files` holds the text of the files; a file without text is passed over. */
export function buildTour(index: CodebaseIndex, files: FileTexts, options: BuildTourOptions = {}): CodebaseTour {
  const project = projectOf(index, files);
  const main = index.files.map((_, at) => at).filter((at) => project.isMain(at) && index.files[at]!.code > 0);
  const code = main.reduce((sum, at) => sum + index.files[at]!.code, 0);
  const size = main.length > 300 ? 20 : main.length > 60 ? 18 : main.length > 12 ? 15 : main.length > 3 || code > 800 ? 12 : 10;
  const { maxStops } = options;
  const drafts = planTour(project, main, maxStops === undefined ? { most: size, spare: MOST_HEAVY } : { most: Math.max(1, Math.min(64, Math.floor(maxStops))), spare: 0 });
  return { schemaVersion: CODEBASE_SCHEMA_VERSION, repo: referenceTo(index), stops: connect(project, drafts) };
}

// ---- Choosing the stops ----

/** Most stops of a tour, and how many more it may have for a function that nobody should miss. */
interface Room { most: number; spare: number }

function planTour(project: Project, main: readonly number[], size: Room): Draft[] {
  const { most } = size;
  const programs = programsOf(project, main);
  const guide = new Guide(project, main, programs.length > 0 && programs.every(({ entry }) => entry.kind === "exports"));
  // What the other parts leave unused goes to the spine: a program in one file is nothing but its calls.
  let drafts: Draft[] = [];
  let extra = 0;
  for (let round = 0; round < 4; round += 1) {
    const plan = planWith(guide, programs, size, extra);
    if (plan.length <= drafts.length) break;
    drafts = plan;
    if (drafts.length >= most) return drafts;
    extra += most - drafts.length;
  }
  // Where the calls have led as far as they do, there may be more places worth seeing.
  const fuller = planWith(guide, programs, size, extra, true);
  return fuller.length > drafts.length ? fuller : drafts;
}

/** Most programs one tour goes through, and the least of the code that makes another one worth it. */
const MOST_PROGRAMS = 3;
const PROGRAM_SHARE = 0.1;
const PROGRAM_LINES = 1000;

/** The program the main path starts from, and any other that a good part of the code belongs to. */
function programsOf(project: Project, main: readonly number[]): Program[] {
  const { index } = project;
  const first = index.hotPaths[0]?.entry ?? 0;
  if (!index.entryPoints[first] || !project.lines(index.entryPoints[first]!.file).length) return [];
  const weights = index.files.map(({ code }, at) => project.isMain(at) ? code : 0);
  const graph = index.files.map(({ imports }) => imports.filter(({ to }) => project.isMain(to)));
  const all = main.reduce((sum, at) => sum + weights[at]!, 0);
  const chosen = [first];
  const covered = new Set(distancesFrom(graph, index.entryPoints[first]!.file).keys());
  // A small project is better seen whole than from two sides.
  while (chosen.length < MOST_PROGRAMS) {
    const [next] = index.entryPoints.map(({ file }, at) => ({ at, file, reached: chosen.includes(at) || !project.isMain(file) ? [] : [...distancesFrom(graph, file).keys()] }))
      .map((way) => ({ ...way, more: way.reached.reduce((sum, file) => sum + (covered.has(file) ? 0 : weights[file]!), 0) })).sort((a, b) => b.more - a.more || a.at - b.at);
    if (!next || next.more < Math.max(PROGRAM_LINES, all * PROGRAM_SHARE) || !project.lines(next.file).length) break;
    chosen.push(next.at);
    for (const file of next.reached) covered.add(file);
  }
  return chosen.sort((a, b) => a - b).map((at) => {
    const entry = index.entryPoints[at]!;
    const page = /\bpage (`[^`]+`)/.exec(entry.reason)?.[1];
    const name = entry.kind === "bin" ? `the ${tick(entry.name)} command` : entry.kind === "exports" ? `the package ${tick(entry.name)}` : page ? `the page ${page}` : /^Electron /.test(entry.reason) ? `the app ${tick(entry.name)}` : tick(index.files[entry.file]!.path);
    return { entry, name, carried: carriedFrom(graph, entry.file, weights), path: index.hotPaths.find((path) => path.entry === at)?.files ?? [], shares: new Map<string, number>() };
  });
}

function planWith(guide: Guide, programs: readonly Program[], size: Room, extra: number, isLast = false): Draft[] {
  const { project, main } = guide;
  const { index } = project;
  let { most } = size;
  guide.startOver();
  const before = [orient(project), lay(project, programs[0]?.entry.file)].filter((draft): draft is Draft => draft !== null);
  const starts = programs.map((_, at) => guide.entryStop(programs, at));

  const modules = new Set(main.map((at) => index.files[at]!.module));
  const room = Math.max(0, most - before.length - starts.length - 2);
  const forModules = Math.min(Math.max(0, modules.size - 1), Math.floor(room * 0.35));
  const forShared = room >= 12 ? 2 : room >= 4 ? 1 : 0;
  let left = Math.min(room, Math.max(0, room - forModules - forShared) + extra);
  const way = starts.flatMap((start, at) => {
    const spine = guide.follow(start, programs[at]!, Math.ceil(left / (starts.length - at)));
    left -= spine.length;
    if (programs.length > 1) for (const draft of spine) draft.program = `This is part of ${programs[at]!.name}.`;
    return [start, ...spine];
  });
  const spent = way.length - starts.length;
  const heavy = guide.heaviest();
  most += Math.min(size.spare, heavy.length);
  const shared = guide.sharedCode(forShared);
  const beside = guide.keyPlaces(Math.max(forModules, room - spent - Math.max(0, heavy.length - size.spare) - shared.length));
  const tests = guide.testStop([...way, ...heavy, ...beside, ...shared]);
  const change = guide.changeStops(most - before.length - way.length - heavy.length - beside.length - shared.length - Number(tests !== null));
  const more = isLast ? guide.keyPlaces(most - before.length - way.length - heavy.length - beside.length - shared.length - Number(tests !== null) - change.length) : [];
  return [...before, ...way, ...heavy, ...beside, ...more, ...shared, ...(tests ? [tests] : []), ...change]
    .filter((draft) => project.excerpt(draft.file, draft.startLine, draft.endLine).length <= MAX_EXCERPT_TEXT).slice(0, most);
}

/** The part of the README that says what the project is, with the title when it stands close by. */
function orient(project: Project): Draft | null {
  const { index } = project;
  const { readme, repo, stats, license } = index;
  const own = ownPackage(index.packages, repo);
  // A README that only tells how to get and use the project leaves it to the package to say what it is.
  const place = readme?.summary || !own ? readme : own;
  const file = place ? project.at(place.path) : undefined;
  if (!place || file === undefined) return null;
  const lines = project.lines(file);
  if (!lines.length) return null;
  const isPackage = place === own;
  const title = Math.max(0, lines.findIndex((line) => isPackage ? NAMING_LINE.test(line) : /\S/.test(line)));
  const words = own?.description?.slice(0, 40) ?? "";
  const row = isPackage ? lines.findIndex((line) => plainText(line).includes(words)) : -1;
  const said = isPackage ? row < 0 ? [] : [{ startLine: row + 1, endLine: row + 1 }] : describingParagraphs(project.text(file), repo.name, own?.description ?? "");
  const from = said.length ? said[0]!.startLine - 1 : title;
  // Badges, a table of contents or a poem may come first.
  const between = lines.slice(title + 1, from).filter((line) => /\S/.test(line));
  const start = from - title > 20 || between.length > 3 ? from : title;
  const end = said.length ? said.at(-1)!.endLine - 1 : start;
  const first = stats.languages.find(({ language }) => !/^(?:css|scss|sass|less|html|xml|json|yaml|toml|markdown|restructuredtext|svg|template)$/.test(language)) ?? stats.languages[0];
  const about = aboutOf(index);
  const summary = about.endsWith("…") ? about.replace(/(?<=[.!?]) [^.!?]*…$/, "") : about;
  const size = first ? `Most of it is ${languageName(first.language)}: ${plural(first.files, "file")} and ${first.lines.toLocaleString("en-US")} lines.` : "";
  const unread = notTakenApart(index);
  return {
    kind: "orientation", file, startLine: start + 1, endLine: end + 1, title: `What ${tick(repo.subpath || repo.name)} is for`,
    opening: [summary && !/[.!?…]["')\]]*$/.test(summary) ? `${summary}.` : summary, size, unread ? `Keating cannot take ${unread} apart yet, so this tour shows only what stands around that code.` : "", license?.spdx ? `Anyone may use it under the ${license.spdx} licence.` : ""].filter(Boolean), closing: [],
  };
}

const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  typescript: "TypeScript", javascript: "JavaScript", php: "PHP", csharp: "C#", cpp: "C++", html: "HTML", css: "CSS", json: "JSON", yaml: "YAML", sql: "SQL", ocaml: "OCaml", fsharp: "F#", graphql: "GraphQL", xml: "XML", scss: "SCSS",
};
export const languageName = (language: string) => LANGUAGE_NAMES[language] ?? language[0]!.toUpperCase() + language.slice(1);
/** The name of the language that most of a repository is written in, when Keating cannot take that apart. */
export function notTakenApart({ stats }: Pick<CodebaseIndex, "stats">): string | null {
  const language = unreadLanguage(stats.languages);
  return language && languageName(language);
}

/** Lines worth reading in the file that names a package, and the one that names it. */
const MANIFEST_LINE = /^\s*"(?:name|description|main|module|exports|bin|scripts|start|dev|build|test|workspaces|dependencies)"\s*:|^\s*(?:name|description|version|scripts|requires-python|dependencies|gui-scripts|entry_points|packages|py_modules)\s*=|^\s*\[\[?(?!tool\.)[\w.-]+\]\]?|<(?:artifactId|name|description|module|mainClass|TargetFrameworks?|PackageId|Description)>|^(?:module|require|go) |\.(?:name|summary|description|files|executables|add_\w*dependency)\b|^(?:project|add_executable|add_library)\s*\(|^[\w./-]+\s*:(?!=)|\b(?:name|products|targets):|^\s*(?:id|application|implementation|api)\b/i;
const NAMING_LINE = /^\s*"name"\s*:|^\s*name\s*=|^\s*\[(?:package|project)\]|<artifactId>|^module |\.name\b|^project\s*\(|\bname:/i;

/** Lines of the file that names a package shown at most. */
const MANIFEST_LINES = 28;

/** Where to start reading a file that names a package: at `first`, or behind the lines about whoever wrote it. How it is built is what matters here, and their addresses are theirs. */
function afterPeople(lines: readonly string[], first: number): number {
  const depth = (line: string) => line.length - line.trimStart().length;
  let start = first;
  for (let row = first; row < Math.min(lines.length, start + MANIFEST_LINES); row += 1) {
    if (!/[\w.+-]+@[\w-]+\.\w/.test(lines[row]!)) continue;
    let next = row + 1;
    while (next < lines.length && (!/^\s*["\w<[]/.test(lines[next]!) || depth(lines[next]!) > depth(lines[first]!))) next += 1;
    if (next < lines.length) start = next;
  }
  return start;
}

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
  const first = afterPeople(lines, Math.max(0, lines.findIndex((line) => NAMING_LINE.test(line))));
  const tail = lines.slice(first, first + MANIFEST_LINES).map((line, row) => MANIFEST_LINE.test(line) ? row : 0);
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
  const besides = ([["test", "Tests"], ["example", "Examples"], ["docs", "Documents"]] as const).flatMap(([kind, what]) => places(kind).length ? [`${what} are in ${some(places(kind), 2)}.`] : []);
  const said = parts.filter(({ kind, purposeSource, path }) => kind === "source" && path !== "." && purposeSource !== "derived").slice(0, 2).map(({ path, purpose }) => `${tick(under && path !== under ? path.slice(under.length + 1) : path)}: ${lower(purpose)}`);
  return {
    kind: "layout", file, ...window, title: "How the repository is laid out",
    opening: [
      source.length ? `The code is ${isTop ? "at the top level and " : ""}in ${some(source, 3)}${under ? ` under ${tick(under)}` : ""}.` : "All of the code sits at the top level.", ...besides,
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

/** What leading to everything that lies ahead is worth, against the other things a function can have to teach. */
const WAY_AHEAD = 12;
/** Lines of code ahead from which on that counts in full, and those below which it does not count: there every function is close by. */
const FAR_AHEAD = 4000;
const NEAR_AHEAD = 600;
/** The part of what lies ahead that a call must lead to, to count as the main way on. */
const MAIN_WAY = 0.1;
/** What a declaration reaches in one step more than it says: the functions a table names, the pages a router loads, the method a one-line function passes the call to. */
interface Held {
  /** The value or one-line function that the declaration names itself, and the line where it does. */
  by: Declared;
  line: number;
  /** A declaration, or a whole file when a value loads one. */
  to: { file: number; symbol?: IndexedSymbol };
}

/** The least of a project's code, in lines or as a share of all of it, that makes a module one of its parts. */
const PART_LINES = 300;
const PART_SHARE = 0.03;

/** Fewest lines of a function that does something itself. */
const LEAST_WORK = 4;

function heldBy(project: Project, file: number, lead: IndexedSymbol): Held[] {
  const isValue = ({ to }: Reference, from: number) => to.file === from && !isCallable(to.symbol) && !isType(to.symbol);
  const isPassing = ({ to, how }: Reference) => how !== "uses" && isCallable(to.symbol) && spanOf(to.symbol) < LEAST_WORK && project.isMain(to.file);
  // A method that an interface only promises is written in the types that keep the promise.
  const kept = ({ file: at, symbol }: Declared): Declared[] => {
    const type = symbol.parent && isCallable(symbol) ? project.symbols(at).find((one) => one.name === symbol.parent && isType(one) && one.line <= symbol.line && symbol.endLine <= one.endLine) : undefined;
    return type ? project.implementers(at, type).flatMap((one) => isType(one.symbol) ? project.symbols(one.file).filter((member) => member.parent === one.symbol.name && member.name === symbol.name && isCallable(member)).map((member) => ({ file: one.file, symbol: member })) : one.symbol.name === symbol.name ? [one] : []) : [];
  };
  const found: Held[] = [];
  const seen = new Set<IndexedSymbol>([lead]);
  let front = project.references(file, lead).filter((reference) => reference.certain && (isValue(reference, file) || isPassing(reference))).map(({ to, line }) => ({ at: to, by: to, line }));
  while (front.length && seen.size < 200) {
    const next: typeof front = [];
    for (const { at, by, line } of front) {
      if (seen.has(at.symbol)) continue;
      seen.add(at.symbol);
      for (const to of kept(at)) if (project.isMain(to.file)) found.push({ by, line, to });
      for (const reference of project.references(at.file, at.symbol)) {
        if (!reference.certain || isType(reference.to.symbol)) continue;
        if (isValue(reference, at.file) || isPassing(reference)) next.push({ at: reference.to, by, line });
        else if (isCallable(reference.to.symbol) && (!isCallable(at.symbol) || reference.how !== "uses")) found.push({ by, line, to: reference.to });
      }
      if (isCallable(at.symbol)) continue;
      for (const { to, line: from, names } of project.file(at.file).imports) if (from >= at.symbol.line && from <= at.symbol.endLine && !names?.length) found.push({ by, line, to: { file: to } });
    }
    front = next;
  }
  return found;
}

/** Most lines of a function to mark as one stop; of a longer one, the part that leads on is shown. */
const MAX_WHOLE = 100;
/** Fewest lines worth stopping for when there are more around them. */
const MIN_SHOWN = 12;

/** The start of a sentence that can stand as a title, or "" when the rest of it is needed to understand it. */
function headline(text: string, startsWithVerb: boolean): string {
  if (text.length <= 88) return text;
  // "Unlike the others, a read of the body …" says what it is about after the comma, and "errors, such as …, reject …" after the second.
  if (!startsWithVerb && /^(?:unlike|when|whenever|if|for|in|on|at|after|before|while|because|since|although|though|as|with|without|instead|once|given|like|until|unless|whether|by|from|even|to)\b/i.test(text)) return "";
  // A sentence may stop before what it adds, but not before what it depends on: "or", "when" and "if" change what was said.
  const clause = startsWithVerb ? /^((?:\S+ ){2,}?\S+?)(?:,(?! (?:or|but|unless|if|when)\b)| and | that | which | so | using | starting |; |\. )/ : /^((?:\S+ ){2,}?\S+?)(?:, (?=(?:so|which|and|with|by|\w+ing)\b)| that | which | so | using | starting |; |\. )/;
  const [, short = ""] = clause.exec(text.slice(0, 96)) ?? [];
  return /\b(?:of|to|in|on|for|from|with|by|an?|the|than|as|or|and|when|if)$/.test(short) ? "" : short;
}

/** What the README talks about, without the words that a good part of all names have in common: they tell none of them from the others. */
function telling(project: Project, main: readonly number[]): Talk {
  const { readme } = project.index;
  const file = readme ? project.at(readme.path) : undefined;
  const { code, names, words } = talkOf(file === undefined ? "" : project.text(file));
  const all = main.flatMap((at) => project.symbols(at)).filter(({ kind }) => kind !== "heading");
  const having = new Map<string, number>();
  for (const { name } of all) for (const root of new Set(wordsOf(name).map(rootOf))) having.set(root, (having.get(root) ?? 0) + 1);
  return { code, names, words: new Map([...words].filter(([word]) => (having.get(word) ?? 0) * 8 <= all.length)) };
}

const FEW_FILES = 3;
/** The word a name of several begins with: `compile` of `compileTrust`, `parse_` of `parse_url`. */
const firstWord = (name: string) => /^[#_]*(?:[A-Z]?[a-z]{4,}(?=[A-Z_])|[a-z]{4,}(?=_))_?/.exec(name)?.[0];
/** Lines of a type whose fields are still looked up. Where each of them is explained, a dozen fields fill hundreds. */
const LONGEST_TYPE = 2000;
/** The part of all a project's branches that makes a function worth a stop however the calls run, and fewest of them that say anything. */
const HEAVY_SHARE = 0.1;
const HEAVY_BRANCHES = 10;
/** Longer ones are tables and grammars more often than work. */
const HEAVY_LINES = 400;
const MOST_HEAVY = 2;
/** What C programs of any kind call. */
const EVERYDAY_C = /^(?:if|for|while|switch|return|sizeof|defined|v?[fs]?n?printf|f?puts|f?putc|putchar|perror|exit|abort|assert|[mc]alloc|realloc|free|mem\w+|str\w+|is(?:alpha|digit|space|alnum|print|punct|upper|lower)|to(?:upper|lower)|ato\w+|min|max|abs)$/;
/** Fewest different things of the system or of a package that a function calls to be the place where the program meets it. */
const LEAST_OUTSIDE = 3;
const MOST_OUTSIDE = 4;

/** Finds subjects worth a stop and remembers what has been shown. */
class Guide {
  private seen: Draft[] = [];
  /** The program the tour is in. */
  private program: Program | undefined;
  private readonly calledWithin = new Map<number, Map<string, number>>();
  private readonly reached = new Map<string, number>();
  private readonly topics = new Map<IndexedSymbol, number>();
  private readonly commonWords = new Map<number, string | undefined>();
  private outside: ReadonlyMap<number, ReadonlyMap<string, number>> | undefined;
  private readonly ways = new WeakMap<Draft, Array<{ to: Declared; line: number; share: number }>>();

  private readonly talk: Talk;
  private readonly code: number;

  constructor(readonly project: Project, readonly main: readonly number[], private readonly isLibrary: boolean) {
    this.talk = telling(project, main);
    this.code = main.reduce((sum, at) => sum + this.weight(at), 0);
  }

  startOver(): void { this.seen = []; this.program = undefined; }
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
    const builder = members.find(({ name }) => BUILDS.test(name) || name === symbol.name) ?? members[0];
    const last = range.startLine + MAX_EXCERPT_LINES - 1;
    const least = symbol.line + MIN_SHOWN - 1;
    const [first] = members;
    const end = builder && builder.endLine <= last ? builder.endLine : first && first.line - 1 > symbol.line + 2 ? Math.min(last, this.project.range(file, first).startLine - 1) : last;
    // A short constructor right at the top leaves room for the methods after it.
    return { startLine: range.startLine, endLine: end >= least ? end : Math.max(end, members.filter(({ endLine }) => endLine <= last).find(({ endLine }) => endLine >= least)?.endLine ?? Math.min(last, least)) };
  }

  /** The other files a declaration turns to, itself or through what it uses of its own file, and the lines all of that takes up. */
  private turnsTo(file: number, symbol: IndexedSymbol): { files: ReadonlySet<number>; lines: number } {
    const { project } = this;
    const files = new Set<number>();
    const own = new Set([symbol]);
    for (const at of own) {
      for (const { to, certain } of project.references(file, at)) {
        if (to.file !== file) { if (project.isMain(to.file)) files.add(to.file); } else if (certain && own.size < 200) own.add(to.symbol);
      }
      for (const { to, line } of project.file(file).imports) if (line >= at.line && line <= at.endLine && project.isMain(to)) files.add(to);
    }
    let lines = 0;
    let past = 0;
    for (const { line, endLine } of [...own].sort((a, b) => a.line - b.line || b.endLine - a.endLine)) if (endLine > past) { lines += endLine - Math.max(line - 1, past); past = endLine; }
    return { files, lines };
  }

  /** How many files of the program use a file. */
  private usersWithin(program: Program, file: number): number {
    return Math.max(1, new Set(this.project.users(file).filter(({ from, loose }) => !loose && program.carried.has(from)).map(({ from }) => from)).size);
  }

  /** The part of the program, from 0 to 1, that hangs on a declaration: its own lines, and what the files it turns to carry, split among those that use them. */
  private share(file: number, symbol: IndexedSymbol): number {
    const { program } = this;
    if (!program) return 0;
    const key = `${file} ${symbol.line} ${symbol.name}`;
    const known = program.shares.get(key);
    if (known !== undefined) return known;
    const { files, lines } = this.turnsTo(file, symbol);
    let hanging = lines;
    for (const to of files) hanging += (program.carried.get(to) ?? 0) / this.usersWithin(program, to);
    const value = Math.min(1, hanging / Math.max(1, program.carried.get(program.entry.file) ?? 0));
    program.shares.set(key, value);
    return value;
  }

  /**
   * How much a declaration has to teach. `wanted` holds names someone came for,
   * `called` lines of declarations just called. On the way through a program
   * `way` is the part of it, from 0 to 1, that hangs on where the way comes from;
   * 0 stands for a library, whose users come in anywhere.
   */
  private worth(file: number, symbol: IndexedSymbol, wanted: ReadonlySet<string>, called: ReadonlySet<number>, way?: number): number {
    const span = spanOf(symbol);
    const isAtWork = way !== undefined;
    let value = (symbol.doc ? 2 : 0) + (symbol.exported ? 1 : 0) + this.topic(symbol);
    // What everything calls is a helper: worth a stop of its own, but not the way the work goes.
    if (!isAtWork) value += Math.min(6, this.project.uses(file, symbol)) + Math.min(3, this.callers(file).get(`${symbol.line}`) ?? 0);
    if (wanted.has(symbol.name)) value += 6;
    // What a library puts together from its own parts and uses nowhere itself is there for its users.
    if (!isAtWork && this.isLibrary && this.isOutermost(file, symbol)) value += 5;
    if (called.has(symbol.line)) value += 6;
    else if (/^_/.test(symbol.name)) value -= 4;
    if (!isAtWork && this.isLike(file, symbol, this.seen)) value -= 6;
    if (symbol.kind === "interface" || symbol.kind === "type") value -= isAtWork || !symbol.doc ? 6 : 3;
    if (isType(symbol)) {
      const methods = this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && !PLAIN_NAMES.test(member.name)).length;
      // On the way through the program a type with work of its own is better shown at work.
      return value + (isAtWork ? methods > 3 ? -4 : 0 : Math.min(5, methods)) + (span > 5 ? 2 : methods ? 0 : span > 2 ? -6 : -12);
    }
    if (!isCallable(symbol)) return -10;
    if (symbol.parent && wanted.has(symbol.parent)) value += symbol.exported ? 5 : 2;
    const direct = new Set(this.project.references(file, symbol).filter(({ how, to }) => how !== "uses" && !this.isLog(to.file)).map(({ to }) => `${to.file} ${to.symbol.line}`)).size;
    // What calls the system and nothing of the project is as busy as what calls the project.
    value += isAtWork ? Math.min(3, direct || this.workOutside(file, symbol)) + this.reach(file, symbol) : Math.min(5, direct);
    if (PLAIN_NAMES.test(symbol.name) || symbol.name === symbol.parent || /Builder$/.test(symbol.parent ?? "")) value -= symbol.parent || span < 10 ? 5 : 1;
    // Failures and housekeeping are beside the way, and so is what everything calls.
    if (isAtWork && /(?:exception|error|fail|abort|debug|warn|deprecat|usage|assert|logg?(?:er|ing)?$|^log|free$|cleanup|shutdown)/i.test(symbol.name)) value -= 4;
    if (isAtWork && way > 0) {
      if (GROUNDWORK.test(symbol.name) || GROUNDWORK.test(symbol.parent ?? "") || this.isLog(file)) value -= 6;
      const uses = this.main.length > 12 ? this.project.uses(file, symbol) : 0;
      if (uses > 5) value -= Math.min(8, uses - 3);
      value += this.pull(file, symbol, way);
    }
    // Best to read are functions of a dozen lines to sixty.
    const size = span <= 60 ? Math.min(3, (span - 2) / 4) : Math.max(-1, 3 - (span - 60) / 45);
    return value + (span < LEAST_WORK ? direct > 1 ? -3 : -9 : isAtWork || span <= 150 ? size : span <= 300 ? -3 : -6);
  }

  private isOutermost(file: number, symbol: IndexedSymbol): boolean {
    const { project } = this;
    if (!symbol.exported || symbol.parent || project.uses(file, symbol) || this.callers(file).get(`${symbol.line}`)) return false;
    const isOwn = ({ to, how, certain }: Reference) => certain && how !== "uses" && project.isMain(to.file) && !(isType(symbol) && to.symbol.parent === symbol.name);
    return project.references(file, symbol).some(isOwn);
  }

  /** From 0 to 5: how much a declaration is about what the README talks about. */
  private topic(symbol: IndexedSymbol): number {
    const known = this.topics.get(symbol);
    if (known !== undefined) return known;
    const { names, words } = this.talk;
    // `get` in an example may be anybody's; `Query.get` is this one when the class is named as well.
    const name = symbol.name.replace(/^[#_]+|[!?=]$/g, "");
    const isOwn = name.length > 3 && !PLAIN_NAMES.test(name) && (!symbol.parent || !COMMON_METHODS.test(name) || names.has(symbol.parent));
    const named = isOwn ? names.get(name) ?? 0 : 0;
    const about = (text: string) => Math.max(0, ...wordsOf(text).map((word) => Math.min(2, (words.get(rootOf(word)) ?? 0) / 2)));
    // `WordIndex.lookUp` is about words as well, though its class says so.
    const value = (named ? 2 + Math.min(2, named / 2) : about(symbol.name)) + about(symbol.parent ?? "") / 2;
    this.topics.set(symbol, value);
    return value;
  }

  /** How strongly the way goes on through a declaration: by how much of what lies ahead hangs on it, when much lies ahead at all. */
  private pull(file: number, symbol: IndexedSymbol, way: number): number {
    // The less a function does before it passes the call on, the less it shows of the way.
    const own = spanOf(symbol) < LEAST_WORK ? 0 : Math.min(1, (spanOf(symbol) - 2) / 8);
    return way <= 0 || !own ? 0 : WAY_AHEAD * own * Math.sqrt(Math.min(1, this.share(file, symbol) / way)) * this.distance(way);
  }

  /** From 0 to 1: whether enough of the program lies ahead for one way to be better than another. */
  private distance(way: number): number {
    const ahead = way * (this.program?.carried.get(this.program.entry.file) ?? 0);
    return ahead < NEAR_AHEAD ? 0 : Math.sqrt(Math.min(1, ahead / FAR_AHEAD));
  }

  /** About how much work a function sets off: -2 when it calls nothing, up to 6 when it leads to dozens of others. */
  private reach(file: number, symbol: IndexedSymbol): number {
    const key = `${file} ${symbol.line} ${symbol.name}`;
    const known = this.reached.get(key);
    if (known !== undefined) return known;
    const seen = new Set([key]);
    for (let front: Declared[] = [{ file, symbol }]; front.length && seen.size < 40;) {
      const next: Declared[] = [];
      for (const at of front) for (const { to, how, certain } of this.project.references(at.file, at.symbol)) {
        const id = `${to.file} ${to.symbol.line} ${to.symbol.name}`;
        if (how === "uses" || !certain || seen.has(id) || !this.project.isMain(to.file) || this.isLog(to.file)) continue;
        seen.add(id);
        if (isCallable(to.symbol)) next.push(to);
      }
      front = next;
    }
    const found = seen.size > 1 ? seen.size - 1 : this.workOutside(file, symbol);
    const value = found >= 32 ? 6 : found >= 16 ? 5 : found >= 8 ? 4 : found >= 4 ? 3 : found >= 2 ? 2 : found ? 1 : -2;
    this.reached.set(key, value);
    return value;
  }

  /** What the calls of a function to the system or to packages count for, which is nothing below a few. */
  private workOutside(file: number, symbol: IndexedSymbol): number {
    const outside = this.outsideCalls(file, symbol);
    return outside >= LEAST_OUTSIDE ? Math.min(outside, MOST_OUTSIDE) : 0;
  }

  /** How many different functions of the system or of packages a function calls. One that turns the terminal to raw mode calls nothing of its project, and still does a lot. */
  private outsideCalls(file: number, symbol: IndexedSymbol): number {
    const { project } = this;
    const { language } = project.file(file);
    const code = project.code(file, symbol.line, symbol.endLine);
    if (language === "c") return new Set([...code.slice(code.indexOf("{") + 1).matchAll(/(?<![\w.>])([a-z_]\w*)\s*\(/g)].map(([, name]) => name!).filter((name) => !EVERYDAY_C.test(name) && !project.topLevel(file, name) && !project.imported(file).has(name))).size;
    const taken = new Set((project.analysis(file)?.facts.imports ?? []).flatMap(({ names }) => names.map(({ local }) => local)).filter((name) => name !== "*" && !project.imported(file).has(name)));
    return new Set([...code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)((?:(?:\.|::)[A-Za-z_$][\w$]*)*)\s*\(/g)].filter(([, first]) => taken.has(first!)).map(([, first, rest]) => first! + rest!)).size;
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

  /** The word that most functions of a file begin with, if there is one: `editor` in a file with `editorInsertRow` and `editorSave`. */
  private commonWord(file: number): string | undefined {
    if (this.commonWords.has(file)) return this.commonWords.get(file);
    const words = this.project.symbols(file).filter(isCallable).map(({ name }) => firstWord(name));
    const count = new Map<string, number>();
    for (const word of words) if (word !== undefined) count.set(word, (count.get(word) ?? 0) + 1);
    const [common] = [...count].find(([, times]) => times * 2 > words.length) ?? [];
    this.commonWords.set(file, common);
    return common;
  }

  /** The second of a kind teaches little: `Set.parse` after `Get.parse`, or `compileTrust` after `compileETag`. */
  private isLike(file: number, symbol: IndexedSymbol, others: readonly Draft[]): boolean {
    if (!others.length) return false;
    // Where most names of a file begin with the same word, the next one tells them apart: `editorInsertRow`.
    const word = firstWord(symbol.name);
    const passed = word !== undefined && word === this.commonWord(file) ? word : "";
    const kind = (name: string) => firstWord(name.startsWith(passed) ? name.slice(passed.length) : name);
    const own = kind(symbol.name);
    return others.some(({ lead, file: at }) => lead !== undefined && isCallable(lead) === isCallable(symbol) && (lead.name === symbol.name || (at === file && own !== undefined && kind(lead.name) === own)));
  }

  /** The best thing to show in a file, or null when all it has was shown or says little. */
  private subject(file: number, names: ReadonlySet<string>, called: ReadonlySet<number> = new Set(), way?: number, extra?: (symbol: IndexedSymbol) => number): { symbol: IndexedSymbol; value: number } | null {
    if (!this.project.lines(file).length) return null;
    const wanted = this.behind(file, names);
    const found = this.project.symbols(file).filter((symbol) => symbol.kind !== "heading" && symbol.kind !== "module").map((symbol) => ({ symbol, value: this.worth(file, symbol, wanted, called, way) + (extra?.(symbol) ?? 0) }))
      .filter(({ symbol, value }) => { const { startLine, endLine } = this.linesOf(file, symbol); return value > 0 && !this.isSeen(file, startLine, endLine); })
      .sort((a, b) => b.value - a.value || a.symbol.line - b.symbol.line);
    return found[0] ?? null;
  }

  /** What a declaration is, in one sentence, from its own comment or its shape. */
  about(file: number, symbol: IndexedSymbol): string {
    const { language } = this.project.file(file);
    const name = fullName(symbol, language);
    if (symbol.doc) { const said = aboutSymbol(symbol.name, this.project.purpose(file, symbol)); if (said) return said.replace(tick(symbol.name), tick(name)); }
    if (isType(symbol)) {
      const methods = [...new Set(this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && !PLAIN_NAMES.test(member.name) && member.name !== symbol.name).map((member) => tick(member.name)))];
      const kind = symbol.kind === "type" ? "type" : symbol.kind;
      const fields = methods.length ? [] : this.fieldsOf(file, symbol).map(tick);
      const [all, one, many] = methods.length ? [methods, "method", "methods"] : [fields, "field", "fields"];
      const what = all.length > 4 ? ` with ${all.length} ${many}, among them ${sentenceList(all.slice(0, 3))}` : all.length ? ` with the ${all.length > 1 ? many : one} ${sentenceList(all)}` : "";
      const meaning = what || symbol.kind !== "type" ? "" : this.meaningOf(file, symbol);
      return `${tick(name)} is ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}${what}${meaning && `: ${tick(meaning)}`}.`;
    }
    return "";
  }

  /** What a type stands for, where that is short enough for a sentence: `string | URL`. */
  private meaningOf(file: number, symbol: IndexedSymbol): string {
    if (spanOf(symbol) > 4) return "";
    const said = /=\s*([^=;][^;]*?)\s*;?\s*$/.exec(this.project.excerpt(file, symbol.line, symbol.endLine).replace(/\s+/g, " "))?.[1] ?? "";
    return said.length > 80 || /[`{]|\/[/*]/.test(said) ? "" : said;
  }

  /** The names that a type gives to its parts, where they are written `name: type`, one to a line. */
  private fieldsOf(file: number, symbol: IndexedSymbol): string[] {
    const { project } = this;
    if (spanOf(symbol) > LONGEST_TYPE) return [];
    const found = Array.from({ length: Math.max(0, spanOf(symbol) - 1) }, (_, at) => /^(\s*)(?:(?:pub(?:\([^)]*\))?|public|readonly|val|var|let)\s+)*([A-Za-z_$][\w$]*)\??:(?!:)/.exec(project.code(file, symbol.line + 1 + at, symbol.line + 1 + at))).filter((match) => match !== null);
    const depth = Math.min(...found.map(([, indent]) => indent!.length));
    return [...new Set(found.filter(([, indent, name]) => indent!.length === depth && !/^(?:default|case)$/.test(name!)).map(([, , name]) => name!))];
  }

  /** What the lines hand over to, with the line of each. */
  private handsOver(draft: Pick<Draft, "file" | "startLine" | "endLine" | "lead">): string {
    if (!draft.lead) return "";
    const found: Reference[] = [];
    for (const reference of this.project.references(draft.file, draft.lead)) {
      if (reference.how === "uses" || !reference.certain || reference.line < draft.startLine || reference.line > draft.endLine || found.some(({ to }) => sameSymbol(to, reference.to)) || PLAIN_NAMES.test(reference.to.symbol.name)) continue;
      if ((reference.how === "creates" && reference.to.symbol.name === draft.lead.parent) || !(isCallable(reference.to.symbol) || isType(reference.to.symbol))) continue;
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
    draft.closing = this.closing(draft);
    return this.visit(draft);
  }

  private closing(draft: Draft): string[] {
    const { file, lead } = draft;
    return lead ? [draft.kind === "entry" ? "" : this.reliance(file, lead), draft.kind === "entry" ? "" : this.methodsOf(file, lead), this.handsOver(draft)].filter((text) => text && !draft.opening.includes(text)) : [];
  }

  /** Cut a function too long to take in at once to the block that leads on to the next stops, or else to how it begins. */
  private narrow(draft: Draft, next: readonly Draft[]): void {
    const { file, lead } = draft;
    if (!lead || !isCallable(lead) || draft.endLine - draft.startLine < MAX_WHOLE) return;
    const ways = next.map((to) => to.lead ? this.linesTo(draft, { file: to.file, symbol: to.lead }).filter((line) => line >= lead.line && line <= lead.endLine) : []).filter((lines) => lines.length);
    const isIn = ({ startLine, endLine }: { startLine: number; endLine: number }) => ways.filter((lines) => lines.some((line) => line >= startLine && line <= endLine)).length;
    // Of the places where it leads on, the block that leads to most.
    const [first] = ways.flat().map((line) => ({ line, block: this.block(file, line, lead) })).sort((a, b) => isIn(b.block) - isIn(a.block) || a.line - b.line);
    const shown = first?.block ?? { startLine: draft.startLine, endLine: draft.startLine + MAX_EXCERPT_LINES - 1 };
    for (const line of ways.flat()) {
      const [startLine, endLine] = [Math.min(shown.startLine, line), Math.max(shown.endLine, line)];
      if (endLine - startLine < MAX_EXCERPT_LINES) Object.assign(shown, { startLine, endLine });
    }
    // The head of the function belongs to it when it is close enough.
    if (shown.endLine - draft.startLine < MAX_EXCERPT_LINES) shown.startLine = draft.startLine;
    Object.assign(draft, shown);
    draft.opening.push(`${tick(lead.name)} is ${spanOf(lead)} lines long; ${first === undefined ? "this is how it begins" : "these are the ones that lead on"}.`);
    draft.closing = this.closing(draft);
  }

  /** The widest block around a line, going by how far its lines are indented, that is not too long to show. */
  private block(file: number, line: number, within: { line: number; endLine: number }): { startLine: number; endLine: number } {
    const lines = this.project.lines(file);
    const depth = (at: number) => /^\s*/.exec(lines[at - 1]!)![0].replace(/\t/g, "    ").length;
    const isBlank = (at: number) => !lines[at - 1]!.trim();
    const found = { startLine: line, endLine: line };
    for (;;) {
      let from = found.startLine - 1;
      while (from > within.line && (isBlank(from) || depth(from) >= depth(found.startLine))) from -= 1;
      if (from <= within.line) break;
      let to = found.endLine + 1;
      while (to < within.endLine && (isBlank(to) || depth(to) > depth(from))) to += 1;
      if (!/^\s*(?:[)\]}]|(?:end|done|fi|esac)\b)/.test(lines[to - 1]!)) do to -= 1; while (to > found.endLine && isBlank(to));
      if (to - from >= MAX_EXCERPT_LINES) break;
      Object.assign(found, { startLine: from, endLine: to });
    }
    found.endLine = Math.min(within.endLine, Math.max(found.endLine, found.startLine + MIN_SHOWN - 1));
    found.startLine = Math.max(within.line, Math.min(found.startLine, found.endLine - MIN_SHOWN + 1));
    return found;
  }

  /** What one can ask of a type, by the names of its methods. */
  private methodsOf(file: number, symbol: IndexedSymbol): string {
    if (!isType(symbol) || !symbol.doc) return "";
    const names = [...new Set(this.project.symbols(file).filter((member) => member.parent === symbol.name && isCallable(member) && !PLAIN_NAMES.test(member.name) && member.name !== symbol.name && !/^_/.test(member.name)).sort((a, b) => this.project.uses(file, b) - this.project.uses(file, a) || a.line - b.line).map(({ name }) => tick(name)))];
    return names.length > 1 ? `Its methods ${names.length > 4 ? "include" : "are"} ${sentenceList(names.slice(0, 4))}.` : "";
  }

  entryStop(programs: readonly Program[], at: number): Draft {
    const program = programs[at]!;
    const { file, kind, name, reason, line } = program.entry;
    this.program = program;
    const lines = this.project.lines(file);
    const title = kind === "exports" ? `What ${tick(name)} offers its users` : kind === "convention" && /\bcontroller\b/i.test(reason) ? "Where web requests come in" : kind === "convention" && /\bpage\b/.test(reason) ? "Where the page starts running code" : `Where ${tick(name)} starts`;
    // For a library the reason names everything the file offers; any of it may be the best to start with.
    const offered = kind === "exports" ? new Set([...reason.matchAll(/`(?:[^`]*(?:::|\.))?([\w$]+)`/g)].map((match) => match[1]!)) : new Set<string>();
    const named = line === undefined || offered.size > 1 ? undefined : this.project.symbols(file).filter((symbol) => symbol.line === line && symbol.kind !== "heading").sort((a, b) => spanOf(a) - spanOf(b))[0];
    const best = named ?? (lines.length > MAX_EXCERPT_LINES || kind !== "exports" ? this.subject(file, new Set([...offered, "main", "run", "start", "cli", "App", "app"]), undefined, kind === "exports" ? undefined : 1)?.symbol : undefined);
    const handover = named || kind === "exports" ? null : this.handover(file, best);
    const symbol = handover ? undefined : best;
    const range = handover && lines.length > MAX_EXCERPT_LINES ? handover : handover ? this.opening(file) : (symbol ? this.linesOf(file, symbol) : line !== undefined && line > 1 ? { startLine: line, endLine: Math.min(lines.length, line + MAX_EXCERPT_LINES - 1) } : this.opening(file));
    const draft: Draft = { kind: "entry", file, startLine: range.startLine, endLine: range.endLine, ...(symbol ? { lead: symbol } : {}), title, opening: [reason], closing: [] };
    if (programs.length > 1) {
      const others = programs.filter((one) => one !== program).map((one) => one.name);
      // A library is no program: nothing starts when it is taken in.
      const sort = programs.some(({ entry: { kind } }) => kind === "exports") ? "part" : "program";
      draft.opening.push(at ? `This is ${program.name}, ${programs.length > 2 ? "another" : "the other"} ${sort} that much of the code belongs to.` : `Most of the code belongs to ${programs.length === 2 ? "two" : "three"} ${sort}s: ${program.name}, which starts here, and ${sentenceList(others)}.`);
    }
    if (symbol) draft.opening.push(this.about(file, symbol));
    else if (handover) draft.opening.push(`Line ${handover.line} ${handover.isLoading ? "loads" : "hands over to"} ${tick(this.project.file(handover.to).path)}, and the work goes on there.`);
    else {
      const names = [...new Set(this.project.file(file).imports.filter(({ line: from, loose }) => from >= range.startLine && from <= range.endLine && !loose).flatMap(({ names: taken }) => taken ?? []))].filter((one) => !/^_/.test(one));
      if (names.length) draft.opening.push(kind === "exports" ? `It hands on ${sentenceList(names.slice(0, 4).map(tick))}${names.length > 4 ? " among others" : ""} from the files behind it.` : `It brings in ${sentenceList(names.slice(0, 4).map(tick))} from the rest of the project.`);
    }
    draft.opening = draft.opening.filter(Boolean);
    draft.closing = this.closing(draft);
    return this.visit(draft);
  }

  /** The lines outside any function where a script sets the file going that carries most of its program; null when `best`, a function of it, leads there. */
  private handover(file: number, best: IndexedSymbol | undefined): { startLine: number; endLine: number; line: number; to: number; isLoading: boolean } | null {
    const { project, program } = this;
    const lines = project.lines(file);
    const { imports } = project.file(file);
    const [next] = imports.filter(({ to, loose }) => !loose && to !== file && program!.carried.has(to)).sort((a, b) => program!.carried.get(b.to)! - program!.carried.get(a.to)! || a.line - b.line);
    if (!next || (best && this.turnsTo(file, best).files.has(next.to))) return null;
    const functions = project.symbols(file).filter((symbol) => isCallable(symbol) || isType(symbol));
    const isOutside = (line: number) => !functions.some((symbol) => symbol.line <= line && line <= symbol.endLine);
    const loading = new Set(imports.map(({ line }) => line));
    const names = this.taken(file, next.to);
    let line = isOutside(next.line) ? next.line : 0;
    for (let at = lines.length; at > 0; at -= 1) if (!loading.has(at) && isOutside(at) && [...names].some((name) => hasName(project.code(file, at, at), name))) { line = at; break; }
    if (!line) return null;
    const isBlank = (at: number) => !lines[at - 1]?.trim();
    let endLine = line;
    while (endLine < line + 6 && !isBlank(endLine + 1)) endLine += 1;
    // Whole paragraphs before it, as many as leave the lines easy to take in.
    let startLine = line;
    for (let at = line; at > 0 && endLine - at < 28; at -= 1) if (!isBlank(at) && isBlank(at - 1)) startLine = at;
    return { startLine, endLine, line, to: next.to, isLoading: loading.has(line) };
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
    const [, said = "", isVerb] = /^`[^`]*`(?:: (.*)|( .*))$/.exec(aboutSymbol(symbol.name, this.project.purpose(file, symbol) && (symbol.doc ?? "")).replace(/\s*\([^()]*\)/g, "").replace(/[.…]+$/, "")) ?? [];
    const short = headline(said || (isVerb ?? "").trim(), said === "");
    return short && short.split("`").length % 2 === 1 ? `${name}: ${short}` : name;
  }

  /**
   * The spine: the calls made from the start on, and where the code gives no call
   * to follow, the next file on the main path of the project. Stops come in the
   * order a reader would follow the calls.
   */
  follow(start: Draft, program: Program, count: number): Draft[] {
    const { project } = this;
    const { path } = program;
    this.program = program;
    interface Node { draft: Draft; line: number; depth: number; next: Node[] }
    interface Option { node: Node; file: number; symbol: IndexedSymbol; line: number; value: number }
    const root: Node = { draft: start, line: 0, depth: 0, next: [] };
    const nodes = [root];
    // In a program of a file or two the steps that it takes one after the other tell its story. A larger one is understood by following one of them to its end.
    const isRun = program.entry.kind !== "exports" && this.main.length <= FEW_FILES;
    const behind = ({ draft }: Node) => draft.lead ? this.share(draft.file, draft.lead) : 1;
    // In a project of many files a tour that stays in one of them misses the rest, unless that one holds most of the code.
    const crowd = (file: number) => this.main.length < 4 ? 0 : 1.5 * Math.max(0, nodes.filter(({ draft }) => draft.file === file).length - Math.max(2, Math.round((count + 1) * project.file(file).code / Math.max(1, this.code))));
    let ahead = path.slice(1);
    let last = root;
    while (nodes.length <= count) {
      const options: Option[] = nodes.flatMap((node) => {
        const ways = this.onwards(node.draft, behind(node));
        // Of all a function leads to, the way goes on where most of the program is.
        const heaviest = ways.reduce((most, { share }) => Math.max(most, share), behind(node) * MAIN_WAY);
        return ways.flatMap(({ to: { file, symbol }, line, share }) => {
          const { startLine, endLine } = this.linesOf(file, symbol);
          if (this.isSeen(file, startLine, endLine)) return [];
          const value = this.worth(file, symbol, new Set(), new Set([symbol.line]), behind(node)) + (share === heaviest && spanOf(symbol) >= LEAST_WORK ? 4 * this.distance(behind(node)) : 0) + (this.hasSeenFile(file) ? 0 : 3) + (node === nodes.at(-1) ? 2 : 0) + (node === root && isRun ? 3 : -node.next.length) - Math.max(0, node.depth - 2) - crowd(file)
            - (this.isLike(file, symbol, node.next.map(({ draft }) => draft)) ? 6 : 0);
          return value >= 7 ? [{ node, file, symbol, line, value }] : [];
        });
      });
      ahead = ahead.filter((file) => !this.hasSeenFile(file));
      for (const [place, file] of ahead.entries()) {
        // The files that lead here: the latest one on the path, or whichever stop takes something from it.
        const node = [last, ...[...nodes].reverse()].find((one) => this.taken(one.draft.file, file).size > 0 || project.file(one.draft.file).imports.some(({ to }) => to === file));
        const calls = new Set(node ? this.onwards(node.draft, behind(node)).filter(({ to }) => to.file === file).map(({ to }) => to.symbol.line) : []);
        // Behind a file that only hands names on, a library starts over: with what its users take.
        const best = node && this.subject(file, this.taken(node.draft.file, file), calls, node === root && !start.lead && program.entry.kind === "exports" ? undefined : behind(node));
        if (!node || !best) continue;
        if (!calls.has(best.symbol.line) && isCallable(best.symbol)) best.symbol = this.root(file, best.symbol);
        const [line] = this.linesTo(node.draft, { file, symbol: best.symbol });
        // Where a stop names something else of that file, the way there is short.
        const near = line ?? (node.draft.lead ? project.references(node.draft.file, node.draft.lead).find(({ to, certain }) => certain && to.file === file)?.line : undefined);
        options.push({ node, file, symbol: best.symbol, line: near ?? Infinity, value: best.value - (line !== undefined ? 0 : near !== undefined ? 3 : 8) - place });
      }
      const [best] = options.sort((a, b) => b.value - a.value || nodes.indexOf(a.node) - nodes.indexOf(b.node) || a.line - b.line);
      if (!best) break;
      best.symbol = this.whole(best.file, best.symbol);
      const node: Node = { draft: this.draft("spine", best.file, best.symbol, this.stopTitle(best.file, best.symbol), [this.about(best.file, best.symbol)], best.node.draft), line: best.line, depth: best.node.depth + 1, next: [] };
      best.node.next.push(node);
      nodes.push(node);
      if (path.includes(best.file)) last = node;
    }
    for (const { draft, next } of nodes) this.narrow(draft, next.map((node) => node.draft));
    const inOrder = (node: Node): Draft[] => [node.draft, ...[...node.next].sort((a, b) => a.line - b.line).flatMap(inOrder)];
    return inOrder(root).slice(1);
  }

  /** The class a constructor belongs to, when all of it fits into one stop. */
  private whole(file: number, symbol: IndexedSymbol): IndexedSymbol {
    if (!symbol.parent || !(BUILDS.test(symbol.name) || symbol.name === symbol.parent)) return symbol;
    const type = this.project.symbols(file).find((one) => one.name === symbol.parent && isType(one) && one.line <= symbol.line && symbol.endLine <= one.endLine);
    return type && spanOf(type) <= MAX_EXCERPT_LINES && !this.isSeen(file, type.line, type.endLine) ? type : symbol;
  }

  /** Where the way can go on from a stop: to what it calls, and to what is behind the values of its file that it uses. `way` is the part of the program that hangs on the stop. */
  private onwards(draft: Draft, way: number): Array<{ to: Declared; line: number; share: number }> {
    const { project } = this;
    const { file, lead } = draft;
    if (!lead) return [];
    const known = this.ways.get(draft);
    if (known) return known;
    const isOpen = (at: number) => project.isMain(at) && project.lines(at).length > 0;
    const found = project.references(file, lead).filter(({ to, how, certain }) => certain && how !== "uses" && isOpen(to.file)).map(({ to, line }) => ({ to, line }));
    // From a type the way goes on into its methods.
    if (isType(lead)) found.push(...project.symbols(file).filter((member) => member.parent === lead.name && isCallable(member) && member.name !== lead.name).map((symbol) => ({ to: { file, symbol }, line: symbol.line })));
    const held = heldBy(project, file, lead);
    for (const { to, line } of held) if (to.symbol && isCallable(to.symbol) && isOpen(to.file)) found.push({ to: { file: to.file, symbol: to.symbol }, line });
    // Of whole files, the ones that carry most; what to show of them is for this tour to say.
    const carries = (at: number) => (this.program?.carried.get(at) ?? 0) / (this.program ? this.usersWithin(this.program, at) : 1);
    const whole = held.filter(({ to }) => !to.symbol && isOpen(to.file)).sort((a, b) => carries(b.to.file) - carries(a.to.file) || a.to.file - b.to.file).slice(0, 3);
    for (const { to, line } of whole) {
      const best = this.subject(to.file, new Set(), new Set(), way);
      if (best) found.push({ to: { file: to.file, symbol: best.symbol }, line });
    }
    const ways = found.map((one) => ({ ...one, share: this.share(one.to.file, one.to.symbol) }));
    this.ways.set(draft, ways);
    return ways;
  }

  /** The lines where a stop mentions a declaration, or else the first that names a value of its file, or the class, that leads there. */
  private linesTo({ file, lead }: Draft, to: Declared): number[] {
    if (!lead) return [];
    const references = this.project.references(file, lead);
    const direct = references.filter((reference) => sameSymbol(reference.to, to)).map(({ line }) => line);
    if (direct.length) return direct;
    const line = heldBy(this.project, file, lead).find(({ to: held }) => held.file === to.file && (!held.symbol || held.symbol === to.symbol))?.line
      ?? references.find((reference) => to.symbol.parent !== undefined && reference.to.file === to.file && reference.to.symbol.name === to.symbol.parent)?.line;
    return line === undefined ? [] : [line];
  }

  /** What files take from each file of another module, by name, with how many of them do. */
  private takenOutside(): ReadonlyMap<number, ReadonlyMap<string, number>> {
    if (this.outside) return this.outside;
    const { project, main } = this;
    const { files } = project.index;
    const takers = new Map<number, Map<string, Set<number>>>();
    for (const from of main) for (const { to, names } of files[from]!.imports) {
      if (!project.isMain(to)) continue;
      // A page loaded as a whole is taken for what it is mainly there for.
      const [whole] = names?.length ? [] : [this.principal(to)];
      const targets = names?.length ? names.flatMap((name) => project.declaration(to, name) ?? []) : whole ? [{ file: to, symbol: whole }] : [];
      for (const { file, symbol } of targets) {
        if (files[file]!.module === files[from]!.module) continue;
        const taken = takers.get(file) ?? new Map<string, Set<number>>();
        takers.set(file, taken);
        const name = symbol.parent ?? symbol.name;
        const by = taken.get(name) ?? new Set<number>();
        taken.set(name, by.add(from));
      }
    }
    this.outside = new Map([...takers].map(([file, taken]) => [file, new Map([...taken].map(([name, by]) => [name, by.size]))]));
    return this.outside;
  }

  /** The most important places the spine did not pass: first modules not seen yet, then files. */
  keyPlaces(count: number): Draft[] {
    const { project, main } = this;
    const { index } = project;
    const importance = (at: number) => index.files[at]!.rank + 2000 * Math.sqrt(index.files[at]!.code);
    const chosen: Draft[] = [];
    this.program = undefined;
    // Scripts and trials that nothing else builds on can wait.
    const isUsed = new Set([...this.takenOutside().keys()].map((file) => index.files[file]!.module));
    const modules = index.modules.map((module, at) => ({ module, at, weight: main.filter((file) => index.files[file]!.module === at).reduce((sum, file) => sum + importance(file), 0) * (isUsed.has(at) ? 1 : 0.25) }))
      .filter(({ module, at }) => module.kind === "source" && this.isPart(at) && !this.seen.some((draft) => index.files[draft.file]!.module === at)).sort((a, b) => b.weight - a.weight || a.at - b.at);
    for (const { module, at } of modules) {
      if (chosen.length >= count) break;
      const inside = main.filter((file) => index.files[file]!.module === at).sort((a, b) => importance(b) - importance(a) || a - b);
      // A module is best known by what the rest of the project takes from it, or else by what its files are named after.
      const offers = inside.filter((file) => this.takenOutside().has(file));
      const best = [...new Set([...offers.slice(0, 4), ...inside.slice(0, offers.length ? 2 : 4)])].map((file, place) => {
        const found = this.emblem(file);
        return found && { file, ...found, value: found.value - place };
      }).filter((one) => one !== null).sort((a, b) => b.value - a.value || a.file - b.file)[0];
      if (!best) continue;
      const purpose = module.purposeSource === "derived" ? "" : module.purpose;
      const isClear = module.name !== index.repo.name && index.modules.filter(({ name }) => name === module.name).length === 1;
      const place = tick(isClear ? module.name : module.path);
      const title = module.path === "." ? "At the top level" : purpose && purpose.length <= 64 ? `${place}: ${purpose.replace(/\.$/, "").replace(/^[A-Z](?=[a-z]+s?\s)/, (letter) => letter.toLowerCase())}` : `Inside ${place}: ${tick(best.symbol.name)}`;
      chosen.push(this.draft("module", best.file, best.symbol, title, [purpose && title.startsWith("Inside") ? purpose : "", this.about(best.file, best.symbol)]));
    }
    if (chosen.length < count) {
      const files = main.filter((file) => !this.hasSeenFile(file)).sort((a, b) => importance(b) - importance(a) || a - b);
      const rows = new Map<string, Set<number>>();
      const rowsOf = (file: number) => [...this.bases(file)].map((base) => { const key = `${directoryOf(index.files[file]!.path)} ${base}`; return rows.get(key) ?? rows.set(key, new Set()).get(key)!; });
      for (const { file } of [...this.seen, ...chosen]) for (const row of rowsOf(file)) row.add(file);
      for (const file of files.slice(0, 24)) {
        if (chosen.length >= count) break;
        const best = this.emblem(file);
        // After two files of a folder that are built on the same type, a third shows little that is new.
        if (!best || best.value < 8 || rowsOf(file).some((row) => row.size >= 2)) continue;
        for (const row of rowsOf(file)) row.add(file);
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

  /** The one or two functions in which a good part of all the project's decisions are made, when the calls did not lead there. */
  heaviest(): Draft[] {
    const { project, main } = this;
    const all = main.reduce((sum, file) => sum + project.file(file).complexity - 1, 0);
    const found = main.flatMap((file) => project.symbols(file).filter((symbol) => symbol.kind === "function" || symbol.kind === "method").map((symbol) => ({ file, symbol, count: branchesIn(project.code(file, symbol.line, symbol.endLine), project.file(file).language) })))
      .filter(({ count }) => count >= HEAVY_BRANCHES && count >= all * HEAVY_SHARE).sort((a, b) => b.count - a.count || a.file - b.file || a.symbol.line - b.symbol.line);
    return found.flatMap(({ file, symbol, count }, place) => {
      if (spanOf(symbol) > HEAVY_LINES || this.isSeen(file, symbol.line, symbol.endLine)) return [];
      const draft = this.draft("module", file, symbol, this.stopTitle(file, symbol), [this.about(file, symbol), `Of all the places where this code decides between ways to go on, about one in ${Math.max(2, Math.round(all / count))} is in here.${place ? "" : " No other function has as many."}`]);
      this.narrow(draft, []);
      return [draft];
    }).slice(0, MOST_HEAVY);
  }

  private isLog(file: number): boolean { return LOGGING.test(stemOf(this.project.file(file).path)); }

  /** Lines of program in a file; a style sheet has none. */
  private weight(file: number): number { const { language, code } = this.project.file(file); return PROGRAMMING_LANGUAGES.has(language ?? "") ? code : 0; }

  /** Whether a module is a part of the project to know about, and not a script or two that lie beside it. */
  private isPart(module: number): boolean {
    const code = this.main.reduce((sum, at) => sum + (this.project.file(at).module === module ? this.weight(at) : 0), 0);
    return code >= PART_LINES || code >= this.code * PART_SHARE;
  }

  /** The names the rest of the project takes from a file. What only a test takes is a helper, and a file loaded as a whole is taken for what it is mainly there for. */
  private wantedBy(file: number): Set<string> {
    const lead = this.principal(file)?.name;
    return new Set(this.project.users(file).filter(({ from }) => this.project.isMain(from)).flatMap(({ names }) => names.length ? names : lead ? [lead] : []));
  }

  /** The best of a file to stand for it: what others take from it before anything else. */
  private emblem(file: number): { symbol: IndexedSymbol; value: number } | null {
    const outside = this.takenOutside().get(file);
    const wanted = outside ? new Set(outside.keys()) : this.wantedBy(file);
    const lead = this.principal(file);
    return this.subject(file, wanted, undefined, undefined, (symbol) => {
      if (spanOf(symbol) < LEAST_WORK || PLAIN_NAMES.test(symbol.name)) return -6;
      const name = symbol.parent ?? symbol.name;
      return (symbol === lead ? 2 : 0) + (!wanted.size ? 0 : wanted.has(name) ? Math.min(4, outside?.get(name) ?? 0) : -6);
    });
  }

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
      const title = `${tick(spokenName(project.file(file).path))}: shared by ${users.length} files`;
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
    const registry = count > 0 ? this.registry() ?? this.row() : null;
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
        // Nobody adds an interface beside three others: it says what the files of a row have to keep to.
        const near = [...new Set(all)].filter((to) => this.principal(to)?.kind !== "interface" && new Set(project.users(to).filter(({ from }) => isIn.has(from) && directoryOf(index.files[from]!.path) !== directoryOf(index.files[to]!.path) || from === file).map(({ from }) => from)).size <= 2);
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
    const siblings = best.members.slice(0, 3).map((member) => tick(spokenName(index.files[member]!.path)));
    const folder = best.directory || ".";
    return {
      kind: "change", file: best.file, ...range, ...(holder ? { lead: holder } : {}), title: `Where you would add to ${best.directory ? tick(best.directory) : "the project"}`,
      opening: [
        `${best.members.length > 3 ? `${siblings.join(", ")} and ${best.members.length - 3} more files` : sentenceList(siblings)} in ${best.directory ? tick(folder) : "the top level"} are built alike: ${best.common}.`,
        `To add another, write a file beside them and name it here, as these lines do for ${sentenceList(shown.slice(0, 2).map(tick))}.`,
        `${tick(spokenName(index.files[shortest]!.path))} is the shortest one to learn from.`,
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
      for (const base of this.bases(file)) features.add(`base ${base}`);
      for (const symbol of project.symbols(file)) {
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

  /** The names of what the classes in a file are built on. */
  private bases(file: number): Set<string> {
    const { project } = this;
    const { language } = project.file(file);
    const found = new Set<string>();
    for (const symbol of project.symbols(file)) {
      if (symbol.kind === "class" || symbol.kind === "struct") {
        const head = project.code(file, symbol.line, Math.min(symbol.endLine, symbol.line + 3)).split("{")[0]!;
        for (const [name] of head.slice(head.indexOf(symbol.name) + symbol.name.length).matchAll(/(?<![\w$.])[A-Z]\w+/g)) if (name !== symbol.name && !/^(?:Object|Exception|Error|Override|T|String|Self|Any|ABC|Generic|Serializable|Sendable)$/.test(name)) found.add(name);
      }
      if (language === "rust") for (const [, name] of project.code(file, symbol.line, symbol.line).matchAll(/\bimpl(?:<[^>]*>)?\s+([A-Z]\w+)\s+for\b/g)) found.add(name!);
    }
    return found;
  }

  /** A row of files in one folder that are built on the same type, where no file names them all: a new one only has to be written beside them. */
  private row(): Draft | null {
    const { project } = this;
    const { index } = project;
    const rows = new Map<string, { directory: string; base: string; members: number[] }>();
    for (const file of this.main) {
      const { path } = index.files[file]!;
      if (isHelperPath(path) || !project.lines(file).length) continue;
      for (const base of this.bases(file)) {
        const directory = directoryOf(path);
        const key = `${directory} ${base}`;
        const row = rows.get(key);
        if (row) row.members.push(file); else rows.set(key, { directory, base, members: [file] });
      }
    }
    const isType = ({ kind, parent }: IndexedSymbol) => !parent && /^(?:class|struct|interface|trait)$/.test(kind);
    for (const { directory, base, members } of [...rows.values()].filter((row) => row.members.length >= 4).sort((a, b) => b.members.length - a.members.length || compareText(a.directory, b.directory) || compareText(a.base, b.base))) {
      const home = index.files.findIndex(({ symbols }) => symbols.some((symbol) => symbol.name === base && isType(symbol)));
      if (home < 0) continue;
      const [shortest] = members.flatMap((file) => {
        const lead = this.principal(file);
        if (!lead || !isType(lead) || index.files[file]!.code < 8) return [];
        const { startLine, endLine } = this.linesOf(file, lead);
        return lead.name === base || this.isSeen(file, startLine, endLine) ? [] : [{ file, lead, startLine, endLine }];
      }).sort((a, b) => index.files[a.file]!.code - index.files[b.file]!.code || a.file - b.file);
      if (!shortest) continue;
      const others = members.filter((file) => file !== shortest.file).slice(0, 2).map((file) => tick(spokenName(index.files[file]!.path)));
      const line = index.files[home]!.symbols.find((symbol) => symbol.name === base && isType(symbol))!.line;
      const { file, lead, startLine, endLine } = shortest;
      return {
        kind: "change", file, startLine, endLine, lead, title: `Where you would add to ${directory ? tick(directory) : "the project"}`,
        opening: [
          `${tick(spokenName(index.files[file]!.path))}, ${others.join(", ")} and ${members.length - 3 > 1 ? `${members.length - 3} more files` : "another file"} in ${directory ? tick(directory) : "the top level"} are built alike: each builds on ${tick(base)}.`,
          `What they share is on line ${line} of ${tick(index.files[home]!.path)}.`,
          "To add another, write a file beside them. This is the shortest one to learn from.",
        ],
        closing: [],
      };
    }
    return null;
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
    const own = this.main.filter((file) => !isHelperPath(index.files[file]!.path));
    const [best] = (own.length ? own : this.main).flatMap((file) => project.lines(file).length ? project.symbols(file).filter((symbol) => isCallable(symbol) && !symbol.parent && spanOf(symbol) >= 3 && spanOf(symbol) <= 80).map((symbol) => ({ file, symbol, uses: project.uses(file, symbol) })) : [])
      .map((one) => ({ ...one, callers: one.uses >= 2 ? [] : this.callersOf(one.file, one.symbol) }))
      .filter(({ uses, callers }) => uses >= 2 || callers.length >= 3)
      .map((one) => ({ ...one, value: Math.min(12, one.uses || one.callers.length / 4) * Math.min(1, spanOf(one.symbol) / 8) }))
      .sort((a, b) => b.value - a.value || b.uses - a.uses || b.callers.length - a.callers.length || a.file - b.file || a.symbol.line - b.symbol.line)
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
    const behind = draft.kind === "orientation" ? [] : draft.kind === "layout" || draft.kind === "entry" ? earlier.filter(({ kind }) => kind === "orientation" || kind === "layout").slice(-1) : origin ? [origin] : first && first !== draft && earlier.includes(first) ? [first] : earlier.slice(-1);
    const arrival = origin && /^(?:spine|module|cross-cutting)$/.test(draft.kind) ? arrivalSentence(project, origin, draft) : "";
    const inside = project.symbols(draft.file).filter((symbol) => symbol.line >= startLine && symbol.line <= endLine && symbol !== draft.lead).sort((a, b) => a.line - b.line);
    const nearest = links[at]!.sort((a, b) => Number(b.to.from === draft) - Number(a.to.from === draft) || a.distance - b.distance || drafts.indexOf(a.to) - drafts.indexOf(b.to));
    // An import of the file as a whole is worth following only when the lines shown lead nowhere.
    const next = nearest.filter(({ to, distance, isFile }, place) => (to.from === draft || distance < 3 || (place === 0 && draft.kind !== "change")) && !nearest.slice(0, place).some((other) => other.via === nearest[place]!.via || (isFile && other.to.file === to.file))).slice(0, 4).sort((a, b) => drafts.indexOf(a.to) - drafts.indexOf(b.to));
    const said = [...draft.opening, ...(arrival ? [arrival] : []), ...(draft.program ? [draft.program] : []), ...draft.closing];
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
  // A README that is only a title: there is nothing to say about it that its line does not say.
  if (!code || project.file(file).category === "docs") return `This is where ${tick(path)} begins.`;
  return `${tick(path)} has ${plural(code, "line")} of code, and these are the ones to start with.`;
}

interface Link {
  via: string;
  line?: number;
  /** 0 when the shown lines make the connection, more when it is less direct. */
  distance: number;
  /** Set when all that is known is that one file imports the other. */
  isFile?: true;
  /** What the code of one stop does with the declaration the other is about. */
  how?: Reference["how"];
}

/** The connection the code makes from one stop to another, if any. */
function relation(project: Project, from: Draft, to: Draft): Link | null {
  const { index } = project;
  if (from.kind === "orientation") return null;
  if (from.kind === "layout") {
    if (to.kind !== "entry") return null;
    const { path } = index.files[to.file]!;
    const base = baseName(path);
    const settings = index.files[from.file]!.path;
    const folder = directoryOf(settings);
    const inside = folder && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path;
    const named = new RegExp(`(?<![\\w./-])(?:\\./)?${inside.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-]|\\.\\w)`);
    const isDeclared = index.entryPoints.some(({ file, kind }) => file === to.file && kind !== "main-function" && kind !== "convention");
    const itself = project.lines(from.file).findIndex((line) => named.test(line) && !/^\s*(?:#|\/\/)/.test(line));
    const at = itself >= 0 || !isDeclared ? itself : project.lines(from.file).findIndex((line) => (line.includes(base) || line.includes(`${stemOf(base)}.`)) && /["'=]/.test(line) && !/^\s*"[^":]*",?\s*$/.test(line));
    if (at >= 0) return { via: `leads to ${tick(path)}`, line: at + 1, distance: 0 };
    // Cargo knows where to look, so that nobody has to write it down. Any other file that is not named may have nothing to do with this one.
    return baseName(settings) === "Cargo.toml" && /^src\/(?:main\.rs|lib\.rs|bin\/(?:[^/]+\.rs|[^/]+\/main\.rs))$/.test(inside) ? { via: `is built by Cargo from ${tick(path)}`, distance: 3 } : null;
  }
  if (to.kind === "tests") return index.files[to.file]!.covers?.includes(from.file) && to.from === from ? { via: `is tested in ${tick(index.files[to.file]!.path)}`, distance: 2 } : null;
  if (from.kind === "tests") return null;
  const isShown = (line: number) => line >= from.startLine && line <= from.endLine;
  const target = to.lead;
  if (from.lead && target) {
    if (isType(from.lead) && from.file === to.file && target.parent === from.lead.name && isCallable(target)) return { via: `has the method ${tick(target.name)}`, line: target.line, distance: 0 };
    const direct = project.references(from.file, from.lead).filter((reference) => sameSymbol(reference.to, { file: to.file, symbol: target }));
    const best = direct.find(({ line, how }) => isShown(line) && how !== "uses") ?? direct.find(({ line }) => isShown(line)) ?? direct[0];
    if (best) return { via: doing(best, tick(target.name)), line: best.line, distance: isShown(best.line) ? 0 : 1, how: best.how };
    const near = project.references(from.file, from.lead).find((reference) => reference.to.file === to.file && (reference.to.symbol.parent === target.name || reference.to.symbol.name === target.parent));
    if (near) return { via: doing(near, tick(near.to.symbol.name)), line: near.line, distance: isShown(near.line) ? 1 : 2 };
  }
  if (from.lead && target && isType(from.lead) && project.implementers(from.file, from.lead).some((one) => sameSymbol(one, { file: to.file, symbol: target }))) return { via: `is implemented by ${tick(fullName(target, index.files[to.file]!.language))}`, line: from.lead.line, distance: 1 };
  const held = from.lead ? heldBy(project, from.file, from.lead).find(({ to: { file, symbol } }) => file === to.file && (symbol ? target !== undefined && sameSymbol({ file, symbol }, { file, symbol: target }) : true)) : undefined;
  if (held) return { via: `reaches ${tick(held.to.symbol ? fullName(held.to.symbol, index.files[to.file]!.language) : index.files[to.file]!.path)} through ${tick(fullName(held.by.symbol, index.files[held.by.file]!.language))}`, line: held.line, distance: isShown(held.line) ? 1 : 2 };
  if (from.file === to.file) return null;
  const edge = index.files[from.file]!.imports.find((one) => one.to === to.file && !one.loose);
  if (!edge) return null;
  return { via: edge.names?.length ? `takes ${sentenceList(edge.names.slice(0, 3).map(tick))} from ${tick(index.files[to.file]!.path)}` : `loads ${tick(index.files[to.file]!.path)}`, line: edge.line, distance: isShown(edge.line) ? 1 : 3, isFile: true };
}

/** "`main` calls it on line 10 of `src/cli.ts`." */
function arrivalSentence(project: Project, origin: Draft, draft: Draft): string {
  const link = relation(project, origin, draft);
  if (!link || !draft.lead || link.line === undefined || origin.kind === "layout") return "";
  const { path } = project.file(origin.file);
  const isOwnFile = origin.file === draft.file;
  if (link.via.startsWith("has the method")) return `It is one of the methods of ${tick(origin.lead!.name)}.`;
  if (link.via.startsWith("is implemented by")) return `It keeps the promise that ${tick(origin.lead!.name)} makes on line ${link.line}${isOwnFile ? "" : ` of ${tick(path)}`}.`;
  if (link.isFile) return `${tick(path)} ${link.via.replace(/ from `[^`]*`$/, " from this file").replace(/^loads `[^`]*`$/, "loads this file")} on line ${link.line}.`;
  const who = origin.lead ? tick(fullName(origin.lead, project.file(origin.file).language)) : tick(path);
  const where = isOwnFile ? `line ${link.line}` : `line ${link.line} of ${tick(path)}`;
  // "It" is only clear where the title has just named the declaration.
  if (link.how && !draft.title.includes(tick(fullName(draft.lead, project.file(draft.file).language)))) return `${who} ${link.via} on ${where}.`;
  return link.how ? `${who} ${doingIt({ how: link.how })} on ${where}.` : `${who} ${link.via.startsWith("reaches") ? link.via.replace(/^reaches `[^`]*`/, "reaches this") : link.via} on ${where}.`;
}
