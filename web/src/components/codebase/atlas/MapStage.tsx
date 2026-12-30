import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { PLATE_SPACE, type AtlasNode, type AtlasPlate, type PlacedLine, type PlateSpace } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { scaleOf } from "../../../keating/codebase/heat";
import type { CodebaseMap, Station } from "../../../keating/codebase/map";
import type { ModuleProgress } from "../../../keating/codebase/progress";
import { motionReduced } from "../../../lib/motion";
import { withoutCodeSpans } from "../../lesson/CodeSpans";
import { plural } from "../labels";
import { litBy, pointAt, pointedFrom, type Lit, type Pointed } from "./lit";
import { MapLevel, sizeOf, type BlankTry, type MapMode } from "./MapLevel";
import { heatColour, type HeatNow } from "./shade";
import { pictureIn, zoomFrames } from "./zoom";

/** Pixels in 1rem at the usual text size. */
const REM = 20.8;
/** Height of one strip along the edge of a level, in rem. Three are kept free, so every level gets the same space. */
const EDGE = 1.6;
const EDGES = 3;
/** Below this height a level would be too flat to read; the page scrolls instead. */
const LEAST_HEIGHT = 400;
/** The shape in which a phone shows what a box holds. */
const WIDE_PICTURE = { ...PLATE_SPACE, width: 760, height: 470 };
const ZOOM_MS = { near: 430, far: 560 };
/** How far a pinch has to travel to count as one step, and how long it is then ignored. */
const PINCH = { travel: 36, rest: 520 };

function spaceFor(width: number, height: number, unit: number): PlateSpace {
	const narrow = width < 560 * unit;
	const scaled = (value: number) => Math.round(value * unit);
	return {
		width, height: Math.max(LEAST_HEIGHT, height),
		boxMin: scaled(narrow ? 146 : PLATE_SPACE.boxMin), boxMax: scaled(PLATE_SPACE.boxMax), head: scaled(PLATE_SPACE.head),
		innerMin: narrow ? 60 : PLATE_SPACE.innerMin, innerMax: PLATE_SPACE.innerMax, pad: PLATE_SPACE.pad, gapX: narrow ? 12 : PLATE_SPACE.gapX, gapY: narrow ? 38 : PLATE_SPACE.gapY,
	};
}

/** The room there is for a level, followed as the window and the learner's text size change. */
function useSpace(narrow: boolean) {
	const host = useRef<HTMLDivElement>(null);
	const [measured, setMeasured] = useState({ space: PLATE_SPACE, unit: 1 });
	useLayoutEffect(() => {
		const node = host.current!;
		const measure = () => {
			const unit = parseFloat(getComputedStyle(document.documentElement).fontSize) / REM || 1;
			// On a phone the page scrolls past the map, so the map takes its height from the window.
			const height = (narrow ? window.innerHeight * 0.68 : node.clientHeight) - EDGE * EDGES * REM * unit;
			const space = spaceFor(Math.max(300, Math.floor(node.clientWidth)), Math.floor(height), unit);
			setMeasured((before) => (Object.values(before.space).join() === Object.values(space).join() && before.unit === unit ? before : { space, unit }));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	}, [narrow]);
	return { host, ...measured };
}

function Chip({ kind, id, lit, onClick, title, label, children }: { kind: Pointed["kind"]; id: string; lit?: boolean; onClick?(): void; title?: string; label?: string; children: ReactNode }) {
	const look = { className: "ca-chip", "data-lit": lit || undefined, title, ...pointAt(kind, id) };
	return onClick ? <button type="button" {...look} aria-label={label} data-part={kind === "box" ? id : undefined} onClick={onClick}>{children}</button> : <span {...look}>{children}</span>;
}

interface EdgeProps {
	plate: AtlasPlate;
	states: ReadonlyMap<string, ModuleProgress>;
	stations: readonly Station[];
	lit?: Lit;
	open(id: string): void;
	hideNames: boolean;
	heat?: HeatNow;
}

/** What comes into this level from the rest of the repository: who uses it, and how the program is entered. */
function EdgeAbove({ plate, lit, open, hideNames }: EdgeProps) {
	return <div className="ca-edge" data-side="in">
		{!hideNames && plate.doors.length > 0 && <><span>{plate.doors.every((door) => door.entry.kind === "exports") ? "Its users import" : "Starts from"}</span>{plate.doors.slice(0, 3).map((door) => <Chip key={door.path} kind="door" id={door.box} title={`${withoutCodeSpans(door.entry.reason)} ${door.path}`}><KeatingGlyph name="play" size={10} />{door.entry.name}{door.file && <small>{door.file}</small>}</Chip>)}</>}
		{plate.usedBy.length > 0 && <><span>Used by</span>{plate.usedBy.map(({ node, count }) => <Chip key={node.id} kind="elsewhere" id={node.id} lit={lit?.elsewhere.has(node.id)} onClick={() => open(node.id)} title={`${node.path}: ${plural(count, "place")}`}>{node.name}<small>{count}</small></Chip>)}</>}
	</div>;
}

/** What stands beside the code here, and what the level leans on elsewhere. */
function EdgesBelow({ plate, states, stations, lit, open, hideNames, heat }: EdgeProps) {
	const beside: AtlasNode[] = [...(plate.rest ? [plate.rest] : []), ...plate.around];
	const most = heat && scaleOf(heat.heat, plate);
	return <>
		<div className="ca-edge" data-side="beside">{!hideNames && beside.length > 0 && <><span>Also here</span>{beside.map((node) => {
			const stops = stations.filter((station) => station.box === node.id);
			const edits = heat?.heat.edits(node.id, heat.step);
			return <Chip key={node.id} kind="box" id={node.id} lit={lit?.boxes.has(node.id)} onClick={() => open(node.id)} title={withoutCodeSpans(node.purpose) || node.path} label={`${node.name}, ${edits === undefined ? sizeOf(node) : `${plural(edits, "edit")} in ${heat!.when}`}`}>{edits === undefined ? <i data-state={states.get(node.id)!.state} /> : <i data-heat="" style={{ background: heatColour(edits, most!) }} />}{node.name}{edits !== undefined ? <small>{edits.toLocaleString()}</small> : node.kind !== "file" && node.kind !== "group" && <small>{node.files.length}</small>}{stops.map((stop) => <b key={stop.number} title={withoutCodeSpans(stop.stop.title)}>{stop.number}</b>)}</Chip>;
		})}</>}</div>
		<div className="ca-edge" data-side="out">
			{plate.uses.length > 0 && <><span>Uses</span>{plate.uses.map(({ node, count }) => <Chip key={node.id} kind="elsewhere" id={node.id} lit={lit?.elsewhere.has(node.id)} onClick={() => open(node.id)} title={`${node.path}: ${plural(count, "place")}`}>{node.name}<small>{count}</small></Chip>)}</>}
			{plate.libraries.length > 0 && <><span>From outside</span>{plate.libraries.map((library) => <Chip key={library.name} kind="library" id={library.name} lit={lit?.libraries.has(library.name)} title={`Imported by ${plural(library.files, "file")} here`}><code>{library.name}</code></Chip>)}</>}
		</div>
	</>;
}

export interface MapStageProps {
	map: CodebaseMap;
	/** The box being looked into. */
	id: string;
	/** The open file, when the box is one. */
	reader?: ReactNode;
	states: ReadonlyMap<string, ModuleProgress>;
	mode: MapMode;
	stations: readonly Station[];
	read: ReadonlySet<string>;
	blank?: BlankTry;
	heat?: HeatNow;
	start?: string;
	/** What to light up while the learner points at nothing, for whoever is explaining the map. */
	shows?: Pointed;
	narrow: boolean;
	open(id: string): void;
	openStop(id: string): void;
	chooseLine(line: PlacedLine): void;
}

/** The window onto the map. Going from one level to another is one camera move, so the learner never loses their place. */
export function MapStage({ map, id, reader, states, mode, stations, read, blank, heat, start, shows, narrow, open, openStop, chooseLine }: MapStageProps) {
	const { host, space, unit } = useSpace(narrow);
	const small = space.width < 560 * unit ? WIDE_PICTURE : space;
	const { nodes } = map.atlas;
	const plate = map.plate(id);
	const node = nodes.get(id)!;
	const [pointed, setPointed] = useState<Pointed>();
	const [shown, setShown] = useState<{ id: string; before?: string; ghost?: string }>({ id });
	if (shown.id !== id) {
		setShown({ id, before: shown.id, ghost: nodes.has(shown.id) && !motionReduced() ? shown.id : undefined });
		setPointed(undefined);
	}
	const view = useRef<HTMLDivElement>(null);
	const scrolls = useRef(new Map<string, number>());
	const levels = useRef(new Map<string, HTMLDivElement>());
	/** Where the mouse was last seen. A level that appears under a resting mouse is not being pointed at. */
	const mouse = useRef({ x: -1, y: -1 });
	/** Whether the learner is moving by keyboard. Focus that arrives any other way lights nothing up. */
	const keyed = useRef(false);
	/** On a phone the whole page scrolls; anywhere wider only the map does. */
	const scroller = useCallback(() => (narrow ? host.current!.closest<HTMLElement>(".cb-panes") : null) ?? host.current!, [narrow, host]);
	const lights = pointed ?? shows;
	const lit = useMemo(() => (lights ? litBy(plate, lights) : undefined), [plate, lights]);
	const enter = useCallback((next: string) => { if (nodes.has(next)) open(next); }, [nodes, open]);

	useLayoutEffect(() => {
		const { before, ghost } = shown;
		if (before === undefined) return;
		const picture = pictureIn(map, before, id, space, small);
		const back = picture ? undefined : pictureIn(map, id, before, space, small);
		const page = scroller();
		page.scrollTop = back ? scrolls.current.get(id) ?? 0 : 0;
		const jump = page.scrollTop - (scrolls.current.get(before) ?? 0);
		scrolls.current.set(id, page.scrollTop);

		// Whoever moved through the map keeps their place in it: the first box inside, or the box they came out of.
		if (!document.activeElement || document.activeElement === document.body || view.current!.contains(document.activeElement)) {
			let target = "";
			for (let up: string | null | undefined = before; back && up !== undefined && up !== null && up !== id; up = nodes.get(up)?.parent) target = up;
			const level = levels.current.get(id);
			const part = `[data-part="${CSS.escape(target)}"]`;
			(target ? level?.querySelector<HTMLElement>(part) ?? view.current!.querySelector<HTMLElement>(`.ca-edge ${part}`) : level?.querySelector<HTMLElement>("[data-part][tabindex='0']"))?.focus({ preventScroll: true, focusVisible: keyed.current } as FocusOptions);
		}
		if (ghost === undefined) return;
		const [leaving, arriving] = [levels.current.get(ghost), levels.current.get(id)];
		if (!leaving && !arriving) { setShown({ id }); return; }
		const direction = picture ? "in" : "out";
		const move = picture ?? back;
		const steps = move && move.scale > 0 ? Math.abs(Math.log(move.scale)) : 0;
		const timing: KeyframeAnimationOptions = { duration: steps > 3 ? ZOOM_MS.far : ZOOM_MS.near, easing: "linear", fill: "both" };
		const frames = move ? zoomFrames(move, direction, jump, !leaving || !arriving || small !== space) : undefined;
		const [outgoing, incoming] = frames ? (direction === "in" ? [frames.outer, frames.inner] : [frames.inner, frames.outer])
			: [[{ opacity: 1, transform: `translateY(${jump}px)` }, { opacity: 0, transform: `translateY(${jump}px)` }], [{ opacity: 0 }, { opacity: 1 }]];
		const running = [leaving?.animate(outgoing, timing), arriving?.animate(incoming, timing)].filter((animation) => animation !== undefined);
		let over = false;
		void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
			if (over) return;
			for (const animation of running) animation.cancel();
			setShown((current) => (current.id === id ? { id } : current));
		});
		return () => { over = true; for (const animation of running) animation.cancel(); };
		// The move belongs to the change of level alone; a new size only redraws what is on screen.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [shown.id]);

	useEffect(() => {
		const onKey = () => { keyed.current = true; };
		const onPress = () => { keyed.current = false; };
		document.addEventListener("keydown", onKey, true);
		document.addEventListener("pointerdown", onPress, true);
		return () => { document.removeEventListener("keydown", onKey, true); document.removeEventListener("pointerdown", onPress, true); };
	}, []);

	useEffect(() => {
		const page = scroller();
		const onScroll = () => { if (shown.ghost === undefined) scrolls.current.set(id, page.scrollTop); };
		page.addEventListener("scroll", onScroll, { passive: true });
		return () => page.removeEventListener("scroll", onScroll);
	}, [scroller, id, shown.ghost]);

	useEffect(() => {
		const element = view.current!;
		let travelled = 0;
		let rested = 0;
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey) return;
			event.preventDefault();
			if (blank || event.timeStamp < rested) return;
			travelled += event.deltaY;
			if (Math.abs(travelled) < PINCH.travel) return;
			const inwards = travelled < 0;
			travelled = 0;
			rested = event.timeStamp + PINCH.rest;
			const part = (event.target as Element).closest<HTMLElement>("[data-part]")?.dataset.part;
			if (!inwards) { if (node.parent !== null) enter(node.parent); } else if (part) enter(part);
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => element.removeEventListener("wheel", onWheel);
	}, [node, enter, blank]);
	const point = (next: Pointed | undefined) => setPointed((now) => (now?.kind === next?.kind && now?.id === next?.id ? now : next));
	const onPointerMove = (event: PointerEvent) => {
		const { clientX: x, clientY: y } = event;
		if (event.pointerType !== "mouse" || (x === mouse.current.x && y === mouse.current.y)) return;
		mouse.current = { x, y };
		if (shown.ghost === undefined) point(pointedFrom(event.target));
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== "Escape" || event.defaultPrevented || node.parent === null || (event.target as HTMLElement).closest("select, input, [role=dialog]")) return;
		event.preventDefault();
		enter(node.parent);
	};

	const edges = { plate, states, stations: mode === "route" ? stations : [], lit, open: enter, hideNames: blank !== undefined && !blank.graded, heat };
	const drawn = shown.ghost !== undefined && shown.ghost !== id ? [shown.ghost, id] : [id];
	const file = node.kind === "file";
	const height = file ? map.layout(shown.ghost ?? "", space).height : map.layout(id, space).height;
	return <div ref={view} className="ca-view" data-file={file || undefined} onKeyDown={onKeyDown} onPointerMove={onPointerMove} onPointerLeave={() => point(undefined)}
		onFocus={(event) => { if (keyed.current) point(pointedFrom(event.target)); }} onBlur={() => point(undefined)}>
		<div ref={host} className="ca-scroll">
			{!file && <EdgeAbove {...edges} />}
			<div className="ca-stage" style={{ height }}>
				{drawn.map((level) => {
					const leaving = level !== id;
					// A file opens as its own text, so only its surroundings are drawn here.
					if (nodes.get(level)!.kind === "file") return null;
					return <div key={level} ref={(element) => { if (element) levels.current.set(level, element); else levels.current.delete(level); }} className="ca-camera" inert={leaving} data-leaving={leaving || undefined}>
						<MapLevel map={map} id={level} space={space} small={small} unit={unit} states={states} lit={leaving ? undefined : lit} pointed={leaving ? undefined : pointed} open={enter} chooseLine={chooseLine}
							mode={leaving && !heat ? "links" : mode} heat={heat} stations={leaving ? [] : stations} read={read} openStop={openStop} blank={leaving ? undefined : blank} start={leaving ? undefined : start} />
					</div>;
				})}
			</div>
			{!file && <EdgesBelow {...edges} />}
		</div>
		{file && <div className="ca-file" data-arriving={shown.ghost !== undefined || undefined}>{reader}</div>}
	</div>;
}
