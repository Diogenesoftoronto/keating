import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { lessonOfStop, type ChangeWalkthrough, type RepoRef } from "../../../shared/codebase/index.js";
import { AskPanel } from "../components/codebase/AskPanel";
import { MapPanes } from "../components/codebase/atlas/MapPanes";
import { ChangeFilm } from "../components/codebase/ChangeFilm";
import { ChangeCode, ChangeNote, ChangeRail, StillTrue } from "../components/codebase/ChangeReview";
import { ChangesView } from "../components/codebase/ChangesView";
import { CodeReader } from "../components/codebase/CodeReader";
import type { CodeRange } from "../components/codebase/code-text";
import { coursePanes } from "../components/codebase/course/CourseView";
import { useCourse, useCourseStudy } from "../components/codebase/course/use-course";
import { DeskProvider, type AskRequest, type CodebaseDesk, type PracticeAbout } from "../components/codebase/desk";
import { FileNote } from "../components/codebase/FileNote";
import { FileTree } from "../components/codebase/FileTree";
import { Finder } from "../components/codebase/Finder";
import { languageName, plural } from "../components/codebase/labels";
import { FailurePage, OpeningPage } from "../components/codebase/Opening";
import { Panes } from "../components/codebase/Panes";
import { PracticeRoundView, PracticeStart, type PracticeRound } from "../components/codebase/PracticeView";
import { useCodebase } from "../components/codebase/use-codebase";
import { AppBar, Button, EmptyState, IconButton, Kbd, Tabs } from "../design-system/kit";
import { useMediaQuery } from "../hooks/use-media-query";
import { useSeo } from "../hooks/useSeo";
import { codebaseSearch, codePath, linkedFile, linesParam, parseCodePath, parseLines, type CodebaseSearch, type CodebaseView } from "../keating/codebase/address";
import { courseSight } from "../keating/codebase/course-place";
import { withSittingHelped } from "../keating/codebase/course-progress";
import { HelpLog } from "../keating/codebase/help";
import { changeIn } from "../keating/codebase/library";
import { codebaseMap } from "../keating/codebase/map";
import { createNavigator } from "../keating/codebase/navigate";
import { composeRound, practiceBank } from "../keating/codebase/practice";
import { dueQuestions, withAnswer, withStopRead } from "../keating/codebase/progress";
import type { SavedCodebase } from "../keating/codebase/store";
import { ChangePage } from "./CodebaseChange";
import "../components/codebase/codebase.css";

const VIEWS: Array<{ id: CodebaseView; label: string; glyph: "route" | "shapes" | "folder" | "quiz" | "compare" }> = [
	{ id: "course", label: "Course", glyph: "route" }, { id: "map", label: "Map", glyph: "shapes" }, { id: "files", label: "Files", glyph: "folder" },
	{ id: "practice", label: "Practice", glyph: "quiz" }, { id: "changes", label: "Changes", glyph: "compare" },
];
/** Below this the code sits above its notes. */
const NARROW = "(max-width: 760px)";

function Workspace({ codebase, link, search, state }: { codebase: SavedCodebase; link: RepoRef; search: CodebaseSearch; state: ReturnType<typeof useCodebase> }) {
	const { tour, questions, index } = codebase.documents;
	const { progress, texts, change, update, updating } = state;
	const navigate = useNavigate();
	const [now] = useState(() => Date.now());
	const [request, setRequest] = useState(0);
	const [picked, setPicked] = useState<CodeRange>();
	const [round, setRound] = useState<PracticeRound>();
	const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
	const [watching, setWatching] = useState(false);
	const [finding, setFinding] = useState(false);
	const [asking, setAsking] = useState<{ open: boolean; request?: AskRequest; count: number }>({ open: false, count: 0 });
	const narrow = useMediaQuery(NARROW);
	const navigator = useMemo(() => createNavigator(index), [index]);
	const base = codePath(link);
	const linked = useMemo(() => linkedFile(link, (path) => navigator.file(path) !== undefined), [link, navigator]);

	const go = useCallback((next: CodebaseSearch, replace = false) => {
		setPicked(undefined);
		void navigate({ to: "/code/$", params: { _splat: base.slice("/code/".length) }, search: codebaseSearch.parse(next), replace });
	}, [navigate, base]);

	// A link to a file opens that file; anything else starts with the course.
	const view: CodebaseView = search.view ?? (search.path || linked ? "files" : "course");
	const made = useCourse(codebase, link, view === "course" || view === "practice");
	const course = made.status === "ready" ? made.course : undefined;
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
	const bank = useMemo(() => practiceBank(questions, course, progress), [questions, course, progress]);
	const due = dueQuestions(bank, progress!, now).length;
	const wanted = search.path && navigator.file(search.path) ? search.path : undefined;
	const lines = parseLines(search.lines) ?? (!wanted && linked && link.lines ? { startLine: link.lines.start, endLine: link.lines.end } : undefined);
	const lastFile = useRef<string | undefined>(undefined);
	const filePath = wanted ?? linked ?? lastFile.current ?? tour.stops[0]?.path ?? index.files[index.entryPoints[0]?.file ?? 0]?.path;
	useEffect(() => { if (view === "files" && filePath) lastFile.current = filePath; }, [view, filePath]);
	const requestKey = `${request}:${search.path ?? ""}:${search.lines ?? ""}`;
	/** The part of the map in view, and the file it has been followed into. */
	const part = view === "map" ? codebaseMap(index).atlas.locate(search.module ?? "") : undefined;
	const partFile = part?.kind === "file" ? navigator.file(part.path) : undefined;

	const [help] = useState(() => new HelpLog());
	/** Something that explains the code is on screen, so a question that waits is answered with help. */
	const showing = asking.open || view === "map" || view === "files" || view === "changes" || wanted !== undefined || reading !== undefined;
	useLayoutEffect(() => help.see(showing), [help, showing]);
	const sitting = study?.standing.units.find((one) => one.open)?.unit;
	const lookedUp = sitting !== undefined && (showing || view === "practice" || place?.at === "lesson");
	useEffect(() => { if (lookedUp) study!.change((current) => withSittingHelped(current, sitting!)); }, [lookedUp, sitting]);

	const start = useCallback((about: PracticeAbout) => {
		const next = composeRound(bank, state.progress, { ...about, now: Date.now() });
		setRound({ about, questions: next, position: 0, credits: {} });
		go({ view: "practice", ...(about.module ? { module: about.module } : {}) });
	}, [bank, state.progress, go]);

	const desk = useMemo((): CodebaseDesk => ({
		repo: codebase.repo, navigator, texts: texts!, tour, questions: bank, progress: progress!, now, help,
		open(location) {
			setRequest((count) => count + 1);
			const where: CodebaseSearch = { path: location.path, ...(location.startLine ? { lines: linesParam({ startLine: location.startLine, endLine: location.endLine ?? location.startLine }) } : {}) };
			// The course and a practice round keep their place while the code beside them moves; on the map a file is its deepest level.
			go(view === "course" ? { ...here, ...where } : view === "practice" ? { view, module: search.module, ...where } : view === "map" ? { view, module: where.path, lines: where.lines } : { view: "files", ...where });
		},
		openStop(id) { setRequest((count) => count + 1); go({ view: "course", stop: id }); },
		openModule(path) {
			setRequest((count) => count + 1);
			const { id } = codebaseMap(index).atlas.locate(path);
			go({ view: "map", ...(id ? { module: id } : {}) });
		},
		show: (next) => go({ view: next }),
		practise: start,
		ask: (asked) => setAsking((current) => ({ open: true, request: asked, count: current.count + 1 })),
		markRead: (id) => change((current) => withStopRead(current, id, Date.now())),
		answered: (question, credit, helped) => change((current) => withAnswer(current, question, credit, Date.now(), helped)),
	}), [codebase, index, navigator, texts, tour, bank, progress, now, help, view, here, search.module, go, start, change]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],dialog")) return;
			event.preventDefault();
			setFinding(true);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, []);

	const name = codebase.repo.owner ? `${codebase.repo.owner}/${codebase.repo.name}` : codebase.repo.name;
	useSeo({ title: `${name} — Learn this codebase | Keating`, description: codebase.description ?? `A course, a map, questions and a tutor for ${name}, made from its own source code.` });

	const reader = (path: string, focus: CodeRange | undefined, marks: Array<CodeRange & { tone: "focus" | "cited" }>, lead?: ReactNode) =>
		<CodeReader path={path} focus={focus} request={requestKey} marks={marks} lead={lead} picked={picked} onPicked={setPicked} />;
	const walkthrough: ChangeWalkthrough | undefined = search.change ? codebase.documents.updates.find((entry) => entry.to.startsWith(search.change!)) : undefined;
	const at = walkthrough ? Math.max(0, walkthrough.steps.findIndex((entry) => entry.id === search.stop)) : 0;
	const openStep = (next: ChangeWalkthrough, position: number, watched = false) => { setWatching(watched); setSeen((known) => new Set([...known, ...(walkthrough ? [walkthrough.steps[at]!.id] : [])])); go({ view: "changes", change: next.to, stop: next.steps[position]?.id }, watched && watching); };

	const cited = (path: string, focus = lines, lead?: ReactNode) => reader(path, focus, focus ? [{ ...focus, tone: "cited" }] : [], lead);
	const body = (): ComponentProps<typeof Panes> => {
		if (view === "course") return coursePanes({ state: made, study, detour: wanted ? { path: wanted, ...lines } : undefined, request: requestKey, picked, onPicked: setPicked, back: () => go(here), reader: cited });
		if (view === "files") {
			const file = filePath ? navigator.file(filePath) : undefined;
			if (!file) return { view, side: <FileTree />, sideLabel: "Files", main: <EmptyState heading="Pick a file" glyph="folder" /> };
			return { view, side: <FileTree current={file.path} />, sideLabel: "Files", main: cited(file.path), margin: <FileNote key={file.path} file={file} line={lines?.startLine} /> };
		}
		if (view === "practice") {
			const beside = wanted && cited(wanted);
			return { view, main: round ? <PracticeRoundView round={round} change={(next) => { if (next.position !== round.position) go({ view, module: search.module }, true); setRound(next); }} start={start} leave={() => { setRound(undefined); go({ view, module: search.module }); }} />
				: <PracticeStart module={search.module} onModule={(module) => go({ view, module }, true)} start={start} />, margin: beside };
		}
		if (walkthrough?.steps.length) return {
			view, ...(watching ? {} : { side: <ChangeRail walkthrough={walkthrough} current={at} seen={seen} open={(position) => openStep(walkthrough, position)} watch={() => setWatching(true)} />, sideLabel: "Steps" }),
			main: watching ? <ChangeFilm walkthrough={walkthrough} position={at} opening="Here is what changed since you last looked." onStep={(position) => openStep(walkthrough, position, true)} leave={() => setWatching(false)} /> : <ChangeCode step={walkthrough.steps[at]!} />,
			margin: <><ChangeNote walkthrough={walkthrough} position={at} questions={bank.questions} open={(position) => openStep(walkthrough, position)} watching={watching} finish={{ label: "Back to changes", run: () => go({ view: "changes" }) }} />{at === walkthrough.steps.length - 1 && <StillTrue walkthrough={walkthrough} />}</>,
		};
		return { view, main: <ChangesView codebase={codebase} updating={updating} update={update} openWalkthrough={(next, watched) => openStep(next, 0, watched)} openChange={(next) => void navigate({ to: "/code/$", params: { _splat: `${link.owner}/${link.repo}/${"pull" in next ? `pull/${next.pull}` : `commit/${next.commit}`}` } })} /> };
	};
	const pickedFrom = view === "files" ? filePath : view === "map" ? partFile?.path : wanted ?? reading?.citation.path;
	const looking = picked && pickedFrom ? { path: pickedFrom, ...picked } : undefined;
	const hideMargin = asking.open && !narrow;

	const asked = view === "practice" ? round?.questions[round.position] : undefined;
	const learning = study && courseSight(study.standing, study.record, study.place, view === "course");
	const sight = {
		stopId: reading?.stopId ?? undefined,
		shown: view === "files" && filePath ? { path: filePath, ...lines } : partFile ? { path: partFile.path, ...lines } : wanted ? { path: wanted, ...lines } : reading && { path: reading.citation.path, startLine: reading.citation.startLine, endLine: reading.citation.endLine },
		part: part && !partFile ? part : undefined,
		question: learning?.question ?? (asked && round!.credits[asked.id] === undefined ? asked.question.prompt : undefined),
		course: learning,
	};

	const panes = view === "map" ? undefined : body();
	return <DeskProvider value={desk}><div className="cb">
		<AppBar back={{ label: "Codebases", to: "/code" }} title={name} subtitle={[codebase.languages[0] && languageName(codebase.languages[0]), plural(codebase.files, "file"), codebase.repo.sha.slice(0, 7), codebase.repo.subpath && `only ${codebase.repo.subpath}`].filter(Boolean).join(" · ")}>
			<button type="button" className="cb-find" onClick={() => setFinding(true)} aria-label="Find a file, a name or text" aria-keyshortcuts="/"><span>Find in this code</span><Kbd>/</Kbd></button>
			<IconButton className="cb-find-small" label="Find in this code" glyph="search" onClick={() => setFinding(true)} />
			<Button glyph="message" variant={asking.open ? "primary" : "outline"} aria-expanded={asking.open} onClick={() => setAsking((current) => ({ ...current, open: !current.open }))} data-collapse="">Ask</Button>
		</AppBar>
		<Tabs className="cb-tabs" label="Ways to learn this code" value={view} onChange={(next) => go(next === "course" ? lastHere.current : { view: next as CodebaseView, ...(next === "practice" && view !== "map" && search.module ? { module: search.module } : {}) })}
			items={VIEWS.map((entry) => ({ ...entry, count: entry.id === "practice" && due ? `${due} due` : entry.id === "course" && study?.standing.shown ? `${study.standing.shown}/${study.standing.units.length}` : undefined }))} />
		<div className="cb-work" data-asking={asking.open || undefined}>
			{view === "map" ? <MapPanes at={part!.id} hideMargin={hideMargin} file={partFile && { reader: (lead) => reader(partFile.path, lines, lines ? [{ ...lines, tone: "cited" }] : [], lead), note: <FileNote key={partFile.path} file={partFile} line={lines?.startLine} /> }} />
				: <Panes {...panes!} margin={hideMargin ? undefined : panes!.margin} />}
			<AskPanel open={asking.open} request={asking.request} count={asking.count} view={view} sight={sight} looking={looking} close={() => setAsking((current) => ({ ...current, open: false }))} sheet={narrow} />
		</div>
		<Finder open={finding} onClose={() => setFinding(false)} />
	</div></DeskProvider>;
}

function Repository({ link, search }: { link: RepoRef; search: CodebaseSearch }) {
	const state = useCodebase(link);
	const { opening } = state;
	const name = `${link.owner}/${link.repo}`;
	if (opening.status === "ready" && state.progress && state.texts) return <Workspace codebase={opening.codebase} link={link} search={search} state={state} />;
	return <div className="cb"><AppBar back={{ label: "Codebases", to: "/code" }} title={name} />
		{opening.status === "failed" ? <FailurePage failure={opening.failure} retry={opening.retry} owner={link.owner} repo={link.repo} />
			: <OpeningPage name={name} stage={opening.status === "opening" ? opening.stage : { kind: "looking" }} />}</div>;
}

/** Any GitHub address with `github.com` swapped for `/code`: a repository, a folder, a file, a commit or a pull request. */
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
		<FailurePage failure={{ title: "That is not a repository", message: parsed.message, retry: false }} retry={() => undefined} owner="" repo="" /></div>;
	const change = changeIn(parsed.ref);
	return change ? <ChangePage key={_splat} link={parsed.ref} change={change} /> : <Repository key={codePath(parsed.ref)} link={parsed.ref} search={search} />;
}
