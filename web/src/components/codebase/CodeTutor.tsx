import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Loading, Segmented } from "../../design-system/kit";
import { KeatingGlyph } from "../../design-system/glyphs";
import { useKeatingAgent } from "../../hooks/useKeatingAgent";
import type { AgentDocument } from "../../hooks/agent/system-prompt";
import { changeName } from "../../../../shared/codebase/index.js";
import { repositoryKey, repositoryName, sourceUrl } from "../../keating/codebase/address";
import { historyOf } from "../../keating/codebase/history";
import { placeNow } from "../../keating/codebase/moved";
import type { CodeLocation } from "../../keating/codebase/navigate";
import { composeRound } from "../../keating/codebase/practice";
import { filmFromHref, linkCodeReferences, locationFromHref, locationLabel, pastFromHref } from "../../keating/codebase/references";
import { arriveAt, earlierCommit } from "../../keating/codebase/stays";
import { splitSource } from "../../keating/codebase/text";
import { TUTOR_KEEPS, tutorPrompt, tutorTools, type TutorHost, type TutorStance } from "../../keating/codebase/tutor";
import { createPassageQuote, REVEAL_QUOTE_SOURCE_EVENT, serializeQuotedTurn, type PassageQuote, type RevealQuoteSourceDetail } from "../../keating/passage-quote";
import { addDraftQuote } from "../../keating/passage-quote-draft";
import type { StarterPrompt } from "../../keating/starter-prompts";
import { AssistantChatPanel } from "../AssistantChatPanel";
import { ChatsAbout } from "../ChatsAbout";
import type { ReaderPanel } from "../documents/ReaderReply";
import { TutorAccessPrompt, useTutorAccess } from "../documents/tutor-access";
import type { AskPanelProps } from "./AskPanel";
import { useDesk, type AskRequest, type CodebaseDesk } from "./desk";
import "../../pages/chat/chat-surface.css";

type Conversation = Omit<AskPanelProps, "open" | "close" | "sheet"> & { head: HTMLElement | null };
type Turn = Parameters<NonNullable<ReaderPanel["footer"]>>[0];

const STANCE = "keating:codebase-stance";
/** Marks quotes whose source is lines of code, so opening one goes back to them. */
const SOURCE = "code:";
const LABEL_LENGTH = 80;

function savedStance(): TutorStance {
	try { return localStorage.getItem(STANCE) === "answer" ? "answer" : "guide"; } catch { return "guide"; }
}

/** The lines as a quote in the composer. The tutor reads the exact text itself; the quote says which lines are meant. */
async function quoteOf(desk: CodebaseDesk, lines: CodeLocation): Promise<PassageQuote | undefined> {
	const text = await desk.texts.read(lines.path).catch(() => "");
	const label = locationLabel(lines);
	return createPassageQuote({
		source: { kind: "document", id: `${SOURCE}${label}`.slice(0, 200), label: label.length > LABEL_LENGTH ? `…${label.slice(1 - LABEL_LENGTH)}` : label },
		exact: splitSource(text).slice(lines.startLine - 1, lines.endLine).join("\n") || label,
	})?.quote;
}

/** Carries a request from the page into the conversation once it can take one. `taken` is the count of the last one that went in. */
function Requests({ turn, request, count, taken }: { turn: Turn; request?: AskRequest; count: number; taken: RefObject<number> }) {
	const desk = useDesk();
	const [full, setFull] = useState(false);
	const { session, busy, send } = turn;
	useEffect(() => {
		if (!session || busy || !request || taken.current === count) return;
		taken.current = count;
		setFull(false);
		void (async () => {
			const quote = request.lines && await quoteOf(desk, request.lines);
			if (request.text) await send(quote ? serializeQuotedTurn({ quotes: [quote], question: request.text }) : request.text);
			else if (quote) setFull(addDraftQuote(session, quote) === "full");
			if (!request.text) document.querySelector<HTMLElement>(".cb-ask textarea, .cb-ask [contenteditable=true]")?.focus();
		})();
	}, [session, busy, request, count, desk, send]);
	return full ? <p role="alert" className="cb-faint">Take a quote out before adding another.</p> : null;
}

function starters(desk: CodebaseDesk, change: Conversation["change"], view: Conversation["view"]): StarterPrompt[] {
	const domain = "codebase";
	if (change) return [
		{ label: "Start here", text: "What did this change do, in plain words?", detail: "then the lines that show it", domain },
		{ label: "Diagnose", text: "What could this change break?", detail: "from what depends on it", domain },
		{ label: "Predict", text: "Ask me what I expect it to do first", detail: "you guess, then compare", domain },
		{ label: "Assess", text: "Test me on this change", detail: "questions settled by the code", domain },
	];
	if (view === "overview" && desk.readStory) return [
		{ label: "Start here", text: "Why does this project exist, and who makes it?", detail: "in the words of its makers", domain },
		{ label: "Learn", text: "Which decisions shaped this code, and what problems were behind them?", detail: "with who said so, and when", domain },
		{ label: "Diagnose", text: "What are they working on now, and why?", detail: "from the latest changes", domain },
		...(desk.questions.questions.some(({ kind }) => kind === "why") ? [{ label: "Assess" as const, text: "Test me on why this code is the way it is", detail: "questions settled by the record", domain }] : []),
	];
	const { index } = desk.navigator;
	const entry = index.files[index.entryPoints[0]?.file ?? -1];
	if (view === "films" && desk.keepFilm) return [
		{ label: "Learn", text: `Make me a short film of the main path through this code${entry ? `, starting from \`${entry.path}\`` : ""}`, detail: "about a minute, with the code on screen", domain },
		{ label: "Diagnose", text: "Make me a short film of the part that is hardest to change, and say why", detail: "what depends on it, line by line", domain },
		{ label: "Plan", text: "What should I watch, and what should I read instead?", detail: "for what you want to do here", domain },
		{ label: "Assess", text: "Test me on what I have seen so far", detail: "questions settled by the code", domain },
	];
	return [
		{ label: "Start here", text: "What is this project, and how is it put together?", detail: "the shape first, then the files", domain },
		{ label: "Plan", text: entry ? `Follow what happens when \`${entry.path}\` runs` : "Follow the main path through this code", detail: "one step at a time", domain },
		{ label: "Diagnose", text: "Where would I add a feature, and what would it touch?", detail: "you say which feature", domain },
		{ label: "Assess", text: "Test me on what I have read so far", detail: "questions settled by the code", domain },
	];
}

function Tutor({ access, conversation, taken }: { access: string; conversation: Conversation; taken: RefObject<number> }) {
	const desk = useDesk();
	const { change, request, count, chat } = conversation;
	const [stance, setStance] = useState(savedStance);
	const latest = useRef({ desk, conversation });
	latest.current = { desk, conversation };
	const { repo } = desk;
	const about = `codebase:${repositoryKey(repo)}${change ? `#${change.change.number ?? change.change.to}` : ""}`;
	const [stays] = useState(() => arriveAt(about, repo.sha, Date.now()));
	const host = useMemo((): TutorHost => ({
		hasMovedOn: stays.length > 1, navigator: desk.navigator, tour: desk.tour, taught: desk.taught, questions: desk.questions, texts: desk.texts, change, history: historyOf(desk.repo),
		...(desk.readStory ? { story: () => latest.current.desk.readStory!() } : {}),
		progress: () => latest.current.desk.progress,
		sight: () => ({ view: latest.current.conversation.view, ...latest.current.conversation.sight, picked: latest.current.conversation.looking, inside: latest.current.desk.inside?.current }),
		show: (location) => latest.current.desk.open(location),
		practise(about) {
			const { questions, progress, practise } = latest.current.desk;
			const round = composeRound(questions, progress, { ...about, now: Date.now() });
			if (round.length) practise({ ...about, only: round.map((question) => question.id) });
			return round.map((question) => question.question.prompt);
		},
		...(desk.keepFilm ? { keepFilm: (film) => latest.current.desk.keepFilm!(film) } : {}),
	}), [desk.repo, desk.navigator, desk.tour, desk.taught, desk.questions, desk.texts, desk.readStory === undefined, desk.keepFilm === undefined, change]);
	const name = [repositoryName(repo), change && changeName(repo.kind, change.change)].filter(Boolean).join(", ");
	const document = useMemo((): AgentDocument => ({
		id: about, home: { name, page: window.location.pathname }, chat, intent: stance, keyProvider: access === "account" ? undefined : access,
		prompt: () => tutorPrompt(host, stance), source: { tools: () => tutorTools(host), keeps: TUTOR_KEEPS },
	}), [about, name, chat, stance, access, host]);
	const agent = useKeatingAgent({ document });
	const prompts = useMemo(() => starters(desk, change, conversation.view), [desk.navigator, change, conversation.view]);

	useEffect(() => {
		const reveal = (event: Event) => {
			const { kind, id, exact } = (event as CustomEvent<RevealQuoteSourceDetail>).detail;
			const found = kind === "document" && id.startsWith(SOURCE) ? /^(.+):(\d+)(?:-(\d+))?$/.exec(id.slice(SOURCE.length)) : null;
			if (!found) return;
			// The quote can be from before an update, so its own words say where it is now.
			const lines = { path: found[1]!, startLine: Number(found[2]), endLine: Number(found[3] ?? found[2]) };
			if (exact === locationLabel(lines)) latest.current.desk.open(lines);
			else void placeNow(latest.current.desk.texts, { ...lines, code: exact }).then((place) => latest.current.desk.open(place));
		};
		window.addEventListener(REVEAL_QUOTE_SOURCE_EVENT, reveal);
		return () => window.removeEventListener(REVEAL_QUOTE_SOURCE_EVENT, reveal);
	}, []);

	const cite: ReaderPanel["cite"] = {
		link: (markdown, writtenAt) => linkCodeReferences(markdown, desk.navigator, desk.filmTitle, earlierCommit(stays, writtenAt)),
		render(href: string, children: ReactNode) {
			const film = filmFromHref(href);
			if (film && desk.watch) return <button type="button" className="cb-cite" onClick={() => desk.watch!(film)}><KeatingGlyph name="play" size={11} label="Film:" /> {children}</button>;
			const past = pastFromHref(href);
			if (past) {
				const said = `This was written about commit ${past.sha.slice(0, 7)}. The code has moved on since.`;
				const address = sourceUrl({ ...repo, sha: past.sha }, past);
				return address ? <a className="cb-cite" href={address} target="_blank" rel="noreferrer" title={`${said} This opens the lines as they were then.`}><KeatingGlyph name="clock" size={11} label="As it was then:" /> {children}</a> : <span title={said}>{children}</span>;
			}
			const location = locationFromHref(href);
			if (location === "missing") return <span className="cb-cite-missing" title="Keating pointed at lines that are not in this commit. Check this claim yourself."><KeatingGlyph name="alert" size={12} label="Not in this commit:" />{children}</span>;
			return location && <button type="button" className="cb-cite" onClick={() => desk.open(location)}>{children}</button>;
		},
	};
	return <>
		<AssistantChatPanel ref={agent.chatPanelRef} className="chat-page-panel" initialPrompts={prompts} teachingAdjustment={agent.teachingAdjustment}
			emptyStateTitle={change ? "What do you want to know about this change?" : "What do you want to understand here?"} emptyStateDescription="Keating reads the code before it answers, and links every claim to the lines behind it."
			reader={{ cite, footer: (turn) => <Requests turn={turn} request={request} count={count} taken={taken} /> }} />
		<div className="cb-stance"><Segmented size="sm" label="How Keating answers" value={stance} onChange={(next) => { setStance(next); try { localStorage.setItem(STANCE, next); } catch { /* It lasts for this visit. */ } }}
			options={[{ value: "guide", label: "Guide me" }, { value: "answer", label: "Just answer" }]} /><span>{stance === "guide" ? "Answers, then asks you to use it" : "Answers with the lines, no questions"}</span></div>
		<ChatsAbout agent={agent} about={about} label={change ? "this change" : "this repository"} place={conversation.head} onChat={conversation.onChat} />
		{agent.dialogs}
	</>;
}

/** The conversation about this repository. It keeps its own saved chat, apart from the main one. */
export default function CodeTutor(conversation: Conversation) {
	const { repo } = useDesk();
	const [access, grant] = useTutorAccess();
	// An update or another sign-in begins the conversation anew. What was sent before is not sent again.
	const taken = useRef(0);
	if (access === undefined) return <Loading label="Opening the conversation" />;
	if (!access) return <TutorAccessPrompt title="Read freely. Sign in to talk it through." request={conversation.request} grant={grant}>
		The course, the map, the files and practice are open to everyone. Asking your own questions needs an account or your own model key.
	</TutorAccessPrompt>;
	return <Tutor key={`${access}:${repo.sha}`} access={access} conversation={conversation} taken={taken} />;
}
