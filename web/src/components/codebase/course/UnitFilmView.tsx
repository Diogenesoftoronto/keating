import { useMemo, useState } from "react";
import type { CourseUnit, TourStop } from "../../../../../shared/codebase/index.js";
import { filmOf } from "../../../keating/codebase/film";
import { unitFilm } from "../../../keating/codebase/films";
import { CodeExplainerPlayer } from "../../code-explainer/CodeExplainerPlayer";
import { useDesk } from "../desk";

/** The film itself. It comes with the compiler, so it loads when someone asks to watch. */
export default function UnitFilmView({ unit }: { unit: CourseUnit }) {
	const { tour, navigator: { index }, open, watched } = useDesk();
	const [shown, setShown] = useState<TourStop>();
	const spec = useMemo(() => filmOf({ title: unit.title, from: { stops: unit.film ?? [] } }, tour, index)?.spec, [tour, unit, index]);
	if (!spec) return <p className="cb-problem">None of this code could be filmed. The lessons show all of it.</p>;
	const last = spec.scenes.at(-1)?.id;
	return <>
		<CodeExplainerPlayer spec={spec} onChapter={({ id }) => {
			if (id === last) watched?.(unitFilm(unit.id));
			setShown(tour.stops.find((stop) => stop.id === id));
		}} />
		<p className="cb-faint">{shown ? <>On screen: <button type="button" className="cb-link" onClick={() => open({ path: shown.path, startLine: shown.startLine, endLine: shown.endLine })}>{shown.path}:{shown.startLine}</button>. </> : null}Keating made this film from the code itself. Watching it is a start: the lessons ask you to use what it showed.</p>
	</>;
}
