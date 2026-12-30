import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "../../../design-system/kit";
import { filmOf } from "../../../keating/codebase/film";
import { questionsAfter, type ShelvedFilm } from "../../../keating/codebase/films";
import { placeNow } from "../../../keating/codebase/moved";
import { splitSource } from "../../../keating/codebase/text";
import { CodeExplainerPlayer, type FilmChapter } from "../../code-explainer/CodeExplainerPlayer";
import { CodeSpans, withoutCodeSpans } from "../../lesson/CodeSpans";
import { useDesk, useSight } from "../desk";
import { plural } from "../labels";

export interface FilmPageProps {
	film: ShelvedFilm;
	leave(): void;
	/** Absent for a film that is made from the repository, which would only come back. */
	remove?(): void;
	/** Set for a film that the browser refused to keep: how often it did, and how to try once more. */
	loose?: { tries: number; retry(): void };
	/** The film came to other lines while the code is open beside it. Absent when it is not. */
	follow?(place: { path: string; startLine: number; endLine: number }): void;
}

/** The commit a film shows, and its code at each place by the id of the chapter, for one that is not made anew from the code of today. */
function pastOf({ from }: ShelvedFilm): { sha: string; code(id: string): string | undefined } | undefined {
	if ("asked" in from) return { sha: from.asked.sha, code: (id) => from.asked.places.find((place) => place.id === id)?.code };
	return "walkthrough" in from ? { sha: from.walkthrough.to, code: (id) => from.walkthrough.steps.find((step) => step.id === id)?.excerpts.after } : undefined;
}

/** One film, with the code it is about a click away, and questions for afterwards. */
export function FilmPage({ film, leave, remove, loose, follow }: FilmPageProps) {
	const { tour, questions, navigator, texts, open, practise, ask, watched } = useDesk();
	const { index } = navigator;
	const page = useRef<HTMLElement>(null);
	const made = useMemo(() => filmOf(film, tour, index), [film, tour, index]);
	const [chapter, setChapter] = useState<FilmChapter>();
	const about = useMemo(() => questionsAfter(questions, film.places).map(({ id }) => id), [questions, film]);
	const asked = "asked" in film.from ? film.from.asked : undefined;
	const past = useMemo(() => pastOf(film), [film]);
	const isOlder = past !== undefined && past.sha !== index.repo.sha;
	/** Shows the code of a chapter where it is now. A film of an earlier commit has lines that can be somewhere else by now, or gone. */
	const beside = useCallback(({ id, path, startLine, endLine }: FilmChapter, show: (place: { path: string; startLine: number; endLine: number }) => void, gone?: (path: string) => void) => {
		const place = { path: path!, startLine: startLine!, endLine: endLine! };
		if (!isOlder) return show(place);
		const code = past!.code(id) ?? "";
		void placeNow(texts, { ...place, endLine: place.startLine + splitSource(code).length - 1, code }).then((now) => now.startLine ? show({ ...place, ...now }) : gone?.(place.path));
	}, [isOlder, past, texts]);
	const isOpenable = chapter?.path && !chapter.revision && navigator.file(chapter.path);
	const title = withoutCodeSpans(film.title);
	useEffect(() => page.current?.focus({ preventScroll: true }), []);
	useSight(
		`They have the film “${title}” open${chapter ? `, at its chapter “${chapter.title}”${chapter.path ? ` [${chapter.path}:${chapter.startLine}-${chapter.endLine}]` : ""}` : " and have not started it"}.`,
		isOlder && "It was made from an earlier commit, so its lines may have moved.",
	);
	const last = made?.spec.scenes.at(-1)?.id;
	const follower = useRef(follow);
	follower.current = follow;
	const turn = useCallback((next: FilmChapter) => {
		setChapter(next);
		if (next.id === last) watched?.(film.id);
		if (next.path && !next.revision && follower.current) beside(next, (place) => follower.current?.(place));
	}, [last, watched, film.id, beside]);
	return <section ref={page} tabIndex={-1} className="cb-watch cf-page" aria-label={title}>
		<header className="cb-file"><Button size="sm" glyph="left" onClick={leave}>Films</Button><h2><b><CodeSpans text={film.title} /></b></h2>{remove && <IconButton size="sm" label="Delete this film" glyph="trash" onClick={remove} />}</header>
		{loose && <div role="alert" className="cb-unkept cf-loose"><p><b>This film is only on this page.</b> This browser has no room left for it, or does not let Keating store anything. {loose.tries > 1 ? "It was tried again just now, and that did not help. " : ""}The film is gone once you close or reload the page.</p><Button size="sm" glyph="refresh" onClick={loose.retry}>Try to keep it</Button></div>}
		<div className="cb-stage">
			{made ? <CodeExplainerPlayer spec={made.spec} onChapter={turn} /> : <p className="cb-problem">None of the code of this film can be shown any more.</p>}
			<div className="cf-under">
				{isOlder && <p className="cb-faint">This film shows commit <code>{past!.sha.slice(0, 7)}</code>. The code has moved on since, so what you open beside it can differ.</p>}
				<div className="cb-actions">
					{about.length > 0 && <Button variant="primary" glyph="quiz" onClick={() => practise({ only: about })}>Test yourself on this</Button>}
					{isOpenable && !follow && <Button variant="outline" glyph="code" onClick={() => beside(chapter!, open, (path) => open({ path }))}>Open the code beside it</Button>}
					<Button variant="outline" glyph="message" onClick={() => ask({ text: `I am watching the film “${title}”. Ask me one question about it, and wait for my answer.` })}>Talk it through</Button>
				</div>
				{asked?.check?.answer && <details className="cb-more"><summary>The question at the end, and its answer</summary><p><b><CodeSpans text={asked.check.question} /></b></p><p><CodeSpans text={asked.check.answer} /></p></details>}
				<p className="cb-faint">Keating made this film from the code itself, through {plural(film.places.length, "place")}. Watching it is a start: only an answer of your own shows what stayed with you.</p>
			</div>
		</div>
	</section>;
}
