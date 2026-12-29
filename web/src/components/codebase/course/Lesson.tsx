import { useMemo, type ReactNode } from "react";
import type { CodeActivity, CourseLesson, CourseUnit, ReadActivity } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Eyebrow } from "../../../design-system/kit";
import { LESSON_END } from "../../../keating/codebase/course-place";
import type { UnitStanding } from "../../../keating/codebase/course-progress";
import { CodeSpans } from "../../lesson/CodeSpans";
import type { CodeRange } from "../code-text";
import { CodeProse } from "../CodeProse";
import { CodeReader } from "../CodeReader";
import { useDesk } from "../desk";
import { AccountStep } from "./AccountStep";
import { BoardStep } from "./BoardStep";
import { CardsStep } from "./CardsStep";
import { ChangeStep } from "./ChangeStep";
import { ExplainStep } from "./ExplainStep";
import { QuestionStep } from "./QuestionStep";
import { LessonHead, LessonIntro, StepMark, useArrival, type Onward, type StepProps } from "./Step";
import { useStudy, useWork } from "./study";
import { TraceStep } from "./TraceStep";
import { TryStep } from "./TryStep";
import { outcomeWords, stepKind, stepSubject } from "./words";

interface LessonStepProps<Activity extends CodeActivity = CodeActivity> {
	unit: CourseUnit;
	lesson: CourseLesson;
	activity: Activity;
}

/** The ways on and back from a step. */
function useSteps(lesson: CourseLesson, activity: CodeActivity): { next: Onward; back?(): void } {
	const { go } = useStudy();
	const at = lesson.activities.indexOf(activity);
	const [before, after] = [lesson.activities[at - 1], lesson.activities[at + 1]];
	return {
		next: { label: after ? "Next" : "Finish the lesson", run: () => go({ lesson: lesson.id, step: after?.id ?? LESSON_END }) },
		...(before ? { back: () => go({ lesson: lesson.id, step: before.id }) } : {}),
	};
}

export interface DetourProps {
	/** Lines the learner followed a link to. */
	detour?: { path: string } & Partial<CodeRange>;
	request: string;
	picked?: CodeRange;
	onPicked(range: CodeRange | undefined): void;
	/** Returns from a detour. */
	back(): void;
}

/** The code of a reading step, or wherever the reader wandered from it. */
export function LessonCode({ activity, detour, request, picked, onPicked, back }: DetourProps & { activity: ReadActivity }) {
	const { path, startLine, endLine } = activity.citation;
	const away = detour?.startLine !== undefined && detour.endLine !== undefined ? { startLine: detour.startLine, endLine: detour.endLine } : undefined;
	const shown = detour?.path ?? path;
	const marks = useMemo(() => [
		...(shown === path ? [{ startLine, endLine, tone: "focus" as const }] : []),
		...(away ? [{ ...away, tone: "cited" as const }] : []),
	], [shown, path, startLine, endLine, away?.startLine, away?.endLine]);
	return <CodeReader path={shown} focus={detour ? away : { startLine, endLine }} request={`${activity.id}:${request}`} marks={marks} picked={picked} onPicked={onPicked}
		lead={detour && <Button size="sm" glyph="left" onClick={back}>Back to the lesson</Button>} />;
}

/** What to look at in the code beside it, and why. */
export function ReadNote({ unit, lesson, activity }: LessonStepProps<ReadActivity>) {
	const desk = useDesk();
	const { settle } = useWork(unit, activity);
	const { next, back } = useSteps(lesson, activity);
	const heading = useArrival<HTMLHeadingElement>(activity.id);
	const { citation: { path, startLine, endLine }, stopId } = activity;
	const from = { path, line: startLine };
	const done = () => {
		// Reading it again counts too: what was just read cannot be asked from memory yet.
		settle({ kind: "exposure" });
		if (stopId) desk.markRead(stopId);
		next.run();
	};
	return <article className="cb-note cc-note" aria-label="What to read here">
		<LessonHead unit={unit} lesson={lesson} step={activity} />
		{lesson.activities[0] === activity && <LessonIntro lesson={lesson} />}
		<h3 ref={heading} tabIndex={-1}><CodeProse text={activity.title} from={from} /></h3>
		{stopId && desk.progress.changed.includes(stopId) && <p className="cb-faint"><KeatingGlyph name="refresh" size={12} /> This code changed since you read it.</p>}
		<p className="cb-why"><CodeProse text={activity.why} from={from} /></p>
		<div className="cb-actions">
			<Button variant="primary" glyph="right" onClick={done}>{next.label}</Button>
			{back && <Button variant="ghost" glyph="left" onClick={back}>Back</Button>}
			<Button variant="ghost" glyph="message" onClick={() => desk.ask({ lines: { path, startLine, endLine } })}>Ask about this</Button>
		</div>
	</article>;
}

function stepBody(props: StepProps): ReactNode {
	const { activity } = props;
	switch (activity.kind) {
		case "question": return <QuestionStep {...props} activity={activity} />;
		case "trace": return <TraceStep {...props} activity={activity} />;
		case "arrange": case "wire": case "impact": return <BoardStep {...props} activity={activity} />;
		case "try": return <TryStep {...props} activity={activity} />;
		case "explain": return <ExplainStep {...props} activity={activity} />;
		case "cards": return <CardsStep {...props} activity={activity} />;
		case "change": return <ChangeStep {...props} activity={activity} />;
		case "account": return <AccountStep {...props} activity={activity} />;
		case "read": return null;
	}
}

/** A step with something to do. */
export function LessonStage({ unit, lesson, activity }: LessonStepProps) {
	const { next } = useSteps(lesson, activity);
	const stage = useArrival<HTMLElement>(activity.id);
	return <article ref={stage} tabIndex={-1} className="cc-stage" aria-label={stepKind(activity)}>
		<LessonHead unit={unit} lesson={lesson} step={activity} />
		{lesson.activities[0] === activity && <LessonIntro lesson={lesson} />}
		{lesson.brief && <p className="cc-brief"><CodeSpans text={lesson.brief} /></p>}
		<div key={activity.id} className="cc-step">{stepBody({ unit, activity, next })}</div>
	</article>;
}

/** What to do after a lesson: the next one with something left, then the checkpoint, then the next unit. */
function useAfter({ unit, lessons, shownAt }: UnitStanding, lesson: CourseLesson): Onward & { why: string } {
	const { course, go } = useStudy();
	const at = lessons.findIndex((one) => one.lesson === lesson);
	const left = [...lessons.slice(at + 1), ...lessons.slice(0, at)].find((one) => !one.isDone);
	if (left) return { label: "Next lesson", why: left.lesson.title, run: () => go({ lesson: left.lesson.id }) };
	if (shownAt === undefined) return { label: "Go to the checkpoint", why: "You have been through every lesson of this unit. The checkpoint asks what you can do without them.", run: () => go({ check: unit.id }) };
	const following = course.units[course.units.indexOf(unit) + 1];
	return following ? { label: "Next unit", why: following.title, run: () => go({ unit: following.id }) } : { label: "Back to the course", why: "That was the last lesson of the course.", run: () => go({}) };
}

/** A lesson summed up: what each step came to, and where to go from here. */
export function LessonEnd({ unit, lesson }: Omit<LessonStepProps, "activity">) {
	const { record, standing, go } = useStudy();
	const after = useAfter(standing.units.find((one) => one.unit === unit)!, lesson);
	const page = useArrival<HTMLElement>(`${lesson.id}-end`);
	const missed = lesson.activities.filter((activity) => (record.activities[activity.id]?.credit ?? 1) < 1).length;
	return <article ref={page} tabIndex={-1} className="cc-page" aria-label="How the lesson went">
		<LessonHead unit={unit} lesson={lesson} step={undefined} />
		<header><h2><CodeSpans text={lesson.title} /></h2>
			<p>{missed ? `${missed === 1 ? "One step" : `${missed} steps`} did not come out right. Doing ${missed === 1 ? "it" : "them"} again is worth more than reading on.` : "A lesson is practice, so none of this is held against you or for you. The checkpoint decides."}</p></header>
		<ol className="cc-ended">{lesson.activities.map((activity) => {
			const done = record.activities[activity.id];
			const subject = stepSubject(activity);
			return <li key={activity.id}><button type="button" onClick={() => go({ lesson: lesson.id, step: activity.id })}><StepMark done={done} /><span><b>{stepKind(activity)}</b>{subject && <small><CodeSpans text={subject} /></small>}</span><em>{outcomeWords(done)}</em></button></li>;
		})}</ol>
		<section className="cc-after"><Eyebrow muted>Next</Eyebrow><p><CodeSpans text={after.why} /></p><div className="cb-actions"><Button variant="primary" glyph="right" onClick={after.run}>{after.label}</Button></div></section>
	</article>;
}
