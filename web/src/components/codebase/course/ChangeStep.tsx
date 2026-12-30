import { useEffect, useId, useRef, useState } from "react";
import { authorsWords, gradeChange, targetOf, type ChangeActivity, type CourseChange, type RepoChange, type RepoDiffFile } from "../../../../../shared/codebase/index.js";
import type { EvidenceKind } from "../../../../../shared/evidence";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Loading, TextArea } from "../../../design-system/kit";
import { NOT_KNOWN } from "../../../keating/codebase/course-answers";
import { findSmallChange, hunksOf, readCourseChange, type FoundChange } from "../../../keating/codebase/course-change";
import { explainFailure } from "../../../keating/codebase/library";
import { playCue } from "../../../keating/sound/cue";
import { answerCue } from "../../../keating/sound/cue-ids";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeDiff } from "../code-text";
import { useDesk } from "../desk";
import { plural } from "../labels";
import { WrittenWords } from "../WrittenWords";
import { Verdict, type StepProps } from "./Step";
import { useWork } from "./study";

type Search = { status: "looking" } | { status: "none" } | { status: "failed"; message: string } | { status: "found"; found: FoundChange };

const LONGEST = 1000;

/** What one file of the change looks like on both sides. */
function Patch({ file }: { file: RepoDiffFile }) {
	const language = useDesk().navigator.file(file.path)?.language ?? null;
	if (!file.patch) return <p className="cb-faint">There are no lines to show for this file.</p>;
	return <>{hunksOf(file.patch).map((hunk, at) => <CodeDiff key={at} {...hunk} path={file.path} language={language} label={`${file.path}, before and after, part ${at + 1}`} />)}</>;
}

/** Something that really happened to this code: predicted from its title, then held against what it did. */
export function ChangeStep({ unit, activity, next }: StepProps<ChangeActivity>) {
	const desk = useDesk();
	const { repo, navigator: { index } } = desk;
	const { settle } = useWork(unit, activity);
	const known = activity.change;
	const [search, setSearch] = useState<Search>({ status: "looking" });
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		const tell = (next: Search) => { if (!signal.aborted) setSearch(next); };
		setSearch({ status: "looking" });
		(known ? readCourseChange(repo, known, signal) : findSmallChange(repo, index, { signal })).then(
			(found) => tell(found ? { status: "found", found } : { status: "none" }),
			(error: unknown) => tell({ status: "failed", message: explainFailure(error, targetOf(repo)!).message }),
		);
		return () => controller.abort();
	}, [known, index, attempt, repo]);
	const again = () => setAttempt(attempt + 1);
	const question = known ?? (search.status === "found" ? search.found.question : undefined);
	// A course that names its change can ask about it before the forge has answered, and also when it does not.
	if (question) return <Predict key={question.to} unit={unit} activity={activity} question={question} search={search} again={again} next={next} />;
	if (search.status === "looking") return <Loading label="Looking for a small change that really happened here" />;
	return <div className="cb-question">
		<p className="cb-problem">{search.status === "failed" ? search.message : "None of the latest changes is small enough to work out from its title. The rest of this unit does not need one."}</p>
		<div className="cb-actions">
			{search.status === "failed" && <Button variant="primary" glyph="refresh" onClick={again}>Try again</Button>}
			<Button variant={search.status === "failed" ? "ghost" : "primary"} glyph="right" onClick={() => { settle({ kind: "exposure" }); next.run(); }}>{search.status === "failed" ? "Go on without it" : next.label}</Button>
		</div>
	</div>;
}

/** What the change was for and the lines it changed, once the learner has said what they expect. */
function Happened({ change, question, guess }: { change: RepoChange; question: CourseChange; guess: string }) {
	const words = authorsWords(change.body);
	const byPath = new Map(change.files.map((file) => [file.path, file]));
	const elsewhere = change.files.filter((file) => !question.files.some((one) => one.path === file.path));
	return <>
		<section className="cc-compare"><h4>What it was for</h4>
			{guess && <blockquote className="cc-said">{guess}</blockquote>}
			{words ? <p className="cb-author-words">{words}</p> : <p className="cb-faint">The author wrote no more than the title. The lines below say the rest.</p>}</section>
		{question.files.map(({ path }) => byPath.get(path)).filter((file) => file !== undefined).map((file, at) => <details key={file.path} className="cc-patch" open={at === 0}><summary><code>{file.path}</code></summary><Patch file={file} /></details>)}
		{elsewhere.length > 0 && <p className="cb-faint">It also touched {plural(elsewhere.length, "file")} without code to ask about: {elsewhere.map((file) => file.path).join(", ")}.</p>}
	</>;
}

function Predict({ unit, activity, question, search, again, next }: StepProps<ChangeActivity> & { question: CourseChange; search: Search; again(): void }) {
	const change = search.status === "found" ? search.found.change : undefined;
	const desk = useDesk();
	const { settle } = useWork(unit, activity);
	const [paths, setPaths] = useState<readonly string[]>([]);
	const [guess, setGuess] = useState("");
	const [result, setResult] = useState<{ credit: number; counts: EvidenceKind; skipped: boolean }>();
	const verdict = useRef<HTMLDivElement>(null);
	const field = useId();
	const { review } = desk;
	const byPath = new Map(change?.files.map((file) => [file.path, file]));
	const finish = (skipped: boolean) => {
		const chosen = skipped ? [] : paths;
		const credit = gradeChange(question, chosen);
		if (!skipped) playCue(answerCue(credit));
		setResult({ credit, skipped, counts: settle({ credit, words: skipped ? NOT_KNOWN : `${chosen.join(", ")}${guess.trim() ? `. ${guess.trim()}` : ""}` }) });
		requestAnimationFrame(() => verdict.current?.focus({ preventScroll: false }));
	};
	return <div className="cb-question cc-change">
		<p className="cb-prompt">This change really happened here. From its title alone, which of these files did it touch?</p>
		<WrittenWords text={question.title} title={`Commit ${question.to.slice(0, 7)}`} url={result && change ? change.url : null} date={change?.date ?? null} by={change?.author ?? undefined} now={desk.now} />
		<ul className="cc-files" role="group" aria-label="Files to choose from">{question.files.map(({ path, about, touched }) => {
			const picked = paths.includes(path);
			const slash = path.lastIndexOf("/") + 1;
			const file = byPath.get(path);
			const outcome = !result ? undefined : picked === touched ? touched ? "right" : "left" : "wrong";
			return <li key={path} data-result={outcome}><label>
				{result ? <span className="cc-mark">{outcome !== "left" && <KeatingGlyph name={outcome === "right" ? "check" : "x"} size={13} label={outcome === "right" ? "Right" : "Not right"} />}</span>
					: <input type="checkbox" checked={picked} onChange={() => setPaths(picked ? paths.filter((one) => one !== path) : [...paths, path])} />}
				<span><code><span>{path.slice(0, slash)}</span><b>{path.slice(slash)}</b></code>{about && <small><CodeSpans text={about} /></small>}{outcome === "wrong" && <em>{touched ? "You left this one out." : "You chose this one, and it was not touched."}</em>}</span></label>
				{result && file && <span className="cc-counts"><span className="cb-added">+{file.additions}</span> <span className="cb-removed">−{file.deletions}</span></span>}</li>;
		})}</ul>
		{!result ? <>
			<div className="cc-why"><label htmlFor={field}>What do you think it was for? You can leave this empty.</label><TextArea id={field} rows={2} maxLength={LONGEST} value={guess} onChange={(event) => setGuess(event.currentTarget.value)} /></div>
			<div className="cb-actions"><Button variant="primary" disabled={!paths.length} onClick={() => finish(false)}>Compare with what happened</Button><Button variant="ghost" onClick={() => finish(true)}>I don't know</Button></div>
		</> : <>
			{change ? <Happened change={change} question={question} guess={guess.trim()} />
				: search.status === "looking" ? <Loading label="Getting the lines that it changed" />
					: <div className="cb-problem"><p>The files that it touched are marked above. The lines that it changed could not be read. {search.status === "failed" && search.message}</p><Button size="sm" glyph="refresh" onClick={again}>Try again</Button></div>}
			<Verdict at={verdict} credit={result.credit} skipped={result.skipped} counts={result.counts} next={next}>
				{review && <p><button type="button" className="cb-link" onClick={() => review({ commit: question.to })}>Walk through this change step by step, or watch it as a film</button></p>}
			</Verdict>
		</>}
	</div>;
}
