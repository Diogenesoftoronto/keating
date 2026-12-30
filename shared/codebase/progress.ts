import type { ChangeWalkthrough, CodebaseIndex, CodebaseQuestion, CodebaseTour, QuestionBank, QuestionDifficulty, QuestionKind, RepoIdentity } from "./types.js";
import { applyReview, initialSrsState, type CardSrsState } from "../srs.js";
import type { CourseRecord } from "./course-progress.js";

/**
 * Identifies a repository, or a folder of one, across commits: progress and saved
 * copies are kept under it. On Tangled and Radicle that is the permanent id, in
 * which capitals can matter; a repository on GitHub goes by its name.
 */
export function repositoryKey(repo: { owner: string | null; name: string; id?: string; subpath?: string }): string {
  const folder = repo.subpath ? `/${repo.subpath}` : "";
  return repo.id ? repo.id + folder : `${repo.owner ?? "local"}/${repo.name}${folder}`.toLowerCase();
}

/** What to call a repository on screen. Radicle has no accounts, so a repository there goes by its own name. */
export const repositoryName = (repo: Pick<RepoIdentity, "owner" | "name">) => repo.owner ? `${repo.owner}/${repo.name}` : repo.name;

/** A repository's name and its forge. What a tour or a question bank calls its repository is not enough: it leaves the forge out. */
export type NamedRepo = Pick<RepoIdentity, "kind" | "owner" | "name">;

/**
 * What a repository's questions are recorded under in the learner's history. One
 * on Radicle has no owner, which must not make it look like a folder of their own.
 */
export function repositoryTopic({ kind, owner, name }: NamedRepo): string {
  return `${owner ?? (kind === "radicle" ? kind : "local")}/${name}`;
}

/**
 * What one learner has done with one repository. It belongs to the repository,
 * not to a commit: stop and question ids survive re-indexing, so an update keeps
 * the learner's place and only the parts it touched ask to be read again.
 */
export interface CodebaseProgress {
  /** `repositoryKey` of the repository. */
  key: string;
  startedAt: number;
  studiedAt: number;
  /** Commit the learner last studied. */
  sha: string;
  /** Stops read, by id, with when. */
  stops: Record<string, number>;
  questions: Record<string, QuestionProgress>;
  /** Stops and questions whose lines an update changed since the learner last saw them. */
  changed: string[];
  /** What they did in the course. Absent until they begin it. */
  course?: CourseRecord;
  /** Films watched to their end, by id, with when. It says what they have seen, and nothing about what they can do. */
  films?: Record<string, number>;
}

export interface QuestionProgress {
  kind: QuestionKind;
  difficulty: QuestionDifficulty;
  module: string;
  attempts: number;
  /** Whether the latest answer was fully right, and given without help. */
  right: boolean;
  /** The latest answer was given with the code or the tutor in view. */
  helped?: true;
  answeredAt: number;
  srs: CardSrsState;
}

export function emptyProgress(key: string, sha: string, now: number): CodebaseProgress {
  return { key, sha, startedAt: now, studiedAt: now, stops: {}, questions: {}, changed: [] };
}

export function withStopRead(progress: CodebaseProgress, stopId: string, now: number): CodebaseProgress {
  return { ...progress, studiedAt: now, stops: { ...progress.stops, [stopId]: now }, changed: progress.changed.filter((id) => id !== stopId) };
}

export function withFilmWatched(progress: CodebaseProgress, id: string, now: number): CodebaseProgress {
  return { ...progress, studiedAt: now, films: { ...progress.films, [id]: now } };
}

/** Records an answer and schedules the question again. `credit` is 0 to 1; only full credit without help counts as right. */
export function withAnswer(progress: CodebaseProgress, question: Omit<CodebaseQuestion, "question">, credit: number, now: number, helped = false): CodebaseProgress {
  const before = progress.questions[question.id];
  const right = credit >= 1 && !helped;
  // A hard question answered cold can wait longer than an easy one. One answered with help comes back sooner.
  const rating = right ? question.difficulty === "hard" && !before ? 3 : 2 : credit >= 1 ? 1 : 0;
  return {
    ...progress,
    studiedAt: now,
    changed: progress.changed.filter((id) => id !== question.id),
    questions: {
      ...progress.questions,
      [question.id]: {
        kind: question.kind, difficulty: question.difficulty, module: question.module,
        attempts: (before?.attempts ?? 0) + 1, right, ...(helped ? { helped: true as const } : {}), answeredAt: now,
        srs: applyReview(before?.srs ?? initialSrsState(now), rating, now).next,
      },
    },
  };
}

/** Carries progress over to a newer index, marking what the update touched. */
export function afterUpdate(progress: CodebaseProgress, walkthrough: ChangeWalkthrough, now: number): CodebaseProgress {
  const seen = (id: string) => Object.hasOwn(progress.stops, id) || Object.hasOwn(progress.questions, id);
  const touched = [...walkthrough.affected.stops, ...walkthrough.affected.questions].filter(seen);
  const questions = { ...progress.questions };
  // An answer about lines that no longer exist says little about the new ones, so it comes due now.
  for (const id of walkthrough.affected.questions) if (questions[id]) questions[id] = { ...questions[id], srs: { ...questions[id].srs, dueAt: now } };
  return { ...progress, sha: walkthrough.to, questions, changed: [...new Set([...progress.changed, ...touched])] };
}

/** One record out of two of the same repository, for example one from another device. The later one decides, and nothing done in only one of them is lost. */
export function mergeProgress(one: CodebaseProgress, other: CodebaseProgress): CodebaseProgress {
  const [late, early] = one.studiedAt >= other.studiedAt ? [one, other] : [other, one];
  const later = Object.keys(early.questions).filter((id) => early.questions[id]!.answeredAt > (late.questions[id]?.answeredAt ?? 0));
  const course = late.course && early.course ? {
    ...late.course, startedAt: Math.min(late.course.startedAt, early.course.startedAt),
    activities: { ...late.course.activities, ...Object.fromEntries(Object.entries(early.course.activities).filter(([id, { at }]) => at > (late.course!.activities[id]?.at ?? 0))) },
    sittings: Object.fromEntries([...new Set([...Object.keys(early.course.sittings), ...Object.keys(late.course.sittings)])].map((unit) => {
      // Of one sitting that is in both, the copy that got further stays: a checkpoint passed on one device is not taken back by the other.
      const all = [...late.course!.sittings[unit] ?? [], ...early.course!.sittings[unit] ?? []]
        .sort((a, b) => a.at - b.at || Number(b.endedAt !== undefined) - Number(a.endedAt !== undefined) || Object.keys(b.credits).length - Object.keys(a.credits).length);
      return [unit, all.filter((sitting, index) => sitting.at !== all[index - 1]?.at || sitting.set !== all[index - 1]?.set)];
    })),
    ...(late.course.finishedAt ?? early.course.finishedAt ? { finishedAt: Math.min(late.course.finishedAt ?? Infinity, early.course.finishedAt ?? Infinity) } : {}),
  } : late.course ?? early.course;
  return {
    ...late, startedAt: Math.min(late.startedAt, early.startedAt), stops: { ...early.stops, ...late.stops },
    questions: { ...late.questions, ...Object.fromEntries(later.map((id) => [id, early.questions[id]!])) },
    changed: late.sha === early.sha ? late.changed.filter((id) => early.changed.includes(id)) : late.changed,
    ...(course ? { course } : {}), ...(late.films || early.films ? { films: { ...early.films, ...late.films } } : {}),
  };
}

export function isDue(record: QuestionProgress | undefined, now: number): boolean {
  return record !== undefined && record.srs.dueAt <= now;
}

/** Answered questions that are due again, longest overdue first. */
export function dueQuestions(bank: QuestionBank, progress: CodebaseProgress, now: number): CodebaseQuestion[] {
  return bank.questions
    .filter((question) => isDue(progress.questions[question.id], now))
    .sort((a, b) => progress.questions[a.id]!.srs.dueAt - progress.questions[b.id]!.srs.dueAt);
}

/**
 * How far a learner has got with a module. "checked" says only what was
 * observed: its stops were read and the latest answers about it were right.
 */
export type ModuleState = "untouched" | "started" | "checked";

export interface ModuleProgress {
  state: ModuleState;
  stops: number;
  stopsRead: number;
  questions: number;
  answered: number;
  right: number;
  due: number;
}

/** Right answers a module needs before it reads as checked, when it has that many questions. */
const CHECKED_ANSWERS = 3;

export const emptyRecord = (): ModuleProgress => ({ state: "untouched", stops: 0, stopsRead: 0, questions: 0, answered: 0, right: 0, due: 0 });

/** What a count of stops and answers amounts to: the same rule for a module and for a box on the map. */
export function stateOf(entry: ModuleProgress): ModuleState {
  if (!entry.stopsRead && !entry.answered) return "untouched";
  const needed = Math.min(CHECKED_ANSWERS, entry.questions);
  return needed > 0 && entry.stopsRead === entry.stops && entry.right >= needed && entry.right === entry.answered && !entry.due ? "checked" : "started";
}

export function moduleProgress(index: CodebaseIndex, tour: CodebaseTour, bank: QuestionBank, progress: CodebaseProgress, now: number): Map<string, ModuleProgress> {
  const result = new Map<string, ModuleProgress>(index.modules.map((module) => [module.path, emptyRecord()]));
  for (const stop of tour.stops) {
    const entry = result.get(stop.module);
    if (!entry) continue;
    entry.stops += 1;
    if (progress.stops[stop.id] && !progress.changed.includes(stop.id)) entry.stopsRead += 1;
  }
  for (const question of bank.questions) {
    const entry = result.get(question.module);
    if (!entry) continue;
    entry.questions += 1;
    const record = progress.questions[question.id];
    if (!record) continue;
    entry.answered += 1;
    if (record.right) entry.right += 1;
    if (isDue(record, now)) entry.due += 1;
  }
  for (const entry of result.values()) entry.state = stateOf(entry);
  return result;
}
