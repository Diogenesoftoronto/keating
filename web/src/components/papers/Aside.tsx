import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PaperQuestion } from "../../../../shared/papers/index.js";
import { Button, IconButton, Loading, Tabs } from "../../design-system/kit";
import { withPassage } from "../../keating/papers/progress";
import { pageOfSource } from "../../keating/papers/reading";
import type { PaperSight } from "../../keating/papers/tutor";
import { playCue } from "../../keating/sound/cue";
import { TutorAccessPrompt } from "../documents/tutor-access";
import { usePaperDesk, type PaperRequest } from "./desk";
import type { Picked } from "./Moves";

// The conversation brings the whole chat with it, so it loads when someone first asks.
const PaperTutor = lazy(() => import("./PaperTutor"));

export type AsideTab = "chat" | "notes" | "words";

export interface AsideProps {
	open: boolean;
	close(): void;
	tab: AsideTab;
	onTab(tab: AsideTab): void;
	access: string | undefined;
	grant(access: string): void;
	request?: PaperRequest;
	count: number;
	sight: PaperSight;
	/** A passage they want to put in their own words. */
	attempt?: Picked;
	settleAttempt(): void;
	pose(question: PaperQuestion): void;
	/** The saved chat to open first, and what is told when the learner turns to another. */
	chat?: string;
	onChat(id: string | undefined): void;
}

/** Keating, and what the learner wrote, beside the paper. */
export function Aside({ open, close, tab, onTab, access, grant, request, count, sight, attempt, settleAttempt, pose, chat, onChat }: AsideProps) {
	const { paper, progress, change, goTo } = usePaperDesk();
	const [started, setStarted] = useState(false);
	const [provider, setProvider] = useState("");
	const [answer, setAnswer] = useState("");
	const [notes, setNotes] = useState(progress.notes);
	const [head, setHead] = useState<HTMLElement | null>(null);
	const panel = useRef<HTMLElement>(null);
	useEffect(() => { if (open && tab === "chat" && access) setStarted(true); }, [open, tab, access]);
	useEffect(() => { setAnswer(""); if (attempt) panel.current?.querySelector<HTMLElement>("#pp-attempt")?.focus(); }, [attempt]);
	const said = progress.passages.filter((passage) => passage.kind === "explained" && passage.answer);
	const tabs: Array<{ id: AsideTab; label: string }> = [{ id: "chat", label: "Chat" }, { id: "notes", label: "Notes" }, ...(said.length ? [{ id: "words" as const, label: "In your words" }] : [])];
	const shown = tabs.some((entry) => entry.id === tab) ? tab : "notes";
	const reveal = (passage: (typeof progress.passages)[number]) => goTo({ page: pageOfSource(paper.key, passage.quote.source.id) ?? 1, quote: passage.quote.exact }, true);
	const keep = () => {
		if (!attempt || !answer.trim()) return;
		playCue("reader.passage.save");
		change((current) => withPassage(current, { quote: attempt.quote, section: paper.sections[attempt.section]!.id, kind: "explained", answer: answer.trim() }, Date.now()));
		settleAttempt();
	};
	const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !(event.target as HTMLElement).closest("[role=menu],dialog")) close(); };
	return <aside ref={panel} className="pp-aside" hidden={!open} aria-label="Keating" onKeyDown={onKeyDown}>
		<header><b>Keating</b>{access && <small>only you see this chat{provider || access !== "account" ? ` · via ${provider || access}` : ""}</small>}<span ref={setHead} hidden={shown !== "chat"} /><IconButton size="sm" label="Close Keating" glyph="x" onClick={close} /></header>
		<Tabs label="Beside the paper" items={tabs.map((entry) => ({ ...entry, id: `pp-${entry.id}` }))} value={`pp-${shown}`} onChange={(id) => onTab(id.slice(3) as AsideTab)} />
		<div className="pp-chat" role="tabpanel" id="pp-chat" aria-labelledby="pp-chat-tab" hidden={shown !== "chat"}>
			{access === undefined ? <Loading label="Opening the conversation" /> : !access ? <TutorAccessPrompt title="Read freely. Sign in to think it through with Keating." request={request} grant={grant}>
				The paper, your notes and the questions about it are open to everyone, and stay on this device. Talking with Keating needs an account or your own model key.
			</TutorAccessPrompt> : started && <Suspense fallback={<Loading label="Opening the conversation" />}><PaperTutor key={access} access={access} request={request} count={count} sight={sight} pose={pose} onProvider={setProvider} keepReading={close} chat={chat} onChat={onChat} head={head} /></Suspense>}
		</div>
		<div className="pp-notes" role="tabpanel" id="pp-notes" aria-labelledby="pp-notes-tab" hidden={shown !== "notes"}>
			{attempt && <form onSubmit={(event) => { event.preventDefault(); keep(); }}>
				<blockquote>{attempt.quote.exact}</blockquote>
				<label htmlFor="pp-attempt">Say it in my words</label>
				<textarea id="pp-attempt" rows={4} value={answer} onChange={(event) => setAnswer(event.currentTarget.value)} />
				<div className="pp-actions"><Button type="submit" size="sm" variant="primary" disabled={!answer.trim()}>Save explanation</Button><Button size="sm" variant="ghost" onClick={settleAttempt}>Not now</Button></div>
			</form>}
			<label htmlFor="pp-notebook">Notes on this device</label>
			<textarea id="pp-notebook" rows={7} value={notes} onChange={(event) => { const written = event.currentTarget.value; setNotes(written); change((current) => ({ ...current, notes: written, studiedAt: Date.now() }), true); }} />
			{progress.passages.length > 0 && <ul>{progress.passages.map((passage, index) => <li key={index} data-kind={passage.kind}>
				<button type="button" onClick={() => reveal(passage)}><small>{passage.quote.source.label}{passage.kind === "lost" ? " · lost here" : ""}</small>{passage.quote.exact}</button>
				{passage.answer && <p>{passage.answer}</p>}
				<IconButton size="sm" label="Remove this passage" glyph="trash" onClick={() => change((current) => ({ ...current, passages: current.passages.filter((other) => other !== passage) }))} />
			</li>)}</ul>}
		</div>
		{said.length > 0 && <div className="pp-notes" role="tabpanel" id="pp-words" aria-labelledby="pp-words-tab" hidden={shown !== "words"}>
			<ul>{said.map((passage, index) => <li key={index} data-kind="explained"><button type="button" onClick={() => reveal(passage)}><small>{passage.quote.source.label}</small>{passage.quote.exact}</button><p>{passage.answer}</p></li>)}</ul>
		</div>}
	</aside>;
}
