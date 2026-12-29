/**
 * A change told as a series of steps: what is different between two commits, why
 * it matters to the code around it, and the lines to compare. Everything said is
 * read from the two indexes and their texts.
 */
import { baseName, directoryOf } from "./classify.js";
import { compareProjects, hasRoom, isOtherHead, packagesOf, type Comparison, type SymbolPair } from "./diff.js";
import { shortHash } from "./hash.js";
import { diffLines, type Hunk } from "./lines.js";
import { sentenceList, tick } from "./modules.js";
import { closing, doingIt, isCallable, isType, parametersOf, parameterTexts, Project, projectOf, sameSymbol, spanOf, type Declared } from "./project.js";
import { Examiner, hasWord, isConstructor, isPlain, returnTypeOf } from "./question-forms.js";
import { languageName } from "./tour.js";
import {
  CODEBASE_SCHEMA_VERSION, type ChangeStep, type ChangeStepKind, type ChangeWalkthrough, type Citation, type CodebaseIndex, type CodebaseTour, type FileTexts,
  type IndexedSymbol, type QuestionBank,
} from "./types.js";
import { MAX_EXCERPT_LINES } from "./validate.js";
import { wordingOf, type Wording } from "./wording.js";

/** One commit: its index and the texts at hand. */
export interface ChangeSide {
  index: CodebaseIndex;
  files: FileTexts;
}

export interface BuildChangeOptions {
  /** A tour made before the change; its stops whose lines changed are listed in `affected`. */
  tour?: CodebaseTour;
  /** Questions made before the change; likewise. */
  questions?: QuestionBank;
}

/** More steps than this nobody follows; the summary says how much there is in all. */
const MAX_STEPS = 20;
/** Lines shown around a change in a long function. */
const CONTEXT = 4;

interface Lines { file: number; startLine: number; endLine: number }
interface Draft {
  kind: ChangeStepKind;
  /** How much it changes for the rest of the code. */
  weight: number;
  title: string;
  what: string;
  why: string[];
  /** Where it is: in the newer commit, or in the older one when nothing is left of it. */
  file: number;
  isGone?: true;
  /** Lead symbol, or what else tells this step from others about the file. */
  about: string;
  /** The declaration that came or went. */
  on?: Declared;
  symbols: string[];
  before: Lines | null;
  after: Lines | null;
}

/** What happened inside one declaration that is in both versions: newer lines that came and older ones that went. */
export interface Touched extends SymbolPair { added: number[]; removed: number[]; /** Whether more than a comment or the layout is different. */ isCode: boolean }

/** "line 18", or "lines 18 and 21". */
const lines = (all: readonly number[]) => { const each = [...new Set(all)]; return `line${each.length > 1 ? "s" : ""} ${sentenceList(each.map(String))}`; };
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** Up to three names of tests, as they are written. */
const quoted = (names: readonly string[]) => `${sentenceList(names.slice(0, 3).map((name) => /\s/.test(name) ? `“${name}”` : tick(name)))}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
/** Whether lines can be repeated in a sentence. */
const canQuote = (...texts: readonly string[]) => texts.every((text) => text !== "" && text.length <= 140 && !/[\u0000-\u001f\u007f]/.test(text.replaceAll("\t", " ")));
const EXPECTED = "A test says what has to come out. Compare it with the code.";
/** The name a line of a type declares: `limit?: number;`, `pub size: usize,`, `Name string`, `private int size;`. */
const MEMBER = /^\s*(?:(?:readonly|pub(?:\([^)]*\))?|public|private|protected|internal|static|val|var|let|const|final|mut|case|declare)\s+)*(?:([A-Za-z_$][\w$]*)[?!]?\s*:(?![:=])|(?:[A-Za-z_][\w.:]*(?:<[^;()]*>)?(?:\[\])*[*&?]*\s+)[*&]?([A-Za-z_]\w*)\s*(?:=[^=].*)?;|([A-Z]\w*)\s+[\w[\]*.]+\s*$)/;
const BRANCH = /^(?:\}\s*)?(?:else\s+)?(?:if|elif|elsif|unless|guard|while|when|switch|match)\b/;

/**
 * Tell what changed between two commits, the most consequential first. Without
 * an older side everything is new, as in a repository's first commit. Steps show
 * lines of a commit only when its text is at hand.
 */
export function buildChangeWalkthrough(older: ChangeSide | undefined, newer: ChangeSide, options: BuildChangeOptions = {}): ChangeWalkthrough {
  const [was, now] = sidesOf(older, newer);
  const change = readChange(was, now);
  const drafts = arrange(new Reviewer(change).drafts());
  const { index } = now;
  const { files } = change;
  const touched = new Set([...files.added, ...files.modified.map(({ to }) => to), ...files.moved.map(({ to }) => to)].map((at) => index.modules[index.files[at]!.module]!.path));
  for (const at of [...files.removed, ...files.moved.map(({ from }) => from)]) touched.add(was.index.modules[was.file(at).module]!.path);
  const isStale = staleness(change);
  return {
    schemaVersion: CODEBASE_SCHEMA_VERSION, repo: { owner: index.repo.owner, name: index.repo.name }, from: older ? older.index.repo.sha : null, to: index.repo.sha,
    title: older ? `What changed in ${index.repo.name}` : `How ${index.repo.name} began`,
    summary: summarise(change, drafts, older !== undefined),
    steps: withOwnIds(drafts.map((draft) => finish(change, draft))),
    affected: {
      modules: index.modules.map(({ path }) => path).filter((path) => touched.has(path)),
      stops: (options.tour?.stops ?? []).filter(({ citation }) => isStale(citation)).map(({ id }) => id),
      questions: (options.questions?.questions ?? []).filter(({ citations }) => citations.some(isStale)).map(({ id }) => id),
    },
  };
}

/** Both commits as projects. Before a first commit there was nothing. */
export function sidesOf(older: ChangeSide | undefined, newer: ChangeSide): [was: Project, now: Project] {
  return [older ? projectOf(older.index, older.files) : new Project({ ...newer.index, files: [], modules: [], entryPoints: [], hotPaths: [], cycles: [], dependencies: [], skipped: [] }, new Map()), projectOf(newer.index, newer.files)];
}

/** A comparison with the lines that differ in each file. */
export interface Change extends Comparison {
  /** By position of the newer file; only for files whose two texts are at hand. */
  hunks: ReadonlyMap<number, readonly Hunk[]>;
}

export function readChange(was: Project, now: Project): Change {
  const comparison = compareProjects(was, now);
  const hunks = new Map<number, readonly Hunk[]>();
  for (const { from, to } of [...comparison.files.modified, ...comparison.files.moved]) if (was.lines(from).length && now.lines(to).length) hunks.set(to, diffLines(was.lines(from), now.lines(to)));
  return { ...comparison, hunks };
}

/** The innermost declaration around each line, its comment included. */
function ownersIn(project: Project, file: number): Array<IndexedSymbol | undefined> {
  const owners: Array<IndexedSymbol | undefined> = [];
  for (const symbol of project.symbols(file).filter(({ kind }) => kind !== "heading").sort((a, b) => spanOf(b) - spanOf(a) || a.line - b.line)) {
    const { startLine, endLine } = project.range(file, symbol);
    for (let line = startLine; line <= endLine; line += 1) owners[line] = symbol;
  }
  return owners;
}

/** The declarations of both commits in which lines differ, by the newer one. */
export function traceChange({ older: was, newer: now, symbols, files, hunks }: Change): ReadonlyMap<IndexedSymbol, Touched> {
  const touched = new Map<IndexedSymbol, Touched>();
  const partner = new Map([...symbols.kept, ...symbols.moved].flatMap((pair) => [[pair.to.symbol, pair] as const, [pair.from.symbol, pair] as const]));
  const read = [new Map<number, Wording>(), new Map<number, Wording>()] as const;
  const wording = (project: Project, file: number) => { const known = read[project === now ? 1 : 0]; const made = known.get(file) ?? wordingOf(project, file); known.set(file, made); return made; };
  for (const { from, to } of [...files.modified, ...files.moved]) {
    const [before, after] = [ownersIn(was, from), ownersIn(now, to)];
    const put = (side: "added" | "removed", project: Project, file: number, owner: IndexedSymbol | undefined, line: number) => {
      const pair = owner && partner.get(owner);
      if (!pair || !project.lines(file)[line - 1]?.trim()) return;
      const seen = touched.get(pair.to.symbol) ?? { ...pair, added: [], removed: [], isCode: false };
      seen[side].push(line);
      seen.isCode ||= wording(project, file).isCode(line);
      touched.set(pair.to.symbol, seen);
    };
    for (const hunk of hunks.get(to) ?? []) {
      for (let line = hunk.from + 1; line <= hunk.to; line += 1) put("removed", was, from, before[line], line);
      for (let line = hunk.newFrom + 1; line <= hunk.newTo; line += 1) put("added", now, to, after[line], line);
    }
  }
  // Moving a line break is no change to what the code does.
  for (const one of touched.values()) if (one.isCode && wording(was, one.from.file).of(one.from.symbol) === wording(now, one.to.file).of(one.to.symbol)) one.isCode = false;
  return touched;
}

/** Whether a line of the newer commit was not there before. */
export function isNewLine({ files, hunks }: Change, file: number, line: number): boolean {
  return files.added.includes(file) || (hunks.get(file) ?? []).some(({ newFrom, newTo }) => newFrom < line && line <= newTo);
}

/** Whether the head of a declaration says something else now. What stands before it can change how a head is understood, but not what it says. */
export function isRedeclared({ older, newer }: Pick<Change, "older" | "newer">, pair: SymbolPair): boolean {
  if (!isOtherHead(pair)) return false;
  const { from, to } = pair;
  const squash = (text: string) => text.replace(/\s+/g, "");
  const length = Math.max(squash(from.symbol.signature!).length, squash(to.symbol.signature!).length);
  const head = (project: Project, { file, symbol }: Declared) => {
    let text = "";
    for (const line of project.lines(file).slice(symbol.line - 1, symbol.endLine)) { if (text.length >= length) break; text += squash(line); }
    return text;
  };
  const [before, after] = [head(older, from), head(newer, to)];
  return !before || !after || before !== after;
}

/** A declaration with its head as the file has it, where the index had to cut that short. */
export function wholeHead(project: Project, { file, symbol }: Declared): IndexedSymbol {
  if (!symbol.signature?.endsWith("…")) return symbol;
  const code = project.code(file, symbol.line, Math.min(symbol.endLine, symbol.line + 30));
  const open = code.indexOf("(", Math.max(0, code.indexOf(symbol.name)));
  const start = project.analysis(file)?.lineStarts[symbol.line - 1];
  if (open < 0 || start === undefined) return symbol;
  return { ...symbol, signature: project.text(file).slice(start, start + closing(code, open)).replace(/\s+/g, " ").trim() };
}

/** What `type Mode = "add" | "find"` lists; null when a head lists nothing. */
export function casesOf(head: string): string[] | null {
  return head.endsWith("…") || !/^(?:export\s+)?type\b[^=]*=/.test(head) ? null : head.slice(head.indexOf("=") + 1).split("|").map((part) => part.trim()).filter(Boolean);
}

// ---- Finding the steps ----

const isShort = (symbol: IndexedSymbol) => spanOf(symbol) < 4;

/** Whether a call may leave a parameter out, by how it is written: with a default, a question mark, or taking what is left over. */
export function canLeaveOut(parameter: string, language: string | null): boolean {
  let flat = parameter;
  for (let last = ""; last !== flat;) { last = flat; flat = flat.replace(/\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}|<[^<>]*>/g, ""); }
  return /(?<![=!<>])=(?![=>])|\.\.\.|^\*|[\w$]\?\s*:|^(?:params|vararg)\b/.test(flat) || (language === "ruby" && /^&|^\w+:\s*\S/.test(flat));
}

class Reviewer {
  private readonly now: Project;
  private readonly was: Project;
  private readonly newer: Examiner;
  private readonly older: Examiner;
  private readonly touched: ReadonlyMap<IndexedSymbol, Touched>;
  private readonly told = new Set<IndexedSymbol>();
  /** Nothing came before, so that a thing is new goes without saying. */
  private readonly isFirst: boolean;

  constructor(private readonly change: Change) {
    this.now = change.newer;
    this.was = change.older;
    this.isFirst = !this.was.index.files.length;
    const main = (project: Project) => project.index.files.map((_, at) => at).filter((at) => project.isMain(at) && project.file(at).code > 0);
    this.newer = new Examiner(this.now, "change", main(this.now));
    this.older = new Examiner(this.was, "change", main(this.was));
    this.touched = traceChange(change);
  }

  drafts(): Draft[] {
    const steps = [...this.waysIn(), ...this.heads(), ...this.movedFiles(), ...this.movedSymbols(), ...this.arrivals(), ...this.departures(), ...this.edits(), ...this.packages()];
    const known = new Set(steps.map(({ file, isGone }) => isGone ? -1 : file));
    steps.push(...this.otherFiles(known));
    this.addLinks(steps);
    return this.fold(steps);
  }

  // ---- Saying who needs it ----

  private name(on: Declared): string { return this.newer.name(on); }
  private path(file: number): string { return this.newer.path(file); }
  private main(file: number): boolean { return this.now.isMain(file); }

  /** "`main` calls it on line 16 of `src/cli.ts`, and 2 more functions do." */
  private usage(examiner: Examiner, on: Declared): { text: string; count: number; isNew: boolean } | null {
    const users = examiner.usersOf(on, true).filter(({ from }) => from.symbol.name !== from.symbol.parent);
    const [first] = users;
    if (first) {
      const others = users.length - 1;
      return { text: `${examiner.name(first.from)} ${doingIt(first.use)} on line ${first.use.line} of ${first.from.file === on.file ? "the same file" : examiner.path(first.from.file)}${others ? `, and ${others === 1 ? "one more function does" : `${others} more functions do`} too` : ""}`, count: users.length, isNew: examiner === this.newer && this.isNewLine(first.from.file, first.use.line) };
    }
    const { project } = examiner;
    const takers = project.users(on.file).filter(({ from, names }) => project.isMain(from) && names.includes(on.symbol.parent ?? on.symbol.name));
    const [taker] = takers;
    if (on.symbol.parent) {
      const holder = project.symbols(on.file).find((symbol) => symbol.name === on.symbol.parent && isType(symbol));
      const whole = holder && examiner.usersOf({ file: on.file, symbol: holder }, true)[0];
      return whole ? { text: `It is part of ${tick(holder.name)}, which ${examiner.name(whole.from)} ${whole.use.how === "creates" ? "creates" : "uses"} on line ${whole.use.line} of ${whole.from.file === on.file ? "the same file" : examiner.path(whole.from.file)}`, count: 1, isNew: false } : null;
    }
    if (!taker) {
      // Handed on as a value, or used by code outside every function.
      const line = this.mention(project, on);
      return line === undefined ? null : { text: `Line ${line} of the same file uses it`, count: 1, isNew: examiner === this.newer && this.isNewLine(on.file, line) };
    }
    return { text: `${examiner.path(taker.from)} takes it in on line ${taker.line}${takers.length > 1 ? `, and so ${takers.length === 2 ? "does one more file" : `do ${takers.length - 1} more files`}` : ""}`, count: takers.length, isNew: examiner === this.newer && this.isNewLine(taker.from, taker.line) };
  }

  /** The first line of its own file, outside the declaration itself, that names it. */
  private mention(project: Project, { file, symbol }: Declared): number | undefined {
    if (project.symbols(file).filter(({ name }) => name === symbol.name).length > 1) return undefined;
    const row = this.codeLines(project, file).findIndex((code, at) => (at + 1 < symbol.line || at + 1 > symbol.endLine) && hasWord(code, symbol.name));
    return row < 0 ? undefined : row + 1;
  }
  private readonly split = new Map<string, readonly string[]>();
  private codeLines(project: Project, file: number): readonly string[] {
    const key = `${project === this.now} ${file}`;
    const known = this.split.get(key) ?? (project.analysis(file)?.masked ?? "").split("\n");
    this.split.set(key, known);
    return known;
  }

  private isNewLine(file: number, line: number): boolean { return isNewLine(this.change, file, line); }

  /** The declaration a way in leads to. */
  private starter({ file, line }: { file: number; line?: number }): IndexedSymbol | undefined {
    return (line === undefined ? undefined : this.now.enclosing(file, line)) ?? this.now.symbols(file).find((one) => isCallable(one) && one.name === "main");
  }
  /** "`jot` starts here." */
  private entry(file: number, symbol: IndexedSymbol): string | null {
    const found = this.now.index.entryPoints.find((entry) => entry.file === file && this.starter(entry) === symbol);
    return found ? found.kind === "bin" ? `${tick(found.name)} starts here.` : found.kind === "exports" ? `Whoever uses ${tick(found.name)} meets this first.` : "The program starts here." : null;
  }

  /** A test that names a declaration, a changed one before others. */
  private test(on: Declared): { text: string; isChanged: boolean } | null {
    const { files } = this.now.index;
    const { name } = on.symbol;
    if (isPlain(on.symbol) || name.length < 4) return null;
    const changed = new Set([...this.change.files.added, ...this.change.files.modified.map(({ to }) => to)]);
    const tests = files.flatMap(({ category, covers }, at) => category === "test" && covers?.includes(on.file) ? [at] : []).sort((a, b) => Number(changed.has(b)) - Number(changed.has(a)) || a - b).slice(0, 20);
    const at = tests.find((test) => hasWord(this.now.analysis(test)?.masked ?? "", name));
    return at === undefined ? null : { text: `${this.path(at)} checks it${this.isFirst || !changed.has(at) ? "" : `, and that test ${this.change.files.added.includes(at) ? "is new" : "changed"} too`}.`, isChanged: changed.has(at) };
  }

  /** Whether any other code still says a name. */
  private isSaid(name: string, except: number): boolean {
    return this.now.index.files.some(({ category }, at) => at !== except && (category === "source" || category === "test") && hasWord(this.now.text(at), name));
  }

  /** Why a declaration that is there now matters. */
  private worth(on: Declared, isNew: boolean): { text: string[]; count: number } {
    const usage = this.usage(this.newer, on);
    const entry = this.entry(on.file, on.symbol);
    const test = this.test(on);
    const text = [entry, usage ? `${usage.text}.${isNew || !usage.isNew ? "" : " That line changed too."}` : null].filter((one): one is string => one !== null);
    if (!text.length && isNew && !this.isFirst && !isConstructor(on.symbol) && !this.isSaid(on.symbol.name, on.file)) text.push(this.main(on.file) ? "Nothing else in the project uses it yet." : "Nothing else mentions it.");
    if (test) text.push(test.text);
    return { text, count: usage?.count ?? 0 };
  }

  private job(on: Declared): string | null { const job = this.newer.job(on); return job && `“${job}”`; }
  private title(path: string): string { return tick(path.length > 60 ? baseName(path) : path); }

  // ---- Changes to what others see ----

  private waysIn(): Draft[] {
    const { index } = this.now;
    const other = this.was.index.entryPoints;
    const isSame = (kind: string, name: string) => other.find((one) => one.kind === kind && one.name === name);
    // Without an older commit, or with a list too long to be whole, a way in is not known to be new.
    const isKnown = (file: number) => this.change.areWaysKnown && (this.change.origin.has(file) || this.change.files.added.includes(file));
    const found: Draft[] = [];
    for (const { kind, name, file, line = 1, reason } of index.entryPoints) {
      const old = isSame(kind, name);
      const isElsewhere = old && this.change.origin.get(file) !== old.file && other.filter((one) => one.kind === kind && one.name === name).length === 1 && index.entryPoints.filter((one) => one.kind === kind && one.name === name).length === 1;
      if ((old && !isElsewhere) || !isKnown(file) || kind === "convention" || kind === "script" || found.length >= 3 || !this.now.lines(file).length || (kind === "main-function" && index.entryPoints.some((one) => one.file === file && one.kind === "bin"))) continue;
      const symbol = this.starter({ file, line });
      const lead = symbol && this.now.range(file, symbol);
      const after = lead ? { file, ...lead } : { file, startLine: Math.max(1, line - 1), endLine: Math.min(this.now.lines(file).length, line + 20) };
      const calls = symbol && isCallable(symbol) ? this.newer.steps({ file, symbol }).slice(0, 3).map((step) => step.name) : [];
      const how = kind === "bin" ? `Typing ${tick(name)} in a terminal` : kind === "exports" ? `Importing ${tick(name)}` : "Starting the program";
      if (symbol) this.told.add(symbol);
      found.push({
        kind: "entry-point", weight: 95 - found.length, file, about: `${kind} ${name}`, symbols: symbol ? [symbol.name] : [], before: old ? this.head(this.was, old.file, old.line) : null, after,
        title: old ? `${tick(name)} starts in another file` : kind === "exports" ? `${tick(name)} can be imported` : this.isFirst ? kind === "bin" ? `${tick(name)} starts here` : "The program starts here" : kind === "bin" ? `${tick(name)} is a new command` : `${tick(name)} is a new way in`,
        what: `${how} ${kind === "exports" ? "gives you" : "runs"} ${this.path(file)}${old ? `, where it used to ${kind === "exports" ? "give you" : "run"} ${this.older.path(old.file)}` : ""}.${/[.!?]$/.test(reason) ? ` ${reason}` : ` ${reason}.`}`,
        why: [calls.length ? `From there it goes on to ${sentenceList(calls)}.` : "", old ? "" : index.entryPoints.length > 1 && other.length ? "It is one more place where the program can start." : ""].filter(Boolean),
      });
    }
    for (const { kind, name, file, line } of other) {
      if (kind === "convention" || kind === "script" || index.entryPoints.some((one) => one.kind === kind && one.name === name) || !this.change.areWaysKnown || !this.change.files.removed.includes(file) || found.length >= 4) continue;
      found.push({ kind: "entry-point", weight: 88, file, isGone: true, about: `gone ${kind} ${name}`, symbols: [], before: this.head(this.was, file, line), after: null, title: `${tick(name)} is gone`, what: `${kind === "exports" ? `${tick(name)} can no longer be imported` : `${tick(name)} no longer starts anything`}. It used to ${kind === "exports" ? "give you" : "run"} ${this.older.path(file)}.`, why: ["Whoever still uses it gets an error."] });
    }
    return found;
  }

  private head(project: Project, file: number, line = 1): Lines | null {
    const count = project.lines(file).length;
    return count ? { file, startLine: Math.min(Math.max(1, line), count), endLine: Math.min(count, Math.max(1, line) + 19) } : null;
  }

  /** Declarations that are called or written differently now. */
  private heads(): Draft[] {
    const found: Draft[] = [];
    for (const pair of [...this.change.symbols.kept, ...this.change.symbols.moved].filter((one) => isRedeclared(this.change, one) || this.isOtherAfterCut(one))) {
      const { to } = pair;
      const { symbol, file } = to;
      const isInner = symbol.kind === "variable" || (symbol.kind === "constant" && !symbol.exported);
      if (this.now.file(file).category === "test" || isInner) continue;
      const [title, what, note] = this.head2head(pair);
      const { text, count } = this.worth(to, false);
      this.told.add(symbol);
      found.push({
        kind: "signature", weight: (this.main(file) ? 50 : 22) + 4 * Math.min(8, count) + (isCallable(symbol) ? 8 : 0) + (symbol.exported ? 4 : 0) - (symbol.kind === "constant" ? 20 : 0),
        file, about: this.newer.key(to), symbols: [symbol.name], title, what, why: [...(note && count ? [note] : []), ...text], ...this.ranges(pair),
      });
    }
    // One declaration went and another came with the same lines under it: it has a new name.
    for (const { from, to } of this.renames()) {
      const { text, count } = this.worth(to, false);
      this.told.add(from.symbol).add(to.symbol);
      for (const { symbol } of this.change.symbols.added) if (symbol.parent === to.symbol.name && isType(to.symbol)) this.told.add(symbol);
      for (const { symbol } of this.change.symbols.removed) if (symbol.parent === from.symbol.name && isType(from.symbol)) this.told.add(symbol);
      found.push({
        kind: "signature", weight: (this.main(to.file) ? 46 : 20) + 4 * Math.min(8, count), file: to.file, about: `name ${this.newer.key(to)}`, symbols: [to.symbol.name, from.symbol.name], title: `${this.older.name(from)} is now called ${this.name(to)}`,
        what: `${this.older.name(from)} has a new name, ${this.name(to)}. It is still declared in ${this.path(to.file)}.`, why: [...text, "Code that uses the old name has to change with it."], ...this.ranges({ from, to }),
      });
    }
    return found;
  }

  private renames(): SymbolPair[] {
    const { added, removed } = this.change.symbols;
    const text = (project: Project, { file, symbol }: Declared) => project.lines(file).slice(symbol.line - 1, symbol.endLine).map((line) => line.trim()).filter(Boolean);
    const taken = new Set<Declared>();
    return added.filter(({ symbol }) => (isCallable(symbol) || isType(symbol)) && spanOf(symbol) > 2).flatMap((to) => {
      const origin = this.change.origin.get(to.file);
      const mine = text(this.now, to);
      const [best] = removed.filter((from) => from.file === origin && !taken.has(from) && from.symbol.kind === to.symbol.kind && from.symbol.parent === to.symbol.parent && spanOf(from.symbol) > 2).map((from) => {
        const lines = text(this.was, from).map((line) => line.replaceAll(from.symbol.name, to.symbol.name));
        const changed = diffLines(lines, mine).reduce((sum, hunk) => sum + hunk.to - hunk.from, 0);
        return { from, part: (lines.length - changed) / Math.max(lines.length, mine.length, 1) };
      }).sort((a, b) => b.part - a.part);
      if (!best || best.part < 0.65) return [];
      taken.add(best.from);
      return [{ from: best.from, to }];
    });
  }

  /** How two heads of one declaration differ: a title, a description, and what that means for whoever calls it. */
  private head2head({ from, to }: SymbolPair): [title: string, what: string, note: string | null] {
    const name = this.name(to);
    const [language, before, after] = [this.now.file(to.file).language, from.symbol.signature!, to.symbol.signature!];
    const heads = before === after ? "The rest of its head is as it was." : `It was declared as ${tick(before)}. Now it is ${tick(after)}.`;
    if (to.symbol.kind === "constant" || to.symbol.kind === "variable") {
      const value = (head: string) => head.slice(head.indexOf("=") + 1).trim();
      if (before.includes("=") && after.includes("=")) return [`${name} has another value`, `${name} was ${tick(value(before))}, and is ${tick(value(after))} now.`, null];
      return [`${name} is declared differently`, `${name} is declared differently. ${heads}`, null];
    }
    const [allowed, allows] = [casesOf(before), casesOf(after)];
    if (allowed && allows && allows.length + allowed.length > 2 && [...allowed, ...allows].every((part) => /^(?:"[^"]*"|'[^']*'|[\w.]+)$/.test(part))) {
      const [more, less] = [allows.filter((part) => !allowed.includes(part)), allowed.filter((part) => !allows.includes(part))];
      if (more.length + less.length) return [`${name} ${more.length ? "now allows" : "no longer allows"} ${sentenceList((more.length ? more : less).slice(0, 3).map(tick))}`, `${name} ${[more.length ? `now allows ${sentenceList(more.map(tick))}` : "", less.length ? `no longer allows ${sentenceList(less.map(tick))}` : ""].filter(Boolean).join(", and ")}. ${heads}`, less.length ? "Code that still uses the old value has to change." : "Code that tells the values apart has one more to deal with."];
    }
    if (!isCallable(to.symbol)) return [`${name} is declared differently`, `${name} is declared differently. ${heads}`, null];
    const whole = wholeHead(this.now, to);
    const [old, fresh] = [parametersOf(wholeHead(this.was, from), language), parametersOf(whole, language)];
    if (old && fresh) {
      const [gained, lost] = [fresh.filter((one) => !old.includes(one)), old.filter((one) => !fresh.includes(one))];
      // The first argument that was there before and now comes after a new one.
      const pushed = fresh.slice(Math.min(...gained.map((one) => fresh.indexOf(one)).filter((at) => at >= 0), fresh.length)).find((one) => old.includes(one));
      const texts = parameterTexts(whole)!;
      const isOptional = gained.every((one) => canLeaveOut(texts[fresh.indexOf(one)]!, language));
      if (gained.length && !lost.length) {
        return [`${name} takes ${gained.length === 1 ? "one more argument" : `${gained.length} more arguments`}`, `${name} takes ${sentenceList(gained.map(tick))} as well. ${heads}`,
          !isOptional ? `Every call has to pass ${sentenceList(gained.map(tick))} now.` : pushed ? `${tick(gained[0]!)} comes before ${tick(pushed)}, so a call that passes ${tick(pushed)} has to change.` : `A call may leave ${sentenceList(gained.map(tick))} out, so old calls still work.`];
      }
      if (lost.length && !gained.length) return [`${name} takes ${lost.length === 1 ? "one argument" : `${lost.length} arguments`} less`, `${name} no longer takes ${sentenceList(lost.map(tick))}. ${heads}`, "A call that still passes it has to change."];
      if (gained.length && lost.length) return [`${name} takes ${sentenceList(gained.map(tick))} instead of ${sentenceList(lost.map(tick))}`, `${name} takes ${sentenceList(gained.map(tick))} where it took ${sentenceList(lost.map(tick))}. ${heads}`, "Every call has to fit the new head."];
      if (old.join() !== fresh.join()) return [`${name} takes its arguments in another order`, `${name} takes ${sentenceList(fresh.map(tick))}, in that order. ${heads}`, "A call that keeps the old order passes the wrong things."];
    }
    const [gave, gives] = [returnTypeOf(before, from.symbol.name, language ?? ""), returnTypeOf(after, to.symbol.name, language ?? "")];
    const isAsync = (head: string) => /^(?:[\w@]+\s+)*?async\b/.test(head);
    if (!isAsync(before) && isAsync(after)) return [`${name} now has to be waited for`, `${name} is ${tick("async")} now. ${heads}`, "Whoever calls it gets a promise first, and the result later."];
    if (gave && gives && gave !== gives) return [`${name} gives back something else`, `${name} gives back ${tick(gives)} now, not ${tick(gave)}. ${heads}`, "Whoever uses the result has to handle the new kind."];
    return [`${name} is declared differently`, `${name} is declared differently. ${heads}`, null];
  }

  /** Whether two long heads that look alike differ in the part that the index had to cut off. */
  private isOtherAfterCut({ from, to }: SymbolPair): boolean {
    if (!isCallable(to.symbol) || !to.symbol.signature?.endsWith("…") || !this.was.lines(from.file).length || !this.now.lines(to.file).length) return false;
    const [old, fresh] = [parameterTexts(wholeHead(this.was, from)), parameterTexts(wholeHead(this.now, to))];
    return old !== null && fresh !== null && old.join() !== fresh.join();
  }

  // ---- Things that came, went or moved ----

  private arrivals(): Draft[] {
    const { added } = this.change.symbols;
    const { files } = this.change;
    const found: Draft[] = [];
    const modules = new Set(this.was.index.modules.map(({ path }) => path));
    for (const file of files.added) {
      const { path, category, language, module, lines } = this.now.file(file);
      if (category !== "source" || !this.now.lines(file).length) continue;
      const all = this.now.symbols(file).filter(({ kind, name, parent }) => kind !== "heading" && kind !== "variable" && name !== parent);
      const offered = all.filter((symbol) => symbol.parent === undefined && symbol.exported);
      const ranked = (offered.length ? offered : all.filter(({ parent }) => parent === undefined)).map((symbol) => ({ symbol, value: 3 * this.now.uses(file, symbol) + (isCallable(symbol) || isType(symbol) ? 2 : 0) + (symbol.doc ? 1 : 0) + Math.min(3, spanOf(symbol) / 15) })).sort((a, b) => b.value - a.value || a.symbol.line - b.symbol.line).map(({ symbol }) => symbol);
      const [lead] = ranked;
      if (lead && this.told.has(lead)) continue;
      const on = lead && { file, symbol: lead };
      const { text, count } = on ? this.worth(on, true) : { text: [], count: 0 };
      const users = this.now.users(file);
      const home = this.now.index.modules[module]!;
      const isFirst = !modules.has(home.path) && home.files > 1 && files.added.filter((at) => this.now.file(at).module === module).length === home.files && home.path !== ".";
      const others = ranked.slice(1, 4).map(({ name }) => tick(name));
      const job = on ? this.job(on) : null;
      for (const symbol of all) this.told.add(symbol);
      found.push({
        kind: "added", weight: (this.main(file) ? 42 : 16) + 3 * Math.min(8, Math.max(count, users.length)) + (job ? 2 : 0) + (isFirst ? 6 : 0), file, about: "file", symbols: ranked.slice(0, 6).map(({ name }) => name),
        title: this.isFirst && lead ? `${this.title(path)} holds ${this.name({ file, symbol: lead })}` : `${this.title(path)} is new`,
        what: `${tick(path)} ${this.isFirst ? "came with the first commit" : "is new"}, with ${lead ? ranked.length > 4 ? `${this.name({ file, symbol: lead })} and ${ranked.length - 1} more, among them ${sentenceList(others)}` : sentenceList([this.name({ file, symbol: lead }), ...others]) : `${plural(lines, "line")}${language ? ` of ${languageName(language)}` : ""}`}.${job ? ` The comment on ${this.name(on!)} says: ${job}` : ""}`,
        why: [...(isFirst && !this.isFirst ? [`It starts a new part of the code, ${tick(home.path)}.`] : []), ...text.slice(0, 2), ...(!text.length && users.length ? [`${this.path(users[0]!.from)} uses it from line ${users[0]!.line} on.`] : [])],
        before: null, after: on ? { file, ...this.now.range(file, on.symbol) } : { file, startLine: 1, endLine: this.now.lines(file).length },
      });
    }
    const groups = new Map<number, Declared[]>();
    for (const one of added) {
      const { file, symbol } = one;
      if (this.told.has(symbol) || files.added.includes(file) || this.now.file(file).category === "test" || symbol.kind === "variable" || !this.now.lines(file).length) continue;
      // The members of a new type are part of it.
      if (symbol.parent !== undefined && added.some((other) => other.file === file && isType(other.symbol) && other.symbol.name === symbol.parent)) continue;
      groups.set(file, [...(groups.get(file) ?? []), one]);
    }
    for (const [file, all] of groups) {
      const value = (on: Declared) => (this.newer.usersOf(on).length ? 3 : 0) + (on.symbol.exported ? 2 : 0) + (on.symbol.doc ? 1 : 0) + (isCallable(on.symbol) || isType(on.symbol) ? 2 : 0) + Math.min(4, spanOf(on.symbol) / 10);
      const ranked = all.map((on) => ({ on, value: value(on) })).sort((a, b) => b.value - a.value || a.on.symbol.line - b.on.symbol.line).map(({ on }) => on);
      // A helper or constant that only one changed function needs is told with that function.
      const own = ranked.filter((on, order) => order === 0 || !isShort(on.symbol)).slice(0, 3);
      const rest = ranked.filter((on) => !own.includes(on)).slice(0, 4);
      own.forEach((on, order) => {
        const { symbol } = on;
        const { text, count } = this.worth(on, true);
        const job = this.job(on);
        const calls = isCallable(symbol) ? this.newer.steps(on).slice(0, 3).map(({ name }) => name) : [];
        const isForm = this.hasOtherForm(on, "to");
        const others = order === 0 ? [...new Set(rest.map((one) => this.name(one)))].filter((name) => name !== this.name(on)) : [];
        this.told.add(symbol);
        found.push({
          kind: "added", weight: (this.main(file) ? 40 : 18) + 3 * Math.min(8, count) + (symbol.exported ? 3 : 0) + (job ? 2 : 0) - (isShort(symbol) ? 8 : 0) - 4 * order, file, about: this.newer.key(on), on, symbols: [symbol.name, ...(order === 0 ? rest.map((one) => one.symbol.name) : [])],
          title: isForm ? `${this.name(on)} has one more form` : `${this.name(on)} is new`,
          what: `${isForm ? `${this.name(on)} in ${this.path(file)} has one more form${symbol.signature ? `, ${tick(symbol.signature)}` : ""}` : `${this.name(on)} is new in ${this.path(file)}`}.${job ? ` Its comment says: ${job}` : calls.length ? ` It calls ${sentenceList(calls)}.` : ""}${others.length ? ` ${sentenceList(others)} came with it.` : ""}`,
          why: text, before: null, after: { file, ...this.now.range(file, symbol) },
        });
      });
      for (const { symbol } of rest) this.told.add(symbol);
    }
    return found;
  }

  private departures(): Draft[] {
    const { removed } = this.change.symbols;
    const { files } = this.change;
    const found: Draft[] = [];
    /** What became of the code that used something. */
    const left = (on: Declared): { text: string[]; count: number } => {
      const users = this.older.usersOf(on);
      const [first] = users;
      if (!first) return { text: [], count: 0 };
      const { from } = first;
      const at = this.now.at(this.was.file(from.file).path);
      const still = at === undefined ? undefined : this.now.symbols(at).find(({ name, parent }) => name === from.symbol.name && parent === from.symbol.parent);
      const isWithout = still !== undefined && at !== undefined && !hasWord(this.now.code(at, still.line, still.endLine), on.symbol.name);
      const taken = still !== undefined && at !== undefined ? this.now.analysis(at)?.facts.imports.find(({ names, specifier }) => names.some(({ name }) => name === on.symbol.name) && (this.now.file(at).external ?? []).some((one) => specifier === one || specifier.startsWith(`${one}/`))) : undefined;
      return {
        count: users.length,
        text: [`${this.older.name(from)} used it, on line ${first.use.line} of ${this.older.path(from.file)}${taken ? `. Now it takes ${tick(on.symbol.name)} from ${tick(taken.specifier)}` : isWithout ? ", and now does without" : still === undefined ? ", and is gone too" : ""}.`],
      };
    };
    for (const file of files.removed) {
      const { path, category } = this.was.file(file);
      if (category !== "source") continue;
      const all = this.was.symbols(file).filter(({ kind, parent }) => kind !== "heading" && kind !== "variable" && parent === undefined);
      const [lead] = [...all].sort((a, b) => this.was.uses(file, b) - this.was.uses(file, a) || a.line - b.line);
      const on = lead && { file, symbol: lead };
      const { text, count } = on ? left(on) : { text: [], count: 0 };
      for (const { symbol } of removed) if (this.was.symbols(file).includes(symbol)) this.told.add(symbol);
      const names = all.slice(0, 4).map(({ name }) => tick(name));
      found.push({
        kind: "removed", weight: (this.was.isMain(file) ? 38 : 12) + 3 * Math.min(6, count), file, isGone: true, about: "file", symbols: all.slice(0, 6).map(({ name }) => name), title: `${this.title(path)} is gone`,
        what: `${tick(path)} was taken out${names.length ? `, and ${sentenceList(names)} with it` : ""}.`, why: text,
        before: on && this.was.lines(file).length ? { file, ...this.was.range(file, on.symbol) } : this.head(this.was, file), after: null,
      });
    }
    const groups = new Map<number, Declared[]>();
    for (const one of removed) {
      const { file, symbol } = one;
      if (this.told.has(symbol) || files.removed.includes(file) || this.was.file(file).category === "test" || symbol.kind === "variable") continue;
      if (symbol.parent !== undefined && removed.some((other) => other.file === file && isType(other.symbol) && other.symbol.name === symbol.parent)) continue;
      groups.set(file, [...(groups.get(file) ?? []), one]);
    }
    for (const [file, all] of groups) {
      const ranked = all.map((on) => ({ on, ...left(on) })).sort((a, b) => b.count - a.count || spanOf(b.on.symbol) - spanOf(a.on.symbol) || a.on.symbol.line - b.on.symbol.line);
      ranked.slice(0, 2).forEach(({ on, text, count }, order) => {
        const others = order === 0 ? ranked.slice(2, 6).map((one) => one.on) : [];
        const job = this.older.job(on);
        const isForm = this.hasOtherForm(on, "from");
        found.push({
          kind: "removed", on, weight: (this.was.isMain(file) ? 34 : 12) + 3 * Math.min(6, count) - (isShort(on.symbol) ? 4 : 0) - 3 * order, file, isGone: true, about: this.older.key(on), symbols: [on.symbol.name, ...others.map(({ symbol }) => symbol.name)], title: isForm ? `${this.older.name(on)} has one form less` : `${this.older.name(on)} is gone`,
          what: `${isForm ? `${this.older.name(on)} in ${this.older.path(file)} has one form less${on.symbol.signature ? `. It was ${tick(on.symbol.signature)}` : ""}` : `${this.older.name(on)} was taken out of ${this.older.path(file)}`}.${job ? ` Its comment said: “${job}”` : ""}${others.length ? ` ${sentenceList(others.map((one) => this.older.name(one)))} went too.` : ""}`,
          why: isForm ? [] : text, before: this.was.lines(file).length ? { file, ...this.was.range(file, on.symbol) } : null, after: null,
        });
      });
    }
    return found;
  }

  /** Whether a function of the same name and place is in both commits, so that only one of its forms came or went. */
  private hasOtherForm({ file, symbol }: Declared, side: "from" | "to"): boolean {
    return this.change.symbols.kept.some((pair) => pair[side].file === file && pair[side].symbol.name === symbol.name && pair[side].symbol.parent === symbol.parent);
  }

  private movedFiles(): Draft[] {
    return this.change.files.moved.filter(({ to }) => /^(?:source|test)$/.test(this.now.file(to).category)).map(({ from, to }): Draft => {
      const [old, fresh] = [this.was.file(from).path, this.now.file(to).path];
      const hunks = this.change.hunks.get(to) ?? [];
      const changed = hunks.reduce((sum, hunk) => sum + Math.max(hunk.to - hunk.from, hunk.newTo - hunk.newFrom), 0);
      const isSameFolder = directoryOf(old) === directoryOf(fresh);
      const users = this.now.users(to).map(({ from: user }) => user);
      const [lead] = this.now.symbols(to).filter(({ kind, parent }) => kind !== "heading" && parent === undefined).sort((a, b) => this.now.uses(to, b) - this.now.uses(to, a) || Number(isShort(a)) - Number(isShort(b)) || a.line - b.line);
      const was = lead && this.was.symbols(from).find(({ name, parent }) => name === lead.name && parent === lead.parent);
      return {
        kind: "moved", weight: (this.main(to) ? 30 : 10) + 2 * Math.min(8, users.length), file: to, about: "file", symbols: lead ? [lead.name] : [], title: isSameFolder ? `${tick(baseName(old))} is now called ${tick(baseName(fresh))}` : `${tick(baseName(fresh))} moved to ${directoryOf(fresh) ? tick(directoryOf(fresh)) : "the top folder"}`,
        what: `${tick(old)} is now ${tick(fresh)}${this.was.file(from).hash === this.now.file(to).hash ? ", with the same lines in it" : changed ? `, and ${plural(changed, "of its lines", "of its lines")} changed on the way` : ""}.`,
        why: users.length ? [`${sentenceList(users.slice(0, 3).map((user) => this.path(user)))}${users.length > 3 ? ` and ${users.length - 3} more` : ""} ${users.length === 1 ? "uses" : "use"} it, from the new place.`] : [],
        before: was && this.was.lines(from).length ? { file: from, ...this.was.range(from, was) } : this.head(this.was, from), after: lead && this.now.lines(to).length ? { file: to, ...this.now.range(to, lead) } : this.head(this.now, to),
      };
    });
  }

  private movedSymbols(): Draft[] {
    const routes = new Map<string, SymbolPair[]>();
    for (const pair of this.change.symbols.moved) {
      if (this.told.has(pair.to.symbol) || this.now.file(pair.to.file).category === "test") continue;
      const key = `${pair.from.file} ${pair.to.file}`;
      routes.set(key, [...(routes.get(key) ?? []), pair]);
    }
    return [...routes.values()].map((pairs): Draft => {
      const ranked = [...pairs].sort((a, b) => this.now.uses(b.to.file, b.to.symbol) - this.now.uses(a.to.file, a.to.symbol) || spanOf(b.to.symbol) - spanOf(a.to.symbol) || a.to.symbol.line - b.to.symbol.line);
      const [{ from, to }] = ranked as [SymbolPair];
      const others = ranked.slice(1);
      const { text, count } = this.worth(to, false);
      for (const pair of pairs) this.told.add(pair.to.symbol);
      return {
        kind: "moved", weight: (this.main(to.file) ? 30 : 10) + 3 * Math.min(6, count) + Math.min(6, others.length), file: to.file, about: this.newer.key(to), symbols: ranked.slice(0, 8).map((pair) => pair.to.symbol.name),
        title: `${this.name(to)}${others.length ? ` and ${others.length === 1 ? this.name(others[0]!.to) : `${others.length} more`}` : ""} moved to ${tick(baseName(this.now.file(to.file).path))}`,
        what: `${sentenceList(ranked.slice(0, 4).map((pair) => this.name(pair.to)))}${ranked.length > 4 ? ` and ${ranked.length - 4} more` : ""} ${pairs.length === 1 ? "is" : "are"} declared in ${this.path(to.file)} now, and no longer in ${this.older.path(from.file)}.`,
        why: text, before: this.was.lines(from.file).length ? { file: from.file, ...this.was.range(from.file, from.symbol) } : null, after: this.now.lines(to.file).length ? { file: to.file, ...this.now.range(to.file, to.symbol) } : null,
      };
    });
  }

  // ---- Changes inside ----

  private edits(): Draft[] {
    const found: Draft[] = [];
    for (const touched of this.touched.values()) {
      const { to, from, added, removed, isCode } = touched;
      const { symbol, file } = to;
      if (this.told.has(symbol) || this.now.file(file).category === "test") continue;
      const isInside = isCallable(symbol) || isType(symbol);
      const { title, what } = isCode ? this.edit(touched) : { title: `${this.name(to)} is explained differently`, what: `Only the comment or the layout of ${this.name(to)} changed. What it does is the same.` };
      const { text, count } = this.worth(to, false);
      const entry = this.entry(file, symbol);
      const size = added.length + removed.length;
      this.told.add(symbol);
      found.push({
        kind: "modified", weight: !isCode ? 4 : (this.main(file) ? 32 : 14) + 3 * Math.min(8, count) + Math.min(8, size / 3) + (entry ? 8 : 0) - (isInside ? 0 : 14), file, about: this.newer.key(to), symbols: [symbol.name], title, what,
        why: [...(isCode && !isConstructor(symbol) && this.job(to) ? [`Its job: ${this.job(to)}`] : []), ...text], ...this.ranges({ from, to }),
      });
    }
    return found;
  }

  /** What is different inside a declaration, by the most telling fact there is. */
  private edit({ from, to, added, removed }: Touched): { title: string; what: string } {
    const name = this.name(to);
    const [before, after] = [this.was.code(from.file, from.symbol.line, from.symbol.endLine), this.now.code(to.file, to.symbol.line, to.symbol.endLine)];
    const place = `in ${this.path(to.file)}`;
    const amount = `${added.length ? `${plural(added.length, "line")} ${added.length === 1 ? "is" : "are"} new` : ""}${added.length && removed.length ? ", and " : ""}${removed.length ? `${plural(removed.length, "line")} went` : ""}`;
    const counted = `Inside it, ${amount}.`;
    const isOne = added.length === 1 && removed.length === 1;
    const line = (project: Project, file: number, at: number) => project.lines(file)[at - 1]!.trim();
    const [old, fresh] = isOne ? [line(this.was, from.file, removed[0]!), line(this.now, to.file, added[0]!)] : ["", ""];
    const swap = isOne && canQuote(old, fresh) ? `Line ${added[0]} says ${tick(fresh)} now. It said ${tick(old)}.` : null;
    if (isCallable(to.symbol)) {
      const [had, has] = [this.older.steps(from), this.newer.steps(to)];
      const fresh = has.filter((step) => !hasWord(before, step.to.symbol.name));
      const gone = had.filter((step) => !hasWord(after, step.to.symbol.name));
      const list = (steps: typeof has) => sentenceList(steps.slice(0, 3).map((step) => step.name));
      if (fresh.length === 1 && gone.length === 1) return { title: `${name} calls ${fresh[0]!.name} instead of ${gone[0]!.name}`, what: `${name} ${place} calls ${fresh[0]!.name} on line ${fresh[0]!.line}, and no longer calls ${gone[0]!.name}. ${swap ?? counted}` };
      if (fresh.length) return { title: `${name} now calls ${list(fresh)}`, what: `${name} ${place} now calls ${list(fresh)}, on ${lines(fresh.slice(0, 3).map((step) => step.line))}${gone.length ? `, and no longer calls ${list(gone)}` : ""}. ${counted}` };
      if (gone.length) return { title: `${name} no longer calls ${list(gone)}`, what: `${name} ${place} no longer calls ${list(gone)}. ${swap ?? counted}` };
    }
    if (isType(to.symbol)) {
      const members = (project: Project, file: number, rows: readonly number[], elsewhere: string) => [...new Set(rows.flatMap((at) => MEMBER.exec(project.code(file, at, at).trimEnd())?.slice(1).find(Boolean) ?? []))].filter((one) => !hasWord(elsewhere, one));
      const [holds, lacks] = [members(this.now, to.file, added, before), members(this.was, from.file, removed, after)];
      if (holds.length || lacks.length) {
        const list = (all: readonly string[]) => `${sentenceList(all.slice(0, 4).map(tick))}${all.length > 4 ? ` and ${all.length - 4} more` : ""}`;
        return {
          title: holds.length ? `${name} now holds ${list(holds.slice(0, 2))}${holds.length > 2 ? " and more" : ""}` : `${name} no longer holds ${list(lacks.slice(0, 2))}${lacks.length > 2 ? " and more" : ""}`,
          what: `${name} ${place} ${[holds.length ? `now holds ${list(holds)}` : "", lacks.length ? `no longer holds ${list(lacks)}` : ""].filter(Boolean).join(", and ")}. ${counted}`,
        };
      }
    }
    // A type is as long as all its methods, which are told one by one.
    const isHere = (on: Declared, rows: readonly number[]) => (at: number) => !isType(on.symbol) || rows.includes(at);
    const others = (project: Project, on: Declared, elsewhere: string, isOn: (line: number) => boolean) => [...new Map(project.references(on.file, on.symbol).filter(({ certain, how, line: at, to: target }) => certain && isOn(at) && how !== "calls" && !hasWord(elsewhere, target.symbol.name) && !sameSymbol(target, on)).map((one) => [one.to.symbol.name, one])).values()];
    const [takes, drops] = [others(this.now, to, before, isHere(to, added)), others(this.was, from, after, isHere(from, removed))];
    if (takes.length) return { title: `${name} now uses ${tick(takes[0]!.to.symbol.name)}`, what: `${name} ${place} now uses ${sentenceList(takes.slice(0, 3).map((one) => tick(one.to.symbol.name)))}, on line ${takes[0]!.line}. ${swap ?? counted}` };
    if (drops.length) return { title: `${name} no longer uses ${tick(drops[0]!.to.symbol.name)}`, what: `${name} ${place} no longer uses ${sentenceList(drops.slice(0, 3).map((one) => tick(one.to.symbol.name)))}. ${swap ?? counted}` };
    if (swap) return { title: `One line of ${name} changed`, what: `One line of ${name} ${place} is different. ${swap}` };
    const known = new Set(before.split("\n").map((text) => text.trim()));
    const check = isCallable(to.symbol) ? added.map((at) => ({ at, code: this.now.code(to.file, at, at).trim() })).find(({ at, code }) => BRANCH.test(code) && !known.has(code) && canQuote(line(this.now, to.file, at))) : undefined;
    const checks = (code: string) => code.split("\n").filter((text) => BRANCH.test(text.trim())).length;
    if (check && checks(after) > checks(before)) return { title: `${name} checks one more thing`, what: `${name} ${place} has a new check on line ${check.at}: ${tick(line(this.now, to.file, check.at).replace(/\s*[{:]$/, ""))}. ${counted}` };
    const most = Math.max(added.length, removed.length);
    return { title: `${most === 1 ? "One line" : `${most} lines`} of ${name} changed`, what: `${name} ${place} was edited. ${counted}` };
  }

  /** Files whose changes no step has told yet: settings, documents, tests, and code outside every declaration. */
  private otherFiles(known: ReadonlySet<number>): Draft[] {
    const { files, hunks } = this.change;
    const found: Draft[] = [];
    const names = new Set([...this.told].map(({ name }) => name));
    for (const { to, from } of [...files.modified, ...files.moved.filter((pair) => !/^(?:source|test)$/.test(this.now.file(pair.to).category))]) {
      if (known.has(to) || !hunks.get(to)?.length) continue;
      const { path, category } = this.now.file(to);
      const [added, removed] = hunks.get(to)!.reduce(([plus, minus], hunk) => [plus + hunk.newTo - hunk.newFrom, minus + hunk.to - hunk.from], [0, 0]);
      const amount = `${added ? `${plural(added, "line")} ${added === 1 ? "is" : "are"} new` : ""}${added && removed ? ", and " : ""}${removed ? `${plural(removed, "line")} went` : ""}`;
      const only = added === 1 && removed === 1 ? { old: this.was.lines(from)[hunks.get(to)![0]!.from]!.trim(), fresh: this.now.lines(to)[hunks.get(to)![0]!.newFrom]!.trim(), line: hunks.get(to)![0]!.newFrom + 1 } : undefined;
      const swap = only && canQuote(only.old, only.fresh) ? `Line ${only.line} says ${tick(only.fresh)} now. It said ${tick(only.old)}.` : null;
      const span = { before: this.was.lines(from).length ? { file: from, startLine: 1, endLine: this.was.lines(from).length } : null, after: { file: to, startLine: 1, endLine: this.now.lines(to).length } };
      const heading = (project: Project, at: number) => new Set(project.symbols(at).filter(({ kind }) => kind === "heading").map(({ name }) => name));
      const [had, has] = [heading(this.was, from), heading(this.now, to)];
      const fresh = category === "docs" ? [...has].filter((title) => !had.has(title)) : [];
      const text = this.now.text(to);
      const cases = category === "test" ? this.testNames(to, hunks.get(to)!.flatMap(({ newFrom, newTo }) => Array.from({ length: newTo - newFrom }, (_, row) => newFrom + row + 1))) : [];
      const changedLines = hunks.get(to)!.flatMap((hunk) => this.now.lines(to).slice(hunk.newFrom, hunk.newTo)).join("\n");
      const said = category === "test" ? [...names].filter((name) => name.length > 3 && hasWord(changedLines, name)).slice(0, 3) : [];
      found.push({
        kind: "modified", weight: category === "test" ? 9 + 2 * said.length : category === "docs" ? (/^readme/i.test(path) ? 8 : 5) + (fresh.length ? 2 : 0) : category === "source" ? 20 : 7, file: to, about: "file", symbols: said,
        title: fresh.length ? `${tick(baseName(path))} has a new part, ${tick(fresh[0]!)}` : cases.length ? `${this.title(path)} has ${cases.length === 1 ? "a new test" : `${cases.length} new tests`}` : `${Math.max(added, removed) === 1 ? "One line" : `${Math.max(added, removed)} lines`} of ${this.title(path)} changed`,
        what: `${tick(path)} was edited. ${swap ?? `In it, ${amount}.`}${fresh.length > 1 ? ` New headings are ${sentenceList(fresh.slice(0, 4).map(tick))}.` : ""}${cases.length ? ` The new ${cases.length === 1 ? "test is" : "tests are"} ${quoted(cases)}.` : ""}`,
        why: category === "test" ? [said.length ? `The new lines check ${sentenceList(said.map(tick))}.` : "", EXPECTED] : category === "docs" ? [/^readme/i.test(path) ? "It is what most people read first." : "It is a text for people, so nothing runs differently."] : category === "source" && text ? this.fileUse(to) : [], ...span,
      });
    }
    for (const file of files.added) {
      const { path, category, lines, summary } = this.now.file(file);
      if (known.has(file) || category === "source" || !this.now.lines(file).length || (this.isFirst && category !== "test" && !/^readme/i.test(path))) continue;
      const said = category === "test" ? [...names].filter((name) => name.length > 3 && hasWord(this.now.analysis(file)?.masked ?? "", name)).slice(0, 3) : [];
      const cases = category === "test" ? this.testNames(file) : [];
      const title = category === "docs" ? this.now.symbols(file).find(({ kind }) => kind === "heading")?.name : undefined;
      found.push({
        kind: "added", weight: category === "test" ? 10 + 2 * said.length : category === "docs" ? 6 : 6, file, about: "file", symbols: said, title: `${this.title(path)} is new`,
        what: `${tick(path)} is new${title ? `, about ${tick(title)}` : `, with ${cases.length ? plural(cases.length, "test") : plural(lines, "line")}`}.${summary && !title && summary.split("`").length % 2 ? ` It says: “${summary}”` : ""}${cases.length ? ` It tests ${quoted(cases)}.` : ""}`,
        why: category === "test" ? [said.length ? `It checks ${sentenceList(said.map(tick))}.` : "", EXPECTED] : [], before: null, after: { file, startLine: 1, endLine: this.now.lines(file).length },
      });
    }
    for (const file of files.removed) {
      const { path, category } = this.was.file(file);
      if (category === "source") continue;
      found.push({ kind: "removed", weight: 6, file, isGone: true, about: "file", symbols: [], title: `${this.title(path)} is gone`, what: `${tick(path)} was taken out.`, why: [], before: this.head(this.was, file), after: null });
    }
    return found;
  }

  /** What the tests on some lines of a file are called, or all of them. */
  private testNames(file: number, rows?: readonly number[]): string[] {
    const isIn = rows && new Set(rows);
    const masked = this.codeLines(this.now, file);
    const written = this.now.lines(file).flatMap((text, row) => {
      if (isIn && !isIn.has(row + 1)) return [];
      const found = /^\s*(?:it|test|specify|scenario)(?:\.\w+)*(?:\s*\(\s*|\s+)(["'`])((?:(?!\1)[^\\]|\\.)+)\1/.exec(text);
      return found && /^\s*(?:it|test|specify|scenario)\b/.test(masked[row] ?? "") && !found[2]!.includes("${") ? [found[2]!.replace(/\\(.)/g, "$1").replaceAll("`", "'")] : [];
    }).filter((name) => canQuote(name));
    if (written.length) return written;
    return this.now.symbols(file).filter((symbol) => isCallable(symbol) && /^(?:test|Test)|Test$/.test(symbol.name) && (!isIn || isIn.has(symbol.line))).map(({ name }) => name);
  }

  private fileUse(file: number): string[] {
    const users = this.now.users(file).filter(({ from }) => this.main(from));
    return users.length ? [`${this.path(users[0]!.from)} uses this file${users.length > 1 ? `, and so ${users.length === 2 ? "does one more" : `do ${users.length - 1} more`}` : ""}.`] : [];
  }

  // ---- What the change means for the whole ----

  private packages(): Draft[] {
    if (!this.was.index.files.length || !hasRoom(this.was.index) || !hasRoom(this.now.index)) return [];
    const [had, has] = [packagesOf(this.was.index), packagesOf(this.now.index)];
    const report = (project: Project, names: string[], isGone: boolean) => names.flatMap((name): Draft[] => {
      const files = project.index.files.flatMap(({ category, external = [] }, at) => category === "source" && external.includes(name) && project.lines(at).length ? [at] : []);
      const [file] = files;
      const line = file === undefined ? undefined : project.analysis(file)?.facts.imports.find(({ specifier }) => specifier === name || specifier.startsWith(`${name}/`) || specifier.split(/[./:]/)[0] === name)?.line;
      if (file === undefined || line === undefined) return [];
      const path = tick(project.file(file).path);
      const at = { file, startLine: line, endLine: line };
      return [{
        kind: "dependency", weight: (isGone ? 24 : 34) + Math.min(6, files.length), file, ...(isGone ? { isGone: true as const } : {}), about: `package ${name}`, symbols: [], title: isGone ? `${tick(name)} is no longer needed` : `${tick(name)} is a new package here`,
        what: isGone ? `${tick(name)} is not used any more. ${path} imported it on line ${line}.` : `${path} imports ${tick(name)} on line ${line}. The project did not use that package before.`,
        why: [isGone ? "That is one thing less to install and keep up to date." : files.length > 1 ? `${files.length} files use it, and all of them now depend on code from outside.` : "It is one more thing to install and keep up to date."], before: isGone ? at : null, after: isGone ? null : at,
      }];
    });
    return [...report(this.now, [...has].filter((name) => !had.has(name)), false).slice(0, 4), ...report(this.was, [...had].filter((name) => !has.has(name)), true).slice(0, 2)];
  }

  /** Tell, with the step that did it, when parts of the code came to depend on each other. */
  private addLinks(steps: readonly Draft[]): void {
    const { origin, files } = this.change;
    const [old, index] = [this.was.index, this.now.index];
    if (!old.files.length || !hasRoom(old)) return;
    const successor = new Map([...origin].map(([to, from]) => [from, to]));
    const best = (file: number) => steps.filter((step) => !step.isGone && step.file === file).sort((a, b) => b.weight - a.weight)[0];
    const modules = new Map(old.modules.map((module, at) => [module.path, at]));
    index.modules.forEach(({ path, kind, dependsOn }, from) => {
      const before = modules.get(path);
      if (before === undefined || kind !== "source") return;
      for (const { to } of dependsOn) {
        const other = index.modules[to]!;
        const target = modules.get(other.path);
        if (target === undefined || other.kind !== "source" || old.modules[before]!.dependsOn.some((one) => one.to === target)) continue;
        const isSaid = (step: Draft) => step.why.filter((text) => text.startsWith("With line")).length > 1;
        const link = index.files.flatMap((file, at) => file.module === from ? file.imports.filter((edge) => index.files[edge.to]!.module === to && !edge.loose).map((edge) => ({ at, edge })) : []).find(({ at }) => { const step = best(at); return step && !isSaid(step); });
        // A file that moved takes its imports along; that is no new need.
        if (!link || files.moved.some((pair) => pair.to === link.at || pair.to === link.edge.to)) continue;
        const label = (name: string) => name === "." ? "the top folder" : tick(name);
        best(link.at)!.why.push(`With line ${link.edge.line} of ${this.path(link.at)}, code in ${label(path)} depends on ${label(other.path)} for the first time.`);
      }
    });
    const circles = old.cycles.map((cycle) => new Set(cycle.map((at) => successor.get(at))));
    for (const cycle of index.cycles.slice(0, 5)) {
      if (cycle.length > 6 || circles.some((circle) => cycle.every((at) => circle.has(at)))) continue;
      const step = cycle.map(best).filter((one) => one !== undefined).sort((a, b) => b.weight - a.weight)[0];
      step?.why.push(`${sentenceList(cycle.slice(0, 4).map((at) => this.path(at)))} now need each other, so none of them can be understood alone.`);
    }
  }

  /** A constant or small helper that only one changed function used, or uses now, is told with that function. */
  private fold(steps: readonly Draft[]): Draft[] {
    const folded = new Set<Draft>();
    for (const step of steps) {
      if (step.kind !== "added" && step.kind !== "removed") continue;
      const examiner = step.kind === "added" ? this.newer : this.older;
      const { on } = step;
      if (!on || step.symbols.length > 1 || !(isShort(on.symbol) || (!on.symbol.exported && spanOf(on.symbol) < 8))) continue;
      const users = examiner.usersOf(on, true);
      const [user] = users;
      if (users.length !== 1 || !user) continue;
      const home = steps.find((other) => other.kind === "modified" && other.about === examiner.key(user.from));
      if (!home) continue;
      const comment = examiner.job(on);
      home.what += ` ${examiner.name(on)} ${step.kind === "added" ? "is new" : "is gone"} with that change.${comment ? ` Its comment ${step.kind === "added" ? "says" : "said"}: “${comment}”` : ""}`;
      home.symbols.push(on.symbol.name);
      home.weight += 3;
      folded.add(step);
    }
    return steps.filter((step) => !folded.has(step));
  }

  /** The lines of a declaration in both commits. */
  private ranges({ from, to }: SymbolPair): { before: Lines | null; after: Lines | null } {
    return { before: this.was.lines(from.file).length ? { file: from.file, ...this.was.range(from.file, from.symbol) } : null, after: this.now.lines(to.file).length ? { file: to.file, ...this.now.range(to.file, to.symbol) } : null };
  }
}

// ---- Putting them in order ----

/** The weightiest first, with steps that belong together side by side, and no file taking up all the room. */
function arrange(drafts: readonly Draft[]): Draft[] {
  const left = [...drafts].filter(({ before, after }) => before || after).sort((a, b) => b.weight - a.weight || a.file - b.file);
  const chosen: Draft[] = [];
  const count = new Map<string, number>();
  const kinds = new Map<string, number>();
  while (left.length && chosen.length < MAX_STEPS) {
    const last = chosen.at(-1);
    let best = 0;
    let most = -Infinity;
    left.forEach((draft, at) => {
      const place = `${draft.isGone ?? false} ${draft.file}`;
      const isNear = last && (last.symbols.some((name) => draft.what.includes(name) || draft.why.some((text) => text.includes(name))) || draft.symbols.some((name) => last.what.includes(name) || last.why.some((text) => text.includes(name))));
      const score = draft.weight + (isNear ? 7 : 0) - 5 * Math.max(0, (count.get(place) ?? 0) - 1) - (draft.weight < 14 ? 3 * (kinds.get("light") ?? 0) : 0);
      if (score > most) { best = at; most = score; }
    });
    const [draft] = left.splice(best, 1) as [Draft];
    // A long tail of small things says nothing more.
    if (chosen.length >= 6 && draft.weight < 14 && (kinds.get("light") ?? 0) >= 3) continue;
    const place = `${draft.isGone ?? false} ${draft.file}`;
    count.set(place, (count.get(place) ?? 0) + 1);
    if (draft.weight < 14) kinds.set("light", (kinds.get("light") ?? 0) + 1);
    chosen.push(draft);
  }
  return chosen;
}

function finish({ older, newer, hunks }: Change, draft: Draft): ChangeStep {
  const project = draft.isGone ? older : newer;
  const { path, module } = project.file(draft.file);
  const { before, after } = align(draft, draft.isGone ? undefined : hunks.get(draft.after?.file ?? draft.file));
  const cite = (from: Project, lines: Lines | null) => lines && { citation: from.cite(lines.file, lines.startLine, lines.endLine), excerpt: from.excerpt(lines.file, lines.startLine, lines.endLine) };
  const [old, fresh] = [cite(older, before), cite(newer, after)];
  return {
    id: `${draft.kind}-${shortHash(`${path}\n${draft.about}`).slice(0, 10)}`, kind: draft.kind, title: draft.title, what: draft.what, why: draft.why.filter(Boolean).join(" "), path, module: project.index.modules[module]!.path, symbols: [...new Set(draft.symbols)],
    before: old?.citation ?? null, after: fresh?.citation ?? null, excerpts: { ...(old ? { before: old.excerpt } : {}), ...(fresh ? { after: fresh.excerpt } : {}) },
  };
}

/** Two forms of one function are told under one name; their steps still need ids of their own. */
function withOwnIds(steps: readonly ChangeStep[]): ChangeStep[] {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const count = (seen.get(step.id) ?? 0) + 1;
    seen.set(step.id, count);
    return count === 1 ? step : { ...step, id: `${step.id}-${count}` };
  });
}

const spanFits = ({ startLine, endLine }: Lines) => endLine - startLine < MAX_EXCERPT_LINES;

/** Cut both sides to what can be shown, around the lines that differ and so that they still face each other. */
function align({ before, after }: Pick<Draft, "before" | "after">, hunks: readonly Hunk[] = []): { before: Lines | null; after: Lines | null } {
  const head = (lines: Lines | null) => lines && { ...lines, endLine: Math.min(lines.endLine, lines.startLine + MAX_EXCERPT_LINES - 1) };
  if (!before || !after || (spanFits(before) && spanFits(after))) return { before: head(before), after: head(after) };
  const inside = hunks.filter(({ newFrom, newTo, from, to }) => (newFrom < after.endLine && newTo >= after.startLine) || (from < before.endLine && to >= before.startLine));
  if (!inside.length) return { before: head(before), after: head(after) };
  const clamp = (line: number, { startLine, endLine }: Lines) => Math.max(startLine, Math.min(endLine, line));
  const windows = inside.map((hunk) => {
    const startLine = clamp(hunk.newFrom + 1 - CONTEXT, after);
    const covered = inside.filter((one) => one.newFrom + 1 >= startLine && one.newFrom < startLine + MAX_EXCERPT_LINES);
    const shown = covered.reduce((sum, one) => sum + Math.min(one.newTo, startLine + MAX_EXCERPT_LINES - 1) - one.newFrom + Math.min(MAX_EXCERPT_LINES, one.to - one.from), 0);
    const lastLine = Math.max(...covered.map((one) => one.newTo), hunk.newFrom + 1);
    return { startLine, endLine: clamp(Math.min(startLine + MAX_EXCERPT_LINES - 1, lastLine + CONTEXT), after), shown };
  });
  const best = windows.reduce((one, other) => other.shown > one.shown ? other : one);
  const old = { startLine: clamp(olderLine(hunks, best.startLine, false), before), endLine: clamp(olderLine(hunks, best.endLine, true), before) };
  return { after: { file: after.file, startLine: best.startLine, endLine: best.endLine }, before: head({ file: before.file, startLine: old.startLine, endLine: Math.max(old.startLine, old.endLine) }) };
}

/** The older line that a newer one was; inside a change, the first or last line it replaced. */
export function olderLine(hunks: readonly Hunk[], line: number, isEnd: boolean): number {
  let shift = 0;
  for (const { from, to, newFrom, newTo } of hunks) {
    if (line <= newFrom) break;
    if (line <= newTo) return isEnd ? Math.max(1, to) : from + 1;
    shift = to - newTo;
  }
  return Math.max(1, line + shift);
}

// ---- What a learner knew that is no longer so ----

/** Tells whether the lines behind a citation, whichever commit it was made at, are different now or gone. */
function staleness({ older, newer, files }: Change): (citation: Citation) => boolean {
  const successor = new Map(files.moved.map(({ from, to }) => [older.file(from).path, to]));
  const removed = new Set(files.removed.map((at) => older.file(at).path));
  const changed = new Set([...files.modified.map(({ to }) => to), ...files.moved.map(({ to }) => to)]);
  const windows = new Map<string, ReadonlySet<string>>();
  return ({ path, startLine, endLine, excerptHash }) => {
    if (removed.has(path)) return true;
    const file = successor.get(path) ?? newer.at(path);
    if (file === undefined || !changed.has(file)) return false;
    const [lines, was] = [newer.lines(file), older.at(path)];
    // Without its text there is no telling which lines of a changed file are still the same.
    if (!lines.length) return true;
    const old = was === undefined ? "" : older.lines(was).slice(startLine - 1, endLine).join("\n");
    // The same lines further up or down are still the same lines.
    if (shortHash(old) === excerptHash) return !`\n${newer.text(file)}\n`.includes(`\n${old}\n`);
    const span = endLine - startLine + 1;
    const key = `${file} ${span}`;
    const known = windows.get(key) ?? new Set(Array.from({ length: Math.max(0, lines.length - span + 1) }, (_, at) => shortHash(lines.slice(at, at + span).join("\n"))));
    windows.set(key, known);
    return !known.has(excerptHash);
  };
}

function summarise({ files, newer, older }: Change, drafts: readonly Draft[], hasOlder: boolean): string {
  const [added, removed, moved, modified] = [files.added.length, files.removed.length, files.moved.length, files.modified.length];
  const total = added + removed + moved + modified;
  if (!hasOlder) return `The first commit has ${plural(total, "file")} with ${plural(newer.index.stats.lines, "line")} of code.${drafts.length ? ` It starts with ${sentenceList(drafts.slice(0, 3).flatMap(({ symbols }) => symbols.slice(0, 1)).map(tick))}.`.replace(" It starts with .", "") : ""}`;
  if (!total) return "Nothing in the files that the index reads has changed.";
  const parts = [added && `${added} new`, removed && `${removed} gone`, moved && `${moved} moved`, modified && `${modified} edited`].filter((part): part is string => Boolean(part));
  const lead = drafts.slice(0, 3).map(({ title }) => title);
  return `${lead.map((title) => `${title}. `).join("")}${plural(total, "file")} changed: ${sentenceList(parts)}.${hasRoom(older.index) && hasRoom(newer.index) ? "" : " The repository is larger than its index, so files outside it are not compared."}`;
}
