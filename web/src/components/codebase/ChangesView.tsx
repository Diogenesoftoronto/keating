import { useEffect, useState } from "react";
import { FORGES, isForge, targetOf, type ChangeWalkthrough, type RepoChangeRequest, type RepoCommit } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow, Field, Loading, TextInput } from "../../design-system/kit";
import { changeExample } from "../../keating/codebase/address";
import { askedChange, explainFailure, recentCommits, type OpenFailure } from "../../keating/codebase/library";
import type { SavedCodebase } from "../../keating/codebase/store";
import { CodeSpans } from "../lesson/CodeSpans";
import { useDesk } from "./desk";
import { ago, plural } from "./labels";
import { StageReport } from "./Opening";
import type { useCodebase } from "./use-codebase";

const RECENT = 20;
const seven = (sha: string) => sha.slice(0, 7);

/** What has changed: updates to this copy, recent commits, and any commit, pull request or patch by its link. */
export function ChangesView({ codebase, updating, update, openWalkthrough, openChange }: {
	codebase: SavedCodebase; updating: ReturnType<typeof useCodebase>["updating"]; update(): Promise<SavedCodebase | undefined>;
	openWalkthrough(walkthrough: ChangeWalkthrough, watch: boolean): void; openChange(change: RepoChangeRequest): void;
}) {
	const { now } = useDesk();
	const { repo } = codebase;
	const { kind, sha, committedAt } = repo;
	const forge = isForge(kind) ? FORGES[kind] : undefined;
	const [commits, setCommits] = useState<RepoCommit[]>();
	const [failure, setFailure] = useState<OpenFailure>();
	const [attempt, setAttempt] = useState(0);
	const [fresh, setFresh] = useState<boolean>();
	const [link, setLink] = useState("");
	const [problem, setProblem] = useState<string>();
	const [opened] = useState(() => new Set(codebase.documents.updates.map((walkthrough) => walkthrough.to)));
	useEffect(() => {
		if (!forge) return;
		const controller = new AbortController();
		setFailure(undefined);
		recentCommits(codebase, RECENT, controller.signal).then(setCommits, (error: unknown) => { if (!controller.signal.aborted) setFailure(explainFailure(error, targetOf(repo)!)); });
		return () => controller.abort();
	}, [codebase.key, sha, attempt]);
	async function check() {
		const next = await update();
		if (next) setFresh(next.repo.sha !== sha);
	}
	function follow(event: React.FormEvent) {
		event.preventDefault();
		const asked = askedChange(link, repo);
		if ("problem" in asked) setProblem(asked.problem);
		else openChange(asked.change);
	}
	const { updates } = codebase.documents;
	return <div className="cb-changes">
		<header><Eyebrow>Changes</Eyebrow><h2>Keep up with this code</h2><p>You are reading commit <code>{seven(sha)}</code>{committedAt && <> from {ago(committedAt, now)}</>}. Pick a change to walk through what it did, why it matters and what it touches.</p></header>
		{forge && <section aria-label="Update your copy">
			{updating && "stage" in updating ? <div className="cb-updating"><StageReport stage={updating.stage} /><Button size="sm" variant="ghost" onClick={updating.cancel}>Stop</Button></div>
				: <div className="cb-actions"><Button glyph="refresh" onClick={() => void check()}>Check for newer commits</Button>{fresh === false && <span role="status" className="cb-faint">Nothing new. This is the latest commit.</span>}</div>}
			{updating && "failure" in updating && <p role="alert" className="cb-faint"><b>{updating.failure.title}.</b> {updating.failure.message}</p>}
		</section>}
		{updates.length > 0 && <section><h3>Since you first opened it</h3><ul className="cb-change-list">{updates.map((walkthrough) => <li key={walkthrough.to}><button type="button" onClick={() => openWalkthrough(walkthrough, false)}>
			<b><CodeSpans text={walkthrough.title} />{!opened.has(walkthrough.to) && <em>New</em>}</b><span><CodeSpans text={walkthrough.summary} /></span><small>{walkthrough.from && `${seven(walkthrough.from)} → `}{seven(walkthrough.to)} · {plural(walkthrough.steps.length, "step")}</small></button>{walkthrough.steps.length > 0 && <Button size="sm" glyph="play" onClick={() => openWalkthrough(walkthrough, true)}>Watch</Button>}</li>)}</ul></section>}
		{forge && <section><h3>Review one change</h3>
			<form onSubmit={follow} className="cb-follow"><Field label={`A commit or ${forge.change}`} hint={forge.askForChange} error={problem}><TextInput value={link} spellCheck={false} autoComplete="off" placeholder={changeExample(repo)} onChange={(event) => { setLink(event.currentTarget.value); setProblem(undefined); }} /></Field><Button type="submit" variant="primary" disabled={!link.trim()}>Review it</Button></form>
			<h4>Recent commits</h4>
			{commits ? <ul className="cb-change-list">{commits.map((commit) => <li key={commit.sha}><button type="button" onClick={() => openChange({ commit: commit.sha })}><b>{commit.subject}</b><small>{seven(commit.sha)}{commit.author && ` · ${commit.author}`}{commit.date && ` · ${ago(commit.date, now)}`}{commit.sha === sha && " · the one you are reading"}</small></button></li>)}</ul>
				: failure ? <p className="cb-problem" role="alert"><b>{failure.title}.</b> {failure.message} {failure.retry && <Button size="sm" glyph="refresh" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}</p>
					: <Loading label={`Asking ${forge.name}`} />}
			<p className="cb-faint"><KeatingGlyph name="info" size={12} /> {forge.history}</p>
		</section>}
	</div>;
}
