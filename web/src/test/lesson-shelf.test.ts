/** What lessons leave in the browser's small store: short, out of the way when there is much of it, and never lost. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { validateUiDocument, type UiDocument } from "@keating/learner-contracts";
import { __reloadLessonShelf, openLessonShelf, readLessonEntry, removeLessonEntries, tidyLessonShelf } from "../keating/lesson-shelf";
import { acknowledgeSharedUiActionDelivery, dispatchSharedUiAction, exportLessonAnswers, importLessonAnswers, loadSharedUiActionState, rewriteSharedUiActionEntry, sharedUiActionStateKey } from "../keating/openui/shared-actions";

const AT = "2026-12-01T00:00:00.000Z";
const originals = ["indexedDB", "localStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

/** The browser's small store, with the room Chrome gives a site. */
class SmallStore {
	readonly data = new Map<string, string>();
	constructor(private readonly room = 5 * 1024 * 1024) {}
	get length() { return this.data.size; }
	used = 0;
	key(index: number) { return [...this.data.keys()][index] ?? null; }
	getItem(key: string) { return this.data.get(key) ?? null; }
	private size(key: string, value = this.data.get(key)) { return value === undefined ? 0 : key.length + value.length; }
	removeItem(key: string) { this.used -= this.size(key); this.data.delete(key); }
	setItem(key: string, value: string) {
		const used = this.used - this.size(key) + this.size(key, value);
		if (used > this.room) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
		this.used = used;
		this.data.set(key, value);
	}
}
let small: SmallStore;
const use = (store: SmallStore) => Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: small = store });
beforeEach(() => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	use(new SmallStore());
	__reloadLessonShelf();
});
afterEach(() => {
	__reloadLessonShelf();
	for (const [name, original] of originals) original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name);
});

const lesson = (id: string): UiDocument => ({
	schemaVersion: 1, id: `chat-${id}-openui-document`, revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], title: "Why the tide turns", createdAt: AT, updatedAt: AT,
	nodes: Array.from({ length: 5 }, (_, index) => ({ type: "question" as const, id: `question-${index}`, kind: "short_answer" as const,
		prompt: `Question ${index}: a harbour floods twice a day although the Moon passes overhead only once. What pulls the second bulge of water, and why does it stand on the far side?` })),
});
const answers = Array.from({ length: 5 }, (_, index) => `The Moon pulls the near water more than the Earth, and the Earth more than the far water, so answer ${index} is that the far side is left behind.`);
function finish(document: UiDocument) {
	answers.forEach((answer, index) => {
		const { document: current } = loadSharedUiActionState(localStorage, document);
		const { deliveries } = dispatchSharedUiAction(localStorage, current, { type: "submit-answer", nodeId: `question-${index}`, answer }, AT, { sessionId: "chat", humanFriendlyMessage: answer });
		acknowledgeSharedUiActionDelivery(localStorage, current, deliveries.at(-1)!.id, AT);
	});
	return loadSharedUiActionState(localStorage, document);
}
/** The same lesson as versions up to 4.2.28 stored it. */
function storeInFull(document: UiDocument) {
	const state = finish(document);
	small.setItem(sharedUiActionStateKey(document.id), JSON.stringify(state));
	return state;
}

test("a finished lesson takes a fraction of the room it took, and reads back the same", () => {
	const document = lesson("one");
	const state = finish(document);
	expect(validateUiDocument(state.document)).toBe(true);
	expect(state.journal.receipts.map((receipt) => receipt.result?.resultingDocument?.revision)).toEqual([1, 2, 3, 4, 5]);
	expect(state.deliveries.map((delivery) => [delivery.state, delivery.sourceDocument.revision])).toEqual([0, 1, 2, 3, 4].map((revision) => ["acknowledged", revision]));
	expect(JSON.stringify(state).length).toBeGreaterThan(13_000);
	expect(small.used).toBeLessThan(6_000);
});

test("lessons kept by the version before are shortened once, exactly, and stay readable meanwhile", async () => {
	const document = lesson("old");
	const before = storeInFull(document);
	expect(loadSharedUiActionState(localStorage, document)).toEqual(before);
	small.setItem("keating:openui-shared-actions:v1:damaged", "{");
	small.setItem("someone-elses-key", "x");
	await tidyLessonShelf(undefined, undefined, rewriteSharedUiActionEntry);
	expect(small.getItem(sharedUiActionStateKey(document.id))!.length).toBeLessThan(6_000);
	expect(small.getItem("keating:openui-shared-actions:v1:damaged")).toBe("{");
	expect(loadSharedUiActionState(localStorage, document)).toEqual(before);
});

test("two thousand lessons later an answer can still be kept, and the first lesson is still there", async () => {
	const state = finish(lesson("0"));
	const raw = small.getItem(sharedUiActionStateKey(lesson("0").id))!;
	for (let index = 1; index < 2_000; index += 1) {
		if (index % 100 === 0) { __reloadLessonShelf(); await tidyLessonShelf(); }
		small.setItem(sharedUiActionStateKey(lesson(String(index)).id), raw.replaceAll(lesson("0").id, lesson(String(index)).id));
	}
	expect(small.used).toBeLessThan(2_500_000);
	__reloadLessonShelf();
	await openLessonShelf();
	for (const index of [0, 777, 1_999]) expect(loadSharedUiActionState(localStorage, lesson(String(index))).document).toEqual({ ...state.document, id: lesson(String(index)).id });
	const first = lesson("0");
	const again = dispatchSharedUiAction(localStorage, loadSharedUiActionState(localStorage, first).document, { type: "submit-answer", nodeId: "question-0", answer: "Better now." }, AT);
	expect(again.journal.receipts).toHaveLength(6);
	__reloadLessonShelf();
	await openLessonShelf();
	expect(loadSharedUiActionState(localStorage, first).journal.receipts).toHaveLength(6);
});

test("a full store says so in words, and has room for the same answer a moment later", async () => {
	use(new SmallStore(20_000));
	await openLessonShelf();
	for (const id of ["a", "b", "c"]) finish(lesson(id));
	__reloadLessonShelf();
	await openLessonShelf();
	const answer = () => dispatchSharedUiAction(localStorage, lesson("d"), { type: "submit-answer", nodeId: "question-0", answer: "x".repeat(3_500) }, AT);
	expect(answer).toThrow("no room left");
	expect(loadSharedUiActionState(localStorage, lesson("d")).document.revision).toBe(0);
	await tidyLessonShelf(0);
	expect(answer().document.revision).toBe(1);
	expect(loadSharedUiActionState(localStorage, lesson("a")).journal.receipts).toHaveLength(5);
});

test("a lesson that is open stays where it is, and nothing leaves before the browser has kept the copy", async () => {
	const [open, closed] = [lesson("open"), lesson("closed")];
	finish(closed); finish(open);
	const all = new Map(small.data);
	__reloadLessonShelf();
	loadSharedUiActionState(localStorage, open);
	const factory = globalThis.indexedDB;
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: { open() { throw new Error("no database"); } } });
	await tidyLessonShelf(0);
	expect(new Map(small.data)).toEqual(all);
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: factory });
	await tidyLessonShelf(0);
	expect([...small.data.keys()]).toEqual([sharedUiActionStateKey(open.id)]);
	expect(readLessonEntry(localStorage, sharedUiActionStateKey(closed.id))).toBe(all.get(sharedUiActionStateKey(closed.id))!);
});

test("deleting takes an entry out of both places, and only that one", async () => {
	const [gone, kept] = [lesson("gone"), lesson("kept")];
	finish(gone); finish(kept);
	__reloadLessonShelf();
	await tidyLessonShelf(0);
	expect(small.length).toBe(0);
	await removeLessonEntries((key) => key === sharedUiActionStateKey(gone.id));
	for (const reload of [false, true]) {
		if (reload) { __reloadLessonShelf(); await openLessonShelf(); }
		expect(loadSharedUiActionState(localStorage, gone).document.revision).toBe(0);
		expect(loadSharedUiActionState(localStorage, kept).document.revision).toBe(5);
	}
});

test("answers kept under an id that no later visit can work out are found again, once, and only in their own chat", async () => {
	const at = (id: string, createdAt = AT): UiDocument => ({ ...lesson("x"), id, createdAt, updatedAt: createdAt });
	const before = finish(at("openui-1a2b-tides"));
	__reloadLessonShelf();
	const later = "2026-12-02T00:00:00.000Z";
	expect(loadSharedUiActionState(localStorage, at("openui-9z-tides", later), [], "another chat").document.revision).toBe(0);
	const changed = { ...at("openui-8y-tides", later), title: "Another lesson" };
	expect(loadSharedUiActionState(localStorage, changed, [], "chat").document.revision).toBe(0);
	const found = loadSharedUiActionState(localStorage, at("openui-7x-tides", later), [], "chat");
	expect(found.document.revision).toBe(before.document.revision);
	expect(found.journal.receipts.map(({ action }) => "answer" in action && action.answer)).toEqual(answers);
	expect(found.deliveries.every(({ state }) => state === "acknowledged")).toBe(true);
	expect(validateUiDocument(found.document)).toBe(true);
	// The same lesson given again later in that chat starts empty.
	expect(loadSharedUiActionState(localStorage, at("openui-6w-tides", later), [], "chat").document.revision).toBe(0);
	__reloadLessonShelf();
	expect(loadSharedUiActionState(localStorage, at("openui-7x-tides", later), [], "chat").document.revision).toBe(before.document.revision);
});

test("a lesson that asks the same as one on the page does not take its answers", () => {
	const at = (id: string) => ({ ...lesson("x"), id });
	loadSharedUiActionState(localStorage, at("openui-5v-moons"), [], "chat");
	finish(at("openui-5v-moons"));
	expect(loadSharedUiActionState(localStorage, at("openui-4u-moons"), [], "chat").document.revision).toBe(0);
});

test("a file with more lessons than the small store holds comes in whole, and can be taken back", async () => {
	const raw = (id: string) => { const state = finish(lesson(id)); const packed = small.getItem(sharedUiActionStateKey(state.document.id))!; small.removeItem(sharedUiActionStateKey(state.document.id)); return packed; };
	const model = raw("model");
	const file = Object.fromEntries(Array.from({ length: 2_000 }, (_, index) => [sharedUiActionStateKey(`chat-l${index}-openui-document`), model.replaceAll("chat-model-openui-document", `chat-l${index}-openui-document`)]));
	expect(JSON.stringify(file).length).toBeGreaterThan(5 * 1024 * 1024);
	__reloadLessonShelf();
	const started = loadSharedUiActionState(localStorage, lesson("l1500")).document;
	dispatchSharedUiAction(localStorage, started, { type: "submit-answer", nodeId: "question-0", answer: "Mine." }, AT);
	const before = await exportLessonAnswers();

	const undo = await importLessonAnswers(file, localStorage);
	expect(small.used).toBeLessThan(2_000_000);
	const all = () => { for (const index of [0, 1500, 1999]) expect(loadSharedUiActionState(localStorage, lesson(`l${index}`)).document.revision).toBe(5); };
	all();
	__reloadLessonShelf();
	await openLessonShelf();
	all();
	expect(Object.keys(await exportLessonAnswers())).toHaveLength(2_000);

	await undo();
	expect(await exportLessonAnswers()).toEqual(before);
	__reloadLessonShelf();
	expect(await exportLessonAnswers()).toEqual(before);
});
