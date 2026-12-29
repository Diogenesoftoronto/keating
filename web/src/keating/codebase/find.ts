import { searchSteps, type CodebaseIndex, type SearchResult } from "../../../../shared/codebase/index.js";
import type { Steps } from "./steps";
import { textSteps, type Match, type TextMatch } from "./tree";

const PLACES = 10;
const LINES = 16;

const at = (path: string, line = 1) => `${path}:${line}`;

export interface Found {
	places: SearchResult[];
	lines: TextMatch[];
}

/**
 * What a few words lead to inside the files: the places that answer them best,
 * then the lines that hold exactly what was typed. What the list of names shows
 * already is left out, so nothing is offered twice. In a repository of a thousand
 * files this takes long enough to feel, so it comes in steps.
 */
export function* findInside(index: CodebaseIndex, texts: ReadonlyMap<string, string>, query: string, names: readonly Match[]): Steps<Found> {
	const shown = new Set(names.map(({ path, startLine }) => at(path, startLine)));
	const isNew = (path: string, line: number) => !shown.has(at(path, line)) && Boolean(shown.add(at(path, line)));
	const places = (yield* searchSteps(index, query, { files: texts, limit: PLACES + names.length })).filter(({ path, startLine }) => isNew(path, startLine)).slice(0, PLACES);
	const lines = (yield* textSteps(index, texts, query, LINES + shown.size)).filter(({ path, line }) => isNew(path, line)).slice(0, LINES);
	return { places, lines };
}
