import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, EmptyState, IconButton, Loading } from "../../design-system/kit";
import { linesParam } from "../../keating/codebase/address";
import type { CodeLocation, Definition } from "../../keating/codebase/navigate";
import { snapshotId } from "../../keating/codebase/store";
import { splitSource } from "../../keating/codebase/text";
import { withoutCodeSpans } from "../lesson/CodeSpans";
import { placeAgainstAnchor } from "../trajectory/anchor-position";
import type { CodeRange } from "./code-text";
import { CodePane, type CodeMark, type NamedAt } from "./CodePane";
import { useDesk, useFileText } from "./desk";
import { OpenOnForge } from "./ForgeMark";

const KINDS: Partial<Record<Definition["symbol"]["kind"], string>> = { type: "type alias", trait: "trait", module: "module" };

/** Names offered for one line. More would not fit beside the other actions. */
const MOST_NAMES = 3;

/** The names on a line of code, each once. What stands in a string or a comment only looks like one. */
const namesIn = (line: string): string[] => /^\s*(?:\*|\/\*|#|--)/.test(line) ? [] : [...new Set(line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, " ").replace(/\/\/.*$/, "").match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? [])];

/** What a name refers to, beside the name itself. */
function NameCard({ at, definition, path, close }: { at: NamedAt; definition: Definition; path: string; close(): void }) {
	const desk = useDesk();
	const card = useRef<HTMLDivElement>(null);
	const [before] = useState(() => document.activeElement as HTMLElement | null);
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
	return <div ref={card} className="cb-card" role="dialog" aria-label={symbol.name} tabIndex={-1} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); before?.focus?.({ preventScroll: true }); } }}>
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

/** What a link to a file leads to when this copy of the repository does not hold it. */
export function MissingFile({ path, lead }: { path: string; lead?: ReactNode }) {
	const { repo } = useDesk();
	return <EmptyState glyph="folder" heading="That file is not here" actions={lead}>
		<code>{path}</code> is not among the files Keating read at commit <code>{repo.sha.slice(0, 7)}</code>. It may have been moved or deleted, or be of a kind that Keating does not read.
	</EmptyState>;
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
	const notes = useMemo(() => desk.taught.stops.flatMap((stop) => stop.path === path
		? [{ line: stop.startLine, label: `In the course: ${withoutCodeSpans(stop.title)}`, content: <KeatingGlyph name="route" size={12} />, onOpen: () => desk.openStop(stop.id) }] : []), [desk.taught, desk.openStop, path]);
	const slash = path.lastIndexOf("/") + 1;
	const lines: CodeLocation | undefined = picked && { path, ...picked };
	const count = picked ? picked.endLine - picked.startLine + 1 : 0;
	const stage = useRef<HTMLDivElement>(null);
	/** The names on the chosen line that lead somewhere, for whoever cannot click them in the code. */
	const names = useMemo(() => {
		if (count !== 1 || content.status !== "ready") return [];
		const line = splitSource(content.text)[picked!.startLine - 1] ?? "";
		return namesIn(line).flatMap((name) => { const definition = desk.navigator.definition(path, name, picked!.startLine); return definition ? [{ name, definition }] : []; }).slice(0, MOST_NAMES);
	}, [count, picked, content.status, desk.navigator, path]);

	return <section className="cb-reader" aria-label={path}>
		<header className="cb-file">
			{lead}
			<h2 title={path}><span><bdi>{path.slice(0, slash)}</bdi></span><b>{path.slice(slash)}</b></h2>
			{file && <span className="cb-file-size">{file.lines} lines</span>}
			<OpenOnForge repo={desk.repo} at={{ path, ...(picked ?? focus) }} />
		</header>
		<div ref={stage} className="cb-stage">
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
			{names.map(({ name, definition }) => <Button key={name} size="sm" variant="ghost" aria-haspopup="dialog" aria-label={`What ${name} is`} onClick={() => {
				const at = stage.current!.querySelector(`[data-line="${lines.startLine}"] code`);
				if (at) setNamed({ at: { name, line: lines.startLine, rect: at.getBoundingClientRect() }, definition });
			}}><code>{name}</code></Button>)}
			<IconButton size="sm" glyph="x" label="Clear the selection" onClick={() => onPicked?.(undefined)} />
		</div>}
	</section>;
}
