/**
 * What a course takes from the record of its repository: whole units made
 * elsewhere, and the reasons behind the code its lessons are about. Both can be
 * added to a finished course and replaced later. Neither touches the lessons,
 * activities or checkpoints the course already has, so a learner's progress
 * stays as it is.
 */
import { asAccount, givesAway, validateCodebaseCourse } from "./course-check.js";
import type { CodeActivity, CodebaseCourse, CourseLesson, CourseReason, CourseUnit, PlacedUnit } from "./course-types.js";
import type { CodebaseStory, StoryQuote, StoryReason } from "./story-types.js";
import type { QuestionQuote } from "./types.js";

/** What a course can promise whose units are all about the story. Before any is in, that is nothing. */
const storyPromise = (units: readonly CourseUnit[]) => units.length && units.every(({ kind }) => kind === "story") ? `When you finish, you can ${units.map(({ outcome }) => outcome).join(". You can also ")}. ` : "";

/**
 * Put units made elsewhere in their places. One that is not well formed, or
 * that uses an id the course already has, is left out: `courseProblems` says
 * what else is wrong with the ones that are in.
 */
export function withUnits(course: CodebaseCourse, placed: readonly PlacedUnit[]): CodebaseCourse {
  const replaced = new Set(placed.map(({ unit }) => unit.id));
  let units = course.units.filter((unit) => unit.kind !== "story" || !replaced.has(unit.id));
  const fits: PlacedUnit[] = [];
  for (const one of placed) if (validateCodebaseCourse({ ...course, units: [...units, ...fits.map(({ unit }) => unit), one.unit] })) fits.push(one);
  const at = (place: PlacedUnit["place"]) => fits.filter((one) => one.place === place).map(({ unit }) => unit);
  // The unit about making a change stays the last, also in a course that has no other.
  const last = units.at(-1)?.kind === "change" ? units.length - 1 : units.length;
  const first = Math.min(1, last);
  units = [...units.slice(0, first), ...at("after-first"), ...units.slice(first, last), ...at("before-last"), ...units.slice(last)];
  // Where there is too little code to ask about, the course says so, and first what it can do all the same.
  return { ...course, promise: storyPromise(units) + course.promise.slice(storyPromise(course.units).length), units };
}

/** How much a lesson dwells on each file: the code it is about counts in full, a line it mentions a little. */
function filesOf(activities: readonly CodeActivity[]): Map<string, number> {
  const weights = new Map<string, number>();
  const add = (path: string | undefined, weight: number) => { if (path) weights.set(path, Math.max(weights.get(path) ?? 0, weight)); };
  for (const one of activities) switch (one.kind) {
    case "read": case "arrange": case "try": add(one.citation.path, 1); break;
    case "trace": for (const step of one.steps) add(step.citation.path, 0.7); break;
    case "impact": add(one.citation.path, 0.5); break;
    case "question": add(one.question.code?.path ?? one.question.citations[0]?.path, 0.4); break;
    default: break;
  }
  return weights;
}

interface Recorded {
  /** What it belongs to; one lesson uses it, no other. */
  from: string;
  reason: CourseReason;
  /** Files it changed. */
  paths: readonly string[];
  /** Modules it changed most, the one it changed most first. */
  modules: readonly string[];
  date: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "In March 2024", the same wherever it is worked out. */
function monthOf(date: string): string {
  const at = new Date(date);
  return `In ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** Reasons that someone wrote down, or that a change points at. What was only guessed stays with the story. */
function reasonsOf(story: CodebaseStory): Recorded[] {
  const sources = new Map(story.sources.map((source) => [source.id, source]));
  const written = (reasons: readonly StoryReason[], title: string, date: string, problem: StoryQuote | null): CourseReason | undefined => {
    for (const { basis, text, quotes } of reasons) {
      if (basis === "inferred") continue;
      const words = quotes.filter((quote) => sources.has(quote.source));
      if (!words.length) continue;
      // The trouble comes before what was done about it.
      const said = problem && sources.has(problem.source) && !words.some((quote) => quote.text === problem.text) ? [problem, ...words] : words;
      return {
        // The story says what "it" did, under a title of its own.
        text: `${monthOf(date)}: “${title}”. ${text}`, basis,
        quotes: said.slice(0, 4).map(({ source, ...words }): QuestionQuote => { const { title: name, url, date: written } = sources.get(source)!; return { ...words, title: name, url, date: written }; }),
      };
    }
    return undefined;
  };
  return [
    ...story.moments.map(({ id, title, problem, reasons, paths, modules, date }) => { const reason = written(reasons, title, date, problem); return { from: id, reason: reason && { ...reason, moment: id }, paths, modules, date }; }),
    ...story.threads.map(({ id, title, reasons, modules, to }) => ({ from: id, reason: written(reasons, title, to, null), paths: [], modules, date: to })),
  ].flatMap(({ reason, ...rest }) => reason ? [{ reason, ...rest }] : []);
}

/** Units whose lessons are about some code in particular. */
const ABOUT_CODE: ReadonlySet<CourseUnit["kind"]> = new Set(["path", "part", "change"]);
/** How much of a lesson a change must have been about to belong with it: one of its two main files is enough. */
const ENOUGH = 0.4;

/** The innermost of these modules that holds a file. */
const moduleOf = (path: string, modules: readonly string[]): string | undefined =>
  modules.filter((module) => module === "." || path.startsWith(`${module}/`)).sort((a, b) => b.length - a.length)[0];

/** How well a change and a lesson belong together, from 0 to 1. One that only passed through the code explains nothing about it. */
function closeness(unit: CourseUnit, position: number, files: ReadonlyMap<string, number>, { paths, modules }: Recorded): number {
  if (unit.kind === "part" && modules[0] !== undefined && modules[0] !== unit.modules[0]) return 0;
  const isAbout = (path: string) => paths.includes(path) && (!modules.length || moduleOf(path, modules) === modules[0]);
  const all = [...files.values()].reduce((sum, weight) => sum + weight, 0);
  const share = all ? [...files].reduce((sum, [path, weight]) => sum + (isAbout(path) ? weight : 0), 0) / all : 0;
  // A lesson about several files of a part introduces the whole of it, and so does what is known about all of it.
  return Math.max(share, unit.kind === "part" && position === 0 && files.size > 1 && modules[0] === unit.modules[0] ? ENOUGH : 0);
}

/** Say with a lesson what is on record about its code: a change, and why it was made. */
export function withReasons(course: CodebaseCourse, story: CodebaseStory): CodebaseCourse {
  const recorded = reasonsOf(story);
  const lessons = course.units.flatMap((unit) => ABOUT_CODE.has(unit.kind) ? unit.lessons.map((lesson, position) => ({ unit, lesson, position, files: filesOf(lesson.activities) })) : []);
  const pairs = lessons.flatMap(({ unit, lesson, position, files }) => recorded.flatMap((one) => {
    const near = closeness(unit, position, files, one);
    return near >= ENOUGH ? [{ lesson, one, near }] : [];
  })).sort((a, b) => b.near - a.near || b.one.date.localeCompare(a.one.date) || a.one.from.localeCompare(b.one.from));
  const given = new Map<CourseLesson, CourseReason>();
  const used = new Set<string>();
  for (const { lesson, one } of pairs) {
    if (given.has(lesson) || used.has(one.from) || lesson.activities.some((activity) => givesAway([asAccount(one.reason)], activity))) continue;
    given.set(lesson, one.reason);
    used.add(one.from);
  }
  const explained = (lesson: CourseLesson): CourseLesson => {
    const { reason: _before, ...rest } = lesson;
    const reason = given.get(lesson);
    return reason ? { ...rest, reason } : rest;
  };
  return { ...course, units: course.units.map((unit): CourseUnit => unit.kind === "story" ? unit : { ...unit, lessons: unit.lessons.map(explained) }) };
}
