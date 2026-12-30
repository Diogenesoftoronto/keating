/**
 * Turns an index into a course: units that follow how someone gets to know a
 * codebase, lessons with something to do in each, and checkpoints that decide.
 * The same index, texts and seed always give the same course. No model is
 * involved; everything a learner is asked can be looked up in the code.
 */
import {
  arrange, askableChain, bearing, callOrder, cards, code, count, explain, explainChain, explainPlan, folder, impact, isMaker, listed, longestChain, matchFiles, matchNames, matchParts, missingCall, nameOf, quoted, wishFor, reading,
  readingOfExample, readingOfReadme, readingOfStop, trace, whereIs, whoCalls, wireFiles, wireModules, type Maker,
} from "./course-activities.js";
import { givesAway, isChecked, minutesFor, overlaps, restsOn, shows, type LineRange } from "./course-check.js";
import { CourseCode, isFunction, same, wordOf, type Site } from "./course-code.js";
import { FEWEST_FILES } from "./course-change.js";
import { withReasons, withUnits } from "./course-story.js";
import { expectations, explainTest, readingOfTest, testUses } from "./course-tests.js";
import { tryIt } from "./course-try.js";
import {
  COURSE_SCHEMA_VERSION, SMALLEST_SET, type ChangeActivity, type CheckedActivity, type CheckpointSet, type CodeActivity, type CodebaseCourse, type CourseUnit, type CourseUnitKind, type PlacedUnit,
  type QuestionActivity, type TraceActivity,
} from "./course-types.js";
import { spokenName } from "./classify.js";
import { distancesFrom } from "./graph.js";
import { shortHash } from "./hash.js";
import { notTakenApart } from "./tour.js";
import type { CodebaseStory } from "./story-types.js";
import { subjectOf, titleOfSubject } from "./subject.js";
import type { CodebaseIndex, CodebaseTour, FileTexts, QuestionBank, TourStop } from "./types.js";

export * from "./course-types.js";
export {
  arrowKey, courseLessons, courseProblems, givesAway, gradeArrange, gradeImpact, gradeWire, isChecked, lessonOfStop, minutesFor, overlaps, restsOn, shows, stopsTaught, studyTime, unitActivities, validateCodebaseCourse, type LineRange,
} from "./course-check.js";
export { courseChange, findCourseChange, gradeChange, pastCourseChange, withChange, worthPredicting, type ChangeFacts, type ChangeSource } from "./course-change.js";
export { withReasons, withUnits } from "./course-story.js";
export { literalArguments } from "./course-try.js";

export interface BuildCourseOptions {
  /** Its stops become the reading inside lessons. */
  tour?: CodebaseTour;
  /** Its questions are asked in lessons and checkpoints. */
  questions?: QuestionBank;
  /** Another seed gives another choice of questions about the same units. */
  seed?: string;
  /** Lessons say why their code is the way it is where this has it on record. `withReasons` adds the same later. */
  story?: CodebaseStory;
  /** Units made elsewhere, such as those about the story. `withUnits` adds the same later. */
  units?: readonly PlacedUnit[];
}

/** Which units set questions aside first, in a repository with few to go round. */
const FIRST: CourseUnitKind[] = ["orientation", "path", "change", "part", "tests"];
const MAX_PARTS = 4;
/** With fewer files than this nobody needs a way around them: the first unit is about what the code does. */
const FEW_FILES = 4;
const LESSON_MINUTES = 10;
const SET_SIZE = 5;
/** Code that is run beside the program, not by it. */
const ASIDE = /(?:^|\/)(?:bench(?:mark)?s?|examples?|samples?|demos?|scripts?|tools?|extras?|testing)\/|(?:bench(?:mark)?s?|testing)\.\w+$/i;
/** Files of one unit that are looked at closely, best first. */
const SCOPE_FILES = 24;
/** Declarations of one unit that activities are tried on, best first. */
const SCOPE_SITES = 90;

type Candidates = ReadonlyArray<CodeActivity | null>;
/** Activities by what they ask, each list best first. */
type Pool = (kind: string) => Candidates;

/** Make each kind of activity once, when it is first asked for. */
function poolOf(makers: Readonly<Record<string, () => Candidates>>): Pool {
  const made = new Map<string, Candidates>();
  return (kind) => {
    let list = made.get(kind);
    if (!list) made.set(kind, list = makers[kind]?.() ?? []);
    return list;
  };
}

interface Part {
  label: string;
  /** Module path. */
  module: string;
  files: number[];
}

/** Where to begin to follow the code, and what one follows from there. */
interface Start {
  site: Site;
  of: "run" | "request" | "call";
}

interface Recipe {
  /** A function names the lesson after what ended up in it. */
  title: string | ((activities: readonly CodeActivity[]) => string);
  brief?: string;
  /** Kept with little or nothing to do in it, because the rest of the course is about what it has the learner read. */
  isGround?: true;
  /** Each step adds the first activity that fits; one with none is passed over. It is given what the lesson holds so far. */
  steps: Array<(done: readonly CodeActivity[]) => Candidates>;
}

interface Draft {
  kind: CourseUnitKind;
  id: string;
  title: string;
  /** Completes "You will be able to"; a function names what the lessons came to teach. */
  outcome: string | ((activities: readonly CodeActivity[]) => string);
  modules: string[];
  /** The files it is about, by path, for a unit about code. */
  files?: ReadonlySet<string>;
  pool: Pool;
  /** The order in which each checkpoint draws from the pool. */
  asks: string[][];
  lessons: Recipe[];
  /** What a lesson is built around, so no checkpoint may take it. */
  keep?: readonly CodeActivity[];
  /** Checkpoints that share a situation, used before any drawn from the pool. */
  scenes?: Array<{ brief: string; activities: Array<CheckedActivity | null> }>;
}

/** The first of every list, then the second of each. */
const inTurn = <Item>(lists: readonly (readonly Item[])[]): Item[] => Array.from({ length: Math.max(0, ...lists.map((list) => list.length)) }, (_, at) => lists.flatMap((list) => list.slice(at, at + 1))).flat();

const isWork = (activity: CodeActivity) => activity.kind !== "read" && activity.kind !== "cards";
/** Whether someone who has not seen this code can work the answer out. A file whose name points elsewhere is a lesson, not a test. */
const isFair = (activity: CheckedActivity) => !(activity.kind === "question" && activity.id.startsWith("where-") && activity.question.difficulty !== "easy");
const totalMinutes = (activities: readonly CodeActivity[]) => activities.reduce((sum, one) => sum + minutesFor(one), 0);
/** How an activity looks: the maker's name in its id, or the kind of a bank question. */
const format = (activity: CodeActivity) => activity.kind === "question" ? /^(?:where|callers|missing|order|names|folders|files|tested|expects)(?=-)/.exec(activity.id)?.[0] ?? activity.question.kind : activity.id.startsWith("covers") ? "covers" : activity.kind;
/** What kind of thing a learner has to work out, whoever wrote the question. */
const skill = (activity: CodeActivity) => activity.kind === "question" ? activity.question.kind : activity.id.startsWith("covers") ? "covers" : activity.kind;

/** What someone does in an activity, as part of a sentence. */
function doing(activity: CodeActivity): string {
  switch (activity.kind) {
    case "read": return `read ${activity.symbols[0] ? `\`${activity.symbols[0]}\`` : quoted(activity.title)}`;
    case "question": switch (activity.question.kind) {
      case "locate": return "find the file to open";
      case "structure": return "match names with what they are for";
      case "trace": return "work out what calls what";
      case "read": return "work out what a piece of code does";
      case "bug-hunt": return "find a mistake";
      case "why": return "say why something was done";
    }
    // Where it ends is what its last step asks.
    case "trace": return `follow ${count(activity.steps.length, "call")} from \`${activity.steps[0]!.symbol}\``;
    case "arrange": return `put \`${activity.symbol}\` back together`;
    case "wire": return "draw what depends on what";
    case "impact": return activity.id.startsWith("covers") ? `find the tests that use \`${activity.symbol}\`` : `work out what a change to \`${activity.symbol}\` would touch`;
    case "try": return `repair \`${activity.symbol}\` and run it`;
    case "explain": return "say it in your own words";
    case "cards": return "keep a few names for later";
    case "change": return "work out what a real change touched";
    case "account": return `read about ${quoted(activity.title)}`;
  }
}

/** What a lesson holds, in one sentence. */
function aimOf(activities: readonly CodeActivity[]): string {
  const all = [...new Set([...activities.filter((one) => one.kind !== "cards"), ...activities.filter((one) => one.kind === "cards")].map(doing))].slice(0, 4);
  return `${listed(all).replace(/^./, (first) => first.toUpperCase())}.`;
}

const traced = (one: TraceActivity) => `Follow the calls from ${code(one.steps[0]!.symbol)}`;
/** Name a lesson after the piece of work it turns on. */
const titled = (otherwise: string) => (activities: readonly CodeActivity[]): string => {
  for (const one of activities) {
    if (one.kind === "trace") return traced(one);
    if (one.kind === "try") return `Repair ${code(one.symbol)}`;
    if (one.kind === "arrange") return `How ${code(one.symbol)} works`;
  }
  return otherwise;
};

export function buildCourse(index: CodebaseIndex, files: FileTexts, options: BuildCourseOptions = {}): CodebaseCourse {
  const course = new Planner(index, files, options).course();
  const explained = options.story ? withReasons(course, options.story) : course;
  return options.units?.length ? withUnits(explained, options.units) : explained;
}

class Planner {
  readonly #index: CodebaseIndex;
  readonly #code: CourseCode;
  readonly #maker: Maker;
  readonly #tour: readonly TourStop[];
  readonly #bank: QuestionActivity[];
  readonly #sources: number[];
  /** What has been asked anywhere in the course so far. */
  readonly #used = new Set<string>();
  /** What one unit is built around, which no other may use. */
  readonly #reserved = new Map<string, string>();
  readonly #placed = new Set<string>();
  /** Lines lessons have already put in front of the learner. */
  readonly #shown: LineRange[] = [];

  constructor(index: CodebaseIndex, files: FileTexts, { tour, questions, seed }: BuildCourseOptions) {
    this.#index = index;
    this.#code = new CourseCode(index, files);
    this.#maker = { code: this.#code, seed: seed || "keating" };
    this.#tour = tour?.stops ?? [];
    // A question can only call an export without a name "default", which here goes by the name of its file.
    const unnamed = index.files.some((_, file) => this.#code.namelessOf(file)) ? /`default[`.]/ : null;
    this.#bank = (questions?.questions ?? []).filter(({ question }) => !unnamed?.test(JSON.stringify(question))).map((question) => ({ id: question.id, kind: "question", question }));
    this.#sources = index.files.flatMap((file, at) => file.category === "source" && file.code > 0 && this.#isMain(file.module) ? [at] : []).sort((a, b) => this.#weight(b) - this.#weight(a) || a - b);
  }

  course(): CodebaseCourse {
    const { repo } = this.#index;
    const path = this.#path();
    const parts = this.#parts(path?.from);
    const drafts = [this.#orientation(parts), path?.draft ?? null, ...parts.map((part) => this.#part(part)), this.#tests(), this.#change()].filter((draft): draft is Draft => draft !== null);
    // What a lesson is built around is claimed first: a scene can do without one of its questions.
    for (const claimed of [(draft: Draft) => draft.keep ?? [], (draft: Draft) => (draft.scenes ?? []).flatMap((scene) => scene.activities)]) {
      for (const draft of drafts) for (const one of claimed(draft)) if (one) for (const subject of this.#subjects(one)) if (!this.#reserved.has(subject)) this.#reserved.set(subject, draft.id);
    }
    // A unit cannot stand without a checkpoint, so each gets its first before any lesson takes something. A change of one's own comes before the parts.
    const checks = new Map([...drafts].sort((a, b) => FIRST.indexOf(a.kind) - FIRST.indexOf(b.kind)).map((draft) => [draft, this.#firstSets(draft)]));
    const units = drafts.flatMap((draft) => this.#unit(draft, checks.get(draft)!) ?? []);
    this.#placeRest(units, drafts);
    const unread = notTakenApart(this.#index);
    return {
      schemaVersion: COURSE_SCHEMA_VERSION, repo: { owner: repo.owner, name: repo.name, sha: repo.sha }, seed: this.#maker.seed,
      title: `${titleOfSubject(repo)}, from the inside`,
      promise: units.length ? `When you finish, you can explain how ${subjectOf(repo)} works${units.some(({ kind }) => kind === "change") ? ", find your way in its code, tell what a change would touch, and plan one yourself" : " and find your way in its code"}.` : unread ? `Most of ${subjectOf(repo)} is ${unread}, which Keating cannot take apart yet. So there are no questions about it that its code could settle.` : `There is too little code in ${subjectOf(repo)} to ask fair questions about.`,
      units,
    };
  }

  /** Modules that hold the program itself. One the program depends on counts, whatever its folder is called. */
  #isMain(module: number): boolean {
    const { kind } = this.#index.modules[module]!;
    return kind === "source" || (kind !== "test" && kind !== "docs" && this.#index.modules.some((other) => other.kind === "source" && other.dependsOn.some((one) => one.to === module)));
  }

  /** How much a file matters: its size, and how many others lean on it. */
  #weight(file: number): number {
    const { code, rank, path } = this.#index.files[file]!;
    return Math.sqrt(code) * (0.5 + Math.min(4, rank * this.#index.files.length / 1_000_000)) * (/\.d\.ts$|(?:^|\/)(?:tests?|fixtures?|migrations?)\/|[._-]tests?\.\w+$|(?:^|\/)tests?\.\w+$/.test(path) ? 0.1 : 1);
  }
  #moduleWeight(module: number): number { return this.#sources.reduce((sum, file) => sum + (this.#index.files[file]!.module === module ? this.#weight(file) : 0), 0); }
  #modulePath(file: number): string { return this.#index.modules[this.#index.files[file]!.module]!.path; }

  /** How good a declaration is to teach with. */
  #merit({ file, symbol }: Site): number {
    const lines = symbol.endLine - symbol.line + 1;
    return (symbol.exported ? 0.3 : 0) + (symbol.doc ? 0.4 : 0) + (symbol.exported && !symbol.parent && this.#code.isShownOff(symbol.name) ? 0.6 : 0) + Math.min(1, (symbol.uses ?? 0) / 6) + (lines >= 5 && lines <= 45 ? 0.6 : lines > 120 ? -0.4 : 0) - (this.#code.isOnlyAnnounced({ file, symbol }) ? 1.5 : 0) + Math.min(1, this.#index.files[file]!.rank * this.#index.files.length / 3_000_000);
  }

  /** Declarations of some files, the best to teach with first. */
  #sites(files: readonly number[], fits: (site: Site) => boolean = () => true): Site[] {
    return files.slice(0, SCOPE_FILES).flatMap((file) => this.#code.symbols(file).map((symbol) => ({ file, symbol }))).filter((site) => (isFunction(site.symbol) || !site.symbol.parent) && fits(site))
      .map((site) => ({ site, merit: this.#merit(site) })).sort((a, b) => b.merit - a.merit || a.site.file - b.site.file || a.site.symbol.line - b.site.symbol.line).slice(0, SCOPE_SITES).map(({ site }) => site);
  }

  /** Bank questions about some files, by kind. */
  #questions(files: readonly number[], ...kinds: string[]): QuestionActivity[] {
    const paths = new Set(files.map((file) => this.#index.files[file]!.path));
    return this.#bank.filter(({ question }) => kinds.includes(question.kind) && paths.has(question.citations[0]!.path));
  }

  /** The kinds of question every unit about code can draw on. `first` are the declarations it is about. */
  #poolFor(files: readonly number[], first: readonly Site[] = [], more: Readonly<Record<string, () => Candidates>> = {}): Pool {
    const maker = this.#maker;
    const scope = files.slice(0, SCOPE_FILES);
    const rest = this.#sites(files);
    const sites = [...first, ...rest].filter((site, at, all) => all.findIndex((one) => same(one, site)) === at);
    const functions = sites.filter(({ symbol }) => isFunction(symbol));
    const described = sites.filter(({ symbol }) => !symbol.parent && symbol.doc);
    return poolOf({
      bug: () => this.#questions(files, "bug-hunt"),
      read: () => this.#questions(files, "read"),
      next: () => [...this.#questions(files, "trace"), ...functions.map((site) => missingCall(maker, site))],
      shape: () => this.#questions(files, "structure"),
      find: () => [...sites.filter(({ symbol }) => symbol.kind !== "constant" && symbol.kind !== "variable").map((site) => whereIs(maker, site)), ...this.#questions(files, "locate")],
      arrange: () => functions.map((site) => arrange(maker, site)),
      impact: () => sites.map((site) => impact(maker, site)),
      callers: () => functions.map((site) => whoCalls(maker, site, scope)),
      names: () => {
        const groups: Site[][] = [];
        for (let at = 0; at < described.length; at += 5) groups.push(described.slice(at, at + 5));
        return groups.map((group) => matchNames(maker, group, group.every(({ file }) => file === group[0]!.file) ? `\`${this.#index.files[group[0]!.file]!.path}\`` : "this part"));
      },
      wire: () => files.length < 4 ? [] : files.slice(0, 6).map((file) => wireFiles(maker, [file], new Set(scope))),
      try: () => functions.map((site) => tryIt(maker, site)),
      trace: () => functions.slice(0, 40).map((site) => trace(maker, site, 4)),
      ...more,
    });
  }

  /** What an activity is about, so that nothing asks the same thing twice in other words. */
  #subjects(activity: CodeActivity): string[] {
    const about = activity.kind === "impact" || activity.kind === "try" ? [activity.citation] : restsOn(activity);
    return [activity.id, ...(activity.kind === "wire" ? [] : about.map((range) => `${skill(activity)}:${range.path}:${range.startLine}-${range.endLine}`))];
  }

  #isNew(activity: CodeActivity, unit: string): boolean {
    return this.#subjects(activity).every((subject) => !this.#used.has(subject) && (this.#reserved.get(subject) ?? unit) === unit) && !(activity.kind === "read" && activity.stopId !== null && this.#placed.has(activity.stopId));
  }
  #use(activity: CodeActivity): void {
    for (const subject of this.#subjects(activity)) this.#used.add(subject);
    if (activity.kind === "read" && activity.stopId !== null) this.#placed.add(activity.stopId);
  }
  #release(activities: readonly CodeActivity[]): void {
    for (const activity of activities) {
      for (const subject of this.#subjects(activity)) this.#used.delete(subject);
      if (activity.kind === "read" && activity.stopId !== null) this.#placed.delete(activity.stopId);
    }
  }

  /** Draw a mixed set of questions: one kind after another, no more than two that look alike and three that ask for one skill. */
  #draw(draft: Draft, order: readonly string[], seen: readonly CodeActivity[], spare: number): CheckedActivity[] | null {
    // One question can give away all that are left of a unit with few of them. Then a set that begins with another may do. A part that has so few is left out: there are others.
    for (let later = 0; later < (draft.kind === "part" ? 1 : 4); later += 1) { const chosen = this.#drawFrom(draft, order, seen, spare + later); if (chosen) return chosen; }
    return null;
  }
  #drawFrom({ id, pool }: Draft, order: readonly string[], seen: readonly CodeActivity[], spare: number): CheckedActivity[] | null {
    const chosen: CheckedActivity[] = [];
    const asked = new Map<string, number>();
    for (const kind of [...order, ...order]) {
      if (chosen.length >= SET_SIZE) break;
      const fresh = pool(kind).filter((one): one is CheckedActivity => one !== null && isChecked(one) && isFair(one) && (asked.get(format(one)) ?? 0) < 2 && (asked.get(`${skill(one)}*`) ?? 0) < 3
        && this.#isNew(one, id) && !this.#subjects(one).some((subject) => this.#reserved.has(subject)) && !givesAway(chosen, one));
      if (!fresh.length) continue;
      // Leave the best of a kind for the lessons when there is enough to choose from, and prefer code no lesson showed.
      const unseen = fresh.filter((one) => !restsOn(one).some((line) => seen.some((shown) => shows(shown).some((range) => overlaps(range, line)))));
      const from = unseen.length ? unseen : fresh;
      const pick = from[Math.min(spare, from.length - 1)]!;
      chosen.push(pick);
      this.#use(pick);
      for (const key of [format(pick), `${skill(pick)}*`]) asked.set(key, (asked.get(key) ?? 0) + 1);
    }
    if (chosen.length >= SMALLEST_SET) return chosen;
    this.#release(chosen);
    return null;
  }

  /** Whether nearly all of some lines have been read before. */
  #isKnown({ path, startLine, endLine }: LineRange): boolean {
    return this.#shown.some((range) => range.path === path && Math.min(range.endLine, endLine) - Math.max(range.startLine, startLine) + 1 >= 0.8 * (endLine - startLine + 1));
  }

  /** Fill a lesson step by step with what has not been used yet. */
  #fill({ steps }: Recipe, unit: string): CodeActivity[] {
    const done: CodeActivity[] = [];
    for (const step of steps) for (const one of step(done)) {
      if (!one || !this.#isNew(one, unit) || totalMinutes(done) + minutesFor(one) > LESSON_MINUTES || givesAway(done, one) || (one.kind === "read" && one.stopId === null && this.#isKnown(one.citation))) continue;
      done.push(one);
      this.#use(one);
      if (one.kind === "read" || one.kind === "arrange" || one.kind === "trace") this.#shown.push(...shows(one));
      break;
    }
    return done;
  }

  /** The scenes a unit has, or one set drawn from everything it can ask. */
  #firstSets(draft: Draft): CheckpointSet[] {
    const sets: CheckpointSet[] = [];
    for (const { brief, activities } of draft.scenes ?? []) {
      const chosen: CheckedActivity[] = [];
      for (const one of activities) if (one && this.#isNew(one, draft.id) && !givesAway(chosen, one)) { chosen.push(one); this.#use(one); }
      if (chosen.length >= SMALLEST_SET) sets.push({ id: `${draft.id}-check-${sets.length + 1}`, brief, activities: chosen }); else this.#release(chosen);
    }
    const drawn = sets.length ? null : this.#draw(draft, draft.asks[0]!, [], 1);
    return drawn ? [{ id: `${draft.id}-check-1`, activities: drawn }] : sets;
  }

  #unit(draft: Draft, sets: CheckpointSet[]): CourseUnit | null {
    if (!sets.length) return null;
    const thin = (activities: readonly CodeActivity[]) => { const work = activities.filter(isWork); return work.length < 2 && totalMinutes(work) < 3; };
    /** Whether one lesson can go on with another's activities, and still ask nothing it has answered. */
    const goesOn = (one: readonly CodeActivity[], more: readonly CodeActivity[]) => totalMinutes([...one, ...more]) <= LESSON_MINUTES && more.every((next, at) => !givesAway([...one, ...more.slice(0, at)], next));
    const lessons: Array<{ recipe: Recipe; activities: CodeActivity[] }> = [];
    for (const recipe of draft.lessons) {
      const activities = this.#fill(recipe, draft.id);
      const before = lessons.at(-1);
      // A lesson that only shows something goes together with the next one, which asks about it.
      const isIdle = before !== undefined && !before.activities.some(isWork);
      if (before && (isIdle || (!recipe.isGround && (thin(activities) || thin(before.activities)))) && goesOn(before.activities, activities)) before.activities.push(...activities);
      else if (!recipe.isGround && thin(activities) && (before || !activities.some(isWork))) this.#release(activities);
      else lessons.push({ recipe, activities });
    }
    if (!lessons.length) { this.#release(sets.flatMap((set) => set.activities)); return null; }
    const seen = lessons.flatMap((lesson) => lesson.activities);
    for (const order of draft.asks.slice(1)) {
      const activities = sets.length < 3 ? this.#draw(draft, order, seen, 0) : null;
      if (activities) sets.push({ id: `${draft.id}-check-${sets.length + 1}`, activities });
    }
    const unit: CourseUnit = {
      id: draft.id, kind: draft.kind, title: draft.title, outcome: typeof draft.outcome === "string" ? draft.outcome : draft.outcome(seen), modules: draft.modules, checkpoint: sets,
      lessons: lessons.map(({ recipe: { title, brief }, activities }, at) => ({ id: `${draft.id}-${at + 1}`, title: typeof title === "string" ? title : title(activities), aim: aimOf(activities), ...(brief ? { brief } : {}), minutes: Math.max(1, Math.round(totalMinutes(activities))), activities })),
    };
    this.#film(unit);
    return unit;
  }

  #film(unit: CourseUnit): void {
    const stops = unit.lessons.flatMap((lesson) => lesson.activities).flatMap((one) => one.kind === "read" && one.stopId !== null ? [one.stopId] : []);
    if (stops.length) unit.film = stops;
  }

  /** The other stops of the tour are read where they belong. One that belongs to no unit stays out: it would only be in the way there. */
  #placeRest(units: readonly CourseUnit[], drafts: readonly Draft[]): void {
    for (const stop of this.#tour) {
      if (this.#placed.has(stop.id)) continue;
      const home = stop.kind === "orientation" || stop.kind === "layout" ? "orientation" : stop.kind === "tests" ? "tests" : null;
      const isFit = (unit: CourseUnit) => home ? unit.kind === home : (unit.kind === "part" || unit.kind === "path") && drafts.find((draft) => draft.id === unit.id)!.files!.has(stop.path);
      const read = this.#readingOf(stop);
      for (const unit of read ? units.filter(isFit).sort((a, b) => Number(b.kind === "part") - Number(a.kind === "part")) : []) {
        // Reading added at the end of a lesson cannot give away anything in it.
        const lesson = [...unit.lessons].sort((a, b) => a.minutes - b.minutes)[0]!;
        const minutes = totalMinutes([...lesson.activities, read!]);
        if (minutes > LESSON_MINUTES || lesson.activities.length >= 10) continue;
        lesson.activities.push(read!);
        Object.assign(lesson, { minutes: Math.round(minutes), aim: aimOf(lesson.activities) });
        this.#placed.add(stop.id);
        this.#film(unit);
        break;
      }
    }
  }

  /** A stop as something to read; null for a test said to be about something that its lines never mention. */
  #readingOf(stop: TourStop): CodeActivity | null {
    const about = stop.kind === "tests" ? /`([^`]+)`/.exec(stop.title)?.[1]?.split(/[.#]|::/).pop() : undefined;
    const file = this.#code.file(stop.path);
    const code = about === undefined || file === undefined ? null : this.#code.lines(file)?.slice(stop.startLine - 1, stop.endLine).join("\n");
    // A test calls an export without a name by the one it gave it.
    const given = about === "default" ? [...this.#code.taken(file!)].filter(([, site]) => this.#code.isNameless(site)).map(([local]) => local) : [];
    const meant = code ? [...given, about!].find((name) => wordOf(name).test(code)) : undefined;
    if (code && !meant) return null;
    const name = file === undefined ? undefined : given.length ? meant : this.#code.namelessOf(file);
    const called = (words: string) => name ? words.replace(/`default(?=[`.])/g, `\`${name}`) : words;
    return readingOfStop({ ...stop, title: called(stop.title), why: called(stop.why), symbols: stop.symbols.map((symbol) => name && symbol === "default" ? name : symbol) });
  }
  #stops(...kinds: Array<TourStop["kind"]>): CodeActivity[] { return this.#tour.filter((stop) => kinds.includes(stop.kind)).flatMap((stop) => this.#readingOf(stop) ?? []); }

  /** Declarations whose lines a lesson has had the learner read, take apart or run. */
  #dwelt(done: readonly CodeActivity[], sites: readonly Site[]): Site[] {
    const ranges = done.flatMap((one) => one.kind === "read" || one.kind === "arrange" || one.kind === "trace" ? shows(one) : []);
    return sites.filter(({ file, symbol }) => ranges.some((range) => range.path === this.#index.files[file]!.path && range.startLine <= symbol.line && range.endLine >= Math.min(symbol.endLine, symbol.line + 20)));
  }
  /** The same declarations, with those the lesson has touched on first, so that it stays with one thing. */
  #following(done: readonly CodeActivity[], sites: readonly Site[]): Site[] {
    const ranges = done.flatMap(shows);
    const met = sites.filter(({ file, symbol }) => ranges.some((range) => range.path === this.#index.files[file]!.path && range.startLine <= symbol.line && range.endLine >= symbol.line));
    return [...met, ...sites.filter((site) => !met.includes(site))];
  }
  /** Functions that the code of a lesson hands over to: the natural next thing to read. */
  #beyond(done: readonly CodeActivity[], sites: readonly Site[]): Site[] {
    return this.#dwelt(done, sites).flatMap((site) => this.#code.calls(site)).flatMap(({ target }) => { const next = this.#code.entered(target); return next && next.symbol.endLine - next.symbol.line >= 4 ? [next] : []; });
  }

  #orientation(parts: readonly Part[]): Draft | null {
    const { repo, modules } = this.#index;
    const mains = modules.map((_, at) => at).filter((at) => this.#isMain(at)).sort((a, b) => this.#moduleWeight(b) - this.#moduleWeight(a) || a - b);
    if (this.#sources.length < FEW_FILES) return this.#small();
    const maker = this.#maker;
    /** A few of the best declarations of every part, in turn, so the questions cover the whole repository. */
    const groups = mains.map((at) => this.#sites(this.#sources.filter((file) => this.#index.files[file]!.module === at).slice(0, 5), ({ symbol }) => symbol.kind !== "constant" && symbol.kind !== "variable").slice(0, 12));
    const across = Array.from({ length: 12 }, (_, row) => groups.flatMap((group) => group[row] ?? [])).flat();
    const pool = poolOf({
      find: () => [...this.#questions(this.#sources, "locate"), ...across.map((site) => whereIs(maker, site))],
      shape: () => this.#questions(this.#sources, "structure"),
      parts: () => [...[0, 5, 10].map((at) => matchParts(maker, mains.slice(at, at + 5))), ...[0, 5, 10].map((at) => matchFiles(maker, this.#sources.slice(at, at + 5)))],
      wire: () => mains.slice(0, 6).map((at) => wireModules(maker, [at])),
      files: () => this.#sources.slice(0, 6).map((file) => wireFiles(maker, [file], new Set(this.#sources.slice(0, SCOPE_FILES)))),
      impact: () => across.map((site) => impact(maker, site)),
    });
    const own = readingOfReadme(maker);
    const lay = [...pool("wire"), ...pool("files")];
    return {
      kind: "orientation", id: "orientation", title: "Find your way around", outcome: `say what ${subjectOf(repo)} is for, name its main parts, and open the right file for what you need`,
      modules: [...new Set([".", ...parts.map((part) => part.module)])].filter((path) => modules.some((module) => module.path === path)), pool, keep: [pool("parts"), lay].flatMap((made) => made.find((one) => one !== null) ?? []),
      asks: [["find", "parts", "wire", "impact", "shape"], ["shape", "find", "impact", "parts"], ["find", "impact", "shape", "wire"]],
      lessons: [
        { title: `What ${subjectOf(repo)} is made of`, steps: [() => [...this.#stops("orientation"), own], () => [readingOfExample(maker)], () => pool("parts"), () => lay, () => this.#stops("layout")] },
        {
          title: "Which file would you open?",
          steps: [
            () => pool("find"), () => pool("find"), () => pool("shape"), () => pool("impact"), () => this.#stops("layout", "cross-cutting"),
            () => [cards(maker, across.filter(({ symbol }) => !symbol.parent && (symbol.uses ?? 0) > 1).sort((a, b) => b.symbol.uses! - a.symbol.uses!), "Names you will meet everywhere")],
          ],
        },
      ],
    };
  }

  /** The first unit of a project that is a file or two: what it is for, and what its code makes of what it is given. */
  #small(): Draft | null {
    if (!this.#sources.length) return null;
    const { files, modules, repo } = this.#index;
    const maker = this.#maker;
    const tests = files.flatMap((file, at) => file.category === "test" && file.code > 5 ? [at] : []).sort((a, b) => files[b]!.code - files[a]!.code || a - b).slice(0, 30);
    const sites = this.#sites(this.#sources);
    const functions = sites.filter(({ symbol }) => isFunction(symbol));
    const pool = this.#poolFor(this.#sources, [], { expects: () => inTurn(tests.map((file) => expectations(maker, file))) });
    /** What others call comes first, then what does the most. */
    const leading = [...functions].sort((a, b) => Number(b.symbol.exported) - Number(a.symbol.exported) || this.#code.work(b) - this.#code.work(a));
    const about = subjectOf(repo);
    const example = readingOfExample(maker);
    return {
      kind: "orientation", id: "orientation", title: `What ${about} does`, outcome: `say what ${about} is for, and tell what its code does with what it is given`,
      modules: [...new Set(this.#sources.map((file) => this.#modulePath(file)))].filter((path) => modules.some((module) => module.path === path)), pool,
      asks: [["expects", "bug", "next", "read", "arrange", "names", "callers", "find", "shape"], ["bug", "expects", "read", "arrange", "callers", "next"], ["expects", "read", "bug", "next"]],
      lessons: [
        { title: (done) => done.some((one) => one.id === example?.id) ? `How ${about} is used` : `A first look at ${about}`, isGround: true, steps: [() => [...this.#stops("orientation"), readingOfReadme(maker)], () => [example], () => pool("expects"), () => this.#stops("layout"), () => pool("names")] },
        {
          title: titled("How it works"), isGround: true,
          steps: [
            () => [...this.#stops("entry", "spine", "module"), ...leading.map((site) => reading(maker, site))], () => pool("arrange"), () => pool("bug"),
            (done) => [...this.#stops("entry", "spine", "module"), ...[...this.#beyond(done, functions), ...leading].map((site) => reading(maker, site))], () => pool("next"), () => pool("read"), (done) => this.#dwelt(done, leading).map((site) => explain(maker, site)),
          ],
        },
        { title: titled("What comes out?"), steps: [() => this.#stops("tests"), () => pool("expects"), () => pool("try"), () => pool("trace"), () => pool("callers")] },
      ],
    };
  }

  /** Where one run, one request or one call can begin, the best first: what a web framework calls, a program's own start, or what users of a library call that sets off the most work. A way worth less than `least` is none. */
  #starts(least: number): Start[] {
    const { entryPoints, hotPaths, files } = this.#index;
    const aside = (file: number) => !this.#sources.includes(file) || ASIDE.test(files[file]!.path);
    const ranked = (sites: readonly Site[], of: Start["of"], fit: (site: Site) => number): Start[] => {
      const heaviest = Math.max(1, ...sites.map((site) => this.#code.work(site)));
      return sites.map((site) => ({ site, of, chain: longestChain(this.#maker, site)?.worth ?? 0 })).filter(({ chain }) => chain > least)
        .map((one) => ({ ...one, score: one.chain * (0.25 + 0.75 * Math.sqrt(this.#code.work(one.site) / heaviest)) * fit(one.site) }))
        .sort((a, b) => b.score - a.score || a.site.file - b.site.file || a.site.symbol.line - b.site.symbol.line).slice(0, 12).map(({ site }) => ({ site, of }));
    };
    const main = hotPaths[0];
    const entry = main && entryPoints[main.entry];
    const run = !entry || entry.kind === "exports" || aside(entry.file) ? [] : (() => {
      const first = entry.line === undefined ? null : this.#code.functionAt(entry.file, entry.line);
      return ranked(first ? [first, ...this.#code.functions(entry.file).filter((one) => !same(one, first))] : this.#code.functions(entry.file), "run", (site) => first && same(site, first) ? 100 : 1);
    })();
    const near = this.#sources.filter((file) => !aside(file));
    const handlers = near.flatMap((file) => this.#code.functions(file)).filter((site) => this.#code.answersRequests(site));
    const request = handlers.length < 3 ? [] : ranked(handlers.slice(0, 400), "request", () => 1);
    // Users of a library come in by the files its main way passes, or else by whichever do the most.
    const way = (main?.files ?? []).filter((file) => !aside(file));
    const others = [...new Set([...hotPaths.flatMap((path) => path.files), ...near])].filter((file) => !aside(file) && !way.includes(file)).slice(0, 24);
    const call = [way, others].flatMap((group) => ranked(group.flatMap((file) => this.#code.functions(file)).filter((site) => (site.symbol.exported || site.symbol.parent) && !isMaker(site)).slice(0, 400), "call",
      ({ symbol }) => bearing(symbol.name) * (1 + (symbol.exported && !/^[_#]/.test(symbol.name) ? 0.25 : 0) + (this.#code.isShownOff(symbol.name) ? 0.4 : 0) + Math.min(0.4, (symbol.uses ?? 0) / 20) + (symbol.doc ? 0.1 : 0))));
    // A program that mostly answers requests is best known by what it does with one.
    const serves = handlers.length * 60 >= near.reduce((sum, file) => sum + this.#code.functions(file).length, 0);
    return [...(serves ? [...request, ...run] : [...run, ...request]), ...call];
  }

  /** The best start from where every step can be asked for. */
  #start(least: number): Start & { followed: TraceActivity } | null {
    for (const start of this.#starts(least)) { const followed = trace(this.#maker, start.site); if (followed) return { ...start, followed }; }
    return null;
  }

  /** The unit that follows the code, and the file it starts in. */
  #path(): { draft: Draft; from: number } | null {
    const maker = this.#maker;
    // Code that is small all over has no long way, but the one it has is worth following.
    const found = this.#start(0.9) ?? this.#start(0.4);
    const chain = found && askableChain(maker, found.site)?.chain;
    if (!found || !chain) return null;
    const { site: start, of, followed } = found;
    const way = [...chain.hops.map((hop) => hop.site), chain.end];
    const others = way.slice(1).flatMap((site) => this.#code.calls(site).map((call) => call.target)).filter((target) => isFunction(target.symbol) && !way.some((site) => same(site, target)));
    const files = [...new Set([...way, ...others].map((site) => site.file))];
    // The tour may go another way than this one. What is read here lies on it.
    const passed = new Set(way.map((site) => this.#index.files[site.file]!.path));
    const stops = this.#stops("entry", "spine").filter((read) => shows(read).some(({ path }) => passed.has(path)));
    const read = [...stops, ...way.map((site) => reading(maker, site))];
    const more = [...way.slice(1), ...others, ...this.#sites(files, ({ symbol }) => isFunction(symbol)).slice(0, 20)].filter((site, at, all) => all.findIndex((one) => same(one, site)) === at && !same(site, start));
    const pool = this.#poolFor(files, [...way, ...more], {
      order: () => way.map((site) => callOrder(maker, site)),
      trace: () => more.map((site) => trace(maker, site, 4)).filter((one): one is TraceActivity => one !== null && !one.steps.some((step) => followed.steps.some((done) => done.symbol === step.symbol))),
    });
    const longest = [...way].sort((a, b) => (b.symbol.endLine - b.symbol.line) - (a.symbol.endLine - a.symbol.line));
    const draft: Draft = {
      kind: "path", id: "path", title: `Follow one ${of} from start to end`,
      outcome: `follow the code from ${code(followed.steps[0]!.symbol)} through ${count(followed.steps.length, "call")}, and say what each step hands to the next`,
      modules: [...new Set(files.map((file) => this.#modulePath(file)))], files: new Set(files.map((file) => this.#index.files[file]!.path)), pool, keep: [followed],
      asks: [["order", "next", "impact", "arrange", "callers", "read", "bug"], ["callers", "bug", "arrange", "next", "find", "impact"], ["read", "next", "impact", "find", "bug"]],
      lessons: [
        { title: traced(followed), steps: [() => [followed], () => read, () => [explainChain(maker, start, followed)]] },
        {
          title: titled(`Inside ${code(nameOf(maker, longest[0]!))}`),
          steps: [
            () => pool("arrange"), (done) => [...stops, ...[...longest, ...this.#beyond(done, more)].map((site) => reading(maker, site))], () => pool("bug"),
            (done) => this.#following(done, [...way, ...more]).map((site) => impact(maker, site)), (done) => this.#dwelt(done, [...way, ...more]).map((site) => explain(maker, site)),
          ],
        },
        { title: titled("Another way through"), steps: [() => pool("trace"), () => read, () => pool("read"), () => pool("callers"), () => pool("next")] },
      ],
    };
    return { draft, from: start.file };
  }

  /** The parts that matter most, modules or the files of a repository that keeps everything in one place, from the outside in: what the code of file `from` reaches first comes first. */
  #parts(from = this.#index.entryPoints[0]?.file): Part[] {
    const { modules, files } = this.#index;
    const lines = this.#sources.reduce((sum, file) => sum + files[file]!.code, 0);
    if (!lines) return [];
    const steps = from === undefined ? new Map<number, number>() : distancesFrom(files.map(({ imports }) => imports.filter(({ to }) => files[to]!.category === "source")), from);
    const far = (part: Part) => Math.min(...part.files.map((file) => steps.get(file) ?? Infinity));
    const inwards = (parts: Part[]) => parts.map((part, at) => ({ part, at, far: far(part) })).sort((a, b) => a.far - b.far || a.at - b.at).map(({ part }) => part);
    const wanted = Math.min(MAX_PARTS, Math.max(1, Math.round(Math.log2(lines / 250))));
    const inside = (module: number) => this.#sources.filter((file) => files[file]!.module === module);
    // Where the tour stops there is something to see.
    const toured = new Set(this.#tour.filter((stop) => stop.kind === "module").map((stop) => stop.module));
    const weight = (module: number) => this.#moduleWeight(module) * (toured.has(modules[module]!.path) ? 1.5 : 1);
    const big = modules.map((_, at) => at).filter((at) => inside(at).reduce((sum, file) => sum + files[file]!.code, 0) >= 60).sort((a, b) => weight(b) - weight(a) || a - b);
    if (big.length >= Math.min(3, wanted) && (big.length > 1 || wanted === 1)) return inwards(big.slice(0, wanted).map((at) => ({ label: folder(modules[at]!.path), module: modules[at]!.path, files: inside(at) })));
    const rich = this.#sources.filter((file) => files[file]!.code >= 40 && this.#code.telling(file).length >= 3);
    return inwards((rich.length ? rich : this.#sources.slice(0, 1)).slice(0, wanted).map((file) => ({ label: spokenName(files[file]!.path), module: this.#modulePath(file), files: [file] })));
  }

  #part({ label, module, files }: Part): Draft {
    const maker = this.#maker;
    const named = label === folder(".") ? label : code(label);
    const paths = new Set(files.map((file) => this.#index.files[file]!.path));
    const visited = this.#tour.filter((stop) => paths.has(stop.path) && !["orientation", "layout", "tests", "change"].includes(stop.kind));
    const stops = visited.flatMap((stop) => this.#readingOf(stop) ?? []);
    const all = this.#sites(files);
    const toured = all.filter(({ file, symbol }) => visited.some((stop) => stop.path === this.#index.files[file]!.path && stop.symbols[0] === symbol.name && stop.startLine <= symbol.line && stop.endLine >= symbol.line));
    const sites = [...toured, ...all.filter((site) => !toured.includes(site))];
    const functions = sites.filter(({ symbol }) => isFunction(symbol));
    const leading = sites.filter(({ symbol }) => !symbol.parent && (symbol.uses ?? 0) > 0 && (isFunction(symbol) || symbol.kind === "class" || symbol.kind === "struct"));
    const pool = this.#poolFor(files, toured);
    const id = `part-${module === "." ? "root" : module.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)}-${shortHash(`${module}\0${label}`).slice(0, 6)}`;
    const whole = files.length > 1;
    return {
      kind: "part", id, title: `Inside ${named}`, modules: [module], files: paths, pool,
      outcome: (done) => {
        const taught = [...new Set(done.flatMap((one) => one.kind === "arrange" || one.kind === "try" ? [code(one.symbol)] : one.kind === "read" && one.stopId === null ? [one.title.startsWith("`") ? one.title.split(" in ")[0]! : code(one.symbols[0]!)] : one.kind === "read" ? one.symbols.slice(0, 1).map(code) : []))].slice(0, 2);
        return `say what ${named} is for, ${taught.length ? `explain ${listed(taught)}, ` : ""}and tell what a change to ${whole ? "it" : "that file"} would touch`;
      },
      asks: [["bug", "next", "impact", "arrange", "names", "callers", "read", "find"], ["read", "arrange", "callers", "find", "impact", "bug", "shape", "next"], ["bug", "names", "next", "impact", "read", "callers"]],
      lessons: [
        {
          title: `What ${named} is for`,
          steps: [
            () => [...leading.map((site) => whereIs(maker, site)), ...pool("find")],
            (done) => [...stops, ...this.#following(done, leading).map((site) => reading(maker, site)), ...functions.map((site) => reading(maker, site))],
            (done) => [...this.#following(done, sites).map((site) => impact(maker, site)), ...pool("shape")], () => pool("names"),
            () => [cards(maker, sites.filter(({ symbol }) => !symbol.parent), `Names in ${named}`)],
          ],
        },
        {
          title: titled(`How ${named} does its work`),
          steps: [
            () => pool("arrange"), () => pool("bug"), (done) => [...stops, ...[...this.#beyond(done, functions), ...leading, ...functions].map((site) => reading(maker, site))],
            (done) => [...this.#following(done, functions).map((site) => whoCalls(maker, site, files.slice(0, SCOPE_FILES))), ...pool("next")], (done) => this.#dwelt(done, [...leading, ...functions]).map((site) => explain(maker, site)),
          ],
        },
        { title: titled(`Find your way through ${named}`), steps: [() => pool("try"), () => pool("trace"), () => pool("read"), () => pool("next")] },
        ...(whole ? [{ title: "How the files fit together", steps: [() => pool("wire"), () => [...stops, ...leading.map((site) => reading(maker, site))], () => pool("shape"), () => pool("callers")] }] : []),
      ],
    };
  }

  #tests(): Draft | null {
    const { files } = this.#index;
    const maker = this.#maker;
    const tests = files.flatMap((file, at) => file.category === "test" && file.code > 5 ? [at] : []);
    if (!tests.length) return null;
    const sites = this.#sites(this.#sources, ({ symbol }) => !symbol.parent && (symbol.uses ?? 0) > 0);
    const richest = [...tests].sort((a, b) => (files[b]!.covers?.length ?? 0) - (files[a]!.covers?.length ?? 0) || files[b]!.code - files[a]!.code || a - b).slice(0, 30);
    const pool = poolOf({
      covers: () => sites.map((site) => impact(maker, site, "test")),
      uses: () => richest.map((file) => testUses(maker, file)),
      expects: () => inTurn(richest.map((file) => expectations(maker, file))),
      asked: () => this.#questions(tests, "read", "locate", "structure", "trace", "bug-hunt"),
    });
    const shown = sites.flatMap((site) => readingOfTest(maker, site) ?? []);
    const stops = this.#stops("tests");
    return {
      kind: "tests", id: "tests", title: "How it is tested", outcome: "find the tests that watch over a piece of code, and say what would make them fail",
      modules: [...new Set(tests.map((file) => this.#modulePath(file)))].slice(0, 20), pool,
      asks: [["covers", "uses", "expects", "asked"], ["uses", "expects", "covers", "asked"], ["expects", "asked", "covers", "uses"]],
      lessons: [{
        title: "Which tests would tell you?",
        steps: [
          () => pool("covers"), () => stops, () => pool("uses"), () => shown.map((one) => one.read),
          (done) => shown.filter(({ read }) => done.some((one) => one.id === read.id)).map((one) => explainTest(maker, one)), () => pool("expects"), () => pool("asked"),
        ],
      }],
    };
  }

  /** The last unit is transfer: a change that really happened, then one of the learner's own. Among fewer files than a question about the first needs, there is only the second. */
  #change(): Draft | null {
    const maker = this.#maker;
    const near = this.#sources.slice(0, SCOPE_FILES * 2);
    const sites = near.flatMap((file) => this.#code.symbols(file).map((symbol) => ({ file, symbol }))).filter(({ symbol }) => !symbol.parent && (symbol.uses ?? 0) > 1 && symbol.kind !== "constant" && symbol.kind !== "variable" && symbol.kind !== "module")
      .map((site) => ({ site, merit: this.#merit(site) + (site.symbol.kind === "function" ? 0.8 : 0) })).sort((a, b) => b.merit - a.merit || a.site.file - b.site.file || a.site.symbol.line - b.site.symbol.line).map(({ site }) => site);
    const possible: Array<NonNullable<Draft["scenes"]>[number] & { site: Site }> = [];
    for (const site of sites) {
      if (possible.length >= 16) break;
      const reached = impact(maker, site);
      if (!reached) continue;
      const activities = [whereIs(maker, site), reached, impact(maker, site, "test"), whoCalls(maker, site, [])];
      if (activities.filter(Boolean).length < SMALLEST_SET || possible.some((scene) => scene.site.file === site.file)) continue;
      const users = this.#code.users(site).filter(({ file }) => this.#index.files[file]!.category === "source").length;
      possible.push({ site, activities, brief: `${wishFor(maker, site)}${users > 1 ? ` ${count(users, "file").replace(/^./, (first) => first.toUpperCase())} of the program use it.` : ""}` });
    }
    // Every fourth one, which leaves enough of the best for the units before.
    const scenes = possible.filter((_, at) => at % 4 === Math.min(1, possible.length - 1));
    // With one scene to spare the lesson practises it, and the checkpoints ask about the others.
    const practised = scenes.length > 1 ? scenes.shift()! : null;
    // The tour warns about a function that much depends on, and what it says there is the best start for a plan. Where nothing is used by another file, one that its own file calls will do.
    const warned = this.#tour.find(({ kind, title }) => kind === "change" && title.startsWith("Before you change "));
    const isWarned = ({ file, symbol }: Site) => warned?.path === this.#index.files[file]!.path && warned.symbols.includes(symbol.name);
    const functions = this.#sites(near, ({ symbol }) => isFunction(symbol));
    const free = sites.filter((site) => !scenes.some((scene) => same(scene.site, site)));
    const planned = practised ? undefined : [...functions.filter(isWarned), ...free, ...functions].find((site) => explainPlan(maker, site));
    const target = practised?.site ?? planned ?? free[0];
    const pool = this.#poolFor(near);
    const change: ChangeActivity = { id: `change-${shortHash(this.#index.repo.name).slice(0, 12)}`, kind: "change", change: null };
    const isAskable = this.#index.files.filter(({ category }) => category === "source" || category === "test").length >= FEWEST_FILES;
    return {
      kind: "change", id: "change", title: "Make a change", outcome: `${isAskable ? "read what a real change did, " : ""}plan ${isAskable ? "one" : "a change"} of your own, and name everything it touches`, modules: [], pool, scenes, keep: practised?.activities.filter((one) => one !== null) ?? [],
      asks: [["bug", "impact", "next", "arrange", "find", "read"], ["bug", "callers", "impact", "arrange", "find"], ["impact", "bug", "next", "find"]],
      lessons: [
        ...(isAskable ? [{ title: "What one real change did", steps: [() => [change], () => this.#stops("change")] }] : []),
        practised
          ? { title: `Plan a change to ${code(nameOf(maker, practised.site))}`, brief: practised.brief, steps: [...practised.activities.map((one) => () => [one]), () => [explainPlan(maker, practised.site)]] }
          : { title: target ? `Plan a change to ${code(nameOf(maker, target))}` : "Plan a change", ...(planned ? { isGround: true as const } : {}), steps: [() => planned ? [...(isWarned(planned) ? this.#stops("change") : []), reading(maker, planned)] : [], () => target ? [impact(maker, target)] : [], () => target ? [impact(maker, target, "test")] : [], () => target ? [explainPlan(maker, target)] : []] },
        { title: titled("Make it work again"), steps: [() => pool("try"), () => pool("bug"), () => this.#stops("change")] },
      ],
    };
  }
}
