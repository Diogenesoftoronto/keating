/** What Radicle's seeds know about one file, read from recorded replies about radicle-job, and from a made-up history for what that one does not have. Never touches the network. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { RADICLE_SEEDS } from "../shared/codebase/radicle-seeds.js";
import { RepoSourceError } from "../shared/codebase/source.js";
import { createRadicleWhyReader } from "../shared/codebase/why/radicle.js";
import { createWhyReader, type WhyCommit, type WhyReader } from "../shared/codebase/why/reader.js";
import { histories, hourOf, idOf, madeHistory, type MadeCommit, type Step } from "./fixtures/codebase/made-history.js";
import { recorded, replay, type Replies, type Reply } from "./fixtures/codebase/replay.js";

const RID = "rad:z2UcCU1LgMshWvXj6hXSDDrwB8q8M";
const HEAD = "a9b07aabaa2fedd1ba889c5b15534707af842b44";
const FILE = "src/index.rs";
const [OAK, OTHER] = RADICLE_SEEDS;
const api = (host: string, path = "") => `https://${host}/api/v1/repos/${RID}${path}`;
const KEPT = recorded("radicle-job");
const all = (KEPT[api(OAK, "/patches?status=all&perPage=500&page=0")] as { json: Array<{ state: { status: string } }> }).json;
/** The recording has every patch. A seed that is asked for the merged ones sends those of them, in the same order. */
const MERGED: Replies = { [api(OAK, "/patches?status=merged&perPage=100&page=0")]: { json: all.filter(({ state }) => state.status === "merged") } };
/** What was asked about: a file, a commit, the list of commits, patches, issues. */
const kindOf = (url: string) => /\/raw\//.test(url) ? "raw" : /\/(blob|commits|patches|issues)\b(\?|\/)/.exec(url)?.slice(1).join("").replace(/\/$/, "") ?? "repository";

const reasonOf = (work: Promise<unknown>) => work.then(() => { throw new Error("It should have failed."); }, (error: unknown) => error as RepoSourceError);
const numbers = (commits: ReadonlyArray<{ sha: string }>) => commits.map(({ sha }) => Number.parseInt(sha.slice(0, 8), 16));

/** Everything that is listed about a file, page by page. `next` gives the reader for each page. */
async function walk(next: () => WhyReader, path: string, sha: string) {
  const known: WhyCommit[] = [];
  const sizes: number[] = [];
  for (let page = 1; ; page += 1) {
    const { commits, pages } = await next().commits(path, sha, { page, known: [...known] });
    known.push(...commits);
    sizes.push(commits.length);
    if (pages <= page) return { known, sizes };
    if (page > 100) throw new Error("It never comes to an end.");
  }
}

describe("the changes to a file on Radicle", () => {
  const start = () => { const { fetch, asked } = replay({ ...KEPT, ...MERGED }); return { asked, reader: createRadicleWhyReader({ id: RID, name: "radicle-job" }, { fetch }) }; };

  test("are walked from each to the one before, with one question for each and one to see that there are no more", async () => {
    const { reader, asked } = start();
    const { commits, pages } = await reader.commits(FILE, HEAD);
    expect(pages).toBe(1);
    expect(commits).toMatchObject([
      { sha: "2e6c3150b7c5e22663285ee81f0ee1d66726bc2a", parent: "4f2d2c6f15b9493baeea14bc30df636549c4ae25", parents: 1, author: "Rūdolfs Ošiņš", date: "2026-12-14T12:25:26Z", url: `https://radicle.network/nodes/${OAK}/${RID}/commits/2e6c3150b7c5e22663285ee81f0ee1d66726bc2a` },
      { sha: "3490f3ff11854b170fad38882e69feaf9213dc9b", parent: "29a277945e6e4bd067fff0b3bd6ee7f1e2a4acf9", message: expect.stringContaining("which gets slow on repositories that run CI on every commit.") },
    ]);
    expect(asked.map(kindOf)).toEqual(["blob", "blob", "blob"]);
    expect(JSON.stringify(KEPT)).toContain("someone@example.org");
    expect(JSON.stringify(commits)).not.toContain("@");
    expect(reader).toMatchObject({ forge: "Radicle", versions: 24 });
    // Seeds count nothing, so the note has no limit to speak of.
    expect(reader.hourly).toBeUndefined();
    expect(await reader.sessions(commits)).toEqual([]);
  });

  test("the text of each version came with them, and the whole commit tells whether the file had another name", async () => {
    const { reader, asked } = start();
    const { commits: [latest, first] } = await reader.commits(FILE, HEAD);
    expect(await reader.text(FILE, latest!.sha)).toStartWith("//! Find the jobs of a commit");
    expect(await reader.nameBefore(FILE, first!.sha)).toBeNull();
    expect(asked.slice(3).map(kindOf)).toEqual(["commits"]);
  });

  test("both commits of a patch are known by it, also the one with another title, for two questions in all", async () => {
    const { reader, asked } = start();
    const { commits } = await reader.commits(FILE, HEAD);
    for (const commit of commits) {
      const { pull, issues } = await reader.discussion(commit);
      expect(pull).toMatchObject({ kind: "pull", number: "b26594a7ac78fa99e44122690d700b66625f3eb5", state: "merged", title: "feat: add an index of jobs by commit", author: "rudolfs", closedAt: "2026-12-14T14:30:04Z" });
      expect(Object.keys(pull!)).not.toContain("head");
      expect(issues).toEqual([]);
    }
    expect(asked.slice(3).map(kindOf)).toEqual(["patches?", "commits?"]);
  });
});

/* A made-up repository. */
const RIM = "z6MkgEMYod7Hxfy9qCvDv5hYHkZ4ciWmLFgfvm3Wn1b2w2FV";
interface Patch { title?: string; body?: string; base: number; head: number; opened?: number; status?: string; later?: Array<[base: number, head: number]> }
interface Made {
  steps: readonly Step[];
  patches?: readonly Patch[];
  issues?: Readonly<Record<string, string>>;
  /** The last commit that has reached a seed. */
  behind?: Readonly<Record<string, number>>;
  /** Questions that get no answer. */
  silent?: RegExp;
}
const issueId = (number: number) => number.toString(16).padStart(40, "e");
const seconds = (number: number) => Date.parse(hourOf(number)) / 1000;

function seeds({ steps, patches = [], issues = {}, behind = {}, silent }: Made) {
  const history = madeHistory(steps);
  const juno = { name: "Juno Reyes", email: "juno@example.org" };
  const told = ({ sha, message, number, parents }: MadeCommit) => { const [summary, ...rest] = message.split("\n\n"); return { id: sha, author: juno, summary, description: rest.join("\n\n"), parents, committer: { ...juno, time: seconds(number) } }; };
  const sent = patches.map(({ title = "A patch", body = "", base, head, opened = head, status = "merged", later = [] }, at) => ({
    id: idOf(0xa0000 + at), title, author: { id: `did:key:${RIM}`, alias: "juno" }, state: { status }, labels: [],
    merges: status === "merged" ? [{ author: { alias: "tove" }, commit: idOf(head), timestamp: seconds(head + 1), revision: "first" }] : [],
    revisions: [{ id: "first", base: idOf(base), oid: idOf(head), description: body, timestamp: seconds(opened) }, ...later.map(([from, to], index) => ({ id: `later ${index}`, base: idOf(from), oid: idOf(to), description: "", timestamp: seconds(to) }))],
  })).sort((a, b) => b.revisions[0]!.timestamp - a.revisions[0]!.timestamp);
  const { fetch, asked } = replay({}, (url): Reply | Error => {
    if (silent?.test(url)) return { status: 502, text: "" };
    const { host, pathname, searchParams } = new URL(url);
    const at = (sha: string) => { const commit = history.at(sha); return commit && commit.number <= (behind[host] ?? Infinity) ? commit : undefined; };
    const [limit, page] = [Number(searchParams.get("perPage")), Number(searchParams.get("page"))];
    const missing: Reply = { status: 404, json: { error: "Not Found", code: 404 } };
    const [, raw, sha, path] = /^\/raw\/[^/]+\/([0-9a-f]+)\/(.+)$/.exec(pathname) ? ["", true, ...pathname.split("/").slice(3, 4), pathname.split("/").slice(4).join("/")] as const : [];
    if (raw) { const text = at(sha!)?.files.get(decodeURIComponent(path!)); return text === undefined ? { status: 404, text: "" } : { text }; }
    const place = pathname.replace(`/api/v1/repos/${RID}`, "").split("/").slice(1);
    if (place[0] === "blob") {
      const [commit, name] = [at(place[1]!), decodeURIComponent(place.slice(2).join("/"))];
      const content = commit?.files.get(name);
      return content === undefined ? missing : { json: { binary: false, name: name.split("/").at(-1), path: name, content, lastCommit: told(history.changes(name, commit!.sha)[0]!) } };
    }
    if (place[0] === "commits" && !place[1]) { const from = at(searchParams.get("parent")!); return from ? { json: history.log(from.sha).slice(page * limit, (page + 1) * limit).map(told) } : missing; }
    if (place[0] === "commits") {
      const commit = at(place[1]!);
      return commit ? { json: { commit: told(commit), diff: { files: [...history.renames(commit.parents[0]!, commit.sha)].map(([now, was]) => was === null ? { status: "added", path: now } : was === now ? { status: "modified", path: now } : { status: "moved", oldPath: was, newPath: now }) } } } : missing;
    }
    if (place[0] === "patches" && searchParams.get("status") === "merged") return { json: sent.filter(({ state }) => state.status === "merged").slice(page * limit, (page + 1) * limit) };
    if (place[0] === "issues") { const title = issues[place[1]!]; return title === undefined ? missing : { json: { id: place[1], title, author: { alias: "tove" }, state: { status: "closed" }, labels: [], discussion: [{ author: { alias: "tove" }, body: "It goes wrong.", timestamp: seconds(1) }] } }; }
    return new Error(`Nobody should ask ${url}`);
  });
  return { history, asked, reader: () => createRadicleWhyReader({ id: RID, name: "thing" }, { fetch }) };
}
/** A commit for each number up to `count`, of which `which` write the file. */
const lines = (count: number, which: (number: number) => boolean = () => true): Step[] => Array.from({ length: count }, (_, at) => ({ write: { [which(at + 1) ? "a.ts" : "b.ts"]: `text ${at + 1}` } }));

describe("a file with many changes on Radicle", () => {
  test("is told ten changes at a time, and whether there are more is known from looking behind the tenth", async () => {
    const { reader, asked } = seeds({ steps: lines(25) });
    const one = reader();
    const page = await one.commits("a.ts", idOf(25));
    expect([numbers(page.commits), page.pages, asked.length]).toEqual([[25, 24, 23, 22, 21, 20, 19, 18, 17, 16], 2, 11]);
    const next = await one.commits("a.ts", idOf(25), { page: 2, known: page.commits });
    // What was seen behind the tenth is not asked for again.
    expect([numbers(next.commits), next.pages, asked.length]).toEqual([[15, 14, 13, 12, 11, 10, 9, 8, 7, 6], 3, 21]);
    const exact = seeds({ steps: lines(30, (number) => number > 20) });
    expect((await walk(exact.reader, "a.ts", idOf(30))).sizes).toEqual([10]);
  });

  test("whatever its history, every change is listed once, the latest first, also by a reader that knows nothing but what was listed before", async () => {
    await fc.assert(fc.asyncProperty(histories(45), fc.boolean(), async ({ steps, head }, isFresh) => {
      const { reader, history } = seeds({ steps });
      const one = reader();
      const { known } = await walk(isFresh ? reader : () => one, "a.ts", head);
      expect(numbers(known)).toEqual(numbers(history.changes("a.ts", head)));
    }), { numRuns: 120 });
  });

  test("the change it came with is found by halves", async () => {
    const { reader, asked } = seeds({ steps: lines(900, (number) => number > 70) });
    const one = reader();
    const { commits } = await one.commits("a.ts", idOf(900));
    asked.length = 0;
    expect(numbers([(await one.first!("a.ts", idOf(900), { known: commits }))!])).toEqual([71]);
    expect(asked.filter((url) => kindOf(url) === "commits?")).toHaveLength(1);
    expect(asked.length).toBeLessThan(14);
    // Most of a file's history is in the first commit of a repository that was brought here whole.
    const old = seeds({ steps: lines(900) });
    expect(numbers([(await old.reader().first!("a.ts", idOf(900)))!])).toEqual([1]);
    expect(old.asked.map(kindOf)).toEqual(["commits?", "blob"]);
  });

  test("and on the side it came from when it came with a merge", async () => {
    const steps: Step[] = [...lines(4, () => false), { on: [2], write: { "a.ts": "new" } }, { on: [5], write: { "a.ts": "newer" } }, { on: [4, 6] }, { write: { "a.ts": "newest" } }];
    expect(numbers([(await seeds({ steps }).reader().first!("a.ts", idOf(8)))!])).toEqual([5]);
  });

  test("whatever its history, that is a change which made the file where it was not before", async () => {
    await fc.assert(fc.asyncProperty(histories(60), async ({ steps, head }) => {
      const { reader, history } = seeds({ steps });
      const all = history.changes("a.ts", head);
      const first = await reader().first!("a.ts", head);
      if (!all.length) { expect(first).toBeNull(); return; }
      expect(numbers(all)).toContain(numbers([first!])[0]!);
      expect(first!.parents).toBeLessThan(2);
      expect(first!.parent === null || history.text("a.ts", first!.parent) === undefined).toBe(true);
    }), { numRuns: 150 });
  });

  test("is looked for in five thousand commits and no further", async () => {
    const { reader, asked } = seeds({ steps: lines(5_300) });
    expect(await reader().first!("a.ts", idOf(5_300))).toBeNull();
    expect(asked.filter((url) => kindOf(url) === "commits?")).toHaveLength(5);
  });
});

describe("the name and the text of a file on Radicle", () => {
  const steps: Step[] = [{ write: { "old.ts": "one", "b.ts": "b" } }, { move: ["old.ts", "src/a b.ts"] }, { write: { "c.ts": "c" } }];

  test("a move tells what it was called before, and a commit that made it tells nothing", async () => {
    const reader = seeds({ steps }).reader();
    expect(await reader.nameBefore("src/a b.ts", idOf(2))).toBe("old.ts");
    expect(await reader.nameBefore("c.ts", idOf(3))).toBeNull();
    expect(await reader.nameBefore("b.ts", idOf(3))).toBeNull();
  });

  test("a file is read as a commit left it, and is null where it was not there", async () => {
    const { reader, asked } = seeds({ steps });
    const one = reader();
    expect(await Promise.all([one.text("old.ts", idOf(1)), one.text("old.ts", idOf(2)), one.text("src/a b.ts", idOf(2))])).toEqual(["one", null, "one"]);
    expect(asked).toContain(`https://${OAK}/raw/${RID}/${idOf(2)}/src/a%20b.ts`);
  });

  test("leaving the page ends a question with the page's own reason", async () => {
    const reader = seeds({ steps, patches: [{ base: 1, head: 2 }] }).reader();
    const left = new Error("They went elsewhere.");
    const signal = AbortSignal.abort(left);
    for (const ask of [() => reader.commits("c.ts", idOf(3), { signal }), () => reader.first!("c.ts", idOf(3), { signal }), () => reader.text("c.ts", idOf(3), signal), () => reader.nameBefore("c.ts", idOf(3), signal), () => reader.discussion({ sha: idOf(2), message: "Move it" }, signal)]) expect(await ask().catch((error: unknown) => error)).toBe(left);
  });
});

describe("a seed that is behind the others", () => {
  test("is not believed when it says that a file is not there, because it says the same of a commit it does not have", async () => {
    const { reader, asked } = seeds({ steps: lines(4), behind: { [OAK]: 2 } });
    const { commits } = await reader().commits("a.ts", idOf(4));
    expect(numbers(commits)).toEqual([4, 3, 2, 1]);
    // The first seed was asked for the commit, and after that no more.
    expect(asked.filter((url) => url.includes(OAK)).map(kindOf)).toEqual(["blob", "commits?"]);
    expect(await seeds({ steps: lines(4), behind: { [OAK]: 2 } }).reader().text("a.ts", idOf(4))).toBe("text 4");
  });

  test("when no seed has the commit, that is said and not that the file is new", async () => {
    const { reader } = seeds({ steps: lines(4), behind: { [OAK]: 2, [OTHER]: 3 } });
    for (const work of [reader().commits("a.ts", idOf(4)), reader().text("a.ts", idOf(4))]) expect(await reasonOf(work)).toMatchObject({ detail: { code: "not_found", what: "ref" }, message: `thing has no commit ${idOf(4).slice(0, 7)}.` });
  });

  test("when none of them answers, the reason says so", async () => {
    expect(await reasonOf(seeds({ steps: lines(4), silent: /./ }).reader().commits("a.ts", idOf(4)))).toMatchObject({ detail: { code: "network" } });
  });
});

describe("the patch a commit came in with", () => {
  const titles = async (made: Made, ...which: number[]) => {
    const { reader, asked, history } = seeds(made);
    const one = reader();
    const found: Array<string | null> = [];
    for (const number of which) found.push((await one.discussion({ sha: idOf(number), message: history.at(idOf(number))!.message })).pull?.title ?? null);
    return { found, asked };
  };

  test("is the one between whose ends it lies", async () => {
    const patches: Patch[] = [{ title: "Three together", base: 3, head: 6 }, { title: "One alone", base: 7, head: 8 }, { title: "Still open", base: 8, head: 9, status: "open" }];
    const { found, asked } = await titles({ steps: lines(9), patches }, 8, 3, 4, 5, 6, 7, 9);
    expect(found).toEqual(["One alone", null, "Three together", "Three together", "Three together", null, null]);
    // The patches once, and the list of commits once. The other two questions are when a commit was made that is not on the list.
    expect(asked.map((url) => `${kindOf(url)}${new URL(url).searchParams.get("perPage")}`)).toEqual(["patches?100", "commits?1", "commits?1000", "commits?1"]);
  });

  test("a version that was put there after the merge and begins where it ends takes nothing in", async () => {
    const { found } = await titles({ steps: lines(9), patches: [{ title: "Two together", base: 4, head: 6, later: [[6, 6]] }] }, 5, 6, 4);
    expect(found).toEqual(["Two together", "Two together", null]);
  });

  describe("in a long history, with a commit every hour and a patch every sixty", () => {
    const patches = Array.from({ length: 160 }, (_, at): Patch => ({ title: `Patch ${at}`, base: at * 60, head: at * 60 + 5 }));
    const made: Made = { steps: lines(9_600), patches };

    test("nothing is listed for a commit that was made when all of them were merged already", async () => {
      const { found, asked } = await titles(made, 9_599);
      // Only when it was made.
      expect([found, asked.map(kindOf)]).toEqual([[null], ["patches?", "commits?"]]);
    });

    test("the last one of a patch is known without a list, however long ago that was", async () => {
      const { found, asked } = await titles(made, 1_805);
      expect([found, asked.map(kindOf)]).toEqual([["Patch 30"], ["patches?", "commits?", "patches?"]]);
    });

    test("for another one the list begins where it must have come in, not at the end of the history", async () => {
      const { found, asked } = await titles(made, 1_803, 1_801, 1_790);
      expect(found).toEqual(["Patch 30", "Patch 30", null]);
      // The first list is the one that is enough for most repositories.
      expect(asked.filter((url) => kindOf(url) === "commits?" && url.includes("perPage=1000")).map((url) => numbers([{ sha: new URL(url).searchParams.get("parent")! }])[0])).toEqual([9_545, 3_185, 2_185]);
      expect(asked.filter((url) => kindOf(url) === "patches?")).toHaveLength(2);
    });

    test("one from long before the patches that are looked through is said to be too far back", async () => {
      const many = Array.from({ length: 700 }, (_, at): Patch => ({ base: 7_000 + at, head: 7_001 + at }));
      const { reader, asked } = seeds({ steps: lines(9_600), patches: many });
      const one = reader();
      expect(await reasonOf(one.discussion({ sha: idOf(3), message: "Change number 3" }))).toMatchObject({ detail: { code: "too_large" }, message: expect.stringContaining("further back than Keating looks") });
      expect(asked.map(kindOf)).toEqual(["patches?", "commits?", "patches?", "patches?", "patches?", "patches?"]);
    });
  });

  test("a commit that is told already is not asked for again to know when it was made", async () => {
    const { reader, asked } = seeds({ steps: lines(3), patches: [{ base: 0, head: 1 }] });
    const one = reader();
    const { commits } = await one.commits("a.ts", idOf(3));
    asked.length = 0;
    expect((await one.discussion(commits[0]!)).pull).toBeNull();
    expect(asked.map(kindOf)).toEqual(["patches?", "commits?"]);
  });

  test("whatever the history and its patches, it is one that was merged after the commit and began before it", async () => {
    await fc.assert(fc.asyncProperty(histories(40), fc.array(fc.tuple(fc.nat(39), fc.nat(39)), { maxLength: 6 }), fc.nat(39), async ({ steps }, ends, at) => {
      const number = 1 + (at % steps.length);
      const patches = ends.map(([a, b], index): Patch => ({ title: `${index}`, base: 1 + (Math.min(a, b) % steps.length), head: 1 + (Math.max(a, b) % steps.length) })).filter(({ base, head }) => base < head);
      const { reader, history } = seeds({ steps, patches });
      const { pull } = await reader().discussion({ sha: idOf(number), message: history.at(idOf(number))!.message });
      const has = (from: number) => history.log(idOf(from)).some(({ sha }) => sha === idOf(number));
      if (pull) { const { base, head } = patches.find(({ title }) => title === pull.title)!; expect([has(head), head === number || !has(base)]).toEqual([true, true]); }
      else expect(patches.some(({ head }) => head === number)).toBe(false);
    }), { numRuns: 150 });
  });

  test("a repository without merged patches is asked for no more than that", async () => {
    const { found, asked } = await titles({ steps: lines(4) }, 3);
    expect([found, asked.map(kindOf)]).toEqual([[null], ["patches?"]]);
  });
});

describe("the issue a commit settles on Radicle", () => {
  const link = (number: number) => `https://radicle.network/nodes/seed.example.org/${RID}/issues/${issueId(number)}`;
  const issues = { [issueId(1)]: "The index is slow", [issueId(2)]: "Jobs are lost", [issueId(3)]: "Another one" };

  test("is known by its whole id, from the patch or from the commit", async () => {
    const steps = [...lines(4), { message: `Keep every job\n\nFixes ${link(2)}`, write: { "a.ts": "kept" } }];
    const one = seeds({ steps, issues, patches: [{ title: "Speed it up", body: `Closes ${link(1)}`, base: 2, head: 4 }] }).reader();
    expect((await one.discussion({ sha: idOf(3), message: "Change number 3" })).issues).toMatchObject([{ kind: "issue", number: issueId(1), title: "The index is slow", body: "It goes wrong.", author: "tove", state: "closed", url: `https://radicle.network/nodes/${OAK}/${RID}/issues/${issueId(1)}` }]);
    expect(await one.discussion({ sha: idOf(5), message: steps[4]!.message! })).toMatchObject({ pull: null, issues: [{ title: "Jobs are lost" }] });
  });

  test("a number is one it had on another forge, and an issue that no seed has is left out", async () => {
    const { reader, asked } = seeds({ steps: lines(2), issues });
    expect(await reader().issues("Fixes #12 and closes https://github.com/acme/thing/issues/3")).toEqual([]);
    expect(asked).toEqual([]);
    expect(await reader().issues(`Fixes ${link(9)}`)).toEqual([]);
    expect((await reader().issues(`Fixes ${link(1)}, fixes ${link(2)} and fixes ${link(3)}. See ${link(3)}`)).map(({ title }) => title)).toEqual(["The index is slow", "Jobs are lost"]);
  });
});

test("there is one for every Radicle repository, which asks the seed first that is known to hold it", async () => {
  const urls: string[] = [];
  const { fetch } = replay(KEPT);
  const reader = createWhyReader({ kind: "radicle", owner: null, name: "radicle-job", id: RID, host: "seed.example.org" }, { token: "a-secret", fetch: async (url, init) => { urls.push(`${url} ${JSON.stringify(init?.headers ?? {})}`); return fetch(url.replace("seed.example.org", OAK), init); } })!;
  const { commits } = await reader.commits(FILE, HEAD);
  expect(commits[0]!.url).toStartWith("https://radicle.network/nodes/seed.example.org/");
  expect(urls.every((url) => url.startsWith("https://seed.example.org/") && !url.includes("a-secret"))).toBe(true);
  expect(createWhyReader({ kind: "radicle", owner: null, name: "thing" })).toBeNull();
  expect(() => createRadicleWhyReader({ id: "thing", name: "thing" })).toThrow(TypeError);
  expect(() => createRadicleWhyReader({ id: RID, name: "thing", host: "127.0.0.1" })).toThrow(TypeError);
});
