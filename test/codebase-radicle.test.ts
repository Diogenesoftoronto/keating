/** The Radicle source over recorded replies about rad-ci. Never touches the network. */
import { describe, expect, test } from "bun:test";
import { createRadicleSource, type RadicleTarget } from "../shared/codebase/radicle.js";
import { RADICLE_SEEDS } from "../shared/codebase/radicle-seeds.js";
import { parseRepoRef } from "../shared/codebase/ref.js";
import { RepoSourceError } from "../shared/codebase/source.js";
import { recorded, replay, type Replies, type Reply } from "./fixtures/codebase/replay.js";

const RID = "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG";
const NODE = "z6MkgEMYod7Hxfy9qCvDv5hYHkZ4ciWmLFgfvm3Wn1b2w2FV";
const SHA = "513d03ec351ef2d028c7a99b66bdd34409b030ce";
const [OAK, OTHER] = RADICLE_SEEDS;
const api = (host: string, path = "") => `https://${host}/api/v1/repos/${RID}${path}`;
const raw = (host: string, path: string) => `https://${host}/raw/${RID}/${path}`;
const archive = `${SHA}.tar.gz?prefix=false`;
/** The recording as another seed would have sent it. */
const from = (host: string): Replies => Object.fromEntries(Object.entries(recorded("radicle-rad-ci")).map(([url, reply]) => [url.replace(OAK, host), reply]));
const json = (path: string) => structuredClone((recorded("radicle-rad-ci")[api(OAK, path)] as Reply).json) as Record<string, any>;

function open(changes: Replies = {}, target: Partial<RadicleTarget> = {}, other?: (url: string) => Reply | Error, base = from(OAK)) {
  const { fetch, asked } = replay({ ...base, ...changes }, other);
  return { source: createRadicleSource({ repo: RID, ...target }, { fetch }), asked };
}
/** Opens what a learner pasted. */
function follow(link: string, changes: Replies = {}) {
  const parsed = parseRepoRef(link);
  if (!parsed.ok || parsed.ref.forge !== "radicle") throw new Error("Not a Radicle link.");
  return open(changes, parsed.ref);
}
async function failure(work: Promise<unknown>): Promise<RepoSourceError> {
  try { await work; } catch (error) { if (error instanceof RepoSourceError) return error; throw error; }
  throw new Error("expected a RepoSourceError");
}

describe("Radicle source", () => {
  test("describes, lists and reads a real repository in three requests", async () => {
    const { source, asked } = open();
    expect(await source.describe()).toEqual({
      kind: "radicle", id: RID, owner: null, name: "rad-ci", sha: SHA, subpath: "", committedAt: "2026-09-14T13:35:12Z", ref: null, defaultBranch: "main",
      description: "Emulate Radicle CI locally", homepage: null, license: null, host: OAK,
    });
    expect((await source.listFiles()).map(({ path }) => path)).toEqual([".radicle/ambient.yaml", "LICENSE-MIT", "Makefile", "src/main.rs"]);
    expect(await source.readText("src/main.rs")).toContain("fn main()");
    expect(asked).toEqual([api(OAK), api(OAK, `/commits?parent=${SHA}&perPage=1&page=0`), raw(OAK, archive)]);
  });

  test("one file of a commit that was opened before costs one request, and so does its history", async () => {
    const { source, asked } = open({}, { ref: SHA });
    expect(await source.readText("LICENSE-MIT")).toContain("Permission is hereby granted");
    expect(await source.listCommits!(5)).toHaveLength(5);
    expect(asked).toEqual([raw(OAK, `${SHA}/LICENSE-MIT`), api(OAK, `/commits?parent=${SHA}&perPage=5&page=0`)]);
  });

  test("lists recent commits, newest first", async () => {
    const commits = await open().source.listCommits!(5);
    expect(commits).toHaveLength(5);
    expect(commits[0]).toMatchObject({ sha: SHA, author: "Lars Wirzenius", date: "2026-09-14T13:35:12Z" });
    expect(commits.map((commit) => Object.keys(commit).join())).toEqual(Array(5).fill("sha,subject,author,date"));
  });

  test("finds out whether a link is to a folder or to a file", async () => {
    const page = `https://radicle.network/nodes/${OAK}/${RID}/tree/${SHA}`;
    expect(await follow(`${page}/src`).source.describe()).toMatchObject({ sha: SHA, subpath: "src" });
    expect(await follow(`${page}/src/main.rs`).source.describe()).toMatchObject({ sha: SHA, subpath: "" });
    // A line can only be in a file, so there is nothing to ask.
    const line = follow(`${page}/src/main.rs#L12`);
    expect(await line.source.describe()).toMatchObject({ subpath: "" });
    expect(line.asked.some((url) => url.includes("/tree/"))).toBe(false);
    const folder = await follow(`${page}/src`).source.listFiles();
    expect(folder.map(({ path }) => path)).toEqual(["src/main.rs"]);
  });

  test("opens a contributor's own copy, and tells its branch names from the path after them", async () => {
    const branch = "patches/3c0a4a852f1f547d26eb517faba5cf73d1642e32";
    const at = "19c8992744459a0d41c2d5c05a32a0965a58fc33";
    const commit = json(`/commits?parent=${SHA}&perPage=1&page=0`) as unknown as unknown[];
    const known = { [api(OAK, `/commits?parent=${at}&perPage=1&page=0`)]: { json: commit }, [api(OAK, `/tree/${at}/src`)]: { json: {} } };
    const copy = `https://app.radicle.xyz/nodes/${OAK}/${RID}/remotes/${NODE}`;
    expect(await follow(copy).source.describe()).toMatchObject({ sha: SHA, ref: `refs/namespaces/${NODE}/HEAD` });
    expect(await follow(`${copy}/tree/main`).source.describe()).toMatchObject({ sha: SHA, ref: `refs/namespaces/${NODE}/refs/heads/main` });
    expect(await follow(`${copy}/tree/${branch}/src`, known).source.describe()).toMatchObject({ ref: `refs/namespaces/${NODE}/refs/heads/${branch}`, subpath: "src" });
    expect((await failure(follow(`${copy}/tree/gone`).source.describe())).message).toBe("rad-ci has nothing named gone.");
    // Seeds answer with an error of their own about somebody they do not know.
    const stranger = follow(copy, { [api(OAK, `/remotes/${NODE}`)]: { status: 500 } });
    expect(await failure(stranger.source.describe())).toMatchObject({ detail: { code: "not_found", what: "ref" } });
  });

  test("finds a branch or a tag by name", async () => {
    const about = json("");
    about.refs = { refs: { "refs/heads/main": SHA, "refs/heads/both": SHA }, tags: { "refs/tags/v1.0": { commit: SHA }, "refs/tags/both": { commit: "a".repeat(40) }, "refs/tags/broken": {} } };
    for (const ref of ["main", "refs/heads/main", "v1.0", "refs/tags/v1.0", "both", SHA.toUpperCase()]) {
      expect(await open({ [api(OAK)]: { json: about } }, { ref }).source.describe()).toMatchObject({ sha: SHA, ref });
    }
    expect((await failure(open({ [api(OAK)]: { json: about } }, { ref: "broken" }).source.describe())).detail).toEqual({ code: "not_found", what: "ref" });
    expect((await failure(open({}, { ref: "513d03e" }).source.describe())).message).toBe("Radicle needs the whole id of a commit, and 513d03e is only the start of one.");
  });

  test("asks the seed in the link first, then the public ones, and remembers which one answered", async () => {
    const mine = "seed.example.net";
    const linked = open({}, { host: mine }, undefined, from(OTHER));
    expect(await linked.source.describe()).toMatchObject({ host: OTHER, sha: SHA });
    expect(linked.asked.map((url) => new URL(url).host)).toEqual([mine, OAK, OTHER, OTHER]);
    await linked.source.listFiles();
    expect(linked.asked.slice(4)).toEqual([raw(OTHER, archive)]);
    // A seed must not send the question on, for instance to a machine in the reader's own network.
    const sent: Array<string | undefined> = [];
    await createRadicleSource({ repo: RID, host: mine }, { fetch: (url, init) => { sent.push(init?.redirect); return replay(from(OTHER)).fetch(url, init); } }).describe();
    expect(sent).toEqual(Array(4).fill("error"));
    // A link to a well-known seed is not a reason to ask it twice.
    const known = open({}, { host: OTHER.toUpperCase() }, () => ({ status: 404 }), {});
    await failure(known.source.describe());
    expect(known.asked.map((url) => new URL(url).host)).toEqual([OTHER, OAK]);
  });

  test("says when no seed holds a repository, and which seeds it asked", async () => {
    for (const work of [(source: ReturnType<typeof open>["source"]) => source.describe(), (source: ReturnType<typeof open>["source"]) => source.readChange!({ commit: SHA })]) {
      const lost = await failure(work(open({}, {}, () => ({ status: 404 }), {}).source));
      expect([lost.detail, lost.message]).toEqual([{ code: "not_found", what: "repository", asked: [OAK, OTHER] }, `None of the Radicle seeds Keating asked holds ${RID}: ${OAK}, ${OTHER}.`]);
    }
  });

  test("a seed that is down is named, not taken for one that lacks the repository", async () => {
    const down = await failure(open({}, {}, (url) => url.includes(OTHER) ? new TypeError("offline") : { status: 404 }, {}).source.describe());
    expect([down.detail, down.message]).toEqual([{ code: "network", status: null, host: OTHER }, `The Radicle seed ${OTHER} did not answer.`]);
    const { source } = open({}, {}, (url) => url.includes(OAK) ? { status: 503 } : { status: 404 }, from(OTHER));
    expect(await source.describe()).toMatchObject({ host: OTHER });
  });

  test("does not believe a missing file until the seed is known to hold the repository", async () => {
    const file = `${SHA}/gone.rs`;
    const here = open({}, { ref: SHA });
    const gone = await failure(here.source.readText("gone.rs"));
    expect([gone.detail, gone.message]).toEqual([{ code: "not_found", what: "path" }, "rad-ci has no file gone.rs at this commit."]);
    // The other seed was asked too, and it does not hold the repository.
    expect(here.asked).toEqual([raw(OAK, file), api(OAK), raw(OTHER, file), api(OTHER)]);
    const moved = open({}, { ref: SHA }, () => ({ status: 404 }), from(OTHER));
    expect(await moved.source.readText("LICENSE-MIT")).toContain("Permission is hereby granted");
  });

  test("a busy seed says when to come back, and one refusal does not hide another seed", async () => {
    const busy: Reply = { status: 429, headers: { "ratelimit-reset": "12" } };
    const { detail } = await failure(open({}, {}, (url) => url.includes(OAK) ? busy : { status: 404 }, {}).source.describe());
    expect(detail).toMatchObject({ code: "rate_limited", host: OAK, authenticated: false });
    expect((detail as { resetAt: number }).resetAt).toBeGreaterThan(Date.now() + 5_000);
    expect(await open({}, {}, () => busy, from(OTHER)).source.describe()).toMatchObject({ host: OTHER });
  });

  test("a reply in a form it does not know is refused, not guessed at", async () => {
    for (const reply of [{ json: [] }, { text: "<!doctype html>" }, { json: { payloads: { "xyz.radicle.project": { data: { name: "x" }, meta: { head: "HEAD" } } } } }]) {
      expect((await failure(open({ [api(OAK)]: reply }).source.describe())).detail).toEqual({ code: "invalid_response", host: OAK });
    }
    for (const target of [{ repo: "rad:short" }, { host: "localhost:8080" }, { host: "10.0.0.1" }, { ref: "a..b" }, { subpath: "../up" }]) {
      expect(() => createRadicleSource({ repo: RID, ...target })).toThrow(TypeError);
    }
  });
});

describe("changes on Radicle", () => {
  const ONCE = "3fc2f3a08bd58bbd1b2e1a46f41709d363ca790a";
  const TWICE = "d09152f735e69905bf429bd351905486ea0aeb79";
  test("reads a merged patch: its words, its files and when it was merged", async () => {
    const { source, asked } = open();
    const change = await source.readChange!({ pull: ONCE.toUpperCase() });
    expect(change).toMatchObject({
      kind: "pull", number: ONCE, title: "fix: drop debug print", body: null, author: "liw", state: "merged", date: "2026-04-20T16:19:56Z",
      from: "146b98f2deab97695a67f6a2eca552a4752d4c0f", to: "44c06f15e8b2467910f21331e38ac67e886bce75", url: `https://radicle.network/nodes/${OAK}/${RID}/patches/${ONCE}`,
    });
    expect(change.revision).toBeUndefined();
    // Not every seed sends the commits along.
    expect(change.commits).toBeUndefined();
    expect(change.files).toHaveLength(1);
    const [{ patch, ...file }] = change.files as [typeof change.files[number]];
    expect(file).toEqual({ path: "src/main.rs", status: "modified", additions: 0, deletions: 1 });
    expect(patch!.split("\n").filter((line) => /^[-+]/.test(line))).toHaveLength(1);
    expect(asked).toHaveLength(3);
  });

  test("shows the version that was merged, or the one before it when that one is empty", async () => {
    const { source, asked } = open();
    expect(await source.readChange!({ pull: TWICE })).toMatchObject({
      revision: { number: 1, of: 2, author: null }, from: "ee9ab3d97691e904ee5c39405041cb933bb29e69", to: "92b34a783ee7a4d6b489a6c6a4bdafc4aab2a8bd", date: "2026-09-07T08:54:47Z",
    });
    expect(asked.at(-1)).toContain("/diff/ee9ab3d");
  });

  test("brings what its commits say, oldest first and without the addresses in them", async () => {
    const at = "/diff/ee9ab3d97691e904ee5c39405041cb933bb29e69/92b34a783ee7a4d6b489a6c6a4bdafc4aab2a8bd";
    const diff = json(at);
    const [head] = diff.commits;
    const url = (sha: string) => `https://radicle.network/nodes/${OAK}/${RID}/commits/${sha}`;
    expect((await open().source.readChange!({ pull: TWICE })).commits).toMatchObject([{ sha: head.id, message: head.summary, author: "Lars Wirzenius", parents: 1, date: "2026-09-04T14:02:49Z", url: url(head.id) }]);
    const [last, wrapped, first] = ["a", "b", "c"].map((letter) => letter.repeat(40)) as [string, string, string];
    const ada = { name: "Ada", email: "ada@example.org" };
    diff.commits = [
      { ...head, id: last, parents: [wrapped], author: ada, summary: "Keep the last line", description: "The reader stopped early.\n\nCo-authored-by: Cy <cy@example.org>", committer: { name: "Bo", email: "bo@example.org", time: 1788530569 } },
      // A seed puts a first paragraph of several lines on one, and then sends the whole message after it.
      { ...head, id: wrapped, parents: [first], summary: "Read the files as they are in the folder", description: "Read the files as they are\nin the folder\n\nA copy can be old." },
      { ...head, id: first, parents: [], summary: "Begin", description: "" }, { id: "HEAD" }, null,
    ];
    const { commits } = await open({ [api(OAK, at)]: { json: diff } }).source.readChange!({ pull: TWICE });
    expect(commits).toMatchObject([
      { sha: first, message: "Begin", parents: 0 },
      { sha: wrapped, message: "Read the files as they are\nin the folder\n\nA copy can be old." },
      { sha: last, message: "Keep the last line\n\nThe reader stopped early.\n\nCo-authored-by: Cy <[address removed]>", author: "Ada", appliedBy: "Bo", coAuthors: ["Cy"], url: url(last) },
    ]);
    expect(JSON.stringify(commits)).not.toContain("@");
  });

  test("shows the latest version of an open patch and says who sent it", async () => {
    const patch = json(`/patches/${TWICE}`);
    patch.merges = [];
    patch.state = { status: "draft" };
    Object.assign(patch.revisions[1], { base: "b".repeat(40), author: { id: `did:key:${NODE}` } });
    const diff = json("/diff/ee9ab3d97691e904ee5c39405041cb933bb29e69/92b34a783ee7a4d6b489a6c6a4bdafc4aab2a8bd");
    const { source } = open({ [api(OAK, `/patches/${TWICE}`)]: { json: patch }, [api(OAK, `/diff/${"b".repeat(40)}/${patch.revisions[1].oid}`)]: { json: diff } });
    expect(await source.readChange!({ pull: TWICE })).toMatchObject({ state: "open", revision: { number: 2, of: 2, author: `id ${NODE.slice(0, 12)}` }, date: "2026-09-04T14:03:43Z" });
  });

  test("reads a commit with its parent, in every form its lines come in", async () => {
    const commit = json(`/commits/${SHA}`);
    const change = await open().source.readChange!({ commit: SHA });
    expect(change).toMatchObject({ kind: "commit", number: null, state: null, author: "Lars Wirzenius", from: commit.commit.parents[0], to: SHA, url: `https://radicle.network/nodes/${OAK}/${RID}/commits/${SHA}` });
    expect(change.files.length).toBeGreaterThan(0);
    expect(change.commits).toMatchObject([{ sha: SHA, message: "chore: update dch", parents: 1 }]);
    const hunk = { header: "@@ -1 +1,2 @@\n", lines: [{ type: "deletion", line: [104, 105, 10] }, { type: "addition", line: "hi\n" }, { type: "addition", line: "there" }, { type: "mystery", line: "?" }] };
    commit.diff = { files: [
      { status: "modified", path: "a.txt", diff: { hunks: [hunk], stats: { additions: 2, deletions: 1 } } },
      { status: "moved", oldPath: "old.txt", newPath: "new.txt", diff: {} },
      { status: "copied", oldPath: "a.txt", newPath: "copy.txt", diff: { type: "empty" } },
      { status: "deleted", path: "gone.bin", diff: { type: "binary" } },
      { status: "added", path: "../escape", diff: {} }, { status: "unheard-of", path: "b.txt" }, null,
    ] };
    Object.assign(commit.commit, { parents: [], summary: "Say it on one line, and why", description: "Say it on one line,\nand why\n\nBecause it is short." });
    const made = await open({ [api(OAK, `/commits/${SHA}`)]: { json: commit } }).source.readChange!({ commit: SHA });
    expect(made).toMatchObject({ from: null, title: "Say it on one line, and why", body: "Because it is short." });
    expect(made.files).toEqual([
      { path: "a.txt", status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1,2 @@\n-hi\n+hi\n+there\n\\ No newline at end of file" },
      { path: "new.txt", previousPath: "old.txt", status: "renamed", additions: 0, deletions: 0 },
      { path: "copy.txt", status: "added", additions: 0, deletions: 0 },
      { path: "gone.bin", status: "removed", additions: 0, deletions: 0 },
    ]);
  });

  test("keeps addresses out of what a commit and a patch say", async () => {
    const [commit, patch] = [json(`/commits/${SHA}`), json(`/patches/${TWICE}`)];
    Object.assign(commit.commit, { summary: "Fix it for ada@example.org", description: "Reported-by: Bo <bo@example.org>", author: { name: "ada@example.org", email: "ada@example.org" } });
    Object.assign(patch, { title: "Ask ada@example.org" });
    patch.revisions[0].description = "Bo <bo@example.org> has seen it.";
    const { source } = open({ [api(OAK, `/commits/${SHA}`)]: { json: commit }, [api(OAK, `/patches/${TWICE}`)]: { json: patch }, [api(OAK, `/commits?parent=${SHA}&perPage=1&page=0`)]: { json: [commit.commit] } }, { ref: SHA });
    expect(await source.readChange!({ commit: SHA })).toMatchObject({ title: "Fix it for …", body: "Reported-by: Bo <[address removed]>", author: null });
    expect(await source.readChange!({ pull: TWICE })).toMatchObject({ title: "Ask …", body: "Bo <[address removed]> has seen it." });
    expect(await source.listCommits!(1)).toMatchObject([{ subject: "Fix it for …", author: null }]);
  });

  test("says what is missing, and asks for the whole of a short id", async () => {
    const missing = `${"0".repeat(39)}1`;
    const said = async (change: { pull: string } | { commit: string }) => { const { detail, message } = await failure(open().source.readChange!(change)); expect(detail).toEqual({ code: "not_found", what: "ref" }); return message; };
    expect(await said({ pull: missing })).toBe("rad-ci has no patch 0000000.");
    expect(await said({ commit: missing })).toBe("rad-ci has no commit 0000000.");
    expect(await said({ commit: "513d03e" })).toBe("Radicle needs the whole id, and 513d03e is only the start of one. Copy the link from the page of the commit.");
    expect(await said({ pull: "3fc2f3a" })).toContain("Copy the link from the page of the patch.");
    expect(await said({ pull: "12" })).toBe("That is not a commit or a patch on Radicle.");
  });
});
