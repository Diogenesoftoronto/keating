import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { changeName, titleOf, type RepoChangeRequest, type RepoRef } from "../../../shared/codebase/index.js";
import { AskPanel } from "../components/codebase/AskPanel";
import { ChangeFilm } from "../components/codebase/ChangeFilm";
import { ChangeCode, ChangeNote, ChangeRail } from "../components/codebase/ChangeReview";
import { CodeReader, MissingFile } from "../components/codebase/CodeReader";
import type { CodeRange } from "../components/codebase/code-text";
import { DeskProvider, type AskRequest, type CodebaseDesk } from "../components/codebase/desk";
import { ago, plural } from "../components/codebase/labels";
import { FailurePage, OpeningPage } from "../components/codebase/Opening";
import { Panes } from "../components/codebase/Panes";
import { PracticeRoundView, type PracticeRound } from "../components/codebase/PracticeView";
import { Unkept } from "../components/codebase/Unkept";
import { AuthorsWords, prepareReview, ReviewWhy, useReview } from "../components/codebase/WhyNote";
import { useAskedBefore } from "../components/documents/tutor-access";
import { CodeSpans } from "../components/lesson/CodeSpans";
import { AppBar, Button, Chip } from "../design-system/kit";
import { useMediaQuery } from "../hooks/use-media-query";
import { useSeo } from "../hooks/useSeo";
import { codebaseSearch, codePath, codeSplat, linesParam, linkName, parseLines, progressKey, repositoryName, wholeRepository, type CodebaseSearch } from "../keating/codebase/address";
import { HelpLog } from "../keating/codebase/help";
import { createTexts, explainFailure, openChange, openProgress, type OpenFailure, type OpenStage } from "../keating/codebase/library";
import { createNavigator } from "../keating/codebase/navigate";
import { composeRound } from "../keating/codebase/practice";
import { emptyProgress, withAnswer } from "../keating/codebase/progress";
import { ProgressKeeper, type KeptProgress } from "../keating/codebase/progress-keeper";
import type { ReviewedChange } from "../keating/codebase/indexer";

/** A change is read beside a repository, not as part of its course. */
const NO_STOPS = { stops: [] };
const STATE: Record<"open" | "merged" | "closed", string> = { open: "Open", merged: "Merged", closed: "Closed without merging" };

const asSentence = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What the change was for, in the words of whoever had the problem and whoever made it, before Keating says anything about what it did. */
function About({ reviewed, begin, watch }: { reviewed: ReviewedChange; begin(): void; watch(): void }) {
	const { repo, change, walkthrough, older, newer } = reviewed;
	const { revision } = change;
	const why = useReview(repo, change);
	// Lock files and generated code are not read, so what is said about the change is about the others.
	const isRead = useMemo(() => { const paths = new Set([older, newer].flatMap((side) => side?.index.files.map((file) => file.path) ?? [])); return (file: { path: string }) => paths.has(file.path); }, [older, newer]);
	const read = change.files.filter(isRead);
	const unread = change.files.filter((file) => !isRead(file));
	const added = read.reduce((sum, file) => sum + file.additions, 0);
	const removed = read.reduce((sum, file) => sum + file.deletions, 0);
	return <div className="cb-about">
		<header>
			<p className="cb-byline">{asSentence(changeName(repo.kind, change))}{change.author && ` by ${change.author}`}{change.date && `, ${ago(change.date)}`}{change.state && <Chip>{STATE[change.state]}</Chip>}</p>
			<h2>{titleOf(change)}</h2>
			{revision && <p className="cb-faint">Revision {revision.number} of {revision.of}{revision.author && ` from ${revision.author}`}, {change.state === "merged" ? "the one that was merged" : revision.number === revision.of ? "the latest" : "the latest that changes anything"}.</p>}
			<ReviewWhy change={change} why={why} />
			<h3>What it did</h3>
			<p className="cb-lede"><CodeSpans text={walkthrough.summary} /></p>
			<div className="cb-actions">{walkthrough.steps.length > 0 && <><Button variant="primary" glyph="right" onClick={begin}>Walk through it</Button><Button glyph="play" onClick={watch}>Watch it</Button></>}<span className="cb-faint">{plural(walkthrough.steps.length, "step")} · <span className="cb-added">+{added.toLocaleString()}</span> <span className="cb-removed">−{removed.toLocaleString()}</span></span></div>
			{unread.length > 0 && <p className="cb-faint">{unread.length > 3 ? `It also changes ${unread.length} files that Keating does not read, such as lock files and generated code.`
				: <>It also changes {unread.map((file, at) => <span key={file.path}>{at > 0 && (at === unread.length - 1 ? " and " : ", ")}<code>{file.path}</code></span>)}, which Keating does not read.</>}</p>}
		</header>
		<AuthorsWords change={change} why={why} />
		{walkthrough.affected.modules.length > 0 && <section><h3>Parts of the code it touches</h3><p className="cb-packages">{walkthrough.affected.modules.map((module) => <code key={module}>{module === "." ? "top folder" : module}</code>)}</p></section>}
		{!walkthrough.steps.length && <p className="cb-problem">Nothing in it changes code that Keating reads, so there is nothing to walk through.</p>}
		{change.incomplete && <p className="cb-faint">Only some of the changed files are listed, because there are so many.</p>}
	</div>;
}

function Review({ link, search, reviewed, kept, keeper }: { link: RepoRef; search: CodebaseSearch; reviewed: ReviewedChange; kept: KeptProgress; keeper: ProgressKeeper }) {
	const { repo, change, walkthrough, questions, newer } = reviewed;
	const { progress, isKept } = kept;
	const navigate = useNavigate();
	const narrow = useMediaQuery("(max-width: 760px)");
	const [now] = useState(() => Date.now());
	const [watching, setWatching] = useState(false);
	const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
	const [request, setRequest] = useState(0);
	const [picked, setPicked] = useState<CodeRange>();
	const [round, setRound] = useState<PracticeRound>();
	const before = useAskedBefore<AskRequest>();
	const [asking, setAsking] = useState<{ open: boolean; request?: AskRequest; count: number; chat?: string }>({ open: before !== undefined || search.chat !== undefined, request: before?.request, count: before?.request ? 1 : 0, chat: search.chat });
	const navigator = useMemo(() => createNavigator(newer.index), [newer]);
	const texts = useMemo(() => createTexts(repo, newer.texts), [newer]);
	const [home, whole] = [repositoryName(repo), wholeRepository(link)];
	const called = changeName(repo.kind, change);
	const go = useCallback((next: CodebaseSearch, replace = false) => {
		setPicked(undefined);
		void navigate({ to: "/code/$", params: { _splat: codeSplat(link) }, search: codebaseSearch.parse(next), replace });
	}, [navigate, link]);

	// The address holds the step and the file beside it, so Back, a reload and a copied link all come to the same place.
	const at = walkthrough.steps.findIndex((step) => step.id === search.stop);
	const position = at < 0 ? undefined : at;
	const asked = search.view === "practice" ? round : undefined;
	const place = useMemo((): CodebaseSearch => ({ ...(asked ? { view: "practice" } : {}), stop: search.stop }), [asked === undefined, search.stop]);
	const file = search.path;
	const focus = file ? parseLines(search.lines) : undefined;

	const [help] = useState(() => new HelpLog());
	/** Outside a round the change itself is on screen, and it answers what is asked about it. */
	const showing = asking.open || asked === undefined || file !== undefined;
	useLayoutEffect(() => help.see(showing), [help, showing]);

	const desk = useMemo((): CodebaseDesk => {
		const leave = (next: CodebaseSearch) => void navigate({ to: "/code/$", params: { _splat: codeSplat(whole) }, search: codebaseSearch.parse(next) });
		return {
			repo, navigator, texts, tour: { schemaVersion: 1, repo: questions.repo, stops: [] }, taught: NO_STOPS, questions, progress, now, help,
			open(location) {
				setRequest((count) => count + 1);
				go({ ...place, path: location.path, ...(location.startLine ? { lines: linesParam({ startLine: location.startLine, endLine: location.endLine ?? location.startLine }) } : {}) });
			},
			openStop: (stop) => leave({ view: "course", stop }),
			openModule: (module) => leave({ view: "map", module }),
			show: (view) => leave({ view }),
			practise(about) {
				setRound({ about, questions: composeRound(questions, undefined, { ...about, now: Date.now() }), position: 0, credits: {} });
				go({ view: "practice", stop: search.stop });
			},
			ask: (asked) => setAsking((current) => ({ open: true, request: asked, count: current.count + 1 })),
			markRead: () => undefined,
			answered: (question, credit, helped) => void keeper.change((current) => withAnswer(current, question, credit, Date.now(), helped)),
		};
	}, [navigate, link, repo, navigator, texts, questions, progress, now, help, go, place, search.stop, keeper]);
	useSeo({ title: `${titleOf(change)} — ${home} | Keating`, description: `What ${called} did to ${home}, one step at a time.` });
	const step = (next: number, watched = false) => {
		if (position !== undefined) setSeen((known) => new Set([...known, walkthrough.steps[position]!.id]));
		setWatching(watched);
		go({ stop: walkthrough.steps[next]!.id }, watched && watching);
	};
	const close = <Button size="sm" glyph="left" onClick={() => go(place)}>{asked ? "Close" : position === undefined ? "Overview" : `Step ${position + 1}`}</Button>;
	const beside = file && (navigator.file(file)
		? <CodeReader path={file} focus={focus} request={`${request}:${file}:${search.lines ?? ""}`} marks={focus ? [{ ...focus, tone: "cited" }] : []} picked={picked} onPicked={setPicked} lead={close} />
		: <MissingFile path={file} lead={close} />);
	const watch = () => step(position ?? 0, true);
	const panes = asked ? { main: <PracticeRoundView round={asked} change={(next) => { if (next.position !== asked.position) go({ view: "practice", stop: search.stop }, true); setRound(next); }} start={desk.practise} leave={() => { setRound(undefined); go({ stop: search.stop }); }} />, margin: beside }
		: position === undefined ? { main: beside || <About reviewed={reviewed} begin={() => step(0)} watch={watch} /> }
			: { ...(watching ? {} : { side: <ChangeRail walkthrough={walkthrough} current={position} seen={seen} open={(next) => step(next)} watch={watch} />, sideLabel: "Steps" }),
				main: beside || (watching ? <ChangeFilm walkthrough={walkthrough} changed={change.files} position={position} onStep={(next) => step(next, true)} leave={() => setWatching(false)} /> : <ChangeCode step={walkthrough.steps[position]!} />),
				margin: <ChangeNote walkthrough={walkthrough} position={position} questions={questions.questions} open={(next) => step(next)} watching={watching} finish={questions.questions.length ? { label: "Test yourself on it", run: () => desk.practise({}) } : undefined} /> };
	const current = position === undefined ? undefined : walkthrough.steps[position];
	const waiting = asked?.questions[asked.position];
	const sight = {
		shown: file ? { path: file, ...focus } : current && { path: current.path, startLine: current.after?.startLine, endLine: current.after?.endLine },
		question: waiting && asked!.credits[waiting.id] === undefined ? waiting.question.prompt : undefined,
	};
	return <DeskProvider value={desk}><div className="cb">
		<AppBar back={{ label: home, to: codePath(whole) }} title={titleOf(change)} isHeading subtitle={`${called.split(" ").at(-1)} · ${plural(walkthrough.steps.length, "step")}`}>
			{(position !== undefined || asked) && <Button variant="ghost" onClick={() => { setRound(undefined); setWatching(false); go({}); }} data-collapse="" glyph="doc">Overview</Button>}
			<Button glyph="message" variant={asking.open ? "primary" : "outline"} aria-expanded={asking.open} onClick={() => setAsking((current) => ({ ...current, open: !current.open }))} data-collapse="">Ask</Button>
		</AppBar>
		{!isKept && <Unkept />}
		<div className="cb-work" data-asking={asking.open || undefined}>
			<Panes view={asked ? "practice" : position === undefined ? "about" : "changes"} {...panes} margin={asking.open && !narrow ? undefined : panes.margin} />
			<AskPanel open={asking.open} request={asking.request} count={asking.count} view="changes" change={reviewed} sight={sight} looking={picked && file ? { path: file, ...picked } : undefined} chat={asking.chat} onChat={(chosen) => setAsking((current) => ({ ...current, chat: chosen }))} close={() => setAsking((current) => ({ ...current, open: false }))} sheet={narrow} />
		</div>
	</div></DeskProvider>;
}

/** One commit, pull request or patch, walked through step by step. */
export function ChangePage({ link: given, change, search }: { link: RepoRef; change: RepoChangeRequest; search: CodebaseSearch }) {
	// Every step has an address of its own, and all of them are links to the same change.
	const [link] = useState(given);
	const [stage, setStage] = useState<OpenStage>({ kind: "indexing", progress: null });
	const [ready, setReady] = useState<{ reviewed: ReviewedChange; keeper: ProgressKeeper }>();
	const [kept, setKept] = useState<KeptProgress>();
	const [failure, setFailure] = useState<OpenFailure>();
	const [attempt, setAttempt] = useState(0);
	const home = linkName(link);
	useEffect(() => {
		const controller = new AbortController();
		setFailure(undefined);
		openChange(link, change, { signal: controller.signal, onStage: (next) => { if (!controller.signal.aborted) setStage(next); } }).then(async (reviewed) => {
			const key = progressKey(link, reviewed.repo);
			const [progress] = await Promise.all([openProgress(key), prepareReview(reviewed.repo, reviewed.change)]);
			if (!controller.signal.aborted) setReady({ reviewed, keeper: new ProgressKeeper(progress ?? emptyProgress(key, reviewed.change.to, Date.now()), setKept) });
		}).catch((error: unknown) => { if (!controller.signal.aborted) setFailure(explainFailure(error, link)); });
		return () => controller.abort();
	}, [link, attempt]);
	if (ready && kept) return <Review link={link} search={search} reviewed={ready.reviewed} kept={kept} keeper={ready.keeper} />;
	const name = changeName(link.forge, change);
	return <div className="cb"><AppBar back={{ label: home, to: codePath(wholeRepository(link)) }} title={home} isHeading subtitle={name} />
		{failure ? <FailurePage failure={failure} retry={() => setAttempt((count) => count + 1)} link={link} />
			: <OpeningPage name={name} stage={stage} note="Keating reads the code on both sides of the change, so it can say what depends on it." />}</div>;
}

