import type { CodebaseNavigator, CodeLocation } from "./navigate";

/**
 * Lines a tutor cites. The tutor writes `[src/app.ts:12-30]`; a reference only
 * becomes a link when those lines exist at the commit being read, and one that
 * looks like code but does not is marked as unverified instead of hidden.
 */

const LINK = "#code-";
const PAST = /^#past-([0-9a-f]{7,64})-/;
const MISSING = "#code-missing";
const FILM_LINK = "#film-";
/**
 * Code first, so a citation inside a fence or a code span is left alone. Folders
 * can have brackets in their names, such as `[slug]` and `[[...path]]`. A bracket
 * before an address is a link, or says where one of that name leads.
 */
const CODE_OR_BRACKET = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|\[((?:[^[\]\n]|\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]){1,600})\](?!\(|:\s*<?\w+:\/\/)|(`+)[^`][\s\S]*?\2/g;
/** A second range in the file that was named before it: the `40-52` of `[src/app.ts:12-30, 40-52]`. */
const RANGE = /^`*L?\d{1,7}(?:\s*[-–—]\s*L?\d{1,7})?`*$/;
const FILM = /^film:\s*([0-9a-f]{8})$/i;
const REFERENCE = /^(.+?)(?::|#)L?(\d{1,7})(?:\s*[-–—]\s*L?(\d{1,7}))?$/;

/** Lines as they were at an earlier commit, in a conversation that went on when the code did. */
export interface PastLocation extends CodeLocation {
	sha: string;
}

export function locationLabel(location: CodeLocation): string {
	return `${location.path}:${location.startLine}${location.endLine > location.startLine ? `-${location.endLine}` : ""}`;
}

/** The file a tutor means by `path`: exactly, or by an ending only one file has. */
function resolvePath(path: string, navigator: CodebaseNavigator): string | undefined {
	const clean = path.trim().replace(/^\.?\//, "");
	if (navigator.file(clean)) return clean;
	const endings = clean ? navigator.index.files.filter((file) => file.path.endsWith(`/${clean}`)) : [];
	return endings.length === 1 ? endings[0]!.path : undefined;
}

/** `undefined` when the text is no code reference at all, `"missing"` when it is one that does not resolve. */
export function resolveReference(text: string, navigator: CodebaseNavigator): CodeLocation | "missing" | undefined {
	const plain = text.trim().replace(/^`+|`+$/g, "").trim();
	const match = REFERENCE.exec(plain);
	if (!match) {
		const path = /[/.]/.test(plain) && !/\s/.test(plain) ? resolvePath(plain, navigator) : undefined;
		return path ? { path, startLine: 1, endLine: navigator.file(path)!.lines } : undefined;
	}
	const [, written, first, last] = match;
	const looksLikePath = /[/.]/.test(written!) && !/\s/.test(written!);
	const path = resolvePath(written!, navigator);
	if (!path) return looksLikePath ? "missing" : undefined;
	const startLine = Number(first);
	const location = { path, startLine, endLine: last ? Number(last) : startLine };
	return navigator.holds(location) ? location : "missing";
}

/** Characters that would start markup inside a link's text: a path such as `__init__.py` must stay as written. */
const escapeLabel = (text: string) => text.replace(/[\\*_~`<>|&[\]]/g, "\\$&");

const hrefFor = ({ path, startLine, endLine }: CodeLocation, start: string): string =>
	`${start}${encodeURIComponent(path).replace(/[()]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)}:${startLine}-${endLine}`;

/** The references in one bracket, each with its file: a range alone belongs to the file before it. */
function partsOf(bracketed: string): string[] {
	let file: string | undefined;
	return bracketed.split(/\s*[;,]\s*/).filter(Boolean).map((part) => {
		if (file && RANGE.test(part)) return `${file}:${part.replace(/`/g, "")}`;
		file = REFERENCE.exec(part.trim().replace(/^`+|`+$/g, ""))?.[1];
		return part;
	});
}

/**
 * Turns the code references in a tutor's Markdown into links that `locationFromHref` reads
 * back, and those to films into ones for `filmFromHref`. `nameOfFilm` says what a film is called.
 * `writtenAt` is the commit of the words when the code has moved on since: their lines are not in
 * the index then, so their links are for `pastFromHref`.
 */
export function linkCodeReferences(markdown: string, navigator: CodebaseNavigator, nameOfFilm: (id: string) => string | undefined = () => undefined, writtenAt?: string): string {
	const known: CodebaseNavigator = writtenAt ? { ...navigator, holds: () => true } : navigator;
	const isWhole = ({ path, startLine, endLine }: CodeLocation) => startLine === 1 && endLine === navigator.file(path)!.lines;
	return markdown.replace(CODE_OR_BRACKET, (whole, bracketed: string | undefined) => {
		if (bracketed === undefined) return whole;
		const film = FILM.exec(bracketed.trim())?.[1]?.toLowerCase();
		if (film) return `[${escapeLabel((nameOfFilm(film) ?? "The film").replace(/[[\]`]/g, ""))}](${FILM_LINK}${film})`;
		const parts = partsOf(bracketed);
		const found = parts.map((part) => resolveReference(part, known));
		// A bracket around words can still hold one with a reference in it.
		if (!parts.length || found.some((entry) => entry === undefined)) return bracketed.includes("[") ? `[${linkCodeReferences(bracketed, navigator, nameOfFilm, writtenAt)}]` : whole;
		return found.map((entry, index) => entry === "missing"
			? `[${escapeLabel(parts[index]!.replace(/`/g, ""))}](${MISSING})`
			: `[${escapeLabel(locationLabel(entry as CodeLocation))}](${hrefFor(entry as CodeLocation, writtenAt && !isWhole(entry as CodeLocation) ? `#past-${writtenAt}-` : LINK)})`).join(" ");
	});
}

function readLocation(text: string): CodeLocation | undefined {
	const match = /^(.+):(\d+)-(\d+)$/.exec(text);
	if (!match) return undefined;
	try {
		return { path: decodeURIComponent(match[1]!), startLine: Number(match[2]), endLine: Number(match[3]) };
	} catch {
		return undefined;
	}
}

export function locationFromHref(href: string): CodeLocation | "missing" | undefined {
	if (href === MISSING) return "missing";
	return href.startsWith(LINK) ? readLocation(href.slice(LINK.length)) : undefined;
}

export function pastFromHref(href: string): PastLocation | undefined {
	const [start, sha] = PAST.exec(href) ?? [];
	const location = start && readLocation(href.slice(start.length));
	return location ? { ...location, sha: sha! } : undefined;
}

/** The film a link opens, by its id. */
export const filmFromHref = (href: string): string | undefined => href.startsWith(FILM_LINK) ? href.slice(FILM_LINK.length) : undefined;
