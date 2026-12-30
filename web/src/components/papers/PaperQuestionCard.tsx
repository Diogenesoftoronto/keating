import { useCallback, useEffect, useRef, useState } from "react";
import { gradeQuestionResponse, type UiQuestionGroupResponse } from "@keating/learner-contracts";
import type { PaperQuestion, Passage } from "../../../../shared/papers/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button } from "../../design-system/kit";
import { answerText } from "../../keating/codebase/grade";
import { wasHelped } from "../../keating/codebase/help";
import { Question } from "../../keating/openui/shared-renderer";
import { originOf, QUESTION_KINDS } from "../../keating/papers/practice";
import { withAnswer, withMark } from "../../keating/papers/progress";
import { quoteFrom, sectionName } from "../../keating/papers/reading";
import { recordAnswer } from "../../keating/papers/records";
import { playCue } from "../../keating/sound/cue";
import { answerCue } from "../../keating/sound/cue-ids";
import { usePaperDesk } from "./desk";

/** Who gives an answer back this soon after seeing it shows that they saw it. */
const FRESH_MS = 10 * 60_000;

/** The right answer spelled out, for the kinds whose own controls cannot show it. */
function Key({ question }: { question: PaperQuestion }) {
	const { kind, items, choices, correctAnswers, correctMatches } = question.question;
	if (kind === "ordering") return <ol className="pp-key">{correctAnswers?.map((item) => <li key={item}>{item}</li>)}</ol>;
	if (kind !== "matching" && kind !== "classification") return null;
	return <dl className="pp-key">{items?.map((item, index) => <div key={item}><dt>{item}</dt><dd>{choices?.find((choice) => choice.id === correctMatches?.[index])?.label}</dd></div>)}</dl>;
}

/** The words of the paper that settle a question, each with the way to its page. */
export function Passages({ passages, leave }: { passages: readonly Passage[]; leave?(): void }) {
	const { goTo } = usePaperDesk();
	return <ul className="pp-passages">{passages.map((passage) => <li key={`${passage.page} ${passage.quote}`}>
		<blockquote>{passage.quote}</blockquote>
		<button type="button" className="pp-link" onClick={() => { leave?.(); goTo(passage); }}>Show it on p. {passage.page}</button>
	</li>)}</ul>;
}

export interface PaperQuestionCardProps {
	question: PaperQuestion;
	/** What the answer was worth, once it is given. */
	answered?: number;
	onAnswered(credit: number): void;
	next: { label: string; onNext(): void };
	leave(): void;
}

/** One question about the paper: answered without the text in view, then settled by the words that decide it. */
export function PaperQuestionCard({ question, answered, onAnswered, next, leave }: PaperQuestionCardProps) {
	const { paper, progress, change, help, ask, tutor } = usePaperDesk();
	/** The answer as it stands. Held aside: only whether it is complete changes what is shown. */
	const response = useRef<UiQuestionGroupResponse | undefined>(undefined);
	const [ready, setReady] = useState(false);
	const [skipped, setSkipped] = useState(false);
	const [fresh, setFresh] = useState(false);
	const verdict = useRef<HTMLDivElement>(null);
	const checked = answered !== undefined;
	const helped = checked && progress.answers[question.id]?.helped === true;
	const heard = useCallback((value: UiQuestionGroupResponse, complete: boolean) => { response.current = complete ? value : undefined; setReady(complete); }, []);
	useEffect(() => { if (!checked) help.ask(question.id); }, [help, question.id, checked]);

	function settle(credit: number, answer: string) {
		const seen = Date.now() - (progress.answers[question.id]?.answeredAt ?? 0) < FRESH_MS;
		const withHelp = seen || wasHelped(help.since(question.id));
		help.settle(question.id);
		setFresh(seen);
		const section = question.section === undefined ? undefined : paper.sections[question.section];
		change((current) => {
			const next = withAnswer(current, question, credit, withHelp, Date.now());
			// A right answer from memory is the one thing here that checks a section.
			return section && credit >= 1 && !withHelp ? withMark(next, section.id, "checked") : next;
		});
		onAnswered(credit);
		void recordAnswer(paper.meta.title, { question: question.question.prompt, answer, credit, helped: withHelp }).catch(() => { /* The answer is kept with the paper as well, so nothing is lost here. */ });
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
	const [proof] = question.passages;

	return <article className="pp-question" data-kind={question.kind} aria-label={QUESTION_KINDS[question.kind].name}>
		<div className="lesson-frame"><Question node={question.question} disabled={checked} hideSubmit checked={checked} onAdvance={check} onResponseChange={heard} /></div>
		{!checked ? <>
			<div className="pp-actions"><Button variant="primary" disabled={!ready} onClick={check}>Check</Button><Button variant="ghost" onClick={() => { setSkipped(true); settle(0, "I don't know"); }}>I don't know</Button></div>
			<p className="pp-faint">{originOf(question, progress.made, paper.prepared ? paper.entry : undefined)}</p>
		</> : <div ref={verdict} className="pp-verdict" role="status" tabIndex={-1} data-result={right ? "correct" : "wrong"}>
			<p><KeatingGlyph name={right ? "check" : skipped ? "bulb" : "x"} size={14} /> <b>{right ? "Right." : skipped ? "Here is the answer." : answered > 0 ? "Partly right." : "Not quite."}</b> {question.question.explanation}</p>
			{!right && <Key question={question} />}
			<Passages passages={question.passages} leave={leave} />
			{helped && right && <p className="pp-faint">{fresh ? "You saw the answer not long ago" : "The paper or Keating was in view"}, so this counts as answered with help.</p>}
			<div className="pp-actions">
				<Button variant="primary" glyph="right" onClick={next.onNext}>{next.label}</Button>
				{!right && tutor && proof && <Button variant="ghost" glyph="message" onClick={() => {
					const section = paper.sections[question.section ?? 0];
					leave();
					ask({ quote: quoteFrom(paper.key, proof.page, section ? sectionName(section) : "", proof.quote), text: `I was asked: "${question.question.prompt}" ${skipped ? "I did not know." : "I got it wrong."} Help me see it from this passage, one step at a time.` });
				}}>Work through it with Keating</Button>}
			</div>
		</div>}
	</article>;
}
