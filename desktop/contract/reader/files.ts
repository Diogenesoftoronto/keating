/** The files of a codebase: the tree, one file with its colours and its names, and finding a place in them. */
import { codeLines, type CodeLine } from "../../../shared/code-highlight/index.js";
import { forgeLink, isForge, FORGES, type CodebaseIndex, type SkipReason, type SymbolKind } from "../../../shared/codebase/index.js";
import { findInside } from "../../../web/src/keating/codebase/find.js";
import { inTurns } from "../../../web/src/keating/codebase/steps.js";
import { splitSource } from "../../../web/src/keating/codebase/text.js";
import { findByName, foldersAbove, treeRows } from "../../../web/src/keating/codebase/tree.js";
import { codeAt } from "./blocks.js";
import type { Study } from "./desk.js";

const SKIPPED: Record<SkipReason, string> = {
	generated: "Generated", vendored: "Copied in from elsewhere", lockfile: "Lockfiles", binary: "Binary files", asset: "Images, fonts and media", link: "Links and submodules",
	"too-large": "Too long to read", "over-file-budget": "Past the file limit", "over-byte-budget": "Past the size limit", unreadable: "Not readable as text",
};
const KINDS: Partial<Record<SymbolKind, string>> = { type: "type alias", trait: "trait", module: "module" };
/** What one search is worth downloading. */
const MOST_BYTES = 6_000_000;
const NAMES = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The folders that are open, with what is in them. A filter gives a plain list instead. */
export function tree({ navigator: { index }, tree: root, codebase: { documents: { tour } } }: Study, open: readonly string[] | null, current: string | undefined, filter: string) {
	if (filter.trim()) {
		return { matches: findByName(index, filter, 80).filter(({ kind }) => kind === "file").map(({ name, path }) => ({ name, path, within: path.slice(0, -name.length - 1) || "at the top" })) };
	}
	const wanted = new Set(open ?? (current ? foldersAbove(current) : root.folders.length < 6 ? root.folders.map(({ path }) => path) : []));
	if (open && current) for (const folder of foldersAbove(current)) wanted.add(folder);
	const purposes = new Map(index.modules.map(({ path, purpose }) => [path, purpose]));
	const taught = new Set(tour.stops.map(({ path }) => path));
	return {
		open: [...wanted],
		rows: treeRows(root, wanted).map((row) => ({ ...row, ...(taught.has(row.path) ? { isTaught: true } : {}), ...(row.kind === "folder" && purposes.get(row.path) ? { tip: purposes.get(row.path) } : {}) })),
		left: { count: index.skipped.reduce((total, { count }) => total + count, 0), rows: index.skipped.map(({ reason, count, paths }) => ({ name: SKIPPED[reason], count, paths: paths.slice(0, 12) })) },
	};
}

/** The colours of a line, as pairs of a kind and a text. Nothing for a line without any. */
const coloured = (line: CodeLine) => line.some(({ kind }) => kind) ? line.map(({ kind, text }) => [kind ?? "", text]) : null;

export async function file(study: Study, path: string, signal: AbortSignal) {
	const { navigator, texts, codebase: { repo, documents: { tour } } } = study;
	const found = navigator.file(path);
	if (!found) return { path, isMissing: true, commit: repo.sha.slice(0, 7) };
	const url = isForge(repo.kind) ? forgeLink(repo, { sha: repo.sha, path }) : undefined;
	const known = { path, name: fileName(path), within: path.slice(0, path.lastIndexOf("/") + 1), count: found.lines, forge: url ? { url, name: FORGES[repo.kind as keyof typeof FORGES].name } : null };
	const read = await texts.read(path, signal).then((text) => ({ text }), (error: unknown) => {
		signal.throwIfAborted();
		return { problem: error instanceof Error ? error.message : "The file could not be read." };
	});
	// A repository that comes with the app holds only what was worked out from its files.
	if ("problem" in read) return { ...known, problem: read.problem };
	const { text } = read;
	const lines = splitSource(text);
	const names = new Set(lines.flatMap((line) => line.match(NAMES) ?? []));
	return {
		...known, lines, colours: codeLines(text, found.language, path).slice(0, lines.length).map(coloured),
		/** Names that lead somewhere. */
		names: [...names].filter((name) => navigator.definition(path, name, 1) !== undefined),
		stops: tour.stops.filter((stop) => stop.path === path).map(({ id, title, startLine }) => ({ id, title, line: startLine })),
		symbols: found.symbols.filter(({ kind }) => kind !== "heading").map(({ name, line, endLine }) => ({ name, line, endLine })),
	};
}

/** Where lines are on the forge, pinned to the commit on screen. */
export const linesOnForge = ({ codebase: { repo } }: Study, path: string, startLine: number, endLine: number) => forgeLink(repo, { sha: repo.sha, path, startLine, endLine }) ?? null;

/** What a name on a line refers to, and who else uses it. */
export function name({ navigator }: Study, path: string, asked: string, line: number) {
	const definition = navigator.definition(path, asked, line);
	if (!definition) return null;
	const { symbol, via } = definition;
	const uses = navigator.usesOf(definition.path, symbol.name).filter((use) => use.path !== path || use.line !== line);
	const isHere = definition.path === path && definition.startLine === line;
	return {
		name: symbol.name, kind: `${KINDS[symbol.kind] ?? symbol.kind}${symbol.parent ? ` of ${symbol.parent}` : ""}`, signature: symbol.signature ?? "", doc: symbol.doc ?? "",
		note: via === "only-match" ? `No import here names it. This is the only exported ${symbol.name} in the repository.` : "",
		go: isHere ? null : { label: `Go to ${definition.path === path ? `line ${definition.startLine}` : fileName(definition.path)}`, address: codeAt(definition) },
		uses: { count: uses.length, rows: uses.slice(0, 5).map((use) => ({ path: use.path, line: use.line, go: codeAt({ path: use.path, startLine: use.line, endLine: use.line }) })) },
		ask: codeAt(definition, "lines"),
	};
}

interface Found { glyph: string; name: string; detail: string; go: string; isCode?: boolean }
const group = (title: string, rows: Found[]) => rows.length ? [{ title, rows }] : [];

/** What a few words lead to. Names are there at once; with `deep` the text of the files is searched as well. */
export async function find(study: Study, asked: string, deep: boolean, signal: AbortSignal) {
	const { navigator: { index }, texts, codebase: { documents: { tour } } } = study;
	const query = asked.trim();
	const held = await texts.all();
	const reach = { files: index.files.length, held: held.size };
	if (!query) {
		return { ...reach, groups: group("Where to begin", tour.stops.slice(0, 8).map(({ title, path, startLine, endLine }) => ({ glyph: "route", name: title, detail: path, go: codeAt({ path, startLine, endLine }) }))) };
	}
	const names = findByName(index, query, 12);
	const inside = deep ? await inTurns(findInside(index, held, query, names), signal) : undefined;
	signal.throwIfAborted();
	return {
		...reach, groups: [
			...group("Names", names.map(({ kind, path, name, startLine, endLine, detail }) => ({ glyph: kind === "file" ? "doc" : "code", name, detail, go: codeAt({ path, startLine, endLine }) }))),
			...group("Places about this", (inside?.places ?? []).map(({ path, startLine, endLine, symbol, preview }) => ({ glyph: "target", name: symbol ?? fileName(path), detail: `${path}:${startLine} · ${preview}`, go: codeAt({ path, startLine, endLine }) }))),
			...group("Lines with this text", (inside?.lines ?? []).map(({ path, line, text }) => ({ glyph: "search", name: text, detail: `${path}:${line}`, go: codeAt({ path, startLine: line, endLine: line }), isCode: true }))),
		],
	};
}

/** Brings more of the text here, so that a prepared copy can be searched too. */
export async function readRest({ navigator: { index }, texts }: Study, signal: AbortSignal) {
	await texts.fill(everyPath(index), MOST_BYTES, signal).catch(() => signal.throwIfAborted());
	return { files: index.files.length, held: (await texts.all()).size };
}
const everyPath = (index: CodebaseIndex) => index.files.map(({ path }) => path);
