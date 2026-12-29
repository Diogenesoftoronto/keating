import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { UiQuestionGroupResponse } from "@keating/learner-contracts";
import type { CheckedActivity } from "../../../../../shared/codebase/index.js";
import { isComplete, rightAnswer, startingAnswer, type Answer } from "../../../keating/codebase/course-answers";
import { CodeSpans } from "../../lesson/CodeSpans";
import { QuestionBody } from "../QuestionCard";
import { ArrangeBoard } from "./ArrangeBoard";
import { ImpactBoard } from "./ImpactBoard";
import { WireBoard } from "./WireBoard";

export interface AnswerBoardProps {
	activity: CheckedActivity;
	/** Marks what is right and what is not. */
	checked: boolean;
	/** Opens with the right answer in place, for something answered before. */
	solved?: boolean;
	/** The answer as it stands, or undefined while there is nothing to check. Hold it in a ref. */
	onAnswer(answer: Answer | undefined): void;
	/** Enter was pressed on a complete answer. */
	onEnter?(): void;
}

/** The answer of a board, held aside: only whether there is one changes what the page around it shows. */
export function useAnswer(): { held: RefObject<Answer | undefined>; ready: boolean; heard(answer: Answer | undefined): void } {
	const held = useRef<Answer | undefined>(undefined);
	const [ready, setReady] = useState(false);
	const heard = useCallback((answer: Answer | undefined) => { held.current = answer; setReady(answer !== undefined); }, []);
	return { held, ready, heard };
}

/** Anything a checkpoint can ask, with the controls to answer it. The same boards stand in the lessons. */
export function AnswerBoard({ activity, checked, solved = false, onAnswer, onEnter }: AnswerBoardProps) {
	if (activity.kind === "question") return <AskedQuestion {...{ activity, checked, onAnswer, onEnter }} />;
	return <Board {...{ activity, checked, solved, onAnswer }} />;
}

function AskedQuestion({ activity, checked, onAnswer, onEnter }: Pick<AnswerBoardProps, "checked" | "onAnswer" | "onEnter"> & { activity: Extract<CheckedActivity, { kind: "question" }> }) {
	const heard = useCallback((response: UiQuestionGroupResponse | undefined) => onAnswer(response && { kind: "question", response }), [onAnswer]);
	// Only a checkpoint asks one here, and it wants to know what can be done without help. So it offers no hint.
	const question = useMemo(() => ({ ...activity.question, question: { ...activity.question.question, hint: undefined } }), [activity]);
	return <div className="cb-question"><QuestionBody question={question} checked={checked} onAnswer={heard} onEnter={onEnter} /></div>;
}

function Board({ activity, checked, solved, onAnswer }: Pick<AnswerBoardProps, "checked" | "solved" | "onAnswer"> & { activity: Exclude<CheckedActivity, { kind: "question" }> }) {
	const [answer, setAnswer] = useState<Answer>(() => solved ? rightAnswer(activity) : startingAnswer(activity));
	useEffect(() => { onAnswer(isComplete(answer) ? answer : undefined); }, [answer, onAnswer]);
	return <div className="cb-question cc-board" data-kind={activity.kind}>
		<p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>
		{activity.kind === "arrange" && answer.kind === "arrange" && <ArrangeBoard activity={activity} order={answer.order} onOrder={(order) => setAnswer({ kind: "arrange", order })} checked={checked} />}
		{activity.kind === "wire" && answer.kind === "wire" && <WireBoard activity={activity} arrows={answer.arrows} onArrows={(arrows) => setAnswer({ kind: "wire", arrows })} checked={checked} />}
		{activity.kind === "impact" && answer.kind === "impact" && <ImpactBoard activity={activity} paths={answer.paths} onPaths={(paths) => setAnswer({ kind: "impact", paths })} checked={checked} />}
	</div>;
}
