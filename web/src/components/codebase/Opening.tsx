import type { ReactNode } from "react";
import type { IndexPhase } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, ButtonLink, Meter } from "../../design-system/kit";
import { ShaderSurface } from "../../design-system/shaders";
import { codePath, wholeRepository, type AnyRef } from "../../keating/codebase/address";
import type { OpenFailure, OpenStage } from "../../keating/codebase/library";
import { plural } from "./labels";

/** What Keating does with a repository, in the order it does it. */
const STEPS: Array<{ phases: IndexPhase[]; doing: string }> = [
	{ phases: ["resolving", "listing"], doing: "Finding the files" },
	{ phases: ["fetching"], doing: "Reading them" },
	{ phases: ["analysing"], doing: "Finding what each one defines" },
	{ phases: ["linking"], doing: "Working out how they connect" },
];

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;

export function StageReport({ stage }: { stage: OpenStage }) {
	const progress = stage.kind === "indexing" ? stage.progress : null;
	const at = progress ? STEPS.findIndex((step) => step.phases.includes(progress.phase)) : stage.kind === "looking" ? -1 : 0;
	const side = progress?.side;
	return <div className="cb-stage-report" role="status">
		<ol>{STEPS.map((step, index) => <li key={step.doing} data-state={index < at ? "done" : index === at ? "now" : undefined}>
			<span>{index < at ? <KeatingGlyph name="check" size={12} label="Done" /> : index + 1}</span><b>{step.doing}</b>
			{index === at && progress?.received !== undefined && <small>{megabytes(progress.received)} so far</small>}
			{index === at && progress && progress.filesTotal > 0 && <><small>{progress.filesDone.toLocaleString()} of {plural(progress.filesTotal, "file")}</small><Meter label={step.doing} value={progress.filesDone} max={progress.filesTotal} progress /></>}
		</li>)}</ol>
		{side && <p>{side === "after" ? "First the code as it is after the change, then as it was before." : "Now the code as it was before the change."}</p>}
	</div>;
}

export function OpeningPage({ name, stage, note }: { name: string; stage: OpenStage; note?: ReactNode }) {
	return <main className="cb-opening"><ShaderSurface effect="ink" /><div>
		<h2>{stage.kind === "looking" ? "Opening" : "Reading"} {name}</h2>
		<StageReport stage={stage} />
		<p>{note ?? "The first time takes a few seconds. After that it opens from this device."}</p>
	</div></main>;
}

/** `link` is the repository that would not open, for the folders of it that would. */
export function FailurePage({ failure, retry, link }: { failure: OpenFailure; retry(): void; link?: AnyRef }) {
	return <main className="cb-opening"><div role="alert">
		<h2>{failure.title}</h2><p>{failure.message}</p>
		{failure.folders && link && <ul className="cb-folders">{failure.folders.map((folder) => <li key={folder}><ButtonLink href={codePath({ ...wholeRepository(link), ref: "HEAD", subpath: folder })} glyph="folder">{folder}</ButtonLink></li>)}</ul>}
		<div className="cb-actions">{failure.retry && <Button variant="primary" glyph="refresh" onClick={retry}>Try again</Button>}<ButtonLink to="/code">All codebases</ButtonLink></div>
	</div></main>;
}
