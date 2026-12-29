import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { isTold, type RepoChange, type WhyReader } from "../../../shared/codebase/index.js";
import { createHistory, historyOf } from "../keating/codebase/history";
import { deleteCodebase, loadHistory, resetCodebaseStore, saveCodebase, saveHistory, type SavedCodebase } from "../keating/codebase/store";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";
import { commit, FILE, id, movedReader, newestFirst, reader, RECORD, REPO, REQUEST, session, walkedReader } from "./fixtures/codebase-history";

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

		// What an earlier version of this page kept in another form is read again.
		await saveHistory("acme/serve", [["file", FILE, { sha: moved, commits: newestFirst(2), read: 1, pages: 1 }]]);
		const newer = createHistory({ ...REPO, sha: moved }, later.reader);
		await newer.recalled;
		expect(newer.file(FILE)).toBeUndefined();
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

		const limited = createHistory(REPO, { ...source, commits: async (path, sha, { page = 1 } = {}) => { if (page > 1) throw new Error("The limit is used up."); return source.commits(path, sha); } });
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

describe("a file that had other names", () => {
	const numbers = (from: number, to: number) => newestFirst(from).slice(0, from - to + 1);
	/** Written as lib/server.ts, moved to server.ts by change 3 and to where it is now by change 5. */
	const NAMES = [[FILE, numbers(6, 5)], ["server.ts", numbers(4, 3)], ["lib/server.ts", numbers(2, 1)]] as const;
	const at = SHA.slice(-4);

	test("is followed to the change it came with, and the changes under every name are one list", async () => {
		const { asked, reader: source } = movedReader(NAMES);
		const history = createHistory(REPO, source);
		await history.readFile(FILE, { toFirst: true });
		const { first, renamed, since, times, unread, mayBeOlder } = history.file(FILE)!;
		expect([first!.title, first!.path, renamed!.title]).toEqual(["Change 1", "lib/server.ts", "Change 5"]);
		expect(since.map(({ title, path }) => [title, path])).toEqual([["Change 6", FILE], ["Change 5", FILE], ["Change 4", "server.ts"], ["Change 3", "server.ts"], ["Change 2", "lib/server.ts"]]);
		expect([times, unread, mayBeOlder]).toEqual([5, 0, false]);
		// It came with the first commit there is, so nobody has to ask what it was called before that.
		expect(asked).toEqual([`commits ${FILE}@${at} 1`, `name ${FILE}@0005`, "commits server.ts@0004 1", "name server.ts@0003", "commits lib/server.ts@0002 1"]);
	});

	test("is not taken for new before somebody has looked, and that is done once", async () => {
		const { asked, reader: source } = movedReader([[FILE, numbers(6, 5)]]);
		const history = createHistory(REPO, source);
		await history.readFile(FILE);
		expect(history.file(FILE)).toMatchObject({ first: { title: "Change 5" }, mayBeOlder: true });
		await history.readFile(FILE, { toFirst: true });
		await history.readFirst(FILE);
		expect(history.file(FILE)).toMatchObject({ first: { title: "Change 5" }, mayBeOlder: false });
		expect(history.file(FILE)).not.toHaveProperty("renamed");
		expect(asked).toEqual([`commits ${FILE}@${at} 1`, `name ${FILE}@0005`]);
	});

	test("is shown as far as it was read when the questions are used up, and followed further later", async () => {
		let left = 3;
		const { reader: source } = movedReader(NAMES);
		const limited = <Args extends unknown[], Answer>(work: (...args: Args) => Promise<Answer>) => async (...args: Args) => { if (!left) throw new Error("The limit is used up."); left -= 1; return work(...args); };
		await saveCodebase(saved());
		const history = createHistory(REPO, { ...source, commits: limited(source.commits), nameBefore: limited(source.nameBefore) });
		await history.readFile(FILE, { toFirst: true });
		expect(history.file(FILE)).toMatchObject({ first: { title: "Change 3", path: "server.ts" }, renamed: { title: "Change 5" }, mayBeOlder: true, times: 3 });
		await expect(history.readFirst(FILE)).rejects.toThrow("used up");
		expect(history.file(FILE)).toMatchObject({ first: { title: "Change 3" }, mayBeOlder: true });
		// Another visit goes on from there.
		await kept();
		const { asked, reader: later } = movedReader(NAMES);
		const again = createHistory(REPO, later);
		await again.recalled;
		expect(again.file(FILE)).toMatchObject({ first: { title: "Change 3" }, times: 3 });
		await again.readFirst(FILE);
		expect(again.file(FILE)).toMatchObject({ first: { title: "Change 1" }, mayBeOlder: false });
		expect(asked).toEqual(["name server.ts@0003", "commits lib/server.ts@0002 1"]);
	});

	test("has the request behind each change that the session made under the name of that time", async () => {
		const names = [[FILE, numbers(3, 3)], ["server.ts", [commit(2, `Answer on another port\n\n${RECORD}`), commit(1)]]] as const;
		for (const [file, asked] of [["server.ts", 1], [FILE, 0]] as const) {
			const history = createHistory(REPO, movedReader(names, { sessions: async (list) => list.map(({ sha }) => session(sha, [file])) }).reader);
			await history.readFile(FILE, { toFirst: true });
			expect(history.file(FILE)!.since[1]!.asked).toHaveLength(asked);
		}
	});

	test("is one list however it is read, without a change twice or out of order, and no page is asked for twice", async () => {
		const steps = { first: (history: ReturnType<typeof createHistory>) => history.readFirst(FILE), older: (history: ReturnType<typeof createHistory>) => history.readOlder(FILE), file: (history: ReturnType<typeof createHistory>) => history.readFile(FILE, { toFirst: true }) };
		const forges = { "numbers its pages": (names: Parameters<typeof movedReader>[0]) => movedReader(names, { size: 3 }), "has to be walked": walkedReader, "can look for the first": (names: Parameters<typeof movedReader>[0]) => walkedReader(names, { isFound: true }) };
		await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 11 }), { minLength: 1, maxLength: 4 }), fc.array(fc.array(fc.constantFrom(...Object.values(steps)), { minLength: 1, maxLength: 3 }), { maxLength: 8 }), fc.constantFrom(...Object.values(forges)), async (counts, rounds, forge) => {
			let newest = counts.reduce((sum, count) => sum + count, 0);
			const all = newestFirst(newest);
			const names = counts.map((count, place) => { newest -= count; return [place ? `name-${place}.ts` : FILE, numbers(newest + count, newest + 1)] as const; });
			const { asked, reader: source } = forge(names);
			const history = createHistory(REPO, source);
			await history.readFile(FILE);
			const look = () => {
				const { first, since, times, unread } = history.file(FILE)!;
				expect(since.map(({ title }) => title)).toEqual(all.slice(0, times).map(({ message }) => message));
				if (first) expect(names.map(([, commits]) => commits.at(-1)!.sha)).toContain(first.commit.sha);
				if (first && !unread) expect(first.commit.sha).toBe(all[times]!.sha);
				expect(new Set(asked).size).toBe(asked.length);
			};
			// Several at once, as when a learner does not wait for the answer.
			for (const round of rounds) { await Promise.all(round.map((step) => step(history))); look(); }
			for (let more = 0; more < 20 || (more < 100 && history.file(FILE)!.unread); more += 1) await steps[more % 2 ? "older" : "first"](history);
			look();
			expect(history.file(FILE)).toMatchObject({ first: { commit: { sha: id(1) }, path: names.at(-1)![0] }, times: all.length - 1, unread: 0, mayBeOlder: false });
			for (const [path, commits] of names) for (const { sha } of commits) expect([...history.file(FILE)!.since, history.file(FILE)!.first!].find(({ commit }) => commit.sha === sha)!.path).toBe(path);
		}), { numRuns: 60 });
	});

	test("is followed on a forge that does not say how many changes there are, and to its beginning at once where that can be looked for", async () => {
		const names = [[FILE, numbers(20, 6)], ["server.ts", numbers(5, 1)]] as const;
		const walked = walkedReader(names);
		const history = createHistory(REPO, walked.reader);
		await history.readFile(FILE, { toFirst: true });
		// It walks a few pages in one go. The rest is offered.
		expect(walked.asked.map((question) => question.split(" ").at(-1))).toEqual(["1", "2", "3", "4", "5", "6"]);
		expect(history.file(FILE)).toMatchObject({ first: null, times: 10, unread: 1 });
		await history.readFirst(FILE);
		expect(history.file(FILE)).toMatchObject({ first: { title: "Change 1", path: "server.ts" }, renamed: { title: "Change 6" }, times: 19, unread: 0, mayBeOlder: false });

		const found = walkedReader(names, { isFound: true });
		const direct = createHistory(REPO, found.reader);
		await direct.readFile(FILE, { toFirst: true });
		expect(found.asked).toEqual([`commits ${FILE}@${at} 1`, `first ${FILE}@${at}`, `name ${FILE}@0006`, "commits server.ts@0005 1", "first server.ts@0005"]);
		// What lies between was not read, and the page says so.
		expect(direct.file(FILE)).toMatchObject({ first: { title: "Change 1", path: "server.ts" }, renamed: { title: "Change 6" }, times: 3, unread: 2, mayBeOlder: false });
	});

	test("is walked back to its beginning where that was looked for in vain", async () => {
		const { asked, reader: source } = walkedReader([[FILE, numbers(9, 1)]], { first: async () => null });
		const history = createHistory(REPO, source);
		await history.readFile(FILE, { toFirst: true });
		expect(history.file(FILE)).toMatchObject({ first: { title: "Change 1" }, times: 8, unread: 0 });
		expect(new Set(asked).size).toBe(asked.length);
	});

	describe("in the search for a function", () => {
		const area = { startLine: 1, endLine: 3 };
		const written = "function area(size) {\n\treturn size * size;\n}\n";
		/** What the file held at each change, and what it was called then. */
		const past = (first: number): WhyReader["text"] => async (path, sha) => {
			const number = Number.parseInt(sha, 16);
			const name = NAMES.find(([, commits]) => commits.some((one) => one.sha === sha))?.[0];
			return name !== path ? null : number >= first ? `${written}const last = ${number};` : `const last = ${number};`;
		};

		test("is followed by itself when the function came with it, and not when it came later", async () => {
			const { asked, reader: source } = movedReader(NAMES, { text: past(2) });
			const history = createHistory(REPO, source);
			await history.readLines(FILE, area, written);
			const { first, since, older } = history.lines(FILE, area)!;
			expect([first!.change.title, first!.change.path, first!.began, since, older]).toEqual(["Change 2", "lib/server.ts", false, [], []]);
			// What came to light about the file on the way is there too.
			expect(history.file(FILE)).toMatchObject({ first: { title: "Change 1" }, renamed: { title: "Change 5" }, mayBeOlder: false });
			expect(asked).toHaveLength(5);

			const late = movedReader(NAMES, { text: past(6) });
			const other = createHistory(REPO, late.reader);
			await other.readLines(FILE, area, written);
			expect(other.lines(FILE, area)!.first!.change.title).toBe("Change 6");
			expect(late.asked).toHaveLength(1);
			expect(other.file(FILE)).toMatchObject({ first: { title: "Change 5" }, mayBeOlder: true });
		});

		test("is found in one go when that is asked for, however many changes lie between, within six more questions", async () => {
			const names = [[FILE, numbers(450, 201)], ["old.ts", numbers(200, 1)]] as const;
			const text = (first: number): WhyReader["text"] => async (path, sha) => { const number = Number.parseInt(sha, 16); return path !== (number > 200 ? FILE : "old.ts") ? null : number >= first ? `${written}const last = ${number};` : `const last = ${number};`; };
			const { asked, reader: source } = movedReader(names, { text: text(20) });
			const history = createHistory(REPO, source);
			await history.readLines(FILE, area, written);
			expect([history.lines(FILE, area)!.first, asked.length]).toEqual([null, 1]);
			await history.readLines(FILE, area, written, { toFirst: true });
			expect(history.lines(FILE, area)!.first!.change).toMatchObject({ title: "Change 20", path: "old.ts" });
			// Two more hundreds under this name, the name before it with its latest hundred, and the hundred before that.
			expect(asked).toHaveLength(6);
			await history.readLines(FILE, area, written, { toFirst: true });
			expect(asked).toHaveLength(6);

			const endless = movedReader([[FILE, numbers(1500, 1)]], { text: async (path, sha) => Number.parseInt(sha, 16) >= 20 ? written : "" });
			const long = createHistory(REPO, endless.reader);
			await long.readLines(FILE, area, written, { toFirst: true });
			expect([long.lines(FILE, area)!.first, endless.asked.length]).toEqual([null, 7]);
			await long.readLines(FILE, area, written, { toFirst: true });
			await long.readLines(FILE, area, written, { toFirst: true });
			expect(long.lines(FILE, area)!.first!.change.title).toBe("Change 20");
		});

		test("counts as older once the file is known to be, until it is looked for again", async () => {
			let isDown = true;
			const { reader: source } = movedReader(NAMES, { text: past(1) });
			const history = createHistory(REPO, { ...source, nameBefore: async (...from) => { if (isDown) throw new Error("The limit is used up."); return source.nameBefore(...from); } });
			await history.readLines(FILE, area, written);
			expect(history.lines(FILE, area)).toMatchObject({ first: { change: { title: "Change 5" }, began: true }, older: [] });
			await expect(history.readLines(FILE, area, written, { toFirst: true })).rejects.toThrow("used up");
			isDown = false;
			await history.readFirst(FILE);
			expect(history.lines(FILE, area)).toMatchObject({ first: null, since: [], older: [{ startLine: 1, endLine: 2 }] });
			await history.readLines(FILE, area, written);
			expect(history.lines(FILE, area)).toMatchObject({ first: { change: { title: "Change 1", path: "lib/server.ts" }, began: true }, older: [] });
		});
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

	test("are looked for in no more versions than a small server should be asked for", async () => {
		// Every change adds a line, so each of them has to be told apart from its neighbours.
		const grown = (number: number) => Array.from({ length: number }, (_, line) => `call(${line}, true)`).join("\n");
		const looked = async (more: Partial<WhyReader>) => {
			const { asked, reader: source } = reader(newestFirst(80), { text: async (_, sha) => { asked.push("text"); return grown(Number.parseInt(sha, 16)); }, ...more });
			await createHistory(REPO, source).readLines(FILE, { startLine: 1, endLine: 80 }, grown(80));
			return asked.filter((question) => question === "text").length;
		};
		expect([await looked({}), await looked({ versions: 9 })]).toEqual([60, 9]);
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
		await expect(history.readLines(FILE, { startLine: 1, endLine: 3 }, versions[2]!, { signal: controller.signal })).rejects.toThrow("left");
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
	for (const kind of ["local", "memory"] as const) expect(historyOf({ ...REPO, kind, owner: null })).toBeUndefined();
	expect(historyOf({ ...REPO, kind: "tangled", id: `did:plc:${"a".repeat(24)}` })).toMatchObject({ forge: "Tangled" });
	expect(historyOf({ ...REPO, kind: "radicle", owner: null, id: "rad:z2UcCU1LgMshWvXj6hXSDDrwB8q8M" })).toMatchObject({ forge: "Radicle" });
	expect(historyOf(REPO)).toBe(historyOf({ ...REPO })!);
	expect(historyOf({ ...REPO, sha: "e".repeat(40) })).not.toBe(historyOf(REPO)!);
});
