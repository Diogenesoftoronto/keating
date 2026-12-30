/** Finds where a program starts, or what a library hands its users, from manifests, main functions and conventions. */
import { baseName, directoryOf, isHelperPath, unreadLanguage } from "./classify.js";
import { distancesFrom, type Graph } from "./graph.js";
import { compareText } from "./hash.js";
import type { LinkFile, Links } from "./link.js";
import type { DeclaredEntry, Manifest } from "./manifest.js";
import { commandsOf, plainName, talkOf, type Talk } from "./readme.js";
import type { Resolver } from "./resolve.js";
import type { EntryPoint, EntryPointKind } from "./types.js";

export interface EntryInput {
  files: readonly LinkFile[];
  graph: Graph;
  reaches: Links["reaches"];
  resolver: Resolver;
  manifests: readonly Manifest[];
  repoName: string;
  /** Text of the README, or "" when there is none. */
  readme: string;
}

export const MAX_ENTRIES = 40;
/** Tests and examples looked through for what they call of a C library. */
const MOST_CALLERS = 300;
/** How sure each kind of evidence is to be where a reader should start. */
const BASE: Readonly<Record<EntryPointKind, number>> = { bin: 44, "main-function": 40, exports: 38, convention: 26, script: 12 };

const stem = (path: string) => baseName(path).replace(/\.[^.]+$/, "");
/** Classes and files a web framework calls by itself, so that no import leads to them. */
const CALLED_BY_FRAMEWORK: ReadonlyArray<readonly [languages: string, path: RegExp, code: RegExp, reason: string]> = [
  ["java kotlin", /./, /@(?:Rest)?Controller\b/, "Spring calls the methods of this controller when a web request comes in."],
  ["csharp", /./, /\[ApiController\]|:\s*Controller(?:Base)?\b/, "ASP.NET calls the methods of this controller when a web request comes in."],
  ["typescript", /\.controller\.ts$/, /@Controller\b/, "Nest calls the methods of this controller when a web request comes in."],
  ["python", /(?:^|\/)urls\.py$/, /./, "Django looks here to decide which view answers a web address."],
  ["ruby", /(?:^|\/)config\/routes\.rb$/, /./, "Rails looks here to decide which controller answers a web address."],
  ["php", /(?:^|\/)routes\/(?:web|api)\.php$/, /./, "Laravel looks here to decide which controller answers a web address."],
];

const isHeader = (path: string) => /\.(?:h|hh|hpp|hxx)$/i.test(path);
/** Places for tools and starting points beside the project, and for what it no longer uses. */
const BESIDE = /^(?:misc|utils?|extras?|contrib|projects|templates?)\/|(?:^|\/)(?:deprecated|obsolete|legacy|attic|archived?|old|unused)\//i;
/** Scripts that prepare, build or test the project. A README tells to run them too, and nothing of the project happens in them. */
const PREPARES = /^(?:un)?(?:install|set_?up|bootstrap|autogen|configure|build|make|compile|update|upgrade|tests?|run[_-]?tests?|lint|format|deploy|release|publish|download|gradlew|mvnw)(?:[_.-]|$)/i;

/** Commands that a README runs from the reader's own computer, and that a project may keep a file with the same name for. */
const COMMON_TOOL = /^(?:pip|python|ruby|node|npm|npx|yarn|git|open|test|make|curl|wget|bash|sh|zsh|sudo|cd|ls|cat|echo|export|source|docker|brew|apt|which|env)[\d.]*$/;

const sentence = (items: readonly string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;

/** The line of the function or class an entry names. */
function lineOf({ analysis }: LinkFile, name: string | undefined): number | undefined {
  return name === undefined ? undefined : analysis.facts.symbols.find((symbol) => symbol.name === name && !symbol.parent)?.line;
}

/** Best first; at most 40, one per file. */
export function findEntryPoints({ files, graph, reaches, resolver, manifests, repoName, readme }: EntryInput): EntryPoint[] {
  const talk = talkOf(readme);
  const isItsName = (name: string) => plainName(name) === plainName(repoName);
  const position = new Map(files.map(({ path }, at) => [path, at]));
  const found: EntryPoint[] = [];
  const hasOther = files.some(({ path, category, isExample }) => category === "source" && !isExample && !path.startsWith("site/"));
  const add = (path: string | null | undefined, kind: EntryPointKind, name: string, reason: string, line?: number) => {
    const file = path ? position.get(path) : undefined;
    if (file === undefined || !["source", "test", "build", "config"].includes(files[file]!.category)) return;
    if (files[file]!.category !== "source" && kind !== "bin") return;
    // Scripts of a documentation site show nothing about the project.
    if (files[file]!.isExample ? /^(?:docs?|website)\//.test(path!) : /^site\//.test(path!) && hasOther) return;
    const start = line ?? (isHeader(path!) ? undefined : files[file]!.analysis.facts.mainLine);
    found.push({ file, kind, name: name.slice(0, 200) || stem(path!), reason: reason.slice(0, 400), ...(start ? { line: start } : {}) });
  };

  /** Files of packages that are never published, which only the project itself uses. */
  const kept = new Set<number>();
  for (const manifest of manifests) {
    // What a package made for a test declares is part of the test.
    if (files[position.get(manifest.path) ?? -1]?.category === "test") continue;
    for (const entry of manifest.entries) declared(manifest, entry);
    if (manifest.kind !== "npm" || !manifest.name) continue;
    const main = resolver.packageFile(manifest);
    if (manifest.isPrivate && main && position.has(main)) kept.add(position.get(main)!);
    if (manifest.exports !== undefined || manifest.entries.some(({ kind }) => kind === "exports") || (!manifest.isPrivate && !manifest.entries.length)) add(main, "exports", manifest.name, `Programs that depend on ${code(manifest.name)} import this file.`);
    else if (!manifest.entries.some(({ kind }) => kind === "bin")) add(main, "convention", manifest.name, `The ${code(manifest.name)} app is put together in this file.`);
  }

  function declared(manifest: Manifest, { kind, name, target, symbol }: DeclaredEntry): void {
    const from = baseName(manifest.path);
    if (manifest.kind === "python") {
      const { matches } = resolver.resolve(`${manifest.dir ? `${manifest.dir}/` : ""}${from}`, "python", { specifier: target, line: 1, form: "module", names: symbol ? [{ name: symbol, local: symbol }] : [] });
      const file = matches[0] && position.get(matches[0].path);
      if (file !== undefined) add(matches[0]!.path, kind, name, `${code(from)} declares the ${code(name)} command, which calls ${code(symbol ?? target)}.`, lineOf(files[file]!, symbol));
      return;
    }
    const path = resolver.declaredFile(manifest, target) ?? (position.has(target) ? target : null);
    // A declaration file tells a type checker what the real file offers. Nothing runs it, unless the package has only types to give.
    if (kind === "exports" && path && /\.d\.[cm]?ts$/.test(path) && path !== resolver.packageFile(manifest)) return;
    if (kind === "bin") add(path, kind, name, `${code(from)} declares the ${code(name)} command.`);
    else if (kind === "exports") add(path, kind, name, `Programs that depend on ${code(name)} import this file.`);
    else if (kind === "main-function") add(path, kind, name, `Electron starts the ${code(name)} app with this file.`);
    else add(path, kind, name, `${code(from)} runs this file with its ${code(name)} script.`);
  }

  const libraries = new Set<string>();
  for (const { path, category, analysis, isExample } of files) {
    const { facts, language } = analysis;
    if (language === "html") for (const fact of facts.imports) add(resolver.resolve(path, language, fact).matches[0]?.path, "convention", baseName(path), `The page ${code(path)} loads this script.`);
    if (category !== "source") continue;
    const file = baseName(path);
    const name = stem(path);
    const called = CALLED_BY_FRAMEWORK.find(([languages, where, what]) => languages.split(" ").includes(language ?? "") && where.test(path) && what.test(analysis.masked));
    if (called) add(path, "convention", name, called[3], facts.symbols.find(({ kind }) => kind === "class")?.line);
    const directory = baseName(directoryOf(path));

    // One in a header is there to try the header out, and compiled only when somebody asks for it.
    if (facts.mainLine && !isHeader(path)) {
      if (language === "go") {
        const module = manifests.find((manifest) => manifest.kind === "go" && manifest.dir === directoryOf(path));
        const program = directory && directory !== "cmd" ? directory : module?.name?.split("/").filter((part) => !/^v\d+$/.test(part)).pop() ?? repoName;
        add(path, "main-function", program, `${code("func main")} starts the ${code(program)} program here.`, facts.mainLine);
      } else if (language === "rust") {
        const manifest = manifests.filter((one) => one.kind === "cargo" && (!one.dir || path.startsWith(`${one.dir}/`))).sort((a, b) => b.dir.length - a.dir.length)[0];
        const program = name === "main" ? /\/src\/bin\/|\/examples\//.test(`/${path}`) ? directory : manifest?.name ?? repoName : name;
        // Anywhere else Cargo builds a file only when the manifest names it, and then it is an entry already.
        const isBuilt = !manifest || /^(?:src\/main\.rs|(?:src\/bin|examples)\/(?:[^/]+\.rs|[^/]+\/main\.rs))$/.test(manifest.dir ? path.slice(manifest.dir.length + 1) : path);
        if (name !== "build" && isBuilt) add(path, "main-function", program, `${code("fn main")} starts the ${code(program)} program here.`, facts.mainLine);
      } else if (language === "python" || language === "ruby" || language === "javascript" || language === "typescript") {
        add(path, "main-function", name, "Running this file directly starts the program.", facts.mainLine);
      } else {
        // `redis-server`, as people call it, is built from `server.c`.
        const spoken = `${repoName}-${name}`;
        const isSpoken = new RegExp(`(?<![\\w-])${spoken.replace(/[^\w]/g, "\\$&")}(?![\\w-])`, "i").test(talk.code);
        add(path, "main-function", name === "main" || name === "Main" || name === "Program" ? (directory && directory !== "src" ? directory : repoName) : isSpoken ? spoken : name, `${code("main")} starts the program here.`, facts.mainLine);
      }
      continue;
    }

    if (language === "python") {
      if (file === "__main__.py") add(path, "convention", directory || repoName, `${code(`python -m ${directory || repoName}`)} runs this file.`);
      else if (file === "manage.py") add(path, "convention", "manage.py", "Django runs every management command through this file.");
      else if (/^(?:wsgi|asgi)\.py$/.test(file)) add(path, "convention", name, "Web servers load the application from this file.");
      else if (/^(?:app|application|main|server|run)\.py$/.test(file) && !directoryOf(directoryOf(path)) && !files.some((other) => other.path === `${directoryOf(path)}/__init__.py`)) add(path, "convention", name, `By convention, ${code(file)} is where a Python application is put together.`);
    } else if (language === "rust" && file === "lib.rs") {
      const manifest = manifests.find((one) => one.kind === "cargo" && (one.dir ? `${one.dir}/src/lib.rs` : "src/lib.rs") === path);
      const crate = manifest?.name ?? repoName;
      add(path, "exports", crate, `Programs that depend on the ${code(crate)} crate see what this file makes public.`);
    } else if (language === "ruby") {
      if (file === "config.ru") add(path, "convention", "rackup", "Ruby web servers start the application from this file.");
      else if (/(?:^|\/)(?:bin|exe)\/[^/]+$/.test(path)) add(path, "bin", name, `This file is the ${code(name)} command.`);
    } else if (language === "php") {
      if (file === "index.php" && /^(?:public|web|www|html)?$/.test(directory)) add(path, "convention", "index.php", "The web server sends every request to this file.");
    } else if (language === "shell") {
      const isCommand = /(?:^|\/)s?bin\/[^/]+$/.test(path) || (isItsName(name) && (!/\.\w+$/.test(file) || /(?:^|\/)libexec\/[^/]+$/.test(path)));
      if (/(?:^|\/)[\w.-]*completions?[\w.-]*(?:\/|$)/i.test(path)) continue;
      if (isCommand) add(path, "bin", name, `This file is the ${code(name)} command.`);
      else if (isItsName(name) || isItsName(file)) add(path, "bin", name, "The script named after the project is where it starts.");
      else if (path.split("/").length < 3 && !COMMON_TOOL.test(name) && !/\.\w+$/.test(file) && new RegExp(`^\\s*(?:[$%>#]\\s+)?${name.replace(/[^\w]/g, "\\$&")}(?=\\s|$)`, "m").test(talk.code)) add(path, "bin", name, `The README runs this file as the ${code(name)} command.`);
      else if (/^(?:install|setup|bootstrap|entrypoint|docker-entrypoint)(?:\.sh|\.bash)?$/.test(file)) add(path, "convention", name, `${code(file)} is run by hand or by a container to set things up.`);
    } else if (language === "swift" && file === "main.swift") add(path, "main-function", directory || repoName, "Swift runs this file from top to bottom when the program starts.");
    else if (language === "c" || language === "cpp") {
      // The public headers are what a C library hands out.
      const root = /^(?:.*\/)?include\//.exec(path)?.[0];
      if (root && !isExample && !BESIDE.test(path) && isHeader(path)) libraries.add(path);
    } else if (language === "typescript" || language === "javascript") {
      if (/(?:^|\/)(?:pages\/_app|app\/layout|src\/routes\/\+layout|app\/root|src\/hooks\.server)\.[cm]?[jt]sx?$/.test(path)) add(path, "convention", name, "The web framework wraps every page in this file.");
    }
  }

  // What the README runs by its path is a program, whether or not something in the file says so.
  const commands = commandsOf(talk);
  for (const [path, { line }] of commands) if (!PREPARES.test(baseName(path))) add(path, "main-function", stem(path), `The README runs this file with ${code(line)}.`);
  const uses = (file: number) => commands.get(files[file]!.path)?.count ?? 0;

  const lines = (languages: readonly string[]) => files.reduce((sum, { category, analysis }) => sum + (category === "source" && (!languages.length || languages.includes(analysis.language ?? "")) ? analysis.code : 0), 0);
  const programs = found.filter(({ file, kind }) => (kind === "bin" || kind === "main-function") && !files[file]!.isExample);
  const hasOwnProgram = programs.some(({ name }) => isItsName(name));
  // Without a folder for them, the header named after the project is the public one. A project with programs is a library too when its examples and tests are written against that header.
  if (!libraries.size && !hasOwnProgram) files.forEach(({ path, category, isExample }, at) => {
    if (category !== "source" || isExample || BESIDE.test(path) || !isHeader(path) || !isItsName(stem(path))) return;
    if (!programs.length || graph.filter((edges, from) => (files[from]!.category === "test" || files[from]!.isExample) && edges.some(({ to }) => to === at)).length > 1) libraries.add(path);
  });
  // A shelf of small libraries has a header for each of them at the top, and a README that lists them.
  if (!libraries.size && !hasOwnProgram) {
    const shelf = files.filter(({ path, category, isExample }) => category === "source" && !isExample && isHeader(path) && !path.includes("/") && readme.includes(baseName(path)));
    if (shelf.length > 2) for (const { path } of shelf) { libraries.add(path); add(path, "exports", path, `Programs that use this library write ${code(`#include "${path}"`)}.`); }
  }
  const headers = lines(["c", "cpp"]) * 2 > lines([]) ? [...libraries].map((path) => position.get(path)!) : [];
  if (headers.length) {
    const using = new Map(headers.map((at) => [at, 0]));
    graph.forEach((edges, from) => { if (files[from]!.category === "test" || files[from]!.isExample) for (const { to } of edges) if (using.has(to)) using.set(to, using.get(to)! + 1); });
    const [first] = headers.sort((a, b) => using.get(b)! - using.get(a)! || graph[b]!.length - graph[a]!.length || a - b);
    const { path } = files[first!]!;
    const written = path.replace(/^(?:.*\/)?include\//, "");
    add(path, "exports", written, `Programs that use this library write ${code(`#include "${written}"`)}.`);
    // A header only declares. The file with the bodies of what it declares is where its work is done, and first the one that everybody who tries the library out calls something of.
    const calls = files.filter(({ category, isExample, analysis }) => (category === "test" || isExample) && analysis.masked).slice(0, MOST_CALLERS).map(({ analysis }) => new Set(analysis.masked.match(/[A-Za-z_]\w{2,}/g)));
    const callers = (name: string) => calls.filter((words) => words.has(name)).length;
    const offered = new Set(files[first!]!.analysis.facts.symbols.filter(({ kind }) => kind === "function" || kind === "class").map((symbol) => symbol.name));
    // What stands before the name of a body is its class or its namespace. A header declares the functions of a namespace by their bare names.
    const types = new Set(files.flatMap(({ analysis }) => analysis.facts.symbols.filter(({ kind }) => kind === "class" || kind === "struct").map((symbol) => symbol.name)));
    const bodies = files.map(({ path: other, category, analysis }, at) => {
      const own = category === "source" && !BESIDE.test(other) && /\.(?:c|cc|cpp|cxx|m|mm)$/i.test(other) ? analysis.facts.symbols.filter((symbol) => symbol.kind !== "class" && symbol.exported && offered.has(symbol.parent && types.has(symbol.parent) ? symbol.parent : symbol.name)) : [];
      const called = own.map((symbol) => ({ symbol, by: callers(symbol.name) })).sort((a, b) => b.by - a.by || a.symbol.line - b.symbol.line);
      // One line that says "not here" is no body, and a system without a feature has a file full of them.
      const written = called.filter(({ symbol: { line, endLine } }) => endLine - line > 5);
      return { at, own: called.map(({ symbol }) => symbol), written: written.length, called: written.reduce((sum, { by }) => sum + by, 0) };
    }).filter(({ own }) => own.length).sort((a, b) => Number(isStandIn(files[a.at]!.path)) - Number(isStandIn(files[b.at]!.path)) || b.called - a.called || b.written - a.written || b.own.length - a.own.length || graph[b.at]!.length - graph[a.at]!.length || a.at - b.at)[0];
    if (bodies) add(files[bodies.at]!.path, "exports", written, `${sentence(bodies.own.slice(0, 3).map((symbol) => code(symbol.parent ? `${symbol.parent}::${symbol.name}` : symbol.name)))}, which ${code(written)} declares, ${bodies.own.length === 1 ? "is" : "are"} written here.`, bodies.own[0]!.line);
    // Declarations behind a macro cannot be read. The file of the same name holds what they declare.
    else add(files.find(({ path: other, category }) => category === "source" && !BESIDE.test(other) && /\.(?:c|cc|cpp|cxx|m|mm)$/i.test(other) && stem(other) === stem(path))?.path, "exports", written, `What ${code(written)} declares is written here.`);
  }

  // A library in Python, Go, Ruby or Java need not say anywhere which file its users meet first.
  if (!found.some(({ file, kind }) => !files[file]!.isExample && kind !== "script")) {
    const languages = files.flatMap(({ category, analysis }) => category === "source" && analysis.language ? [{ language: analysis.language, lines: analysis.lines }] : []);
    // Where Keating cannot take the project's own language apart, the file it can is some helper.
    const top = libraryFile(files, graph, manifests) ?? (unreadLanguage(languages) ? null : likelyFile(files, graph, repoName, talk));
    if (top) add(files[top.file]!.path, "exports", top.name, top.reason, top.line);
  } else if (!found.some(({ kind }) => kind === "exports")) {
    const top = libraryFile(files, graph, manifests);
    if (top) add(files[top.file]!.path, "exports", top.name, top.reason, top.line);
  }

  const users = files.map(({ category, analysis, isExample }, at) => analysis.masked && (category === "test" || isExample) ? at : -1).filter((at) => at >= 0);
  const sources = Math.max(1, files.filter(({ category, isExample }) => category === "source" && !isExample).length);
  // Of several programs a README shows the one that matters most at work again and again, and names the one to start with before the tools beside it.
  const [foremost] = found.filter(({ file, kind }) => (kind === "bin" || kind === "main-function") && !files[file]!.isExample).flatMap(({ file, name }) => {
    const spelled = name.replace(/[^\w]/g, "\\$&");
    const runs = [...talk.code.matchAll(new RegExp(`^\\s*(?:[$%>#]\\s+)?(?:\\.{0,2}/(?:[\\w.-]+/)*)?${spelled}(?=\\s|$)`, "gm"))].map(({ index }) => index);
    const at = runs[0] ?? talk.code.search(new RegExp(`(?<![\\w-])${spelled}(?![\\w-])`));
    return at < 0 && !uses(file) ? [] : [{ file, at, uses: uses(file) || runs.length }];
  }).sort((a, b) => b.uses - a.uses || a.at - b.at || a.file - b.file);
  /** The libraries that the README shows in use before it runs one of the project's own programs. */
  const taken = new Set(found.filter(({ kind, name }) => {
    if (kind !== "exports") return false;
    const at = talk.code.search(new RegExp(`\\b(?:import|from|require(?:_once|_relative)?|use|using|include)\\b[^\\n]*(?<![\\w-])${(name.split("/").pop() ?? name).replace(/[^\w]/g, "\\$&")}(?![\\w-])`));
    return at >= 0 && (!foremost || at < foremost.at);
  }).map(({ file }) => file));
  const scores = new Map<EntryPoint, number>();
  const measured = new Map<number, number>();
  const connection = (file: number): number => {
    const known = measured.get(file);
    if (known !== undefined) return known;
    const reached = [...distancesFrom(graph, file).keys()].filter((at) => files[at]!.category === "source").length;
    const used = users.filter((user) => graph[user]!.some(({ to }) => to === file) || reaches[user]!.has(file)).length;
    const value = 40 * Math.sqrt(Math.min(1, reached / sources)) + 24 * used / Math.max(1, users.length);
    measured.set(file, value);
    return value;
  };
  const isAside = (path: string) => isHelperPath(path) || BESIDE.test(path);
  // Among several libraries the one with the project's name is the project, and more than the tools beside it. Another may be used more, as the one that every test needs.
  const isShelf = found.every(({ file, kind }) => (kind !== "bin" && kind !== "main-function") || files[file]!.isExample || isAside(files[file]!.path));
  // `acme-server` and `acmed` are the project itself, and `acme-cli` is a tool for it. What the README runs counts for more than a name.
  const isMain = (name: string) => isItsName(name) || isItsName(name.replace(/(?:[-_]?(?:server|daemon)|d)$/i, ""));
  const hasPublic = found.some(({ file, kind }) => kind === "exports" && !kept.has(file) && !files[file]!.isExample);
  for (const entry of found) {
    const { path, category, isExample } = files[entry.file]!;
    const depth = path.split("/").length - 1;
    // A Rust crate's `lib.rs` often exists to serve the programs beside it, and those are where things happen.
    const servesPrograms = entry.kind === "exports" && baseName(path) === "lib.rs" && found.some((other) => other.kind === "bin" && directoryOf(files[other.file]!.path).startsWith(directoryOf(path)));
    const isNamesake = isItsName(entry.name) || (isHeader(path) && isItsName(stem(path)));
    const isShown = !taken.size && entry.file === foremost?.file;
    const own = entry.kind === "exports" ? isNamesake && isShelf ? 40 : taken.has(entry.file) ? 14 : 0 : isMain(entry.name) && (isShown || !foremost?.uses) ? 6 : 0;
    scores.set(entry, BASE[entry.kind] + (isShown ? 8 : 0) + own - (hasPublic && kept.has(entry.file) ? 20 : 0) - (servesPrograms ? 25 : 0) + (/^(?:server|app|daemon)$/i.test(stem(path)) ? 4 : 0) - 2 * Math.min(depth, 8) + connection(entry.file) - (category !== "source" || isExample ? 60 : 0) - (isAside(path) ? 20 : 0));
  }
  const best = new Map<number, EntryPoint>();
  for (const entry of [...found].sort((a, b) => scores.get(b)! - scores.get(a)! || compareText(files[a.file]!.path, files[b.file]!.path) || compareText(a.name, b.name))) {
    const same = best.get(entry.file);
    if (!same) best.set(entry.file, entry);
    else if (same.line === undefined && entry.line !== undefined) same.line = entry.line;
  }
  // Twenty small tools in one directory are one place to look, so the third and later ones make room for the rest.
  const beside = new Map<string, number>();
  for (const entry of best.values()) {
    const place = `${entry.kind} ${directoryOf(files[entry.file]!.path)}`;
    const count = beside.get(place) ?? 0;
    beside.set(place, count + 1);
    if (count > 1) scores.set(entry, scores.get(entry)! - 5 * (count - 1));
  }
  // An example shows the project in use. A reader starts there only when there is nothing else. Beside a library that has a name to go by, so do the programs in a folder of starting points.
  const isLibrary = isShelf && (headers.length > 0 || found.some(({ file, kind, name }) => kind === "exports" && !BESIDE.test(files[file]!.path) && (isItsName(name) || isItsName(stem(files[file]!.path)))));
  const own = [...best.values()].filter(({ file, kind }) => !files[file]!.isExample && !(isLibrary && kind === "main-function" && BESIDE.test(files[file]!.path)));
  return (own.length ? own : [...best.values()]).sort((a, b) => scores.get(b)! - scores.get(a)!).slice(0, MAX_ENTRIES);
}

interface LibraryFile { file: number; name: string; reason: string; line?: number }

const plain = (text: string) => text.toLowerCase().replace(/[^a-z\d]/g, "");
/** A file that stands in for another where that cannot be built or in a test, or that is there for one system among several. */
const isStandIn = (path: string) => /(?:^|[_-])(?:stubs?|mocks?|dummy|fakes?)(?:[_-]|$)/i.test(stem(path)) || /(?:^|[/_-])(?:win(?:dows|32|nt)?|(?:free)?rtos|zephyr|android|ios|darwin|macos|cygwin|haiku|os390|aix|sunos|solaris|qnx)(?=[/_.-])/i.test(path);
const candidatesOf = (files: readonly LinkFile[]) => files.map((file, at) => ({ ...file, at })).filter(({ category, analysis, isExample }) => category === "source" && !isExample && analysis.masked !== "");

/** The file a library's users meet first, where its language settles that and no manifest does. */
function libraryFile(files: readonly LinkFile[], graph: Graph, manifests: readonly Manifest[]): LibraryFile | null {
  const candidates = candidatesOf(files);
  const python = candidates.filter(({ path }) => baseName(path) === "__init__.py" && !files.some((other) => other.path === `${directoryOf(directoryOf(path))}/__init__.py`) && !/(?:^|\/)scripts?\//.test(path))
    .sort((a, b) => b.analysis.facts.imports.length - a.analysis.facts.imports.length || compareText(a.path, b.path))[0];
  if (python && (python.analysis.facts.imports.length || python.analysis.facts.symbols.length)) {
    const name = baseName(directoryOf(python.path));
    return { file: python.at, name, reason: `${code(`import ${name}`)} runs this file, so it holds what users of the package can reach.` };
  }
  const module = manifests.filter((manifest) => manifest.kind === "go" && manifest.name).sort((a, b) => a.dir.length - b.dir.length)[0];
  if (module) {
    const here = candidates.filter(({ path, analysis }) => directoryOf(path) === module.dir && analysis.facts.package !== "main");
    const name = here[0]?.analysis.facts.package ?? "";
    // A file with nothing but the comment on the package says what it is for, and shows nothing of it.
    const [first] = here.sort((a, b) => Number(b.analysis.facts.symbols.some(({ exported }) => exported)) - Number(a.analysis.facts.symbols.some(({ exported }) => exported)) || Number(Boolean(b.analysis.facts.summary)) - Number(Boolean(a.analysis.facts.summary)) || Number(plain(stem(b.path)) === plain(name)) - Number(plain(stem(a.path)) === plain(name)) || graph[b.at]!.length - graph[a.at]!.length || a.at - b.at);
    if (first) return { file: first.at, name, reason: `Programs that import ${code(module.name!)} use the ${code(name)} package, which this file introduces.` };
  }
  return null;
}

/** Where to start when nothing says so: with what the README shows, in a file named after the project, or in the one that draws on the most of the rest. */
function likelyFile(files: readonly LinkFile[], graph: Graph, repoName: string, { names }: Talk): LibraryFile | null {
  const candidates = candidatesOf(files);
  const isNamed = ({ path }: LinkFile) => plain(stem(path)) === plain(repoName);
  const reach = new Map(candidates.map(({ at }) => [at, distancesFrom(graph, at).size]));
  const [shown] = candidates.some(isNamed) ? [] : candidates.flatMap(({ at, analysis }) => {
    const known = analysis.facts.symbols.filter(({ name, exported, kind }) => exported && kind !== "heading" && name.length > 3 && names.has(name)).sort((a, b) => Number(Boolean(a.parent)) - Number(Boolean(b.parent)) || names.get(b.name)! - names.get(a.name)! || a.line - b.line);
    return known.length ? [{ at, first: known[0]!, count: [...new Set(known.map(({ name }) => name))].reduce((sum, name) => sum + names.get(name)!, 0) }] : [];
  }).filter(({ count }) => count > 2).sort((a, b) => b.count * Math.sqrt(reach.get(b.at)!) - a.count * Math.sqrt(reach.get(a.at)!) || a.at - b.at);
  if (shown) return { file: shown.at, name: stem(files[shown.at]!.path), reason: `The README shows how to use ${code(shown.first.name)}, which this file declares.`, line: shown.first.line };
  const named = candidates.filter(isNamed);
  // The tests of a library are written against what its users call.
  const tests = files.flatMap(({ category }, at) => category === "test" ? [new Set(graph[at]!.map(({ to }) => to))] : []);
  const [tested] = named.length ? [] : candidates.map(({ at, path }) => ({ at, path, count: tests.filter((used) => used.has(at)).length })).sort((a, b) => b.count - a.count || a.at - b.at);
  if (tested && tested.count >= 5 && tested.count * 4 >= tests.length) return { file: tested.at, name: stem(tested.path), reason: "More of the tests use this file than any other." };
  const [first] = (named.length ? named : candidates).sort((a, b) => reach.get(b.at)! - reach.get(a.at)! || graph[b.at]!.length - graph[a.at]!.length || a.path.length - b.path.length || a.at - b.at);
  if (!first) return null;
  return { file: first.at, name: stem(first.path), reason: named.length ? "The file named after the project is where its users start." : candidates.length === 1 ? "It is the only file here with code that Keating can take apart." : "No file declares a start; this one draws on more of the rest than any other." };
}
