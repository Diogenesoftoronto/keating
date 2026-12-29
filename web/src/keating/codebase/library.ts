import {
	createGitHubSource, isGalleryCatalogue, validateCodebaseCourse, validateCodebaseIndex, validateCodebaseTour, validateQuestionBank,
	type ChangeWalkthrough, type CodebaseCourse, type GalleryCatalogue, type GalleryEntry, type RepoCommit, type RepoIdentity, type RepoRef,
} from "../../../../shared/codebase/index.js";
import { repositoryKey } from "./address";
import { CodebaseOpenError, runIndexer, type BuiltCodebase, type IndexerOptions, type IndexerProgress, type RepoTarget, type ReviewedChange } from "./indexer";
import { afterUpdate, type CodebaseProgress } from "./progress";
import { loadCodebase, loadProgress, loadText, loadTexts, saveCodebase, saveProgress, saveTexts, snapshotId, touchCodebase, type SavedCodebase } from "./store";

/**
 * Opening a repository: the copy on this device first, then the gallery's
 * prepared index, then an index built here from GitHub. The copy is a cache, so
 * a browser that refuses storage only opens things more slowly.
 */

const GALLERY = "/codebases";
/** How many updates a repository remembers. */
const KEPT_UPDATES = 5;

export type OpenStage = { kind: "looking" } | { kind: "indexing"; progress: IndexerProgress | null };
export interface OpenOptions extends IndexerOptions {
	onStage?: (stage: OpenStage) => void;
	fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
}

let catalogue: Promise<GalleryCatalogue> | null = null;

async function json(url: string, options: OpenOptions): Promise<unknown> {
	const response = await (options.fetch ?? fetch)(url, options.signal ? { signal: options.signal } : undefined);
	if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
	return response.json();
}

/** Repositories prepared in advance. They open without asking GitHub anything. */
export function loadCatalogue(options: OpenOptions = {}): Promise<GalleryCatalogue> {
	catalogue ??= json(`${GALLERY}/index.json`, { ...options, signal: undefined }).then((value) => {
		if (!isGalleryCatalogue(value)) throw new Error("The gallery list could not be read.");
		return value;
	}).catch((error: unknown) => {
		catalogue = null;
		throw error;
	});
	return catalogue;
}

/** Test seam: forget the gallery list. */
export function resetCatalogue() {
	catalogue = null;
}

/** A link to one commit or pull request, which opens as a change to review rather than a repository to read. */
export function changeIn(ref: RepoRef): { pull: number } | { commit: string } | undefined {
	if (ref.pull !== null) return { pull: ref.pull };
	return ref.ref && !ref.refPath && /^[0-9a-f]{7,40}$/i.test(ref.ref) ? { commit: ref.ref } : undefined;
}

const targetOf = (ref: RepoRef): RepoTarget => ({ owner: ref.owner, repo: ref.repo, ref: ref.ref, refPath: ref.refPath, subpath: ref.subpath });

function namesCommit(wanted: string | null, held: { sha: string; ref: string | null; defaultBranch: string | null }): boolean {
	if (wanted === null || wanted === held.defaultBranch) return held.ref === null || held.ref === held.defaultBranch;
	return wanted === held.ref || (/^[0-9a-f]{7,40}$/i.test(wanted) && held.sha.startsWith(wanted.toLowerCase()));
}

function shelved(
	parts: Pick<BuiltCodebase, "index" | "tour" | "questions" | "blobs" | "description" | "defaultBranch"> & { course?: CodebaseCourse }, origin: SavedCodebase["origin"], ref: string | null, updates: ChangeWalkthrough[] = [],
): SavedCodebase {
	const { index, tour, questions, course, blobs } = parts;
	const now = Date.now();
	return {
		key: repositoryKey(index.repo), repo: index.repo, ref, defaultBranch: parts.defaultBranch, description: parts.description, origin,
		languages: index.stats.languages.map((share) => share.language), files: index.stats.analysedFiles, lines: index.stats.lines,
		stops: tour.stops.length, questions: questions.questions.length, savedAt: now, openedAt: now, checkedAt: now,
		documents: { index, tour, questions, ...(course ? { course } : {}), updates, blobs },
	};
}

/** Storage can be full, blocked or private. Reading goes on either way. */
async function keep(codebase: SavedCodebase, texts: BuiltCodebase["texts"] = []): Promise<SavedCodebase> {
	try {
		await saveCodebase(codebase);
		if (texts.length) await saveTexts(snapshotId(codebase.repo), texts);
	} catch { /* The next visit downloads it again. */ }
	return codebase;
}

async function openFromGallery(entry: GalleryEntry, options: OpenOptions): Promise<SavedCodebase> {
	const folder = `${GALLERY}/${entry.owner}/${entry.name}`;
	const [index, tour, questions, course] = await Promise.all([
		...["index", "tour", "questions"].map((name) => json(`${folder}/${name}.json`, options)),
		// A course can be made from the other three, so a copy without one still opens.
		json(`${folder}/course.json`, options).catch(() => undefined),
	]);
	if (!validateCodebaseIndex(index) || !validateCodebaseTour(tour) || !validateQuestionBank(questions)) throw new Error("The prepared copy is from another version of Keating.");
	return shelved({ index, tour, questions, ...(validateCodebaseCourse(course) && course.repo.sha === index.repo.sha ? { course } : {}), blobs: {}, description: entry.description, defaultBranch: entry.defaultBranch }, "gallery", null);
}

/** Makes the course of a copy that came without one, and keeps it with the copy. */
export async function makeCourse(codebase: SavedCodebase, options: IndexerOptions = {}): Promise<CodebaseCourse> {
	const { index, tour, questions, blobs } = codebase.documents;
	const { owner, name, sha, subpath } = codebase.repo;
	const texts = await loadTexts(snapshotId(codebase.repo)).catch(() => new Map<string, string>());
	const made = await runIndexer({ kind: "course", target: { owner: owner!, repo: name, ref: sha, refPath: null, subpath }, copy: { index, blobs, texts: [...texts] }, tour, questions }, options);
	const latest = await loadCodebase(codebase.key).catch(() => undefined);
	// Another tab may have brought the repository up to date in the meantime. Its course is then not this one.
	if (latest?.repo.sha === sha) await keep({ ...latest, documents: { ...latest.documents, course: made.course } }, made.texts.filter(([path]) => !texts.has(path)));
	return made.course;
}

export async function openCodebase(ref: RepoRef, options: OpenOptions = {}): Promise<SavedCodebase> {
	options.onStage?.({ kind: "looking" });
	const key = repositoryKey({ owner: ref.owner, name: ref.repo, subpath: ref.subpath });
	const saved = await loadCodebase(key).catch(() => undefined);
	if (saved && namesCommit(ref.ref, { ...saved, sha: saved.repo.sha })) {
		void touchCodebase(key, { openedAt: Date.now() }).catch(() => undefined);
		return saved;
	}
	if (!ref.subpath) {
		const entries = (await loadCatalogue(options).catch(() => undefined))?.repositories ?? [];
		const entry = entries.find((candidate) => repositoryKey(candidate) === key);
		if (entry && namesCommit(ref.ref, { ...entry, ref: null })) {
			const prepared = await openFromGallery(entry, options).catch((error: unknown) => {
				options.signal?.throwIfAborted();
				console.warn("[keating] The prepared copy could not be used; indexing from GitHub.", error);
			});
			if (prepared) return keep(prepared);
		}
	}
	options.onStage?.({ kind: "indexing", progress: null });
	const built = await runIndexer({ kind: "index", target: targetOf(ref) }, { ...options, onProgress: (progress) => options.onStage?.({ kind: "indexing", progress }) });
	return keep(shelved(built, "indexed", ref.ref), built.texts);
}

/** The commit the repository is at now. Costs two of the sixty requests GitHub allows a visitor each hour. */
export async function currentCommit(codebase: SavedCodebase, signal?: AbortSignal): Promise<string> {
	const { owner, name, subpath } = codebase.repo;
	const { sha } = await createGitHubSource({ owner: owner!, repo: name, ref: codebase.ref, subpath }).describe(signal);
	void touchCodebase(codebase.key, { checkedAt: Date.now() }).catch(() => undefined);
	return sha;
}

/** Reads the repository again and works out what changed since the learner's copy, carrying their progress over. */
export async function updateCodebase(codebase: SavedCodebase, progress: CodebaseProgress | undefined, options: OpenOptions = {}): Promise<{ codebase: SavedCodebase; progress: CodebaseProgress | undefined }> {
	const { index, blobs, tour, questions, updates } = codebase.documents;
	const { owner, name, subpath } = codebase.repo;
	const texts = await loadTexts(snapshotId(codebase.repo)).catch(() => new Map<string, string>());
	const { codebase: built, walkthrough } = await runIndexer({
		kind: "update", target: { owner: owner!, repo: name, ref: codebase.ref, refPath: null, subpath }, older: { index, blobs, texts: [...texts] }, tour, questions,
	}, options);
	const next = await keep(shelved(built, "indexed", codebase.ref, [walkthrough, ...updates].slice(0, KEPT_UPDATES)), built.texts);
	const carried = progress ? afterUpdate(progress, walkthrough, Date.now()) : undefined;
	if (carried) await saveProgress(carried).catch(() => undefined);
	return { codebase: next, progress: carried };
}

/** Changes already worked out on this visit: going back to one should not index two commits again. */
const reviewed = new Map<string, ReviewedChange>();
const KEPT_REVIEWS = 4;

export async function openChange(ref: RepoRef, change: { pull: number } | { commit: string }, options: OpenOptions = {}): Promise<ReviewedChange> {
	const key = `${repositoryKey({ owner: ref.owner, name: ref.repo })}#${"pull" in change ? change.pull : change.commit.toLowerCase()}`;
	const ready = reviewed.get(key);
	if (ready) return ready;
	options.onStage?.({ kind: "indexing", progress: null });
	const saved = await loadCodebase(repositoryKey({ owner: ref.owner, name: ref.repo })).catch(() => undefined);
	const texts = saved ? await loadTexts(snapshotId(saved.repo)).catch(() => new Map<string, string>()) : undefined;
	const result = await runIndexer({
		kind: "change", target: { ...targetOf(ref), ref: null, refPath: null }, change,
		...(saved ? { nearby: { index: saved.documents.index, blobs: saved.documents.blobs, texts: [...texts!] }, tour: saved.documents.tour, questions: saved.documents.questions } : {}),
	}, { ...options, onProgress: (progress) => options.onStage?.({ kind: "indexing", progress }) });
	reviewed.set(key, result);
	for (const old of [...reviewed.keys()].slice(0, -KEPT_REVIEWS)) reviewed.delete(old);
	return result;
}

export async function recentCommits(codebase: SavedCodebase, limit: number, signal?: AbortSignal): Promise<RepoCommit[]> {
	const { owner, name, sha, subpath } = codebase.repo;
	return createGitHubSource({ owner: owner!, repo: name, ref: sha, subpath }).listCommits!(limit, signal);
}

export const openProgress = (key: string) => loadProgress(key).catch(() => undefined);
export const keepProgress = (progress: CodebaseProgress) => saveProgress(progress).catch(() => undefined);

export interface CodeTexts {
	/** Text already in memory. */
	peek(path: string): string | undefined;
	read(path: string, signal?: AbortSignal): Promise<string>;
	/** Every file in memory, for search. Files saved earlier are loaded first. */
	all(): Promise<ReadonlyMap<string, string>>;
	/** Downloads the files among these that are not held yet, until about `bytes` have been read. */
	fill(paths: readonly string[], bytes: number, signal?: AbortSignal): Promise<void>;
}

const FILLS_AT_ONCE = 8;

/** File text at one commit: from memory, then this device, then GitHub's raw file host, which no quota counts. */
export function createTexts(repo: RepoIdentity, held: Iterable<readonly [path: string, text: string]> = []): CodeTexts {
	const memory = new Map(held);
	const reading = new Map<string, Promise<string>>();
	const snapshot = snapshotId(repo);
	let stored: Promise<void> | null = null;
	return {
		peek: (path) => memory.get(path),
		read(path, signal) {
			const ready = memory.get(path);
			if (ready !== undefined) return Promise.resolve(ready);
			let job = reading.get(path);
			if (!job) {
				job = (async () => {
					let text = await loadText(snapshot, path).catch(() => undefined);
					if (text === undefined) {
						if (repo.kind !== "github" || !repo.owner) throw new CodebaseOpenError(`The text of ${path} is not on this device.`);
						text = await createGitHubSource({ owner: repo.owner, repo: repo.name, ref: repo.sha }).readText(path);
						void saveTexts(snapshot, [[path, text]]).catch(() => undefined);
					}
					memory.set(path, text);
					return text;
				})().finally(() => reading.delete(path));
				reading.set(path, job);
			}
			if (!signal) return job;
			// Leaving a file stops waiting for it, not the download another view may share.
			return new Promise((resolve, reject) => {
				if (signal.aborted) return reject(signal.reason);
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				job.then(resolve, reject);
			});
		},
		async all() {
			stored ??= loadTexts(snapshot).then((texts) => { for (const [path, text] of texts) if (!memory.has(path)) memory.set(path, text); }).catch(() => undefined);
			await stored;
			return memory;
		},
		async fill(paths, bytes, signal) {
			await this.all();
			const missing = paths.filter((path) => !memory.has(path));
			let read = 0;
			let next = 0;
			await Promise.all(Array.from({ length: Math.min(FILLS_AT_ONCE, missing.length) }, async () => {
				while (next < missing.length && read < bytes) {
					signal?.throwIfAborted();
					// One unreadable file should not end the search of all the others.
					read += (await this.read(missing[next++]!, signal).catch(() => "")).length;
				}
			}));
			signal?.throwIfAborted();
		},
	};
}

export interface OpenFailure {
	title: string;
	message: string;
	/** Folders to open instead, when the whole repository is too big. */
	folders?: string[];
	/** Trying again now could work. */
	retry: boolean;
}

/** What went wrong, in terms of what the learner can do next. */
export function explainFailure(error: unknown, ref: Pick<RepoRef, "owner" | "repo">): OpenFailure {
	const detail = error instanceof CodebaseOpenError || (error instanceof Error && error.name === "RepoSourceError") ? (error as CodebaseOpenError).detail : undefined;
	const name = `${ref.owner}/${ref.repo}`;
	switch (detail?.code) {
		case "not_found":
			return detail.what === "repository"
				? { title: "No public repository there", message: `GitHub has no public repository called ${name}. Check the spelling. Private repositories cannot be read from the browser: run \`keating codebase index\` in a local checkout instead.`, retry: false }
				: { title: "That link points at nothing", message: (error as Error).message, retry: false };
		case "rate_limited": {
			const at = detail.resetAt === null ? "in a while" : `after ${new Date(detail.resetAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
			return { title: "GitHub's hourly limit is used up", message: `GitHub lets one network ask 60 questions an hour without signing in. Try again ${at}. Repositories in the gallery, and ones you have opened before, still work.`, retry: true };
		}
		case "tree_truncated":
			return { title: "Too big to open whole", message: `${name} has more files than GitHub will list at once. Choose the folder you want to learn.`, folders: detail.directories, retry: false };
		case "forbidden":
			return { title: "GitHub will not share this repository", message: (error as Error).message, retry: false };
		case "network":
			return { title: "GitHub could not be reached", message: "Check your connection and try again. Repositories you have opened before work offline.", retry: true };
		default:
			return { title: "This repository could not be read", message: error instanceof Error ? error.message : "Something went wrong while reading it.", retry: true };
	}
}
