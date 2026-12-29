import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { UiQuestionGroupResponse } from "@keating/learner-contracts";
import { recallOpensAt } from "../../../../shared/evidence";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Prose } from "../../design-system/kit";
import type { CourseEvidence, CourseSource, MaterialQuestion, Passage } from "../../keating/self-paced/contract";
import { Key, MutatedLine, QuestionBody } from "../codebase/QuestionCard";
import { MarkdownBlock } from "../MarkdownBlock";
import { Attempt } from "./Attempt";
import { LinesLink, Passages } from "./Source";
import { useTask } from "./words";

export interface QuestionProps {
	heading: string;
	question: MaterialQuestion;
	/** Answers to it so far, oldest first. */
	attempts: readonly CourseEvidence[];
	/** The places in the source that settle it. */
	passages: readonly Passage[];
	source: CourseSource;
	/** What an answer counts as, when that is worth a word before it is given. */
	note?: ReactNode;
	/** Saves an answer and settles it. */
	onSubmit(response: UiQuestionGroupResponse, isHinted: boolean): Promise<unknown>;
	onChanged(): void;
}

/** A question with a key: answered with its own controls, settled at once, and shown with what proves the answer. */
export function KeyedQuestion({ heading, question, attempts, passages, source, note, onSubmit, onChanged, isDone, now }: QuestionProps & {
	/** The activity is complete: there is nothing left to give away. */
	isDone: boolean;
	now: number;
}) {
	const last = attempts.at(-1);
	const [again, setAgain] = useState<string>();
	const [isReady, setReady] = useState(false);
	const { isBusy, error, run } = useTask(onChanged);
	const given = useRef<UiQuestionGroupResponse | undefined>(undefined);
	const isHinted = useRef(false);
	const verdict = useRef<HTMLDivElement>(null);
	const heard = useCallback((response: UiQuestionGroupResponse | undefined) => { given.current = response; setReady(response !== undefined); }, []);
	// After some hours a question is worth asking again, so its answer is put away.
	const shown = last?.response && again !== last.id && (isDone || now < recallOpensAt(last.at)) ? last : undefined;
	const seen = useRef(shown?.id);
	const isNew = shown !== undefined && shown.id !== seen.current;
	useEffect(() => {
		if (!isNew) return;
		seen.current = shown.id;
		verdict.current?.focus({ preventScroll: true });
	}, [isNew, shown?.id]);

	const check = () => {
		const response = given.current;
		if (response && !isBusy) void run(() => onSubmit(response, isHinted.current), "Your answer could not be saved. It is still here, so try again.");
	};
	const isRight = shown?.verdict === "met";
	return <section className="self-paced__question sp-keyed cb-question" aria-label={heading}>
		<h4>{heading}</h4>
		<QuestionBody key={shown?.id ?? `open-${last?.id}`} question={{ id: question.id, question, ...question.about }} checked={shown !== undefined} given={shown?.response} onAnswer={heard} onEnter={check} onHint={() => { isHinted.current = true; }} />
		{!shown ? <footer className="lesson-foot sp-footer">
			<small>{last ? `You answered this before${last.verdict === "met" ? ", correctly" : ""}. ` : ""}{note}</small>
			<Button variant="primary" busy={isBusy} disabled={isBusy || !isReady} onClick={check}>Check</Button>
		</footer> : <div ref={verdict} className="cb-verdict" role="status" tabIndex={-1} data-result={isRight ? "correct" : "wrong"}>
			<p><KeatingGlyph name={isRight ? "check" : "x"} size={14} /> <b>{isRight ? "Right." : shown.verdict === "partly" ? "Partly right." : "Not quite."}</b></p>
			{!isRight && <Key question={question} />}
			{question.explanation && <Prose><MarkdownBlock content={question.explanation} /></Prose>}
			{question.about?.mutation && <MutatedLine {...question.about.mutation} />}
			{question.about && <p>{question.about.citations.map((at, index) => <span key={index}>{index > 0 && ", "}<LinesLink source={source} at={at} /></span>)}</p>}
			<Passages passages={passages} source={source} />
			{shown.kind === "assisted" && <p className="cb-faint">Something that helps was in view, or you saw the answer not long ago, so this counts as answered with help.</p>}
			{attempts.length > 1 && <details><summary>Earlier answers ({attempts.length - 1})</summary><ol className="self-paced__attempts">{attempts.slice(0, -1).map((record) => <Attempt key={record.id} record={record} />)}</ol></details>}
			<div className="self-paced__actions"><Button variant="ghost" glyph="undo" onClick={() => { isHinted.current = false; setAgain(shown.id); }}>Answer it again</Button></div>
		</div>}
		{error && <p className="self-paced__alert" role="alert">{error}</p>}
	</section>;
}
