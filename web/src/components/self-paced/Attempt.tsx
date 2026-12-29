import type { ReactNode } from "react";
import { KeatingGlyph, type GlyphName } from "../../design-system/glyphs";
import { EVIDENCE_LABELS, type CourseEvidence, type Verdict } from "../../keating/self-paced/contract";
import { checkOf, creditOf } from "../../keating/self-paced/marking";
import { QuestionJudgementReviewView } from "../QuestionJudgementReview";
import { dated } from "./words";

const VERDICTS: Record<Verdict, { glyph: GlyphName; words: string; own: string }> = {
	met: { glyph: "check", words: "Correct", own: "You found it complete" },
	partly: { glyph: "minus", words: "Partly", own: "You found part of it" },
	"not-met": { glyph: "x", words: "Not quite", own: "You found it lacking" },
};

export interface AttemptProps {
	record: CourseEvidence;
	/** It was settled while the learner is here, so it may say so with a small flourish. */
	isNew?: boolean;
	children?: ReactNode;
}

/** An answer that was given, what became of it, and who said so. */
export function Attempt({ record, isNew, children }: AttemptProps) {
	const { verdict, by, judgement, kind, at, answer, feedback } = record;
	const said = verdict && VERDICTS[verdict];
	return <li>
		<p className="self-paced__attempt-head">
			<span className={`self-paced__verdict self-paced__verdict--${verdict ?? "pending"}${said && isNew ? " k-receipt" : ""}`}><KeatingGlyph name={said?.glyph ?? "clock"} size={14} />{said ? by === "learner" ? said.own : said.words : "Saved"}</span>
			<span>{kind === "exposure" ? "Answered while reading" : EVIDENCE_LABELS[kind]}</span>
			<span>{dated(at)}</span>
		</p>
		<p className="self-paced__answer">{answer}</p>
		{feedback && <p className="self-paced__feedback"><strong>Keating’s feedback (AI):</strong> {feedback}</p>}
		{judgement && <QuestionJudgementReviewView checks={[checkOf(record, "", creditOf(judgement))]} />}
		{children}
	</li>;
}
