import { expect, test } from "bun:test";
import { appendDocumentPrompt } from "../hooks/agent/system-prompt";
import { latestRestorableSessionId } from "../hooks/agent/session-restore";
import type { SessionMetadata } from "../types/session";

test("only a reader gets page evidence and ask-first instructions", () => {
	expect(appendDocumentPrompt("base")).toBe("base");
	const result = appendDocumentPrompt("base", { id: "paper", pages: ["Title", "", "Results"] });
	expect(result).toContain("[p. 1] Title");
	expect(result).toContain("[p. 3] Results");
	expect(result).not.toContain("[p. 2]");
	expect(result).toContain("Cite only page numbers present");
	expect(result).toContain("Ask what they think first");
});

test("document restore isolates both the ordinary chat and other papers", () => {
	const rows = ["paper", undefined, "paper", "other", "paper"].map((documentId, i) =>
		({ id: String(i), lastModified: String(i), documentId, hiddenAlternative: i === 4 }) as SessionMetadata);
	expect(latestRestorableSessionId(rows)).toBe("1");
	expect(latestRestorableSessionId(rows, "paper")).toBe("2");
	expect(latestRestorableSessionId(rows, "new")).toBeNull();
});

test("reading intent, help and escape routes override guessing", () => {
	const paper = { id: "reader", pages: ["one"] };
	const direct = appendDocumentPrompt("", { ...paper, intent: "use" });
	expect(direct).toContain("Answer directly with page citations");
	expect(direct).not.toContain("Ask what they think first");
	const learn = appendDocumentPrompt("", { ...paper, intent: "learn" });
	expect(learn).toContain("two missed guesses");
	for (const rule of ["free text", "Just tell me", "first explain the quoted passage", "Cite only page numbers present"]) {
		expect(learn).toContain(rule);
		expect(direct).toContain(rule);
	}
});

import { buildSessionSnapshotRecord } from "../hooks/agent/session-snapshot";
import { DEFAULT_MODEL } from "../hooks/keating-stream";

test("snapshots keep the document on both indexes, including after a title change", () => {
	const base = { sessionId: "s", createdAt: "start", now: "now", model: DEFAULT_MODEL, thinkingLevel: "medium" as const,
		messages: [], existing: null, ancestry: undefined };
	const fresh = buildSessionSnapshotRecord({ ...base, documentId: "paper" });
	expect(fresh.data.documentId).toBe("paper");
	expect(fresh.metadata.documentId).toBe("paper");
	const next = buildSessionSnapshotRecord({ ...base, existing: { ...fresh.data, title: "My notes" } });
	expect(next.metadata.documentId).toBe("paper");
	expect(next.data.documentId).toBe("paper");
	expect(buildSessionSnapshotRecord(base).metadata).not.toHaveProperty("documentId");
});

import { rememberTabSession, tabSessionId } from "../hooks/agent/session-restore";

test("visiting the reader cannot replace the chat restored on reload", () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
	const values = new Map<string, string>();
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
		getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value),
	} });
	try {
		rememberTabSession("chat");
		rememberTabSession("reading", "paper");
		expect(tabSessionId()).toBe("chat");
	} finally {
		if (original) Object.defineProperty(globalThis, "sessionStorage", original);
		else Reflect.deleteProperty(globalThis, "sessionStorage");
	}
});
