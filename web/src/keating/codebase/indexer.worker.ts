import {
	buildChangeQuestions, buildChangeWalkthrough, buildCodebaseIndex, buildCourse, buildQuestions, buildTour, createGitHubSource, diffIndexes, RepoSourceError,
	type ChangeWalkthrough, type CodebaseCourse, type CodebaseIndex, type CodebaseTour, type IndexProgress, type QuestionBank, type RepoChange, type RepoSource, type RepoSourceErrorDetail,
} from "../../../../shared/codebase/index.js";

/** Indexes repositories off the main thread, so the page stays usable while it reads. */

export interface RepoTarget {
	owner: string;
	repo: string;
	ref: string | null;
	refPath: string | null;
	subpath: string;
}

/** An index with as much of its source as this device holds. */
export interface CodebaseCopy {
	index: CodebaseIndex;
	texts: Array<[path: string, text: string]>;
	/** Git blob ids by path. A file with the same id later on is not downloaded again. */
	blobs: Record<string, string>;
}

export interface BuiltCodebase extends CodebaseCopy {
	tour: CodebaseTour;
	questions: QuestionBank;
	course: CodebaseCourse;
	description: string | null;
	defaultBranch: string | null;
}

export interface ReviewedChange {
	change: RepoChange;
	walkthrough: ChangeWalkthrough;
	questions: QuestionBank;
	/** Null when the change adds the first files of a repository. */
	older: CodebaseCopy | null;
	newer: CodebaseCopy;
}

export type IndexerRequest =
	| { kind: "index"; target: RepoTarget }
	/** Indexes the target again and says what changed since `older`. */
	| { kind: "update"; target: RepoTarget; older: CodebaseCopy; tour: CodebaseTour; questions: QuestionBank }
	/** Makes the course for a copy that has none yet, reading what it lacks of the source first. */
	| { kind: "course"; target: RepoTarget; copy: CodebaseCopy; tour: CodebaseTour; questions: QuestionBank }
	/** Compares the two sides of a commit or pull request. `nearby` is any index of the repository, for the files it shares. */
	| { kind: "change"; target: RepoTarget; change: { pull: number } | { commit: string }; nearby?: CodebaseCopy; tour?: CodebaseTour; questions?: QuestionBank };

export interface IndexerResults {
	index: BuiltCodebase;
	update: { codebase: BuiltCodebase; walkthrough: ChangeWalkthrough };
	course: { course: CodebaseCourse; texts: CodebaseCopy["texts"] };
	change: ReviewedChange;
}

/** `side` tells the two indexes of a change apart. */
export type IndexerProgress = IndexProgress & { side?: "before" | "after" };

export type IndexerReply =
	| { kind: "progress"; progress: IndexerProgress }
	| { kind: "done"; result: IndexerResults[keyof IndexerResults] }
	| { kind: "failed"; message: string; detail?: RepoSourceErrorDetail };

/** Progress is for people: ten reports a second say as much as a thousand. */
const REPORT_EVERY_MS = 100;
/** Older versions of changed files worth fetching to show a before beside the after. */
const MAX_BEFORE_FILES = 60;
/** Files read to make a course for a prepared copy, the most used first. */
const MAX_COURSE_FILES = 400;
const FETCHES_AT_ONCE = 6;

const reply = (message: IndexerReply) => (self as unknown as Worker).postMessage(message);

function knownTexts(...copies: Array<CodebaseCopy | undefined>): Map<string, string> {
	const known = new Map<string, string>();
	for (const copy of copies) for (const [path, text] of copy?.texts ?? []) {
		const blob = copy!.blobs[path];
		if (blob) known.set(blob, text);
	}
	return known;
}

async function read(source: RepoSource, known: ReadonlyMap<string, string>, side?: "before" | "after") {
	let last: { phase: string; at: number } | undefined;
	const { index, files, repository, blobs } = await buildCodebaseIndex(source, {
		known,
		onProgress(progress) {
			const at = performance.now();
			if (last?.phase === progress.phase && at - last.at < REPORT_EVERY_MS && progress.filesDone < progress.filesTotal) return;
			last = { phase: progress.phase, at };
			reply({ kind: "progress", progress: side ? { ...progress, side } : progress });
		},
	});
	return { index, files, repository, copy: { index, texts: [...files], blobs: Object.fromEntries(blobs) } satisfies CodebaseCopy };
}

async function build(target: RepoTarget, known: ReadonlyMap<string, string>) {
	const { index, files, repository, copy } = await read(createGitHubSource(target), known);
	const tour = buildTour(index, files);
	const questions = buildQuestions(index, files, { tour });
	const codebase: BuiltCodebase = { ...copy, tour, questions, course: buildCourse(index, files, { tour, questions }), description: repository.description, defaultBranch: repository.defaultBranch };
	return { codebase, files };
}

/** The text of a copy with some of its missing files read as well. A file that cannot be read is left out. */
async function fillTexts(copy: CodebaseCopy, wanted: readonly string[], most: number, target: RepoTarget): Promise<Map<string, string>> {
	const texts = new Map(copy.texts);
	const missing = wanted.filter((path) => !texts.has(path)).slice(0, most);
	const source = createGitHubSource({ owner: target.owner, repo: target.repo, ref: copy.index.repo.sha });
	const next = async (): Promise<void> => {
		for (let path = missing.pop(); path !== undefined; path = missing.pop()) {
			const text = await source.readText(path).catch(() => undefined);
			if (text !== undefined) texts.set(path, text);
		}
	};
	await Promise.all(Array.from({ length: FETCHES_AT_ONCE }, next));
	return texts;
}

/** A gallery copy holds no source, so what the changed files used to say is fetched before comparing. */
function beforeTexts(older: CodebaseCopy, newer: CodebaseIndex, target: RepoTarget): Promise<Map<string, string>> {
	const { files } = diffIndexes(older.index, newer);
	return fillTexts(older, [...files.modified, ...files.removed, ...files.moved.map((move) => move.from)], MAX_BEFORE_FILES, target);
}

async function courseFor({ target, copy, tour, questions }: Extract<IndexerRequest, { kind: "course" }>): Promise<IndexerResults["course"]> {
	const { index } = copy;
	const byUse = [...index.files].sort((a, b) => b.rank - a.rank).map((file) => file.path);
	const files = await fillTexts(copy, byUse, MAX_COURSE_FILES, target);
	if (!files.size) throw new Error("The source of this repository could not be read.");
	return { course: buildCourse(index, files, { tour, questions }), texts: [...files] };
}

async function run(request: IndexerRequest): Promise<IndexerResults[keyof IndexerResults]> {
	const { target } = request;
	if (request.kind === "index") return (await build(target, new Map())).codebase;
	if (request.kind === "course") return courseFor(request);
	if (request.kind === "update") {
		const { codebase, files } = await build(target, knownTexts(request.older));
		const older = { index: request.older.index, files: await beforeTexts(request.older, codebase.index, target) };
		return { codebase, walkthrough: buildChangeWalkthrough(older, { index: codebase.index, files }, { tour: request.tour, questions: request.questions }) };
	}
	const at = (sha: string) => createGitHubSource({ owner: target.owner, repo: target.repo, ref: sha, subpath: target.subpath });
	const change = await createGitHubSource({ owner: target.owner, repo: target.repo }).readChange!(request.change);
	const newer = await read(at(change.to), knownTexts(request.nearby), "after");
	const older = change.from ? await read(at(change.from), knownTexts(request.nearby, newer.copy), "before") : undefined;
	const walkthrough = buildChangeWalkthrough(older, newer, { tour: request.tour, questions: request.questions });
	return { change, walkthrough, questions: buildChangeQuestions(older, newer, walkthrough), older: older?.copy ?? null, newer: newer.copy };
}

self.addEventListener("message", (event: MessageEvent<IndexerRequest>) => {
	run(event.data).then((result) => reply({ kind: "done", result }), (error: unknown) => reply({
		kind: "failed",
		message: error instanceof Error ? error.message : String(error),
		...(error instanceof RepoSourceError ? { detail: error.detail } : {}),
	}));
});
