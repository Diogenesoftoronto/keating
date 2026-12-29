import { useMemo, useState } from "react";
import { filmOfChange } from "../../keating/codebase/film";
import { codebaseMap } from "../../keating/codebase/map";
import { CodeExplainerPlayer } from "../code-explainer/CodeExplainerPlayer";
import type { ChangeFilmProps } from "./ChangeFilm";
import { useDesk } from "./desk";
import { plural } from "./labels";

/** The film itself. It comes with the compiler, so it loads when someone asks to watch. */
export default function ChangeFilmView({ walkthrough, changed, opening, position, onStep }: Omit<ChangeFilmProps, "leave">) {
	const { navigator: { index } } = useDesk();
	const [startAt] = useState(position ? walkthrough.steps[position]?.id : undefined);
	const film = useMemo(() => filmOfChange(walkthrough, { atlas: codebaseMap(index).atlas, changed, opening }), [walkthrough, changed, opening, index]);
	if (!film) return <p className="cb-problem">None of the steps has lines that could be filmed. Walk through them instead.</p>;
	const all = walkthrough.steps.length;
	return <>
		<CodeExplainerPlayer spec={film.spec} startAt={startAt} onChapter={({ id }) => {
			const next = walkthrough.steps.findIndex((step) => step.id === id);
			if (next >= 0) onStep(next);
		}} />
		<p className="cb-faint">{film.steps < all && `It shows ${film.steps} of the ${plural(all, "step")}. `}Keating made this film from the code itself. The note beside it follows along, and its questions show what stayed with you.</p>
	</>;
}
