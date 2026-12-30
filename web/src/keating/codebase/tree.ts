import type { CodebaseIndex, IndexedFile } from "../../../../shared/codebase/index.js";
import { atOnce } from "./steps";

export interface TreeFolder {
	/** Folder names joined with slashes when each held only the next one. */
	name: string;
	path: string;
	folders: TreeFolder[];
	files: IndexedFile[];
}

export interface TreeRow {
	kind: "folder" | "file";
	path: string;
	name: string;
	depth: number;
	open?: boolean;
	position: number;
	siblings: number;
}

/** Files as folders, with a chain of folders that hold nothing else shown as one. */
export function fileTree(files: readonly IndexedFile[]): TreeFolder {
	const root: TreeFolder = { name: "", path: "", folders: [], files: [] };
	const folders = new Map<string, TreeFolder>([["", root]]);
	const folderAt = (path: string): TreeFolder => {
		const found = folders.get(path);
		if (found) return found;
		const slash = path.lastIndexOf("/");
		const folder: TreeFolder = { name: path.slice(slash + 1), path, folders: [], files: [] };
		folderAt(slash < 0 ? "" : path.slice(0, slash)).folders.push(folder);
		folders.set(path, folder);
		return folder;
	};
	for (const file of files) {
		const slash = file.path.lastIndexOf("/");
		folderAt(slash < 0 ? "" : file.path.slice(0, slash)).files.push(file);
	}
	const join = (folder: TreeFolder): TreeFolder => {
		let joined = folder;
		while (joined.path && joined.folders.length === 1 && !joined.files.length) joined = { ...joined.folders[0]!, name: `${joined.name}/${joined.folders[0]!.name}` };
		return { ...joined, folders: joined.folders.map(join).sort((a, b) => a.name.localeCompare(b.name)), files: joined.files };
	};
	return join(root);
}

/** The rows on screen when these folders are open, in order. */
export function treeRows(root: TreeFolder, open: ReadonlySet<string>): TreeRow[] {
	const rows: TreeRow[] = [];
	const walk = (folder: TreeFolder, depth: number) => {
		const siblings = folder.folders.length + folder.files.length;
		folder.folders.forEach((child, index) => {
			rows.push({ kind: "folder", path: child.path, name: child.name, depth, open: open.has(child.path), position: index + 1, siblings });
			if (open.has(child.path)) walk(child, depth + 1);
		});
		folder.files.forEach((file, index) => rows.push({ kind: "file", path: file.path, name: file.path.slice(file.path.lastIndexOf("/") + 1), depth, position: folder.folders.length + index + 1, siblings }));
	};
	walk(root, 0);
	return rows;
}

/** Folders to open so that `path` shows. */
export function foldersAbove(path: string): string[] {
	const parts = path.split("/").slice(0, -1);
	return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

export interface Match {
	kind: "file" | "symbol";
	path: string;
	name: string;
	/** Where to open it. */
	startLine?: number;
	endLine?: number;
	detail: string;
}

/** Higher is better; undefined when `name` does not hold every part of the query in order. */
function score(name: string, path: string, parts: readonly string[]): number | undefined {
	const low = name.toLowerCase();
	const whole = path.toLowerCase();
	let total = 0;
	for (const part of parts) {
		if (low === part) total += 12;
		else if (low.startsWith(part)) total += 8;
		else if (low.includes(part)) total += 5;
		else if (whole.includes(part)) total += 2;
		else return undefined;
	}
	return total;
}

/** Files and symbols whose names hold what was typed: exact names first, then the most used. */
export function findByName(index: CodebaseIndex, query: string, limit = 40): Match[] {
	const parts = query.toLowerCase().split(/[\s/]+/).filter(Boolean);
	if (!parts.length) return [];
	const found: Array<{ match: Match; score: number; rank: number }> = [];
	for (const file of index.files) {
		const name = file.path.slice(file.path.lastIndexOf("/") + 1);
		const own = score(name, file.path, parts);
		if (own !== undefined) found.push({ match: { kind: "file", path: file.path, name, detail: file.path }, score: own + 1, rank: file.rank });
		for (const symbol of file.symbols) {
			if (symbol.kind === "heading") continue;
			const hit = score(symbol.name, `${symbol.parent ?? ""}.${symbol.name}`, parts);
			if (hit !== undefined) found.push({ match: { kind: "symbol", path: file.path, name: symbol.parent ? `${symbol.parent}.${symbol.name}` : symbol.name, startLine: symbol.line, endLine: symbol.endLine, detail: `${symbol.kind} in ${file.path}` }, score: hit + (symbol.exported ? 1 : 0), rank: file.rank + (symbol.uses ?? 0) * 100 });
		}
	}
	return found.sort((a, b) => b.score - a.score || b.rank - a.rank || a.match.path.localeCompare(b.match.path)).slice(0, limit).map((entry) => entry.match);
}

export interface TextMatch {
	path: string;
	line: number;
	text: string;
}

/** Lines holding exactly what was typed, most depended-upon files first and at most three to a file. */
export const findText = (index: CodebaseIndex, texts: ReadonlyMap<string, string>, query: string, limit = 40): TextMatch[] => atOnce(textSteps(index, texts, query, limit));

/** The same, a file at a time. */
export function* textSteps(index: CodebaseIndex, texts: ReadonlyMap<string, string>, query: string, limit: number): Generator<void, TextMatch[]> {
	const wanted = query.trim();
	if (wanted.length < 2) return [];
	const exact = /\p{Lu}/u.test(wanted);
	const needle = exact ? wanted : wanted.toLowerCase();
	const results: TextMatch[] = [];
	for (const file of [...index.files].sort((a, b) => b.rank - a.rank)) {
		const text = texts.get(file.path);
		if (!text) continue;
		yield;
		const searched = exact ? text : text.toLowerCase();
		let from = searched.indexOf(needle);
		let line = 1;
		let counted = 0;
		for (let taken = 0; from >= 0 && taken < 3; taken += 1) {
			for (; counted < from; counted += 1) if (text.charCodeAt(counted) === 10) line += 1;
			const start = text.lastIndexOf("\n", from - 1) + 1;
			const newline = text.indexOf("\n", from);
			const end = newline < 0 ? text.length : newline;
			results.push({ path: file.path, line, text: text.slice(start, end).trim().slice(0, 200) });
			from = searched.indexOf(needle, end);
		}
		if (results.length >= limit) break;
	}
	return results.slice(0, limit);
}
