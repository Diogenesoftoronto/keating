import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { isForge, lessonOfStop, stopsTaught, type ChangeWalkthrough, type RepoRef, type StoryChange } from "../../../shared/codebase/index.js";
import { AskPanel } from "../components/codebase/AskPanel";
import { MapPanes } from "../components/codebase/atlas/MapPanes";
import { ChangeFilm } from "../components/codebase/ChangeFilm";
import { ChangeCode, ChangeNote, ChangeRail, StillTrue } from "../components/codebase/ChangeReview";
import { ChangesView } from "../components/codebase/ChangesView";
import { CodeReader, MissingFile } from "../components/codebase/CodeReader";
import type { CodeRange } from "../components/codebase/code-text";
import { coursePanes } from "../components/codebase/course/CourseView";
import { useCourse, useCourseStudy } from "../components/codebase/course/use-course";
import { DeskProvider, useFileText, type AskRequest, type CodebaseDesk, type PracticeAbout } from "../components/codebase/desk";
import { useAskedFilms } from "../components/codebase/films/use-asked-films";
import { FileNote } from "../components/codebase/FileNote";
import { FileTree } from "../components/codebase/FileTree";
import { Finder } from "../components/codebase/Finder";
import { ForgeMark } from "../components/codebase/ForgeMark";
import { languageName, plural } from "../components/codebase/labels";
import { FailurePage, OpeningPage } from "../components/codebase/Opening";
import { Panes } from "../components/codebase/Panes";
import { PracticeRoundView, PracticeStart, type PracticeRound } from "../components/codebase/PracticeView";
import { OverviewPanes } from "../components/codebase/story/OverviewPanes";
import { Unkept } from "../components/codebase/Unkept";
import { useCodebase } from "../components/codebase/use-codebase";
import { useStoryOf } from "../components/codebase/use-story";
import { useCompanionMode } from "../components/companion/CompanionSetting";
import { useAskedBefore } from "../components/documents/tutor-access";
import type { GlyphName } from "../design-system/glyphs";
import { AppBar, Button, EmptyState, IconButton, Kbd, Loading, Tabs } from "../design-system/kit";
import { useMediaQuery } from "../hooks/use-media-query";
import { useSeo } from "../hooks/useSeo";
import type { GameSource } from "../keating/arcade/content";
import { gameContentFromRepository } from "../keating/arcade/repository-content";
import { codebaseSearch, codePath, codeSplat, linkedFile, linkedPath, linesParam, linkName, parseCodePath, parseLines, repositoryName, wholeRepository, type CodebaseSearch, type CodebaseView } from "../keating/codebase/address";
import { courseSight } from "../keating/codebase/course-place";
import { withSittingHelped } from "../keating/codebase/course-progress";
import { HelpLog } from "../keating/codebase/help";
import { changeIn } from "../keating/codebase/library";
import { codebaseMap } from "../keating/codebase/map";
import { createNavigator } from "../keating/codebase/navigate";
import { bankWithStory, courseWithStory } from "../keating/codebase/course-story";
import { composeRound, practiceBank } from "../keating/codebase/practice";
import { dueQuestions, withAnswer, withFilmWatched, withStopRead } from "../keating/codebase/progress";
import { touchCodebase, type SavedCodebase } from "../keating/codebase/store";
import { lazyChunk } from "../lib/lazy-chunk";
import { ChangePage } from "./CodebaseChange";
import "../components/codebase/codebase.css";

const Arcade = lazyChunk(() => import("../components/arcade/Arcade"));
const FilmsView = lazyChunk(() => import("../components/codebase/films/FilmsView"));
const linesOf = (source?: GameSource) => source?.path && source.lines ? { path: source.path, startLine: source.lines[0], endLine: source.lines[1] } : undefined;

const VIEWS: Array<{ id: CodebaseView; label: string; glyph: GlyphName }> = [
	{ id: "overview", label: "Overview", glyph: "book" }, { id: "course", label: "Course", glyph: "route" }, { id: "films", label: "Films", glyph: "video" }, { id: "map", label: "Map", glyph: "shapes" }, { id: "files", label: "Files", glyph: "folder" },
	{ id: "practice", label: "Practice", glyph: "quiz" }, { id: "changes", label: "Changes", glyph: "compare" },
];
/** Below this the code sits above its notes. */
const NARROW = "(max-width: 760px)";

function Workspace({ codebase, link, search, state }: { codebase: SavedCodebase; link: RepoRef; search: CodebaseSearch; state: ReturnType<typeof useCodebase> }) {
	const { tour, questions, index } = codebase.documents;
	const { progress, isKept, texts, change, update, updating } = state;
	const navigate = useNavigate();
	const [now] = useState(() => Date.now());
	const [request, setRequest] = useState(0);
	const [picked, setPicked] = useState<CodeRange>();
	const [round, setRound] = useState<PracticeRound>();
	const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
	const [watching, setWatching] = useState(false);
	const [finding, setFinding] = useState(false);
	const before = useAskedBefore<AskRequest>();
	const [asking, setAsking] = useState<{ open: boolean; request?: AskRequest; count: number; chat?: string }>({ open: before !== undefined, request: before?.request, count: before?.request ? 1 : 0 });
	const [playing, setPlaying] = useState(false);
	const [work, setWork] = useState<HTMLDivElement | null>(null);
	const companion = useCompanionMode();
	const narrow = useMediaQuery(NARROW);
	const tabs = useRef<HTMLDivElement>(null);
	const navigator = useMemo(() => createNavigator(index), [index]);
	const base = codeSplat(link);
	const linked = useMemo(() => linkedFile(link, (path) => navigator.file(path) !== undefined), [link, navigator]);
	const lastFile = useRef<string | undefined>(undefined);
	/** The file an address asks for that this copy does not hold. A folder that was opened on its own is no file. */
	const missing = search.path ? navigator.file(search.path) ? undefined : search.path
		: link.file && !linked && link.file !== codebase.repo.subpath && !lastFile.current ? linkedPath(link, codebase.ref) : undefined;

	/** What opens next was chosen from somewhere that is gone by then, such as the finder, so the keyboard goes along to it. */
	const following = useRef(false);
	const go = useCallback((next: CodebaseSearch, replace = false) => {
		setPicked(undefined);
		setPlaying(false);
		void navigate({ to: "/code/$", params: { _splat: base }, search: codebaseSearch.parse(next), replace }).then(() => {
			if (!following.current) return;
			following.current = false;
			requestAnimationFrame(() => (document.querySelector<HTMLElement>(".cb-main .cb-code") ?? document.querySelector<HTMLElement>(".cb-main"))?.focus({ preventScroll: true }));
		});
	}, [navigate, base]);
	const closeFinder = useCallback(() => setFinding(false), []);
	const follow = useCallback(() => { following.current = true; }, []);

	// The address names a chat only to open it. From then on the conversation itself is what counts.
	useEffect(() => {
		if (!search.chat) return;
		setAsking((current) => ({ ...current, open: true, chat: search.chat }));
		go({ ...search, chat: undefined }, true);
	}, [search.chat]);

	// A link to a file opens that file; anything else starts with what this is and who it is by.
	const view: CodebaseView = search.view ?? (search.path || linked || missing ? "files" : search.stop || search.unit || search.lesson || search.check ? "course" : "overview");
	const history = useStoryOf(codebase, view === "overview");
	const { story } = history;
	const askedFilms = useAskedFilms(codebase.key);
	// Practice and the arcade have to know which questions the checkpoints of the course keep for themselves, there is a film for each of its units, and the files and the map mark what it reads.
	const made = useCourse(codebase, link, (view !== "overview" && view !== "changes") || playing || finding);
	// A story that is kept with the copy is found in a moment, and an address can lead to one of its units.
	const taught = made.status === "ready" && history.status !== "looking" ? made.course : undefined;
	const everyQuestion = useMemo(() => bankWithStory(questions, index, story), [questions, index, story]);
	const guide = useFileText(taught && texts, story?.takingPart.guide ?? undefined);
	const guideText = guide.status === "ready" ? guide.text : undefined;
	const course = useMemo(() => taught && courseWithStory(taught, index, story, everyQuestion, guideText), [taught, index, story, everyQuestion, guideText]);
	// The page that lists the repositories says how many units each course has, without opening it.
	const units = course?.units.map(({ id }) => id).join(" ");
	useEffect(() => { if (units) void touchCodebase(codebase.key, { units: units.split(" ") }).catch(() => undefined); }, [units, codebase.key, codebase.repo.sha]);
	const study = useCourseStudy({ course, progress: progress!, change, search, isOpen: view === "course", go });
	const place = study?.place;
	/** The step of the lesson on screen, while it is one for reading. */
	const reading = view === "course" && place?.at === "lesson" && place.step?.kind === "read" ? place.step : undefined;
	/** The part of an address that keeps the learner's place in the course. */
	const here = useMemo((): CodebaseSearch => ({ view: "course", unit: search.unit, lesson: search.lesson, step: search.step, check: search.check, stop: search.stop }), [search.unit, search.lesson, search.step, search.check, search.stop]);
	const lastHere = useRef<CodebaseSearch>({ view: "course" });
	useEffect(() => { if (view === "course") lastHere.current = here; }, [view, here]);
	// Not every stop of the tour found room in a lesson. A link to one of those opens its lines.
	const strayStop = view === "course" && course && search.stop && !lessonOfStop(course, search.stop) ? tour.stops.find((stop) => stop.id === search.stop) : undefined;
	useEffect(() => { if (strayStop) go({ view: "files", path: strayStop.path, lines: linesParam(strayStop) }, true); }, [strayStop, go]);
	const bank = useMemo(() => practiceBank(everyQuestion, course, progress), [everyQuestion, course, progress]);
	const due = dueQuestions(bank, progress!, now).length;
	const games = useMemo(() => gameContentFromRepository(codebase.repo, bank.questions), [codebase.repo, bank]);
	const wanted = search.path && navigator.file(search.path) ? search.path : undefined;
	const lines = parseLines(search.lines) ?? (!wanted && linked && link.lines ? { startLine: link.lines.start, endLine: link.lines.end } : undefined);
	const filePath = missing ? undefined : wanted ?? linked ?? lastFile.current ?? tour.stops[0]?.path ?? index.files[index.entryPoints[0]?.file ?? 0]?.path;
	useEffect(() => { if (view === "files" && filePath) lastFile.current = filePath; }, [view, filePath]);
	const requestKey = `${request}:${search.path ?? ""}:${search.lines ?? ""}`;
	/** The part of the map in view, and the file it has been followed into. */
	const part = view === "map" ? codebaseMap(index).atlas.locate(search.module ?? "") : undefined;
	const partFile = part?.kind === "file" ? navigator.file(part.path) : undefined;

	const [help] = useState(() => new HelpLog());
	const inside = useRef<readonly string[]>([]);
	/** Something that explains the code is on screen, so a question that waits is answered with help. */
	const showing = asking.open || finding || view === "overview" || view === "films" || view === "map" || view === "files" || view === "changes" || wanted !== undefined || reading !== undefined;
	useLayoutEffect(() => help.see(showing), [help, showing]);
	const sitting = study?.standing.units.find((one) => one.open)?.unit;
	const lookedUp = sitting !== undefined && (showing || playing || view === "practice" || place?.at === "lesson");
	useEffect(() => { if (lookedUp) study!.change((current) => withSittingHelped(current, sitting!)); }, [lookedUp, sitting]);

	const start = useCallback((about: PracticeAbout) => {
		const next = composeRound(bank, state.progress, { ...about, now: Date.now() });
		setRound({ about, questions: next, position: 0, credits: {} });
		go({ view: "practice", ...(about.module ? { module: about.module } : {}) });
	}, [bank, state.progress, go]);

	/** Whether a question waits for an answer, so that nothing may take its place on the screen. */
	const isAsked = useRef(false);
	const review = useCallback((next: StoryChange) => void navigate({ to: "/code/$", params: { _splat: codeSplat({ ...wholeRepository(link), ...("pull" in next ? next : { ref: next.commit }) }) } }), [navigate, link]);

	const read = useMemo(() => ({ stops: taught ? stopsTaught(taught, tour) : [] }), [taught, tour]);
	const desk = useMemo((): CodebaseDesk => ({
		repo: codebase.repo, navigator, texts: texts!, tour, taught: read, questions: bank, progress: progress!, story, readStory: history.ask, inside, now, help,
		open(location) {
			setRequest((count) => count + 1);
			const where: CodebaseSearch = { path: location.path, ...(location.startLine ? { lines: linesParam({ startLine: location.startLine, endLine: location.endLine ?? location.startLine }) } : {}) };
			// The course, a film and a practice round keep their place while the code beside them moves; on the map a file is its deepest level.
			go(view === "course" ? { ...here, ...where } : view === "films" && search.film && !narrow ? { view, film: search.film, ...where } : view === "practice" ? { view, module: search.module, ...where } : view === "map" ? { view, module: where.path, lines: where.lines } : { view: "files", ...where });
		},
		openStop(id) { setRequest((count) => count + 1); go({ view: "course", stop: id }); },
		openModule(path) {
			setRequest((count) => count + 1);
			const { id } = codebaseMap(index).atlas.locate(path);
			go({ view: "map", ...(id ? { module: id } : {}) });
		},
		show: (next) => go({ view: next }),
		practise: start,
		openMoment: (id) => go({ view: "overview", stop: id }),
		watch: (id) => go({ view: "films", film: id }),
		keepFilm(film) {
			askedFilms.keep(film);
			if (!isAsked.current) go({ view: "films", film: film.id });
			return !isAsked.current;
		},
		filmTitle: (id) => askedFilms.films.find((film) => film.id === id)?.title,
		watched: (id) => change((current) => withFilmWatched(current, id, Date.now())),
		review: isForge(codebase.repo.kind) ? review : undefined,
		ask: (asked) => setAsking((current) => ({ open: true, request: asked, count: current.count + 1 })),
		markRead: (id) => change((current) => withStopRead(current, id, Date.now())),
		answered: (question, credit, helped) => change((current) => withAnswer(current, question, credit, Date.now(), helped)),
	}), [codebase, index, navigator, texts, tour, read, bank, progress, story, history.ask, now, help, view, here, search.module, search.film, narrow, go, start, review, change, askedFilms.films, askedFilms.keep]);

	// Where the tabs do not all fit, the chosen one is brought into sight.
	useLayoutEffect(() => {
		const row = tabs.current!;
		const [all, tab] = [row, row.querySelector("[aria-selected=true]")!].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect];
		row.scrollLeft += tab.left + tab.width / 2 - (all.left + all.width / 2);
	}, [view]);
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
	useSeo({ title: `${name} — Learn this codebase | Keating`, description: codebase.description ?? `A course, a map, questions and a tutor for ${name}, made from its own source code.` });

	const reader = (path: string, focus: CodeRange | undefined, marks: Array<CodeRange & { tone: "focus" | "cited" }>, lead?: ReactNode) =>
		<CodeReader path={path} focus={focus} request={requestKey} marks={marks} lead={lead} picked={picked} onPicked={setPicked} />;
	const walkthrough: ChangeWalkthrough | undefined = search.change ? codebase.documents.updates.find((entry) => entry.to.startsWith(search.change!)) : undefined;
	const at = walkthrough ? Math.max(0, walkthrough.steps.findIndex((entry) => entry.id === search.stop)) : 0;
	const openStep = (next: ChangeWalkthrough, position: number, watched = false) => { setWatching(watched); setSeen((known) => new Set([...known, ...(walkthrough ? [walkthrough.steps[at]!.id] : [])])); go({ view: "changes", change: next.to, stop: next.steps[position]?.id }, watched && watching); };

	const cited = (path: string, focus = lines, lead?: ReactNode) => reader(path, focus, focus ? [{ ...focus, tone: "cited" }] : [], lead);
	const body = (): Omit<ComponentProps<typeof Panes>, "view"> & { view?: string } => {
		if (view === "course") return coursePanes({ state: made, study, detour: wanted ? { path: wanted, ...lines } : undefined, request: requestKey, picked, onPicked: setPicked, back: () => go(here), reader: cited });
		if (view === "files") {
			const file = filePath ? navigator.file(filePath) : undefined;
			if (!file) return { side: <FileTree />, sideLabel: "Files", main: missing ? <MissingFile path={missing} /> : <EmptyState heading="Pick a file" glyph="folder" /> };
			return { side: <FileTree current={file.path} />, sideLabel: "Files", main: cited(file.path), margin: <FileNote key={file.path} file={file} line={lines?.startLine} looking={picked ?? lines} /> };
		}
		if (view === "films") {
			const film = search.film;
			return {
				main: <Suspense fallback={<Loading label="Getting the films" />}><FilmsView codebase={codebase} course={taught} courseStatus={made.status} asked={askedFilms} at={film} leave={() => go({ view })}
					follow={wanted ? (place) => go({ view, film, path: place.path, lines: linesParam(place) }, true) : undefined} /></Suspense>,
				margin: film && wanted && cited(wanted, lines, <Button size="sm" glyph="x" onClick={() => go({ view, film }, true)}>Close</Button>),
			};
		}
		if (view === "practice") {
			const beside = wanted && cited(wanted);
			return { main: round ? <PracticeRoundView round={round} change={(next) => { if (next.position !== round.position) go({ view, module: search.module }, true); setRound(next); }} start={start} leave={() => { setRound(undefined); go({ view, module: search.module }); }} />
				: <PracticeStart module={search.module} onModule={(module) => go({ view, module }, true)} start={start} />, margin: beside };
		}
		if (walkthrough?.steps.length) return {
			...(watching ? {} : { side: <ChangeRail walkthrough={walkthrough} current={at} seen={seen} open={(position) => openStep(walkthrough, position)} watch={() => setWatching(true)} />, sideLabel: "Steps" }),
			main: watching ? <ChangeFilm walkthrough={walkthrough} position={at} opening="Here is what changed since you last looked." onStep={(position) => openStep(walkthrough, position, true)} leave={() => setWatching(false)} /> : <ChangeCode step={walkthrough.steps[at]!} />,
			margin: <><ChangeNote walkthrough={walkthrough} position={at} questions={bank.questions} open={(position) => openStep(walkthrough, position)} watching={watching} finish={{ label: "Back to changes", run: () => go({ view: "changes" }) }} />{at === walkthrough.steps.length - 1 && <StillTrue walkthrough={walkthrough} />}</>,
		};
		return { main: <ChangesView codebase={codebase} updating={updating} update={update} openWalkthrough={(next, watched) => openStep(next, 0, watched)} openChange={review} /> };
	};
	const pickedFrom = view === "files" ? filePath : view === "map" ? partFile?.path : wanted ?? reading?.citation.path;
	const looking = picked && pickedFrom ? { path: pickedFrom, ...picked } : undefined;
	const hideMargin = asking.open && !narrow;

	const asked = view === "practice" ? round?.questions[round.position] : undefined;
	const learning = study && courseSight(study.standing, study.record, study.place, view === "course", study.now);
	const sight = {
		stopId: reading?.stopId ?? undefined,
		shown: view === "files" && filePath ? { path: filePath, ...lines } : partFile ? { path: partFile.path, ...lines } : wanted ? { path: wanted, ...lines } : reading && { path: reading.citation.path, startLine: reading.citation.startLine, endLine: reading.citation.endLine },
		part: part && !partFile ? part : undefined,
		question: learning?.question ?? (asked && round!.credits[asked.id] === undefined ? asked.question.prompt : undefined),
		course: learning,
	};
	isAsked.current = sight.question !== undefined;

	const panes = view === "map" || view === "overview" ? undefined : body();
	return <DeskProvider value={desk}><div className="cb">
		<AppBar className="cb-top" back={{ label: "Codebases", to: "/code" }} title={name} isHeading subtitle={<><ForgeMark kind={codebase.repo.kind} /> · {[codebase.languages[0] && languageName(codebase.languages[0]), plural(codebase.files, "file"), codebase.repo.sha.slice(0, 7), codebase.repo.subpath && `only ${codebase.repo.subpath}`].filter(Boolean).join(" · ")}</>}>
			<button type="button" className="cb-find" onClick={() => setFinding(true)} aria-label="Find a file, a name or text, or ask a question" aria-keyshortcuts="/"><span>Find in this code</span><Kbd>/</Kbd></button>
			<IconButton className="cb-find-small" label="Find in this code" glyph="search" onClick={() => setFinding(true)} />
			{games && <Button glyph="shapes" aria-expanded={playing} onClick={() => setPlaying(true)} data-collapse="">Arcade</Button>}
			<Button glyph="message" variant={asking.open ? "primary" : "outline"} aria-expanded={asking.open} onClick={() => { setPlaying(false); setAsking((current) => ({ ...current, open: !current.open })); }} data-collapse="">Ask</Button>
		</AppBar>
		<Tabs ref={tabs} className="cb-tabs" label="Ways to learn this code" value={view} onChange={(next) => go(next === "course" ? lastHere.current : { view: next as CodebaseView, ...(next === "practice" && view !== "map" && search.module ? { module: search.module } : {}) })}
			items={VIEWS.map((entry) => ({ ...entry, count: entry.id === "practice" && due ? `${due} due` : entry.id === "course" && study?.standing.shown ? `${study.standing.shown}/${study.standing.units.length}` : undefined }))} />
		{!isKept && <Unkept />}
		{view !== "films" && askedFilms.loose.size > 0 && <p role="alert" className="cb-unkept"><b>{askedFilms.loose.size === 1 ? "A film you asked for is not saved." : `${askedFilms.loose.size} films you asked for are not saved.`}</b> This browser has no room left, or does not let Keating store anything. You can watch {askedFilms.loose.size === 1 ? "it" : "them"} under Films until you close this page.</p>}
		<div ref={setWork} className="cb-work" data-asking={asking.open || undefined} data-arcade-host="">
			{view === "map" ? <MapPanes at={part!.id} hideMargin={hideMargin} file={partFile && { reader: (lead) => reader(partFile.path, lines, lines ? [{ ...lines, tone: "cited" }] : [], lead), note: <FileNote key={partFile.path} file={partFile} line={lines?.startLine} looking={picked ?? lines} /> }} />
				: view === "overview" ? <OverviewPanes codebase={codebase} study={study} due={due} history={history} at={search.stop} settle={(at) => go({ view, stop: at }, true)} />
					: <Panes view={view} {...panes!} margin={hideMargin ? undefined : panes!.margin} />}
			<AskPanel open={asking.open} request={asking.request} count={asking.count} view={view} sight={sight} looking={looking} chat={asking.chat} onChat={(chat) => setAsking((current) => ({ ...current, chat }))} close={() => setAsking((current) => ({ ...current, open: false }))} sheet={narrow} />
		</div>
		{playing && <Suspense fallback={null}>
			{/* Going anywhere closes the arcade, except to the lines of a miss: it stands aside for those. */}
			<Arcade content={games} mode={companion} host={work} page={view} onClose={() => setPlaying(false)} onDraft={(text, source) => { setPlaying(false); desk.ask({ text, lines: linesOf(source) }); }}
				onOpen={(source) => { const lines = linesOf(source); if (lines) { desk.open(lines); setPlaying(true); } }} />
		</Suspense>}
		<Finder open={finding} onClose={closeFinder} onGo={follow} />
	</div></DeskProvider>;
}

function Repository({ link, search }: { link: RepoRef; search: CodebaseSearch }) {
	const state = useCodebase(link);
	const { opening } = state;
	const name = linkName(link);
	if (opening.status === "ready" && state.progress && state.texts) return <Workspace codebase={opening.codebase} link={link} search={search} state={state} />;
	return <div className="cb"><AppBar back={{ label: "Codebases", to: "/code" }} title={name} isHeading />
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
	return change ? <ChangePage key={codePath(parsed.ref)} link={parsed.ref} change={change} search={search} /> : <Repository key={codePath(parsed.ref)} link={parsed.ref} search={search} />;
}
