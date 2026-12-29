/** What Tangled knows about one file, read from recorded replies about a small extension for GNOME, and from a made-up history for what that one does not have. Never touches the network. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { RepoSourceError } from "../shared/codebase/source.js";
import { createWhyReader, type WhyCommit, type WhyReader } from "../shared/codebase/why/reader.js";
import { createTangledWhyReader } from "../shared/codebase/why/tangled.js";
import { histories, hourOf, idOf, madeHistory, type MadeCommit, type Step } from "./fixtures/codebase/made-history.js";
import { recorded, replay, type Reply } from "./fixtures/codebase/replay.js";

const ID = "did:plc:5b2kxhfjohcb5h53sil4deie";
const NAME = "permadeath.com/gnome-shell-extension-tangled-reviewer";
const HEAD = "4a435d6cbcefde778ee0563e25938a3428ee667b";
const FILE = "extension/helper/cachefile.js";
const API = "https://api.tangled.org/xrpc";
const KEPT = recorded("tangled-reviewer");
/** The method of a question, and that of the question inside one that asks for names too. */
const method = (question: string) => /"xrpc":"([\w.]+)"/.exec(question)?.[1] ?? /\/xrpc\/([\w.]+)/.exec(question)![1]!;

/** Everything a reader lists about a file, page by page. */
async function walk(reader: WhyReader, path: string, sha: string) {
  const known: WhyCommit[] = [];
  const sizes: number[] = [];
  for (let page = 1; ; page += 1) {
    const { commits, pages } = await reader.commits(path, sha, { page, known: [...known] });
    known.push(...commits);
    sizes.push(commits.length);
    if (pages <= page) return { known, sizes };
    if (page > 400) throw new Error("It never comes to an end.");
  }
}

describe("the changes to a file on Tangled", () => {
  test("are read in two questions: what changed it, and whether it was there before that", async () => {
    const { fetch, asked } = replay(KEPT);
    const reader = createTangledWhyReader({ id: ID, name: NAME }, { fetch });
    const { commits, pages } = await reader.commits(FILE, HEAD);
    expect(pages).toBe(1);
    expect(commits).toMatchObject([
      { sha: "e7d2b7aa286cde21676db2dc7d3b5113e8f117ce", parent: "4dfb5e7ac5188f8627fd0df43242158f5561a082", parents: 1, date: "2026-11-08T15:48:46Z", url: `https://tangled.org/${ID}/commit/e7d2b7aa286cde21676db2dc7d3b5113e8f117ce` },
      { sha: "2c3cc9b8936e4344e9e7db2d17d04ace735a2bbf", author: "azurite-frogmouth.test.pds.did.bot", handle: "azurite-frogmouth.test.pds.did.bot", coAuthors: ["Claude"] },
    ]);
    expect(asked.map(method)).toEqual(["org.tangled.temp.git.listCommitsByRef", "org.tangled.temp.git.getEntry"]);
    expect(JSON.stringify(commits)).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]|did:web/);
    expect(reader).toMatchObject({ forge: "Tangled" });
    // Tangled counts nothing, so the note has no limit to speak of.
    expect(reader.hourly).toBeUndefined();
    expect(await reader.sessions(commits)).toEqual([]);
  });

  test("a commit is known by the pull request that was opened with its title", async () => {
    const { fetch, asked } = replay(KEPT);
    const reader = createTangledWhyReader({ id: ID, name: NAME }, { fetch });
    const { commits: [, first] } = await reader.commits(FILE, HEAD);
    const { pull, issues } = await reader.discussion(first!);
    expect(pull).toMatchObject({ kind: "pull", number: 17, state: "merged", title: "perf(helper): keep the caches across restarts, so a login doesn't start cold", author: "azurite-frogmouth.test.pds.did.bot", url: `https://tangled.org/${ID}/pulls/17` });
    expect(pull!.body).toStartWith("The helper's caches now survive restarts.");
    expect(issues).toEqual([]);
    expect(asked.slice(2).map(method)).toEqual(["org.tangled.search.query"]);
    // Signs in a title mean something to a search, so only plain words are sent.
    expect(asked[2]).toContain('"q":"keep caches across restarts login start"');
  });

  test("go on at the last commit that Tangled names when a list came to an end too early", async () => {
    const whole = `${API}/org.tangled.temp.git.listCommitsByRef?repo=${encodeURIComponent(ID)}&ranges=${HEAD}&limit=100&path=${encodeURIComponent(FILE)}`;
    const [latest, first] = (KEPT[whole] as { json: { commits: unknown[] } }).json.commits;
    const { fetch, asked } = replay({
      ...KEPT, [whole]: { json: { commits: [latest] } },
      [whole.replace(HEAD, "2c3cc9b8936e4344e9e7db2d17d04ace735a2bbf")]: { json: { commits: [first] } },
    });
    const reader = createTangledWhyReader({ id: ID, name: NAME }, { fetch });
    const page = await reader.commits(FILE, HEAD);
    expect([page.commits.map(({ sha }) => sha.slice(0, 7)), page.pages]).toEqual([["e7d2b7a"], 2]);
    const next = await reader.commits(FILE, HEAD, { page: 2, known: page.commits });
    expect([next.commits.map(({ sha }) => sha.slice(0, 7)), next.pages]).toEqual([["2c3cc9b"], 2]);
    expect(asked).toHaveLength(4);
  });
});

/* A made-up repository. */
interface Made {
  steps: readonly Step[];
  /** Commits that one search looks at before its second is over. */
  reach?: number;
  /** Tangled had no time to say which commit changed a file last. */
  isHurried?: boolean;
  tickets?: ReadonlyArray<ReturnType<typeof ticket>>;
  handles?: Record<string, string>;
  /** Who made a commit, by its number. */
  by?: Record<number, { name: string; email: string }>;
}
const ANA = { name: "Ana Lind", email: "ana@work.example.org" };
const TANGLED = { name: "Tangled", email: "noreply@tangled.sh" };
const did = (letter: string) => `did:plc:${letter.repeat(24)}`;
const ticket = (number: number, title: string, more: { kind?: "pull" | "issue"; state?: string; body?: string; opened?: number; author?: string } = {}) =>
  ({ number, title, kind: more.kind ?? "pull", state: more.state ?? (more.kind === "issue" ? "closed" : "completed"), body: more.body ?? "", createdAt: hourOf(more.opened ?? number), author: more.author ?? did("a") });

function repository({ steps, reach = Infinity, isHurried = false, tickets = [], handles = {}, by = {} }: Made) {
  const history = madeHistory(steps);
  const sent = ({ sha, number, message, date, parents }: MadeCommit) => ({ oid: sha, message, author: { ...by[number] ?? ANA, when: date }, committer: { ...by[number] ?? ANA, when: date }, parents });
  const view = ({ number, title, kind, state, body, createdAt }: ReturnType<typeof ticket>) => ({ uri: `at://${ID}/org.tangled.track.ticket/${number}`, state, value: { createdAt, title: { text: title }, body: { text: body }, ...(kind === "pull" ? { targetBranch: "trunk" } : {}) } });
  const { fetch, asked } = replay({}, (question): Reply | Error => {
    const [url = "", ...body] = question.split(" ");
    const params = (body.length ? (JSON.parse(body.join(" ")) as { params: Record<string, string> }).params : Object.fromEntries(new URL(url).searchParams)) as Record<string, string>;
    const missing = (error: string): Reply => ({ status: 404, json: { error, message: "not found" } });
    const at = history.at(params.ref ?? params.ranges ?? params.to ?? "");
    switch (method(question)) {
      case "org.tangled.temp.git.listCommitsByRef": {
        if (!at) return missing("RefNotFound");
        const [skip, limit, path] = [Number(params.skip ?? 0), Number(params.limit), params.path];
        const looked = history.log(at.sha).slice(0, path ? reach : undefined);
        const found = path ? looked.filter((commit) => history.changes(path, commit.sha)[0] === commit) : looked;
        return { json: { commits: found.slice(skip, skip + limit).map(sent) } };
      }
      case "org.tangled.temp.git.getEntry": {
        if (!at) return missing("RefNotFound");
        const [last] = history.changes(params.path!, at.sha);
        return at.files.has(params.path!) ? { json: { name: params.path, ...(isHurried ? {} : { lastCommit: { hash: last!.sha } }) } } : missing("EntryNotFound");
      }
      case "org.tangled.temp.git.getBlob": { const text = history.text(params.path!, params.ref!); return !at ? missing("RefNotFound") : text === undefined ? missing("FileNotFound") : { text }; }
      case "org.tangled.temp.git.formatPatch": return { text: [...history.renames(params.from!, params.to!)].map(([path, was]) => [`diff --git a/${was ?? path} b/${path}`, ...(was === null ? ["new file mode 100644"] : was === path ? [] : ["similarity index 100%", `rename from ${was}`, `rename to ${path}`]), ""].join("\n")).join("") };
      case "org.tangled.track.getTicketView": {
        const found = tickets.find(({ number }) => params.uri!.endsWith(`/${number}`));
        if (!found) return missing("TicketNotFound");
        const { value, ...rest } = view(found);
        return { json: { ...rest, ...value, author: { did: found.author, handle: handles[found.author] ?? "handle.invalid" } } };
      }
      case "org.tangled.search.query": {
        const words = params.q!.split(" ");
        const hits = tickets.filter(({ kind, title }) => kind === "pull" && words.every((word) => title.toLowerCase().includes(word))).map((one) => ({ ...view(one), author: one.author, commentCount: 2 }));
        const names = Object.fromEntries(Object.entries(handles).map(([key, handle]) => [key, { "org.tangled.track.ticket:.repo": { "blue.microcosm.identity.resolveMiniDoc": { did: key, handle } } }]));
        return { json: { data: names, output: { hits, total: hits.length } } };
      }
      default: return new Error(`Nobody should ask ${question}`);
    }
  });
  return { history, asked, reader: createTangledWhyReader({ id: ID, name: "ana.example.org/thing" }, { fetch }) };
}
const numbers = (commits: readonly WhyCommit[]) => commits.map(({ sha }) => Number.parseInt(sha.slice(0, 8), 16));
const reasonOf = (work: Promise<unknown>) => work.then(() => { throw new Error("It should have failed."); }, (error: unknown) => error as RepoSourceError);
/** A commit for each of the numbers up to `count`, of which `which` write the file. */
const lines = (count: number, which: (number: number) => boolean = () => true): Step[] => Array.from({ length: count }, (_, at) => ({ write: { [which(at + 1) ? "a.ts" : "b.ts"]: `text ${at + 1}` } }));

describe("a file with a long past", () => {
  test("is read a hundred changes at a time, and the end is known from the first commit there is", async () => {
    const { reader, asked } = repository({ steps: lines(230) });
    const { known, sizes } = await walk(reader, "a.ts", idOf(230));
    expect(sizes).toEqual([100, 100, 30]);
    expect(numbers(known)).toEqual(Array.from({ length: 230 }, (_, at) => 230 - at));
    expect(asked).toHaveLength(3);
  });

  test("that has just a hundred is found to have no more", async () => {
    const { reader } = repository({ steps: lines(101, (number) => number > 1) });
    expect((await walk(reader, "a.ts", idOf(101))).sizes).toEqual([100, 0]);
  });

  test("is found although Tangled gives each search no time to get there", async () => {
    const steps = lines(400, (number) => number % 90 === 3);
    for (const isHurried of [false, true]) {
      const { reader } = repository({ steps, reach: 95, isHurried });
      const { known } = await walk(reader, "a.ts", idOf(400));
      expect(numbers(known)).toEqual([363, 273, 183, 93, 3]);
    }
  });

  test("and when it cannot get any further, that is said and nothing is made up", async () => {
    const { reader } = repository({ steps: lines(400, (number) => number % 90 === 3), reach: 20, isHurried: true });
    expect(await reasonOf(walk(reader, "a.ts", idOf(400)))).toMatchObject({ detail: { code: "network" }, message: "Tangled did not find the changes before those in time." });
  });

  test("a file that was never there has no changes, and a commit that is not there is said to be missing", async () => {
    const { reader } = repository({ steps: lines(4) });
    expect(await reader.commits("none.ts", idOf(4))).toEqual({ commits: [], pages: 1 });
    expect(await reasonOf(reader.commits("a.ts", idOf(99)))).toMatchObject({ detail: { code: "not_found", what: "ref" } });
  });

  test("whatever its history and however little one search finds, every change is listed once, the latest first, back to the one that made it", async () => {
    await fc.assert(fc.asyncProperty(histories(60), fc.integer({ min: 1, max: 70 }), async ({ steps, head }, reach) => {
      const { reader, history } = repository({ steps, reach });
      const { known } = await walk(reader, "a.ts", head);
      const all = history.changes("a.ts", head).map(({ sha }) => sha);
      const found = known.map(({ sha }) => sha);
      expect(new Set(found).size).toBe(found.length);
      expect(found.every((sha) => all.includes(sha))).toBe(true);
      // One search that gets through finds everything. Several go back along one side of a merge.
      if (reach >= steps.length || steps.every(({ on = [] }) => on.length < 2)) expect(found).toEqual(all);
      if (all.length) expect(known.at(-1)!.parent === null || history.text("a.ts", known.at(-1)!.parent!) === undefined).toBe(true);
    }), { numRuns: 150 });
  });
});

describe("the name and the text of a file on Tangled", () => {
  const steps: Step[] = [{ write: { "old.ts": "one", "b.ts": "b" } }, { move: ["old.ts", "new.ts"] }, { write: { "c.ts": "c" } }];

  test("a move tells what it was called before, and a commit that made it tells nothing", async () => {
    const { reader, asked } = repository({ steps });
    expect(await reader.nameBefore("new.ts", idOf(2))).toBe("old.ts");
    // It has to find out first what the commit was made on.
    expect(asked.map(method)).toEqual(["org.tangled.temp.git.listCommitsByRef", "org.tangled.temp.git.formatPatch"]);
    expect(await reader.nameBefore("c.ts", idOf(3))).toBeNull();
    // Nothing comes before the first commit there is.
    expect(await reader.nameBefore("old.ts", idOf(1))).toBeNull();
    expect(asked).toHaveLength(5);
  });

  test("a commit that was listed is not asked for again", async () => {
    const { reader, asked } = repository({ steps });
    await reader.commits("new.ts", idOf(3));
    const before = asked.length;
    expect(await reader.nameBefore("new.ts", idOf(2))).toBe("old.ts");
    expect(asked.slice(before).map(method)).toEqual(["org.tangled.temp.git.formatPatch"]);
  });

  test("a file is read as a commit left it, and is null where it was not there", async () => {
    const { reader } = repository({ steps });
    expect(await Promise.all([[1, "old.ts"], [2, "old.ts"], [2, "new.ts"]].map(([number, path]) => reader.text(String(path), idOf(Number(number)))))).toEqual(["one", null, "one"]);
    expect(await reasonOf(reader.text("old.ts", idOf(9)))).toMatchObject({ detail: { code: "not_found", what: "ref" } });
  });

  test("leaving the page ends a question with the page's own reason", async () => {
    const { reader } = repository({ steps });
    const left = new Error("They went elsewhere.");
    for (const ask of [() => reader.commits("new.ts", idOf(3), { signal: AbortSignal.abort(left) }), () => reader.text("new.ts", idOf(3), AbortSignal.abort(left)), () => reader.nameBefore("new.ts", idOf(2), AbortSignal.abort(left)), () => reader.discussion({ sha: idOf(2), message: "Move it" }, AbortSignal.abort(left)), () => reader.issues("Fixes #2", AbortSignal.abort(left))]) expect(await ask().catch((error: unknown) => error)).toBe(left);
  });
});

describe("the pull request a commit came in with", () => {
  const steps = (messages: Record<number, string>, count = 10): Step[] => Array.from({ length: count }, (_, at) => ({ message: messages[at + 1], write: { "a.ts": `${at}` } }));
  const about = async (made: Omit<Made, "steps"> & { messages: Record<number, string>; count?: number }, number: number) => {
    const { messages, count, ...rest } = made;
    const { reader, asked, history } = repository({ steps: steps(messages, count), ...rest });
    return { ...await reader.discussion({ sha: idOf(number), message: history.at(idOf(number))!.message }), asked };
  };

  test("is named by its number in a commit that Tangled made of a whole request, and the title has to be the same", async () => {
    const message = "Merge pull request #7\n\nKeep the order of layers\n\nThey were turned around.";
    const by = { 8: TANGLED };
    const { pull, asked } = await about({ messages: { 8: message }, by, tickets: [ticket(7, "Keep the order of layers", { author: did("b") })], handles: { [did("b")]: "bo.example.org" } }, 8);
    expect(pull).toMatchObject({ number: 7, author: "bo.example.org", state: "merged" });
    expect(asked.map(method)).toEqual(["org.tangled.track.getTicketView"]);
    // A copy of a repository brings along the numbers of the one it was made from.
    expect((await about({ messages: { 8: message }, by, tickets: [ticket(7, "Something else")] }, 8)).pull).toBeNull();
    expect((await about({ messages: { 8: message }, by, tickets: [ticket(7, "Keep the order of layers", { kind: "issue" })] }, 8)).pull).toBeNull();
    expect((await about({ messages: { 8: message }, by }, 8)).pull).toBeNull();
  });

  test("is the merged one with the title of the commit, opened around the same time", async () => {
    const messages = { 4: "Keep the order of layers\n\nThey were turned around." };
    const { pull, issues, asked } = await about({ messages, tickets: [ticket(5, "Keep the order of layers"), ticket(6, "Keep the order of layers in place")] }, 4);
    expect([pull?.number, pull?.comments, issues]).toEqual([5, 2, []]);
    expect(asked.map(method)).toEqual(["org.tangled.search.query", "org.tangled.temp.git.listCommitsByRef"]);
    for (const state of ["open", "closed"]) expect((await about({ messages, tickets: [ticket(5, "Keep the order of layers", { state })] }, 4)).pull).toBeNull();
    // Months later, somebody can have the same idea, or the same words for another one.
    expect((await about({ messages, tickets: [ticket(5, "Keep the order of layers", { opened: 24 * 90 })] }, 4)).pull).toBeNull();
  });

  test("of several with one title, it is the one that was opened closest to it", async () => {
    const messages = Object.fromEntries([2, 200, 400].map((number) => [number, "Update the word list"]));
    const tickets = [ticket(1, "Update the word list", { opened: 3 }), ticket(2, "Update the word list", { opened: 201 }), ticket(3, "Update the word list", { opened: 401 })];
    expect(await Promise.all([2, 200, 400].map(async (number) => (await about({ messages, count: 400, tickets }, number)).pull?.number))).toEqual([1, 2, 3]);
  });

  test("a merge that git made, or a title without a word in it, is not taken for more than it is", async () => {
    expect((await about({ messages: { 4: "Merge pull request #7 from bo/fix\n\nKeep the order" }, tickets: [ticket(7, "Keep the order")] }, 4)).pull).toBeNull();
    const { pull, asked } = await about({ messages: { 4: "🎉!" }, tickets: [ticket(5, "🎉!")] }, 4);
    expect([pull, asked]).toEqual([null, []]);
  });

  test("a title of nothing but signs and joined words is still looked for", async () => {
    const { asked, pull } = await about({ messages: { 4: "fix(menu): don't" }, tickets: [ticket(5, "fix(menu): don't")] }, 4);
    expect(asked[0]).toContain('"q":"fix menu don t"');
    expect(pull?.number).toBe(5);
  });
});

describe("the issue a commit settles", () => {
  const messages = { 6: "Keep the order\n\nFixes #2", 7: "Show it again\n\nFixes https://github.com/acme/thing/issues/2", 8: "Tidy up", 9: "Close it at once\n\nFixes https://tangled.org/ana.example.org/thing/issues/3" };
  const steps: Step[] = Array.from({ length: 9 }, (_, at) => ({ message: messages[at + 1 as keyof typeof messages], write: { "a.ts": `${at}` } }));
  const issue = (number: number, more: Parameters<typeof ticket>[2] = {}) => ticket(number, `Trouble ${number}`, { kind: "issue", body: "It goes wrong.", ...more });
  const settled = async (number: number, tickets: Made["tickets"]) => {
    const { reader, history } = repository({ steps, tickets });
    const { pull, issues } = await reader.discussion({ sha: idOf(number), message: history.at(idOf(number))!.message });
    return [pull?.number ?? null, issues.map((one) => one.number)];
  };

  test("is the one that its pull request says it closes", async () => {
    expect(await settled(8, [ticket(5, "Tidy up", { opened: 8, body: "Closes #3, and see #2." }), issue(2), issue(3, { state: "open" })])).toEqual([5, [3]]);
    for (const address of [`https://tangled.org/ana.example.org/thing/issues/3`, `https://tangled.org/@ana.example.org/thing/issues/3`, `https://tangled.org/${ID}/issues/3`]) expect(await settled(8, [ticket(5, "Tidy up", { opened: 8, body: `Closes ${address}.` }), issue(3)])).toEqual([5, [3]]);
    // An issue of another repository, and one that stayed on another forge.
    for (const address of ["https://tangled.org/bo.example.org/other/issues/3", "https://github.com/ana/thing/issues/3"]) expect(await settled(8, [ticket(5, "Tidy up", { opened: 8, body: `Closes ${address}.` }), issue(3)])).toEqual([5, []]);
  });

  test("or that the commit itself names, if it was open before it and is closed by now", async () => {
    expect(await settled(6, [issue(2)])).toEqual([null, [2]]);
    expect(await settled(9, [issue(3)])).toEqual([null, [3]]);
    // Numbers from the forge that a repository came from belong to other issues.
    expect(await settled(6, [issue(2, { opened: 40 })])).toEqual([null, []]);
    expect(await settled(6, [issue(2, { state: "open" })])).toEqual([null, []]);
    expect(await settled(6, [ticket(2, "A request")])).toEqual([null, []]);
    expect(await settled(6, [])).toEqual([null, []]);
    expect(await settled(7, [issue(2)])).toEqual([null, []]);
  });

  test("of a change under review, the first two that it says it closes are read", async () => {
    const { reader, asked } = repository({ steps, tickets: [issue(2, { state: "open" }), issue(3), issue(4), ticket(5, "A request")] });
    expect((await reader.issues("Fixes #2, #3 and #4")).map(({ number }) => number)).toEqual([2, 3]);
    expect((await reader.issues("Closes #5. Closes #9")).map(({ number }) => number)).toEqual([]);
    expect(await reader.issues("See #2 and https://github.com/ana/thing/issues/3")).toEqual([]);
    expect(asked).toHaveLength(4);
  });
});

test("there is one for every Tangled repository with an id, and a GitHub token is not shown to it", async () => {
  const headers: unknown[] = [];
  const { fetch } = replay(KEPT);
  const reader = createWhyReader({ kind: "tangled", owner: "permadeath.com", name: "gnome-shell-extension-tangled-reviewer", id: ID }, { token: "a-secret", fetch: async (url, init) => { headers.push(init?.headers); return fetch(url, init); } })!;
  expect((await reader.commits(FILE, HEAD)).commits).toHaveLength(2);
  expect(JSON.stringify(headers)).not.toContain("a-secret");
  expect(createWhyReader({ kind: "tangled", owner: "acme", name: "tool" })).toBeNull();
  expect(() => createTangledWhyReader({ id: "acme/tool", name: "acme/tool" })).toThrow(TypeError);
});
