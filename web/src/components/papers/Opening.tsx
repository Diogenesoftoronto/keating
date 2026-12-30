import { useRef, useState } from "react";
import { describePaperRef, type PaperRef } from "../../../../shared/papers/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, ButtonLink, Meter } from "../../design-system/kit";
import { ShaderSurface } from "../../design-system/shaders";
import type { OpenFailure, OpenStage } from "../../keating/papers/library";

const STEPS: Array<{ kind: OpenStage["kind"]; doing: string }> = [
	{ kind: "looking", doing: "Finding the paper" }, { kind: "fetching", doing: "Fetching the file" }, { kind: "reading", doing: "Working out its parts" },
];
const megabytes = (bytes: number) => `${(bytes / 1_000_000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;

function StageReport({ stage }: { stage: OpenStage }) {
	const at = STEPS.findIndex((step) => step.kind === stage.kind);
	const received = stage.kind === "fetching" ? stage.received : undefined;
	return <ol className="pp-stages" role="status">{STEPS.map((step, index) => <li key={step.kind} data-state={index < at ? "done" : index === at ? "now" : undefined}>
		<span>{index < at ? <KeatingGlyph name="check" size={12} label="Done" /> : index + 1}</span><b>{step.doing}</b>
		{index === at && received && <><small>{megabytes(received.bytes)}{received.of ? ` of ${megabytes(received.of)}` : ""}</small>{received.of !== undefined && <Meter label={step.doing} value={received.bytes} max={received.of} progress />}</>}
		{index === at && stage.kind === "reading" && <><small>page {stage.page} of {stage.pages}</small><Meter label={step.doing} value={stage.page} max={stage.pages} progress /></>}
	</li>)}</ol>;
}

/** What Keating is doing while the learner waits. */
export function OpeningPage({ address, stage }: { address: PaperRef; stage: OpenStage }) {
	return <main className="pp-opening"><ShaderSurface effect="ink" /><div>
		<h2>Opening {describePaperRef(address)}</h2>
		<StageReport stage={stage} />
		<p>The file stays on this device, so the next time it opens at once.</p>
	</div></main>;
}

/** Why a paper did not open, and every way there is to open it all the same. */
export function FailurePage({ failure, retry }: { failure: OpenFailure; retry(options?: { file?: File; allowed?: boolean }): void }) {
	const input = useRef<HTMLInputElement>(null);
	const [over, setOver] = useState(false);
	const asks = failure.problem === "ask";
	const host = failure.source && new URL(failure.source).host;
	return <main className="pp-opening" data-over={over || undefined} onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
		onDrop={(event) => { event.preventDefault(); setOver(false); const [file] = event.dataTransfer.files; if (file) retry({ file }); }}>
		<div role={asks ? undefined : "alert"}>
			<h2>{failure.title}</h2>
			<p>{failure.message}</p>
			{asks && <p>Your browser will ask {host} for this file: <code>{failure.source}</code></p>}
			<div className="pp-actions">
				{asks && <Button variant="primary" glyph="down" onClick={() => retry({ allowed: true })}>Fetch it from {host}</Button>}
				{failure.retry && <Button variant="primary" glyph="refresh" onClick={() => retry()}>Try again</Button>}
				<Button variant={asks || failure.retry ? "outline" : "primary"} glyph="doc" onClick={() => input.current?.click()}>Choose the PDF</Button>
				{failure.source && !asks && <ButtonLink href={failure.source} target="_blank" rel="noreferrer" glyph="ext">Open its page</ButtonLink>}
				<ButtonLink to="/papers" variant="ghost">All papers</ButtonLink>
			</div>
			<input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="PDF of this paper" onChange={(event) => { const [file] = event.currentTarget.files ?? []; event.currentTarget.value = ""; if (file) retry({ file }); }} />
		</div>
	</main>;
}
