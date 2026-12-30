/** A chat is kept as it was said, by whichever tab said it, until the learner deletes it. */
import { afterAll, afterEach, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { useSessionPersistence, type SessionPersistence } from "../hooks/agent/useSessionPersistence";
import type { AgentHostRefs } from "../hooks/agent/host-refs";
import { keatingStorage, sessions, updateSessionTitle } from "../hooks/keating-storage";
import { deleteSavedSession } from "../hooks/use-sessions";
import type { FlueConversation } from "../keating/flue/conversation";
import { chatWasDeleted, tryCheckpoint, writeCheckpoint } from "../keating/flue/persistence";
import { describeKeatingPortableImport, importKeatingPortableDataBundle, type KeatingPortableDataBundle } from "../keating/portable-data";
import { useKeatingAgentStore } from "../stores/keating-agent-store";

const originals = ["indexedDB", "window"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
beforeAll(() => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: Object.assign(new EventTarget(), { localStorage: undefined }) });
});
afterAll(() => { for (const [name, original] of originals) original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name); });
afterEach(() => { mock.restore(); useKeatingAgentStore.getState().setChatSaveFailed(false); });

const say = (role: "user" | "assistant", text: string, timestamp: number) => ({ role, content: text, timestamp });
function openChat(id: string, ...messages: unknown[]) {
	const agent = { context: { messages, model: { id: "m", provider: "p" }, thinkingLevel: "off" } } as unknown as FlueConversation;
	const refs = {
		agentRef: { current: agent }, sessionIdRef: { current: id }, sessionCreatedAtRef: { current: "2026-12-01T00:00:00.000Z" },
		sessionParentIdRef: { current: null }, sessionForkedAtRef: { current: undefined },
	} as unknown as AgentHostRefs;
	let persistence!: SessionPersistence;
	renderToString(createElement(() => { persistence = useSessionPersistence(refs); return null; }));
	return {
		save: () => persistence.saveSessionSnapshot(),
		say: (text: string, timestamp: number) => { agent.context.messages = [...agent.context.messages, say("user", text, timestamp)] as never; },
	};
}
const texts = async (id: string) => (await sessions.loadSession(id))?.messages.map((message) => (message as { content: unknown }).content);
const failing = () => useKeatingAgentStore.getState().chatSaveFailed;

test("a chat whose store cannot be opened, read or written is reported until a save works again", async () => {
	const chat = openChat("full", say("user", "Why do tides turn?", 1));
	for (const broken of ["update", "has"] as const) {
		if (broken === "has") { await chat.save(); chat.say("And at the poles?", 2); }
		expect(failing()).toBe(false);
		spyOn(sessions, broken).mockRejectedValue(new DOMException("The disk is full", "QuotaExceededError"));
		await expect(chat.save()).rejects.toThrow("The disk is full");
		expect(failing()).toBe(true);
		mock.restore();
		await chat.save();
		expect(failing()).toBe(false);
	}
	expect(await texts("full")).toEqual(["Why do tides turn?", "And at the poles?"]);
});

test("a title that arrives while the chat is saved takes no message away and is kept", async () => {
	const chat = openChat("titled", say("user", "Tides", 1));
	await chat.save();
	chat.say("Why twice a day?", 2);
	await Promise.all([updateSessionTitle("titled", "How tides work", true), chat.save()]);
	expect(await texts("titled")).toEqual(["Tides", "Why twice a day?"]);
	expect((await sessions.loadSession("titled"))?.title).toBe("How tides work");
	expect((await sessions.getMetadata("titled"))?.title).toBe("How tides work");
});

test("a chat deleted in another tab does not come back from this one", async () => {
	const chat = openChat("deleted", say("user", "Private", 1));
	await chat.save();
	await deleteSavedSession("deleted");
	chat.say("Still here?", 2);
	await chat.save();
	expect(await sessions.loadSession("deleted")).toBeNull();
	await expect(writeCheckpoint("deleted", { bytes: new Uint8Array(), savedAt: 1, interrupted: false })).rejects.toThrow("This chat was deleted");
});

test("a turn goes on when its checkpoint finds no room, but not in a deleted chat", async () => {
	const checkpoint = { bytes: new Uint8Array(), savedAt: 1, interrupted: true };
	const chat = openChat("gone meanwhile", say("user", "Private", 1));
	await chat.save();
	await deleteSavedSession("gone meanwhile");
	await expect(tryCheckpoint("gone meanwhile", checkpoint)).rejects.toThrow("This chat was deleted");
	spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
	await expect(writeCheckpoint("full", checkpoint)).rejects.toThrow();
	await tryCheckpoint("full", checkpoint);
});

test("a deleted chat that is imported again can go on", async () => {
	const chat = openChat("again", say("user", "Moon", 1));
	await chat.save();
	const [data, metadata] = [(await sessions.loadSession("again"))!, (await sessions.getMetadata("again"))!];
	await deleteSavedSession("again");
	expect(await chatWasDeleted("again")).toBe(true);
	await importKeatingPortableDataBundle({ schemaVersion: 1, kind: "keating-portable-data", generatedAt: "", sessions: [{ data, metadata }], storage: {} } as unknown as KeatingPortableDataBundle);
	expect(await texts("again")).toEqual(["Moon"]);
	expect(await chatWasDeleted("again")).toBe(false);
});

test("a file that cannot be brought in completely changes nothing", async () => {
	const chat = openChat("mine", say("user", "Here first", 1));
	await chat.save();
	const deck = { id: "deck", topic: "tides", title: "Mine", createdAt: 1, cards: [] };
	await keatingStorage.importPortableData({ decks: [deck] as never });
	const [data, metadata] = [(await sessions.loadSession("mine"))!, (await sessions.getMetadata("mine"))!];
	const [state, goals] = [await keatingStorage.getLearnerState(), await keatingStorage.getGoals()];
	const title = async () => (await keatingStorage.getDecks()).find((entry) => entry.id === deck.id)?.title;
	const file = (parts: object) => ({ schemaVersion: 1, kind: "keating-portable-data", generatedAt: "",
		sessions: [{ data: { ...data, title: "Theirs" }, metadata }, { data: { ...data, id: "theirs" }, metadata }],
		storage: { decks: [{ ...deck, title: "Theirs" }], goals: [{ id: "goal", title: "Theirs", steps: [], updatedAt: 1 }],
			learnerState: { ...state, topicsExplored: ["theirs"] }, questionChecks: [] }, ...parts }) as unknown as KeatingPortableDataBundle;
	const broken = [
		file({ storage: { ...file({}).storage, questionChecks: [{ topic: "a record without an id" }] } }),
		file({ sessions: [...file({}).sessions, { metadata }] }),
		file({ sandbox: { kind: "keating-sandbox-portable", schemaVersion: 3 } }),
	];
	for (const bundle of broken) {
		await expect(importKeatingPortableDataBundle(bundle)).rejects.toThrow("Nothing was imported.");
		expect((await sessions.getAllMetadata()).map((entry) => entry.id)).not.toContain("theirs");
		expect(await sessions.loadSession("mine")).toEqual(data);
		expect(await title()).toBe("Mine");
		expect(await keatingStorage.getGoals()).toEqual(goals);
		expect(await keatingStorage.getLearnerState()).toEqual(state);
	}
	await expect(importKeatingPortableDataBundle(broken[0]!)).rejects.toThrow("Nothing was imported. A part of the file is damaged or missing.");
	expect(await importKeatingPortableDataBundle(file({}))).toMatchObject({ sessions: 2, decks: 1, goals: 1 });
	expect(await title()).toBe("Theirs");
	expect((await keatingStorage.getLearnerState()).topicsExplored).toContain("theirs");
});

test("a part that cannot be taken back does not stop the others, and the learner is not told that nothing came in", async () => {
	const chat = openChat("kept", say("user", "Here first", 1));
	await chat.save();
	const [data, metadata] = [(await sessions.loadSession("kept"))!, (await sessions.getMetadata("kept"))!];
	const importRecords = keatingStorage.importRecords;
	keatingStorage.importRecords = async (records) => ({ ...await importRecords.call(keatingStorage, records), undo: async () => { throw new Error("The disk is full."); } });
	try {
		await expect(importKeatingPortableDataBundle({ schemaVersion: 1, kind: "keating-portable-data", generatedAt: "", sessions: [{ data: { ...data, id: "theirs too" }, metadata }],
			storage: {}, sandbox: { kind: "keating-sandbox-portable", schemaVersion: 3 } } as unknown as KeatingPortableDataBundle)).rejects.toThrow("Only a part of the file was imported.");
	} finally { keatingStorage.importRecords = importRecords; }
	expect(await sessions.loadSession("theirs too")).toBeNull();
});

test("a file whose code history is too old to read still brings the chats in, and says what is missing", async () => {
	const chat = openChat("from long ago", say("user", "Moon", 1));
	await chat.save();
	const [data, metadata] = [(await sessions.loadSession("from long ago"))!, (await sessions.getMetadata("from long ago"))!];
	await deleteSavedSession("from long ago");
	const imported = await importKeatingPortableDataBundle({ schemaVersion: 1, kind: "keating-portable-data", generatedAt: "", sessions: [{ data, metadata }], storage: {},
		sandbox: { kind: "keating-sandbox-portable", schemaVersion: 1 } } as unknown as KeatingPortableDataBundle);
	expect(await texts("from long ago")).toEqual(["Moon"]);
	expect(describeKeatingPortableImport(imported)).toStartWith("Imported 1 session,");
	expect(describeKeatingPortableImport(imported)).toContain("The code history in this file was left out.");
});
