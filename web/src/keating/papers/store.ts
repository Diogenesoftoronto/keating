import type { PaperMeta, PaperRef } from "../../../../shared/papers/index.js";
import { mergeProgress, type PaperProgress } from "./progress";

/**
 * Papers opened in this browser: the file, what is known about it, and what the
 * learner has done with it. Nothing here is uploaded. A file can be fetched or
 * chosen again, so only the latest ones are kept; progress is never dropped
 * with its file.
 */

const DB_NAME = "keating-papers";
const DB_VERSION = 1;
const PAPERS = "papers";
const FILES = "files";
const PROGRESS = "progress";
/** Any key of a paper finds its row. */
const BY_KEY = "keys";
/** Files kept on the device. The least recently opened goes first. */
const SHELF_SIZE = 12;

export interface ShelvedPaper {
	key: string;
	/** Every key it is known by. */
	keys: string[];
	/** The address it was opened by. */
	ref: PaperRef;
	meta: PaperMeta;
	/** `documentId` of the file. */
	file: string;
	fileName?: string;
	pages: number;
	savedAt: number;
	openedAt: number;
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			for (const name of [PAPERS, PROGRESS]) db.createObjectStore(name, { keyPath: "key" }).createIndex(BY_KEY, "keys", { multiEntry: true });
			db.createObjectStore(FILES);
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
		transaction.onabort = () => reject(transaction.error ?? new Error("The paper could not be saved."));
	});
}

/** Test seam: forget the open connection after the IndexedDB factory is swapped. */
export function resetPaperStore() {
	opening = null;
}

/** Rows that share a key with these, each once. */
async function sharing<Row extends { key: string }>(store: IDBObjectStore, keys: readonly string[]): Promise<Row[]> {
	const found = await Promise.all(keys.map((key) => settle<Row[]>(store.index(BY_KEY).getAll(key))));
	return [...new Map(found.flat().map((row) => [row.key, row])).values()];
}

/** Keeps a paper and its file. One already here under another of its names is replaced. */
export async function savePaper(paper: ShelvedPaper, file: Blob): Promise<void> {
	const db = await open();
	const transaction = db.transaction([PAPERS, FILES], "readwrite");
	const done = finished(transaction);
	const papers = transaction.objectStore(PAPERS);
	const files = transaction.objectStore(FILES);
	for (const before of await sharing<ShelvedPaper>(papers, paper.keys)) papers.delete(before.key);
	papers.put(paper);
	files.put(file, paper.file);
	const all = await settle<ShelvedPaper[]>(papers.getAll());
	const kept = all.sort((a, b) => b.openedAt - a.openedAt).slice(0, SHELF_SIZE);
	for (const { key } of all.slice(SHELF_SIZE)) papers.delete(key);
	const wanted = new Set([paper.file, ...kept.map((row) => row.file)]);
	for (const id of await settle(files.getAllKeys())) if (!wanted.has(String(id))) files.delete(id);
	await done;
}

/** The paper with one of these keys, and its file. */
export async function loadPaper(keys: readonly string[]): Promise<{ paper: ShelvedPaper; file: Blob } | undefined> {
	const db = await open();
	const transaction = db.transaction([PAPERS, FILES], "readonly");
	const [paper] = await sharing<ShelvedPaper>(transaction.objectStore(PAPERS), keys);
	const file = paper && await settle<Blob | undefined>(transaction.objectStore(FILES).get(paper.file));
	return paper && file ? { paper, file } : undefined;
}

export async function touchPaper(key: string, openedAt: number): Promise<void> {
	const db = await open();
	const transaction = db.transaction(PAPERS, "readwrite");
	const done = finished(transaction);
	const papers = transaction.objectStore(PAPERS);
	const paper = await settle<ShelvedPaper | undefined>(papers.get(key));
	if (paper) papers.put({ ...paper, openedAt });
	await done;
}

/** Papers on this device, most recently opened first. */
export async function listPapers(): Promise<ShelvedPaper[]> {
	const db = await open();
	const papers = await settle<ShelvedPaper[]>(db.transaction(PAPERS, "readonly").objectStore(PAPERS).getAll());
	return papers.sort((a, b) => b.openedAt - a.openedAt);
}

/** Removes the file. Progress stays, so that opening the paper again brings it back, unless it is to go as well. */
export async function deletePaper(key: string, options: { progress?: readonly string[] } = {}): Promise<void> {
	const db = await open();
	const transaction = db.transaction([PAPERS, FILES, PROGRESS], "readwrite");
	const done = finished(transaction);
	const records = transaction.objectStore(PROGRESS);
	for (const record of await sharing<PaperProgress>(records, options.progress ?? [])) records.delete(record.key);
	const papers = transaction.objectStore(PAPERS);
	const paper = await settle<ShelvedPaper | undefined>(papers.get(key));
	papers.delete(key);
	if (paper && !(await settle<ShelvedPaper[]>(papers.getAll())).some((row) => row.file === paper.file)) transaction.objectStore(FILES).delete(paper.file);
	await done;
}

/** Every record of the paper these keys name. There can be two, when it was opened once as a file and once by its address. */
export async function loadProgress(keys: readonly string[]): Promise<PaperProgress[]> {
	const db = await open();
	return sharing<PaperProgress>(db.transaction(PROGRESS, "readonly").objectStore(PROGRESS), keys);
}

/** Saves a record in place of every other of the same paper. */
export async function saveProgress(progress: PaperProgress): Promise<void> {
	const db = await open();
	const transaction = db.transaction(PROGRESS, "readwrite");
	const done = finished(transaction);
	const records = transaction.objectStore(PROGRESS);
	for (const other of await sharing<PaperProgress>(records, progress.keys)) if (other.key !== progress.key) records.delete(other.key);
	records.put(progress);
	await done;
}

/**
 * Changes what is stored now, in one go: of two pages on one paper, neither takes the place of the other.
 * `opened` is the record as the page found it, which is all there is when nothing was stored.
 */
export async function changeProgress(opened: PaperProgress, change: (progress: PaperProgress) => PaperProgress): Promise<PaperProgress> {
	const db = await open();
	const transaction = db.transaction(PROGRESS, "readwrite");
	const done = finished(transaction);
	const records = transaction.objectStore(PROGRESS);
	const stored = await sharing<PaperProgress>(records, opened.keys);
	const { title, sections } = opened;
	const changed = change(stored.length ? { ...stored.reduce(mergeProgress), title, sections } : opened);
	const next = { ...changed, keys: [...new Set([...changed.keys, ...opened.keys])] };
	for (const other of stored) if (other.key !== next.key) records.delete(other.key);
	records.put(next);
	await done;
	return next;
}

export async function listProgress(): Promise<PaperProgress[]> {
	const db = await open();
	return settle<PaperProgress[]>(db.transaction(PROGRESS, "readonly").objectStore(PROGRESS).getAll());
}

/** Adds records from a file to what is here, all of them or none. The returned function takes them back. */
export async function importProgress(records: readonly PaperProgress[]): Promise<() => Promise<void>> {
	const db = await open();
	const before = new Map<string, PaperProgress | undefined>();
	const inOneGo = async (run: (store: IDBObjectStore) => Promise<void>) => {
		const transaction = db.transaction(PROGRESS, "readwrite");
		const done = finished(transaction);
		try { await run(transaction.objectStore(PROGRESS)); } catch (error) { try { transaction.abort(); } catch { /* It has ended. */ } await done.catch(() => undefined); throw error; }
		await done;
	};
	await inOneGo(async (store) => {
		for (const record of records) {
			const stored = await sharing<PaperProgress>(store, record.keys);
			const next = stored.length ? [record, ...stored].reduce(mergeProgress) : record;
			for (const row of [...stored, next]) if (!before.has(row.key)) before.set(row.key, stored.find((other) => other.key === row.key));
			for (const { key } of stored) if (key !== next.key) store.delete(key);
			store.put(next);
		}
	});
	return () => inOneGo(async (store) => { for (const [key, row] of before) if (row) store.put(row); else store.delete(key); });
}
