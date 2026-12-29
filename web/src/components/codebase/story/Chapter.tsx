import { useMemo, useState, type ReactNode } from "react";
import type { StoryEra } from "../../../../../shared/codebase/index.js";
import { questionIn } from "../../../keating/codebase/story";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button } from "../../../design-system/kit";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { plural } from "../labels";
import { QuestionCard } from "../QuestionCard";
import { Moment } from "./Moment";
import { Names, Parts, useStory } from "./parts";
import { stretch } from "./words";

/** One question about the reasons in a chapter, opened when the learner wants it. */
function Check({ era }: { era: StoryEra }) {
	const desk = useDesk();
	const { story } = useStory();
	const [credit, setCredit] = useState<number>();
	// Chosen when the chapter opens: answering it must not swap it for another.
	const question = useMemo(() => questionIn(story, era, desk.questions, (id) => desk.progress.questions[id]?.right ?? false), [story, era, desk.questions]);
	if (!question) return null;
	return <details className="cs-check"><summary><KeatingGlyph name="quiz" size={14} /> Check yourself on this chapter</summary><QuestionCard question={question} answered={credit} onAnswered={setCredit} /></details>;
}

export interface ChapterProps {
	era: StoryEra;
	number: number;
	opened: ReadonlySet<string>;
	toggle(moment: string): void;
	/** Only turning points that pass are listed; the rest are counted. */
	shows(moment: string): boolean;
	showAll(): void;
}

/** A stretch of the history with one character: what it was about, its turning points, and beside them the facts. */
export function Chapter({ era, number, opened, toggle, shows, showAll }: ChapterProps) {
	const desk = useDesk();
	const { moment } = useStory();
	const listed = era.moments.filter(shows);
	const hidden = era.moments.length - listed.length;
	const facts = ([
		["Most of the work", era.busiest.length > 0 && <Parts paths={era.busiest} />],
		["Appeared", era.appeared.length > 0 && <Parts paths={era.appeared} />],
		["Went away", era.removed.length > 0 && era.removed.map((path, index) => <span key={path}>{index > 0 && ", "}<code>{path}</code></span>)],
		["First came along", era.joined.length > 0 && <Names ids={era.joined} />],
	] satisfies Array<[string, ReactNode]>).filter(([, value]) => value);
	return <section className="cs-chapter-text" id={`chapter-${era.id}`} data-part={era.id} aria-labelledby={`chapter-${era.id}-title`}>
		<header><b>{number}</b><div><h3 id={`chapter-${era.id}-title`} tabIndex={-1}>{era.title}</h3><p className="cs-when">{stretch(era.from, era.to)}</p></div></header>
		<div className="cs-chapter-main">
			{era.summary && <p className="cb-why"><CodeProse text={era.summary} /></p>}
			{listed.length > 0 && <ol className="cs-moments">{listed.map((id) => { const found = moment(id); return found && <Moment key={id} moment={found} open={opened.has(id)} toggle={() => toggle(id)} />; })}</ol>}
			{hidden > 0 && <p className="cb-faint">{plural(hidden, "turning point")} here did not change the part you are following. <button type="button" className="cb-link" onClick={showAll}>Show everything</button></p>}
		</div>
		<aside>{facts.length > 0 && <dl>{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}<Check era={era} /><Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ text: `Tell me about chapter ${number} of this repository, “${era.title}” (${stretch(era.from, era.to)}). What were they trying to do, what got in their way, and what came of it?` })}>Ask about this chapter</Button></aside>
	</section>;
}
