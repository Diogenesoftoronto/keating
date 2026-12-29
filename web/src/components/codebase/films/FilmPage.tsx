import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "../../../design-system/kit";
import { filmOf } from "../../../keating/codebase/film";
import { questionsAfter, type ShelvedFilm } from "../../../keating/codebase/films";
import { CodeExplainerPlayer, type FilmChapter } from "../../code-explainer/CodeExplainerPlayer";
import { CodeSpans, withoutCodeSpans } from "../../lesson/CodeSpans";
import { useDesk, useSight } from "../desk";
import { plural } from "../labels";

export interface FilmPageProps {
	film: ShelvedFilm;
	leave(): void;
	/** Absent for a film that is made from the repository, which would only come back. */
	remove?(): void;
	/** The film came to other lines while the code is open beside it. Absent when it is not. */
	follow?(place: { path: string; startLine: number; endLine: number }): void;
}

/** One film, with the code it is about a click away, and questions for afterwards. */
export function FilmPage({ film, leave, remove, follow }: FilmPageProps) {
	const { tour, questions, navigator, open, practise, ask, watched } = useDesk();
	const { index } = navigator;
	const page = useRef<HTMLElement>(null);
	const made = useMemo(() => filmOf(film, tour, index), [film, tour, index]);
	const [chapter, setChapter] = useState<FilmChapter>();
	const about = useMemo(() => questionsAfter(questions, film.places).map(({ id }) => id), [questions, film]);
	const asked = "asked" in film.from ? film.from.asked : undefined;
	const isOlder = asked !== undefined && asked.sha !== index.repo.sha;
	const place = chapter?.path && !chapter.revision && navigator.file(chapter.path) ? { path: chapter.path, startLine: chapter.startLine!, endLine: chapter.endLine! } : undefined;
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
		if (next.path && !next.revision) follower.current?.({ path: next.path, startLine: next.startLine!, endLine: next.endLine! });
	}, [last, watched, film.id]);
	return <section ref={page} tabIndex={-1} className="cb-watch cf-page" aria-label={title}>
		<header className="cb-file"><Button size="sm" glyph="left" onClick={leave}>Films</Button><h2><b><CodeSpans text={film.title} /></b></h2>{remove && <IconButton size="sm" label="Delete this film" glyph="trash" onClick={remove} />}</header>
		<div className="cb-stage">
			{made ? <CodeExplainerPlayer spec={made.spec} onChapter={turn} /> : <p className="cb-problem">None of the code of this film can be shown any more.</p>}
			<div className="cf-under">
				{isOlder && <p className="cb-faint">This film was made at commit <code>{asked.sha.slice(0, 7)}</code>. The code has moved on since, so what you open beside it can differ.</p>}
				<div className="cb-actions">
					{about.length > 0 && <Button variant="primary" glyph="quiz" onClick={() => practise({ only: about })}>Test yourself on this</Button>}
					{place && !follow && <Button variant="outline" glyph="code" onClick={() => open(place)}>Open the code beside it</Button>}
					<Button variant="outline" glyph="message" onClick={() => ask({ text: `I am watching the film “${title}”. Ask me one question about it, and wait for my answer.` })}>Talk it through</Button>
				</div>
				{asked?.check?.answer && <details className="cb-more"><summary>The question at the end, and its answer</summary><p><b><CodeSpans text={asked.check.question} /></b></p><p><CodeSpans text={asked.check.answer} /></p></details>}
				<p className="cb-faint">Keating made this film from the code itself, through {plural(film.places.length, "place")}. Watching it is a start: only an answer of your own shows what stayed with you.</p>
			</div>
		</div>
	</section>;
}
