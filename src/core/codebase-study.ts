/**
 * A repository read to be studied, for whoever keeps a learner in front of it:
 * what is in it first, then the tour, the questions and the course, then who
 * made it and why. Each part is told as soon as it is there. What was made of a
 * commit is kept beside the copy of it, so the same commit opens at once the
 * next time.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  buildChangeQuestions, buildChangeWalkthrough, buildCourse, buildQuestions, buildStoryQuestions, buildStoryUnits, buildTour, CODEBASE_ANALYSER_VERSION, COURSE_SCHEMA_VERSION, isStoryOf, repoAddress, RepoSourceError, validateCodebaseCourse,
  validateCodebaseStory, validateCodebaseTour, validateQuestionBank, withReasons, withUnits,
  type BuiltIndex, type ChangeWalkthrough, type CodebaseCourse, type CodebaseIndex, type CodebaseQuestion, type CodebaseStory, type CodebaseTour, type IndexProgress, type QuestionBank, type RepoCommit, type RepoDescription, type RepoRef,
} from "../../shared/codebase/index.js";
import { changesIn } from "./codebase-course.js";
import { listCodebaseRecords } from "./codebase-record.js";
import type { ChangeReason } from "./codebase-why.js";
import { compare, explain, findPlace, folderFor, read, storyInFolder, storyOnForge, withRealChange, type Place, type ReadingTools } from "./codebase.js";
import { keatingRoot } from "./paths.js";
import { KEATING_VERSION } from "./version.js";

/** Which repository it is, and what to type to mean it again. */
export interface StudiedPlace {
  /** An address, or the whole path of a folder. */
  name: string;
  /** Null for one on a forge. */
  folder: string | null;
  link: RepoRef | null;
}

export interface StudyCopy {
  place: StudiedPlace;
  index: CodebaseIndex;
  files: ReadonlyMap<string, string>;
  repository: RepoDescription;
}

export interface StudyLessons {
  tour: CodebaseTour;
  questions: QuestionBank;
  course: CodebaseCourse;
}

export interface StudyStory {
  story: CodebaseStory;
  /** About the reasons people gave. */
  questions: CodebaseQuestion[];
}

export type StudyPart =
  | { kind: "progress"; progress: IndexProgress }
  | { kind: "read"; copy: StudyCopy }
  | { kind: "lessons"; lessons: StudyLessons }
  /** `lessons` again, with the reasons and the units that came from the story, and a real change to predict. */
  | { kind: "story"; story: StudyStory | null; lessons: StudyLessons; /** Why there is none, in a sentence. */ trouble: string | null }
  /** What is different since the learner was last here; null when that cannot be told any more. */
  | { kind: "news"; news: StudiedChange | null };

/** What came of comparing two states, and how to ask about it. */
export interface StudiedChange {
  title: string;
  why: ChangeReason | null;
  walkthrough: ChangeWalkthrough;
  questions: QuestionBank;
}

type Tell = (part: StudyPart) => void;

/** What is remembered of one commit. */
interface Remembered {
  version: string;
  sha: string;
  lessons: StudyLessons;
  story?: StudyStory;
  /** The lessons with what the story and the history added. */
  told?: StudyLessons;
}

/** One is about two megabytes. */
const MOST_REMEMBERED = 12;
const madeBy = `${KEATING_VERSION}/${CODEBASE_ANALYSER_VERSION}/${COURSE_SCHEMA_VERSION}`;

const rememberedPath = (cwd: string, { name }: StudiedPlace, sha: string) => (
  join(keatingRoot(cwd), "cache", "codebases", "studies", `${createHash("sha256").update(JSON.stringify([name, sha])).digest("hex").slice(0, 24)}.json`)
);

const isLessons = (value: StudyLessons | undefined, sha: string): value is StudyLessons => (
  value !== undefined && validateCodebaseTour(value.tour) && validateQuestionBank(value.questions) && validateCodebaseCourse(value.course) && value.course.repo.sha === sha
);

async function recall(path: string, index: CodebaseIndex): Promise<Remembered | null> {
  try {
    const kept = JSON.parse(await readFile(path, "utf8")) as Remembered;
    if (kept.version !== madeBy || kept.sha !== index.repo.sha || !isLessons(kept.lessons, kept.sha)) return null;
    const isTold = kept.story !== undefined && validateCodebaseStory(kept.story.story) && isStoryOf(index, kept.story.story) && isLessons(kept.told, kept.sha);
    return isTold ? kept : { ...kept, story: undefined, told: undefined };
  } catch { return null; }
}

/** The disk may be full or not ours to write on. The next visit then takes as long as this one. */
async function remember(path: string, kept: Remembered): Promise<void> {
  try {
    const folder = join(path, "..");
    await mkdir(folder, { recursive: true });
    await writeFile(path, JSON.stringify(kept));
    const others = await Promise.all((await readdir(folder)).map(async (name) => ({ name, at: (await stat(join(folder, name))).mtimeMs })));
    for (const { name } of others.sort((a, b) => b.at - a.at).slice(MOST_REMEMBERED)) await rm(join(folder, name), { force: true });
  } catch { /* It can be made again. */ }
}

const isThe = (built: BuiltIndex | null, sha: string): built is BuiltIndex => built?.index.repo.sha === sha && built.index.analyser === CODEBASE_ANALYSER_VERSION;

const placed = ({ folder, link, name }: Place): StudiedPlace => ({ folder, link, name: folder ?? (link ? repoAddress(link) : name) });

/** The commit messages of a folder, or what a forge has on record, and what is taught with it. */
async function withStory(cwd: string, place: Place, built: BuiltIndex, lessons: StudyLessons, tools: ReadingTools): Promise<Omit<StudyPart & { kind: "story" }, "kind">> {
  const { index, files } = built;
  let story: StudyStory | null = null;
  const troubles: string[] = [];
  let { course } = lessons;
  try {
    const told = place.folder === null ? await storyOnForge(built, folderFor(cwd, index, undefined), tools) : (await storyInFolder(built, place.folder, {}, tools)).story;
    if (!told.coverage.commits) throw new Error([`Nothing is on record of how ${index.repo.name} came to be.`, ...told.coverage.gaps].join(" "));
    story = { story: told, questions: buildStoryQuestions(told, index) };
    course = withUnits(withReasons(course, told), buildStoryUnits(told, index, story.questions, files));
  } catch (error) { troubles.push((explain(error, place) as Error).message); }
  tools.signal?.throwIfAborted();
  const found = await withRealChange(course, built, place, {}, tools);
  if (found.trouble && !troubles.length) troubles.push(found.trouble);
  return { story, lessons: { ...lessons, course: found.course }, trouble: troubles[0] ?? null };
}

/** Lessons for one commit, the ones made before where they were kept. */
async function lessonsOf(path: string, { index, files }: BuiltIndex, known: Remembered | null): Promise<StudyLessons> {
  if (known) return known.lessons;
  const tour = buildTour(index, files);
  const questions = buildQuestions(index, files, { tour });
  const lessons = { tour, questions, course: buildCourse(index, files, { tour, questions }) };
  await remember(path, { version: madeBy, sha: index.repo.sha, lessons });
  return lessons;
}

/** What a repository has become since a learner studied it: with its steps, and with what they read or answered that is about other lines now. */
async function newsSince(cwd: string, place: Place, older: BuiltIndex, newer: BuiltIndex): Promise<StudiedChange> {
  const { index } = older;
  const path = rememberedPath(cwd, placed(place), index.repo.sha);
  const { tour, questions } = await lessonsOf(path, older, await recall(path, index));
  const walkthrough = buildChangeWalkthrough(older, newer, { tour, questions });
  return { title: "What is new since you were here", why: null, walkthrough, questions: buildChangeQuestions(older, newer, walkthrough) };
}

/**
 * Reads a repository and tells each part as it comes. Resolves when nothing
 * more is coming, and rejects in words that say what to do about it.
 */
export async function studyCodebase(cwd: string, name: string, tools: ReadingTools & { isNew?: boolean }, tell: Tell): Promise<void> {
  const place = await findPlace(cwd, name, tools);
  const before = (await listCodebaseRecords(cwd)).find((record) => record.name === placed(place).name)?.progress.sha;
  const replaced: BuiltIndex[] = [];
  try {
    const built = await read(cwd, place, { isNew: tools.isNew, replaced: (older) => replaced.push(older) }, { ...tools, watch: (progress) => tell({ kind: "progress", progress }) });
    const { index, files, repository } = built;
    const copy: StudyCopy = { place: placed(place), index, files, repository };
    tell({ kind: "read", copy });
    const path = rememberedPath(cwd, copy.place, index.repo.sha);
    const known = await recall(path, index);
    const lessons = await lessonsOf(path, built, known);
    tell({ kind: "lessons", lessons: known?.told ?? lessons });
    const isNews = before !== undefined && before !== index.repo.sha;
    // What was kept from the last time is at hand. Any other commit has to be read first, so that comes at the end.
    const atHand = isNews ? replaced.find((older) => isThe(older, before)) : undefined;
    if (atHand) tell({ kind: "news", news: await newsSince(cwd, place, atHand, built) });
    if (known?.story && known.told) tell({ kind: "story", story: known.story, lessons: known.told, trouble: null });
    else {
      const rest = await withStory(cwd, place, built, lessons, tools);
      if (rest.story) await remember(path, { version: madeBy, sha: index.repo.sha, lessons, story: rest.story, told: rest.lessons });
      tell({ kind: "story", ...rest });
    }
    if (!isNews || atHand) return;
    const then = await read(cwd, place, { ref: before, beside: built }, tools).catch((error: unknown) => {
      tools.signal?.throwIfAborted();
      // Files that were never committed, or a commit that is gone, are not there to compare with. Whatever else went wrong may be over the next time.
      return error instanceof RepoSourceError && error.detail.code !== "not_found" ? undefined : null;
    });
    if (then !== undefined) tell({ kind: "news", news: isThe(then, before) ? await newsSince(cwd, place, then, built) : null });
  } catch (error) { throw explain(error, place); }
}

/** What a commit, a range, a pull request or uncommitted work changes, step by step. */
export async function studyChange(cwd: string, name: string, words: readonly string[], tools: ReadingTools): Promise<StudiedChange> {
  const place = await findPlace(cwd, name, tools);
  try {
    const { older, newer, title, why } = await compare(cwd, place, words, tools);
    const walkthrough = buildChangeWalkthrough(older, newer);
    return { title, why, walkthrough, questions: buildChangeQuestions(older, newer, walkthrough) };
  } catch (error) { throw explain(error, place); }
}

/** The latest commits, newest first, to choose one to walk through. */
export async function latestCommits(cwd: string, name: string, most: number, tools: ReadingTools): Promise<RepoCommit[]> {
  const place = await findPlace(cwd, name, tools);
  try {
    const source = place.folder ? await changesIn(place.folder, null) : place.open(null);
    return await source?.listCommits?.(most, tools.signal) ?? [];
  } catch (error) { throw explain(error, place); }
}
