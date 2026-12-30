import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { gradeQuestionResponse, sourceCitationLabel, type UiQuestion, type UiQuestionGroupResponse } from "@keating/learner-contracts";
import type { CodebaseQuestion } from "../../../../shared/codebase/index.js";
import { recallOpensAt } from "../../../../shared/evidence";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button } from "../../design-system/kit";
import { recordAnswer } from "../../keating/codebase/course-records";
import { answerText } from "../../keating/codebase/grade";
import { QUESTION_KIND_LABELS } from "../../keating/codebase/practice";
import { Question } from "../../keating/openui/shared-renderer";
import { playCue } from "../../keating/sound/cue";
import { answerCue } from "../../keating/sound/cue-ids";
import { CodeSpans, withoutCodeSpans } from "../lesson/CodeSpans";
import { OpenSourceContext, SourceCitations } from "../lesson/SourceCitations";
import { CodeExcerpt, type CodeTone } from "./code-text";
import { CodeProse } from "./CodeProse";
import { useDesk } from "./desk";
import { WrittenWords } from "./WrittenWords";

/** Anything that can be asked with these controls: a question out of a bank, or one with nothing but its words and a key. */
export type Askable = { id: string; question: UiQuestion } & Partial<Pick<CodebaseQuestion, "kind" | "code" | "mutation">>;

/** Lines of the snippet a question can be answered by pointing at, when its choices are lines. */
function lineChoices(question: Askable): Map<number, string> | undefined {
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
export function Key({ question: { kind, items, choices, correctAnswers, correctMatches } }: { question: UiQuestion }) {
	if (kind === "ordering" || kind === "fill_in" || kind === "blanks") return <ol className="cb-key">{correctAnswers?.map((item, at) => <li key={at}><CodeSpans text={item} /></li>)}</ol>;
	if (kind !== "matching") return null;
	return <dl className="cb-key">{items?.map((item, index) => <div key={item}><dt><CodeSpans text={item} /></dt><dd><CodeSpans text={choices?.find((choice) => choice.id === correctMatches?.[index])?.label ?? ""} /></dd></div>)}</dl>;
}

export interface QuestionBodyProps {
	question: Askable;
	/** The answer has been given and is on show. */
	checked: boolean;
	/** The answer it opens with, for one that was given before. */
	given?: UiQuestionGroupResponse;
	/** The answer as it stands, or undefined while it is not complete. Called with every change, so hold it in a ref. */
	onAnswer(response: UiQuestionGroupResponse | undefined): void;
	/** Enter was pressed on a complete answer. */
	onEnter?(): void;
	/** The hint of the question was opened. */
	onHint?(): void;
}

/** What a question asks and the controls to answer it with, and nothing about whether the answer is right until `checked`. */
export function QuestionBody({ question, checked, given, onAnswer, onEnter, onHint }: QuestionBodyProps) {
	const lines = useMemo(() => lineChoices(question), [question]);
	const [pickedLine, setPickedLine] = useState(() => given?.type === "choice" ? [...lines ?? []].find(([, choice]) => choice === given.optionIds[0])?.[0] : undefined);
	const { mutation, code } = question;
	const heard = useCallback((value: UiQuestionGroupResponse, isReady: boolean) => onAnswer(isReady ? value : undefined), [onAnswer]);
	const tones = useMemo(() => {
		const marks = new Map<number, CodeTone>();
		if (!checked || !mutation) return marks;
		if (pickedLine && pickedLine !== mutation.line) marks.set(pickedLine, "wrong");
		return marks.set(mutation.line, "right");
	}, [checked, mutation, pickedLine]);
	const pick = (line: number) => {
		const choice = lines?.get(line);
		if (!choice) return;
		setPickedLine(line);
		onAnswer({ questionId: question.question.id, type: "choice", optionIds: [choice] });
	};
	return <>
		{code && !lines && <CodeExcerpt text={code.text} path={code.path} language={code.language} startLine={code.startLine} tones={tones} label={`Code for this question, from ${code.path}`} />}
		{lines ? <>
			<p className="cb-prompt" id={`${question.id}-prompt`}><CodeSpans text={question.question.prompt} /></p>
			<CodeExcerpt text={code!.text} path={code!.path} language={code!.language} startLine={code!.startLine} tones={tones} label={withoutCodeSpans(question.question.prompt)} onPick={pick} picked={pickedLine} disabled={checked} />
			{!checked && <p className="cb-faint">{pickedLine ? `Line ${pickedLine} chosen.` : "Choose the line you think was changed."}</p>}
		</> : <div className="lesson-frame"><Question node={question.question} disabled={checked} hideSubmit checked={checked} groupResponse={given} onAdvance={onEnter} onResponseChange={heard} onHint={onHint} /></div>}
	</>;
}

/** The line a bug hunt changed, before and after. */
export function MutatedLine({ original, mutated }: NonNullable<CodebaseQuestion["mutation"]>) {
	return <dl className="cb-mutation"><div data-tone="removed"><dt>Written as</dt><dd><code>{original.trim()}</code></dd></div><div data-tone="added"><dt>Changed to</dt><dd><code>{mutated.trim()}</code></dd></div></dl>;
}

/** What settles a question, once it has been answered: the change that was made, what people wrote, and the lines. */
export function QuestionProof({ question }: { question: CodebaseQuestion }) {
	const desk = useDesk();
	const { mutation, quotes, citations } = question;
	return <>
		{mutation && <MutatedLine {...mutation} />}
		{quotes?.map((quote) => <WrittenWords key={quote.text} {...quote} now={desk.now} />)}
		{citations.length > 0 && <OpenSourceContext.Provider value={(citation) => desk.open(citation)}><SourceCitations citations={citations.map(({ path, startLine, endLine }) => ({ path, startLine, endLine }))} /></OpenSourceContext.Provider>}
	</>;
}

export interface QuestionCardProps {
	question: CodebaseQuestion;
	/** Shown again after it was answered: nothing is recorded twice. */
	answered?: number;
	/** `helped` says that a hint, the code or the tutor was in view while the question was open, or its answer not long before. */
	onAnswered(credit: number, helped: boolean): void;
	next?: { label: string; onNext(): void };
	/** Asks it once more. */
	again?(): void;
}

/** One question about the code: answered, checked against the index, and settled by the lines that prove it. */
export function QuestionCard({ question, answered, onAnswered, next, again }: QuestionCardProps) {
	const desk = useDesk();
	/** The answer as it stands. Held aside: only whether it is complete changes what is shown. */
	const response = useRef<UiQuestionGroupResponse | undefined>(undefined);
	const [ready, setReady] = useState(false);
	const [skipped, setSkipped] = useState(false);
	/** What helped with the answer, when something did. */
	const [helped, setHelped] = useState<string>();
	const verdict = useRef<HTMLDivElement>(null);
	const checked = answered !== undefined;
	const heard = useCallback((value: UiQuestionGroupResponse | undefined) => { response.current = value; setReady(value !== undefined); }, []);
	useEffect(() => { if (!checked) desk.help?.ask(question.id); }, [desk.help, question.id, checked]);

	function settle(credit: number, answer: string) {
		const help = desk.help?.since(question.id);
		const last = desk.progress.questions[question.id]?.answeredAt;
		const why = last !== undefined && Date.now() < recallOpensAt(last) ? "You saw the answer not long ago" : help?.materialVisible ? "The code, the tutor or the answer was in view" : help?.hintShown ? "You opened the hint" : undefined;
		const withHelp = why !== undefined;
		desk.help?.settle(question.id);
		setHelped(why);
		desk.answered(question, credit, withHelp);
		onAnswered(credit, withHelp);
		void recordAnswer(desk.repo, { question: question.question.prompt, answer, credit, helped: withHelp }).catch(() => { /* Progress on this repository is kept separately, so nothing is lost here. */ });
		requestAnimationFrame(() => verdict.current?.focus({ preventScroll: false }));
	}
	function check() {
		const chosen = response.current;
		if (!chosen) return;
		const credit = gradeQuestionResponse(question.question, chosen) ?? 0;
		playCue(answerCue(credit));
		settle(credit, answerText(question.question, chosen));
	}
	const right = answered === 1;

	return <article className="cb-question" data-kind={question.kind} aria-label={QUESTION_KIND_LABELS[question.kind].name}>
		<QuestionBody question={question} checked={checked} onAnswer={heard} onEnter={check} onHint={() => desk.help?.hint(question.id)} />
		{!checked ? <div className="cb-actions">
			<Button variant="primary" disabled={!ready} onClick={check}>Check</Button>
			<Button variant="ghost" onClick={() => { setSkipped(true); settle(0, "I don't know"); }}>I don't know</Button>
		</div> : <div ref={verdict} className="cb-verdict" role="status" tabIndex={-1} data-result={right ? "correct" : "wrong"}>
			<p><KeatingGlyph name={right ? "check" : skipped ? "bulb" : "x"} size={14} /> <b>{right ? "Right." : skipped ? "Here is the answer." : answered > 0 ? "Partly right." : "Not quite."}</b> {question.question.explanation && <CodeProse text={question.question.explanation} from={question.citations[0] && { path: question.citations[0].path, line: question.citations[0].startLine }} />}</p>
			{!right && <Key question={question.question} />}
			<QuestionProof question={question} />
			{helped && right && <p className="cb-faint">{helped}, so this counts as answered with help.</p>}
			<div className="cb-actions">
				{next && <Button variant="primary" glyph="right" onClick={next.onNext}>{next.label}</Button>}
				{again && <Button variant="ghost" glyph="undo" onClick={() => { desk.help?.reveal(question.id); again(); }}>Answer it again</Button>}
				{!right && <Button variant="ghost" glyph="message" onClick={() => {
					const [proof] = question.citations;
					desk.ask({ ...(proof ? { lines: { path: proof.path, startLine: proof.startLine, endLine: proof.endLine } } : {}), text: `I was asked: "${question.question.prompt}" ${skipped ? "I did not know." : "I got it wrong."} Help me see it from ${proof ? sourceCitationLabel(proof) : question.quotes ? "what its makers wrote" : "the code"}, one step at a time.` });
				}}>Work through it with Keating</Button>}
			</div>
		</div>}
	</article>;
}
