import {
	askOnce, buildChangeQuestions, buildChangeWalkthrough, buildCodebaseIndex, buildCourse, buildQuestions, buildStory, buildTour, CODEBASE_ANALYSER_VERSION, createHistoryReader, createRepoSource, diffIndexes, RepoSourceError, sourceBefore, storyDocuments,
	type ChangeWalkthrough, type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type CodebaseTour, type FetchLike, type IndexProgress, type LocatedRepo, type QuestionBank, type RepoChange, type RepoChangeRequest,
	type RepoSource, type RepoSourceErrorDetail, type RepoTarget,
} from "../../../../shared/codebase/index.js";

/** Indexes repositories off the main thread, so the page stays usable while it reads. */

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
	/** The branch, tag or commit that was read, by its whole name; null for the default branch. */
	ref: string | null;
	/** The Radicle seed that answered. */
	host?: string;
}

export interface ReviewedChange {
	/** The repository, as it is after the change. */
	repo: LocatedRepo;
	change: RepoChange;
	walkthrough: ChangeWalkthrough;
	questions: QuestionBank;
	/** Null when the change adds the first files of a repository. */
	older: CodebaseCopy | null;
	newer: CodebaseCopy;
}

export type IndexerRequest =
	| { kind: "index"; target: RepoTarget }
	/** Indexes the target again and says what changed since `older`, or answers null when it is still at the same commit and this Keating would make the same of it. */
	| { kind: "update"; target: RepoTarget; older: CodebaseCopy; tour: CodebaseTour; questions: QuestionBank }
	/** Makes the course for a copy that has none yet, reading what it lacks of the source first. */
	| { kind: "course"; target: RepoTarget; copy: CodebaseCopy; tour: CodebaseTour; questions: QuestionBank }
	/** Reads the past of a copy from its forge: who made it, why, and where it is going. */
	| { kind: "story"; target: RepoTarget; copy: CodebaseCopy }
	/** Compares the two sides of a commit or pull request. `nearby` is any index of the repository, for the files it shares. */
	| { kind: "change"; target: RepoTarget; change: RepoChangeRequest; nearby?: CodebaseCopy; tour?: CodebaseTour; questions?: QuestionBank };

export interface IndexerResults {
	index: BuiltCodebase;
	update: { codebase: BuiltCodebase; walkthrough: ChangeWalkthrough } | null;
	course: { course: CodebaseCourse; texts: CodebaseCopy["texts"] };
	/** `texts` are the files that were read for it and that the copy did not hold. */
	story: { story: CodebaseStory; texts: CodebaseCopy["texts"] };
	change: ReviewedChange;
}

export interface IndexerProgress extends IndexProgress {
	/** Tells the two indexes of a change apart. */
	side?: "before" | "after";
	/** Bytes that have arrived while the files are being listed. Some forges send the whole repository at that point, and only then can its files be counted. */
	received?: number;
}

export type IndexerReply =
	| { kind: "progress"; progress: IndexerProgress }
	| { kind: "done"; result: IndexerResults[keyof IndexerResults] }
	| { kind: "failed"; message: string; detail?: RepoSourceErrorDetail };

/** Progress is for people: ten reports a second say as much as a thousand. */
const REPORT_EVERY_MS = 100;
/** A download has no end in sight to count towards, so its size is only news now and then. */
const RECEIVED_EVERY_MS = 1000;
/** Older versions of changed files worth fetching to show a before beside the after. */
const MAX_BEFORE_FILES = 60;
/** Files read to make a course for a prepared copy, the most used first. */
const MAX_COURSE_FILES = 400;
/** Documents read to tell the story of a prepared copy, the most telling first. */
const MAX_STORY_FILES = 60;
const FETCHES_AT_ONCE = 6;
/** Asking for more files than this one by one is worse, for everyone, than one download of the whole repository. */
const FEW_FILES = 6;

const reply = (message: IndexerReply) => (self as unknown as Worker).postMessage(message);

/** A worker does one job, so what a forge said when it began still holds when it ends. */
const ask = askOnce((url, init) => fetch(url, init));

function knownTexts(...copies: Array<CodebaseCopy | undefined>): Map<string, string> {
	const known = new Map<string, string>();
	for (const copy of copies) for (const [path, text] of copy?.texts ?? []) {
		const blob = copy!.blobs[path];
		if (blob) known.set(blob, text);
	}
	return known;
}

interface Reading {
	source: RepoSource;
	onProgress(progress: IndexProgress): void;
}

/** Opens a repository, and tells the page how the reading of it goes. */
function open(target: RepoTarget, side?: "before" | "after"): Reading {
	let last: { progress: IndexProgress; at: number } | undefined;
	let received = 0;
	const tell = (progress: IndexProgress, more: Partial<IndexerProgress> = {}) => {
		last = { progress, at: performance.now() };
		reply({ kind: "progress", progress: { ...progress, ...more, ...(side ? { side } : {}) } });
	};
	const counted: FetchLike = async (url, init) => {
		const response = await ask(url, init);
		if (!response.body) return response;
		const counting = new TransformStream<Uint8Array, Uint8Array>({
			transform(part, stream) {
				received += part.length;
				if (last?.progress.phase === "listing" && performance.now() - last.at >= RECEIVED_EVERY_MS) tell(last.progress, { received });
				stream.enqueue(part);
			},
		});
		return new Response(response.body.pipeThrough(counting), { status: response.status, headers: response.headers });
	};
	return {
		source: createRepoSource(target, { fetch: counted }),
		onProgress(progress) {
			if (last?.progress.phase === progress.phase && performance.now() - last.at < REPORT_EVERY_MS && progress.filesDone < progress.filesTotal) return;
			tell(progress);
		},
	};
}

async function read({ source, onProgress }: Reading, known: ReadonlyMap<string, string>) {
	const { index, files, repository, blobs, entries } = await buildCodebaseIndex(source, { known, onProgress });
	return { index, files, repository, blobs, entries, copy: { index, texts: [...files], blobs: Object.fromEntries(blobs) } satisfies CodebaseCopy };
}

async function build(reading: Reading, known: ReadonlyMap<string, string>) {
	const { index, files, repository, copy } = await read(reading, known);
	const { description, defaultBranch, ref, host } = repository;
	const tour = buildTour(index, files);
	const questions = buildQuestions(index, files, { tour });
	const codebase: BuiltCodebase = { ...copy, tour, questions, course: buildCourse(index, files, { tour, questions }), description, defaultBranch, ref, ...(host ? { host } : {}) };
	return { codebase, files };
}

/** The text of a copy with some of its missing files read as well. A file that cannot be read is left out. */
async function fillTexts(copy: CodebaseCopy, wanted: readonly string[], most: number, target: RepoTarget): Promise<Map<string, string>> {
	const texts = new Map(copy.texts);
	const missing = wanted.filter((path) => !texts.has(path)).slice(0, most);
	const source = createRepoSource({ ...target, ref: copy.index.repo.sha, refPath: null }, { fetch: ask });
	if (source.bringsText && missing.length > FEW_FILES && !await source.listFiles().then(() => true, () => false)) return texts;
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

async function storyOf({ target, copy }: Extract<IndexerRequest, { kind: "story" }>): Promise<IndexerResults["story"]> {
	const { index } = copy;
	const [files, history] = await Promise.all([fillTexts(copy, storyDocuments(index), MAX_STORY_FILES, target), createHistoryReader({ ...index.repo, host: target.host }, { fetch: ask })!.read()]);
	const held = new Set(copy.texts.map(([path]) => path));
	return { story: buildStory(index, files, history), texts: [...files].filter(([path]) => !held.has(path)) };
}

async function run(request: IndexerRequest): Promise<IndexerResults[keyof IndexerResults]> {
	const { target } = request;
	if (request.kind === "index") return (await build(open(target), new Map())).codebase;
	if (request.kind === "course") return courseFor(request);
	if (request.kind === "story") return storyOf(request);
	if (request.kind === "update") {
		const reading = open(target);
		const { analyser, repo } = request.older.index;
		if (analyser === CODEBASE_ANALYSER_VERSION && (await reading.source.describe()).sha === repo.sha) return null;
		const { codebase, files } = await build(reading, knownTexts(request.older));
		const older = { index: request.older.index, files: await beforeTexts(request.older, codebase.index, target) };
		return { codebase, walkthrough: buildChangeWalkthrough(older, { index: codebase.index, files }, { tour: request.tour, questions: request.questions }) };
	}
	const change = await createRepoSource(target, { fetch: ask }).readChange!(request.change);
	const newer = await read(open({ ...target, ref: change.to }, "after"), knownTexts(request.nearby));
	const before = change.from ? open({ ...target, ref: change.from }, "before") : undefined;
	const older = before && await read({ ...before, source: sourceBefore(change, newer, before.source) }, knownTexts(request.nearby, newer.copy));
	const walkthrough = buildChangeWalkthrough(older, newer, { tour: request.tour, questions: request.questions });
	const { host } = newer.repository;
	return { repo: { ...newer.index.repo, ...(host ? { host } : {}) }, change, walkthrough, questions: buildChangeQuestions(older, newer, walkthrough), older: older?.copy ?? null, newer: newer.copy };
}

self.addEventListener("message", (event: MessageEvent<IndexerRequest>) => {
	run(event.data).then((result) => reply({ kind: "done", result }), (error: unknown) => reply({
		kind: "failed",
		message: error instanceof Error ? error.message : String(error),
		...(error instanceof RepoSourceError ? { detail: error.detail } : {}),
	}));
});
