import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { CodeActivity, CourseLesson, CourseReason, CourseUnit } from "../../../../../shared/codebase/index.js";
import { EVIDENCE_LABELS, type EvidenceKind } from "../../../../../shared/evidence";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Eyebrow } from "../../../design-system/kit";
import type { ActivityRecord } from "../../../keating/codebase/course-progress";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { ago } from "../labels";
import { WrittenWords } from "../WrittenWords";
import { useStudy } from "./study";
import { stepKind } from "./words";

/** What leads on from a step. */
export interface Onward {
	label: string;
	run(): void;
}

export interface StepProps<Activity extends CodeActivity = CodeActivity> {
	unit: CourseUnit;
	activity: Activity;
	next: Onward;
	back?(): void;
}

/** Starts a new page or step at its top and puts the keyboard and the screen reader on it. The first one a visit opens with is left alone. */
export function useArrival<Node extends HTMLElement>(id: string): RefObject<Node | null> {
	const { arrived } = useStudy();
	const node = useRef<Node>(null);
	useEffect(() => {
		if (arrived.current !== undefined && arrived.current !== id) {
			node.current?.closest(".cb-main, .cb-margin")?.scrollTo(0, 0);
			node.current?.focus({ preventScroll: true });
		}
		arrived.current = id;
	}, [arrived, id]);
	return node;
}

const RESULTS: Record<EvidenceKind, string> = { exposure: "read", assisted: "help", independent: "alone", recall: "alone", transfer: "alone" };
const resultOf = (done: ActivityRecord | undefined) => done && (done.credit !== undefined && done.credit < 1 ? "missed" : RESULTS[done.kind]);
/** What a step came to, for a screen reader and for the list at the end of a lesson. */
export const outcomeWords = (done: ActivityRecord | undefined): string => !done ? "Not done"
	: done.credit === undefined ? "Seen" : done.credit < 1 ? done.credit > 0 ? "Partly right" : "Missed" : done.kind === "assisted" ? "Right, with help" : "Right";

/** A small sign for what a step came to. */
export function StepMark({ done }: { done: ActivityRecord | undefined }) {
	return <i className="cc-step-mark" data-result={resultOf(done)} role={done ? "img" : undefined} aria-label={done && outcomeWords(done)} />;
}

/** Where the learner is in a lesson. The marks tell what each step came to. */
export function LessonHead({ unit, lesson, step }: { unit: CourseUnit; lesson: CourseLesson; step: CodeActivity | undefined }) {
	const { go, record } = useStudy();
	const at = step ? lesson.activities.indexOf(step) : lesson.activities.length;
	return <header className="cc-head">
		<Eyebrow muted><button type="button" className="cc-up" onClick={() => go({ unit: unit.id })}><KeatingGlyph name="left" size={12} /><span><CodeSpans text={unit.title} /></span></button></Eyebrow>
		<div><Eyebrow>{step ? <>Step {at + 1} of {lesson.activities.length} · {stepKind(step)}</> : "The end of this lesson"}</Eyebrow>
			<ol className="cc-steps" aria-hidden="true">{lesson.activities.map((activity, position) => <li key={activity.id} data-now={position === at || undefined} data-result={resultOf(record.activities[activity.id])} />)}</ol></div>
	</header>;
}

/** Why something is the way it is, from the record, with the words it rests on. */
export function Reason({ reason }: { reason: CourseReason }) {
	const { now, story, openMoment } = useDesk();
	const moment = story?.moments.find((one) => one.id === reason.moment);
	return <section className="cb-matters cc-reason"><h4>From its history</h4><p><CodeSpans text={reason.text} />{moment && openMoment && <> <button type="button" className="cb-link" onClick={() => openMoment(moment.id)}>How it came about</button></>}</p>
		<details><summary>{reason.basis === "stated" ? "In the words of its makers" : "What this rests on"}</summary>{reason.quotes.map((quote) => <WrittenWords key={quote.text} {...quote} now={now} />)}</details></section>;
}

/** What a lesson is for, before its first step. */
export function LessonIntro({ lesson }: { lesson: CourseLesson }) {
	return <section className="cc-intro">
		<h2><CodeSpans text={lesson.title} /></h2>
		<p><CodeSpans text={lesson.aim} /></p>
		{lesson.reason && <Reason reason={lesson.reason} />}
	</section>;
}

/** Above something the learner answered on another day: it is asked again, and its answer stays away until they have tried. */
export function AskedAgain({ before, next }: { before: ActivityRecord; next: Onward }) {
	const { now } = useStudy();
	return <p className="cb-faint">You answered this {ago(before.at, now)}{before.credit === 1 ? " and had it right" : ""}. Try it again from memory, or <button type="button" className="cb-link" onClick={next.run}>go on</button>.</p>;
}

export interface VerdictProps {
	/** Focused when the answer arrives. */
	at?: RefObject<HTMLDivElement | null>;
	credit: number;
	/** The learner said they did not know. */
	skipped?: boolean;
	/** This was answered on an earlier visit. */
	before?: boolean;
	/** What the answer counts as. Only help is worth a word: it makes a right answer say less. */
	counts?: EvidenceKind;
	/** Why it is so, as Markdown with code spans. `from` is where its names are looked up. */
	explanation?: string;
	from?: { path: string; line: number };
	children?: ReactNode;
	next: Onward;
	again?(): void;
	/** Puts the question to the tutor. */
	ask?(): void;
}

/** How an answer went, why, and what to do next. */
export function Verdict({ at, credit, skipped, before, counts, explanation, from, children, next, again, ask }: VerdictProps) {
	const right = credit >= 1;
	const words = before ? right ? "You had this right." : credit > 0 ? "You had part of this." : "You missed this one." : right ? "Right." : skipped ? "Here is the answer." : credit > 0 ? "Partly right." : "Not quite.";
	return <div ref={at} className="cb-verdict" role="status" tabIndex={-1} data-result={right ? "correct" : "wrong"}>
		<p><KeatingGlyph name={right ? "check" : skipped ? "bulb" : "x"} size={14} /> <b>{words}</b> {explanation && <CodeProse text={explanation} from={from} />}</p>
		{children}
		{right && counts === "assisted" && !before && <p className="cb-faint">Something that helps was in view, or you saw the answer not long ago, so this counts as {EVIDENCE_LABELS.assisted.toLowerCase()}.</p>}
		<div className="cb-actions">
			<Button variant="primary" glyph="right" onClick={next.run}>{next.label}</Button>
			{again && <Button variant="ghost" glyph="undo" onClick={again}>Do it again</Button>}
			{ask && !right && <Button variant="ghost" glyph="message" onClick={ask}>Work through it with Keating</Button>}
		</div>
	</div>;
}
