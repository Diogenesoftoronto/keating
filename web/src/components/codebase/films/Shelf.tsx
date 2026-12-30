import { useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, Chip, Eyebrow, Field, TextInput } from "../../../design-system/kit";
import { filmOf } from "../../../keating/codebase/film";
import { filmIdeas, onShelf, type FilmShelf, type ShelvedFilm } from "../../../keating/codebase/films";
import { CodeSpans, withoutCodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { Poster, spokenClock } from "./Poster";

function Card({ film, made, isLarge }: { film: ShelvedFilm; made: ReturnType<typeof filmOf>; isLarge?: boolean }) {
	const { watch, progress } = useDesk();
	const watched = progress.films?.[film.id] !== undefined;
	const { spec, seconds } = made ?? {};
	return <li className="cf-card" data-large={isLarge || undefined}><button type="button" onClick={() => watch!(film.id)} aria-label={[withoutCodeSpans(film.title), seconds !== undefined && spokenClock(seconds), watched && "watched"].filter(Boolean).join(", ")}>
		<Poster spec={spec} seconds={seconds} watched={watched} />
		<span className="cf-says"><b><CodeSpans text={film.title} /></b><span><CodeSpans text={film.about} /></span>
			{isLarge && <span className="cf-through">{film.places.map(({ title }, at) => <span key={at}><CodeSpans text={title} /></span>)}</span>}</span>
	</button></li>;
}

/** Asks the tutor for a film about something, in the learner's own words or in words they can change. */
function Ask() {
	const { ask, navigator: { index } } = useDesk();
	const [about, setAbout] = useState("");
	const field = useRef<HTMLFormElement>(null);
	const ideas = useMemo(() => filmIdeas(index), [index]);
	const send = (event: FormEvent) => {
		event.preventDefault();
		if (!about.trim()) return;
		ask({ text: `Make a short film for me: ${about.trim()}` });
		setAbout("");
	};
	return <form className="cf-ask" ref={field} onSubmit={send}>
		<Field label="Ask for a film of your own"><TextInput value={about} maxLength={300} placeholder="What should it explain?" onChange={(event) => setAbout(event.currentTarget.value)} /></Field>
		<Button type="submit" variant="primary" glyph="play" disabled={!about.trim()}>Make it</Button>
		<div className="cf-ideas" role="group" aria-label="Ideas">{ideas.map((idea) => <Chip as="button" key={idea} onClick={() => { setAbout(withoutCodeSpans(idea)); field.current?.querySelector("input")?.focus(); }}><CodeSpans text={idea} /></Chip>)}</div>
	</form>;
}

/** Every film there is about this repository, and the way to ask for another. */
export function Shelf({ shelf, loose, stuck, waiting }: { shelf: FilmShelf; /** How many of those the learner asked for the browser refused to keep. */ loose: number; /** The one that could not be deleted. */ stuck: string | null; waiting?: ReactNode }) {
	const { tour, navigator: { index } } = useDesk();
	const { asked, whole, units, updates } = shelf;
	const still = asked.find(({ id }) => id === stuck);
	const made = useMemo(() => new Map(onShelf(shelf).map((film) => [film.id, filmOf(film, tour, index)])), [shelf, tour, index]);
	const row = (title: string, films: readonly ShelvedFilm[], note?: string) => films.length > 0 && <section aria-label={title}>
		<h3>{title}</h3>{note && <p className="cb-faint">{note}</p>}
		<ul className="cf-films">{films.map((film) => <Card key={film.id} film={film} made={made.get(film.id)} />)}</ul>
	</section>;
	return <div className="cf-shelf">
		{still && <p role="alert" className="cb-unkept"><b>“<CodeSpans text={still.title} />” is still here.</b> This browser could not delete it. Open it and try again.</p>}
		<header><Eyebrow>Films</Eyebrow><h2 tabIndex={-1}>Watch how this code works</h2>
			<p>Short films that walk through the code itself, a place at a time. Each has captions and chapters, and any line in it opens in the file.</p></header>
		{whole && <ul className="cf-films"><Card film={whole} made={made.get(whole.id)} isLarge /></ul>}
		<Ask />
		{row("You asked for", asked, loose ? `This browser could not keep ${loose === asked.length ? (loose === 1 ? "it" : "them") : `${loose} of them`}. ${loose === 1 ? "It is" : "They are"} gone once you close or reload this page.` : undefined)}
		{row("What changed", updates, "One for each time you brought your copy up to date.")}
		{row("One for each part of the course", units)}
		{waiting}
	</div>;
}
