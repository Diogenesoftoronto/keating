import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeStep, ChangeStepKind, ChangeWalkthrough, CodebaseQuestion } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow } from "../../design-system/kit";
import { placeNow } from "../../keating/codebase/moved";
import { CodeSpans } from "../lesson/CodeSpans";
import { CodeDiff } from "./code-text";
import { CodeProse } from "./CodeProse";
import { useDesk } from "./desk";
import { OpenOnForge } from "./ForgeMark";
import { plural } from "./labels";
import { QuestionCard } from "./QuestionCard";

export const STEP_KINDS: Record<ChangeStepKind, string> = {
	"entry-point": "Where it starts", signature: "Called differently", added: "New", removed: "Removed", moved: "Moved", modified: "Changed inside", dependency: "Package",
};

/** The steps of a change in order, with the ones that have been seen. */
export function ChangeRail({ walkthrough, current, seen, open, watch }: { walkthrough: ChangeWalkthrough; current: number; seen: ReadonlySet<string>; open(position: number): void; watch(): void }) {
	const list = useRef<HTMLOListElement>(null);
	useEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [current]);
	return <nav className="cb-rail" aria-label="Steps of this change"><div className="cb-rail-head"><Button size="sm" glyph="play" onClick={watch}>Watch it as a film</Button></div><ol ref={list}>{walkthrough.steps.map((step, position) => <li key={step.id}>
		<button type="button" aria-current={position === current ? "step" : undefined} data-done={seen.has(step.id) || undefined} onClick={() => open(position)}>
			<span className="cb-stop-n">{seen.has(step.id) && position !== current ? <KeatingGlyph name="check" size={12} label="Seen" /> : position + 1}</span>
			<span><b><CodeSpans text={step.title} /></b><small>{STEP_KINDS[step.kind]}</small></span></button></li>)}</ol></nav>;
}

/** The lines a step is about, before and after. */
export function ChangeCode({ step }: { step: ChangeStep }) {
	const desk = useDesk();
	const language = desk.navigator.file(step.path)?.language ?? null;
	const shown = step.after ?? step.before;
	const cut = [step.before, step.after].some((citation, side) => citation && citation.endLine - citation.startLine + 1 > (step.excerpts[side ? "after" : "before"]?.split("\n").length ?? 0));
	const slash = step.path.lastIndexOf("/") + 1;
	const { after } = step;
	/** The update led to an earlier commit than the one that is open, so its lines can be somewhere else by now, or gone. */
	const isOlder = after !== null && after.sha !== desk.repo.sha;
	const openFile = () => {
		if (!after) return;
		const { path, startLine } = after;
		const code = step.excerpts.after ?? "";
		if (isOlder) void placeNow(desk.texts, { path, startLine, endLine: startLine + code.split("\n").length - 1, code }).then(desk.open);
		else desk.open({ path, startLine, endLine: after.endLine });
	};
	return <section className="cb-reader" aria-label={step.path}>
		<header className="cb-file"><h2 title={step.path}><span><bdi>{step.path.slice(0, slash)}</bdi></span><b>{step.path.slice(slash)}</b></h2>
			{after && desk.navigator.file(step.path) && <Button size="sm" glyph="doc" onClick={openFile} title={isOlder ? "The code has moved on since this change. The same lines are marked if they are still in the file." : undefined}>{isOlder ? "The file as it is now" : "Whole file"}</Button>}
			{shown && <OpenOnForge repo={{ ...desk.repo, sha: shown.sha }} at={shown} />}</header>
		<div className="cb-stage cb-change-code">
			{step.excerpts.before === undefined && step.excerpts.after === undefined ? <p className="cb-problem">There are no lines to show for this step.</p>
				: <CodeDiff key={step.id} path={step.path} language={language} label={`${step.path}, before and after`} before={step.before && step.excerpts.before !== undefined ? { text: step.excerpts.before, startLine: step.before.startLine } : undefined} after={step.after && step.excerpts.after !== undefined ? { text: step.excerpts.after, startLine: step.after.startLine } : undefined} />}
			{cut && <p className="cb-faint">Only the first lines are shown here. Open the whole file for the rest.</p>}
		</div>
	</section>;
}

/** What a step did and why it matters, then a question that checks it landed. */
export function ChangeNote({ walkthrough, position, questions, open, finish, watching }: {
	walkthrough: ChangeWalkthrough; position: number; questions: readonly CodebaseQuestion[]; open(position: number): void; finish?: { label: string; run(): void };
	/** It follows a film, which keeps the focus. */
	watching?: boolean;
}) {
	const desk = useDesk();
	const step = walkthrough.steps[position]!;
	const from = { path: step.path, line: step.after?.startLine ?? step.before?.startLine ?? 1 };
	const [credits, setCredits] = useState<Record<string, number>>({});
	const question = useMemo(() => questions.find((entry) => entry.citations.some((citation) => citation.path === step.path && (!step.after || (citation.startLine <= step.after.endLine && citation.endLine >= step.after.startLine)))), [questions, step]);
	const heading = useRef<HTMLHeadingElement>(null);
	const arrived = useRef(false);
	useEffect(() => {
		if (arrived.current && !watching) heading.current?.focus({ preventScroll: true });
		arrived.current = true;
	}, [step.id]);
	const lines = step.after ?? step.before;
	const last = position === walkthrough.steps.length - 1;
	return <article className="cb-note" aria-label={`Step ${position + 1}`}>
		<Eyebrow>Step {position + 1} of {walkthrough.steps.length} · {STEP_KINDS[step.kind]}</Eyebrow>
		<h3 ref={heading} tabIndex={-1}><CodeProse text={step.title} from={from} /></h3>
		<p className="cb-why"><CodeProse text={step.what} from={from} /></p>
		{step.why && <section className="cb-matters"><h4>Why it matters</h4><p><CodeProse text={step.why} from={from} /></p></section>}
		{question && <section className="cb-check" aria-label="Check yourself"><Eyebrow muted>Check yourself</Eyebrow>
			<QuestionCard key={question.id} question={question} answered={credits[question.id]} onAnswered={(credit) => setCredits((known) => ({ ...known, [question.id]: credit }))} /></section>}
		<div className="cb-actions">
			{watching ? <Button glyph="doc" onClick={() => open(position)}>Read this step</Button> : !last ? <Button variant="primary" glyph="right" onClick={() => open(position + 1)}>Next step</Button> : finish && <Button variant="primary" glyph="quiz" onClick={finish.run}>{finish.label}</Button>}
			<Button variant="ghost" glyph="message" onClick={() => desk.ask({ text: `In this change, ${step.what.replace(/\.$/, "")}. What could it break?`, ...(step.after && lines ? { lines: { path: lines.path, startLine: lines.startLine, endLine: lines.endLine } } : {}) })}>Ask about this</Button>
		</div>
	</article>;
}

/** Parts of the learner's own knowledge a change made stale. */
export function StillTrue({ walkthrough }: { walkthrough: ChangeWalkthrough }) {
	const { progress, tour, questions, openStop, practise } = useDesk();
	const stops = walkthrough.affected.stops.filter((id) => progress.stops[id]).map((id) => tour.stops.find((stop) => stop.id === id)).filter((stop) => stop !== undefined);
	const answers = walkthrough.affected.questions.filter((id) => progress.questions[id]);
	if (!stops.length && !answers.length) return null;
	// The questions follow the code, so some of these can be gone.
	const left = answers.filter((id) => questions.questions.some((question) => question.id === id));
	return <section className="cb-stale"><h3>What you knew that this changed</h3>
		<p>{[stops.length ? plural(stops.length, "stop you read has", "stops you read have") : "", answers.length ? plural(answers.length, "question you answered has", "questions you answered have") : ""].filter(Boolean).join(" and ")} new code behind {stops.length + answers.length === 1 ? "it" : "them"}.{left.length < answers.length && ` ${left.length ? `${answers.length - left.length} of the questions` : answers.length === 1 ? "The question" : "The questions"} cannot be asked again, because practice has moved on with the code.`}</p>
		{stops.length > 0 && <ul className="cb-links">{stops.map((stop) => <li key={stop.id}><button type="button" onClick={() => openStop(stop.id)}><span><CodeSpans text={stop.title} /></span></button></li>)}</ul>}
		{left.length > 0 && <Button size="sm" glyph="refresh" onClick={() => practise({ only: left })}>{left.length < answers.length ? "Ask me the others again" : "Ask me those again"}</Button>}
	</section>;
}
