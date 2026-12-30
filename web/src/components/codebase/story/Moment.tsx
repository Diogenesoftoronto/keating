import type { StoryMoment, StoryMomentKind } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph, type GlyphName } from "../../../design-system/glyphs";
import { Button } from "../../../design-system/kit";
import { isFromNotes } from "../../../keating/codebase/story";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { Because, Names, Parts, Quote, useStory } from "./parts";
import { sentence } from "./words";

export const MOMENT_KINDS: Record<StoryMomentKind, { name: string; glyph: GlyphName }> = {
	beginning: { name: "Beginning", glyph: "flag" }, decision: { name: "Decision", glyph: "fork" }, release: { name: "Release", glyph: "send" },
	rewrite: { name: "Rewrite", glyph: "refresh" }, incident: { name: "Something broke", glyph: "alert" }, undo: { name: "Taken back", glyph: "undo" },
	ability: { name: "Something new", glyph: "sprout" }, fix: { name: "Mended", glyph: "tool" }, change: { name: "Change", glyph: "compare" },
};
export const WENT_WRONG: ReadonlySet<StoryMomentKind> = new Set<StoryMomentKind>(["incident", "undo"]);

const PARTS_PLAYED = [["raised", "Raised by"], ["made", "Made by"], ["reviewed", "Reviewed by"], ["discussed", "Discussed with"]] as const;
const FILES = 5;

/** A turning point: the problem, what was decided and why, what was turned down, and what it did to the code. */
export function Moment({ moment, open, toggle }: { moment: StoryMoment; open: boolean; toggle(): void }) {
	const desk = useDesk();
	const { source } = useStory();
	const { kind, title, date, problem, reasons, turnedDown, people, modules, paths, change } = moment;
	const known = paths.filter((path) => desk.navigator.file(path)).slice(0, FILES);
	const where = source(moment.sources[0] ?? "")?.url;
	return <li className="cs-moment" id={`moment-${moment.id}`} data-open={open || undefined} data-wrong={WENT_WRONG.has(kind) || undefined}>
		<span className="cs-moment-mark"><KeatingGlyph name={MOMENT_KINDS[kind].glyph} size={13} /></span>
		<div>
			<h4><button type="button" aria-expanded={open} onClick={toggle}><CodeSpans text={title} /><KeatingGlyph name={open ? "chevu" : "chev"} size={13} /></button></h4>
			<p className="cs-when">{MOMENT_KINDS[kind].name} · <time dateTime={date}>{sentence.day(date)}</time></p>
			{!open && reasons[0] && <Because reason={reasons[0]} />}
			{open && <div className="cs-moment-body">
				{problem && <section><h5>The problem</h5><Quote quote={problem} /></section>}
				{reasons.length > 0 && <section><h5>{reasons.every((reason) => reason.basis === "inferred") ? "Why, as far as anyone can tell" : isFromNotes(moment.id) ? "What its notes say" : "Why it was done"}</h5>{reasons.map((reason) => <Because key={reason.text} reason={reason} full />)}</section>}
				{turnedDown.length > 0 && <section><h5>What was turned down</h5>{turnedDown.map((quote) => <Quote key={quote.text} quote={quote} />)}</section>}
				{(modules.length > 0 || known.length > 0) && <section><h5>What it changed</h5>
					{modules.length > 0 && <p>Mostly <Parts paths={modules} />.</p>}
					{known.length > 0 && <ul className="cb-links">{known.map((path) => <li key={path}><button type="button" onClick={() => desk.open({ path })}><span>{path}</span></button></li>)}</ul>}
				</section>}
				{people.length > 0 && <p className="cs-who">{PARTS_PLAYED.map(([part, words]) => { const ids = people.filter((entry) => entry.part === part).map((entry) => entry.person); return ids.length > 0 && <span key={part}>{words} <Names ids={ids} />. </span>; })}</p>}
				<div className="cb-actions">
					{change && desk.review && <Button size="sm" variant="primary" glyph="right" onClick={() => desk.review!(change)}>Walk through the change</Button>}
					<Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ text: `Why was this done: “${title}”? What was the problem, and what else could they have done?` })}>Ask about it</Button>
					{where && <a className="cb-link" href={where} target="_blank" rel="noreferrer">Read the original<KeatingGlyph name="ext" size={11} label="Opens in a new tab" /></a>}
				</div>
			</div>}
		</div>
	</li>;
}
