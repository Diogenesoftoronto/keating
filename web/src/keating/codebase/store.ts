import type { ChangeWalkthrough, CodebaseCourse, CodebaseIndex, CodebaseStory, CodebaseTour, LocatedRepo, QuestionBank, RepoIdentity } from "../../../../shared/codebase/index.js";
import type { AskedFilm } from "./films";
import { mergeProgress, type CodebaseProgress } from "./progress";

/**
 * Repositories opened in this browser: their index, tour and questions, the
 * file text and the history read so far, and what the learner has done with
 * them. Nothing here is uploaded. Everything but progress can be rebuilt from
 * the repository.
 */

const DB_NAME = "keating-codebases";
const DB_VERSION = 2;
/** Light rows for listing; the documents behind them can be megabytes. */
const SHELF = "shelf";
const DOCUMENTS = "documents";
/** File text by `[snapshot, path]`. */
const TEXTS = "texts";
const PROGRESS = "progress";
/** Who made a repository and why, read when somebody asks. */
const STORIES = "stories";
/** Why single files and changes are the way they are, by `[repository, kind, name]`, as far as somebody asked. */
const HISTORY = "history";
/** Films the learner asked for, by `[repository, film]`. A model wrote their words, so they are kept for as long as progress is. */
const FILMS = "films";
const STORES: Readonly<Record<string, IDBObjectStoreParameters | undefined>> = { [SHELF]: { keyPath: "key" }, [DOCUMENTS]: undefined, [TEXTS]: undefined, [PROGRESS]: { keyPath: "key" }, [STORIES]: undefined, [HISTORY]: undefined, [FILMS]: undefined };
/** Repositories kept on the device. The least recently opened goes first; its progress stays. */
const SHELF_SIZE = 12;

export interface CodebaseDocuments {
	index: CodebaseIndex;
	tour: CodebaseTour;
	questions: QuestionBank;
	/** Absent in copies kept before there were courses, and in prepared ones that came without. It can be made from the rest. */
	course?: CodebaseCourse;
	/** What each update changed since the learner first opened the repository, newest first. */
	updates: ChangeWalkthrough[];
	/** Git blob ids by path, so an update downloads only the files that changed. */
	blobs: Record<string, string>;
}

export interface ShelfEntry {
	/** `repositoryKey` of the repository. */
	key: string;
	repo: LocatedRepo;
	/** Branch, tag or commit the learner asked for; null follows the default branch. */
	ref: string | null;
	defaultBranch: string | null;
	description: string | null;
	origin: "gallery" | "indexed";
	languages: string[];
	files: number;
	lines: number;
	/** Ids of the units its course has, in order, those of the story too once that is known. Absent until there is a course. */
	units?: string[];
	questions: number;
	savedAt: number;
	openedAt: number;
	/** When its forge was last asked whether the repository had moved on. */
	checkedAt: number;
}

export type SavedCodebase = ShelfEntry & { documents: CodebaseDocuments };

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			for (const [name, options] of Object.entries(STORES)) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
		};
		request.onsuccess = () => {
			// Another tab upgrading the database must not wait for this one.
			request.result.onversionchange = () => { request.result.close(); opening = null; };
			resolve(request.result);
		};
		request.onerror = () => reject(request.error);
	}).catch((error: unknown) => {
		opening = null;
		throw error;
	});
	return opening;
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function finished(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
		transaction.onabort = () => reject(transaction.error ?? new Error("The repository could not be saved."));
	});
}

/** Test seam: forget the open connection after the IndexedDB factory is swapped. */
export function resetCodebaseStore() {
	opening = null;
}

/** One commit of one repository, however the learner wrote its name. */
export function snapshotId(repo: Pick<RepoIdentity, "owner" | "name" | "id" | "sha">): string {
	return repo.id ? `${repo.id}@${repo.sha}` : `${repo.owner ?? "local"}/${repo.name}@${repo.sha}`.toLowerCase();
}

/** Every row whose key begins with these names. */
const under = (...names: string[]) => IDBKeyRange.bound(names, [...names, []]);
const textsOf = (snapshot: string) => under(snapshot);

export async function saveCodebase(codebase: SavedCodebase): Promise<void> {
	const db = await open();
	const { documents, ...entry } = codebase;
	const transaction = db.transaction([SHELF, DOCUMENTS, TEXTS, STORIES, HISTORY], "readwrite");
	const done = finished(transaction);
	const shelf = transaction.objectStore(SHELF);
	const before = await settle<ShelfEntry | undefined>(shelf.get(entry.key));
	if (before && before.repo.sha !== entry.repo.sha) {
		transaction.objectStore(TEXTS).delete(textsOf(snapshotId(before.repo)));
		// What was said about a change stays true. The list of changes to a file does not.
		transaction.objectStore(HISTORY).delete(under(entry.key, "file"));
	}
	shelf.put(entry);
	transaction.objectStore(DOCUMENTS).put(documents, entry.key);
	const entries = await settle<ShelfEntry[]>(shelf.getAll());
	for (const old of entries.sort((a, b) => b.openedAt - a.openedAt).slice(SHELF_SIZE)) {
		if (old.key === entry.key) continue;
		shelf.delete(old.key);
		transaction.objectStore(DOCUMENTS).delete(old.key);
		transaction.objectStore(STORIES).delete(old.key);
		transaction.objectStore(HISTORY).delete(under(old.key));
		transaction.objectStore(TEXTS).delete(textsOf(snapshotId(old.repo)));
	}
	await done;
}

export async function loadCodebase(key: string): Promise<SavedCodebase | undefined> {
	const db = await open();
	const transaction = db.transaction([SHELF, DOCUMENTS], "readonly");
	const [entry, documents] = await Promise.all([
		settle<ShelfEntry | undefined>(transaction.objectStore(SHELF).get(key)),
		settle<CodebaseDocuments | undefined>(transaction.objectStore(DOCUMENTS).get(key)),
	]);
	return entry && documents ? { ...entry, documents } : undefined;
}

/** Updates the light row alone, for example when a repository is opened again. */
export async function touchCodebase(key: string, change: Partial<Pick<ShelfEntry, "openedAt" | "checkedAt" | "units">>): Promise<void> {
	const db = await open();
	const transaction = db.transaction(SHELF, "readwrite");
	const done = finished(transaction);
	const shelf = transaction.objectStore(SHELF);
	const entry = await settle<ShelfEntry | undefined>(shelf.get(key));
	if (entry) shelf.put({ ...entry, ...change });
	await done;
}

/** Repositories on this device, most recently opened first. */
export async function listCodebases(): Promise<ShelfEntry[]> {
	const db = await open();
	const entries = await settle<ShelfEntry[]>(db.transaction(SHELF, "readonly").objectStore(SHELF).getAll());
	return entries.sort((a, b) => b.openedAt - a.openedAt);
}

/** Removes the saved copy. Progress, and the films the learner asked for, go too only when asked. */
export async function deleteCodebase(key: string, options: { progress?: boolean } = {}): Promise<void> {
	const db = await open();
	const transaction = db.transaction([SHELF, DOCUMENTS, TEXTS, PROGRESS, STORIES, HISTORY, FILMS], "readwrite");
	const done = finished(transaction);
	const entry = await settle<ShelfEntry | undefined>(transaction.objectStore(SHELF).get(key));
	if (entry) transaction.objectStore(TEXTS).delete(textsOf(snapshotId(entry.repo)));
	transaction.objectStore(SHELF).delete(key);
	transaction.objectStore(DOCUMENTS).delete(key);
	transaction.objectStore(STORIES).delete(key);
	transaction.objectStore(HISTORY).delete(under(key));
	if (options.progress) {
		transaction.objectStore(PROGRESS).delete(key);
		transaction.objectStore(FILMS).delete(under(key));
	}
	await done;
}

/** Keeps the story of a repository that is on the shelf: it has to go when the repository goes. */
export async function saveStory(key: string, story: CodebaseStory): Promise<void> {
	const db = await open();
	const transaction = db.transaction([SHELF, STORIES], "readwrite");
	const done = finished(transaction);
	if (await settle(transaction.objectStore(SHELF).getKey(key)) !== undefined) transaction.objectStore(STORIES).put(story, key);
	await done;
}

/** The story last put together, which can be of an earlier commit than the one on the shelf. */
export async function loadStory(key: string): Promise<CodebaseStory | undefined> {
	const db = await open();
	return settle<CodebaseStory | undefined>(db.transaction(STORIES, "readonly").objectStore(STORIES).get(key));
}

/** A file by its path, or a change by its commit or by the name of its pull request. */
export type HistoryRow = readonly [kind: "file" | "change", name: string, value: unknown];

/** Keeps what was read about a repository's past, for one that is on the shelf. */
export async function saveHistory(key: string, rows: readonly HistoryRow[]): Promise<void> {
	const db = await open();
	const transaction = db.transaction([SHELF, HISTORY], "readwrite");
	const done = finished(transaction);
	if (await settle(transaction.objectStore(SHELF).getKey(key)) !== undefined) for (const [kind, name, value] of rows) transaction.objectStore(HISTORY).put(value, [key, kind, name]);
	await done;
}

export async function loadHistory(key: string): Promise<HistoryRow[]> {
	const db = await open();
	const store = db.transaction(HISTORY, "readonly").objectStore(HISTORY);
	const [keys, values] = await Promise.all([settle(store.getAllKeys(under(key))), settle<unknown[]>(store.getAll(under(key)))]);
	return keys.map((row, position) => { const [, kind, name] = row as [string, HistoryRow[0], string]; return [kind, name, values[position]]; });
}

export async function saveTexts(snapshot: string, texts: Iterable<readonly [path: string, text: string]>): Promise<void> {
	const db = await open();
	const transaction = db.transaction(TEXTS, "readwrite");
	const store = transaction.objectStore(TEXTS);
	for (const [path, text] of texts) store.put(text, [snapshot, path]);
	await finished(transaction);
}

export async function loadText(snapshot: string, path: string): Promise<string | undefined> {
	const db = await open();
	return settle<string | undefined>(db.transaction(TEXTS, "readonly").objectStore(TEXTS).get([snapshot, path]));
}

export async function loadTexts(snapshot: string): Promise<Map<string, string>> {
	const db = await open();
	const store = db.transaction(TEXTS, "readonly").objectStore(TEXTS);
	const [keys, texts] = await Promise.all([settle(store.getAllKeys(textsOf(snapshot))), settle<string[]>(store.getAll(textsOf(snapshot)))]);
	return new Map(keys.map((key, position) => [(key as [string, string])[1], texts[position]!]));
}

export async function loadProgress(key: string): Promise<CodebaseProgress | undefined> {
	const db = await open();
	return settle<CodebaseProgress | undefined>(db.transaction(PROGRESS, "readonly").objectStore(PROGRESS).get(key));
}

export async function saveProgress(progress: CodebaseProgress): Promise<void> {
	const db = await open();
	const transaction = db.transaction(PROGRESS, "readwrite");
	transaction.objectStore(PROGRESS).put(progress);
	await finished(transaction);
}

/** Changes what is stored now, in one go: of two answers that come at the same moment, neither takes the place of the other. Gives back what is stored then. */
export async function changeProgress(key: string, change: (progress: CodebaseProgress | undefined) => CodebaseProgress): Promise<CodebaseProgress> {
	const db = await open();
	const transaction = db.transaction(PROGRESS, "readwrite");
	const done = finished(transaction);
	const store = transaction.objectStore(PROGRESS);
	const changed = change(await settle<CodebaseProgress | undefined>(store.get(key)));
	store.put(changed);
	await done;
	return changed;
}

export async function listProgress(): Promise<Map<string, CodebaseProgress>> {
	const db = await open();
	const all = await settle<CodebaseProgress[]>(db.transaction(PROGRESS, "readonly").objectStore(PROGRESS).getAll());
	return new Map(all.map((progress) => [progress.key, progress]));
}

export async function saveFilm(key: string, film: AskedFilm): Promise<void> {
	const db = await open();
	const transaction = db.transaction(FILMS, "readwrite");
	transaction.objectStore(FILMS).put(film, [key, film.id]);
	await finished(transaction);
}

export async function loadFilms(key: string): Promise<AskedFilm[]> {
	const db = await open();
	return settle<AskedFilm[]>(db.transaction(FILMS, "readonly").objectStore(FILMS).getAll(under(key)));
}

export async function deleteFilm(key: string, id: string): Promise<void> {
	const db = await open();
	const transaction = db.transaction(FILMS, "readwrite");
	transaction.objectStore(FILMS).delete([key, id]);
	await finished(transaction);
}

/** Everything the learner made here, for a file that is taken along. The repositories themselves can be opened again. */
export async function exportLearning(): Promise<{ progress: CodebaseProgress[]; films: { key: string; film: AskedFilm }[] }> {
	const db = await open();
	const transaction = db.transaction([PROGRESS, FILMS], "readonly");
	const [progress, keys, films] = await Promise.all([
		settle<CodebaseProgress[]>(transaction.objectStore(PROGRESS).getAll()),
		settle(transaction.objectStore(FILMS).getAllKeys()), settle<AskedFilm[]>(transaction.objectStore(FILMS).getAll()),
	]);
	return { progress, films: films.map((film, position) => ({ key: (keys[position] as [string, string])[0], film })) };
}

/** Adds what such a file holds to what is here, all of it or nothing. The returned function takes it back. */
export async function importLearning(file: Awaited<ReturnType<typeof exportLearning>>): Promise<() => Promise<void>> {
	const db = await open();
	const before: { store: string; key: IDBValidKey; row: unknown }[] = [];
	const inOneGo = async (run: (transaction: IDBTransaction) => Promise<void>) => {
		const transaction = db.transaction([PROGRESS, FILMS], "readwrite");
		const done = finished(transaction);
		try { await run(transaction); } catch (error) { try { transaction.abort(); } catch { /* It has ended. */ } await done.catch(() => undefined); throw error; }
		await done;
	};
	await inOneGo(async (transaction) => {
		const progress = transaction.objectStore(PROGRESS);
		const films = transaction.objectStore(FILMS);
		for (const record of file.progress) {
			const row = await settle<CodebaseProgress | undefined>(progress.get(record.key));
			before.push({ store: PROGRESS, key: record.key, row });
			progress.put(row ? mergeProgress(row, record) : record);
		}
		for (const { key, film } of file.films) {
			before.push({ store: FILMS, key: [key, film.id], row: await settle(films.get([key, film.id])) });
			films.put(film, [key, film.id]);
		}
	});
	return () => inOneGo(async (transaction) => {
		for (const { store: name, key, row } of before.reverse()) {
			const store = transaction.objectStore(name);
			if (row === undefined) store.delete(key); else if (name === FILMS) store.put(row, key); else store.put(row);
		}
	});
}
