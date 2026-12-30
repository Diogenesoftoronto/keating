/** Finds where a program starts, or what a library hands its users, from manifests, main functions and conventions. */
import { baseName, directoryOf, isHelperPath } from "./classify.js";
import { distancesFrom, type Graph } from "./graph.js";
import { compareText } from "./hash.js";
import type { LinkFile, Links } from "./link.js";
import type { DeclaredEntry, Manifest } from "./manifest.js";
import { talkOf, type Talk } from "./readme.js";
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

const sentence = (items: readonly string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;

/** The line of the function or class an entry names. */
function lineOf({ analysis }: LinkFile, name: string | undefined): number | undefined {
  return name === undefined ? undefined : analysis.facts.symbols.find((symbol) => symbol.name === name && !symbol.parent)?.line;
}

/** Best first; at most 40, one per file. */
export function findEntryPoints({ files, graph, reaches, resolver, manifests, repoName, readme }: EntryInput): EntryPoint[] {
  const talk = talkOf(readme);
  const position = new Map(files.map(({ path }, at) => [path, at]));
  const found: EntryPoint[] = [];
  const hasOther = files.some(({ path, category, isExample }) => category === "source" && !isExample && !path.startsWith("site/"));
  const add = (path: string | null | undefined, kind: EntryPointKind, name: string, reason: string, line?: number) => {
    const file = path ? position.get(path) : undefined;
    if (file === undefined || !["source", "test", "build", "config"].includes(files[file]!.category)) return;
    if (files[file]!.category !== "source" && kind !== "bin") return;
    // Scripts of a documentation site show nothing about the project.
    if (files[file]!.isExample ? /^(?:docs?|website)\//.test(path!) : /^site\//.test(path!) && hasOther) return;
    const start = line ?? files[file]!.analysis.facts.mainLine;
    found.push({ file, kind, name: name.slice(0, 200) || stem(path!), reason: reason.slice(0, 400), ...(start ? { line: start } : {}) });
  };

  for (const manifest of manifests) {
    for (const entry of manifest.entries) declared(manifest, entry);
    if (manifest.kind !== "npm" || !manifest.name) continue;
    const main = resolver.packageFile(manifest);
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
  for (const { path, category, analysis } of files) {
    const { facts, language } = analysis;
    if (language === "html") for (const fact of facts.imports) add(resolver.resolve(path, language, fact).matches[0]?.path, "convention", baseName(path), `The page ${code(path)} loads this script.`);
    if (category !== "source") continue;
    const file = baseName(path);
    const name = stem(path);
    const called = CALLED_BY_FRAMEWORK.find(([languages, where, what]) => languages.split(" ").includes(language ?? "") && where.test(path) && what.test(analysis.masked));
    if (called) add(path, "convention", name, called[3], facts.symbols.find(({ kind }) => kind === "class")?.line);
    const directory = baseName(directoryOf(path));

    if (facts.mainLine) {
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
      } else add(path, "main-function", name === "main" || name === "Main" || name === "Program" ? (directory && directory !== "src" ? directory : repoName) : name, `${code("main")} starts the program here.`, facts.mainLine);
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
      if (/(?:^|\/)(?:bin|sbin)\/[^/]+$/.test(path)) add(path, "bin", name, `This file is the ${code(name)} command.`);
      else if (/^(?:install|setup|bootstrap|entrypoint|docker-entrypoint)(?:\.sh|\.bash)?$/.test(file)) add(path, "convention", name, `${code(file)} is run by hand or by a container to set things up.`);
    } else if (language === "swift" && file === "main.swift") add(path, "main-function", directory || repoName, "Swift runs this file from top to bottom when the program starts.");
    else if (language === "c" || language === "cpp") {
      // The public headers are what a C library hands out.
      const root = /^(?:.*\/)?include\//.exec(path)?.[0];
      if (root && /\.(?:h|hh|hpp|hxx)$/.test(file)) libraries.add(path);
    } else if (language === "typescript" || language === "javascript") {
      if (/(?:^|\/)(?:pages\/_app|app\/layout|src\/routes\/\+layout|app\/root|src\/hooks\.server)\.[cm]?[jt]sx?$/.test(path)) add(path, "convention", name, "The web framework wraps every page in this file.");
    }
  }

  const lines = (languages: readonly string[]) => files.reduce((sum, { category, analysis }) => sum + (category === "source" && (!languages.length || languages.includes(analysis.language ?? "")) ? analysis.code : 0), 0);
  // Without a folder for them, the header named after the project is the public one, unless the project is a program of its own.
  const isProgram = found.some(({ file, kind }) => (kind === "bin" || kind === "main-function") && !files[file]!.isExample);
  if (!libraries.size && !isProgram) for (const { path, category, isExample } of files) if (category === "source" && !isExample && /\.(?:h|hh|hpp|hxx)$/.test(path) && plain(stem(path)) === plain(repoName)) libraries.add(path);
  const headers = lines(["c", "cpp"]) * 2 > lines([]) ? [...libraries].map((path) => position.get(path)!) : [];
  if (headers.length) {
    const using = new Map(headers.map((at) => [at, 0]));
    graph.forEach((edges, from) => { if (files[from]!.category === "test" || files[from]!.isExample) for (const { to } of edges) if (using.has(to)) using.set(to, using.get(to)! + 1); });
    const [first] = headers.sort((a, b) => using.get(b)! - using.get(a)! || graph[b]!.length - graph[a]!.length || a - b);
    const { path } = files[first!]!;
    const written = path.replace(/^(?:.*\/)?include\//, "");
    add(path, "exports", written, `Programs that use this library write ${code(`#include "${written}"`)}.`);
    // A header only declares. The file with the bodies of what it declares is where its work is done.
    const offered = new Set(files[first!]!.analysis.facts.symbols.filter(({ kind }) => kind === "function" || kind === "class").map((symbol) => symbol.name));
    const bodies = files.map(({ path: other, category, analysis }, at) => {
      const own = category === "source" && /\.(?:c|cc|cpp|cxx|m|mm)$/i.test(other) ? analysis.facts.symbols.filter((symbol) => symbol.kind !== "class" && (symbol.parent ? offered.has(symbol.parent) : offered.has(symbol.name))) : [];
      return { at, own };
    }).filter(({ own }) => own.length).sort((a, b) => b.own.length - a.own.length || graph[b.at]!.length - graph[a.at]!.length || a.at - b.at)[0];
    if (bodies) add(files[bodies.at]!.path, "exports", written, `${sentence(bodies.own.slice(0, 3).map((symbol) => code(symbol.parent ? `${symbol.parent}::${symbol.name}` : symbol.name)))}, which ${code(written)} declares, ${bodies.own.length === 1 ? "is" : "are"} written here.`, bodies.own[0]!.line);
    // Declarations behind a macro cannot be read. The file of the same name holds what they declare.
    else add(files.find(({ path: other, category }) => category === "source" && /\.(?:c|cc|cpp|cxx|m|mm)$/i.test(other) && stem(other) === stem(path))?.path, "exports", written, `What ${code(written)} declares is written here.`);
  }

  // A library in Python, Go, Ruby or Java need not say anywhere which file its users meet first.
  if (!found.some(({ file, kind }) => !files[file]!.isExample && kind !== "script")) {
    const top = libraryFile(files, graph, manifests) ?? likelyFile(files, graph, repoName, talk);
    if (top) add(files[top.file]!.path, "exports", top.name, top.reason, top.line);
  } else if (!found.some(({ kind }) => kind === "exports")) {
    const top = libraryFile(files, graph, manifests);
    if (top) add(files[top.file]!.path, "exports", top.name, top.reason, top.line);
  }

  const users = files.map(({ category, analysis, isExample }, at) => analysis.masked && (category === "test" || isExample) ? at : -1).filter((at) => at >= 0);
  const sources = Math.max(1, files.filter(({ category, isExample }) => category === "source" && !isExample).length);
  // Of several programs a README names the one to start with before the tools beside it.
  const [foremost] = found.filter(({ file, kind }) => (kind === "bin" || kind === "main-function") && !files[file]!.isExample).flatMap(({ file, name }) => {
    const at = talk.code.search(new RegExp(`(?<![\\w-])${name.replace(/[^\w]/g, "\\$&")}(?![\\w-])`));
    return at < 0 ? [] : [{ file, at }];
  }).sort((a, b) => a.at - b.at || a.file - b.file);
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
  // Among several libraries the one with the project's name is the project. Another may be used more, as the one that every test needs.
  const isShelf = found.every(({ file, kind }) => kind === "exports" || files[file]!.isExample);
  for (const entry of found) {
    const { path, category, isExample } = files[entry.file]!;
    const depth = path.split("/").length - 1;
    // A Rust crate's `lib.rs` often exists to serve the programs beside it, and those are where things happen.
    const servesPrograms = entry.kind === "exports" && baseName(path) === "lib.rs" && found.some((other) => other.kind === "bin" && directoryOf(files[other.file]!.path).startsWith(directoryOf(path)));
    const isNamesake = isShelf && plain(entry.name) === plain(repoName);
    scores.set(entry, BASE[entry.kind] + (entry.file === foremost?.file ? 8 : 0) + (isNamesake ? 40 : 0) - (servesPrograms ? 25 : 0) + (/^(?:server|app|daemon)$/i.test(stem(path)) ? 4 : 0) - 2 * Math.min(depth, 8) + connection(entry.file) - (category !== "source" || isExample ? 60 : 0) - (isHelperPath(path) ? 20 : 0));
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
  // An example shows the project in use. A reader starts there only when there is nothing else.
  const own = [...best.values()].filter(({ file }) => !files[file]!.isExample);
  return (own.length ? own : [...best.values()]).sort((a, b) => scores.get(b)! - scores.get(a)!).slice(0, MAX_ENTRIES);
}

interface LibraryFile { file: number; name: string; reason: string; line?: number }

const plain = (text: string) => text.toLowerCase().replace(/[^a-z\d]/g, "");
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
    const [first] = here.sort((a, b) => Number(Boolean(b.analysis.facts.summary)) - Number(Boolean(a.analysis.facts.summary)) || Number(plain(stem(b.path)) === plain(name)) - Number(plain(stem(a.path)) === plain(name)) || graph[b.at]!.length - graph[a.at]!.length || a.at - b.at);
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
  const [first] = (named.length ? named : candidates).sort((a, b) => reach.get(b.at)! - reach.get(a.at)! || graph[b.at]!.length - graph[a.at]!.length || a.path.length - b.path.length || a.at - b.at);
  if (!first) return null;
  return { file: first.at, name: stem(first.path), reason: named.length ? "The file named after the project is where its users start." : candidates.length === 1 ? "It is the only file here with code that Keating can take apart." : "No file declares a start; this one draws on more of the rest than any other." };
}
