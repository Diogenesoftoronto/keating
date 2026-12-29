import { useRef, useState } from "react";
import type { CheckpointSet, CourseUnit } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Eyebrow } from "../../../design-system/kit";
import { answerWords, creditFor, promptOf } from "../../../keating/codebase/course-answers";
import { askedNow, isRecalled, lessonsToRevisit, resultOf, withFinish, withSittingAnswer, type Sitting } from "../../../keating/codebase/course-progress";
import { recordCheckpoint } from "../../../keating/codebase/course-records";
import { playCue } from "../../../keating/sound/cue";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { ago, plural } from "../labels";
import { AnswerBoard, useAnswer } from "./AnswerBoard";
import { CheckPanel } from "./CheckPanel";
import { useNext } from "./NextStep";
import { Solution } from "./Solution";
import { useArrival } from "./Step";
import { useStudy } from "./study";
import { scoreWords, whenOpens } from "./words";

/** What the learner answered to each question of a sitting, by its id. Known only for what was answered since the page opened. */
type Words = Readonly<Record<string, string>>;

function Asked({ unit, set, sitting, position, finished }: { unit: CourseUnit; set: CheckpointSet; sitting: Sitting; position: number; finished(answer: { credit: number; words: string }): void }) {
	const activity = set.activities[position]!;
	const { held, ready, heard } = useAnswer();
	const card = useArrival<HTMLElement>(`${set.id}-${activity.id}`);
	const answer = (known: boolean) => {
		const given = known ? held.current : undefined;
		if (known && !given) return;
		finished({ credit: given ? creditFor(activity, given) : 0, words: answerWords(activity, given) });
	};
	const last = position === set.activities.length - 1;
	return <article ref={card} tabIndex={-1} className="cc-stage cc-check" aria-label={`Question ${position + 1} of ${set.activities.length}`}>
		<header className="cc-head"><Eyebrow muted>{sitting.purpose === "recall" ? "From memory" : "Checkpoint"} · <CodeSpans text={unit.title} /></Eyebrow>
			<div><Eyebrow>Question {position + 1} of {set.activities.length}</Eyebrow><ol className="cc-steps" aria-hidden="true">{set.activities.map((one, at) => <li key={one.id} data-now={at === position || undefined} data-result={sitting.credits[one.id] === undefined ? undefined : "read"} />)}</ol></div></header>
		{sitting.helped && <p className="cc-brief" role="status">You looked something up, so this one is practice now. Finish it to see what to work on. The next one counts again.</p>}
		{set.brief && <p className="cc-brief"><CodeSpans text={set.brief} /></p>}
		<AnswerBoard activity={activity} checked={false} onAnswer={heard} onEnter={() => answer(true)} />
		<div className="cb-actions"><Button variant="primary" glyph="right" disabled={!ready} onClick={() => answer(true)}>{last ? "Answer and finish" : "Answer and go on"}</Button><Button variant="ghost" onClick={() => answer(false)}>I don't know</Button></div>
	</article>;
}

/** How a sitting went, and every answer with the lines that settle it. */
function Results({ unit, sitting, words }: { unit: CourseUnit; sitting: Sitting; words: Words }) {
	const { standing, now, go } = useStudy();
	const page = useArrival<HTMLElement>(`${sitting.set}-${sitting.at}`);
	const next = useNext();
	const set = unit.checkpoint.find((one) => one.id === sitting.set);
	const { needed, passed } = resultOf(sitting);
	const score = scoreWords(sitting.credits);
	// An update can have given the set other questions since. What was never asked was not missed either.
	const asked = set?.activities.filter((one) => Object.hasOwn(sitting.credits, one.id)) ?? [];
	const gone = Object.keys(sitting.credits).length - asked.length;
	const state = standing.units.find((one) => one.unit === unit)!;
	const revisit = passed ? [] : lessonsToRevisit(unit, sitting);
	const opens = state.next.from <= now ? "The next one asks different questions." : `The next one opens ${whenOpens(state.next.from, now)}, so that it asks what you know and not what you just saw.`;
	const [title, text] = sitting.helped ? [`Practice: ${score}`, `You looked something up on the way, so this shows nothing yet. It does tell you what to work on. ${opens}`]
		: !passed ? [`${score}, and it takes ${needed}`, `This unit is not shown yet, and nothing is lost: every question below comes with the lines that settle it. ${opens}`]
		: sitting.purpose === "recall" ? [`Still there: ${score}`, `You answered this from memory, after showing it ${ago(state.shownAt!, sitting.endedAt!)}.`]
		: isRecalled(unit) ? [`Shown: ${score}`, `You answered these without help, and you had not seen them before. More questions about this unit come ${state.next.from > now ? whenOpens(state.next.from, now) : "later"}, to see what stays.`]
		: [`Shown: ${score}`, "You worked out what a change needs, without help, in code nobody walked you through."];
	return <article ref={page} tabIndex={-1} className="cc-page" aria-label="How the checkpoint went">
		<header className="cc-head"><Eyebrow muted><button type="button" className="cc-up" onClick={() => go({ unit: unit.id })}><KeatingGlyph name="left" size={12} /><span><CodeSpans text={unit.title} /></span></button></Eyebrow></header>
		<header><h2>{title}</h2><p>{text}</p></header>
		{asked.length > 0 && <ol className="cc-results">{asked.map((activity, at) => {
			const credit = sitting.credits[activity.id]!;
			const isFirstMissed = asked.findIndex((one) => sitting.credits[one.id]! < 1) === at;
			return <li key={activity.id} data-result={credit >= 1 ? "correct" : "wrong"}><details open={isFirstMissed}>
				<summary><KeatingGlyph name={credit >= 1 ? "check" : "x"} size={14} label={credit >= 1 ? "Right" : credit > 0 ? "Partly right" : "Missed"} /><span><CodeSpans text={promptOf(activity)} /></span></summary>
				<div>{credit < 1 && words[activity.id] && <p className="cb-faint">You said: {words[activity.id]}</p>}<Solution activity={activity} /></div>
			</details></li>;
		})}</ol>}
		{gone > 0 && <p className="cb-faint">This code has changed since, and {plural(gone, "question")} went with it.</p>}
		<section className="cc-after"><Eyebrow muted>Next</Eyebrow>
			{passed ? <><p><CodeSpans text={next.title} /></p><div className="cb-actions"><Button variant="primary" glyph="right" onClick={next.run ?? (() => go({}))}>{next.run ? next.label : "Back to the course"}</Button></div></>
				: <><p>{revisit.length ? "These lessons opened the code you missed." : "Go through the answers while the questions are fresh."}</p><div className="cb-actions">
					{revisit.map((lesson, at) => <Button key={lesson.id} variant={at ? "outline" : "primary"} glyph="book" onClick={() => go({ lesson: lesson.id, step: lesson.activities[0]!.id })}><CodeSpans text={lesson.title} /></Button>)}
					<Button variant={revisit.length ? "ghost" : "primary"} onClick={() => go({ unit: unit.id })}>Back to the unit</Button></div></>}
		</section>
	</article>;
}

/** The questions that decide whether a unit has been shown: one at a time, forward only, and nothing said about an answer until the last one. */
export function Checkpoint({ unit }: { unit: CourseUnit }) {
	const desk = useDesk();
	const { course, record, standing, change, go } = useStudy();
	const [review, setReview] = useState<{ sitting: Sitting; words: Words }>();
	const words = useRef<Record<string, string>>({});
	const page = useArrival<HTMLElement>(`${unit.id}-check`);
	const state = standing.units.find((one) => one.unit === unit)!;
	const sitting = state.open;
	const asked = askedNow(state);
	if (sitting && asked) {
		const { set, position } = asked;
		return <Asked key={`${set.id}-${position}`} unit={unit} set={set} sitting={sitting} position={position} finished={({ credit, words: said }) => {
			const activity = set.activities[position]!;
			const at = Date.now();
			words.current = { ...words.current, [activity.id]: said };
			if (activity.kind === "question") desk.answered(activity.question, credit, sitting.helped === true);
			const after = withSittingAnswer(record, unit, activity.id, credit, at);
			change((current) => withSittingAnswer(current, unit, activity.id, credit, at));
			const ended = after.sittings[unit.id]!.find((one) => one.at === sitting.at && one.endedAt !== undefined);
			if (!ended) return;
			setReview({ sitting: ended, words: words.current });
			void recordCheckpoint(desk.repo, set, ended, words.current).catch(() => { /* Progress here is kept separately, so nothing is lost. */ });
			words.current = {};
			const isFinished = record.finishedAt === undefined && withFinish(after, course, at).finishedAt !== undefined;
			playCue(isFinished ? "course.complete" : resultOf(ended).passed ? "course.activity.complete" : "quiz.complete");
		}} />;
	}
	if (review) return <Results unit={unit} sitting={review.sitting} words={review.words} />;
	return <article ref={page} tabIndex={-1} className="cc-page" aria-label="Checkpoint">
		<header className="cc-head"><Eyebrow muted><button type="button" className="cc-up" onClick={() => go({ unit: unit.id })}><KeatingGlyph name="left" size={12} /><span><CodeSpans text={unit.title} /></span></button></Eyebrow></header>
		<header><h2>Can you do it without the lessons?</h2><p className="cb-lede">You will be asked to <CodeSpans text={unit.outcome} />.</p></header>
		<CheckPanel standing={state} />
		{state.latest && <p><button type="button" className="cb-link" onClick={() => setReview({ sitting: state.latest!, words: {} })}>See how the last one went, with the right answers</button></p>}
	</article>;
}
