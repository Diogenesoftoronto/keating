import { useCallback, useRef, useState } from "react";
import { gradeQuestionResponse, type UiQuestionGroupResponse } from "@keating/learner-contracts";
import { sectionAt } from "../../../../shared/papers/index.js";
import { Button } from "../../design-system/kit";
import { answerText } from "../../keating/codebase/grade";
import { Question } from "../../keating/openui/shared-renderer";
import { withAnswer } from "../../keating/papers/progress";
import { sectionName } from "../../keating/papers/reading";
import { usePaperDesk } from "./desk";
import { Passages } from "./PaperQuestionCard";

/** What the learner expected, beside what the paper found. */
export function Expectation({ early = false }: { /** They have not read that far yet. */ early?: boolean }) {
	const { paper, progress, questions, change, openSection } = usePaperDesk();
	const { expected } = progress;
	const guess = questions.find((question) => question.kind === "predict");
	if (!expected) return null;
	const [proof] = guess?.passages ?? [];
	const index = proof ? sectionAt(paper.sections, proof.page, paper.pages[proof.page - 1]!.blocks.findIndex((block) => block.text.includes(proof.quote.slice(0, 40)))) : undefined;
	const section = index === undefined ? undefined : paper.sections[index];
	const shown = expected.seen || (section !== undefined && progress.read[section.id] !== undefined && !early);
	const right = guess && progress.answers[guess.id]?.credit === 1;
	const see = () => change((current) => ({ ...current, expected: { ...current.expected!, seen: true } }));
	return <section className="pp-expected" aria-label="What you expected">
		<h3>What you expected</h3>
		<blockquote>{expected.text}</blockquote>
		{guess ? shown ? <><p><b>{right ? "That is what they found." : "They found something else."}</b> {guess.question.explanation}</p><Passages passages={guess.passages} /></>
			: <div className="pp-actions"><Button size="sm" variant="primary" onClick={() => openSection(index ?? 0)}>Read to find out</Button><Button size="sm" variant="ghost" onClick={see}>Show the answer now</Button>{section && <span className="pp-faint">It is in {sectionName(section)}, p. {proof!.page}.</span>}</div>
			: early ? <p className="pp-faint">Kept. You can hold it against the paper once you have read it.</p> : <p>Was that what they found? Say below what they did find, and what surprised you.</p>}
	</section>;
}

/** A guess before reading. A wrong one is worth as much: what it makes you look for is the point. */
export function Prediction() {
	const { progress, questions, change } = usePaperDesk();
	const guess = questions.find((question) => question.kind === "predict");
	const response = useRef<UiQuestionGroupResponse | undefined>(undefined);
	const [ready, setReady] = useState(false);
	const [words, setWords] = useState("");
	const heard = useCallback((value: UiQuestionGroupResponse, complete: boolean) => { response.current = complete ? value : undefined; setReady(complete); }, []);
	if (progress.expected) return <Expectation early />;
	const keep = () => {
		const now = Date.now();
		const chosen = response.current;
		if (guess && chosen) change((current) => ({ ...withAnswer(current, guess, gradeQuestionResponse(guess.question, chosen) ?? 0, false, now), expected: { text: answerText(guess.question, chosen), at: now } }));
		else if (!guess && words.trim()) change((current) => ({ ...current, expected: { text: words.trim(), at: now }, studiedAt: now }));
	};
	return <section className="pp-predict pp-question" aria-labelledby="pp-predict">
		<h3 id="pp-predict">Before you read</h3>
		{guess ? <div className="lesson-frame"><Question node={guess.question} disabled={false} hideSubmit onAdvance={keep} onResponseChange={heard} /></div>
			: <><label className="pp-prompt" htmlFor="pp-expect">What do you think they found, and why?</label><textarea id="pp-expect" rows={2} value={words} onChange={(event) => setWords(event.currentTarget.value)} /></>}
		<div className="pp-actions"><Button variant="primary" disabled={guess ? !ready : !words.trim()} onClick={keep}>Keep my guess</Button><span className="pp-faint">Nobody marks it. Having guessed, you read for the answer.</span></div>
	</section>;
}
