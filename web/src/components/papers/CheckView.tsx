import { useState } from "react";
import { Button, Eyebrow, Meter } from "../../design-system/kit";
import { byKind, composeRound, QUESTION_KINDS, ROUND_SIZE } from "../../keating/papers/practice";
import { recordAnswer } from "../../keating/papers/records";
import { playCue } from "../../keating/sound/cue";
import { usePaperDesk, plural } from "./desk";
import { Expectation } from "./Prediction";

const ASKED = "Say this paper back in three sentences: what they asked, what they did, and what they found.";

/** The whole paper in the learner's own words. Nobody but them can mark it, so it is kept without a mark. */
function SayItBack() {
	const { paper, progress, change, ask } = usePaperDesk();
	const { retold } = progress;
	const [words, setWords] = useState(retold?.text ?? "");
	const [editing, setEditing] = useState(!retold);
	const keep = () => {
		const text = words.trim();
		if (!text) return;
		change((current) => ({ ...current, retold: { text, at: Date.now() }, studiedAt: Date.now() }));
		void recordAnswer(paper.meta.title, { question: ASKED, answer: text, helped: false }).catch(() => { /* It is kept with the paper as well. */ });
		playCue("reader.passage.save");
		setEditing(false);
	};
	return <section className="pp-retell" aria-labelledby="pp-retell">
		<h3 id="pp-retell">Say it back</h3>
		{editing ? <form onSubmit={(event) => { event.preventDefault(); keep(); }}>
			<label className="pp-prompt" htmlFor="pp-retold">In three sentences: what did they ask, what did they do, and what did they find?</label>
			<textarea id="pp-retold" rows={5} value={words} onChange={(event) => setWords(event.currentTarget.value)} />
			<div className="pp-actions"><Button type="submit" variant="primary" disabled={!words.trim()}>Keep it</Button>{retold && <Button variant="ghost" onClick={() => { setWords(retold.text); setEditing(false); }}>Leave it as it was</Button>}</div>
		</form> : <>
			<blockquote>{retold!.text}</blockquote>
			{paper.entry && paper.entry.after.length > 0 && <><p>Hold it against what the paper lets you explain:</p><ul className="pp-after">{paper.entry.after.map((one) => <li key={one}>{one}</li>)}</ul></>}
			<div className="pp-actions"><Button glyph="message" onClick={() => ask({ text: `Compare my summary with the paper. Say what holds, what is missing and what is wrong: ${retold!.text}` })}>Ask Keating to compare it with the paper</Button><Button variant="ghost" glyph="pen" onClick={() => setEditing(true)}>Say it better</Button></div>
		</>}
	</section>;
}

/** What the learner can do without the paper in front of them. */
export function CheckView() {
	const { paper, progress, questions, now, practise } = usePaperDesk();
	const rows = byKind(questions, progress, now);
	const round = composeRound(questions, progress, now);
	const due = rows.reduce((sum, row) => sum + row.due, 0);
	const answered = rows.reduce((sum, row) => sum + row.answered, 0);
	const all = rows.reduce((sum, row) => sum + row.all.length, 0);
	const start = (title: string, chosen: typeof questions) => {
		const next = composeRound(chosen, progress, now);
		practise(title, next.length ? next : chosen.slice(0, ROUND_SIZE), "Back to your results");
	};
	return <div className="pp-check">
		<header><Eyebrow>Check yourself</Eyebrow><h2>What can you do without the paper in front of you?</h2>
			<p>{paper.scanned ? "This file has no text, so there is nothing to ask about it here." : `Each question is settled by words of the paper, and you see them once you have answered. ${paper.prepared ? "" : "Nobody has prepared this paper, so the questions come from how it is built: they show whether you read it with attention, not whether you understood it."}`}</p></header>
		{all > 0 && <div className="pp-actions"><Button variant="primary" glyph="play" disabled={!round.length} onClick={() => practise(paper.meta.title, round, "Back to your results")}>{round.length ? `Start ${plural(round.length, "question")}` : "Nothing is due"}</Button>
			<span className="pp-faint">{[due ? `${due} due again` : "", all > answered ? `${all - answered} not asked yet` : "all asked once"].filter(Boolean).join(" · ")}</span></div>}
		<Expectation />
		<SayItBack />
		{rows.length > 0 && <section className="pp-record" aria-labelledby="pp-kinds"><h3 id="pp-kinds">Kinds of question</h3>
			<table><thead><tr><th scope="col">Kind</th><th scope="col">Right from memory</th><th scope="col"><span className="k-sr">Start</span></th></tr></thead>
				<tbody>{rows.map((row) => <tr key={row.kind}><th scope="row">{QUESTION_KINDS[row.kind].name}<small>{QUESTION_KINDS[row.kind].does}</small></th>
					<td>{row.answered ? <><Meter label={`${QUESTION_KINDS[row.kind].name}: ${row.right} of ${row.all.length} right`} value={row.right} max={row.all.length} />{row.right} of {row.all.length}</> : plural(row.all.length, "question")}{row.due > 0 && <small>{row.due} due again</small>}</td>
					<td><Button size="sm" onClick={() => start(QUESTION_KINDS[row.kind].name, row.all)}>{row.answered === row.all.length && !row.due ? "Again" : "Start"}</Button></td></tr>)}</tbody></table>
			<p className="pp-faint">This counts answers. It cannot tell whether you will remember them next month, or use them elsewhere, which is why right answers come back later.</p></section>}
	</div>;
}
