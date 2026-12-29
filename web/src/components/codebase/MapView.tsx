import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ModuleInfo } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow, Meter } from "../../design-system/kit";
import { moduleMap } from "../../keating/codebase/map";
import { questionsFor } from "../../keating/codebase/practice";
import { moduleProgress, type ModuleProgress, type ModuleState } from "../../keating/codebase/progress";
import { CodeSpans, withoutCodeSpans } from "../lesson/CodeSpans";
import { CodeProse } from "./CodeProse";
import { useDesk } from "./desk";
import { languageName, moduleName, plural } from "./labels";

const STATES: Record<ModuleState, { name: string; means: string }> = {
	untouched: { name: "Not opened", means: "nothing read or answered yet" },
	started: { name: "Started", means: "some of it read or answered" },
	checked: { name: "Checked", means: "every stop read, and your latest answers were right" },
};
const nameOf = (module: ModuleInfo) => module.path === "." ? "top folder" : module.path;

interface Edge {
	key: string;
	d: string;
	kind: "path" | "uses" | "used-by";
}

/** A line between two boxes: straight down when the target is below, out to the side when it is level or above. */
function curve(from: DOMRect, to: DOMRect, host: DOMRect): string {
	const x = (value: number) => Math.round(value - host.left);
	const y = (value: number) => Math.round(value - host.top);
	if (to.top >= from.bottom - 4) {
		const x1 = x(from.left + from.width / 2), y1 = y(from.bottom), x2 = x(to.left + to.width / 2), y2 = y(to.top);
		const bend = Math.max(8, (y2 - y1) / 2);
		return `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
	}
	const right = to.left >= from.left;
	const x1 = x(right ? from.right : from.left), y1 = y(from.top + from.height / 2), x2 = x(right ? to.right : to.left), y2 = y(to.top + to.height / 2);
	const out = (right ? Math.max(x1, x2) + 22 : Math.min(x1, x2) - 22);
	return `M${x1} ${y1}C${out} ${y1} ${out} ${y2} ${x2} ${y2}`;
}

/** The repository's modules, the ones that use others above the ones they use. The main path runs down the left. */
export function MapView({ module: selected }: { module?: string }) {
	const desk = useDesk();
	const { navigator: { index }, tour, questions, progress, now } = desk;
	const [all, setAll] = useState(false);
	const [hovered, setHovered] = useState<number>();
	const map = useMemo(() => moduleMap(index, all ? Infinity : undefined), [index, all]);
	const states = useMemo(() => moduleProgress(index, tour, questions, progress, now), [index, tour, questions, progress, now]);
	const chosen = index.modules.findIndex((module) => module.path === selected);
	const shown = hovered ?? (chosen >= 0 ? chosen : undefined);
	const host = useRef<HTMLDivElement>(null);
	const [edges, setEdges] = useState<Edge[]>([]);
	const [size, setSize] = useState({ width: 0, height: 0 });
	const led = map.path.length > 1;
	const linked = useMemo(() => {
		if (shown === undefined) return new Set<number>();
		return new Set([shown, ...index.modules[shown]!.dependsOn.map((edge) => edge.to), ...index.modules.flatMap((module, position) => module.dependsOn.some((edge) => edge.to === shown) ? [position] : [])]);
	}, [index, shown]);

	useLayoutEffect(() => {
		const root = host.current!;
		function measure() {
			const box = root.getBoundingClientRect();
			const rects = new Map([...root.querySelectorAll<HTMLElement>("[data-module]")].map((node) => [Number(node.dataset.module), node.getBoundingClientRect()]));
			const line = (from: number, to: number, kind: Edge["kind"]): Edge[] => rects.has(from) && rects.has(to) && from !== to ? [{ key: `${kind}:${from}-${to}`, d: curve(rects.get(from)!, rects.get(to)!, box), kind }] : [];
			setSize({ width: Math.round(root.clientWidth), height: Math.round(root.clientHeight) });
			setEdges(shown === undefined
				? led ? map.path.slice(1).flatMap((module, position) => line(map.path[position]!, module, "path")) : []
				: [...index.modules[shown]!.dependsOn.flatMap((edge) => line(shown, edge.to, "uses")), ...index.modules.flatMap((module, position) => module.dependsOn.some((edge) => edge.to === shown) ? line(position, shown, "used-by") : [])]);
		}
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(root);
		return () => observer.disconnect();
	}, [map, index, shown, led]);

	const box = (position: number) => {
		const module = index.modules[position]!;
		const record = states.get(module.path)!;
		const step = led ? map.path.indexOf(position) : -1;
		const { name, within } = moduleName(module.path);
		return <button type="button" key={module.path} className="cb-mod" data-module={position} data-state={record.state} data-faded={shown !== undefined && !linked.has(position) || undefined} aria-current={position === chosen ? "true" : undefined} title={module.path}
			aria-label={`${nameOf(module)}. ${withoutCodeSpans(module.purpose)} ${plural(module.files, "file")}. ${STATES[record.state].name}${step >= 0 ? `. Step ${step + 1} of the main path` : ""}`}
			onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(position); }} onPointerLeave={() => setHovered(undefined)} onClick={() => desk.openModule(module.path)}>
			<span className="cb-mod-name">{step >= 0 && <i>{step + 1}</i>}<b>{name}</b>{record.state === "checked" && <KeatingGlyph name="check" size={12} />}</span>
			{within && <span className="cb-mod-within"><bdi>{within}</bdi></span>}
			<small>{module.purpose ? <CodeSpans text={module.purpose} /> : plural(module.files, "file")}</small>
			{record.due > 0 && <em>{record.due} due</em>}
		</button>;
	};
	return <div className="cb-map" aria-label="Map of the repository" role="region" tabIndex={0}>
		<header>
			<p>{shown === undefined ? led ? "The main path runs down the left: from where the program starts, through the files most of it leans on. Pick a module to see what it uses." : "Each row uses the rows below it. Pick a module to see what it uses."
				: <><b>{nameOf(index.modules[shown]!)}</b> uses what the solid lines lead to. Dashed lines come from what uses it.</>}</p>
			<ul className="cb-key-list" aria-label="What the boxes mean">{(Object.keys(STATES) as ModuleState[]).map((state) => <li key={state} title={STATES[state].means}><span className="cb-mod-swatch" data-state={state} />{STATES[state].name}</li>)}</ul>
		</header>
		<div ref={host} className="cb-map-field" data-led={led || undefined}>
			<svg width={size.width} height={size.height} aria-hidden="true">
				<defs>{(["path", "uses", "used-by"] as const).map((kind) => <marker key={kind} id={`cb-arrow-${kind}`} data-kind={kind} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" /></marker>)}</defs>
				{edges.map((edge) => <path key={edge.key} d={edge.d} data-kind={edge.kind} pathLength={1} markerEnd={`url(#cb-arrow-${edge.kind})`} />)}
			</svg>
			{map.layers.map((layer, position) => {
				const spine = led ? map.path.filter((module) => layer.includes(module)) : [];
				const rest = layer.filter((module) => !spine.includes(module));
				return <div key={position} className="cb-layer">
					<span className="cb-layer-name">{map.layers.length > 1 && (position === 0 ? "Uses the rest" : position === map.layers.length - 1 ? "Uses nothing here" : "")}</span>
					{led && <div className="cb-spine">{spine.map(box)}</div>}
					<div className="cb-beside">{rest.map(box)}</div>
				</div>;
			})}
		</div>
		{map.hidden > 0 && <Button size="sm" onClick={() => setAll(true)}>Show {plural(map.hidden, "smaller module")}</Button>}
		{map.aside.length > 0 && <section className="cb-aside"><h3>Around the code</h3><div className="cb-beside">{map.aside.map(box)}</div></section>}
	</div>;
}

function Evidence({ record }: { record: ModuleProgress }) {
	const lines = [
		record.stops > 0 && { label: "Tour stops read", value: record.stopsRead, max: record.stops },
		record.answered > 0 && { label: "Latest answers right", value: record.right, max: record.answered },
	].filter((line) => line !== false);
	return <div className="cb-evidence">{lines.map((line) => <div key={line.label}><span>{line.label}</span><b>{line.value} of {line.max}</b><Meter label={line.label} value={line.value} max={line.max} /></div>)}
		{!record.answered && record.questions > 0 && <p className="cb-faint">You have not been asked about it yet, so there is nothing to say about what you know.</p>}
		{record.due > 0 && <p className="cb-faint">{plural(record.due, "answer is", "answers are")} due again.</p>}</div>;
}

/** One module: what it is for, what it is tied to, and what the learner has shown about it. */
export function ModuleNote({ module }: { module: ModuleInfo }) {
	const desk = useDesk();
	const { navigator: { index }, tour, questions, progress, now } = desk;
	const position = index.modules.indexOf(module);
	const record = useMemo(() => moduleProgress(index, tour, questions, progress, now).get(module.path)!, [index, tour, questions, progress, now, module]);
	const stops = tour.stops.filter((stop) => stop.module === module.path);
	const asked = questionsFor(questions, { module: module.path }).length;
	const list = (title: string, modules: Array<{ to: number; edges: number }>) => modules.length > 0 && <section><h4>{title} <span>{modules.length}</span></h4><ul className="cb-links">{modules.map(({ to, edges }) => <li key={to}><button type="button" onClick={() => desk.openModule(index.modules[to]!.path)}><span>{nameOf(index.modules[to]!)}</span><small>{plural(edges, "link")}</small></button></li>)}</ul></section>;
	return <article className="cb-note" aria-label={`About ${nameOf(module)}`}>
		<Eyebrow>{plural(module.files, "file")} · {module.lines.toLocaleString()} lines{module.languages.length > 0 && ` · ${module.languages.map(languageName).join(", ")}`}</Eyebrow>
		<h3>{nameOf(module)}</h3>
		{module.purpose && <p className="cb-why"><CodeProse text={module.purpose} from={module.keyFiles[0] === undefined ? undefined : { path: index.files[module.keyFiles[0]]!.path, line: 1 }} /></p>}
		<Evidence record={record} />
		<div className="cb-actions">
			{asked > 0 && <Button size="sm" glyph="quiz" onClick={() => desk.practise({ module: module.path })}>Quiz me on it ({asked})</Button>}
			<Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ text: `What is \`${nameOf(module)}\` responsible for, and what would break if it were gone?` })}>Ask about it</Button>
		</div>
		{stops.length > 0 && <section><h4>On the tour</h4><ul className="cb-links">{stops.map((stop) => <li key={stop.id}><button type="button" onClick={() => desk.openStop(stop.id)}><span>{progress.stops[stop.id] && <KeatingGlyph name="check" size={12} label="Read" />} {tour.stops.indexOf(stop) + 1}. <CodeSpans text={stop.title} /></span></button></li>)}</ul></section>}
		{module.keyFiles.length > 0 && <section><h4>Start with</h4><ul className="cb-links">{module.keyFiles.map((file) => <li key={file}><button type="button" onClick={() => desk.open({ path: index.files[file]!.path })}><span>{index.files[file]!.path}</span>{index.files[file]!.summary && <small>{index.files[file]!.summary}</small>}</button></li>)}</ul></section>}
		{list("Uses", module.dependsOn)}
		{list("Used by", index.modules.flatMap((other, to) => other.dependsOn.filter((edge) => edge.to === position).map((edge) => ({ to, edges: edge.edges }))).sort((a, b) => b.edges - a.edges))}
	</article>;
}
