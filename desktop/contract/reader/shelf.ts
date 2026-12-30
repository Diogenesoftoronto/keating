/**
 * Repositories opened on this computer, in a folder of their own. The rules of the web app (web/src/keating/codebase)
 * keep them through these functions, which do with files what `store.ts` there does with the browser's database. The
 * build puts this module in its place.
 *
 *   shelf.json                 light rows for listing
 *   <name>/documents.json      the index with its tour, course and questions; megabytes for a large repository
 *   <name>/story.json          who made it and why
 *   <name>/history.jsonl       why single files and changes are the way they are, a row a line
 *   <name>/texts-<commit>.jsonl   the text of its files, a file a line
 *   <name>/films/<id>.json     films a learner asked for
 *
 * What a learner did with a repository is theirs, and stays with the app that shows it: see `progress`.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodebaseStory } from "../../../shared/codebase/index.js";
import type { AskedFilm } from "../../../web/src/keating/codebase/films.js";
import type { CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import type * as Store from "../../../web/src/keating/codebase/store.js";
import type { CodebaseDocuments, HistoryRow, SavedCodebase, ShelfEntry as Entry } from "../../../web/src/keating/codebase/store.js";

export type { CodebaseDocuments, HistoryRow } from "../../../web/src/keating/codebase/store.js";

/** `folder` names the folder on this computer that a copy was read from. */
export type ShelfEntry = Entry & { folder?: string };
export type Kept = SavedCodebase & { folder?: string };

/** Repositories kept on the computer. The least recently opened goes first; what the learner did with it stays. */
const SHELF_SIZE = 40;

let root: string | undefined;
let entries: Map<string, ShelfEntry> | undefined;
/** What the learner did, as the app told it last. */
const progress = new Map<string, CodebaseProgress>();
/** Texts of the repository read last. Reading them again for every file would take longer than the learner likes to wait. */
let held: { snapshot: string; texts: Map<string, string> } | undefined;
/** Changes wait for each other, so that no two of them write to one file. */
let last: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
	const done = last.then(work, work);
	last = done.catch(() => undefined);
	return done;
}

/** Everything that was asked to be written is. */
export const settled = (): Promise<unknown> => last;

/** Uses this folder from now on. Without one, nothing is kept beyond this run. */
export function openShelf(directory: string | undefined): void {
	root = directory;
	entries = undefined;
	held = undefined;
}

/** A repository's name can hold any sign, and the name of a folder cannot. */
const folderOf = (key: string) => join(root!, `${key.replace(/[^\w.-]+/g, "-").slice(-60)}-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`);
const textsAt = (entry: Pick<ShelfEntry, "key" | "repo">) => join(folderOf(entry.key), `texts-${entry.repo.sha.slice(0, 40)}.jsonl`);

/** Puts the whole of a file in place at once: whoever reads it finds the old one or the new one. */
async function replace(path: string, text: string): Promise<void> {
	const draft = `${path}.${process.pid}.new`;
	await writeFile(draft, text);
	await rename(draft, path);
}

/** What a file holds, or nothing when it is missing or damaged. It can all be made again. */
async function read<T>(path: string): Promise<T | undefined> {
	try {
		return JSON.parse(await readFile(path, "utf8")) as T;
	} catch {
		return undefined;
	}
}

/** Rows of a file that is only added to. A line that was cut off by a power cut is left out. */
async function rows<T>(path: string): Promise<T[]> {
	const text = await readFile(path, "utf8").catch(() => "");
	return text.split("\n").flatMap((line) => {
		try { return line ? [JSON.parse(line) as T] : []; } catch { return []; }
	});
}
const append = (path: string, all: readonly unknown[]) => appendFile(path, all.map((row) => `${JSON.stringify(row)}\n`).join(""));

async function shelf(): Promise<Map<string, ShelfEntry>> {
	entries ??= new Map((root ? await read<ShelfEntry[]>(join(root, "shelf.json")) ?? [] : []).map((entry) => [entry.key, entry]));
	return entries;
}
const saveShelf = async () => { if (root) await replace(join(root, "shelf.json"), JSON.stringify([...(await shelf()).values()])); };

/** Kept in memory while there is no folder. */
const loose = new Map<string, CodebaseDocuments>();

export function resetCodebaseStore(): void {
	entries = undefined;
	held = undefined;
	loose.clear();
	progress.clear();
	looseFilms.clear();
}

/** One commit of one repository, however the learner wrote its name. */
export const snapshotId: typeof Store.snapshotId = (repo) =>
	repo.id ? `${repo.id}@${repo.sha}` : `${repo.owner ?? "local"}/${repo.name}@${repo.sha}`.toLowerCase();

export const saveCodebase = (codebase: Kept): Promise<void> => inTurn(async () => {
	const { documents, ...entry } = codebase;
	const all = await shelf();
	const before = all.get(entry.key);
	all.set(entry.key, entry);
	if (!root) { loose.set(entry.key, documents); return; }
	const folder = folderOf(entry.key);
	await mkdir(folder, { recursive: true });
	await replace(join(folder, "documents.json"), JSON.stringify(documents));
	if (before && before.repo.sha !== entry.repo.sha) {
		await rm(textsAt(before), { force: true });
		// What was said about a change stays true. The list of changes to a file does not.
		const kept = (await rows<HistoryRow>(join(folder, "history.jsonl"))).filter(([kind]) => kind === "change");
		await replace(join(folder, "history.jsonl"), kept.map((row) => `${JSON.stringify(row)}\n`).join(""));
	}
	for (const old of [...all.values()].sort((a, b) => b.openedAt - a.openedAt).slice(SHELF_SIZE)) {
		if (old.key === entry.key) continue;
		all.delete(old.key);
		await clear(old.key);
	}
	await saveShelf();
});

/** Removes a copy. Films stay: a model wrote their words, and they cannot be made again. */
async function clear(key: string, films = false): Promise<void> {
	loose.delete(key);
	if (films) {
		for (const name of looseFilms.keys()) if (name.startsWith(`${key}\n`)) looseFilms.delete(name);
	}
	if (!root) return;
	const folder = folderOf(key);
	const names = await readdir(folder).catch(() => []);
	await Promise.all(names.filter((name) => films || name !== "films").map((name) => rm(join(folder, name), { recursive: true, force: true })));
}

export async function loadCodebase(key: string): Promise<Kept | undefined> {
	await last;
	const entry = (await shelf()).get(key);
	const documents = entry && (root ? await read<CodebaseDocuments>(join(folderOf(key), "documents.json")) : loose.get(key));
	return entry && documents ? { ...entry, documents } : undefined;
}

export const touchCodebase: typeof Store.touchCodebase = (key, change) => inTurn(async () => {
	const all = await shelf();
	const entry = all.get(key);
	if (!entry) return;
	all.set(key, { ...entry, ...change });
	await saveShelf();
});

export async function listCodebases(): Promise<ShelfEntry[]> {
	return [...(await shelf()).values()].sort((a, b) => b.openedAt - a.openedAt);
}

export const deleteCodebase: typeof Store.deleteCodebase = (key, options = {}) => inTurn(async () => {
	const wasHere = (await shelf()).delete(key);
	await clear(key, options.progress);
	if (options.progress) progress.delete(key);
	// What was done elsewhere can be forgotten before anything was opened here, when there is no folder yet.
	if (wasHere) await saveShelf();
});

/** Keeps the story of a repository that is on the shelf: it has to go when the repository goes. */
export const saveStory: typeof Store.saveStory = (key, story) => inTurn(async () => {
	if (root && (await shelf()).has(key)) await replace(join(folderOf(key), "story.json"), JSON.stringify(story));
});
export const loadStory = async (key: string): Promise<CodebaseStory | undefined> => { await last; return root ? read(join(folderOf(key), "story.json")) : undefined; };

export const saveHistory: typeof Store.saveHistory = (key, more) => inTurn(async () => {
	if (root && (await shelf()).has(key)) await append(join(folderOf(key), "history.jsonl"), more);
});
export async function loadHistory(key: string): Promise<HistoryRow[]> {
	await last;
	// A row that was written again takes the place of the one before.
	return root ? [...new Map((await rows<HistoryRow>(join(folderOf(key), "history.jsonl"))).map((row) => [`${row[0]} ${row[1]}`, row])).values()] : [];
}

const entryAt = async (snapshot: string) => [...(await shelf()).values()].find((entry) => snapshotId(entry.repo) === snapshot);

async function textsOf(snapshot: string): Promise<Map<string, string>> {
	if (held?.snapshot === snapshot) return held.texts;
	const entry = await entryAt(snapshot);
	const texts = new Map(root && entry ? await rows<[string, string]>(textsAt(entry)) : []);
	held = { snapshot, texts };
	return texts;
}

export const saveTexts: typeof Store.saveTexts = (snapshot, more) => inTurn(async () => {
	const texts = await textsOf(snapshot);
	const added = [...more].filter(([path, text]) => texts.get(path) !== text);
	for (const [path, text] of added) texts.set(path, text);
	const entry = await entryAt(snapshot);
	if (root && entry && added.length) await append(textsAt(entry), added);
});
export const loadTexts = async (snapshot: string): Promise<Map<string, string>> => { await last; return new Map(await textsOf(snapshot)); };
export const loadText = async (snapshot: string, path: string): Promise<string | undefined> => { await last; return (await textsOf(snapshot)).get(path); };

/* What the learner did belongs to the app. It tells it when a repository is opened, and keeps what comes back. */
export const loadProgress = async (key: string): Promise<CodebaseProgress | undefined> => progress.get(key);
export const saveProgress = async (next: CodebaseProgress): Promise<void> => { progress.set(next.key, next); };
export const changeProgress: typeof Store.changeProgress = async (key, change) => { const next = change(progress.get(key)); progress.set(key, next); return next; };
export const listProgress = async (): Promise<Map<string, CodebaseProgress>> => new Map(progress);

const looseFilms = new Map<string, AskedFilm>();
const filmAt = (key: string, id: string) => join(folderOf(key), "films", `${id.replace(/[^\w-]/g, "")}.json`);
export const saveFilm: typeof Store.saveFilm = (key, film) => inTurn(async () => {
	if (!root) { looseFilms.set(`${key}\n${film.id}`, film); return; }
	await mkdir(join(folderOf(key), "films"), { recursive: true });
	await replace(filmAt(key, film.id), JSON.stringify(film));
});
export async function loadFilms(key: string): Promise<AskedFilm[]> {
	await last;
	if (!root) return [...looseFilms].flatMap(([name, film]) => name.startsWith(`${key}\n`) ? [film] : []);
	const folder = join(folderOf(key), "films");
	const films = await Promise.all((await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".json")).map((name) => read<AskedFilm>(join(folder, name))));
	return films.filter((film) => film !== undefined);
}
export const deleteFilm: typeof Store.deleteFilm = (key, id) => inTurn(async () => {
	looseFilms.delete(`${key}\n${id}`);
	if (root) await rm(filmAt(key, id), { force: true });
});

/** Everything that the web app's rules ask of their store is here. A file to take along is made by the app, which keeps the progress. */
({
	resetCodebaseStore, snapshotId, saveCodebase, loadCodebase, touchCodebase, listCodebases, deleteCodebase, saveStory, loadStory, saveHistory, loadHistory,
	saveTexts, loadText, loadTexts, loadProgress, saveProgress, changeProgress, listProgress, saveFilm, loadFilms, deleteFilm,
}) satisfies Omit<typeof Store, "exportLearning" | "importLearning">;
