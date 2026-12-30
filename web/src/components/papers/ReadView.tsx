import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { findQuote, locatePassage, mentionReader, sectionAt } from "../../../../shared/papers/index.js";
import { IconButton, Menu } from "../../design-system/kit";
import type { Place, SavedPassage } from "../../keating/papers/progress";
import { withPlace } from "../../keating/papers/progress";
import { depthOf, findWords, pageOfSource, placeLabel, sectionName } from "../../keating/papers/reading";
import { captureSelectionQuote, highlightPassage, sourceText } from "../chat/quote-dom";
import { DocumentViewSwitch } from "../documents/DocumentReader";
import { usePaperDesk, type PaperTarget } from "./desk";
import { MentionCard } from "./MentionCard";
import { Moves, type Move, type Picked } from "./Moves";
import { PageSheets } from "./PageSheets";
import { blockId, pageId, PageText, sectionAnchor } from "./PaperText";

export type Side = "text" | "page";
/** Where the reader is. */
export interface At { page: number; section: number }
/** A place to go. `count` goes up each time, so that the same place can be asked for twice. */
export interface Going { to: PaperTarget | { section: number }; count: number }

/** The line across the screen where the eyes are taken to be, from the top. */
const LINE = .18;
const NONE: readonly never[] = [];
/** How long to wait for the words of a printed page to be laid over it. */
const DRAWN_MS = 5000;

export interface ReadViewProps {
	side: Side;
	onSide(side: Side): void;
	zoom: number;
	onZoom(zoom: number): void;
	at: At;
	onAt(at: At): void;
	/** The exact place, kept here as it changes with every scroll. It outlives this view, which goes back to it. */
	place: RefObject<Place | undefined>;
	going?: Going;
	/** Questions cover the text now. */
	covered: boolean;
	finding: boolean;
	onFinding(open: boolean): void;
	onMove(move: Move, picked: Picked): void;
	/** Words the learner selected, for the tutor to know about. */
	onLooking(text: string | undefined): void;
	/** The way back after following a link. */
	trail?: { label: string; back(): void };
	/** More entries for the menu. */
	options: Parameters<typeof Menu>[0]["items"];
	/** Lies above the text, such as the place where they stopped. */
	children?: ReactNode;
}

const byPage = (passages: readonly SavedPassage[], key: string) => {
	const pages = new Map<number, SavedPassage[]>();
	for (const passage of passages) {
		const page = pageOfSource(key, passage.quote.source.id);
		if (page) pages.set(page, [...(pages.get(page) ?? []), passage]);
	}
	return pages;
};

/** The text of the paper, or its pages, and everything that can be done with the words in it. */
export function ReadView({ side, onSide, zoom, onZoom, at, onAt, place, going, covered, finding, onFinding, onMove, onLooking, trail, options, children }: ReadViewProps) {
	const { paper, progress, change, goTo } = usePaperDesk();
	const { pages, sections, pdf, key } = paper;
	const scroller = useRef<HTMLDivElement>(null);
	const mentions = useMemo(() => mentionReader(pages), [pages]);
	const { starts, ends, names } = useMemo(() => {
		const starting = new Map<number, Array<{ index: number; block: number }>>();
		const ending = new Map<number, number[]>();
		const push = <T,>(map: Map<number, T[]>, page: number, value: T) => map.set(page, [...(map.get(page) ?? []), value]);
		for (const [index, section] of sections.entries()) {
			push(starting, section.page, { index, block: section.block });
			const next = sections[index + 1];
			push(ending, next ? Math.max(section.page, next.block > 0 ? next.page : next.page - 1) : pages.length, index);
		}
		return { starts: starting, ends: ending, names: pages.map((page) => sectionName(sections[sectionAt(sections, page.number, 0)]!)) };
	}, [sections, pages]);
	const saved = useMemo(() => byPage(progress.passages, key), [progress.passages, key]);
	const [picked, setPicked] = useState<Picked | null>(null);
	const [query, setQuery] = useState("");
	const [chosen, setChosen] = useState(0);
	const hits = useMemo(() => finding ? findWords(pages, query) : [], [pages, query, finding]);
	const hit = hits[Math.min(chosen, hits.length - 1)];
	/** Everything on screen that has a place, in order. */
	const nodes = useRef<HTMLElement[]>([]);
	const frame = useRef(0);
	/** Where we scrolled to ourselves. As long as the text stands there, the section we went to is the one shown. */
	const ours = useRef<number | undefined>(undefined);
	const latest = useRef({ at, onAt });
	latest.current = { at, onAt };

	/** Puts a place at a distance from the top of the text. */
	const scrollTo = useCallback((page: number, block: number | undefined, from: number) => {
		const box = scroller.current!;
		const inText = side === "text";
		const paragraph = inText && block !== undefined ? document.getElementById(blockId(page, block)) : null;
		const node = paragraph ?? document.getElementById(pageId(page));
		if (!node) return;
		// A place kept from before the text was laid out anew may name a paragraph that is gone. Its page is still there.
		if (inText && block !== undefined && !paragraph) from = 8;
		const down = !inText && block !== undefined ? node.getBoundingClientRect().height * depthOf(pages[page - 1]!, block) : 0;
		box.scrollTop += node.getBoundingClientRect().top + down - box.getBoundingClientRect().top - from;
		ours.current = box.scrollTop;
	}, [side, pages]);

	const track = useCallback(() => {
		const box = scroller.current;
		const all = nodes.current;
		if (!box || !all.length || box.scrollTop === ours.current) return;
		ours.current = undefined;
		const frameBox = box.getBoundingClientRect();
		const line = frameBox.top + box.clientHeight * LINE;
		let [low, high] = [0, all.length - 1];
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (all[middle]!.getBoundingClientRect().top <= line) low = middle; else high = middle - 1;
		}
		// The last parts of a paper may be too short to ever reach the line.
		if (box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 4) low = all.length - 1;
		const node = all[low]!;
		const page = Number(node.closest<HTMLElement>("[data-page]")!.dataset.page);
		let block = Number(node.dataset.block ?? 0);
		if (side === "page") {
			const rect = node.getBoundingClientRect();
			const { turned, height, blocks } = pages[page - 1]!;
			const down = (line - rect.top) / rect.height * height;
			block = turned ? 0 : Math.max(0, blocks.findIndex((candidate) => candidate.box.y + candidate.box.height >= down));
		}
		const section = sectionAt(sections, page, block);
		if (latest.current.at.page !== page || latest.current.at.section !== section) latest.current.onAt({ page, section });
		const next: Place = { section: sections[section]!.id, page, block };
		place.current = next;
		change((current) => withPlace(current, next, Date.now()), true);
		if (side === "text" && !node.closest("article")!.contains(document.activeElement)) stop(node);
	}, [side, pages, sections, change]);

	/** The one paragraph that Tab reaches. Its links come after it; those of the others are left out. */
	const tabStop = useRef<HTMLElement | null>(null);
	const stop = (node: HTMLElement) => {
		if (tabStop.current === node) return;
		const reach = (one: HTMLElement | null, index: number) => { if (one) { one.tabIndex = index; for (const link of one.querySelectorAll<HTMLElement>("a.pp-mention")) link.tabIndex = index; } };
		reach(tabStop.current, -1);
		reach(node, 0);
		tabStop.current = node;
	};

	const reveal = useCallback((page: number, quote: string) => {
		const article = document.getElementById(pageId(page));
		if (!article) return () => undefined;
		const mark = () => {
			const span = findQuote(sourceText(article), quote);
			return span !== undefined && highlightPassage(article, span.start, span.end);
		};
		if (mark()) return () => undefined;
		// The words of a printed page arrive after its picture.
		const observer = new MutationObserver(() => { if (mark()) observer.disconnect(); });
		observer.observe(article, { childList: true, subtree: true });
		const timer = setTimeout(() => observer.disconnect(), DRAWN_MS);
		return () => { observer.disconnect(); clearTimeout(timer); };
	}, []);

	const went = useRef(0);
	useLayoutEffect(() => {
		nodes.current = [...scroller.current!.querySelectorAll<HTMLElement>(side === "text" ? "[data-block]" : "article[data-page]")];
		tabStop.current = null;
		const line = scroller.current!.clientHeight * LINE;
		// A place that was asked for comes first; then the one where reading stopped.
		if (!(going && going.count !== went.current) && place.current) scrollTo(place.current.page, place.current.block || undefined, place.current.block ? line - 2 : 8);
		if (side === "text" && nodes.current[0]) stop(nodes.current[0]);
		ours.current = undefined;
		track();
	}, [side, paper]);
	useLayoutEffect(() => {
		if (!going || going.count === went.current) return;
		went.current = going.count;
		const { to } = going;
		if ("section" in to) {
			const section = sections[to.section]!;
			const anchor = document.getElementById(sectionAnchor(to.section));
			const box = scroller.current!;
			if (anchor) box.scrollTop += anchor.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
			ours.current = box.scrollTop;
			place.current = { section: section.id, page: section.page, block: section.block };
			onAt({ page: section.page, section: to.section });
			change((current) => withPlace(current, place.current!, Date.now()), true);
			return;
		}
		const found = to.quote ? locatePassage(pages, { page: to.page, quote: to.quote }) : undefined;
		const block = found?.block ?? to.block;
		scrollTo(to.page, block, block === undefined ? 8 : scroller.current!.clientHeight * LINE - 2);
		onAt({ page: to.page, section: sectionAt(sections, to.page, block ?? 0) });
		if (to.quote) return reveal(to.page, to.quote);
		const node = to.block !== undefined && side === "text" ? document.getElementById(blockId(to.page, to.block)) : null;
		if (node) { stop(node); node.focus({ preventScroll: true }); }
	}, [going, side]);

	useEffect(() => {
		const capture = () => {
			if (document.activeElement?.closest(".pp-moves")) return;
			const range = window.getSelection();
			const selected = captureSelectionQuote(range);
			if (!selected || !scroller.current?.contains(selected.source)) { setPicked(null); onLooking(undefined); return; }
			const page = Number(selected.source.dataset.page);
			const start = range!.getRangeAt(0).startContainer;
			const node = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>("[data-block]");
			const inPage = node ? Number(node.dataset.block) : pages[page - 1]!.blocks.findIndex((block) => findQuote(block.text, selected.quote.exact.slice(0, 60)));
			const section = sectionAt(sections, page, Math.max(0, inPage));
			selected.quote.source.label = placeLabel(page, sectionName(sections[section]!));
			onLooking(selected.quote.exact);
			setPicked((before) => before?.origin && before.quote.exact === selected.quote.exact ? before : { quote: selected.quote, section, rect: range!.getRangeAt(0).getBoundingClientRect() });
		};
		document.addEventListener("selectionchange", capture);
		return () => { document.removeEventListener("selectionchange", capture); onLooking(undefined); };
	}, [pages, sections, onLooking]);
	useEffect(() => { if (covered) { setPicked(null); window.getSelection()?.removeAllRanges(); } }, [covered]);

	const showHit = (index: number) => {
		if (!hits.length) return;
		const next = (index + hits.length) % hits.length;
		const { page, block } = hits[next]!;
		setChosen(next);
		scrollTo(page, block, scroller.current!.clientHeight * LINE);
		onAt({ page, section: sectionAt(sections, page, block) });
	};
	useEffect(() => { if (finding && hits.length) showHit(0); }, [hits]);

	/** Opens the moves on a whole paragraph, for those who do not use a mouse. */
	function openMoves(node: HTMLElement) {
		const range = document.createRange();
		range.selectNodeContents(node);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		const selected = captureSelectionQuote(selection);
		if (!selected) return;
		const page = Number(selected.source.dataset.page);
		const section = sectionAt(sections, page, Number(node.dataset.block));
		selected.quote.source.label = placeLabel(page, sectionName(sections[section]!));
		setPicked({ quote: selected.quote, section, rect: node.getBoundingClientRect(), origin: node });
	}
	function onKeyDown(event: KeyboardEvent) {
		const node = event.target as HTMLElement;
		if (node.dataset.block === undefined || event.ctrlKey || event.altKey || event.metaKey) return;
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (event.key === "Enter") { event.preventDefault(); openMoves(node); }
		else if (step) {
			const next = nodes.current[nodes.current.indexOf(node) + step];
			if (next) { event.preventDefault(); stop(next); next.focus(); }
		}
	}
	const dismiss = () => { setPicked(null); window.getSelection()?.removeAllRanges(); };
	const text = pages[(hit?.page ?? 1) - 1]?.blocks[hit?.block ?? 0]?.text ?? "";
	const last = sections.length - 1;

	return <div className="pp-read" inert={covered}>
		<div className="pp-bar">
			<span className="pp-place">p. {at.page} of {pages.length} · {sectionName(sections[at.section] ?? sections[0]!)}</span>
			{trail && <button type="button" className="pp-link" onClick={trail.back}>Back to {trail.label}</button>}
			{!paper.scanned && <DocumentViewSwitch paper side={side} onChange={onSide} />}
			{!paper.scanned && <IconButton label="Find in the paper" glyph="search" aria-expanded={finding} onClick={() => onFinding(!finding)} />}
			<Menu label="Reading options" trigger={<IconButton label="Reading options" glyph="gear" />} items={[
				{ id: "larger", label: side === "text" ? "Larger text" : "Larger pages", glyph: "plus", disabled: zoom >= 2, onSelect: () => onZoom(Math.min(2, Math.round((zoom + .1) * 10) / 10)) },
				{ id: "smaller", label: side === "text" ? "Smaller text" : "Smaller pages", glyph: "minus", disabled: zoom <= .7, onSelect: () => onZoom(Math.max(.7, Math.round((zoom - .1) * 10) / 10)) },
				...options,
			]} />
		</div>
		{finding && <div role="search" className="pp-find">
			<input autoFocus type="search" aria-label="Find in the paper" value={query} onChange={(event) => { setQuery(event.currentTarget.value); setChosen(0); }}
				onKeyDown={(event) => { if (event.key === "Enter") showHit(chosen + (event.shiftKey ? -1 : 1)); if (event.key === "Escape") { event.stopPropagation(); onFinding(false); } }} />
			<span aria-live="polite">{query.trim() ? `${hits.length ? chosen + 1 : 0} of ${hits.length}` : ""}</span>
			<IconButton size="sm" className="pp-previous" label="Previous match" glyph="down" disabled={!hits.length} onClick={() => showHit(chosen - 1)} /><IconButton size="sm" label="Next match" glyph="down" disabled={!hits.length} onClick={() => showHit(chosen + 1)} />
			<IconButton size="sm" label="Close search" glyph="x" onClick={() => onFinding(false)} />
			{side === "page" && hit && <small>p. {hit.page}: {text.slice(Math.max(0, hit.start - 40), hit.end + 80)}</small>}
		</div>}
		{children}
		<div ref={scroller} className="pp-scroll" role="region" aria-label="Paper" data-side={side} data-reader-selection="" tabIndex={side === "page" ? 0 : undefined}
			style={{ ["--pp-zoom" as string]: zoom }} onKeyDown={onKeyDown} onFocus={(event) => { const node = event.target as HTMLElement; if (node.dataset.block !== undefined) stop(node); }}
			onScroll={() => { if (picked && !picked.origin) setPicked(null); if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; track(); }); }}>
			{side === "text" ? <div className="pp-text">{pages.map((page) => <PageText key={page.number} page={page} paperKey={key} section={names[page.number - 1]!} starts={starts.get(page.number) ?? NONE} ends={page.number === pages.length ? last : undefined}
				pdf={pdf} mentions={mentions} saved={saved.get(page.number) ?? NONE} hit={hit?.page === page.number ? hit : undefined} />)}</div>
				: <div className="pp-pages" style={{ width: `${zoom * 100}%` }}><PageSheets pages={pages} paperKey={key} pdf={pdf} names={names} starts={starts} ends={ends} /></div>}
		</div>
		{side === "text" && <MentionCard host={scroller} pages={pages} pdf={pdf} open={(page, block) => goTo({ page, block }, true)} />}
		{picked && !covered && scroller.current && <Moves picked={picked} host={scroller.current} pick={(move) => { const { origin } = picked; dismiss(); onMove(move, picked); if (move === 4) origin?.focus({ preventScroll: true }); }} dismiss={dismiss} />}
	</div>;
}
