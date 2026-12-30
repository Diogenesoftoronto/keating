/**
 * The forms a question about code can take. Every answer is worked out from the
 * code, and a wrong choice is offered only when the code rules it out: a function
 * said not to call another does not so much as mention its name.
 */
import { directoryOf } from "./classify.js";
import { GAP } from "./course-types.js";
import { closing } from "./fields.js";
import { seededRandom, shuffled } from "./hash.js";
import { innerFunctions, type Inner } from "./inner.js";
import { aboutSymbol, sentenceList, tick } from "./modules.js";
import { canLeaveOut, doing, doingIt, fullName, isCallable, isType, isWordCode, parametersOf, parameterTexts, sameSymbol, stemOf, type Declared, type Project, type Reference } from "./project.js";
import type { Citation, CodebaseQuestion, CodebaseQuestionPayload, EntryPoint, IndexedSymbol, QuestionDifficulty, QuestionKind } from "./types.js";

/** A question before it is given an id and a place in the bank. */
export interface Candidate {
  kind: QuestionKind;
  /** Which form it takes and what it asks about; the pair makes it the question it is. */
  form: string;
  about: string;
  /** Everything it is about, so that a bank does not dwell on one thing. */
  subjects: readonly string[];
  /** How much there is to learn from it. */
  value: number;
  difficulty: QuestionDifficulty;
  question: Omit<CodebaseQuestionPayload, "id">;
  citations: Citation[];
  /** The lines asked about: they decide the module and the tour stop. */
  place: { file: number; startLine: number; endLine: number };
  /** Set when it is about how the whole repository is laid out. */
  isLayout?: true;
  code?: CodebaseQuestion["code"];
  mutation?: CodebaseQuestion["mutation"];
}

type Asked = Omit<Candidate, "question" | "subjects"> & { prompt: string; level: NonNullable<CodebaseQuestionPayload["level"]>; explanation: string; hint?: string; subjects?: readonly string[] };
type Random = () => number;
/** One call in a function: where it is written, where its arguments end, and the function inside that makes it, if one does. */
interface Step { to: Declared; name: string; line: number; at: number; end: number; inner?: Inner }

/** Names that tell a learner nothing about what a function does. */
export const PLAIN_NAME = /^(?:constructor|init|new|initialize|main|_*\w{1,2}|__\w+__?|toString|to_s|String|equals|hashCode|clone|dispose|close|default|Default|fmt|drop|inspect|describe|get|set|clear|reset|size|length|empty|begin|end|next|self|this|value|name|key|test|setup|teardown|log|debug|warn|error|info|assert\w*|panic|print\w*|exit|min|max|Error\w*|Test\w*)$/;

const UNTOLD = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "when", "which", "whether", "giv", "us", "are", "not", "has", "have", "its", "all", "any", "one", "function", "method", "class", "object", "valu", "return", "get", "set", "new", "current"]);
/** Whether a declaration's name says too little to be offered as an answer. `Value.__add__` says enough. */
export const isPlain = ({ name, parent }: IndexedSymbol): boolean => PLAIN_NAME.test(name) && !(parent !== undefined && /^__\w+__$/.test(name) && name !== "__init__");
/** What builds a new object, by its language's name for it. */
export const isConstructor = ({ name, parent }: IndexedSymbol): boolean => parent !== undefined && /^(?:constructor|initialize|__init__|__construct)$/.test(name);

const STEMS = new Map<string, ReadonlySet<string>>();
/** The telling words of a name or sentence, without their endings, to see whether one gives the other away. */
export function stems(text: string): ReadonlySet<string> {
  const known = STEMS.get(text);
  if (known) return known;
  if (STEMS.size > 20_000) STEMS.clear();
  const words = text.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).map((word) => word.toLowerCase().replace(/(?<=\w{3})(?:ings?|ers?|ors?|ed|es|s|e)$/, ""));
  const found = new Set(words.filter((word) => word.length > 2 && !UNTOLD.has(word)));
  STEMS.set(text, found);
  return found;
}
const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].filter((word) => b.has(word)).length;
/** Whether two descriptions could be taken for one another. */
export function isAlike(a: string, b: string): boolean {
  const [left, right] = [stems(a), stems(b)];
  return shared(left, right) >= 0.5 * Math.max(1, Math.min(left.size, right.size));
}

const escaped = (name: string) => name.replace(/[$!?.*+()[\]{}|\\^]/g, "\\$&");
/** Where a name stands as a whole word, from an offset on; -1 when it does not. */
export function wordAt(text: string, name: string, from = 0): number {
  for (let at = text.indexOf(name, from); at >= 0; at = text.indexOf(name, at + 1)) if (!isWordCode(text.charCodeAt(at - 1)) && !isWordCode(text.charCodeAt(at + name.length))) return at;
  return -1;
}
export const hasWord = (text: string, name: string): boolean => wordAt(text, name) >= 0;
function wordCount(text: string, name: string): number {
  let count = 0;
  for (let at = wordAt(text, name); at >= 0; at = wordAt(text, name, at + 1)) count += 1;
  return count;
}
/** Declarations to pick wrong choices from; those further off are no more likely to be mistaken for the right one. */
const MOST_NEAR = 300;
/** Lines shown up to a gap that a question asks about. */
const MOST_LEADING = 20;
const lineRange = (startLine: number, endLine: number) => startLine === endLine ? `line ${startLine}` : `lines ${startLine} to ${endLine}`;
/** What to say when the learner may choose more than one. */
const ALL_THAT_FIT = "Choose all that fit.";

/** Whether only one order of the items satisfies "each leads to the next", starting with the first. */
export function isOnlyOrder<T>(items: readonly T[], leads: (from: T, to: T) => boolean): boolean {
  let found = 0;
  const walk = (at: number, left: readonly number[]): void => {
    if (!left.length) { found += 1; return; }
    for (const next of left) if (found < 2 && leads(items[at]!, items[next]!)) walk(next, left.filter((one) => one !== next));
  };
  walk(0, items.map((_, at) => at).slice(1));
  return found === 1;
}

export class Examiner {
  private readonly nearby = new Map<number, readonly Declared[]>();
  private readonly names = new Map<IndexedSymbol, string>();
  private readonly guarded = new Map<IndexedSymbol, readonly Guard[]>();
  private readonly neighbours = new Map<number, readonly number[]>();
  private readonly stepsOf = new Map<string, readonly Step[]>();
  private readonly jobs = new Map<IndexedSymbol, string | null>();
  private readonly given = new Map<IndexedSymbol, readonly string[]>();
  private readonly codes = new Map<IndexedSymbol, string>();
  private readonly inners = new Map<IndexedSymbol, readonly Inner[]>();
  private readonly byRank: readonly number[];
  private tests: readonly number[] | undefined;
  /** How many declarations of the project's own code have each full name. */
  private readonly named = new Map<string, number>();
  /** Names that tests, examples and the like declare. */
  private readonly outside = new Set<string>();

  /** `main` holds the files to ask about: the project's own code. */
  constructor(readonly project: Project, private readonly seed: string, private readonly main: readonly number[]) {
    this.byRank = [...main].sort((a, b) => project.file(b).rank - project.file(a).rank || a - b);
    for (const file of main) for (const symbol of project.file(file).symbols) { const name = this.name({ file, symbol }); this.named.set(name, (this.named.get(name) ?? 0) + 1); }
    project.index.files.forEach(({ symbols }, file) => { if (!project.isMain(file)) for (const symbol of symbols) this.outside.add(this.name({ file, symbol })); });
  }

  random(...parts: readonly string[]): Random { return seededRandom([this.seed, ...parts].join("\n")); }

  // ---- Naming and citing ----

  path(file: number): string { return tick(this.project.file(file).path); }
  name({ file, symbol }: Declared): string {
    const known = this.names.get(symbol) ?? tick(fullName(symbol, this.project.file(file).language));
    this.names.set(symbol, known);
    return known;
  }
  /** Its name, with its file when others are called the same. */
  title(on: Declared): string { return this.isOnly(on) ? this.name(on) : `${this.name(on)} in ${this.path(on.file)}`; }
  /** Whether no other declaration has its full name, so that the name alone says which one is meant. Every test may have helpers of the same name. */
  isOnly(on: Declared): boolean { return this.project.isMain(on.file) && (this.named.get(this.name(on)) ?? 1) < 2; }
  /** The same declaration has the same key as long as its file and name stay. */
  key({ file, symbol }: Declared): string { return `${this.project.file(file).path}#${symbol.parent ?? ""}#${symbol.name}`; }

  /** The lines that say what a declaration is: its comment and its first lines. */
  head({ file, symbol }: Declared): Citation {
    const { startLine, endLine } = this.project.range(file, symbol);
    const isPython = this.project.file(file).language === "python";
    return this.project.cite(file, startLine, endLine - startLine < 12 ? endLine : Math.min(endLine, symbol.line + (isPython && symbol.doc ? 5 : 2)));
  }

  /** One line, or a few when a call is spread over them. */
  at(file: number, line: number, endLine = line): Citation { return this.project.cite(file, line, Math.min(endLine, line + 11, this.project.lines(file).length)); }
  private lineAt(file: number, offset: number): number {
    const { lineStarts } = this.project.analysis(file)!;
    let line = lineStarts.length;
    while (line > 1 && lineStarts[line - 1]! > offset) line -= 1;
    return line;
  }

  code({ file, symbol }: Declared): string {
    const known = this.codes.get(symbol) ?? this.project.code(file, symbol.line, symbol.endLine);
    this.codes.set(symbol, known);
    return known;
  }
  /** The functions written inside a function. */
  private inner(on: Declared): readonly Inner[] {
    const known = this.inners.get(on.symbol) ?? (isCallable(on.symbol) ? innerFunctions(this.code(on), on.symbol.name, this.project.file(on.file).language) : []);
    this.inners.set(on.symbol, known);
    return known;
  }
  /** The function inside a function that the code at an offset of the file belongs to. */
  private innerAt(on: Declared, at: number): Inner | undefined {
    const start = this.project.analysis(on.file)?.lineStarts[on.symbol.line - 1] ?? 0;
    return this.inner(on).find((one) => start + one.start <= at && at < start + one.end);
  }
  /** The code that runs when a function does: that of the functions inside it is blanked. */
  private ownCode(on: Declared): string {
    const code = this.code(on);
    let done = 0;
    return this.inner(on).map(({ start, end }) => { const part = code.slice(done, start) + code.slice(start, end).replace(/[^\n]/g, " "); done = end; return part; }).join("") + code.slice(done);
  }
  mentions(on: Declared, name: string): boolean { return hasWord(this.code(on), name); }
  place({ file, symbol }: Declared): Candidate["place"] { return { file, ...this.project.range(file, symbol) }; }

  /** What a declaration is for, as its own comment puts it but without its name; null when that says too little. */
  job(on: Declared): string | null {
    const known = this.jobs.get(on.symbol);
    if (known !== undefined) return known;
    const job = this.readJob(on);
    this.jobs.set(on.symbol, job);
    return job;
  }

  private readJob({ file, symbol }: Declared): string | null {
    const said = symbol.doc ? aboutSymbol(symbol.name, this.project.purpose(file, symbol)) : "";
    const text = said.slice(symbol.name.length + 2).replace(/^:?\s+/, "").replace(/\.$/, "");
    if (!said || said.endsWith("…") || text.length < 16 || text.length > 180 || hasWord(text, symbol.name) || text.split("`").length % 2 === 0 || /https?:|\b(?:todo|fixme|deprecated|experimental|same as|see|internal use)\b|^[^a-z]*$/i.test(text) || stems(text).size < 2) return null;
    return `${/^[a-z][a-z'-]*(?:[\s,]|$)/.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text}.`;
  }

  // ---- What lies near ----

  private readable(file: number): boolean { return this.project.isMain(file) && this.project.lines(file).length > 0; }

  /** Files around one, nearest first: its module, what it uses and what uses it, then the most important ones. */
  around(file: number): readonly number[] {
    const known = this.neighbours.get(file);
    if (known) return known;
    const { module, imports } = this.project.file(file);
    const isMain = (at: number) => at !== file && this.project.isMain(at);
    const around = [...new Set([
      ...this.byRank.filter((at) => this.project.file(at).module === module).slice(0, 10), ...imports.map(({ to }) => to).slice(0, 8), ...this.project.users(file).map(({ from }) => from).slice(0, 8), ...this.byRank.slice(0, 10),
    ])].filter(isMain).filter((at) => this.readable(at));
    this.neighbours.set(file, around);
    return around;
  }

  /** Functions and types in and around a file, each under a name only it has. */
  private near(file: number): readonly Declared[] {
    const known = this.nearby.get(file);
    if (known) return known;
    const found = new Map<string, Declared>();
    for (const at of [file, ...this.around(file)]) for (const symbol of this.project.symbols(at)) {
      if ((!isCallable(symbol) && !isType(symbol)) || isPlain(symbol) || symbol.name === symbol.parent) continue;
      const one = { file: at, symbol };
      // Of two with one name neither can be told from the other in a choice, not even when one is in a test, nor `#respond` from `respond`.
      if (this.isOnly(one) && !this.outside.has(this.name(one)) && !(symbol.name[0] === "#" && this.project.symbols(at).some(({ name }) => name === symbol.name.slice(1)))) found.set(this.name(one), one);
    }
    const near = [...found.values()].slice(0, MOST_NEAR);
    this.nearby.set(file, near);
    return near;
  }

  /** Neighbours that make a wrong choice, the ones hardest to tell apart from the right one first. */
  wrong(file: number, random: Random, isWrong: (one: Declared) => boolean, closeness: (one: Declared) => number = () => 0): Declared[] {
    const { module } = this.project.file(file);
    const found: Declared[] = [];
    // Telling whether a choice is wrong means reading code, so it stops as soon as there are enough.
    for (const { one } of this.near(file).map((other) => ({ one: other, score: (other.file === file ? 2 : 0) + (this.project.file(other.file).module === module ? 1.5 : 0) + (other.symbol.doc ? 0.5 : 0) + closeness(other) + random() * 2.5 })).sort((a, b) => b.score - a.score)) {
      if (isWrong(one)) found.push(one);
      if (found.length >= 12) break;
    }
    return found;
  }

  wrongFiles(file: number, random: Random, isWrong: (file: number) => boolean, closeness: (file: number) => number = () => 0): number[] {
    const { module, language } = this.project.file(file);
    return this.around(file).filter(isWrong).map((at, order) => ({ at, score: (this.project.file(at).module === module ? 1.5 : 0) + (this.project.file(at).language === language ? 2 : 0) + closeness(at) + random() * 2.5 - order * 0.02 }))
      .sort((a, b) => b.score - a.score).map(({ at }) => at);
  }

  // ---- Writing questions down ----

  private write({ prompt, level, explanation, hint, subjects, ...asked }: Asked, answer: Partial<CodebaseQuestionPayload> & Pick<CodebaseQuestionPayload, "kind">): Candidate {
    const citations = asked.citations.filter((one, at, all) => all.findIndex(({ path, startLine, endLine }) => path === one.path && startLine === one.startLine && endLine === one.endLine) === at).slice(0, 8);
    return { ...asked, subjects: subjects ?? [asked.about], citations, question: { prompt, level, ...answer, explanation, ...(hint ? { hint } : {}) } };
  }

  private choices(labels: readonly string[], random: Random) { return shuffled(labels, random).map((label, at) => ({ id: "abcdefghijklmnop"[at]!, label })); }

  /** One right choice among up to four. Null when there are not two that are wrong. */
  one(asked: Asked, right: string, wrong: readonly string[], random: Random): Candidate | null {
    const others = [...new Set(wrong)].filter((label) => label !== right).slice(0, 3);
    if (others.length < 2 || [right, ...others].some((label) => label.length > 400)) return null;
    const choices = this.choices([right, ...others], random);
    return this.write(asked, { kind: "multiple_choice", choices, correctAnswer: choices.find(({ label }) => label === right)!.id });
  }

  /** Several right choices, and as many or one fewer that are wrong. */
  some(asked: Asked, right: readonly string[], wrong: readonly string[], random: Random): Candidate | null {
    const others = [...new Set(wrong)].filter((label) => !right.includes(label)).slice(0, Math.max(2, right.length));
    if (right.length < 2 || others.length < 2 || new Set(right).size < right.length) return null;
    const choices = this.choices([...right, ...others], random);
    return this.write({ ...asked, prompt: `${asked.prompt} ${ALL_THAT_FIT}` }, { kind: "multi_select", choices, correctAnswers: choices.filter(({ label }) => right.includes(label)).map(({ id }) => id) });
  }

  order(asked: Asked, inOrder: readonly string[], random: Random): Candidate | null {
    if (inOrder.length < 3 || new Set(inOrder).size < inOrder.length || inOrder.some((item) => item.includes(",") || item.length > 400)) return null;
    let items = shuffled(inOrder, random);
    // A list that is already in order asks nothing.
    if (items.every((item, at) => item === inOrder[at])) items = [...items.slice(1), items[0]!];
    return this.write(asked, { kind: "ordering", items, correctAnswers: [...inOrder] });
  }

  match(asked: Asked, pairs: ReadonlyArray<readonly [item: string, label: string]>, extra: readonly string[], random: Random, labels: { itemLabel: string; choiceLabel: string }): Candidate | null {
    const right = pairs.map(([, label]) => label);
    if (pairs.length < 3 || new Set([...right, ...extra]).size < right.length + extra.length || new Set(pairs.map(([item]) => item)).size < pairs.length) return null;
    const choices = this.choices([...right, ...extra], random);
    const shown = shuffled(pairs, random);
    const correctMatches = shown.map(([, label]) => choices.find((choice) => choice.label === label)!.id);
    return this.write(asked, { kind: "matching", items: shown.map(([item]) => item), choices, correctMatches, uniqueMatches: true, correctAnswer: shown.map(([item], at) => `${item}:${correctMatches[at]}`).join("; "), ...labels });
  }

  // ---- What a function does ----

  /** Its calls into the project, each function once, in the order written. Calls of its own come before those of a function inside it. */
  steps(on: Declared): readonly Step[] {
    const key = `${on.file} ${on.symbol.line} ${on.symbol.name}`;
    const known = this.stepsOf.get(key);
    if (known) return known;
    const steps: Step[] = [];
    const masked = this.project.analysis(on.file)?.masked ?? "";
    for (const { to, how, certain, line, at } of isCallable(on.symbol) ? this.project.references(on.file, on.symbol) : []) {
      // A name that an import changed would send the reader looking for a word that is not there.
      if (how !== "calls" || !certain || !masked.startsWith(to.symbol.name, at) || !this.readable(to.file) || !this.isOnly(to) || isPlain(to.symbol) || to.symbol.name === to.symbol.parent || /^[A-Z][A-Z0-9_]+$/.test(to.symbol.name)) continue;
      const inner = this.innerAt(on, at);
      const same = steps.findIndex((step) => sameSymbol(step.to, to));
      if (same >= 0 && nearness(steps[same]!) >= nearness({ inner })) continue;
      if (same >= 0) steps.splice(same, 1);
      const open = /^[\w$!?]*\s*(?:(?:::)?<[^()]*>)?\s*\(/.exec(masked.slice(at, at + 200));
      steps.push({ to, name: this.name(to), line, at, end: open ? closing(masked, at + open[0].length - 1) : at + to.symbol.name.length, ...(inner ? { inner } : {}) });
    }
    this.stepsOf.set(key, steps);
    return steps;
  }

  /** Those that run when their line is reached. Go and Swift can put one off until the function ends, and Go can hand one to a thread of its own. */
  private inTurn(on: Declared): readonly Step[] {
    const steps = this.steps(on);
    const { language } = this.project.file(on.file);
    if (language !== "go" && language !== "swift") return steps;
    const { masked } = this.project.analysis(on.file)!;
    const from = this.project.analysis(on.file)!.lineStarts[on.symbol.line - 1]!;
    const aside = [...this.code(on).matchAll(/\b(?:defer|go)\s+func\b[^{]*\{|\bdefer\s*\{|\b(?:defer|go)\s[^(\n]*\(/g)].map(({ 0: opened, index }) => ({ start: from + index, end: closing(masked, from + index + opened.length - 1) }));
    return steps.filter(({ at }) => !aside.some(({ start, end }) => start <= at && at < end));
  }

  /** The calls that can be put down to a function itself: not those of a function with a life of its own inside it. */
  private callsOf(on: Declared): readonly Step[] { return this.steps(on).filter(({ inner }) => !inner || inner.isHanded); }

  /** Functions that use a declaration, with the place where each does: those that do so themselves and whose name tells them apart, or all of them. */
  usersOf(on: Declared, isAll = false): Array<{ from: Declared; use: Reference }> {
    const { file, symbol } = on;
    const holder = symbol.parent ?? symbol.name;
    const files = [...new Set([file, ...this.project.users(file).filter(({ names }) => !names.length || names.includes(holder) || names.includes(symbol.name)).map(({ from }) => from)])]
      .sort((a, b) => Number(b === file) - Number(a === file) || this.project.file(b).rank - this.project.file(a).rank || a - b).slice(0, 14);
    return files.filter((at) => this.readable(at)).flatMap((at) => this.project.symbols(at).filter((from) => isCallable(from) && !(at === file && ((from.line <= symbol.line && symbol.endLine <= from.endLine) || (symbol.line <= from.line && from.endLine <= symbol.endLine))) && !(isType(symbol) && from.parent === symbol.name) && (isAll || (from.name !== from.parent && !isPlain(from) && this.isOnly({ file: at, symbol: from })))).flatMap((from) => {
      if (!this.mentions({ file: at, symbol: from }, symbol.name)) return [];
      const use = this.project.references(at, from).find(({ to, certain, at: place }) => certain && sameSymbol(to, on) && (isAll || (this.innerAt({ file: at, symbol: from }, place)?.isHanded ?? !this.innerAt({ file: at, symbol: from }, place))));
      return use ? [{ from: { file: at, symbol: from }, use }] : [];
    }));
  }

  /** "What does `splitWords` do?" */
  whatItDoes(on: Declared): Candidate | null {
    const job = this.job(on);
    const ofType = isType(on.symbol);
    if (!job || (!ofType && !isCallable(on.symbol))) return null;
    const about = this.key(on);
    const random = this.random("does", about);
    const named = stems(on.symbol.name);
    const jobs: string[] = [];
    for (const one of this.wrong(on.file, random, (other) => isType(other.symbol) === ofType && !sameSymbol(other, on), (other) => { const told = this.job(other); return told ? 3 + 2 * shared(named, stems(told)) : 0; })) {
      const other = this.job(one);
      if (other && !hasWord(other, on.symbol.name) && [job, ...jobs].every((told) => !isAlike(told, other))) jobs.push(other);
    }
    const isGivenAway = shared(named, stems(job)) > Math.max(0, ...jobs.slice(0, 3).map((other) => shared(named, stems(other))));
    const callers = this.usersOf(on).slice(0, 2);
    const users = callers.map(({ from }) => this.name(from));
    return this.one({
      kind: "read", form: "does", about, value: isGivenAway ? 5 : 8, difficulty: isGivenAway ? "easy" : "medium", level: "comprehension", place: this.place(on), citations: [this.head(on)],
      prompt: ofType ? `What is ${this.title(on)} for?` : random() < 0.5 ? `What does ${this.title(on)} do?` : `You come across a call to ${this.title(on)}. What does it do?`,
      explanation: `The comment ${this.project.file(on.file).language === "python" ? "below" : "above"} line ${on.symbol.line} of ${this.path(on.file)} says so.${users.length ? ` ${sentenceList(users)} ${callers.every(({ use }) => use.how === "calls") ? "call" : "use"}${users.length > 1 ? "" : "s"} it.` : ""}`,
      hint: `Look at line ${on.symbol.line} of ${this.path(on.file)}.`,
    }, job, jobs, random);
  }

  /** "Which function does this job?" */
  whichDoes(on: Declared): Candidate | null {
    const job = this.job(on);
    const ofType = isType(on.symbol);
    if (!job || !this.isOnly(on) || (!ofType && !isCallable(on.symbol))) return null;
    const about = this.key(on);
    const random = this.random("which-does", about);
    const told = stems(job);
    const wrong = this.wrong(on.file, random, (one) => isType(one.symbol) === ofType && !sameSymbol(one, on) && one.symbol.name !== on.symbol.name && !isAlike(job, this.job(one) ?? ""), (one) => 1.5 * shared(told, stems(one.symbol.name)));
    const leak = (one: Declared) => shared(told, stems(one.symbol.name));
    const isGivenAway = leak(on) > Math.max(0, ...wrong.slice(0, 3).map(leak));
    return this.one({
      kind: "locate", form: "which-does", about, value: isGivenAway ? 4 : 7, difficulty: isGivenAway ? "easy" : "medium", level: "comprehension", place: this.place(on), citations: [this.head(on)],
      prompt: ofType ? `Which of these types is described like this: “${job}”` : random() < 0.5 ? `Which function has this job: “${job}”` : `You need this done: “${job}” Which function does it?`,
      explanation: `That is what the comment of ${this.name(on)} says, at line ${on.symbol.line} of ${this.path(on.file)}.`,
    }, this.name(on), wrong.map((one) => this.name(one)), random);
  }

  /** "Which file defines `rankNotes`?" */
  definedIn(on: Declared): Candidate | null {
    const about = this.key(on);
    const random = this.random("defined", about);
    const named = stems(on.symbol.name);
    const hint = (file: number) => shared(named, stems(this.project.file(file).path));
    if (on.symbol.name === "main" || !this.isOnly(on)) return null;
    const users = this.project.users(on.file).filter(({ names }) => names.includes(on.symbol.parent ?? on.symbol.name));
    const wrong = this.wrongFiles(on.file, random, (file) => this.isElsewhere(file, on), (file) => 1.5 * hint(file) + (users.some(({ from }) => from === file) ? 1.5 : 0)).slice(0, 3);
    const isGivenAway = hint(on.file) > Math.max(0, ...wrong.map(hint));
    const name = this.name(on);
    const from = users.find(({ from: file }) => file !== on.file);
    return this.one({
      kind: "locate", form: "defined", about, value: isGivenAway ? 2 : 6, difficulty: isGivenAway ? "easy" : "medium", level: "recall", place: this.place(on), citations: [this.head(on)],
      prompt: random() < 0.5 ? `Which file defines ${name}?` : `You want to change how ${name} works. Which file do you open?`,
      explanation: `${name} is declared on line ${on.symbol.line} of ${this.path(on.file)}.`,
      ...(from ? { hint: `${this.path(from.from)} uses it. See what line ${from.line} there brings in.` } : {}),
    }, this.path(on.file), wrong.map((file) => this.path(file)), random);
  }

  /** Whether a file neither declares a name nor passes it on. */
  isElsewhere(file: number, { file: home, symbol: { name } }: Declared): boolean {
    if (file === home || this.project.symbols(file).some((symbol) => symbol.name === name)) return false;
    const facts = this.project.analysis(file)?.facts.imports ?? [];
    return !facts.some(({ reexport, names }) => reexport && (!names.length || names.some((one) => one.name === name || one.name === "*")));
  }

  /** "Line 37 calls `rankNotes`. Which file do you open to see what it does?" */
  opened(from: Declared, use: Reference): Candidate | null {
    const { to, line } = use;
    if (to.file === from.file || !use.certain || !this.readable(to.file) || isPlain(to.symbol) || to.symbol.name.length < 4) return null;
    const about = `${this.key(from)} ${this.key(to)}`;
    const random = this.random("opened", about);
    const named = stems(to.symbol.name);
    const hint = (file: number) => shared(named, stems(this.project.file(file).path));
    const beside = new Set(this.project.file(from.file).imports.map((edge) => edge.to));
    const wrong = [from.file, ...this.wrongFiles(from.file, random, (file) => file !== from.file && this.isElsewhere(file, to), (file) => (beside.has(file) ? 3 : 0) + 1.5 * hint(file))]
      .filter((file) => this.isElsewhere(file, to));
    const isGivenAway = hint(to.file) > Math.max(0, ...wrong.map(hint));
    const name = to.symbol.parent ? this.name(to) : tick(to.symbol.name);
    const edge = this.project.file(from.file).imports.find((one) => one.to === to.file && !one.reference && (one.names ?? []).includes(to.symbol.parent ?? to.symbol.name));
    return this.one({
      kind: "read", form: "opened", about, subjects: [this.key(from), this.key(to)], value: isGivenAway ? 4 : 7, difficulty: "easy", level: "application", place: { file: from.file, startLine: line, endLine: line },
      citations: [this.head(to), ...(edge ? [this.at(from.file, edge.line)] : []), this.at(from.file, line)],
      prompt: `Line ${line} of ${this.path(from.file)} ${doing(use, name)}. Which file do you open to see ${use.how === "calls" ? "what it does" : "what that is"}?`,
      explanation: `${edge ? `Line ${edge.line} brings it in from there, and line` : "Line"} ${to.symbol.line} of ${this.path(to.file)} declares it.`,
      hint: edge ? `See where the name comes from at the top of ${this.path(from.file)}.` : `Look for the file that declares ${tick(to.symbol.name)}.`,
    }, this.path(to.file), wrong.slice(0, 3).map((file) => this.path(file)), random);
  }

  /** "`rankNotes(candidates, words)`: what is `words` called inside `rankNotes`?" */
  receives(from: Declared, step: Step): Candidate | null {
    const { to, line, at, end } = step;
    const { language } = this.project.file(to.file);
    const names = parametersOf(to.symbol, language);
    if (!names || names.length < 2 || /^(?:swift|shell|ruby)$/.test(language ?? "")) return null;
    const masked = this.project.analysis(from.file)!.masked;
    const open = masked.indexOf("(", at);
    if (open < 0 || open >= end || end - at > 110 || masked.slice(at, end).includes("\n")) return null;
    const given = argumentsOf(masked, open, end - 1).map(([a, b]) => this.project.text(from.file).slice(a, b).trim());
    if (given.length < 2 || given.length > names.length || given.some((one) => !one || /^(?:\.\.\.|\*|&&|\w+\s*[:=](?![:=]))/.test(one))) return null;
    const about = `${this.key(from)} ${this.key(to)}`;
    const random = this.random("receives", about);
    const fits = given.map((text, position) => ({ text, position, name: names[position]! })).filter(({ text, name }) => text.length <= 40 && /[A-Za-z]/.test(text) && !/^(?:null|nil|None|true|false|undefined|self|this)$/i.test(text) && !shared(stems(text), stems(name)) && !hasWord(text, name) && given.filter((one) => one === text).length === 1);
    const chosen = fits[Math.floor(random() * fits.length)];
    if (!chosen) return null;
    const others = names.filter((name) => name !== chosen.name);
    const extra = this.wrong(to.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, to)).flatMap((one) => parametersOf(one.symbol, this.project.file(one.file).language) ?? []).filter((name) => !names.includes(name) && name.length > 1);
    const place = ["first", "second", "third", "fourth", "fifth", "sixth"][chosen.position];
    return this.one({
      kind: "read", form: "receives", about, subjects: [this.key(from), this.key(to)], value: 7.5, difficulty: names.length > 2 ? "hard" : "medium", level: "application", place: { file: from.file, startLine: line, endLine: line }, citations: [this.head(to), this.at(from.file, line)],
      prompt: `Line ${line} of ${this.path(from.file)} says ${tick(this.project.text(from.file).slice(at, end))}. What is ${tick(chosen.text)} called inside ${this.name(to)}?`,
      explanation: `It is passed ${place ? `in ${place} place` : `as argument ${chosen.position + 1}`}, and the ${place ?? `number ${chosen.position + 1}`} parameter on line ${to.symbol.line} of ${this.path(to.file)} is ${tick(chosen.name)}.`,
      hint: `Compare the call with the first line of ${this.name(to)}.`,
    }, tick(chosen.name), [...shuffled(others, random), ...extra].map(tick), random);
  }

  /** "`find` checks `words.length === 0` on line 34. What happens when that is true?" */
  outcomes(on: Declared): Candidate[] {
    const guards = this.guards(on);
    const near = [...guards.flatMap(({ outcome, otherwise }) => otherwise ? [outcome, otherwise] : [outcome]), ...this.returns(on)];
    const loops = /\b(?:for|foreach|while|loop|until|do)\b|\.each\b/.test(this.ownCode(on));
    return guards.slice(0, 3).flatMap((guard) => {
      const about = `${this.key(on)} ${guard.condition}`;
      if (guards.filter(({ condition }) => condition === guard.condition).length > 1) return [];
      const random = this.random("outcome", about);
      const elsewhere = this.wrong(on.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on)).flatMap((one) => [...this.guards(one).map(({ outcome }) => outcome), ...this.returns(one)]);
      const { language } = this.project.file(on.file);
      const code = this.leadingTo(on, guard);
      /** Whether something can stand where the lines shown have their gap: something does, and after a `return` it is what comes back. */
      const fits = (outcome: string) => (loops || !IN_LOOPS.has(outcome)) && (!code || (outcome !== GOES_ON && (!guard.otherwise || outcome.startsWith("It returns `"))));
      // What the lines above the gap already say is no surprise, so it comes last.
      const isSeen = (outcome: string) => { const said = /`(.*)`/.exec(outcome)?.[1]; return code !== undefined && said !== undefined && new RegExp(`\\b(?:return|throw|raise)\\s+(?:new\\s+)?${escaped(said)}(?![\\w$])`).test(code.text); };
      const others = [...new Set(near)].filter((outcome) => outcome !== guard.outcome);
      // Handing back what it was given is a mistake to think of where there is little else to choose from.
      const given = (parametersOf(on.symbol, language) ?? []).filter((name) => /^[a-z_]\w*$/i.test(name)).map((name) => `It returns ${tick(name)}.`);
      const wrong = [...new Set([...(guard.otherwise ? [guard.otherwise] : []), ...shuffled(others, random).slice(0, 2), ...shuffled(usualOutcomes(language, guard.outcome), random), ...others, ...elsewhere, ...given])]
        .filter((outcome) => outcome !== guard.outcome && !(isNothing(outcome, language) && isNothing(guard.outcome, language)) && fits(outcome)).sort((a, b) => Number(isSeen(a)) - Number(isSeen(b)));
      // Beside one particular error, just any error is no choice of its own.
      const fails = wrong.findIndex((outcome) => FAILS.test(outcome));
      if (fails >= 0 && wrong.slice(0, 3).some((outcome) => /^It (?:raises|throws) `/.test(outcome))) wrong.splice(fails, 1);
      const made = this.one({
        kind: "read", form: "outcome", about, subjects: [this.key(on)], value: 8 + (new Set(near).size > 2 ? 1 : 0), difficulty: "medium", level: "comprehension", place: { file: on.file, startLine: guard.line, endLine: guard.endLine }, citations: [this.at(on.file, guard.line, guard.endLine)],
        prompt: `${this.name(on)} checks ${tick(guard.condition)} on line ${guard.line} of ${this.path(on.file)}. What happens when that is ${guard.when ? "true" : "not true"}?`,
        explanation: `${guard.endLine > guard.line ? `Lines ${guard.line} and ${guard.outcomeLine}` : `Line ${guard.line}`} of ${this.path(on.file)} ${guard.endLine > guard.line ? "say" : "says"} so.${guard.isLast ? " Nothing below it runs in that case." : ""}`,
        hint: code ? `Ask yourself what ${this.name(on)} can still do when that is ${guard.when ? "true" : "not true"}.` : `Read ${this.name(on)} from line ${on.symbol.line}.`,
        ...(code ? { code } : {}),
      }, guard.outcome, wrong, random);
      return made ? [made] : [];
    });
  }

  /** A function down to a condition in it, with what the condition leads to left blank. Undefined when its lines are too long to show. */
  private leadingTo(on: Declared, { hidden, conditionEnd, line, outcomeLine }: Guard): CodebaseQuestion["code"] {
    const { path, language } = this.project.file(on.file);
    const [text, lines] = [this.project.text(on.file), this.project.lines(on.file)];
    let from = Math.max(on.symbol.line, Math.min(line, language === "python" ? this.belowDocstring(on) : on.symbol.line));
    if (outcomeLine - from >= MOST_LEADING) {
      from = outcomeLine - MOST_LEADING + 1;
      // A stretch out of a longer function had better begin where one begins: below a gap, or else with a statement of the outermost block in view.
      const first = lines.slice(from - 1, Math.min(line, from + MOST_LEADING / 2));
      const indent = (one: string) => /^[ \t]*[^\s})\].,;:?&|+*<>=-]/.test(one) ? /^\s*/.exec(one)![0].length : Infinity;
      const blank = first.findIndex((one) => !one.trim());
      from += Math.max(0, blank >= 0 && blank + 1 < first.length ? blank + 1 : first.map(indent).indexOf(Math.min(...first.map(indent))));
    }
    let shown = "";
    let done = this.project.analysis(on.file)!.lineStarts[from - 1]!;
    for (const [at, end] of hidden) { shown += `${text.slice(done, at)}${GAP}`; done = end; }
    // Ruby says what happens before it says when.
    shown = `${shown}${text.slice(done, Math.max(done, conditionEnd))}`.replace(/\r\n?/g, "\n");
    return shown.split("\n").some((one) => one.length > 400) ? undefined : { path, startLine: from, language, text: shown };
  }

  /** The first line of a Python function that runs. What its docstring says of the result is not for a question to tell. */
  private belowDocstring(on: Declared): number {
    const code = this.code(on);
    const start = this.project.analysis(on.file)!.lineStarts[on.symbol.line - 1]!;
    const signed = Math.max(0, closing(code, code.indexOf("(")));
    const head = /:[ \t]*\n/.exec(code.slice(signed));
    if (!head) return on.symbol.line;
    const body = signed + head.index + head[0].length;
    const quoted = /^\s*[rRuU]?("""|'''|"|')/.exec(this.project.text(on.file).slice(start + body, start + body + 200));
    if (!quoted) return on.symbol.line;
    const next = code.slice(body + quoted[0].length).search(/\w/);
    return next < 0 ? on.symbol.line : this.lineAt(on.file, start + body + quoted[0].length + next);
  }

  /** Conditions of a function that settle at once what happens. */
  private guards(on: Declared): readonly Guard[] {
    const known = this.guarded.get(on.symbol) ?? this.readGuards(on);
    this.guarded.set(on.symbol, known);
    return known;
  }

  private readGuards(on: Declared): Guard[] {
    const { file, symbol } = on;
    const { language } = this.project.file(file);
    const analysis = this.project.analysis(file);
    if (!analysis?.masked || language === "shell") return [];
    const text = this.project.text(file);
    const from = analysis.lineStarts[symbol.line - 1]!;
    // A `return` in a function inside this one ends that one.
    const [code, body] = [this.code(on), this.ownCode(on)];
    const found: Guard[] = [];
    // Go hands back what its named results hold, and code that waits for an end or a failure still runs.
    const namesResults = language === "go" && /^\s*\(\s*\w+[\w, ]*\s[*\w[\].]+/.test(body.slice(closing(body, body.indexOf("(", body.search(new RegExp(`\\b${escaped(symbol.name)}\\s*[([]`))))));
    const isCaught = /\b(?:finally|ensure|defer|catch|except|rescue)\b/.test(body);
    const add = (condition: readonly [number, number], outcome: readonly [number, number], when: boolean, end: number) => {
      const [said, statement] = [condition, outcome].map(([a, b]) => text.slice(from + a, from + b).trim()) as [string, string];
      const done = outcomeOf(statement);
      // `return function () {` hands back more than one line can say.
      if (/^\s*\{/.test(code.slice(outcome[1])) || /[=-]>$/.test(statement)) return;
      if (!done || said.length < 3 || said.length > 90 || /\n/.test(said) || /\berr\b\s*!=\s*nil|:=|\blet\b|^\(.*\)$/.test(said) || !balanced(body.slice(...condition))) return;
      if ((statement === "return" && namesResults) || (/^break\b/.test(statement) && leavesSwitch(body, condition[0]))) return;
      const line = this.lineAt(file, from + condition[0]);
      found.push({ condition: said, when, outcome: done, conditionEnd: from + condition[1], hidden: [[from + outcome[0], from + outcome[1]]], line, outcomeLine: this.lineAt(file, from + outcome[0]), endLine: this.lineAt(file, from + end), ...(/^(?:return|throw|raise)\b/.test(statement) && !isCaught ? { isLast: true } : {}) });
    };
    // `return a if b else c`, `return b ? a : c`
    for (const match of body.matchAll(/^[ \t]*return[ \t]+([^\n;]+?);?[ \t]*$/gm)) {
      const start = from + match.index + match[0].indexOf(match[1]!);
      const [condition, yes, no] = chosenBetween(match[1]!, language) ?? [];
      if (!condition || !yes || !no) continue;
      const slice = ([a, b]: readonly [number, number]) => `return ${text.slice(start + a, start + b).trim()}`;
      const place = ([a, b]: readonly [number, number]): readonly [number, number] => { const inside = text.slice(start + a, start + b); return [start + a + inside.length - inside.trimStart().length, start + a + inside.trimEnd().length]; };
      const [first, other] = [outcomeOf(slice(yes)), outcomeOf(slice(no))];
      const said = text.slice(start + condition[0], start + condition[1]).trim();
      const line = this.lineAt(file, start);
      if (first && other && first !== other && said.length >= 3 && said.length <= 90) found.push({ condition: said, when: true, outcome: first, otherwise: other, conditionEnd: start + condition[1], hidden: [place(yes), place(no)].sort((a, b) => a[0] - b[0]), line, outcomeLine: line, endLine: line });
    }
    // `return x if y`, `raise Z unless y`
    if (language === "ruby") {
      for (const match of body.matchAll(/^[ \t]*((?:return|raise|next|break)\b[^\n]*?)[ \t]+(if|unless)[ \t]+([^\n]+?)[ \t]*$/gm)) {
        const start = match.index + match[0].indexOf(match[1]!);
        const condition = match.index + match[0].lastIndexOf(match[3]!);
        add([condition, condition + match[3]!.trimEnd().length], [start, start + match[1]!.trimEnd().length], match[2] === "if", start);
      }
      return found;
    }
    for (const match of body.matchAll(/(?<=^|\n)([ \t]*)(if|unless)\b[ \t]*(?=[^\n])/g)) {
      const start = match.index + match[0].length;
      let condition: [number, number];
      let after: number;
      if (body[start] === "(" && language !== "python" && language !== "go" && language !== "rust" && language !== "swift") {
        const close = closing(body, start);
        condition = [start + 1, close - 1];
        after = close;
      } else {
        const stop = body.slice(start, start + 200).search(language === "python" ? /:[ \t]*(?:\n|$)/ : /\{[ \t]*(?:\n|$)/);
        if (stop < 0 || body.slice(start, start + stop).includes("\n")) continue;
        condition = [start, start + stop];
        after = start + stop;
      }
      const rest = body.slice(after, after + 400);
      const block = language === "python" ? /^:[ \t]*\n[ \t]*((?:return|raise|continue|break)\b[^\n]*)\n?/.exec(rest)
        : /^[ \t]*\{[ \t]*\n[ \t]*((?:return|throw|continue|break)\b[^\n]*?);?[ \t]*\n[ \t]*\}/.exec(rest) ?? /^[ \t]*\{?[ \t]*\n?[ \t]*((?:return|throw|continue|break)\b[^\n;]*?);?[ \t]*\}?[ \t]*(?:\n|$)/.exec(rest);
      if (!block || !balanced(block[1]!)) continue;
      const at = after + block[0].indexOf(block[1]!);
      add(condition, [at, at + block[1]!.trimEnd().length], true, at);
    }
    return found;
  }

  /** What a function returns on the lines that say so in full. */
  private returns(on: Declared): readonly string[] {
    const { file, symbol } = on;
    const known = this.given.get(symbol);
    if (known) return known;
    const analysis = this.project.analysis(file);
    const from = analysis?.lineStarts[symbol.line - 1] ?? 0;
    const text = this.project.text(file);
    const found = !analysis?.masked ? [] : [...this.code(on).matchAll(/^[ \t]*(?:[{;][ \t]*)?(return\b[^\n;{}]+)(?:;|$)/gm)].flatMap((match) => {
      const at = from + match.index + match[0].indexOf(match[1]!);
      if (this.innerAt(on, at)) return [];
      // `return total if total > 0` hands back what stands before the condition.
      const said = this.project.file(file).language === "ruby" ? match[1]!.split(/\s(?:if|unless)\s/)[0]! : match[1]!;
      return balanced(said) && !/ \? .* : |\bif\b.*\belse\b/.test(said) ? outcomeOf(text.slice(at, at + said.trimEnd().length)) ?? [] : [];
    });
    this.given.set(symbol, found);
    return found;
  }

  /** "What do you get back from `readOptions`?" */
  givesBack(on: Declared): Candidate | null {
    const { language } = this.project.file(on.file);
    const right = returnTypeOf(on.symbol.signature, on.symbol.name, language);
    if (!right || !isCallable(on.symbol)) return null;
    const about = this.key(on);
    const random = this.random("returns", about);
    const wrong = [...new Set(this.wrong(on.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on)).flatMap((one) => returnTypeOf(one.symbol.signature, one.symbol.name, this.project.file(one.file).language) ?? []))].filter((type) => type !== right);
    // A name of the project says more than "string".
    const isTelling = /[A-Z]\w{3,}/.test(right.replace(/\b(?:Promise|Result|Option|Vec|String|Array|List|Optional|Map|Set)\b/g, ""));
    return this.one({
      kind: "read", form: "returns", about, value: isTelling ? 5.5 : 2, difficulty: "easy", level: "recall", place: this.place(on), citations: [this.head(on)],
      prompt: `What do you get back from ${this.title(on)}?`, explanation: `Line ${on.symbol.line} of ${this.path(on.file)} says so: ${tick(on.symbol.signature!)}.`,
    }, tick(right), wrong.map(tick), random);
  }

  /** "Which arguments does `scoreNote` take?" */
  takesArguments(on: Declared): Candidate | null {
    if (!isCallable(on.symbol)) return null;
    const isMaker = isConstructor(on.symbol);
    const named = (one: Declared) => {
      const { language } = this.project.file(one.file);
      const names = parametersOf(one.symbol, language);
      const isFree = parameterTexts(one.symbol)?.map((text) => canLeaveOut(text, language)) ?? [];
      return names && names.length > 1 && new Set(names).size === names.length ? { names, needed: names.filter((_, at) => !isFree[at]) } : null;
    };
    // Only what a call cannot leave out has to be given.
    const listed = (one: Declared) => { const found = named(one); const names = isMaker ? found?.needed : found?.names; return names?.length ? sentenceList(names.map(tick)) : null; };
    const [own, right] = [named(on), listed(on)];
    if (!own || !right) return null;
    const free = isMaker ? own.names.filter((name) => !own.needed.includes(name)) : [];
    const about = this.key(on);
    const random = this.random("arguments", about);
    const count = right.split("`").length;
    const others = [...this.wrong(on.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on)), ...(isMaker ? this.project.symbols(on.file).filter((symbol) => isConstructor(symbol) && symbol !== on.symbol).map((symbol) => ({ file: on.file, symbol })) : [])]
      .flatMap((one) => listed(one) ?? []).map((label, order) => ({ label, score: -Math.abs(label.split("`").length - count) - order * 0.1 })).sort((a, b) => b.score - a.score).map(({ label }) => label);
    return this.one({
      kind: "read", form: "arguments", about, value: 5, difficulty: "easy", level: "recall", place: this.place(on), citations: [this.head(on)],
      prompt: isMaker ? `What do you have to give ${tick(on.symbol.parent!)}${this.isOnly(on) ? "" : ` in ${this.path(on.file)}`} to create one?` : `Which arguments does ${this.title(on)} take?`,
      explanation: `Line ${on.symbol.line} of ${this.path(on.file)} says so: ${tick(on.symbol.signature!)}.${free.length ? ` A call may leave out ${sentenceList(free.map(tick))}.` : ""}`,
    }, right, [...(free.length ? [sentenceList(own.names.map(tick))] : []), ...others], random);
  }

  // ---- Following the calls ----

  /** "Which of these does `main` call first?" */
  callsFirst(on: Declared): Candidate | null {
    const [steps, handed] = [this.inTurn(on).filter(({ inner }) => !inner), this.steps(on).filter(({ inner }) => inner?.isHanded)];
    const [first] = steps;
    // Nobody can say from here when a function that is handed over runs.
    if (steps.length < 2 || !first || handed.some(({ at }) => at < first.at)) return null;
    const about = this.key(on);
    const random = this.random("first", about);
    const code = this.code(on);
    const start = this.project.analysis(on.file)!.lineStarts[on.symbol.line - 1]!;
    // A later call may stand inside the first one's arguments and so run before it.
    const later = steps.slice(1).filter(({ at, line, to }) => at >= first.end && line > first.line && wordAt(code, to.symbol.name) + start > first.at);
    if (!later.length || steps.some((step) => step !== first && step.at >= first.at && step.at < first.end)) return null;
    const outside = this.wrong(on.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on) && !hasWord(code, one.symbol.name));
    const wrong = [...shuffled(later, random).slice(0, 2).map(({ name }) => name), ...outside.map((one) => this.name(one)), ...later.map(({ name }) => name)];
    return this.one({
      kind: "trace", form: "first", about, subjects: [this.key(on), this.key(first.to)], value: 7, difficulty: later.length > 1 ? "medium" : "easy", level: "comprehension", place: this.place(on), citations: [this.at(on.file, first.line), this.head(on)],
      prompt: random() < 0.5 || !this.isAlways(on, first.line) ? `Read ${this.name(on)} in ${this.path(on.file)} from the top. Which of these does it call first?` : `${this.name(on)} in ${this.path(on.file)} starts to run. Which of these functions is the first it calls?`,
      explanation: `It calls ${first.name} on line ${first.line}. ${later.length > 1 ? `The others come later or not at all: ${sentenceList(later.slice(0, 2).map(({ name, line }) => `${name} is on line ${line}`))}.` : `${later[0]!.name} comes later, on line ${later[0]!.line}.`}`,
      hint: `The function starts on line ${on.symbol.line}.`,
    }, first.name, wrong, random);
  }

  /** Whether a line runs every time its function does: no condition or loop holds it, and nothing ends the function before. */
  private isAlways({ file, symbol }: Declared, line: number): boolean {
    const indent = (at: number) => /^\s*/.exec(this.project.lines(file)[at - 1]!)![0].length;
    const code = (at: number) => this.project.code(file, at, at);
    return !/&&|\|\||\?|\b(?:if|unless|for|while|and|or|case|else)\b/.test(code(line))
      && Array.from({ length: Math.max(0, line - symbol.line - 1) }, (_, row) => symbol.line + row + 1).every((at) => !code(at).trim() || (indent(at) >= indent(line) && !/\b(?:return|throw|raise|break|continue)\b/.test(code(at))));
  }

  /** "In which order do these calls come?" */
  callOrder(on: Declared): Candidate | null {
    const code = this.code(on);
    const chosen: Step[] = [];
    for (const step of this.inTurn(on)) {
      const last = chosen.at(-1);
      if (!step.inner && wordCount(code, step.to.symbol.name) === 1 && (!last || (step.line > last.line && step.at >= last.end))) chosen.push(step);
    }
    if (chosen.length < 3) return null;
    const about = this.key(on);
    const random = this.random("order", about);
    // Of a long list, a run of neighbours: they are the steps that hang together.
    const start = Math.floor(random() * Math.max(1, chosen.length - 4));
    const items = chosen.slice(start, start + 5);
    return this.order({
      kind: "trace", form: "order", about, subjects: [this.key(on), ...items.map(({ to }) => this.key(to))], value: 8 + (items.length > 3 ? 1 : 0), difficulty: items.length > 3 ? "hard" : "medium", level: "analysis", place: { file: on.file, startLine: items[0]!.line, endLine: items.at(-1)!.line },
      citations: items.at(-1)!.line - items[0]!.line < 40 ? [this.project.cite(on.file, items[0]!.line, items.at(-1)!.line)] : items.map(({ line }) => this.at(on.file, line)),
      prompt: `Follow ${this.name(on)} in ${this.path(on.file)} from its first line to its last. In which order do these calls come?`,
      explanation: `${sentenceList(items.map(({ name, line }) => `${name} is on line ${line}`))}.`,
      hint: `The function starts on line ${on.symbol.line}.`,
    }, items.map(({ name }) => name), random);
  }

  /** "Which of these does `find` call?" */
  callsWhich(on: Declared): Candidate | null {
    const steps = this.callsOf(on);
    if (steps.length < 2) return null;
    const about = this.key(on);
    const random = this.random("calls", about);
    const code = this.code(on);
    const right = shuffled(steps, random).slice(0, 3).sort((a, b) => a.at - b.at);
    const wrong = this.wrong(on.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on) && !hasWord(code, one.symbol.name)).map((one) => this.name(one));
    return this.some({
      kind: "trace", form: "calls", about, subjects: [this.key(on), ...right.map(({ to }) => this.key(to))], value: 6, difficulty: "medium", level: "comprehension", place: this.place(on), citations: right.map(({ line }) => this.at(on.file, line)),
      prompt: `Which of these functions does ${this.name(on)} in ${this.path(on.file)} call itself?`, explanation: `${sentenceList(right.map(({ name, line }) => `${name} is called on line ${line}`))}. The others are not mentioned in it.`,
      hint: `Read ${lineRange(on.symbol.line, on.symbol.endLine)}.`,
    }, right.map(({ name }) => name), wrong, random);
  }

  /** "Which of these functions calls `splitWords`?" */
  whoUses(on: Declared, users: ReadonlyArray<{ from: Declared; use: Reference }> = this.usersOf(on)): Candidate | null {
    if (!users.length) return null;
    const about = this.key(on);
    const random = this.random("who", about);
    const { from, use } = users[Math.floor(random() * Math.min(4, users.length))]!;
    const name = this.title(on);
    const wrong = this.wrong(from.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on) && !sameSymbol(one, from) && !this.mentions(one, on.symbol.name));
    const what = doing(use, name);
    const others = users.length - 1;
    return this.one({
      kind: "trace", form: "who", about, subjects: [this.key(on), this.key(from)], value: 7 - Math.min(3, Math.max(0, others - 3) * 0.5), difficulty: "medium", level: "comprehension", place: this.place(on), citations: [this.at(from.file, use.line), this.head(on)],
      prompt: isCallable(on.symbol) && random() < 0.5 ? `Something goes wrong inside ${name}. Which of these functions ${doingIt(use)} directly?` : `Which of these functions ${what}?`,
      explanation: `${this.name(from)} ${what} on line ${use.line} of ${this.path(from.file)}. ${others ? `${others === 1 ? "One more function does" : `${others} more functions do`} the same, but not the others listed here.` : "The others never mention it."}`,
      hint: `${name} is declared in ${this.path(on.file)}.`,
    }, this.name(from), wrong.map((one) => this.name(one)), random);
  }

  /** "`main` does not call `readNotes` itself. Which function stands between them?" */
  between(on: Declared): Candidate | null {
    const code = this.code(on);
    const about = this.key(on);
    const random = this.random("between", about);
    const ways = this.callsOf(on).flatMap((step) => this.callsOf(step.to).filter(({ to }) => !sameSymbol(to, on) && !sameSymbol(to, step.to) && to.symbol.name !== step.to.symbol.name && !hasWord(code, to.symbol.name)).map((next) => ({ step, next, score: (next.to.symbol.doc ? 1 : 0) + (next.to.file !== step.to.file ? 1 : 0) + (this.steps(next.to).length ? 1 : 0) + random() * 2 })));
    const [best] = ways.sort((a, b) => b.score - a.score);
    if (!best) return null;
    const { step, next } = best;
    const target = next.to.symbol.name;
    const others = this.callsOf(on).filter(({ to }) => !sameSymbol(to, step.to) && !this.mentions(to, target)).map(({ name }) => name);
    const wrong = this.wrong(step.to.file, random, (one) => isCallable(one.symbol) && !sameSymbol(one, on) && !sameSymbol(one, step.to) && !sameSymbol(one, next.to) && !this.mentions(one, target)).map((one) => this.name(one));
    return this.one({
      kind: "trace", form: "between", about, subjects: [this.key(on), this.key(step.to), this.key(next.to)], value: 9, difficulty: "hard", level: "analysis", place: this.place(on), citations: [this.at(on.file, step.line), this.at(step.to.file, next.line)],
      prompt: `${this.title(on)} never calls ${next.name} itself, but one of the functions it calls does. Which one?`,
      explanation: `${this.name(on)} calls ${step.name} on line ${step.line} of ${this.path(on.file)}, and that calls ${next.name} on line ${next.line} of ${this.path(step.to.file)}.`,
      hint: `Start from the calls in ${lineRange(on.symbol.line, on.symbol.endLine)} of ${this.path(on.file)}.`,
    }, step.name, [...shuffled(others, random).slice(0, 2), ...wrong], random);
  }

  /** "Put these in the order in which they hand the work on." */
  chain(on: Declared): Candidate | null {
    const about = this.key(on);
    const random = this.random("chain", about);
    const leads = (from: Step, to: Step) => this.mentions(from.to, to.to.symbol.name);
    const start: Step = { to: on, name: this.name(on), line: on.symbol.line, at: 0, end: 0 };
    let best: Step[] = [];
    let budget = 300;
    const walk = (path: Step[]): void => {
      if (path.length > best.length && path.length > 2 && isOnlyOrder(path, leads)) best = path;
      if (path.length >= 5) return;
      for (const next of shuffled(this.callsOf(path.at(-1)!.to), random).slice(0, 6)) {
        if (best.length >= 5 || (budget -= 1) < 0) return;
        if (path.every(({ to, name }) => !sameSymbol(to, next.to) && name !== next.name)) walk([...path, next]);
      }
    };
    walk([start]);
    if (best.length < 4) return null;
    const calls = best.slice(1).map((step, at) => ({ from: best[at]!, step }));
    return this.order({
      kind: "trace", form: "chain", about, subjects: best.map(({ to }) => this.key(to)), value: 9.5, difficulty: "hard", level: "analysis", place: this.place(on), citations: calls.map(({ from, step }) => this.at(from.to.file, step.line)),
      prompt: `${this.title(on)} sets off a chain of calls that ends in ${best.at(-1)!.name}. Put the functions in order, so that each one calls the next.`,
      explanation: `${sentenceList(calls.map(({ from, step }) => `${from.name} calls ${step.name} on line ${step.line} of ${this.path(from.to.file)}`))}.`,
      hint: `Start at line ${on.symbol.line} of ${this.path(on.file)}.`,
    }, best.map(({ name }) => name), random);
  }

  // ---- What depends on what ----

  /** "You rename `rankNotes`. Which of these files have to change as well?" */
  follows(on: Declared): Candidate | null {
    const { file, symbol } = on;
    if (symbol.parent || this.project.lines(file).length === 0) return null;
    const { index } = this.project;
    const about = this.key(on);
    const random = this.random("follows", about);
    const isFull = (at: number) => /^(?:source|test)$/.test(index.files[at]!.category) && this.project.lines(at).length > 0;
    const users = [...new Set(this.project.users(file).filter(({ names }) => names.includes(symbol.name)).map(({ from }) => from))].filter((at) => isFull(at) && hasWord(this.project.analysis(at)!.masked, symbol.name));
    const calls = users.filter((at) => new RegExp(`(?<![\\w$])${escaped(symbol.name)}\\s*\\(`).test(this.project.analysis(at)!.masked));
    const asksForCalls = isCallable(symbol) && calls.length > 1 && random() < 0.6;
    const right = shuffled((asksForCalls ? calls : users).sort((a, b) => index.files[b]!.rank - index.files[a]!.rank || a - b).slice(0, 5), random).slice(0, 3).sort((a, b) => a - b);
    const near = [...new Set([...this.around(file), ...right.flatMap((at) => this.around(at)), ...this.byRank].slice(0, 28))].filter((at) => at !== file && isFull(at) && !hasWord(this.project.text(at), symbol.name));
    const wrong = near.map((at, order) => ({ at, score: random() * 3 - order * 0.1 + (this.project.file(at).imports.some(({ to }) => to === file) ? 3 : 0) })).sort((a, b) => b.score - a.score).map(({ at }) => at);
    const lineIn = (at: number) => { const text = this.project.analysis(at)!.masked; const uses = [...text.matchAll(new RegExp(`(?<![\\w$])${escaped(symbol.name)}(?![\\w$])${asksForCalls ? "(?=\\s*\\()" : ""}`, "g"))]; return this.lineAt(at, uses.at(-1)!.index); };
    const lines = right.map((at) => ({ at, line: lineIn(at) }));
    return this.some({
      kind: "structure", form: "follows", about, value: 8, difficulty: "hard", level: "analysis", place: this.place(on), citations: [...lines.map(({ at, line }) => this.at(at, line)), this.head(on)],
      prompt: `You ${asksForCalls ? `make every call to ${this.title(on)} pass one more argument` : `give ${this.title(on)} another name`}. Which of these files have to change as well?`,
      explanation: `${sentenceList(lines.map(({ at, line }) => `${this.path(at)} ${asksForCalls ? "calls" : "uses"} it on line ${line}`))}. The others never mention it.`,
      hint: `It is declared in ${this.path(file)}.`,
    }, right.map((at) => this.path(at)), wrong.map((at) => this.path(at)), random);
  }

  /** "Which of these files does `src/notebook.ts` get something from?" */
  dependsOnFile(file: number): Candidate | null {
    const { path, imports } = this.project.file(file);
    const random = this.random("imports", path);
    const edges = imports.filter(({ to, names, reference }) => this.project.isMain(to) && names?.length && !reference && this.project.lines(to).length > 0);
    const edge = edges[Math.floor(random() * edges.length)];
    if (!edge || !this.project.lines(file).length) return null;
    const text = this.project.text(file);
    const second = new Set(imports.flatMap(({ to }) => this.project.file(to).imports.map((one) => one.to)));
    const users = new Set(this.project.users(file).map(({ from }) => from));
    const wrong = this.wrongFiles(file, random, (at) => !imports.some(({ to }) => to === at) && !hasWord(text, stemOf(this.project.file(at).path)), (at) => (second.has(at) ? 2 : 0) + (users.has(at) ? 2 : 0));
    const taken = sentenceList(edge.names!.slice(0, 3).map(tick));
    const has = users.size && wrong.slice(0, 3).some((at) => users.has(at));
    return this.one({
      kind: "structure", form: "imports", about: path, value: 5.5, difficulty: has ? "medium" : "easy", level: "comprehension", place: { file, startLine: edge.line, endLine: edge.line }, citations: [this.at(file, edge.line)],
      prompt: random() < 0.5 ? `Which of these files does ${this.path(file)} take something from?` : `You are reading ${this.path(file)}. Which of these files does it use directly?`,
      explanation: `Line ${edge.line} of ${this.path(file)} brings in ${taken} from it.${has && !users.has(edge.to) ? " The dependence never runs the other way round." : ""}`,
    }, this.path(edge.to), wrong.map((at) => this.path(at)), random);
  }

  /** "What does `src/notebook.ts` take from `src/search/rank.ts`?" */
  takes(file: number): Candidate | null {
    const { path, imports } = this.project.file(file);
    const random = this.random("takes", path);
    const text = this.project.text(file);
    if (!text) return null;
    const edges = imports.flatMap((edge) => {
      if (edge.reference || !edge.names?.length || edge.names.length > 7 || !this.readable(edge.to)) return [];
      const names = edge.names.filter((name) => !PLAIN_NAME.test(name) && this.project.topLevel(edge.to, name));
      const left = this.project.symbols(edge.to).filter((symbol) => symbol.exported && !symbol.parent && symbol.kind !== "heading" && !hasWord(text, symbol.name)).map(({ name }) => name);
      return names.length && left.length ? [{ edge, names, left }] : [];
    }).sort((a, b) => Math.min(3, b.left.length) - Math.min(3, a.left.length));
    const most = Math.min(3, edges[0]?.left.length ?? 0);
    const best = edges.filter(({ left }) => Math.min(3, left.length) === most);
    const chosen = best[Math.floor(random() * best.length)];
    if (!chosen) return null;
    const { edge, names, left } = chosen;
    const name = names[Math.floor(random() * names.length)]!;
    const extra = this.wrong(edge.to, random, (one) => one.file !== edge.to && one.symbol.parent === undefined && !hasWord(text, one.symbol.name)).map((one) => one.symbol.name);
    const target = { file: edge.to, symbol: this.project.topLevel(edge.to, name)! };
    return this.one({
      kind: "structure", form: "takes", about: path, subjects: [path, this.key(target)], value: 6 + (left.length > 1 ? 1 : 0), difficulty: "medium", level: "comprehension", place: { file, startLine: edge.line, endLine: edge.line }, citations: [this.at(file, edge.line), this.head(target)],
      prompt: `What does ${this.path(file)} need from ${this.path(edge.to)}?`, explanation: `Line ${edge.line} brings in ${sentenceList(edge.names!.slice(0, 4).map(tick))}. ${left.length ? "The file offers more, but this one does not use it." : ""}`.trim(),
    }, tick(name), [...shuffled(left, random).slice(0, 3), ...extra].map(tick), random);
  }

  /** "How does `src/cli.ts` come to need `words.ts`? Put the files in order." */
  importPath(from: number, to: number): Candidate | null {
    const { files } = this.project.index;
    const before = new Map<number, number>([[from, from]]);
    for (let front = [from]; front.length && !before.has(to);) {
      const next: number[] = [];
      for (const at of front) for (const edge of files[at]!.imports) if (!edge.loose && !before.has(edge.to) && this.project.isMain(edge.to)) { before.set(edge.to, at); next.push(edge.to); }
      front = next;
    }
    if (!before.has(to) || from === to) return null;
    const path = [to];
    while (path[0] !== from) path.unshift(before.get(path[0]!)!);
    const joins = (a: number, b: number) => files[a]!.imports.some((edge) => edge.to === b);
    if (path.length < 4 || path.length > 6 || !isOnlyOrder(path, joins) || path.some((at) => !this.project.lines(at).length)) return null;
    const about = `${files[from]!.path} ${files[to]!.path}`;
    const random = this.random("path", about);
    const steps = path.slice(1).map((at, step) => ({ from: path[step]!, to: at, edge: files[path[step]!]!.imports.find((edge) => edge.to === at)! }));
    const isNamed = steps.every(({ edge }) => !edge.reference);
    return this.order({
      kind: "structure", form: "path", about, subjects: path.map((at) => files[at]!.path), value: 7.5, difficulty: "hard", level: "analysis", place: { file: to, startLine: 1, endLine: files[to]!.lines }, citations: steps.map(({ from: at, edge }) => this.at(at, edge.line)),
      prompt: `${this.path(from)} depends on ${this.path(to)} without naming it. Put the files in order, so that each one ${isNamed ? "imports" : "uses"} the next.`,
      explanation: `${sentenceList(steps.map(({ from: at, to: next, edge }) => `${this.path(at)} ${isNamed ? "imports" : "uses"} ${this.path(next)} on line ${edge.line}`))}.`,
      hint: `Start from ${this.path(from)}.`,
    }, path.map((at) => this.path(at)), random);
  }

  /** "Which test checks `rankNotes`?" */
  testedBy(on: Declared): Candidate | null {
    const { index } = this.project;
    const name = on.symbol.name;
    // A test that says `app.use` may mean any `use`; a name only one declaration has can mean nothing else.
    if (on.symbol.parent && (name.length < 5 || index.files.some(({ symbols }) => symbols.some((symbol) => symbol.name === name && symbol.parent !== on.symbol.parent)))) return null;
    const about = this.key(on);
    const random = this.random("tested", about);
    const tests = this.tests ??= [...index.files.keys()].filter((at) => index.files[at]!.category === "test" && index.files[at]!.code > 0);
    const named = stems(`${name} ${stemOf(this.project.file(on.file).path)}`);
    const hint = (at: number) => shared(named, stems(index.files[at]!.path));
    const right = tests.filter((at) => index.files[at]!.covers?.includes(on.file)).sort((a, b) => hint(b) - hint(a) || a - b).slice(0, 12).find((at) => this.project.lines(at).length > 0 && hasWord(this.project.analysis(at)!.masked, name));
    if (right === undefined) return null;
    const wrong = shuffled(tests, random).filter((at) => index.files[at]!.language === index.files[right]!.language).sort((a, b) => hint(b) - hint(a)).slice(0, 24).filter((at) => at !== right && !index.files[at]!.covers?.includes(on.file) && this.project.lines(at).length > 0 && !hasWord(this.project.text(at), name)).slice(0, 3);
    const isGivenAway = hint(right) > Math.max(0, ...wrong.map(hint));
    const line = this.lineAt(right, this.project.analysis(right)!.masked.search(new RegExp(`(?<![\\w$])${escaped(name)}\\s*[(.]`)) >>> 0);
    const used = line >= 1 && hasWord(this.project.lines(right)[line - 1] ?? "", name) ? line : this.lineAt(right, this.project.analysis(right)!.masked.search(new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`)));
    return this.one({
      kind: "structure", form: "tested", about, value: isGivenAway ? 3.5 : 6, difficulty: isGivenAway ? "easy" : "medium", level: "application", place: this.place(on), citations: [this.at(right, used), this.head(on)],
      prompt: `You changed ${this.title(on)}. Which of these tests do you run first?`, explanation: `${this.path(right)} uses it on line ${used}. The other tests never mention it.`,
    }, this.path(right), wrong.map((at) => this.path(at)), random);
  }

  /** "Lines 12 to 24 of `test/notebook.test.ts` are a test. What does it check?" */
  checks(file: number, startLine: number, endLine: number): Array<Candidate | null> {
    const { path, covers = [] } = this.project.file(file);
    const analysis = this.project.analysis(file);
    if (!analysis?.masked) return [];
    const shown = this.project.code(file, startLine, endLine);
    const taken = new Set(this.project.file(file).imports.flatMap(({ names = [] }) => names));
    const { index } = this.project;
    const isKnown = (one: Declared) => this.isOnly(one) && !isPlain(one.symbol) && (isCallable(one.symbol) || isType(one.symbol))
      && (taken.has(one.symbol.name) || (one.symbol.name.length > 4 && index.files.every(({ symbols }, at) => symbols.every((symbol) => symbol.name !== one.symbol.name || (at === one.file && symbol.line === one.symbol.line)))));
    const used = covers.filter((at) => this.readable(at)).slice(0, 12).flatMap((at) => this.project.symbols(at).filter((symbol) => hasWord(analysis.masked, symbol.name)).map((symbol): Declared => ({ file: at, symbol }))).filter(isKnown)
      .sort((a, b) => this.project.uses(b.file, b.symbol) - this.project.uses(a.file, a.symbol) || a.file - b.file || a.symbol.line - b.symbol.line);
    const lineOf = (name: string, from: number, code: string) => from + code.slice(0, wordAt(code, name)).split("\n").length - 1;
    const place = { file, startLine, endLine };
    const wrong = (random: Random, ofType: boolean) => this.wrong(file, random, (one) => isType(one.symbol) === ofType && !hasWord(this.project.text(file), one.symbol.name), (one) => covers.includes(one.file) ? 2 : 0).map((one) => this.name(one));
    const here = used.filter(({ symbol }) => hasWord(shown, symbol.name));
    const [first] = [...here.filter(({ symbol }) => isCallable(symbol)), ...here];
    const [one, many] = [this.random("checks", path), this.random("covers", path)];
    const right = used.filter(({ symbol }) => first && isType(symbol) === isType(first.symbol)).slice(0, 3)
      .sort((a, b) => wordAt(analysis.masked, a.symbol.name) - wordAt(analysis.masked, b.symbol.name));
    const asked = { kind: "read", level: "comprehension", place } as const;
    return [first ? this.one({
      ...asked, form: "checks", about: path, subjects: [path, this.key(first)], value: 6, difficulty: "easy", citations: [this.at(file, lineOf(first.symbol.name, startLine, shown)), this.head(first)],
      prompt: `${lineRange(startLine, endLine).replace(/^l/, "L")} of ${tick(path)} ${startLine === endLine ? "is" : "are"} part of a test. Which of these ${isType(first.symbol) ? "types" : "functions"} does it use?`,
      explanation: `${this.name(first)} is on line ${lineOf(first.symbol.name, startLine, shown)}, and it is declared in ${this.path(first.file)}. The test file never mentions the others.`,
    }, this.name(first), wrong(one, isType(first.symbol)), one) : null, first ? this.some({
      ...asked, form: "covers", about: path, subjects: [path, ...right.map((each) => this.key(each))], value: 6.5, difficulty: "medium", citations: right.map((each) => this.at(file, lineOf(each.symbol.name, 1, analysis.masked))),
      prompt: `Which of these ${isType(first.symbol) ? "types" : "functions"} does ${tick(path)} put to use?`,
      explanation: `${sentenceList(right.map((each) => `${this.name(each)} is on line ${lineOf(each.symbol.name, 1, analysis.masked)}`))}. The test file never mentions the others.`,
    }, right.map((each) => this.name(each)), wrong(many, isType(first.symbol)), many) : null];
  }

  /** The first types of the project that a type creates in its own code, in the order written. */
  private makes(on: Declared): Array<{ to: Declared; at: number; line: number }> {
    const made: Array<{ to: Declared; at: number; line: number }> = [];
    for (const symbol of this.project.symbols(on.file)) {
      if (symbol.parent !== on.symbol.name || !isCallable(symbol)) continue;
      for (const { to, how, certain, at, line } of this.project.references(on.file, symbol)) if (how === "creates" && certain && this.readable(to.file) && !/(?:Error|Exception)$/.test(to.symbol.name) && !sameSymbol(to, on) && !made.some((one) => sameSymbol(one.to, to))) made.push({ to, at, line });
    }
    return made;
  }

  /** "Put these in order, so that each one creates the next." */
  madeOf(on: Declared): Candidate | null {
    if (!isType(on.symbol)) return null;
    const about = this.key(on);
    const random = this.random("made", about);
    const wholes = new Map<IndexedSymbol, string>();
    const whole = (one: Declared) => { const known = wholes.get(one.symbol) ?? [one.symbol, ...this.project.symbols(one.file).filter(({ parent }) => parent === one.symbol.name)].map((symbol) => this.code({ file: one.file, symbol })).join("\n"); wholes.set(one.symbol, known); return known; };
    let best: Array<{ to: Declared; line: number }> = [];
    const walk = (path: Array<{ to: Declared; line: number }>): void => {
      if (path.length > best.length && isOnlyOrder(path, (from, next) => hasWord(whole(from.to), next.to.symbol.name))) best = path;
      if (path.length < 5) for (const next of shuffled(this.makes(path.at(-1)!.to), random).slice(0, 4)) if (path.every(({ to }) => to.symbol.name !== next.to.symbol.name)) walk([...path, next]);
    };
    walk([{ to: on, line: on.symbol.line }]);
    if (best.length < 3 || best.slice(1).some(({ to }) => !this.isOnly(to))) return null;
    const steps = best.slice(1).map((step, at) => ({ from: best[at]!.to, step }));
    return this.order({
      kind: "structure", form: "made", about, subjects: best.map(({ to }) => this.key(to)), value: 7 + best.length * 0.5, difficulty: best.length > 3 ? "hard" : "medium", level: "analysis", place: this.place(on), citations: steps.map(({ from, step }) => this.at(from.file, step.line)),
      prompt: `${this.name(on)} in ${this.path(on.file)} is built from smaller parts, and those from smaller ones. Put them in order, so that each one creates the next.`,
      explanation: `${sentenceList(steps.map(({ from, step }) => `${this.name(from)} creates ${this.name(step.to)} on line ${step.line} of ${this.path(from.file)}`))}.`,
      hint: `Start at line ${on.symbol.line} of ${this.path(on.file)}.`,
    }, best.map(({ to }) => this.name(to)), random);
  }

  /** "`Neuron` has no `zero_grad` of its own. Which type does it get it from?" */
  inherits(on: Declared): Candidate | null {
    if (!isType(on.symbol) || on.symbol.kind === "type") return null;
    const about = this.key(on);
    const random = this.random("inherits", about);
    const head = this.headOf(on);
    const after = head.slice(head.indexOf(on.symbol.name) + on.symbol.name.length);
    const bases = [...new Set(after.match(/[A-Za-z_]\w*/g) ?? [])].flatMap((name) => {
      const own = this.project.topLevel(on.file, name);
      const base = own ? { file: on.file, symbol: own } : this.project.imported(on.file).get(name)?.target;
      return base && isType(base.symbol) && base.symbol.kind !== "interface" && base.symbol.kind !== "trait" && this.isKnownAs(on.file, name, base) && this.readable(base.file) ? [base] : [];
    });
    const [base] = bases;
    if (!base || bases.length > 1 || !this.isOnly(base) || !/^\s*(?:<[^>]*>)?\s*(?:\(|:|<|extends\b)/.test(after)) return null;
    const methodsOf = (one: Declared) => this.project.symbols(one.file).filter((symbol) => symbol.parent === one.symbol.name && isCallable(symbol) && !isPlain(symbol) && !isConstructor(symbol) && symbol.name !== one.symbol.name);
    const own = new Set(methodsOf(on).map(({ name }) => name));
    const taken = methodsOf(base).filter(({ name, exported }) => exported && !own.has(name));
    const method = taken[Math.floor(random() * taken.length)];
    if (!method) return null;
    const wrong = this.wrong(on.file, random, (one) => isType(one.symbol) && one.symbol.kind !== "type" && !sameSymbol(one, on) && !sameSymbol(one, base) && !this.project.symbols(one.file).some(({ parent, name }) => parent === one.symbol.name && name === method.name));
    return this.one({
      kind: "structure", form: "inherits", about, subjects: [this.key(on), this.key(base)], value: 7, difficulty: "medium", level: "comprehension", place: this.place(on), citations: [this.at(on.file, on.symbol.line), this.at(base.file, method.line)],
      prompt: `${this.title(on)} has no ${tick(method.name)} of its own, and yet you can call it. Which type does it come from?`,
      explanation: `Line ${on.symbol.line} of ${this.path(on.file)} builds it on ${this.name(base)}, and that declares ${tick(method.name)} on line ${method.line}${base.file === on.file ? "" : ` of ${this.path(base.file)}`}.`,
    }, this.name(base), wrong.map((one) => this.name(one)), random);
  }

  /** The first line or lines of a type, up to its body. */
  private headOf(one: Declared): string { return /^[^{]*/.exec(this.project.code(one.file, one.symbol.line, Math.min(one.symbol.endLine, one.symbol.line + 3)))![0].split(/:\s*\n/)[0]!; }

  /** "Which of these is built on `BaseEntity`?" */
  buildsOn(base: Declared): Candidate | null {
    const about = this.key(base);
    const random = this.random("builds", about);
    const { name } = base.symbol;
    const files = [...new Set([base.file, ...this.project.users(base.file).filter(({ names }) => !names.length || names.includes(name)).map(({ from }) => from)])].slice(0, 30).filter((at) => this.readable(at));
    const found = files.flatMap((file) => this.project.symbols(file).filter((symbol) => isType(symbol) && symbol.kind !== "type" && symbol.name !== name).map((symbol) => ({ file, symbol })))
      .filter((one) => { const head = this.headOf(one); return hasWord(head, name) && new RegExp(`\\b${escaped(one.symbol.name)}\\b[\\s\\S]*(?:\\bextends\\b|\\bimplements\\b|:|<|\\()[\\s\\S]*\\b${escaped(name)}\\b`).test(head) && this.isKnownAs(one.file, name, base); });
    const known = found.filter((one) => this.isOnly(one));
    const right = known[Math.floor(random() * known.length)];
    if (!right) return null;
    const wrong = this.wrong(right.file, random, (one) => isType(one.symbol) && one.symbol.kind !== "type" && !sameSymbol(one, base) && !found.some((other) => sameSymbol(one, other)) && !this.mentions(one, name));
    return this.one({
      kind: "structure", form: "builds", about, subjects: [this.key(base), this.key(right)], value: 6.5, difficulty: "medium", level: "comprehension", place: this.place(right), citations: [this.at(right.file, right.symbol.line), this.head(base)],
      prompt: `Which of these is built on ${this.title(base)}?`, explanation: `Line ${right.symbol.line} of ${this.path(right.file)} says so: ${tick(this.project.lines(right.file)[right.symbol.line - 1]!.trim().slice(0, 200))}.`,
    }, this.name(right), wrong.map((one) => this.name(one)), random);
  }

  /** Whether a file means one declaration, and no other, by a name. */
  private isKnownAs(file: number, name: string, meant: Declared): boolean {
    if (file === meant.file) return this.project.topLevel(file, name) === meant.symbol;
    const found = this.project.topLevel(file, name) ? undefined : this.project.imported(file).get(name);
    return found?.certain === true && sameSymbol(found.target, meant);
  }

  /** "Which of these can you ask of a `Notebook`?" */
  members(on: Declared): Candidate | null {
    if (!isType(on.symbol) || on.symbol.kind === "enum" || on.symbol.kind === "type") return null;
    const about = this.key(on);
    const random = this.random("members", about);
    const own = this.project.symbols(on.file).filter((symbol) => symbol.parent === on.symbol.name && isCallable(symbol) && !isPlain(symbol) && symbol.exported && symbol.name !== on.symbol.name);
    const names = [...new Set(own.map(({ name }) => name))];
    // What it inherits is its own too, and what it inherits from outside the project is anyone's guess.
    const head = this.project.code(on.file, on.symbol.line, Math.min(on.symbol.line + 2, on.symbol.endLine)).split(/[{\n]/)[0]!;
    if (/\bextends\b|\bimplements\b|[:(<]\s*[A-Z]\w*/.test(head.slice(head.indexOf(on.symbol.name) + on.symbol.name.length).replace(/^<[^>]*>/, "")) || names.length < 2) return null;
    const right = shuffled(names, random).slice(0, 3);
    const text = this.project.text(on.file);
    const wrong = [...new Set(this.wrong(on.file, random, (one) => isCallable(one.symbol) && one.symbol.parent !== undefined && one.symbol.parent !== on.symbol.name && !hasWord(text, one.symbol.name)).map(({ symbol }) => symbol.name))];
    const lines = right.map((name) => own.find((symbol) => symbol.name === name)!.line);
    return this.some({
      kind: "structure", form: "members", about, value: 5, difficulty: "easy", level: "recall", place: this.place(on), citations: [...lines.map((line) => this.at(on.file, line)), this.at(on.file, on.symbol.line)],
      prompt: `Which of these methods does ${this.title(on)} have?`, explanation: `${sentenceList(right.map((name, at) => `${tick(name)} is on line ${lines[at]}`))} of ${this.path(on.file)}. The others belong to something else.`,
    }, right.map(tick), wrong.map(tick), random);
  }

  // ---- The project as a whole ----

  /** "Which file is the only one that uses the package `yaml`?" */
  onlyUser(name: string): Candidate | null {
    const random = this.random("package", name);
    const uses = (at: number) => this.project.file(at).external?.includes(name) === true;
    const [file, ...others] = this.main.filter(uses);
    if (file === undefined || others.length || !this.project.lines(file).length) return null;
    const line = this.project.analysis(file)!.facts.imports.find(({ specifier }) => specifier === name || specifier.startsWith(`${name}/`) || specifier.split(/[./:]/)[0] === name)?.line;
    if (line === undefined) return null;
    const named = stems(name);
    const hint = (at: number) => shared(named, stems(this.project.file(at).path));
    return this.one({
      kind: "structure", form: "package", about: name, subjects: [`package ${name}`, this.project.file(file).path], value: 6, difficulty: "medium", level: "recall", place: { file, startLine: line, endLine: line }, citations: [this.at(file, line)],
      prompt: random() < 0.5 ? `Only one of these files uses the package ${tick(name)}. Which one?` : `You want to replace the package ${tick(name)} with something else. Which file do you have to change?`,
      explanation: `Line ${line} of ${this.path(file)} imports it, and no other source file does.`,
    }, this.path(file), this.wrongFiles(file, random, (at) => !uses(at) && !hasWord(this.project.text(at), name), (at) => 2 * hint(at)).map((at) => this.path(at)), random);
  }

  /** "Someone types `jot` in a terminal. Which file runs?" */
  startsIn(entry: EntryPoint): Candidate | null {
    const { file, kind, name, reason, line = 1 } = entry;
    const { index } = this.project;
    if (!this.readable(file) || (kind !== "bin" && kind !== "exports" && kind !== "main-function")) return null;
    // In other languages a program imports a package, not a file.
    if (kind === "exports" && !/^(?:typescript|javascript|python|ruby|rust)$/.test(this.project.file(file).language ?? "")) return null;
    if (kind === "main-function" && index.entryPoints.filter((one) => one.kind === kind).length > 1) return null;
    const { path } = this.project.file(file);
    const random = this.random("starts", `${kind} ${name}`);
    const known = new Set(index.entryPoints.map((one) => one.file));
    const wrong = this.wrongFiles(file, random, (at) => !known.has(at) && !this.project.symbols(at).some((symbol) => symbol.name === "main"), (at) => Number(directoryOf(this.project.file(at).path) === directoryOf(path)));
    // The manifest line that names the file is the best proof there is.
    const manifest = index.packages.flatMap(({ path: where }) => {
      const at = this.project.at(where);
      const texts = at === undefined ? [] : this.project.lines(at);
      const short = path.slice(where.length - stemOf(where).length - (/\.[^.]*$/.exec(where)?.[0].length ?? 0));
      const row = [path, short, `"${name}"`, `'${name}'`].map((wanted) => texts.findIndex((text) => text.includes(wanted) && !/^\s*(?:#|\/\/)/.test(text))).find((found) => found >= 0) ?? -1;
      return at !== undefined && row >= 0 && reason.includes(where) ? [this.project.cite(at, row + 1, row + 1)] : [];
    }).slice(0, 1);
    return this.one({
      kind: "structure", form: "starts", about: `${kind} ${name}`, subjects: [path], value: 8.5, difficulty: "easy", level: "recall", place: { file, startLine: line, endLine: line }, isLayout: true, citations: [...manifest, this.at(file, Math.min(line, this.project.lines(file).length))],
      prompt: kind === "bin" ? `Someone types ${tick(name)} in a terminal. Which of these files runs first?` : kind === "exports" ? `Another program imports ${tick(name)}. Which of these files does it get?` : "The program starts. Which of these files runs first?",
      explanation: kind === "bin" && !/[.!?]$/.test(reason) ? `${reason}, which runs ${tick(path)}.` : kind === "exports" ? `${tick(path)} is what another program gets when it imports ${tick(name)}.` : `It starts on line ${line} of ${tick(path)}.`,
    }, this.path(file), wrong.map((at) => this.path(at)), random);
  }

  /** "Which of these directories does `src/search` need?" */
  dependsOnModule(module: number, isReversed: boolean): Candidate | null {
    const { modules, files } = this.project.index;
    const label = (at: number) => modules[at]!.path === "." ? "the top level" : tick(modules[at]!.path);
    const random = this.random(isReversed ? "needed" : "needs", modules[module]!.path);
    const holds = (outer: number, inner: number) => outer === inner || modules[inner]!.path.startsWith(`${modules[outer]!.path}/`);
    const isApart = (a: number, b: number) => !holds(a, b) && !holds(b, a);
    // Whoever reads `source` thinks of `source/core` too, so what one of the two needs is no wrong answer for the other.
    const within = modules.map((_, outer) => modules.flatMap((__, inner) => holds(outer, inner) ? [inner] : []));
    const needs = (from: number, to: number) => modules[from]!.dependsOn.some((one) => one.to === to);
    const mayNeed = (from: number, to: number) => within[from]!.some((one) => within[to]!.some((other) => needs(one, other)));
    const sources = modules.map((_, at) => at).filter((at) => modules[at]!.kind === "source" && modules[at]!.path !== "." && isApart(at, module));
    const right = sources.filter((at) => isReversed ? needs(at, module) : needs(module, at));
    const wrong = shuffled(sources.filter((at) => isReversed ? !mayNeed(at, module) : !mayNeed(module, at)), random);
    const chosen = right[Math.floor(random() * Math.min(3, right.length))];
    if (chosen === undefined || modules[module]!.path === ".") return null;
    const [from, to] = isReversed ? [chosen, module] : [module, chosen];
    const proofs = files.flatMap((file, at) => file.module === from ? file.imports.filter((edge) => files[edge.to]!.module === to && this.project.lines(at).length > 0).map((edge) => ({ at, edge })) : [])
      .sort((a, b) => Number(a.edge.loose === true) - Number(b.edge.loose === true) || files[b.at]!.rank - files[a.at]!.rank).slice(0, 2);
    const [proof] = proofs;
    if (!proof) return null;
    const names = sentenceList((proof.edge.names ?? []).slice(0, 2).map(tick));
    return this.one({
      kind: "structure", form: isReversed ? "needed" : "needs", about: modules[module]!.path, subjects: [`module ${modules[module]!.path}`], value: 6.5, difficulty: "medium", level: "comprehension", place: { file: proof.at, startLine: proof.edge.line, endLine: proof.edge.line }, isLayout: true,
      citations: proofs.map(({ at, edge }) => this.at(at, edge.line)),
      prompt: isReversed ? `You change something in ${label(module)}. Code in which of these directories uses it directly?` : `Which of these directories does the code in ${label(module)} use directly?`,
      explanation: `${this.path(proof.at)} takes ${names || "something"} from ${this.path(proof.edge.to)} on line ${proof.edge.line}.`,
    }, label(chosen), wrong.map(label), random);
  }

  /** "Which directory is this: “Reads and writes the notes file.”" */
  directory(module: number): Candidate | null {
    const { modules, files } = this.project.index;
    const { path, purpose, purposeSource, kind, name } = modules[module]!;
    if (path === "." || kind !== "source" || purposeSource === "derived" || purpose.length < 16 || hasWord(purpose.toLowerCase(), name.toLowerCase()) || purpose.endsWith("…")) return null;
    // The words have to be found again, in a file of that directory.
    const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const wanted = plain(purpose).slice(0, 28);
    const holder = files.flatMap((file, at) => file.module === module || directoryOf(file.path) === path || directoryOf(file.path).startsWith(`${path}/`) ? [at] : []).slice(0, 60).flatMap((at) => {
      const lines = this.project.lines(at);
      const row = lines.findIndex((line, start) => plain(line) !== "" && plain(lines.slice(start, start + 3).join(" ")).includes(wanted) && !plain(lines.slice(start + 1, start + 3).join(" ")).includes(wanted));
      return row < 0 ? [] : [{ at, line: row + 1 }];
    })[0];
    if (!holder) return null;
    const random = this.random("directory", path);
    const told = stems(purpose);
    const hint = (at: number) => shared(told, stems(modules[at]!.path));
    const wrong = shuffled([...modules.keys()], random).filter((at) => at !== module && modules[at]!.kind === "source" && modules[at]!.path !== "." && !isAlike(purpose, modules[at]!.purpose)).sort((a, b) => hint(b) - hint(a));
    const isGivenAway = hint(module) > Math.max(0, ...wrong.slice(0, 3).map(hint));
    return this.one({
      kind: "locate", form: "directory", about: path, subjects: [`module ${path}`], value: isGivenAway ? 5 : 7.5, difficulty: isGivenAway ? "easy" : "medium", level: "comprehension", place: { file: holder.at, startLine: holder.line, endLine: holder.line }, isLayout: true, citations: [this.at(holder.at, holder.line, holder.line + 1)],
      prompt: `Which directory is described like this: “${purpose}”`, explanation: `Line ${holder.line} of ${this.path(holder.at)} says so.`,
    }, tick(path), wrong.map((at) => tick(modules[at]!.path)), random);
  }

  /** "Which name is declared in each file?" */
  matchFiles(files: readonly number[]): Candidate | null {
    const about = files.map((at) => this.project.file(at).path).join(" ");
    const random = this.random("match", about);
    const told = files.map((file) => {
      const [best] = this.project.symbols(file).filter((symbol) => !symbol.parent && symbol.exported && (isCallable(symbol) || isType(symbol)) && !isPlain(symbol) && !shared(stems(symbol.name), stems(this.project.file(file).path)) && files.every((other) => other === file || this.isElsewhere(other, { file, symbol })))
        .map((symbol) => ({ symbol, score: this.project.uses(file, symbol) + (symbol.doc ? 2 : 0) + random() })).sort((a, b) => b.score - a.score);
      return best && { file, symbol: best.symbol };
    }).filter((one): one is Declared => one !== undefined).slice(0, 5);
    if (told.length < 3) return null;
    const pairs = told.slice(0, 4);
    return this.match({
      kind: "locate", form: "match", about, subjects: pairs.map(({ file }) => this.project.file(file).path), value: 7, difficulty: "medium", level: "recall", place: this.place(pairs[0]!), citations: pairs.map((one) => this.head(one)),
      prompt: "Which of these names is declared in each file?", explanation: `${sentenceList(pairs.map((one) => `${tick(one.symbol.name)} is on line ${one.symbol.line} of ${this.path(one.file)}`))}.`,
    }, pairs.map((one) => [this.path(one.file), tick(one.symbol.name)] as const), told.slice(4).map(({ symbol }) => tick(symbol.name)), random, { itemLabel: "File", choiceLabel: "Name" });
  }
}

interface Guard { condition: string; /** Where the condition ends in the file. */ conditionEnd: number; when: boolean; outcome: string; /** What happens in the other case, when the same line says so. */ otherwise?: string; /** Where the file says what happens, in order. */ hidden: ReadonlyArray<readonly [start: number, end: number]>; line: number; outcomeLine: number; endLine: number; /** Nothing below it runs. */ isLast?: true }
const GOES_ON = "It carries on with the line below.";
const NOTHING = "It returns at once, with nothing to hand back.";
/** An error of no particular kind. */
const FAILS = /^It (?:raises|throws) an error\.$/;
const [LEAVES, SKIPS] = ["It leaves the loop.", "It skips the rest of this round of the loop."] as const;
const IN_LOOPS: ReadonlySet<string> = new Set([LEAVES, SKIPS]);

/** What might as well have happened, and is ruled out by what does. */
function usualOutcomes(language: string | null, right: string): string[] {
  const nothing = language === "python" ? "None" : /^(?:go|ruby|swift)$/.test(language ?? "") ? "nil" : /^(?:c|cpp)$/.test(language ?? "") ? "NULL" : language === "rust" ? "None" : "null";
  const fails = language === "python" || language === "ruby" ? "It raises an error." : language === "go" || language === "rust" ? "It panics." : language === "c" ? "It ends the program." : "It throws an error.";
  return [GOES_ON, ...(/^It (?:throws|raises)/.test(right) || /panic|exit|abort|throw|raise/.test(right) ? [] : [fails]), ...(/\b(?:null|nil|None|NULL|undefined|nullptr)\b/.test(right) ? [] : [`It returns \`${nothing}\`.`])];
}

/** Whether an outcome hands back nothing at all; where a function always hands something back, that is what a bare `return` gives. */
function isNothing(outcome: string, language: string | null): boolean {
  const nothing = language === "python" ? "None" : language === "ruby" ? "nil" : /^(?:typescript|javascript|vue|svelte|astro)$/.test(language ?? "") ? "undefined" : null;
  return outcome === NOTHING || (nothing !== null && outcome === `It returns \`${nothing}\`.`);
}

/** Whether a `break` in a place of a function ends a `switch` rather than a loop. */
function leavesSwitch(code: string, at: number): boolean {
  let depth = 0;
  for (let open = at; open >= 0; open -= 1) {
    if (code[open] === "}") depth += 1;
    else if (code[open] === "{" && (depth -= 1) < 0) {
      depth = 0;
      const head = code.slice(Math.max(code.lastIndexOf(";", open), code.lastIndexOf("}", open), code.lastIndexOf("{", open - 1)) + 1, open);
      if (/\b(?:switch|select)\b/.test(head)) return true;
      if (/\b(?:for|while|do|loop|foreach|repeat)\b/.test(code.slice(code.lastIndexOf("\n", open) + 1, open) + head)) return false;
    }
  }
  return false;
}

/** How closely a call belongs to a function: its own, that of a function it hands over, or that of one that stands inside it. */
const nearness = ({ inner }: Pick<Step, "inner">) => !inner ? 2 : inner.isHanded ? 1 : 0;

function balanced(code: string): boolean {
  let depth = 0;
  for (const char of code) { if ("([{".includes(char)) depth += 1; else if (")]}".includes(char) && (depth -= 1) < 0) return false; }
  return depth === 0;
}

/** The condition and the two values of `a if b else c` or `b ? a : c`, as offsets. */
function chosenBetween(code: string, language: string | null): Array<[number, number]> | null {
  const marks: Array<{ at: number; length: number }> = [];
  let depth = 0;
  for (let at = 0; at < code.length; at += 1) {
    const char = code[at]!;
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (!depth) {
      const mark = language === "python" ? /^ (?:if|else) /.exec(code.slice(at, at + 6)) : /^ [?:] /.exec(code.slice(at, at + 3));
      if (mark) marks.push({ at, length: mark[0].length });
    }
  }
  const [first, second, ...more] = marks;
  if (!first || !second || more.length) return null;
  const parts: Array<[number, number]> = [[0, first.at], [first.at + first.length, second.at], [second.at + second.length, code.length]];
  return language === "python" ? [parts[1]!, parts[0]!, parts[2]!] : parts;
}

/** What a `return`, `throw`, `continue` or `break` means, in words; null when it is not worth asking about. */
function outcomeOf(statement: string): string | null {
  const [, word, rest = ""] = /^(return|throw|raise|continue|break|next)\b\s*([\s\S]*)$/.exec(statement.replace(/;$/, "")) ?? [];
  if (!word || /\n/.test(rest) || rest.length > 100) return null;
  switch (word) {
    case "return": return !rest ? NOTHING : /^err(?:or)?$/.test(rest) ? null : `It returns ${tick(rest)}.`;
    case "throw": return rest ? `It throws ${tick(rest.replace(/^new\s+/, ""))}.` : null;
    case "raise": return rest ? `It raises ${tick(rest)}.` : null;
    case "break": return rest ? null : LEAVES;
    default: return rest ? null : SKIPS;
  }
}

/** Where each argument between two brackets starts and ends. */
function argumentsOf(masked: string, open: number, close: number): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  let depth = 0;
  let from = open + 1;
  for (let at = open + 1; at <= close; at += 1) {
    const char = masked[at]!;
    if (at === close || (char === "," && depth === 0)) { if (masked.slice(from, at).trim()) found.push([from, at]); from = at + 1; } else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
  }
  return found;
}

/** The type a function says it returns; null when it says nothing, or nothing worth asking. */
export function returnTypeOf(signature: string | undefined, name: string, language: string | null): string | null {
  if (!signature || signature.endsWith("…")) return null;
  const at = signature.search(new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`));
  const open = signature.indexOf("(", at);
  if (at < 0 || open < 0) return null;
  const tail = signature.slice(closing(signature, open)).trim();
  const type = (() => {
    switch (language) {
      case "typescript": case "kotlin": case "php": return /^:\s*(.+?)\s*[{=]?$/.exec(tail)?.[1];
      case "python": case "rust": case "swift": return /->\s*(.+?)(?:\s+where\b.*)?\s*[{:]?$/.exec(tail)?.[1];
      case "go": return tail.replace(/\s*\{$/, "");
      case "java": case "csharp": case "cpp": case "c": return /(?:^|\s)((?:const\s+|unsigned\s+|struct\s+)?[A-Za-z_][\w:.]*(?:<.*>)?(?:\[\])*[?&*\s]*)$/.exec(signature.slice(0, at).replace(/\b(?:public|private|protected|internal|static|final|abstract|virtual|override|inline|extern|async|sealed|synchronized|explicit|constexpr)\b/g, " ").replace(/[\w:~]*::$/, ""))?.[1];
      default: return undefined;
    }
  })()?.trim();
  return !type || type.length > 80 || /^(?:void|None|unit|Unit|\(\)|never|Self|self|this|int|any|error|Promise<void>|Result<\(\)>)$|\bis\b|^(?:return|new|else)\b/.test(type) ? null : type;
}
