/**
 * The codebases that are open: each with its index, its texts, its history and the learner's place, for all that an
 * app asks about it. Opening one goes the way of the web app (`library.ts`), and a folder on this computer beside it.
 */
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import {
	CODEBASE_ANALYSER_VERSION, FORGES, forgeLink, isForge, isStoryOf, parseRepoRef, repoAddress, targetOf,
	type CodebaseCourse, type CodebaseStory, type LocatedRepo, type RepoRef,
} from "../../../shared/codebase/index.js";
import { linkedFile, linkedPath, linkName, progressKey, repositoryKey, repositoryName, savedSplat, wholeRepository } from "../../../web/src/keating/codebase/address.js";
import { historyOf, type CodeHistory } from "../../../web/src/keating/codebase/history.js";
import type { IndexerProgress } from "../../../web/src/keating/codebase/indexer.js";
import { createTexts, explainFailure, makeCourse, openCodebase, updateCodebase, type CodeTexts, type OpenFailure, type OpenStage, type StorySearch } from "../../../web/src/keating/codebase/library.js";
import { codebaseMap, type CodebaseMap } from "../../../web/src/keating/codebase/map.js";
import { createNavigator, type CodebaseNavigator } from "../../../web/src/keating/codebase/navigate.js";
import { afterUpdate, emptyProgress, type CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { createStoryReading, type Reading } from "../../../web/src/keating/codebase/story-reading.js";
import { fileTree, type TreeFolder } from "../../../web/src/keating/codebase/tree.js";
import { languageName, plural } from "../../../web/src/components/codebase/labels.js";
import type { FolderResults } from "./folder.js";
import { listCodebases, loadCodebase, loadStory, loadTexts, saveCodebase, saveStory, saveTexts, snapshotId, touchCodebase, type Kept, type ShelfEntry } from "./shelf.js";
import { runInFolder } from "./threads.js";

export type Tell = (stage: Stage) => void;
export interface Work { signal: AbortSignal; tell: Tell }
/** How far something is that takes a while. */
export interface Stage { name?: string; steps: Array<{ doing: string; state: "done" | "now" | "later"; note?: string; done?: number; total?: number }>; note?: string }

/** What went wrong, for the learner, and what they can do. */
export interface Failure { title: string; message: string; retry: boolean; folders?: Array<{ name: string; link: string }> }
export class Trouble extends Error {
	constructor(readonly failure: Failure) { super(failure.message); }
}

const FOLDER = "folder:";
/** Repositories held in memory at once. */
const HELD = 3;

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
const STEPS = [
	{ phases: ["resolving", "listing"], doing: "Finding the files" }, { phases: ["fetching"], doing: "Reading them" },
	{ phases: ["analysing"], doing: "Finding what each one defines" }, { phases: ["linking"], doing: "Working out how they connect" },
];

/** The four steps of reading a repository, in the web app's words. */
export function stageOf(stage: OpenStage): Stage {
	const progress = stage.kind === "indexing" ? stage.progress : null;
	const at = progress ? STEPS.findIndex(({ phases }) => phases.includes(progress.phase)) : stage.kind === "looking" ? -1 : 0;
	const steps = STEPS.map(({ doing }, index): Stage["steps"][number] => ({
		doing, state: index < at ? "done" : index === at ? "now" : "later",
		...(index === at && progress?.received !== undefined ? { note: `${megabytes(progress.received)} so far` } : {}),
		...(index === at && progress && progress.filesTotal > 0 ? { note: `${progress.filesDone.toLocaleString()} of ${plural(progress.filesTotal, "file")}`, done: progress.filesDone, total: progress.filesTotal } : {}),
	}));
	const { side } = progress ?? {};
	return { steps, ...(side ? { note: side === "after" ? "First the code as it is after the change, then as it was before." : "Now the code as it was before the change." } : {}) };
}

/** The web app sends learners to the command line for what a page cannot read. This app can open a folder. */
const FOR_APPS: Array<[RegExp, string]> = [
	[/Private repositories cannot be read from the browser: run `[^`]+` in a local checkout instead\./, "Private repositories cannot be read from here: open a folder with your own copy of it instead."],
	[/Run `[^`]+` in a local checkout instead\./, "Open a folder with your own copy of it instead."],
];

export function failureOf(error: unknown, ref: RepoRef | null): Failure {
	if (error instanceof Trouble) return error.failure;
	if (!ref) return { title: "This folder could not be read", message: error instanceof Error ? error.message : String(error), retry: true };
	const { folders, title, message, retry }: OpenFailure = explainFailure(error, ref);
	return {
		title: title === "Too big to read in a page" ? "Too big to read" : title, retry, message: FOR_APPS.reduce((text, [web, here]) => text.replace(web, here), message),
		...(folders ? { folders: folders.map((folder) => ({ name: folder, link: repoAddress({ ...wholeRepository(ref), ref: "HEAD", subpath: folder }) })) } : {}),
	};
}

/** One codebase at one commit, with everything that is asked about it. */
export interface Study {
	codebase: Kept;
	/** What the learner asked for. */
	ref: RepoRef | null;
	progressKey: string;
	texts: CodeTexts;
	navigator: CodebaseNavigator;
	map: CodebaseMap;
	tree: TreeFolder;
	/** What people wrote about single files; absent for a folder, where git knows it, and where a forge cannot say it. */
	history: CodeHistory | undefined;
	story: StoryKeeper;
	course: () => Promise<CodebaseCourse>;
	/** The file a link led to, or the one it named that is not here. */
	at?: { path: string; startLine?: number; endLine?: number; isMissing?: boolean };
}

/** The history of a repository as a whole: what is known of it, and one reading that everyone can wait for. */
export interface StoryKeeper {
	current(): Reading;
	canRead: boolean;
	/** Finds what is kept, and reads it when nothing is and nobody has to be spared. Settles when there is an answer. */
	look(): Promise<void>;
	read(): Promise<void>;
	ask(): Promise<StorySearch>;
	stop(): void;
}

/** Where a folder on this computer lies, by the key of what was done with it. */
export const ownFolder = (key: string) => (key.startsWith(FOLDER) ? key.slice(FOLDER.length) : undefined);

/** Settles once a reading of the web app's kind stands still. */
function keeperOf(codebase: Kept): StoryKeeper {
	const reading = createStoryReading(codebase);
	const rest = () => new Promise<void>((settle) => {
		const look = () => { if (!["looking", "reading"].includes(reading.current().status)) { leave(); settle(); } };
		const leave = reading.subscribe(look);
		look();
	});
	return {
		current: reading.current, canRead: targetOf(codebase.repo) !== null,
		async look() { reading.look(true); await rest(); },
		async read() { const done = rest(); reading.read(); await done; await rest(); },
		ask: reading.ask, stop: reading.stop,
	};
}

/** The same for a folder. Git answers without being asked over a network, so nothing has to be spared. */
function keeperOfFolder(codebase: Kept, directory: string): StoryKeeper {
	let reading: Reading = { status: "looking" };
	let job: Promise<StorySearch> | undefined;
	const stop = new AbortController();
	const { index } = codebase.documents;
	const begin = (isAgain: boolean) => job = (async (): Promise<StorySearch> => {
		const before = reading.story;
		reading = { status: "reading", ...(before ? { story: before } : {}) };
		try {
			const kept = isAgain ? undefined : await loadStory(codebase.key);
			let story: CodebaseStory | null | undefined = kept && isStoryOf(index, kept) ? kept : undefined;
			if (!story) {
				story = await runInFolder({ kind: "folder-story", directory, index, texts: [...await loadTexts(snapshotId(codebase.repo))] }, { signal: stop.signal });
				if (story) void saveStory(codebase.key, story);
			}
			const why = `No commit has changed ${directory}, so nothing is on record of how it came to be.`;
			reading = story ? { status: "ready", story } : { status: "unread", why };
			return story ? { story } : { why };
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			reading = before ? { status: "failed", story: before, failure: { title: "Git could not read it", message: why, retry: true } } : { status: "unread", why };
			return before ? { story: before } : { why };
		}
	})();
	return {
		current: () => reading, canRead: true,
		async look() { await (job ?? begin(false)); },
		async read() { await begin(true); },
		ask: () => job ?? begin(false),
		stop: () => stop.abort(),
	};
}

const held = new Map<string, Study>();

function study(codebase: Kept, ref: RepoRef | null): Study {
	const { key, repo, documents: { index } } = codebase;
	const before = held.get(key);
	const directory = codebase.folder;
	const isSame = before && before.codebase.repo.sha === repo.sha && before.codebase.documents.index.analyser === index.analyser;
	if (before && !isSame) before.story.stop();
	const navigator = isSame ? before.navigator : createNavigator(index);
	const target = ref ? linkedFile(ref, (path) => navigator.file(path) !== undefined) : undefined;
	const missing = ref?.file && !target && ref.file !== repo.subpath ? linkedPath(ref, codebase.ref) : undefined;
	let made: Promise<CodebaseCourse> | undefined;
	const next: Study = {
		...(isSame ? before : {
			codebase, navigator, texts: createTexts(repo), map: codebaseMap(index), tree: fileTree(index.files),
			history: directory ? undefined : historyOf(repo), story: directory ? keeperOfFolder(codebase, directory) : keeperOf(codebase),
			course: () => made ??= codebase.documents.course ? Promise.resolve(codebase.documents.course) : makeCourse(codebase).catch((error: unknown) => { made = undefined; throw error; }),
		}),
		ref, progressKey: ref ? progressKey(ref, repo) : key,
	};
	delete next.at;
	if (target) next.at = { path: target, ...(ref?.lines ? { startLine: ref.lines.start, endLine: ref.lines.end } : {}) };
	else if (missing) next.at = { path: missing, isMissing: true };
	held.delete(key);
	held.set(key, next);
	for (const [name, old] of [...held].slice(0, -HELD)) { old.story.stop(); held.delete(name); }
	return next;
}

/** The codebase that a request is about. It is on the shelf, even when it had to leave the memory. */
export async function known(key: unknown): Promise<Study> {
	const open = typeof key === "string" ? held.get(key) : undefined;
	if (open) return open;
	const kept = typeof key === "string" ? await loadCodebase(key) : undefined;
	if (!kept) throw new Error("This codebase is not open.");
	return study(kept, null);
}

export const forget = (key: string) => { held.get(key)?.story.stop(); held.delete(key); };

function shelvedFolder(directory: string, { index, tour, questions, course }: NonNullable<FolderResults["folder"]>): Kept {
	const now = Date.now();
	return {
		key: FOLDER + directory, folder: directory, repo: index.repo as LocatedRepo, ref: null, defaultBranch: null, description: index.packages.find(({ path, description }) => description && !path.includes("/"))?.description ?? null, origin: "indexed",
		languages: index.stats.languages.map(({ language }) => language), files: index.stats.analysedFiles, lines: index.stats.lines, units: course.units.map(({ id }) => id), questions: questions.questions.length,
		savedAt: now, openedAt: now, checkedAt: now, documents: { index, tour, questions, course, updates: [], blobs: {} },
	};
}

/** Opens a folder: from the copy when nothing in it has changed, or when it is not there any more. */
export async function openFolder(asked: string, { signal, tell }: Work): Promise<Study> {
	const directory = resolve(asked.replace(/^~(?=[\\/]|$)/, homedir()));
	const name = basename(directory);
	const show = (stage: OpenStage) => tell({ ...stageOf(stage), name });
	show({ kind: "looking" });
	try {
		const kept = await loadCodebase(FOLDER + directory).catch(() => undefined);
		// Without its texts a copy is only half of one.
		const known = kept && (await loadTexts(snapshotId(kept.repo))).size > 0 ? { sha: kept.repo.sha, analyser: kept.documents.index.analyser } : undefined;
		const read = await runInFolder({ kind: "folder", directory, ...(known ? { known } : {}) }, { signal, onProgress: (progress: IndexerProgress) => show({ kind: "indexing", progress }) }).catch((error: unknown) => {
			if (signal.aborted || !known || !(error instanceof Error) || !error.message.startsWith("There is no folder")) throw error;
			return null;
		});
		if (!read) {
			void touchCodebase(kept!.key, { openedAt: Date.now() });
			return study(kept!, null);
		}
		const codebase = shelvedFolder(directory, read);
		await saveCodebase(codebase).then(() => saveTexts(snapshotId(codebase.repo), read.texts)).catch(() => { /* A full disk only makes the next start slower. */ });
		return study(codebase, null);
	} catch (error) {
		signal.throwIfAborted();
		throw new Trouble(failureOf(error, null));
	}
}

const linked = (link: string) => parseRepoRef(link.trim().replace(/^(?:https?:\/\/)?(?:www\.)?keating\.help\/code\//i, "").replace(/[?](?:view|path|lines|stop|chat)=.*$/, ""));

/** Whether what a learner wrote leads to a repository or to a folder, before anything is opened. */
export function destination(written: string): { link: string } | { problem: string } {
	const link = written.trim();
	if (ownFolder(link) !== undefined) return { link };
	if (/^(?:~?[\\/]|~$|[a-z]:[\\/])/i.test(link)) return { link: FOLDER + resolve(link.replace(/^~(?=[\\/]|$)/, homedir())) };
	const parsed = linked(link);
	return parsed.ok ? { link } : { problem: parsed.message };
}

/** Opens what a learner pasted, or what the shelf calls a codebase. */
export async function open(link: string, work: Work): Promise<Study> {
	const directory = ownFolder(link);
	if (directory !== undefined) return openFolder(directory, work);
	const parsed = linked(link);
	if (!parsed.ok) throw new Trouble({ title: "That is no link to a repository", message: parsed.message, retry: false });
	const { ref } = parsed;
	const name = linkName(ref);
	try {
		return study(await openCodebase(ref, { signal: work.signal, onStage: (stage) => work.tell({ ...stageOf(stage), name }) }), ref);
	} catch (error) {
		work.signal.throwIfAborted();
		throw new Trouble(failureOf(error, ref));
	}
}

/** Reads it again where it has moved on. What the learner did is carried over. */
export async function update(study: Study, progress: CodebaseProgress | undefined, work: Work): Promise<{ study: Study; progress?: CodebaseProgress; hasMoved: boolean }> {
	const { codebase } = study;
	if (codebase.folder) {
		const next = await openFolder(codebase.folder, work);
		return { study: next, hasMoved: next.codebase.repo.sha !== codebase.repo.sha };
	}
	const ref = targetOf(codebase.repo, { ref: codebase.ref });
	try {
		const next = await updateCodebase(codebase, { signal: work.signal, onProgress: (step) => work.tell({ ...stageOf({ kind: "indexing", progress: step }), name: repositoryName(codebase.repo) }) });
		const hasMoved = next.repo.sha !== codebase.repo.sha;
		return { study: reopened(next, study), hasMoved, ...(hasMoved && progress && next.documents.updates[0] ? { progress: afterUpdate(progress, next.documents.updates[0], Date.now()) } : {}) };
	} catch (error) {
		work.signal.throwIfAborted();
		throw new Trouble(failureOf(error, (study.ref ?? ref) as RepoRef));
	}
}
const reopened = (codebase: Kept, before: Study): Study => {
	const next = study(codebase, before.ref);
	next.progressKey = before.progressKey;
	return next;
};

const MARKS: Record<string, string> = { github: "cat", tangled: "sheep", radicle: "sprout" };
export const forgeMark = ({ kind }: Pick<LocatedRepo, "kind">) => isForge(kind) ? { name: FORGES[kind].name, glyph: MARKS[kind]! } : { name: "On this computer", glyph: "folder" };

/** The address that opens an entry of the shelf again. */
export const linkOf = (entry: Pick<ShelfEntry, "key" | "repo" | "ref" | "defaultBranch">) => ownFolder(entry.key) === undefined ? savedSplat(entry) : entry.key;

/** What every view shows about the codebase it is in. */
export function about({ codebase, ref, progressKey, at, story }: Study) {
	const { repo, folder, documents: { index, updates } } = codebase;
	const url = forgeLink(repo) ?? null;
	return {
		key: codebase.key, link: linkOf(codebase), name: repositoryName(repo), title: index.readme?.title || repo.name, commit: repo.sha.slice(0, 7), sha: repo.sha, isChanged: repo.dirty === true,
		place: folder ?? repo.subpath ?? "", folder: folder ?? null, branch: codebase.ref, forge: { ...forgeMark(repo), url }, description: codebase.description ?? index.readme?.summary ?? "",
		languages: codebase.languages.slice(0, 2).map(languageName), files: codebase.files, lines: codebase.lines, stops: codebase.units?.length ?? 0, questions: codebase.questions, updates: updates.length,
		analyser: CODEBASE_ANALYSER_VERSION, progressKey, emptyProgress: emptyProgress(progressKey, repo.sha, Date.now()), at: at ?? null,
		first: codebase.documents.tour.stops[0]?.path ?? index.files[index.entryPoints[0]?.file ?? 0]?.path ?? null, hasStory: story.current().story !== undefined, canUpdate: ref !== null || folder !== undefined || targetOf(repo) !== null,
		chat: `codebase:${folder ? codebase.key : repositoryKey(repo)}`,
	};
}
export { listCodebases };
