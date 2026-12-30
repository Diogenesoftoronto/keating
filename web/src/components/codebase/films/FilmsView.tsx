import { useMemo } from "react";
import type { CodebaseCourse } from "../../../../../shared/codebase/index.js";
import { Button, EmptyState, Loading } from "../../../design-system/kit";
import { onShelf, shelfOf } from "../../../keating/codebase/films";
import type { SavedCodebase } from "../../../keating/codebase/store";
import type { CourseState } from "../course/use-course";
import { useDesk } from "../desk";
import { FilmPage, type FilmPageProps } from "./FilmPage";
import { Shelf } from "./Shelf";
import type { useAskedFilms } from "./use-asked-films";
import "./films.css";

export interface FilmsViewProps extends Pick<FilmPageProps, "follow"> {
	codebase: SavedCodebase;
	course: CodebaseCourse | undefined;
	courseStatus: CourseState["status"];
	asked: ReturnType<typeof useAskedFilms>;
	/** The film that is open. */
	at?: string;
	/** Opens the shelf again. */
	leave(): void;
}

/** The films of a repository: all of them, or the one that is open. */
export default function FilmsView({ codebase, course, courseStatus, asked, at, leave, follow }: FilmsViewProps) {
	const { tour } = useDesk();
	const { name } = codebase.repo;
	const { updates } = codebase.documents;
	const shelf = useMemo(() => shelfOf({ name, tour, course, updates, asked: asked.films }), [name, tour, course, updates, asked.films]);
	const all = onShelf(shelf);
	const isMaking = courseStatus === "making";
	if (at === undefined) {
		if (!all.length && !isMaking && asked.isReady) return <EmptyState heading="No films here yet" glyph="video">Keating found too little code in this repository to make one by itself. Ask for one about anything you like.</EmptyState>;
		return <Shelf shelf={shelf} loose={asked.loose.size} stuck={asked.stuck} waiting={isMaking && <Loading label="Looking for the parts of the course" />} />;
	}
	const film = all.find(({ id }) => id === at);
	const own = film && "asked" in film.from ? film.from.asked : undefined;
	const tries = asked.loose.get(at);
	if (film) return <FilmPage key={at} film={film} leave={leave} follow={follow} remove={own ? () => { leave(); asked.remove(at); } : undefined}
		loose={own && tries ? { tries, retry: () => asked.store(own) } : undefined} />;
	// A film of a unit has to wait for the course, and one that was asked for until this device has been searched.
	if (at.startsWith("unit:") ? isMaking : !asked.isReady) return <Loading label="Getting the film" />;
	return <EmptyState heading="That film is not here" glyph="video" actions={<Button variant="primary" onClick={leave}>See the others</Button>}>It was deleted, made on another device, or belongs to an earlier version of this code.</EmptyState>;
}
