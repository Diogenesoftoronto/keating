import { useMemo, useState, type ReactNode } from "react";
import { plateCaption, type AtlasLink, type PlacedLine } from "../../../../../shared/codebase/index.js";
import { IconButton, Segmented } from "../../../design-system/kit";
import { useMediaQuery } from "../../../hooks/use-media-query";
import { busiestOn, heatOf, scaleOf, stretchName } from "../../../keating/codebase/heat";
import { blankMap, blankMapQuestion, codebaseMap, mapProgress, stationsOn } from "../../../keating/codebase/map";
import type { ModuleState } from "../../../keating/codebase/progress";
import { answerCue } from "../../../keating/sound/cue-ids";
import { playCue } from "../../../keating/sound/cue";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk, useSight } from "../desk";
import { plural } from "../labels";
import { Panes } from "../Panes";
import { usePlayhead } from "../use-playhead";
import { MapStage } from "./MapStage";
import { STATE_NAMES, type MapMode } from "./MapLevel";
import { BlankNote, LinkNote, PartNote } from "./notes";
import { Reel } from "./Reel";
import "./atlas.css";

const NARROW = "(max-width: 760px)";

/** What belongs to one level only, and is forgotten on the way to another. */
interface Here {
	id: string;
	links?: readonly AtlasLink[];
	/** The names are off. */
	blank: boolean;
	chosen: Readonly<Record<string, string>>;
	graded: boolean;
	/** The answers have been on screen, so another try says nothing new about what the learner knows. */
	told: boolean;
}

export interface MapPanesProps {
	/** Path or map id of the part to look into; the whole repository without one. */
	at?: string;
	/** The code and the note of the open file, when `at` is one. The reader puts the way back in its own header. */
	file?: { reader(lead: ReactNode): ReactNode; note: ReactNode };
	/** The tutor has taken the margin. */
	hideMargin: boolean;
}

/** The map of the repository, and beside it what there is to say about the part in view. */
export function MapPanes({ at = "", file, hideMargin }: MapPanesProps) {
	const desk = useDesk();
	const { navigator: { index }, taught, questions, progress, story, now } = desk;
	const narrow = useMediaQuery(NARROW);
	const map = codebaseMap(index);
	const node = map.atlas.locate(at);
	const { id } = node;
	const plate = map.plate(id);
	/** What the map shows while the learner is not being asked for its names. */
	const [shown, setShown] = useState<Exclude<MapMode, "blank">>("links");
	const record = useMemo(() => story && heatOf(map.atlas, story), [map, story]);
	const head = usePlayhead(record?.first ?? 0, record?.steps ?? 0);
	const step = head.at ?? (record?.steps ?? 1) - 1;
	const fresh: Here = { id, blank: false, chosen: {}, graded: false, told: false };
	const [stored, setHere] = useState(fresh);
	const here = stored.id === id ? stored : fresh;
	const change = (next: Partial<Here>) => setHere({ ...here, ...next });
	const states = useMemo(() => mapProgress(map.atlas, taught, questions, progress, now), [map, taught, questions, progress, now]);
	const stations = useMemo(() => stationsOn(map.atlas, id, taught), [map, id, taught]);
	const read = useMemo(() => new Set(Object.keys(progress.stops)), [progress.stops]);
	const quiz = useMemo(() => blankMap(plate), [plate]);
	const mode: MapMode = here.blank && quiz ? "blank" : (shown === "route" && taught.stops.length) || (shown === "heat" && record) ? shown : "links";
	const heat = useMemo(() => (mode === "heat" && record ? { heat: record, step, when: stretchName(record, story!, step) } : undefined), [mode, record, story, step]);

	const right = plate.rows.flat().filter((box) => here.chosen[box.id] === box.name).length;
	const blank = mode === "blank" && quiz ? { ...quiz, chosen: here.chosen, graded: here.graded, choose: (box: string, name: string) => change({ chosen: name ? { ...here.chosen, [box]: name } : Object.fromEntries(Object.entries(here.chosen).filter(([other]) => other !== box)) }) } : undefined;
	const grade = () => {
		const credit = right / quiz!.names.length;
		change({ graded: true, told: true });
		playCue(answerCue(credit));
		if (!here.told) desk.answered(blankMapQuestion(map.atlas, plate), credit);
	};
	const show = (next: MapMode) => { if (next !== "blank") setShown(next); head.set(undefined); change({ links: undefined, blank: next === "blank", chosen: {}, graded: false }); };
	const chooseLine = (line: PlacedLine) => change({ links: [line.down, line.up].filter((link) => link !== undefined) });

	const picked = here.links?.[0];
	useSight(
		blank ? here.graded ? `They put the names back on the map from memory and got ${right} of ${quiz!.names.length} right.` : "The names are off the map and they are putting them back from memory. Help them think, but name no part of it."
			: heat ? `The map shows what was being changed in ${heat.when}.` : mode === "route" && "The map shows the places the course reads.",
		mode === "links" && picked && `They picked an arrow: ${map.atlas.nodes.get(picked.from)!.name} uses ${map.atlas.nodes.get(picked.to)!.name}.`,
	);

	const stopsHere = new Set(stations.map((station) => station.number)).size;
	const busy = heat && busiestOn(heat.heat, plate, step);
	const caption = busy ? head.playing ? "The darker a part, the more it was edited. An edit is one file changed by one commit."
		: !busy.busiest.length ? `Nothing here was edited in ${heat!.when}.`
			: `Of ${plural(busy.all, "edit")} in ${heat!.when}, ${new Intl.ListFormat(undefined, { type: "conjunction" }).format(busy.busiest.slice(0, 3).map(({ name, edits }) => `${edits.toLocaleString()} were in \`${name}\``))}.`
		: mode === "route" ? (stopsHere ? `The course reads ${plural(stopsHere, "place")} here. The ones you have read are filled in.` : "The course does not come through here.")
		: mode === "blank" ? "Each part keeps its clue, its size and its arrows. The names are yours to put back."
			: plateCaption(plate) || node.purpose;
	const nothingYet = id === "" && mode === "links" && states.get("")!.state === "untouched";
	const circles = plate.upward.size > 0;

	const trail = <nav aria-label="Where you are on the map" className="ca-trail">
		<IconButton size="sm" glyph="left" label={plate.trail.length ? `Zoom out to ${plate.trail.at(-1)!.name}` : "This is the whole repository"} disabled={!plate.trail.length} onClick={() => desk.openModule(node.parent ?? "")} />
		<ol>{[...plate.trail, node].map((part) => <li key={part.id}>{part === node ? <b aria-current="location">{part.name}</b> : <button type="button" className="cb-link" onClick={() => desk.openModule(part.id)}>{part.name}</button>}</li>)}</ol>
	</nav>;
	const main = <section className="ca" aria-label="Map of the repository">
		{!file && <header className="ca-head">
			{trail}
			{(record || taught.stops.length > 0 || quiz) && <Segmented label="What the map shows" size="sm" value={mode} onChange={show} options={[{ value: "links", label: "What uses what" }, ...(record ? [{ value: "heat" as const, label: "What is changing" }] : []), ...(taught.stops.length ? [{ value: "route" as const, label: "The course" }] : []), ...(quiz ? [{ value: "blank" as const, label: "Name the parts" }] : [])]} />}
			<p className="ca-caption"><CodeSpans text={caption} /></p>
		</header>}
		<MapStage map={map} id={id} reader={file?.reader(trail)} states={states} mode={mode} stations={stations} read={read} blank={blank} heat={heat} start={nothingYet ? plate.doors.find((door) => plate.rows.flat().some((box) => box.id === door.box))?.box : undefined} narrow={narrow}
			open={desk.openModule} openStop={desk.openStop} chooseLine={chooseLine} />
		{!file && heat && <Reel story={story!} heat={heat} node={node} most={scaleOf(heat.heat, plate)} head={head} />}
		{!file && !heat && <footer className="ca-legend">
			<ul aria-label="What the boxes mean">{(Object.keys(STATE_NAMES) as ModuleState[]).map((state) => <li key={state} title={STATE_NAMES[state].means}><i data-state={state} />{STATE_NAMES[state].name}</li>)}</ul>
			<ul aria-label="What the arrows mean">
				<li><svg viewBox="0 0 26 8" width="26" height="8" data-look="rest" aria-hidden="true"><path d="M0 4H19" /><path d="M18 .8L26 4L18 7.2z" /></svg>uses</li>
				{circles && <li title="These depend on each other, directly or in a circle"><svg viewBox="0 0 26 8" width="26" height="8" data-look="circle" aria-hidden="true"><path d="M7 4H19" /><path d="M8 .8L0 4L8 7.2zM18 .8L26 4L18 7.2z" /></svg>each other, or in a circle</li>}
			</ul>
		</footer>}
	</section>;
	const margin = hideMargin ? undefined : file ? file.note
		: blank ? <BlankNote blank={blank} right={right} counts={!here.told} grade={grade} again={() => change({ chosen: {}, graded: false })} leave={() => show("links")} />
			: here.links?.length ? <LinkNote key={here.links.map((link) => `${link.from}>${link.to}`).join()} map={map} links={here.links} close={() => change({ links: undefined })} />
				: <PartNote key={id} map={map} node={node} record={states.get(id)!} chooseLinks={(links) => change({ links })} takeBlank={quiz ? () => show("blank") : undefined} />;
	return <Panes view="map" main={main} margin={margin} />;
}
