import { Fragment, useId, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { linkKey, trackBetween, type AtlasNode, type AtlasPlate, type PlacedBox, type PlacedLine, type PlateLayout, type PlateSpace } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { scaleOf } from "../../../keating/codebase/heat";
import type { CodebaseMap, Station } from "../../../keating/codebase/map";
import type { ModuleProgress, ModuleState } from "../../../keating/codebase/progress";
import { CodeSpans, withoutCodeSpans } from "../../lesson/CodeSpans";
import { plural } from "../labels";
import { Inside } from "./Inside";
import { pointAt, type Lit, type Pointed, type Tie } from "./lit";
import { heatColour, type HeatNow } from "./shade";
import { boxTowards } from "./zoom";

export const STATE_NAMES: Record<ModuleState, { name: string; means: string }> = {
	untouched: { name: "Not opened", means: "Nothing read or answered yet" },
	started: { name: "Started", means: "Some of it read or answered" },
	checked: { name: "Checked", means: "Every stop read, and your latest answers were right" },
};

export type MapMode = "links" | "route" | "blank" | "heat";

/** The learner's attempt at putting the names back. */
export interface BlankTry {
	names: readonly string[];
	clues: ReadonlyMap<string, string>;
	/** Name chosen for each box, by box id. */
	chosen: Readonly<Record<string, string>>;
	graded: boolean;
	choose(box: string, name: string): void;
}

/** A part's name where nothing around it says which folder it is in. */
export function fullName(node: AtlasNode): string {
	if (node.kind !== "group" || !node.path) return node.kind === "group" ? node.name : node.path || node.name;
	return node.id.includes("~") ? `${node.name} in ${node.path}` : `${node.path}/${node.name}`;
}

export const sizeOf = (node: AtlasNode) => (node.kind === "file" ? plural(node.lines, "line") : plural(node.files.length, "file"));

/** A name with the folders before it held back, so the part that tells boxes apart is never the part cut off. */
export function BoxName({ name }: { name: string }) {
	const slash = name.lastIndexOf("/") + 1;
	return <b>{slash > 0 && <span><bdi>{name.slice(0, slash)}</bdi></span>}<strong>{name.slice(slash)}</strong></b>;
}

const SIDES = { gives: "Gives", takes: "Takes" };

/** What a linked box gives or takes, in place of what it is for while something else is pointed at. */
function Ties({ ties }: { ties: readonly Tie[] }) {
	const shown = ties.length > 1 ? 3 : 6;
	return <small className="ca-says ca-ties">{ties.map(({ side, link }, at) => <Fragment key={side}>{at > 0 && <br />}{SIDES[side]} {link.names.length ? <><code>{link.names.slice(0, shown).join(", ")}</code>{link.names.length > shown && "…"}</> : plural(link.count, "thing")}</Fragment>)}</small>;
}

/** A line is drawn against its usual direction when the box lower down depends on the one above it. */
function Lines({ layout, plate, lit, isThere, choose }: { layout: PlateLayout; plate: AtlasPlate; lit?: Lit; isThere(id: string): boolean; choose(line: PlacedLine): void }) {
	const id = useId();
	const look = (line: PlacedLine) => {
		const has = (keys: ReadonlySet<string> | undefined) => [line.down, line.up].some((link) => link && keys?.has(linkKey(link)));
		return has(lit?.uses) ? "uses" : has(lit?.usedBy) ? "used-by" : line.up && plate.upward.has(linkKey(line.up)) ? "circle" : "rest";
	};
	return <svg className="ca-lines" width={layout.width} height={layout.height} aria-hidden="true">
		<defs>{["rest", "circle", "uses", "used-by"].map((kind) => <marker key={kind} id={`${id}${kind}`} data-look={kind} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 .8L8 4L0 7.2z" /></marker>)}</defs>
		{layout.lines.map((line) => {
			const kind = look(line);
			const key = linkKey({ from: line.above, to: line.below });
			const shown = kind === "uses" || kind === "used-by" || !line.implied;
			return <g key={key} data-look={kind} data-shown={shown || undefined} data-absent={!(isThere(line.above) && isThere(line.below)) || undefined}>
				<path className="ca-line" d={line.d} markerEnd={line.down && `url(#${id}${kind})`} markerStart={line.up && `url(#${id}${kind})`} />
				{shown && <path className="ca-hit" {...pointAt("line", key)} d={line.d} onClick={() => choose(line)} />}
			</g>;
		})}
	</svg>;
}

/** Pixels of one line of a box's purpose and of its name, and of one letter of its name and of its size. */
const TEXT = { line: 15.4, name: 18.2, letter: 7.9, small: 6.1 };
/** Words at least this tall leave room for the size at the bottom of a box. */
const TALL = 100;

/** How far apart the numbers of several stops on one box stand, and how large each is. */
const STATION = { size: 21, gap: 24 };

/** The tour drawn over a level, as a line on a transport map. */
function Route({ layout, stations, read, open, unit }: { layout: PlateLayout; stations: readonly Station[]; read: ReadonlySet<string>; open(id: string): void; unit: number }) {
	const placed = useMemo(() => {
		const size = STATION.size * unit;
		return layout.boxes.flatMap((box) => {
			const own = stations.filter((station) => station.box === box.id);
			const gap = Math.min(STATION.gap * unit, (box.width - size * 1.5) / Math.max(1, own.length - 1));
			return own.map((station, at) => ({ station, x: box.x + box.width - size * 0.8 - (own.length - 1 - at) * gap, y: box.y }));
		}).sort((a, b) => a.station.number - b.station.number);
	}, [layout, stations, unit]);
	return <>
		<svg className="ca-route" width={layout.width} height={layout.height} aria-hidden="true">
			{placed.slice(1).map((to, at) => {
				const from = placed[at]!;
				const d = trackBetween(layout, from, to, at);
				// The route leaves this level between stops that do not follow each other.
				const away = to.station.number - from.station.number > 1;
				return <g key={to.station.number} data-away={away || undefined} style={{ "--ca-order": at } as CSSProperties}><path className="ca-casing" d={d} /><path className="ca-track" d={d} pathLength={away ? undefined : 1} /></g>;
			})}
		</svg>
		{placed.map(({ station, x, y }) => {
			const done = read.has(station.stop.id);
			return <button type="button" key={station.number} className="ca-station" data-read={done || undefined} style={{ left: x, top: y }} title={withoutCodeSpans(station.stop.title)} aria-label={`Stop ${station.number}: ${withoutCodeSpans(station.stop.title)}${done ? ". Read" : ""}`} onClick={() => open(station.stop.id)}>{station.number}</button>;
		})}
	</>;
}

export interface MapLevelProps {
	map: CodebaseMap;
	id: string;
	space: PlateSpace;
	/** The space the pictures inside boxes are drawn for: the level's own, except on a phone, where levels are too tall to be shown small. */
	small: PlateSpace;
	unit: number;
	states: ReadonlyMap<string, ModuleProgress>;
	lit?: Lit;
	pointed?: Pointed;
	open(id: string): void;
	chooseLine(line: PlacedLine): void;
	mode: MapMode;
	stations: readonly Station[];
	read: ReadonlySet<string>;
	openStop(id: string): void;
	blank?: BlankTry;
	/** Shades each part by how much it was changed, in place of what the learner has shown about it. */
	heat?: HeatNow;
	/** The box to begin with, for someone who has read nothing yet. */
	start?: string;
}

/** One level of the map: its boxes, what each holds, and how they depend on each other. */
export function MapLevel({ map, id, space, small, unit, states, lit, pointed, open, chooseLine, mode, stations, read, openStop, blank, heat, start }: MapLevelProps) {
	const layout = map.layout(id, space);
	const plate = map.plate(id);
	const most = useMemo(() => (heat ? scaleOf(heat.heat, plate) : 0), [heat?.heat, plate]);
	const { nodes } = map.atlas;
	const [held, setHeld] = useState<string>();
	const order = useMemo(() => [...layout.boxes].sort((a, b) => a.y - b.y || a.x - b.x), [layout]);
	const first = held !== undefined && order.some((box) => box.id === held) ? held : order[0]?.id;
	const said = (box: string, other: "uses" | "is used by") => {
		const names = plate.links.filter((link) => (other === "uses" ? link.from : link.to) === box).map((link) => nameOf(other === "uses" ? link.to : link.from));
		return names.length ? ` ${other === "uses" ? "Uses" : "Used by"} ${names.join(", ")}.` : "";
	};
	const nameOf = (box: string) => (blank && !blank.graded ? `part ${order.findIndex((entry) => entry.id === box) + 1}` : nodes.get(box)!.name);
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const from = (event.target as HTMLElement).dataset.part;
		const next = from && boxTowards(layout.boxes, from, event.key);
		if (!next) return;
		event.preventDefault();
		event.currentTarget.querySelector<HTMLElement>(`[data-part="${CSS.escape(next)}"]`)?.focus();
	};

	const isThere = (id: string) => !heat || heat.heat.isThere(id, heat.step);
	/** Its size, or how much it was changed. The room for that is measured by the most it ever was, so nothing moves while time does. */
	const amount = (node: AtlasNode) => (!heat ? sizeOf(node) : isThere(node.id) ? plural(heat.heat.edits(node.id, heat.step), "edit") : "not there yet");
	const longest = (node: AtlasNode) => (heat ? Math.max("not there yet".length, plural(heat.heat.peak(node.id), "edit").length) : sizeOf(node).length);
	/** Where that goes: beside its name, at the bottom, or before its purpose when it fits in neither place. */
	const shape = (box: PlacedBox) => {
		const node = nodes.get(box.id)!;
		const name = (node.name.length * TEXT.letter + 40 * Number(plate.doors.some((door) => door.box === box.id))) * unit;
		const wraps = !blank && name > box.words.width;
		const size: "name" | "bottom" | "text" = box.beside ? (box.words.height >= TALL * unit ? "bottom" : "text") : name + (longest(node) * TEXT.small + 8) * unit <= box.words.width ? "name" : "text";
		const lines = Math.floor((box.words.height - (22 + (wraps ? TEXT.name : 0) + (size === "bottom" ? 24 : 0)) * unit) / (TEXT.line * unit));
		return { wraps, size, lines: Math.max(1, lines) };
	};
	const look = (box: PlacedBox) => {
		const { wraps, lines } = shape(box);
		return {
			className: "ca-box", "data-part": box.id, ...pointAt("box", box.id), "data-kind": nodes.get(box.id)!.kind, "data-state": heat ? undefined : states.get(box.id)!.state, "data-absent": !isThere(box.id) || undefined, "data-wraps": wraps || undefined,
			"data-lit": lit?.boxes.has(box.id) || undefined, "data-pointed": pointed?.kind === "box" && pointed.id === box.id ? "" : undefined,
			style: { left: box.x, top: box.y, width: box.width, height: box.height, background: heat && heatColour(heat.heat.edits(box.id, heat.step), most), "--ca-words": `${box.words.width}px`, "--ca-lines": lines } as CSSProperties,
		};
	};
	const ties = (id: string) => { const found = lit?.ties.get(id); return found && <Ties ties={found} />; };
	const inside = (box: PlacedBox) => <span className="ca-frame" style={{ left: box.inner.x - box.x, top: box.inner.y - box.y, width: box.inner.width, height: box.inner.height }}>
		<Inside map={map} id={box.id} space={small} frame={box.inner} states={states} names={!blank || blank.graded} unit={unit} heat={heat} most={most} />
	</span>;

	return <div className="ca-level" style={{ width: layout.width, height: layout.height }} data-pointing={lit ? "" : undefined} data-mode={mode}>
		<Lines layout={layout} plate={plate} lit={lit} isThere={isThere} choose={chooseLine} />
		<div role="group" aria-label={blank ? "Parts without their names" : "Parts on this level"} onKeyDown={blank ? undefined : onKeyDown}>
			{order.map((box, position) => {
				const node = nodes.get(box.id)!;
				const record = states.get(box.id)!;
				if (blank) {
					const picked = blank.chosen[box.id] ?? "";
					const right = picked === node.name;
					const clue = blank.clues.get(box.id);
					return <div key={box.id} {...look(box)} data-blank={blank.graded ? (right ? "right" : "wrong") : ""} role="group" aria-label={`Part ${position + 1}. ${sizeOf(node)}.${said(box.id, "uses")}${said(box.id, "is used by")}`}>
						<span className="ca-words"><span className="ca-name">{blank.graded
							? <><KeatingGlyph name={right ? "check" : "x"} size={13} label={right ? "Right" : "Wrong"} /><BoxName name={node.name} /></>
							: <select className="ca-select" value={picked} aria-label={`Name of part ${position + 1}`} onChange={(event) => blank.choose(box.id, event.target.value)}>
								<option value="">Name this part</option>
								{blank.names.map((name, at) => <option key={at} value={name}>{name}{name !== picked && Object.values(blank.chosen).includes(name) ? " (placed)" : ""}</option>)}
							</select>}</span>
						{ties(box.id) ?? <small className="ca-says">{blank.graded && !right ? <>You said {picked ? <code>{picked}</code> : "nothing"}</> : clue || blank.graded ? <CodeSpans text={blank.graded ? node.purpose : clue!} /> : `Holds ${sizeOf(node)}`}</small>}</span>
						{inside(box)}
					</div>;
				}
				const ways = plate.doors.filter((entry) => entry.box === box.id).map((entry) => entry.entry.reason).join(" ");
				const { size: place } = shape(box);
				const size = <em>{amount(node)}{!heat && record.due > 0 && <b>{record.due} due</b>}</em>;
				return <button type="button" key={box.id} {...look(box)} title={node.path || undefined} tabIndex={box.id === first ? 0 : -1}
					aria-label={`${node.name}. ${withoutCodeSpans(node.purpose)} ${sizeOf(node)}. ${heat ? `${amount(node)} in ${heat.when}` : STATE_NAMES[record.state].name}.${ways && ` ${withoutCodeSpans(ways)}`}${said(box.id, "uses")}${said(box.id, "is used by")}`}
					onFocus={() => setHeld(box.id)} onClick={() => open(box.id)}>
					<span className="ca-words"><span className="ca-name">{ways && <i title={withoutCodeSpans(ways)}><KeatingGlyph name="play" size={11} /></i>}<BoxName name={node.name} />{!heat && record.state === "checked" && <KeatingGlyph name="check" size={13} />}{place === "name" && size}</span>
					{ties(box.id) ?? <small className="ca-says">{place === "text" && <>{size}{node.purpose && " · "}</>}<CodeSpans text={node.purpose} /></small>}{place === "bottom" && size}</span>
					{inside(box)}
				</button>;
			})}
		</div>
		{mode === "route" && <Route layout={layout} stations={stations} read={read} open={openStop} unit={unit} />}
		{start && !pointed && layout.boxes.filter((box) => box.id === start).map((box) => <span key="start" className="ca-start" aria-hidden="true" style={{ left: box.x + Math.min(box.width * 0.55, box.width - 60), top: box.y }}>Start here<svg viewBox="0 0 30 26" width="30" height="26"><path d="M3 4C14 3 22 8 21 21M21 21L15 15M21 21L26 14" /></svg></span>)}
	</div>;
}
