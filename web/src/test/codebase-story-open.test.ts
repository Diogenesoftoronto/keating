import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test } from "bun:test";
import { targetOf, type CodebaseStory, type LocatedRepo } from "../../../shared/codebase/index";
import { replay, type Replies } from "../../../test/fixtures/codebase/replay";
import { repositoryKey } from "../keating/codebase/address";
import type { IndexerRequest } from "../keating/codebase/indexer.worker";
import { openStory, resetCatalogue } from "../keating/codebase/library";
import { loadStory, loadText, resetCodebaseStore, saveCodebase, saveStory, saveTexts, snapshotId, type SavedCodebase } from "../keating/codebase/store";
import { createStoryReading } from "../keating/codebase/story-reading";
import { BANK, INDEX, SHA, TEXTS, TOUR } from "./fixtures/codebase";
import { STORY } from "./fixtures/codebase-story";

const LIMIT = "https://api.github.com/rate_limit";
const GALLERY = "/codebases/index.json";
const PREPARED = "/codebases/acme/serve/story.json";
const RESET = Date.UTC(2026, 11, 29, 13, 5);

function saved(repo: LocatedRepo = INDEX.repo): SavedCodebase {
	const { host, ...identity } = repo;
	return {
		key: repositoryKey(repo), repo, ref: null, defaultBranch: "main", description: null, origin: "indexed", languages: ["typescript"], files: 3, lines: 33,
		stops: TOUR.stops.length, questions: BANK.questions.length, savedAt: 1, openedAt: 1, checkedAt: 1,
		documents: { index: { ...INDEX, repo: identity }, tour: TOUR, questions: BANK, updates: [], blobs: {} },
	};
}

/** Stands in for the worker that reads: notes what it is asked, and answers with `story`. */
function reader(story: CodebaseStory = { ...STORY, readAt: "2026-12-29T12:00:00Z" }) {
	const asked: IndexerRequest[] = [];
	return {
		asked,
		worker: () => {
			const worker = new EventTarget() as Worker;
			worker.postMessage = (request: IndexerRequest) => {
				asked.push(structuredClone(request));
				queueMicrotask(() => worker.dispatchEvent(new MessageEvent("message", { data: { kind: "done", result: { story, texts: [["CHANGELOG.md", "## 1.0"]] } } })));
			};
			worker.terminate = () => undefined;
			return worker;
		},
	};
}

/** A web in which GitHub has so many questions left, and the gallery holds what is given. */
function web({ left, gallery }: { left?: number; gallery?: { sha: string; story?: unknown } } = {}) {
	const catalogue = gallery && {
		schemaVersion: 1, builtAt: "2026-12-20T00:00:00Z",
		repositories: [{
			owner: "acme", name: "serve", reason: "Short enough to read whole.", teaches: ["Loading settings", "Starting a server"], license: "MIT", description: "Serves a thing.", sha: gallery.sha, committedAt: null,
			defaultBranch: "main", languages: INDEX.stats.languages, files: 3, lines: 33, modules: 2, stops: 3, questions: 4,
		}],
	};
	const replies: Replies = {
		...(catalogue ? { [GALLERY]: { json: catalogue } } : {}),
		...(gallery?.story ? { [PREPARED]: { json: gallery.story } } : {}),
		...(left === undefined ? {} : { [LIMIT]: { json: { resources: { core: { limit: 60, remaining: left, reset: RESET / 1000, used: 60 - left } } } } }),
	};
	// The site answers an unknown address with its own page.
	const { fetch, asked } = replay(replies, (url) => url.startsWith("/") ? { text: "<!doctype html>" } : new Error("offline"));
	return { asked, fetch: fetch as (url: string, init?: { signal?: AbortSignal }) => Promise<Response> };
}

async function until(isSo: () => boolean) {
	for (let round = 0; !isSo(); round += 1) {
		if (round > 200) throw new Error("It never happened.");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
	resetCodebaseStore();
	resetCatalogue();
});

describe("finding a story", () => {
	test("one that is kept needs nobody", async () => {
		const codebase = saved();
		await saveCodebase(codebase);
		await saveStory(codebase.key, STORY);
		const net = web({ left: 60 });
		const work = reader();
		expect((await openStory(codebase, { ...net, ...work, read: "spare" })).story?.eras).toHaveLength(STORY.eras.length);
		expect([net.asked, work.asked]).toEqual([[], []]);
	});

	test("one that came with the gallery is kept, if it tells of the commit on screen", async () => {
		const codebase = saved();
		await saveCodebase(codebase);
		const net = web({ left: 60, gallery: { sha: SHA, story: STORY } });
		const work = reader();
		expect((await openStory(codebase, { ...net, ...work, read: "spare" })).story?.repo.sha).toBe(SHA);
		expect(net.asked).toEqual([GALLERY, PREPARED]);
		expect(work.asked).toEqual([]);
		expect((await loadStory(codebase.key))?.eras).toHaveLength(STORY.eras.length);
	});

	test("one of another commit, of another version, or that is not there is passed over", async () => {
		const codebase = saved();
		for (const gallery of [{ sha: "f".repeat(40), story: STORY }, { sha: SHA, story: { ...STORY, repo: { ...STORY.repo, sha: "f".repeat(40) } } }, { sha: SHA, story: { ...STORY, schemaVersion: 0 } }, { sha: SHA }]) {
			resetCatalogue();
			expect(await openStory(codebase, web({ gallery }))).toEqual({});
		}
		// A folder that is indexed on its own is not what the gallery tells of.
		const net = web({ gallery: { sha: SHA, story: STORY } });
		expect(await openStory(saved({ ...INDEX.repo, subpath: "src" }), net)).toEqual({});
		expect(net.asked).toEqual([]);
	});
});

describe("reading a history", () => {
	test("begins by itself only when enough questions are left for everything else", async () => {
		const codebase = saved();
		await saveCodebase(codebase);
		await saveTexts(snapshotId(codebase.repo), Object.entries(TEXTS));
		const work = reader();
		let readings = 0;
		const told = await openStory(codebase, { ...web({ left: 25 }), ...work, read: "spare", onReading: () => { readings += 1; } });
		expect(told.story?.readAt).toBe("2026-12-29T12:00:00Z");
		expect(readings).toBe(1);
		expect(work.asked).toMatchObject([{ kind: "story", target: { ...targetOf(codebase.repo)! }, copy: { index: { repo: { sha: SHA } } } }]);
		expect((work.asked[0] as Extract<IndexerRequest, { kind: "story" }>).copy.texts.map(([path]) => path).sort()).toEqual(Object.keys(TEXTS).sort());
		expect((await loadStory(codebase.key))?.readAt).toBe("2026-12-29T12:00:00Z");
		expect(await loadText(snapshotId(codebase.repo), "CHANGELOG.md")).toBe("## 1.0");
	});

	test("otherwise says what is left, until when, and what it takes", async () => {
		const work = reader();
		const time = new Date(RESET).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
		const said = async (left: number) => (await openStory(saved(), { ...web({ left }), ...work, read: "spare" })).why;
		expect(await said(24)).toBe(`GitHub lets one network ask 60 questions an hour without signing in. Until ${time} there are 24 left, and reading this history takes about 10.`);
		expect(await said(1)).toContain(`Until ${time} there is 1 left`);
		expect(await said(0)).toContain(`Until ${time} there are none left`);
		// When GitHub cannot even be asked that, there is nothing to say yet.
		expect(await openStory(saved(), { ...web(), ...work, read: "spare" })).toEqual({});
		expect(work.asked).toEqual([]);
	});

	test("does not happen before a page wants it, and always when the learner asks", async () => {
		const codebase = saved();
		await saveCodebase(codebase);
		const work = reader();
		const quiet = web({ left: 60 });
		expect(await openStory(codebase, { ...quiet, ...work })).toEqual({});
		expect(quiet.asked).toEqual([GALLERY]);
		expect(work.asked).toEqual([]);

		await saveStory(codebase.key, STORY);
		const net = web({ left: 0 });
		expect((await openStory(codebase, { ...net, ...work, read: "now" })).story?.readAt).toBe("2026-12-29T12:00:00Z");
		expect(net.asked).toEqual([]);
		expect((await loadStory(codebase.key))?.readAt).toBe("2026-12-29T12:00:00Z");
	});

	test("begins by itself on a forge that does not count questions, without asking what is left", async () => {
		const elsewhere: LocatedRepo[] = [
			{ ...INDEX.repo, kind: "tangled", id: "did:plc:fpp3tb3sxtikwyfxt3pi7gdl" },
			{ ...INDEX.repo, kind: "radicle", owner: null, id: "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG", host: "seed.example.org" },
		];
		for (const repo of elsewhere) {
			const codebase = saved(repo);
			await saveCodebase(codebase);
			const [work, net] = [reader({ ...STORY, repo: codebase.documents.index.repo }), web()];
			expect((await openStory(codebase, { ...net, ...work, read: "spare" })).story?.repo).toMatchObject({ kind: repo.kind, id: repo.id! });
			// The seed that is known to hold it goes to the reader too.
			expect(work.asked).toMatchObject([{ kind: "story", target: targetOf(repo)! }]);
			expect(net.asked).not.toContain(LIMIT);
		}
	});

	test("where nobody can be asked, the page says so", async () => {
		const work = reader();
		expect((await openStory(saved({ ...INDEX.repo, kind: "local", owner: null }), { ...web({ left: 60 }), ...work, read: "now" })).why).toContain("did not come from a forge");
		expect(work.asked).toEqual([]);
	});

	test("a story is not kept for a repository that is gone", async () => {
		await openStory(saved(), { ...web(), ...reader(), read: "now" });
		expect(await loadStory("acme/serve")).toBeUndefined();
	});
});

describe("a page that waits for a history", () => {
	/** Every state it goes through, as a page would show it. */
	function watched(net: ReturnType<typeof web>, work: ReturnType<typeof reader>) {
		const reading = createStoryReading(saved(), { ...net, ...work });
		const seen: string[] = [];
		reading.subscribe(() => seen.push(reading.current().status));
		return { reading, seen };
	}

	test("looks first, and reads once somebody wants it", async () => {
		const work = reader();
		const { reading, seen } = watched(web({ left: 60 }), work);
		expect(reading.current()).toEqual({ status: "looking" });
		reading.look(false);
		await until(() => seen.length === 1);
		expect(work.asked).toEqual([]);
		reading.look(true);
		await until(() => reading.current().status === "ready");
		expect(seen).toEqual(["unread", "reading", "ready"]);
		expect(reading.current().story?.repo.sha).toBe(SHA);
		reading.look(true);
		expect(work.asked).toHaveLength(1);
	});

	test("whoever asks waits for the reading that is under way, and nothing is read twice", async () => {
		const work = reader();
		const { reading } = watched(web({ left: 60 }), work);
		const [first, second] = await Promise.all([reading.ask(), reading.ask()]);
		expect(first.story?.repo.sha).toBe(SHA);
		expect(second).toBe(first);
		expect(work.asked).toHaveLength(1);
		expect(reading.current().status).toBe("ready");
	});

	test("whoever asks while the page starts over is told what came of the later one", async () => {
		const work = reader();
		const { reading } = watched(web({ left: 60 }), work);
		const asked = reading.ask();
		reading.read();
		expect((await asked).story?.repo.sha).toBe(SHA);
		expect(work.asked).toHaveLength(1);
	});

	test("is told why there is none, and can ask again later", async () => {
		const work = reader();
		const net = web({ left: 0 });
		const { reading } = watched(net, work);
		expect((await reading.ask()).why).toContain("there are none left");
		expect(reading.current()).toMatchObject({ status: "unread", why: expect.stringContaining("none left") });
		const limits = () => net.asked.filter((url) => url === LIMIT).length;
		expect(limits()).toBe(1);
		await reading.ask();
		expect(limits()).toBe(2);
	});

	test("keeps the story it has when reading it again fails", async () => {
		const work = reader();
		let isBroken = false;
		const reading = createStoryReading(saved(), { ...web({ left: 60 }), worker: () => { if (isBroken) throw new Error("no room"); return work.worker(); } });
		await reading.ask();
		isBroken = true;
		reading.read();
		await until(() => reading.current().status === "failed");
		expect((await reading.ask()).story?.repo.sha).toBe(SHA);
	});

	test("says nothing more once the page is gone", async () => {
		const { reading, seen } = watched(web({ left: 60 }), reader());
		const asked = reading.ask();
		reading.stop();
		await asked;
		expect(seen).toEqual([]);
	});
});
