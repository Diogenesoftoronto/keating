import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { IconButton, Menu } from "../design-system/kit";
import { sessions } from "../hooks/keating-storage";
import { sortSessionsByLastModified } from "../hooks/use-sessions";
import type { UseKeatingAgentReturn } from "../hooks/useKeatingAgent";
import { formatRelativeSessionDate } from "../lib/session-date";
import type { SessionMetadata } from "../types/session";

const SHOWN = 8;

export interface ChatsAboutProps {
	agent: Pick<UseKeatingAgentReturn, "activeSessionId" | "newSession" | "openSession">;
	/** What the chats are about: the id they are saved under. */
	about: string;
	/** What to call that in the menu, as in "this repository". */
	label: string;
	/** The head of the pane, which is on the page before the conversation has loaded. */
	place: HTMLElement | null;
	/** Told which saved chat the learner chose, or `undefined` for a new one. */
	onChat(id: string | undefined): void;
}

/** The learner's other chats about the same paper or repository: start a new one, or go on with one from before. */
export function ChatsAbout({ agent, about, label, place, onChat }: ChatsAboutProps) {
	const [chats, setChats] = useState<readonly SessionMetadata[]>([]);
	useEffect(() => {
		let gone = false;
		const read = () => void (sessions.getAllMetadata() as Promise<SessionMetadata[]>).then((all) => {
			if (!gone) setChats(sortSessionsByLastModified(all.filter((chat) => chat.documentId === about && !chat.hiddenAlternative)).slice(0, SHOWN));
		}).catch(() => undefined);
		read();
		window.addEventListener("keating:sessions-changed", read);
		return () => { gone = true; window.removeEventListener("keating:sessions-changed", read); };
	}, [about]);
	const current = agent.activeSessionId;
	return place && createPortal(<Menu className="chats-about" label={`Your chats about ${label}`} trigger={<IconButton size="sm" glyph="clock" label={`Your chats about ${label}`} />} items={[
		{ id: "new", label: "New chat", glyph: "plus", disabled: !chats.some(({ id }) => id === current), onSelect: () => { onChat(undefined); agent.newSession(); } },
		...(chats.length ? ["separator" as const] : []),
		...chats.map(({ id, title, lastModified }) => ({
			id, label: title, description: id === current ? "Open now" : formatRelativeSessionDate(lastModified, { today: "time" }), disabled: id === current,
			onSelect: () => { onChat(id); void agent.openSession(id).catch(console.error); },
		})),
	]} />, place);
}
