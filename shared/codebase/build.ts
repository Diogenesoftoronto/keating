/** Builds the index of one repository at one commit from whatever a `RepoSource` hands over. */
import { analyseText, type Analysis } from "./analyse/index.js";
import { describingParagraph, markdownHeadings, openingParagraph, restructuredHeadings } from "./analyse/markdown.js";
import { clip } from "./analyse/source-text.js";
import { baseName, classifyPath, directoryOf, homeOf, isExamplePath, isHelperPath, looksBinary, looksGenerated } from "./classify.js";
import { findEntryPoints } from "./entry-points.js";
import { cyclesOf, layersOf, pathsFrom, rankFiles } from "./graph.js";
import { compareText, normaliseNewlines, shortHash, utf8Length } from "./hash.js";
import { detectLicense, licenceFileOrder } from "./license.js";
import { linkFiles, type LinkFile } from "./link.js";
import { readManifest, type Manifest } from "./manifest.js";
import { clusterModules } from "./modules.js";
import { keepAnalyses } from "./project.js";
import { ownPackage, plainName } from "./readme.js";
import { createResolver, isStandardLibrary, type Resolver } from "./resolve.js";
import { Budget, DEFAULT_LIMITS, SkipLog, triage, type Candidate } from "./select.js";
import { RepoSourceError, type RepoDescription, type RepoFileEntry, type RepoSource } from "./source.js";
import {
  CODEBASE_ANALYSER_VERSION, CODEBASE_SCHEMA_VERSION,
  type CodebaseIndex, type EntryPoint, type FileEdge, type FileTexts, type HotPath, type IndexedFile, type IndexLimits, type IndexPhase, type IndexProgress,
} from "./types.js";
import { isTimestamp } from "./validate.js";

export interface BuildIndexOptions {
  /** Tighter or wider budgets than the defaults, which are recorded in `index.limits`. */
  limits?: Partial<IndexLimits>;
  onProgress?: (progress: IndexProgress) => void;
  /** Aborting rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Text already held, by git blob id. A listed file whose blob is here is not read from the source. */
  known?: ReadonlyMap<string, string>;
}

export interface BuiltIndex {
  index: CodebaseIndex;
  /** Text of every analysed file, with line endings normalised to "\n". */
  files: FileTexts;
  /** Git blob id of each analysed file, to pass back as `known` with its text; empty when the source has none. */
  blobs: ReadonlyMap<string, string>;
  /** Every file that the source listed, read or not. */
  entries: readonly RepoFileEntry[];
  /** What the host says about the repository today, which is not part of the index. */
  repository: RepoDescription;
}

const READS_AT_ONCE = 12;
/** Work on the thread this long before letting other work, such as a cancel button, in. */
const TURN_MS = 40;
const MAX_CYCLES = 20;
const MAX_DEPENDENCIES = 60;
const MAX_PATHS = 12;
/** How far along the file budget each round of a large repository goes before the imports found so far reorder the rest. */
const ROUNDS = [0.2, 0.45, 0.7, 1];

const pause = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

/**
 * Index a repository: list it, read what matters within the budgets, analyse
 * every file and connect them. The same commit and limits always give the same
 * index, byte for byte.
 */
export async function buildCodebaseIndex(source: RepoSource, options: BuildIndexOptions = {}): Promise<BuiltIndex> {
  const { signal, known } = options;
  const limits: IndexLimits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(limits) as Array<keyof IndexLimits>) {
    const wanted = options.limits?.[key];
    if (wanted !== undefined) limits[key] = Math.max(1, Math.floor(wanted));
  }
  const progress: IndexProgress = { phase: "resolving", filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0 };
  const report = (change: Partial<IndexProgress>) => { Object.assign(progress, change); options.onProgress?.({ ...progress }); };
  const enter = (phase: IndexPhase, filesTotal = 0) => { signal?.throwIfAborted(); report({ phase, filesDone: 0, filesTotal }); };
  let turn = Date.now();
  /** Lets cancelling and drawing happen between slices of work. */
  const breathe = async () => {
    if (Date.now() - turn < TURN_MS) return;
    await pause();
    turn = Date.now();
    signal?.throwIfAborted();
  };

  enter("resolving");
  const repository = await source.describe(signal);
  enter("listing");
  const entries = await source.listFiles(signal);
  const skipped = new SkipLog();
  const candidates = triage(entries, limits, skipped, repository.subpath);
  const { subpath } = repository;

  const texts = new Map<string, string>();
  const analyses = new Map<string, Analysis>();
  const kept = new Map<string, Candidate>();
  const listedBytes = candidates.reduce((sum, { size }) => sum + size, 0);
  const fits = candidates.length <= limits.maxFiles && listedBytes <= limits.maxTotalBytes;
  enter("fetching", Math.min(candidates.length, limits.maxFiles));
  report({ bytesTotal: Math.min(listedBytes, limits.maxTotalBytes) });

  const fetch = async (wanted: readonly Candidate[]) => {
    const read = await readAll(source, wanted, known, signal, (candidate) => report({ filesDone: progress.filesDone + 1, bytesDone: progress.bytesDone + candidate.size }));
    for (const candidate of wanted) {
      const text = read.get(candidate.path);
      if (text === undefined) { skipped.add("unreadable", candidate); continue; }
      if (looksBinary(text)) { skipped.add("binary", candidate); continue; }
      if (candidate.needsShebang && !text.startsWith("#!")) { skipped.add("asset", candidate); continue; }
      // A README put together by a script still says what the project is.
      if (looksGenerated(text, candidate.category === "docs") && !isTopReadme(candidate.path, subpath)) { skipped.add("generated", candidate); continue; }
      if (candidate.isLong) {
        const analysis = analyseText(candidate.path, normaliseNewlines(text));
        if (isTable(analysis)) { skipped.add("too-large", candidate); continue; }
        analyses.set(candidate.path, analysis);
      }
      texts.set(candidate.path, normaliseNewlines(text));
      kept.set(candidate.path, candidate);
    }
  };
  const analyse = async (count?: () => void) => {
    for (const [path, text] of texts) {
      if (!analyses.has(path)) analyses.set(path, analyseText(path, text));
      count?.();
      await breathe();
    }
  };
  const allPaths = candidates.map(({ path }) => path);
  const listed = entries.filter(({ link }) => !link).map(({ path }) => path);
  const connect = (): { manifests: Manifest[]; resolver: Resolver } => {
    const manifests = [...texts.keys()].sort(compareText).flatMap((path) => readManifest(path, texts.get(path)!) ?? []);
    return { manifests, resolver: createResolver({ paths: listed, manifests, read: (path) => texts.get(path), facts: [...analyses].sort((a, b) => compareText(a[0], b[0])).map(([path, analysis]) => [path, analysis.language, analysis.facts] as const) }) };
  };

  if (fits) await fetch(candidates);
  else {
    const budget = new Budget(candidates, limits, homeOf(candidates, subpath));
    for (const share of ROUNDS) {
      const importers = new Map<string, number>();
      if (analyses.size) {
        const { resolver } = connect();
        for (const [path, { language, facts }] of analyses) {
          const reached = new Set(facts.imports.flatMap((fact) => resolver.resolve(path, language ?? "", fact).matches.map((match) => match.path)));
          for (const target of reached) importers.set(target, (importers.get(target) ?? 0) + 1);
        }
      }
      await fetch(budget.next(share, importers));
      if (share < 1) await analyse();
    }
    budget.rest(skipped);
    report({ filesTotal: progress.filesDone, bytesTotal: progress.bytesDone });
  }

  enter("analysing", texts.size);
  await analyse(() => report({ filesDone: progress.filesDone + 1 }));

  enter("linking", texts.size);
  await pause();
  signal?.throwIfAborted();
  const paths = allPaths.filter((path) => texts.has(path));
  const home = homeOf(paths.map((path) => kept.get(path)!), subpath);
  const files: LinkFile[] = paths.map((path) => ({ path, category: kept.get(path)!.category, analysis: analyses.get(path)!, ...(isExamplePath(path, home) ? { isExample: true } : {}) }));
  const { manifests, resolver } = connect();
  const links = linkFiles(files, resolver);
  const { edges } = links;
  const isMain = files.map(({ category, isExample }) => category === "source" && !isExample);
  // A file that only passes names on is not what its users need; the files behind it are.
  const needs = edges.map((list, from) => [...new Set([...links.reaches[from]!.keys(), ...list.filter(({ names, loose }) => !names && !loose).map(({ to }) => to)])].map((to) => ({ to })));
  const ranks = rankFiles(needs, files.map((_, at) => isMain[at] ? 1 : 0.1));
  const layers = layersOf(edges);
  const read = (path: string) => texts.get(path);
  const { of, modules } = clusterModules({ files, links, ranks, manifests, resolver, repoName: repository.name, home, read });
  const readmePath = findReadme(texts, entries, manifests, repository);
  const readme = readmePath === null ? null : describeReadme(readmePath, texts.get(readmePath)!, repository.name, ownPackage(manifests, repository)?.description ?? "");
  const entryPoints = findEntryPoints({ files, graph: edges, reaches: links.reaches, resolver, manifests, repoName: repository.name, readme: readme ? texts.get(readme.path)! : "" });
  const cycles = cyclesOf(edges);
  await breathe();

  const repeated = new Map<string, number>();
  for (const { analysis } of files) if (analysis.facts.summary) repeated.set(analysis.facts.summary, (repeated.get(analysis.facts.summary) ?? 0) + 1);
  const indexed = files.map(({ path, category, analysis }, at): IndexedFile => {
    const { summary } = analysis.facts;
    const [external, unresolved, covers] = [links.external[at]!.filter(isPlain), links.unresolved[at]!.filter(isPlain), links.covers[at]!];
    return {
      path, category, language: analysis.language, size: kept.get(path)!.size,
      lines: analysis.lines, code: analysis.code, comments: analysis.comments, complexity: analysis.complexity,
      hash: shortHash(texts.get(path)!), module: of[at]!, rank: ranks[at]!, layer: layers[at]!,
      // The same opening comment on file after file is a banner, not a summary.
      ...(summary && repeated.get(summary)! < 3 ? { summary } : {}),
      symbols: analysis.facts.symbols.map((symbol, position) => { const uses = links.uses[at]!.get(position); return uses ? { ...symbol, uses } : symbol; }),
      imports: edges[at]!,
      ...(external.length ? { external } : {}), ...(unresolved.length ? { unresolved } : {}), ...(covers.length ? { covers } : {}),
    };
  });

  const { kind, id, owner, name, sha, committedAt, dirty } = repository;
  const languages = new Map<string, { files: number; lines: number }>();
  for (const { category, language, lines } of indexed) {
    if (!language || (category !== "source" && category !== "test")) continue;
    const share = languages.get(language) ?? { files: 0, lines: 0 };
    languages.set(language, { files: share.files + 1, lines: share.lines + lines });
  }
  const index: CodebaseIndex = {
    schemaVersion: CODEBASE_SCHEMA_VERSION, analyser: CODEBASE_ANALYSER_VERSION,
    repo: { kind, ...(id ? { id } : {}), owner, name, sha, subpath, committedAt: isTimestamp(committedAt) ? committedAt : null, ...(dirty ? { dirty } : {}) },
    limits,
    stats: {
      listedFiles: entries.length, listedBytes: entries.reduce((sum, { size }) => sum + size, 0),
      analysedFiles: indexed.length, analysedBytes: indexed.reduce((sum, { size }) => sum + size, 0),
      lines: indexed.reduce((sum, { category, lines }) => sum + (category === "source" || category === "test" ? lines : 0), 0),
      symbols: indexed.reduce((sum, { symbols }) => sum + symbols.length, 0),
      edges: edges.reduce((sum, list) => sum + list.length, 0), cycles: cycles.length,
      languages: [...languages].map(([language, share]) => ({ language, ...share })).sort((a, b) => b.lines - a.lines || compareText(a.language, b.language)),
    },
    readme, license: findLicense(texts, subpath),
    packages: manifests.filter(({ path }) => !isExamplePath(path, home) && kept.get(path)!.category !== "test").map(({ path, kind: manager, name: title, description }) => ({ path, kind: manager, name: title, description })),
    files: indexed, skipped: skipped.list(), modules, entryPoints,
    hotPaths: findHotPaths(files, edges, ranks, entryPoints, isMain),
    cycles: cycles.slice(0, MAX_CYCLES), dependencies: countDependencies(files, links.external),
  };
  trimSymbols(index);
  keepAnalyses(texts, analyses);
  report({ filesDone: texts.size });
  return { index, files: texts, blobs: new Map([...kept].flatMap(([path, { blob }]) => blob && texts.has(path) ? [[path, blob]] : [])), entries, repository };
}

const isPlain = (text: string) => !/[\u0000-\u001f\u007f]/.test(text);
/** A list of values as long as a program, such as icons or the letters of a font, has hardly a function in it. */
const isTable = ({ facts, code }: Analysis) => facts.symbols.filter(({ kind }) => kind === "function" || kind === "method" || kind === "class").length * 400 < code;

/** Read files side by side, in no particular order. A file that cannot be read is left out; a host that cannot be reached stops everything. */
async function readAll(source: RepoSource, wanted: readonly Candidate[], known: ReadonlyMap<string, string> | undefined, signal: AbortSignal | undefined, done: (candidate: Candidate) => void): Promise<Map<string, string>> {
  const read = new Map<string, string>();
  const queue = [...wanted].reverse();
  let failure: unknown;
  let stopped = false;
  const next = async (): Promise<void> => {
    for (let candidate = queue.pop(); candidate && !stopped && !signal?.aborted; candidate = queue.pop()) {
      const held = candidate.blob === undefined ? undefined : known?.get(candidate.blob);
      if (held !== undefined) read.set(candidate.path, held);
      else {
        try { read.set(candidate.path, await source.readText(candidate.path, signal)); } catch (error) {
          failure ??= error;
          const detail = error instanceof RepoSourceError ? error.detail : null;
          if (signal?.aborted || !detail || detail.code === "rate_limited" || (detail.code === "network" && detail.status === null)) { stopped = true; failure = error; return; }
        }
      }
      if (!stopped) done(candidate);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, wanted.length) }, next));
  signal?.throwIfAborted();
  if (stopped || (wanted.length > 0 && !read.size)) throw failure;
  return read;
}

const atTop = (path: string, subpath: string) => directoryOf(path) === subpath;

const README = /^readme(?:\.\w+)*$/i;
const isTopReadme = (path: string, subpath: string) => atTop(path, subpath) && README.test(baseName(path));

/**
 * The README that speaks for the project: the one at the top, or else in one of
 * the two folders where forges look for it too. When the one at the top is only a
 * link, it leads to that of the package with the project's name.
 */
function findReadme(texts: ReadonlyMap<string, string>, entries: readonly RepoFileEntry[], manifests: readonly Manifest[], { name, subpath }: RepoDescription): string | null {
  const order = ["readme.md", "readme.markdown", "readme.rst", "readme.adoc", "readme.txt", "readme"];
  const rank = (path: string) => { const at = order.indexOf(baseName(path).toLowerCase()); return at < 0 ? order.length : at; };
  const all = [...texts.keys()].filter((path) => README.test(baseName(path)) && classifyPath(path).category === "docs").sort((a, b) => rank(a) - rank(b) || compareText(a, b));
  const isNamesake = (one: string | null) => one !== null && plainName(one) === plainName(name);
  const folders = entries.some(({ path, link }) => link && isTopReadme(path, subpath))
    ? [...manifests.filter((manifest) => isNamesake(manifest.name)).map(({ dir }) => dir), ...all.map(directoryOf).filter((folder) => isNamesake(folder))].sort((a, b) => a.split("/").length - b.split("/").length || compareText(a, b)) : [];
  for (const folder of [subpath, ...folders, ...[".github", "docs"].map((one) => subpath ? `${subpath}/${one}` : one)]) {
    const found = all.find((path) => directoryOf(path) === folder);
    if (found) return found;
  }
  return null;
}

/** What it says the project is. `description` is what the project's package says, which a README often repeats. */
function describeReadme(path: string, text: string, name: string, description: string): CodebaseIndex["readme"] {
  const headings = /\.rst$/i.test(path) ? restructuredHeadings(text) : markdownHeadings(text);
  const [first] = headings;
  // A title opens the document. A first heading further down only names a section.
  const isTitle = first?.level === 1 && !openingParagraph(text.split("\n").slice(0, first.line - 1).join("\n"));
  return { path, title: clip(isTitle ? first.title : name, 200), summary: clip(describingParagraph(text, name, description), 400) };
}

function findLicense(texts: ReadonlyMap<string, string>, subpath: string): CodebaseIndex["license"] {
  const found = [...texts.keys()].filter((path) => atTop(path, subpath) && licenceFileOrder(baseName(path)) >= 0)
    .sort((a, b) => licenceFileOrder(baseName(a)) - licenceFileOrder(baseName(b)) || compareText(a, b))
    .map((path) => ({ path, spdx: detectLicense(texts.get(path)!) }));
  const [first] = found;
  if (!first || licenceFileOrder(baseName(first.path)) === 0) return first ?? null;
  // LICENSE-MIT beside LICENSE-APACHE: the user of the code may choose.
  const choices = [...new Set(found.flatMap(({ spdx }) => spdx ?? []))].sort(compareText);
  return { path: first.path, spdx: choices.length ? choices.join(" OR ").slice(0, 64) : null };
}

function countDependencies(files: readonly LinkFile[], external: readonly string[][]): CodebaseIndex["dependencies"] {
  const count = new Map<string, number>();
  files.forEach(({ category, analysis, isExample }, at) => {
    if (category !== "source" || isExample) return;
    for (const name of external[at]!) if (isPlain(name) && !isStandardLibrary(analysis.language ?? "", name)) count.set(name, (count.get(name) ?? 0) + 1);
  });
  return [...count].map(([name, users]) => ({ name, files: users })).sort((a, b) => b.files - a.files || compareText(a.name, b.name)).slice(0, MAX_DEPENDENCIES);
}

/** The chains of files worth following from each entry point, with the main path of the project first. */
function findHotPaths(files: readonly LinkFile[], edges: ReadonlyArray<readonly FileEdge[]>, ranks: readonly number[], entryPoints: readonly EntryPoint[], isMain: readonly boolean[]): HotPath[] {
  const count = Math.max(1, isMain.filter(Boolean).length);
  // Each step has to earn its place: a file few others need only makes the path longer.
  const cost = 0.8 * Math.min(1, count / 40) * Math.sqrt(1_000_000 / count);
  // Two things make a file worth passing: many others need it, or it puts many others to use.
  const back = edges.map((): Array<{ to: number }> => []);
  edges.forEach((list, from) => { if (isMain[from]) for (const { to, loose } of list) if (!loose) back[to]!.push({ to: from }); });
  const reach = rankFiles(back, isMain.map(Number));
  const worth = files.map(({ path, analysis }, at) => {
    if (!isMain[at] || !analysis.masked) return -Infinity;
    const doesWork = analysis.facts.symbols.some(({ kind }) => kind === "function" || kind === "method" || kind === "class" || kind === "macro");
    const share = /\.(?:h|hh|hpp|hxx|d\.ts)$/.test(path) ? 0.15 : doesWork ? 1 : 0.4;
    return (Math.sqrt(ranks[at]!) + 0.7 * Math.sqrt(reach[at]!)) * (0.3 + 0.7 * Math.min(1, analysis.code / 250)) * share - cost;
  });
  const found = entryPoints.slice(0, MAX_PATHS).flatMap(({ file }, entry) => entry > 0 && !isMain[file] ? [] : pathsFrom(edges, file, worth, 3, 8).map((path) => ({ entry, ...path })));
  // An entry that hands over to a framework leads nowhere by itself; then the best path starts at the next one. A tool beside the project shows less of it than the project's own start.
  const weight = found.map(({ entry, score }) => score > 0 && isHelperPath(files[entryPoints[entry]!.file]!.path) ? score / 2 : score);
  const best = Math.max(...weight);
  const main = Math.max(0, weight.findIndex((value) => value >= best * 0.7));
  return [...found.slice(main, main + 1), ...found.slice(0, main), ...found.slice(main + 1)].slice(0, MAX_PATHS).map(({ entry, files: chain }) => ({ entry, files: chain }));
}

/**
 * Make the index fit its size limit, losing what a reader would miss least:
 * first the signatures and doc sentences of minor symbols, then the symbols.
 */
function trimSymbols(index: CodebaseIndex): void {
  const { files, limits } = index;
  const home = homeOf(files, index.repo.subpath);
  let size = utf8Length(JSON.stringify(index));
  if (size <= limits.maxIndexBytes) return;
  const all = files.flatMap(({ symbols, category, path, rank }, file) => {
    const offered = new Set(symbols.filter((symbol) => symbol.exported && !symbol.parent).map((symbol) => symbol.name));
    return symbols.map((symbol, at) => {
      const isMinor = category !== "source" || isExamplePath(path, home);
      const tier = symbol.kind === "heading" ? (symbol.parent ? 5 : 2) : (symbol.exported && !symbol.parent ? 0 : symbol.parent && offered.has(symbol.parent) ? 1 : symbol.parent ? 4 : 3) + (isMinor ? 3 : 0);
      const { signature: _signature, doc: _doc, ...bare } = symbol;
      return { file, at, tier, rank, uses: symbol.uses ?? 0, bare, size: utf8Length(JSON.stringify(symbol)) + 1, bareSize: utf8Length(JSON.stringify(bare)) + 1 };
    });
  });
  // The names of one tier outweigh the details of the tier above it.
  const steps = all.flatMap((symbol) => [{ ...symbol, order: symbol.tier, isDrop: true }, ...(symbol.bareSize < symbol.size ? [{ ...symbol, order: symbol.tier + 1.5, isDrop: false }] : [])]);
  steps.sort((a, b) => b.order - a.order || a.uses - b.uses || a.rank - b.rank || b.file - a.file || b.at - a.at);
  const dropped = files.map(() => new Set<number>());
  // Each file that loses symbols gains a count of them.
  const note = utf8Length('"symbolsOmitted":10000,');
  for (const { file, at, isDrop, bare, size: full, bareSize } of steps) {
    if (size <= limits.maxIndexBytes) break;
    if (!isDrop) { files[file]!.symbols[at] = bare; size -= full - bareSize; continue; }
    if (!dropped[file]!.size) size += note;
    dropped[file]!.add(at);
    size -= bareSize;
  }
  files.forEach((file, position) => {
    const gone = dropped[position]!;
    if (!gone.size) return;
    file.symbols = file.symbols.filter((_, at) => !gone.has(at));
    file.symbolsOmitted = gone.size;
  });
}
