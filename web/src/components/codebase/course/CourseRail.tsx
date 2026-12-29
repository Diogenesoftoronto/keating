import { useEffect, useRef } from "react";
import type { CourseUnit } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Meter } from "../../../design-system/kit";
import type { LessonStanding, UnitStanding } from "../../../keating/codebase/course-progress";
import { LESSON_END } from "../../../keating/codebase/course-place";
import { CodeSpans } from "../../lesson/CodeSpans";
import { plural } from "../labels";
import { StepMark } from "./Step";
import { useStudy } from "./study";
import { duration, isUntouched, minutesOf, stepKind, stepSubject, unitWords } from "./words";

function LessonEntry({ standing }: { standing: LessonStanding }) {
	const { place, record, go } = useStudy();
	const { lesson, done, isDone } = standing;
	const isHere = place.at === "lesson" && place.lesson === lesson;
	return <li data-open={isHere || undefined}>
		<button type="button" data-done={isDone || undefined} onClick={() => go({ lesson: lesson.id })}><span><b><CodeSpans text={lesson.title} /></b><small>{isDone ? "Done" : done ? `${done} of ${lesson.activities.length} steps` : duration(lesson.minutes)}</small></span></button>
		{isHere && <ol className="cc-rail-steps">
			{lesson.activities.map((activity) => {
				const subject = stepSubject(activity);
				return <li key={activity.id}><button type="button" aria-current={place.step === activity ? "step" : undefined} onClick={() => go({ lesson: lesson.id, step: activity.id })}><StepMark done={record.activities[activity.id]} /><span>{stepKind(activity)}{subject && <small><CodeSpans text={subject} /></small>}</span></button></li>;
			})}
			{isDone && <li><button type="button" aria-current={place.step ? undefined : "step"} onClick={() => go({ lesson: lesson.id, step: LESSON_END })}><i className="cc-step-mark" /><span>How it went</span></button></li>}
		</ol>}
	</li>;
}

function UnitEntry({ standing, position, isOpen }: { standing: UnitStanding; position: number; isOpen: boolean }) {
	const { place, now, go } = useStudy();
	const { unit, lessons, shownAt } = standing;
	return <li data-open={isOpen || undefined}>
		<button type="button" aria-current={isOpen && place.at === "unit" ? "page" : undefined} data-done={shownAt !== undefined || undefined} onClick={() => go({ unit: unit.id })}>
			<span className="cb-stop-n">{shownAt !== undefined ? <KeatingGlyph name="check" size={12} label="Shown" /> : position}</span>
			<span><b><CodeSpans text={unit.title} /></b><small>{isUntouched(standing) ? duration(minutesOf(unit)) : unitWords(standing, now)}</small></span></button>
		{isOpen && <ol className="cc-rail-lessons">
			{lessons.map((lesson) => <LessonEntry key={lesson.lesson.id} standing={lesson} />)}
			<li><button type="button" aria-current={place.at === "check" ? "page" : undefined} data-done={shownAt !== undefined || undefined} onClick={() => go({ check: unit.id })}><span><b>Checkpoint</b><small>{shownAt !== undefined ? "Passed" : plural(standing.next.set.activities.length, "question")}</small></span></button></li>
		</ol>}
	</li>;
}

/** What the course holds and how much of it has been shown. The unit in view opens into its lessons, and the lesson into its steps. */
export function CourseRail() {
	const { standing, place, go } = useStudy();
	const open: CourseUnit | undefined = place.at === "overview" ? undefined : place.unit;
	const list = useRef<HTMLOListElement>(null);
	const here = place.at === "lesson" ? place.step?.id ?? place.lesson.id : `${place.at}${open?.id ?? ""}`;
	useEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [here]);
	return <nav className="cb-rail cc-rail" aria-label="The course">
		<div className="cb-rail-head"><span>{standing.shown} of {plural(standing.units.length, "unit")} shown</span><Meter label="Units shown" value={standing.shown} max={standing.units.length} /></div>
		<ol ref={list}>
			<li><button type="button" aria-current={place.at === "overview" ? "page" : undefined} onClick={() => go({})}><span className="cb-stop-n"><KeatingGlyph name="book" size={12} /></span><span><b>The whole course</b><small>What to do next</small></span></button></li>
			{standing.units.map((one, at) => <UnitEntry key={one.unit.id} standing={one} position={at + 1} isOpen={one.unit === open} />)}
		</ol>
	</nav>;
}
