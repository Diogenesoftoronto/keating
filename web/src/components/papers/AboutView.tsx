import { useMemo } from "react";
import { authorLine, licenceMeaning, readingMinutes, sayWho, sectionBlocks } from "../../../../shared/papers/index.js";
import { parseRepoRef } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow, Note } from "../../design-system/kit";
import { codePath } from "../../keating/codebase/address";
import { MARKS } from "../../keating/papers/progress";
import { sectionName, untilTheResult } from "../../keating/papers/reading";
import { placeToGetIt } from "../../keating/papers/sources";
import { usePaperDesk, plural } from "./desk";
import { Prediction } from "./Prediction";

export const LEVELS = { 1: "A good first paper", 2: "Some background helps", 3: "Written for people of the field" } as const;

/** The page of a paper's code in the codebase reader, when it can open it. */
export function codeLink(address: string): { to: string; name: string } | undefined {
	const parsed = parseRepoRef(address);
	return parsed.ok ? { to: codePath(parsed.ref), name: [parsed.ref.owner, parsed.ref.repo].filter(Boolean).join("/") } : undefined;
}

/** What this paper is, who made it and why, and a guess at what it found. */
export function AboutView() {
	const { paper, progress, goTo, openSection, show } = usePaperDesk();
	const { meta, entry, outline, sections, pages, words, figures } = paper;
	const minutes = readingMinutes(words);
	const abstract = useMemo(() => {
		const own = sections.findIndex((section) => section.title === "Abstract");
		return meta.abstract ?? (own < 0 ? "" : sectionBlocks(pages, sections, own).filter(({ block }) => block.kind === "paragraph").map(({ block }) => block.text).join(" "));
	}, [meta.abstract, sections, pages]);
	const parts = useMemo(() => untilTheResult(abstract), [abstract]);
	const source = placeToGetIt(paper.ref) ?? entry?.source;
	const place = progress.place && sections.find((section) => section.id === progress.place!.section);
	const started = Object.keys(progress.read).length > 0 || (progress.place !== undefined && progress.place.page > 1);
	const code = (entry?.code ?? []).flatMap((address) => codeLink(address) ?? []);
	return <div className="pp-about">
		<header>
			<Eyebrow muted>{[entry?.field, entry && LEVELS[entry.level]].filter(Boolean).join(" · ") || "Paper"}</Eyebrow>
			<h1>{meta.title}</h1>
			<p>{[authorLine(meta.authors), meta.venue, meta.year].filter(Boolean).join(" · ")}</p>
		</header>
		<div className="pp-about-main">
			{paper.doubtful && <Note tone="warn">The file you chose does not have this title on its first pages. Check that it is the paper you meant.</Note>}
			{paper.scanned && <Note tone="warn">This file holds pictures of its pages and no text. You can read it here, but Keating cannot quote from it or ask about it.</Note>}
			{entry ? <p className="pp-lead">{entry.summary}</p> : parts.opening && <p className="pp-lead">{parts.opening}</p>}
			{!entry && parts.rest && <details className="pp-abstract"><summary>{parts.opening ? "The rest of the abstract, with what they found" : "The abstract, with what they found"}</summary><p>{parts.rest}</p></details>}
			<div className="pp-actions"><Button variant="primary" glyph="book" onClick={() => started ? show("read") : openSection(0)}>{started && place ? `Read on in ${sectionName(place)}` : "Read it"}</Button><span className="pp-faint">{plural(pages.length, "page")}, about {minutes} minutes</span></div>
			<Prediction />
			{outline?.about && <section><h3>Who made it, and why</h3><p>{outline.about.who}</p><p>{outline.about.why}</p></section>}
			{sections.length > 1 && <section><h3>What is in it</h3><ol className="pp-contents">{sections.map((section, index) => {
				const mark = progress.marks[section.id];
				return <li key={section.id} data-back={section.back}><button type="button" onClick={() => openSection(index)}><b>{sectionName(section)}</b><small>p. {section.page}{mark && mark !== "unstarted" ? ` · ${MARKS[mark][1]}` : ""}</small></button>{section.says && <p>{section.says}</p>}</li>;
			})}</ol></section>}
			{(outline?.figures.length || figures.length > 0) && <section><h3>Figures and tables</h3><ul className="pp-contents">{outline?.figures.length ? outline.figures.map((figure) => <li key={figure.label}><button type="button" onClick={() => goTo({ page: figure.page, block: figures.find((one) => one.label === figure.label)?.block })}><b>{figure.label}</b><small>p. {figure.page}</small></button>{figure.says && <p>{figure.says}</p>}</li>)
				: figures.map((figure) => <li key={`${figure.label} ${figure.page}`}><button type="button" onClick={() => goTo({ page: figure.page, block: figure.block })}><b>{figure.label}</b><small>p. {figure.page}</small></button><p>{figure.caption.length > 160 ? `${figure.caption.slice(0, 157)}…` : figure.caption}</p></li>)}</ul></section>}
		</div>
		<aside className="pp-facts" aria-label="Facts about this paper">
			{entry && entry.before.length > 0 && <section><h3>Know first</h3><ul>{entry.before.map((one) => <li key={one}>{one}</li>)}</ul></section>}
			{entry && <section><h3>Afterwards you can explain</h3><ul>{entry.after.map((one) => <li key={one}>{one}</li>)}</ul></section>}
			{outline && outline.terms.length > 0 && <section><h3>Words it uses</h3><dl>{outline.terms.map((term) => <div key={term.term}><dt>{term.term} <button type="button" className="pp-link" onClick={() => goTo({ page: term.page, quote: term.term })}>p. {term.page}</button></dt><dd>{term.meaning}</dd></div>)}</dl></section>}
			<section><h3>The paper itself</h3>
				{source && <p><a href={source} target="_blank" rel="noreferrer">Its page at the source <KeatingGlyph name="ext" size={12} /></a></p>}
				{meta.licence ? <p><a href={meta.licence.url} target="_blank" rel="noreferrer">{meta.licence.name}</a>: {licenceMeaning(meta.licence)}{entry && ` Checked on ${entry.licence.checked}.`}</p> : <p>Its licence is not known here. Keating keeps this copy on your device only.</p>}
				{code.map((one) => <p key={one.to}>Its code: <a href={one.to}>{one.name}</a></p>)}
			</section>
			{paper.prepared && entry ? <section><h3>Who wrote this page</h3><p>{sayWho(entry)}</p></section> : !paper.scanned && <p className="pp-faint">Nobody has prepared this paper, so its questions come from how it is built.</p>}
		</aside>
	</div>;
}
