import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaperShelf } from "../../../web/src/keating/papers/library.js";
import type { ShelvedPaper } from "../../../web/src/keating/papers/store.js";

/**
 * The papers a learner opened, as files on their computer: one PDF each, and
 * `shelf.json` with what is known about them. Everything in it can be fetched or
 * chosen again. What the learner did with a paper is in their store, not here.
 */

/** Far more than anyone reads at a time. The least recently opened goes first. */
const SHELF_SIZE = 200;

export interface FolderShelf extends PaperShelf {
	list(): Promise<ShelvedPaper[]>;
	/** Where the file of a paper lies. */
	fileOf(id: string): string;
	/** Removes the file, and nothing else of the paper. */
	forget(key: string): Promise<void>;
}

export function folderShelf(folder: string): FolderShelf {
	const listFile = join(folder, "shelf.json");
	const fileOf = (id: string) => join(folder, `${id.replace(/[^0-9a-f]/g, "")}.pdf`);
	/** One change after the other, so that none is lost. */
	let last: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const next = last.then(work, work);
		last = next.catch(() => undefined);
		return next;
	};
	/** A list that is damaged or not there yet is an empty one: the papers can be opened again. */
	const read = async (): Promise<ShelvedPaper[]> => {
		try {
			const rows = JSON.parse(await readFile(listFile, "utf8")) as unknown;
			return Array.isArray(rows) ? rows.filter((row: ShelvedPaper) => typeof row?.key === "string" && Array.isArray(row.keys) && typeof row.file === "string" && row.meta && row.ref) : [];
		} catch { return []; }
	};
	const put = async (path: string, content: string | Uint8Array) => {
		const temporary = `${path}.${process.pid}.tmp`;
		try {
			await writeFile(temporary, content, { mode: 0o600 });
			await rename(temporary, path);
		} catch (error) {
			await rm(temporary, { force: true });
			throw error;
		}
	};
	const write = async (rows: readonly ShelvedPaper[], gone: readonly ShelvedPaper[]) => {
		await put(listFile, `${JSON.stringify(rows, null, "\t")}\n`);
		for (const { file } of gone) if (!rows.some((row) => row.file === file)) await rm(fileOf(file), { force: true });
	};
	const shares = (row: ShelvedPaper, keys: readonly string[]) => row.keys.some((key) => keys.includes(key));

	return {
		fileOf,
		list: () => inTurn(async () => (await read()).sort((a, b) => b.openedAt - a.openedAt)),
		async loadPaper(keys) {
			const paper = (await inTurn(read)).find((row) => shares(row, keys));
			if (!paper) return undefined;
			try { return { paper, file: new Blob([await readFile(fileOf(paper.file))]) }; } catch { return undefined; }
		},
		savePaper: (paper, file) => inTurn(async () => {
			await mkdir(folder, { recursive: true, mode: 0o700 });
			await put(fileOf(paper.file), new Uint8Array(await file.arrayBuffer()));
			const before = await read();
			const rows = [paper, ...before.filter((row) => !shares(row, paper.keys)).sort((a, b) => b.openedAt - a.openedAt)].slice(0, SHELF_SIZE);
			await write(rows, before);
		}),
		touchPaper: (key, openedAt) => inTurn(async () => {
			const rows = await read();
			await write(rows.map((row) => row.key === key ? { ...row, openedAt } : row), []);
		}),
		forget: (key) => inTurn(async () => {
			const rows = await read();
			await write(rows.filter((row) => row.key !== key), rows);
		}),
	};
}
