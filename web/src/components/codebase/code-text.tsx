import { useEffect, useMemo, useState, type ReactNode } from "react";
import { codeLines, type CodeLine } from "../../../../shared/code-highlight/index.js";
import { classes } from "../../design-system/kit/primitives";

/** Lines of code as the codebase pages draw them: in the reader, beside a question, and before and after a change. */

export interface CodeRange {
	startLine: number;
	endLine: number;
}

/** Why a line stands out. Each tone has its own mark in the gutter, so none depends on colour alone. */
export type CodeTone = "focus" | "cited" | "picked" | "added" | "removed" | "right" | "wrong";

const highlighted = new Map<string, CodeLine[]>();
const KEPT_FILES = 16;
/** Colouring this much blocks for a few milliseconds at most, so it is done before the first paint. */
const COLOUR_AT_ONCE = 24_000;

function colour(text: string, language: string | null, path: string): CodeLine[] {
	const key = `${language}\n${path}\n${text}`;
	const ready = highlighted.get(key);
	if (ready) return ready;
	const lines = codeLines(text, language, path);
	highlighted.set(key, lines);
	for (const old of [...highlighted.keys()].slice(0, -KEPT_FILES)) highlighted.delete(old);
	return lines;
}

/** Source lines without the empty one a final newline would add. */
export function splitLines(text: string): string[] {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
	return lines;
}

/** Coloured tokens for a file. A long one shows as plain text first and is coloured a moment later. */
export function useCodeLines(text: string, language: string | null, path: string): CodeLine[] | undefined {
	const now = useMemo(() => text.length <= COLOUR_AT_ONCE || highlighted.has(`${language}\n${path}\n${text}`) ? colour(text, language, path) : undefined, [text, language, path]);
	const [later, setLater] = useState<{ text: string; lines: CodeLine[] }>();
	useEffect(() => {
		if (now) return;
		const timer = setTimeout(() => setLater({ text, lines: colour(text, language, path) }));
		return () => clearTimeout(timer);
	}, [now, text, language, path]);
	return now ?? (later?.text === text ? later.lines : undefined);
}

export function CodeText({ tokens, plain }: { tokens: CodeLine | undefined; plain: string }) {
	if (!tokens) return <>{plain}</>;
	return <>{tokens.map((token, index) => token.kind ? <span key={index} data-t={token.kind}>{token.text}</span> : token.text)}</>;
}

const TONE_NAMES: Record<CodeTone, string> = {
	focus: "in focus", cited: "cited", picked: "selected", added: "added", removed: "removed", right: "the changed line", wrong: "your answer",
};
export const toneName = (tone: CodeTone) => TONE_NAMES[tone];

interface ExcerptProps {
	text: string;
	path: string;
	language: string | null;
	startLine: number;
	label: string;
	tones?: ReadonlyMap<number, CodeTone>;
	/** Makes every line a choice, for questions answered by pointing at one. */
	onPick?: (line: number) => void;
	picked?: number;
	disabled?: boolean;
	className?: string;
}

/** A few lines of a file, numbered as they are there. */
export function CodeExcerpt({ text, path, language, startLine, label, tones, onPick, picked, disabled, className }: ExcerptProps) {
	const lines = splitLines(text);
	const tokens = useCodeLines(text, language, path);
	const row = (line: string, index: number): ReactNode => {
		const number = startLine + index;
		const tone = tones?.get(number);
		const body = <><span className="cb-n" aria-hidden={onPick ? undefined : true}>{number}</span><code><CodeText tokens={tokens?.[index]} plain={line} />{tone && <span className="k-sr"> ({toneName(tone)})</span>}</code></>;
		return onPick
			? <button type="button" role="radio" aria-checked={picked === number} key={number} className="cb-line" data-tone={tone ?? (picked === number ? "picked" : undefined)}
				disabled={disabled} tabIndex={picked === number || (picked === undefined && index === 0) ? 0 : -1} onClick={() => onPick(number)}>{body}</button>
			: <div key={number} className="cb-line" data-tone={tone}>{body}</div>;
	};
	return <div className={classes("cb-excerpt", className)} role={onPick ? "radiogroup" : "group"} aria-label={label} tabIndex={onPick ? undefined : 0}
		style={{ "--cb-digits": String(startLine + lines.length).length } as React.CSSProperties}
		onKeyDown={(event) => {
			if (!onPick || disabled) return;
			const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
			const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".cb-line")];
			const at = rows.indexOf(document.activeElement as HTMLElement);
			const next = step && at >= 0 ? rows[at + step] : undefined;
			if (!step) return;
			event.preventDefault();
			if (!next) return;
			next.focus();
			onPick(startLine + at + step);
		}}>
		<div className="cb-lines">{lines.map(row)}</div>
	</div>;
}

export interface DiffRow {
	kind: "same" | "added" | "removed";
	text: string;
	before?: number;
	after?: number;
}

/** Lines of two short texts matched up by their longest common subsequence. */
export function diffLines(before: string[], after: string[], beforeStart = 1, afterStart = 1): DiffRow[] {
	const width = after.length + 1;
	const longest = new Uint32Array((before.length + 1) * width);
	for (let i = before.length - 1; i >= 0; i -= 1) for (let j = after.length - 1; j >= 0; j -= 1) {
		longest[i * width + j] = before[i] === after[j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!);
	}
	const rows: DiffRow[] = [];
	let i = 0;
	let j = 0;
	while (i < before.length || j < after.length) {
		if (i < before.length && j < after.length && before[i] === after[j]) rows.push({ kind: "same", text: after[j]!, before: beforeStart + i++, after: afterStart + j++ });
		else if (j >= after.length || (i < before.length && longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!)) rows.push({ kind: "removed", text: before[i]!, before: beforeStart + i++ });
		else rows.push({ kind: "added", text: after[j]!, after: afterStart + j++ });
	}
	return rows;
}

/** One excerpt before and after a change, in one column. */
export function CodeDiff({ before, after, path, language, label }: {
	before?: { text: string; startLine: number }; after?: { text: string; startLine: number }; path: string; language: string | null; label: string;
}) {
	const rows = useMemo(() => diffLines(before ? splitLines(before.text) : [], after ? splitLines(after.text) : [], before?.startLine, after?.startLine), [before, after]);
	const old = useCodeLines(before?.text ?? "", language, path);
	const now = useCodeLines(after?.text ?? "", language, path);
	const digits = String(Math.max(before ? before.startLine + rows.length : 0, after ? after.startLine + rows.length : 0)).length;
	return <div className="cb-excerpt cb-diff" role="group" aria-label={label} tabIndex={0} style={{ "--cb-digits": digits } as React.CSSProperties}>
		<div className="cb-lines">{rows.map((row, index) => {
			const tokens = row.after !== undefined ? now?.[row.after - after!.startLine] : old?.[row.before! - before!.startLine];
			return <div key={index} className="cb-line" data-tone={row.kind === "same" ? undefined : row.kind}>
				<span className="cb-n" aria-hidden="true">{row.before ?? ""}</span><span className="cb-n" aria-hidden="true">{row.after ?? ""}</span>
				<code>{row.kind !== "same" && <span className="k-sr">{row.kind}: </span>}<CodeText tokens={tokens} plain={row.text} /></code>
			</div>;
		})}</div>
	</div>;
}
