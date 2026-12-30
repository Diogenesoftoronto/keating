/** Delete means gone, and nothing else may disappear. */
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { UiDocument } from "@keating/learner-contracts";
import { keatingStorage, sessions } from "../hooks/keating-storage";
import { deleteSavedSession } from "../hooks/use-sessions";
import { getAppStorage } from "../keating/app-storage";
import { clearChatsDeletedElsewhere, finishDeletedChats } from "../keating/deleted-chats";
import { chatWasDeleted, readCheckpoint, readmitChats, writeCheckpoint } from "../keating/flue/persistence";
import { createIndexedDbWebMemoryStore } from "../keating/judgement/memory-admission";
import { __reloadLessonShelf } from "../keating/lesson-shelf";
import { dispatchSharedUiAction } from "../keating/openui/shared-actions";
import type { OpenUiPresentationRecord } from "../keating/storage";
import type { SessionData, SessionMetadata } from "../types/session";

const AT = "2026-12-01T00:00:00.000Z";
const originals = ["indexedDB", "IDBKeyRange", "window", "localStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
let small: Map<string, string>;
beforeEach(async () => {
	small = new Map();
	const localStorage = {
		get length() { return small.size; }, key: (index: number) => [...small.keys()][index] ?? null,
		getItem: (key: string) => small.get(key) ?? null, setItem: (key: string, value: string) => { small.set(key, value); }, removeItem: (key: string) => { small.delete(key); },
	};
	set("localStorage", localStorage);
	set("window", Object.assign(new EventTarget(), { localStorage, CustomEvent }));
	if (!(globalThis.indexedDB instanceof IDBFactory)) set("indexedDB", new IDBFactory());
	set("IDBKeyRange", IDBKeyRange);
	await readmitChats(["gone", "kept", "copy"]);
	__reloadLessonShelf();
});
afterEach(async () => {
	mock.restore();
	for (const id of await sessions.list()) await sessions.deleteSession(id);
	__reloadLessonShelf();
	for (const [name, original] of originals) if (name !== "indexedDB") original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name);
});

const secret = (id: string) => `Only ${id} may know this.`;
/** Everything one chat leaves on the device, besides the learner's own record. */
async function haveChat(id: string, more: Partial<SessionMetadata> = {}) {
	const words = secret(id);
	const data = { id, title: id, messages: [{ role: "user", content: words, timestamp: 1 }], createdAt: AT, lastModified: AT, ...more };
	await sessions.save(data as unknown as SessionData, data as unknown as SessionMetadata);
	await writeCheckpoint(id, { bytes: new TextEncoder().encode(words), savedAt: 1, interrupted: false, legacyMessages: [words] });
	for (const key of ["learning-evidence", "learning-references", "learning-constraint-actions", "claim-checks", "session-workspace"]) small.set(`keating:${key}:v1:${id}`, JSON.stringify({ words }));
	small.set("keating:session-topic-category", JSON.stringify({ ...JSON.parse(small.get("keating:session-topic-category") ?? "{}"), [id]: "Physics" }));
	const lesson = (kind: "quiz" | "plan") => ({
		schemaVersion: 1, id: `openui-${kind}-${id}`, revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], title: words, createdAt: AT, updatedAt: AT,
		nodes: [{ type: "question", id: "why", kind: "short_answer", prompt: words }],
	}) as UiDocument;
	for (const [kind, component] of [["quiz", "quiz"], ["plan", "study-plan"]] as const) {
		const document = lesson(kind);
		dispatchSharedUiAction(localStorage, document, { type: "submit-answer", nodeId: "why", answer: words }, AT, { sessionId: id, humanFriendlyMessage: words });
		small.set(`keating:openui-state:v1:${document.id}`, JSON.stringify({ words }));
		small.set(`keating:openui-simulation:v1:${document.id}:sim`, JSON.stringify({ words }));
		await keatingStorage.recordOpenUiPresentations([{ id: `${document.id}:why`, documentId: document.id, revision: 0, nodeId: "why", component, sessionId: id, createdAt: 1, planRef: null, document } as OpenUiPresentationRecord]);
	}
	await keatingStorage.putTurnJudgement({ id: `${id}:1`, sessionId: id, assistantTimestamp: 1, words } as never);
	await createIndexedDbWebMemoryStore().override!("local-device", { kind: "admit", category: "interest",
		candidate: { id: `memory-${id}`, evidence: words, message: words, sessionId: id, messageId: "m1", start: 0, end: words.length } });
}
/** Every word left on the device, apart from the study plans, which are the learner's own. */
async function everything() {
	const plans = (await keatingStorage.getOpenUiPresentations()).filter((record) => record.component === "study-plan").map((record) => record.documentId);
	const checkpoints = await Promise.all(["gone", "kept", "copy"].map((id) => readCheckpoint(id).catch(() => undefined)));
	return JSON.stringify([
		await Promise.all((await sessions.list()).map((id) => sessions.loadSession(id))), checkpoints.map((entry) => entry?.legacyMessages),
		[...small].filter(([key]) => !plans.some((id) => key.includes(id))),
		(await keatingStorage.getOpenUiPresentations()).filter((record) => record.component !== "study-plan"),
		...await Promise.all(["gone", "kept", "copy"].map((id) => keatingStorage.getTurnJudgements(id))),
		await createIndexedDbWebMemoryStore().read("local-device"),
	]);
}
const count = (text: string, words: string) => text.split(words).length - 1;

test("a deleted chat takes its hidden copy and everything kept from both with it, and touches no other chat", async () => {
	await haveChat("gone"); await haveChat("copy", { parentSessionId: "gone", generatedAlternative: true, hiddenAlternative: true });
	await haveChat("kept", { parentSessionId: "gone" });
	const before = count(await everything(), secret("kept"));
	await deleteSavedSession("gone");
	const after = await everything();
	for (const id of ["gone", "copy"]) expect(after).not.toContain(secret(id));
	expect(count(after, secret("kept"))).toBe(before);
	expect([...small.keys()].filter((key) => key.includes("gone"))).toEqual(["keating:openui-shared-actions:v1:openui-plan-gone", "keating:openui-state:v1:openui-plan-gone", "keating:openui-simulation:v1:openui-plan-gone:sim"]);
	expect(small.get("keating:session-topic-category")).toBe(JSON.stringify({ kept: "Physics" }));
});

test("a chat deleted on another device leaves as little", async () => {
	await haveChat("gone"); await haveChat("copy", { parentSessionId: "gone", generatedAlternative: true, hiddenAlternative: true }); await haveChat("kept");
	const before = count(await everything(), secret("kept"));
	await sessions.deleteSession("gone");
	await clearChatsDeletedElsewhere(["gone"]);
	const after = await everything();
	for (const id of ["gone", "copy"]) expect(after).not.toContain(secret(id));
	expect(count(after, secret("kept"))).toBe(before);
	expect(await sessions.list()).toEqual(["kept"]);
});

test("what earlier versions left of deleted chats is cleared once", async () => {
	await haveChat("gone"); await haveChat("copy", { parentSessionId: "gone", generatedAlternative: true, hiddenAlternative: true }); await haveChat("kept");
	const before = count(await everything(), secret("kept"));
	// The account says that this chat was deleted on another device. Nothing else says so of its checkpoint.
	await getAppStorage().settings.set("keating:chat-sync:state:account", { entries: [{ id: "gone", version: 2, writer: "phone", session: null }] });
	await sessions.deleteSession("gone");
	await writeCheckpoint("delegate-old", { bytes: new Uint8Array(), savedAt: 1, interrupted: false, legacyMessages: ["A question for a helper"] });
	await writeCheckpoint("never-saved", { bytes: new Uint8Array(), savedAt: 1, interrupted: true });

	await finishDeletedChats();
	const after = await everything();
	for (const id of ["gone", "copy"]) expect(after).not.toContain(secret(id));
	expect(count(after, secret("kept"))).toBe(before);
	expect(await readCheckpoint("delegate-old")).toBeUndefined();
	expect(await readCheckpoint("never-saved")).toBeDefined();

	small.set("keating:learning-evidence:v1:another", "{}");
	await finishDeletedChats();
	expect(small.has("keating:learning-evidence:v1:another")).toBe(true);
	await getAppStorage().settings.delete("keating:chat-sync:state:account");
});

test("a cleanup that failed is finished when Keating opens again, unless the chat is back", async () => {
	await haveChat("gone"); await haveChat("kept");
	await finishDeletedChats();
	spyOn(keatingStorage, "deleteSessionJudgements").mockRejectedValue(new Error("The disk is full"));
	await deleteSavedSession("gone"); await deleteSavedSession("kept");
	mock.restore();
	expect(await everything()).toContain(secret("gone"));
	await haveChat("kept").catch(() => {});
	await finishDeletedChats();
	expect(await everything()).not.toContain(secret("gone"));
	expect(await sessions.loadSession("kept")).not.toBeNull();
	expect(await keatingStorage.getTurnJudgements("kept")).toHaveLength(1);
	expect(JSON.parse(small.get("keating:deleted-chats:v1")!)).toEqual({ olderCleared: true, pending: [] });
	expect(await chatWasDeleted("gone")).toBe(true);
});
