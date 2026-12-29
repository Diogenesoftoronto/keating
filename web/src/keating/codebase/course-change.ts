import { courseChange, createGitHubSource, worthPredicting, type CodebaseIndex, type CourseChange, type RepoChange, type RepoSource } from "../../../../shared/codebase/index.js";

/** A commit of this repository to work through, and the question it makes. */
export interface FoundChange {
	change: RepoChange;
	question: CourseChange;
}

/** Subjects to look through for a commit worth a guess. */
const LOOKED_THROUGH = 60;
/** Commits opened before giving up. Each costs one of the sixty requests GitHub allows a visitor each hour. */
const OPENED = 6;

/** The latest small commit that changed code the learner has read about, or undefined when there is none among the recent ones. */
export async function findSmallChange(index: CodebaseIndex, options: { seed?: string; signal?: AbortSignal; source?: Pick<RepoSource, "listCommits" | "readChange"> } = {}): Promise<FoundChange | undefined> {
	const { owner, name, sha, subpath } = index.repo;
	const { signal } = options;
	const source = options.source ?? (owner ? createGitHubSource({ owner, repo: name, ref: sha, subpath }) : undefined);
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
export async function readCourseChange(index: CodebaseIndex, question: CourseChange, signal?: AbortSignal): Promise<FoundChange> {
	const { owner, name } = index.repo;
	return { question, change: await createGitHubSource({ owner: owner!, repo: name }).readChange!({ commit: question.to }, signal) };
}
