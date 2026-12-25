import { useEffect, useMemo, useRef, useState } from "react";
import type { CodebaseQuestion, TourStop, TourStopKind } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow, Meter } from "../../design-system/kit";
import { questionsFor } from "../../keating/codebase/practice";
import type { CodeRange } from "./code-text";
import { CodeSpans } from "../lesson/CodeSpans";
import { CodeProse } from "./CodeProse";
import { CodeReader } from "./CodeReader";
import { useDesk } from "./desk";
import { QuestionCard } from "./QuestionCard";

export const STOP_KINDS: Record<TourStopKind, string> = {
	orientation: "Start here", layout: "Layout", entry: "Entry point", spine: "Main path", module: "Module", "cross-cutting": "Used everywhere", tests: "Tests", change: "Where to change it",
};
/** Questions asked beside a stop. The rest wait for practice, so the tour keeps moving. */
const ASKED_HERE = 2;

/** Every stop in order, with what has been read. */
export function TourRail({ current }: { current: string }) {
	const { tour, progress, openStop } = useDesk();
	const read = tour.stops.filter((stop) => progress.stops[stop.id]).length;
	const list = useRef<HTMLOListElement>(null);
	useEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [current]);
	return <nav className="cb-rail" aria-label="Tour stops">
		<div className="cb-rail-head"><span>{read} of {tour.stops.length} read</span><Meter label="Stops read" value={read} max={tour.stops.length} /></div>
		<ol ref={list}>{tour.stops.map((stop, index) => {
			const changed = progress.changed.includes(stop.id);
			const done = Boolean(progress.stops[stop.id]) && !changed;
			return <li key={stop.id}><button type="button" aria-current={stop.id === current ? "step" : undefined} data-done={done || undefined} onClick={() => openStop(stop.id)}>
				<span className="cb-stop-n">{done ? <KeatingGlyph name="check" size={12} label="Read" /> : changed ? <KeatingGlyph name="refresh" size={12} label="Changed since you read it" /> : index + 1}</span>
				<span><b><CodeSpans text={stop.title} /></b><small>{changed ? "Changed since you read it" : STOP_KINDS[stop.kind]}</small></span>
			</button></li>;
		})}</ol>
	</nav>;
}

function StopQuestions({ stop }: { stop: TourStop }) {
	const desk = useDesk();
	const [credits, setCredits] = useState<Record<string, number>>({});
	const [position, setPosition] = useState(0);
	// Chosen when the stop opens: answering one must not swap the others.
	const asked = useMemo(() => {
		const here = questionsFor(desk.questions, { stopId: stop.id }).filter((question) => question.kind !== "bug-hunt" && !question.code);
		const unanswered = here.filter((question) => !desk.progress.questions[question.id]?.right);
		return (unanswered.length ? unanswered : here).slice(0, ASKED_HERE);
	}, [stop.id, desk.questions]);
	const question: CodebaseQuestion | undefined = asked[position];
	if (!question) return null;
	const all = questionsFor(desk.questions, { stopId: stop.id }).length;
	return <section className="cb-check" aria-label="Check yourself">
		<Eyebrow muted>Check yourself{asked.length > 1 ? ` · ${position + 1} of ${asked.length}` : ""}</Eyebrow>
		<QuestionCard key={question.id} question={question} answered={credits[question.id]} onAnswered={(credit) => setCredits((current) => ({ ...current, [question.id]: credit }))}
			next={position < asked.length - 1 ? { label: "One more", onNext: () => setPosition(position + 1) } : undefined} />
		{credits[question.id] !== undefined && position === asked.length - 1 && all > asked.length && <button type="button" className="cb-link" onClick={() => desk.practise({ stopId: stop.id })}>{all - asked.length} more about this stop</button>}
	</section>;
}

/** What to look at here, why it matters, and where the code goes next. */
export function StopNote({ stop }: { stop: TourStop }) {
	const desk = useDesk();
	const index = desk.tour.stops.indexOf(stop);
	const following = desk.tour.stops[index + 1];
	const byId = (id: string) => desk.tour.stops.find((candidate) => candidate.id === id);
	const before = stop.prerequisites.map(byId).filter((entry) => entry !== undefined && !desk.progress.stops[entry.id]) as TourStop[];
	const heading = useRef<HTMLHeadingElement>(null);
	const arrived = useRef(false);
	useEffect(() => {
		// Moving on by keyboard or button lands on the new stop; the first one leaves focus where the page put it.
		if (arrived.current) heading.current?.focus({ preventScroll: true });
		arrived.current = true;
	}, [stop.id]);
	return <article className="cb-note" aria-label={`Stop ${index + 1}`}>
		<Eyebrow>Stop {index + 1} of {desk.tour.stops.length} · {STOP_KINDS[stop.kind]}</Eyebrow>
		<h3 ref={heading} tabIndex={-1}><CodeProse text={stop.title} from={{ path: stop.path, line: stop.startLine }} /></h3>
		{before.length > 0 && <p className="cb-faint">Easier after {before.map((entry, position) => <span key={entry.id}>{position > 0 && " and "}<button type="button" className="cb-link" onClick={() => desk.openStop(entry.id)}><CodeSpans text={entry.title} /></button></span>)}.</p>}
		<p className="cb-why"><CodeProse text={stop.why} from={{ path: stop.path, line: stop.startLine }} /></p>
		<StopQuestions key={stop.id} stop={stop} />
		{stop.next.length > 0 && <nav className="cb-next" aria-label="Follow the code">
			<Eyebrow muted>Follow the code</Eyebrow>
			<ul>{stop.next.map((edge) => {
				const target = byId(edge.to);
				return target && <li key={edge.to}><button type="button" onClick={() => { desk.markRead(stop.id); desk.openStop(target.id); }}><KeatingGlyph name="route" size={14} /><span><CodeSpans text={edge.via} /><small>Stop {desk.tour.stops.indexOf(target) + 1}: <CodeSpans text={target.title} /></small></span></button></li>;
			})}</ul>
		</nav>}
		<div className="cb-actions">
			{following
				? <Button variant="primary" glyph="right" onClick={() => { desk.markRead(stop.id); desk.openStop(following.id); }}>Next stop</Button>
				: <Button variant="primary" glyph="quiz" onClick={() => { desk.markRead(stop.id); desk.show("practice"); }}>Finish and practise</Button>}
			<Button variant="ghost" glyph="message" onClick={() => desk.ask({ lines: { path: stop.path, startLine: stop.startLine, endLine: stop.endLine } })}>Ask about this</Button>
		</div>
	</article>;
}


/** The code a stop is about, or wherever the reader wandered from it. */
export function TourCode({ stop, detour, request, picked, onPicked, back }: {
	stop: TourStop; detour?: { path: string } & Partial<CodeRange>; request: string; picked?: CodeRange; onPicked(range: CodeRange | undefined): void; back(): void;
}) {
	const { tour } = useDesk();
	const own = { startLine: stop.startLine, endLine: stop.endLine };
	const away = detour?.startLine !== undefined && detour.endLine !== undefined ? { startLine: detour.startLine, endLine: detour.endLine } : undefined;
	const path = detour?.path ?? stop.path;
	const focus = detour ? away : own;
	const marks = useMemo(() => [
		...(path === stop.path ? [{ ...own, tone: "focus" as const }] : []),
		...(away ? [{ ...away, tone: "cited" as const }] : []),
	], [path, stop.id, away?.startLine, away?.endLine]);
	return <CodeReader path={path} focus={focus} request={`${stop.id}:${request}`} marks={marks} picked={picked} onPicked={onPicked}
		lead={detour && <Button size="sm" glyph="left" onClick={back}>Stop {tour.stops.indexOf(stop) + 1}</Button>} />;
}
