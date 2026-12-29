import { searchCodebase, type CodebaseIndex, type SearchResult } from "../../../../shared/codebase/index.js";
import { findText, type Match, type TextMatch } from "./tree";

const PLACES = 10;
const LINES = 16;

const at = (path: string, line = 1) => `${path}:${line}`;

/**
 * What a few words lead to inside the files: the places that answer them best,
 * then the lines that hold exactly what was typed. What the list of names shows
 * already is left out, so nothing is offered twice.
 */
export function findInside(index: CodebaseIndex, texts: ReadonlyMap<string, string>, query: string, names: readonly Match[]): { places: SearchResult[]; lines: TextMatch[] } {
	const shown = new Set(names.map(({ path, startLine }) => at(path, startLine)));
	const isNew = (path: string, line: number) => !shown.has(at(path, line)) && Boolean(shown.add(at(path, line)));
	const places = searchCodebase(index, query, { files: texts, limit: PLACES + names.length }).filter(({ path, startLine }) => isNew(path, startLine)).slice(0, PLACES);
	const lines = findText(index, texts, query, LINES + shown.size).filter(({ path, line }) => isNew(path, line)).slice(0, LINES);
	return { places, lines };
}
