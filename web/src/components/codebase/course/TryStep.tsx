import { useEffect, useId, useState } from "react";
import type { MutationOperator, TryActivity } from "../../../../../shared/codebase/index.js";
import type { EvidenceKind } from "../../../../../shared/evidence";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Loading, TextInput } from "../../../design-system/kit";
import { prepareExercise, saysValue, type Exercise } from "../../../keating/codebase/course-try";
import { playCue } from "../../../keating/sound/cue";
import { answerCue } from "../../../keating/sound/cue-ids";
import { CodingChallenge } from "../../CodingChallenge";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeDiff } from "../code-text";
import { useDesk } from "../desk";
import { Verdict, type StepProps } from "./Step";
import { useWork } from "./study";

const MISTAKES: Record<MutationOperator, string> = {
	"flipped-comparison": "A comparison points the wrong way.", "off-by-one": "A number is off by one.", "swapped-arguments": "Two arguments have changed places.",
	"negated-condition": "A condition says the opposite of what it should.", "wrong-constant": "A fixed value is not the one it should be.",
};

type Repair = { state: "open"; runs: number } | { state: "done" | "shown"; runs: number };

/** A function of the repository in the learner's hands: put a mistake right, then say what it gives back. */
export function TryStep({ unit, activity, next }: StepProps<TryActivity>) {
	const { before, settle, hint, again } = useWork(unit, activity);
	const [state, setState] = useState<"preparing" | "unavailable" | Exercise>("preparing");
	const [round, setRound] = useState(0);
	const [old, setOld] = useState(before?.credit !== undefined);
	useEffect(() => {
		if (old) return;
		const controller = new AbortController();
		const tell = (ready: typeof state) => { if (!controller.signal.aborted) setState(ready); };
		prepareExercise(activity, { signal: controller.signal }).then((exercise) => tell(exercise ?? "unavailable"), () => tell("unavailable"));
		return () => controller.abort();
	}, [activity, old]);
	if (old) return <div className="cb-question"><p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>
		<Verdict credit={before!.credit!} before next={next} again={() => setOld(false)} /></div>;
	if (state === "preparing") return <Loading label={`Running ${activity.symbol} as it is written`} />;
	if (state === "unavailable") return <div className="cb-question"><p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>
		<p className="cb-problem">This browser could not run it, so there is nothing to repair here. Read it instead, and say to yourself what it gives back.</p>
		<Read activity={activity} />
		<div className="cb-actions"><Button variant="primary" glyph="right" onClick={() => { settle({ kind: "exposure" }); next.run(); }}>{next.label}</Button></div></div>;
	return <Workbench key={round} activity={activity} exercise={state} hint={hint} settle={settle} next={next} again={() => { again(); setRound(round + 1); }} />;
}

function Read({ activity: { citation, symbol } }: { activity: TryActivity }) {
	const { open } = useDesk();
	return <p><button type="button" className="cb-link" onClick={() => open({ path: citation.path, startLine: citation.startLine, endLine: citation.endLine })}>{symbol} in {citation.path}:{citation.startLine}</button></p>;
}

function Workbench({ activity, exercise: { repair, predictions }, hint, settle, next, again }: {
	activity: TryActivity; exercise: Exercise; hint(): void; settle: ReturnType<typeof useWork>["settle"]; next: StepProps["next"]; again(): void;
}) {
	const desk = useDesk();
	const id = useId();
	const [repairing, setRepairing] = useState<Repair | undefined>(repair && { state: "open", runs: 0 });
	const [hinted, setHinted] = useState(false);
	const [typed, setTyped] = useState<Record<string, string>>({});
	const [result, setResult] = useState<{ credit: number; counts: EvidenceKind }>();
	const isRepaired = repairing?.state !== "open";
	const { citation } = activity;
	const finish = (repaired: Repair | undefined, said: Record<string, string>) => {
		const right = predictions.filter((one) => saysValue(said[one.id] ?? "", one.expected)).length + (repaired?.state === "done" ? 1 : 0);
		const credit = right / (predictions.length + (repaired ? 1 : 0));
		const words = [repaired && (repaired.state === "done" ? `Repaired it in ${repaired.runs} ${repaired.runs === 1 ? "run" : "runs"}` : "Did not find the mistake"), ...predictions.map((one) => `${one.call} = ${said[one.id]?.trim() || "I don't know"}`)].filter(Boolean).join("; ");
		playCue(answerCue(credit));
		setResult({ credit, counts: settle({ credit, words }) });
	};
	const settleRepair = (repaired: Repair) => {
		setRepairing(repaired);
		if (!predictions.length) finish(repaired, {});
	};
	return <div className="cb-question cc-try">
		<p className="cb-prompt"><CodeSpans text={activity.prompt} /></p>
		{repair && repairing?.state !== "shown" && <CodingChallenge node={repair.node} disabled={isRepaired} onAction={({ intent }) => {
			if (intent.type !== "run-coding-challenge" || !repairing) return false;
			const runs = repairing.runs + 1;
			if (intent.cases.every((one) => one.passed)) settleRepair({ state: "done", runs }); else setRepairing({ state: "open", runs });
			return true;
		}} />}
		{repair && !isRepaired && <>
			{hinted && <p className="cc-hint">{MISTAKES[repair.operator]}</p>}
			<div className="cb-actions">{!hinted && <Button variant="ghost" glyph="bulb" onClick={() => { hint(); setHinted(true); }}>Give me a hint</Button>}
				<Button variant="ghost" onClick={() => settleRepair({ state: "shown", runs: repairing!.runs })}>Show me the mistake</Button></div>
		</>}
		{repair && isRepaired && <section className="cc-repaired" role="status"><p><b>{repairing?.state === "done" ? "Repaired." : "Here is the mistake."}</b> {MISTAKES[repair.operator]}</p>
			<CodeDiff before={{ text: repair.broken, startLine: citation.startLine }} after={{ text: activity.source, startLine: citation.startLine }} path={citation.path} language={activity.language} label={`The copy with the mistake, and ${activity.symbol} as it is written`} /></section>}
		{isRepaired && predictions.length > 0 && <fieldset className="cc-predict" disabled={result !== undefined}><legend>{repair ? "Now the real one. What does it give back?" : "What does it give back?"}</legend>
			{predictions.map((one) => {
				const right = result && saysValue(typed[one.id] ?? "", one.expected);
				return <div key={one.id} data-result={result && (right ? "right" : "wrong")}><label htmlFor={`${id}-${one.id}`}><code>{one.call}</code></label>
					<TextInput id={`${id}-${one.id}`} value={typed[one.id] ?? ""} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => { const { value } = event.currentTarget; setTyped((known) => ({ ...known, [one.id]: value })); }} />
					{result && <span>{right ? <KeatingGlyph name="check" size={13} label="Right" /> : <><KeatingGlyph name="x" size={13} label="Not right" /> It gives back <code>{JSON.stringify(one.expected)}</code></>}</span>}</div>;
			})}</fieldset>}
		{isRepaired && !result && <div className="cb-actions"><Button variant="primary" disabled={predictions.some((one) => !typed[one.id]?.trim())} onClick={() => finish(repairing, typed)}>Check</Button><Button variant="ghost" onClick={() => finish(repairing, {})}>I don't know</Button></div>}
		{result && <Verdict credit={result.credit} counts={result.counts} next={next} again={again}
			ask={() => desk.ask({ lines: { path: citation.path, startLine: citation.startLine, endLine: citation.endLine }, text: `I worked on ${activity.symbol} and did not get all of it. Take one call through it with me, line by line.` })}><Read activity={activity} /></Verdict>}
	</div>;
}
