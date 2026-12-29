import { useEffect, useMemo, useRef, useState } from "react";
import type { PaperQuestion } from "../../../../shared/papers/index.js";
import { Segmented } from "../../design-system/kit";
import type { AgentDocument } from "../../hooks/agent/system-prompt";
import { useKeatingAgent } from "../../hooks/useKeatingAgent";
import { withMark, type PaperProgress } from "../../keating/papers/progress";
import { questionIn, sectionOfQuote } from "../../keating/papers/reading";
import { conversationOf, PAPER_KEEPS, paperPrompt, paperTools, type PaperSight, type PaperTutorHost } from "../../keating/papers/tutor";
import { parseQuotedTurn, passageQuoteDisplayText, serializeQuotedTurn } from "../../keating/passage-quote";
import { addDraftQuote } from "../../keating/passage-quote-draft";
import { playCue } from "../../keating/sound/cue";
import type { StarterPrompt } from "../../keating/starter-prompts";
import { AssistantChatPanel } from "../AssistantChatPanel";
import { ChatsAbout } from "../ChatsAbout";
import { pageCitations, type ReaderPanel } from "../documents/ReaderReply";
import { usePaperDesk, type PaperDesk, type PaperRequest } from "./desk";
import "../../pages/chat/chat-surface.css";

type Turn = Parameters<NonNullable<ReaderPanel["footer"]>>[0];
const HINT = "Give me a hint";
const TELL = "Just tell me";

export interface PaperTutorProps {
	/** "account", or the provider whose key is used. */
	access: string;
	request?: PaperRequest;
	/** Goes up with every request, so asking the same thing twice asks twice. */
	count: number;
	sight: PaperSight;
	pose(question: PaperQuestion): void;
	onProvider(name: string): void;
	keepReading(): void;
	chat?: string;
	onChat(id: string | undefined): void;
	/** The head of the pane, where the menu of chats goes. */
	head: HTMLElement | null;
}

function starters({ paper }: PaperDesk): StarterPrompt[] {
	const domain = "paper";
	return [
		{ label: "Start here", text: "What do I need to know first?", detail: "three questions, then we begin", domain },
		{ label: "Predict", text: "Guess the main claim from the title", detail: "Keating holds the answer until you have read it", domain },
		{ label: "Plan", text: `Give me a route through ${paper.pages.length} pages`, detail: "what to read closely, what to skim", domain },
		{ label: "Rebuild", text: "Hide the main result until I've guessed it", detail: "you sketch it, then compare", domain },
	];
}

/** Carries requests from the page into the conversation, and what came of it back into the record. */
function Exchange({ turn, request, count, sight, switchModel, keepReading }: { turn: Turn; request?: PaperRequest; count: number; sight: PaperSight; switchModel(): void; keepReading(): void }) {
	const { paper, progress, change } = usePaperDesk();
	const { session, busy, failed, reply, draft, send, retry } = turn;
	const taken = useRef(0);
	const [full, setFull] = useState(false);
	const [checking, setChecking] = useState<{ text: string; section: string }>();
	/** The section on screen when the question was sent. They may have read on since. */
	const asked = useRef<number | undefined>(undefined);
	const [telling, setTelling] = useState<string>();
	const question = questionIn(reply);

	useEffect(() => {
		if (!session || busy || !request || taken.current === count) return;
		taken.current = count;
		setFull(false);
		const { text, quote, check } = request;
		if (text) {
			const whole = quote ? serializeQuotedTurn({ quotes: [quote], question: text }) : text;
			setChecking(check ? { text: whole, section: check } : undefined);
			void send(whole);
			return;
		}
		if (quote) setFull(addDraftQuote(session, quote) === "full");
		document.querySelector<HTMLElement>(".pp-aside textarea, .pp-aside [contenteditable=true]")?.focus();
	}, [session, busy, request, count, send]);

	useEffect(() => {
		if (!session) return;
		if (busy) { asked.current ??= sight.section; return; }
		if (failed || !reply) return;
		const quote = parseQuotedTurn(draft)?.quotes[0];
		const quoted = quote && sectionOfQuote(paper.key, quote, paper.pages, paper.sections);
		const about = quoted !== undefined ? paper.sections[quoted]!.id : checking?.section ?? (draft === HINT || draft === TELL ? progress.open?.section : undefined) ?? paper.sections[asked.current ?? sight.section]?.id;
		asked.current = undefined;
		change((current: PaperProgress) => {
			let next = current;
			if (about && question !== (current.open?.question ?? "")) next = { ...next, open: question ? { question, section: about } : undefined };
			if (telling && draft === TELL) next = withMark(next, telling, "told");
			if (checking && draft === checking.text) next = withMark(next, checking.section, "checked");
			return next;
		});
		if (telling && draft === TELL) setTelling(undefined);
		if (checking && draft === checking.text) { setChecking(undefined); playCue("reader.section.complete"); }
	}, [session, busy, failed, reply, draft]);

	if (busy) return null;
	if (failed) return <section className="pp-recovery" role="alert">
		<strong>Keating couldn't reply. Your draft is still here.</strong>
		<p>{passageQuoteDisplayText(draft)}</p>
		<div className="pp-actions"><button type="button" onClick={() => void (retry ? retry() : send(draft))}>Retry</button><button type="button" onClick={switchModel}>Switch model</button><button type="button" onClick={keepReading}>Keep reading</button></div>
	</section>;
	return <>
		{full && <p role="alert" className="pp-faint">Remove a quote before adding another.</p>}
		{question && <div className="pp-chips">
			<button type="button" onClick={() => void send(HINT)}>{HINT}</button>
			<button type="button" onClick={() => { setTelling(progress.open?.section ?? paper.sections[sight.section]?.id); void send(TELL); }}>{TELL}</button>
		</div>}
	</>;
}

/** The conversation about this paper. It keeps its own saved chat, apart from the main one. */
export default function PaperTutor({ access, request, count, sight, pose, onProvider, keepReading, chat, onChat, head }: PaperTutorProps) {
	const desk = usePaperDesk();
	const { paper, progress, change, goTo } = desk;
	const { intent } = progress;
	const latest = useRef({ desk, sight, pose });
	latest.current = { desk, sight, pose };
	const host = useMemo((): PaperTutorHost => ({
		paper, progress: () => latest.current.desk.progress, sight: () => latest.current.sight,
		show: (page, quote) => latest.current.desk.goTo({ page, quote }), pose: (question) => latest.current.pose(question),
	}), [paper]);
	const about = conversationOf(paper.key);
	const document = useMemo((): AgentDocument => ({
		id: about, home: { name: paper.meta.title, page: window.location.pathname }, chat, intent, keyProvider: access === "account" ? undefined : access,
		prompt: () => paperPrompt(host, intent), source: { tools: () => paperTools(host), keeps: PAPER_KEEPS },
	}), [about, paper.meta.title, chat, intent, access, host]);
	const agent = useKeatingAgent({ document });
	const provider = agent.activeModel?.provider;
	useEffect(() => { if (provider) onProvider(provider === "notorganic" ? "Not Organic" : provider); }, [provider, onProvider]);
	const prompts = useMemo(() => starters(desk), [paper]);
	return <>
		<AssistantChatPanel ref={agent.chatPanelRef} className="chat-page-panel" initialPrompts={prompts} teachingAdjustment={agent.teachingAdjustment}
			emptyStateTitle="What do you want to understand here?" emptyStateDescription="Ask in your own words, quote a passage, or pick a starting point."
			reader={{ cite: pageCitations(paper.pages.length, (page) => goTo({ page }, true)), footer: (turn) => <Exchange turn={turn} request={request} count={count} sight={sight} switchModel={agent.openModelSelector} keepReading={keepReading} /> }} />
		<div className="pp-stance"><Segmented size="sm" label="I'm reading this to" value={intent} onChange={(next) => change((current) => ({ ...current, intent: next }))}
			options={[{ value: "learn", label: "Learn it" }, { value: "use", label: "Use it" }]} /><span>{intent === "learn" ? "Keating asks first" : "Keating answers first, with pages"}</span></div>
		<ChatsAbout agent={agent} about={about} label="this paper" place={head} onChat={onChat} />
		{agent.dialogs}
	</>;
}
