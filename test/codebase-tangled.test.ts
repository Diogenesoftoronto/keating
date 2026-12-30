/** The Tangled source over recorded replies about bomb.sh/args and one merged pull request. Never touches the network. */
import { describe, expect, test } from "bun:test";
import { RepoSourceError, type RepoSource } from "../shared/codebase/source.js";
import { createTangledSource, type TangledTarget } from "../shared/codebase/tangled.js";
import { recorded, replay, type Replies, type Reply } from "./fixtures/codebase/replay.js";
import { tarGz } from "./fixtures/codebase/tar.js";

const API = "https://api.tangled.org/xrpc";
const KNOT = "https://knot1.tangled.sh/xrpc";
const ARGS = "did:plc:fpp3tb3sxtikwyfxt3pi7gdl";
const CORE = "did:plc:j5hmlfdrwkvtxm7cjmu7j2is";
const OWNER = "did:plc:mfgkkolrah3jkjfica2vzt5k";
const SHA = "0db73d473f4eb4a0464872103641335daad5d85c";
const q = encodeURIComponent;
const replies = () => recorded("tangled-args");
const base64 = (entries: Parameters<typeof tarGz>[0]) => tarGz(entries, "gnu").toString("base64");

/** Opens a repository with some of the recorded replies replaced. */
function open(changes: Replies = {}, target: Partial<TangledTarget> = {}, other?: (url: string) => Reply | Error) {
  const { fetch, asked } = replay({ ...replies(), ...changes }, other);
  return { source: createTangledSource({ owner: "bomb.sh", repo: "args", ...target }, { fetch }), asked };
}
const byId: Partial<TangledTarget> = { id: ARGS, ref: SHA };
async function failure(work: Promise<unknown>): Promise<RepoSourceError> {
  try { await work; } catch (error) { if (error instanceof RepoSourceError) return error; throw error; }
  throw new Error("expected a RepoSourceError");
}
const commit = (oid: string, parents: string[] = []) => ({ json: { commits: [{ oid, parents, message: "Say it\n\nwith a reason\n", author: { name: "Ada", when: "2026-01-02T03:04:05+02:00" }, committer: { name: "Bo", when: "2026-01-02T05:00:00+02:00" } }] } });
const commits = (ref: string, limit = 1, repo = ARGS) => `${API}/org.tangled.temp.git.listCommitsByRef?repo=${q(repo)}&ranges=${q(ref)}&limit=${limit}`;
const refused = (error: string, status = 404): Reply => ({ status, json: { error, message: "no" } });
const knotCommits = (ref: string) => `${KNOT}/org.tangled.git.listCommits?repo=${q(ARGS)}&ref=${ref}&limit=1`;
/** Gives every recorded address that starts like this one reply. */
const all = (start: string, reply: Reply | Error): Replies => Object.fromEntries(Object.keys(replies()).filter((url) => url.startsWith(start)).map((url) => [url, reply]));
/** Everything the API knows about git is out of order; accounts and records still work. */
const noGit = (reply: Reply | Error) => all(`${API}/org.tangled.temp.git.`, reply);
const noKnot = all(KNOT, new TypeError("offline"));

describe("Tangled source", () => {
  test("describes, lists and reads a real repository in four requests", async () => {
    const { source, asked } = open();
    expect(await source.describe()).toEqual({
      kind: "tangled", id: ARGS, owner: "bomb.sh", name: "args", sha: SHA, subpath: "", committedAt: "2026-11-16T16:38:13Z", ref: null,
      defaultBranch: "main", description: "[READ-ONLY] Mirror of https://github.com/bombshell-dev/args. <1kB CLI flag parser", homepage: null, license: null,
    });
    expect(source.bringsText).toBe(true);
    expect((await source.listFiles()).map(({ path }) => path)).toEqual(["LICENSE", "README.md", "src/index.ts", "src/types.ts", "test/flags.test.ts"]);
    expect(await source.readText("src/index.ts")).toContain("export function parse");
    expect(asked).toHaveLength(4);
    expect(asked.every((url) => url.startsWith(API))).toBe(true);
  });

  test("a repository opened before is found by its own DID, and one of its files or its history costs one request", async () => {
    const { source, asked } = open({ [commits(SHA)]: commit(SHA) }, { ...byId, owner: "an.old-name.example.net", repo: "before" });
    expect(await source.readText("LICENSE")).toContain("MIT License");
    expect(asked).toEqual([`${API}/org.tangled.temp.git.getBlob?repo=${q(ARGS)}&ref=${SHA}&path=LICENSE`]);
    expect(await source.listCommits!(5)).toHaveLength(5);
    expect(asked.slice(1)).toEqual([commits(SHA, 5)]);
    expect(await source.describe()).toMatchObject({ id: ARGS, owner: "bomb.sh", name: "args" });
    const folder = open({ [`${commits(SHA, 3)}&path=src`]: { json: { commits: [] } } }, { ...byId, subpath: "src" });
    expect(await folder.source.listCommits!(3)).toEqual([]);
    expect(folder.asked).toEqual([`${commits(SHA, 3)}&path=src`]);
  });

  test("an account whose handle does not resolve is shown by its DID", async () => {
    const lost = { json: { did: OWNER, handle: "handle.invalid" } };
    expect((await open({ [`${API}/blue.microcosm.identity.resolveMiniDoc?identifier=${q(OWNER)}`]: lost }, { owner: null, repo: ARGS, id: ARGS }).source.describe()).owner).toBe(OWNER);
    expect((await open({ [`${API}/blue.microcosm.identity.resolveMiniDoc?identifier=${q(OWNER)}`]: new TypeError("offline") }, { owner: OWNER }).source.describe()).owner).toBe(OWNER);
  });

  test("lists recent commits, newest first, and those of one folder", async () => {
    const { source, asked } = open();
    const listed = await source.listCommits!(5);
    expect(listed).toHaveLength(5);
    expect(listed[0]).toEqual({ sha: SHA, subject: "chore: pin automation action (#18)", author: "Felix Schneider", date: "2026-11-16T16:38:13Z" });
    expect(Object.keys(listed[1]!)).toEqual(["sha", "subject", "author", "date"]);
    const folder = open({ [`${commits(SHA, 3)}&path=src`]: { json: { commits: [] } } }, { subpath: "src" });
    expect(await folder.source.listCommits!(3)).toEqual([]);
    expect(folder.asked.at(-1)).toEndWith("&path=src");
    expect(asked.some((url) => url.includes("path="))).toBe(false);
  });

  test("tells a branch name with slashes from the path after it", async () => {
    const nothing = refused("RefNotFound");
    const { source, asked } = open({ [commits("feature")]: nothing, [commits("feature/flags")]: commit("a".repeat(40)) }, { ref: "feature", refPath: "feature/flags/src", subpath: "flags/src" }, () => nothing);
    expect(await source.describe()).toMatchObject({ sha: "a".repeat(40), ref: "feature/flags", subpath: "src", committedAt: "2026-01-02T03:00:00Z" });
    expect(asked).not.toContain(commits("feature/flags/src"));
    // For a link to a file, what follows the branch is that file, not a folder to limit the index to.
    const file = open({ [commits("feature")]: nothing, [commits("feature/flags")]: commit("a".repeat(40)) }, { ref: "feature", refPath: "feature/flags/src/index.ts" }, () => nothing);
    expect((await file.source.describe()).subpath).toBe("");
  });

  test("keeps addresses out of the list of commits", async () => {
    const sent = commit(SHA);
    Object.assign(sent.json.commits[0]!, { message: "Fix it for ada@example.org", author: { name: "ada@example.org", when: "2026-01-02T03:04:05+02:00" } });
    expect(await open({ [commits(SHA, 1)]: sent }, byId).source.listCommits!(1)).toMatchObject([{ subject: "Fix it for …", author: null }]);
  });

  test("says what is missing: the account, the repository, the branch, the folder or the file", async () => {
    const said = async (target: Partial<TangledTarget>, work: (source: RepoSource) => Promise<unknown> = (source) => source.describe()) => { const { detail, message } = await failure(work(open({}, target).source)); return [detail, message]; };
    expect(await said({ owner: "nobody.example.net" })).toEqual([{ code: "not_found", what: "repository" }, "Nobody on Tangled is called nobody.example.net."]);
    expect(await said({ repo: "nothing-here" })).toEqual([{ code: "not_found", what: "repository" }, "Tangled has no repository at bomb.sh/nothing-here, or it is private."]);
    expect(await said({ ref: "nope" })).toEqual([{ code: "not_found", what: "ref" }, "bomb.sh/args has nothing named nope."]);
    expect(await said({ subpath: "nowhere" }, (source) => source.listFiles())).toEqual([{ code: "not_found", what: "path" }, "args has no folder nowhere at this commit."]);
    expect(await said(byId, (source) => source.readText("gone.md"))).toEqual([{ code: "not_found", what: "path" }, "bomb.sh/args has no file gone.md at this commit."]);
    expect(await said(byId, (source) => source.readText("../../etc/passwd"))).toEqual([{ code: "not_found", what: "path" }, "That is not a repository path."]);
    const empty = open({ [commits("HEAD")]: refused("RefNotFound"), [knotCommits("HEAD")]: refused("RefNotFound") });
    expect((await failure(empty.source.describe())).message).toBe("bomb.sh/args has no commits yet.");
  });

  test("does not wait for the end of an error page that has none", async () => {
    let sent = 0;
    const endless = () => new Response(new ReadableStream({ pull(stream) { sent += 1; stream.enqueue(new Uint8Array(16 * 1024).fill(32)); } }), { status: 404 });
    const { fetch } = replay(replies());
    const source = createTangledSource({ owner: "bomb.sh", repo: "args" }, { fetch: async (url, init) => /org\.tangled\.(?:temp\.)?git\./.test(url) ? endless() : fetch(url, init) });
    expect((await failure(source.describe())).detail).toEqual({ code: "not_found", what: "ref" });
    // Of each of the two servers a little more than 64 kB.
    expect(sent).toBeLessThan(20);
  });

  test("reads from the repository's own knot when the API cannot answer", async () => {
    for (const reply of [new TypeError("offline"), { status: 503 }, refused("RepoNotFound"), { status: 429 }]) {
      const { source, asked } = open(noGit(reply));
      expect(await source.describe()).toMatchObject({ sha: SHA, committedAt: "2026-11-16T16:38:13Z" });
      expect(await source.listFiles()).toHaveLength(5);
      expect(await source.readText("src/types.ts")).toContain("export");
      expect(asked.at(-1)).toStartWith(`${KNOT}/org.tangled.git.getArchive?`);
      // The knot answered last, so it is asked first from then on.
      expect(asked.filter((url) => url.includes("getArchive"))).toHaveLength(1);
    }
  });

  test("lets no knot send a question on to another address", async () => {
    const { fetch } = replay({ ...replies(), ...noGit(new TypeError("offline")) });
    const sent = new Map<string, string | undefined>();
    const source = createTangledSource({ owner: "bomb.sh", repo: "args" }, { fetch: (url, init) => { sent.set(new URL(url).host, init?.redirect); return fetch(url, init); } });
    await source.listFiles();
    expect([...sent]).toEqual([["api.tangled.org", undefined], ["knot1.tangled.sh", "error"]]);
  });

  test("names the server that failed when neither can answer", async () => {
    const said = async (reply: Reply | Error) => { const { detail, message } = await failure(open({ ...noGit(reply), ...noKnot }).source.describe()); return [detail, message]; };
    expect(await said(refused("RepoNotFound"))).toEqual([{ code: "network", status: null, host: "knot1.tangled.sh" }, "The knot knot1.tangled.sh did not answer."]);
    expect(await said({ status: 503 })).toEqual([{ code: "network", status: 503, host: "api.tangled.org" }, "Tangled answered with an error (503)."]);
  });

  test("waits once for a server that is silent, not again for every question", async () => {
    const { source, asked } = open(noKnot, {}, (url) => url.startsWith(KNOT) ? new TypeError("offline") : refused("FileNotFound"));
    for (const name of ["one.md", "two.md", "three.md"]) expect((await failure(source.readText(name))).detail).toEqual({ code: "not_found", what: "path" });
    expect(asked.filter((url) => url.startsWith(KNOT))).toHaveLength(1);
  });

  test("a busy server says when to come back, and a repository that is too large ends the round", async () => {
    const { detail } = await failure(open({ ...noGit({ status: 429, headers: { "retry-after": "30" } }), [knotCommits("HEAD")]: { status: 502 } }).source.describe());
    expect(detail).toMatchObject({ code: "rate_limited", host: "api.tangled.org", authenticated: false });
    const wait = (detail as { resetAt: number }).resetAt - Date.now();
    expect(wait > 25_000 && wait <= 30_000).toBe(true);
    const { source, asked } = open({ [`${API}/org.tangled.temp.git.getArchive?repo=${q(ARGS)}&ref=${SHA}&prefix=r&format=tar.gz`]: refused("ArchiveTooLarge", 413) });
    expect((await failure(source.listFiles())).detail).toEqual({ code: "too_large" });
    expect(asked.some((url) => url.startsWith(KNOT))).toBe(false);
  });

  test("never sends a page to a server that a record names on a private network", async () => {
    const record = (replies()[`${API}/org.tangled.repo.getRepoByName?owner=${q(OWNER)}&name=args`] as Reply).json as Record<string, unknown>;
    for (const knot of ["localhost:5555", "10.0.0.7", "[::1]", "169.254.169.254", "printer.local", "evil.example.org/path", "user@knot.example.net"]) {
      const { source, asked } = open({ ...noGit(refused("RepoNotFound")), [`${API}/org.tangled.repo.getRepoByName?owner=${q(OWNER)}&name=args`]: { json: { ...record, knot } } });
      expect((await failure(source.describe())).detail).toEqual({ code: "not_found", what: "repository" });
      expect(asked.every((url) => url.startsWith(API))).toBe(true);
    }
  });

  test("follows an older at:// address through the account's own record", async () => {
    const [key, pds] = ["3lj7vbqxkzc22", "https://pds.example.net"];
    const target = { owner: OWNER, repo: key };
    const asDid = { json: { did: OWNER, handle: "bomb.sh", pds: `${pds}/` } };
    const record = `${pds}/xrpc/com.atproto.repo.getRecord?repo=${q(OWNER)}&collection=sh.tangled.repo&rkey=${key}`;
    const base = { [`${API}/blue.microcosm.identity.resolveMiniDoc?identifier=${q(OWNER)}`]: asDid, [`${API}/org.tangled.repo.getRepoByName?owner=${q(OWNER)}&name=${key}`]: refused("RecordNotFound") };
    expect(await open({ ...base, [record]: { json: { value: { repoDid: ARGS } } } }, target).source.describe()).toMatchObject({ id: ARGS, owner: "bomb.sh", name: "args", sha: SHA });
    expect(await open({ ...base, [record]: { json: { value: { name: "args" } } } }, target).source.describe()).toMatchObject({ id: ARGS });
    const inside = open({ ...base, [`${API}/blue.microcosm.identity.resolveMiniDoc?identifier=${q(OWNER)}`]: { json: { did: OWNER, handle: "bomb.sh", pds: "https://192.168.1.1/" } } }, target);
    expect((await failure(inside.source.describe())).detail).toEqual({ code: "not_found", what: "repository" });
    expect(inside.asked.every((url) => url.startsWith(API))).toBe(true);
  });

  test("a reply in a form it does not know is refused, not guessed at", async () => {
    for (const json of [[], "text", { commits: "none" }, { commits: [{ oid: "HEAD" }] }]) {
      expect((await failure(open({ [commits("HEAD")]: { json }, [knotCommits("HEAD")]: { json: {} } }).source.describe())).detail).toEqual({ code: "invalid_response", host: "api.tangled.org" });
    }
    expect((await failure(open({ [`${API}/org.tangled.repo.getRepoByName?owner=${q(OWNER)}&name=args`]: { json: { uri: "at://x", value: {} } } }).source.describe())).detail).toEqual({ code: "invalid_response", host: "api.tangled.org" });
    expect(() => createTangledSource({ owner: "not a handle", repo: "args" })).toThrow(TypeError);
    expect(() => createTangledSource({ owner: null, repo: "did:plc:short" })).toThrow(TypeError);
  });

  test("leaving the page ends the work with the page's own reason", async () => {
    const leaving = new AbortController();
    leaving.abort(new Error("left the page"));
    await expect(open().source.describe(leaving.signal)).rejects.toThrow("left the page");
  });
});

describe("changes on Tangled", () => {
  const FIX = "1cf93e05850b6011556d3ebd314f95b3fde2b913";
  test("reads a commit with its parent and patches", async () => {
    const { source, asked } = open({}, byId);
    const change = await source.readChange!({ commit: "1CF93E0" });
    expect(change).toMatchObject({
      kind: "commit", number: null, title: "fix(coercion): fix non-value boolean flags (#8)", author: "René", state: null,
      from: "c8e66428eb91efed57021336c20bdb3dd733a72d", to: FIX, url: `https://tangled.org/${ARGS}/commit/${FIX}`,
    });
    expect(change.files.map(({ path, status, additions, deletions }) => [path, status, additions, deletions])).toEqual([["src/index.ts", "modified", 1, 1], ["test/flags.test.ts", "modified", 21, 0]]);
    expect(change.files[0]!.patch).toStartWith("@@ -");
    expect(change.commits).toMatchObject([{ sha: FIX, message: "fix(coercion): fix non-value boolean flags (#8)", author: "René", parents: 1, url: change.url }]);
    expect(asked).toHaveLength(2);
  });

  test("everything in a repository's first commit is new", async () => {
    const first = "f".repeat(40);
    const { source } = open({
      [commits("fffffff")]: commit(first),
      [`${API}/org.tangled.temp.git.getArchive?repo=${q(ARGS)}&ref=${first}&prefix=r&format=tar.gz`]: { base64: base64([{ name: "r/a.ts", body: "one\ntwo\n" }, { name: "r/b.ts", body: "one" }, { name: "r/logo.png", body: "PNG" }]) },
    }, byId);
    expect(await source.readChange!({ commit: "fffffff" })).toMatchObject({
      title: "Say it", body: "with a reason", date: "2026-01-02T03:00:00Z", from: null, to: first,
      files: [
        { path: "a.ts", status: "added", additions: 2, deletions: 0, patch: "@@ -0,0 +1,2 @@\n+one\n+two" },
        { path: "b.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+one\n\\ No newline at end of file" },
        { path: "logo.png", status: "added", additions: 0, deletions: 0 },
      ],
    });
  });

  const TICKET = q(`at://${CORE}/org.tangled.track.ticket/5071`);
  const core: Partial<TangledTarget> = { owner: "tangled.org", repo: "core" };
  test("reads a merged pull request: its words, its latest version and when it was merged", async () => {
    const { source, asked } = open({}, core);
    const change = await source.readChange!({ pull: "5071" });
    expect(change).toMatchObject({
      kind: "pull", number: "5071", title: "icons: fill folder icons to differentiate from file icons", author: "haripm.com", state: "merged", date: "2026-12-28T00:50:21Z",
      from: "b7fbcb9daa5687821ecafb14e40e7dc1dbcd0630", to: "83431cc0b8f2dab0879dc9632f7c563dc6412cda", url: `https://tangled.org/${CORE}/pulls/5071`, revision: { number: 2, of: 2, author: null },
    });
    expect(change.body).toStartWith("Closes https://tangled.org/tangled.org/core/issues/5068.");
    expect(change.files.map(({ path, additions, deletions }) => [path, additions, deletions])).toEqual([["icons/svg/clone-folder.svg", 1, 1], ["icons/svg/folder-submodule.svg", 1, 1], ["icons/svg/folder.svg", 1, 1]]);
    expect(change.incomplete).toBeUndefined();
    expect(change.commits!.map(({ sha, message, date }) => [sha.slice(0, 7), message, date])).toEqual([
      ["4d54724", "icons: fill folder icons to differentiate from file icons", "2026-12-25T17:41:01Z"], ["83431cc", "icons: fix tip of folder-submodule arrow", "2026-12-27T11:04:17Z"],
    ]);
    expect(asked).toHaveLength(8);
  });

  const RANGE = commits("b7fbcb9daa5687821ecafb14e40e7dc1dbcd0630..83431cc0b8f2dab0879dc9632f7c563dc6412cda", 100, CORE);
  test("brings what its commits say, without the addresses in them, and does without when they cannot be read", async () => {
    const person = (name: string, email: string) => ({ name, email, when: "2026-01-02T03:04:05Z" });
    const [head, first] = ["a".repeat(40), "b".repeat(40)];
    const sent = { commits: [
      { oid: head, parents: [first], message: "Keep the last line\n\nThe reader stopped early.\n\nCo-authored-by: Cy <cy@example.org>\n", author: person("Ada", "ada@example.org"), committer: person("Bo", "bo@example.org") },
      { oid: first, parents: [], message: "A title that goes on\nin the next line", author: person("Claude", "noreply@anthropic.com"), committer: person("Claude", "noreply@anthropic.com") },
    ] };
    const { commits: told } = await open({ [RANGE]: { json: sent } }, core).source.readChange!({ pull: "5071" });
    expect(told).toMatchObject([
      { sha: first, message: "A title that goes on\nin the next line", parents: 0, url: `https://tangled.org/${CORE}/commit/${first}` },
      { sha: head, message: "Keep the last line\n\nThe reader stopped early.\n\nCo-authored-by: Cy <[address removed]>", author: "Ada", appliedBy: "Bo", coAuthors: ["Cy"], parents: 1 },
    ]);
    expect(JSON.stringify(told)).not.toContain("@");
    const whole = await open({}, core).source.readChange!({ pull: "5071" });
    for (const reply of [{ status: 504, json: { error: "ListCommitsTimeout" } }, { json: { commits: [] } }, { json: { commits: [{ oid: "HEAD" }] } }]) {
      const { commits: _, ...rest } = whole;
      expect(await open({ [RANGE]: reply }, core).source.readChange!({ pull: "5071" })).toEqual(rest);
    }
  });

  test("compares a pull request with the commit it left its target at", async () => {
    const [base, head] = ["b7fbcb9daa5687821ecafb14e40e7dc1dbcd0630", "83431cc0b8f2dab0879dc9632f7c563dc6412cda"];
    const mergeBase = `${API}/org.tangled.temp.git.getMergeBase?repos=${q(CORE)}&base=${base}&head=${head}`;
    // What the target gained since then is no part of it, so the patch begins there too.
    const left = "e".repeat(40);
    const patches = (from: string) => `${API}/org.tangled.temp.git.formatPatch?repo=${q(CORE)}&from=${from}&to=${head}&combined=true`;
    expect(await open({ [mergeBase]: { json: { commit: left } }, [patches(left)]: replies()[patches(base)]! }, core).source.readChange!({ pull: "5071" })).toMatchObject({ from: left, files: expect.arrayContaining([expect.objectContaining({ patch: expect.any(String) })]) });
    expect((await open({ [mergeBase]: refused("NoMergeBase") }, core).source.readChange!({ pull: "5071" })).from).toBe(base);
    // Losing the log only loses the date of the merge.
    const noLog = await open({ [`${API}/org.tangled.temp.track.listTicketEvents?ticket=${TICKET}&limit=1000`]: { status: 502 } }, core).source.readChange!({ pull: "5071" });
    expect(noLog).toMatchObject({ state: "merged", date: "2026-12-25T18:27:47Z" });
  });

  test("tells an issue from a pull request, and a missing one from both", async () => {
    expect((await failure(open({}, core).source.readChange!({ pull: "1" }))).message).toBe("#1 in tangled.org/core is an issue, not a pull request.");
    const missing = await failure(open({}, core, () => refused("RecordNotFound")).source.readChange!({ pull: "999999" }));
    expect(missing.detail.code).toBe("not_found");
    for (const change of [{ pull: "../../x" }, { commit: "main" }, { commit: "abc" }]) expect((await failure(open({}, core).source.readChange!(change))).detail).toEqual({ code: "not_found", what: "ref" });
  });
});
