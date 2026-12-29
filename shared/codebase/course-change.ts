/** Turns a commit that really happened into something to predict: which files would it touch, and why? */
import type { CourseChange } from "./course-types.js";
import { shortHash } from "./hash.js";
import type { RepoChange } from "./source.js";
import type { CodebaseIndex, IndexedFile } from "./types.js";

/** Commits that say little about how the code works, told by their subject line. */
const ROUTINE = /^(?:merge\b|bump\b|release\b|revert\b|prepare\b|publish\b|v?\d+\.\d+|(?:chore|docs?|ci|build|style|tests?|deps|release)\b\s*[(:!\]]|\[(?:chore|docs?|ci|deps)\]|(?:update|upgrade|add|fix)\s+(?:the\s+)?(?:dependenc|changelog|readme|docs?\b|typos?\b|contributors?\b|translations?\b))/i;

/** Whether a commit is worth a learner's guess: its subject says what it is about, and it is not housekeeping. */
export const worthPredicting = (subject: string): boolean => !ROUTINE.test(subject.trim()) && subject.trim().split(/\s+/).length >= 3;

/** Files a change can touch and still be held in mind. */
const MOST_TOUCHED = 4;
const MOST_LINES = 160;
const FEWEST_OTHERS = 2;
const CHOICES = 7;

/**
 * A commit as a question: its title, the files with code that it touched, and
 * others close to them that it might have. Null when it is too big, changes no
 * program code that this index holds, or leaves nothing to choose from.
 */
export function courseChange(index: CodebaseIndex, change: RepoChange, seed = "keating"): CourseChange | null {
  const { files } = index;
  const at = new Map(files.map((file, position) => [file.path, position]));
  const isCode = (file: IndexedFile | undefined): file is IndexedFile => file?.category === "source" || file?.category === "test";
  const touched = change.files.flatMap((file) => { const position = at.get(file.path); return position !== undefined && isCode(files[position]) ? [position] : []; });
  const lines = change.files.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (change.incomplete || lines > MOST_LINES || !touched.length || touched.length > MOST_TOUCHED || !touched.some((one) => files[one]!.category === "source")) return null;
  // A title that spells out the file asks nothing.
  if (touched.some((one) => change.title.includes(files[one]!.path.split("/").pop()!))) return null;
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
    files: [...touched, ...others].sort((a, b) => a - b).map((position) => ({ path: files[position]!.path, touched: mine.has(position) })),
  };
}
