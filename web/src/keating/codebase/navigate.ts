import type { CodebaseIndex, IndexedFile, IndexedSymbol } from "../../../../shared/codebase/index.js";

/** Following names through an index: where something is defined, and who uses it. */

export interface CodeLocation {
	path: string;
	startLine: number;
	endLine: number;
}

export interface Definition extends CodeLocation {
	symbol: IndexedSymbol;
	/** How it was found. "only-match" means no import names it, but one exported symbol in the repository does. */
	via: "same-file" | "import" | "only-match";
}

export interface FileUse {
	path: string;
	line: number;
	names: readonly string[];
	/** Set when the file refers to the other without an import statement. */
	reference?: true;
}

export interface CodebaseNavigator {
	readonly index: CodebaseIndex;
	file(path: string): IndexedFile | undefined;
	/** The innermost symbol whose lines hold `line`. */
	symbolAt(path: string, line: number): IndexedSymbol | undefined;
	/** What `name`, written on `line` of `path`, refers to; undefined when the index cannot tell. */
	definition(path: string, name: string, line: number): Definition | undefined;
	/** Files this one depends on, in the order it names them. */
	uses(path: string): FileUse[];
	/** Files that depend on this one, most depended-upon first. */
	usedBy(path: string): FileUse[];
	/** Every place that takes `name` from `path`. */
	usesOf(path: string, name: string): FileUse[];
	/** Whether a line range exists in the indexed commit. */
	holds(location: CodeLocation): boolean;
}

const at = (path: string, symbol: IndexedSymbol, via: Definition["via"]): Definition => ({ path, startLine: symbol.line, endLine: symbol.endLine, symbol, via });

/** A method and a top-level function can share a name: an import can only mean the exported, top-level one. */
function exportedSymbol(file: IndexedFile, name: string): IndexedSymbol | undefined {
	const named = file.symbols.filter((symbol) => symbol.name === name);
	return named.find((symbol) => symbol.exported && !symbol.parent) ?? named.find((symbol) => symbol.exported) ?? named.find((symbol) => !symbol.parent) ?? named[0];
}

export function createNavigator(index: CodebaseIndex): CodebaseNavigator {
	const byPath = new Map(index.files.map((file, position) => [file.path, position]));
	const incoming = new Map<number, Array<FileUse & { rank: number }>>();
	const exported = new Map<string, Array<{ path: string; symbol: IndexedSymbol }>>();
	for (const file of index.files) {
		for (const edge of file.imports) {
			const uses = incoming.get(edge.to) ?? [];
			uses.push({ path: file.path, line: edge.line, names: edge.names ?? [], ...(edge.reference ? { reference: true } : {}), rank: file.rank });
			incoming.set(edge.to, uses);
		}
		for (const symbol of file.symbols) {
			if (!symbol.exported || symbol.parent || symbol.kind === "heading") continue;
			const found = exported.get(symbol.name) ?? [];
			found.push({ path: file.path, symbol });
			exported.set(symbol.name, found);
		}
	}
	for (const uses of incoming.values()) uses.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path));
	const file = (path: string) => { const position = byPath.get(path); return position === undefined ? undefined : index.files[position]; };
	const usedBy = (path: string): FileUse[] => {
		const position = byPath.get(path);
		return position === undefined ? [] : (incoming.get(position) ?? []).map(({ rank: _rank, ...use }) => use);
	};
	return {
		index,
		file,
		symbolAt(path, line) {
			let found: IndexedSymbol | undefined;
			for (const symbol of file(path)?.symbols ?? []) {
				if (symbol.line <= line && line <= symbol.endLine && (!found || symbol.endLine - symbol.line <= found.endLine - found.line)) found = symbol;
			}
			return found;
		},
		definition(path, name, line) {
			const here = file(path);
			if (!here || !name) return undefined;
			for (const edge of here.imports) {
				if (!edge.names?.includes(name)) continue;
				const target = index.files[edge.to]!;
				const symbol = exportedSymbol(target, name);
				if (symbol) return at(target.path, symbol, "import");
			}
			const local = here.symbols.filter((symbol) => symbol.name === name && symbol.kind !== "heading");
			if (local.length) {
				// Two classes can each have a `render`: prefer the one beside the line that names it.
				const enclosing = this.symbolAt(path, line);
				const sibling = local.find((symbol) => symbol.parent && (symbol.parent === enclosing?.name || symbol.parent === enclosing?.parent));
				return at(path, sibling ?? local.find((symbol) => !symbol.parent) ?? local[0]!, "same-file");
			}
			const elsewhere = exported.get(name);
			return elsewhere?.length === 1 ? at(elsewhere[0]!.path, elsewhere[0]!.symbol, "only-match") : undefined;
		},
		uses(path) {
			return (file(path)?.imports ?? []).map((edge) => ({
				path: index.files[edge.to]!.path, line: edge.line, names: edge.names ?? [], ...(edge.reference ? { reference: true as const } : {}),
			}));
		},
		usedBy,
		usesOf: (path, name) => usedBy(path).filter((use) => use.names.includes(name)),
		holds(location) {
			const target = file(location.path);
			return target !== undefined && location.startLine >= 1 && location.endLine >= location.startLine && location.endLine <= target.lines;
		},
	};
}

/** The identifier around `offset` in one line of code, or undefined on punctuation and space. */
export function identifierAt(line: string, offset: number): { name: string; start: number; end: number } | undefined {
	const part = /[\p{L}\p{N}_$]/u;
	let start = Math.min(offset, line.length);
	let end = start;
	while (start > 0 && part.test(line[start - 1]!)) start -= 1;
	while (end < line.length && part.test(line[end]!)) end += 1;
	const name = line.slice(start, end);
	return name && !/^\p{N}/u.test(name) ? { name, start, end } : undefined;
}

export interface OutlineNode {
	symbol: IndexedSymbol;
	children: OutlineNode[];
}

/** A file's symbols nested as they are written. */
export function outline(file: IndexedFile): OutlineNode[] {
	const roots: OutlineNode[] = [];
	const open: OutlineNode[] = [];
	for (const symbol of [...file.symbols].sort((a, b) => a.line - b.line || b.endLine - a.endLine)) {
		while (open.length) {
			const last = open[open.length - 1]!.symbol;
			if (symbol.parent === last.name && symbol.line >= last.line && symbol.endLine <= last.endLine) break;
			open.pop();
		}
		const node: OutlineNode = { symbol, children: [] };
		(open[open.length - 1]?.children ?? roots).push(node);
		open.push(node);
	}
	return roots;
}
