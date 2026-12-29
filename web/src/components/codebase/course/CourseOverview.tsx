import { lessonOfStop } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Card, EmptyState, Eyebrow } from "../../../design-system/kit";
import type { UnitStanding } from "../../../keating/codebase/course-progress";
import { CodeSpans, withoutCodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { plural } from "../labels";
import { useNext } from "./NextStep";
import { useArrival } from "./Step";
import { useStudy } from "./study";
import { duration, minutesOf, unitWords } from "./words";

/** The one thing to do now, so that nobody has to choose from a list. */
function NextCard() {
	const { eyebrow, title, text, label, run } = useNext();
	return <Card as="section" tone="hard" className="cc-next" aria-label="What to do next">
		<Eyebrow>{eyebrow}</Eyebrow>
		<h3><CodeSpans text={title} /></h3>
		<p><CodeSpans text={text} /></p>
		{label && run && <div className="cb-actions"><Button variant="primary" glyph="right" onClick={run}>{label}</Button></div>}
	</Card>;
}

function UnitRow({ standing, position }: { standing: UnitStanding; position: number }) {
	const { now, go } = useStudy();
	const { unit, shownAt, open } = standing;
	return <li data-done={shownAt !== undefined || undefined}>
		<span className="cb-stop-n">{shownAt !== undefined ? <KeatingGlyph name="check" size={12} label="Shown" /> : position}</span>
		<div><button type="button" className="cc-unit-title" onClick={() => go({ unit: unit.id })}><CodeSpans text={unit.title} /></button>
			<p>You will be able to <CodeSpans text={unit.outcome} />.</p>
			<small>{duration(minutesOf(unit))} · {unitWords(standing, now)}{shownAt === undefined && !open && <> · <button type="button" className="cb-link" onClick={() => go({ check: unit.id })}>Take its checkpoint now<span className="k-sr">: {withoutCodeSpans(unit.title)}</span></button></>}</small></div>
	</li>;
}

/** Stops of the tour that no lesson had room for, or all of them when there is too little code to ask about. */
function AlsoWorthReading() {
	const { tour, open } = useDesk();
	const { course } = useStudy();
	const left = tour.stops.filter((stop) => !lessonOfStop(course, stop.id));
	if (!left.length) return null;
	return <section><h3>{course.units.length ? "Also worth reading" : "Worth reading"}</h3>
		<ul className="cb-links cc-left">{left.map((stop) => <li key={stop.id}><button type="button" onClick={() => open({ path: stop.path, startLine: stop.startLine, endLine: stop.endLine })}><span><CodeSpans text={stop.title} /></span><small>{stop.path}:{stop.startLine}</small></button></li>)}</ul></section>;
}

/** What the course is, where the learner stands in it, and the one next step. */
export function CourseOverview() {
	const desk = useDesk();
	const { course, standing } = useStudy();
	const page = useArrival<HTMLElement>("overview");
	const minutes = course.units.reduce((sum, unit) => sum + minutesOf(unit), 0);
	if (!course.units.length) return <article ref={page} tabIndex={-1} className="cc-page" aria-label="The course">
		<EmptyState heading="Too little code for a course" glyph="book" actions={<Button variant="primary" glyph="folder" onClick={() => desk.show("files")}>Browse the files</Button>}>There is not enough here to ask fair questions about. You can still read it, look at the map and ask Keating.</EmptyState>
		<AlsoWorthReading />
	</article>;
	return <article ref={page} tabIndex={-1} className="cc-page" aria-label="The course">
		<header><Eyebrow>A course in {plural(course.units.length, "unit")} · {duration(minutes)}</Eyebrow>
			<h2><CodeSpans text={course.title} /></h2>
			<p className="cb-lede"><CodeSpans text={course.promise} /></p></header>
		<NextCard />
		<section><h3>The units</h3><ol className="cc-units">{standing.units.map((one, at) => <UnitRow key={one.unit.id} standing={one} position={at + 1} />)}</ol></section>
		<section className="cc-how"><h3>How this course decides</h3>
			<ul>
				<li>Reading and watching are for you. They are never counted as knowing.</li>
				<li>A unit is shown when you answer most of its checkpoint without help. Its questions are new to you, and some are about code the lessons did not open.</li>
				<li>Twelve hours later or more, the unit is asked again. That is how you find out what stayed.</li>
				<li>You may open the code, the map or Keating while a question waits. The answer then counts as answered with help.</li>
				<li>If you know a part already, take its checkpoint first and skip its lessons.</li>
			</ul></section>
		<AlsoWorthReading />
	</article>;
}
