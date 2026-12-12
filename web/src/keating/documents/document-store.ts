import type { ReadPage, StoredDocument } from "./types";

/**
 * Documents the learner attached, kept in this browser so they can be opened
 * again: the original file in one store, what was read from it in another.
 * Nothing here is synced or uploaded.
 */

const DB_NAME = "keating-documents";
const DB_VERSION = 1;
const DOCUMENTS = "documents";
const FILES = "files";

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(DOCUMENTS)) db.createObjectStore(DOCUMENTS, { keyPath: "id" });
			if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
		};
		request.onsuccess = () => resolve(request.result);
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
		transaction.onabort = () => reject(transaction.error ?? new Error("The document could not be saved."));
	});
}

/** Test seam: forget the open connection after the IndexedDB factory is swapped. */
export function resetDocumentStore() {
	opening = null;
}

/** A stable id for a file's bytes: the first 16 bytes of its SHA-256, in hex. */
export async function documentId(bytes: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
	return Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function saveDocument(document: StoredDocument, file: Blob): Promise<void> {
	const db = await open();
	const transaction = db.transaction([DOCUMENTS, FILES], "readwrite");
	transaction.objectStore(DOCUMENTS).put(document);
	transaction.objectStore(FILES).put(file, document.id);
	await finished(transaction);
}

/** Replaces a stored document's pages, for scanned pages read after it was attached. */
export async function saveDocumentPages(id: string, pages: ReadPage[]): Promise<void> {
	const db = await open();
	const transaction = db.transaction(DOCUMENTS, "readwrite");
	const store = transaction.objectStore(DOCUMENTS);
	const current = await settle<StoredDocument | undefined>(store.get(id));
	if (current) store.put({ ...current, pages });
	await finished(transaction);
}

export async function loadDocument(id: string): Promise<StoredDocument | undefined> {
	const db = await open();
	return settle<StoredDocument | undefined>(db.transaction(DOCUMENTS, "readonly").objectStore(DOCUMENTS).get(id));
}

export async function loadDocumentFile(id: string): Promise<Blob | undefined> {
	const db = await open();
	return settle<Blob | undefined>(db.transaction(FILES, "readonly").objectStore(FILES).get(id));
}

/** Every stored document without its pages, newest first. */
export async function listDocuments(): Promise<Array<Omit<StoredDocument, "pages"> & { pageCount: number }>> {
	const db = await open();
	const all = await settle<StoredDocument[]>(db.transaction(DOCUMENTS, "readonly").objectStore(DOCUMENTS).getAll());
	return all
		.map(({ pages, ...rest }) => ({ ...rest, pageCount: pages.length }))
		.sort((left, right) => right.addedAt.localeCompare(left.addedAt));
}

export async function deleteDocument(id: string): Promise<void> {
	const db = await open();
	const transaction = db.transaction([DOCUMENTS, FILES], "readwrite");
	transaction.objectStore(DOCUMENTS).delete(id);
	transaction.objectStore(FILES).delete(id);
	await finished(transaction);
}
