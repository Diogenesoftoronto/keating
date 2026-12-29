/**
 * What a course takes from the record of its repository: whole units made
 * elsewhere, and the reasons behind the code its lessons are about. Both can be
 * added to a finished course and replaced later. Neither touches the lessons,
 * activities or checkpoints the course already has, so a learner's progress
 * stays as it is.
 */
import { asAccount, givesAway, validateCodebaseCourse } from "./course-check.js";
import type { CodeActivity, CodebaseCourse, CourseLesson, CourseReason, CourseUnit, PlacedUnit } from "./course-types.js";
import type { CodebaseStory, StoryReason } from "./story-types.js";
import type { QuestionQuote } from "./types.js";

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
  return { ...course, units };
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
  /** Files it is about, most important first. */
  paths: readonly string[];
  modules: readonly string[];
  date: string;
}

/** Reasons that someone wrote down, or that a change points at. What was only guessed stays with the story. */
function reasonsOf(story: CodebaseStory): Recorded[] {
  const sources = new Map(story.sources.map((source) => [source.id, source]));
  const written = (reasons: readonly StoryReason[]): CourseReason | undefined => {
    for (const { basis, text, quotes } of reasons) {
      if (basis === "inferred") continue;
      const words = quotes.flatMap(({ text: said, source: id }): QuestionQuote[] => { const source = sources.get(id); return source ? [{ text: said, title: source.title, url: source.url, date: source.date }] : []; }).slice(0, 4);
      if (words.length) return { text, basis, quotes: words };
    }
    return undefined;
  };
  return [
    ...story.moments.map(({ id, reasons, paths, modules, date }) => ({ from: id, reason: written(reasons), paths, modules, date })),
    ...story.threads.map(({ id, reasons, modules, to }) => ({ from: id, reason: written(reasons), paths: [], modules, date: to })),
  ].flatMap(({ reason, ...rest }) => reason ? [{ reason, ...rest }] : []);
}

/** The least two things must have in common for one to explain the other. */
const NEAR = 0.4;

/** Say with a lesson why its code is the way it is, where the record of the repository tells. */
export function withReasons(course: CodebaseCourse, story: CodebaseStory): CodebaseCourse {
  const recorded = reasonsOf(story);
  const lessons = course.units.flatMap((unit) => unit.kind === "story" ? [] : unit.lessons.map((lesson, position) => ({ unit, lesson, position, files: filesOf(lesson.activities) })));
  const pairs = lessons.flatMap(({ unit, lesson, position, files }) => recorded.flatMap((one) => {
    const direct = Math.max(0, ...one.paths.map((path, at) => (files.get(path) ?? 0) * (1 - at / 24)));
    // What is known about a whole part belongs where the part is introduced.
    const around = unit.kind === "part" && position === 0 && one.modules[0] === unit.modules[0] ? NEAR : 0;
    const near = Math.max(direct, around);
    return near >= NEAR ? [{ lesson, one, near }] : [];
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
