import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { isForge, type ChangeWalkthrough, type RepoRef, type StoryChange } from "../../../shared/codebase/index.js";
import { AskPanel } from "../components/codebase/AskPanel";
import { MapPanes } from "../components/codebase/atlas/MapPanes";
import { ChangeFilm } from "../components/codebase/ChangeFilm";
import { ChangeCode, ChangeNote, ChangeRail, StillTrue } from "../components/codebase/ChangeReview";
import { ChangesView } from "../components/codebase/ChangesView";
import { CodeReader } from "../components/codebase/CodeReader";
import type { CodeRange } from "../components/codebase/code-text";
import { DeskProvider, type AskRequest, type CodebaseDesk, type PracticeAbout } from "../components/codebase/desk";
import { FileNote } from "../components/codebase/FileNote";
import { FileTree } from "../components/codebase/FileTree";
import { Finder } from "../components/codebase/Finder";
import { ForgeMark } from "../components/codebase/ForgeMark";
import { languageName, plural } from "../components/codebase/labels";
import { FailurePage, OpeningPage } from "../components/codebase/Opening";
import { Panes } from "../components/codebase/Panes";
import { PracticeRoundView, PracticeStart, type PracticeRound } from "../components/codebase/PracticeView";
import { OverviewPanes } from "../components/codebase/story/OverviewPanes";
import { StopNote, TourCode, TourRail } from "../components/codebase/TourView";
import { useCodebase } from "../components/codebase/use-codebase";
import { useStoryOf } from "../components/codebase/use-story";
import { useCompanionMode } from "../components/companion/CompanionSetting";
import type { GlyphName } from "../design-system/glyphs";
import { AppBar, Button, EmptyState, IconButton, Kbd, Tabs } from "../design-system/kit";
import { useMediaQuery } from "../hooks/use-media-query";
import { useSeo } from "../hooks/useSeo";
import type { GameSource } from "../keating/arcade/content";
import { gameContentFromRepository } from "../keating/arcade/repository-content";
import { codebaseSearch, codePath, codeSplat, linkedFile, linesParam, linkName, parseCodePath, parseLines, repositoryName, wholeRepository, type CodebaseSearch, type CodebaseView } from "../keating/codebase/address";
import { changeIn } from "../keating/codebase/library";
import { codebaseMap } from "../keating/codebase/map";
import { createNavigator } from "../keating/codebase/navigate";
import { composeRound } from "../keating/codebase/practice";
import { summarise, withAnswer, withStopOpened, withStopRead } from "../keating/codebase/progress";
import type { SavedCodebase } from "../keating/codebase/store";
import { lazyChunk } from "../lib/lazy-chunk";
import { ChangePage } from "./CodebaseChange";
import "../components/codebase/codebase.css";

const Arcade = lazyChunk(() => import("../components/arcade/Arcade"));
const linesOf = (source?: GameSource) => source?.path && source.lines ? { path: source.path, startLine: source.lines[0], endLine: source.lines[1] } : undefined;

const VIEWS: Array<{ id: CodebaseView; label: string; glyph: GlyphName }> = [
	{ id: "overview", label: "Overview", glyph: "book" }, { id: "tour", label: "Tour", glyph: "route" }, { id: "map", label: "Map", glyph: "shapes" }, { id: "files", label: "Files", glyph: "folder" },
	{ id: "practice", label: "Practice", glyph: "quiz" }, { id: "changes", label: "Changes", glyph: "compare" },
];
/** Below this the code sits above its notes. */
const NARROW = "(max-width: 760px)";

function Workspace({ codebase, link, search, state }: { codebase: SavedCodebase; link: RepoRef; search: CodebaseSearch; state: ReturnType<typeof useCodebase> }) {
	const { tour, questions, index } = codebase.documents;
	const { progress, texts, change, update, updating } = state;
	const history = useStoryOf(codebase, search.view === "overview" || (!search.view && !search.path && !search.stop && !link.file));
	const { story } = history;
	const navigate = useNavigate();
	const [now] = useState(() => Date.now());
	const [request, setRequest] = useState(0);
	const [picked, setPicked] = useState<CodeRange>();
	const [round, setRound] = useState<PracticeRound>();
	const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
	const [watching, setWatching] = useState(false);
	const [finding, setFinding] = useState(false);
	const [asking, setAsking] = useState<{ open: boolean; request?: AskRequest; count: number }>({ open: false, count: 0 });
	const [playing, setPlaying] = useState(false);
	const [work, setWork] = useState<HTMLDivElement | null>(null);
	const companion = useCompanionMode();
	const games = useMemo(() => gameContentFromRepository(codebase.repo, questions.questions), [codebase.repo, questions]);
	const narrow = useMediaQuery(NARROW);
	const tabs = useRef<HTMLDivElement>(null);
	const navigator = useMemo(() => createNavigator(index), [index]);
	const base = codeSplat(link);
	const linked = useMemo(() => linkedFile(link, (path) => navigator.file(path) !== undefined), [link, navigator]);

	const go = useCallback((next: CodebaseSearch, replace = false) => {
		setPicked(undefined);
		setPlaying(false);
		void navigate({ to: "/code/$", params: { _splat: base }, search: codebaseSearch.parse(next), replace });
	}, [navigate, base]);

	// A link to a file opens that file; anything else starts with what this is and who it is by.
	const view: CodebaseView = search.view ?? (search.path || linked ? "files" : search.stop ? "tour" : "overview");
	const summary = summarise(tour, questions, progress, now);
	const stop = tour.stops.find((candidate) => candidate.id === search.stop) ?? tour.stops.find((candidate) => candidate.id === progress!.lastStop) ?? tour.stops.find((candidate) => candidate.id === summary.nextStop);
	const wanted = search.path && navigator.file(search.path) ? search.path : undefined;
	const lines = parseLines(search.lines) ?? (!wanted && linked && link.lines ? { startLine: link.lines.start, endLine: link.lines.end } : undefined);
	const lastFile = useRef<string | undefined>(undefined);
	const filePath = wanted ?? linked ?? lastFile.current ?? stop?.path ?? index.files[index.entryPoints[0]?.file ?? 0]?.path;
	useEffect(() => { if (view === "files" && filePath) lastFile.current = filePath; }, [view, filePath]);
	const requestKey = `${request}:${search.path ?? ""}:${search.lines ?? ""}`;
	/** The part of the map in view, and the file it has been followed into. */
	const part = view === "map" ? codebaseMap(index).atlas.locate(search.module ?? "") : undefined;
	const partFile = part?.kind === "file" ? navigator.file(part.path) : undefined;

	const start = useCallback((about: PracticeAbout) => {
		const next = composeRound(questions, state.progress, { ...about, now: Date.now() });
		setRound({ about, questions: next, position: 0, credits: {} });
		go({ view: "practice", ...(about.module ? { module: about.module } : {}) });
	}, [questions, state.progress, go]);

	const review = useCallback((next: StoryChange) => void navigate({ to: "/code/$", params: { _splat: codeSplat({ ...wholeRepository(link), ...("pull" in next ? next : { ref: next.commit }) }) } }), [navigate, link]);

	const desk = useMemo((): CodebaseDesk => ({
		repo: codebase.repo, navigator, texts: texts!, tour, questions, progress: progress!, story, now,
		open(location) {
			setRequest((count) => count + 1);
			const where: CodebaseSearch = { path: location.path, ...(location.startLine ? { lines: linesParam({ startLine: location.startLine, endLine: location.endLine ?? location.startLine }) } : {}) };
			// The tour and a practice round keep their place while the code beside them moves; on the map a file is its deepest level.
			go(view === "tour" && stop ? { view, stop: stop.id, ...where } : view === "practice" ? { view, module: search.module, ...where } : view === "map" ? { view, module: where.path, lines: where.lines } : { view: "files", ...where });
		},
		openStop(id) { setRequest((count) => count + 1); go({ view: "tour", stop: id }); },
		openModule(path) {
			setRequest((count) => count + 1);
			const { id } = codebaseMap(index).atlas.locate(path);
			go({ view: "map", ...(id ? { module: id } : {}) });
		},
		show: (next) => go({ view: next }),
		practise: start,
		openMoment: (id) => go({ view: "overview", stop: id }),
		review: isForge(codebase.repo.kind) ? review : undefined,
		ask: (asked) => setAsking((current) => ({ open: true, request: asked, count: current.count + 1 })),
		markRead: (id) => change((current) => withStopRead(current, id, Date.now())),
		answered: (question, credit) => change((current) => withAnswer(current, question, credit, Date.now())),
	}), [codebase, index, navigator, texts, tour, questions, progress, story, now, view, stop, search.module, go, start, review, change]);

	// Where the tabs do not all fit, the chosen one is brought into sight.
	useLayoutEffect(() => {
		const row = tabs.current!;
		const [all, tab] = [row, row.querySelector("[aria-selected=true]")!].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect];
		row.scrollLeft += tab.left + tab.width / 2 - (all.left + all.width / 2);
	}, [view]);
	useEffect(() => { if (view === "tour" && stop) change((current) => withStopOpened(current, stop.id, Date.now())); }, [view, stop, change]);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],dialog")) return;
			event.preventDefault();
			setFinding(true);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, []);

	const name = repositoryName(codebase.repo);
	useSeo({ title: `${name} — Learn this codebase | Keating`, description: codebase.description ?? `A guided tour, a map, questions and a tutor for ${name}, from its own source code.` });

	const reader = (path: string, focus: CodeRange | undefined, marks: Array<CodeRange & { tone: "focus" | "cited" }>, lead?: ReactNode) =>
		<CodeReader path={path} focus={focus} request={requestKey} marks={marks} lead={lead} picked={picked} onPicked={setPicked} />;
	const walkthrough: ChangeWalkthrough | undefined = search.change ? codebase.documents.updates.find((entry) => entry.to.startsWith(search.change!)) : undefined;
	const step = walkthrough ? Math.max(0, walkthrough.steps.findIndex((entry) => entry.id === search.stop)) : 0;
	const openStep = (next: ChangeWalkthrough, position: number, watched = false) => { setWatching(watched); setSeen((known) => new Set([...known, ...(walkthrough ? [walkthrough.steps[step]!.id] : [])])); go({ view: "changes", change: next.to, stop: next.steps[position]?.id }, watched && watching); };

	const body = (): Omit<ComponentProps<typeof Panes>, "view"> => {
		if (view === "tour") {
			if (!stop) return { main: <EmptyState heading="No tour for this one" glyph="route" actions={<Button onClick={() => go({ view: "files" })}>Browse the files</Button>}>Keating found nothing here it could build a tour from. The files are still yours to read.</EmptyState> };
			return {
				side: <TourRail current={stop.id} />, sideLabel: "Stops",
				main: <TourCode stop={stop} detour={wanted ? { path: wanted, ...lines } : undefined} request={requestKey} picked={picked} onPicked={setPicked} back={() => desk.openStop(stop.id)} />,
				margin: <StopNote stop={stop} />,
			};
		}
		if (view === "files") {
			const file = filePath ? navigator.file(filePath) : undefined;
			if (!file) return { side: <FileTree />, sideLabel: "Files", main: <EmptyState heading="Pick a file" glyph="folder" /> };
			return { side: <FileTree current={file.path} />, sideLabel: "Files", main: reader(file.path, lines, lines ? [{ ...lines, tone: "cited" }] : []), margin: <FileNote key={file.path} file={file} line={lines?.startLine} looking={picked ?? lines} /> };
		}
		if (view === "practice") {
			const beside = wanted && reader(wanted, lines, lines ? [{ ...lines, tone: "cited" }] : []);
			return { main: round ? <PracticeRoundView round={round} change={(next) => { if (next.position !== round.position) go({ view, module: search.module }, true); setRound(next); }} start={start} leave={() => { setRound(undefined); go({ view, module: search.module }); }} />
				: <PracticeStart module={search.module} onModule={(module) => go({ view, module }, true)} start={start} />, margin: beside };
		}
		if (walkthrough?.steps.length) return {
			...(watching ? {} : { side: <ChangeRail walkthrough={walkthrough} current={step} seen={seen} open={(position) => openStep(walkthrough, position)} watch={() => setWatching(true)} />, sideLabel: "Steps" }),
			main: watching ? <ChangeFilm walkthrough={walkthrough} position={step} opening="Here is what changed since you last looked." onStep={(position) => openStep(walkthrough, position, true)} leave={() => setWatching(false)} /> : <ChangeCode step={walkthrough.steps[step]!} />,
			margin: <><ChangeNote walkthrough={walkthrough} position={step} questions={questions.questions} open={(position) => openStep(walkthrough, position)} watching={watching} finish={{ label: "Back to changes", run: () => go({ view: "changes" }) }} />{step === walkthrough.steps.length - 1 && <StillTrue walkthrough={walkthrough} />}</>,
		};
		return { main: <ChangesView codebase={codebase} updating={updating} update={update} openWalkthrough={(next, watched) => openStep(next, 0, watched)} openChange={review} /> };
	};
	const pickedFrom = view === "files" ? filePath : view === "map" ? partFile?.path : view === "tour" || view === "practice" ? wanted ?? stop?.path : undefined;
	const looking = picked && pickedFrom ? { path: pickedFrom, ...picked } : undefined;
	const hideMargin = asking.open && !narrow;

	const asked = view === "practice" ? round?.questions[round.position] : undefined;
	const sight = {
		stopId: view === "tour" ? stop?.id : undefined,
		shown: view === "tour" ? wanted ? { path: wanted, ...lines } : stop && { path: stop.path, startLine: stop.startLine, endLine: stop.endLine } : view === "files" && filePath ? { path: filePath, ...lines } : partFile ? { path: partFile.path, ...lines } : undefined,
		part: part && !partFile ? part : undefined,
		question: asked && round!.credits[asked.id] === undefined ? asked.question.prompt : undefined,
	};

	const panes = view === "map" || view === "overview" ? undefined : body();
	return <DeskProvider value={desk}><div className="cb">
		<AppBar className="cb-top" back={{ label: "Codebases", to: "/code" }} title={name} subtitle={<><ForgeMark kind={codebase.repo.kind} /> · {[codebase.languages[0] && languageName(codebase.languages[0]), plural(codebase.files, "file"), codebase.repo.sha.slice(0, 7), codebase.repo.subpath && `only ${codebase.repo.subpath}`].filter(Boolean).join(" · ")}</>}>
			<button type="button" className="cb-find" onClick={() => setFinding(true)} aria-label="Find a file, a name or text" aria-keyshortcuts="/"><span>Find in this code</span><Kbd>/</Kbd></button>
			<IconButton className="cb-find-small" label="Find in this code" glyph="search" onClick={() => setFinding(true)} />
			{games && <Button glyph="shapes" aria-expanded={playing} onClick={() => setPlaying(true)} data-collapse="">Arcade</Button>}
			<Button glyph="message" variant={asking.open ? "primary" : "outline"} aria-expanded={asking.open} onClick={() => { setPlaying(false); setAsking((current) => ({ ...current, open: !current.open })); }} data-collapse="">Ask</Button>
		</AppBar>
		<Tabs ref={tabs} className="cb-tabs" label="Ways to learn this code" value={view} onChange={(next) => go({ view: next as CodebaseView, ...(next === "tour" && stop ? { stop: stop.id } : next === "practice" && view !== "map" && search.module ? { module: search.module } : {}) })}
			items={VIEWS.map((entry) => ({ ...entry, count: entry.id === "practice" && summary.due ? `${summary.due} due` : entry.id === "tour" && summary.stopsRead ? `${summary.stopsRead}/${summary.stops}` : undefined }))} />
		<div ref={setWork} className="cb-work" data-asking={asking.open || undefined} data-arcade-host="">
			{view === "map" ? <MapPanes at={part!.id} hideMargin={hideMargin} file={partFile && { reader: (lead) => reader(partFile.path, lines, lines ? [{ ...lines, tone: "cited" }] : [], lead), note: <FileNote key={partFile.path} file={partFile} line={lines?.startLine} looking={picked ?? lines} /> }} />
				: view === "overview" ? <OverviewPanes codebase={codebase} summary={summary} history={history} at={search.stop} settle={(at) => go({ view, stop: at }, true)} />
					: <Panes view={view} {...panes!} margin={hideMargin ? undefined : panes!.margin} />}
			<AskPanel open={asking.open} request={asking.request} count={asking.count} view={view} sight={sight} looking={looking} close={() => setAsking((current) => ({ ...current, open: false }))} sheet={narrow} />
		</div>
		{playing && <Suspense fallback={null}>
			{/* Going anywhere closes the arcade, except to the lines of a miss: it stands aside for those. */}
			<Arcade content={games} mode={companion} host={work} page={view} onClose={() => setPlaying(false)} onDraft={(text, source) => { setPlaying(false); desk.ask({ text, lines: linesOf(source) }); }}
				onOpen={(source) => { const lines = linesOf(source); if (lines) { desk.open(lines); setPlaying(true); } }} />
		</Suspense>}
		<Finder open={finding} onClose={() => setFinding(false)} />
	</div></DeskProvider>;
}

function Repository({ link, search }: { link: RepoRef; search: CodebaseSearch }) {
	const state = useCodebase(link);
	const { opening } = state;
	const name = linkName(link);
	if (opening.status === "ready" && state.progress && state.texts) return <Workspace codebase={opening.codebase} link={link} search={search} state={state} />;
	return <div className="cb"><AppBar back={{ label: "Codebases", to: "/code" }} title={name} />
		{opening.status === "failed" ? <FailurePage failure={opening.failure} retry={opening.retry} link={link} />
			: <OpeningPage name={name} stage={opening.status === "opening" ? opening.stage : { kind: "looking" }} />}</div>;
}

/** Any address on GitHub, Tangled or Radicle with `/code/` in front of it: a repository, a folder, a file, a commit, a pull request or a patch. */
export function CodebaseWorkspace() {
	const { _splat = "" } = useParams({ strict: false }) as { _splat?: string };
	const search = codebaseSearch.parse(useSearch({ strict: false }));
	const hash = useLocation({ select: (location) => location.hash });
	const parsed = useMemo(() => parseCodePath(_splat, hash), [_splat, hash]);
	useEffect(() => {
		// The site's phone styles pad every button for a page of prose; a working screen sizes its own.
		document.body.classList.add("chat-shell-active");
		return () => document.body.classList.remove("chat-shell-active");
	}, []);
	if (!parsed.ok) return <div className="cb"><AppBar back={{ label: "Codebases", to: "/code" }} title="Learn a codebase" />
		<FailurePage failure={{ title: "That is not a repository", message: parsed.message, retry: false }} retry={() => undefined} /></div>;
	const change = changeIn(parsed.ref);
	return change ? <ChangePage key={_splat} link={parsed.ref} change={change} /> : <Repository key={codePath(parsed.ref)} link={parsed.ref} search={search} />;
}
