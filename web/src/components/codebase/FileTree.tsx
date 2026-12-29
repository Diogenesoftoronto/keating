import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { SkipReason } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { SearchField } from "../../design-system/kit";
import { fileTree, findByName, foldersAbove, treeRows } from "../../keating/codebase/tree";
import { useDesk } from "./desk";

const SKIPPED: Record<SkipReason, string> = {
	generated: "Generated", vendored: "Copied in from elsewhere", lockfile: "Lockfiles", binary: "Binary files", asset: "Images, fonts and media", link: "Links and submodules",
	"too-large": "Too long to read", "over-file-budget": "Past the file limit", "over-byte-budget": "Past the size limit", unreadable: "Not readable as text",
};

/** What was not read, and why, so a missing file is never a mystery. */
function LeftOut() {
	const { skipped } = useDesk().navigator.index;
	const count = skipped.reduce((total, group) => total + group.count, 0);
	if (!count) return null;
	return <details className="cb-left-out"><summary>{count.toLocaleString()} {count === 1 ? "file" : "files"} left out</summary>
		<dl>{skipped.map((group) => <div key={group.reason}><dt>{SKIPPED[group.reason]}</dt><dd title={group.paths.join("\n")}>{group.count.toLocaleString()}</dd></div>)}</dl>
	</details>;
}

/** Every file that was read, as folders. */
export function FileTree({ current }: { current?: string }) {
	const { navigator: { index }, tour, open: openLocation } = useDesk();
	const [filter, setFilter] = useState("");
	const root = useMemo(() => fileTree(index.files), [index]);
	const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(current ? foldersAbove(current) : root.folders.length < 6 ? root.folders.map((folder) => folder.path) : []));
	const [focused, setFocused] = useState<string>();
	const list = useRef<HTMLDivElement>(null);
	const rows = useMemo(() => treeRows(root, open), [root, open]);
	const matches = useMemo(() => filter.trim() ? findByName(index, filter, 80).filter((match) => match.kind === "file") : undefined, [index, filter]);
	const purposes = useMemo(() => new Map(index.modules.map((module) => [module.path, module.purpose])), [index]);
	const stops = useMemo(() => new Map(tour.stops.map((stop, position) => [stop.path, position + 1] as const).reverse()), [tour]);
	useEffect(() => {
		if (!current) return;
		setOpen((known) => foldersAbove(current).every((folder) => known.has(folder)) ? known : new Set([...known, ...foldersAbove(current)]));
		requestAnimationFrame(() => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
	}, [current]);

	const toggle = (path: string, wanted = !open.has(path)) => setOpen((known) => { const next = new Set(known); if (wanted) next.add(path); else next.delete(path); return next; });
	const active = rows.some((row) => row.path === focused) ? focused : rows.some((row) => row.path === current) ? current : rows[0]?.path;
	function onKeyDown(event: KeyboardEvent) {
		const at = rows.findIndex((row) => row.path === active);
		const row = rows[at];
		if (!row) return;
		let next: string | undefined;
		if (event.key === "ArrowDown") next = rows[at + 1]?.path;
		else if (event.key === "ArrowUp") next = rows[at - 1]?.path;
		else if (event.key === "Home") next = rows[0]?.path;
		else if (event.key === "End") next = rows[rows.length - 1]?.path;
		else if (event.key === "ArrowRight" && row.kind === "folder") { if (row.open) next = rows[at + 1]?.path; else toggle(row.path, true); }
		else if (event.key === "ArrowLeft") { if (row.open) toggle(row.path, false); else next = rows.slice(0, at).reverse().find((candidate) => candidate.depth < row.depth)?.path; }
		else return;
		event.preventDefault();
		if (!next) return;
		setFocused(next);
		requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus());
	}
	const badge = (path: string) => stops.has(path) && <span className="cb-badge" title={`Tour stop ${stops.get(path)}`}><KeatingGlyph name="route" size={11} />{stops.get(path)}</span>;

	return <div className="cb-tree">
		<SearchField label="Filter files by name" placeholder="Filter files" value={filter} onChange={setFilter} />
		{matches ? matches.length ? <ul className="cb-matches" aria-label="Matching files">{matches.map((match) => <li key={match.path}><button type="button" aria-current={match.path === current ? "true" : undefined} onClick={() => openLocation({ path: match.path })}><b>{match.name}</b><small>{match.path.slice(0, -match.name.length - 1) || "at the top"}</small></button></li>)}</ul>
			: <p className="cb-faint">No file here has “{filter.trim()}” in its name.</p>
			: <div ref={list} role="tree" aria-label="Files" onKeyDown={onKeyDown}>{rows.map((row) => <button type="button" key={row.path} role="treeitem" aria-level={row.depth + 1} aria-setsize={row.siblings} aria-posinset={row.position}
				aria-expanded={row.open} aria-selected={row.path === current} tabIndex={row.path === active ? 0 : -1} title={row.kind === "folder" ? purposes.get(row.path) : row.path} style={{ "--cb-depth": row.depth } as React.CSSProperties}
				onFocus={() => setFocused(row.path)} onClick={() => row.kind === "folder" ? toggle(row.path) : openLocation({ path: row.path })}>
				<KeatingGlyph name={row.kind === "folder" ? row.open ? "down" : "right" : "doc"} size={12} /><span>{row.name}</span>{row.kind === "file" && badge(row.path)}
			</button>)}</div>}
		<LeftOut />
	</div>;
}
