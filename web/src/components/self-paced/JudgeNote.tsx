import type { BrowserQuestionJudgement } from "../../keating/judgement/browser-grading";

const SAYS = { correct: "right", partial: "partly right", incorrect: "not right yet" } as const;

/**
 * What the judge of this device made of an answer in words, and how far that
 * can be trusted. One that was measured on such answers gives a grade. What any
 * other says is an estimate, and settles nothing.
 */
export function JudgeNote({ judgement: { final, proposal, evidenceKind }, answer }: { judgement: BrowserQuestionJudgement; answer: string }) {
	const { verdict, evidenceQuote } = proposal ?? final;
	const isGrade = evidenceKind !== "model-estimate";
	const model = proposal?.backend.model ?? final.attempts.find(({ outcome }) => outcome === "decided")?.backend.model;
	return <div className="cb-judge">
		<p><b>{verdict === "pending" ? "A model read this and could not tell how good it is." : `A model read this and ${isGrade ? "says" : "thinks"} it is ${SAYS[verdict]}.`}</b> {verdict !== "pending" && (isGrade ? "It was tested on answers like this one before." : "Nobody has tested how well it marks, so this is a guess and counts for nothing.")}</p>
		{evidenceQuote && answer.includes(evidenceQuote) && <div className="cb-words"><small>It went by these words of yours:</small><blockquote>{evidenceQuote}</blockquote></div>}
		{model && <small>Read by {model}</small>}
	</div>;
}
