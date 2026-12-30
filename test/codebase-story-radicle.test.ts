/** The past of a Radicle repository, read from recorded replies about radicle-job. Never touches the network. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildStory, withTalk, type RepositoryHistory } from "../shared/codebase/index.js";
import { RADICLE_SEEDS } from "../shared/codebase/radicle-seeds.js";
import { RepoSourceError } from "../shared/codebase/source.js";
import { accountsByName, releaseDate, tagNotes } from "../shared/codebase/story/history.js";
import { createRadicleHistoryReader } from "../shared/codebase/story/radicle.js";
import { index } from "./fixtures/codebase/story-repository.js";
import { recorded, replay, type Replies, type Reply } from "./fixtures/codebase/replay.js";

const RID = "rad:z2UcCU1LgMshWvXj6hXSDDrwB8q8M";
const SHA = "a9b07aabaa2fedd1ba889c5b15534707af842b44";
const [OAK, OTHER] = RADICLE_SEEDS;
const NOW = Date.parse("2026-12-29T19:00:00Z");
const KEPT = recorded("radicle-job");
const api = (host: string, path = "") => `https://${host}/api/v1/repos/${RID}${path}`;
const [COMMITS, ISSUES, PATCHES] = [`/commits?parent=${SHA}&perPage=1000&page=0`, "/issues?status=all&perPage=500&page=0", "/patches?status=all&perPage=500&page=0"];
const json = (path: string) => structuredClone((KEPT[api(OAK, path)] as Reply).json) as any;

const read = async (changed: Replies = {}, other?: (url: string) => Reply | Error) => {
  const { fetch, asked } = replay({ ...KEPT, ...changed }, other);
  return { history: await createRadicleHistoryReader({ id: RID, sha: SHA }, { fetch, now: () => NOW }).read(), asked };
};
const { history, asked } = await read();
const commit = (start: string, from: RepositoryHistory = history) => from.commits.find(({ sha }) => sha.startsWith(start))!;
const talk = (start: string, from: RepositoryHistory = history) => from.discussions.find(({ number }) => String(number).startsWith(start))!;

describe("the past of a Radicle repository", () => {
  test("is read in four questions that nobody counts, back to its first commit", async () => {
    expect(asked).toEqual([api(OAK), api(OAK, COMMITS), api(OAK, ISSUES), api(OAK, PATCHES)]);
    const reader = createRadicleHistoryReader({ id: RID, sha: SHA });
    expect(reader).toMatchObject({ name: "Radicle", cost: 0 });
    expect(await reader.allowance()).toBeNull();
    expect(history).toMatchObject({ complete: true, readAt: "2026-12-29T19:00:00.000Z", sessions: [] });
    expect([history.commits.length, history.discussions.length, history.releases.length]).toEqual([63, 46, 8]);
    expect(history.commits.at(-1)).toMatchObject({ sha: "d5685cb7557203878fc9f5ba8e71e2b617ba1d2d", parents: 0, date: "2025-03-26T14:52:20Z", message: "radicle-job\n\nThe genesis of the `Job` collaborative object", url: `https://radicle.network/nodes/${OAK}/${RID}/commits/d5685cb7557203878fc9f5ba8e71e2b617ba1d2d` });
    expect(history).not.toHaveProperty("beginnings");
  });

  test("makes one story with a clone, which knows the files that no seed tells", async () => {
    const { fetch } = replay(KEPT);
    const talked = await createRadicleHistoryReader({ id: RID, sha: SHA, onlyTalk: true }, { fetch, now: () => NOW }).read();
    expect(talked.gaps).toEqual([]);
    expect(history.gaps.length).toBeGreaterThan(0);
    const files = [{ path: "src/server.ts", additions: 9, deletions: 2 }];
    const clone: RepositoryHistory = { commits: history.commits.map(({ appliedBy: _by, ...one }) => ({ ...one, handle: null, ...(one.parents < 2 ? { files } : {}) })), complete: true, discussions: [], releases: history.releases, sessions: [], readAt: history.readAt, gaps: [] };
    const whole = withTalk(clone, talked, { kind: "radicle", owner: null, name: "radicle-job" });
    expect(whole.commits.map(({ files: _files, ...one }) => one)).toEqual(history.commits);
    const built = await index();
    const { coverage, moments, people } = buildStory(built.index, built.files, whole);
    expect(coverage).toMatchObject({ commits: 63, gaps: [], issues: history.discussions.filter(({ kind }) => kind === "issue").length });
    expect(moments.some(({ paths }) => paths.includes("src/server.ts"))).toBe(true);
    expect(people.filter(({ name, handle }) => name === "Lars Wirzenius" || handle === "liw")).toHaveLength(1);
  });

  test("a commit's author is known by the account that sent it, and nobody by the work of others", () => {
    const accounts = new Map(history.commits.map(({ author, handle }) => [author, handle]));
    expect(Object.fromEntries(accounts)).toEqual({
      "Fintan Halpenny": "fintohaps", "Lars Wirzenius": "liw", "Rūdolfs Ošiņš": "rudolfs", "Daniel Norman": "2color", "Richard Levitte": "levitte", "Sebastian Martinez": "sebastinez", Defelo: "defelo",
    });
    // Lars sent this patch, and Fintan wrote what it became.
    expect(talk("d9f4dad")).toMatchObject({ author: "liw", mergeCommit: commit("841ea44").sha });
    expect(commit("841ea44")).toMatchObject({ author: "Fintan Halpenny", handle: "fintohaps" });
  });

  test("a patch is tied to the commit it is named after, and to whoever took it in", () => {
    // Three commits went in together, and the seed names the last of them.
    expect(talk("b26594a")).toMatchObject({
      kind: "pull", state: "merged", title: "feat: add an index of jobs by commit", author: "rudolfs", mergeCommit: commit("3490f3f").sha, openedAt: "2026-12-09T09:48:43Z", closedAt: "2026-12-14T14:30:04Z",
      url: `https://radicle.network/nodes/${OAK}/${RID}/patches/b26594a7ac78fa99e44122690d700b66625f3eb5`,
    });
    expect(commit("3490f3f").appliedBy).toBe("liw");
    // Whoever takes in their own work has not reviewed that of another.
    expect(talk("1cb92f3")).toMatchObject({ author: "fintohaps", state: "merged" });
    expect(commit("8b8cb49").appliedBy).toBeUndefined();
    expect(talk("2cea1a5")).toMatchObject({ state: "closed", closedAt: null });
    expect(talk("2cea1a5")).not.toHaveProperty("mergeCommit");
  });

  test("what was said about any version of a patch is kept in the order it was said, once", () => {
    const { replies, comments } = talk("a8ec6d6");
    expect(replies!.map(({ author }) => author)).toEqual(["liw", "levitte", "levitte", "levitte", "fintohaps", "levitte", "levitte"]);
    expect(replies![0]!.body).toStartWith("Is this a breaking change?");
    expect(replies!.map(({ date }) => date)).toEqual(replies!.map(({ date }) => date).sort());
    expect(comments).toBe(7);
    const patches = json(PATCHES);
    const patch = patches.find(({ id }: { id: string }) => id.startsWith("a8ec6d6"));
    patch.revisions[1].description = patch.revisions[0].description;
    patch.revisions[2].discussions = [{ author: { alias: "ci-bot" }, body: "All 214 checks passed.", timestamp: 1773765700 }, { author: { alias: "liw" }, body: " ", timestamp: 1773765701 }];
    return read({ [api(OAK, PATCHES)]: { json: patches } }).then((again) => expect(talk("a8ec6d6", again.history).comments).toBe(6));
  });

  test("an issue tells who is for it, and not when it was closed, which no seed says", () => {
    expect(talk("68a6c89")).toMatchObject({ kind: "issue", title: "Has only one delegate", author: "liw", support: 3, comments: 0, state: "open" });
    expect(talk("15023f0")).toMatchObject({ kind: "issue", state: "closed", closedAt: null });
    expect(talk("83fa4ea").replies).toHaveLength(5);
  });

  test("a tag is a release with its own words, dated by the work when it was put there later", () => {
    const release = (version: string) => history.releases.find(({ tag }) => tag === `releases/${version}`)!;
    expect(release("v0.1.0")).toEqual({ tag: "releases/v0.1.0", title: "v0.1.0", body: "Initial crate release of the `Job` collaborative object and its API.", url: `https://radicle.network/nodes/${OAK}/${RID}/commits/68cac715acaa4b2a8f8a01b590f5807f0aaa2286`, date: commit("68cac71").date, author: "Fintan Halpenny" });
    expect(release("v0.4.0")).toMatchObject({ title: "Release v0.4.0", body: "", date: "2025-10-20T10:53:02Z" });
    // Its message begins with the first item of a list, which is no title.
    expect(release("v0.6.0")).toMatchObject({ title: "releases/v0.6.0" });
    expect(release("v0.6.0").body).toStartWith("- Update to `radicle-0.24.0`.");
    expect(history.releases.map(({ date }) => date)).toEqual(history.releases.map(({ date }) => date).sort().reverse());
  });

  test("its delegates look after it, and everyone has the page of their own key", () => {
    expect(history.keepers).toEqual(["liw", "levitte", "2color"]);
    const pages = history.accounts as Record<string, string>;
    expect(pages.liw).toBe(`https://radicle.network/nodes/${OAK}/users/did:key:z6MkgEMYod7Hxfy9qCvDv5hYHkZ4ciWmLFgfvm3Wn1b2w2FV`);
    expect(Object.keys(pages).sort()).toEqual(["2color", "defelo", "fintohaps", "levitte", "liw", "lorenz", "rudolfs", "sebastinez"]);
  });

  test("keeps no address, no signature and no key of anyone's", () => {
    const said = JSON.stringify({ ...history, accounts: null });
    expect(JSON.stringify(KEPT)).toContain("someone@example.org");
    expect(said).not.toMatch(/example\.org|SIGNATURE|did:key/);
  });

  test("says that files were not read, and why, once in the story too", async () => {
    expect(history.gaps).toHaveLength(2);
    const built = await index();
    const { coverage, people } = buildStory({ ...built.index, repo: { ...built.index.repo, kind: "radicle", owner: null, id: RID, sha: SHA } }, built.files, history);
    expect(coverage.gaps).toEqual(history.gaps);
    expect(coverage).toMatchObject({ commits: 63, complete: true, issues: 14, pulls: 32 });
    expect(Object.fromEntries(people.map(({ name, roles }) => [name, roles.includes("maintains")]))).toEqual({ "Fintan Halpenny": false, "Lars Wirzenius": true, "Richard Levitte": true, "Rūdolfs Ošiņš": false, "Daniel Norman": true });
  });
});

describe("people without a name of their own", () => {
  const with_ = (change: (patches: any[], project: any) => void) => { const [patches, project] = [json(PATCHES), json("")]; change(patches, project); return read({ [api(OAK, PATCHES)]: { json: patches }, [api(OAK)]: { json: project } }); };
  const KEY = "z6MksFqXN3Yhqk8pTJdUGLwATkRfQvwZXPqR2qMEhbS9wzpT";

  test("are called by the start of their id, which is said to be one", async () => {
    const { history: changed } = await with_((patches) => { patches[0].author = { id: `did:key:${KEY}` }; patches[1].author = { id: "nonsense" }; });
    const [newest, second] = changed.discussions.filter(({ kind }) => kind === "pull").reverse();
    expect([newest!.author, second!.author]).toEqual(["id z6MksFqXN3Yh", null]);
    expect((changed.accounts as Record<string, string>)["id z6MksFqXN3Yh"]).toEndWith(`/users/did:key:${KEY}`);
  });

  test("a second key that takes a name already in use is told apart, and the delegate keeps it", async () => {
    const { history: changed } = await with_((patches) => { patches.at(-1).author = { id: `did:key:${KEY}`, alias: "LIW" }; });
    expect(changed.discussions.find(({ kind }) => kind === "pull")!.author).toBe("LIW (id z6MksFqXN3Yh)");
    expect(changed.keepers).toEqual(["liw", "levitte", "2color"]);
    expect((changed.accounts as Record<string, string>).liw).toContain("z6MkgEMYod7H");
  });
});

describe("when a seed is tired", () => {
  const busy: Reply = { status: 503, text: "upstream connect error or disconnect/reset before headers. reset reason: overflow" };

  test("the next one is asked", async () => {
    const { history: same, asked: again } = await read({ [api(OAK, PATCHES)]: busy, [api(OTHER, PATCHES)]: KEPT[api(OAK, PATCHES)]! });
    expect(again).toContain(api(OTHER, PATCHES));
    expect(same).toEqual(history);
  });

  test("a seed that counts issues and patches and sends none is not taken to say that there are none", async () => {
    const { history: less } = await read({ [api(OAK, ISSUES)]: { json: [] }, [api(OAK, PATCHES)]: { json: [] } });
    expect(less.gaps.slice(-2)).toEqual(["The seed counts 14 issues and sent none of them.", "The seed counts 32 patches and sent none of them."]);
  });

  test("what none of them answers is left out and said, and the rest is kept", async () => {
    const { history: less } = await read({ [api(OAK, PATCHES)]: busy, [api(OTHER, PATCHES)]: new Error("offline") });
    expect(less.commits).toHaveLength(63);
    expect(less.discussions).toHaveLength(14);
    expect(less.gaps.at(-1)).toBe("None of the Radicle seeds answered when they were asked for its patches.");
  });

  test("without the commits there is no story, and the reason is given", async () => {
    const failure = await read({ [api(OAK, COMMITS)]: busy }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RepoSourceError);
    expect(await read({ [api(OAK)]: { status: 404, text: "" } }).catch((error: unknown) => error)).toMatchObject({ detail: { code: "not_found", what: "repository", asked: [OAK, OTHER] } });
  });

  test("leaving the page ends it with the page's own reason", async () => {
    const leave = new AbortController();
    const { fetch } = replay(KEPT);
    const reading = createRadicleHistoryReader({ id: RID, sha: SHA }, { fetch: (url, init) => { if (url.includes("/patches")) leave.abort(new Error("gone")); return fetch(url, init); } }).read(leave.signal);
    expect(await reading.catch((error: Error) => error.message)).toBe("gone");
  });
});

describe("a repository too large to read whole", () => {
  const id = (at: number) => at.toString(16).padStart(40, "0");
  /** A line of `total` commits, told the way a seed tells it: the newest first, as many as asked for. */
  const seedWith = (total: number, { counts = true, most = Infinity }: { counts?: boolean; most?: number } = {}) => (url: string): Reply => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes("/stats/commits/")) return counts ? { json: { commits: total } } : { status: 404, text: "" };
    const [limit, page] = [Number(searchParams.get("perPage")), Number(searchParams.get("page"))];
    if (!pathname.endsWith("/commits")) return { json: Array.from({ length: Math.max(0, Math.min(limit, 1400 - page * limit)) }, (_, at) => ({ id: id(1400 - page * limit - at), title: "Ask", author: { id: "x" }, state: { status: "open" }, discussion: [{ body: "Why?", timestamp: 1 }], revisions: [{ timestamp: 1 }] })) };
    const first = total - page * limit;
    return { json: Array.from({ length: Math.max(0, Math.min(limit, most, first)) }, (_, at) => ({ id: id(first - at), summary: `Change ${first - at}`, description: "", author: { name: "Juno" }, committer: { name: "Juno", time: 1_700_000_000 + first - at }, parents: first - at > 1 ? [id(first - at - 1)] : [] })) };
  };
  const big = async (total: number, options?: Parameters<typeof seedWith>[1]) => {
    const project = json("");
    project.payloads["xyz.radicle.project"].meta.issues = { open: 1000, closed: 400 };
    const { fetch, asked } = replay({ [api(OAK)]: { json: project } }, seedWith(total, options));
    return { asked, history: await createRadicleHistoryReader({ id: RID, sha: id(total) }, { fetch }).read() };
  };

  test("a few thousand commits are read a thousand at a time", async () => {
    const { history: whole, asked } = await big(2_400);
    expect([whole.commits.length, whole.complete]).toEqual([2_400, true]);
    expect(asked.filter((url) => url.includes("/commits?"))).toHaveLength(3);
  });

  test("of a longer past, the latest part and the beginning are read, and what is missing is counted", async () => {
    const { history: part, asked } = await big(7_000);
    expect([part.commits.length, part.complete, part.beginnings!.length, part.beginnings!.at(-1)!.message]).toEqual([5_000, false, 100, "Change 1"]);
    expect(part.gaps[0]).toBe("Of 7,000 commits, the latest 5,000 were read, and the first 100 to see who began it. What came between is missing.");
    expect(part.gaps).toContain("Of 1,400 issues, only the latest 1,000 were read.");
    expect(asked.length).toBeLessThanOrEqual(12);
  });

  test("a seed that sends fewer than it was asked for is not taken for the end", async () => {
    const { history: part } = await big(900, { most: 30, counts: false });
    expect([part.commits.length, part.complete]).toEqual([30, false]);
    expect(part.gaps[0]).toBe("Only the latest 30 commits were read, so the beginnings are missing.");
  });

  test("the last commits of a past just over the limit are not read twice", async () => {
    const { history: part } = await big(5_040);
    expect(part.beginnings).toHaveLength(40);
  });
});

test("whatever a seed sends, the answer is a history or a reason", async () => {
  const some = fc.oneof(fc.jsonValue(), fc.constant([{}]), fc.constant([{ id: "a".repeat(40), discussion: [null], revisions: [{ timestamp: 1e30 }], merges: [{}] }]));
  await fc.assert(fc.asyncProperty(some, some, some, async (commits, issues, patches) => {
    const result = await read({ [api(OAK, COMMITS)]: { json: commits }, [api(OAK, ISSUES)]: { json: issues }, [api(OAK, PATCHES)]: { json: patches } }).catch((error: unknown) => error);
    if (!(result instanceof RepoSourceError)) expect((result as { history: RepositoryHistory }).history.commits).toBeArray();
  }), { numRuns: 150 });
});

describe("what readers share", () => {
  test("a name and an account are one person only when they are mostly met together", () => {
    const met = (...pairs: Array<[string, string, number?]>) => Object.fromEntries(accountsByName(pairs.flatMap(([name, account, times = 1]) => Array.from({ length: times }, () => ({ name, account })))));
    expect(met(["Rūdolfs Ošiņš", "rudolfs"])).toEqual({ "Rūdolfs Ošiņš": "rudolfs" });
    // Met once, and nothing alike: it could be anybody's work.
    expect(met(["Ada Writer", "bo"])).toEqual({});
    expect(met(["Ada Writer", "bo", 2])).toEqual({ "Ada Writer": "bo" });
    expect(met(["Ada Writer", "bo", 2], ["Ada Writer", "cyn", 2])).toEqual({});
    // Someone who sends in everybody's work.
    expect(met(["Ada Writer", "keeper", 3], ["Bo Li", "keeper", 2], ["Cyn Oh", "keeper", 2])).toEqual({});
    expect(met(["Claude", "bo", 9], ["renovate[bot]", "bo", 9])).toEqual({});
  });

  test("the title of a tag is told from its notes", () => {
    expect(tagNotes("v1.0\n----\n\nThe first one.\n")).toEqual({ title: "v1.0", body: "The first one." });
    expect(tagNotes("Release 2\n- one\n- two")).toEqual({ title: "Release 2", body: "- one\n- two" });
    expect(tagNotes("- one\n- two")).toEqual({ title: null, body: "- one\n- two" });
    expect(tagNotes("This version mends\nwhat the last one broke.")).toEqual({ title: null, body: "This version mends\nwhat the last one broke." });
    expect(tagNotes("  \n")).toEqual({ title: null, body: "" });
  });

  test("a tag put on an old commit does not make the version new", () => {
    const commits = ["2026-03-03", "2026-02-02", "2026-01-01"].map((date, at) => ({ sha: String(at), date: `${date}T00:00:00Z`, message: "", author: "", handle: null, coAuthors: [], parents: 1 }));
    expect(releaseDate("2026-03-05T00:00:00Z", "2", commits)).toBe("2026-01-01T00:00:00Z");
    expect(releaseDate("2026-01-20T00:00:00Z", "2", commits)).toBe("2026-01-20T00:00:00Z");
    expect(releaseDate("2026-03-05T00:00:00Z", "0", commits)).toBe("2026-03-05T00:00:00Z");
    expect(releaseDate(null, "1", commits)).toBe("2026-02-02T00:00:00Z");
    expect(releaseDate(null, "unread", commits)).toBeNull();
  });
});
