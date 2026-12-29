import { useMemo, type CSSProperties } from "react";
import { stepStart, type AtlasNode, type CodebaseStory } from "../../../../../shared/codebase/index.js";
import { Button } from "../../../design-system/kit";
import { chapterAt, streamPath, ticksOf } from "../../../keating/codebase/story";
import { plural } from "../labels";
import { sentence } from "../story/words";
import type { Playhead } from "../use-playhead";
import type { HeatNow } from "./shade";

/** Height the record of a part is drawn in. */
const HEIGHT = 24;
/** Years or months named along it. */
const TICKS = 9;
/** With fewer steps there is no time to move through. */
const FEWEST = 4;

/** The time the map is showing: the record of the part in view, a handle to move along it, and what the shades mean. */
export function Reel({ story, heat: { heat, step, when }, node, most, head }: { story: CodebaseStory; heat: HeatNow; node: AtlasNode; /** Edits to the darkest part. */ most: number; head: Playhead }) {
	const { pulse } = story;
	const { first, steps, span } = heat;
	const length = steps - first;
	const path = useMemo(() => {
		const counts = heat.counts(node.id).slice(first);
		return streamPath({ counts, from: Math.max(0, counts.findIndex(Boolean)) }, Math.max(1, ...counts), HEIGHT);
	}, [heat, node, first]);
	const ticks = useMemo(() => ticksOf(pulse, TICKS).filter(({ place }) => place >= first), [pulse, first]);
	const across = (place: number) => `${((place - first) / length) * 100}%`;
	const from = Math.max(first, step - span + 1);
	const chapter = chapterAt(story, stepStart(pulse, step + 1) - 1);
	return <footer className="ca-reel">
		{length >= FEWEST && <>
			<Button size="sm" glyph={head.playing ? "pause" : "play"} onClick={head.toggle}>{head.playing ? "Pause" : head.at === undefined ? "Watch it change" : "Play on"}</Button>
			<div className="ca-record" style={{ "--ca-steps": length } as CSSProperties}>
				<svg viewBox={`0 0 ${length} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true"><path d={path} /></svg>
				<i className="ca-window" style={{ left: across(from), width: across(first + step + 1 - from) }} />
				<input type="range" min={first} max={steps - 1} value={step} aria-label="The time the map shows" aria-valuetext={when} onChange={(event) => head.set(Number(event.currentTarget.value))} />
				<div aria-hidden="true">{ticks.map((tick) => <span key={tick.place} data-year={tick.year || undefined} style={{ left: across(tick.place) }}>{tick.label}</span>)}</div>
			</div>
		</>}
		<p><b>{sentence.capital(when)}</b>{chapter && <> · chapter {story.eras.indexOf(chapter) + 1}, {chapter.title}</>}</p>
		<ul aria-label="What the shades mean">
			<li title="A quarter of the edits is shown half as dark">no edits<i className="ca-ramp" />{plural(most, "edit")}</li>
			{pulse.filesFrom === undefined && <li><i data-absent="" />not there yet</li>}
		</ul>
	</footer>;
}
