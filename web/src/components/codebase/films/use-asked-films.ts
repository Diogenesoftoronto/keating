import { useCallback, useEffect, useState } from "react";
import type { AskedFilm } from "../../../keating/codebase/films";
import { deleteFilm, loadFilms, saveFilm } from "../../../keating/codebase/store";

const NONE: readonly AskedFilm[] = [];

/** The films somebody asked the tutor for. They stay on this device; a browser that refuses to keep them has them until the page closes. */
export function useAskedFilms(key: string) {
	const [shelf, setShelf] = useState<{ key: string; films: readonly AskedFilm[] }>();
	useEffect(() => {
		let isCurrent = true;
		const settle = (saved: readonly AskedFilm[]) => {
			// One made while the others were being read stays.
			if (isCurrent) setShelf((known) => ({ key, films: [...(known?.key === key ? known.films : []), ...saved.filter((film) => known?.key !== key || !known.films.some(({ id }) => id === film.id))] }));
		};
		loadFilms(key).then(settle, () => settle([]));
		return () => { isCurrent = false; };
	}, [key]);
	const change = useCallback((next: (films: readonly AskedFilm[]) => readonly AskedFilm[]) => setShelf((known) => ({ key, films: next(known?.key === key ? known.films : NONE) })), [key]);
	const keep = useCallback((film: AskedFilm) => {
		change((films) => [film, ...films]);
		void saveFilm(key, film).catch(() => undefined);
	}, [key, change]);
	const remove = useCallback((id: string) => {
		change((films) => films.filter((film) => film.id !== id));
		void deleteFilm(key, id).catch(() => undefined);
	}, [key, change]);
	const isReady = shelf?.key === key;
	return { films: isReady ? shelf.films : NONE, isReady, keep, remove };
}
