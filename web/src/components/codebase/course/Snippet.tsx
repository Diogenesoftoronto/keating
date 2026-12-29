import { CodeText, useCodeLines } from "../code-text";
import { splitSource } from "../../../keating/codebase/text";

/** A piece of code without line numbers, where a number would give something away. */
export function Snippet({ text, language, path }: { text: string; language: string | null; path: string }) {
	const lines = splitSource(text);
	const tokens = useCodeLines(text, language, path);
	return <span className="cc-snippet">{lines.map((line, index) => <code key={index}><CodeText tokens={tokens?.[index]} plain={line} />{line ? "" : "\u200b"}</code>)}</span>;
}
