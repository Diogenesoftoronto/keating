import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PaperPage } from "../../../../shared/papers/index.js";
import type { PdfPages } from "../../keating/documents/pdf-pages";
import { placeAgainstAnchor } from "../trajectory/anchor-position";
import { Picture } from "./Picture";

const OPEN_MS = 180;
const CLOSE_MS = 160;

interface Pointed { link: HTMLAnchorElement; page: number; block: number }

function pointed(node: EventTarget | null): Pointed | undefined {
	const link = node instanceof Element ? node.closest<HTMLAnchorElement>("a.pp-mention") : null;
	const [page, block] = (link?.dataset.to ?? "").split(".").map(Number);
	return link && page ? { link, page, block: block! } : undefined;
}

/**
 * What a citation or "Fig. 2" points to, shown where it stands, so that finding
 * out does not cost the reader their place. It can be pointed at itself, and
 * Escape puts it away.
 */
export function MentionCard({ host, pages, pdf, open: openPlace }: { host: RefObject<HTMLElement | null>; pages: readonly PaperPage[]; pdf: PdfPages; open(page: number, block: number): void }) {
	const [shown, setShown] = useState<Pointed>();
	const card = useRef<HTMLDivElement>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const touch = useRef(false);
	const id = useId();
	const latest = useRef({ shown, openPlace });
	latest.current = { shown, openPlace };

	useEffect(() => {
		const box = host.current!;
		const later = (next: Pointed | undefined, wait: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setShown(next), wait); };
		const over = (event: PointerEvent) => {
			if (event.pointerType === "touch") return;
			const at = pointed(event.target);
			if (at) later(at, latest.current.shown ? 0 : OPEN_MS);
			else if (latest.current.shown) later(undefined, CLOSE_MS);
		};
		const down = (event: PointerEvent) => { touch.current = event.pointerType === "touch"; };
		const click = (event: MouseEvent) => {
			const at = pointed(event.target);
			if (!at) return;
			event.preventDefault();
			clearTimeout(timer.current);
			// A finger cannot hover, so its first tap shows the card and the card has the way there.
			if (touch.current && latest.current.shown?.link !== at.link) return setShown(at);
			setShown(undefined);
			latest.current.openPlace(at.page, at.block);
		};
		const focus = (event: FocusEvent) => { const at = pointed(event.target); if (at) later(at, 0); };
		const blur = (event: FocusEvent) => { if (pointed(event.target) && !card.current?.contains(event.relatedTarget as Node | null)) later(undefined, CLOSE_MS); };
		const away = () => { if (latest.current.shown) setShown(undefined); };
		const key = (event: KeyboardEvent) => { if (event.key === "Escape" && latest.current.shown) { event.stopPropagation(); setShown(undefined); } };
		box.addEventListener("pointerover", over);
		box.addEventListener("pointerdown", down);
		box.addEventListener("click", click);
		box.addEventListener("focusin", focus);
		box.addEventListener("focusout", blur);
		box.addEventListener("scroll", away, { passive: true });
		document.addEventListener("keydown", key, true);
		return () => {
			clearTimeout(timer.current);
			box.removeEventListener("pointerover", over); box.removeEventListener("pointerdown", down); box.removeEventListener("click", click);
			box.removeEventListener("focusin", focus); box.removeEventListener("focusout", blur); box.removeEventListener("scroll", away);
			document.removeEventListener("keydown", key, true);
		};
	}, [host]);

	useLayoutEffect(() => {
		const node = card.current;
		if (!shown || !node) return;
		shown.link.setAttribute("aria-describedby", id);
		const place = () => {
			const point = placeAgainstAnchor(shown.link.getBoundingClientRect(), node.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, { preferred: "below", offset: 6 });
			node.style.left = `${point.left}px`;
			node.style.top = `${point.top}px`;
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(node);
		return () => { observer.disconnect(); shown.link.removeAttribute("aria-describedby"); };
	}, [shown, id]);

	if (!shown) return null;
	const blocks = pages[shown.page - 1]?.blocks ?? [];
	const block = blocks[shown.block];
	if (!block) return null;
	const drawn = block.kind === "caption" ? blocks.find((other) => (other.kind === "figure" || other.kind === "table") && other.label === block.label) : undefined;
	return <div ref={card} id={id} role="tooltip" className="pp-mention-card" onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={() => { clearTimeout(timer.current); timer.current = setTimeout(() => setShown(undefined), CLOSE_MS); }}>
		{drawn && <Picture pdf={pdf} page={shown.page} area={drawn.box} name={drawn.label} />}
		<p>{block.text}</p>
		<button type="button" onClick={() => { setShown(undefined); openPlace(shown.page, shown.block); }}>Go to it on p. {shown.page}</button>
	</div>;
}
