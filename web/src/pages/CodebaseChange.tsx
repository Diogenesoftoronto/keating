import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { changeName, titleOf, type RepoChangeRequest, type RepoRef } from "../../../shared/codebase/index.js";
import { AskPanel } from "../components/codebase/AskPanel";
import { ChangeFilm } from "../components/codebase/ChangeFilm";
import { ChangeCode, ChangeNote, ChangeRail } from "../components/codebase/ChangeReview";
import { CodeReader } from "../components/codebase/CodeReader";
import type { CodeRange } from "../components/codebase/code-text";
import { DeskProvider, type AskRequest, type CodebaseDesk } from "../components/codebase/desk";
import { ago, plural } from "../components/codebase/labels";
import { FailurePage, OpeningPage } from "../components/codebase/Opening";
import { Panes } from "../components/codebase/Panes";
import { PracticeRoundView, type PracticeRound } from "../components/codebase/PracticeView";
import { useKeptProgress } from "../components/codebase/use-codebase";
import { AuthorsWords, prepareReview, ReviewWhy, useReview } from "../components/codebase/WhyNote";
import { CodeSpans } from "../components/lesson/CodeSpans";
import { AppBar, Button, Chip } from "../design-system/kit";
import { useMediaQuery } from "../hooks/use-media-query";
import { useSeo } from "../hooks/useSeo";
import { codebaseSearch, codePath, codeSplat, linkName, progressKey, repositoryName, wholeRepository } from "../keating/codebase/address";
import { HelpLog } from "../keating/codebase/help";
import { createTexts, explainFailure, openChange, openProgress, type OpenFailure, type OpenStage } from "../keating/codebase/library";
import { createNavigator } from "../keating/codebase/navigate";
import { composeRound } from "../keating/codebase/practice";
import { emptyProgress, withAnswer, type CodebaseProgress } from "../keating/codebase/progress";
import type { ReviewedChange } from "../keating/codebase/indexer";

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

function Review({ link, reviewed, saved, chat }: { link: RepoRef; reviewed: ReviewedChange; saved: CodebaseProgress; chat?: string }) {
	const { repo, change, walkthrough, questions, newer } = reviewed;
	const navigate = useNavigate();
	const narrow = useMediaQuery("(max-width: 760px)");
	const [now] = useState(() => Date.now());
	const { progress, change: changeProgress } = useKeptProgress(saved);
	const [position, setPosition] = useState<number>();
	const [watching, setWatching] = useState(false);
	const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
	const [file, setFile] = useState<{ path: string; request: number } & Partial<CodeRange>>();
	const [picked, setPicked] = useState<CodeRange>();
	const [round, setRound] = useState<PracticeRound>();
	const [asking, setAsking] = useState<{ open: boolean; request?: AskRequest; count: number; chat?: string }>({ open: chat !== undefined, count: 0, chat });
	const navigator = useMemo(() => createNavigator(newer.index), [newer]);
	const texts = useMemo(() => createTexts(repo, newer.texts), [newer]);
	const [home, whole] = [repositoryName(repo), wholeRepository(link)];
	const called = changeName(repo.kind, change);
	const [help] = useState(() => new HelpLog());
	const showing = asking.open || file !== undefined;
	useLayoutEffect(() => help.see(showing), [help, showing]);
	const desk = useMemo((): CodebaseDesk => {
		const leave = (search: Record<string, string>) => void navigate({ to: "/code/$", params: { _splat: codeSplat(whole) }, search: codebaseSearch.parse(search) });
		const practise = (about: { only?: readonly string[] }) => { setFile(undefined); setRound({ about, questions: composeRound(questions, undefined, { ...about, now: Date.now() }), position: 0, credits: {} }); };
		return {
			repo, navigator, texts, tour: { schemaVersion: 1, repo: questions.repo, stops: [] }, questions, progress: progress!, now, help,
			open: (location) => { setPicked(undefined); setFile((current) => ({ ...location, request: (current?.request ?? 0) + 1 })); },
			openStop: (stop) => leave({ view: "tour", stop }),
			openModule: (module) => leave({ view: "map", module }),
			show: (view) => leave({ view }),
			practise,
			ask: (asked) => setAsking((current) => ({ open: true, request: asked, count: current.count + 1 })),
			markRead: () => undefined,
			answered: (question, credit, helped) => changeProgress((current) => withAnswer(current, question, credit, Date.now(), helped)),
		};
	}, [navigate, link, repo, navigator, texts, questions, progress, now, help, changeProgress]);
	useSeo({ title: `${titleOf(change)} — ${home} | Keating`, description: `What ${called} did to ${home}, one step at a time.` });
	const step = (next: number) => { setFile(undefined); setPicked(undefined); if (position !== undefined) setSeen((known) => new Set([...known, walkthrough.steps[position]!.id])); setPosition(next); };
	const focus = file?.startLine && file.endLine ? { startLine: file.startLine, endLine: file.endLine } : undefined;
	const beside = file && <CodeReader path={file.path} focus={focus} request={String(file.request)} marks={focus ? [{ ...focus, tone: "cited" }] : []} picked={picked} onPicked={setPicked} lead={<Button size="sm" glyph="left" onClick={() => setFile(undefined)}>{round ? "Close" : `Step ${(position ?? 0) + 1}`}</Button>} />;
	const read = (next: number) => { setWatching(false); step(next); };
	const watch = () => { if (position === undefined) step(0); setFile(undefined); setWatching(true); };
	const panes = round ? { main: <PracticeRoundView round={round} change={(next) => { if (next.position !== round.position) setFile(undefined); setRound(next); }} start={desk.practise} leave={() => { setFile(undefined); setRound(undefined); }} />, margin: beside }
		: position === undefined ? { main: beside ?? <About reviewed={reviewed} begin={() => step(0)} watch={watch} /> }
			: { ...(watching ? {} : { side: <ChangeRail walkthrough={walkthrough} current={position} seen={seen} open={step} watch={watch} />, sideLabel: "Steps" }),
				main: beside ?? (watching ? <ChangeFilm walkthrough={walkthrough} changed={change.files} position={position} onStep={step} leave={() => setWatching(false)} /> : <ChangeCode step={walkthrough.steps[position]!} />),
				margin: <ChangeNote walkthrough={walkthrough} position={position} questions={questions.questions} open={read} watching={watching} finish={questions.questions.length ? { label: "Test yourself on it", run: () => desk.practise({}) } : undefined} /> };
	const current = position === undefined ? undefined : walkthrough.steps[position];
	const asked = round?.questions[round.position];
	const sight = {
		shown: file ? { path: file.path, ...focus } : current && { path: current.path, startLine: current.after?.startLine, endLine: current.after?.endLine },
		question: asked && round!.credits[asked.id] === undefined ? asked.question.prompt : undefined,
	};
	return <DeskProvider value={desk}><div className="cb">
		<AppBar back={{ label: home, to: codePath(whole) }} title={titleOf(change)} subtitle={`${called.split(" ").at(-1)} · ${plural(walkthrough.steps.length, "step")}`}>
			{(position !== undefined || round) && <Button variant="ghost" onClick={() => { setRound(undefined); setFile(undefined); setPosition(undefined); setWatching(false); }} data-collapse="" glyph="doc">Overview</Button>}
			<Button glyph="message" variant={asking.open ? "primary" : "outline"} aria-expanded={asking.open} onClick={() => setAsking((current) => ({ ...current, open: !current.open }))} data-collapse="">Ask</Button>
		</AppBar>
		<div className="cb-work" data-asking={asking.open || undefined}>
			<Panes view={round ? "practice" : position === undefined ? "about" : "changes"} {...panes} margin={asking.open && !narrow ? undefined : panes.margin} />
			<AskPanel open={asking.open} request={asking.request} count={asking.count} view="changes" change={reviewed} sight={sight} looking={picked && file ? { path: file.path, ...picked } : undefined} chat={asking.chat} onChat={(chosen) => setAsking((current) => ({ ...current, chat: chosen }))} close={() => setAsking((current) => ({ ...current, open: false }))} sheet={narrow} />
		</div>
	</div></DeskProvider>;
}

/** One commit, pull request or patch, walked through step by step. */
export function ChangePage({ link, change, chat }: { link: RepoRef; change: RepoChangeRequest; chat?: string }) {
	const [stage, setStage] = useState<OpenStage>({ kind: "indexing", progress: null });
	const [ready, setReady] = useState<{ reviewed: ReviewedChange; progress: CodebaseProgress }>();
	const [failure, setFailure] = useState<OpenFailure>();
	const [attempt, setAttempt] = useState(0);
	const home = linkName(link);
	useEffect(() => {
		const controller = new AbortController();
		setFailure(undefined);
		openChange(link, change, { signal: controller.signal, onStage: (next) => { if (!controller.signal.aborted) setStage(next); } }).then(async (reviewed) => {
			const key = progressKey(link, reviewed.repo);
			const [progress] = await Promise.all([openProgress(key), prepareReview(reviewed.repo, reviewed.change)]);
			if (!controller.signal.aborted) setReady({ reviewed, progress: progress ?? emptyProgress(key, reviewed.change.to, Date.now()) });
		}).catch((error: unknown) => { if (!controller.signal.aborted) setFailure(explainFailure(error, link)); });
		return () => controller.abort();
	}, [link, attempt]);
	if (ready) return <Review link={link} reviewed={ready.reviewed} saved={ready.progress} chat={chat} />;
	const name = changeName(link.forge, change);
	return <div className="cb"><AppBar back={{ label: home, to: codePath(wholeRepository(link)) }} title={home} subtitle={name} />
		{failure ? <FailurePage failure={failure} retry={() => setAttempt((count) => count + 1)} link={link} />
			: <OpeningPage name={name} stage={stage} note="Keating reads the code on both sides of the change, so it can say what depends on it." />}</div>;
}

