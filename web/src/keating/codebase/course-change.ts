import { courseChange, createRepoSource, targetOf, worthPredicting, type CodebaseIndex, type CourseChange, type LocatedRepo, type RepoChange, type RepoSource } from "../../../../shared/codebase/index.js";

/** A commit of this repository to work through, and the question it makes. */
export interface FoundChange {
	change: RepoChange;
	question: CourseChange;
}

/** Subjects to look through for a commit worth a guess. */
const LOOKED_THROUGH = 60;
/** Commits opened before giving up. Each costs one of the sixty requests GitHub allows a visitor each hour. */
const OPENED = 6;

/** The latest small commit that changed code the learner has read about, or undefined when there is none among the recent ones. `repo` is the copy that was opened: it can know where the repository is, which the index does not. */
export async function findSmallChange(repo: LocatedRepo, index: CodebaseIndex, options: { seed?: string; signal?: AbortSignal; source?: Pick<RepoSource, "listCommits" | "readChange"> } = {}): Promise<FoundChange | undefined> {
	const { signal } = options;
	const target = targetOf(repo);
	const source = options.source ?? (target ? createRepoSource(target) : undefined);
	if (!source?.listCommits || !source.readChange) return undefined;
	const commits = await source.listCommits(LOOKED_THROUGH, signal);
	for (const commit of commits.filter(({ subject }) => worthPredicting(subject)).slice(0, OPENED)) {
		const change = await source.readChange({ commit: commit.sha }, signal);
		const question = courseChange(index, change, options.seed);
		if (question) return { change, question };
	}
	return undefined;
}

/** The commit a course names already, read again for what it did. */
export async function readCourseChange(repo: LocatedRepo, question: CourseChange, signal?: AbortSignal): Promise<FoundChange> {
	return { question, change: await createRepoSource(targetOf(repo, { ref: null, subpath: "" })!).readChange!({ commit: question.to }, signal) };
}

/** One stretch of a patch, as the lines before and after it. */
export interface Hunk {
	before: { text: string; startLine: number };
	after: { text: string; startLine: number };
}

/** The stretches of a unified diff. The lines come with their numbers on both sides of the change. */
export function hunksOf(patch: string): Hunk[] {
	const hunks: Array<{ before: string[]; after: string[]; from: number; to: number }> = [];
	for (const line of patch.split("\n")) {
		const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (head) { hunks.push({ before: [], after: [], from: Number(head[1]), to: Number(head[2]) }); continue; }
		const hunk = hunks.at(-1);
		// "\\ No newline at end of file" says something about the line above and is none itself.
		if (!hunk || line.startsWith("\\")) continue;
		if (!line.startsWith("+")) hunk.before.push(line.slice(1));
		if (!line.startsWith("-")) hunk.after.push(line.slice(1));
	}
	return hunks.map(({ before, after, from, to }) => ({ before: { text: before.join("\n"), startLine: from }, after: { text: after.join("\n"), startLine: to } }));
}
