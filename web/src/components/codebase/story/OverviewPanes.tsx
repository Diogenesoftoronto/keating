import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { aboutOf, FORGES, isForge, type LocatedRepo, type StoryMoment } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph, type GlyphName } from "../../../design-system/glyphs";
import { Button, Eyebrow, Loading } from "../../../design-system/kit";
import { WHOLE_FILM } from "../../../keating/codebase/films";
import { codebaseMap } from "../../../keating/codebase/map";
import type { SavedCodebase } from "../../../keating/codebase/store";
import { momentsIn, partOf, partsChanged, people, peopleIn, streamsOf } from "../../../keating/codebase/story";
import { scrollBehavior } from "../../../lib/motion";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeProse } from "../CodeProse";
import { CourseDoor, CourseInBrief } from "../course/CourseDoor";
import type { CourseStudy } from "../course/study";
import { useDesk, useSight } from "../desk";
import { ago, languageName, plural } from "../labels";
import { Panes } from "../Panes";
import type { History } from "../use-story";
import { Chapter } from "./Chapter";
import { Foundations, JoiningIn } from "./Ground";
import { Next, Now } from "./Now";
import { Names, Quote, useStory } from "./parts";
import { People } from "./People";
import { Timeline } from "./Timeline";
import { sentence } from "./words";
import "./story.css";

interface Part {
	id: string;
	/** In the list of contents. */
	name: string;
	glyph: GlyphName;
}

/** Contents of the page, with the chapters under the history they belong to. */
function Contents({ parts, current, go }: { parts: readonly Part[]; current: string; go(id: string): void }) {
	const { story } = useDesk();
	return <nav className="cb-rail cs-contents" aria-label="On this page"><ol>{parts.map((part) => <li key={part.id}>
		<button type="button" aria-current={part.id === current ? "true" : undefined} onClick={() => go(part.id)}><span className="cs-contents-mark"><KeatingGlyph name={part.glyph} size={14} /></span><span><b>{part.name}</b></span></button>
		{part.id === "time" && story && story.eras.length > 0 && <ol>{story.eras.map((era, index) => <li key={era.id}><button type="button" aria-current={era.id === current ? "true" : undefined} onClick={() => go(era.id)}><span className="cb-stop-n">{index + 1}</span><span><b>{era.title}</b></span></button></li>)}</ol>}
	</li>)}</ol></nav>;
}

/** What it is, why it exists, and the ways into it. */
function Beginning({ codebase, study, due }: Pick<OverviewPanesProps, "codebase" | "study" | "due">) {
	const desk = useDesk();
	const { index } = desk.navigator;
	const { story } = desk;
	const [first, ...others] = story?.purpose ?? [];
	const says = codebase.description ?? aboutOf(index);
	// Until the course has been made, nothing says that there is too little code for one.
	const hasCourse = !study || study.course.units.length > 0;
	return <header className="cs-beginning" data-part="what">
		<Eyebrow>{[codebase.languages.slice(0, 2).map(languageName).join(" and "), plural(codebase.files, "file"), codebase.lines > 0 && `${plural(codebase.lines, "line")} of code`, index.license?.spdx].filter(Boolean).join(" · ")}</Eyebrow>
		<h2 tabIndex={-1}>{index.readme?.title || codebase.repo.name}</h2>
		{says && <p className="cb-lede"><CodeProse text={says} /></p>}
		<div className="cb-actions">
			{hasCourse && <CourseDoor study={study} />}
			{desk.watch && desk.tour.stops.length > 0 && <Button variant="outline" glyph="play" onClick={() => desk.watch!(WHOLE_FILM)}>Watch how it works</Button>}
			<Button variant={hasCourse ? "outline" : "primary"} glyph="shapes" onClick={() => desk.show("map")}>Explore the map</Button>
			{due > 0 ? <Button glyph="quiz" onClick={() => desk.show("practice")}>{plural(due, "answer is", "answers are")} due again</Button> : desk.questions.questions.length > 0 && <Button variant="ghost" glyph="quiz" onClick={() => desk.show("practice")}>Test yourself</Button>}
		</div>
		{study && hasCourse && <CourseInBrief study={study} />}
		{first && <section className="cs-purpose" aria-labelledby="cs-purpose"><h3 id="cs-purpose">Why it exists</h3><Quote quote={first} />{others.length > 0 && <div>{others.map((quote) => <Quote key={quote.text} quote={quote} />)}</div>}</section>}
	</header>;
}

/** The words of the forge a repository is on. A copy that is on none has nobody to ask, so its words are never shown. */
const forgeOf = ({ kind }: LocatedRepo) => FORGES[isForge(kind) ? kind : "github"];

/** What the history was read from, and what is missing from it. */
function Coverage({ history }: { history: History }) {
	const { story: { coverage, readAt } } = useStory();
	const { now, repo } = useDesk();
	const { commits, issues, pulls, complete, from, to, gaps } = coverage;
	const { change, changes } = forgeOf(repo);
	const read = [plural(commits, "commit"), pulls && plural(pulls, change, changes), issues && plural(issues, "issue")].filter((entry) => entry !== 0) as string[];
	return <div className="cs-coverage">
		<p>Read from {new Intl.ListFormat(undefined, { type: "conjunction" }).format(read)}{from && to && <>, {sentence.month(from)} to {sentence.month(to)}</>}{complete ? ", back to the first" : ""}. Put together {ago(readAt, now)}. {history.status === "reading" ? <span role="status">Reading it again…</span> : history.read && <button type="button" className="cb-link" onClick={history.read}>Read it again</button>}</p>
		{history.status === "failed" && <p role="alert">It could not be read again, so this is what was read before. {history.failure.title}. {history.failure.message}</p>}
		{gaps.length > 0 && <details className="cb-more"><summary>What is missing</summary><ul>{gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul></details>}
	</div>;
}

/** What there is to say about a history that has not been read, and the way to have it read. */
function Unread({ history }: { history: History }) {
	const { read } = history;
	const { name, changes } = forgeOf(useDesk().repo);
	if (history.status === "reading") return <div className="cs-unread"><Loading label="Reading its history" /><p>Keating is asking {name} for its commits, releases, issues and {changes}.</p></div>;
	if (history.status === "failed") return <div className="cs-unread" role="alert"><p><b>{history.failure.title}.</b> {history.failure.message}</p>{read && <Button variant="primary" glyph="refresh" onClick={read}>Try again</Button>}</div>;
	return history.status === "unread" && <div className="cs-unread"><p>{history.why ?? `Keating can read who changed this code, what they were trying to solve and what they decided, from its commits, issues and ${changes}.`}</p>{read && <Button variant="primary" glyph="clock" onClick={read}>Read its history</Button>}</div>;
}

/** The part being followed, in a few words, and the way to its place on the map. */
function Following({ box, leave }: { box: string; leave(): void }) {
	const desk = useDesk();
	const { story } = useStory();
	const { atlas } = codebaseMap(desk.navigator.index);
	const node = atlas.nodes.get(box)!;
	const known = peopleIn(atlas, story, box);
	const moments = momentsIn(atlas, story, box).length;
	const moving = story.direction.parts.find((part) => partOf(atlas, part.module) === box);
	return <div className="cs-following" role="status">
		<p><b>{node.name}</b> {node.purpose && <CodeProse text={node.purpose} />}</p>
		<p>{moving && <><CodeProse text={moving.text} /> </>}{known.length > 0 && <>Known by <Names ids={known.map((person) => person.id)} />. </>}{moments > 0 ? `${plural(moments, "turning point")} below changed it.` : "No turning point below changed it."}</p>
		<div className="cb-actions"><Button size="sm" glyph="shapes" onClick={() => desk.openModule(box)}>See it on the map</Button><Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ text: `How did \`${node.name}\` come to be the way it is? What was it trying to solve, and what changed along the way?` })}>Ask about it</Button><Button size="sm" variant="ghost" onClick={leave}>Follow everything</Button></div>
	</div>;
}

export interface OverviewPanesProps {
	codebase: SavedCodebase;
	/** The course and how far the learner is in it. Absent until it has been made. */
	study?: CourseStudy;
	/** How many answers are due to be asked again. */
	due: number;
	history: History;
	/** Turning point or chapter to open at. */
	at?: string;
	/** Keeps the address with what is open, so a link leads here and Back returns here. */
	settle(at: string): void;
}

/**
 * The first page of a repository: what it is and why it exists, how it came to
 * be this way, who makes it, and where it is going.
 */
export function OverviewPanes({ codebase, study, due, history, at, settle }: OverviewPanesProps) {
	const desk = useDesk();
	const { story, navigator: { index } } = desk;
	const { atlas } = codebaseMap(index);
	const page = useRef<HTMLDivElement>(null);
	const [current, setCurrent] = useState("what");
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	const [followed, setFollowed] = useState<string>();
	const streams = useMemo(() => (story ? streamsOf(atlas, story) : []), [atlas, story]);
	const boxes = useMemo(() => new Map(story?.moments.map((moment) => [moment.id, partsChanged(atlas, moment)])), [atlas, story]);
	const boxesOf = useCallback((moment: StoryMoment) => boxes.get(moment.id)!, [boxes]);

	const parts: Part[] = [
		{ id: "what", name: "What it is", glyph: "book" },
		{ id: "time", name: "How it got here", glyph: "clock" },
		...(story ? [
			...(people(story).length ? [{ id: "who", name: "Who makes it", glyph: "people" as const }] : []),
			...(story.threads.length || story.direction.parts.length ? [{ id: "now", name: "What is happening now", glyph: "trend" as const }] : []),
			...(story.direction.planned.length || story.direction.wanted.length ? [{ id: "next", name: "What comes next", glyph: "flag" as const }] : []),
			...(story.foundations.length ? [{ id: "ground", name: "What it rests on", glyph: "layers" as const }] : []),
			...(Object.values(story.takingPart).some((entry) => (Array.isArray(entry) ? entry.length : entry)) ? [{ id: "join", name: "Joining in", glyph: "hand" as const }] : []),
		] : []),
	];

	const find = (id: string) => page.current?.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`);
	const go = (id: string) => {
		const target = find(id);
		if (!target) return;
		target.scrollIntoView({ block: "start", behavior: scrollBehavior() });
		target.querySelector<HTMLElement>("h2,h3")?.focus({ preventScroll: true });
	};
	const openMoment = useCallback((id: string) => {
		setFollowed((box) => (box !== undefined && !boxes.get(id)?.has(box) ? undefined : box));
		setOpened((before) => new Set([...before, id]));
		requestAnimationFrame(() => {
			const target = document.getElementById(`moment-${id}`);
			target?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
			target?.querySelector("button")?.focus({ preventScroll: true });
		});
	}, [boxes]);
	useEffect(() => {
		if (!at || !story) return;
		if (boxes.has(at)) openMoment(at);
		else go(at);
		// Arriving opens it. What the learner opens on the page afterwards keeps its place.
	}, [story !== undefined]);

	// The section that fills most of the top of the page is the one being read.
	useLayoutEffect(() => {
		const scroller = page.current!.parentElement!;
		let frame = 0;
		const look = () => {
			frame = 0;
			const line = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.3;
			const sections = [...page.current!.querySelectorAll<HTMLElement>("[data-part]")];
			const reading = sections.findLast((section) => section.getBoundingClientRect().top <= line);
			if (reading) setCurrent(reading.dataset.part!);
		};
		const soon = () => { frame ||= requestAnimationFrame(look); };
		scroller.addEventListener("scroll", soon, { passive: true });
		return () => { scroller.removeEventListener("scroll", soon); cancelAnimationFrame(frame); };
	}, []);

	const toggle = (id: string) => {
		const open = !opened.has(id);
		setOpened((before) => { const next = new Set(before); if (open) next.add(id); else next.delete(id); return next; });
		if (open) settle(id);
	};
	const section = (id: string, children: ReactNode, note?: ReactNode) => {
		const part = parts.find((entry) => entry.id === id);
		return part && <section className="cs-section" data-part={id} aria-labelledby={`cs-${id}`}><h2 id={`cs-${id}`} tabIndex={-1}>{part.name}</h2>{note && <p className="cs-note">{note}</p>}{children}</section>;
	};

	const chapter = story?.eras.find((era) => era.id === current);
	const latest = [...opened].at(-1);
	useSight(
		`They are reading ${chapter ? `chapter ${story!.eras.indexOf(chapter) + 1} of its history, “${chapter.title}” [${chapter.id}]` : `“${parts.find((part) => part.id === current)?.name}”`}.`,
		!story && "Its history has not been read yet.",
		latest !== undefined && boxes.has(latest) && `The turning point they opened last is “${story!.moments.find((moment) => moment.id === latest)!.title}” [${latest}].`,
		followed !== undefined && `They follow one part through its history: ${atlas.nodes.get(followed)!.path || atlas.nodes.get(followed)!.name}.`,
	);
	return <Panes view="overview" sideLabel="On this page" side={<Contents parts={parts} current={current} go={go} />} main={<div className="cs" ref={page}>
		<Beginning codebase={codebase} study={study} due={due} />
		{section("time", story
			? <>
				{streams.length > 0 && <Timeline story={story} streams={streams} boxesOf={boxesOf} followed={followed} follow={setFollowed} chapter={chapter?.id} openChapter={go} openMoment={(id) => { openMoment(id); settle(id); }} />}
				{followed !== undefined && <Following box={followed} leave={() => setFollowed(undefined)} />}
				{story.eras.map((era, position) => <Chapter key={era.id} era={era} number={position + 1} opened={opened} toggle={toggle} shows={(id) => followed === undefined || boxes.get(id)!.has(followed)} showAll={() => setFollowed(undefined)} />)}
				<Coverage history={history} />
			</>
			: <Unread history={history} />)}
		{story && <>
			{section("who", <People />)}
			{section("now", <Now />)}
			{section("next", <Next />)}
			{section("ground", <Foundations />, "Papers, standards and articles that the code or its documents refer to, with the lines that do.")}
			{section("join", <JoiningIn />)}
		</>}
	</div>} />;
}
