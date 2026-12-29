import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ArrangeActivity } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { IconButton } from "../../../design-system/kit";
import { Snippet } from "./Snippet";

export interface ArrangeBoardProps {
	activity: ArrangeActivity;
	/** Block ids from top to bottom. */
	order: readonly string[];
	onOrder(order: string[]): void;
	/** Shows which blocks stand where they are written. */
	checked: boolean;
}

const moved = (order: readonly string[], from: number, to: number): string[] => {
	const next = [...order];
	next.splice(to, 0, ...next.splice(from, 1));
	return next;
};

/** The statements of a function, to be dragged or stepped into the order they run in. */
export function ArrangeBoard({ activity, order, onOrder, checked }: ArrangeBoardProps) {
	const { blocks, head, tail, language, citation: { path } } = activity;
	const list = useRef<HTMLOListElement>(null);
	const [lifted, setLifted] = useState<string>();
	const [said, setSaid] = useState("");
	const place = (id: string, to: number) => {
		const from = order.indexOf(id);
		if (to < 0 || to >= order.length || from === to) return;
		onOrder(moved(order, from, to));
		setSaid(`Now in place ${to + 1} of ${order.length}.`);
	};
	const onKey = (event: KeyboardEvent, id: string) => {
		const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
		if (!step) return;
		event.preventDefault();
		place(id, order.indexOf(id) + step);
	};
	/** Moves the block past a neighbour once the pointer has crossed the middle of it. */
	const drag = (event: PointerEvent, id: string) => {
		if (lifted !== id) return;
		const at = order.indexOf(id);
		const middle = (row: Element | undefined) => { if (!row) return undefined; const { top, height } = row.getBoundingClientRect(); return top + height / 2; };
		const rows = list.current!.children;
		const above = middle(rows[at - 1]);
		const below = middle(rows[at + 1]);
		if (above !== undefined && event.clientY < above) place(id, at - 1);
		else if (below !== undefined && event.clientY > below) place(id, at + 1);
	};
	return <div className="cc-arrange">
		{head && <Snippet text={head} language={language} path={path} />}
		<ol ref={list} aria-label={`Statements of ${activity.symbol}, in the order you have put them`}>{order.map((id, at) => {
			const block = blocks.find((one) => one.id === id)!;
			const fits = activity.order[at] === id;
			return <li key={id} data-lifted={lifted === id || undefined} data-result={checked ? fits ? "right" : "wrong" : undefined}>
				{checked ? <span className="cc-mark"><KeatingGlyph name={fits ? "check" : "x"} size={13} label={fits ? "In its place" : "Belongs elsewhere"} /></span>
					: <button type="button" className="cc-grip" aria-label={`Statement ${at + 1} of ${order.length}. Move it with the up and down arrow keys`} onKeyDown={(event) => onKey(event, id)}
						onPointerDown={(event) => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); setLifted(id); }} onPointerMove={(event) => drag(event, id)} onPointerUp={() => setLifted(undefined)} onPointerCancel={() => setLifted(undefined)}>
						<KeatingGlyph name="grip" size={14} /></button>}
				<Snippet text={block.text} language={language} path={path} />
				{!checked && <span className="cc-moves"><IconButton size="sm" glyph="chevu" label="Move it up" disabled={at === 0} onClick={() => place(id, at - 1)} /><IconButton size="sm" glyph="chev" label="Move it down" disabled={at === order.length - 1} onClick={() => place(id, at + 1)} /></span>}
			</li>;
		})}</ol>
		{tail && <Snippet text={tail} language={language} path={path} />}
		<p className="k-sr" aria-live="polite">{said}</p>
	</div>;
}
