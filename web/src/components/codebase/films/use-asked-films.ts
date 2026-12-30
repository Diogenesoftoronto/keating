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
	/** The one that was to be deleted last and could not be. */
	stuck: string | null;
}

const emptyOf = (key: string): Asked => ({ key, films: [], isReady: false, loose: new Map(), stuck: null });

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
		const settle = (isKept: boolean) => change(({ films, loose }) => { const now = new Map(loose); if (isKept) now.delete(film.id); else if (films.some(({ id }) => id === film.id)) now.set(film.id, (now.get(film.id) ?? 0) + 1); return { loose: now }; });
		void saveFilm(key, film).then(() => settle(true), () => settle(false));
	}, [key, change]);
	const { films, loose } = shelf;
	/** Each new one brings along those that this device would not take yet. */
	const keep = useCallback((film: AskedFilm) => {
		change((known) => ({ films: [film, ...known.films] }));
		for (const one of [film, ...films.filter(({ id }) => loose.has(id))]) store(one);
	}, [change, store, films, loose]);
	const remove = useCallback((id: string) => {
		change(() => ({ stuck: null }));
		const drop = () => change((known) => { const now = new Map(known.loose); now.delete(id); return { films: known.films.filter((film) => film.id !== id), loose: now }; });
		// One that is kept and could not be deleted would be back with the next visit, so it stays on the shelf, which says so.
		if (loose.has(id)) drop();
		void deleteFilm(key, id).then(drop, () => change(({ films }) => ({ stuck: films.some((film) => film.id === id) ? id : null })));
	}, [key, change, loose]);
	return { films, isReady: shelf.isReady, loose, stuck: shelf.stuck, keep, store, remove };
}
