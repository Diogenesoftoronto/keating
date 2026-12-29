import { useMemo, type CSSProperties } from "react";
import type { CodeExplainerSpec } from "@keating/learner-contracts";
import { openingSheets, SHEET } from "../../../../../shared/code-explainer/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
/** The same for someone who hears it. */
export const spokenClock = (seconds: number) => [Math.floor(seconds / 60), Math.floor(seconds % 60)].flatMap((count, at) => count ? [`${count} ${at ? "second" : "minute"}${count === 1 ? "" : "s"}`] : []).join(" ");

/** A film before it plays: the files it opens with, as its title card shows them. */
export function Poster({ spec, seconds, watched }: { spec?: CodeExplainerSpec; seconds?: number; watched?: boolean }) {
	const sheets = useMemo(() => spec ? openingSheets(spec) : [], [spec]);
	return <span className="cf-poster" aria-hidden="true">
		{sheets.map(({ path, marks }, index) => <span className="cf-sheet" key={path} style={{ "--above": index, "--below": sheets.length - 1 - index } as CSSProperties}>
			<b>{path.slice(path.lastIndexOf("/") + 1)}</b>
			<svg viewBox={`-20 -14 ${SHEET.width} ${SHEET.width}`} preserveAspectRatio="xMinYMin slice">{marks.map(({ colour, d }) => <path key={colour} fill={colour} d={d} />)}</svg>
		</span>)}
		<span className="cf-length"><KeatingGlyph name="play" size={12} />{seconds !== undefined && clock(seconds)}</span>
		{watched && <span className="cf-watched"><KeatingGlyph name="check" size={11} />Watched</span>}
	</span>;
}
