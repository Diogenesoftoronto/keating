import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test } from "bun:test";
import { isTold, type RepoChange } from "../../../shared/codebase/index.js";
import { createHistory, historyOf } from "../keating/codebase/history";
import { deleteCodebase, loadHistory, resetCodebaseStore, saveCodebase, saveHistory, type SavedCodebase } from "../keating/codebase/store";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";
import { commit, FILE, id, newestFirst, reader, RECORD, REPO, REQUEST, session } from "./fixtures/codebase-history";

const saved = (sha = SHA): SavedCodebase => ({
	key: "acme/serve", repo: { ...REPO, sha }, ref: null, defaultBranch: "main", description: null, origin: "indexed", languages: ["typescript"], files: 3, lines: 33, stops: 3, questions: 3, savedAt: 1, openedAt: 1, checkedAt: 1,
	documents: { index: { ...INDEX, repo: { ...REPO, sha } }, tour: TOUR, questions: BANK, updates: [], blobs: {} },
});
/** What was kept, once writing it has had time to finish. */
const kept = async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return (await loadHistory("acme/serve")).map(([kind, name]) => `${kind} ${kind === "file" ? name : name.slice(-4)}`); };

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
	resetCodebaseStore();
});

describe("the past of one file", () => {
	test("costs one question, which is asked once however many ask for it", async () => {
		const { asked, reader: source } = reader(newestFirst(3));
		const history = createHistory(REPO, source);
		let heard = 0;
		const leave = history.subscribe(() => { heard += 1; });
		await history.recalled;
		expect(history.isRecalled()).toBe(true);
		expect(history.file(FILE)).toBeUndefined();
		await Promise.all([history.readFile(FILE), history.readFile(FILE)]);
		await history.readFile(FILE);
		expect(asked).toEqual([`commits ${FILE}@${SHA.slice(0, 4)} 1`]);
		const known = history.file(FILE)!;
		expect(known.first?.commit.sha).toBe(id(1));
		expect(known.since.map(({ title }) => title)).toEqual(["Change 3", "Change 2"]);
		expect(known).toMatchObject({ unread: 0, unasked: 0 });
		expect(heard).toBeGreaterThan(0);
		const before = [heard, history.version()];
		leave();
		await history.readDiscussion(known.since[0]!.commit);
		expect(heard).toBe(before[0]!);
		expect(history.version()).toBeGreaterThan(before[1]!);
	});

	test("comes back from the device without asking, and only at the commit it was read at", async () => {
		await saveCodebase(saved());
		const history = createHistory(REPO, reader(newestFirst(2)).reader);
		await history.readFile(FILE);
		await history.readDiscussion(commit(2));
		expect((await kept()).sort()).toEqual([`change ${id(2).slice(-4)}`, `file ${FILE}`]);

		const later = reader([]);
		const again = createHistory(REPO, later.reader);
		await again.recalled;
		expect(again.file(FILE)?.since.map(({ title }) => title)).toEqual(["Change 2"]);
		expect(again.discussion(id(2))?.issues[0]?.number).toBe(12);
		await again.readFile(FILE);
		await again.readDiscussion(commit(2));
		expect(later.asked).toEqual([]);

		// The next commit can have changed the file. What was said about an old change stays true.
		const moved = "f".repeat(40);
		await saveCodebase(saved(moved));
		const next = createHistory({ ...REPO, sha: moved }, later.reader);
		await next.recalled;
		expect(next.file(FILE)).toBeUndefined();
		expect(next.discussion(id(2))).toBeDefined();
		expect(await kept()).toEqual([`change ${id(2).slice(-4)}`]);
	});

	test("goes when the repository goes, and is not kept for one that is not on the shelf", async () => {
		const elsewhere = createHistory(REPO, reader(newestFirst(2)).reader);
		await elsewhere.readFile(FILE);
		expect(await kept()).toEqual([]);
		await saveCodebase(saved());
		await createHistory(REPO, reader(newestFirst(2)).reader).readFile(FILE);
		expect(await kept()).toEqual([`file ${FILE}`]);
		await deleteCodebase("acme/serve");
		expect(await kept()).toEqual([]);
	});

	test("goes with the repository the shelf has no more room for, and leaves its neighbours alone", async () => {
		const other = (name: string, openedAt: number): SavedCodebase => ({ ...saved(), key: `acme/${name}`, repo: { ...REPO, name }, openedAt });
		await saveCodebase(saved());
		await saveCodebase(other("serverless", 2));
		for (const key of ["acme/serve", "acme/serverless"]) await saveHistory(key, [["file", FILE, { sha: SHA }], ["change", id(1), {}]]);
		for (let count = 0; count < 11; count += 1) await saveCodebase(other(`newer-${count}`, 10 + count));
		expect(await loadHistory("acme/serve")).toEqual([]);
		expect(await loadHistory("acme/serverless")).toHaveLength(2);
	});

	test("a file with hundreds of changes says so, and is read further on request", async () => {
		const { asked, reader: source } = reader(newestFirst(250));
		const history = createHistory(REPO, source);
		await history.readFile(FILE);
		expect(history.file(FILE)).toMatchObject({ first: null, unread: 2 });
		await history.readFirst(FILE);
		expect(history.file(FILE)).toMatchObject({ first: { commit: { sha: id(1) } }, unread: 1 });
		await history.readFirst(FILE);
		// The last hundred was read already, so nothing is missing after this one.
		await history.readOlder(FILE);
		await history.readOlder(FILE);
		expect(asked.map((question) => question.at(-1))).toEqual(["1", "3", "2"]);
		const { since, unread } = history.file(FILE)!;
		expect(unread).toBe(0);
		expect(since.map(({ commit: { sha } }) => sha)).toEqual(newestFirst(250).slice(0, -1).map(({ sha }) => sha));
	});

	test("asking why it is there finds its first change too, and what lies between when that was read as well", async () => {
		const { asked, reader: source } = reader(newestFirst(150));
		const history = createHistory(REPO, source);
		await history.readFile(FILE, { toFirst: true });
		expect(asked).toHaveLength(2);
		expect(history.file(FILE)).toMatchObject({ first: { commit: { sha: id(1) } }, unread: 0 });
		expect(history.file(FILE)!.since).toHaveLength(149);

		const short = reader(newestFirst(2));
		await createHistory(REPO, short.reader).readFile(FILE, { toFirst: true });
		expect(short.asked).toHaveLength(1);

		const limited = createHistory(REPO, { ...source, commits: async (path, sha, options) => { if (options?.page) throw new Error("The limit is used up."); return source.commits(path, sha, options); } });
		await limited.readFile(FILE, { toFirst: true });
		expect(limited.file(FILE)).toMatchObject({ first: null, unread: 1 });
		expect(limited.file(FILE)!.since).toHaveLength(100);
	});

	test("what cannot be read can be tried again", async () => {
		const { reader: source } = reader(newestFirst(2));
		let isDown = true;
		const history = createHistory(REPO, { ...source, commits: async (...from) => { if (isDown) throw new Error("GitHub could not be reached."); return source.commits(...from); } });
		await expect(history.readFile(FILE)).rejects.toThrow("could not be reached");
		expect(history.file(FILE)).toBeUndefined();
		isDown = false;
		await history.readFile(FILE);
		expect(history.file(FILE)?.since).toHaveLength(1);
	});
});

describe("what was asked for", () => {
	test("is looked up only for commits that name a record, the newest dozen and the first, and never twice", async () => {
		const { asked, reader: source } = reader(newestFirst(30, (number) => number % 2 ? `Change ${number}\n\n${RECORD}` : undefined));
		const history = createHistory(REPO, source);
		await history.readFile(FILE);
		expect(asked).toEqual([`commits ${FILE}@${SHA.slice(0, 4)} 1`, "sessions 12"]);
		const known = history.file(FILE)!;
		// One request led to them all, so it is told once, with the first of them.
		expect(known.first?.asked[0]?.text).toBe(REQUEST);
		expect(known.first?.also).toHaveLength(11);
		// Those told with it are not in the list, and count all the same.
		expect([known.since.length, known.times]).toEqual([18, 29]);
		expect(known.since.filter(({ asked }) => asked.length)).toEqual([]);
		expect(known.unasked).toBe(3);
		await history.readRequests(FILE);
		await history.readRequests(FILE);
		expect(asked.slice(2)).toEqual(["sessions 3"]);
		expect(history.file(FILE)!.unasked).toBe(0);
	});

	test("is not offered again where the records are not public", async () => {
		const { asked, reader: source } = reader(newestFirst(40, (number) => `Change ${number}\n\n${RECORD}`), { sessions: async () => [] });
		const history = createHistory(REPO, source);
		await history.readFile(FILE);
		expect(history.file(FILE)!.unasked).toBe(0);
		expect(asked).toHaveLength(1);
	});

	test("counts only where the session changed this file, and a failure to read it hides nothing else", async () => {
		const commits = newestFirst(3, (number) => number === 3 ? `Change 3\n\n${RECORD}` : undefined);
		const other = createHistory(REPO, reader(commits, { sessions: async (list) => list.map(({ sha }) => session(sha, ["README.md"])) }).reader);
		await other.readFile(FILE);
		expect(other.file(FILE)!.since.some(isTold)).toBe(false);
		const broken = createHistory(REPO, reader(commits, { sessions: async () => { throw new Error("no connection"); } }).reader);
		await broken.readFile(FILE);
		expect(broken.file(FILE)!.since).toHaveLength(2);
	});
});

describe("the changes that wrote some lines", () => {
	const versions = ["one = 1", "one = 1\ntwo = 2", "one = 1\ntwo = 2\nthree = 3"];
	const commits = [commit(3, "Add three, because two was not enough"), commit(2), commit(1)];
	const text = async (_: string, sha: string) => versions[Number.parseInt(sha, 16) - 1] ?? null;

	test("are found by comparing versions, with the reason for each", async () => {
		const history = createHistory(REPO, reader(commits, { text }).reader);
		expect(history.lines(FILE, { startLine: 1, endLine: 3 })).toBeUndefined();
		await history.readLines(FILE, { startLine: 1, endLine: 3 }, versions[2]!);
		const known = history.lines(FILE, { startLine: 1, endLine: 3 })!;
		expect(known.since.map(({ change, lines, began }) => [change.commit.sha, lines, began])).toEqual([
			[id(3), [{ startLine: 3, endLine: 3 }], false], [id(2), [{ startLine: 2, endLine: 2 }], false], [id(1), [{ startLine: 1, endLine: 1 }], true],
		]);
		expect(isTold(known.since[0]!.change)).toBe(true);
		expect(known).toMatchObject({ before: [], older: [], unsure: [] });
		// Three lines that declare nothing did not come with anything either.
		expect(known).not.toContainAnyKeys(["name", "first"]);
	});

	describe("that are a function", () => {
		const area = { startLine: 1, endLine: 3 };
		const past = ["const first = 1;", "function area(size) {\n\tconst sides = 2;\n}\nconst first = 1;", "function area(size) {\n\treturn size * size;\n}\nconst first = 1;", "export function area(size) {\n\treturn size * size;\n}\nconst first = 1;"];
		const seen = async (_: string, sha: string) => past[Number.parseInt(sha, 16) - 1] ?? null;
		const changed = [commit(4, `Let others use it\n\n${RECORD}`), commit(3), commit(2, `Say how large it is\n\n${RECORD}`), commit(1)];

		test("begin with the change it came with, although none of its words are left", async () => {
			const { asked, reader: source } = reader(changed, { text: seen });
			const history = createHistory(REPO, source);
			await history.readLines(FILE, area, past[3]!);
			const { name, first, since, before } = history.lines(FILE, area)!;
			expect([name, first!.change.title, first!.lines, first!.began]).toEqual(["area", "Say how large it is", [], false]);
			expect(since.map(({ change, lines }) => [change.title, lines])).toEqual([["Let others use it", [{ startLine: 1, endLine: 1 }]], ["Change 3", [{ startLine: 2, endLine: 2 }]]]);
			expect(before).toEqual([]);
			// The request behind two of them stays with the one it came with.
			expect([first!.change.asked[0]?.text, since[0]!.askedWith]).toEqual([REQUEST, "Say how large it is"]);
			expect(asked).toEqual([`commits ${FILE}@${SHA.slice(0, 4)} 1`, "sessions 2"]);
		});

		test("tell what some of its lines were part of before", async () => {
			const taken = ["function draw() {\n\tconst size = find();\n\treturn size * size;\n}", "function area(size) {\n\treturn size * size;\n}\nfunction draw() {\n\tconst size = find();\n\treturn area(size);\n}"];
			const history = createHistory(REPO, reader([commit(2), commit(1)], { text: async (_, sha) => taken[Number.parseInt(sha, 16) - 1] ?? null }).reader);
			await history.readLines(FILE, area, taken[1]!);
			const { first, since, before } = history.lines(FILE, area)!;
			expect([first!.change.title, since, before.map(({ change, lines, began }) => [change.title, lines, began])]).toEqual(["Change 2", [], [["Change 1", [{ startLine: 2, endLine: 2 }], true]]]);
		});

		test("say so when it is older than what was read, and are looked for again after more was read", async () => {
			const long = newestFirst(150);
			const history = createHistory(REPO, reader(long, { text: async (_, sha) => Number.parseInt(sha, 16) < 20 ? past[0]! : past[3]! }).reader);
			await history.readLines(FILE, area, past[3]!);
			expect(history.lines(FILE, area)).toMatchObject({ name: "area", first: null, since: [], before: [] });
			await history.readOlder(FILE);
			// The page that asked for more keeps what it has until the answer is there.
			expect(history.lines(FILE, area)).toMatchObject({ name: "area", first: null });
			await history.readLines(FILE, area, past[3]!);
			expect(history.lines(FILE, area)!.first!.change.commit.sha).toBe(id(20));
		});
	});

	test("a request behind two of them is told with the earlier one, and named with the other", async () => {
		const asked = [commit(3, `Add three\n\n${RECORD}`), commit(2, `Add two\n\n${RECORD}`), commit(1)];
		const history = createHistory(REPO, reader(asked, { text }).reader);
		await history.readLines(FILE, { startLine: 2, endLine: 3 }, versions[2]!);
		const { since } = history.lines(FILE, { startLine: 2, endLine: 3 })!;
		expect(since.map(({ change, askedWith }) => [change.title, change.asked.length, askedWith])).toEqual([["Add three", 0, "Add two"], ["Add two", 1, undefined]]);
	});

	test("reading them stops when the learner leaves", async () => {
		const controller = new AbortController();
		const history = createHistory(REPO, reader(commits, { text: async (path, sha, signal) => { controller.abort(new Error("left")); signal?.throwIfAborted(); return text(path, sha); } }).reader);
		await expect(history.readLines(FILE, { startLine: 1, endLine: 3 }, versions[2]!, controller.signal)).rejects.toThrow("left");
		expect(history.lines(FILE, { startLine: 1, endLine: 3 })).toBeUndefined();
	});
});

describe("a change under review", () => {
	const change: RepoChange = {
		kind: "pull", number: 14, title: "Close the port on shutdown", body: "Fixes #12", author: "mira", date: "2026-03-01T00:00:00Z", url: "https://github.com/acme/serve/pull/14", state: "merged", from: id(1), to: id(3),
		files: [{ path: FILE, status: "modified", additions: 4, deletions: 1 }], commits: [commit(2, `Close it\n\n${RECORD}`), commit(3)],
	};

	test("shows its author's words at once, and the problem and the request after they were read", async () => {
		await saveCodebase(saved());
		const { asked, reader: source } = reader([], { sessions: async (list) => list.filter(({ message }) => message.includes(RECORD)).map(({ sha }) => session(sha)) });
		const history = createHistory(REPO, source);
		expect(history.review(change)).toMatchObject({ title: "Close the port on shutdown", problem: null, asked: [] });
		await history.readReview(change);
		const why = history.review(change);
		expect(why.problem?.text).toContain("the port is still in use");
		expect(why.asked[0]?.text).toBe(REQUEST);
		await history.readReview(change);
		expect(asked).toEqual(["issues"]);
		expect(await kept()).toEqual(["change l:14"]);
	});

	test("one that is still open is read again next time, and a commit shares what the note beside the code found", async () => {
		await saveCodebase(saved());
		const { asked, reader: source } = reader([]);
		const history = createHistory(REPO, source);
		await history.readReview({ ...change, state: "open" });
		expect(await kept()).toEqual([]);
		await history.readDiscussion(commit(3));
		await history.readReview({ ...change, kind: "commit", number: null, state: null, commits: [commit(3)] });
		expect(asked.filter((question) => question.startsWith("discussion"))).toHaveLength(1);
	});

	test("the request is shown although the issue could not be read", async () => {
		const history = createHistory(REPO, reader([], { issues: async () => { throw new Error("limit"); } }).reader);
		await expect(history.readReview(change)).rejects.toThrow("limit");
		expect(history.review(change).asked).toHaveLength(1);
	});
});

test("there is a history only where the forge can say what changed a file, and one for each commit on screen", () => {
	expect(historyOf({ ...REPO, kind: "radicle", owner: null })).toBeUndefined();
	expect(historyOf({ ...REPO, kind: "memory", owner: null })).toBeUndefined();
	expect(historyOf(REPO)).toBe(historyOf({ ...REPO })!);
	expect(historyOf({ ...REPO, sha: "e".repeat(40) })).not.toBe(historyOf(REPO)!);
});
