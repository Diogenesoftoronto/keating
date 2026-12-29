/** The blocks of code in an explanation, and which of them were really copied from the repository it is about. */
import { citeLines, verifyQuote, type Citation, type CodebaseIndex, type FileTexts } from "../../../../shared/codebase/index.js";

export interface Block {
	/** Markdown, as it stands in the explanation. */
	markdown: string;
	/** What is between the fences. Absent for prose. */
	code?: string;
}

/** An explanation cut at its fenced blocks of code. Put together again, the pieces are the whole. */
export function blocksOf(explanation: string): Block[] {
	const blocks: Block[] = [];
	let from = 0;
	for (const { 0: whole, 2: code, index } of explanation.matchAll(/^(```|~~~)[^\n]*\n([\s\S]*?)^\1[^\S\n]*$/gm)) {
		if (index > from) blocks.push({ markdown: explanation.slice(from, index) });
		blocks.push({ markdown: whole, code: code! });
		from = index + whole.length;
	}
	return from < explanation.length ? [...blocks, { markdown: explanation.slice(from) }] : blocks;
}

/** Shorter than this, code is found in some file by chance. */
const TELLING = 16;

/** Where each block of code of an explanation was copied from, or null for one that stands nowhere in these files. */
export function originsOf(explanation: string, index: CodebaseIndex, files: FileTexts, paths: readonly string[]): Array<Citation | null> {
	return blocksOf(explanation).flatMap(({ code }) => {
		if (code === undefined) return [];
		if (code.replace(/\s/g, "").length < TELLING) return [null];
		for (const path of new Set(paths)) {
			const text = files.get(path);
			const found = text === undefined ? null : verifyQuote(text, code);
			if (found) return [citeLines(index, path, text!, found.startLine, found.endLine)];
		}
		return [null];
	});
}
