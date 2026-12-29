import { studyTime } from "../../../../../shared/codebase/index.js";
import { Button } from "../../../design-system/kit";
import { isBegun } from "../../../keating/codebase/course-progress";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { plural } from "../labels";
import { useNext } from "./NextStep";
import { StudyProvider, useStudy, type CourseStudy } from "./study";

/** Straight to what comes next. The card that explains it is not here, so the words have to do without it. */
function Onward() {
	const { standing: { next }, go } = useStudy();
	const { label, run } = useNext();
	if (next.kind === "lesson") return <Button variant="primary" glyph="route" onClick={run}>Go on with the course</Button>;
	if (next.kind === "check") return <Button variant="primary" glyph="route" onClick={run}>{next.isOpen ? "Go on with the checkpoint" : label}</Button>;
	return <Button variant="primary" glyph="route" onClick={() => go({})}>Open the course</Button>;
}

/** The way into the course from the first page of a repository. */
export function CourseDoor({ study }: { study: CourseStudy | undefined }) {
	const { progress, show } = useDesk();
	if (study && isBegun(study.record)) return <StudyProvider value={study}><Onward /></StudyProvider>;
	return <Button variant="primary" glyph="route" onClick={() => show("course")}>{progress.course && isBegun(progress.course) ? "Go on with the course" : "Start the course"}</Button>;
}

function ComesNext() {
	const { standing: { next } } = useStudy();
	const { title } = useNext();
	return <>{next.kind === "lesson" || next.kind === "check" ? " Next: " : " "}<CodeSpans text={title} />.</>;
}

/** What the course is, how much of it has been shown, and what comes next in it. */
export function CourseInBrief({ study }: { study: CourseStudy }) {
	const { course, record, standing } = study;
	return <p className="cb-faint">A course in {plural(course.units.length, "unit")} · {studyTime(...course.units)}.{standing.shown > 0 && ` ${plural(standing.shown, "unit")} shown.`}{isBegun(record) && <StudyProvider value={study}><ComesNext /></StudyProvider>}</p>;
}
