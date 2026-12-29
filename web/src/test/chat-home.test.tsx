import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionCard } from "../components/SessionCard";
import { buildSessionSnapshotRecord } from "../hooks/agent/session-snapshot";
import { latestRestorableSessionId } from "../hooks/agent/session-restore";
import { buildForkSession } from "../hooks/session-metadata";
import { codebaseSearch } from "../keating/codebase/address";
import { chatPage } from "../keating/chat-home";
import { paperSearch } from "../keating/papers/address";
import type { SessionData, SessionMetadata } from "../types/session";

const MODEL = { id: "a-model", provider: "openai", api: "openai-responses" } as SessionData["model"];
const HOME = { name: "someone/jotter", page: "/code/someone/jotter" };
const CHAT: SessionData = { id: "one", documentId: "codebase:someone/jotter", home: HOME, title: "Where notes are kept", model: MODEL, thinkingLevel: "medium", createdAt: "2026-12-01T10:00:00.000Z", lastModified: "2026-12-01T10:05:00.000Z",
	messages: [{ role: "user", content: "Where are notes kept?", timestamp: 1 }] as SessionData["messages"] };
const metadata = (over: Partial<SessionMetadata>) => ({ id: "one", title: "A chat", lastModified: "2026-12-01T10:05:00.000Z", createdAt: "2026-12-01T10:00:00.000Z", messageCount: 2, thinkingLevel: "medium", preview: "", ...over }) as SessionMetadata;

describe("a chat about a repository or a paper", () => {
	test("has a page of its own, and opens there", () => {
		expect(chatPage(CHAT)).toBe("/code/someone/jotter?chat=one");
		expect(chatPage({ id: "two words", home: { name: "A paper", page: "/papers/arxiv/2201.11903" } })).toBe("/papers/arxiv/2201.11903?chat=two+words");
		expect(chatPage({ id: "x", home: { name: "Keating's paper", page: "/paper/read" } })).toBe("/paper/read?chat=x");
		expect(chatPage({ id: "x" })).toBeUndefined();
	});

	test("cannot send anyone elsewhere, whatever an imported file says", () => {
		for (const page of ["https://elsewhere.example/code/x", "//elsewhere.example/code/x", "/\\elsewhere.example/code/x", "javascript:alert(1)", "/chat", "/code/", "/code/../settings", "/code/%2e%2e/account", "/papersx/y", "", "http://["])
			expect([page, chatPage({ id: "x", home: { name: "A name", page } })]).toEqual([page, undefined]);
		expect(chatPage({ id: "x", home: { name: "A name", page: 5 as never } })).toBeUndefined();
		expect(chatPage({ id: "x", home: null as never })).toBeUndefined();
	});

	test("says in the list what it is about", () => {
		const card = (chat: SessionMetadata) => renderToStaticMarkup(<SessionCard session={chat} onLoad={() => undefined} onFork={() => undefined} onRename={() => undefined} onDelete={() => undefined} />);
		expect(card(metadata({ documentId: CHAT.documentId, home: HOME }))).toContain('aria-label="Open session A chat, about someone/jotter"');
		expect(card(metadata({ home: { name: "elsewhere", page: "https://elsewhere.example" } }))).not.toContain("elsewhere");
	});

	test("stays about the same thing when it is saved again, or forked", () => {
		const saved = buildSessionSnapshotRecord({ sessionId: "one", createdAt: CHAT.createdAt, now: "2026-12-02T10:00:00.000Z", model: MODEL, thinkingLevel: "medium", messages: CHAT.messages, existing: CHAT, ancestry: undefined });
		const first = buildSessionSnapshotRecord({ sessionId: "one", documentId: CHAT.documentId, home: HOME, createdAt: CHAT.createdAt, now: CHAT.createdAt, model: MODEL, thinkingLevel: "medium", messages: CHAT.messages, existing: null, ancestry: undefined });
		const forked = buildForkSession(CHAT, [], undefined, "2026-12-02T10:00:00.000Z", "two");
		for (const { data, metadata } of [saved, first, forked]) for (const copy of [data, metadata]) expect([copy.documentId, copy.home]).toEqual([CHAT.documentId, HOME]);
		const plain = buildForkSession({ ...CHAT, documentId: undefined, home: undefined }, [], undefined, "2026-12-02T10:00:00.000Z", "three");
		expect("home" in plain.data || "documentId" in plain.metadata).toBe(false);
	});

	test("is reopened when it is asked for, and otherwise the latest about the same thing", () => {
		const about = CHAT.documentId;
		const chats = [metadata({ id: "old", documentId: about, lastModified: "2026-12-01T00:00:00.000Z" }), metadata({ id: "new", documentId: about, lastModified: "2026-12-03T00:00:00.000Z" }), metadata({ id: "other", documentId: "codebase:someone/else" }), metadata({ id: "main", lastModified: "2026-12-04T00:00:00.000Z" }), metadata({ id: "hidden", documentId: about, hiddenAlternative: true })];
		expect(latestRestorableSessionId(chats, about)).toBe("new");
		expect(latestRestorableSessionId(chats, about, "old")).toBe("old");
		for (const wanted of ["other", "main", "hidden", "gone"]) expect(latestRestorableSessionId(chats, about, wanted)).toBe("new");
		expect(latestRestorableSessionId(chats)).toBe("main");
	});

	test("is named in the address of both kinds of page", () => {
		expect(codebaseSearch.parse({ view: "map", chat: "one" })).toEqual({ view: "map", chat: "one" });
		expect(paperSearch.parse({ chat: "one" })).toEqual({ chat: "one" });
		expect(codebaseSearch.parse({ chat: 7 })).toEqual({});
	});
});
