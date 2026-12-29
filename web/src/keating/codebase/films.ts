import type { ChangeStep, ChangeWalkthrough, CodebaseCourse, CodebaseIndex, CodebaseQuestion, CodebaseTour, EntryPointKind, QuestionBank, TourEdge, TourStop } from "../../../../shared/codebase/index.js";
import type { CodeLocation } from "./navigate";

/**
 * The films of a repository: one of the whole of it, one for every unit of its
 * course, one for every update, and those the learner asked the tutor for. A film
 * is places in the code and the words said there. Its pictures are made from them
 * each time it is watched.
 */

/** A place an asked-for film goes to, with its lines as they were, so that the film still plays when the code has moved on. */
export interface FilmPlace extends CodeLocation {
	id: string;
	title: string;
	/** What the narrator says there. */
	why: string;
	code: string;
	/** What its code defines, the largest first. */
	symbols: string[];
	/** Which of the other places its code leads to. */
	next: TourEdge[];
}

/** A film the learner asked for. */
export interface AskedFilm {
	id: string;
	title: string;
	madeAt: number;
	/** The commit its lines are from. */
	sha: string;
	/** Said over the title. */
	opening?: string;
	places: FilmPlace[];
	/** What it ends on. The answer is never in the film. */
	check?: { question: string; answer?: string };
}

/** Characters the narrator gets at one place: about forty seconds. */
export const MOST_SAID = 600;

export interface ShelvedFilm {
	/** As an address names it. */
	id: string;
	title: string;
	/** What it shows, in a line. */
	about: string;
	/** Where it goes, in order. */
	places: Array<CodeLocation & { title: string }>;
	/** What it is made from. */
	from: { stops: readonly string[] } | { walkthrough: ChangeWalkthrough } | { asked: AskedFilm };
}

export interface FilmShelf {
	/** Newest first. */
	asked: ShelvedFilm[];
	/** Absent when the tour has nothing to show. */
	whole?: ShelvedFilm;
	units: ShelvedFilm[];
	/** Newest first. */
	updates: ShelvedFilm[];
}

/** Places in the film of a whole repository. More would leave no time to say something about each. */
const WHOLE = 6;
/** Below this the parts of a course say little more than the tour does. */
const FEW_UNITS = 3;
/** One place is a lesson, not a film. */
const FEW_PLACES = 2;

const placeOf = ({ title, path, startLine, endLine }: TourStop) => ({ title, path, startLine, endLine });
const placeOfStep = ({ title, after, before, excerpts }: ChangeStep) => {
	const cited = after && excerpts.after ? after : excerpts.before ? before : null;
	return cited ? [{ title, path: cited.path, startLine: cited.startLine, endLine: cited.endLine }] : [];
};
const fileNames = (places: readonly CodeLocation[]) => [...new Set(places.map(({ path }) => path.slice(path.lastIndexOf("/") + 1)))];
/** "`cli.ts`, `load.ts` and 3 more files". */
function throughFiles(places: readonly CodeLocation[]): string {
	const names = fileNames(places);
	const shown = names.slice(0, names.length > 3 ? 2 : 3).map((name) => `\`${name}\``);
	const more = names.length - shown.length;
	return new Intl.ListFormat("en", { type: "conjunction" }).format([...shown, ...(more ? [`${more} more files`] : [])]);
}

export interface ShelfParts {
	/** What the repository is called. */
	name: string;
	tour: CodebaseTour;
	/** Absent until it has been made, and for a repository too small for one. */
	course?: CodebaseCourse;
	updates: readonly ChangeWalkthrough[];
	asked: readonly AskedFilm[];
}

export const WHOLE_FILM = "whole";
/** The film of a unit is called this wherever it is shown, so that watching it in the course counts on the shelf. */
export const unitFilm = (unitId: string) => `unit:${unitId}`;

export function shelfOf({ name, tour, course, updates, asked }: ShelfParts): FilmShelf {
	const units = (course?.units ?? []).flatMap((unit): ShelvedFilm[] => {
		const stops = (unit.film ?? []).flatMap((id) => tour.stops.find((stop) => stop.id === id) ?? []);
		const places = stops.map(placeOf);
		return stops.length >= FEW_PLACES ? [{ id: unitFilm(unit.id), title: unit.title, about: `Through ${throughFiles(places)}`, places, from: { stops: stops.map(({ id }) => id) } }] : [];
	});
	// The first place of every part shows more of a repository than the first places of its tour.
	const parts = new Set((course?.units ?? []).flatMap(({ film }) => film?.[0] ?? []));
	const inParts = parts.size >= FEW_UNITS;
	const whole = tour.stops.filter(({ id }) => !inParts || parts.has(id)).slice(0, WHOLE);
	return {
		asked: [...asked].sort((a, b) => b.madeAt - a.madeAt).map((film) => ({ id: film.id, title: film.title, about: `Through ${throughFiles(film.places)}`, places: film.places, from: { asked: film } })),
		...(whole.length ? { whole: { id: WHOLE_FILM, title: `How ${name} works`, about: inParts ? "One place from each part of it" : `Through ${throughFiles(whole)}`, places: whole.map(placeOf), from: { stops: whole.map(({ id }) => id) } } } : {}),
		units,
		updates: updates.flatMap((walkthrough): ShelvedFilm[] => {
			const places = walkthrough.steps.flatMap(placeOfStep);
			return places.length ? [{ id: `change:${walkthrough.to.slice(0, 12)}`, title: walkthrough.title, about: walkthrough.summary, places, from: { walkthrough } }] : [];
		}),
	};
}

export const onShelf = ({ asked, whole, units, updates }: FilmShelf): ShelvedFilm[] => [...(whole ? [whole] : []), ...units, ...updates, ...asked];

/** Questions the code of a film settles: those about its very lines, or about its files when there are none. */
export function questionsAfter(bank: QuestionBank, places: readonly CodeLocation[]): CodebaseQuestion[] {
	const about = (isSettledBy: (place: CodeLocation, cited: CodeLocation) => boolean) =>
		bank.questions.filter(({ citations }) => citations.some((cited) => places.some((place) => place.path === cited.path && isSettledBy(place, cited))));
	const closest = about((place, cited) => cited.startLine <= place.endLine && cited.endLine >= place.startLine);
	return closest.length ? closest : about(() => true);
}

const RUNS: readonly EntryPointKind[] = ["bin", "main-function", "script"];

/** Things worth a film in most repositories, named after what this one has. */
export function filmIdeas({ files, entryPoints, repo }: CodebaseIndex): string[] {
	const [start] = entryPoints;
	const [busiest] = files.filter((file, position) => file.category === "source" && position !== start?.file).sort((a, b) => b.rank - a.rank);
	return [
		...(start ? [RUNS.includes(start.kind) ? `What happens when \`${files[start.file]!.path}\` runs` : `What happens inside when another program uses ${repo.name}`] : []),
		...(busiest ? [`Why so much depends on \`${busiest.path}\``] : []),
		"Where to start when you want to change something",
	];
}
