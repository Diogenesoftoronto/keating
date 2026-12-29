import { useMemo } from "react";
import { validateCodeExplainerSpec, type CodeExplainerSpec } from "@keating/learner-contracts";
import FilmView from "./FilmView";

function read(source: string): CodeExplainerSpec | null {
	try {
		const value: unknown = JSON.parse(source);
		return validateCodeExplainerSpec(value) ? value : null;
	} catch {
		return null;
	}
}

/** Whoever wrote the film down, and however long ago, it is checked again before it plays. */
export default function StoredFilm({ source }: { source: string }) {
	const spec = useMemo(() => read(source), [source]);
	return spec ? <FilmView spec={spec} /> : <p className="cx-notice" role="alert">This film cannot be played. Its data is damaged, or it was made by another version of Keating.</p>;
}
