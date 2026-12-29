import type { SessionData, SessionMetadata } from "../types/session";

/**
 * Chats about a paper or a repository. Each stands on the page that shows the
 * paper or the code, with tools the ordinary chat does not have, so the list of
 * chats leads back to that page instead of opening them on their own.
 */

/** What such a chat is about. Every copy of the chat keeps it. */
export function chatSubject({ documentId, home }: Pick<SessionData, "documentId" | "home">): Pick<SessionData, "documentId" | "home"> {
	return { ...(documentId ? { documentId } : {}), ...(home ? { home } : {}) };
}

const HERE = "https://here.invalid";
const HOMES = /^\/(?:code\/.|papers\/.|paper\/read$)/;

/** The address that opens this chat beside what it is about. A chat can come from an imported file, so an address of any other kind is refused. */
export function chatPage({ id, home }: Pick<SessionMetadata, "id" | "home">): string | undefined {
	if (typeof home?.page !== "string") return undefined;
	let page: URL;
	try { page = new URL(home.page, HERE); } catch { return undefined; }
	return page.origin === HERE && HOMES.test(page.pathname) ? `${page.pathname}?${new URLSearchParams({ chat: id })}` : undefined;
}
