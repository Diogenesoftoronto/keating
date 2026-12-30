import { useEffect, useMemo, useRef, useState } from "react";
import { notTakenApart, QUESTION_KINDS, type CodebaseQuestion, type QuestionKind } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Chip, EmptyState, Eyebrow, Meter, SelectField } from "../../design-system/kit";
import { composeRound, QUESTION_KIND_LABELS, questionsFor, ROUND_SIZE } from "../../keating/codebase/practice";
import { isDue } from "../../keating/codebase/progress";
import { CodeSpans } from "../lesson/CodeSpans";
import { useDesk, type PracticeAbout } from "./desk";
import { plural } from "./labels";
import { QuestionCard } from "./QuestionCard";

/** A round belongs to the page, not to this view, so looking something up elsewhere does not lose it. */
export interface PracticeRound {
	about: PracticeAbout;
	questions: CodebaseQuestion[];
	position: number;
	/** Credit by question id, for the questions answered in this round. */
	credits: Record<string, number>;
}

/** What the learner has been asked and got right, by kind of question. */
function SoFar() {
	const { questions, progress, now } = useDesk();
	const rows = QUESTION_KINDS.map((kind) => {
		const all = questions.questions.filter((question) => question.kind === kind);
		const records = all.map((question) => progress.questions[question.id]).filter((record) => record !== undefined);
		return { kind, all: all.length, answered: records.length, right: records.filter((record) => record.right).length, due: records.filter((record) => isDue(record, now)).length };
	}).filter((row) => row.answered);
	if (!rows.length) return null;
	return <section className="cb-record" aria-label="What you have shown so far"><h3>So far</h3>
		<table><thead><tr><th scope="col">Kind</th><th scope="col">Right, latest answer</th><th scope="col"><span className="k-sr">Bar</span></th><th scope="col">Due again</th></tr></thead>
			<tbody>{rows.map((row) => <tr key={row.kind}><th scope="row">{QUESTION_KIND_LABELS[row.kind].name}</th><td>{row.right} of {row.answered}</td><td><Meter label={`${QUESTION_KIND_LABELS[row.kind].name}: ${row.right} of ${row.answered} right`} value={row.right} max={row.answered} /></td><td>{row.due || "—"}</td></tr>)}</tbody></table>
		<p className="cb-faint">This counts answers. It cannot tell whether you will remember them, which is why right answers come back later.</p>
	</section>;
}

export function PracticeStart({ module, onModule, start }: { module?: string; onModule(path: string | undefined): void; start(about: PracticeAbout): void }) {
	const { navigator: { index }, questions, progress, now, tour, show } = useDesk();
	const [kinds, setKinds] = useState<readonly QuestionKind[]>([]);
	const pool = questionsFor(questions, { kinds, module });
	const due = pool.filter((question) => isDue(progress.questions[question.id], now)).length;
	const fresh = pool.filter((question) => !progress.questions[question.id]).length;
	const counts = useMemo(() => new Map(QUESTION_KINDS.map((kind) => [kind, questions.questions.filter((question) => question.kind === kind && (module === undefined || question.module === module)).length])), [questions, module]);
	const modules = index.modules.filter((entry) => questions.questions.some((question) => question.module === entry.path));
	const unread = notTakenApart(index);
	if (!questions.questions.length) return <EmptyState heading="No questions here" glyph="quiz">{unread ? `Most of this repository is ${unread}, which Keating cannot take apart yet, so it has nothing to check answers against.` : "Keating found too little structure in this repository to ask about it fairly."} You can still read it and ask your own.</EmptyState>;
	return <div className="cb-start">
		<header><Eyebrow>Practice</Eyebrow><h2>What do you know about this code?</h2>
			<p>Every question is settled by lines in the repository, and you see them once you have answered. {tour.stops.some((stop) => progress.stops[stop.id]) ? "Rounds start with what you have read." : <>They are easier after a lesson or two of <button type="button" className="cb-link" onClick={() => show("course")}>the course</button>.</>}</p></header>
		<fieldset className="cb-kinds"><legend>Kinds of question</legend>{QUESTION_KINDS.filter((kind) => counts.get(kind)).map((kind) => {
			const chosen = kinds.includes(kind);
			return <Chip as="button" key={kind} selected={chosen} count={counts.get(kind)} title={QUESTION_KIND_LABELS[kind].does} onClick={() => setKinds(chosen ? kinds.filter((other) => other !== kind) : [...kinds, kind])}>{QUESTION_KIND_LABELS[kind].name}</Chip>;
		})}<p>{kinds.length === 1 ? `${QUESTION_KIND_LABELS[kinds[0]!].does}.` : kinds.length ? "A mix of what you chose." : "A mix of all of them."}</p></fieldset>
		{modules.length > 1 && <SelectField label="Part of the code" value={module ?? ""} onValueChange={(value) => onModule(value || undefined)}>
			<option value="">Anywhere</option>{modules.map((entry) => <option key={entry.path} value={entry.path}>{entry.path === "." ? "The top folder" : entry.path}</option>)}
		</SelectField>}
		<div className="cb-actions"><Button variant="primary" glyph="play" disabled={!pool.length} onClick={() => start({ kinds, module })}>Start {plural(Math.min(ROUND_SIZE, pool.length), "question")}</Button>
			<span className="cb-faint">{[due ? `${due} due again` : "", fresh ? `${fresh} not asked yet` : "nothing new left"].filter(Boolean).join(" · ")}</span></div>
		<SoFar />
	</div>;
}

export function PracticeRoundView({ round, change, start, leave }: { round: PracticeRound; change(round: PracticeRound): void; start(about: PracticeAbout): void; leave(): void }) {
	const desk = useDesk();
	const question = round.questions[round.position];
	const card = useRef<HTMLDivElement>(null);
	const first = useRef(true);
	useEffect(() => {
		if (!first.current) card.current?.focus({ preventScroll: false });
		first.current = false;
	}, [round.position]);
	const answered = Object.keys(round.credits).length;
	const right = Object.values(round.credits).filter((credit) => credit >= 1).length;
	const total = round.questions.length;

	if (!total) return <EmptyState heading="Nothing to ask here" glyph="quiz" actions={<Button onClick={leave}>Choose something else</Button>}>There are no questions about that in this version of the code.</EmptyState>;
	if (!question) {
		const again = composeRound(desk.questions, desk.progress, { ...round.about, now: Date.now() });
		return <div className="cb-start" ref={card} tabIndex={-1}>
			<header><Eyebrow>Round finished</Eyebrow><h2>{right} of {total} right</h2>
				<p>{right === total ? "All of them. They come back in a few days, when recalling them is worth more." : "The ones you missed come back soon. Open their lines while the question is fresh."}</p></header>
			<ol className="cb-results">{round.questions.map((entry) => {
				const fine = round.credits[entry.id] === 1;
				const [proof] = entry.citations;
				return <li key={entry.id} data-result={fine ? "correct" : "wrong"}><KeatingGlyph name={fine ? "check" : "x"} size={14} label={fine ? "Right" : "Missed"} />
					<span><CodeSpans text={entry.question.prompt} />{proof && <button type="button" className="cb-link" onClick={() => desk.open(proof)}>{proof.path}:{proof.startLine}</button>}</span></li>;
			})}</ol>
			<div className="cb-actions">{again.length > 0 && <Button variant="primary" glyph="play" onClick={() => start(round.about)}>Another round</Button>}<Button onClick={leave}>Choose something else</Button></div>
		</div>;
	}
	return <div className="cb-round">
		<header><Eyebrow muted>Question {round.position + 1} of {total} · {QUESTION_KIND_LABELS[question.kind].name}</Eyebrow>
			<ol className="cb-pips" aria-label={`${answered} answered, ${right} right`}>{round.questions.map((entry, index) => <li key={entry.id} data-result={round.credits[entry.id] === undefined ? undefined : round.credits[entry.id] === 1 ? "correct" : "wrong"} data-now={index === round.position || undefined} />)}</ol>
			<Button size="sm" variant="ghost" onClick={leave}>End round</Button></header>
		<div ref={card} tabIndex={-1}>
			<QuestionCard key={question.id} question={question} answered={round.credits[question.id]} onAnswered={(credit) => change({ ...round, credits: { ...round.credits, [question.id]: credit } })}
				next={{ label: round.position === total - 1 ? "See how it went" : "Next question", onNext: () => change({ ...round, position: round.position + 1 }) }} />
		</div>
	</div>;
}
