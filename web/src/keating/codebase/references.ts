import type { CodebaseNavigator, CodeLocation } from "./navigate";

/**
 * Lines a tutor cites. The tutor writes `[src/app.ts:12-30]`; a reference only
 * becomes a link when those lines exist at the commit being read, and one that
 * looks like code but does not is marked as unverified instead of hidden.
 */

const LINK = "#code-";
const MISSING = "#code-missing";
const FILM_LINK = "#film-";
/** Code first, so a citation inside a fence or a code span is left alone. */
const CODE_OR_BRACKET = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|\[([^[\]\n]{1,600})\](?!\(|:)|(`+)[^`][\s\S]*?\2/g;
const FILM = /^film:\s*([0-9a-f]{8})$/i;
const REFERENCE = /^(.+?)(?::|#)L?(\d{1,7})(?:\s*[-–—]\s*L?(\d{1,7}))?$/;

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
const escapeLabel = (text: string) => text.replace(/[\\*_~`<>|&]/g, "\\$&");

function hrefFor(location: CodeLocation): string {
	return `${LINK}${encodeURIComponent(location.path).replace(/[()]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)}:${location.startLine}-${location.endLine}`;
}

/**
 * Turns the code references in a tutor's Markdown into links that `locationFromHref` reads
 * back, and those to films into ones for `filmFromHref`. `nameOfFilm` says what a film is called.
 */
export function linkCodeReferences(markdown: string, navigator: CodebaseNavigator, nameOfFilm: (id: string) => string | undefined = () => undefined): string {
	return markdown.replace(CODE_OR_BRACKET, (whole, bracketed: string | undefined) => {
		if (bracketed === undefined) return whole;
		const film = FILM.exec(bracketed.trim())?.[1]?.toLowerCase();
		if (film) return `[${escapeLabel((nameOfFilm(film) ?? "The film").replace(/[[\]`]/g, ""))}](${FILM_LINK}${film})`;
		const parts = bracketed.split(/\s*[;,]\s*/).filter(Boolean);
		const found = parts.map((part) => resolveReference(part, navigator));
		if (!parts.length || found.some((entry) => entry === undefined)) return whole;
		return found.map((entry, index) => entry === "missing"
			? `[${escapeLabel(parts[index]!.replace(/`/g, ""))}](${MISSING})`
			: `[${escapeLabel(locationLabel(entry as CodeLocation))}](${hrefFor(entry as CodeLocation)})`).join(" ");
	});
}

export function locationFromHref(href: string): CodeLocation | "missing" | undefined {
	if (href === MISSING) return "missing";
	const match = href.startsWith(LINK) ? /^(.+):(\d+)-(\d+)$/.exec(href.slice(LINK.length)) : null;
	if (!match) return undefined;
	try {
		return { path: decodeURIComponent(match[1]!), startLine: Number(match[2]), endLine: Number(match[3]) };
	} catch {
		return undefined;
	}
}

/** The film a link opens, by its id. */
export const filmFromHref = (href: string): string | undefined => href.startsWith(FILM_LINK) ? href.slice(FILM_LINK.length) : undefined;
