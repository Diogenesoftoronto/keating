import { useLayoutEffect, useRef, useState } from "react";
import type { PassageQuote } from "../../keating/passage-quote";
import { placeAgainstAnchor } from "../trajectory/anchor-position";

/** Words the learner picked, and where they are. */
export interface Picked {
	quote: PassageQuote;
	section: number;
	rect: DOMRect;
	/** The paragraph it was opened from with the keyboard. */
	origin?: HTMLElement;
}
/** 1 to 4, as the keys that choose them. */
export type Move = 1 | 2 | 3 | 4;

/** 1, 2 and 3 choose a move, while the bar itself has the focus and no other key is held. */
export function passageShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "repeat">, focused: boolean): Move | undefined {
	if (!focused || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return undefined;
	return /^[123]$/.test(event.key) ? Number(event.key) as Move : undefined;
}

/** What can be done with a passage, beside it. */
export function Moves({ picked, host, pick, dismiss }: { picked: Picked; host: HTMLElement; pick(move: Move): void; dismiss(): void }) {
	const bar = useRef<HTMLDivElement>(null);
	const [more, setMore] = useState(false);
	useLayoutEffect(() => {
		const node = bar.current!;
		const position = () => {
			const box = host.getBoundingClientRect();
			node.style.maxWidth = `${Math.max(1, box.width - 16)}px`;
			const { rect } = picked;
			const point = placeAgainstAnchor({ left: rect.left - box.left, top: rect.top - box.top, width: rect.width, height: rect.height }, node.getBoundingClientRect(), box, { preferred: "above" });
			node.style.left = `${box.left + point.left}px`;
			node.style.top = `${box.top + point.top}px`;
		};
		position();
		if (picked.origin) node.focus({ preventScroll: true });
		const observer = new ResizeObserver(position);
		observer.observe(host);
		observer.observe(node);
		return () => observer.disconnect();
	}, [picked, host]);
	return <div ref={bar} className="pp-moves" role="toolbar" aria-label="Passage moves" tabIndex={0} onMouseDown={(event) => event.preventDefault()} onKeyDown={(event) => {
		if (event.key === "Escape") { event.stopPropagation(); dismiss(); picked.origin?.focus({ preventScroll: true }); }
		const shortcut = passageShortcut(event, event.currentTarget.contains(document.activeElement));
		if (shortcut) { event.preventDefault(); pick(shortcut); }
	}}>
		{["I'm lost", "Say it in my words", "Ask"].map((label, index) => <button type="button" key={label} onClick={() => pick(index + 1 as Move)}>{label} <kbd>{index + 1}</kbd></button>)}
		<button type="button" aria-label="More passage moves" aria-expanded={more} onClick={() => setMore(!more)}>⋯</button>
		{more && <button type="button" onClick={() => pick(4)}>Highlight</button>}
	</div>;
}
