import { useMemo, useRef, useState } from "react";
import type { UiQuestion } from "@keating/learner-contracts";
import type { TraceActivity } from "../../../../../shared/codebase/index.js";
import type { EvidenceKind } from "../../../../../shared/evidence";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button } from "../../../design-system/kit";
import { NOT_KNOWN } from "../../../keating/codebase/course-answers";
import { isRested } from "../../../keating/codebase/course-progress";
import { Question } from "../../../keating/openui/shared-renderer";
import { playCue } from "../../../keating/sound/cue";
import { answerCue } from "../../../keating/sound/cue-ids";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeExcerpt, type CodeTone } from "../code-text";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { AskedAgain, Verdict, type StepProps } from "./Step";
import { useWork } from "./study";
import { capital, inWords } from "./words";

/** The calls made so far, as a trail that ends where the learner is standing. */
function Trail({ activity, reached, finished }: { activity: TraceActivity; reached: number; finished: boolean }) {
	const { open } = useDesk();
	const names = [...activity.steps.slice(0, reached + 1).map((step) => ({ symbol: step.symbol, at: step.citation })), ...(finished ? [{ symbol: activity.end.symbol, at: activity.end.citation }] : [])];
	return <ol className="cc-trail" aria-label="The path so far">{names.map(({ symbol, at }, position) => {
		const passed = finished || position < names.length - 1;
		return <li key={position} aria-current={passed ? undefined : "step"}>{passed ? <button type="button" className="cb-live" onClick={() => open({ path: at.path, startLine: at.startLine, endLine: at.endLine })}><code>{symbol}</code></button> : <code>{symbol}</code>}</li>;
	})}{!finished && <li className="cc-trail-next" aria-hidden="true">?</li>}</ol>;
}

/** Walks a real chain of calls: the learner says where it goes, and only then does the code move there. */
export function TraceStep({ unit, activity, next }: StepProps<TraceActivity>) {
	const desk = useDesk();
	const { before, settle, again } = useWork(unit, activity);
	const [rested, setRested] = useState(() => isRested(before, Date.now()));
	const [old, setOld] = useState(before !== undefined && !rested);
	const [at, setAt] = useState(0);
	const [picked, setPicked] = useState<string>();
	/** What was answered at each step passed or told. */
	const [answers, setAnswers] = useState<string[]>([]);
	const [result, setResult] = useState<{ credit: number; counts: EvidenceKind } | undefined>(() => old ? { credit: before!.credit ?? 0, counts: before!.kind } : undefined);
	const told = useRef<HTMLDivElement>(null);
	const { steps, end } = activity;
	/** Past the last step the chain is summed up. */
	const step = steps[Math.min(at, steps.length - 1)]!;
	const isTold = answers.length > at;
	const answer = answers[at];
	const label = (position: number) => steps[position]!.choices.find((choice) => choice.id === answers[position])?.label ?? NOT_KNOWN;
	const question = useMemo((): UiQuestion => ({ id: `${activity.id}-${at}`, kind: "multiple_choice", prompt: `What does \`${step.symbol}\` call next, where the name is missing?`, choices: step.choices, correctAnswer: step.answer }), [activity.id, at, step]);
	const say = (choice: string) => {
		const known = [...answers, choice];
		playCue(answerCue(choice === step.answer ? 1 : 0));
		setAnswers(known);
		// The last answer completes the chain, so it is written down even if the learner leaves before reading how it ends.
		if (at === steps.length - 1) {
			const credit = known.filter((one, position) => one === steps[position]!.answer).length / steps.length;
			setResult({ credit, counts: settle({ credit, words: known.map((one, position) => steps[position]!.choices.find((entry) => entry.id === one)?.label ?? NOT_KNOWN).join(" → ") }) });
		}
		requestAnimationFrame(() => told.current?.focus({ preventScroll: false }));
	};
	if (old || (result && at === steps.length)) return <div className="cb-question cc-trace">
		<p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>
		<Trail activity={activity} reached={steps.length - 1} finished />
		<ol className="cc-told">{steps.map((one, position) => <li key={position} data-result={old ? undefined : answers[position] === one.answer ? "right" : "wrong"}><p><CodeProse text={one.explanation} from={{ path: one.citation.path, line: one.line }} /></p>{!old && answers[position] !== one.answer && <small>You said <code>{label(position)}</code>.</small>}</li>)}</ol>
		<Verdict at={told} credit={result!.credit} counts={result!.counts} before={old} explanation={end.note} from={{ path: end.citation.path, line: end.citation.startLine }} next={next}
			again={() => { again(); setRested(false); setOld(false); setResult(undefined); setAnswers([]); setPicked(undefined); setAt(0); }}
			ask={() => desk.ask({ lines: { path: steps[0]!.citation.path, startLine: steps[0]!.citation.startLine, endLine: steps[0]!.citation.endLine }, text: `I followed the calls from ${steps[0]!.symbol} to ${end.symbol} and lost my way. Take me through it, one call at a time.` })} />
	</div>;
	const right = answer === step.answer;
	const tones = new Map<number, CodeTone>(isTold ? [[step.line, "cited"]] : []);
	return <div className="cb-question cc-trace">
		{rested && at === 0 && !isTold && <AskedAgain before={before!} next={next} />}
		{at === 0 && <p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>}
		<Trail activity={activity} reached={at} finished={false} />
		<p className="cb-faint">{capital(inWords(at + 1))} of {inWords(steps.length)} · <code>{step.code.path}</code></p>
		<CodeExcerpt key={at} text={step.code.text} path={step.code.path} language={step.code.language} startLine={step.code.startLine} tones={tones} label={`${step.symbol}, with the name of what it calls taken out`} />
		<div className="lesson-frame"><Question key={at} node={question} disabled={isTold} checked={isTold} hideSubmit onAdvance={() => { if (picked) say(picked); }} onResponseChange={(response, ready) => { const choice = ready && response.type === "choice" ? response.optionIds[0] : undefined; if (choice !== picked) setPicked(choice); }} /></div>
		{!isTold ? <div className="cb-actions"><Button variant="primary" disabled={!picked} onClick={() => { if (picked) say(picked); }}>Check</Button><Button variant="ghost" onClick={() => say("")}>I don't know</Button></div>
			: <div ref={told} className="cb-verdict" role="status" tabIndex={-1} data-result={right ? "correct" : "wrong"}>
				<p><KeatingGlyph name={right ? "check" : answer ? "x" : "bulb"} size={14} /> <b>{right ? "Right." : answer ? "Not quite." : "Here is the answer."}</b> <CodeProse text={step.explanation} from={{ path: step.citation.path, line: step.line }} /></p>
				<div className="cb-actions"><Button variant="primary" glyph="right" onClick={() => { setAt(at + 1); setPicked(undefined); }}>{at === steps.length - 1 ? "See where it ends" : "Go there"}</Button></div>
			</div>}
	</div>;
}
