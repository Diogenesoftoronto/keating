import { useEffect, useId, useRef, useState } from "react";
import type { ExplainActivity } from "../../../../../shared/codebase/index.js";
import { Button, Loading, TextArea } from "../../../design-system/kit";
import { repositoryKey } from "../../../keating/codebase/address";
import { reviewAccount } from "../../../keating/codebase/course-judge";
import { evidenceNow, isRested, NO_HELP } from "../../../keating/codebase/course-progress";
import type { BrowserQuestionJudgement } from "../../../keating/judgement/browser-grading";
import { creditOf } from "../../../keating/self-paced/marking";
import { CodeSpans } from "../../lesson/CodeSpans";
import { readAnswerDraft, writeAnswerDraft } from "../../self-paced/answer-draft";
import { JudgeNote } from "../../self-paced/JudgeNote";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { WrittenWords } from "../WrittenWords";
import { AskedAgain, type StepProps } from "./Step";
import { useWork } from "./study";

/** Words an explanation needs before there is something to compare. */
const ENOUGH = 6;
const LONGEST = 4000;

/**
 * Saying it back in one's own words. A model reads it when one is set up, and
 * says so; either way the learner holds it against the points themselves.
 * Their own opinion of it is worth having and proves nothing, so it counts as
 * help at most.
 */
export function ExplainStep({ unit, activity, next }: StepProps<ExplainActivity>) {
	const desk = useDesk();
	const { before, settle, again } = useWork(unit, activity);
	const field = useId();
	const course = repositoryKey(desk.repo);
	const [words, setText] = useState(() => readAnswerDraft(course, activity.id));
	const setWords = (value: string) => { setText(value); writeAnswerDraft(course, activity.id, value); };
	const [rested] = useState(() => isRested(before, Date.now()));
	const [phase, setPhase] = useState<"writing" | "comparing" | "done">(before && !rested && !words ? "done" : "writing");
	const [covered, setCovered] = useState<ReadonlySet<number>>(new Set());
	const [review, setReview] = useState<BrowserQuestionJudgement | "asking" | undefined>();
	const [help, setHelp] = useState(NO_HELP);
	const compare = useRef<HTMLElement>(null);
	const asking = useRef<AbortController>(undefined);
	useEffect(() => () => asking.current?.abort(), []);
	const count = words.trim().split(/\s+/).filter(Boolean).length;

	const show = () => {
		// The points come into view now, so what helped is settled before they do.
		setHelp(desk.help?.since(activity.id) ?? NO_HELP);
		desk.help?.reveal(activity.id);
		setPhase("comparing");
		requestAnimationFrame(() => compare.current?.focus({ preventScroll: false }));
		if (!words.trim()) return;
		const controller = new AbortController();
		asking.current = controller;
		setReview("asking");
		reviewAccount(activity, words.trim(), controller.signal).then(setReview, () => { if (!controller.signal.aborted) setReview(undefined); });
	};
	const finish = () => {
		const judged = typeof review === "object" ? creditOf(review) : undefined;
		const credit = judged ?? covered.size / activity.points.length;
		settle({ credit, words: words.trim() || "I don't know", by: judged === undefined ? "learner" : "model", kind: judged === undefined ? "assisted" : evidenceNow(unit, before, help, Date.now()) });
		asking.current?.abort();
		writeAnswerDraft(course, activity.id, "");
		setPhase("done");
		next.run();
	};
	const points = <ul className="cc-points">{activity.points.map((point, position) => {
		const { citation, quote } = point;
		const body = <><span><CodeProse text={point.text} from={citation ? { path: citation.path, line: citation.startLine } : undefined} />{citation && <> <button type="button" className="cb-link" onClick={() => desk.open({ path: citation.path, startLine: citation.startLine, endLine: citation.endLine })}>{citation.path.split("/").pop()}:{citation.startLine}</button></>}</span></>;
		return <li key={point.text}>{phase === "comparing" ? <label><input type="checkbox" checked={covered.has(position)} onChange={() => setCovered((known) => { const now = new Set(known); if (!now.delete(position)) now.add(position); return now; })} /><span className="k-sr">I said this: </span>{body}</label> : body}{quote && <WrittenWords {...quote} now={desk.now} />}</li>;
	})}</ul>;

	return <div className="cb-question cc-explain">
		{rested && phase === "writing" && !words && <AskedAgain before={before!} next={next} />}
		<p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>
		{phase === "writing" ? <>
			<label className="k-sr" htmlFor={field}>Your explanation</label>
			<TextArea id={field} rows={6} maxLength={LONGEST} value={words} placeholder="Write it as you would tell a colleague. Names are enough, exact wording is not needed." onChange={(event) => setWords(event.currentTarget.value)} />
			<div className="cb-actions"><Button variant="primary" disabled={count < ENOUGH} onClick={show}>Compare with the code</Button><Button variant="ghost" onClick={() => { setWords(""); show(); }}>I can't say it yet</Button></div>
		</> : <>
			{words && <blockquote className="cc-said">{words}</blockquote>}
			{review === "asking" && <Loading size="inline" label="A model is reading your answer" />}
			{typeof review === "object" && <JudgeNote judgement={review} answer={words} />}
			<section ref={compare} tabIndex={-1} className="cc-compare"><h4>{phase === "comparing" && words ? "What a full answer says. Tick what yours said too." : "What a full answer says"}</h4>{points}</section>
			<div className="cb-actions">{phase === "comparing" ? <Button variant="primary" glyph="right" onClick={finish}>{next.label}</Button> : <Button variant="primary" glyph="right" onClick={next.run}>{next.label}</Button>}
				{phase === "done" && <Button variant="ghost" glyph="undo" onClick={() => { again(); setWords(""); setCovered(new Set()); setReview(undefined); setPhase("writing"); }}>Say it again</Button>}
				{phase === "comparing" && <span className="cb-faint">{words ? "Comparing for yourself is practice. The checkpoint asks without the answer beside it." : "Read them, then say it again when you come back."}</span>}</div>
		</>}
	</div>;
}
