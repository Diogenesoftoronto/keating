/** Turns a commit that really happened into something to predict: which files would it touch, and why? */
import { listed } from "./course-activities.js";
import { pickCredit } from "./course-check.js";
import type { CodebaseCourse, CourseChange } from "./course-types.js";
import { shortHash } from "./hash.js";
import type { RepoChange, RepoCommit, RepoDiffFile } from "./source.js";
import type { RepositoryHistory } from "./story-types.js";
import { plainLine } from "./story/text.js";
import type { CodebaseIndex, IndexedFile } from "./types.js";

/** Commits that say little about how the code works, told by their subject line. */
const ROUTINE = /^(?:merge\b|bump\b|release\b|revert\b|prepare\b|publish\b|v?\d+\.\d+|(?:chore|docs?|ci|build|style|tests?|deps|release)\b\s*[(:!\]]|\[(?:chore|docs?|ci|deps)\]|(?:update|upgrade|add|fix)\s+(?:the\s+)?(?:dependenc|changelog|readme|docs?\b|typos?\b|contributors?\b|translations?\b))/i;

/** Words about the words around the code, wherever they stand in the subject. */
const WORDING = /\b(?:(?:to|in|of|from|the|for)\s+(?:the\s+)?(?:docs?|documentation|readme|comments?|changelog)|typos?|whitespace|formatting)\b(?!\s+(?:lines?|blocks?|tokens?|nodes?|strings?))/i;

/** Whether a commit is worth a learner's guess: its subject says what it is about, and it is not housekeeping. */
export const worthPredicting = (subject: string): boolean => !ROUTINE.test(subject.trim()) && !WORDING.test(subject) && subject.trim().split(/\s+/).length >= 3;

/** What a file is for, to reason from: its opening comment, or the names it defines that are used most. */
function aboutFile({ summary, symbols }: IndexedFile): string {
  if (summary && summary.length >= 12 && !/^[:@\\]/.test(summary)) return /[.!?…]$/.test(summary) ? summary : `${summary}.`;
  // "default" is what the index calls an export without a name: it says nothing about the file.
  const names = symbols.filter((symbol) => !symbol.parent && symbol.name.length >= 4 && symbol.name !== "default" && !["constant", "variable", "module", "heading"].includes(symbol.kind)).sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0) || Number(b.exported) - Number(a.exported));
  const defined = [...new Set(names.map((symbol) => symbol.name))].slice(0, 3);
  return defined.length ? `Defines ${listed(defined.map((name) => `\`${name}\``))}.` : "";
}

/** Whether a title names a file: `rank.ts`, or the way people write it for short, as in "rank: newest first" and "[`rank`] newest first". */
function isNamed(title: string, path: string): boolean {
  const base = path.split("/").pop()!;
  const stem = base.replace(/\.\w+$/, "").replace(/[^\w]/g, "\\$&");
  return title.includes(base) || (stem.length > 0 && new RegExp(`(?:^|[\\s\`'"(\\[/])${stem}(?:[\`'"\\])/]|\\s*:)`, "i").test(title));
}

/** Files a change can touch and still be held in mind. */
const MOST_TOUCHED = 4;
const MOST_LINES = 160;
const FEWEST_OTHERS = 2;
/** Files with code, tests included, that a repository must have for any of its changes to be a question. */
export const FEWEST_FILES = 1 + FEWEST_OTHERS;
const CHOICES = 7;

/** What has to be known of a change to ask about it. */
export type ChangeFacts = Pick<RepoChange, "from" | "to" | "title" | "incomplete"> & { files: ReadonlyArray<Pick<RepoDiffFile, "path" | "additions" | "deletions">> };

/**
 * A commit as a question: its title, the files with code that it touched, and
 * others close to them that it might have. Null when it is too big, changes no
 * program code that this index holds, or leaves nothing to choose from.
 */
export function courseChange(index: CodebaseIndex, change: ChangeFacts, seed = "keating"): CourseChange | null {
  const { files } = index;
  const at = new Map(files.map((file, position) => [file.path, position]));
  const isCode = (file: IndexedFile | undefined): file is IndexedFile => file?.category === "source" || file?.category === "test";
  const touched = change.files.flatMap((file) => { const position = at.get(file.path); return position !== undefined && isCode(files[position]) ? [position] : []; });
  const lines = change.files.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (change.incomplete || lines > MOST_LINES || !touched.length || touched.length > MOST_TOUCHED || !touched.some((one) => files[one]!.category === "source")) return null;
  // A title that spells out the files asks nothing.
  if (touched.every((one) => files[one]!.category !== "source" || isNamed(change.title, files[one]!.path))) return null;
  const mine = new Set(touched);
  const modules = new Set(touched.map((one) => files[one]!.module));
  const linked = new Set(touched.flatMap((one) => files[one]!.imports.map((edge) => edge.to)));
  const nearness = (file: IndexedFile, position: number) => linked.has(position) || file.imports.some((edge) => mine.has(edge.to)) ? 0 : modules.has(file.module) ? 1 : 2;
  const others = files
    .map((file, position) => ({ file, position, near: nearness(file, position), order: shortHash(`${seed}${change.to}${file.path}`) }))
    .filter(({ file, position }) => isCode(file) && !mine.has(position))
    .sort((a, b) => a.near - b.near || (a.order < b.order ? -1 : 1))
    .slice(0, CHOICES - touched.length)
    .map(({ position }) => position);
  if (others.length < FEWEST_OTHERS) return null;
  return {
    from: change.from, to: change.to, title: change.title,
    files: [...touched, ...others].sort((a, b) => a - b).map((position) => ({ path: files[position]!.path, about: aboutFile(files[position]!), touched: mine.has(position) })),
  };
}

/** Where commits come from. A `RepoSource` that has both methods fits. */
export interface ChangeSource<C extends ChangeFacts> {
  /** Newest first. */
  listCommits(limit: number, signal?: AbortSignal): Promise<RepoCommit[]>;
  readChange(wanted: { commit: string }, signal?: AbortSignal): Promise<C>;
}

/** Subjects to look through for a commit worth a guess. */
const LOOKED_THROUGH = 60;
/** Commits opened before giving up. Each costs one of the sixty questions that GitHub answers a visitor in an hour. */
const OPENED = 6;

/** The latest small commit that changed code of this index, with the question it makes; undefined when there is none among the recent ones. */
export async function findCourseChange<C extends ChangeFacts>(index: CodebaseIndex, source: ChangeSource<C>, { seed, signal }: { seed?: string; signal?: AbortSignal } = {}): Promise<{ change: C; question: CourseChange } | undefined> {
  const commits = await source.listCommits(LOOKED_THROUGH, signal);
  for (const commit of commits.filter(({ subject }) => worthPredicting(subject)).slice(0, OPENED)) {
    const change = await source.readChange({ commit: commit.sha }, signal);
    const question = courseChange(index, change, seed);
    if (question) return { change, question };
  }
  return undefined;
}

/**
 * The same out of a history that was read already, which costs nothing. So it
 * looks as far back as that goes. Undefined where the history does not say
 * which files its commits changed.
 */
export function pastCourseChange(index: CodebaseIndex, { commits }: Pick<RepositoryHistory, "commits">, seed?: string): CourseChange | undefined {
  // The commit before is the next one in the list only where no branch came in between.
  const isLine = commits.every(({ parents }) => parents < 2);
  for (const [at, { sha, message, parents, files }] of commits.entries()) {
    const title = plainLine(message.split("\n")[0]!);
    if (!files || parents > 1 || !worthPredicting(title)) continue;
    const question = courseChange(index, { from: isLine && parents === 1 ? commits[at + 1]?.sha ?? null : null, to: sha, title, files }, seed);
    if (question) return question;
  }
  return undefined;
}

/** The same course with this change where `buildCourse`, which knows of none, left the place open. */
export function withChange(course: CodebaseCourse, change: CourseChange): CodebaseCourse {
  return {
    ...course,
    units: course.units.map((unit) => ({ ...unit, lessons: unit.lessons.map((lesson) => ({ ...lesson, activities: lesson.activities.map((one) => one.kind === "change" && !one.change ? { ...one, change } : one) })) })),
  };
}

export function gradeChange({ files }: Pick<CourseChange, "files">, paths: readonly string[]): number {
  return pickCredit(new Set(paths), new Set(files.flatMap(({ path, touched }) => touched ? [path] : [])));
}
