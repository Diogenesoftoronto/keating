import { useCallback, useEffect, useRef, useState } from "react";
import type { AskedFilm } from "../../../keating/codebase/films";
import { deleteFilm, loadFilms, saveFilm } from "../../../keating/codebase/store";

const NONE: readonly AskedFilm[] = [];

/** The films somebody asked the tutor for. They stay on this device. One the browser refuses to keep lasts until the page closes, and `isKept` says so. */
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
	/** Films this device would not take yet. Each new one brings them along. */
	const unsaved = useRef<{ key: string; film: AskedFilm }[]>([]);
	const [isKept, setIsKept] = useState(true);
	const keep = useCallback((film: AskedFilm) => {
		change((films) => [film, ...films]);
		unsaved.current.push({ key, film });
		void Promise.all([...unsaved.current].map(async (entry) => {
			await saveFilm(entry.key, entry.film);
			unsaved.current = unsaved.current.filter((other) => other !== entry);
		})).catch(() => undefined).then(() => setIsKept(!unsaved.current.length));
	}, [key, change]);
	// One that could not be deleted would be back with the next visit, so it stays on the shelf.
	const remove = useCallback((id: string) => {
		unsaved.current = unsaved.current.filter(({ film }) => film.id !== id);
		void deleteFilm(key, id).then(() => { change((films) => films.filter((film) => film.id !== id)); setIsKept(!unsaved.current.length); }).catch(() => undefined);
	}, [key, change]);
	const isReady = shelf?.key === key;
	return { films: isReady ? shelf.films : NONE, isReady, isKept, keep, remove };
}
