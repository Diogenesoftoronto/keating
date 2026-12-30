import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { CodeLine } from "../../../../shared/code-highlight/index.js";
import { motionAllowed } from "../../design-system/motion";
import { identifierAt } from "../../keating/codebase/navigate";
import { splitSource } from "../../keating/codebase/text";
import { CodeText, toneName, useCodeLines, type CodeRange, type CodeTone } from "./code-text";

/** Lines drawn together. Only blocks near the window carry colours, so a long file stays light. */
const BLOCK = 60;
/** How far outside the window a block is still coloured. */
const NEAR = "900px 0px";

export interface CodeMark extends CodeRange {
	tone: CodeTone;
}

/** A note pinned to a line, such as the step of the course that starts there. */
export interface CodeNote {
	line: number;
	label: string;
	content: ReactNode;
	onOpen(): void;
}

export interface NamedAt {
	name: string;
	line: number;
	rect: DOMRect;
}

export interface CodePaneProps {
	path: string;
	text: string;
	language: string | null;
	marks?: readonly CodeMark[];
	notes?: readonly CodeNote[];
	/** Brings these lines into view whenever `key` changes. */
	reveal?: CodeRange & { key: string };
	/** Names this file at this commit. Coming back to it returns to the line that was at the top. */
	place?: string;
	picked?: CodeRange;
	onPick?(range: CodeRange | undefined): void;
	/** Whether a name leads somewhere; only those react to a click. */
	leads?(name: string, line: number): boolean;
	onName?(at: NamedAt): void;
}

interface BlockProps {
	from: number;
	lines: readonly string[];
	tokens: readonly CodeLine[] | undefined;
	near: boolean;
	/** One letter-free key per marked line, so an unrelated change elsewhere does not redraw this block. */
	tones: string;
	notes: readonly CodeNote[];
	cursor: number | undefined;
	pickable: boolean;
}

const CodeBlock = memo(function CodeBlock({ from, lines, tokens, near, tones, notes, cursor, pickable }: BlockProps) {
	const toneOf = new Map(tones ? tones.split(",").map((entry) => { const [line, tone] = entry.split(":"); return [Number(line), tone as CodeTone]; }) : []);
	return <div className="cb-block" data-from={from}>
		{lines.map((line, index) => {
			const number = from + index;
			const tone = toneOf.get(number);
			const pinned = notes.filter((note) => note.line === number);
			return <div className="cb-line" data-line={number} data-tone={tone} key={number}>
				{pickable
					? <button type="button" className="cb-n" data-n={number} tabIndex={cursor === number ? 0 : -1} aria-label={`Line ${number}${tone ? `, ${toneName(tone)}` : ""}`} aria-pressed={tone === "picked"}>{number}</button>
					: <span className="cb-n" aria-hidden="true">{number}</span>}
				<code><CodeText tokens={near ? tokens?.[index] : undefined} plain={line} /></code>
				{pinned.map((note) => <button type="button" key={note.label} className="cb-pin" title={note.label} aria-label={note.label} onClick={note.onOpen}>{note.content}</button>)}
			</div>;
		})}
	</div>;
});

const NO_NOTES: readonly CodeNote[] = [];

/** The name under a point, and where on screen it is. */
function nameAt(x: number, y: number): NamedAt | undefined {
	type CaretDocument = Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null; caretRangeFromPoint?(x: number, y: number): Range | null };
	const host = document as CaretDocument;
	const position = host.caretPositionFromPoint?.(x, y);
	const legacy = position ? undefined : host.caretRangeFromPoint?.(x, y);
	const node = position?.offsetNode ?? legacy?.startContainer;
	const offset = position?.offset ?? legacy?.startOffset ?? 0;
	const code = node?.parentElement?.closest(".cb-line code");
	if (!node || node.nodeType !== Node.TEXT_NODE || !code) return undefined;
	// A comment or a string can hold a word that is also a function's name.
	if (node.parentElement?.closest("[data-t=comment],[data-t=string]")) return undefined;
	const found = identifierAt(node.textContent ?? "", offset);
	if (!found) return undefined;
	const range = document.createRange();
	range.setStart(node, found.start);
	range.setEnd(node, found.end);
	const rect = range.getBoundingClientRect();
	// The caret snaps to the nearest letter, so a click in the space after a line would otherwise count.
	if (x < rect.left - 1 || x > rect.right + 1) return undefined;
	return { name: found.name, line: Number(code.parentElement!.dataset.line), rect };
}

/** Scroll positions of files read on this visit. */
const places = new Map<string, number>();

const ordered = (a: number, b: number): CodeRange => ({ startLine: Math.min(a, b), endLine: Math.max(a, b) });

/** One file, with line numbers that select, names that lead to their definitions, and marks for what matters. */
export function CodePane({ path, text, language, marks, notes = NO_NOTES, reveal, place, picked, onPick, leads, onName }: CodePaneProps) {
	const scroller = useRef<HTMLDivElement>(null);
	const lines = useMemo(() => splitSource(text), [text]);
	const tokens = useCodeLines(text, language, path);
	const [near, setNear] = useState<ReadonlySet<number>>(() => new Set([1]));
	const [cursor, setCursor] = useState(1);
	const anchor = useRef<number | undefined>(undefined);
	const dragging = useRef(false);
	// Cut once per file: a block redraws only when its own lines, colours or notes change.
	const blocks = useMemo(() => Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, index) => ({ from: index * BLOCK + 1, lines: lines.slice(index * BLOCK, (index + 1) * BLOCK) })), [lines]);
	const coloured = useMemo(() => tokens && blocks.map(({ from }) => tokens.slice(from - 1, from - 1 + BLOCK)), [tokens, blocks]);
	const noted = useMemo(() => blocks.map(({ from }) => {
		const here = notes.filter((note) => note.line >= from && note.line < from + BLOCK);
		return here.length ? here : NO_NOTES;
	}), [notes, blocks]);

	useEffect(() => {
		const root = scroller.current;
		if (!root) return;
		if (typeof IntersectionObserver === "undefined") { setNear(new Set(blocks.map((block) => block.from))); return; }
		const observer = new IntersectionObserver((entries) => setNear((current) => {
			const next = new Set(current);
			for (const entry of entries) {
				const from = Number((entry.target as HTMLElement).dataset.from);
				if (entry.isIntersecting) next.add(from); else next.delete(from);
			}
			return next.size === current.size && [...next].every((from) => current.has(from)) ? current : next;
		}), { root, rootMargin: NEAR });
		for (const block of root.querySelectorAll(".cb-block")) observer.observe(block);
		return () => observer.disconnect();
	}, [blocks]);

	useLayoutEffect(() => {
		const root = scroller.current;
		if (!root || !place) return;
		if (!reveal) root.scrollTop = places.get(place) ?? 0;
		return () => { places.set(place, root.scrollTop); };
		// Only arriving at a file restores its place; a later request to show lines scrolls by itself.
	}, [place]);

	useLayoutEffect(() => {
		const root = scroller.current;
		if (!root || !reveal) return;
		const line = root.querySelector<HTMLElement>(`[data-line="${reveal.startLine}"]`);
		if (!line) return;
		// Measured on screen: each block of lines is its own frame, so an offset would count from the block.
		const at = line.getBoundingClientRect();
		const height = at.height * (reveal.endLine - reveal.startLine + 1);
		// Lines that fit are centred; more than fits starts near the top.
		const margin = Math.max(root.clientHeight * 0.14, (root.clientHeight - height) / 2);
		const top = at.top - root.getBoundingClientRect().top + root.scrollTop - Math.min(margin, root.clientHeight * 0.34);
		const distance = Math.abs(top - root.scrollTop);
		root.scrollTo({ top, left: 0, behavior: motionAllowed() && distance < root.clientHeight * 6 ? "smooth" : "auto" });
		setCursor(reveal.startLine);
		// `key` stands for the request; the same lines asked for twice scroll twice.
	}, [reveal?.key, path]);

	const tones = useMemo(() => {
		const byLine = new Map<number, CodeTone>();
		for (const mark of picked ? [...(marks ?? []), { ...picked, tone: "picked" as const }] : marks ?? []) {
			for (let line = Math.max(1, mark.startLine); line <= Math.min(lines.length, mark.endLine); line += 1) byLine.set(line, mark.tone);
		}
		return byLine;
	}, [marks, picked, lines.length]);
	const tonesIn = (from: number) => {
		const found: string[] = [];
		for (let line = from; line < from + BLOCK; line += 1) { const tone = tones.get(line); if (tone) found.push(`${line}:${tone}`); }
		return found.join(",");
	};

	const pick = useCallback((line: number, extend: boolean) => {
		if (!extend || anchor.current === undefined) anchor.current = line;
		setCursor(line);
		onPick?.(ordered(anchor.current, line));
	}, [onPick]);

	const lineUnder = (event: PointerEvent) => Number((document.elementFromPoint(event.clientX, event.clientY)?.closest(".cb-line") as HTMLElement | null)?.dataset.line);

	function onPointerDown(event: PointerEvent<HTMLDivElement>) {
		const number = Number((event.target as HTMLElement).closest<HTMLElement>("[data-n]")?.dataset.n);
		if (!number || event.button !== 0 || !onPick) return;
		// A finger has no Shift key: a second tap on another line makes a range instead.
		const second = event.pointerType === "touch" && picked !== undefined && picked.startLine === picked.endLine && picked.startLine !== number;
		if (picked && !event.shiftKey && !second && picked.startLine === number && picked.endLine === number) { anchor.current = undefined; onPick(undefined); return; }
		dragging.current = event.pointerType !== "touch";
		pick(number, event.shiftKey || second);
	}

	function onPointerMove(event: PointerEvent<HTMLDivElement>) {
		const root = scroller.current!;
		if (dragging.current) {
			const line = lineUnder(event);
			if (line && line !== cursor) pick(line, true);
			return;
		}
		if (event.pointerType !== "mouse" || !leads) return;
		const found = (event.target as HTMLElement).closest("code") ? nameAt(event.clientX, event.clientY) : undefined;
		root.toggleAttribute("data-on-name", Boolean(found && leads(found.name, found.line)));
	}

	function onPointerUp() {
		dragging.current = false;
		// Text dragged over with the mouse picks the lines it covers, so either way of selecting leads to the same actions.
		const selection = window.getSelection();
		if (!onPick || !selection || selection.isCollapsed || !scroller.current?.contains(selection.anchorNode)) return;
		const lineOf = (node: Node | null) => Number((node instanceof HTMLElement ? node : node?.parentElement)?.closest<HTMLElement>(".cb-line")?.dataset.line);
		const first = lineOf(selection.anchorNode);
		const last = lineOf(selection.focusNode);
		if (first && last) { anchor.current = first; setCursor(last); onPick(ordered(first, last)); }
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (event.key === "Escape" && picked) { event.preventDefault(); event.stopPropagation(); anchor.current = undefined; onPick?.(undefined); return; }
		if (!(event.target as HTMLElement).matches("[data-n]")) return;
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		const target = step ? Math.min(lines.length, Math.max(1, cursor + step)) : event.key === "Enter" || event.key === " " ? cursor : undefined;
		if (target === undefined) return;
		event.preventDefault();
		if (step && anchor.current === undefined) anchor.current = cursor;
		if (step && !event.shiftKey) { anchor.current = undefined; setCursor(target); } else pick(target, event.shiftKey);
		// Every line button is already mounted. A later frame could steal focus from a newly opened dialog.
		if (step) event.currentTarget.querySelector<HTMLElement>(`[data-n="${target}"]`)?.focus();
	}

	return <div ref={scroller} className="cb-code" role="region" aria-label={`${path}, ${lines.length} lines`} tabIndex={0} style={{ "--cb-digits": String(lines.length).length } as React.CSSProperties}
		onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { dragging.current = false; }} onKeyDown={onKeyDown}
		onClick={(event) => {
			if (!onName || !leads || !window.getSelection()?.isCollapsed || !(event.target as HTMLElement).closest("code")) return;
			const found = nameAt(event.clientX, event.clientY);
			if (found && leads(found.name, found.line)) onName(found);
		}}>
		<div className="cb-lines">{blocks.map(({ from, lines: here }, index) => <CodeBlock key={from} from={from} lines={here} tokens={coloured?.[index]}
			near={near.has(from)} tones={tonesIn(from)} notes={noted[index]!} cursor={cursor >= from && cursor < from + BLOCK ? cursor : undefined} pickable={Boolean(onPick)} />)}</div>
	</div>;
}
