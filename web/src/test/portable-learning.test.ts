/** A file of everything on one device, brought to another. */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { emptyProgress as emptyCodebase, mergeProgress, withAnswer, withStopRead } from "../keating/codebase/progress";
import * as codebases from "../keating/codebase/store";
import { __reloadLessonShelf } from "../keating/lesson-shelf";
import { dispatchSharedUiAction, loadSharedUiActionState } from "../keating/openui/shared-actions";
import { emptyProgress as emptyPaper, withRead } from "../keating/papers/progress";
import * as papers from "../keating/papers/store";
import { exportLearning, importLearning } from "../keating/portable-learning";
import { selfPacedStore } from "../keating/self-paced/store";
import type { SelfPacedCourse } from "../keating/self-paced/contract";
import type { UiDocument } from "@keating/learner-contracts";
import { BANK, SHA } from "./fixtures/codebase";

const names = ["indexedDB", "IDBKeyRange", "window", "localStorage"];
const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
let small: Map<string, string>;
beforeAll(() => {
	set("indexedDB", new IDBFactory());
	set("IDBKeyRange", IDBKeyRange);
	// Connections opened by other suites still point at their original factory.
	codebases.resetCodebaseStore();
	papers.resetPaperStore();
});
afterAll(() => { __reloadLessonShelf(); codebases.resetCodebaseStore(); papers.resetPaperStore(); for (const [name, original] of originals) original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name); });
beforeEach(() => {
	small = new Map();
	const localStorage = { get length() { return small.size; }, key: (index: number) => [...small.keys()][index] ?? null, getItem: (key: string) => small.get(key) ?? null,
		setItem: (key: string, value: string) => { small.set(key, value); }, removeItem: (key: string) => { small.delete(key); } };
	set("localStorage", localStorage);
	set("window", Object.assign(new EventTarget(), { localStorage, CustomEvent }));
	__reloadLessonShelf();
});

const lesson: UiDocument = { schemaVersion: 1, id: "openui-lesson", revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
	nodes: [{ type: "question", id: "a", kind: "short_answer", prompt: "Why?" }, { type: "question", id: "b", kind: "short_answer", prompt: "How?" }] };
const course = (updatedAt: number, title: string) => ({ schemaVersion: 1, id: "course", title, updatedAt }) as unknown as SelfPacedCourse;
const film = (id: string) => ({ id, title: id, madeAt: 1, sha: SHA, places: [] });
const answered = (id: string, at: number) => withAnswer(emptyCodebase("acme/serve", SHA, 1), BANK.questions.find((question) => question.id === id)!, 1, at);
const everything = async () => JSON.stringify(await exportLearning());

test("what both devices have keeps what was done on either, and a file that breaks off changes nothing", async () => {
	await papers.saveProgress(withRead(emptyPaper("arxiv:1", [], "Paper", 1), "1-there", 5));
	await codebases.saveProgress(withStopRead(answered("q1", 10), "entry", 20));
	await codebases.saveFilm("acme/serve", film("theirs"));
	await selfPacedStore().putCourse(course(5, "Newer"));
	await selfPacedStore().addEvidence({ id: "e1", courseId: "course", activityId: "a", kind: "read", at: 1 } as never);
	dispatchSharedUiAction(localStorage, lesson, { type: "submit-answer", nodeId: "a", answer: "Because." });
	const file = JSON.parse(await everything());

	// Another device, with work of its own.
	await selfPacedStore().deleteCourse("course");
	await codebases.deleteCodebase("acme/serve", { progress: true });
	small.clear();
	await papers.saveProgress(withRead(emptyPaper("arxiv:1", ["file:x"], "Paper", 1), "2-here", 6));
	await codebases.saveProgress(answered("q2", 30));
	await codebases.saveFilm("acme/serve", film("mine"));
	await selfPacedStore().putCourse(course(4, "Older"));
	const before = await everything();

	const undo: (() => Promise<void>)[] = [];
	const { put } = IDBObjectStore.prototype;
	IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) { if (this.name === "evidence") throw new DOMException("No room", "QuotaExceededError"); return put.apply(this, args); };
	try { await expect(importLearning(file, (step) => undo.push(step))).rejects.toThrow(); } finally { IDBObjectStore.prototype.put = put; }
	for (const step of undo.reverse()) await step();
	expect(await everything()).toBe(before);

	expect(await importLearning(file, () => {})).toBe(3);
	expect(await papers.listProgress()).toMatchObject([{ key: "arxiv:1", read: { "1-there": 5, "2-here": 6 } }]);
	const progress = (await codebases.loadProgress("acme/serve"))!;
	expect(Object.keys(progress.questions).sort()).toEqual(["q1", "q2"]);
	expect(progress.stops).toEqual({ entry: 20 });
	expect((await codebases.loadFilms("acme/serve")).map(({ id }) => id).sort()).toEqual(["mine", "theirs"]);
	expect((await selfPacedStore().getCourse("course"))?.title).toBe("Newer");
	expect(await selfPacedStore().listEvidence("course")).toHaveLength(1);
	expect(loadSharedUiActionState(localStorage, lesson).document.revision).toBe(1);

	// The same file again changes nothing, and does not take back an answer given since.
	dispatchSharedUiAction(localStorage, loadSharedUiActionState(localStorage, lesson).document, { type: "submit-answer", nodeId: "b", answer: "Slowly." });
	const now = await everything();
	await importLearning(file, () => {});
	expect(await everything()).toBe(now);
});

test("two records of one repository keep the later answer to each question", () => {
	const [early, late] = [withStopRead(answered("q1", 40), "entry", 40), withStopRead(answered("q1", 10), "other", 50)];
	const merged = mergeProgress(early, late);
	expect(merged.questions.q1!.answeredAt).toBe(40);
	expect(merged.stops).toEqual({ entry: 40, other: 50 });
	expect(merged).toEqual(mergeProgress(late, early));
});

test("a checkpoint that was finished on one device is not opened again by a file from before that", () => {
	const begun = { set: "one", purpose: "show" as const, at: 10, credits: { a: 1 } };
	const record = (studiedAt: number, sitting: typeof begun & { endedAt?: number }) => ({ ...emptyCodebase("acme/serve", "0".repeat(40), 1), studiedAt, course: { startedAt: 1, activities: {}, sittings: { unit: [sitting] } } });
	const ended = { ...begun, credits: { a: 1, b: 1 }, endedAt: 20 };
	expect(mergeProgress(record(10, begun), record(20, ended)).course!.sittings.unit).toEqual([ended]);
	expect(mergeProgress(record(30, begun), record(20, ended)).course!.sittings.unit).toEqual([ended]);
});
