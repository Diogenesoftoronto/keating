/**
 * Codebases in a folder on this computer: nobody has to be asked for them, and git beside them knows how they came to
 * be. The shared local source isolates each Git process from the folder's settings.
 */
import { stat } from "node:fs/promises";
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
	if (job.kind === "folder") return readFolder(job, tell);
	if (job.kind === "folder-story") return storyOfFolder(job, tell);
	return whyHere(job.directory, job.place);
}
