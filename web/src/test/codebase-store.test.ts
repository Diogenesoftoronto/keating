import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, test } from "bun:test";
import { openStory } from "../keating/codebase/library";
import { emptyProgress, withStopRead } from "../keating/codebase/progress";
import {
	deleteCodebase, listCodebases, listProgress, loadCodebase, loadProgress, loadStory, loadText, loadTexts, resetCodebaseStore, saveCodebase, saveProgress, saveStory, saveTexts, snapshotId, touchCodebase,
	type SavedCodebase,
} from "../keating/codebase/store";
import { BANK, INDEX, SHA, TEXTS, TOUR } from "./fixtures/codebase";
import { STORY } from "./fixtures/codebase-story";

function saved(name: string, openedAt: number, sha = SHA): SavedCodebase {
	const repo = { ...INDEX.repo, name, sha };
	return {
		key: `acme/${name}`, repo, ref: null, defaultBranch: "main", description: null, origin: "indexed", languages: ["typescript"], files: 3, lines: 33,
		stops: TOUR.stops.length, questions: BANK.questions.length, savedAt: openedAt, openedAt, checkedAt: openedAt,
		documents: { index: { ...INDEX, repo }, tour: TOUR, questions: BANK, updates: [], blobs: {} },
	};
}

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
	resetCodebaseStore();
});

test("a repository comes back whole, and the shelf lists it without its documents", async () => {
	await saveCodebase(saved("serve", 1));
	expect((await loadCodebase("acme/serve"))?.documents.index.files).toHaveLength(3);
	const [entry] = await listCodebases();
	expect(entry).toMatchObject({ key: "acme/serve", stops: 3 });
	expect(entry).not.toHaveProperty("documents");
	expect(await loadCodebase("acme/other")).toBeUndefined();
});

test("file text is kept per commit and dropped when the repository moves on", async () => {
	const first = saved("serve", 1);
	await saveCodebase(first);
	await saveTexts(snapshotId(first.repo), Object.entries(TEXTS));
	await saveTexts(snapshotId({ ...first.repo, name: "serverless" }), [["a.ts", "other repository"]]);
	expect(await loadText(snapshotId(first.repo), "src/cli.ts")).toBe(TEXTS["src/cli.ts"]);
	expect([...(await loadTexts(snapshotId(first.repo))).keys()]).toEqual(Object.keys(TEXTS).sort());

	await saveCodebase(saved("serve", 2, "f".repeat(40)));
	expect((await loadTexts(snapshotId(first.repo))).size).toBe(0);
	expect(await loadText(snapshotId({ ...first.repo, name: "serverless" }), "a.ts")).toBe("other repository");
});

test("only the most recently opened repositories stay, and progress outlives them", async () => {
	for (let position = 1; position <= 13; position += 1) await saveCodebase(saved(`repo${position}`, position));
	await saveProgress(withStopRead(emptyProgress("acme/repo1", SHA, 1), "entry", 2));
	const keys = (await listCodebases()).map((entry) => entry.key);
	expect(keys).toHaveLength(12);
	expect(keys[0]).toBe("acme/repo13");
	expect(keys).not.toContain("acme/repo1");
	expect(await loadCodebase("acme/repo1")).toBeUndefined();
	expect((await loadProgress("acme/repo1"))?.stops).toEqual({ entry: 2 });
});

test("opening again reorders the shelf without rewriting documents", async () => {
	await saveCodebase(saved("one", 1));
	await saveCodebase(saved("two", 2));
	await touchCodebase("acme/one", { openedAt: 3 });
	expect((await listCodebases()).map((entry) => entry.key)).toEqual(["acme/one", "acme/two"]);
	expect((await loadCodebase("acme/one"))?.documents.tour.stops).toHaveLength(3);
});

test("removing a repository keeps progress unless asked", async () => {
	await saveCodebase(saved("serve", 1));
	await saveProgress(emptyProgress("acme/serve", SHA, 1));
	await deleteCodebase("acme/serve");
	expect(await loadCodebase("acme/serve")).toBeUndefined();
	expect((await listProgress()).has("acme/serve")).toBe(true);
	await deleteCodebase("acme/serve", { progress: true });
	expect((await listProgress()).size).toBe(0);
});

test("a story is kept with its repository, shown only at the commit it tells of, and goes when the repository goes", async () => {
	const codebase = saved("serve", 1);
	await saveCodebase(codebase);
	const offline = { fetch: async () => { throw new Error("offline"); } };
	expect((await openStory(codebase, offline)).story).toBeUndefined();
	await saveStory(codebase.key, STORY);
	expect((await openStory(codebase, offline)).story?.eras).toHaveLength(STORY.eras.length);
	expect((await openStory(saved("serve", 2, "f".repeat(40)), offline)).story).toBeUndefined();
	expect(await loadStory("acme/other")).toBeUndefined();
	await deleteCodebase(codebase.key);
	expect(await loadStory(codebase.key)).toBeUndefined();
});

test("the shelf lets the story go with the repository it has no more room for", async () => {
	await saveCodebase(saved("oldest", 1));
	await saveStory("acme/oldest", STORY);
	for (let count = 0; count < 12; count += 1) await saveCodebase(saved(`newer-${count}`, 10 + count));
	expect(await loadCodebase("acme/oldest")).toBeUndefined();
	expect(await loadStory("acme/oldest")).toBeUndefined();
});
