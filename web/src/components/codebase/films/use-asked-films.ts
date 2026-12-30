import { useCallback, useEffect, useState } from "react";
import type { AskedFilm } from "../../../keating/codebase/films";
import { deleteFilm, loadFilms, saveFilm } from "../../../keating/codebase/store";

interface Asked {
	key: string;
	films: readonly AskedFilm[];
	/** This device has been searched for the ones made before. */
	isReady: boolean;
	/** The ones that are only on this page, because the browser refused to keep them, with how often it did. */
	loose: ReadonlyMap<string, number>;
}

const emptyOf = (key: string): Asked => ({ key, films: [], isReady: false, loose: new Map() });

/** The films somebody asked the tutor for. They stay on this device; a browser that refuses to keep them has them until the page closes, which the page then has to say. */
export function useAskedFilms(key: string) {
	const [state, setState] = useState<Asked>(() => emptyOf(key));
	const shelf = state.key === key ? state : emptyOf(key);
	const change = useCallback((next: (known: Asked) => Partial<Asked>) => setState((before) => {
		const known = before.key === key ? before : emptyOf(key);
		return { ...known, ...next(known) };
	}), [key]);
	useEffect(() => {
		let isCurrent = true;
		const settle = (saved: readonly AskedFilm[]) => {
			// One made while the others were being read stays.
			if (isCurrent) change(({ films }) => ({ isReady: true, films: [...films, ...saved.filter(({ id }) => !films.some((film) => film.id === id))] }));
		};
		loadFilms(key).then(settle, () => settle([]));
		return () => { isCurrent = false; };
	}, [key, change]);
	/** Puts a film away on this device, or notes that it is only here. */
	const store = useCallback((film: AskedFilm) => {
		const settle = (isKept: boolean) => change(({ loose }) => { const now = new Map(loose); if (isKept) now.delete(film.id); else now.set(film.id, (now.get(film.id) ?? 0) + 1); return { loose: now }; });
		void saveFilm(key, film).then(() => settle(true), () => settle(false));
	}, [key, change]);
	const keep = useCallback((film: AskedFilm) => {
		change(({ films }) => ({ films: [film, ...films] }));
		store(film);
	}, [change, store]);
	const remove = useCallback((id: string) => {
		change(({ films }) => ({ films: films.filter((film) => film.id !== id) }));
		void deleteFilm(key, id).catch(() => undefined);
	}, [key, change]);
	return { films: shelf.films, isReady: shelf.isReady, loose: shelf.loose, keep, store, remove };
}
