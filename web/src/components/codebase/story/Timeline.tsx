import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { stepStart, type CodebaseStory, type StoryMoment } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button } from "../../../design-system/kit";
import { moveFocus } from "../../../design-system/kit/selection";
import { chapterAt, placeOf, stepName, streamPath, ticksOf, type Stream } from "../../../keating/codebase/story";
import { motionReduced } from "../../../lib/motion";
import { CodeSpans } from "../../lesson/CodeSpans";
import { plural } from "../labels";
import { usePlayhead } from "../use-playhead";
import { MOMENT_KINDS, WENT_WRONG } from "./Moment";
import { sentence, stretch } from "./words";

/** Height of a stream at its widest, in the units its outline is drawn in. The widest reaches a little into the rows beside it. */
const HEIGHT = 24;
/** Pixels between two pins side by side, and how many can stand above one another. */
const PIN = { gap: 15, rows: 3 };
/** Pixels a label on the time line needs. */
const TICK = 62;
/** Pixels of the bubble that names a pin. */
const NAMED = 270;

/** Pins close together stand one above the other instead of hiding each other. */
function stack(places: readonly number[], gap: number): number[] {
	const last: number[] = [];
	return places.map((place) => {
		let row = last.findIndex((end) => place - end >= gap);
		if (row < 0) row = last.length < PIN.rows ? last.length : last.indexOf(Math.min(...last));
		last[row] = place;
		return row;
	});
}

function useWidth() {
	const node = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(640);
	useLayoutEffect(() => {
		const host = node.current!;
		const measure = () => setWidth(host.clientWidth || 640);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(host);
		return () => observer.disconnect();
	}, []);
	return { node, width };
}

/** With less of the record than this known file by file, the parts would be specks at the end of it. */
const LEAST_KNOWN = 0.25;

/** Where the latest work went, for a record that names the changed files only in its latest part. */
function Lately({ story: { pulse }, streams, followed, follow }: Pick<TimelineProps, "story" | "streams" | "followed" | "follow">) {
	const parts = [...streams].sort((a, b) => b.total - a.total);
	return <div className="cs-lately">
		<h3>Part by part since {sentence.day(new Date(stepStart(pulse, pulse.filesFrom!)).toISOString())}</h3>
		<ul>{parts.map((part) => <li key={part.box} data-followed={part.box === followed || undefined}>
			<button type="button" className="cs-part" aria-pressed={part.box === followed} title={`Follow ${part.box}`} onClick={() => follow(part.box === followed ? undefined : part.box!)}>{part.name}</button>
			<span><i style={{ width: `${(part.total / parts[0]!.total) * 100}%` }} /></span><span className="cs-count">{part.total.toLocaleString()}</span>
		</li>)}</ul>
	</div>;
}

/** The same numbers as text: a column for each year, or for each month of a short history. */
function Numbers({ story, streams }: { story: CodebaseStory; streams: readonly Stream[] }) {
	const { pulse } = story;
	const name = new Intl.DateTimeFormat(undefined, { ...(pulse.step === "week" ? { month: "short" } : {}), year: "numeric", timeZone: "UTC" });
	const columns = [...new Set(pulse.all.map((_, step) => name.format(stepStart(pulse, step))))];
	/** Undefined for a time in which nobody read which files changed. */
	const sums = ({ box, counts }: Stream) => {
		const by = new Map<string, number | undefined>(columns.map((column) => [column, undefined]));
		counts.forEach((count, step) => { if (box === null || step >= (pulse.filesFrom ?? 0)) { const column = name.format(stepStart(pulse, step)); by.set(column, (by.get(column) ?? 0) + count); } });
		return [...by.values()];
	};
	return <details className="cb-more cs-numbers"><summary>The same as numbers</summary><div tabIndex={0} role="region" aria-label="Changes to each part"><table>
		<thead><tr><th scope="col">Part</th>{columns.map((column) => <th key={column} scope="col">{column}</th>)}<th scope="col">All</th></tr></thead>
		<tbody>{streams.map((stream) => <tr key={stream.box ?? ""}><th scope="row">{stream.name}</th>{sums(stream).map((count, at) => <td key={at}>{count === undefined ? "not read" : count ? count.toLocaleString() : "–"}</td>)}<td>{stream.total.toLocaleString()}</td></tr>)}</tbody>
	</table></div></details>;
}

export interface TimelineProps {
	story: CodebaseStory;
	streams: readonly Stream[];
	/** Boxes of the map that a turning point changed. */
	boxesOf(moment: StoryMoment): ReadonlySet<string>;
	/** The part being followed through time. */
	followed?: string;
	follow(box: string | undefined): void;
	/** The chapter being read below. */
	chapter?: string;
	openChapter(id: string): void;
	openMoment(id: string): void;
}

/**
 * How the repository grew: a stream for each part, running wide where much was
 * changed, with the chapters of its history above and its turning points pinned
 * between them.
 */
export function Timeline({ story, streams: all, boxesOf, followed, follow, chapter, openChapter, openMoment }: TimelineProps) {
	const { pulse, eras, moments } = story;
	const steps = pulse.all.length;
	const known = pulse.filesFrom ?? 0;
	const isBrief = (steps - known) / steps < LEAST_KNOWN;
	const streams = useMemo(() => (isBrief ? all.filter((stream) => stream.box === null) : all), [all, isBrief]);
	const { node: plot, width } = useWidth();
	/** The step under the pointer or the handle, and whether it stays when the pointer leaves. */
	const { at, playing, set: setAt, toggle } = usePlayhead(0, steps);
	const [held, setHeld] = useState(false);
	const [pointed, setPointed] = useState<StoryMoment>();
	const [fits, setFits] = useState<ReadonlySet<string>>(new Set());
	const titles = useRef<HTMLDivElement>(null);

	const most = useMemo(() => Math.max(1, ...streams.flatMap((stream) => stream.counts)), [streams]);
	const paths = useMemo(() => streams.map((stream) => streamPath(stream, most, HEIGHT)), [streams, most]);
	const ticks = useMemo(() => ticksOf(pulse, width / TICK), [pulse, width]);
	const pins = useMemo(() => {
		const places = moments.map((moment) => placeOf(pulse, moment.date));
		const rows = stack(places, (PIN.gap / width) * steps);
		return moments.map((moment, index) => ({ moment, place: places[index]!, row: rows[index]!, boxes: boxesOf(moment) }));
	}, [moments, pulse, width, steps, boxesOf]);
	const across = (place: number) => `${(place / steps) * 100}%`;

	// A title that does not fit beside its neighbours leaves its number to stand for it.
	useLayoutEffect(() => {
		const cells = [...(titles.current?.querySelectorAll<HTMLElement>("[data-title]") ?? [])];
		const next = cells.filter((cell) => cell.scrollWidth <= cell.clientWidth + 1 && cell.offsetHeight <= cell.parentElement!.clientHeight).map((cell) => cell.dataset.title!);
		setFits((before) => (before.size === next.length && next.every((id) => before.has(id)) ? before : new Set(next)));
	}, [width, eras]);

	// Pausing leaves it where it is, and so does a learner who wants no motion.
	const play = () => { setHeld(playing || motionReduced()); toggle(); };
	const release = () => { setHeld(false); setAt(undefined); };

	const stepUnder = (event: PointerEvent) => {
		const box = plot.current!.getBoundingClientRect();
		const x = event.clientX - box.left;
		return x < 0 || x > box.width ? undefined : Math.min(steps - 1, Math.floor((x / box.width) * steps));
	};
	const pointer = {
		onPointerMove: (event: PointerEvent) => { if (!held && !playing && event.pointerType === "mouse") setAt((event.target as HTMLElement).closest("button") ? undefined : stepUnder(event)); },
		onPointerLeave: () => { if (!held && !playing) setAt(undefined); },
		onPointerDown: (event: PointerEvent) => {
			if ((event.target as HTMLElement).closest("button,input")) return;
			const step = stepUnder(event);
			if (step === undefined) return;
			if (held && step === at) return release();
			setAt(step);
			setHeld(true);
		},
		onKeyDown: (event: KeyboardEvent) => { if (event.key === "Escape" && (at !== undefined || followed)) { event.preventDefault(); if (at !== undefined) release(); else follow(undefined); } },
	};

	const time = at === undefined ? undefined : stepStart(pulse, at);
	// A step belongs to the chapter it ends in, so the first step of a chapter that starts midweek is counted there.
	const now = at === undefined ? undefined : chapterAt(story, stepStart(pulse, at + 1) - 1);
	const here = at === undefined ? [] : pins.filter((pin) => Math.min(steps - 1, Math.floor(pin.place)) === at);
	const lit = pointed && pins.find((pin) => pin.moment === pointed);
	const marked = now?.id ?? chapter;
	const rowsUsed = Math.max(1, ...pins.map((pin) => pin.row + 1));

	return <figure className="cs-time" data-following={followed !== undefined || undefined} data-pointing={lit ? "" : undefined} {...pointer}>
		<div className="cs-chart" style={{ "--cs-shown": at === undefined || !playing ? "0%" : across(steps - at - 1), "--cs-rows": rowsUsed } as CSSProperties}>
			<div className="cs-chapters" ref={titles}>{eras.map((era, index) => {
				const from = index ? placeOf(pulse, era.from) : 0;
				const to = index === eras.length - 1 ? steps : placeOf(pulse, era.to);
				return <button type="button" key={era.id} className="cs-chapter" data-now={era.id === marked || undefined} style={{ left: across(from), width: across(to - from) }} title={era.title} aria-label={`Chapter ${index + 1}: ${era.title}, ${stretch(era.from, era.to)}`} onClick={() => openChapter(era.id)}>
					<span className="cs-chapter-title" data-title={era.id} data-fits={fits.has(era.id) || undefined}>{era.title}</span><b>{index + 1}</b><i />
				</button>;
			})}</div>
			{pins.length > 0 && <div className="cs-pins" role="toolbar" aria-label="Turning points" onKeyDown={(event) => { moveFocus(event, [...event.currentTarget.querySelectorAll("button")]); }}>
				{pins.map((pin, index) => <button type="button" key={pin.moment.id} className="cs-pin" data-wrong={WENT_WRONG.has(pin.moment.kind) || undefined} data-row={pin.row} data-quiet={followed !== undefined && !pin.boxes.has(followed) || undefined} data-hidden={playing && pin.place > at! + 1 || undefined} tabIndex={index ? -1 : 0} style={{ left: across(pin.place), "--cs-row": pin.row } as CSSProperties}
					aria-label={`${MOMENT_KINDS[pin.moment.kind].name}: ${pin.moment.title}, ${sentence.day(pin.moment.date)}`} onPointerEnter={() => setPointed(pin.moment)} onPointerLeave={() => setPointed(undefined)} onFocus={() => setPointed(pin.moment)} onBlur={() => setPointed(undefined)} onClick={() => openMoment(pin.moment.id)}><i /></button>)}
			</div>}
			<span className="cs-counted" aria-hidden="true">{at === undefined ? "changes" : pulse.step === "week" ? "that week" : "that month"}</span>
			<ul className="cs-streams" aria-label="Parts of the code">{streams.map((stream, index) => {
				const { box } = stream;
				const says = at === undefined ? stream.total : stream.counts[at]!;
				return <li key={box ?? ""} data-followed={box !== null && box === followed || undefined} data-lit={box !== null && lit?.boxes.has(box) || undefined}>
					{box === null ? <span className="cs-part">{stream.name}</span> : <button type="button" className="cs-part" aria-pressed={box === followed} title={`Follow ${box}`} onClick={() => follow(box === followed ? undefined : box)}>{stream.name}</button>}
					<span className="cs-stream">
						<svg viewBox={`0 0 ${steps} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true"><path d={paths[index]} /></svg>
						{box !== null && pins.map((pin) => pin.boxes.has(box) && <i key={pin.moment.id} className="cs-bead" data-now={pin === lit || undefined} data-hidden={playing && pin.place > at! + 1 || undefined} style={{ left: across(pin.place) }} />)}
					</span>
					<span className="cs-count" data-none={!says || undefined}>{says.toLocaleString()}</span>
				</li>;
			})}</ul>
			<div className="cs-axis" aria-hidden="true">{ticks.map((tick) => <span key={tick.place} data-year={tick.year || undefined} style={{ left: across(tick.place) }}>{tick.label}</span>)}</div>
			<input type="range" className="cs-handle" min={0} max={steps - 1} value={at ?? steps - 1} data-resting={at === undefined || undefined} aria-label={`Look at one ${pulse.step}`} aria-valuetext={stepName(pulse, at ?? steps - 1)} onChange={(event) => { setHeld(true); setAt(Number(event.currentTarget.value)); }} />
			<div className="cs-over" ref={plot}>
				{eras.map((era, index) => index > 0 && <i key={era.id} className="cs-turn" style={{ left: across(placeOf(pulse, era.from)) }} />)}
				{eras.map((era, index) => era.id === marked && <i key={era.id} className="cs-wash" style={{ left: across(index ? placeOf(pulse, era.from) : 0), width: across((index === eras.length - 1 ? steps : placeOf(pulse, era.to)) - (index ? placeOf(pulse, era.from) : 0)) }} />)}
				{known > 0 && !isBrief && <i className="cs-known" style={{ width: across(known) }}><small>Which files changed was not read</small></i>}
				{at !== undefined && <i className="cs-hair" style={{ left: across(at + 0.5) }} />}
				{lit && <><i className="cs-hair" style={{ left: across(lit.place) }} />
					<p className="cs-named" style={{ left: `clamp(0px, calc(${across(lit.place)} - ${NAMED / 2}px), calc(100% - ${NAMED}px))`, width: NAMED }}><small>{MOMENT_KINDS[lit.moment.kind].name} · {sentence.day(lit.moment.date)}</small><b><CodeSpans text={lit.moment.title} /></b></p></>}
			</div>
		</div>
		<figcaption>
			<Button size="sm" glyph={playing ? "pause" : "play"} onClick={play}>{playing ? "Pause" : at === undefined ? "Watch it grow" : "Play on"}</Button>
			<p className="cs-readout" aria-live={playing ? "off" : "polite"}>{time === undefined
				? isBrief ? <>The stream runs wide where much was changed. Point at a {pulse.step} to read it.</> : <>Each stream is a part of the code, and runs wide where that part was changed a lot. Point at a {pulse.step} to read it, or choose a part to follow it.</>
				: <><b>{sentence.capital(stepName(pulse, at!))}</b> · {plural(pulse.all[at!]!, "commit")}{now && <> · chapter {eras.indexOf(now) + 1}, {now.title}</>}{here.map(({ moment }) => <button type="button" key={moment.id} className="cb-link" onClick={() => openMoment(moment.id)}><CodeSpans text={moment.title} /></button>)}</>}</p>
			{held && at !== undefined && <Button size="sm" variant="ghost" onClick={release}>All of it</Button>}
			<ul className="cs-key" aria-label="What the marks mean">
				<li><svg viewBox="0 0 4 24" preserveAspectRatio="none" width="44" height="14" aria-hidden="true"><path d={streamPath({ counts: [1, Math.max(1, Math.round(most / 9)), most, most], from: 0 }, most, HEIGHT)} /></svg>1 to {most.toLocaleString()} changes a {pulse.step}</li>
				{moments.some((moment) => !WENT_WRONG.has(moment.kind)) && <li><i className="cs-mark" />a turning point</li>}
				{moments.some((moment) => WENT_WRONG.has(moment.kind)) && <li><i className="cs-mark" data-wrong="" />something broke or was taken back</li>}
			</ul>
		</figcaption>
		{isBrief && all.length > streams.length && <Lately story={story} streams={all.filter((stream) => stream.box !== null)} followed={followed} follow={follow} />}
		<Numbers story={story} streams={all} />
	</figure>;
}
