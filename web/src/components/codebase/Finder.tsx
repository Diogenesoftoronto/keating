import { useEffect, useId, useMemo, useRef, useState } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Kbd, Sheet } from "../../design-system/kit";
import { findByName, findText } from "../../keating/codebase/tree";
import { CodeSpans } from "../lesson/CodeSpans";
import { useDesk } from "./desk";
import { plural } from "./labels";

interface Row {
	key: string;
	glyph: "doc" | "code" | "search" | "route";
	name: string;
	detail: string;
	open(): void;
}

/** Goes to a file, a name, a place in the course or a line of text without leaving the keyboard. */
export function Finder({ open, onClose }: { open: boolean; onClose(): void }) {
	const desk = useDesk();
	const { navigator: { index }, texts, tour } = desk;
	const [query, setQuery] = useState("");
	const [chosen, setChosen] = useState(0);
	const [held, setHeld] = useState<ReadonlyMap<string, string>>(new Map());
	const id = useId();
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		input.current?.focus();
		input.current?.select();
		let stale = false;
		void texts.all().then((all) => { if (!stale) setHeld(new Map(all)); });
		return () => { stale = true; };
	}, [open, texts]);
	const rows = useMemo(() => {
		const go = (action: () => void) => () => { onClose(); action(); };
		const wanted = query.trim().toLowerCase();
		if (!wanted) return tour.stops.slice(0, 8).map((stop): Row => ({ key: stop.id, glyph: "route", name: stop.title, detail: `In the course · ${stop.path}`, open: go(() => desk.openStop(stop.id)) }));
		const names = findByName(index, query, 24).map((match): Row => ({ key: `${match.kind}:${match.path}:${match.name}:${match.startLine ?? 0}`, glyph: match.kind === "file" ? "doc" : "code", name: match.name, detail: match.detail, open: go(() => desk.open(match.startLine ? { path: match.path, startLine: match.startLine, endLine: match.endLine } : { path: match.path })) }));
		const lines = findText(index, held, query, 24).map((match): Row => ({ key: `text:${match.path}:${match.line}`, glyph: "search", name: match.text, detail: `${match.path}:${match.line}`, open: go(() => desk.open({ path: match.path, startLine: match.line, endLine: match.line })) }));
		return [...names, ...lines];
	}, [query, held, index, tour, onClose, desk]);
	useEffect(() => setChosen(0), [query]);
	useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [chosen]);
	return <Sheet open={open} onClose={onClose} title="Go to" className="cb-finder" footer={<p className="cb-faint">{held.size < index.files.length ? `Text search covers the ${plural(held.size, "file")} read on this device. Names cover all ${index.files.length.toLocaleString()}.` : <>Text and names of all {index.files.length.toLocaleString()} files. <Kbd>/</Kbd> opens this anywhere.</>}</p>}>
		<input ref={input} className="k-input" type="search" role="combobox" aria-label="Find a file, a name or text" aria-expanded={rows.length > 0} aria-controls={`${id}-list`} aria-activedescendant={rows[chosen] ? `${id}-${chosen}` : undefined} aria-autocomplete="list"
			placeholder="A file, a name, or text in the code" autoComplete="off" spellCheck={false} value={query} onChange={(event) => setQuery(event.currentTarget.value)}
			onKeyDown={(event) => {
				if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (rows.length) setChosen((chosen + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length); }
				else if (event.key === "Enter") { event.preventDefault(); rows[chosen]?.open(); }
			}} />
		<div ref={list} id={`${id}-list`} role="listbox" aria-label="Results">{rows.map((row, position) => <button type="button" role="option" tabIndex={-1} key={row.key} id={`${id}-${position}`} aria-selected={position === chosen} onPointerMove={() => setChosen(position)} onClick={row.open}>
			<KeatingGlyph name={row.glyph} size={14} /><span>{row.glyph === "search" ? <code>{row.name}</code> : <b><CodeSpans text={row.name} /></b>}<small>{row.detail}</small></span></button>)}</div>
		{query.trim() && !rows.length && <p className="cb-faint" role="status">Nothing here is called “{query.trim()}”, and no line read so far holds it.</p>}
	</Sheet>;
}
