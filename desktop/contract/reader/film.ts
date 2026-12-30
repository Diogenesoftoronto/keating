/** The films about a codebase: the shelf of the web app (`films/Shelf.tsx` there), and any of them as a picture that moves. */
import type { CodeExplainerSpec } from "@keating/learner-contracts";
import { explainerChapters, type ExplainerChapter } from "../../../shared/code-explainer/chapters.js";
import { openingSheets, SHEET } from "../../../shared/code-explainer/sheets.js";
import { planTiming } from "../../../shared/code-explainer/timing.js";
import type { CodebaseCourse } from "../../../shared/codebase/index.js";
import { filmIdeas, onShelf, questionsAfter, shelfOf, type AskedFilm, type ShelvedFilm } from "../../../web/src/keating/codebase/films.js";
import { placeNow } from "../../../web/src/keating/codebase/moved.js";
import type { CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { splitSource } from "../../../web/src/keating/codebase/text.js";
import { plural } from "../../../web/src/components/codebase/labels.js";
import { codeAt, plain, spans } from "./blocks.js";
import type { Study } from "./desk.js";
import { pictureOf } from "./picture.js";
import { deleteFilm, loadFilms, saveFilm } from "./shelf.js";

/** Films that were asked for and that the disk did not take. They last as long as the reader. */
const loose = new Map<string, Map<string, AskedFilm>>();
const looseOf = (key: string) => loose.get(key) ?? new Map<string, AskedFilm>();

/** Forget even films that could not be saved, when the learner removes all their work here. */
export function forgetUnsaved(key: string): void {
	loose.delete(key);
}

/** Puts a film away. One that the disk refuses stays here, and the shelf says so. */
export async function keep(key: string, film: AskedFilm): Promise<void> {
	try {
		await saveFilm(key, film);
		loose.get(key)?.delete(film.id);
	} catch {
		loose.set(key, looseOf(key).set(film.id, film));
	}
}

export async function askedOf(key: string): Promise<AskedFilm[]> {
	const kept = await loadFilms(key).catch(() => []);
	return [...[...looseOf(key).values()].filter(({ id }) => !kept.some((film) => film.id === id)), ...kept];
}

/** The course when it is there already. It takes a while for a large repository, and the shelf can say so. */
async function courseOf(study: Study, wait: boolean): Promise<CodebaseCourse | undefined> {
	const making = study.course().catch(() => undefined);
	return wait ? making : Promise.race([making, new Promise<undefined>((settle) => { setTimeout(() => settle(undefined), 30); })]);
}

const shelved = async (study: Study, course: CodebaseCourse | undefined) => {
	const { key, repo, documents: { tour, updates } } = study.codebase;
	return shelfOf({ name: repo.name, tour, ...(course ? { course } : {}), updates, asked: await askedOf(key) });
};

/** What a film looks like before it plays. */
const poster = (spec: CodeExplainerSpec) => openingSheets(spec).map(({ path, marks }) => ({ name: path.slice(path.lastIndexOf("/") + 1), marks }));

/** Every film there is about this repository. It is partial while the course is being made; `wait` makes it. */
export async function films(study: Study, progress: CodebaseProgress | undefined, wait: boolean) {
	const { filmOf } = await import("../../../web/src/keating/codebase/film.js");
	const { codebase: { key, documents: { tour } }, navigator: { index } } = study;
	const course = await courseOf(study, wait);
	const shelf = await shelved(study, course);
	const here = looseOf(key);
	const card = (film: ShelvedFilm) => {
		const made = filmOf(film, tour, index);
		return {
			id: film.id, title: spans(film.title), about: spans(film.about), through: film.places.map(({ title }) => spans(title)), seconds: made?.seconds ?? null,
			watched: progress?.films?.[film.id] !== undefined, sheets: made ? poster(made.spec) : [],
		};
	};
	const count = here.size;
	return {
		sheet: { width: SHEET.width, height: SHEET.width }, whole: shelf.whole ? card(shelf.whole) : null,
		rows: [
			{ title: "You asked for", note: count ? `This computer could not keep ${count === shelf.asked.length ? (count === 1 ? "it" : "them") : `${count} of them`}. ${count === 1 ? "It is" : "They are"} gone once you close Keating.` : "", films: shelf.asked.map(card) },
			{ title: "What changed", note: "One for each time you brought your copy up to date.", films: shelf.updates.map(card) },
			{ title: "One for each part of the course", note: "", films: shelf.units.map(card) },
		].filter(({ films: some }) => some.length > 0),
		ideas: filmIdeas(index).map((idea) => ({ md: spans(idea), text: idea.replaceAll("`", "") })), isPartial: course === undefined && !wait,
	};
}

/** The code of a film that is not made anew from the code of today, by its chapters, and the commit it shows. */
function pastOf({ from }: ShelvedFilm): { sha: string; code(id: string): string | undefined } | undefined {
	if ("asked" in from) return { sha: from.asked.sha, code: (id) => from.asked.places.find((place) => place.id === id)?.code };
	return "walkthrough" in from ? { sha: from.walkthrough.to, code: (id) => from.walkthrough.steps.find((step) => step.id === id)?.excerpts.after } : undefined;
}

/** Where the lines of a chapter are now, as an address, or nothing when they are gone or were never there to open. */
async function besideOf({ navigator, texts }: Study, { id, path, startLine, endLine, revision }: ExplainerChapter, past: ReturnType<typeof pastOf>): Promise<string | null> {
	if (!path || revision || !navigator.file(path)) return null;
	const place = { path, startLine: startLine!, endLine: endLine! };
	if (!past) return codeAt(place);
	const code = past.code(id) ?? "";
	const now = await placeNow(texts, { ...place, endLine: place.startLine + splitSource(code).length - 1, code }).catch(() => null);
	return codeAt(now?.startLine ? { ...place, ...now } : { path });
}

/** A spec as an app plays it: its picture, its chapters and its words. */
export function played(spec: CodeExplainerSpec, isDark: boolean) {
	const timing = planTiming(spec);
	const chapters = explainerChapters(spec, timing).map(({ id, title, narration, start, path, startLine, endLine, revision }, index) => ({
		id, title: spans(title), says: spans(narration), start, settled: Math.max(0, timing.scenes[index]!.voStart - 0.04),
		where: path ? `${path}, ${startLine === endLine ? `line ${startLine}` : `lines ${startLine} to ${endLine}`}${revision ? ", before the change" : ""}` : "",
		place: path ? { path, startLine: startLine!, endLine: endLine! } : null,
	}));
	return { title: spec.title, chapters, sheets: poster(spec), picture: pictureOf({ ...spec, theme: isDark ? "terminal" : "paper" }, timing) };
}

/** One film, ready to play, or null when it is not here. */
export async function film(study: Study, id: string, isDark: boolean) {
	const { codebase: { key, repo, documents: { tour, questions } }, navigator: { index } } = study;
	const found = onShelf(await shelved(study, id.startsWith("unit:") || id === "whole" ? await courseOf(study, true) : undefined)).find((one) => one.id === id);
	if (!found) return null;
	const { filmOf } = await import("../../../web/src/keating/codebase/film.js");
	const asked = "asked" in found.from ? found.from.asked : undefined;
	const past = pastOf(found);
	const isOlder = past !== undefined && past.sha !== repo.sha;
	const made = filmOf(found, tour, index);
	const title = found.title.replaceAll("`", "");
	const beside = made ? await Promise.all(explainerChapters(made.spec, planTiming(made.spec)).map((chapter) => besideOf(study, chapter, isOlder ? past : undefined))) : [];
	return {
		id, title: spans(found.title), name: title, isLoose: looseOf(key).has(id), canDelete: asked !== undefined,
		older: isOlder ? `This film shows commit \`${past.sha.slice(0, 7)}\`. The code has moved on since, so what you open beside it can differ.` : "",
		check: asked?.check?.answer ? { question: spans(asked.check.question), answer: spans(asked.check.answer) } : null,
		about: questionsAfter(questions, found.places).map((question) => question.id), beside,
		talk: `I am watching the film “${title}”. Ask me one question about it, and wait for my answer.`,
		says: plain(`Keating made this film from the code itself, through ${plural(found.places.length, "place")}. Watching it is a start: only an answer of your own shows what stayed with you.`),
		film: made ? played(made.spec, isDark) : null,
	};
}

/** Tries once more to keep a film that the disk refused. */
export async function again(key: string, id: string): Promise<{ isKept: boolean }> {
	const film = looseOf(key).get(id);
	if (film) await keep(key, film);
	return { isKept: !looseOf(key).has(id) };
}

/** Deletes a film that was asked for. The others would only come back. */
export async function remove(key: string, id: string): Promise<void> {
	await deleteFilm(key, id);
	loose.get(key)?.delete(id);
}
