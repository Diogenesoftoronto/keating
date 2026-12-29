/**
 * What is different between two indexes of one repository: files, symbols, edges,
 * ways in and packages. An index that ran out of room does not name everything it
 * left out, so a file missing from one is called new or gone only when that is certain.
 */
import { baseName, directoryOf, homeOf, isExamplePath } from "./classify.js";
import { MAX_ENTRIES } from "./entry-points.js";
import { compareText } from "./hash.js";
import { isStandardLibrary } from "./resolve.js";
import { Project, isType, stemOf, type Declared } from "./project.js";
import type { CodebaseIndex, IndexDiff, IndexedFile, IndexedSymbol, SkipReason, SymbolRef } from "./types.js";

export interface FilePair { from: number; to: number }
export interface SymbolPair { from: Declared; to: Declared }

/** Two readings of a repository laid side by side. Numbers are positions in the `files` of their own index. */
export interface Comparison {
  older: Project;
  newer: Project;
  files: { added: number[]; removed: number[]; modified: FilePair[]; moved: FilePair[] };
  /** The older file that each newer one was; new files are missing. */
  origin: ReadonlyMap<number, number>;
  /** Whether both sides know the files that name ways in. If not, a way in that only one of them lists may be an old one. */
  areWaysKnown: boolean;
  symbols: {
    added: Declared[];
    removed: Declared[];
    /** Now declared in another file, which is not the old one under a new path. */
    moved: SymbolPair[];
    /** In both versions of a file that changed. */
    kept: SymbolPair[];
  };
}

/** Compare two projects. Where a project has the text of a file, its symbols are read from that, whatever the index had to leave out. */
export function compareProjects(older: Project, newer: Project): Comparison {
  const gone = older.index.files.flatMap(({ path }, at) => newer.at(path) === undefined ? [at] : []);
  const fresh = newer.index.files.flatMap(({ path }, at) => older.at(path) === undefined ? [at] : []);
  const moved = movedFiles(older.index.files, newer.index.files, gone, fresh);
  const [movedFrom, movedTo] = [new Set(moved.map(({ from }) => from)), new Set(moved.map(({ to }) => to))];
  const files: Comparison["files"] = {
    added: fresh.filter((at) => !movedTo.has(at) && isMissing(newer, at, older)), removed: gone.filter((at) => !movedFrom.has(at) && isMissing(older, at, newer)), moved,
    modified: newer.index.files.flatMap(({ path, hash }, to) => { const from = older.at(path); return from !== undefined && older.file(from).hash !== hash ? [{ from, to }] : []; }),
  };
  const origin = new Map([...newer.index.files.flatMap(({ path }, to): Array<[number, number]> => { const from = older.at(path); return from === undefined ? [] : [[to, from]]; }), ...moved.map(({ from, to }): [number, number] => [to, from])]);
  const [came, went] = [new Set(files.added), new Set([...files.removed, ...files.moved.map(({ from }) => from)])];
  const areWaysKnown = newer.index.packages.every(({ path }) => { const at = newer.at(path)!; return origin.has(at) || came.has(at); }) && older.index.packages.every(({ path }) => newer.at(path) !== undefined || went.has(older.at(path)!));
  return { older, newer, files, origin, areWaysKnown, symbols: compareSymbols(older, newer, files) };
}

/** Files of one family can hold the same declarations: JavaScript that becomes TypeScript keeps them. */
const familyOf = ({ language }: IndexedFile): string | null => language === "javascript" ? "typescript" : language === "c" ? "cpp" : language;

// ---- Files ----

const HIDING: ReadonlySet<SkipReason> = new Set<SkipReason>(["too-large", "over-file-budget", "over-byte-budget", "unreadable", "link"]);

/** Whether a file of one project does not exist in the other, as opposed to having been left out of its index. */
function isMissing(project: Project, file: number, other: Project): boolean {
  const { path } = project.file(file);
  const groups = other.index.skipped.filter(({ reason }) => HIDING.has(reason));
  if (groups.some(({ paths }) => paths.includes(path))) return false;
  if (groups.every(({ count, paths }) => count === paths.length)) return true;
  // The list of what was left out is itself cut short. Whoever uses the file tells: an import that is in both had a file behind it in both.
  const users = project.users(file).flatMap(({ from }) => { const at = other.at(project.file(from).path); return at === undefined ? [] : [{ here: project.file(from), there: other.file(at) }]; });
  const stem = stemOf(path);
  return users.length > 0 && users.every(({ here, there }) => here.hash !== there.hash && !(there.unresolved ?? []).some((specifier) => specifier.split(/[./:\\]+/).includes(stem)));
}

/** Files that went away and came back under another path: the same text first, then text that declares the same things. */
function movedFiles(older: readonly IndexedFile[], newer: readonly IndexedFile[], gone: readonly number[], fresh: readonly number[]): FilePair[] {
  const pairs: FilePair[] = [];
  const [left, open] = [new Set(gone), new Set(fresh)];
  const take = (from: number, to: number) => { pairs.push({ from, to }); left.delete(from); open.delete(to); };
  // Several files may hold the same few lines, so that alone does not say which became which.
  const near = (a: string, b: string) => (baseName(a) === baseName(b) ? 2 : 0) + (directoryOf(a) === directoryOf(b) ? 1 : 0);
  const byHash = new Map<string, number[]>();
  for (const at of open) if (newer[at]!.code + newer[at]!.comments > 2) byHash.set(newer[at]!.hash, [...(byHash.get(newer[at]!.hash) ?? []), at]);
  for (const from of gone) {
    const { path, hash } = older[from]!;
    const same = (byHash.get(hash) ?? []).filter((to) => open.has(to)).sort((a, b) => near(path, newer[b]!.path) - near(path, newer[a]!.path) || a - b);
    const [to, next] = same;
    if (to !== undefined && (next === undefined || near(path, newer[to]!.path) > near(path, newer[next]!.path))) take(from, to);
  }
  const names = ({ symbols }: IndexedFile) => new Set(symbols.map(({ name, parent }) => `${parent ?? ""}.${name}`));
  const known = new Map<IndexedFile, ReadonlySet<string>>();
  const namesOf = (file: IndexedFile) => { const found = known.get(file) ?? names(file); known.set(file, found); return found; };
  const scored = [...left].flatMap((from) => [...open].flatMap((to) => {
    const [a, b] = [older[from]!, newer[to]!];
    if (familyOf(a) !== familyOf(b) || a.category !== b.category || Math.max(a.lines, b.lines) > 2 * Math.min(a.lines, b.lines) + 10) return [];
    const [one, other] = [namesOf(a), namesOf(b)];
    const shared = [...one].filter((name) => other.has(name)).length;
    const part = shared / Math.max(1, one.size, other.size);
    const isNamesake = stemOf(a.path) === stemOf(b.path);
    return (isNamesake && shared >= 1 && part >= 0.5) || (shared >= 3 && part >= 0.7) ? [{ from, to, score: part + (isNamesake ? 0.5 : 0) + near(a.path, b.path) * 0.01 }] : [];
  })).sort((a, b) => b.score - a.score || a.from - b.from || a.to - b.to);
  for (const { from, to } of scored) if (left.has(from) && open.has(to)) take(from, to);
  return pairs.sort((a, b) => a.to - b.to);
}

// ---- Symbols ----

const keyOf = ({ name, parent }: IndexedSymbol) => `${parent ?? ""}\n${name}`;
const declared = (project: Project, file: number): Declared[] => project.symbols(file).filter(({ kind }) => kind !== "heading").map((symbol) => ({ file, symbol }));
/** Whether every symbol of a file is known, so that one that is not there does not exist. */
const isWhole = (project: Project, file: number) => project.file(file).symbolsOmitted === undefined || project.analysis(file) !== null;

function compareSymbols(older: Project, newer: Project, files: Comparison["files"]): Comparison["symbols"] {
  const added = files.added.flatMap((file) => declared(newer, file));
  const removed = files.removed.flatMap((file) => declared(older, file));
  const kept: SymbolPair[] = [];
  for (const { from, to } of [...files.modified, ...files.moved.filter((pair) => older.file(pair.from).hash !== newer.file(pair.to).hash)]) {
    const [before, after] = [declared(older, from), declared(newer, to)];
    const waiting = new Map<string, Declared[]>();
    for (const one of before) waiting.set(keyOf(one.symbol), [...(waiting.get(keyOf(one.symbol)) ?? []), one]);
    const left: Declared[] = [];
    // Overloads share a name: those with the same head belong together, and the others pair up in the order written.
    const pair = (one: Declared, isSame: (other: Declared) => boolean) => {
      const others = waiting.get(keyOf(one.symbol)) ?? [];
      const at = others.findIndex(isSame);
      if (at < 0) return false;
      kept.push({ from: others.splice(at, 1)[0]!, to: one });
      return true;
    };
    for (const one of after) if (!pair(one, ({ symbol }) => symbol.kind === one.symbol.kind && symbol.signature === one.symbol.signature)) left.push(one);
    const unmatched = left.filter((one) => !pair(one, () => true));
    if (isWhole(older, from)) added.push(...unmatched);
    if (isWhole(newer, to)) removed.push(...[...waiting.values()].flat());
  }
  const moved = movedSymbols(added.map((one) => [one, familyOf(newer.file(one.file))]), removed.map((one) => [one, familyOf(older.file(one.file))]));
  // What a type holds moves along with it.
  const holders = new Map(moved.filter(({ to }) => isType(to.symbol)).map(({ from, to }) => [`${to.file} ${to.symbol.name}`, from]));
  const follows = new Set<Declared>();
  for (const one of added) {
    const holder = one.symbol.parent === undefined ? undefined : holders.get(`${one.file} ${one.symbol.parent}`);
    const was = holder && removed.find((other) => !follows.has(other) && other.file === holder.file && keyOf(other.symbol) === keyOf(one.symbol));
    if (was) { follows.add(one); follows.add(was); kept.push({ from: was, to: one }); }
  }
  const [left, right] = [new Set(moved.map(({ from }) => from)), new Set(moved.map(({ to }) => to))];
  const inOrder = (a: Declared, b: Declared) => a.file - b.file || a.symbol.line - b.symbol.line;
  return {
    added: added.filter((one) => !right.has(one) && !follows.has(one)).sort(inOrder), removed: removed.filter((one) => !left.has(one) && !follows.has(one)).sort(inOrder),
    moved: moved.sort((a, b) => inOrder(a.to, b.to)), kept: kept.sort((a, b) => inOrder(a.to, b.to)),
  };
}

/** Names that many files declare for themselves. */
const COMMON = /^(?:main|new|New|init|setup|teardown|run|test\w*|Test\w*|constructor|__\w+__|\w{1,2})$/;

function movedSymbols(added: ReadonlyArray<[Declared, family: string | null]>, removed: ReadonlyArray<[Declared, family: string | null]>): SymbolPair[] {
  const group = (all: typeof added) => {
    const found = new Map<string, Declared[]>();
    for (const [one, family] of all) { const key = `${family}\n${one.symbol.kind}\n${keyOf(one.symbol)}`; const same = found.get(key); if (same) same.push(one); else found.set(key, [one]); }
    return found;
  };
  const before = group(removed);
  const pairs = [...group(added)].flatMap(([key, [to, ...others]]): SymbolPair[] => {
    const [from, ...rest] = before.get(key) ?? [];
    return to && from && !others.length && !rest.length && to.file !== undefined && !COMMON.test(to.symbol.name) ? [{ from, to }] : [];
  });
  // A method whose type moved to the same place goes without saying.
  const types = new Map(pairs.filter(({ to }) => isType(to.symbol)).map(({ from, to }) => [`${from.file} ${to.file} ${to.symbol.name}`, true]));
  return pairs.filter(({ from, to }) => to.symbol.parent === undefined || !types.has(`${from.file} ${to.file} ${to.symbol.parent}`));
}

/** Two heads of one declaration that differ. An index that was trimmed may lack either; that says nothing. */
export const isOtherHead = ({ from, to }: SymbolPair): boolean => from.symbol.signature !== undefined && to.symbol.signature !== undefined && from.symbol.signature !== to.symbol.signature;

// ---- The rest ----

/** Whether every file worth reading fitted into an index. */
export const hasRoom = ({ skipped }: CodebaseIndex): boolean => skipped.every(({ reason }) => reason !== "over-file-budget" && reason !== "over-byte-budget");

/** Outside packages the project's own code uses. */
export function packagesOf(index: CodebaseIndex): Set<string> {
  const home = homeOf(index.files, index.repo.subpath);
  return new Set(index.files.flatMap(({ path, category, language, external = [] }) => category === "source" && !isExamplePath(path, home) ? external.filter((name) => !isStandardLibrary(language ?? "", name)) : []));
}

/** What changed in the structure of a repository between two indexes of it. */
export function diffIndexes(older: CodebaseIndex, newer: CodebaseIndex): IndexDiff {
  const NONE = new Map<string, string>();
  const { files, origin, symbols, areWaysKnown } = compareProjects(new Project(older, NONE), new Project(newer, NONE));
  const [before, after] = [(at: number) => older.files[at]!.path, (at: number) => newer.files[at]!.path];
  const refer = (pathOf: (at: number) => string) => ({ file, symbol: { name, kind, parent } }: Declared): SymbolRef => ({ path: pathOf(file), name, kind, ...(parent === undefined ? {} : { parent }) });

  const successor = new Map([...origin].map(([to, from]) => [from, to]));
  // Nothing can be said about a file that one of the two indexes may have left out.
  const [fresh, gone] = [new Set(files.added), new Set(files.removed)];
  const isClear = (at: number) => origin.has(at) || fresh.has(at);
  const wasClear = (at: number) => successor.has(at) || gone.has(at);
  const joined = (index: CodebaseIndex, from: number | undefined, to: number | undefined) => from !== undefined && to !== undefined && index.files[from]!.imports.some((edge) => edge.to === to);
  const edges = (index: CodebaseIndex, isKnown: (at: number) => boolean, isThere: (from: number, to: number) => boolean) => index.files.flatMap(({ path, imports }, from) => isKnown(from) ? imports.filter(({ to }) => isKnown(to) && !isThere(from, to)).map(({ to }) => ({ from: path, to: index.files[to]!.path })) : [])
    .sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to));
  // A file that was left out may use a package too.
  const less = (index: CodebaseIndex, others: CodebaseIndex) => {
    if (!hasRoom(others)) return [];
    const known = packagesOf(others);
    return [...packagesOf(index)].filter((name) => !known.has(name)).sort(compareText);
  };
  // A full list of ways in may have had no room for this one.
  const left = (index: CodebaseIndex, others: CodebaseIndex, isKnown: (at: number) => boolean, onlyHere: ReadonlySet<number>) => [...new Set(index.entryPoints.filter(({ kind, name, file }) => areWaysKnown && (others.entryPoints.length < MAX_ENTRIES ? isKnown(file) : onlyHere.has(file)) && !others.entryPoints.some((other) => other.kind === kind && other.name === name)).map(({ name }) => name))];
  const touched = new Set([...files.added, ...files.modified.map(({ to }) => to), ...files.moved.map(({ to }) => to)].map((at) => newer.modules[newer.files[at]!.module]!.path));
  for (const at of [...files.removed, ...files.moved.map(({ from }) => from)]) touched.add(older.modules[older.files[at]!.module]!.path);
  return {
    from: older.repo.sha, to: newer.repo.sha,
    files: { added: files.added.map(after), removed: files.removed.map(before), modified: files.modified.map(({ to }) => after(to)), moved: files.moved.map(({ from, to }) => ({ from: before(from), to: after(to) })) },
    symbols: {
      added: symbols.added.map(refer(after)), removed: symbols.removed.map(refer(before)),
      moved: symbols.moved.map(({ from, to }) => ({ name: to.symbol.name, kind: to.symbol.kind, from: before(from.file), to: after(to.file) })),
      signatureChanged: [...symbols.kept, ...symbols.moved].filter(isOtherHead).sort((a, b) => a.to.file - b.to.file || a.to.symbol.line - b.to.symbol.line).map(({ from, to }) => ({ ...refer(after)(to), before: from.symbol.signature!, after: to.symbol.signature! })),
    },
    edges: { added: edges(newer, isClear, (from, to) => joined(older, origin.get(from), origin.get(to))), removed: edges(older, wasClear, (from, to) => joined(newer, successor.get(from), successor.get(to))) },
    entryPoints: { added: left(newer, older, isClear, fresh), removed: left(older, newer, wasClear, gone) },
    dependencies: { added: less(newer, older), removed: less(older, newer) },
    modules: newer.modules.map(({ path }) => path).filter((path) => touched.has(path)),
  };
}
