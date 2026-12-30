import { GAP } from "../../../../shared/codebase/course-types.js";

/** Source lines without the empty one a final newline would add. */
export function splitSource(text: string): string[] {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
	return lines;
}

/** Lines shown with a gap, as the file they were cut from has them, and which of them had one. Undefined when the file reads otherwise. */
export function filledIn({ text, startLine }: { text: string; startLine: number }, file: string): { text: string; lines: number[] } | undefined {
	const shown = text.split("\n");
	const written = splitSource(file).slice(startLine - 1, startLine - 1 + shown.length);
	const isSame = shown.every((line, at) => line.includes(GAP) ? written[at]?.startsWith(line.slice(0, line.indexOf(GAP))) : line === written[at]);
	const lines = shown.flatMap((line, at) => line.includes(GAP) ? [startLine + at] : []);
	return isSame && lines.length ? { text: written.join("\n"), lines } : undefined;
}
