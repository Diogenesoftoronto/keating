import type { ReactNode } from "react";
import type { IndexPhase } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, ButtonLink, Meter } from "../../design-system/kit";
import { ShaderSurface } from "../../design-system/shaders";
import { codePath } from "../../keating/codebase/address";
import type { OpenFailure, OpenStage } from "../../keating/codebase/library";
import { plural } from "./labels";

/** What Keating does with a repository, in the order it does it. */
const STEPS: Array<{ phases: IndexPhase[]; doing: string }> = [
	{ phases: ["resolving", "listing"], doing: "Finding the files" },
	{ phases: ["fetching"], doing: "Reading them" },
	{ phases: ["analysing"], doing: "Finding what each one defines" },
	{ phases: ["linking"], doing: "Working out how they connect" },
];

export function StageReport({ stage }: { stage: OpenStage }) {
	const progress = stage.kind === "indexing" ? stage.progress : null;
	const at = progress ? STEPS.findIndex((step) => step.phases.includes(progress.phase)) : stage.kind === "looking" ? -1 : 0;
	const side = progress?.side;
	return <div className="cb-stage-report" role="status">
		<ol>{STEPS.map((step, index) => <li key={step.doing} data-state={index < at ? "done" : index === at ? "now" : undefined}>
			<span>{index < at ? <KeatingGlyph name="check" size={12} label="Done" /> : index + 1}</span><b>{step.doing}</b>
			{index === at && progress && progress.filesTotal > 0 && <><small>{progress.filesDone.toLocaleString()} of {plural(progress.filesTotal, "file")}</small><Meter label={step.doing} value={progress.filesDone} max={progress.filesTotal} progress /></>}
		</li>)}</ol>
		{side && <p>{side === "before" ? "First the code as it was, then as it is after the change." : "Now the code after the change."}</p>}
	</div>;
}

export function OpeningPage({ name, stage, note }: { name: string; stage: OpenStage; note?: ReactNode }) {
	return <div className="cb-opening"><ShaderSurface effect="ink" /><div>
		<h2>{stage.kind === "looking" ? "Opening" : "Reading"} {name}</h2>
		<StageReport stage={stage} />
		<p>{note ?? "The first time takes a few seconds. After that it opens from this device."}</p>
	</div></div>;
}

export function FailurePage({ failure, retry, owner, repo }: { failure: OpenFailure; retry(): void; owner: string; repo: string }) {
	return <div className="cb-opening"><div role="alert">
		<h2>{failure.title}</h2><p>{failure.message}</p>
		{failure.folders && <ul className="cb-folders">{failure.folders.map((folder) => <li key={folder}><ButtonLink href={codePath({ owner, repo, ref: "HEAD", subpath: folder })} glyph="folder">{folder}</ButtonLink></li>)}</ul>}
		<div className="cb-actions">{failure.retry && <Button variant="primary" glyph="refresh" onClick={retry}>Try again</Button>}<ButtonLink to="/code">All codebases</ButtonLink></div>
	</div></div>;
}
