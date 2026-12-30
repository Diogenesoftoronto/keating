/**
 * What a page about a codebase holds, as a list of blocks that any app can draw. The words are made here, from the
 * same rules as in the web app, and the app brings the look.
 *
 * `md` is Markdown in one paragraph with nothing in it but words, code, strong and emphasised words, and links. What
 * strangers wrote is escaped before it comes in, so it is only ever text. Every link is one of these addresses:
 *
 *   code:<path>#12-30     lines of a file, or the whole of it without a number
 *   part:<path>           a part of the code: a module or a folder
 *   map:<path>#12-30      the same on the map, down to a file and lines in it
 *   map:blank             the level of the map in view, without its names
 *   tie:<what>            why a part of the map uses another one, or is used by it
 *   at:<id>               a turning point, a chapter or a section of the overview
 *   stop:<id>             a place in the course
 *   film:<id>             a film about this codebase
 *   view:<name>           another view of this codebase
 *   review:commit:<id>    a change to walk through, or review:pull:<number>
 *   ask:<question>        a question for the tutor
 *   lines:<path>#12-30    lines to take into a question
 *   story:read            reads the history of the repository
 *   why:<what>            looks up more about why a file is the way it is
 *   https://…             a page on the web
 */
import type { CodeLocation } from "../../../web/src/keating/codebase/navigate.js";

export type Tone = "lede" | "soft" | "faint" | "when" | "alert";
export interface Action { label: string; go: string; glyph?: string; kind?: "primary" | "ghost" }
/** One line that leads somewhere, and a sentence under it. */
export interface Row { md: string; note?: string; says?: string; go?: string }
export type Block =
	| { t: "text"; md: string; tone?: Tone; glyph?: string }
	| { t: "title"; md: string; count?: string; level?: number }
	/** Words somebody wrote, and where they stand. */
	| { t: "quote"; md: string; by?: string; title?: string; go?: string; date?: string }
	| { t: "links"; rows: Row[] }
	| { t: "fold"; title: string; blocks: Block[]; open?: boolean }
	| { t: "actions"; actions: Action[] }
	/** How far something is, as a bar with its numbers. */
	| { t: "meter"; label: string; value: number; max: number }
	| { t: "facts"; rows: Array<{ name: string; md: string }> }
	/** Things of one kind below each other, each made of blocks. */
	| { t: "list"; items: Block[][] }
	/** What a file declares: its sign, its name and its line, moved in by `depth`. */
	| { t: "outline"; rows: Array<{ mark: string; kind: string; name: string; line: number; depth: number; go: string; tip?: string; here?: boolean }> }
	/** How much a part was changed, step by step. */
	| { t: "spark"; name: string; go: string; counts: number[]; md: string }
	| { t: "table"; head: string[]; rows: string[][] };

const named = (path: string) => encodeURIComponent(path).replace(/%2F/g, "/").replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
export const codeAt = ({ path, startLine, endLine }: { path: string } & Partial<CodeLocation>, scheme = "code") =>
	`${scheme}:${named(path)}${startLine ? `#${startLine}${endLine && endLine > startLine ? `-${endLine}` : ""}` : ""}`;
export const partAt = (path: string) => `part:${named(path)}`;
export const askFor = (question: string) => `ask:${named(question)}`;
export const filmAt = (id: string) => `film:${named(id)}`;
export const placeAt = (id: string) => `at:${named(id)}`;

/** Words as Markdown that shows exactly them. A line break stays one. */
export const plain = (words: string) => words.replace(/[\\`*_{}[\]()<>#+\-.!|~:@&$^="]/g, "\\$&").replace(/[ \t]*\n[ \t]*/g, "\\\n");

/** A code span that can hold backticks itself. */
export function code(text: string): string {
	const line = text.replace(/\s*\n\s*/g, " ");
	if (!line.trim()) return plain(line);
	const longest = Math.max(0, ...[...line.matchAll(/`+/g)].map(([run]) => run.length));
	const fence = "`".repeat(longest + 1);
	const pad = /^`|`$/.test(line) ? " " : "";
	return `${fence}${pad}${line}${pad}${fence}`;
}

/** Words with code between backticks, such as a title. */
export const spans = (text: string) => text.split(/(`[^`]+`)/).map((part) => part.startsWith("`") && part.length > 2 ? code(part.slice(1, -1)) : plain(part)).join("");

/** `words` are Markdown already. */
export const link = (words: string, go: string) => `[${words}](${go})`;

/** Only pages on the web are links. Anything else that a repository names is not one that Keating follows. */
export const web = (url: string | null | undefined) => (url && /^https?:\/\/[^\s<>]+$/i.test(url) ? url.replace(/[()]/g, (sign) => (sign === "(" ? "%28" : "%29")) : undefined);

/** "one, two and three", of Markdown. */
export const listed = (parts: readonly string[]) => new Intl.ListFormat(undefined, { type: "conjunction" }).format([...new Set(parts)]);

/** Only what is there. */
export const some = <T>(...parts: ReadonlyArray<T | T[] | false | null | undefined | "" | 0>): T[] => parts.flatMap((part) => part ? part as T | T[] : []) as T[];

const MARKS = /(`+)(.+?)\1|\*\*(?=[\p{L}\p{N}"'“‘`[(])(.+?)(?<=\S)\*\*|(?<![\p{L}\p{N}*])\*(?=[\p{L}\p{N}"'“‘`[(])([^*]+)(?<=\S)\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_])_(?=[\p{L}\p{N}"'“‘`[(])([^_]+)(?<=\S)_(?![\p{L}\p{N}_])|!?\[([^\]]*)\]\([^()\s]*\)/u;

/** Lines someone broke to fit a terminal, joined again. A paragraph, a list item and an indented line keep their own. */
const flowing = (text: string) => text.replace(/\r\n?/g, "\n").replace(/(?<=\S)[ \t]*\n(?!\s|[-*+•] |\d+[.)] |#{1,6} |>|$)/g, " ");

/**
 * What a stranger wrote, with the marks of Markdown shown as what they mean, as `WrittenWords` in the web app does it.
 * Nothing else in it is markup: a link is only its words, and a picture its description.
 */
export function written(text: string, isWithin = false): string {
	const whole = isWithin ? text : flowing(text).trim().replace(/\n{2,}/g, "\n");
	const found = MARKS.exec(whole);
	if (!found) return plain(whole);
	const [all, , span, strong, starred, underlined, linked] = found;
	const emphasis = starred ?? underlined;
	const shown = span !== undefined ? code(span) : strong !== undefined ? `**${written(strong, true)}**` : emphasis !== undefined ? `*${written(emphasis, true)}*` : written(linked!, true);
	return plain(whole.slice(0, found.index)) + shown + written(whole.slice(found.index + all.length), true);
}
