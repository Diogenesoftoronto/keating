/**
 * Questions about a repository whose answers its own code settles. The key of
 * each is worked out from the index and the text, and each cites the lines that
 * prove it. The same index, seed and options always give the same bank.
 */
import { compareText, shortHash } from "./hash.js";
import { bugHunts, isHuntingGround } from "./mutations.js";
import { isCallable, isType, projectOf, spanOf, type Declared, type Project } from "./project.js";
import { Examiner, isConstructor, isPlain, type Candidate } from "./question-forms.js";
import { referenceTo } from "./tour.js";
import { CODEBASE_SCHEMA_VERSION, type CodebaseIndex, type CodebaseQuestion, type CodebaseTour, type FileTexts, type IndexedSymbol, type QuestionBank, type QuestionKind } from "./types.js";

export interface BuildQuestionsOptions {
  /** Decides which wrong choices, wording and changed lines are used, and the order of the choices. */
  seed?: string;
  /** Most questions to return; by default 40 to 160, by the size of the repository. */
  count?: number;
  /** Only these kinds. */
  kinds?: readonly QuestionKind[];
  /** The tour to tie questions to. Without one every `stopId` is null. */
  tour?: CodebaseTour;
}

/** How many questions of each kind to aim for, out of a hundred. */
const SHARES: ReadonlyArray<readonly [QuestionKind, number]> = [["trace", 26], ["read", 24], ["structure", 20], ["bug-hunt", 16], ["locate", 14]];

/** Build the bank. `files` holds the text of the files; nothing is asked about a file without text. */
export function buildQuestions(index: CodebaseIndex, files: FileTexts, options: BuildQuestionsOptions = {}): QuestionBank {
  const { seed = "keating", tour, kinds } = options;
  const project = projectOf(index, files);
  const main = index.files.map((_, at) => at).filter((at) => project.isMain(at) && index.files[at]!.code > 0);
  const size = main.length > 300 ? 160 : main.length > 60 ? 120 : main.length > 12 ? 90 : main.length > 3 ? 60 : 40;
  const count = Math.max(0, Math.min(1000, Math.floor(options.count ?? size)));
  const examiner = new Examiner(project, seed, main);
  const candidates = count ? gather(project, examiner, main, tour, Math.max(count, size)).filter(({ kind }) => !kinds || kinds.includes(kind)) : [];
  return { schemaVersion: CODEBASE_SCHEMA_VERSION, repo: referenceTo(index), seed: seed.slice(0, 200) || "keating", questions: choose(project, candidates, tour, count, seed) };
}

// ---- What to ask about ----

interface Subject extends Declared { weight: number }

/** The declarations most worth asking about, spread over the files that matter most. */
function subjectsOf(project: Project, main: readonly number[], tour: CodebaseTour | undefined, size: number): Subject[] {
  const { index } = project;
  const stops = new Map<number, Array<{ startLine: number; endLine: number; lead: string | undefined }>>();
  for (const { path, startLine, endLine, symbols } of tour?.stops ?? []) { const at = project.at(path); if (at !== undefined) stops.set(at, [...(stops.get(at) ?? []), { startLine, endLine, lead: symbols[0] }]); }
  const paths = new Set(index.hotPaths.slice(0, 5).flatMap(({ files }) => files));
  const keys = new Set(index.modules.flatMap(({ kind, keyFiles }) => kind === "source" ? keyFiles.slice(0, 3) : []));
  const importance = (at: number) => (stops.has(at) ? 100_000 : 0) + (paths.has(at) ? 20_000 : 0) + (keys.has(at) ? 10_000 : 0) + index.files[at]!.rank + 400 * Math.sqrt(index.files[at]!.code);
  const chosen = [...main].sort((a, b) => importance(b) - importance(a) || a - b).slice(0, Math.max(12, Math.round(size * 0.8)));
  const each = Math.max(8, Math.ceil((size * 4) / Math.max(1, chosen.length)));
  return chosen.flatMap((file) => {
    if (!project.lines(file).length) return [];
    const shown = stops.get(file) ?? [];
    return project.symbols(file).filter((symbol) => (isCallable(symbol) || isType(symbol) || (symbol.kind === "constant" && symbol.exported === true)) && (!isPlain(symbol) || symbol.name === "main" || isConstructor(symbol)) && symbol.name !== symbol.parent)
      .map((symbol): Subject => ({ file, symbol, weight: weigh(project, file, symbol, shown) })).sort((a, b) => b.weight - a.weight || a.symbol.line - b.symbol.line).slice(0, each);
  });
}

function weigh(project: Project, file: number, symbol: IndexedSymbol, stops: ReadonlyArray<{ startLine: number; endLine: number; lead: string | undefined }>): number {
  const span = spanOf(symbol);
  const isLead = stops.some(({ lead, startLine, endLine }) => lead === symbol.name && startLine <= symbol.line && symbol.line <= endLine);
  const isShown = isLead || stops.some(({ startLine, endLine }) => startLine <= symbol.line && symbol.line <= endLine);
  return Math.min(4, project.uses(file, symbol)) * 0.5 + (symbol.exported ? 1 : 0) + (symbol.doc ? 1.5 : 0) + (isLead ? 5 : isShown ? 2.5 : 0) + (isCallable(symbol) ? span < 4 ? -1.5 : span <= 80 ? 1.5 : 0 : 0) - (/^_/.test(symbol.name) ? 1 : 0) - (symbol.kind === "constant" ? 1 : 0);
}

/** Every question that can be asked about one declaration, good and less good. In a repository of a few files, which one declares it is no question. */
export function askAbout(examiner: Examiner, on: Declared, isTiny: boolean): Candidate[] {
  const { project } = examiner;
  const { symbol, file } = on;
  const found: Array<Candidate | null> = [];
  // What a constructor is called and does is the same everywhere; what it holds is not.
  if (!isConstructor(symbol)) found.push(isTiny ? null : examiner.definedIn(on), examiner.whatItDoes(on), examiner.whichDoes(on), examiner.follows(on), examiner.testedBy(on), examiner.whoUses(on));
  if (isType(symbol)) found.push(examiner.members(on), examiner.buildsOn(on), examiner.madeOf(on), examiner.inherits(on));
  else if (isCallable(symbol)) {
    found.push(examiner.callsFirst(on), examiner.callOrder(on), examiner.callsWhich(on), examiner.between(on), examiner.chain(on), examiner.givesBack(on), examiner.takesArguments(on), ...examiner.outcomes(on));
    found.push(...examiner.steps(on).slice(0, 6).map((step) => examiner.receives(on, step)));
    const abroad = project.references(file, symbol).filter(({ to, certain }, at, all) => certain && to.file !== file && all.findIndex((one) => one.to.symbol === to.symbol) === at);
    found.push(...abroad.slice(0, 3).map((use) => examiner.opened(on, use)));
    if (isHuntingGround(symbol)) found.push(...bugHunts(examiner, on, 2));
  }
  return found.filter((one) => one !== null);
}

/** Every question that can be asked about the subjects, good and less good. */
function gather(project: Project, examiner: Examiner, main: readonly number[], tour: CodebaseTour | undefined, size: number): Candidate[] {
  const { index } = project;
  const found: Candidate[] = [];
  const add = (weight: number, ...made: Array<Candidate | null>) => { for (const one of made) if (one) found.push({ ...one, value: one.value + weight }); };
  const subjects = subjectsOf(project, main, tour, size);
  const files = [...new Set(subjects.map(({ file }) => file))];
  for (const on of subjects) add(Math.min(3, on.weight * 0.35), ...askAbout(examiner, on, main.length < 4));
  for (const file of files.slice(0, size)) add(0.5, examiner.dependsOnFile(file), examiner.takes(file));
  for (const { kind, path, startLine, endLine } of tour?.stops ?? []) if (kind === "tests") add(1, ...examiner.checks(project.at(path) ?? -1, startLine, endLine));
  const starts = [...new Set(index.entryPoints.slice(0, 3).map(({ file }) => file))];
  for (const from of starts) for (const to of files.slice(0, 40)) add(0.5, examiner.importPath(from, to));
  // How a program starts is worth knowing once or twice, not for each of its thirty commands.
  index.entryPoints.slice(0, 12).filter(({ kind, name }, at, all) => all.findIndex((one) => one.kind === kind && one.name === name) === at).forEach((entry, order) => add(-order, examiner.startsIn(entry)));
  for (const { name, files: users } of index.dependencies) if (users === 1) add(0, examiner.onlyUser(name));
  index.modules.forEach(({ kind }, at) => { if (kind === "source") add(0, examiner.directory(at), examiner.dependsOnModule(at, false), examiner.dependsOnModule(at, true)); });
  for (let at = 0; at + 2 < files.length && at < 60; at += 4) add(0, examiner.matchFiles(files.slice(at, at + 5)));
  return found;
}

// ---- Choosing and ordering ----

/** A way of answering is rare below one question in this many. */
const RARE = 20;

/**
 * Pick a bank that is spread over kinds, forms, stops and modules, best first,
 * with neighbours that differ. Its order is the order in which questions are
 * asked when nothing else decides.
 */
function choose(project: Project, candidates: readonly Candidate[], tour: CodebaseTour | undefined, count: number, seed: string): CodebaseQuestion[] {
  const { index } = project;
  /** What each candidate is counted under once it is chosen. */
  interface Keys { kind: string; form: string; answer: string; module: string; file: string; stop: string; beside: string; subjects: readonly string[] }
  const left = new Map<QuestionKind, Array<{ one: Candidate; id: string; stop: string | null; module: number; keys: Keys }>>();
  const ids = new Set<string>();
  for (const one of candidates) {
    const id = `${one.kind}-${one.form}-${shortHash(`${seed}\n${one.form}\n${one.about}`).slice(0, 10)}`;
    if (ids.has(id) || !one.citations.length) continue;
    ids.add(id);
    const [stop, module] = [stopFor(project, one, tour), index.files[one.place.file]!.module];
    const keys = { kind: `kind ${one.kind}`, form: `form ${one.form}`, answer: `answer ${one.question.kind}`, module: `module ${module}`, file: `file ${one.place.file}`, stop: `stop ${stop}`, beside: `beside ${stop}`, subjects: one.subjects.map((subject) => `on ${subject}`) };
    const pool = left.get(one.kind);
    if (pool) pool.push({ one, id, stop, module, keys }); else left.set(one.kind, [{ one, id, stop, module, keys }]);
  }
  const taken = new Map<string, number>();
  const times = (key: string) => taken.get(key) ?? 0;
  const chosen: CodebaseQuestion[] = [];
  let last: { kind: QuestionKind; file: number } | undefined;
  while (chosen.length < count && left.size) {
    const kinds = SHARES.filter(([kind]) => left.get(kind)?.length).map(([kind, share]) => ({ kind, due: (share / 100) * (chosen.length + 1) - times(`kind ${kind}`) - (kind === last?.kind ? 1 : 0) })).sort((a, b) => b.due - a.due);
    const [next] = kinds;
    if (!next) break;
    const { kind } = next;
    const pool = left.get(kind)!;
    let best = -1;
    let most = -Infinity;
    pool.forEach(({ one, id, stop, keys }, at) => {
      // Beside the code it was made from, a changed line would be found by comparing.
      const isBeside = stop !== null && !one.mutation;
      const inModule = times(keys.module);
      let onSubject = 0;
      for (const subject of keys.subjects) onSubject = Math.max(onSubject, times(subject));
      const score = one.value - 0.55 * times(keys.form) - 2.5 * onSubject - 0.8 * times(keys.subjects[0]!)
        + (stop === null ? 0 : (isBeside && times(keys.beside) < 2 ? 4 : 0) + Math.max(0, 3 - 0.6 * times(keys.stop)))
        // A way of answering that hardly turns up is a welcome change.
        + (times(keys.answer) * RARE <= chosen.length ? 2 : 0)
        + (inModule ? 0 : 1.5) - 0.12 * inModule - 0.25 * times(keys.file) - (last?.file === one.place.file ? 1.5 : 0);
      if (score > most || (score === most && compareText(id, pool[best]!.id) < 0)) { best = at; most = score; }
    });
    const [{ one, id, stop, module, keys }] = pool.splice(best, 1) as [typeof pool[number]];
    if (!pool.length) left.delete(kind);
    for (const key of [keys.kind, keys.form, keys.answer, keys.module, keys.file, ...keys.subjects, ...(stop === null ? [] : [keys.stop, ...(one.mutation ? [] : [keys.beside])])]) taken.set(key, times(key) + 1);
    last = { kind, file: one.place.file };
    chosen.push({
      id, kind, difficulty: one.difficulty, question: { id, ...one.question }, citations: one.citations, stopId: stop, module: index.modules[module]!.path,
      ...(one.code ? { code: one.code } : {}), ...(one.mutation ? { mutation: one.mutation } : {}),
    });
  }
  return chosen;
}

/** How far from a stop's lines a question may lie and still belong to it. */
const NEAR_LINES = 60;

/** The stop that shows what a question is about, else the nearest one in the same file. */
function stopFor(project: Project, { place, citations, isLayout }: Candidate, tour: CodebaseTour | undefined): string | null {
  if (!tour) return null;
  if (isLayout) { const layout = tour.stops.find(({ kind }) => kind === "layout"); if (layout) return layout.id; }
  const { path } = project.file(place.file);
  const beside = (at: { path: string; startLine: number; endLine: number }) => tour.stops.filter((stop) => stop.path === at.path)
    .map((stop) => ({ stop, gap: Math.max(0, stop.startLine - at.endLine, at.startLine - stop.endLine), size: stop.endLine - stop.startLine })).sort((a, b) => a.gap - b.gap || a.size - b.size)[0];
  const own = beside({ path, ...place });
  if (own && own.gap === 0) return own.stop.id;
  for (const cited of citations) { const found = beside(cited); if (found && found.gap === 0) return found.stop.id; }
  return own && own.gap <= NEAR_LINES ? own.stop.id : null;
}
