import { MAX_QUOTE_LENGTH } from "../passage-quote";
import type { CodeTexts } from "./library";
import type { CodeLocation } from "./navigate";
import { splitSource } from "./text";

/** Lines of an earlier commit, with the code that stood there. */
export interface PastLines extends CodeLocation {
	code: string;
}

/** Code is still the same when only its place or its indentation changed. */
const words = (text: string) => text.replace(/\s+/g, " ").trim();

/** Where that code is in the text of its file now: of several places, the one nearest to where it was. */
export function findAgain(text: string, { startLine, endLine, code }: PastLines): Omit<CodeLocation, "path"> | undefined {
	const wanted = words(code);
	if (!wanted) return undefined;
	const lines = splitSource(text);
	const count = endLine - startLine + 1;
	const isIt = (now: string) => now === wanted || (wanted.length >= MAX_QUOTE_LENGTH && now.startsWith(wanted));
	let found: number | undefined;
	for (let at = 0; at + count <= lines.length; at += 1) {
		const nearer = found === undefined || Math.abs(at + 1 - startLine) < Math.abs(found - startLine);
		if (nearer && isIt(words(lines.slice(at, at + count).join("\n")))) found = at + 1;
	}
	return found === undefined ? undefined : { startLine: found, endLine: found + count - 1 };
}

/** What to open for lines of an earlier commit: the same code where it is now, or its file without any lines when it is gone. */
export async function placeNow(texts: Pick<CodeTexts, "read">, past: PastLines): Promise<{ path: string } & Partial<CodeLocation>> {
	const text = await texts.read(past.path).catch(() => "");
	return { path: past.path, ...findAgain(text, past) };
}
