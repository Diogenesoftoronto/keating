import { useEffect, useMemo, useState, type ReactNode } from "react";
import { codeLines, type CodeLine } from "../../../../shared/code-highlight/index.js";
import { classes } from "../../design-system/kit/primitives";
import { filledIn, splitSource } from "../../keating/codebase/text";
import { useFileText, useFiles } from "./desk";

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
	if (!text) return [];
	const key = `${language}\n${path}\n${text}`;
	const ready = highlighted.get(key);
	if (ready) return ready;
	const lines = codeLines(text, language, path);
	highlighted.set(key, lines);
	for (const old of [...highlighted.keys()].slice(0, -KEPT_FILES)) highlighted.delete(old);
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

interface Excerpt {
	text: string;
	startLine: number;
}

/** A file with `text` in the place of an excerpt from it. Undefined when something else stands there, because the excerpt is from another commit. */
function withInPlace(file: string, { text: excerpt, startLine }: Excerpt, text: string): string | undefined {
	const lines = splitSource(file);
	const cut = splitSource(excerpt);
	// A question may have changed a line of it, or hidden a name.
	const same = cut.filter((line, at) => line === lines[startLine - 1 + at]).length;
	if (same * 2 < cut.length) return undefined;
	return [...lines.slice(0, startLine - 1), ...splitSource(text), ...lines.slice(startLine - 1 + cut.length)].join("\n");
}

/**
 * Coloured tokens for lines cut out of a file. That a line stands inside a comment shows only in the whole file, so
 * the lines are coloured there and cut out again. While the file is not at hand they are coloured on their own.
 * With `place`, the text stands in for that excerpt, as what was there before a change does.
 */
function useExcerptLines(text: string, language: string | null, path: string, place: Excerpt): CodeLine[] | undefined {
	const file = useFileText(useFiles(), path);
	const source = file.status === "ready" ? file.text : undefined;
	const { text: excerpt, startLine } = place;
	const whole = useMemo(() => source === undefined ? undefined : withInPlace(source, { text: excerpt, startLine }, text), [source, excerpt, startLine, text]);
	const alone = useCodeLines(text, language, path);
	const cut = useCodeLines(whole ?? "", language, path)?.slice(startLine - 1, startLine - 1 + splitSource(text).length);
	return cut?.some((line) => line.some(({ kind }) => kind)) ? cut : alone;
}

export function CodeText({ tokens, plain }: { tokens: CodeLine | undefined; plain: string }) {
	if (!tokens) return <>{plain}</>;
	return <>{tokens.map((token, index) => token.kind ? <span key={index} data-t={token.kind}>{token.text}</span> : token.text)}</>;
}

const TONE_NAMES: Record<CodeTone, string> = {
	focus: "in focus", cited: "cited", picked: "selected", added: "added", removed: "removed", right: "the changed line", wrong: "your answer",
};
export const toneName = (tone: CodeTone) => TONE_NAMES[tone];

interface ExcerptProps extends Excerpt {
	path: string;
	language: string | null;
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
	const lines = splitSource(text);
	const tokens = useExcerptLines(text, language, path, { text, startLine });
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

/** Code with a gap for what is asked. Once the answer is out, the gap holds what the file says. */
export function GapExcerpt({ code: { path, language, startLine, text }, isTold, tones, label }: {
	code: Excerpt & { path: string; language: string | null }; isTold: boolean; tones?: ReadonlyMap<number, CodeTone>; label: string;
}) {
	const file = useFileText(useFiles(), isTold ? path : undefined);
	const source = isTold && file.status === "ready" ? file.text : undefined;
	const filled = useMemo(() => source === undefined ? undefined : filledIn({ text, startLine }, source), [source, text, startLine]);
	const marks = useMemo(() => filled ? new Map<number, CodeTone>([...filled.lines.map((line) => [line, "cited"] as const), ...tones ?? []]) : tones, [filled, tones]);
	return <CodeExcerpt text={filled?.text ?? text} path={path} language={language} startLine={startLine} tones={marks} label={label} />;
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
	before?: Excerpt; after?: Excerpt; path: string; language: string | null; label: string;
}) {
	const rows = useMemo(() => diffLines(before ? splitSource(before.text) : [], after ? splitSource(after.text) : [], before?.startLine, after?.startLine), [before, after]);
	const place = after ?? before ?? { text: "", startLine: 1 };
	const old = useExcerptLines(before?.text ?? "", language, path, place);
	const now = useExcerptLines(after?.text ?? "", language, path, place);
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
