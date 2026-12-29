import { useRef, useState } from "react";
import type { ArrangeActivity, ImpactActivity, WireActivity } from "../../../../../shared/codebase/index.js";
import type { EvidenceKind } from "../../../../../shared/evidence";
import { Button } from "../../../design-system/kit";
import { answerWords, creditFor, NOT_KNOWN } from "../../../keating/codebase/course-answers";
import { isRested } from "../../../keating/codebase/course-progress";
import { playCue } from "../../../keating/sound/cue";
import { answerCue } from "../../../keating/sound/cue-ids";
import { withoutCodeSpans } from "../../lesson/CodeSpans";
import { OpenSourceContext, SourceCitations } from "../../lesson/SourceCitations";
import { useDesk } from "../desk";
import { AnswerBoard, useAnswer } from "./AnswerBoard";
import { AsWritten } from "./Solution";
import { AskedAgain, Verdict, type StepProps } from "./Step";
import { useWork } from "./study";
import { capital, inWords } from "./words";

type BoardActivity = ArrangeActivity | WireActivity | ImpactActivity;

/** A board in a lesson: tried once, then settled by the lines. */
export function BoardStep({ unit, activity, next }: StepProps<BoardActivity>) {
	const desk = useDesk();
	const { before, settle, hint, again } = useWork(unit, activity);
	const { held, ready, heard } = useAnswer();
	const [rested] = useState(() => isRested(before, Date.now()));
	const [old] = useState(before !== undefined && !rested);
	const [round, setRound] = useState(0);
	const [result, setResult] = useState<{ credit: number; counts: EvidenceKind; skipped: boolean } | undefined>(() => old ? { credit: before!.credit ?? 0, counts: before!.kind, skipped: false } : undefined);
	const [hinted, setHinted] = useState(false);
	const verdict = useRef<HTMLDivElement>(null);
	const seen = old && round === 0;
	const finish = (skipped: boolean) => {
		const answer = skipped ? undefined : held.current;
		const credit = answer ? creditFor(activity, answer) : 0;
		if (!skipped) playCue(answerCue(credit));
		setResult({ credit, skipped, counts: settle({ credit, words: skipped ? NOT_KNOWN : answerWords(activity, answer) }) });
		requestAnimationFrame(() => verdict.current?.focus({ preventScroll: false }));
	};
	const [proof] = activity.kind === "wire" ? activity.missing.map((arrow) => arrow.citation) : [activity.citation];
	const wrote = activity.kind === "wire" ? `${capital(inWords(activity.missing.length))} ${activity.missing.length === 1 ? "arrow was" : "arrows were"} missing. Each one is an import you can open.` : activity.explanation;
	return <>
		{rested && round === 0 && !result && <AskedAgain before={before!} next={next} />}
		<AnswerBoard key={round} activity={activity} checked={result !== undefined} solved={seen} onAnswer={heard} />
		{!result ? <>
			{hinted && activity.kind === "impact" && <p className="cc-hint">{activity.hint}</p>}
			<div className="cb-actions">
				<Button variant="primary" disabled={!ready} onClick={() => finish(false)}>Check</Button>
				<Button variant="ghost" onClick={() => finish(true)}>I don't know</Button>
				{activity.kind === "impact" && !hinted && <Button variant="ghost" glyph="bulb" onClick={() => { hint(); setHinted(true); }}>Give me a hint</Button>}
			</div>
		</> : <Verdict at={verdict} credit={result.credit} skipped={result.skipped} counts={result.counts} before={seen} explanation={wrote} from={proof && { path: proof.path, line: proof.startLine }} next={next}
			again={() => { again(); setResult(undefined); setHinted(false); setRound(round + 1); }}
			ask={() => desk.ask({ ...(proof ? { lines: { path: proof.path, startLine: proof.startLine, endLine: proof.endLine } } : {}), text: `I was asked: "${withoutCodeSpans(activity.prompt)}" ${result.skipped ? "I did not know." : "I did not get all of it."} Help me see it from the code, one step at a time.` })}>
			{activity.kind === "arrange" && result.credit < 1 && <AsWritten activity={activity} />}
			{activity.kind !== "wire" && <OpenSourceContext.Provider value={(citation) => desk.open(citation)}><SourceCitations citations={[{ path: activity.citation.path, startLine: activity.citation.startLine, endLine: activity.citation.endLine }]} /></OpenSourceContext.Provider>}
		</Verdict>}
	</>;
}
