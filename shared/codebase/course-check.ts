/**
 * What an activity shows, what its answer rests on and whether an answer is
 * right; and the checks a course must pass before anyone takes it.
 */
import {
  CHECKED_ACTIVITY_KINDS, COURSE_SCHEMA_VERSION, COURSE_UNIT_KINDS, GAP, SMALLEST_SET,
  type AccountActivity, type ArrangeActivity, type CheckedActivity, type CodeActivity, type CodebaseCourse, type CourseLesson, type CourseReason, type CourseUnit, type Grounds, type ImpactActivity,
  type QuestionActivity, type WireActivity,
} from "./course-types.js";
import { shortHash } from "./hash.js";
import { splitLines } from "./lex.js";
import { isSafeRepoPath } from "./source.js";
import { STORY_BASES, STORY_ROLES } from "./story-types.js";
import { MUTATION_OPERATORS, type Citation, type CodebaseIndex, type CodebaseTour, type FileTexts, type QuestionCode, type TourStop } from "./types.js";
import { citation, integer, isCommitId, isTimestamp, isWebAddress, list, nullable, oneOf, prose, shape, text, validateQuestionBank, words, type Check } from "./validate.js";

export interface LineRange {
  path: string;
  startLine: number;
  endLine: number;
}

export const isChecked = (activity: CodeActivity): activity is CheckedActivity => (CHECKED_ACTIVITY_KINDS as readonly string[]).includes(activity.kind);

const lineOf = (cited: Citation, line: number): LineRange => ({ path: cited.path, startLine: line, endLine: line });
const linesOf = (code: QuestionCode): LineRange => ({ path: code.path, startLine: code.startLine, endLine: code.startLine + code.text.split("\n").length - 1 });

/** Every place in the code that an activity points at. */
function citationsOf(activity: CodeActivity): Citation[] {
  switch (activity.kind) {
    case "read": case "arrange": case "try": return [activity.citation];
    case "question": return activity.question.citations;
    case "trace": return [...activity.steps.map((step) => step.citation), activity.end.citation];
    case "wire": return [...activity.given, ...activity.missing].map((edge) => edge.citation);
    case "impact": return [activity.citation, ...activity.candidates.flatMap(({ use }) => use ?? [])];
    case "explain": return activity.points.flatMap((point) => point.citation ?? []);
    case "cards": return activity.cards.flatMap((card) => card.citation ?? []);
    case "account": return activity.citation ? [activity.citation] : [];
    case "change": return [];
  }
}

/** Lines the learner has seen once an activity is done, its answer included. */
export const shows = (activity: CodeActivity): LineRange[] => [...(activity.kind === "question" && activity.question.code ? [linesOf(activity.question.code)] : []), ...citationsOf(activity)];

/** What people wrote that an activity shows, its answer included. */
function quotesIn(activity: CodeActivity): string[] {
  const those = (grounds: readonly Grounds[]) => grounds.flatMap(({ quote }) => quote ? [quote.text] : []);
  switch (activity.kind) {
    case "account": return activity.quotes.map((quote) => quote.text);
    case "question": return (activity.question.quotes ?? []).map((quote) => quote.text);
    case "explain": return those(activity.points);
    case "cards": return those(activity.cards);
    default: return [];
  }
}

/**
 * Lines that hold the answer to an activity. Empty for reading, and for saying
 * something back, which is about what was read: its code is covered instead.
 */
export function restsOn(activity: CodeActivity): LineRange[] {
  switch (activity.kind) {
    case "question": return activity.question.citations;
    case "trace": return activity.steps.map((step) => lineOf(step.citation, step.line));
    case "arrange": case "try": return [activity.citation];
    case "wire": return activity.missing.map((edge) => edge.citation);
    case "impact": return activity.candidates.flatMap(({ use }) => use ?? []);
    default: return [];
  }
}

/** Lines two ranges have in common. */
const shared = (a: LineRange, b: LineRange) => a.path === b.path ? Math.max(0, Math.min(a.endLine, b.endLine) - Math.max(a.startLine, b.startLine) + 1) : 0;
export const overlaps = (a: LineRange, b: LineRange) => shared(a, b) > 0;

/** The pairs of a matching question, solved. */
function pairs({ items = [], choices = [], correctMatches = [] }: QuestionActivity["question"]["question"]): Array<{ item: string; label: string }> {
  return items.map((item, at) => ({ item, label: choices.find((choice) => choice.id === correctMatches[at])?.label ?? "" }));
}

/** Sentences an activity puts on the screen, before or after it is answered. */
function said(activity: CodeActivity): string[] {
  switch (activity.kind) {
    case "read": return [activity.title, activity.why];
    case "question": return [activity.question.question.prompt, activity.question.question.explanation ?? "", ...pairs(activity.question.question).map(({ item, label }) => `${label}: ${item}`)];
    case "trace": return [activity.prompt, ...activity.steps.map((step) => step.explanation), activity.end.note];
    case "arrange": return [activity.prompt, activity.explanation];
    case "impact": return [activity.prompt, activity.explanation, ...activity.candidates.map(({ path, about }) => about && `${path}: ${about}`)];
    case "wire": return activity.nodes.map(({ path, about }) => about && `${path}: ${about}`);
    case "try": case "change": return [];
    case "explain": return [activity.prompt, ...activity.points.map((point) => point.text)];
    case "cards": return activity.cards.map((card) => `${card.front}: ${card.back}`);
    case "account": return [activity.title, activity.text];
  }
}

/** Groups of names that would be an answer if one sentence held a whole group. */
function answers(activity: CodeActivity): string[][] {
  switch (activity.kind) {
    case "question": {
      const { kind, correctAnswer, choices, explanation } = activity.question.question;
      if (kind === "matching") return pairs(activity.question.question).map(({ item, label }) => [bare(label), ...(spans(item).length ? spans(item) : [item])]);
      const right = kind === "multiple_choice" ? bare(choices?.find((choice) => choice.id === correctAnswer)?.label ?? "") : "";
      if (right && activity.question.kind === "why") return [[right]];
      if (!right || !/^[\w$./@-]{3,}$/.test(right)) return [];
      // A file on its own says nothing: what gives it away is seeing it together with the name that was asked for.
      const wanted = activity.question.kind === "locate" ? spans(explanation ?? "").find((name) => name !== right) : undefined;
      return [[right, ...(wanted ? [wanted.split(".").at(-1)!] : [])]];
    }
    case "trace": return activity.steps.map((step) => [bare(step.choices.find((choice) => choice.id === step.answer)?.label ?? "")]);
    case "impact": return activity.candidates.flatMap(({ path, use }) => use ? [[path]] : []);
    case "wire": return activity.missing.map((edge) => [edge.from, edge.to].map((id) => activity.nodes.find((node) => node.id === id)?.label ?? ""));
    default: return [];
  }
}

/** A label without the marks that set it as code. */
const bare = (label: string) => label.replace(/`/g, "");
const spans = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

const patterns = new Map<string, RegExp>();
/** Whether a sentence holds a name or a path as a whole. */
function mentions(sentence: string, name: string): boolean {
  if (!name || !sentence.includes(name)) return false;
  let pattern = patterns.get(name);
  if (!pattern) {
    if (patterns.size > 5000) patterns.clear();
    patterns.set(name, pattern = new RegExp(`(?<![\\w$/-]|\\w\\.)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$/-]|\\.\\w)`));
  }
  return pattern.test(sentence);
}

const plainly = (written: string) => written.toLowerCase().replace(/\s+/g, " ").trim();
/** Whether two quotes are the same words, or one is cut from the other. */
function sameWords(a: string, b: string): boolean {
  const [short, long] = [plainly(a), plainly(b)].sort((one, other) => one.length - other.length) as [string, string];
  return short.length < 12 ? short === long : long.includes(short);
}

/** Whether something done earlier already showed or told the answer to an activity. */
export function givesAway(earlier: readonly CodeActivity[], activity: CodeActivity): boolean {
  const lines = restsOn(activity);
  const names = answers(activity);
  const written = activity.kind === "question" ? quotesIn(activity) : [];
  // The order of statements shows in two lines that follow each other. One line on its own says nothing about it.
  const least = activity.kind === "arrange" ? 2 : 1;
  return earlier.some((one) => shows(one).some((range) => lines.some((line) => shared(range, line) >= least))
    || (names.length > 0 && said(one).some((sentence) => names.some((group) => group.every((name) => mentions(sentence, name)))))
    || (written.length > 0 && quotesIn(one).some((quote) => written.some((wanted) => sameWords(quote, wanted)))));
}

/** A reason as something the learner reads before the lesson begins, to hold against what the lesson asks. */
export const asAccount = ({ text, basis, quotes }: CourseReason): AccountActivity => ({ id: "reason", kind: "account", title: "", text, basis, quotes, citation: null, change: null });

/** How long an activity takes someone who reads carefully, in minutes. */
export function minutesFor(activity: CodeActivity): number {
  const lines = (cited: LineRange) => (cited.endLine - cited.startLine + 1) / 15;
  switch (activity.kind) {
    case "read": return 0.7 + lines(activity.citation);
    case "question": return activity.question.code ? 1.7 : 1;
    case "trace": return 0.5 + activity.steps.reduce((sum, step) => sum + 0.4 + lines(step.citation) / 2, 0);
    case "arrange": return 1 + lines(activity.citation) / 1.5;
    case "wire": return 1.8;
    case "impact": return 1.3;
    case "try": return 2.5 + lines(activity.citation);
    case "explain": return 2.5;
    case "cards": return 0.2 * activity.cards.length;
    case "account": return 0.5 + [activity.text, ...activity.quotes.map((quote) => quote.text)].join(" ").split(/\s+/).length / 180 + 0.15 * (activity.people?.length ?? 0) + (activity.citation ? lines(activity.citation) : 0);
    case "change": return 5;
  }
}

/** How long the lessons of some units take, in words: "25 minutes" for one of them, "about 2 hours" for a whole course. */
export function studyTime(...units: readonly CourseUnit[]): string {
  const minutes = units.flatMap((unit) => unit.lessons).reduce((sum, lesson) => sum + lesson.minutes, 0);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const halves = Math.round(minutes / 30) / 2;
  return halves === 1 ? "about an hour" : `about ${halves % 1 ? `${Math.floor(halves)} and a half` : halves} hours`;
}

export function courseLessons(course: CodebaseCourse): Array<{ unit: CourseUnit; lesson: CourseLesson }> {
  return course.units.flatMap((unit) => unit.lessons.map((lesson) => ({ unit, lesson })));
}

/** Everything a unit can ask, lessons first, then its checkpoint. */
export function unitActivities(unit: CourseUnit): CodeActivity[] {
  return [...unit.lessons.flatMap((lesson) => lesson.activities), ...unit.checkpoint.flatMap((set) => set.activities)];
}

/** Where a tour stop is read, for links that were made to the stop itself. */
export function lessonOfStop(course: CodebaseCourse, stopId: string): { unit: CourseUnit; lesson: CourseLesson; activity: string } | null {
  for (const { unit, lesson } of courseLessons(course)) {
    const found = lesson.activities.find((activity) => activity.kind === "read" && activity.stopId === stopId);
    if (found) return { unit, lesson, activity: found.id };
  }
  return null;
}

/** The stops that a lesson reads, in the order of the course. The tour has more of them than the lessons have room for. */
export function stopsTaught(course: CodebaseCourse, tour: Pick<CodebaseTour, "stops">): TourStop[] {
  const stops = new Map(tour.stops.map((stop) => [stop.id, stop]));
  const read = new Set(courseLessons(course).flatMap(({ lesson }) => lesson.activities.flatMap((activity) => activity.kind === "read" ? activity.stopId ?? [] : [])));
  return [...read].flatMap((id) => stops.get(id) ?? []);
}

/** Credit from 0 to 1 for picking some of a set: what was found, less what was picked wrongly. */
export function pickCredit(picked: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let found = 0;
  let wrong = 0;
  for (const one of picked) { if (right.has(one)) found += 1; else wrong += 1; }
  return right.size ? Math.max(0, found - wrong) / right.size : 0;
}

/** Blocks with the same text can stand in for one another. */
export function gradeArrange(activity: ArrangeActivity, order: readonly string[]): number {
  const texts = new Map(activity.blocks.map((block) => [block.id, block.text]));
  return order.length === activity.order.length && activity.order.every((id, at) => texts.get(id) === texts.get(order[at]!)) ? 1 : 0;
}

export function gradeImpact(activity: ImpactActivity, paths: readonly string[]): number {
  return pickCredit(new Set(paths), new Set(activity.candidates.flatMap(({ path, use }) => use ? [path] : [])));
}

export const arrowKey = ({ from, to }: { from: string; to: string }) => `${from}>${to}`;

/** Only the arrows the learner drew count; the ones already there are not theirs. */
export function gradeWire(activity: WireActivity, arrows: ReadonlyArray<{ from: string; to: string }>): number {
  const given = new Set(activity.given.map(arrowKey));
  return pickCredit(new Set(arrows.map(arrowKey).filter((key) => !given.has(key))), new Set(activity.missing.map(arrowKey)));
}

const isId: Check = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const isLanguage: Check = (value) => typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);
const isDirectory: Check = (value) => value === "." || isSafeRepoPath(value);
const symbol = text(200);
const line = integer(1);
const code = prose(20_000);
const written = prose(8000);
const about = prose(1000);
const isValue: Check = (value) => {
  try { return JSON.stringify(value).length <= 2000; } catch { return false; }
};
const excerpt = shape({ path: isSafeRepoPath, startLine: line, language: nullable(isLanguage), text: code });
const quote = shape({ text: words(400), title: text(300), url: nullable(isWebAddress), date: nullable(isTimestamp) });
const person = shape({
  id: text(200), name: text(200), handle: nullable(text(200)), url: nullable(isWebAddress), kind: oneOf(["person", "agent", "bot"]), roles: list(oneOf(STORY_ROLES), 6), areas: list(isDirectory, 4),
  since: nullable(isTimestamp), latest: nullable(isTimestamp),
});
const byPull = shape({ pull: integer(1) });
const byCommit = shape({ commit: isCommitId });
const edge = shape({ from: isId, to: isId, citation });
const choice = shape({ id: isId, label: text(200) });

const ACTIVITY: Readonly<Record<CodeActivity["kind"], Check>> = {
  read: shape({ id: isId, kind: oneOf(["read"]), stopId: nullable(isId), title: text(300), why: prose(2000), symbols: list(symbol, 40), citation }),
  // The question itself is checked with the bank's own validator.
  question: shape({ id: isId, kind: oneOf(["question"]), question: (value) => typeof value === "object" && value !== null }),
  trace: shape({
    id: isId, kind: oneOf(["trace"]), prompt: text(1000), end: shape({ symbol, note: prose(1000), citation }),
    steps: list(shape({ symbol, code: excerpt, line, choices: list(choice, 6, 2), answer: isId, explanation: prose(2000), citation }), 8, 1),
  }),
  arrange: shape({
    id: isId, kind: oneOf(["arrange"]), prompt: text(1000), symbol, language: nullable(isLanguage), head: code, tail: code,
    blocks: list(shape({ id: isId, text: code }), 12, 3), order: list(isId, 12, 3), explanation: written, citation,
  }),
  wire: shape({ id: isId, kind: oneOf(["wire"]), prompt: text(1000), nodes: list(shape({ id: isId, label: text(400), path: isDirectory, about }), 8, 3), given: list(edge, 20), missing: list(edge, 6, 1) }),
  impact: shape({
    id: isId, kind: oneOf(["impact"]), prompt: text(1000), symbol, candidates: list(shape({ path: isSafeRepoPath, about, use: nullable(citation) }), 10, 3), others: integer(),
    hint: text(400), explanation: written, citation,
  }),
  try: shape({
    id: isId, kind: oneOf(["try"]), prompt: text(1000), symbol, language: oneOf(["javascript", "typescript"]), helpers: code, source: code, entrypoint: (value) => typeof value === "string" && /^[A-Za-z_$][\w$]{0,199}$/.test(value),
    cases: list(shape({ id: isId, args: list(isValue, 12) }), 12, 1), broken: list(shape({ source: code, operator: oneOf(MUTATION_OPERATORS) }), 6), citation,
  }),
  explain: shape({ id: isId, kind: oneOf(["explain"]), prompt: text(1000), points: list(shape({ text: text(1000), citation: nullable(citation) }, { quote }), 12, 1) }),
  cards: shape({ id: isId, kind: oneOf(["cards"]), title: text(300), cards: list(shape({ id: isId, front: text(300), back: text(1000), citation: nullable(citation) }, { quote }), 20, 1) }),
  account: shape({
    id: isId, kind: oneOf(["account"]), title: text(300), text: prose(4000), basis: oneOf(STORY_BASES), quotes: list(quote, 6), citation: nullable(citation), change: nullable((value) => byPull(value) || byCommit(value)),
  }, { people: list(person, 12, 1) }),
  change: shape({ id: isId, kind: oneOf(["change"]), change: nullable(shape({ from: nullable(isCommitId), to: isCommitId, title: text(400), files: list(shape({ path: isSafeRepoPath, about: prose(400), touched: (value) => typeof value === "boolean" }), 20, 2) })) }),
};
const activity: Check = (value) => {
  const kind = (value as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" && Object.hasOwn(ACTIVITY, kind) && ACTIVITY[kind as CodeActivity["kind"]](value);
};
const checked: Check = (value) => activity(value) && isChecked(value as CodeActivity);

const course = shape({
  schemaVersion: (value) => value === COURSE_SCHEMA_VERSION,
  repo: shape({ owner: nullable(text(200)), name: text(200), sha: isCommitId }),
  seed: text(200), title: text(300), promise: text(1000),
  units: list(shape({
    id: isId, kind: oneOf(COURSE_UNIT_KINDS), title: text(300), outcome: text(1000), modules: list(isDirectory, 200),
    lessons: list(shape({ id: isId, title: text(300), aim: text(1000), minutes: integer(1, 60), activities: list(activity, 12, 1) }, {
      brief: text(1000), reason: shape({ text: words(1000), basis: oneOf(["stated", "linked"]), quotes: list(quote, 4, 1) }, { moment: text(300) }),
    }), 12, 1),
    checkpoint: list(shape({ id: isId, activities: list(checked, 12, SMALLEST_SET) }, { brief: text(1000) }), 8, 1),
  }, { film: list(isId, 64, 1) }), 12),
});

const isGrounded = ({ citation: cited, quote: written }: Grounds) => cited !== null || written !== undefined;

/** Answer keys must name what is on the screen, and statements must rest on something. */
function keyResolves(one: CodeActivity): boolean {
  switch (one.kind) {
    case "trace": return one.steps.every((step) => {
      const right = step.choices.find((option) => option.id === step.answer);
      return right !== undefined && new Set(step.choices.map((option) => option.label)).size === step.choices.length && step.code.text.includes(GAP)
        && !new RegExp(`(?<![\\w$])${bare(right.label).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`).test(step.code.text);
    });
    case "arrange": return one.blocks.length === one.order.length && new Set(one.order).size === one.order.length && one.order.every((id) => one.blocks.some((block) => block.id === id));
    case "wire": {
      const nodes = new Set(one.nodes.map((node) => node.id));
      const arrows = [...one.given, ...one.missing];
      return nodes.size === one.nodes.length && new Set(arrows.map(arrowKey)).size === arrows.length && arrows.every((arrow) => nodes.has(arrow.from) && nodes.has(arrow.to) && arrow.from !== arrow.to);
    }
    case "impact": return new Set(one.candidates.map(({ path }) => path)).size === one.candidates.length && one.candidates.some(({ use }) => use) && one.candidates.some(({ use }) => !use)
      && one.candidates.every(({ path, use }) => !use || use.path === path);
    case "explain": return one.points.every(isGrounded);
    case "cards": return one.cards.every(isGrounded);
    case "account": return one.text.trim() !== "" && (one.basis === "inferred" || one.quotes.length > 0);
    default: return true;
  }
}

/** Whether a value is a well-formed course whose answer keys resolve. `courseProblems` goes further and reads the code. */
export function validateCodebaseCourse(value: unknown): value is CodebaseCourse {
  if (!course(value)) return false;
  const { units, repo, seed } = value as CodebaseCourse;
  const all = units.flatMap(unitActivities);
  const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;
  const questions = all.flatMap((one) => one.kind === "question" ? [one] : []);
  return unique(units.map((unit) => unit.id)) && unique(units.flatMap((unit) => unit.lessons.map((lesson) => lesson.id))) && unique(all.map((one) => one.id))
    && all.every((one) => keyResolves(one) && [...shows(one), ...restsOn(one)].every((range) => range.startLine <= range.endLine))
    && questions.every((one) => one.id === one.question.id)
    && validateQuestionBank({ schemaVersion: 1, repo, seed, questions: questions.map((one) => one.question) });
}

/**
 * What is wrong with a course, held against the code it teaches; empty when
 * nothing is. Files without text at hand are checked by path and length only.
 */
export function courseProblems(built: CodebaseCourse, index: CodebaseIndex, files: FileTexts): string[] {
  const problems: string[] = [];
  if (!validateCodebaseCourse(built)) return ["The course is not well formed."];
  const lines = new Map(index.files.map((file) => [file.path, file.lines]));
  const texts = new Map<string, string[] | null>();
  const read = (path: string) => { if (!texts.has(path)) { const found = files.get(path); texts.set(path, found === undefined ? null : splitLines(found)); } return texts.get(path)!; };
  const used = new Set<string>();
  for (const unit of built.units) {
    for (const one of unitActivities(unit)) {
      if (used.has(one.id)) problems.push(`${one.id} is used twice.`);
      used.add(one.id);
      for (const cited of citationsOf(one)) {
        const held = lines.get(cited.path);
        const code = read(cited.path);
        if (cited.sha !== index.repo.sha || held === undefined || cited.endLine > held) problems.push(`${one.id} cites lines that are not there: ${cited.path}:${cited.startLine}-${cited.endLine}.`);
        else if (code && shortHash(code.slice(cited.startLine - 1, cited.endLine).join("\n")) !== cited.excerptHash) problems.push(`${one.id} cites ${cited.path}:${cited.startLine}-${cited.endLine}, which reads differently.`);
      }
    }
    for (const lesson of unit.lessons) {
      if (lesson.activities.every((one) => one.kind === "read" || one.kind === "account")) problems.push(`${lesson.id} has nothing to do.`);
      const told = lesson.reason ? [asAccount(lesson.reason)] : [];
      lesson.activities.forEach((one, at) => { if (givesAway([...told, ...lesson.activities.slice(0, at)], one)) problems.push(`${lesson.id} shows the answer to ${one.id} before asking it.`); });
    }
  }
  return problems;
}
