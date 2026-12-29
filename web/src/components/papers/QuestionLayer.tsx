import { useEffect, useRef } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow, IconButton } from "../../design-system/kit";
import { QUESTION_KINDS } from "../../keating/papers/practice";
import type { PaperRound } from "./desk";
import { PaperQuestionCard } from "./PaperQuestionCard";

/** A round of questions, over the paper, so that answering means remembering. Closing it to look something up is fine, and counts as help. */
export function QuestionLayer({ round, change, close }: { round: PaperRound; change(round: PaperRound): void; close(): void }) {
	const { questions, position, credits } = round;
	const question = questions[position];
	const card = useRef<HTMLDivElement>(null);
	useEffect(() => { card.current?.focus({ preventScroll: true }); card.current?.closest(".pp-layer")?.scrollTo(0, 0); }, [position]);
	const right = questions.filter((one) => credits[one.id] === 1).length;
	return <section className="pp-layer" aria-label={`Questions: ${round.title}`} onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) close(); }}>
		<header><Eyebrow muted>{question ? `${questions.length > 1 ? `Question ${position + 1} of ${questions.length} · ` : ""}${QUESTION_KINDS[question.kind].name}` : "Finished"}</Eyebrow>
			{questions.length > 1 && <ol className="pp-pips" aria-label={`${Object.keys(credits).length} answered, ${right} right`}>{questions.map((one, index) => <li key={one.id} data-result={credits[one.id] === undefined ? undefined : credits[one.id] === 1 ? "correct" : "wrong"} data-now={index === position || undefined} />)}</ol>}
			<IconButton size="sm" label={round.back} glyph="x" onClick={close} /></header>
		<div ref={card} tabIndex={-1} className="pp-round">
			{question ? <PaperQuestionCard key={question.id} question={question} answered={credits[question.id]} onAnswered={(credit) => change({ ...round, credits: { ...credits, [question.id]: credit } })} leave={close}
				next={position < questions.length - 1 ? { label: "Next question", onNext: () => change({ ...round, position: position + 1 }) } : questions.length > 1 ? { label: "See how it went", onNext: () => change({ ...round, position: position + 1 }) } : { label: round.back, onNext: close }} />
				: <>
					<h2>{right} of {questions.length} right</h2>
					<p>{right === questions.length ? "They come back in a few days, when recalling them is worth more." : "The ones you missed come back soon. Their passages are worth another look while the question is fresh."}</p>
					<ol className="pp-results">{questions.map((one) => <li key={one.id} data-result={credits[one.id] === 1 ? "correct" : "wrong"}><KeatingGlyph name={credits[one.id] === 1 ? "check" : "x"} size={14} label={credits[one.id] === 1 ? "Right" : "Missed"} /><span>{one.question.prompt}</span></li>)}</ol>
					<div className="pp-actions"><Button variant="primary" onClick={close}>{round.back}</Button></div>
				</>}
		</div>
	</section>;
}
