import { useEffect, useMemo, useRef, useState } from "react";
import type { UiDocumentNode } from "@keating/learner-contracts";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, EmptyState, Note } from "../../design-system/kit";
import type { CodeTexts } from "../../keating/codebase/library";
import { ACTIVITY_LABELS, completionCondition, RIGHT_ANSWERS, type ActivityMaterial, type ActivityProgress, type CourseEvidence, type CourseSource, type SelfPacedCourse, type Verdict } from "../../keating/self-paced/contract";
import { compareAnswer, hasFreshNotes, isAnswerFresh, recordOutcome, recordRead, reviewAnswer, sawNotes, submitAnswer } from "../../keating/self-paced/controller";
import { prepareAgain } from "../../keating/self-paced/jobs";
import { canSettle, documentOf, isKeyed, outcomeOf, verdictOf, type Outcome } from "../../keating/self-paced/questions";
import { selfPacedStore as store } from "../../keating/self-paced/store";
import { SharedUiDocumentRenderer } from "../../keating/openui/shared-renderer";
import { playCue } from "../../keating/sound/cue";
import { answerCue } from "../../keating/sound/cue-ids";
import { FilesProvider } from "../codebase/desk";
import { LessonFrame } from "../lesson/LessonFrame";
import { Attempt } from "./Attempt";
import { KeyedQuestion } from "./KeyedQuestion";
import { OpenQuestion } from "./OpenQuestion";
import { Explanation, pointedAt } from "./Source";
import { useTask } from "./words";

const CREDIT: Record<Verdict, number> = { met: 1, partly: 0.5, "not-met": 0 };
const sound = <Answer extends CourseEvidence>(answer: Answer): Answer => {
	if (answer.verdict) playCue(answerCue(CREDIT[answer.verdict]));
	return answer;
};

/** Something to do that is not a question. One with tests says for itself whether it is right; a model is there to be played with. */
function Exercise({ node, material, attempts, onOutcome }: { node: UiDocumentNode; material: ActivityMaterial; attempts: readonly CourseEvidence[]; onOutcome(outcome: Outcome): void }) {
	const document = useMemo(() => documentOf(node, material.id.replace(/[^\w.:-]/g, "-"), material.preparedAt), [node, material]);
	const solved = attempts.findLast(({ verdict }) => verdict === "met");
	return <div className="sp-exercise">
		<SharedUiDocumentRenderer document={document} onAction={node.type === "simulation" ? undefined : ({ intent, humanFriendlyMessage }) => {
			const outcome = outcomeOf(node, intent, humanFriendlyMessage);
			if (outcome) onOutcome(outcome);
			return outcome !== undefined;
		}} />
		{solved && <p className="self-paced__hint" role="status"><KeatingGlyph name="check" size={14} /> You solved this{solved.kind === "assisted" ? ", with help" : ""}.</p>}
	</div>;
}

/** The files that code in a course about a repository was cut from. What reads them comes with the first such course. */
function useRepositoryFiles({ repository }: CourseSource): CodeTexts | undefined {
	const key = repository?.key;
	const [files, setFiles] = useState<CodeTexts>();
	useEffect(() => {
		if (!key) return;
		let isGone = false;
		void import("../../keating/self-paced/repository").then(({ filesOf }) => filesOf(key)).then((found) => { if (!isGone) setFiles(found); }).catch(() => undefined);
		return () => { isGone = true; };
	}, [key]);
	return files;
}

export type AfterActivity = { title: string; go: () => void } | { waiting: string } | undefined;

export interface ActivityWorkProps {
	course: SelfPacedCourse;
	item: ActivityProgress;
	material?: ActivityMaterial;
	evidence: readonly CourseEvidence[];
	/** Other questions for this activity are on their way. */
	isChanging: boolean;
	now: number;
	after?: AfterActivity;
	onChanged(): void;
}

/** One activity, opened: what to read, what to do, what to answer, and what came of it. */
export function ActivityWork({ course, item, material, evidence, isChanging, now, after, onChanged }: ActivityWorkProps) {
	const { activity } = item;
	const isAssessed = activity.kind !== "learn";
	const isDone = item.state === "done";
	// The notes stay closed until they are asked for. What they say makes an answer one with help.
	const [isNotesOpen, setNotesOpen] = useState(!isAssessed);
	const { isBusy, error, run } = useTask(onChanged);
	const latest = useRef(evidence);
	latest.current = evidence;
	const files = useRepositoryFiles(course.source);
	const isSeen = sawNotes(new Set([activity.id]), evidence, now);
	/** Notes that were read before are on the screen again. Whatever asks about them from memory has to wait anew. */
	const isReread = material !== undefined && !isAssessed && isDone && !isSeen;
	useEffect(() => { if (isReread) recordRead(store(), course.id, activity.id).then(onChanged, () => undefined); }, [isReread, course.id, activity.id]);
	if (!material) return <EmptyState role="status" heading="This activity is not prepared yet.">It appears here as soon as it is ready.</EmptyState>;

	const { source } = course;
	const { questions, components = [] } = material;
	const own = evidence.filter((record) => record.activityId === activity.id);
	const to = (id: string) => own.filter(({ questionId }) => questionId === id);
	const help = (hintShown = false) => ({ hintShown, materialVisible: isAssessed && isNotesOpen });
	const where = { courseId: course.id, activityId: activity.id };
	const isFresh = hasFreshNotes(course, activity, evidence, now);
	const headingOf = (index: number) => isAssessed ? `Question ${index + 1}` : questions.length > 1 ? `Check yourself, question ${index + 1} (optional)` : "Check yourself (optional)";
	const noteOn = (id: string) => !isAssessed ? undefined
		: isNotesOpen ? "The notes are open, so this counts as “with help”."
		: isFresh ? "You saw the notes not long ago, so answers count as “with help” for now."
		: isAnswerFresh(id, evidence, now) ? "You saw what answers this not long ago, so it counts as “with help” for now."
		: undefined;
	const showNotes = () => {
		setNotesOpen(!isNotesOpen);
		if (!isNotesOpen && !isSeen) void run(() => recordRead(store(), course.id, activity.id), "That the notes were opened could not be saved.");
	};
	/** A run that comes no further than the one before is not worth a line of its own. */
	const record = (node: UiDocumentNode, outcome: Outcome) => {
		const before = latest.current.findLast(({ questionId }) => questionId === node.id);
		if (outcome.credit !== undefined && before?.verdict === verdictOf(outcome.credit)) return;
		void run(() => recordOutcome(store(), { ...where, help: help(), outcome }, node), "Your work could not be saved. Run it again.");
	};
	const gone = own.filter(({ questionId, answer }) => questionId && answer && !questions.some(({ id }) => id === questionId) && !components.some(({ id }) => id === questionId));

	return <FilesProvider value={files}><LessonFrame className="self-paced__work k-reveal" glyph={isAssessed ? "edit" : "book"} title={activity.title} kind={ACTIVITY_LABELS[activity.kind]}
		tools={isAssessed && <Button size="sm" variant="ghost" aria-expanded={isNotesOpen} onClick={showNotes}>{isNotesOpen ? "Hide the notes" : "Show the notes"}</Button>}>
		<p className="self-paced__hint">{completionCondition(activity.kind).description}{isAssessed && !isDone && item.right > 0 && ` ${item.right} of ${RIGHT_ANSWERS} so far.`}</p>
		{material.groundedIn === "model-knowledge" ? <Note>Prepared from what the model knows about the source, not from text you supplied. Check details against the source.</Note>
			: material.groundedIn === "repository" && isNotesOpen && <p className="self-paced__hint">Keating wrote this after reading the code. The code itself, and what it says of it, can be checked line by line.</p>}
		{isNotesOpen && <Explanation material={material} source={source} />}

		{!isAssessed && !isDone && <div className="self-paced__actions">
			<Button variant="primary" glyph="check" disabled={isBusy} onClick={() => void run(() => recordRead(store(), course.id, activity.id), "Could not save that. Try again.")}>Mark as read</Button>
		</div>}

		{components.map((node) => <Exercise key={node.id} node={node} material={material} attempts={to(node.id)} onOutcome={(outcome) => record(node, outcome)} />)}
		{questions.map((question, index) => {
			const shared = {
				heading: headingOf(index), question, attempts: to(question.id), passages: pointedAt(question.from, material), source, note: noteOn(question.id), onChanged,
			};
			return isKeyed(question)
				? <KeyedQuestion key={question.id} {...shared} isDone={isDone} now={now} onSubmit={async (response, isHinted) => sound(await submitAnswer(store(), { ...where, response, help: help(isHinted) }, material))} />
				: <OpenQuestion key={question.id} {...shared} courseId={course.id}
					onSubmit={async (answer, isHinted, onSaved) => sound(await submitAnswer(store(), { ...where, response: { questionId: question.id, type: "text", answer }, help: help(isHinted) }, material, { onSaved }))}
					onRead={async (answer) => sound(await reviewAnswer(store(), answer, question))} onCompare={(answer, verdict) => compareAnswer(store(), answer, verdict)} />;
		})}
		{gone.length > 0 && <details><summary>Answers to earlier questions ({gone.length})</summary>
			<ol className="self-paced__attempts">{gone.map((answer) => <Attempt key={answer.id} record={answer}>{answer.prompt && <p className="self-paced__hint">Asked: {answer.prompt}</p>}</Attempt>)}</ol></details>}

		{isAssessed && !isDone && course.status === "active" && (isChanging ? <p className="self-paced__hint" role="status">Other questions are being prepared. These stay until they are ready.</p> : <>
			{!canSettle(material) && <Note>These questions are from before Keating could settle answers by a key. What you write is kept, but only other questions can complete this activity now.</Note>}
			<div className="self-paced__actions">
				<Button variant={canSettle(material) ? "ghost" : "primary"} glyph="refresh" disabled={isBusy} onClick={() => void run(() => prepareAgain(store(), course, activity.id, Date.now()), "Other questions could not be asked for. Try again.")}>Ask other questions</Button>
				<small>These took {material.tokens.toLocaleString()} tokens of your course limit. Others are taken from it too.</small>
			</div></>)}
		{error && <p className="self-paced__alert" role="alert">{error}</p>}
		{isDone && after && ("go" in after
			? <div className="self-paced__actions k-reveal"><Button variant="primary" onClick={after.go}>Next: {after.title} <KeatingGlyph name="right" size={14} /></Button></div>
			: <p className="self-paced__hint k-reveal">{after.waiting}</p>)}
	</LessonFrame></FilesProvider>;
}
