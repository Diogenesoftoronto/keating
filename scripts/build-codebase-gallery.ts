#!/usr/bin/env bun
/**
 * Builds the gallery: for every repository in `GALLERY_PICKS` the documents that
 * the web app opens without asking its forge anything, in `web/public/codebases/`.
 *
 *   bun scripts/build-codebase-gallery.ts             all of them, each at the commit it has now
 *   bun scripts/build-codebase-gallery.ts --newest    all of them, at their newest commits
 *   bun scripts/build-codebase-gallery.ts --stories   the same commits, but who made them and why is read again
 *   bun scripts/build-codebase-gallery.ts koan ky     only these
 *
 * What was read is kept in `.keating/cache/gallery`. So a run after a change to
 * Keating makes every document again and asks nobody anything, and a run that a
 * forge's limit stopped goes on where it was. Nor is anybody asked twice for a
 * history that could not be read at a commit: `--stories` tries that again.
 * GITHUB_TOKEN raises GitHub's limit.
 *
 * The last unit of a course asks about a small change that really happened. It
 * comes from that history. Radicle's does not say which files a commit changed,
 * so there the learner's own browser looks for one.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  aboutOf, askOnce, buildCodebaseIndex, buildCourse, buildQuestions, buildStory, buildStoryQuestions, buildStoryUnits, buildTour, checkCitation, clip, courseLessons, createHistoryReader, createRepoSource, GALLERY_PICKS, galleryFolder, galleryRepo, isGalleryCatalogue, isStoryOf, pastCourseChange, plainText,
  RepoSourceError, targetOf, validateCodebaseCourse, validateCodebaseIndex, validateCodebaseStory, validateCodebaseTour, validateQuestionBank, withChange,
  type BuiltIndex, type CodebaseIndex, type CodebaseStory, type CourseChange, type FetchLike, type GalleryCatalogue, type GalleryEntry, type GalleryPick, type RepoDescription, type RepoFileEntry, type RepositoryHistory, type RepoSource,
} from "../shared/codebase/index.js";

export interface GalleryOptions {
  /** The folder that the web app serves as `/codebases`. */
  into: string;
  /** Where to keep what was read. */
  cache: string;
  picks?: readonly GalleryPick[];
  /** Names of those to make; all of them when there are none. */
  only?: readonly string[];
  /** Look for newer commits. Otherwise a repository stays at the commit it was published at. */
  newest?: boolean;
  /** Read every history again, also one that could not be read before. */
  stories?: boolean;
  fetch?: FetchLike;
  /** For GitHub. */
  token?: string;
  now?: () => number;
  say: (line: string) => void;
}

/** What was read of one repository. Everything in the gallery can be made from it again. */
interface Read {
  repository: RepoDescription;
  listing: RepoFileEntry[] | null;
  texts: Array<[path: string, text: string]>;
  history: RepositoryHistory | null;
  /** Set when the history could not be read at this commit, so that nobody is asked for it on every run. */
  isUntold?: true;
}

/** A page loads all five documents of a repository, some of them on a phone. */
const MOST_PACKED = 1_000_000;
const DOCUMENTS = ["index", "tour", "questions", "course", "story"] as const;
type DocumentName = typeof DOCUMENTS[number];

const readJson = (path: string): Promise<unknown> => readFile(path, "utf8").then((text) => JSON.parse(text) as unknown, () => null);
const isCalled = (pick: GalleryPick, name: string) => [pick.name, `${pick.owner}/${pick.name}`, galleryFolder(pick)].includes(name);
const kilobytes = (bytes: number) => `${Math.round(bytes / 1000).toLocaleString("en-GB")} KB`;
const count = (many: number, what: string) => `${many.toLocaleString("en-GB")} ${what}${many === 1 ? "" : "s"}`;
const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Reads from `read` what is there, asks `source` for the rest, and keeps that in `read` too. */
function remembering(source: RepoSource, read: Read): RepoSource {
  const texts = new Map(read.texts);
  return {
    describe: async () => read.repository,
    listFiles: async () => read.listing ??= await source.listFiles(),
    async readText(path) {
      const held = texts.get(path);
      if (held !== undefined) return held;
      const text = await source.readText(path);
      read.texts.push([path, text]);
      return text;
    },
  };
}

interface Made { entry: GalleryEntry; told: string; problem?: string }

async function make(pick: GalleryPick, published: GalleryEntry | undefined, { into, cache, newest = false, stories = false, fetch: send, token, now = Date.now }: GalleryOptions): Promise<Made> {
  const [folder, kept] = [join(into, galleryFolder(pick)), join(cache, `${galleryFolder(pick)}.json`)];
  const held = await readJson(kept) as Read | null;
  const at = newest ? null : published?.sha ?? held?.repository.sha ?? null;
  const ask = askOnce((send ?? fetch) as typeof fetch) as FetchLike;
  const source = createRepoSource(targetOf(galleryRepo(pick), { ref: at })!, { fetch: ask, token });
  const repository = held && held.repository.sha === at ? held.repository : await source.describe();
  const read: Read = held?.repository.sha === repository.sha ? { ...held, repository } : { repository, listing: null, texts: [], history: null };
  const keep = async () => { await mkdir(dirname(kept), { recursive: true }); await writeFile(kept, JSON.stringify(read)); };

  // Everything is read before the clock starts.
  await buildCodebaseIndex(remembering(source, read));
  await keep();
  const started = performance.now();
  const built = await buildCodebaseIndex(remembering(source, read));
  const seconds = (performance.now() - started) / 1000;
  const { index, files } = built;
  if (index.license?.spdx !== pick.license) throw new Error(`its licence file says ${index.license?.spdx ?? "nothing Keating knows"}, and the list says ${pick.license}. It is not published.`);

  const tour = buildTour(index, files);
  const questions = buildQuestions(index, files, { tour });
  const past = await tellPast(built, read, join(folder, "story.json"), { fetch: ask, token, now, again: stories });
  await keep();
  const change = read.history ? pastCourseChange(index, read.history) : publishedChange(await readJson(join(folder, "course.json")), index);
  const course = buildCourse(index, files, { tour, questions });
  const asked = change ? withChange(course, change) : course;
  const documents: Record<DocumentName, unknown> = { index, tour, questions, course: asked, story: past.story };
  const written = Object.fromEntries(DOCUMENTS.map((name) => [name, documents[name] ? `${JSON.stringify(documents[name])}\n` : null])) as Record<DocumentName, string | null>;

  const checks: Record<DocumentName, (value: unknown) => boolean> = { index: validateCodebaseIndex, tour: validateCodebaseTour, questions: validateQuestionBank, course: validateCodebaseCourse, story: (story) => validateCodebaseStory(story) && isStoryOf(index, story) };
  const wrong = [
    ...DOCUMENTS.filter((name) => written[name] !== null && !checks[name](JSON.parse(written[name]))).map((name) => `${name}.json is not valid.`),
    ...[...tour.stops, ...questions.questions.flatMap(({ citations }) => citations)].flatMap(({ path, startLine, endLine }) => { const checked = checkCitation(index, { path, startLine, endLine }, files.get(path)); return checked.ok ? [] : [checked.message]; }),
  ];
  if (wrong.length) throw new Error(`${wrong.slice(0, 5).join(" ")} It is not published.`);
  const whole = Object.values(written).filter((text) => text !== null);
  const packed = whole.reduce((sum, text) => sum + gzipSync(text).length, 0);
  if (packed > MOST_PACKED) throw new Error(`its documents are ${kilobytes(packed)} when packed, and a page should not have to load more than ${kilobytes(MOST_PACKED)}. It is not published.`);

  await mkdir(folder, { recursive: true });
  for (const name of DOCUMENTS) if (written[name] !== null) await writeFile(join(folder, `${name}.json`), written[name]); else await rm(join(folder, `${name}.json`), { force: true });
  const { stats, modules, repo } = index;
  const lessons = course.units.reduce((sum, unit) => sum + unit.lessons.length, 0);
  return {
    entry: {
      ...pick, description: clip(plainText((repository.description ?? aboutOf(index)) || pick.reason), 500), sha: repo.sha, committedAt: repo.committedAt, defaultBranch: repository.defaultBranch ?? "HEAD",
      languages: stats.languages.slice(0, 4), files: stats.analysedFiles, lines: stats.lines, modules: modules.length, units: course.units.length + (past.story ? buildStoryUnits(past.story, index, buildStoryQuestions(past.story, index, { seed: questions.seed }), files).length : 0), questions: questions.questions.length,
    },
    told: `${repo.sha.slice(0, 7)}, ${pick.license}, ${count(stats.analysedFiles, "file")}, ${count(stats.lines, "line")}, ${count(tour.stops.length, "stop")}, ${count(questions.questions.length, "question")}, ${count(lessons, "lesson")}, ${change ? `asks about ${change.to.slice(0, 7)}` : "names no real change"}, ${past.story ? count(past.story.moments.length, "moment") : read.isUntold ? "no story yet (--stories asks for it again)" : "no story"}, index ${kilobytes(written.index!.length)} in ${seconds.toFixed(1)} s, all ${kilobytes(whole.reduce((sum, text) => sum + Buffer.byteLength(text), 0))}, packed ${kilobytes(packed)}`,
    ...(past.problem ? { problem: past.problem } : {}),
  };
}

/** The change that a published course asks about, for a run without the history it was found in. */
function publishedChange(course: unknown, { repo }: CodebaseIndex): CourseChange | undefined {
  if (!validateCodebaseCourse(course) || course.repo.sha !== repo.sha) return undefined;
  return courseLessons(course).flatMap(({ lesson }) => lesson.activities).flatMap((one) => one.kind === "change" && one.change ? [one.change] : [])[0];
}

/** The story of a repository, from the history that was read, or as it was published for this commit, or read now. */
async function tellPast({ index, files, repository }: BuiltIndex, read: Read, path: string, { again, ...options }: { fetch: FetchLike; token: string | undefined; now: () => number; again: boolean }): Promise<{ story: CodebaseStory | null; problem?: string }> {
  const reader = createHistoryReader({ ...index.repo, ...(repository.host ? { host: repository.host } : {}) }, options);
  if (!reader) return { story: null };
  const published = await readJson(path);
  const tell = () => read.history ? buildStory(index, files, read.history) : validateCodebaseStory(published) && isStoryOf(index, published) ? published : null;
  const known = tell();
  if (!again && (known || read.isUntold)) return { story: known };
  const failed = (why: string) => ({ story: known, problem: `its story ${known ? "is as it was, because it could not be read again" : "is missing"}. ${why}` });
  // A history that is read halfway is told halfway. So this waits until there is enough left for all of it.
  const left = reader.cost > 0 ? await reader.allowance() : null;
  if (left && left.left < reader.cost) return failed(`${reader.name} answers again after ${clock(left.resetAt)}; run this again then.`);
  try { read.history = await reader.read(); } catch (error) {
    if (!(error instanceof RepoSourceError)) throw error;
    // A limit is lifted by itself, and then the next run may ask.
    if (error.detail.code !== "rate_limited" && !read.history) read.isUntold = true;
    return failed(error.message);
  }
  delete read.isUntold;
  return { story: tell() };
}

/** Makes the documents of the picks and lists them in `index.json`. Gives back what went wrong, a sentence each; what could be made is published all the same. */
export async function buildGallery(options: GalleryOptions): Promise<string[]> {
  const { into, picks = GALLERY_PICKS, only = [], now = Date.now, say } = options;
  const unknown = only.filter((name) => !picks.some((pick) => isCalled(pick, name)));
  if (unknown.length) throw new Error(`The gallery has no ${unknown.join(" and no ")}. It has ${picks.map(galleryFolder).join(", ")}.`);
  const list = join(into, "index.json");
  const old = await readJson(list);
  const before: GalleryCatalogue | null = isGalleryCatalogue(old) ? old : null;
  const entries = new Map(before?.repositories.map((entry) => [galleryFolder(entry), entry]));
  const problems: string[] = [];
  // One after another, because most of the servers belong to volunteers.
  for (const pick of picks) {
    const name = galleryFolder(pick);
    if (only.length && !only.some((wanted) => isCalled(pick, wanted))) continue;
    try {
      const { entry, told, problem } = await make(pick, entries.get(name), options);
      entries.set(name, entry);
      say(`${name}: ${told}`);
      if (problem) problems.push(`${name}: ${problem}`);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const until = error instanceof RepoSourceError && error.detail.code === "rate_limited" && error.detail.resetAt !== null ? ` Run this again after ${clock(error.detail.resetAt)}.` : "";
      problems.push(`${name}: ${error.message}${until}`);
    }
    // Listed as soon as it is there, with the words that the list has for it today.
    const repositories = picks.flatMap((one) => { const entry = entries.get(galleryFolder(one)); return entry ? [{ ...entry, ...one }] : []; });
    const isSame = JSON.stringify(repositories) === JSON.stringify(before?.repositories);
    const catalogue: GalleryCatalogue = { schemaVersion: 1, builtAt: isSame ? before!.builtAt : new Date(now()).toISOString(), repositories };
    if (!isGalleryCatalogue(JSON.parse(JSON.stringify(catalogue)))) throw new Error(`The list of repositories is not valid with ${name} in it.`);
    await mkdir(into, { recursive: true });
    await writeFile(list, `${JSON.stringify(catalogue, null, 2)}\n`);
  }
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const [flags, only] = [process.argv.slice(2).filter((word) => word.startsWith("-")), process.argv.slice(2).filter((word) => !word.startsWith("-"))];
  try {
    if (flags.some((flag) => flag !== "--newest" && flag !== "--stories")) throw new Error("Usage: bun scripts/build-codebase-gallery.ts [--newest] [--stories] [name ...]");
    const problems = await buildGallery({ into: join(root, "web/public/codebases"), cache: join(root, ".keating/cache/gallery"), only, newest: flags.includes("--newest"), stories: flags.includes("--stories"), token: process.env.GITHUB_TOKEN || undefined, say: console.log });
    for (const problem of problems) console.error(problem);
    if (problems.length) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
