import { afterEach, describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { sessions } from "../hooks/keating-storage";
import { deleteSavedSession } from "../hooks/use-sessions";
import { createIndexedDbWebMemoryStore } from "../keating/judgement/memory-admission";

const originalWindow = globalThis.window;
const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
const originalDeleteSession = sessions.deleteSession;

function installWindow(localStorage: Storage): EventTarget {
	const target = new EventTarget();
	Object.defineProperty(globalThis, "window", {
		value: {
			localStorage,
			addEventListener: target.addEventListener.bind(target),
			removeEventListener: target.removeEventListener.bind(target),
			dispatchEvent: target.dispatchEvent.bind(target),
		} as unknown as Window,
		configurable: true,
		writable: true,
	});
	return target;
}

function memoryStorage(initial: Record<string, string>): Storage {
	const values = new Map(Object.entries(initial));
	return {
		get length() {
			return values.size;
		},
		clear() {
			values.clear();
		},
		getItem(key) {
			return values.get(key) ?? null;
		},
		key(index) {
			return [...values.keys()][index] ?? null;
		},
		removeItem(key) {
			values.delete(key);
		},
		setItem(key, value) {
			values.set(key, value);
		},
	};
}

describe("saved session deletion", () => {
	afterEach(() => {
		sessions.deleteSession = originalDeleteSession;
		Object.defineProperty(globalThis, "window", {
			value: originalWindow,
			configurable: true,
			writable: true,
		});
		if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
		else Reflect.deleteProperty(globalThis, "indexedDB");
	});

	it("leaves nothing the learner said in that chat in saved memories, extracted passages or citations", async () => {
		Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
		const passage = (sessionId: string, quote: string) => ({ sessionId, messageId: "m1", quote, start: 0, end: quote.length, sourceHash: "hash" });
		const saved = (sessionId: string, quote: string): Record<string, string> => ({
			[`keating:learning-evidence:v1:${sessionId}`]: JSON.stringify({ scope: "account", items: [{ kind: "memory", evidence: passage(sessionId, quote) }] }),
			[`keating:learning-references:v1:${sessionId}`]: JSON.stringify([{ id: "ref-0123456789", kind: "memory", anchor: passage(sessionId, quote) }]),
		});
		const storage = memoryStorage({ ...saved("private", "My exam is on Friday."), ...saved("other", "I enjoy astronomy.") });
		installWindow(storage);
		const memories = createIndexedDbWebMemoryStore();
		for (const [scope, sessionId, message] of [
			["local-device", "private", "My exam is on Friday."], ["account", "private", "My exam is on Friday."], ["account", "other", "I enjoy astronomy."],
		] as const) {
			await memories.override!(scope, { kind: "admit", category: "interest", candidate: {
				id: `${scope}-${sessionId}`, evidence: message, message, sessionId, messageId: "m1", start: 0, end: message.length } });
		}
		sessions.deleteSession = async () => {};

		await deleteSavedSession("private");

		const left = [...Array(storage.length).keys()].map((index) => storage.getItem(storage.key(index)!)).join("\n")
			+ JSON.stringify([await memories.read("local-device"), await memories.read("account")]);
		expect(left).not.toContain("My exam is on Friday.");
		expect((await memories.read("account")).overrides.admitted.map((row) => row.candidate.evidence)).toEqual(["I enjoy astronomy."]);
		expect(storage.getItem("keating:learning-evidence:v1:other")).toContain("I enjoy astronomy.");
		expect(storage.getItem("keating:learning-references:v1:other")).toContain("I enjoy astronomy.");
	});

	it("clears auxiliary conversation events and notifies session listeners", async () => {
		const sessionId = "lesson/one";
		const sessionKey = `keating:conversation-events:v1:session:${encodeURIComponent(sessionId)}`;
		const indexKey = "keating:conversation-events:v1:sessions";
		const storage = memoryStorage({
			[sessionKey]: JSON.stringify({ format: 1, events: [], pendingActions: [] }),
			[indexKey]: JSON.stringify({
				format: 1,
				sessions: [
					{ id: sessionId, updatedAt: 10 },
					{ id: "lesson-two", updatedAt: 20 },
				],
			}),
		});
		installWindow(storage);

		const deleted: string[] = [];
		sessions.deleteSession = async (id) => {
			deleted.push(id);
		};
		let notifications = 0;
		window.addEventListener("keating:sessions-changed", () => notifications++);

		await deleteSavedSession(sessionId);

		expect(deleted).toEqual([sessionId]);
		expect(storage.getItem(sessionKey)).toBeNull();
		expect(JSON.parse(storage.getItem(indexKey) ?? "null")).toEqual({
			format: 1,
			sessions: [{ id: "lesson-two", updatedAt: 20 }],
		});
		expect(notifications).toBe(1);
	});

	it("keeps a successful primary deletion successful when localStorage fails", async () => {
		const target = new EventTarget();
		Object.defineProperty(globalThis, "window", {
			value: {
				get localStorage() {
					throw new DOMException("Storage is unavailable", "SecurityError");
				},
				addEventListener: target.addEventListener.bind(target),
				removeEventListener: target.removeEventListener.bind(target),
				dispatchEvent: target.dispatchEvent.bind(target),
			} as unknown as Window,
			configurable: true,
			writable: true,
		});

		let deleted = false;
		sessions.deleteSession = async () => {
			deleted = true;
		};
		let notifications = 0;
		window.addEventListener("keating:sessions-changed", () => notifications++);

		await deleteSavedSession("lesson-one");

		expect(deleted).toBe(true);
		expect(notifications).toBe(1);
	});
});
