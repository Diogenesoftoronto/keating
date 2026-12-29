import {
	CODEBASE_ANALYSER_VERSION, createHistoryReader, createRepoSource, FORGES, galleryFolder, galleryRepo, isCommitName, isForge, isGalleryCatalogue, isStoryOf, parseRepoRef, targetOf, validateCodebaseCourse, validateCodebaseIndex, validateCodebaseStory, validateCodebaseTour, validateQuestionBank,
	type ChangeWalkthrough, type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type ForgeKind, type GalleryCatalogue, type GalleryEntry, type LocatedRepo, type RepoChangeRequest, type RepoCommit, type RepoRef,
} from "../../../../shared/codebase/index.js";
import { isSameRepository, linkedFile, linkName, repositoryKey } from "./address";
import { CodebaseOpenError, runIndexer, type BuiltCodebase, type IndexerOptions, type IndexerProgress, type ReviewedChange } from "./indexer";
import { afterUpdate, type CodebaseProgress } from "./progress";
import { listCodebases, loadCodebase, loadProgress, loadStory, loadText, loadTexts, saveCodebase, saveProgress, saveStory, saveTexts, snapshotId, touchCodebase, type SavedCodebase } from "./store";

/**
 * Opening a repository: the copy on this device first, then the gallery's
 * prepared index, then an index built here from its forge. The copy is a cache,
 * so a browser that refuses storage only opens things more slowly.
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

/** Repositories prepared in advance. They open without asking their forge anything. */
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

/** A link to one commit, pull request or patch, which opens as a change to review rather than a repository to read. */
export function changeIn(ref: RepoRef): RepoChangeRequest | undefined {
	if (ref.pull !== null) return { pull: ref.pull };
	return ref.ref && !ref.refPath && isCommitName(ref.ref) ? { commit: ref.ref } : undefined;
}

/** Digits of a whole git id; some repositories have longer ones. */
const WHOLE_ID = 40;

/** What a learner asks to review of the repository they are reading: a link to it, or the short name their forge has for it. */
export function askedChange(asked: string, repo: LocatedRepo): { change: RepoChangeRequest } | { problem: string } {
	const value = asked.trim();
	const { name: forge, change: word } = FORGES[isForge(repo.kind) ? repo.kind : "github"];
	// Radicle does not number its patches. They have ids that look like a commit's, and commits are in the list below the box.
	const isNumbered = word === "pull request";
	const number = isNumbered ? /^#?([1-9]\d{0,8})$/.exec(value)?.[1] : undefined;
	if (number) return { change: { pull: Number(number) } };
	if (isCommitName(value)) return isNumbered ? { change: { commit: value } } : value.length >= WHOLE_ID ? { change: { pull: value } }
		: { problem: `${forge} needs the whole id of a ${word}, and ${value} is only the start of one. Copy it, or the link, from the page of the ${word}.` };
	const parsed = parseRepoRef(value);
	if (!parsed.ok) return { problem: parsed.message };
	if (!isSameRepository(parsed.ref, repo)) return { problem: `That link is to ${linkName(parsed.ref)}. Open it from the Codebases page.` };
	const change = changeIn(parsed.ref);
	return change ? { change } : { problem: `That link is not to a commit or a ${word}.` };
}

/** Whether a link asks for the commit that a copy holds. A branch name can hold slashes, so the name in the link may only be its first part. */
function namesCommit({ ref, refPath }: Pick<RepoRef, "ref" | "refPath">, held: { sha: string; ref: string | null; defaultBranch: string | null }): boolean {
	const isNamed = (name: string | null) => name !== null && (ref === name || refPath === name || refPath?.startsWith(`${name}/`) === true);
	if (ref === null || isNamed(held.defaultBranch)) return held.ref === null || held.ref === held.defaultBranch;
	return isNamed(held.ref) || (isCommitName(ref) && held.sha.startsWith(ref.toLowerCase()));
}

/** Whether a copy of a whole repository shows what a link is to. A folder is indexed on its own, and Radicle's links do not say whether a path is one. */
function shows(ref: RepoRef, { files }: CodebaseIndex): boolean {
	return !ref.subpath || (ref.file === ref.subpath && linkedFile(ref, (path) => files.some((file) => file.path === path)) !== undefined);
}

/** The copy of a linked repository on this device. A link that names one finds the repository the name meant when it was saved. */
async function savedCopy(ref: RepoRef): Promise<SavedCodebase | undefined> {
	const shelf = (await listCodebases()).filter((entry) => isSameRepository(ref, entry.repo));
	const copyOf = async (subpath: string) => {
		const entry = shelf.find((candidate) => candidate.key === repositoryKey({ ...candidate.repo, subpath }))
			// Of a branch with slashes in its name, the link's own reading takes the end for a folder.
			?? shelf.find((candidate) => ref.refPath === [candidate.ref ?? candidate.defaultBranch, candidate.repo.subpath].filter(Boolean).join("/"));
		return entry && loadCodebase(entry.key);
	};
	const saved = await copyOf(ref.subpath);
	if (saved || ref.file !== ref.subpath) return saved;
	const whole = await copyOf("");
	return whole && shows(ref, whole.documents.index) ? whole : undefined;
}

type Shelvable = Pick<BuiltCodebase, "index" | "tour" | "questions" | "blobs" | "description" | "defaultBranch" | "ref" | "host"> & { course?: CodebaseCourse };

function shelved({ index, tour, questions, course, blobs, description, defaultBranch, ref, host }: Shelvable, origin: SavedCodebase["origin"], updates: ChangeWalkthrough[] = []): SavedCodebase {
	const now = Date.now();
	return {
		key: repositoryKey(index.repo), repo: { ...index.repo, ...(host ? { host } : {}) }, ref, defaultBranch, description, origin,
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
	const folder = `${GALLERY}/${galleryFolder(entry)}`;
	const [index, tour, questions, course] = await Promise.all([
		...["index", "tour", "questions"].map((name) => json(`${folder}/${name}.json`, options)),
		// A course can be made from the other three, so a copy without one still opens.
		json(`${folder}/course.json`, options).catch(() => undefined),
	]);
	if (!validateCodebaseIndex(index) || !validateCodebaseTour(tour) || !validateQuestionBank(questions)) throw new Error("The prepared copy is from another version of Keating.");
	return shelved({ index, tour, questions, ...(validateCodebaseCourse(course) && course.repo.sha === index.repo.sha ? { course } : {}), blobs: {}, description: entry.description, defaultBranch: entry.defaultBranch, ref: null }, "gallery");
}

/** Makes the course of a copy that came without one, and keeps it with the copy. */
export async function makeCourse(codebase: SavedCodebase, options: IndexerOptions = {}): Promise<CodebaseCourse> {
	const { index, tour, questions, blobs } = codebase.documents;
	const texts = await loadTexts(snapshotId(codebase.repo)).catch(() => new Map<string, string>());
	const made = await runIndexer({ kind: "course", target: targetOf(codebase.repo)!, copy: { index, blobs, texts: [...texts] }, tour, questions }, options);
	const latest = await loadCodebase(codebase.key).catch(() => undefined);
	// Another tab may have brought the repository up to date in the meantime. Its course is then not this one.
	if (latest?.repo.sha === codebase.repo.sha) await keep({ ...latest, documents: { ...latest.documents, course: made.course } }, made.texts.filter(([path]) => !texts.has(path)));
	return made.course;
}

export async function openCodebase(ref: RepoRef, options: OpenOptions = {}): Promise<SavedCodebase> {
	options.onStage?.({ kind: "looking" });
	const saved = await savedCopy(ref).catch(() => undefined);
	const held = saved && namesCommit(ref, { ...saved, sha: saved.repo.sha }) ? saved : undefined;
	const reopen = (copy: SavedCodebase) => {
		void touchCodebase(copy.key, { openedAt: Date.now() }).catch(() => undefined);
		return copy;
	};
	// The gallery has what a newer Keating makes of the same commit, and nobody has to be asked for it.
	const isOutdated = held?.origin === "gallery" && held.documents.index.analyser < CODEBASE_ANALYSER_VERSION;
	if (held && !isOutdated) return reopen(held);
	if (!ref.subpath || ref.file === ref.subpath) {
		const entries = (await loadCatalogue(options).catch(() => undefined))?.repositories ?? [];
		const entry = entries.find((candidate) => isSameRepository(ref, galleryRepo(candidate)));
		if (entry && namesCommit(ref, { ...entry, ref: null }) && (!held || entry.sha === held.repo.sha)) {
			const prepared = await openFromGallery(entry, options).catch((error: unknown) => {
				options.signal?.throwIfAborted();
				console.warn("[keating] The prepared copy could not be used; reading the repository instead.", error);
			});
			if (prepared && shows(ref, prepared.documents.index)) return keep(prepared);
		}
	}
	if (held) return reopen(held);
	options.onStage?.({ kind: "indexing", progress: null });
	const built = await runIndexer({ kind: "index", target: ref }, { ...options, onProgress: (progress) => options.onStage?.({ kind: "indexing", progress }) });
	return keep(shelved(built, "indexed"), built.texts);
}

export interface StoryOptions extends OpenOptions {
	/**
	 * Reads the history where no story is kept. `spare`: only if the learner can still open and review enough after
	 * it. `now`: in any case, also in place of the story that is kept. Without it, nobody is asked for anything.
	 */
	read?: "spare" | "now";
	/** The history is being read, which takes longer than finding what is kept. */
	onReading?: () => void;
}

/** What came of looking for a story. Without one, `why` says what keeps Keating from reading the history by itself, if anything does. */
export interface StorySearch {
	story?: CodebaseStory;
	why?: string;
}

/** Questions to the forge that are left alone, so that a learner can go on opening files and changes after a history was read for them. */
const SPARED = 15;

/** The story published with the gallery, when it tells of the commit on screen. */
async function preparedStory({ repo, documents }: SavedCodebase, options: OpenOptions): Promise<CodebaseStory | undefined> {
	const target = targetOf(repo);
	const entry = target && !repo.subpath ? (await loadCatalogue(options)).repositories.find((candidate) => isSameRepository(target, galleryRepo(candidate))) : undefined;
	if (entry?.sha !== repo.sha) return undefined;
	const story = await json(`${GALLERY}/${galleryFolder(entry)}/story.json`, options);
	return validateCodebaseStory(story) && isStoryOf(documents.index, story) ? story : undefined;
}

/** Who made this repository, why, and where it is going: as it was last put together for this commit, or prepared for the gallery, or read now from its forge. */
export async function openStory(codebase: SavedCodebase, options: StoryOptions = {}): Promise<StorySearch> {
	const { key, repo } = codebase;
	const { read, signal } = options;
	if (read !== "now") {
		const kept = await loadStory(key).catch(() => undefined);
		if (kept && isStoryOf(codebase.documents.index, kept)) return { story: kept };
		const prepared = await preparedStory(codebase, options).catch(() => undefined);
		signal?.throwIfAborted();
		if (prepared) {
			void saveStory(key, prepared).catch(() => undefined);
			return { story: prepared };
		}
	}
	const reader = createHistoryReader(repo, options.fetch ? { fetch: options.fetch } : {});
	if (!reader) return { why: "This copy did not come from a forge, so there is nobody to ask who made this code, or why." };
	if (!read) return {};
	// Only a source that counts what it is asked can run out of answers.
	if (read === "spare" && reader.cost > 0) {
		const allowance = await reader.allowance(signal).catch(() => null);
		signal?.throwIfAborted();
		if (!allowance) return {};
		const { left, most, resetAt } = allowance;
		if (left < reader.cost + SPARED) return { why: `${reader.name} lets one network ask ${most} questions an hour without signing in. Until ${clock(resetAt)} there ${left === 1 ? "is 1" : `are ${left || "none"}`} left, and reading this history takes about ${reader.cost}.` };
	}
	options.onReading?.();
	const { index, blobs } = codebase.documents;
	const texts = await loadTexts(snapshotId(repo)).catch(() => new Map<string, string>());
	const told = await runIndexer({ kind: "story", target: targetOf(repo)!, copy: { index, blobs, texts: [...texts] } }, options);
	await saveStory(key, told.story).catch(() => undefined);
	void saveTexts(snapshotId(repo), told.texts).catch(() => undefined);
	return { story: told.story };
}

/**
 * Asks its forge whether a repository has moved on. If it has, reads it again and
 * works out what changed since the learner's copy, carrying their progress over;
 * if not, gives back the same copy.
 */
export async function updateCodebase(codebase: SavedCodebase, progress: CodebaseProgress | undefined, options: OpenOptions = {}): Promise<{ codebase: SavedCodebase; progress: CodebaseProgress | undefined }> {
	const { index, blobs, tour, questions, updates } = codebase.documents;
	const target = targetOf(codebase.repo, { ref: codebase.ref });
	if (!target) return { codebase, progress };
	const texts = await loadTexts(snapshotId(codebase.repo)).catch(() => new Map<string, string>());
	const found = await runIndexer({ kind: "update", target, older: { index, blobs, texts: [...texts] }, tour, questions }, options);
	if (!found) {
		void touchCodebase(codebase.key, { checkedAt: Date.now() }).catch(() => undefined);
		return { codebase, progress };
	}
	// The same commit, read again by a newer Keating, is no change to tell.
	const news = found.codebase.index.repo.sha === index.repo.sha ? [] : [found.walkthrough];
	const next = await keep(shelved(found.codebase, "indexed", [...news, ...updates].slice(0, KEPT_UPDATES)), found.codebase.texts);
	const carried = progress ? afterUpdate(progress, found.walkthrough, Date.now()) : undefined;
	if (carried) await saveProgress(carried).catch(() => undefined);
	return { codebase: next, progress: carried };
}

/** Changes already worked out on this visit: going back to one should not index two commits again. */
const reviewed = new Map<string, ReviewedChange>();
const KEPT_REVIEWS = 4;

export async function openChange(ref: RepoRef, change: RepoChangeRequest, options: OpenOptions = {}): Promise<ReviewedChange> {
	const key = `${repositoryKey({ owner: ref.owner, name: ref.repo, id: ref.id })}#${"pull" in change ? change.pull : change.commit.toLowerCase()}`;
	const ready = reviewed.get(key);
	if (ready) return ready;
	options.onStage?.({ kind: "indexing", progress: null });
	const saved = await savedCopy(ref).catch(() => undefined);
	const texts = saved ? await loadTexts(snapshotId(saved.repo)).catch(() => new Map<string, string>()) : undefined;
	// A copy on this device knows where its repository is even when the link only names it.
	const { forge, owner, repo, id = saved?.repo.id, host = saved?.repo.host } = ref;
	const result = await runIndexer({
		kind: "change", target: { forge, owner, repo, id, host }, change,
		...(saved ? { nearby: { index: saved.documents.index, blobs: saved.documents.blobs, texts: [...texts!] }, tour: saved.documents.tour, questions: saved.documents.questions } : {}),
	}, { ...options, onProgress: (progress) => options.onStage?.({ kind: "indexing", progress }) });
	reviewed.set(key, result);
	for (const old of [...reviewed.keys()].slice(0, -KEPT_REVIEWS)) reviewed.delete(old);
	return result;
}

/** The latest commits up to the one being read; none for a repository that is on no forge. */
export async function recentCommits(codebase: SavedCodebase, limit: number, signal?: AbortSignal): Promise<RepoCommit[]> {
	const target = targetOf(codebase.repo);
	return target ? createRepoSource(target).listCommits!(limit, signal) : [];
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
/** Files worth asking for one by one, where a single download could bring the whole repository. */
const FEW_FILES = 6;

/** File text at one commit: from memory, then this device, then its forge. */
export function createTexts(repo: LocatedRepo, held: Iterable<readonly [path: string, text: string]> = []): CodeTexts {
	const memory = new Map(held);
	const reading = new Map<string, Promise<string>>();
	const snapshot = snapshotId(repo);
	const target = targetOf(repo);
	const source = target && createRepoSource(target);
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
						if (!source) throw new CodebaseOpenError(`The text of ${path} is not on this device.`);
						text = await source.readText(path);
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
			// If this fails, asking for hundreds of files instead would not be welcome either.
			if (source?.bringsText && missing.length > FEW_FILES) await source.listFiles(signal);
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

const clock = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export interface OpenFailure {
	title: string;
	message: string;
	/** Folders to open instead, when the whole repository is too big. */
	folders?: string[];
	/** Trying again now could work. */
	retry: boolean;
}

/** What to say when a forge has no such repository, from what its source said. */
const MISSING: Record<ForgeKind, (name: string, said: string) => string> = {
	github: (name) => `GitHub has no public repository called ${name}. Check the spelling. Private repositories cannot be read from the browser: run \`keating codebase index\` in a local checkout instead.`,
	tangled: (_, said) => `${said} Check the spelling: the owner's handle comes first, then the name of the repository.`,
	radicle: (_, said) => `${said} Check that the id is complete: capital and small letters matter in it. If you know a seed that holds the repository, paste the link to it there.`,
};

/** Why a server that did not answer is not the end of it, on forges that have many. */
const SERVERS: Record<NonNullable<typeof FORGES[ForgeKind]["server"]>, string> = {
	knot: "Repositories on Tangled are kept on servers called knots, which anyone can run, so one can be down while the others work.",
	seed: "Repositories on Radicle are copied between servers called seeds. Keating asked every seed it knows, and none could give this one.",
};

/** What went wrong, in terms of what the learner can do next. */
export function explainFailure(error: unknown, ref: Pick<RepoRef, "forge" | "owner" | "repo" | "id">): OpenFailure {
	const detail = error instanceof CodebaseOpenError || (error instanceof Error && error.name === "RepoSourceError") ? (error as CodebaseOpenError).detail : undefined;
	const said = error instanceof Error ? error.message : "Something went wrong while reading it.";
	const { name: forge, server } = FORGES[ref.forge];
	const name = linkName(ref);
	switch (detail?.code) {
		case "not_found":
			return detail.what === "repository" ? { title: "No public repository there", message: MISSING[ref.forge](name, said), retry: false }
				: { title: "That link points at nothing", message: said, retry: false };
		case "rate_limited": {
			const at = detail.resetAt === null ? "in a while" : `after ${clock(detail.resetAt)}`;
			const saved = "Repositories in the gallery, and ones you have opened before, still work.";
			return ref.forge === "github" ? { title: "GitHub's hourly limit is used up", message: `GitHub lets one network ask 60 questions an hour without signing in. Try again ${at}. ${saved}`, retry: true }
				: { title: `${forge} is busy`, message: `${said} Try again ${at}. ${saved}`, retry: true };
		}
		case "tree_truncated":
			return { title: "Too big to open whole", message: `${name} has more files than ${forge} will list at once. Choose the folder you want to learn.`, folders: detail.directories, retry: false };
		case "too_large":
			return { title: "Too big to read in a page", message: `${said} Run \`keating codebase index\` in a local checkout instead.`, retry: false };
		case "forbidden":
			return { title: `${forge} will not share this repository`, message: said, retry: false };
		case "network": {
			// What did not answer can also be Tangled itself, and there is only one of that.
			const others = server && said.includes(` ${server} `) ? `${SERVERS[server]} ` : "";
			return server ? { title: said.replace(/\.$/, ""), message: `Check your connection and try again in a while. ${others}Repositories you have opened before work offline.`, retry: true }
				: { title: `${forge} could not be reached`, message: "Check your connection and try again. Repositories you have opened before work offline.", retry: true };
		}
		default:
			return { title: "This repository could not be read", message: said, retry: true };
	}
}
