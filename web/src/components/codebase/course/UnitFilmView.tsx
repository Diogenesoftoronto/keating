import { useMemo, useState } from "react";
import type { CourseUnit, TourStop } from "../../../../../shared/codebase/index.js";
import { outlineToSpec, tourOutline } from "../../../../../shared/code-explainer/index.js";
import { codebaseMap } from "../../../keating/codebase/map";
import { CodeExplainerPlayer } from "../../code-explainer/CodeExplainerPlayer";
import { withoutCodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";

/** The film itself. It comes with the compiler, so it loads when someone asks to watch. */
export default function UnitFilmView({ unit }: { unit: CourseUnit }) {
	const { tour, navigator: { index }, open } = useDesk();
	const [shown, setShown] = useState<TourStop>();
	const spec = useMemo(() => {
		const made = tourOutline(tour, { stops: unit.film, title: withoutCodeSpans(unit.title), atlas: codebaseMap(index).atlas });
		return made ? outlineToSpec(made.outline, made.files) : undefined;
	}, [tour, unit, index]);
	if (!spec) return <p className="cb-problem">None of this code could be filmed. The lessons show all of it.</p>;
	return <>
		<CodeExplainerPlayer spec={spec} onChapter={({ id }) => setShown(tour.stops.find((stop) => stop.id === id))} />
		<p className="cb-faint">{shown ? <>On screen: <button type="button" className="cb-link" onClick={() => open({ path: shown.path, startLine: shown.startLine, endLine: shown.endLine })}>{shown.path}:{shown.startLine}</button>. </> : null}Keating made this film from the code itself. Watching it is a start: the lessons ask you to use what it showed.</p>
	</>;
}
