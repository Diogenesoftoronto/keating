import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
	authorsWords, FORGES, isForge, isTold, targetOf, whatWasSaid, whyReview,
	type IndexedFile, type LocatedRepo, type RepoChange, type SaidOptions, type StoryQuote, type StorySource, type WhyChange,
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

/** Where some words stand, as a link to them is called. A title is worth showing only when it is not the one above the words. */
function sourceName({ kind, id, title }: StorySource): string {
	const name = id.slice(id.indexOf(":") + 1);
	return kind === "commit" ? `commit ${name.slice(0, 7)}` : kind === "pull" ? /^\d+$/.test(name) ? `#${name}` : name.slice(0, 7) : title;
}

/** What people wrote about why a change was made, each under a name that says where it stands. A guess is marked as one. `known` is the source whose writer and date stand right above. */
function Voices({ change, options, known, heading: Heading = "h5" }: { change: WhyChange; options?: SaidOptions; known?: string; heading?: "h3" | "h5" }) {
	const { now } = useDesk();
	const { sources, turnedDown, reasons } = change;
	const words = (quote: StoryQuote, source: StorySource) => <WrittenWords key={quote.text} text={quote.text} title={sourceName(source)} url={source.url}
		date={source.id === known ? null : source.date} by={source.id === known ? undefined : source.by ?? undefined} now={now} />;
	const guess = reasons.find(({ basis }) => basis === "inferred");
	return <>
		{whatWasSaid(change, options).map(({ label, quotes, source }) => <div key={source.id} className="cw-said"><Heading>{label}</Heading>{quotes.map((quote) => words(quote, source))}</div>)}
		{turnedDown.length > 0 && <div className="cw-said"><Heading>What was turned down</Heading>{turnedDown.map((quote) => { const source = sources.find(({ id }) => id === quote.source); return source && words(quote, source); })}</div>}
		{guess && <p className="cw-guess"><CodeProse text={guess.text} /> <em className="cs-guess" title="Nobody wrote down a reason. This is what the change itself suggests.">Keating’s guess</em></p>}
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
		const around = ["li", "section", ".cw"].flatMap((name) => place.current?.closest<HTMLElement>(name) ?? []);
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
	if (!found) return <Ask quiet work={() => history.readDiscussion(commit)}>See what was said about it</Ask>;
	const talk = [found.pull, ...found.issues].filter((one) => one !== null);
	if (!talk.length) return <p className="cb-faint">No pull request or issue is linked to it.</p>;
	return <p className="cw-links">{talk.map(({ kind, number, url, comments }) => <a key={url} href={url} target="_blank" rel="noreferrer">{kind === "pull" ? "Pull request" : "Issue"} #{number}{comments > 0 && `, ${plural(comments, "comment")}`}<KeatingGlyph name="ext" size={11} label="Opens in a new tab" /></a>)}</p>;
}

/** One change, who made it and when, and why, as far as anyone wrote it down. */
function Change({ history, change, lines }: { history: CodeHistory; change: WhyChange; lines?: readonly Lines[] }) {
	const { review, now } = useDesk();
	const { commit, title, also } = change;
	return <li>
		<p className="cw-title">{review ? <button type="button" className="cb-link" title="Walk through this change" onClick={() => review({ commit: commit.sha })}><CodeSpans text={title} /></button> : <CodeSpans text={title} />}</p>
		<p className="cb-faint">{commit.author}, <time dateTime={commit.date} title={new Date(commit.date).toLocaleDateString()}>{ago(commit.date, now)}</time>{lines && `, ${spans(lines)}`}</p>
		<Voices change={change} known={`commit:${commit.sha}`} />
		{also.length > 0 && <p className="cb-faint">The same request led to {plural(also.length, "other change")} to this file.</p>}
		{!isTold(change) && <p className="cw-silence">{history.discussion(commit.sha) ? "Nobody wrote down why, in the commit or in the discussion." : "The commit does not say why."}</p>}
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
	return <section><h4>Why {name} {isMany ? "are" : "is"} here</h4>
		{changes.length > 0 && <ol className="cw-changes">{changes.map(({ change, lines, began }) => <Change key={change.commit.sha} history={history} change={change} lines={changes.length > 1 && !began ? lines : undefined} />)}</ol>}
		{older.length > 0 && <><p className="cb-faint">{changes.length ? "The rest is older than the changes that were read." : "It is older than the changes that were read."}</p><Ask quiet work={async (signal) => { await history.readOlder(path); await read(signal); }}>Look further back</Ask></>}
		{!changes.length && !older.length && <p className="cb-faint">{unsure.length ? "Keating could not tell which change wrote it." : "There is nothing in it that one change could be told by."}</p>}
	</section>;
}

/** Why the file is here, and why it changed since. */
function FilePart({ history, path }: { history: CodeHistory; path: string }) {
	const { review, now } = useDesk();
	const [isOpen, setOpen] = useState(false);
	const known = history.file(path);
	if (!known) return <Ask work={() => history.readFile(path)}>Why is this file here?</Ask>;
	const { first, since, unread, unasked } = known;
	const told = since.filter(isTold);
	const silent = since.filter((change) => !isTold(change));
	return <>
		<section><h4>Why this file is here</h4>
			{first ? <ol className="cw-changes"><Change history={history} change={first} /></ol> : <Ask quiet work={() => history.readFirst(path)}>Find the change it came with</Ask>}
			{first && !since.length && !unread && <p className="cb-faint">It has not changed since.</p>}
		</section>
		{since.length > 0 && <section><h4>Why it changed since <span>{unread ? `latest ${since.length}` : since.length}</span></h4>
			{told.length > 0 ? <ol className="cw-changes">{(isOpen ? told : told.slice(0, SHOWN)).map((change) => <Change key={change.commit.sha} history={history} change={change} />)}</ol>
				: <p className="cw-silence">None of these changes says why it was made.</p>}
			{!isOpen && told.length > SHOWN && <div className="cw-ask"><button type="button" className="cb-link" onClick={() => setOpen(true)}>Show {told.length - SHOWN} more with a reason</button></div>}
			{unasked > 0 && <Ask quiet work={() => history.readRequests(path)}>Look for what was asked for behind older changes</Ask>}
			{silent.length > 0 && <details className="cb-more"><summary>{plural(silent.length, "change")} without a reason</summary><ul className="cb-links">{silent.map(({ commit, title }) => <li key={commit.sha}>
				<button type="button" disabled={!review} onClick={() => review?.({ commit: commit.sha })}><span><CodeSpans text={title} /></span><small>{ago(commit.date, now)}</small></button></li>)}</ul></details>}
			{unread > 0 && <Ask quiet work={() => history.readOlder(path)}>Read the changes before those</Ask>}
		</section>}
	</>;
}

/** Why a file, and the lines in focus, are the way they are, in the words of the people who made them. Nothing at all where nobody could say. */
export function WhyNote({ file, lines }: { file: IndexedFile; lines?: Lines }) {
	const { repo } = useDesk();
	const history = useHistory(repo);
	if (!history?.isRecalled()) return null;
	const isUnread = !history.file(file.path);
	return <div className="cw">
		{isUnread && <div className="cw-lead"><h4>Why it is this way</h4><p>What people wrote when they made this and changed it. Looking it up takes one of the 60 questions {history.forge} answers in an hour.</p></div>}
		{lines && <LinesPart key={`${lines.startLine}-${lines.endLine}`} history={history} file={file} lines={lines} />}
		<FilePart history={history} path={file.path} />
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
		{!isTold(why) && !why.reasons.length && isRead && <p className="cw-silence">Nobody wrote down why this was done.</p>}
	</div>;
}

/** Everything the author wrote, for whoever wants more than the words quoted above; empty when those were all of it. */
export function restOfWords(change: RepoChange, { problem, reasons }: WhyChange): string {
	const words = authorsWords(change.body);
	const same = (text: string) => text.replace(/\s+/g, " ") === words.replace(/\s+/g, " ");
	return [problem, ...reasons.flatMap(({ quotes }) => quotes)].some((quote) => quote && same(quote.text)) ? "" : words;
}
