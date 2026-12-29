import type { CourseUnit } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Eyebrow } from "../../../design-system/kit";
import type { LessonStanding } from "../../../keating/codebase/course-progress";
import { CodeSpans, withoutCodeSpans } from "../../lesson/CodeSpans";
import { plural } from "../labels";
import { CheckPanel } from "./CheckPanel";
import { StepMark, useArrival } from "./Step";
import { useStudy } from "./study";
import { UnitFilm } from "./UnitFilm";
import { duration, minutesOf } from "./words";

function LessonRow({ standing }: { standing: LessonStanding }) {
	const { go, record } = useStudy();
	const { lesson, done, isDone } = standing;
	const { activities, title, aim, minutes, reason } = lesson;
	return <li data-done={isDone || undefined}>
		<button type="button" onClick={() => go({ lesson: lesson.id })}><b><CodeSpans text={title} /></b>
			<span><CodeSpans text={aim} /></span>
			{reason && <span className="cc-row-reason"><CodeSpans text={reason.text} /></span>}
			<small>{plural(minutes, "minute")} · {isDone ? "done" : done ? `${done} of ${activities.length} steps done` : plural(activities.length, "step")}</small></button>
		<span className="cc-steps">{activities.map((activity) => <StepMark key={activity.id} done={record.activities[activity.id]} />)}</span>
	</li>;
}

/** One unit: what it makes the learner able to do, a film to start from, its lessons, and the checkpoint that decides. */
export function UnitPage({ unit }: { unit: CourseUnit }) {
	const { course, standing, go } = useStudy();
	const page = useArrival<HTMLElement>(unit.id);
	const state = standing.units.find((one) => one.unit === unit)!;
	return <article ref={page} tabIndex={-1} className="cc-page" aria-label={withoutCodeSpans(unit.title)}>
		<header className="cc-head"><Eyebrow muted><button type="button" className="cc-up" onClick={() => go({})}><KeatingGlyph name="left" size={12} />The whole course</button></Eyebrow></header>
		<header><Eyebrow>Unit {course.units.indexOf(unit) + 1} of {course.units.length} · {duration(minutesOf(unit))}</Eyebrow>
			<h2><CodeSpans text={unit.title} /></h2>
			<p className="cb-lede">You will be able to <CodeSpans text={unit.outcome} />.</p></header>
		{unit.film && <UnitFilm key={unit.id} unit={unit} />}
		<section><h3>Lessons</h3><ol className="cc-lessons">{state.lessons.map((lesson) => <LessonRow key={lesson.lesson.id} standing={lesson} />)}</ol></section>
		<CheckPanel standing={state} />
	</article>;
}
