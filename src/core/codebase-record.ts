/**
 * What a learner did with each repository they study here, in
 * `.keating/state/codebases/`, one file for each. The rules it follows are
 * those of the web app, in `shared/codebase/progress.ts`; this only keeps it.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { recordQuizResult, updateLearnerState } from "./learner-state.js";
import { learnerStatePath, stateDir } from "./paths.js";
import { saveJsonState, withLock } from "./state-file.js";
import { resolveTopic } from "./topics.js";
import { emptyProgress, repositoryKey, repositoryName, repositoryTopic, type CodebaseProgress } from "../../shared/codebase/progress.js";
import type { RepoIdentity } from "../../shared/codebase/types.js";
import { topicSlug } from "../../shared/pedagogy/topic-slug.js";

export interface CodebaseRecord {
  version: 1;
  /** What to type to open it again: an address, or the whole path of a folder. */
  name: string;
  /** What it is called on screen. */
  title: string;
  /** Null for one on a forge. */
  folder: string | null;
  /** ISO-8601. */
  openedAt: string;
  progress: CodebaseProgress;
}

export const codebaseRecordsDir = (cwd: string) => join(stateDir(cwd), "codebases");
/** One folder can hold two copies of a repository, so a folder goes by its path. */
export const codebaseRecordKey = (repo: RepoIdentity, folder: string | null) => folder === null ? repositoryKey(repo) : [folder, repo.subpath].filter(Boolean).join("/");

const recordPath = (cwd: string, key: string) => join(codebaseRecordsDir(cwd), `${topicSlug(key, 160) || "repository"}.json`);

function readRecord(value: unknown): CodebaseRecord {
  const { version, name, title, folder, openedAt, progress } = (value ?? {}) as Partial<CodebaseRecord>;
  const isMap = (one: unknown) => typeof one === "object" && one !== null && !Array.isArray(one);
  if (version !== 1 || typeof name !== "string" || typeof title !== "string" || (folder !== null && typeof folder !== "string") || !Number.isFinite(Date.parse(openedAt ?? ""))
    || !progress || typeof progress.key !== "string" || !isMap(progress.stops) || !isMap(progress.questions) || !Array.isArray(progress.changed)
    || (progress.course !== undefined && !(isMap(progress.course.activities) && isMap(progress.course.sittings)))) throw new Error("This is no record of a codebase.");
  return value as CodebaseRecord;
}

const load = async (path: string) => readRecord(JSON.parse(await readFile(path, "utf8")));

/** Every repository studied here, the latest first. One whose file cannot be read is left out, and its file is left alone. */
export async function listCodebaseRecords(cwd: string): Promise<CodebaseRecord[]> {
  const names = await readdir(codebaseRecordsDir(cwd)).catch(() => []);
  const records = await Promise.all(names.filter((name) => name.endsWith(".json")).map((name) => load(join(codebaseRecordsDir(cwd), name)).catch(() => null)));
  return records.filter((record) => record !== null).sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt));
}

/** Changes what is kept of one repository, one writer at a time. The first change begins the record. */
export async function changeCodebaseRecord(
  cwd: string, { repo, name, folder }: { repo: RepoIdentity; name: string; folder: string | null }, change: (record: CodebaseRecord) => CodebaseRecord, now: number,
): Promise<CodebaseRecord> {
  const key = codebaseRecordKey(repo, folder);
  const path = recordPath(cwd, key);
  return withLock(`${path}.lock`, "This codebase is being studied in another window. Try again in a moment.", async () => {
    const before = await load(path).catch((): CodebaseRecord => ({ version: 1, name, title: repositoryName(repo), folder, openedAt: new Date(now).toISOString(), progress: emptyProgress(key, repo.sha, now) }));
    const after = change(before);
    await saveJsonState(path, after, readRecord);
    return after;
  }, 5_000);
}

/** Writes answers given without help into the learner's own record, as one quiz about the repository. */
export async function recordCodebaseQuiz(cwd: string, repo: RepoIdentity, credits: readonly number[], id: string): Promise<void> {
  if (!credits.length) return;
  await updateLearnerState(learnerStatePath(cwd), (state) => recordQuizResult(state, resolveTopic(repositoryTopic(repo)).slug, credits.reduce((sum, one) => sum + one, 0), credits.length, id));
}
