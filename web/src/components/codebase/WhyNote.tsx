import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
	asShown, authorsWords, FORGES, isForge, isSilent, isTold, readMessage, saysMore, targetOf, whatWasSaid, whyReview,
	type IndexedFile, type LocatedRepo, type RepoChange, type CutQuote, type SaidOptions, type StorySource, type WhyChange,
} from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button } from "../../design-system/kit";
import { historyOf, type CodeHistory, type Lines } from "../../keating/codebase/history";
import { explainFailure, type OpenFailure } from "../../keating/codebase/library";
import { CodeSpans } from "../lesson/CodeSpans";
import { CodeProse } from "./CodeProse";
import { useDesk } from "./desk";
import { ago, plural } from "./labels";
import { WrittenWords } from "./WrittenWords";
import "./why.css";

/** Changes with a reason that are shown before the rest is asked for. */
const SHOWN = 3;

/** What to call a history that is not there, so that a hook can be called all the same. */
const NOTHING = { subscribe: () => () => undefined, version: () => 0 };

/** The history of the repository, and a new render whenever more of it is known. */
function useHistory(repo: LocatedRepo): CodeHistory | undefined {
	const history = historyOf(repo);
	const { subscribe, version } = history ?? NOTHING;
	useSyncExternalStore(subscribe, version, version);
	return history;
}

/** "lines 3 to 9, 14 and 20 to 22" */
function spans(ranges: readonly Lines[]): string {
	const named = ranges.map(({ startLine, endLine }) => endLine > startLine ? `${startLine} to ${endLine}` : String(startLine));
	return `${ranges.length === 1 && ranges[0]!.startLine === ranges[0]!.endLine ? "line" : "lines"} ${new Intl.ListFormat("en", { type: "conjunction" }).format(named)}`;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Where some words stand, as a link to them is called. A title is worth showing only when it does not stand above the words already, or is what is quoted. */
function sourceName({ kind, id, title }: StorySource, quotes: readonly CutQuote[]): string {
	const name = id.slice(id.indexOf(":") + 1);
	if (kind === "commit") return `commit ${name.slice(0, 7)}`;
	if (kind === "pull") return /^\d+$/.test(name) ? `#${name}` : name.slice(0, 7);
	return kind === "issue" && quotes.some(({ text }) => title.includes(text)) ? `issue #${name}` : title;
}

/**
 * What people wrote about why a change was made, each under a name that says where it stands. A guess is marked as one.
 * `known` is the source whose writer and date stand right above. `ph-no-capture` keeps the words and their addresses out of analytics.
 */
function Voices({ change, options, known, heading: Heading = "h5" }: { change: WhyChange; options?: SaidOptions; known?: string; heading?: "h3" | "h5" }) {
	const { now } = useDesk();
	const { sources, turnedDown, reasons } = change;
	const words = (quote: CutQuote, source: StorySource, quotes: readonly CutQuote[] = [quote]) => <WrittenWords key={quote.text} text={asShown(quote)} title={sourceName(source, quotes)} url={source.url}
		date={source.id === known ? null : source.date} by={source.id === known ? undefined : source.by ?? undefined} now={now} />;
	const guess = reasons.find(({ basis }) => basis === "inferred");
	return <>
		{whatWasSaid(change, options).map(({ label, quotes, source }) => <div key={source.id} className="cw-said cw-one ph-no-capture"><Heading>{label}</Heading>{quotes.map((quote) => words(quote, source, quotes))}</div>)}
		{turnedDown.length > 0 && <div className="cw-said ph-no-capture"><Heading>What was turned down</Heading>{turnedDown.map((quote) => { const source = sources.find(({ id }) => id === quote.source); return source && words(quote, source); })}</div>}
		{guess && <p className="cw-guess"><CodeProse text={guess.text} /> <em className="cs-guess" title="Nobody wrote this. It is what the change itself suggests.">Keating’s guess</em></p>}
	</>;
}

interface AskProps {
	/** What is read when it is pressed. The signal says that the learner has gone elsewhere. */
	work(signal: AbortSignal): Promise<void>;
	children: ReactNode;
	/** Looks like a link, among other text. */
	quiet?: boolean;
}

/** The answer takes the place of the button that asked for it. Whoever moves by keyboard goes on from there and not from the top of the page. */
function keepPlace(around: readonly HTMLElement[]) {
	const near = around.find((element) => element.isConnected);
	if (!near || document.activeElement !== document.body) return;
	near.tabIndex = -1;
	near.focus({ preventScroll: true });
}

/** A question put to the history. It says that it is being looked up, and what went wrong if that fails. */
function Ask({ work, children, quiet = false }: AskProps) {
	const { repo } = useDesk();
	const [failure, setFailure] = useState<OpenFailure>();
	const [isReading, setReading] = useState(false);
	const place = useRef<HTMLDivElement>(null);
	const visit = useRef<AbortController>(undefined);
	useEffect(() => () => visit.current?.abort(), []);
	const run = () => {
		const { signal } = visit.current = new AbortController();
		const around = ["li", "section", "details", ".cw"].flatMap((name) => place.current?.closest<HTMLElement>(name) ?? []);
		const settle = (next?: OpenFailure) => { if (!signal.aborted) { setReading(false); setFailure(next); } };
		setReading(true);
		setFailure(undefined);
		work(signal).then(() => { settle(); keepPlace(around); }, (error: unknown) => settle(explainFailure(error, targetOf(repo)!)));
	};
	return <div ref={place} className="cw-ask">
		{quiet ? <button type="button" className="cb-link" aria-disabled={isReading || undefined} onClick={isReading ? undefined : run}>{isReading ? "Looking it up…" : children}</button>
			: <Button size="sm" glyph="help" busy={isReading} onClick={run}>{children}</Button>}
		<span role="status" className="cw-unseen">{isReading && "Looking it up"}</span>
		{failure && <p role="alert" className="cw-failure"><b>{failure.title}.</b> {failure.message}</p>}
	</div>;
}

/** The rest of what was written about a change: read when somebody asks, and then a way to the whole of it. */
function Discussion({ history, change: { commit } }: { history: CodeHistory; change: WhyChange }) {
	const found = history.discussion(commit.sha);
	const { pull } = useMemo(() => readMessage(commit.message), [commit]);
	if (!found) return <Ask quiet work={() => history.readDiscussion(commit)}>{pull ? `See what pull request #${pull} says` : "See what was said about it"}</Ask>;
	const talk = [found.pull, ...found.issues].filter((one) => one !== null);
	if (!talk.length) return <p className="cb-faint">No pull request or issue is linked to it.</p>;
	return <p className="cw-links">{talk.map(({ kind, number, url, comments }) => <a key={url} href={url} target="_blank" rel="noreferrer">{kind === "pull" ? "Pull request" : "Issue"} #{number}{comments > 0 && `, ${plural(comments, "comment")}`}<KeatingGlyph name="ext" size={11} label="Opens in a new tab" /></a>)}</p>;
}

/** What to say where there are no words to show. That nobody wrote any is said only when that is so. */
function Silence({ history, change }: { history: CodeHistory; change: WhyChange }) {
	const { pull, issues } = history.discussion(change.commit.sha) ?? { pull: null, issues: [] };
	return <p className="cw-silence">{!change.isBare ? "Keating found no reason in what was written."
		: `The commit says no more than that${pull || issues.length ? `, and the ${pull ? "pull request" : "issue"} was opened with only a title` : ""}.`}</p>;
}

/** One change, who made it and when, and why, as far as anyone wrote it down. `askedWith` is the title of another one in the list, which tells the request behind both. */
function Change({ history, change, lines, askedWith }: { history: CodeHistory; change: WhyChange; lines?: readonly Lines[]; askedWith?: string }) {
	const { review, now } = useDesk();
	const { commit, title, also } = change;
	return <li>
		<p className="cw-title">{review ? <button type="button" className="cb-link" title="Walk through this change" onClick={() => review({ commit: commit.sha })}><CodeSpans text={title} /></button> : <CodeSpans text={title} />}</p>
		<p className="cb-faint">{commit.author}, <time dateTime={commit.date} title={new Date(commit.date).toLocaleDateString()}>{ago(commit.date, now)}</time>{lines && `, ${spans(lines)}`}</p>
		<Voices change={change} known={`commit:${commit.sha}`} />
		{askedWith && <p className="cb-faint">It was made for the same request as “<CodeSpans text={askedWith} />”.</p>}
		{also.length > 0 && <p className="cb-faint">The same request led to {plural(also.length, "other change")} to this file.</p>}
		{!askedWith && isSilent(change) && <Silence history={history} change={change} />}
		<Discussion history={history} change={change} />
	</li>;
}

/** What the lines are called: by the name they define, when they are the whole of it. */
function called(file: IndexedFile, { startLine, endLine }: Lines): { name: ReactNode; isMany: boolean } {
	const symbol = file.symbols.find(({ line, endLine: end }) => line === startLine && end === endLine);
	return symbol ? { name: <code>{symbol.name}</code>, isMany: false } : { name: spans([{ startLine, endLine }]), isMany: endLine > startLine };
}

/** The changes that wrote some lines. */
function LinesPart({ history, file, lines }: { history: CodeHistory; file: IndexedFile; lines: Lines }) {
	const { texts } = useDesk();
	const { path } = file;
	const { name, isMany } = called(file, lines);
	const known = history.lines(path, lines);
	const read = async (signal: AbortSignal) => history.readLines(path, lines, await texts.read(path, signal), signal);
	if (!known) return <Ask work={read}>Why {isMany ? "are" : "is"} {name} here?</Ask>;
	const { changes, older, unsure } = known;
	const beginning = history.file(path)?.first?.commit.sha;
	/** The reason for these is the one for the file, which is told further down. */
	const came = changes.find(({ change, began }) => began && change.commit.sha === beginning);
	const later = changes.filter((change) => change !== came);
	return <section><h4>Why {name} {isMany ? "are" : "is"} here</h4>
		{later.length > 0 && <ol className="cw-changes">{later.map(({ change, lines, askedWith }) => <Change key={change.commit.sha} history={history} change={change} lines={changes.length > 1 ? lines : undefined} askedWith={askedWith} />)}</ol>}
		{came && <p className="cw-silence">{later.length ? `${sentence(spans(came.lines))} came with the file.` : `${isMany ? "They" : "It"} came with the file.`}</p>}
		{older.length > 0 && <><p className="cb-faint">{changes.length ? "The rest is older than the changes that were read." : "It is older than the changes that were read."}</p><Ask quiet work={async (signal) => { await history.readOlder(path); await read(signal); }}>Look further back</Ask></>}
		{!changes.length && !older.length && <p className="cb-faint">{unsure.length ? "Keating could not tell which change wrote it." : "There is nothing in it that one change could be told by."}</p>}
	</section>;
}

/** Why the file is here, and why it changed since. The second is folded away while the learner is asking about some of its lines. */
function FilePart({ history, path, isAside }: { history: CodeHistory; path: string; isAside: boolean }) {
	const { review, now } = useDesk();
	const [isWhole, setWhole] = useState(false);
	const known = history.file(path);
	if (!known) return <Ask work={() => history.readFile(path, { toFirst: true })}>Why is this file here?</Ask>;
	const { first, since, times, unread, unasked } = known;
	const told = since.filter(isTold);
	const silent = since.filter((change) => !isTold(change));
	return <>
		<section><h4>Why this file is here</h4>
			{first ? <ol className="cw-changes"><Change history={history} change={first} /></ol> : <Ask quiet work={() => history.readFirst(path)}>Find the change it came with</Ask>}
			{first && !times && !unread && <p className="cb-faint">It has not changed since.</p>}
		</section>
		{since.length > 0 && <details key={String(isAside)} open={!isAside} className="cw-since"><summary><h4>Why it changed since <span>{unread ? `latest ${times}` : times}</span></h4></summary><div>
			{told.length > 0 ? <ol className="cw-changes">{(isWhole ? told : told.slice(0, SHOWN)).map((change) => <Change key={change.commit.sha} history={history} change={change} />)}</ol>
				: <p className="cw-silence">Keating found no reason in what was written about {since.length > 1 ? "these" : "this one"}.</p>}
			{!isWhole && told.length > SHOWN && <div className="cw-ask"><button type="button" className="cb-link" onClick={() => setWhole(true)}>Show {told.length - SHOWN} more with a reason</button></div>}
			{unasked > 0 && <Ask quiet work={() => history.readRequests(path)}>Look for what was asked for behind older changes</Ask>}
			{silent.length > 0 && <details className="cb-more"><summary>{plural(silent.length, told.length ? "other change" : "change")}</summary><ul className="cb-links">{silent.map(({ commit, title }) => <li key={commit.sha}>
				<button type="button" disabled={!review} onClick={() => review?.({ commit: commit.sha })}><span><CodeSpans text={title} /></span><small>{ago(commit.date, now)}</small></button></li>)}</ul></details>}
			{unread > 0 && <Ask quiet work={() => history.readOlder(path)}>Read the changes before those</Ask>}
		</div></details>}
	</>;
}

/** Why a file, and the lines in focus, are the way they are, in the words of the people who made them. Nothing at all where nobody could say. */
export function WhyNote({ file, lines }: { file: IndexedFile; lines?: Lines }) {
	const { repo } = useDesk();
	const history = useHistory(repo);
	if (!history?.isRecalled()) return null;
	const isUnread = !history.file(file.path);
	return <div className="cw">
		{isUnread && <div className="cw-lead"><h4>Why it is this way</h4><p>What people wrote when they made this and changed it. Looking it up takes one or two of the 60 questions {history.forge} answers in an hour.</p></div>}
		{lines && <LinesPart key={`${lines.startLine}-${lines.endLine}`} history={history} file={file} lines={lines} />}
		<FilePart history={history} path={file.path} isAside={lines !== undefined && history.lines(file.path, lines) !== undefined} />
	</div>;
}

/** Starts reading why a change was made, so that a page that opens with it does not have to grow. Waits a moment at most. */
export async function prepareReview(repo: LocatedRepo, change: RepoChange, patience = 1_500): Promise<void> {
	const work = historyOf(repo)?.readReview(change).catch(() => { /* What its author wrote is there without it. */ });
	await Promise.race([work, new Promise((resolve) => { setTimeout(resolve, patience); })]);
}

/** Why a change under review was made, as far as is known by now. */
export function useReview(repo: LocatedRepo, change: RepoChange): WhyChange {
	const history = useHistory(repo);
	return useMemo(() => history ? history.review(change) : whyReview(change), [history, history?.version(), change]);
}

/** The problem a change answers, what was asked for, and what its author says: all of it before anything about what the change did. */
export function ReviewWhy({ change, why }: { change: RepoChange; why: WhyChange }) {
	const { repo } = useDesk();
	const proposal = isForge(repo.kind) ? FORGES[repo.kind].change : undefined;
	// What is proposed can come without the messages of its commits, and those may say why.
	const isRead = change.kind === "commit" || change.commits !== undefined;
	return <div className="cw cw-review">
		<Voices change={why} heading="h3" options={{ problemFirst: true, ...(proposal ? { proposal } : {}) }} known={change.kind === "commit" ? `commit:${change.to}` : undefined} />
		{isSilent(why) && why.isBare && !why.reasons.length && isRead && <p className="cw-silence">Nobody wrote down why this was done.</p>}
	</div>;
}

const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();

/** Everything the author wrote, for whoever wants more than the words quoted above. It is folded away when some of them were, and left out when those were all. */
export function AuthorsWords({ change, why }: { change: RepoChange; why: WhyChange }) {
	const words = authorsWords(change.body);
	const whole = squeezed(words);
	const quoted = [...whatWasSaid(why).flatMap(({ quotes }) => quotes), ...why.turnedDown].map(({ text }) => squeezed(text)).filter((text) => whole.includes(text));
	// "Fixes #12" says nothing once the issue itself is on the page.
	if (!saysMore(quoted.reduce((left, text) => left.replace(text, ""), whole))) return null;
	return <details className="cw-words" open={!quoted.length}><summary><h3>Everything the author wrote</h3></summary><p className="cb-author-words">{words}</p></details>;
}
