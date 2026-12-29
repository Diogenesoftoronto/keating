import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, IconButton, Loading } from "../../design-system/kit";
import { linesParam, sourceUrl } from "../../keating/codebase/address";
import type { CodeLocation, Definition } from "../../keating/codebase/navigate";
import { snapshotId } from "../../keating/codebase/store";
import { withoutCodeSpans } from "../lesson/CodeSpans";
import { placeAgainstAnchor } from "../trajectory/anchor-position";
import type { CodeRange } from "./code-text";
import { CodePane, type CodeMark, type NamedAt } from "./CodePane";
import { useDesk, useFileText } from "./desk";

const KINDS: Partial<Record<Definition["symbol"]["kind"], string>> = { type: "type alias", trait: "trait", module: "module" };

/** What a name refers to, beside the name itself. */
function NameCard({ at, definition, path, close }: { at: NamedAt; definition: Definition; path: string; close(): void }) {
	const desk = useDesk();
	const card = useRef<HTMLDivElement>(null);
	const { symbol } = definition;
	const uses = useMemo(() => desk.navigator.usesOf(definition.path, symbol.name).filter((use) => use.path !== path || use.line !== at.line), [desk.navigator, definition, symbol.name, path, at.line]);
	const here = definition.path === path && definition.startLine === at.line;
	useLayoutEffect(() => {
		const node = card.current!;
		const host = node.offsetParent!.getBoundingClientRect();
		const place = placeAgainstAnchor({ left: at.rect.left - host.left, top: at.rect.top - host.top, width: at.rect.width, height: at.rect.height }, node.getBoundingClientRect(), host, { preferred: "below" });
		node.style.left = `${place.left}px`;
		node.style.top = `${place.top}px`;
		node.focus({ preventScroll: true });
	}, [at]);
	useEffect(() => {
		const outside = (event: PointerEvent) => { if (!card.current?.contains(event.target as Node)) close(); };
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [close]);
	const go = (location: { path: string } & Partial<CodeRange>) => { close(); desk.open(location); };
	return <div ref={card} className="cb-card" role="dialog" aria-label={symbol.name} tabIndex={-1} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
		<div className="cb-card-head"><b>{symbol.name}</b><span>{KINDS[symbol.kind] ?? symbol.kind}{symbol.parent ? ` of ${symbol.parent}` : ""}</span></div>
		{symbol.signature && <code className="cb-signature">{symbol.signature}</code>}
		{symbol.doc && <p>{symbol.doc}</p>}
		{definition.via === "only-match" && <p className="cb-faint">No import here names it. This is the only exported {symbol.name} in the repository.</p>}
		{!here && <Button size="sm" variant="primary" glyph="right" onClick={() => go({ path: definition.path, startLine: definition.startLine, endLine: definition.endLine })}>Go to {definition.path === path ? `line ${definition.startLine}` : definition.path.split("/").pop()}</Button>}
		{uses.length > 0 && <><span className="cb-label">Used by {uses.length} {uses.length === 1 ? "file" : "files"}</span><ul>
			{uses.slice(0, 5).map((use) => <li key={`${use.path}:${use.line}`}><button type="button" className="cb-link" onClick={() => go({ path: use.path, startLine: use.line, endLine: use.line })}>{use.path}<small>:{use.line}</small></button></li>)}
		</ul></>}
		<button type="button" className="cb-link" onClick={() => { close(); desk.ask({ lines: { path: definition.path, startLine: definition.startLine, endLine: definition.endLine } }); }}><KeatingGlyph name="message" size={13} /> Ask about it</button>
	</div>;
}

export interface CodeReaderProps {
	path: string;
	/** Lines to bring into view, and what to call that request: the same lines can be asked for again. */
	focus?: CodeRange;
	request: string;
	marks?: readonly CodeMark[];
	/** Shown before the file's name: the way back when the reader has followed a link away. */
	lead?: ReactNode;
	/** Ends of lines the page itself should remember, such as in its address. */
	onPicked?(range: CodeRange | undefined): void;
	picked?: CodeRange;
}

/** One file of the repository, opened where it matters. */
export function CodeReader({ path, focus, request, marks, lead, picked, onPicked }: CodeReaderProps) {
	const desk = useDesk();
	const file = desk.navigator.file(path);
	const content = useFileText(desk.texts, path);
	const [named, setNamed] = useState<{ at: NamedAt; definition: Definition }>();
	const [copied, setCopied] = useState(false);
	useEffect(() => setNamed(undefined), [path, request]);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1600);
		return () => clearTimeout(timer);
	}, [copied]);
	const notes = useMemo(() => desk.tour.stops.flatMap((stop, index) => stop.path === path
		? [{ line: stop.startLine, label: `Tour stop ${index + 1}: ${withoutCodeSpans(stop.title)}`, content: <><KeatingGlyph name="route" size={12} />{index + 1}</>, onOpen: () => desk.openStop(stop.id) }] : []), [desk.tour, desk.openStop, path]);
	const slash = path.lastIndexOf("/") + 1;
	const external = sourceUrl(desk.repo, { path, ...(picked ?? focus) });
	const lines: CodeLocation | undefined = picked && { path, ...picked };
	const count = picked ? picked.endLine - picked.startLine + 1 : 0;

	return <section className="cb-reader" aria-label={path}>
		<header className="cb-file">
			{lead}
			<h2 title={path}><span><bdi>{path.slice(0, slash)}</bdi></span><b>{path.slice(slash)}</b></h2>
			{file && <span className="cb-file-size">{file.lines} lines</span>}
			{external && <a className="k-icon k-sm k-bloom" href={external} target="_blank" rel="noreferrer" aria-label="Open these lines on GitHub" title="Open these lines on GitHub"><KeatingGlyph name="ext" /></a>}
		</header>
		<div className="cb-stage">
			{content.status === "ready"
				? <CodePane key={`${desk.repo.sha}/${path}`} place={`${snapshotId(desk.repo)}/${path}`} path={path} text={content.text} language={file?.language ?? null} marks={marks} notes={notes}
					reveal={focus && { ...focus, key: request }} picked={picked} onPick={onPicked}
					leads={(name, line) => desk.navigator.definition(path, name, line) !== undefined}
					onName={(at) => { const definition = desk.navigator.definition(path, at.name, at.line); if (definition) setNamed({ at, definition }); }} />
				: content.status === "loading" ? <Loading label={`Opening ${path.slice(slash)}`} />
					: <div className="cb-problem" role="alert"><p>{content.message}</p><Button glyph="refresh" onClick={content.retry}>Try again</Button></div>}
			{named && <NameCard at={named.at} definition={named.definition} path={path} close={() => setNamed(undefined)} />}
		</div>
		{lines && <div className="cb-picked" role="toolbar" aria-label="Selected lines">
			<span>{count === 1 ? `Line ${lines.startLine}` : `Lines ${lines.startLine} to ${lines.endLine}`}</span>
			<Button size="sm" variant="primary" glyph="message" onClick={() => desk.ask({ lines })}>Ask about {count === 1 ? "it" : "these"}</Button>
			<Button size="sm" glyph={copied ? "check" : "link"} onClick={() => {
				const address = new URL(window.location.href);
				address.search = new URLSearchParams({ view: "files", path, lines: linesParam(lines) }).toString();
				void navigator.clipboard?.writeText(address.toString()).then(() => setCopied(true));
			}}>{copied ? "Link copied" : "Copy link"}</Button>
			<IconButton size="sm" glyph="x" label="Clear the selection" onClick={() => onPicked?.(undefined)} />
		</div>}
	</section>;
}
