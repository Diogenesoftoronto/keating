/**
 * What lessons leave in the browser's small store, and where it goes when there is too much of it.
 *
 * Answers to a lesson are written to localStorage because one write there is complete before the page shows
 * it as saved. That store holds about five million characters for the whole site. When lessons take more than
 * their share, those nobody has opened since the page loaded move to IndexedDB, and stay in memory for reading.
 * A lesson that is answered again moves back. Every other tab learns about a move from its own `storage` event.
 */
import type { StorageLike } from "./event-store";

const DATABASE = "keating-lesson-shelf-v1";
const STORE = "entries";
/** Each belongs to one lesson or chat, and is read through `readLessonEntry`. */
const SHELVED_PREFIXES = [
	"keating:openui-shared-actions:v1:",
	"keating:plan-revision-history:v1:",
	"keating:claim-checks:v1:",
	"keating:learning-references:v1:",
];
/** In characters. Above the first, lessons move until the second is reached. */
export const LESSON_SHELF_LIMITS = { start: 1_500_000, stop: 750_000 };

const shelved = new Map<string, string>();
const inUse = new Set<string>();
let state: "closed" | "opening" | "open" = "closed";
let opening: Promise<void> | null = null;
let moving: Promise<void> = Promise.resolve();

const belongs = (key: string) => SHELVED_PREFIXES.some((prefix) => key.startsWith(prefix));

function smallStore(): Storage | null {
	try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

async function inShelf<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	try {
		return await new Promise((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const request = run(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(request?.result);
			tx.onabort = () => reject(tx.error ?? new Error("The lesson shelf could not be changed."));
		});
	} finally { db.close(); }
}

/** An entry, wherever it is kept. */
export function readLessonEntry(storage: Pick<StorageLike, "getItem"> | null | undefined, key: string): string | null {
	inUse.add(key);
	return storage?.getItem(key) ?? shelved.get(key) ?? null;
}

/** Writes an entry. A refusal by the browser reaches the caller, in words a learner can use. */
export function writeLessonEntry(storage: Pick<StorageLike, "setItem">, key: string, value: string): void {
	if (state === "opening") throw new Error("Keating is still opening your earlier work. Try again in a moment.");
	inUse.add(key);
	try {
		storage.setItem(key, value);
	} catch (cause) {
		if (!(cause instanceof Error) || cause.name !== "QuotaExceededError") throw cause;
		void tidyLessonShelf(0);
		throw new Error("This browser has no room left for it. Keating is moving older lessons to make some, so try again in a moment. If that does not help, free some space on this device.", { cause });
	}
	if (shelved.delete(key)) void inShelf("readwrite", (store) => { store.delete(key); }).catch(() => {});
}

/** Writes entries that nobody waits for, from an imported file. What the small store has no room for goes to the shelf at once. */
export async function writeLessonEntries(storage: Pick<StorageLike, "setItem">, entries: ReadonlyMap<string, string>): Promise<void> {
	await openLessonShelf();
	const small = smallStore();
	let size = keysOf(small).reduce((sum, key) => sum + key.length + (small!.getItem(key)?.length ?? 0), 0);
	const large: [string, string][] = [];
	for (const [key, value] of entries) {
		if (state === "open" && size + key.length + value.length > LESSON_SHELF_LIMITS.start) { large.push([key, value]); continue; }
		writeLessonEntry(storage, key, value);
		size += key.length + value.length;
	}
	if (!large.length) return;
	await inShelf("readwrite", (store) => { for (const [key, value] of large) store.put(value, key); });
	for (const [key, value] of large) { shelved.set(key, value); small?.removeItem(key); }
}

/** Removes entries of deleted chats from both places. Rejects when the shelf could not be cleared. */
export async function removeLessonEntries(matches: (key: string, value: string) => boolean): Promise<void> {
	const small = smallStore();
	for (const key of keysOf(small)) if (matches(key, small!.getItem(key) ?? "")) small!.removeItem(key);
	await openLessonShelf();
	if (state !== "open" && typeof indexedDB !== "undefined") throw new Error("The lesson shelf could not be opened.");
	const gone = [...shelved].filter(([key, value]) => matches(key, value)).map(([key]) => key);
	if (!gone.length) return;
	await inShelf("readwrite", (store) => { for (const key of gone) store.delete(key); });
	for (const key of gone) shelved.delete(key);
}

/** Every entry with this beginning, from both places. */
export async function lessonEntries(prefix: string): Promise<Map<string, string>> {
	await openLessonShelf();
	return lessonEntriesAtHand(prefix);
}

/** The same without waiting, for a page that already opened the shelf. */
export function lessonEntriesAtHand(prefix: string): Map<string, string> {
	const small = smallStore();
	return new Map([...[...shelved].filter(([key]) => key.startsWith(prefix)), ...keysOf(small).filter((key) => key.startsWith(prefix)).map((key) => [key, small!.getItem(key) ?? ""] as const)]);
}

function keysOf(small: Storage | null): string[] {
	return small ? Array.from({ length: small.length }, (_, index) => small.key(index)).filter((key): key is string => key !== null && belongs(key)) : [];
}

/** Reads the shelf once, before anything shows a lesson. A shelf that cannot be read leaves lessons in the small store. */
export function openLessonShelf(): Promise<void> {
	return opening ??= (async () => {
		if (typeof indexedDB === "undefined") return;
		state = "opening";
		try {
			await inShelf("readonly", (store) => {
				const request = store.openCursor();
				request.onsuccess = () => {
					const cursor = request.result;
					if (!cursor) return;
					if (typeof cursor.value === "string") shelved.set(String(cursor.key), cursor.value);
					cursor.continue();
				};
			});
			if (typeof window !== "undefined") window.addEventListener("storage", (event) => {
				if (event.storageArea !== smallStore() || !event.key || !belongs(event.key)) return;
				if (event.newValue === null && event.oldValue !== null) void adopt(event.key, event.oldValue);
				else shelved.delete(event.key);
			});
			state = "open";
		} catch (error) {
			state = "closed";
			opening = null;
			console.warn("Could not open the lesson shelf:", error);
		}
	})();
}

/** Another tab took an entry out of the small store: to the shelf, or because its chat was deleted. */
async function adopt(key: string, value: string): Promise<void> {
	shelved.set(key, value);
	const kept = await inShelf("readonly", (store) => store.get(key)).catch(() => undefined);
	if (kept !== value && shelved.get(key) === value) shelved.delete(key);
}

/**
 * Makes the small store smaller. `rewrite` may give a shorter form of an entry that means the same.
 * An entry leaves the small store only after IndexedDB has committed its copy, and only if nobody changed it meanwhile.
 */
export function tidyLessonShelf(start = LESSON_SHELF_LIMITS.start, stop = Math.min(start, LESSON_SHELF_LIMITS.stop), rewrite?: (key: string, value: string) => string): Promise<void> {
	return moving = moving.then(async () => {
		await openLessonShelf();
		const small = smallStore();
		if (!small) return;
		let size = 0;
		const entries: { key: string; value: string }[] = [];
		for (const key of keysOf(small)) {
			let value = small.getItem(key);
			if (value === null) continue;
			const shorter = rewrite?.(key, value) ?? value;
			if (shorter.length < value.length) { small.setItem(key, shorter); value = shorter; }
			size += key.length + value.length;
			entries.push({ key, value });
		}
		if (state !== "open" || size <= start) return;
		const leaving = entries.filter(({ key }) => !inUse.has(key)).filter(({ key, value }) => {
			if (size <= stop) return false;
			size -= key.length + value.length;
			return true;
		});
		if (!leaving.length) return;
		await inShelf("readwrite", (store) => { for (const { key, value } of leaving) store.put(value, key); });
		for (const { key, value } of leaving) {
			if (small.getItem(key) !== value) continue;
			shelved.set(key, value);
			small.removeItem(key);
		}
	}).catch((error) => console.warn("Could not move older lessons out of the browser's small store:", error));
}

/** Test seam: the page is loaded again. */
export function __reloadLessonShelf(): void {
	shelved.clear();
	inUse.clear();
	state = "closed";
	opening = null;
	moving = Promise.resolve();
}
