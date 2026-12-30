/**
 * Questions about a change, for someone who has just read it: what a function
 * takes now, which code has to follow, where things went, which lines came and
 * went. Each key is worked out from both commits, and a choice is offered as
 * wrong only when the code rules it out.
 */
import { casesOf, isNewLine, isRedeclared, readChange, sidesOf, traceChange, wholeHead, type Change, type ChangeSide, type Touched } from "./changes.js";
import { baseName, directoryOf } from "./classify.js";
import { hasRoom, packagesOf, type FilePair, type SymbolPair } from "./diff.js";
import { compareText, shortHash, shuffled } from "./hash.js";
import type { Hunk } from "./lines.js";
import { sentenceList, tick } from "./modules.js";
import { canLeaveOut, doing, doingIt, fullName, headWith, isCallable, isType, parametersOf, parameterTexts, sameSymbol, spanOf, stemOf, type Declared, type Project } from "./project.js";
import { Examiner, hasWord, isConstructor, isPlain, type Candidate } from "./question-forms.js";
import { askAbout } from "./questions.js";
import { referenceTo } from "./tour.js";
import { CODEBASE_SCHEMA_VERSION, type ChangeStep, type ChangeWalkthrough, type Citation, type CodebaseQuestion, type IndexedSymbol, type QuestionBank } from "./types.js";

export interface BuildChangeQuestionsOptions {
  /** Decides which wrong choices, wording and lines are used, and the order of the choices. */
  seed?: string;
  /** Most questions to return; by default three for each step, and between 6 and 40 in all. */
  count?: number;
}

/**
 * Build the bank for a change that `buildChangeWalkthrough` has told. The first
 * questions take one step each, and the first one that cites the lines of a step
 * is about that step. Without an older side it asks only what the code does now.
 */
export function buildChangeQuestions(older: ChangeSide | undefined, newer: ChangeSide, walkthrough: ChangeWalkthrough, options: BuildChangeQuestionsOptions = {}): QuestionBank {
  const { seed = "keating" } = options;
  const { steps, from, to } = walkthrough;
  const count = Math.max(0, Math.min(200, Math.floor(options.count ?? Math.min(40, Math.max(6, 3 * steps.length)))));
  const asker = new ChangeExaminer(readChange(...sidesOf(older, newer)), `${seed}\n${from}..${to}`);
  const candidates = count ? steps.map((step) => asker.ask(step)) : [];
  const chosen = choose(steps, candidates, count, (one) => `${one.kind}-${one.form}-${shortHash(`${seed}\n${from}..${to}\n${one.form}\n${one.about}`).slice(0, 10)}`);
  const last = count > 3 ? asker.happened(steps) : null;
  if (last) chosen.splice(count - 1, Infinity, { one: last, step: null, id: `${last.kind}-${last.form}-${shortHash(`${seed}\n${from}..${to}`).slice(0, 10)}` });
  return {
    schemaVersion: CODEBASE_SCHEMA_VERSION, repo: referenceTo(newer.index), seed: seed.slice(0, 200) || "keating",
    questions: chosen.map(({ one, step, id }): CodebaseQuestion => ({
      id, kind: one.kind, difficulty: one.difficulty, question: { id, ...one.question }, citations: one.citations, stopId: null, ...(step === null ? {} : { stepId: steps[step]!.id }), module: steps[step ?? 0]!.module,
      ...(one.code ? { code: one.code } : {}), ...(one.mutation ? { mutation: one.mutation } : {}),
    })),
  };
}

// ---- Choosing and ordering ----

interface Chosen { one: Candidate; step: number | null; id: string }

/** Forms that ask what is different. All others ask about the code as it is now. */
const ABOUT_CHANGE = new Set(["declared", "old-calls", "value", "look", "look-files", "calls-now", "calls-no-more", "line-came", "line-went", "came", "went", "file-came", "file-went", "moved", "went-to", "followed", "renamed", "reaches", "package-came", "package-went"]);

/** Whether a question shows the lines of a step, so that it can stand beside it. */
const isBeside = ({ citations }: Candidate, { path, after }: ChangeStep): boolean => citations.some((cited) => cited.path === path && (!after || (cited.startLine <= after.endLine && cited.endLine >= after.startLine)));

/** Go round the steps, and take the best question left for each, until there are enough. */
function choose(steps: readonly ChangeStep[], candidates: ReadonlyArray<readonly Candidate[]>, count: number, idOf: (one: Candidate) => string): Chosen[] {
  const seen = new Set<string>();
  const pools = candidates.map((all, step) => all.flatMap((one) => {
    const id = idOf(one);
    if (seen.has(id) || !one.citations.length) return [];
    seen.add(id);
    const others = steps.filter((other, at) => at !== step && isBeside(one, other)).length;
    return [{ one, step, id, others, isOwn: isBeside(one, steps[step]!) }];
  }));
  const taken = new Map<string, number>();
  const times = (key: string) => taken.get(key) ?? 0;
  const rounds: Array<Array<typeof pools[number][number]>> = [];
  let left = count;
  while (left > 0 && pools.some((pool) => pool.length)) {
    const round: typeof rounds[number] = [];
    for (const pool of pools) {
      if (!pool.length || left <= 0) continue;
      // The first of each step is read beside the code, so it has to be about that step, no other, and what happened there.
      const score = ({ one, step, others, isOwn }: typeof pool[number]) => one.value - 1.2 * times(`form ${one.form}`) - 0.4 * times(`kind ${one.kind}`) - 1.5 * Math.max(0, ...one.subjects.map((subject) => times(`on ${subject}`)))
        - (rounds.length ? 0 : 3 * others + (isOwn ? 0 : 6) + (one.code ? 20 : 0) + (ABOUT_CHANGE.has(one.form) || steps[step]!.kind === "added" ? 0 : 4));
      const best = pool.reduce((most, next) => { const gap = score(next) - score(most); return gap > 0 || (gap === 0 && compareText(next.id, most.id) < 0) ? next : most; });
      pool.splice(pool.indexOf(best), 1);
      for (const key of [`form ${best.one.form}`, `kind ${best.one.kind}`, ...best.one.subjects.map((subject) => `on ${subject}`)]) taken.set(key, times(key) + 1);
      round.push(best);
      left -= 1;
    }
    rounds.push(round);
  }
  // A question that also shows the lines of another step waits until that step has had its own.
  const [first = [], ...more] = rounds;
  const inOrder: typeof first = [];
  const waiting = [...first];
  while (waiting.length) {
    const next = waiting.findIndex(({ one }, at) => waiting.every(({ step }, other) => other === at || !isBeside(one, steps[step]!)));
    inOrder.push(...waiting.splice(Math.max(0, next), 1));
  }
  return [...inOrder, ...more.flat()];
}

// ---- What to ask ----

/** Lines of one declaration or file in both commits. */
interface Stretch { title: string; about: string; now: { file: number; startLine: number; endLine: number }; was: { file: number; startLine: number; endLine: number } }
/** A line that can stand as a choice. */
interface Said { text: string; line: number; isCode: boolean }

const plain = (text: string) => text.trim().replace(/\s+/g, " ");
/** Whether two heads differ only in something in front of them that is no modifier. Then what stands before the declaration changed, not the declaration. */
function isStrayFront(one: string, other: string): boolean {
  const [short, long] = [plain(one), plain(other)].sort((a, b) => a.length - b.length) as [string, string];
  return long.endsWith(short) && !/^(?:(?!export )[a-z]+ )*$/.test(long.slice(0, long.length - short.length));
}
const keyOf = ({ name, parent }: IndexedSymbol) => `${parent ?? ""}\n${name}`;
/** Longest head or line that can be told from three others at a glance. */
const MOST_LABEL = 140;
/** A value that is read from a constant: `MAX = 40`. */
const valueIn = (head: string) => head.includes("=") && !head.endsWith("…") ? head.slice(head.indexOf("=") + 1).trim() : null;
/** A parameter that takes however many values are left over: `...rest`, `*args`, `String... names`. */
const isRest = (text: string) => /\.\.\.|^\s*(?:\*|params\b|vararg\b)/.test(text);
/** Languages in which a call that does not fit is an error. */
const STRICT = /^(?:typescript|python|go|rust|c|java|csharp|kotlin|swift|php|ruby)$/;

class ChangeExaminer {
  private readonly was: Project;
  private readonly now: Project;
  private readonly older: Examiner;
  private readonly newer: Examiner;
  private readonly touched: ReadonlyMap<IndexedSymbol, Touched>;
  /** The newer file that each older one became. */
  private readonly successor: ReadonlyMap<number, number>;
  /** Nothing came before, so nothing is different either. */
  private readonly isFirst: boolean;
  private readonly isTiny: boolean;

  constructor(private readonly change: Change, seed: string) {
    this.was = change.older;
    this.now = change.newer;
    const main = (project: Project) => project.index.files.map((_, at) => at).filter((at) => project.isMain(at) && project.file(at).code > 0);
    this.older = new Examiner(this.was, seed, main(this.was));
    this.newer = new Examiner(this.now, seed, main(this.now));
    this.touched = traceChange(change);
    this.successor = new Map([...change.origin].map(([to, from]) => [from, to]));
    this.isFirst = !this.was.index.files.length;
    this.isTiny = main(this.now).length < 4;
  }

  /** Every question about one step, good and less good. */
  ask(step: ChangeStep): Candidate[] {
    const { path, kind, after, symbols } = step;
    const { change, now, was } = this;
    const from = was.at(path);
    const file = after || from === undefined ? now.at(path) : this.successor.get(from);
    const origin = after && file !== undefined ? change.origin.get(file) : from;
    const isNamed = ({ symbol }: Declared) => symbols.includes(symbol.name);
    const byLead = (a: Declared, b: Declared) => symbols.indexOf(a.symbol.name) - symbols.indexOf(b.symbol.name);
    const shown = ({ symbol }: Declared) => Number(after !== null && symbol.line <= after.endLine && symbol.endLine >= after.startLine);
    const found: Candidate[] = [];
    const add = (weight: number, ...made: Array<Candidate | null>) => { for (const one of made) if (one) found.push({ ...one, value: one.value + weight }); };

    if (file !== undefined && after && now.file(file).category !== "source") {
      // The names that go with a test are those of what it checks.
      if (now.file(file).category === "test") add(1, ...this.newer.checks(file, ...this.changedLines(file, after)));
      if (change.files.added.includes(file)) add(0, this.cameAsFile(file));
      else if (origin !== undefined) add(0, ...this.lines(this.wholeFile(file, origin)));
    } else if (file !== undefined && after) {
      const moved = change.files.moved.find(({ to }) => to === file);
      if (change.files.added.includes(file)) add(0, this.cameAsFile(file), this.reaches(file));
      if (moved && kind === "moved") add(0, this.wentTo(moved), this.followed(moved), this.reaches(file));
      const pairs = [...change.symbols.kept, ...change.symbols.moved].filter(({ to }) => to.file === file && isNamed(to)).sort((a, b) => shown(b.to) - shown(a.to) || a.to.symbol.line - b.to.symbol.line).slice(0, 3);
      for (const pair of pairs) add(0, ...this.aboutKept(pair));
      const fresh = change.symbols.added.filter((on) => isNamed(on) && (on.file === file || change.symbols.added.filter(isNamed).length === 1)).sort((a, b) => shown(b) - shown(a) || byLead(a, b)).slice(0, 3);
      const gone = change.symbols.removed.filter((on) => isNamed(on) && on.file === origin).sort(byLead);
      const renamed = kind === "signature" && fresh.length === 1 && gone.length === 1;
      if (renamed) add(0, this.renamed(gone[0]!, fresh[0]!), this.needsLook(fresh[0]!, `is what ${this.older.name(gone[0]!)} is called`, 8));
      fresh.forEach((on, order) => add(-0.7 * order, renamed ? null : this.cameIn(on), ...askAbout(this.newer, on, this.isTiny)));
      if (!renamed) for (const on of gone.slice(0, 2)) add(-1, this.went(on));
      if (!pairs.length && !fresh.length && origin !== undefined) add(0, ...this.lines(this.wholeFile(file, origin)));
      if (kind === "entry-point") for (const entry of now.index.entryPoints) if (entry.file === file && symbolsOverlap(entry.line, after)) add(0, this.newer.startsIn(entry));
    } else if (from !== undefined) {
      if (change.files.removed.includes(from)) add(0, this.wentAsFile(from));
      change.symbols.removed.filter((one) => one.file === from && isNamed(one)).sort(byLead).slice(0, 3).forEach((on, order) => add(-order, this.went(on)));
    }
    if (kind === "dependency") add(0, ...this.packages(step));
    return found;
  }

  // ---- Declarations in both commits ----

  private aboutKept(pair: SymbolPair): Array<Candidate | null> {
    const { from, to } = pair;
    const { file, symbol } = to;
    const touched = this.touched.get(symbol);
    const isMoved = this.change.origin.get(file) !== from.file;
    const found: Array<Candidate | null> = [this.declaredNow(pair), this.oldCalls(pair), this.valueNow(pair), isMoved ? this.movedTo(pair) : null];
    const [before, after] = [parametersOf(wholeHead(this.was, from), this.was.file(from.file).language), parametersOf(wholeHead(this.now, to), this.now.file(file).language)];
    // Whoever uses something that only moved had to change a line, but has nothing to think over.
    const what = isCallable(symbol) && before && after && before.join() !== after.join() ? "takes other arguments" : isRedeclared(this.change, pair) ? "is declared differently"
      : !touched?.isCode ? null : isCallable(symbol) ? "works differently inside" : isType(symbol) ? "is different inside" : "is different";
    if (what) found.push(this.needsLook(to, what, touched?.isCode && (what.endsWith("inside") || what === "is different") ? 7.5 : 9));
    // Where a file declares the name twice, before or after, "this line in it" could be about either.
    if (touched && !this.hasNamesake(this.now, to) && !this.hasNamesake(this.was, from) && (!isMoved || this.isAlone(to, this.now))) {
      const stretch: Stretch = { title: this.newer.title(to), about: this.newer.key(to), now: { file, startLine: symbol.line, endLine: symbol.endLine }, was: { file: from.file, startLine: from.symbol.line, endLine: from.symbol.endLine } };
      found.push(...this.lines(stretch, touched));
      if (isCallable(symbol)) found.push(this.callsNow(pair), this.callsNoMore(pair));
    }
    // Of all else that can be asked about it, only what the change touched.
    const isFresh = ({ path, startLine, endLine }: Citation) => { const at = this.now.at(path); return at !== undefined && Array.from({ length: endLine - startLine + 1 }, (_, row) => startLine + row).some((line) => isNewLine(this.change, at, line)); };
    for (const one of askAbout(this.newer, to, this.isTiny)) {
      if (one.form === "who" || one.form === "follows" || one.form === "defined") continue;
      if (one.mutation) { if (isNewLine(this.change, file, one.mutation.line)) found.push(one); continue; }
      if (one.form === "tested") found.push({ ...one, value: one.value + 1.5 });
      else if (one.citations.some(isFresh)) found.push({ ...one, value: one.value - (one.form === "does" || one.form === "which-does" ? 3 : 1) });
    }
    return found;
  }

  /** Whether another declaration of the same name could be meant. */
  private hasNamesake(project: Project, { file, symbol }: Declared): boolean { return project.symbols(file).filter((one) => keyOf(one) === keyOf(symbol)).length > 1; }

  private readonly carriers = new Map<Project, ReadonlyMap<string, number>>();
  /** Whether nothing else has the name of a declaration in either commit: no test, no example and no heading. */
  private isAlone({ file, symbol }: Declared, project: Project): boolean {
    const name = fullName(symbol, project.file(file).language);
    return [this.was, this.now].every((side) => {
      const known = this.carriers.get(side) ?? new Map<string, number>();
      if (!this.carriers.has(side)) {
        this.carriers.set(side, known);
        side.index.files.forEach(({ language }, at) => { for (const one of side.symbols(at)) { const other = fullName(one, language); (known as Map<string, number>).set(other, (known.get(other) ?? 0) + 1); } });
      }
      return (known.get(name) ?? 0) < 2;
    });
  }

  /** Whether a head can be read where it is said to stand: one with a comment in the middle of it cannot. */
  private isWritten(project: Project, { file, symbol }: Declared, head = symbol.signature ?? ""): boolean {
    const tight = (text: string) => text.replace(/\s+/g, "").replace(/,(?=[)\]}>])/g, "");
    return tight(project.lines(file).slice(symbol.line - 1, symbol.line + 24).join("")).includes(tight(head));
  }

  /** "How is `rankNotes` declared after this change?" */
  private declaredNow({ from, to }: SymbolPair): Candidate | null {
    const [before, after] = [from.symbol.signature, to.symbol.signature];
    if (!before || !after || !isRedeclared(this.change, { from, to }) || isStrayFront(before, after) || this.hasNamesake(this.now, to) || this.hasNamesake(this.was, from) || [before, after].some((head) => !isLabel(head)) || !this.isWritten(this.now, to) || !this.isWritten(this.was, from)) return null;
    const { language } = this.now.file(to.file);
    const about = this.newer.key(to);
    const random = this.newer.random("declared", about);
    const names = parametersOf(to.symbol, language);
    const known = parametersOf(from.symbol, language) ?? [];
    const others: string[] = [];
    if (names && names.length) {
      const gained = names.filter((name) => !known.includes(name));
      const swapped = names.slice(1).map((name, at) => ({ at, isNew: gained.includes(name) || gained.includes(names[at]!) }));
      const heads = [
        ...swapped.map(({ at, isNew }) => ({ isNew, head: headWith(to.symbol, (texts) => [...texts.slice(0, at), texts[at + 1]!, texts[at]!, ...texts.slice(at + 2)]) })),
        // Without its only argument it would be no declaration that anyone takes for this one.
        ...(names.length < 2 ? [] : names).map((name, at) => ({ isNew: !gained.includes(name) && gained.length > 0, head: headWith(to.symbol, (texts) => texts.filter((_, other) => other !== at)) })),
      ];
      others.push(...shuffled(heads, random).sort((a, b) => Number(b.isNew) - Number(a.isNew)).flatMap(({ head }) => head ?? []));
    }
    const cases = casesOf(after);
    if (cases) for (const one of shuffled(cases, random)) others.push(`${after.slice(0, after.indexOf("=") + 1)} ${cases.filter((other) => other !== one).join(" | ")}`);
    // `class Store extends Map` could have been a plain `class Store`.
    if (isType(to.symbol)) others.push(after.slice(0, after.indexOf(to.symbol.name) + to.symbol.name.length));
    const line = this.newer.at(to.file, to.symbol.line);
    return this.newer.one({
      kind: "read", form: "declared", about, value: 7, difficulty: "medium", level: "recall", place: this.newer.place(to), citations: [line, ...this.old(from.file, from.symbol.line)],
      prompt: `How is ${this.newer.title(to)} declared after this change?`,
      explanation: `Line ${to.symbol.line} of ${this.newer.path(to.file)} says so. Before the change it said ${tick(before)}.`,
      // A head that can be read below this one, where another form of the function follows, is no wrong answer. A shorter form of the head itself is.
    }, tick(after), [before, ...others].filter((head) => isLabel(head) && plain(head) !== plain(after) && (isPartOf(head, after) || !this.isWritten(this.now, to, head))).map(tick), random);
  }

  /** "`rankNotes` takes `least` now. Which calls written before that have to change?" */
  private oldCalls({ from, to }: SymbolPair): Candidate | null {
    const { language } = this.now.file(to.file);
    const [before, after] = [wholeHead(this.was, from), wholeHead(this.now, to)];
    const [old, fresh, oldTexts, texts] = [parametersOf(before, language), parametersOf(after, language), parameterTexts(before), parameterTexts(after)];
    if (!old || !fresh || !oldTexts || !texts || !old.length || isConstructor(to.symbol) || !STRICT.test(language ?? "") || new Set(fresh).size < fresh.length || new Set(old).size < old.length) return null;
    const [gained, lost] = [fresh.filter((one) => !old.includes(one)), old.filter((one) => !fresh.includes(one))];
    if ((gained.length > 0) === (lost.length > 0) || gained.length + lost.length > 3) return null;
    // What a call passes too much is an error, unless a last parameter takes all the rest. PHP drops it, and so does C where nothing stands between the brackets.
    if ((gained.length ? oldTexts : texts).some(isRest) || (lost.length && ((language === "php" && fresh.every((name, at) => old[at] === name)) || (language === "c" && !fresh.length)))) return null;
    // Under one name several forms may be there to call, and a call can also break for another reason, such as a new type.
    if (this.now.index.files.some(({ symbols }) => symbols.filter((one) => isCallable(one) && keyOf(one) === keyOf(to.symbol)).length > 1) || this.hasNamesake(this.now, to) || (/^(?:java|csharp|kotlin|swift)$/.test(language!) && !this.newer.isOnly(to))) return null;
    if (headWith(after, (all) => all.filter((_, at) => !gained.includes(fresh[at]!))) !== headWith(before, (all) => all.filter((_, at) => !lost.includes(old[at]!)))) return null;
    const list = (names: readonly string[]) => sentenceList(names.map(tick));
    const about = this.newer.key(to);
    const random = this.newer.random("old-calls", about);
    const every = "Every call has to change";
    let right: string, wrong: string[], proof: string, isHard = false;
    if (gained.length) {
      const needed = gained.filter((one) => !canLeaveOut(texts[fresh.indexOf(one)]!, language));
      // One with a value of its own that stands before one without cannot be left out after all.
      if (gained.some((one) => !needed.includes(one) && texts.slice(fresh.indexOf(one) + 1).some((text) => !canLeaveOut(text, language)))) return null;
      const at = Math.min(...gained.map((one) => fresh.indexOf(one)));
      const pushed = fresh.slice(at).find((one) => old.includes(one));
      // A block at the end of a call, a named argument and one that only goes by its name do not mind what comes before them.
      if (!needed.length && pushed && (/^(?:ruby|kotlin|swift)$/.test(language!) || (language === "python" && /[(,]\s*\*/.test(after.signature!)))) return null;
      const kept = pushed ?? old[old.length - 1]!;
      const none = `No call has to change. A call may leave out ${list(gained)}.`;
      const all = `${every}. It has to pass ${list(needed.length ? needed : gained)} as well.`;
      const some = `Only a call that passes ${tick(kept)}${/^(?:python|php|csharp)$/.test(language!) ? " by its place" : ""} has to change, because ${tick(gained[0]!)} comes before it.`;
      // Where every call passes what now comes later, "only a call that passes it" would be every call.
      const least = old.filter((_, place) => !canLeaveOut(oldTexts[place]!, language)).length;
      const few = `Only a call that passes ${least === 1 ? "no value" : `fewer than ${least} values`} has to change.`;
      [right, wrong] = needed.length ? [all, [none, pushed && !canLeaveOut(oldTexts[old.indexOf(pushed)]!, language) ? few : some]] : pushed ? [some, [none, all]] : [none, [all, some]];
      isHard = !needed.length && pushed !== undefined;
      const stated = (one: string) => tick(texts[fresh.indexOf(one)]!);
      proof = needed.length ? `Line ${to.symbol.line} of ${this.newer.path(to.file)} gives no value for ${list(needed)}, so a call without ${needed.length > 1 ? "them" : "it"} is an error.`
        : `${stated(gained[0]!)} on line ${to.symbol.line} of ${this.newer.path(to.file)} may be left out.${pushed ? ` But it stands where ${tick(pushed)} used to be.` : " It comes after all the others, so they keep their places."}`;
    } else {
      const free = lost.filter((one) => canLeaveOut(oldTexts[old.indexOf(one)]!, language));
      if (free.length && free.length < lost.length) return null;
      const none = `No call has to change. What it passes for ${list(lost)} is ignored.`;
      const all = `${every}, because every call passes ${list(lost)}.`;
      [right, wrong] = free.length ? [`Only a call that passes ${list(lost)} has to change.`, [none, all]] : [all, [none, `Only a call that leaves ${list(lost)} out has to change.`]];
      proof = `${free.length ? "It used to be possible to leave that out" : "It had to be passed before"}, and line ${to.symbol.line} of ${this.newer.path(to.file)} no longer takes it.`;
    }
    const [user] = this.newer.usersOf(to);
    return this.newer.one({
      kind: "read", form: "old-calls", about, value: 9.5, difficulty: isHard ? "hard" : "medium", level: "application", place: this.newer.place(to), citations: [this.newer.at(to.file, to.symbol.line), ...this.old(from.file, from.symbol.line), ...(user ? [this.newer.at(user.from.file, user.use.line)] : [])],
      prompt: `${this.newer.title(to)} ${gained.length ? `takes ${list(gained)} now` : `no longer takes ${list(lost)}`}. Which calls written before this change have to change as well?`,
      explanation: `${proof}${user ? ` ${this.newer.name(user.from)} calls it on line ${user.use.line} of ${this.newer.path(user.from.file)}.` : ""}`,
      hint: `Compare the first line of ${this.newer.name(to)} before and after.`,
    }, right, wrong, random);
  }

  /** "What value does `MAX_LENGTH` have after this change?" */
  private valueNow({ from, to }: SymbolPair): Candidate | null {
    const [before, after] = [valueIn(from.symbol.signature ?? ""), valueIn(to.symbol.signature ?? "")];
    if (!/^(?:constant|variable)$/.test(to.symbol.kind) || !before || !after || before === after || [before, after].some((value) => value.length > 60 || value.includes("`"))) return null;
    const about = this.newer.key(to);
    const random = this.newer.random("value", about);
    const number = /\d+(?:_\d+)*(?![\w.])/.exec(after);
    const near = number && Number(number[0].replaceAll("_", "")) <= 1e9 ? [2, 0.5, 10, 0.1, 4].map((times) => Number(number[0].replaceAll("_", "")) * times).filter((value) => Number.isInteger(value) && value > 0).map((value) => `${after.slice(0, number.index)}${value}${after.slice(number.index + number[0].length)}`) : [];
    return this.newer.one({
      kind: "read", form: "value", about, value: 6.5, difficulty: "easy", level: "recall", place: this.newer.place(to), citations: [this.newer.at(to.file, to.symbol.line), ...this.old(from.file, from.symbol.line)],
      prompt: `Which value does ${this.newer.title(to)} have after this change?`, explanation: `Line ${to.symbol.line} of ${this.newer.path(to.file)} sets it. Before the change it was ${tick(before)}.`,
    }, tick(after), [before, ...shuffled(near, random)].map(tick), random);
  }

  /** "`rankNotes` takes other arguments now. Which of these functions calls it, and so needs a look?" */
  private needsLook(on: Declared, what: string, value: number): Candidate | null {
    const { file, symbol } = on;
    if (isPlain(symbol)) return null;
    const about = this.newer.key(on);
    const random = this.newer.random("look", about);
    const title = this.newer.title(on);
    const lead = `${title} ${what} now.`;
    const isFull = (at: number) => /^(?:source|test)$/.test(this.now.file(at).category) && this.now.lines(at).length > 0;
    const files = symbol.parent ? [] : [...new Set(this.now.users(file).filter(({ names }) => names.includes(symbol.name)).map(({ from }) => from))].filter((at) => isFull(at) && hasWord(this.now.analysis(at)!.masked, symbol.name));
    const wordLine = (at: number) => { const uses = this.now.analysis(at)!.masked.split("\n").flatMap((code, row) => hasWord(code, symbol.name) ? [row + 1] : []); return uses[uses.length - 1]!; };
    if (files.length > 1 && random() < 0.5) {
      const right = shuffled(files.sort((a, b) => this.now.file(b).rank - this.now.file(a).rank || a - b).slice(0, 5), random).slice(0, 3).sort((a, b) => a - b);
      const near = [...new Set([...this.newer.around(file), ...right.flatMap((at) => this.newer.around(at))])].filter((at) => at !== file && isFull(at) && !hasWord(this.now.text(at), symbol.name));
      const lines = right.map((at) => ({ at, line: wordLine(at) }));
      const made = this.newer.some({
        kind: "structure", form: "look-files", about, value, difficulty: "medium", level: "application", place: this.newer.place(on), citations: [this.newer.head(on), ...lines.map(({ at, line }) => this.newer.at(at, line))],
        prompt: `${lead} Which of these files use it, and so need a look?`, explanation: `${sentenceList(lines.map(({ at, line }) => `${this.newer.path(at)} uses it on line ${line}`))}. The others never mention it.`,
      }, right.map((at) => this.newer.path(at)), shuffled(near.slice(0, 8), random).map((at) => this.newer.path(at)), random);
      if (made) return made;
    }
    const users = this.newer.usersOf(on);
    const chosen = users[Math.floor(random() * Math.min(4, users.length))];
    if (!chosen) return null;
    const { from, use } = chosen;
    const wrong = this.newer.wrong(from.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on) && !sameSymbol(one, from) && !this.newer.mentions(one, symbol.name));
    const others = users.length - 1;
    return this.newer.one({
      kind: "trace", form: "look", about, subjects: [about, this.newer.key(from)], value, difficulty: "medium", level: "application", place: this.newer.place(on), citations: [this.newer.head(on), this.newer.at(from.file, use.line)],
      prompt: `${lead} Which of these functions ${doingIt(use)}, and so needs a look?`,
      explanation: `${this.newer.name(from)} ${doing(use, this.newer.name(on))} on line ${use.line} of ${this.newer.path(from.file)}. ${others ? `${others === 1 ? "One more function does" : `${others} more functions do`} the same, but none of the others listed here.` : "The others never mention it."}`,
    }, this.newer.name(from), wrong.map((one) => this.newer.name(one)), random);
  }

  /** "Which of these does `main` call now, and did not before this change?" */
  private callsNow({ from, to }: SymbolPair): Candidate | null {
    const before = this.was.code(from.file, from.symbol.line, from.symbol.endLine);
    const steps = this.newer.steps(to);
    const fresh = steps.filter((step) => !hasWord(before, step.to.symbol.name));
    if (!before || !fresh.length) return null;
    const about = this.newer.key(to);
    const random = this.newer.random("calls-now", about);
    const right = fresh[Math.floor(random() * Math.min(3, fresh.length))]!;
    const stayed = shuffled(steps.filter((step) => !fresh.includes(step)), random).map(({ name }) => name);
    const gone = this.older.steps(from).filter((step) => !this.newer.mentions(to, step.to.symbol.name)).map(({ name }) => name);
    const others = this.newer.wrong(to.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, to) && !this.newer.mentions(to, one.symbol.name)).map((one) => this.newer.name(one));
    return this.newer.one({
      kind: "trace", form: "calls-now", about, subjects: [about, this.newer.key(right.to)], value: 8, difficulty: "medium", level: "comprehension", place: { file: to.file, startLine: right.line, endLine: right.line }, citations: [this.newer.at(to.file, right.line), this.newer.head(right.to)],
      prompt: `Which of these does ${this.newer.title(to)} call now, and did not call before this change?`,
      explanation: `It calls ${right.name} on line ${right.line} of ${this.newer.path(to.file)}. The older version never mentions that.${stayed.length ? ` It ${stayed.length > 1 ? "called" : "already called"} ${sentenceList(stayed.slice(0, 2))} before${stayed.length > 1 ? " too" : ""}.` : ""}`,
      hint: `Look for the new lines between line ${to.symbol.line} and line ${to.symbol.endLine}.`,
    }, right.name, [...gone.slice(0, 1), ...stayed.slice(0, 2), ...others], random);
  }

  /** "Which of these did `splitWords` call before this change, and does so no more?" */
  private callsNoMore({ from, to }: SymbolPair): Candidate | null {
    if (!this.now.code(to.file, to.symbol.line, to.symbol.endLine)) return null;
    const steps = this.older.steps(from);
    const gone = steps.filter((step) => !this.newer.mentions(to, step.to.symbol.name));
    if (!gone.length) return null;
    const about = this.newer.key(to);
    const random = this.newer.random("calls-no-more", about);
    const right = gone[Math.floor(random() * Math.min(3, gone.length))]!;
    const [had, has] = [this.older.code(from), this.newer.steps(to)];
    const stayed = shuffled(has.filter((step) => hasWord(had, step.to.symbol.name)), random).map(({ name }) => name);
    const fresh = has.filter((step) => !hasWord(had, step.to.symbol.name)).map(({ name }) => name);
    const others = this.older.wrong(from.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, from) && !hasWord(had, one.symbol.name)).map((one) => this.older.name(one));
    return this.newer.one({
      kind: "trace", form: "calls-no-more", about, subjects: [about, this.older.key(right.to)], value: 7.5, difficulty: "medium", level: "comprehension", place: this.newer.place(to), citations: [this.newer.head(to), ...this.old(from.file, right.line)],
      prompt: `Which of these did ${this.newer.title(to)} call before this change, and no longer does?`,
      explanation: `Line ${right.line} of ${this.older.path(from.file)} called ${right.name} before the change. Nothing in ${this.newer.name(to)} mentions it now.`,
    }, right.name, [...fresh.slice(0, 1), ...stayed.slice(0, 2), ...others], random);
  }

  // ---- Lines ----

  private wholeFile(file: number, from: number): Stretch {
    const { path } = this.now.file(file);
    return { title: tick(path), about: path, now: { file, startLine: 1, endLine: this.now.lines(file).length }, was: { file: from, startLine: 1, endLine: this.was.lines(from).length } };
  }

  /** The part of a file that changed, with a few lines around it, for a file that is shown from its first line on. */
  private changedLines(file: number, { startLine, endLine }: Citation): [startLine: number, endLine: number] {
    const hunks = this.change.hunks.get(file) ?? [];
    const [first, last] = [hunks[0], hunks[hunks.length - 1]];
    if (!first || !last) return [startLine, endLine];
    // What a file brings in is no part of a test.
    const body = Math.max(0, ...(this.now.analysis(file)?.facts.imports ?? []).map(({ line }) => line)) + 1;
    const start = Math.max(1, Math.min(body, first.newFrom + 1), first.newFrom - 3);
    return [start, Math.min(this.now.lines(file).length, start + 29, Math.max(start, last.newTo + 4))];
  }

  /** Both questions about lines, or only one of them when the lines are so few that each gives the other away. */
  private lines(stretch: Stretch, touched?: Pick<Touched, "added" | "removed">): Array<Candidate | null> {
    const both = [this.lineCame(stretch, touched?.added), this.lineWent(stretch, touched?.removed)];
    const hunks = this.change.hunks.get(stretch.now.file) ?? [];
    const count = touched ? touched.added.length + touched.removed.length : hunks.reduce((sum, { from, to, newFrom, newTo }) => sum + to - from + newTo - newFrom, 0);
    return count > 4 || !both[0] || !both[1] ? both : [both[this.newer.random("line", stretch.about)() < 0.6 ? 0 : 1]!];
  }

  /** The lines of a stretch that say something, each text once. */
  private said(project: Project, { file, startLine, endLine }: Stretch["now"]): Said[] {
    const isProgram = project.file(file).category === "source" || project.file(file).category === "test";
    const seen = new Set<string>();
    return project.lines(file).slice(startLine - 1, endLine).flatMap((raw, row): Said[] => {
      const text = plain(raw);
      if (seen.has(text) || text.length < 12 || !isLabel(text) || !/[A-Za-z]{3}/.test(text)) return [];
      seen.add(text);
      const line = startLine + row;
      return [{ text, line, isCode: !isProgram || project.code(file, line, line).trim().length > 5 }];
    });
  }

  /** "Which of these lines did this change put into `rankNotes`?" `rows` are the ones that count, when not all do. */
  private lineCame(stretch: Stretch, rows?: readonly number[]): Candidate | null {
    const { title, about, now, was } = stretch;
    const [has, had] = [this.said(this.now, now), this.said(this.was, was)];
    const [old, fresh] = [new Set(this.was.lines(was.file).slice(was.startLine - 1, was.endLine).map(plain)), new Set(this.now.lines(now.file).slice(now.startLine - 1, now.endLine).map(plain))];
    const came = has.filter(({ text, line, isCode }) => isCode && !old.has(text) && (!rows || rows.includes(line)));
    const stayed = has.filter(({ text, isCode }) => isCode && old.has(text));
    if (!came.length || !old.size) return null;
    const random = this.newer.random("line-came", about);
    const right = came[Math.floor(random() * Math.min(5, came.length))]!;
    const went = had.filter(({ text, isCode }) => isCode && !fresh.has(text)).sort((a, b) => likeness(b.text, right.text) - likeness(a.text, right.text))[0];
    const near = shuffled([...stayed].sort((a, b) => Math.abs(a.line - right.line) - Math.abs(b.line - right.line)).slice(0, 5), random);
    const wrong = [...(went ? [went] : []), ...near].slice(0, 3);
    return this.newer.one({
      kind: "read", form: "line-came", about, value: came.length > 25 ? 5 : 6, difficulty: went ? "medium" : "easy", level: "recall", place: { file: now.file, startLine: right.line, endLine: right.line }, citations: [this.newer.at(now.file, right.line), ...(went ? this.old(was.file, went.line) : [])],
      prompt: `Which of these lines did this change put into ${title}?`,
      explanation: `It is on line ${right.line} of ${this.newer.path(now.file)}.${went ? ` ${tick(went.text)} is gone since the change.` : ""}${wrong.length > (went ? 1 : 0) ? ` ${went ? "The rest was" : "The others were"} there before.` : ""}`,
    }, tick(right.text), wrong.map(({ text }) => tick(text)), random);
  }

  /** "Which of these lines did this change take out of `splitWords`?" */
  private lineWent(stretch: Stretch, rows?: readonly number[]): Candidate | null {
    const { title, about, now, was } = stretch;
    const [has, had] = [this.said(this.now, now), this.said(this.was, was)];
    const [old, fresh] = [new Set(this.was.lines(was.file).slice(was.startLine - 1, was.endLine).map(plain)), new Set(this.now.lines(now.file).slice(now.startLine - 1, now.endLine).map(plain))];
    const went = had.filter(({ text, line, isCode }) => isCode && !fresh.has(text) && (!rows || rows.includes(line)));
    if (!went.length || !fresh.size) return null;
    const random = this.newer.random("line-went", about);
    const right = went[Math.floor(random() * Math.min(5, went.length))]!;
    const came = has.filter(({ text, isCode }) => isCode && !old.has(text)).sort((a, b) => likeness(b.text, right.text) - likeness(a.text, right.text))[0];
    const at = Math.max(now.startLine, Math.min(now.endLine, newerLine(this.change.hunks.get(now.file) ?? [], right.line)));
    const near = shuffled(has.filter(({ text, isCode }) => isCode && old.has(text)).sort((a, b) => Math.abs(a.line - at) - Math.abs(b.line - at)).slice(0, 5), random);
    const wrong = [...(came ? [came] : []), ...near].slice(0, 3);
    return this.newer.one({
      kind: "read", form: "line-went", about, value: went.length > 25 ? 4.5 : 5.5, difficulty: "medium", level: "recall", place: { file: now.file, startLine: at, endLine: at }, citations: [this.newer.at(now.file, at), ...this.old(was.file, right.line)],
      prompt: `Which of these lines did this change take out of ${title}?`,
      explanation: `It was line ${right.line} of ${this.older.path(was.file)} before the change.${came ? ` ${tick(came.text)} is new.` : ""}${wrong.length > (came ? 1 : 0) ? ` ${came ? "The rest is" : "The others are"} still there.` : ""}`,
    }, tick(right.text), wrong.map(({ text }) => tick(text)), random);
  }

  // ---- What came, went and moved ----

  /** "Which of these did this change add to `src/notebook.ts`?" */
  private cameIn(on: Declared): Candidate | null {
    const old = this.change.origin.get(on.file);
    if (old === undefined || this.isFirst || this.hasNamesake(this.now, on) || !this.was.lines(old).length || this.isStillNamed(this.was, old, on)) return null;
    const about = this.newer.key(on);
    const random = this.newer.random("came", about);
    const known = new Set(this.was.symbols(old).map(keyOf));
    const stayed = this.now.symbols(on.file).filter((symbol) => symbol.kind !== "heading" && symbol.kind !== "variable" && known.has(keyOf(symbol)) && symbol.name !== on.symbol.name && !isPlain(symbol));
    const wrong = shuffled(stayed, random).sort((a, b) => Number(b.kind === on.symbol.kind) - Number(a.kind === on.symbol.kind)).map((symbol) => this.newer.name({ file: on.file, symbol }));
    return this.newer.one({
      kind: "structure", form: "came", about, value: 5.5, difficulty: "easy", level: "recall", place: this.newer.place(on), citations: [this.newer.head(on)],
      prompt: `Which of these did this change add to ${this.newer.path(on.file)}?`, explanation: `${this.newer.name(on)} is on line ${on.symbol.line}. The others were there before.`,
    }, this.newer.name(on), wrong, random);
  }

  /** Whether the bare name of a function that came or went stands for something else in the other version, such as a method of a class around it. */
  private isStillNamed(project: Project, file: number, { symbol }: Declared): boolean { return symbol.parent === undefined && project.symbols(file).some(({ name }) => name === symbol.name); }

  /** "Which of these did this change take out of `src/search/words.ts`?" */
  private went(on: Declared): Candidate | null {
    const file = this.successor.get(on.file);
    if (file === undefined || this.hasNamesake(this.was, on) || !this.now.lines(file).length || !this.was.lines(on.file).length || this.isStillNamed(this.now, file, on)) return null;
    const about = this.older.key(on);
    const random = this.newer.random("went", about);
    const still = this.now.symbols(file).filter((symbol) => symbol.kind !== "heading" && symbol.kind !== "variable" && symbol.name !== on.symbol.name && !isPlain(symbol));
    const wrong = shuffled(still, random).sort((a, b) => Number(b.kind === on.symbol.kind) - Number(a.kind === on.symbol.kind)).map((symbol) => this.newer.name({ file, symbol }));
    const at = Math.max(1, Math.min(this.now.lines(file).length, newerLine(this.change.hunks.get(file) ?? [], on.symbol.line)));
    return this.newer.one({
      kind: "structure", form: "went", about, value: 5.5, difficulty: "easy", level: "recall", place: { file, startLine: at, endLine: at }, citations: [this.newer.at(file, at), ...this.old(on.file, on.symbol.line)],
      prompt: `Which of these did this change take out of ${this.newer.path(file)}?`, explanation: `${this.older.name(on)} was on line ${on.symbol.line} of ${this.older.path(on.file)} before the change. The others are still there.`,
    }, this.older.name(on), wrong, random);
  }

  /** "Which of these files came with this change?" */
  private cameAsFile(file: number): Candidate | null {
    if (this.isFirst) return null;
    const { path } = this.now.file(file);
    const random = this.newer.random("file-came", path);
    const { origin, files } = this.change;
    const wrong = this.newer.wrongFiles(file, random, (at) => origin.has(at) && !files.moved.some(({ to }) => to === at));
    const [lead] = this.now.symbols(file).filter(({ parent, exported, kind }) => parent === undefined && exported && kind !== "heading");
    return this.newer.one({
      kind: "structure", form: "file-came", about: path, value: 5, difficulty: "easy", level: "recall", place: { file, startLine: 1, endLine: 1 }, citations: [lead ? this.newer.head({ file, symbol: lead }) : this.newer.at(file, 1, Math.min(4, this.now.lines(file).length))],
      prompt: "Which of these files is new with this change?", explanation: `${tick(path)} did not exist before${lead ? `. It declares ${tick(lead.name)} on line ${lead.line}` : ""}. The others did.`,
    }, tick(path), wrong.map((at) => this.newer.path(at)), random);
  }

  /** "Which of these files is gone after this change?" */
  private wentAsFile(from: number): Candidate | null {
    const { path } = this.was.file(from);
    if (!this.was.lines(from).length) return null;
    const random = this.newer.random("file-went", path);
    const wrong = this.older.wrongFiles(from, random, (at) => { const to = this.successor.get(at); return to !== undefined && this.now.file(to).path === this.was.file(at).path; });
    const [lead] = this.was.symbols(from).filter(({ parent, kind }) => parent === undefined && kind !== "heading");
    return this.older.one({
      kind: "structure", form: "file-went", about: path, value: 5.5, difficulty: "easy", level: "recall", place: { file: from, startLine: 1, endLine: 1 }, citations: [lead ? this.older.head({ file: from, symbol: lead }) : this.older.at(from, 1, Math.min(4, this.was.lines(from).length))],
      prompt: "Which of these files is gone after this change?", explanation: `${tick(path)} is not in the newer version any more. The others are.`,
    }, tick(path), wrong.map((at) => this.older.path(at)), random);
  }

  /** "Which file declares `formatNote` after this change?" */
  private movedTo({ from, to }: SymbolPair): Candidate | null {
    if (!this.newer.isOnly(to) || !this.now.lines(to.file).length) return null;
    const about = this.newer.key(to);
    const random = this.newer.random("moved", about);
    const old = this.successor.get(from.file);
    const wrong = [...(old !== undefined && this.newer.isElsewhere(old, to) && this.now.file(old).path === this.was.file(from.file).path ? [old] : []), ...this.newer.wrongFiles(to.file, random, (at) => this.newer.isElsewhere(at, to))];
    return this.newer.one({
      kind: "locate", form: "moved", about, value: 7, difficulty: "easy", level: "recall", place: this.newer.place(to), citations: [this.newer.head(to), ...this.old(from.file, from.symbol.line)],
      prompt: `Which file declares ${this.newer.name(to)} after this change?`, explanation: `It is on line ${to.symbol.line} of ${this.newer.path(to.file)} now. Before the change it was in ${this.older.path(from.file)}.`,
    }, this.newer.path(to.file), wrong.map((at) => this.newer.path(at)), random);
  }

  /** "Where is the code of `src/format.ts` after this change?" */
  private wentTo({ from, to }: FilePair): Candidate | null {
    const [old, path] = [this.was.file(from).path, this.now.file(to).path];
    if (!this.now.lines(to).length) return null;
    const random = this.newer.random("went-to", old);
    const { files } = this.now.index;
    const places = [...new Set(files.map((file) => directoryOf(file.path)))].filter((place) => place !== directoryOf(path));
    const near = shuffled(places, random).sort((a, b) => shares(b, path) - shares(a, path)).slice(0, 8);
    const isRenamed = directoryOf(old) === directoryOf(path);
    // Paths that do not exist are the wrong ones, and so is every file that holds something else.
    const made = isRenamed ? [] : near.map((place) => place ? `${place}/${baseName(path)}` : baseName(path)).filter((one) => this.now.at(one) === undefined && one !== old);
    const others = this.newer.wrongFiles(to, random, (at) => at !== to, (at) => directoryOf(files[at]!.path) === directoryOf(path) ? 2 : 0).map((at) => files[at]!.path);
    return this.newer.one({
      kind: "locate", form: "went-to", about: old, value: 7, difficulty: "easy", level: "recall", place: { file: to, startLine: 1, endLine: 1 }, citations: [this.newer.at(to, 1, Math.min(4, this.now.lines(to).length)), ...this.old(from, 1)],
      prompt: `Where is the code of ${tick(old)} after this change?`, explanation: `It is in ${tick(path)} now${(this.change.hunks.get(to) ?? []).length ? ", with a few lines changed on the way" : ", with the same lines"}.`,
    }, tick(path), [...made.slice(0, 2), ...others].map(tick), random);
  }

  /** "`src/format.ts` is `src/terminal/format.ts` now. Which of these files had to change with it?" */
  private followed({ from, to }: FilePair): Candidate | null {
    const { origin } = this.change;
    const [old, path] = [this.was.file(from).path, this.now.file(to).path];
    const isFull = (at: number) => /^(?:source|test)$/.test(this.now.file(at).category) && this.now.lines(at).length > 0;
    const importing = (project: Project, at: number, target: number) => project.file(at).imports.find((edge) => edge.to === target && !edge.reference);
    const users = [...new Set(this.now.users(to).map((user) => user.from))].flatMap((at) => {
      const [edge, before] = [importing(this.now, at, to), origin.get(at)];
      return edge && before !== undefined && isFull(at) && importing(this.was, before, from) && isNewLine(this.change, at, edge.line) && !this.change.files.moved.some((pair) => pair.to === at) ? [{ at, line: edge.line }] : [];
    });
    if (!users.length) return null;
    const random = this.newer.random("followed", old);
    const right = shuffled(users.sort((a, b) => this.now.file(b.at).rank - this.now.file(a.at).rank || a.at - b.at).slice(0, 5), random).slice(0, 3).sort((a, b) => a.at - b.at);
    const stem = stemOf(path);
    const wrong = shuffled([...new Set([...this.newer.around(to), ...right.flatMap(({ at }) => this.newer.around(at))])].filter((at) => at !== to && isFull(at) && !this.now.file(at).imports.some((edge) => edge.to === to) && !hasWord(this.now.text(at), stem) && !hasWord(this.was.text(origin.get(at) ?? -1), stem)).slice(0, 8), random).map((at) => this.newer.path(at));
    const asked = {
      ...({ kind: "structure", difficulty: "medium", level: "application" } as const), form: "followed", about: old, value: 8.5, place: { file: to, startLine: 1, endLine: 1 }, citations: [...right.map(({ at, line }) => this.newer.at(at, line)), this.newer.at(to, 1, Math.min(4, this.now.lines(to).length))],
      prompt: `${tick(old)} is ${tick(path)} now. Which of these files had to change because of that?`,
      explanation: `${sentenceList(right.map(({ at, line }) => `${this.newer.path(at)} imports it on line ${line}`))}, so ${right.length > 1 ? "those lines" : "that line"} had to name the new place. The others never import it.`,
    };
    return right.length > 1 ? this.newer.some(asked, right.map(({ at }) => this.newer.path(at)), wrong, random) : this.newer.one(asked, this.newer.path(right[0]!.at), wrong, random);
  }

  /** "What is `sortNotes` called after this change?" */
  private renamed(from: Declared, to: Declared): Candidate | null {
    // Another thing with the old name would be as good an answer to "where is it now".
    if (isPlain(to.symbol) || !this.newer.isOnly(to) || this.now.index.files.some((_, at) => this.now.symbols(at).some(({ name }) => name === from.symbol.name))) return null;
    const about = this.newer.key(to);
    const random = this.newer.random("renamed", about);
    const wrong = this.newer.wrong(to.file, random, (one) => one.symbol.name !== to.symbol.name && one.symbol.name !== from.symbol.name && isType(one.symbol) === isType(to.symbol), (one) => 3 * likeness(one.symbol.name, from.symbol.name));
    return this.newer.one({
      kind: "locate", form: "renamed", about, value: 6.5, difficulty: "easy", level: "recall", place: this.newer.place(to), citations: [this.newer.head(to), ...this.old(from.file, from.symbol.line)],
      prompt: `This change gave ${this.older.title(from)} another name. What is it called now?`, explanation: `Line ${to.symbol.line} of ${this.newer.path(to.file)} declares it as ${this.newer.name(to)}.`,
    }, this.newer.name(to), wrong.map((one) => this.newer.name(one)), random);
  }

  // ---- What it means for the whole ----

  private readonly reached = new Map<string, ReadonlyMap<number, number>>();
  /** The files that one file needs, each with the one that needs it first. */
  private reach(project: Project, start: number, isAll: boolean): ReadonlyMap<number, number> {
    const key = `${project === this.now} ${start} ${isAll}`;
    const known = this.reached.get(key);
    if (known) return known;
    const found = new Map([[start, start]]);
    for (const at of found.keys()) for (const edge of project.file(at).imports) if ((isAll || !edge.loose) && !found.has(edge.to)) found.set(edge.to, at);
    this.reached.set(key, found);
    return found;
  }

  /** "`src/cli.ts` needs one of these files now, directly or through others, and did not before this change. Which one?" */
  private reaches(file: number): Candidate | null {
    const { index } = this.now;
    if (this.isFirst || !hasRoom(this.was.index) || !hasRoom(index) || !this.now.isMain(file)) return null;
    const starts = [...new Set(index.entryPoints.filter(({ kind }) => kind !== "convention" && kind !== "script").map((entry) => entry.file))].filter((at) => at !== file && this.now.isMain(at) && this.now.lines(at).length > 0).slice(0, 6);
    for (const start of starts) {
      const was = this.change.origin.get(start);
      const before = this.change.origin.get(file);
      const has = this.reach(this.now, start, false);
      if (was === undefined || !has.has(file)) continue;
      const [had, hadAny, hasAny] = [this.reach(this.was, was, false), this.reach(this.was, was, true), this.reach(this.now, start, true)];
      if (before !== undefined && hadAny.has(before)) continue;
      const way = [file];
      while (way[0] !== start) way.unshift(has.get(way[0]!)!);
      const steps = way.slice(1).map((to, at) => ({ from: way[at]!, to, edge: this.now.file(way[at]!).imports.find((edge) => edge.to === to)! }));
      if (steps.length > 5 || steps.some(({ from }) => !this.now.lines(from).length)) continue;
      const about = `${this.now.file(start).path} ${this.now.file(file).path}`;
      const random = this.newer.random("reaches", about);
      const known = this.newer.wrongFiles(file, random, (at) => { const old = this.change.origin.get(at); return at !== start && old !== undefined && has.has(at) && had.has(old) && this.was.file(old).path === this.now.file(at).path; });
      const never = this.newer.wrongFiles(file, random, (at) => at !== start && !hasAny.has(at));
      return this.newer.one({
        kind: "structure", form: "reaches", about, subjects: [this.now.file(file).path, this.now.file(start).path], value: steps.length > 1 ? 8.5 : 6.5, difficulty: steps.length > 1 ? "hard" : "medium", level: "analysis", place: { file, startLine: 1, endLine: 1 },
        citations: [this.newer.at(file, 1, Math.min(4, this.now.lines(file).length)), ...steps.map(({ from, edge }) => this.newer.at(from, edge.line))],
        prompt: `${this.newer.path(start)} needs one of these files now, directly or through others, and did not need it before this change. Which one?`,
        explanation: `${sentenceList(steps.map(({ from, to, edge }) => `${this.newer.path(from)} ${edge.reference ? "uses" : "imports"} ${this.newer.path(to)} on line ${edge.line}`))}.${known.length ? " It needed the others before too, or needs them not at all." : " It does not need the others."}`,
        hint: `Follow the imports from ${this.newer.path(start)}.`,
      }, this.newer.path(file), [...known.slice(0, 2), ...never.slice(0, 1), ...known.slice(2)].map((at) => this.newer.path(at)), random);
    }
    return null;
  }

  /** "Which of these packages does the project use now, and did not before?" */
  private packages({ title, before, after }: ChangeStep): Array<Candidate | null> {
    if (!hasRoom(this.was.index) || !hasRoom(this.now.index)) return [];
    const [had, has] = [packagesOf(this.was.index), packagesOf(this.now.index)];
    const isNew = after !== null;
    const name = [...(isNew ? has : had)].find((one) => !(isNew ? had : has).has(one) && title.startsWith(tick(one)));
    const cited = after ?? before;
    const file = cited ? (isNew ? this.now : this.was).at(cited.path) : undefined;
    if (!name || !cited || file === undefined) return [];
    // An example or a test that had it all along, or a language that brings something of that name with it, makes "did not use before" half true.
    if ((isNew ? this.was : this.now).index.files.some(({ external }) => external?.includes(name))) return [];
    const random = this.newer.random("packages", name);
    const both = shuffled([...has].filter((one) => had.has(one)).sort(compareText), random);
    return [this.newer.one({
      kind: "structure", form: isNew ? "package-came" : "package-went", about: name, subjects: [`package ${name}`], value: 6.5, difficulty: "easy", level: "recall", place: { file, startLine: cited.startLine, endLine: cited.startLine }, citations: [cited],
      prompt: isNew ? "Which of these packages does the project use now, and did not use before this change?" : "Which of these packages does the project no longer use after this change?",
      explanation: isNew ? `Line ${cited.startLine} of ${tick(cited.path)} imports it. The others were in use before.` : `Line ${cited.startLine} of ${tick(cited.path)} imported it before the change. The others are still in use.`,
    }, tick(name), both.map(tick), random), isNew ? this.newer.onlyUser(name) : null];
  }

  /** "What happened to each of these in this change?" Each name fits one answer and no other. */
  happened(steps: readonly ChangeStep[]): Candidate | null {
    if (this.isFirst) return null;
    const { symbols, files } = this.change;
    const told = new Set(steps.flatMap((step) => step.symbols));
    const isGood = ({ symbol }: Declared) => (isCallable(symbol) || isType(symbol)) && !isPlain(symbol) && !isConstructor(symbol) && symbol.name !== symbol.parent;
    // The question gives nothing but names.
    const can = (examiner: Examiner, on: Declared) => isGood(on) && this.isAlone(on, examiner.project) && examiner.isOnly(on) && examiner.project.isMain(on.file) && examiner.project.lines(on.file).length > 0;
    // A name that is declared elsewhere in the other commit is neither new nor gone.
    const isIn = (project: Project, { symbol }: Declared) => project.index.files.some((_, at) => project.symbols(at).some((one) => one.name === symbol.name));
    const rank = (all: readonly Declared[]) => [...all].sort((a, b) => Number(told.has(b.symbol.name)) - Number(told.has(a.symbol.name)) || spanOf(b.symbol) - spanOf(a.symbol) || a.file - b.file || a.symbol.line - b.symbol.line);
    const pairs = [...symbols.kept, ...symbols.moved].filter(({ from, to }) => can(this.newer, to) && this.was.lines(from.file).length > 0);
    const same = (pair: SymbolPair) => this.change.origin.get(pair.to.file) === pair.from.file && this.was.file(pair.from.file).path === this.now.file(pair.to.file).path;
    const heads = (pair: SymbolPair) => [parametersOf(wholeHead(this.was, pair.from), this.was.file(pair.from.file).language)?.join(), parametersOf(wholeHead(this.now, pair.to), this.now.file(pair.to.file).language)?.join()];
    const code = (project: Project, on: Declared) => project.lines(on.file).slice(on.symbol.line - 1, on.symbol.endLine).join("\n");
    const pick = (all: readonly Declared[]) => rank(all)[0];
    const fresh = pick(symbols.added.filter((on) => can(this.newer, on) && !isIn(this.was, on)));
    const gone = pick(symbols.removed.filter((on) => can(this.older, on) && !isIn(this.now, on)));
    const other = pick(pairs.filter((pair) => same(pair) && isCallable(pair.to.symbol) && (([a, b]) => a !== undefined && b !== undefined && a !== b)(heads(pair))).map(({ to }) => to));
    const moved = pick(pairs.filter((pair) => this.was.file(pair.from.file).path !== this.now.file(pair.to.file).path && code(this.was, pair.from) === code(this.now, pair.to)).map(({ to }) => to));
    const inside = pick(pairs.filter((pair) => same(pair) && isCallable(pair.to.symbol) && pair.from.symbol.signature !== undefined && pair.from.symbol.signature === pair.to.symbol.signature && !pair.to.symbol.signature!.endsWith("…") && this.touched.get(pair.to.symbol)?.isCode).map(({ to }) => to));
    const still = pick(files.modified.flatMap(({ from, to }) => this.now.symbols(to).map((symbol): SymbolPair | null => { const old = this.was.symbols(from).find((one) => keyOf(one) === keyOf(symbol)); return old ? { from: { file: from, symbol: old }, to: { file: to, symbol } } : null; }))
      .filter((pair): pair is SymbolPair => pair !== null && can(this.newer, pair.to) && isCallable(pair.to.symbol) && spanOf(pair.to.symbol) > 1 && !this.touched.has(pair.to.symbol) && code(this.was, pair.from) === code(this.now, pair.to)).map(({ to }) => to));
    const found = ([[other, "It takes other arguments."], [fresh, "It is new."], [gone, "It is gone."], [moved, "It is in another file."], [inside, "It is called the same way, but works differently inside."], [still, "Nothing in it changed."]] as const)
      .flatMap(([on, label]) => on ? [{ on, label, examiner: on === gone ? this.older : this.newer }] : []);
    const items = found.slice(0, 5).map((one) => ({ ...one, name: one.examiner.name(one.on) }));
    if (items.length < 3 || items.every(({ on }) => on === still) || found.filter(({ on }) => on !== still).length < 2) return null;
    const random = this.newer.random("happened");
    const lines = items.map(({ on, name, examiner, label }) => `${name} ${label.replace(/^It /, "").replace(/^Nothing in it changed/, "stayed as it was").replace(/\.$/, "")} (line ${on.symbol.line} of ${examiner.path(on.file)}${on === gone ? " before" : ""})`);
    return this.newer.match({
      kind: "structure", form: "happened", about: "", value: 8, difficulty: "medium", level: "analysis", place: this.newer.place(items.find(({ on }) => on !== gone)!.on), citations: items.map(({ on, examiner }) => examiner.head(on)),
      prompt: "What happened to each of these in this change?", explanation: `${sentenceList(lines)}.`,
    }, items.map(({ name, label }) => [name, label] as const), [], random, { itemLabel: "Name", choiceLabel: "What happened" });
  }

  /** A line of the older commit, when its text is at hand. */
  private old(file: number, line: number): Citation[] { const count = this.was.lines(file).length; return line >= 1 && line <= count ? [this.was.cite(file, line, line)] : []; }
}

// ---- Small things ----

/** Whether one head is what another begins with, but for "async". */
const isPartOf = (head: string, whole: string): boolean => { const [a, b] = [head, whole].map((text) => text.replace(/\s+/g, "")) as [string, string]; return b.startsWith(a) || b.replace("async", "") === a; };
/** Whether a text can stand between backticks as a choice. */
const isLabel = (text: string): boolean => text.length <= MOST_LABEL && !text.endsWith("…") && !/[`\u0000-\u001f\u007f]/.test(text);
const symbolsOverlap = (line: number | undefined, { startLine, endLine }: Citation): boolean => line === undefined || (startLine <= line && line <= endLine);

/** How much of one text is in the other, by their words: 0 to 1. */
function likeness(a: string, b: string): number {
  const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]+|\d+/g) ?? []);
  const [left, right] = [words(a), words(b)];
  return [...left].filter((word) => right.has(word)).length / Math.max(1, left.size, right.size);
}

/** Directories two paths share from the top. */
function shares(place: string, path: string): number {
  const [a, b] = [place.split("/"), path.split("/")];
  let count = 0;
  while (count < a.length && a[count] === b[count]) count += 1;
  return count;
}

/** Where a line of the older commit would stand now; inside a change, where its replacement starts. */
function newerLine(hunks: readonly Hunk[], line: number): number {
  let shift = 0;
  for (const { from, to, newFrom, newTo } of hunks) {
    if (line <= from) break;
    if (line <= to) return newFrom + 1;
    shift = newTo - to;
  }
  return line + shift;
}
