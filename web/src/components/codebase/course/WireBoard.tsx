import { useId, useLayoutEffect, useRef, useState } from "react";
import { arrowKey, type WireActivity } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import type { Arrow } from "../../../keating/codebase/course-answers";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { wirePath, wirePlaces, type WireBox } from "./wire-layout";

export interface WireBoardProps {
	activity: WireActivity;
	/** Arrows the learner has drawn. */
	arrows: readonly Arrow[];
	onArrows(arrows: Arrow[]): void;
	/** Shows which arrows are right, which are not and which were missed. */
	checked: boolean;
}

type Look = "given" | "drawn" | "right" | "wrong" | "missed";
const LOOKS: Record<Look, string> = { given: "", drawn: "you drew this", right: "right", wrong: "there is no such arrow", missed: "you left this out" };

/** Parts of the repository with some of their arrows gone. Choosing one box and then another draws an arrow between them. */
export function WireBoard({ activity, arrows, onArrows, checked }: WireBoardProps) {
	const { nodes, given, missing } = activity;
	const { open } = useDesk();
	const stage = useRef<HTMLDivElement>(null);
	const id = useId();
	const [boxes, setBoxes] = useState<ReadonlyMap<string, WireBox>>(new Map());
	const [from, setFrom] = useState<string>();
	const [said, setSaid] = useState("");
	const places = wirePlaces(nodes.length);
	const label = (node: string) => nodes.find((one) => one.id === node)?.label ?? node;
	const known = new Set(missing.map(arrowKey));
	const drawn = new Set(arrows.map(arrowKey));
	/** A box has room for the first lines of what it is for. The one chosen says all of it below. */
	const chosen = nodes.find((node) => node.id === from);

	useLayoutEffect(() => {
		const measure = () => {
			const area = stage.current!.getBoundingClientRect();
			setBoxes(new Map([...stage.current!.querySelectorAll<HTMLElement>("[data-node]")].map((box) => {
				const { left, top, width, height } = box.getBoundingClientRect();
				return [box.dataset.node!, { x: left - area.left + width / 2, y: top - area.top + height / 2, width, height }] as const;
			})));
		};
		measure();
		const watcher = new ResizeObserver(measure);
		watcher.observe(stage.current!);
		for (const box of stage.current!.querySelectorAll("[data-node]")) watcher.observe(box);
		return () => watcher.disconnect();
	}, [activity]);

	const choose = (node: string) => {
		if (checked) return;
		if (from === undefined) { setFrom(node); setSaid(`From ${label(node)}. Now choose what it uses.`); return; }
		setFrom(undefined);
		if (from === node) { setSaid(""); return; }
		const arrow = { from, to: node };
		const between = `${label(from)} to ${label(node)}`;
		if (given.some((one) => arrowKey(one) === arrowKey(arrow))) setSaid(`The arrow from ${between} is there already.`);
		else if (drawn.has(arrowKey(arrow))) { onArrows(arrows.filter((one) => arrowKey(one) !== arrowKey(arrow))); setSaid(`Took away the arrow from ${between}.`); }
		else if (arrows.length >= missing.length) setSaid(`You have drawn all ${missing.length}. Take one away first.`);
		else { onArrows([...arrows, arrow]); setSaid(`Drew an arrow from ${between}.`); }
	};
	const lines: Array<Arrow & { look: Look }> = [
		...given.map(({ from: start, to }) => ({ from: start, to, look: "given" as const })),
		...arrows.map((arrow) => ({ ...arrow, look: !checked ? "drawn" as const : known.has(arrowKey(arrow)) ? "right" as const : "wrong" as const })),
		...(checked ? missing.filter((arrow) => !drawn.has(arrowKey(arrow))).map(({ from: start, to }) => ({ from: start, to, look: "missed" as const })) : []),
	];
	const proof = (arrow: Arrow) => missing.find((one) => arrowKey(one) === arrowKey(arrow))?.citation;
	return <div className="cc-wire">
		<div className="cc-wire-stage" ref={stage} data-count={nodes.length}>
			<svg aria-hidden="true"><defs>{(["given", "drawn", "right", "wrong", "missed"] as const).map((look) => <marker key={look} id={`${id}-${look}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path data-look={look} d="M0 .8 9 5 0 9.2z" /></marker>)}</defs>
				{lines.map((line) => { const d = wirePath(boxes, line, lines.some((other) => other.from === line.to && other.to === line.from)); return d && <path key={`${arrowKey(line)}-${line.look}`} data-look={line.look} d={d} markerEnd={`url(#${id}-${line.look})`} />; })}</svg>
			{nodes.map((node, at) => <button type="button" key={node.id} data-node={node.id} disabled={checked} aria-pressed={from === node.id} style={{ left: `${places[at]!.x}%`, top: `${places[at]!.y}%` }} onClick={() => choose(node.id)}>
				<b>{node.label}</b>{node.about && <small><CodeSpans text={node.about} /></small>}</button>)}
		</div>
		{!checked && <p className="cc-wire-say" role="status">{said || "Choose a box, then the one it uses."}{chosen?.about && <small><CodeSpans text={chosen.about} /></small>}</p>}
		<ul className="cc-arrows" aria-label="Arrows">{lines.filter((line) => line.look !== "given").map((line) => {
			const cited = checked ? proof(line) : undefined;
			return <li key={`${arrowKey(line)}-${line.look}`} data-look={line.look}>
				{checked && <KeatingGlyph name={line.look === "right" ? "check" : "x"} size={13} />}
				<span><b>{label(line.from)}</b> uses <b>{label(line.to)}</b>{checked && <small>{LOOKS[line.look]}</small>}</span>
				{cited && <button type="button" className="cb-link" onClick={() => open({ path: cited.path, startLine: cited.startLine, endLine: cited.endLine })}>line {cited.startLine}</button>}
				{!checked && <button type="button" className="cb-link" onClick={() => onArrows(arrows.filter((one) => arrowKey(one) !== arrowKey(line)))}>Take it away<span className="k-sr">: {label(line.from)} uses {label(line.to)}</span></button>}
			</li>;
		})}</ul>
		<p className="k-sr">Arrows that are there already: {given.map((arrow) => `${label(arrow.from)} uses ${label(arrow.to)}`).join("; ") || "none"}.</p>
	</div>;
}
