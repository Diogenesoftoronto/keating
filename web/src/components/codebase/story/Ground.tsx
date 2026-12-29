import type { StoryFoundation } from "../../../../../shared/codebase/index.js";
import { paperPage } from "../../../../../shared/papers/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { AppLink } from "../../AppLink";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { Entry } from "./Now";
import { Names, Quote, useStory } from "./parts";

const KINDS: Record<StoryFoundation["kind"], string> = { paper: "Paper", standard: "Standard", article: "Article" };
const at = (id: string) => (/^https?:/.test(id) ? new URL(id).hostname.replace(/^www\./, "") : id.replace(/^(\w+):/, (_, scheme: string) => `${{ arxiv: "arXiv", doi: "DOI", rfc: "RFC", pep: "PEP", acl: "ACL", openreview: "OpenReview" }[scheme] ?? scheme} `));

/** Published work the code says it rests on, and the lines that say so. */
export function Foundations() {
	const { story } = useStory();
	const { open } = useDesk();
	return <ul className="cs-foundations">{story.foundations.map((entry) => { const page = entry.kind === "paper" ? paperPage(entry.id) : undefined; return <li key={entry.id}>
		<p className="cs-when">{KINDS[entry.kind]} · {at(entry.id)}</p>
		<h3><a href={entry.url} target="_blank" rel="noreferrer">{entry.title ?? at(entry.id)}<KeatingGlyph name="ext" size={12} label="Opens in a new tab" /></a></h3>
		{entry.words && <p className="cs-around"><CodeSpans text={entry.words} /></p>}
		<ul className="cb-links">{entry.citations.map((citation) => <li key={`${citation.path}:${citation.startLine}`}><button type="button" onClick={() => open(citation)}><span>{citation.path}<small>:{citation.startLine}</small></span></button></li>)}</ul>
		{page && <p className="cs-read"><AppLink className="cb-link" to={page}>Read it with Keating</AppLink></p>}
	</li>; })}</ul>;
}

/** How to take part, from the repository's own guides. */
export function JoiningIn() {
	const { story: { takingPart } } = useStory();
	const { open, navigator } = useDesk();
	const { guide, conduct, decisions, owners, firstIssues } = takingPart;
	const file = (path: string, words: string) => (navigator.file(path) ? <button type="button" className="cb-link" onClick={() => open({ path })}>{words}</button> : <code>{path}</code>);
	return <>
		{(guide || conduct) && <p>{guide && <>Read {file(guide, "the contributing guide")} before you change anything.</>}{conduct && <> {guide ? "People here have agreed to" : "Read"} {file(conduct, "a code of conduct")}.</>}</p>}
		{decisions && <div className="cs-list"><h3>How decisions are made</h3><Quote quote={decisions} /></div>}
		{owners.length > 0 && <div className="cs-list"><h3>Who looks after what</h3><dl className="cs-owners">{owners.map((entry) => <div key={entry.paths}><dt><code>{entry.paths}</code></dt><dd><Names ids={entry.people} /></dd></div>)}</dl></div>}
		{firstIssues.length > 0 && <div className="cs-list"><h3>Good to begin with</h3><ul className="cb-links">{firstIssues.map((id) => <Entry key={id} id={id} />)}</ul></div>}
	</>;
}
