import { useMemo } from "react";
import { type AtlasLink, type AtlasNeighbour, type AtlasNode } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button, Eyebrow, IconButton, Meter } from "../../../design-system/kit";
import { blankMapId, questionsIn, type CodebaseMap } from "../../../keating/codebase/map";
import { isDue, type ModuleProgress } from "../../../keating/codebase/progress";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { ago, plural } from "../labels";
import { PartStory, StandingOut } from "../story/PartStory";
import { fullName, sizeOf } from "./drawing";
import type { BlankTry } from "./MapLevel";

const KINDS: Record<AtlasNode["kind"], string> = { repository: "Whole repository", package: "Package", folder: "Folder", group: "Group of files", file: "File" };
const KEY_FILES = 5;
/** Longer lists open on request. */
const SHOWN = 6;

function Evidence({ record }: { record: ModuleProgress }) {
	const lines = [
		record.stops > 0 && { label: "Places read", value: record.stopsRead, max: record.stops },
		record.answered > 0 && { label: "Latest answers right", value: record.right, max: record.answered },
	].filter((line) => line !== false);
	return <div className="cb-evidence">{lines.map((line) => <div key={line.label}><span>{line.label}</span><b>{line.value} of {line.max}</b><Meter label={line.label} value={line.value} max={line.max} /></div>)}
		{!record.answered && record.questions > 0 && <p className="cb-faint">You have not been asked about it yet, so there is nothing to say about what you know.</p>}
		{record.due > 0 && <p className="cb-faint">{plural(record.due, "answer is", "answers are")} due again.</p>}</div>;
}

function Neighbours({ title, found, choose }: { title: string; found: AtlasNeighbour[]; choose(links: AtlasLink[]): void }) {
	if (!found.length) return null;
	const row = ({ node, links, count }: AtlasNeighbour) => <li key={node.id}><button type="button" onClick={() => choose(links)}><span>{fullName(node)}</span><small>{plural(count, "place")}</small></button></li>;
	return <section><h4>{title} <span>{found.length}</span></h4><ul className="cb-links">{found.slice(0, SHOWN).map(row)}</ul>
		{found.length > SHOWN && <details className="cb-more"><summary>{found.length - SHOWN} more</summary><ul className="cb-links">{found.slice(SHOWN).map(row)}</ul></details>}
	</section>;
}

/** One part of the repository: what it is for, what it is tied to, and what the learner has shown about it. */
export function PartNote({ map, node, record, chooseLinks, takeBlank }: { map: CodebaseMap; node: AtlasNode; record: ModuleProgress; chooseLinks(links: AtlasLink[]): void; takeBlank?: () => void }) {
	const desk = useDesk();
	const { index } = map.atlas;
	const plate = map.plate(node.id);
	const questions = useMemo(() => questionsIn(map.atlas, node, desk.questions), [map, node, desk.questions]);
	const inside = useMemo(() => node.files.map((position) => index.files[position]!), [node, index]);
	const paths = useMemo(() => new Set(inside.map((file) => file.path)), [inside]);
	const stops = desk.taught.stops.filter((stop) => paths.has(stop.path));
	const key = useMemo(() => [...inside].filter((file) => file.category === "source").sort((a, b) => b.rank - a.rank).slice(0, KEY_FILES), [inside]);
	const named = desk.progress.questions[blankMapId(node.id)];
	const name = fullName(node);
	const whole = node.kind === "repository";
	return <article className="cb-note" aria-label={`About ${name}`}>
		<Eyebrow>{[KINDS[node.kind], sizeOf(node), whole ? index.stats.lines > 0 && `${plural(index.stats.lines, "line")} of code` : plural(node.lines, "line")].filter(Boolean).join(" · ")}</Eyebrow>
		<h3>{name}</h3>
		{node.purpose && <p className="cb-why"><CodeProse text={node.purpose} from={key[0] && { path: key[0].path, line: 1 }} /></p>}
		{plate.doors.slice(0, 3).map((door) => <p key={door.path} className="cb-fact"><KeatingGlyph name="play" size={13} /> <span><CodeSpans text={door.entry.reason} /> <button type="button" className="cb-link" onClick={() => desk.open({ path: door.path, ...(door.entry.line ? { startLine: door.entry.line, endLine: door.entry.line } : {}) })}>{door.path}</button></span></p>)}
		<Evidence record={record} />
		<div className="cb-actions">
			{questions.length > 0 && <Button size="sm" glyph="quiz" onClick={() => desk.practise(whole ? {} : { only: questions.map((question) => question.id) })}>Quiz me on it ({questions.length})</Button>}
			{takeBlank && <Button size="sm" glyph="layers" onClick={takeBlank}>Name the parts</Button>}
			<Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ text: whole ? "Walk me through how this repository is put together, from where it starts." : `What is \`${name}\` responsible for, and what would break if it were gone?` })}>Ask about it</Button>
		</div>
		{named && <p className="cb-faint"><KeatingGlyph name={named.right ? "check" : "quiz"} size={13} /> {named.right ? "You named every part here" : "You have not named every part here yet"}, {ago(named.answeredAt, desk.now)}{isDue(named, desk.now) ? ". It is due again" : ""}.</p>}
		{desk.story && (whole ? <StandingOut /> : <PartStory id={node.id} />)}
		{stops.length > 0 && <section><h4>In the course <span>{stops.length}</span></h4><ul className="cb-links">{stops.slice(0, SHOWN).map((stop) => <li key={stop.id}><button type="button" onClick={() => desk.openStop(stop.id)}><span>{desk.progress.stops[stop.id] && <KeatingGlyph name="check" size={12} label="Read" />} {desk.taught.stops.indexOf(stop) + 1}. <CodeSpans text={stop.title} /></span></button></li>)}</ul></section>}
		{key.length > 0 && <section><h4>Start with</h4><ul className="cb-links">{key.map((file) => <li key={file.path}><button type="button" onClick={() => desk.open({ path: file.path })}><span>{file.path}</span>{file.summary && <small><CodeSpans text={file.summary} /></small>}</button></li>)}</ul></section>}
		<Neighbours title="Used by" found={plate.usedBy} choose={chooseLinks} />
		<Neighbours title="Uses" found={plate.uses} choose={chooseLinks} />
		{plate.libraries.length > 0 && <section><h4>From outside</h4><p className="cb-packages">{plate.libraries.map((library) => <code key={library.name} title={`Imported by ${plural(library.files, "file")}`}>{library.name}</code>)}</p></section>}
	</article>;
}

const PROOFS = 12;

/** Why an arrow is there: the lines of code behind it. */
export function LinkNote({ map, links, close }: { map: CodebaseMap; links: readonly AtlasLink[]; close(): void }) {
	const desk = useDesk();
	const { nodes } = map.atlas;
	const nameOf = (id: string) => fullName(nodes.get(id)!);
	const places = links.reduce((sum, link) => sum + link.count, 0);
	return <article className="cb-note" aria-label="Why these two are linked">
		<div className="ca-note-head"><Eyebrow>{plural(places, "place")} in the code</Eyebrow><IconButton size="sm" glyph="x" label="Close" onClick={close} /></div>
		{links.map((link) => {
			const rows = link.proofs.map((proof) => <li key={`${proof.from}:${proof.line}:${proof.to}`}><button type="button" onClick={() => desk.open({ path: proof.from, startLine: proof.line, endLine: proof.line })}><span>{proof.from}<small>:{proof.line}</small></span><small>{proof.names.length ? <>takes <code>{proof.names.join(", ")}</code></> : proof.reference ? "refers to it" : "loads it"}{" "}from {proof.to.split("/").pop()}</small></button></li>);
			return <section key={`${link.from}>${link.to}`} className="ca-proofs">
				<h3><button type="button" className="cb-link" onClick={() => desk.openModule(link.from)}>{nameOf(link.from)}</button><span className="ca-uses">uses</span><button type="button" className="cb-link" onClick={() => desk.openModule(link.to)}>{nameOf(link.to)}</button></h3>
				{link.names.length > 0 && link.count > 1 && <p className="cb-faint">Mostly for <code>{link.names.join(", ")}</code></p>}
				<ul className="cb-links">{rows.slice(0, PROOFS)}</ul>
				{rows.length > PROOFS && <details className="cb-more"><summary>{rows.length - PROOFS} more</summary><ul className="cb-links">{rows.slice(PROOFS)}</ul></details>}
				{link.count > link.proofs.length && <p className="cb-faint">These are the {link.proofs.length} most central of {link.count.toLocaleString()}.</p>}
			</section>;
		})}
		<div className="cb-actions"><Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ text: `Why does \`${nameOf(links[0]!.from)}\` depend on \`${nameOf(links[0]!.to)}\`? Show me the lines that matter.` })}>Ask about this link</Button></div>
	</article>;
}

/** The names waiting to be put back, and how it went. */
export function BlankNote({ blank, right, counts, grade, again, leave }: { blank: BlankTry; right: number; /** Whether this try is kept as an answer. */ counts: boolean; grade(): void; again(): void; leave(): void }) {
	const left = [...blank.names];
	for (const name of Object.values(blank.chosen)) { const at = left.indexOf(name); if (at >= 0) left.splice(at, 1); }
	const total = blank.names.length;
	return <article className="cb-note" aria-label="Name the parts">
		<Eyebrow>From memory</Eyebrow>
		<h3>{blank.graded ? (right === total ? "Every part in its place" : `${right} of ${total} in place`) : "Which part is which?"}</h3>
		{blank.graded
			? <p className="cb-why">{right === total ? "You can find your way around this level without the labels. It comes back in a few days, to see whether that lasts." : "The names are back on the map, with yours beside the ones that were off. Look at what the arrows into those parts have in common, then try again."}</p>
			: <>
				<p className="cb-why">The names are off the map. What each part does, how much it holds and what leans on it are still there. Point at a part to see what is taken from it.</p>
				{!counts && <p className="cb-faint">You have just seen the names, so this try is for practice. The next one that counts is when you come back.</p>}
				<section><h4>Names to place <span>{left.length}</span></h4><ul className="ca-tray">{blank.names.map((name, at) => <li key={at} data-placed={!left.includes(name) || undefined}><code>{name}</code></li>)}</ul></section>
			</>}
		<div className="cb-actions">
			{blank.graded ? <><Button size="sm" variant="primary" onClick={leave}>Back to the map</Button>{right < total && <Button size="sm" glyph="refresh" onClick={again}>Try again</Button>}</>
				: <><Button size="sm" variant="primary" glyph="check" disabled={left.length === total} onClick={grade}>Check</Button><Button size="sm" variant="ghost" onClick={leave}>Show the names</Button></>}
		</div>
	</article>;
}
