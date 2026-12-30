/** `keating codebase`: a repository read, toured, asked about, searched and compared from the terminal. */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

import {
  aboutOf, buildChangeQuestions, buildChangeWalkthrough, buildCodebaseIndex, buildCourse, buildQuestions, buildStory, buildStoryQuestions, buildStoryUnits, buildTour, changeName, CODEBASE_ANALYSER_VERSION, courseLessons, createHistoryReader, createRepoSource, findCourseChange, FORGES, forgeLink, isCommitName,
  isForge, isStoryOf, parseRepoRef, plainText, QUESTION_DIFFICULTIES, repoAddress, RepoSourceError, searchCodebase, sourceBefore, studyTime, titleOf, titleOfSubject, validateCodebaseIndex, validateCodebaseStory, withChange, withTalk,
  type BuiltIndex, type ChangeFacts, type ChangeSource, type ChangeWalkthrough, type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type CodebaseTour, type FetchLike, type HistoryReader, type IndexProgress, type QuestionBank, type QuestionKind, type RepoChange, type RepoChangeRequest, type RepoDescription, type RepoRef,
  type RepoSource, type RepositoryHistory, type SearchResult, type SkipReason, type StoryChange,
} from "../../shared/codebase/index.js";
import { topicSlug } from "../../shared/pedagogy/topic-slug.js";
import { languageName, notTakenApart } from "../../shared/codebase/tour.js";
import { changesIn, courseToMarkdown } from "./codebase-course.js";
import { changesToMarkdown, dayOf, lineWords, quizToMarkdown, shortId, tourToMarkdown, type PageOptions } from "./codebase-markdown.js";
import { createLocalSource, findCommit } from "./codebase-source.js";
import { changeToSee, readFolderHistory, storyToMarkdown, tellStory, type FolderHistory } from "./codebase-story.js";
import { setIn, tellReason, whyCommitted, whyProposed, type ChangeReason } from "./codebase-why.js";
import { codebasesDir, keatingRoot } from "./paths.js";
import { color } from "./theme.js";

/** What reading a repository needs, whoever asks for it. */
export interface ReadingTools {
  /** Shows how far reading a repository is; null takes that away again. */
  progress(line: string | null): void;
  /** The same as numbers, for whoever draws it. */
  watch?(progress: IndexProgress): void;
  /** Stops the reading. */
  signal?: AbortSignal;
  fetch?: FetchLike;
  /** For GitHub. */
  token?: string;
  now(): number;
}

export interface CodebaseTools extends ReadingTools {
  say(line: string): void;
  /** Makes titles stand out. */
  strong(text: string): string;
  /** Columns of the terminal. */
  width: number;
}

const ASKED_KINDS = ["locate", "structure", "trace", "read", "bug-hunt"] as const satisfies readonly QuestionKind[];
const QUESTIONS = 20;
const RESULTS = 10;

const HELP = `Usage: keating codebase <command> <repository> [options]

  index <repository>                 Read a repository, and say what is in it and where it starts.
  tour <repository>                  A tour of how it is built, stop by stop.
  quiz <repository>                  Questions about it. Lines of its code settle every one of them.
  course <repository>                A whole course about it on one page: lessons, exercises and checkpoints.
  story <repository>                 Who makes it, why it is the way it is, and where it is going.
  search <repository> <words>        Find a file, a function or a text in it.
  diff <repository> [<old> [<new>]]  Why a change was made, what it did, and questions about it.
  why <file>[:<name>|:<lines>]       Why code of this project is there, in the words of whoever wrote it.

A repository is a folder on this computer, or an address on GitHub, Tangled or Radicle:
  .                                  sindresorhus/ky
  https://tangled.org/bomb.sh/args   rad:z6cFWeWpnZNHh9rUW8phgA3b5yGt
A link to a folder, a branch or a commit on one of them works too.

diff compares two branches, tags or commits. With one of them it shows what that commit changed. With a link to a
pull request or a patch, or with its number, it shows that. In a folder of yours, and with neither, it shows what you
have not committed yet.

  --ref=NAME   Read this branch, tag or commit instead of the newest one. Not for diff, which takes them as words.
  --out=DIR    Where to write. Defaults to .keating/outputs/codebases/<repository>.
  --json       Print the data instead of writing files.
  --count=N    How many questions quiz or diff asks. quiz asks ${QUESTIONS} unless told otherwise.
  --seed=TEXT  Another word gives other questions.
  --with-issues
               Ask the forge a folder is from what people said about it, for story.
  --kind=KIND  Only questions of one kind, for quiz: ${ASKED_KINDS.join(", ")}.
  --limit=N    How many places search shows. ${RESULTS} unless told otherwise.

What was read from a forge is kept for an hour, and index always looks for something newer. GitHub answers sixty
questions an hour from one network, and more to a token in GITHUB_TOKEN.

The guide is https://github.com/Diogenesoftoronto/keating/blob/main/docs/codebase-learning.md`;

/* What was asked for */

interface Options { ref?: string; out?: string; json?: boolean; count?: number; seed?: string; kind?: QuestionKind; limit?: number; "with-issues"?: boolean }
type Option = keyof Options;
type Command = "index" | "tour" | "quiz" | "course" | "story" | "search" | "diff";

const TAKES: Readonly<Record<Command, readonly Option[]>> = {
  index: ["ref", "out", "json"], tour: ["ref", "out", "json"], quiz: ["ref", "out", "json", "count", "seed", "kind"], course: ["ref", "out", "json", "seed"], story: ["ref", "out", "json", "seed", "with-issues"], search: ["ref", "json", "limit"], diff: ["out", "json", "count", "seed"],
};
/** Options that are there or not, and have no value. */
const isSwitch = (name: string): name is "json" | "with-issues" => name === "json" || name === "with-issues";
const isCommand = (word: string): word is Command => Object.hasOwn(TAKES, word);
const seeHelp = "Run keating codebase --help.";

function readArguments(command: Command, args: readonly string[]): { words: string[]; options: Options } {
  const words: string[] = [];
  const options: Options = {};
  const whole = (name: string, text: string, most: number) => {
    const number = /^\d{1,6}$/.test(text) ? Number(text) : 0;
    if (number < 1 || number > most) throw new Error(`--${name} needs a number from 1 to ${most}.`);
    return number;
  };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    const [, name, given] = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg) ?? [];
    if (!name && !/^-./.test(arg)) { words.push(arg); continue; }
    if (!name || !(TAKES[command] as readonly string[]).includes(name) || (isSwitch(name) && given !== undefined)) throw new Error(`${command} does not know what to do with ${arg}. ${seeHelp}`);
    if (isSwitch(name)) { options[name] = true; continue; }
    const value = given ?? args[at += 1];
    if (!value) throw new Error(`--${name} needs a value. ${seeHelp}`);
    if (name === "count") options.count = whole(name, value, 200);
    else if (name === "limit") options.limit = whole(name, value, 100);
    else if (name === "kind") {
      options.kind = ASKED_KINDS.find((kind) => kind === value);
      if (!options.kind) throw new Error(`There are no questions of the kind ${value}. Choose from ${ASKED_KINDS.join(", ")}.`);
    } else options[name as "ref" | "out" | "seed"] = value;
  }
  return { words, options };
}

/** Where a repository is, before anything of it has been read. */
export interface Place {
  /** What to type to mean it again. */
  name: string;
  /** Null for one on a forge. */
  folder: string | null;
  /** Null for a folder. */
  link: RepoRef | null;
  /** At a branch, tag or commit; null for the newest state, and for the files of a folder as they are now. */
  open(ref: string | null): RepoSource;
}

/** `~` is read by a shell, and in the terminal interface there is none before the name arrives here. */
export const folderNamed = (cwd: string, name: string) => resolve(cwd, name.replace(/^~(?=$|[\\/])/, homedir));

export async function findPlace(cwd: string, name: string, { fetch, token }: Pick<ReadingTools, "fetch" | "token">): Promise<Place> {
  const folder = folderNamed(cwd, name);
  const there = await stat(folder).catch(() => null);
  if (there && !there.isDirectory()) throw new Error(`${name} is a file. Name the folder of its project, or ask keating codebase why ${name}.`);
  if (there) return { name, folder, link: null, open: (ref) => createLocalSource(folder, { ref }) };
  // `./tools` and `C:\tools` can only be meant as folders.
  if (/^(?:\.{1,2}$|\.{0,2}[\\/]|~|[a-z]:[\\/])/i.test(name)) throw new Error(`There is no folder ${name}.`);
  const parsed = parseRepoRef(name);
  if (!parsed.ok) throw new Error(`${name} is no folder here, and no address of a repository. ${parsed.message}`);
  const { ref: link } = parsed;
  return { name, folder: null, link, open: (ref) => createRepoSource(ref === null || ref === link.ref ? link : { ...link, ref, refPath: null }, { fetch, token }) };
}

/* Reading it */

/** What was read of a repository last time, so that the next command asks its forge for little or nothing. */
interface Held {
  /** Epoch milliseconds. */
  at: number;
  repository: RepoDescription;
  index: CodebaseIndex;
  files: Array<[path: string, text: string]>;
  blobs: Array<[path: string, blob: string]>;
  /** Not in copies that an earlier Keating kept. */
  entries?: BuiltIndex["entries"];
}

const HOUR = 3_600_000;
/** One can be thirty megabytes. */
const MOST_HELD = 8;

const heldPath = (cwd: string, { folder, link }: Place, ref: string | null) =>
  join(keatingRoot(cwd), "cache", "codebases", `${createHash("sha256").update(JSON.stringify(folder ? [folder, ref] : [{ ...link, lines: null }, ref])).digest("hex").slice(0, 24)}.json`);

async function readHeld(path: string): Promise<Held | null> {
  try {
    const held = JSON.parse(await readFile(path, "utf8")) as Held;
    return validateCodebaseIndex(held.index) ? held : null;
  } catch { return null; }
}

async function hold(path: string, held: Held): Promise<void> {
  const folder = join(path, "..");
  await mkdir(folder, { recursive: true });
  // It holds other people's code, and has no place in this project's history.
  await writeFile(join(folder, "..", ".gitignore"), "*\n");
  await writeFile(path, JSON.stringify(held));
  const others = await Promise.all((await readdir(folder)).filter((name) => /^[0-9a-f]{24}\.json$/.test(name)).map(async (name) => ({ name, at: (await stat(join(folder, name))).mtimeMs })));
  for (const { name } of others.sort((a, b) => b.at - a.at).slice(MOST_HELD)) await rm(join(folder, name), { force: true });
}

export const PHASES: Readonly<Record<IndexProgress["phase"], string>> = { resolving: "Finding the commit", listing: "Reading the list of files", fetching: "Reading files", analysing: "Taking the code apart", linking: "Connecting the files" };

export interface ReadOptions {
  ref?: string | null;
  /** Ask the forge for the newest state, even when it was asked a moment ago. */
  isNew?: boolean;
  /** Another commit of the same repository, whose files need not be read again. */
  beside?: BuiltIndex;
  /** The change that leads from `ref` to `beside`: with it, little or nothing is asked for the older side. */
  change?: RepoChange;
  /** Hears what was kept from the last time, when the repository has moved on since. */
  replaced?(older: BuiltIndex): void;
}

export async function read(cwd: string, place: Place, { ref = null, isNew = false, beside, change, replaced }: ReadOptions, { progress, watch, signal, now }: ReadingTools): Promise<BuiltIndex> {
  const path = heldPath(cwd, place, ref);
  const found = await readHeld(path);
  // What an older Keating made of the same commit says other things. Its files are still the files.
  const held = found?.index.analyser === CODEBASE_ANALYSER_VERSION ? found : null;
  const built = (one: Held): BuiltIndex => ({ index: one.index, repository: one.repository, files: new Map(one.files), blobs: new Map(one.blobs), entries: one.entries ?? [] });
  // A commit never changes, and a forge need not be asked twice in an hour.
  if (held && place.link && (/^[0-9a-f]{40}$/.test(ref ?? "") ? held.index.repo.sha === ref : !isNew && now() - held.at < HOUR)) return built(held);
  const asked = place.open(ref);
  const source = beside && change ? sourceBefore(change, beside, asked) : asked;
  progress(PHASES.resolving);
  try {
    if (held && (await source.describe(signal)).sha === held.index.repo.sha) {
      await hold(path, { ...held, at: now() });
      return built(held);
    }
    const known = new Map([...(found ? [built(found)] : []), ...(beside ? [beside] : [])].flatMap(({ blobs, files }) => [...blobs].flatMap(([file, blob]) => files.has(file) ? [[blob, files.get(file)!] as const] : [])));
    const result = await buildCodebaseIndex(source, {
      known, signal, onProgress: (report) => {
        const { phase, filesDone, filesTotal } = report;
        watch?.(report);
        progress(filesTotal ? `${PHASES[phase]}, ${filesDone} of ${filesTotal}` : PHASES[phase]);
      },
    });
    if (found && found.index.repo.sha !== result.index.repo.sha) replaced?.(built(found));
    if (!result.index.files.length) throw new Error(`There is nothing in ${place.folder ?? place.name} that Keating can read.`);
    // What was made from the newer side is as quickly made again, and it does not know its date.
    if (source === asked) await hold(path, { at: now(), index: result.index, repository: result.repository, files: [...result.files], blobs: [...result.blobs], entries: result.entries });
    return result;
  } finally { progress(null); }
}

/** A failure in words that say what to do about it. */
export function explain(error: unknown, { link, name }: Pick<Place, "link" | "name">): unknown {
  if (!(error instanceof RepoSourceError) || !link) return error;
  const { detail, message } = error;
  if (detail.code === "rate_limited") {
    const at = detail.resetAt === null ? "in a while" : `after ${new Date(detail.resetAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
    return new Error(`${message} Try again ${at}${link.forge === "github" && !detail.authenticated ? ", or put a GitHub token in GITHUB_TOKEN. It needs no rights at all for public repositories" : ""}.`);
  }
  if (detail.code === "not_found" && detail.what === "repository") return new Error(`${message}${link.forge === "github" ? ` If it is yours, name the folder you have it in, or put a token that may read it in GITHUB_TOKEN.` : ""}`);
  if (detail.code === "tree_truncated") return new Error([`${name} has more files than ${FORGES[link.forge].name} lists at once. Choose a folder in it, by its link${detail.directories.length ? ":" : "."}`, ...detail.directories.slice(0, 12).map((folder) => `  ${forgeLink({ kind: link.forge, owner: link.owner, name: link.repo, id: link.id })}/tree/HEAD/${folder}`)].join("\n"));
  return error;
}

/* Writing and telling it */

const counted = (count: number, one: string) => `${count.toLocaleString("en-GB")} ${one}${count === 1 ? "" : "s"}`;

/** The folder for what is made from a repository. Its forge is named, except for GitHub. */
export function folderFor(cwd: string, { repo }: CodebaseIndex, out: string | undefined): string {
  if (out) return resolve(cwd, out);
  const parts = repo.kind === "local" ? [repo.name, repo.subpath] : [repo.kind === "github" ? "" : repo.kind, repo.owner ?? "", repo.name, repo.subpath];
  return join(codebasesDir(cwd), topicSlug(parts.join(" "), 120) || "repository");
}

async function save(folder: string, files: Readonly<Record<string, string>>): Promise<string[]> {
  await mkdir(folder, { recursive: true });
  return Promise.all(Object.entries(files).map(async ([name, text]) => { const path = join(folder, name); await writeFile(path, text); return path; }));
}

/** Links go to the forge, at the commit itself. Lines of a folder are nowhere but there. */
function pageOptions({ repository }: BuiltIndex): PageOptions {
  return { link: ({ sha, path, startLine, endLine }) => isForge(repository.kind) ? forgeLink(repository, { sha, path, startLine, endLine }) ?? null : null };
}

/** Lines for a terminal: wrapped, set in, and without anything a repository could smuggle into it. */
export interface Voice { strong(text: string): string; wrap(text: string, indent?: string): string[] }
const voiceOf = ({ strong, width }: CodebaseTools): Voice => ({ strong: (text) => strong(plainText(text)), wrap: (text, indent = "") => setIn(plainText(text), indent, Math.max(40, Math.min(width, 100))) });

/** The commit that was read, in words. */
export const stateOf = (repo: CodebaseIndex["repo"]) => repo.dirty ? "The files as they are now, with changes that are not committed" : repo.committedAt ? `Commit ${shortId(repo.sha)} of ${dayOf(repo.committedAt)}` : repo.kind === "local" ? "The files as they are now" : `Commit ${shortId(repo.sha)}`;

export const SKIPPED: Readonly<Record<SkipReason, string>> = {
  generated: "written by a program", vendored: "code of others", lockfile: "lists of exact versions", binary: "not text", asset: "pictures, fonts and the like", link: "links to somewhere else", "too-large": "too large",
  "over-file-budget": "more files than Keating reads", "over-byte-budget": "more text than Keating reads", unreadable: "could not be read",
};
const MOST_PARTS = 12;

/** "TypeScript 80%, Python 20%, with a little Shell". */
export function mixOf({ languages, lines }: CodebaseIndex["stats"]): string {
  const named = languages.slice(0, 5).map((one) => ({ name: languageName(one.language), share: Math.round(one.lines / Math.max(1, lines) * 100) }));
  const [most, few] = [named.filter(({ share }) => share > 0), named.filter(({ share }) => share === 0).map(({ name }) => name)];
  const main = most.length === 1 ? `${few.length ? "nearly all" : "all"} of it ${most[0]!.name}` : most.map(({ name, share }) => `${name} ${share}%`).join(", ");
  return `${main}${few.length ? `, with a little ${few.join(" and ")}` : ""}`;
}

function tellIndex({ stats, modules, entryPoints, files, skipped, license, repo, readme, packages, dependencies }: CodebaseIndex, { strong, wrap }: Voice): string[] {
  const parts = modules.filter(({ kind }) => kind === "source").sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path, "en"));
  const used = new Set(files.flatMap(({ imports }) => imports.map(({ to }) => to)));
  const unread = notTakenApart({ stats });
  const about = aboutOf({ readme, packages, repo });
  const central = files.map((file, at) => ({ file, at })).filter(({ file, at }) => file.category === "source" && used.has(at)).sort((a, b) => b.file.rank - a.file.rank || a.at - b.at).slice(0, 5);
  /** A name, and what there is to say about it on the lines below. */
  const row = (name: string, about: string) => [`  ${plainText(name)}`, ...(about ? wrap(about, "    ") : [])];
  return [
    strong(`${repo.name}${repo.owner ? `, by ${repo.owner}` : ""}${repo.subpath ? `, folder ${repo.subpath}` : ""}`),
    ...(about ? wrap(about) : []),
    "", ...wrap(`${stateOf(repo)}. ${license?.spdx ? `Licence: ${license.spdx}.` : license ? `Its licence is in ${license.path}.` : repo.subpath ? "" : "It has no licence file."}`),
    ...wrap(`${counted(stats.analysedFiles, "file")} with ${counted(stats.lines, "line")} of code and tests${stats.languages.length ? `, ${mixOf(stats)}` : ""}.`),
    ...(unread ? wrap(`Keating cannot take ${unread} apart yet. It finds text in these files, but it does not know what they hold or what they use.`) : []),
    ...(entryPoints.length ? ["", strong("Where it starts"), ...entryPoints.slice(0, 5).flatMap(({ file, line, reason }) => row(`${files[file]!.path}${line ? `:${line}` : ""}`, reason))] : []),
    ...(parts.length ? ["", strong("What it is made of"), ...parts.slice(0, MOST_PARTS).flatMap(({ path, purpose, files: count }) => row(`${path === "." ? "the top folder" : path} (${counted(count, "file")})`, purpose))] : []),
    ...(parts.length > MOST_PARTS ? [`  And ${counted(parts.length - MOST_PARTS, "smaller part")}.`] : []),
    ...(central.length > 1 ? ["", strong("What most of it depends on"), ...central.flatMap(({ file }) => row(file.path, file.summary ?? ""))] : []),
    ...(dependencies.length ? ["", ...wrap(`It uses ${dependencies.slice(0, 8).map(({ name }) => name).join(", ")}${dependencies.length > 8 ? ` and ${dependencies.length - 8} more` : ""}.`)] : []),
    ...(skipped.length ? ["", ...wrap(`Left out: ${skipped.map(({ reason, count }) => `${counted(count, "file")} (${SKIPPED[reason]})`).join(", ")}.`)] : []),
  ];
}

function tellTour({ stops }: CodebaseTour, index: CodebaseIndex, { strong, wrap }: Voice): string[] {
  return [
    strong(`A tour of ${titleOfSubject(index.repo)} in ${counted(stops.length, "stop")}`), `${stateOf(index.repo)}.`,
    ...stops.flatMap(({ title, path, startLine, endLine, why }, at) => ["", ...wrap(`${at + 1}. ${title}`).map(strong), ...wrap(`${path}, ${lineWords(startLine, endLine)}`, "   "), ...wrap(why, "   ")]),
  ];
}

const tallied = ({ questions }: QuestionBank) => QUESTION_DIFFICULTIES.flatMap((level) => { const count = questions.filter(({ difficulty }) => difficulty === level).length; return count ? [`${count} ${level}`] : []; }).join(", ");

function tellCourse({ units }: CodebaseCourse, index: CodebaseIndex, { strong, wrap }: Voice): string[] {
  return [
    strong(`A course in ${index.repo.subpath ? `${index.repo.subpath} of ` : ""}${index.repo.name}: ${counted(units.length, "unit")}, ${studyTime(...units)}`), `${stateOf(index.repo)}.`,
    ...units.flatMap((unit, at) => ["", ...wrap(`${at + 1}. ${unit.title}`).map(strong), ...wrap(`You will be able to ${unit.outcome}.`, "   "), `   ${counted(unit.lessons.length, "lesson")}, ${studyTime(unit)}`]),
  ];
}

function tellPlaces(results: readonly SearchResult[], { strong, wrap }: Voice): string[] {
  return results.flatMap(({ path, startLine, endLine, symbol, preview }) => [strong(`${path}:${startLine}${endLine > startLine ? `-${endLine}` : ""}${symbol ? `  ${symbol}` : ""}`), ...wrap(preview, "    ").slice(0, 3)]);
}

function tellChange({ steps, summary }: ChangeWalkthrough, title: string, why: ChangeReason | null, { strong, wrap }: Voice): string[] {
  return [
    ...wrap(title).map(strong),
    ...(why ? ["", strong("Why it was made"), ...tellReason(why, wrap), "", strong("What it did"), ...wrap(summary, "  ")] : wrap(summary)),
    ...steps.flatMap(({ title: name, what, why, before, after, path }, at) => {
      const seen = after ?? before;
      return ["", ...wrap(`${at + 1}. ${name}`).map(strong), ...wrap(seen ? `${seen.path}, ${lineWords(seen.startLine, seen.endLine)}${after ? "" : ", before the change"}` : path, "   "), ...wrap([what, why].filter(Boolean).join(" "), "   ")];
    }),
  ];
}

/* What changed */

export interface Compared {
  older: BuiltIndex | undefined;
  newer: BuiltIndex;
  title: string;
  /** Null for all that happened between two states, and for what is not committed yet: no one reason is behind that. */
  why: ChangeReason | null;
}

/** The change that some words name on a forge: its number, its id or its link. */
async function changeOn(source: RepoSource, link: RepoRef, word: string | undefined): Promise<RepoChange> {
  const isNumbered = FORGES[link.forge].change === "pull request";
  const number = isNumbered && word !== undefined ? /^#?([1-9]\d{0,5})$/.exec(word)?.[1] : undefined;
  const asked: RepoChangeRequest | null = word === undefined ? link.pull !== null ? { pull: link.pull } : link.ref !== null ? { commit: link.ref } : null : number ? { pull: Number(number) } : { commit: word };
  if (!asked) throw new Error(`diff needs to know which change. ${FORGES[link.forge].askForChange} ${seeHelp}`);
  // A Radicle patch has an id that looks like a commit's. A branch is not a commit yet, but its newest one is.
  if ("commit" in asked && !isCommitName(asked.commit)) return source.readChange!({ commit: (await createdAt(source, asked.commit)).sha });
  try { return await source.readChange!(asked); } catch (error) {
    if (isNumbered || !("commit" in asked) || !(error instanceof RepoSourceError) || error.detail.code !== "not_found") throw error;
    return source.readChange!({ pull: asked.commit });
  }
}
/** The commit a source is pinned to, when it was opened at `name`. */
async function createdAt(source: RepoSource, name: string): Promise<RepoDescription> {
  const found = await source.describe();
  if (found.ref !== name) throw new Error(`${name} is no commit, branch or change of this repository.`);
  return found;
}

export async function compare(cwd: string, place: Place, [first, second]: readonly string[], tools: ReadingTools): Promise<Compared> {
  const { folder, link } = place;
  const pair = async (from: string | null, to: string | null, title: string, { why = null, change }: { why?: ChangeReason | null; change?: RepoChange } = {}): Promise<Compared> => {
    const newer = await read(cwd, place, { ref: to, isNew: true }, tools);
    const older = from === null ? undefined : await read(cwd, place, { ref: from, isNew: true, beside: newer, change }, tools);
    return { older, newer, title, why };
  };
  if (second !== undefined) return pair(first!, second, `What changed from ${first} to ${second}`);
  if (folder) {
    if (first === undefined) return pair("HEAD", null, "What is not committed yet");
    const { commit, parent } = await findCommit(folder, first);
    const why = await whyCommitted(folder, commit);
    return pair(parent, commit, `Commit ${shortId(commit)}${why.title && `: ${why.title}`}`, { why });
  }
  tools.progress("Asking for the change");
  const change = await changeOn(place.open(first !== undefined && !isCommitName(first) && !/^#?\d+$/.test(first) ? first : link!.ref), link!, first).finally(() => tools.progress(null));
  const name = changeName(link!.forge, change);
  const compared = await pair(change.from, change.to, `${name[0]!.toUpperCase()}${name.slice(1)}: ${titleOf(change)}`, { change });
  // The code comes first, in case the forge has only a few answers left.
  tools.progress("Looking up why it was made");
  return { ...compared, why: await whyProposed(change, compared.newer.index.repo, { fetch: tools.fetch, token: tools.token }).finally(() => tools.progress(null)) };
}

/* The change that a course asks about */

/**
 * The last unit of a course asks about a small change that really happened, and
 * finding one takes a few questions more. Without one the learner is asked to
 * look for it, in what `history` says; that is null where nothing was recorded.
 */
export async function withRealChange(course: CodebaseCourse, { index, repository }: BuiltIndex, place: Place, { ref }: Pick<Options, "ref">, { progress }: ReadingTools): Promise<{ course: CodebaseCourse; history: string | null; trouble?: string }> {
  const { folder, link } = place;
  const history = link ? `Its commits are listed on [${FORGES[link.forge].name}](${forgeLink(repository)}).` : "`git log --oneline` lists what changed, the newest first.";
  if (!courseLessons(course).some(({ lesson }) => lesson.activities.some((one) => one.kind === "change"))) return { course, history };
  progress("Looking for a small change that really happened");
  try {
    const { listCommits, readChange }: Partial<ChangeSource<ChangeFacts>> = folder ? await changesIn(folder, ref ?? null) ?? {} : place.open(index.repo.sha);
    if (!listCommits || !readChange) return { course, history: null };
    const found = await findCourseChange(index, { listCommits, readChange }, { seed: course.seed });
    return { course: found ? withChange(course, found.question) : course, history };
  } catch (error) {
    if (!(error instanceof RepoSourceError)) throw error;
    return { course, history, trouble: (explain(error, place) as Error).message };
  } finally { progress(null); }
}

/* How it came to be */

/** The story of a folder, from what git keeps about it, and where the project is on a forge. Only when it is told to does it ask there what people said. */
export async function storyInFolder({ index, files }: BuiltIndex, folder: string, { ref, "with-issues": hasTalk = false }: Pick<Options, "ref" | "with-issues">, tools: ReadingTools): Promise<FolderHistory & { story: CodebaseStory }> {
  const { now, progress } = tools;
  const past = await readFolderHistory(folder, { ref, now, onCommits: (count) => progress(`Reading its history, ${counted(count, "commit")}`) }).finally(() => progress(null));
  // A folder that the repository around it ignores is a project of its own.
  const isHere = past.subpath === index.repo.subpath;
  if (hasTalk && isHere) past.history = await withForge(past, folder, tools);
  const story = isHere ? buildStory(index, files, past.history) : null;
  if (!story?.coverage.commits) throw new Error(`No commit has changed ${folder}, so nothing is on record of how it came to be.`);
  return { ...past, story };
}

/** The past of a folder with what people said about it on the forge it is from. */
async function withForge({ history, home }: FolderHistory, folder: string, tools: ReadingTools): Promise<RepositoryHistory> {
  if (!home) throw new Error(`Nothing in ${folder} says where it is on GitHub, Tangled or Radicle, so nobody can be asked for its issues. Leave --with-issues out to have its story from the folder alone.`);
  const { fetch, token, now, progress } = tools;
  // Where its remote leads, whatever branch or folder of it is open here.
  const link: RepoRef = { ...home, ref: null, refPath: null, subpath: "", file: null, lines: null, pull: null };
  const about = FORGES[home.forge].name;
  progress(`Asking ${about} what people said`);
  try {
    const there = await createRepoSource(link, { fetch, token }).describe();
    const reader = createHistoryReader({ ...there, subpath: "", onlyTalk: true }, { fetch, token, now })!;
    return withTalk(history, await readAfforded(reader, token), { kind: there.kind, owner: there.owner, name: there.name });
  } catch (error) {
    const said = explain(error, { name: repoAddress(link), link });
    throw said instanceof Error && error instanceof RepoSourceError ? new Error(`${said.message.replace(/([^.!?])$/, "$1.")} Without --with-issues the story is told from the folder alone.`) : said;
  } finally { progress(null); }
}

/** Reads all of it, or nothing when the forge has not enough answers left this hour. */
async function readAfforded(reader: HistoryReader, token: string | undefined): Promise<RepositoryHistory> {
  const { left = Infinity, resetAt = null } = await reader.allowance() ?? {};
  if (left < reader.cost) throw new RepoSourceError({ code: "rate_limited", resetAt, authenticated: token !== undefined }, `${reader.name} answers ${left ? `only ${counted(left, "more question")}` : "no more questions"} this hour, and a story takes ${reader.cost}.`);
  return reader.read();
}

/** The story that was told of this very commit before, when there is one. */
export async function keptStory(folder: string, index: CodebaseIndex): Promise<CodebaseStory | null> {
  const kept = await readFile(join(folder, "story.json"), "utf8").then((text): unknown => JSON.parse(text)).catch(() => null);
  return validateCodebaseStory(kept) && isStoryOf(index, kept) ? kept : null;
}

/** The same, when it also has what people said on a forge. */
async function keptTalk(folder: string, index: CodebaseIndex): Promise<CodebaseStory | null> {
  const kept = await keptStory(folder, index);
  return kept && kept.coverage.issues + kept.coverage.pulls > 0 ? kept : null;
}

/** The story of a repository on a forge, which is asked for it once an hour at most, and only when it has enough answers left. */
export async function storyOnForge({ index, files, repository }: BuiltIndex, out: string, { fetch, token, now, progress }: ReadingTools): Promise<CodebaseStory> {
  const kept = await keptStory(out, index);
  if (kept && now() - Date.parse(kept.readAt) < HOUR) return kept;
  const reader = createHistoryReader({ ...index.repo, host: repository.host }, { fetch, token, now })!;
  progress("Reading how it came to be");
  try {
    return buildStory(index, files, await readAfforded(reader, token));
  } finally { progress(null); }
}

/**
 * The story as far as a course can have it for nothing. A folder has its past
 * with it. A forge is not asked for one, because that takes many questions, so
 * there the story has to have been told before. Null when there is none.
 */
async function storyAtHand(built: BuiltIndex, { folder }: Place, out: string, options: Options, tools: CodebaseTools): Promise<CodebaseStory | null> {
  if (folder === null) return keptStory(out, built.index);
  // A folder that nothing is on record about gets a course all the same.
  return await keptTalk(out, built.index) ?? storyInFolder(built, folder, options, tools).then(({ story }) => story, () => null);
}

/* The commands */

type Run = (context: { cwd: string; place: Place; rest: readonly string[]; options: Options; tools: CodebaseTools; voice: Voice }) => Promise<void>;

/** Why there may be so little to say about a repository. */
const unreadIn = ({ index }: BuiltIndex): string => { const name = notTakenApart(index); return name ? ` Most of it is ${name}, and that is not among the languages it can read yet.` : ""; };

/** A path as seen from here, or all of it when it is somewhere else. */
const shown = (cwd: string, path: string) => { const near = relative(cwd, path); return /^\.\.(?:[\\/]|$)/.test(near) ? path : near; };
const again = (command: string, name: string) => `keating codebase ${command} ${/^[\w./:@#~+-]+$/.test(name) ? name : JSON.stringify(name)}`;

const RUN: Readonly<Record<Command, Run>> = {
  async index({ cwd, place, options, tools, voice }) {
    const { index } = await read(cwd, place, { ref: options.ref, isNew: true }, tools);
    if (options.json) return tools.say(JSON.stringify(index));
    const [saved] = await save(folderFor(cwd, index, options.out), { "index.json": `${JSON.stringify(index)}\n` });
    for (const line of tellIndex(index, voice)) tools.say(line);
    tools.say(`\nThe whole index: ${shown(cwd, saved!)}\nGo on with: ${again("tour", place.name)}${options.ref ? ` --ref=${options.ref}` : ""}`);
  },
  async tour({ cwd, place, options, tools, voice }) {
    const built = await read(cwd, place, { ref: options.ref }, tools);
    const tour = buildTour(built.index, built.files);
    if (options.json) return tools.say(JSON.stringify(tour));
    if (!tour.stops.length) throw new Error(`There is nothing in ${place.name} to stop at on a tour.${unreadIn(built)}`);
    const [saved] = await save(folderFor(cwd, built.index, options.out), { "tour.md": tourToMarkdown(tour, built.index, pageOptions(built)) });
    for (const line of tellTour(tour, built.index, voice)) tools.say(line);
    tools.say(`\nWith the code of every stop: ${shown(cwd, saved!)}`);
  },
  async quiz({ cwd, place, options, tools, voice }) {
    const { count = QUESTIONS, seed, kind } = options;
    const built = await read(cwd, place, { ref: options.ref }, tools);
    const bank = buildQuestions(built.index, built.files, { count, seed, ...(kind ? { kinds: [kind] } : {}), tour: buildTour(built.index, built.files) });
    if (options.json) return tools.say(JSON.stringify(bank));
    if (!bank.questions.length) throw new Error(`There is too little code in ${place.name} that Keating can take apart to ask ${kind ? "questions of this kind" : "anything"} about it.${unreadIn(built)}`);
    const [page, data] = await save(folderFor(cwd, built.index, options.out), { "quiz.md": quizToMarkdown(bank, pageOptions(built)), "quiz.json": `${JSON.stringify(bank, null, 2)}\n` });
    tools.say(voice.strong(`${counted(bank.questions.length, "question")} about ${built.index.repo.name}: ${tallied(bank)}`));
    tools.say(`${stateOf(built.index.repo)}.\n\nThe questions, with all answers at the end: ${shown(cwd, page!)}\nThe same as data: ${shown(cwd, data!)}`);
  },
  async course({ cwd, place, options, tools, voice }) {
    const { seed } = options;
    const built = await read(cwd, place, { ref: options.ref }, tools);
    const { index, files } = built;
    const tour = buildTour(index, files);
    const out = folderFor(cwd, index, options.out);
    const story = await storyAtHand(built, place, out, options, tools);
    // Its lessons say why their code is the way it is, and two units of their own tell the rest.
    const told = story && { story, units: buildStoryUnits(story, index, buildStoryQuestions(story, index, { seed }), files) };
    const { course, history, trouble } = await withRealChange(buildCourse(index, files, { tour, seed, questions: buildQuestions(index, files, { tour, seed }), ...told }), built, place, options, tools);
    if (options.json) return tools.say(JSON.stringify(course));
    const tooLittle = `There is too little code in ${place.name} that Keating can take apart for a course.${unreadIn(built)}`;
    if (!course.units.length) throw new Error(`${tooLittle} ${again("tour", place.name)} shows what there is.`);
    const commit = (sha: string) => { const page = place.link && forgeLink(built.repository, { commit: sha }); return page ? `[commit \`${shortId(sha)}\`](${page})` : `\`git show ${shortId(sha)}\``; };
    const [page, data] = await save(out, { "course.md": courseToMarkdown(course, built, { ...pageOptions(built), commit, history }), "course.json": `${JSON.stringify(course, null, 2)}\n` });
    for (const line of tellCourse(course, index, voice)) tools.say(line);
    if (course.units.every(({ kind }) => kind === "story")) tools.say(["", ...voice.wrap(`${tooLittle} So this one is about its history alone. ${again("tour", place.name)} shows the code there is.`)].join("\n"));
    if (trouble) tools.say(["", ...voice.wrap(`${trouble} So the last unit asks you to look for a change yourself.`)].join("\n"));
    tools.say(`\nThe whole course, with all answers at the end: ${shown(cwd, page!)}\nThe same as data: ${shown(cwd, data!)}`);
    if (!story && place.link) tools.say(`To have why it exists and where it is going in it as well, run ${again("story", place.name)} and then this again.`);
    if (place.link) tools.say(`In the browser it checks your answers and shows what you still know later. Run keating web, and open /code/${repoAddress(place.link)}?view=course there.`);
  },
  async story({ cwd, place, options, tools, voice }) {
    const hasTalk = options["with-issues"] === true;
    if (hasTalk && place.link) throw new Error(`The story of ${place.name} has its issues already. --with-issues is for a folder on this computer.`);
    const built = await read(cwd, place, { ref: options.ref }, tools);
    const { index, files } = built;
    const out = folderFor(cwd, index, options.out);
    const heard = hasTalk ? await keptTalk(out, index) : null;
    const isFresh = heard !== null && tools.now() - Date.parse(heard.readAt) < HOUR;
    const past = place.folder === null ? null : await storyInFolder(built, place.folder, { ...options, "with-issues": hasTalk && !isFresh }, tools);
    const story = (isFresh ? heard : past?.story) ?? await storyOnForge(built, out, tools);
    if (!story.coverage.commits) throw new Error([`Nothing can be told of how ${titleOfSubject(index.repo)} came to be.`, ...story.coverage.gaps].join(" "));
    if (options.json) return tools.say(JSON.stringify(story));
    const questions = buildStoryQuestions(story, index, { seed: options.seed });
    const home = past?.home;
    // On Radicle they are patches and no pull requests, also in the story of a folder.
    const repo = hasTalk && home ? { ...index.repo, kind: home.forge } : index.repo;
    const pushed = past && new Map(past.history.commits.map(({ sha, url = null }) => [sha, url]));
    const address = home ? { ...home, kind: home.forge, name: home.repo } : built.repository;
    const change = (one: StoryChange) => pushed && "commit" in one ? pushed.get(one.commit) ?? null : forgeLink(address, one) ?? null;
    const [page, data] = await save(out, { "story.md": storyToMarkdown(story, { repo }, questions, { ...pageOptions(built), change }), "story.json": `${JSON.stringify(story)}\n` });
    for (const line of tellStory(story, repo, voice)) tools.say(line);
    tools.say(`\nThe whole story, with the words it rests on${questions.length ? ` and ${counted(questions.length, "question")} to check yourself` : ""}: ${shown(cwd, page!)}\nThe same as data: ${shown(cwd, data!)}`);
    const example = changeToSee(story, place.folder !== null);
    if (example) tools.say(`See what one of these changes did: ${again("diff", place.name)} ${example}`);
    if (home && !hasTalk) tools.say(`To have what people said about it on ${FORGES[home.forge].name} in it as well: ${again("story", place.name)}${options.ref ? ` --ref=${options.ref}` : ""} --with-issues`);
  },
  async search({ cwd, place, rest, options, tools, voice }) {
    const query = rest.join(" ").trim();
    if (!query) throw new Error(`search needs something to look for, as in ${again("search", place.name)} retry.`);
    const { index, files } = await read(cwd, place, { ref: options.ref }, tools);
    const results = searchCodebase(index, query, { files, limit: options.limit ?? RESULTS });
    if (options.json) return tools.say(JSON.stringify(results));
    if (!results.length) return tools.say(`Nothing in ${titleOfSubject(index.repo)} matches ${plainText(query)}.`);
    for (const line of tellPlaces(results, voice)) tools.say(line);
  },
  async diff({ cwd, place, rest, options, tools, voice }) {
    const { older, newer, title, why } = await compare(cwd, place, rest, tools);
    const walkthrough = buildChangeWalkthrough(older, newer);
    const bank = buildChangeQuestions(older, newer, walkthrough, { seed: options.seed, count: options.count });
    if (options.json) return tools.say(JSON.stringify({ title, why, walkthrough, questions: bank }));
    if (!walkthrough.steps.length) return tools.say(`${title}: nothing that Keating reads is different.`);
    const [saved] = await save(folderFor(cwd, newer.index, options.out), { "changes.md": changesToMarkdown(walkthrough, bank, title, why, pageOptions(newer)) });
    for (const line of tellChange(walkthrough, title, why, voice)) tools.say(line);
    tools.say(`\nWith the code before and after${bank.questions.length ? `, and ${counted(bank.questions.length, "question")} to check yourself` : ""}: ${shown(cwd, saved!)}`);
  },
};

const inTerminal = (): CodebaseTools => ({
  say: console.log, width: process.stdout.columns || 80, now: Date.now, token: process.env.GITHUB_TOKEN || undefined,
  strong: process.stdout.isTTY && !process.env.NO_COLOR ? (text) => `${color.bold}${text}${color.reset}` : (text) => text,
  // Beside the answer, never in it.
  progress: process.stderr.isTTY ? (line) => { process.stderr.write(`\r\x1b[K${line ?? ""}`); } : () => undefined,
});

export async function codebaseCommand(cwd: string, args: readonly string[], given: Partial<CodebaseTools> = {}): Promise<void> {
  const tools = { ...inTerminal(), ...given };
  const [command, ...rest] = args;
  if (command === "why") {
    const { codebaseWhyCommand } = await import("./codebase-why.js");
    return codebaseWhyCommand(cwd, rest, given);
  }
  if (command === undefined || command === "help" || args.includes("--help") || args.includes("-h")) return tools.say(HELP);
  if (!isCommand(command)) throw new Error(`codebase has no command ${command}. ${seeHelp}`);
  const { words: [name, ...more], options } = readArguments(command, rest);
  if (name === undefined) throw new Error(`${command} needs a repository, as in keating codebase ${command} sindresorhus/ky. ${seeHelp}`);
  const most = command === "diff" ? 2 : command === "search" ? Infinity : 0;
  if (more.length > most) throw new Error(`${command} does not know what to do with ${more[most]}. ${seeHelp}`);
  const place = await findPlace(cwd, name, tools);
  try { await RUN[command]({ cwd, place, rest: more, options, tools, voice: voiceOf(tools) }); } catch (error) { throw explain(error, place); }
}
