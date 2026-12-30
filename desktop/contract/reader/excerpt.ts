/** Lines of code to draw beside a question or a step: with their numbers, their colours and a mark where one stands out. */
import { codeLines, type CodeLine } from "../../../shared/code-highlight/index.js";
import { diffLines } from "../../../web/src/components/codebase/diff-lines.js";
import { filledIn, splitSource } from "../../../web/src/keating/codebase/text.js";
import type { Study } from "./desk.js";

export type LineTone = "cited" | "added" | "removed" | "right" | "wrong";
/** `n` is the line of the file, `m` the one after a change. `parts` are pairs of a kind and a text. */
export interface CodeRow { n?: number; m?: number; tone?: LineTone; parts: Array<[string, string]> }
export interface Excerpt { label: string; rows: CodeRow[]; isDiff?: true }
interface Cut { text: string; startLine: number }
interface Source { path: string; language: string | null }

/** So long an answer waits for the text of a file from its forge. The lines of a question are there without it. */
const PATIENCE_MS = 6_000;

const parts = (line: CodeLine | undefined, plain: string): CodeRow["parts"] => line ? line.map(({ kind, text }) => [kind ?? "", text]) : [["", plain]];
const held = async ({ texts }: Study, path: string) => (await texts.all()).get(path);
export const textOf = async (study: Study, path: string): Promise<string | undefined> =>
	await held(study, path) ?? await study.texts.read(path, AbortSignal.timeout(PATIENCE_MS)).catch(() => undefined);

/**
 * The colours of lines that were cut out of a file. That a line stands inside a comment shows only in the whole file, so
 * they are coloured there when it is at hand. `place` is the excerpt that the text stands in for.
 */
async function colours(study: Study, text: string, { path, language }: Source, place: Cut): Promise<Array<CodeLine | undefined>> {
	const file = await held(study, path);
	const [shown, cut] = [splitSource(text), splitSource(place.text)];
	if (file !== undefined) {
		const lines = splitSource(file);
		const same = cut.filter((line, at) => line === lines[place.startLine - 1 + at]).length;
		if (same * 2 >= cut.length) {
			const whole = [...lines.slice(0, place.startLine - 1), ...shown, ...lines.slice(place.startLine - 1 + cut.length)].join("\n");
			const found = codeLines(whole, language, path).slice(place.startLine - 1, place.startLine - 1 + shown.length);
			if (found.some((line) => line.some(({ kind }) => kind))) return found;
		}
	}
	return codeLines(text, language, path);
}

/** Some lines of a file, numbered as they are there. */
export async function excerpt(study: Study, { path, language, text, startLine }: Source & Cut, label: string, tones: ReadonlyMap<number, LineTone> = new Map()): Promise<Excerpt> {
	const found = await colours(study, text, { path, language }, { text, startLine });
	return { label, rows: splitSource(text).map((line, at) => { const [n, tone] = [startLine + at, tones.get(startLine + at)]; return { n, ...(tone ? { tone } : {}), parts: parts(found[at], line) }; }) };
}

/** A piece of code without line numbers, where a number would give something away. */
export const snippet = (text: string, { path, language }: Source): CodeRow[] => { const found = codeLines(text, language, path); return splitSource(text).map((line, at) => ({ parts: parts(found[at], line) })); };

/** Lines with a gap for what is asked, once the answer is out: the gap holds what the file says. */
export async function filled(study: Study, code: Source & Cut, label: string, tones: ReadonlyMap<number, LineTone> = new Map()): Promise<Excerpt> {
	const source = await textOf(study, code.path);
	const whole = source === undefined ? undefined : filledIn(code, source);
	return excerpt(study, whole ? { ...code, text: whole.text } : code, label, new Map([...(whole?.lines ?? []).map((line) => [line, "cited"] as const), ...tones]));
}

/** One stretch before and after a change, in one column. */
export async function difference(study: Study, before: Cut, after: Cut, source: Source, label: string): Promise<Excerpt> {
	const [old, now] = await Promise.all([colours(study, before.text, source, after), colours(study, after.text, source, after)]);
	return {
		label, isDiff: true, rows: diffLines(splitSource(before.text), splitSource(after.text), before.startLine, after.startLine).map((row) => ({
			...(row.before === undefined ? {} : { n: row.before }), ...(row.after === undefined ? {} : { m: row.after }), ...(row.kind === "same" ? {} : { tone: row.kind }),
			parts: parts(row.after === undefined ? old[row.before! - before.startLine] : now[row.after - after.startLine], row.text),
		})),
	};
}
