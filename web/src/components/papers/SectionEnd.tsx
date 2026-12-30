import { useEffect, useMemo, useRef, useState } from "react";
import { sectionWords } from "../../../../shared/papers/index.js";
import { MARKS, withMark, withPassage, withRead } from "../../keating/papers/progress";
import { quoteFrom, sectionName } from "../../keating/papers/reading";
import { playCue } from "../../keating/sound/cue";
import { Button } from "../../design-system/kit";
import { usePaperDesk, plural } from "./desk";

/** An end that flies past is not one that was reached by reading. */
const DWELL_MS = 1500;
/** Words a minute that nobody outruns and still follows. Whoever reaches the end of a section sooner skipped some of it. */
const FASTEST = 900;

/** Tells when the end of a section has been on screen for a moment, and there was time to read that section. */
function useReached(words: number, known: boolean, reached: () => void) {
	const { pace } = usePaperDesk();
	const end = useRef<HTMLDivElement>(null);
	const latest = useRef(reached);
	latest.current = reached;
	useEffect(() => {
		if (known) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const missing = () => words / FASTEST * 60_000 - (performance.now() - pace.since);
		const wait = () => {
			timer = setTimeout(() => {
				// Nothing is read under a game that covers the page, and the time spent there still has to be read.
				if (document.hidden || end.current?.closest("[inert]") || missing() > 0) return wait();
				pace.since = performance.now();
				latest.current();
			}, Math.max(DWELL_MS, missing()));
		};
		const observer = new IntersectionObserver((entries) => {
			clearTimeout(timer);
			if (entries.at(-1)!.isIntersecting) wait();
		});
		observer.observe(end.current!);
		return () => { clearTimeout(timer); observer.disconnect(); };
	}, [words, known, pace]);
	return end;
}

/** Time spent somewhere else, such as in a game over the page, is not time spent on the section behind it. */
export function useAway(away: boolean, pace: { since: number }) {
	useEffect(() => {
		if (!away) return;
		const from = performance.now();
		return () => { pace.since += performance.now() - from; };
	}, [away, pace]);
}

/** The end of a section: a place to stop and use what it said, for those who want to. */
export function SectionEnd({ index }: { index: number }) {
	const { paper, progress, questions, tutor, change, ask, practise } = usePaperDesk();
	const [saying, setSaying] = useState(false);
	const [text, setText] = useState("");
	const section = paper.sections[index]!;
	const { id } = section;
	const words = useMemo(() => sectionWords(paper.pages, paper.sections, index), [paper, index]);
	const end = useReached(words, progress.read[id] !== undefined, () => change((current) => withRead(current, id, Date.now())));
	const own = questions.filter((question) => question.section === index);
	// An abstract says what is coming. There is nothing to stop and think about yet.
	if (section.back || progress.quiet || /^(?:Abstract|Opening)$/.test(section.title)) return <div ref={end} className="pp-anchor" />;

	const name = sectionName(section);
	const answers = own.map((question) => progress.answers[question.id]).filter((answer) => answer !== undefined);
	const right = answers.filter((answer) => answer.credit >= 1).length;
	const said = progress.passages.findLast((passage) => passage.kind === "explained" && passage.section === id);
	const mark = progress.marks[id];
	const quote = () => quoteFrom(paper.key, section.page, name, section.title);
	const save = () => {
		const source = quote();
		if (!text.trim() || !source) return;
		change((current) => withPassage(current, { quote: source, section: id, kind: "explained", answer: text.trim() }, Date.now()));
		playCue("reader.passage.save");
		setSaying(false);
		setText("");
	};
	return <div ref={end} className="pp-end" role="group" aria-label={`After ${name}`} data-quote-exclude="">
		<p><b>End of {name}</b>{mark && mark !== "unstarted" && <small>{MARKS[mark][1]}</small>}{answers.length > 0 && <small>{right} of {plural(answers.length, "answer")} right</small>}</p>
		{said?.answer && !saying && <blockquote>{said.answer}</blockquote>}
		{saying ? <form onSubmit={(event) => { event.preventDefault(); save(); }}>
			<label htmlFor={`pp-say-${index}`}>Why did the paper need this part? Say what it settles, and how.</label>
			<textarea id={`pp-say-${index}`} autoFocus rows={3} value={text} onChange={(event) => setText(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setSaying(false); } }} />
			<div className="pp-actions"><Button type="submit" size="sm" variant="primary" disabled={!text.trim()}>Keep it</Button><Button size="sm" variant="ghost" onClick={() => setSaying(false)}>Not now</Button></div>
		</form> : <div className="pp-actions">
			{own.length > answers.length && <Button size="sm" variant="primary" glyph="quiz" onClick={() => practise(name, own.filter((question) => !progress.answers[question.id]), "Back to the paper")}>{own.length === 1 ? "Answer a question" : `Answer ${plural(own.length - answers.length, "question")}`}</Button>}
			{said?.answer && tutor && <Button size="sm" glyph="message" onClick={() => ask({ text: `Check my explanation of why the paper needed “${name}”: ${said.answer}`, check: id })}>Check it with Keating</Button>}
			<Button size="sm" glyph="pen" onClick={() => { setText(said?.answer ?? ""); setSaying(true); }}>{said ? "Say it better" : "Say what it was for"}</Button>
			{mark !== "lost" && <Button size="sm" variant="ghost" onClick={() => { change((current) => withMark(current, id, "lost")); if (tutor) ask({ text: `I'm lost in “${name}” (p. ${section.page})` }); }}>I'm lost</Button>}
			{!mark && <Button size="sm" variant="ghost" onClick={() => change((current) => withMark(current, id, "skipped"))}>Not for me</Button>}
		</div>}
	</div>;
}
