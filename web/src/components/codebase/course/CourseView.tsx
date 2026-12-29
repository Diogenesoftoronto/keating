import type { ComponentProps, ReactNode } from "react";
import { Button, EmptyState, Loading } from "../../../design-system/kit";
import type { CodeRange } from "../code-text";
import type { Panes } from "../Panes";
import { Checkpoint } from "./Checkpoint";
import { CourseOverview } from "./CourseOverview";
import { CourseRail } from "./CourseRail";
import { LessonCode, LessonEnd, LessonStage, ReadNote, type DetourProps } from "./Lesson";
import { StudyProvider, type CourseStudy } from "./study";
import { UnitPage } from "./UnitPage";
import type { CourseState } from "./use-course";
import "./course.css";

export interface CoursePanesProps extends DetourProps {
	state: CourseState;
	study: CourseStudy | undefined;
	/** The reader for lines that stand beside a page or a step. */
	reader(path: string, focus: CodeRange | undefined, lead: ReactNode): ReactNode;
}

/** What each place of the course puts in the three columns. Reading has the code in the middle; everything else has its page there, with the code beside it when it is asked for. */
export function coursePanes({ state, study, detour, reader, ...code }: CoursePanesProps): ComponentProps<typeof Panes> {
	if (!study) return {
		view: "course",
		main: state.status === "failed" ? <EmptyState heading="The course could not be made" glyph="book" actions={<Button variant="primary" glyph="refresh" onClick={state.retry}>Try again</Button>}>{state.message}</EmptyState>
			: <Loading label="Making a course from this code" />,
	};
	const { place } = study;
	const within = (page: ReactNode) => <StudyProvider value={study}>{page}</StudyProvider>;
	const isAsking = place.at === "check" && study.standing.units.some((one) => one.unit === place.unit && one.open);
	// Titles of lessons can say what a checkpoint asks.
	const side = isAsking ? {} : { side: within(<CourseRail />), sideLabel: "Contents" };
	if (place.at === "lesson" && place.step?.kind === "read") return {
		view: "lesson", ...side,
		main: <LessonCode {...code} detour={detour} activity={place.step} />,
		margin: within(<ReadNote unit={place.unit} lesson={place.lesson} activity={place.step} />),
	};
	const focus = detour?.startLine !== undefined && detour.endLine !== undefined ? { startLine: detour.startLine, endLine: detour.endLine } : undefined;
	const page = place.at === "overview" ? <CourseOverview /> : place.at === "unit" ? <UnitPage unit={place.unit} /> : place.at === "check" ? <Checkpoint key={place.unit.id} unit={place.unit} />
		: place.step ? <LessonStage unit={place.unit} lesson={place.lesson} activity={place.step} /> : <LessonEnd unit={place.unit} lesson={place.lesson} />;
	return { view: "course", ...side, main: within(page), margin: detour && reader(detour.path, focus, <Button size="sm" glyph="x" onClick={code.back}>Close</Button>) };
}
