/**
 * Codebases in a folder on this computer: nobody has to be asked for them, and git beside them knows how they came to
 * be. This runs in a thread of its own, which also keeps the settings of one folder away from all others.
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import {
	buildCodebaseIndex, buildCourse, buildQuestions, buildStory, buildTour, CODEBASE_ANALYSER_VERSION,
	type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type CodebaseTour, type IndexProgress, type QuestionBank,
} from "../../../shared/codebase/index.js";
import { readFolderHistory } from "../../../src/core/codebase-story.js";
import { createLocalSource } from "../../../src/core/codebase-source.js";
import { whyHere, type WhyAnswer } from "../../../src/core/codebase-why.js";

export type FolderJob =
	/** Answers null when the folder is as it was when `known` was read. */
	| { kind: "folder"; directory: string; known?: { sha: string; analyser: number } }
	| { kind: "folder-story"; directory: string; index: CodebaseIndex; texts: Array<[string, string]> }
	| { kind: "folder-why"; directory: string; place: string };

export interface ReadFolder {
	index: CodebaseIndex;
	texts: Array<[string, string]>;
	tour: CodebaseTour;
	questions: QuestionBank;
	course: CodebaseCourse;
}
export interface FolderResults { folder: ReadFolder | null; "folder-story": CodebaseStory | null; "folder-why": WhyAnswer }

/**
 * A folder can bring settings for git that name programs, and git runs these when somebody only looks at the files.
 * They are taken back for this thread. What learners have set for all of their folders stays.
 */
async function disarmGit(directory: string) {
	const { stdout } = await promisify(execFile)("git", ["-C", directory, "config", "--list", "--show-scope", "--name-only", "-z"]).catch(() => ({ stdout: "" }));
	const words = stdout.split("\0");
	const filters = words.filter((name, at) => at % 2 === 1 && /^(?:local|worktree)$/.test(words[at - 1]!) && /^filter\./i.test(name));
	const taken = [["core.fsmonitor", "false"], ...filters.map((name) => [name, /\.required$/i.test(name) ? "false" : ""])];
	taken.forEach(([name, value], at) => Object.assign(process.env, { [`GIT_CONFIG_KEY_${at}`]: name, [`GIT_CONFIG_VALUE_${at}`]: value }));
	// What a partial clone left out would come from the network, and by a program that the folder may name.
	Object.assign(process.env, { GIT_CONFIG_COUNT: String(taken.length), GIT_NO_LAZY_FETCH: "1" });
}

const EVERY_MS = 100;

async function readFolder({ directory, known }: Extract<FolderJob, { kind: "folder" }>, tell: (progress: IndexProgress) => void): Promise<ReadFolder | null> {
	if (!await stat(directory).then((found) => found.isDirectory(), () => false)) throw new Error(`There is no folder ${directory}.`);
	const source = createLocalSource(directory);
	if (known?.analyser === CODEBASE_ANALYSER_VERSION && (await source.describe()).sha === known.sha) return null;
	let last = { at: 0, phase: "" };
	const { index, files } = await buildCodebaseIndex(source, {
		onProgress(progress) {
			if (progress.phase === last.phase && Date.now() - last.at < EVERY_MS && progress.filesDone < progress.filesTotal) return;
			last = { at: Date.now(), phase: progress.phase };
			tell(progress);
		},
	});
	if (!index.files.length) throw new Error("There is nothing to read in this folder.");
	const tour = buildTour(index, files);
	const questions = buildQuestions(index, files, { tour });
	return { index, texts: [...files], tour, questions, course: buildCourse(index, files, { tour, questions }) };
}

async function storyOfFolder({ directory, index, texts }: Extract<FolderJob, { kind: "folder-story" }>, tell: (progress: IndexProgress) => void): Promise<CodebaseStory | null> {
	const past = await readFolderHistory(directory, { now: Date.now, onCommits: (count) => tell({ phase: "listing", filesDone: count, filesTotal: 0, bytesDone: 0, bytesTotal: 0 }) });
	// A folder that the repository around it ignores is a project of its own.
	const story = past.subpath === index.repo.subpath ? buildStory(index, new Map(texts), past.history) : null;
	return story?.coverage.commits ? story : null;
}

export async function doInFolder(job: FolderJob, tell: (progress: IndexProgress) => void): Promise<FolderResults[FolderJob["kind"]]> {
	await disarmGit(job.directory);
	if (job.kind === "folder") return readFolder(job, tell);
	if (job.kind === "folder-story") return storyOfFolder(job, tell);
	return whyHere(job.directory, job.place);
}
