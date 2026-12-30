import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { authorLine, describePaperRef, OWN_PAPER, parsePaperRef, refFromPath, sectionAt, type PaperQuestion, type PaperRef } from "../../../shared/papers/index.js";
import { AboutView } from "../components/papers/AboutView";
import { Aside, type AsideTab } from "../components/papers/Aside";
import { CheckView } from "../components/papers/CheckView";
import { PaperDeskProvider, plural, type PaperDesk, type PaperRequest, type PaperRound, type PaperTarget, type PaperView } from "../components/papers/desk";
import type { Picked } from "../components/papers/Moves";
import { FailurePage, OpeningPage } from "../components/papers/Opening";
import { sectionAnchor } from "../components/papers/PaperText";
import { useAway } from "../components/papers/SectionEnd";
import { QuestionLayer } from "../components/papers/QuestionLayer";
import { ReadView, type At, type Going, type Side } from "../components/papers/ReadView";
import { usePaper, type OpenedPaper } from "../components/papers/use-paper";
import { useCompanionMode } from "../components/companion/CompanionSetting";
import { SessionRail } from "../components/SessionRail";
import { useAskedBefore, useTutorAccess } from "../components/documents/tutor-access";
import { AppBar, Button, IconButton, Sheet, Tabs } from "../design-system/kit";
import { useMediaQuery } from "../hooks/use-media-query";
import { useSeo } from "../hooks/useSeo";
import { gameContentFromPaper } from "../keating/arcade/paper-content";
import { HelpLog } from "../keating/codebase/help";
import { isOwn, paperSearch, paperSplat, type PaperSearch } from "../keating/papers/address";
import type { OpenPaper } from "../keating/papers/library";
import { MARKS, summarise, withMark, withPassage, type PaperProgress } from "../keating/papers/progress";
import { pageOfSource, sectionName } from "../keating/papers/reading";
import { placeToGetIt } from "../keating/papers/sources";
import { REVEAL_QUOTE_SOURCE_EVENT, type RevealQuoteSourceDetail } from "../keating/passage-quote";
import { playCue } from "../keating/sound/cue";
import { lazyChunk } from "../lib/lazy-chunk";
import "../components/papers/papers.css";

const Arcade = lazyChunk(() => import("../components/arcade/Arcade"));

/** Room for the paper and Keating side by side. */
const BESIDE = "(min-width: 1100px)";
/** Below this the contents open over the text. */
const NARROW = "(max-width: 760px)";

const fileName = (title: string) => `${title.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 80) || "paper"}.pdf`;

/** The sections with what was done about them, beside the text. */
function Contents({ paper, progress, section, wide, open, skip }: { paper: OpenPaper; progress: PaperProgress; section: number; wide: boolean; open(index: number): void; skip(index: number): void }) {
	const rows = paper.sections.map((entry, index) => {
		const mark = entry.back ? "unstarted" : progress.marks[entry.id] ?? "unstarted";
		const state = entry.back ? "references" : mark === "unstarted" && progress.read[entry.id] ? "read to the end" : MARKS[mark][1];
		const title = sectionName(entry);
		return { id: sectionAnchor(index), title, page: entry.page, state, mark, label: `${title}, page ${entry.page}, ${state}`, symbol: entry.back ? "§" : MARKS[mark][0] };
	});
	return <SessionRail activeSessionId={sectionAnchor(section)} onOpen={(id) => open(Number(id.slice(8)))} sections={{ expanded: wide, skip, paper: rows }} />;
}

function Workspace({ paper, opened, state, search, go }: { paper: OpenPaper; opened: PaperProgress; state: OpenedPaper; search: PaperSearch; go(next: PaperSearch, replace?: boolean): void }) {
	const { change } = state;
	const progress = state.progress!;
	const own = isOwn(paper.ref);
	const [now] = useState(() => Date.now());
	const [help] = useState(() => new HelpLog());
	const [pace] = useState(() => ({ since: performance.now() }));
	const [access, grant] = useTutorAccess();
	const beside = useMediaQuery(BESIDE);
	const narrow = useMediaQuery(NARROW);
	/** They have been in the text before, so they go back to it. */
	const begun = Object.keys(opened.read).length > 0 || (opened.place !== undefined && (opened.place.page > 1 || opened.place.block > 3));
	const view: PaperView = search.view ?? (search.page || own || begun ? "read" : "about");
	const kept = opened.place && paper.sections.findIndex((section) => section.id === opened.place!.section);
	// The text may have been laid out anew since, and its sections named otherwise.
	const start = opened.place && (kept! < 0 ? sectionAt(paper.sections, opened.place.page, opened.place.block) : kept);
	const [side, setSide] = useState<Side>(paper.scanned ? "page" : "text");
	const [zoom, setZoom] = useState(1);
	const [at, setAt] = useState<At>({ page: opened.place?.page ?? 1, section: start ?? 0 });
	const [going, setGoing] = useState<Going | undefined>(() => search.page && search.page <= paper.pages.length ? { to: { page: search.page }, count: 1 } : undefined);
	const [trail, setTrail] = useState<{ label: string; target: PaperTarget }>();
	const [finding, setFinding] = useState(false);
	const [contents, setContents] = useState(false);
	const [resume, setResume] = useState(begun && !search.page);
	const before = useAskedBefore<PaperRequest>();
	const [panel, setPanel] = useState<boolean | undefined>(before && true);
	const [tab, setTab] = useState<AsideTab>("chat");
	const [chat, setChat] = useState<string>();
	const [request, setRequest] = useState<{ what?: PaperRequest; count: number }>({ what: before?.request, count: before?.request ? 1 : 0 });
	const [attempt, setAttempt] = useState<Picked>();
	const [looking, setLooking] = useState<string>();
	const [round, setRound] = useState<PaperRound>();
	const toggle = useRef<HTMLButtonElement>(null);
	const questions = useMemo(() => [...paper.questions, ...progress.made], [paper.questions, progress.made]);
	const games = useMemo(() => gameContentFromPaper({ key: paper.key, title: paper.meta.title }, questions), [paper, questions]);
	const [playing, setPlaying] = useState(false);
	const [work, setWork] = useState<HTMLDivElement | null>(null);
	const companion = useCompanionMode();
	useAway(playing, pace);
	const summary = summarise(progress, now, questions);
	// Beside the text there is room for Keating. Questions start without help, which can still be asked for.
	const asideOpen = panel ?? (view === "read" && beside && !round);
	const place = useRef(opened.place);
	const live = useRef({ at, view });
	live.current = { at, view };

	const show = useCallback((next: PaperView) => { setRound(undefined); setTrail(undefined); if (next !== live.current.view) go({ view: next }); }, [go]);
	const goTo = useCallback((target: PaperTarget, back = false) => {
		const { at: here, view: from } = live.current;
		setTrail(back && from === "read" ? { label: `p. ${here.page}`, target: { page: here.page, ...place.current } } : undefined);
		setRound(undefined);
		setGoing((current) => ({ to: target, count: (current?.count ?? 0) + 1 }));
		if (!window.matchMedia(BESIDE).matches) setPanel(false);
		if (from !== "read") go({ view: "read" });
	}, [go]);
	const openSection = useCallback((index: number) => {
		setTrail(undefined); setRound(undefined); setResume(false); setContents(false);
		setGoing((current) => ({ to: { section: index }, count: (current?.count ?? 0) + 1 }));
		if (!window.matchMedia(BESIDE).matches) setPanel(false);
		if (live.current.view !== "read") go({ view: "read" });
	}, [go]);
	const ask = useCallback((what: PaperRequest) => { setTab("chat"); setPanel(true); setResume(false); setRequest((current) => ({ what, count: current.count + 1 })); }, []);
	const practise = useCallback((title: string, chosen: readonly PaperQuestion[], back: string) => {
		if (!chosen.length) return;
		setPanel(undefined);
		setRound({ title, questions: [...chosen], position: 0, credits: {}, back });
	}, []);
	const desk = useMemo((): PaperDesk => ({ paper, progress, questions, now, tutor: access === undefined ? undefined : access !== "", change, goTo, openSection, show, ask, practise, help, pace }),
		[paper, progress, questions, now, access, change, goTo, openSection, show, ask, practise, help, pace]);

	// The address names a chat only to open it. From then on the conversation itself is what counts.
	useEffect(() => {
		if (!search.chat) return;
		setChat(search.chat);
		setTab("chat");
		setPanel(true);
		go({ ...search, chat: undefined }, true);
	}, [search.chat]);
	// This has to be known before the question over the text is, or the text would count as help with it.
	useLayoutEffect(() => help.see(asideOpen || (view === "read" && !round)), [help, asideOpen, view, round]);
	useEffect(() => {
		const reveal = (event: Event) => {
			const { kind, id, exact } = (event as CustomEvent<RevealQuoteSourceDetail>).detail;
			const page = kind === "document" ? pageOfSource(paper.key, id) : undefined;
			if (page && page <= paper.pages.length) goTo({ page, quote: exact }, true);
		};
		window.addEventListener(REVEAL_QUOTE_SOURCE_EVENT, reveal);
		return () => window.removeEventListener(REVEAL_QUOTE_SOURCE_EVENT, reveal);
	}, [paper, goTo]);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "f" && (event.ctrlKey || event.metaKey) && !event.shiftKey && view === "read" && !round && !paper.scanned) { event.preventDefault(); setFinding(true); return; }
			if (event.key !== "." || event.repeat || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest?.("input,textarea,select,[contenteditable=true],dialog")) return;
			setTab("chat");
			setPanel(true);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [view, round, paper.scanned]);

	const { meta } = paper;
	useSeo({ title: `${meta.title} — Read it with Keating`, description: `Read “${meta.title}” with its sections, sources and figures at hand, questions settled by its own words, and a tutor that cites its pages.` });

	const closePanel = () => { setPanel(false); toggle.current?.focus(); };
	const move: ComponentProps<typeof ReadView>["onMove"] = (which, picked) => {
		const { quote, section } = picked;
		const id = paper.sections[section]!.id;
		if (which === 3) return ask({ quote });
		if (which === 2) { setAttempt(picked); setTab("notes"); setPanel(true); setResume(false); return; }
		playCue("reader.passage.save");
		change((current) => withPassage(current, { quote, section: id, kind: which === 1 ? "lost" : "highlight" }, Date.now()));
		if (which === 1) ask({ text: "I'm lost here", quote });
		else if (asideOpen) setTab("notes");
	};
	const save = () => {
		const link = document.createElement("a");
		link.href = URL.createObjectURL(paper.file);
		link.download = fileName(meta.title);
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
	};
	const source = placeToGetIt(paper.ref);
	const current = round?.questions[round.position];
	const sight = { view, page: at.page, section: at.section, ...(looking && view === "read" ? { picked: looking } : {}), ...(current && round!.credits[current.id] === undefined ? { question: current.question.prompt } : {}) };
	const stopped = opened.place && paper.sections[start ?? 0];
	const lost = progress.passages.filter((passage) => passage.kind === "lost").slice(-3);
	const rail = (wide: boolean) => <Contents paper={paper} progress={progress} section={at.section} wide={wide} open={openSection} skip={(index) => change((known) => withMark(known, paper.sections[index]!.id, "skipped"))} />;

	return <PaperDeskProvider value={desk}><div className="pp">
		<AppBar className="pp-top" back={own ? { label: "Paper", to: "/paper" } : { label: "Papers", to: "/papers" }} title={meta.title} isHeading={view !== "about"} subtitle={[authorLine(meta.authors, 2), meta.year, meta.licence?.name].filter(Boolean).join(" · ") || undefined}>
			{games && <Button glyph="shapes" aria-expanded={playing} onClick={() => setPlaying(true)} data-collapse="">Arcade</Button>}
			<Button ref={toggle} glyph="message" variant={asideOpen ? "primary" : "outline"} aria-expanded={asideOpen} onClick={() => { setPlaying(false); setPanel(playing || !asideOpen); }} data-collapse="">Keating</Button>
		</AppBar>
		{!state.isKept && <p role="alert" className="pp-notice"><b>What you do here is not being kept.</b> This browser has no room left for it, or does not let Keating store anything. It lasts until you close this page. Keating tries again each time you do something here.</p>}
		<Tabs className="pp-tabs" label="Ways to work with this paper" value={view} onChange={(next) => show(next as PaperView)} items={[
			{ id: "about", label: "About", glyph: "doc" }, { id: "read", label: "Read", glyph: "book", count: summary.read ? `${summary.read}/${summary.sections}` : undefined },
			{ id: "check", label: "Check yourself", glyph: "quiz", count: summary.due ? `${summary.due} due` : undefined },
		]} />
		<div ref={setWork} className="pp-work" data-aside={asideOpen || undefined} data-arcade-host="">
			<main className="pp-desk"><div className="pp-main" role="tabpanel" id={view} aria-labelledby={`${view}-tab`} data-view={view}>
				{view === "about" ? <div className="pp-page" inert={round !== undefined}><AboutView /></div> : view === "check" ? <div className="pp-page" inert={round !== undefined}><CheckView /></div> : <>
					{!narrow && <div className="pp-rail" inert={round !== undefined}>{rail(!asideOpen)}</div>}
					<ReadView side={side} onSide={setSide} zoom={zoom} onZoom={setZoom} at={at} onAt={setAt} place={place} going={going} covered={round !== undefined} finding={finding} onFinding={setFinding} onMove={move} onLooking={setLooking}
						trail={trail && { label: trail.label, back: () => { const { target } = trail; setTrail(undefined); setGoing((known) => ({ to: target, count: (known?.count ?? 0) + 1 })); } }}
						options={[
							...(narrow ? [{ id: "contents", label: "Contents", glyph: "layers" as const, onSelect: () => setContents(true) }] : []), "separator",
							{ id: "questions", label: progress.quiet ? "Ask me at the end of sections" : "No questions between sections", glyph: "quiz", onSelect: () => change((known) => ({ ...known, quiet: known.quiet ? undefined : true })) }, "separator",
							{ id: "download", label: "Download the PDF", glyph: "down", onSelect: save },
							{ id: "print", label: side === "text" ? "Print the text" : "Open the PDF to print", glyph: "print", onSelect: () => side === "text" ? window.print() : void window.open(URL.createObjectURL(paper.file), "_blank", "noopener") },
							...(source ? [{ id: "source", label: "Open its page at the source", glyph: "ext" as const, onSelect: () => void window.open(source, "_blank", "noopener,noreferrer") }] : []),
						]}>
						{resume && stopped && <section className="pp-resume" aria-label="Where you stopped">
							<p><b>You stopped in {sectionName(stopped)}, p. {opened.place!.page}.</b>{progress.open && <> Keating's last question: {progress.open.question}</>}</p>
							<div className="pp-actions">{progress.open && <Button size="sm" onClick={() => ask({})}>Answer it</Button>}
								{lost.map((passage, index) => <button type="button" className="pp-link" key={index} onClick={() => goTo({ page: pageOfSource(paper.key, passage.quote.source.id) ?? 1, quote: passage.quote.exact }, true)}>Lost at “{passage.quote.exact.slice(0, 40)}…”</button>)}
								<Button size="sm" variant="ghost" onClick={() => openSection(start ?? 0)}>Start this section again</Button></div>
							<IconButton size="sm" label="Close" glyph="x" onClick={() => setResume(false)} />
						</section>}
						{paper.scanned && <p className="pp-notice">This file holds pictures of its pages and no text, so Keating cannot quote from it or ask about it.</p>}
					</ReadView>
				</>}
				{round && <QuestionLayer round={round} change={setRound} close={() => setRound(undefined)} />}
			</div></main>
			<Aside open={asideOpen} close={closePanel} chat={chat} onChat={setChat} tab={tab} onTab={setTab} access={access} grant={grant} request={request.what} count={request.count} sight={sight} attempt={attempt} settleAttempt={() => setAttempt(undefined)}
				pose={(question) => { change((known) => ({ ...known, made: [...known.made, question] })); practise("Written by Keating", [question], "Back to the paper"); }} />
		</div>
		{playing && <Suspense fallback={null}>
			{/* Going to another view closes the arcade, except to the page of a miss: it stands aside for that. */}
			<Arcade content={games} mode={companion} host={work} page={view} onClose={() => setPlaying(false)} onDraft={(text) => { setPlaying(false); ask({ text }); }}
				onOpen={(source) => { if (source.page) goTo({ page: source.page, quote: source.quote }, true); }} />
		</Suspense>}
		{contents && <Sheet open side="bottom" className="pp-contents-sheet" title={`Contents, ${plural(paper.pages.length, "page")}`} onClose={() => setContents(false)}><div className="pp-rail">{rail(true)}</div></Sheet>}
	</div></PaperDeskProvider>;
}

/** Opens one paper, says how that goes, and hands it to the workspace. */
function Paper({ address, search, go, allowed }: { address: PaperRef; search: PaperSearch; go(next: PaperSearch, replace?: boolean): void; allowed: boolean }) {
	const state = usePaper(address, allowed);
	const { opening, retry } = state;
	if (opening.status === "ready" && state.progress) return <Workspace paper={opening.paper} opened={opening.opened} state={state} search={search} go={go} />;
	return <div className="pp"><AppBar className="pp-top" back={isOwn(address) ? { label: "Paper", to: "/paper" } : { label: "Papers", to: "/papers" }} title={describePaperRef(address).replace(/^./, (letter) => letter.toUpperCase())} />
		{opening.status === "failed" ? <FailurePage failure={opening.failure} retry={retry} /> : <OpeningPage address={address} stage={opening.status === "opening" ? opening.stage : { kind: "looking" }} />}</div>;
}

/** The site's phone styles pad every button for a page of prose; a working screen sizes its own. */
function useWorkingScreen() {
	useEffect(() => {
		document.body.classList.add("chat-shell-active");
		return () => document.body.classList.remove("chat-shell-active");
	}, []);
}

/** Keating's own paper, at the address it has always had. */
export function PaperReader() {
	useWorkingScreen();
	const navigate = useNavigate();
	const search = paperSearch.parse(useSearch({ strict: false }));
	const go = useCallback((next: PaperSearch, replace = false) => void navigate({ to: "/paper/read", search: next, replace }), [navigate]);
	return <Paper address={OWN_PAPER} search={search} go={go} allowed />;
}

/** Any paper: `/papers/arxiv/2201.11903`, `/papers/doi/10.1371/…`, or a link with `/papers/` in front of it. */
export function PaperPage() {
	useWorkingScreen();
	const navigate = useNavigate();
	const { _splat = "" } = useParams({ strict: false }) as { _splat?: string };
	const search = paperSearch.parse(useSearch({ strict: false }));
	const allowed = useLocation({ select: (location) => (location.state as { allowed?: boolean }).allowed === true });
	const parsed = useMemo(() => {
		const own = refFromPath(_splat);
		return own ? { ok: true as const, ref: own } : parsePaperRef(_splat);
	}, [_splat]);
	const go = useCallback((next: PaperSearch, replace = false) => { if (parsed.ok) void navigate({ to: "/papers/$", params: { _splat: paperSplat(parsed.ref) }, search: next, replace, state: allowed ? { allowed } as never : undefined }); }, [navigate, parsed, allowed]);
	if (!parsed.ok) return <div className="pp"><AppBar className="pp-top" back={{ label: "Papers", to: "/papers" }} title="Read a paper" />
		<FailurePage failure={{ problem: "missing", title: "That is not a paper's address", message: parsed.message, retry: false }} retry={() => undefined} /></div>;
	return <Paper key={paperSplat(parsed.ref)} address={parsed.ref} search={search} go={go} allowed={allowed} />;
}
