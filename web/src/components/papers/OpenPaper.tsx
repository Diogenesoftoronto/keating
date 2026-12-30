import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { describePaperRef, parsePaperRef, type PaperRef } from "../../../../shared/papers/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button } from "../../design-system/kit";
import { paperSplat } from "../../keating/papers/address";
import { holdFile } from "../../keating/papers/library";
import { PaperSourceError } from "../../keating/papers/sources";

/** What pressing Open will do, for each kind of address. */
function plan(ref: PaperRef): string {
	const what = describePaperRef(ref);
	const found = `This is ${what}.`;
	switch (ref.source) {
		case "keating": return `${found} It opens at once.`;
		case "web": return `${found} Your browser will ask that site for the file.`;
		case "openreview": return `${found} OpenReview gives its papers only to people, so you will be asked for the PDF.`;
		case "doi": case "pubmed": return `${found} Keating looks for a copy that is free to read.`;
		default: return `${found} It comes straight from its source.`;
	}
}

/** Any link to a paper, an id, or a file. It says what it recognised before it opens anything. */
export function OpenPaper() {
	const navigate = useNavigate();
	const [value, setValue] = useState("");
	const [problem, setProblem] = useState<string>();
	const [over, setOver] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const parsed = value.trim() ? parsePaperRef(value) : undefined;

	const open = (ref: PaperRef) => void navigate({ to: "/papers/$", params: { _splat: paperSplat(ref) }, ...(ref.source === "web" ? { state: { allowed: true } as never } : {}) });
	function submit(event: FormEvent) {
		event.preventDefault();
		if (!parsed) return;
		if (parsed.ok) open(parsed.ref); else setProblem(parsed.message);
	}
	async function take(file: File | undefined) {
		if (!file) return;
		setProblem(undefined);
		try { open(await holdFile(file)); } catch (error) { setProblem(error instanceof PaperSourceError ? error.message : "That file could not be read."); }
	}
	return <form className="pp-open" data-over={over || undefined} onSubmit={submit} onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
		onDrop={(event) => { event.preventDefault(); setOver(false); void take(event.dataTransfer.files[0]); }}>
		<label htmlFor="pp-open">A paper on arXiv, bioRxiv, medRxiv, PubMed Central or OpenReview, a DOI, or a PDF</label>
		<div><KeatingGlyph name="link" size={18} /><input id="pp-open" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} autoFocus placeholder="arxiv.org/abs/2201.11903" value={value} aria-invalid={problem !== undefined || undefined} aria-describedby="pp-open-help"
			onChange={(event) => { setValue(event.currentTarget.value); setProblem(undefined); }} onPaste={(event) => { const pasted = parsePaperRef(event.clipboardData.getData("text")); if (!pasted.ok && !value) setTimeout(() => setProblem(pasted.message)); }} />
			<Button type="submit" variant="primary" disabled={!value.trim()}>Open</Button></div>
		<p id="pp-open-help" role="status" data-problem={problem !== undefined || undefined}>{problem ?? (parsed?.ok ? plan(parsed.ref) : <>Paste a link or an id, such as <code>10.1371/journal.pmed.0020124</code>.</>)}</p>
		<p>Or <button type="button" className="pp-link" onClick={() => input.current?.click()}>choose a PDF</button> from this device, or drop one here. It is not uploaded.</p>
		<input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="A PDF from this device" onChange={(event) => { const [file] = event.currentTarget.files ?? []; event.currentTarget.value = ""; void take(file); }} />
	</form>;
}
