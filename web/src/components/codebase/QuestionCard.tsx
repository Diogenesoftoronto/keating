import { useCallback, useMemo, useRef, useState } from "react";
import { gradeQuestionResponse, sourceCitationLabel, type UiQuestionGroupResponse } from "@keating/learner-contracts";
import type { CodebaseQuestion } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button } from "../../design-system/kit";
import { answerText } from "../../keating/codebase/grade";
import { QUESTION_KIND_LABELS } from "../../keating/codebase/practice";
import { repositoryTopic } from "../../keating/codebase/topic";
import { Question } from "../../keating/openui/shared-renderer";
import { playCue } from "../../keating/sound/cue";
import { answerCue } from "../../keating/sound/cue-ids";
import { CodeSpans, withoutCodeSpans } from "../lesson/CodeSpans";
import { OpenSourceContext, SourceCitations } from "../lesson/SourceCitations";
import { CodeExcerpt, type CodeTone } from "./code-text";
import { CodeProse } from "./CodeProse";
import { useDesk } from "./desk";
import { WrittenWords } from "./WrittenWords";

/** Lines of the snippet a question can be answered by pointing at, when its choices are lines. */
function lineChoices(question: CodebaseQuestion): Map<number, string> | undefined {
	if (question.kind !== "bug-hunt" || !question.code) return undefined;
	const lines = new Map<number, string>();
	for (const choice of question.question.choices ?? []) {
		const line = Number(/(\d+)/.exec(choice.id)?.[1]);
		if (!line) return undefined;
		lines.set(line, choice.id);
	}
	return lines.size ? lines : undefined;
}

/** The right answer spelled out, for the kinds whose own controls cannot show it. */
function Key({ question }: { question: CodebaseQuestion }) {
	const { kind, items, choices, correctAnswers, correctMatches } = question.question;
	if (kind === "ordering") return <ol className="cb-key">{correctAnswers?.map((item) => <li key={item}><CodeSpans text={item} /></li>)}</ol>;
	if (kind !== "matching") return null;
	return <dl className="cb-key">{items?.map((item, index) => <div key={item}><dt><CodeSpans text={item} /></dt><dd><CodeSpans text={choices?.find((choice) => choice.id === correctMatches?.[index])?.label ?? ""} /></dd></div>)}</dl>;
}

export interface QuestionCardProps {
	question: CodebaseQuestion;
	/** Shown again after it was answered: nothing is recorded twice. */
	answered?: number;
	onAnswered(credit: number): void;
	next?: { label: string; onNext(): void };
}

/** One question about the code: answered, checked against the index, and settled by the lines that prove it. */
export function QuestionCard({ question, answered, onAnswered, next }: QuestionCardProps) {
	const desk = useDesk();
	/** The answer as it stands. Held aside: only whether it is complete changes what is shown. */
	const response = useRef<UiQuestionGroupResponse | undefined>(undefined);
	const [ready, setReady] = useState(false);
	const [skipped, setSkipped] = useState(false);
	const [pickedLine, setPickedLine] = useState<number>();
	const verdict = useRef<HTMLDivElement>(null);
	const lines = useMemo(() => lineChoices(question), [question]);
	const checked = answered !== undefined;
	const { mutation, code } = question;
	const heard = useCallback((value: UiQuestionGroupResponse, isReady: boolean) => { response.current = value; setReady(isReady); }, []);

	function settle(credit: number, answer: string) {
		desk.answered(question, credit);
		onAnswered(credit);
		void import("../../hooks/keating-storage").then(({ keatingStorage }) => keatingStorage.recordQuestionCheck({
			topic: repositoryTopic(desk.repo), question: question.question.prompt, answer, score: credit, grading: "auto",
		})).catch(() => { /* Progress on this repository is kept separately, so nothing is lost here. */ });
		requestAnimationFrame(() => verdict.current?.focus({ preventScroll: false }));
	}
	function check() {
		const chosen: UiQuestionGroupResponse | undefined = lines ? pickedLine === undefined ? undefined : { questionId: question.question.id, type: "choice", optionIds: [lines.get(pickedLine)!] } : response.current;
		if (!chosen || (!lines && !ready)) return;
		const credit = gradeQuestionResponse(question.question, chosen) ?? 0;
		playCue(answerCue(credit));
		settle(credit, answerText(question.question, chosen));
	}

	const tones = useMemo(() => {
		const marks = new Map<number, CodeTone>();
		if (!checked || !mutation) return marks;
		if (pickedLine && pickedLine !== mutation.line) marks.set(pickedLine, "wrong");
		return marks.set(mutation.line, "right");
	}, [checked, mutation, pickedLine]);
	const right = answered === 1;

	return <article className="cb-question" data-kind={question.kind} aria-label={QUESTION_KIND_LABELS[question.kind].name}>
		{code && !lines && <CodeExcerpt text={code.text} path={code.path} language={code.language} startLine={code.startLine} tones={tones} label={`Code for this question, from ${code.path}`} />}
		{lines ? <>
			<p className="cb-prompt" id={`${question.id}-prompt`}><CodeSpans text={question.question.prompt} /></p>
			<CodeExcerpt text={code!.text} path={code!.path} language={code!.language} startLine={code!.startLine} tones={tones} label={withoutCodeSpans(question.question.prompt)}
				onPick={(line) => { if (lines.has(line)) setPickedLine(line); }} picked={pickedLine} disabled={checked} />
			{!checked && <p className="cb-faint">{pickedLine ? `Line ${pickedLine} chosen.` : "Choose the line you think was changed."}</p>}
		</> : <div className="lesson-frame"><Question node={question.question} disabled={checked} hideSubmit checked={checked} onAdvance={check} onResponseChange={heard} /></div>}
		{!checked ? <div className="cb-actions">
			<Button variant="primary" disabled={lines ? pickedLine === undefined : !ready} onClick={check}>Check</Button>
			<Button variant="ghost" onClick={() => { setSkipped(true); settle(0, "I don't know"); }}>I don't know</Button>
		</div> : <div ref={verdict} className="cb-verdict" role="status" tabIndex={-1} data-result={right ? "correct" : "wrong"}>
			<p><KeatingGlyph name={right ? "check" : skipped ? "bulb" : "x"} size={14} /> <b>{right ? "Right." : skipped ? "Here is the answer." : "Not quite."}</b> {question.question.explanation && <CodeProse text={question.question.explanation} from={question.citations[0] && { path: question.citations[0].path, line: question.citations[0].startLine }} />}</p>
			{!right && <Key question={question} />}
			{mutation && <dl className="cb-mutation"><div data-tone="removed"><dt>Written as</dt><dd><code>{mutation.original.trim()}</code></dd></div><div data-tone="added"><dt>Changed to</dt><dd><code>{mutation.mutated.trim()}</code></dd></div></dl>}
			{question.quotes?.map((quote) => <WrittenWords key={quote.text} {...quote} now={desk.now} />)}
			{question.citations.length > 0 && <OpenSourceContext.Provider value={(citation) => desk.open(citation)}><SourceCitations citations={question.citations.map(({ path, startLine, endLine }) => ({ path, startLine, endLine }))} /></OpenSourceContext.Provider>}
			<div className="cb-actions">
				{next && <Button variant="primary" glyph="right" onClick={next.onNext}>{next.label}</Button>}
				{!right && <Button variant="ghost" glyph="message" onClick={() => {
					const [proof] = question.citations;
					desk.ask({ ...(proof ? { lines: { path: proof.path, startLine: proof.startLine, endLine: proof.endLine } } : {}), text: `I was asked: "${question.question.prompt}" ${skipped ? "I did not know." : "I got it wrong."} Help me see it from ${proof ? sourceCitationLabel(proof) : question.quotes ? "what its makers wrote" : "the code"}, one step at a time.` });
				}}>Work through it with Keating</Button>}
			</div>
		</div>}
	</article>;
}
