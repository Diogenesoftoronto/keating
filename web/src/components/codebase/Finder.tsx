import { useEffect, useId, useMemo, useRef, useState } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Kbd, Sheet } from "../../design-system/kit";
import { findInside, type Found } from "../../keating/codebase/find";
import { inTurns } from "../../keating/codebase/steps";
import { findByName } from "../../keating/codebase/tree";
import { CodeSpans } from "../lesson/CodeSpans";
import { useDesk } from "./desk";
import { plural } from "./labels";

interface Row {
	key: string;
	glyph: "doc" | "code" | "search" | "route" | "target";
	name: string;
	detail: string;
	open(): void;
}
interface Group {
	title: string;
	rows: Row[];
}

/** Searching the files takes longer than a key press, so it waits until the typing stops. Names are there at once. */
const PAUSE = 130;
/** What one search is worth downloading. */
const MOST_BYTES = 6_000_000;

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Goes to a file, a name, a place that answers a question or a line of text without leaving the keyboard. `onGo` hears that something was chosen, before it opens. */
export function Finder({ open, onClose, onGo }: { open: boolean; onClose(): void; onGo(): void }) {
	const desk = useDesk();
	const { navigator: { index }, texts, tour, taught } = desk;
	const [query, setQuery] = useState("");
	const [chosen, setChosen] = useState(0);
	const [held, setHeld] = useState<ReadonlyMap<string, string>>(new Map());
	const [reading, setReading] = useState(false);
	const [inside, setInside] = useState<{ query: string } & Found>();
	const id = useId();
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const wanted = query.trim();
	useEffect(() => {
		if (!open) return;
		input.current?.focus();
		input.current?.select();
		let stale = false;
		void texts.all().then((all) => { if (!stale) setHeld(new Map(all)); });
		return () => { stale = true; };
	}, [open, texts]);
	const names = useMemo(() => wanted ? findByName(index, wanted, 12) : [], [index, wanted]);
	useEffect(() => {
		if (!open || !wanted) return setInside(undefined);
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			const found = await inTurns(findInside(index, held, wanted, names), controller.signal);
			if (found) setInside({ query: wanted, ...found });
		}, PAUSE);
		return () => { clearTimeout(timer); controller.abort(); };
	}, [open, wanted, index, held, names]);
	const groups = useMemo((): Group[] => {
		const go = (action: () => void) => () => { onClose(); onGo(); action(); };
		if (!wanted) return [{ title: taught.stops.length ? "In the course" : "Places to read first", rows: (taught.stops.length ? taught : tour).stops.slice(0, 8).map((stop) => ({ key: stop.id, glyph: "route", name: stop.title, detail: stop.path, open: go(() => desk.openStop(stop.id)) })) }];
		return [
			{ title: "Names", rows: names.map((match) => ({ key: `${match.kind}:${match.path}:${match.name}:${match.startLine ?? 0}`, glyph: match.kind === "file" ? "doc" : "code", name: match.name, detail: match.detail, open: go(() => desk.open(match.startLine ? { path: match.path, startLine: match.startLine, endLine: match.endLine } : { path: match.path })) })) },
			{ title: "Places about this", rows: (inside?.places ?? []).map(({ path, startLine, endLine, symbol, preview }) => ({ key: `about:${path}:${startLine}:${symbol ?? ""}`, glyph: "target", name: symbol ?? fileName(path), detail: `${path}:${startLine} · ${preview}`, open: go(() => desk.open({ path, startLine, endLine })) })) },
			{ title: "Lines with this text", rows: (inside?.lines ?? []).map(({ path, line, text }) => ({ key: `text:${path}:${line}`, glyph: "search", name: text, detail: `${path}:${line}`, open: go(() => desk.open({ path, startLine: line, endLine: line })) })) },
		];
	}, [wanted, names, inside, tour, taught, onClose, onGo, desk]);
	const rows = groups.flatMap((group) => group.rows);
	const position = Math.min(chosen, Math.max(0, rows.length - 1));
	useEffect(() => setChosen(0), [wanted]);
	useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [position]);
	const ask = () => { if (wanted) { onClose(); desk.ask({ text: wanted }); } };
	const readRest = async () => {
		setReading(true);
		await texts.fill(index.files.map(({ path }) => path), MOST_BYTES).catch(() => undefined);
		setHeld(new Map(await texts.all()));
		setReading(false);
	};
	const missing = index.files.length - held.size;
	return <Sheet open={open} onClose={onClose} title="Go to" className="cb-finder" footer={<div className="cb-finder-foot">
		<p className="cb-faint">{missing > 0 ? <>Searches the text of {plural(held.size, "file")}, and the names in all {index.files.length.toLocaleString()}. <button type="button" className="cb-link" disabled={reading} onClick={() => void readRest()}>{reading ? "Reading the rest…" : `Read the other ${missing.toLocaleString()} too`}</button></> : <>Searches the text of all {index.files.length.toLocaleString()} files.<span className="cb-keys"> <Kbd>/</Kbd> opens this anywhere.</span></>}</p>
		<Button size="sm" variant="outline" glyph="message" disabled={!wanted} onClick={ask}>Ask Keating</Button></div>}>
		<input ref={input} className="k-input" type="search" role="combobox" aria-label="Find a file, a name or text, or ask a question" aria-expanded={rows.length > 0} aria-controls={`${id}-list`} aria-activedescendant={rows[position] ? `${id}-${position}` : undefined} aria-autocomplete="list"
			placeholder="A file, a name, some text, or a question" autoComplete="off" spellCheck={false} value={query} onChange={(event) => setQuery(event.currentTarget.value)}
			onKeyDown={(event) => {
				if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (rows.length) setChosen((position + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length); }
				else if (event.key === "Enter") { event.preventDefault(); if (event.metaKey || event.ctrlKey) ask(); else rows[position]?.open(); }
			}} />
		<div ref={list} id={`${id}-list`} role="listbox" aria-label="Results">{groups.map(({ title, rows: own }) => own.length > 0 && <div role="group" aria-label={title} key={title}><p aria-hidden="true">{title}</p>
			{own.map((row) => { const place = rows.indexOf(row); return <button type="button" role="option" tabIndex={-1} key={row.key} id={`${id}-${place}`} aria-selected={place === position} onPointerMove={() => setChosen(place)} onClick={row.open}>
				<KeatingGlyph name={row.glyph} size={14} /><span>{row.glyph === "search" ? <code>{row.name}</code> : <b><CodeSpans text={row.name} /></b>}<small>{row.detail}</small></span></button>; })}</div>)}</div>
		{inside?.query === wanted && !rows.length && <p className="cb-faint" role="status">Nothing in {missing > 0 ? "what has been read of this code" : "this code"} answers to “{wanted}”. Keating can look for it with you.</p>}
	</Sheet>;
}
