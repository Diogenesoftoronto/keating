/** The one place a forge is chosen, the servers behind it, and the diffs forges send as text. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { changedFiles, MAX_CHANGED_FILES, newFile, readUnifiedDiff } from "../shared/codebase/forge-diff.js";
import { changeName, createRepoSource, FORGES, forgeLink, isForge, targetOf } from "../shared/codebase/forge.js";
import { askOnce } from "../shared/codebase/http.js";
import { parseRepoRef, type RepoRef } from "../shared/codebase/ref.js";
import { cleanWords, KEY_REMOVED } from "../shared/codebase/plain.js";
import { atMost, inTurn } from "../shared/codebase/servers.js";
import { RepoSourceError, type RepoChange, type RepoSourceErrorDetail } from "../shared/codebase/source.js";
import { FORGE_KINDS, type RepoIdentity } from "../shared/codebase/types.js";
import { validateCodebaseIndex } from "../shared/codebase/validate.js";
import { whatWasSaid, whyReview } from "../shared/codebase/why/changes.js";
import { recorded, replay } from "./fixtures/codebase/replay.js";

const SHA = "0db73d473f4eb4a0464872103641335daad5d85c";
const RID = "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG";
const DID = "did:plc:fpp3tb3sxtikwyfxt3pi7gdl";
const gitHub: RepoIdentity = { kind: "github", owner: "Sindresorhus", name: "is-odd.js", sha: SHA, subpath: "", committedAt: null };
const tangled: RepoIdentity = { kind: "tangled", id: DID, owner: "bomb.sh", name: "args", sha: SHA, subpath: "", committedAt: null };
const radicle: RepoIdentity = { kind: "radicle", id: RID, owner: null, name: "rad-ci", sha: SHA, subpath: "", committedAt: null };
const read = (link: string | undefined): RepoRef => {
  const parsed = parseRepoRef(link ?? "");
  if (!parsed.ok) throw new Error(`${link}: ${parsed.message}`);
  return parsed.ref;
};
const refusal = (detail: RepoSourceErrorDetail) => new RepoSourceError(detail, detail.code);

describe("the table of forges", () => {
  test("has a row for every forge, and none for a folder or a pasted snippet", () => {
    expect(Object.keys(FORGES).sort()).toEqual([...FORGE_KINDS].sort());
    expect(FORGE_KINDS.every(isForge)).toBe(true);
    for (const kind of ["local", "memory"] as const) {
      expect(isForge(kind)).toBe(false);
      expect(targetOf({ ...gitHub, kind })).toBeNull();
      expect(forgeLink({ kind, owner: null, name: "x" })).toBeUndefined();
    }
  });

  test("every link it writes is one a learner can paste back", () => {
    const segment = fc.stringMatching(/^[A-Za-z0-9 _.()#%?&+éß-]{1,12}$/).filter((name) => name.trim() === name && !/^\.+$/.test(name));
    fc.assert(fc.property(fc.constantFrom(gitHub, tangled, radicle), fc.array(segment, { minLength: 1, maxLength: 4 }), fc.integer({ min: 1, max: 5000 }), fc.integer({ min: 0, max: 300 }), (repo, segments, start, more) => {
      const path = segments.join("/");
      const here = read(forgeLink(repo));
      expect([here.forge, here.id ?? null, here.ref, here.file]).toEqual([repo.kind, repo.id ?? null, null, null] as never);
      const lines = read(forgeLink(repo, { sha: SHA, path, startLine: start, endLine: start + more }));
      expect([lines.ref, lines.file, lines.lines]).toEqual([SHA, path, { start, end: repo.kind === "radicle" ? start : start + more }]);
      expect(read(forgeLink(repo, { sha: SHA, path })).file).toBe(path);
      expect(read(forgeLink(repo, { sha: SHA })).ref).toBe(SHA);
      expect(read(forgeLink(repo, { commit: SHA })).ref).toBe(SHA);
    }), { numRuns: 300 });
    expect(read(forgeLink(gitHub, { pull: 12 })).pull).toBe(12);
    expect(read(forgeLink(tangled, { pull: "5071" })).pull).toBe("5071");
    expect(read(forgeLink(radicle, { pull: SHA })).pull).toBe(SHA);
    expect(read(forgeLink({ ...radicle, host: "seed.example.net" })).host).toBe("seed.example.net");
  });

  test("GitHub's links have the form they always had", () => {
    expect(forgeLink(gitHub)).toBe("https://github.com/Sindresorhus/is-odd.js");
    expect(forgeLink(gitHub, { sha: SHA, path: "src/a b.ts", startLine: 3, endLine: 9 })).toBe(`https://github.com/Sindresorhus/is-odd.js/blob/${SHA}/src/a%20b.ts#L3-L9`);
    expect(forgeLink(gitHub, { sha: SHA, path: "a.ts", startLine: 3 })).toEndWith("/a.ts#L3");
    expect(forgeLink({ kind: "github", owner: null, name: "x" })).toBeUndefined();
  });

  test("opens a stored repository again at the commit it was stored at", async () => {
    expect(targetOf(gitHub)).toEqual({ forge: "github", owner: "Sindresorhus", repo: "is-odd.js", ref: SHA, subpath: "" });
    expect(targetOf(tangled, { ref: null })).toEqual({ forge: "tangled", owner: "bomb.sh", repo: "args", id: DID, ref: null, subpath: "" });
    expect(targetOf({ ...radicle, host: "seed.example.net" })).toEqual({ forge: "radicle", owner: null, repo: RID, id: RID, host: "seed.example.net", ref: SHA, subpath: "" });
    const files = await Promise.all([[tangled, "tangled-args", "LICENSE"], [{ ...radicle, sha: "513d03ec351ef2d028c7a99b66bdd34409b030ce" }, "radicle-rad-ci", "LICENSE-MIT"]].map(([repo, recording, path]) =>
      createRepoSource(targetOf(repo as RepoIdentity)!, { fetch: replay(recorded(recording as string)).fetch }).readText(path as string)));
    expect(files.every((text) => text.includes("Permission is hereby granted"))).toBe(true);
  });

  test("an index of either forge's repository can be stored, checked and opened again", async () => {
    for (const [repo, recording] of [[tangled, "tangled-args"], [{ ...radicle, sha: "513d03ec351ef2d028c7a99b66bdd34409b030ce" }, "radicle-rad-ci"]] as const) {
      const { fetch, asked } = replay(recorded(recording));
      const { index, files } = await buildCodebaseIndex(createRepoSource(targetOf(repo, { ref: null })!, { fetch }));
      const stored: unknown = JSON.parse(JSON.stringify(index));
      expect(validateCodebaseIndex(stored)).toBe(true);
      expect(index.repo).toMatchObject({ kind: repo.kind, id: repo.id, owner: repo.owner, name: repo.name, sha: repo.sha });
      expect(targetOf(index.repo)).toEqual(targetOf(repo));
      // Which seed answered is not part of the index: another one gives the same files.
      expect(index.repo).not.toHaveProperty("host");
      expect(index.license).toMatchObject({ spdx: "MIT" });
      expect(files.size).toBe(index.files.length);
      // The files came with the list of them.
      expect(asked.filter((url) => /tar\.gz/.test(url))).toHaveLength(1);
      expect(asked.length).toBeLessThanOrEqual(4);
    }
  });

  test("work that opens one repository several times asks each question once, and for each file every time", async () => {
    for (const [repo, recording, questions] of [[tangled, "tangled-args", 3], [{ ...radicle, sha: "513d03ec351ef2d028c7a99b66bdd34409b030ce" }, "radicle-rad-ci", 2]] as const) {
      const { fetch, asked } = replay(recorded(recording));
      const shared = askOnce(fetch);
      const work = async () => { const source = createRepoSource(targetOf(repo, { ref: null })!, { fetch: shared }); return [await source.describe(), await source.listFiles()]; };
      const first = await work();
      expect(await work()).toEqual(first);
      expect(asked.filter((url) => !url.includes(".gz"))).toHaveLength(questions);
      expect(asked.filter((url) => url.includes(".gz"))).toHaveLength(2);
    }
  });

  test("asks again after a failure, and with other headers", async () => {
    const json = { "content-type": "application/json; charset=utf-8" };
    const replies = [new TypeError("offline"), new Response("{}", { status: 404, headers: json }), new Response("[1]", { headers: json }), new Response("[2]", { headers: json })];
    let sent = 0;
    const shared = askOnce(async () => { const reply = replies[sent++]!; if (reply instanceof Error) throw reply; return reply; });
    const text = async (Accept?: string) => (await shared("https://a.example/x", Accept ? { headers: { Accept } } : undefined)).text();
    await expect(text()).rejects.toThrow("offline");
    expect([await text(), await text(), await text(), await text("text/plain"), await text(), await text("text/plain")]).toEqual(["{}", "[1]", "[1]", "[2]", "[1]", "[2]"]);
    expect(sent).toBe(4);
  });

  test("a token goes to GitHub and nowhere else", async () => {
    const headers: Array<[string, string | undefined]> = [];
    for (const repo of [gitHub, tangled, radicle]) {
      const source = createRepoSource(targetOf(repo)!, { token: "secret", fetch: async (url, init) => { headers.push([new URL(url).host, init?.headers?.Authorization ?? init?.headers?.authorization]); return new Response("", { status: 404 }) as never; } });
      await source.describe().catch(() => undefined);
    }
    expect(headers.some(([host, sent]) => host === "api.github.com" && sent?.includes("secret"))).toBe(true);
    expect(headers.filter(([host, sent]) => host !== "api.github.com" && sent)).toEqual([]);
    expect(new Set(headers.map(([host]) => host)).size).toBeGreaterThan(2);
    expect(() => createRepoSource({ forge: "github", owner: null, repo: "x" })).toThrow(TypeError);
  });

  test("what the author of a change wrote is quoted on every forge, with a link to where it stands", () => {
    const base32 = [..."abcdefghijklmnopqrstuvwxyz234567"];
    const base58 = [..."123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"];
    const word = (letters: string[], length: number) => fc.array(fc.constantFrom(...letters), { minLength: length, maxLength: length }).map((all) => all.join(""));
    const ids = fc.record({ tangled: word(base32, 24), radicle: word(base58, 27) });
    fc.assert(fc.property(ids, (id) => {
      for (const repo of [gitHub, { ...tangled, id: `did:plc:${id.tangled}` }, { ...radicle, id: `rad:z${id.radicle}` }]) {
        const [url, page] = [forgeLink(repo, { pull: repo.kind === "radicle" ? SHA : 7 })!, forgeLink(repo, { commit: SHA })!];
        const change: RepoChange = {
          kind: "pull", number: repo.kind === "radicle" ? SHA : 7, title: "Keep the last line", body: "The reader crashed because the count began at one.", author: "ada", date: null, url, state: "open", from: null, to: SHA, files: [],
          commits: [{ sha: SHA, message: `Count from zero\n\nReading ${repo.id ?? "the project"} failed because the last line was lost.`, author: "Ada", handle: null, coAuthors: [], date: "2026-01-02T03:04:05Z", parents: 1, url: page }],
        };
        const proposal = FORGES[repo.kind as "github"].change;
        const said = (body: string | null) => whatWasSaid(whyReview({ ...change, body }), { proposal }).map(({ label, quotes, source }) => [label, quotes[0]!.text, source.url]);
        expect(said(change.body)[0]).toEqual([`The ${proposal} says`, change.body!, url]);
        expect(said(null)).toEqual([["The commit message says", `Reading ${repo.id ?? "the project"} failed because the last line was lost.`, page]]);
      }
    }), { numRuns: 200 });
    const key = "q7Rk2LxP9vTn4WbZ8mCd3HsY6JfG5aUe";
    expect(cleanWords(`Clone ${RID} or rad://${RID.slice(4)}, or read at://${DID}/sh.tangled.repo/self with ${key}.`)).toBe(`Clone ${RID} or rad://${RID.slice(4)}, or read at://${DID}/sh.tangled.repo/self with ${KEY_REMOVED}.`);
  });

  test("calls a change what its forge calls it", () => {
    expect(changeName("github", { pull: 12 })).toBe("pull request #12");
    expect(changeName("tangled", { pull: "5071" })).toBe("pull request #5071");
    expect(changeName("tangled", { pull: "3lj7vbqxkzc22" })).toBe("pull request 3lj7vbq");
    expect(changeName("radicle", { pull: "2f43a4ab9d1c" })).toBe("patch 2f43a4a");
    expect(changeName("radicle", { commit: SHA })).toBe("commit 0db73d4");
    const change = { kind: "pull", number: 7, to: SHA } as RepoChange;
    expect([changeName("github", change), changeName("memory", change), changeName("github", { ...change, kind: "commit", number: null })]).toEqual(["pull request #7", "pull request #7", "commit 0db73d4"]);
  });
});

describe("taking servers in turn", () => {
  const network = (host: string) => refusal({ code: "network", status: null, host });
  const noRepository = refusal({ code: "not_found", what: "repository" });
  const noFile = refusal({ code: "not_found", what: "path" });

  test("asks the one that answered last first", async () => {
    const asked: string[] = [];
    const turn = inTurn(["a", "b", "c"]);
    const holds = (...names: string[]) => async (server: string) => { asked.push(server); if (!names.includes(server)) throw noRepository; return server; };
    expect(await turn(holds("b", "c"))).toBe("b");
    expect(await turn(holds("b", "c"))).toBe("b");
    expect(await turn(holds("c"))).toBe("c");
    expect(await turn(holds("a", "c"))).toBe("c");
    expect(asked.join("")).toBe("ab" + "b" + "bac" + "c");
  });

  test("leaves a silent server for last, and in peace once another has a certain answer", async () => {
    const asked: string[] = [];
    const turn = inTurn(["down", "up"]);
    const lookFor = (answer: Error | string) => turn(async (server) => { asked.push(server); if (server === "down") throw network(server); if (answer instanceof Error) throw answer; return answer; });
    expect(await lookFor("text")).toBe("text");
    await expect(lookFor(noFile)).rejects.toBe(noFile);
    await expect(lookFor(noRepository)).rejects.toMatchObject({ detail: { code: "network", host: "down" } });
    expect(asked).toEqual(["down", "up", "up", "up", "down"]);
  });

  test("fails with the failure that says most", async () => {
    const [busy, odd] = [refusal({ code: "rate_limited", resetAt: null, authenticated: false }), refusal({ code: "invalid_response" })];
    const order = [noFile, busy, network("x"), odd, noRepository];
    fc.assert(fc.asyncProperty(fc.shuffledSubarray(order, { minLength: 1 }), async (failures) => {
      const best = order.find((one) => failures.includes(one))!;
      await expect(inTurn(failures)(async (failure) => { throw failure; })).rejects.toBe(best);
    }));
  });

  test("stops at once for what no other server can change", async () => {
    const asked: string[] = [];
    const large = refusal({ code: "too_large" });
    await expect(inTurn(["a", "b"])(async (server) => { asked.push(server); throw large; })).rejects.toBe(large);
    const bug = new TypeError("a mistake in the code");
    await expect(inTurn(["a", "b"])(async (server) => { asked.push(server); throw bug; })).rejects.toBe(bug);
    const page = new AbortController();
    await expect(inTurn(["a", "b"])(async (server) => { asked.push(server); page.abort(new Error("left")); throw network(server); }, page.signal)).rejects.toThrow("left");
    expect(asked).toEqual(["a", "a", "a"]);
  });

  test("never runs more pieces of work at once than it was told, and finishes them all", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 5 }), fc.array(fc.tuple(fc.integer({ min: 1, max: 3 }), fc.boolean()), { maxLength: 20 }), async (most, jobs) => {
      const limited = atMost(most);
      let [running, highest] = [0, 0];
      const results = await Promise.allSettled(jobs.map(([waits, fails], index) => limited(async () => {
        highest = Math.max(highest, running += 1);
        for (let step = 0; step < waits; step += 1) await Promise.resolve();
        running -= 1;
        if (fails) throw new Error("no");
        return index;
      })));
      expect(highest).toBe(Math.min(most, jobs.length));
      expect(results.map(({ status }) => status)).toEqual(jobs.map(([, fails]) => fails ? "rejected" : "fulfilled"));
    }), { numRuns: 60 });
  });
});

describe("diffs that arrive as text", () => {
  test("reads every kind of change git writes", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts", "index 1111111..2222222 100644", "--- a/src/a.ts", "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@ export", " one", "-two", "+2", "@@ -9 +9,2 @@", "-- a/looks/like/a/header", "+++ b/looks/like/one/too", "+diff --git a/x b/x",
      "diff --git a/new file.txt b/new file.txt", "new file mode 100644", "index 0000000..3333333", "--- /dev/null", "+++ b/new file.txt\t", "@@ -0,0 +1 @@", "+hello", "\\ No newline at end of file",
      "diff --git a/old.md b/old.md", "deleted file mode 100644", "--- a/old.md", "+++ /dev/null", "@@ -1 +0,0 @@", "-bye",
      "diff --git a/from b/c.md b/to b/c.md", "similarity index 100%", "rename from from b/c.md", "rename to to b/c.md",
      "diff --git a/kept.ts b/twin.ts", "similarity index 100%", "copy from kept.ts", "copy to twin.ts",
      "diff --git a/logo.png b/logo.png", "index 4444444..5555555 100644", "Binary files a/logo.png and b/logo.png differ",
      "diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755",
      'diff --git "a/caf\\303\\251 \\"x\\".md" "b/caf\\303\\251 \\"x\\".md"', "old mode 100644", "new mode 100755",
      'diff --git "a/tab\\there.md" "b/tab\\there.md"', '--- "a/tab\\there.md"', '+++ "b/tab\\there.md"', "@@ -1 +1 @@", "-a", "+b", "",
    ].join("\n");
    expect(readUnifiedDiff(diff)).toEqual([
      { path: "src/a.ts", status: "modified", additions: 3, deletions: 2, patch: "@@ -1,2 +1,2 @@ export\n one\n-two\n+2\n@@ -9 +9,2 @@\n-- a/looks/like/a/header\n+++ b/looks/like/one/too\n+diff --git a/x b/x" },
      { path: "new file.txt", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+hello\n\\ No newline at end of file" },
      { path: "old.md", status: "removed", additions: 0, deletions: 1, patch: "@@ -1 +0,0 @@\n-bye" },
      { path: "to b/c.md", previousPath: "from b/c.md", status: "renamed", additions: 0, deletions: 0 },
      { path: "twin.ts", status: "added", additions: 0, deletions: 0 },
      { path: "logo.png", status: "modified", additions: 0, deletions: 0 },
      { path: "run.sh", status: "modified", additions: 0, deletions: 0 },
      { path: 'café "x".md', status: "modified", additions: 0, deletions: 0 },
      { path: "tab\there.md", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" },
    ]);
    expect(readUnifiedDiff("")).toEqual([]);
  });

  test("survives any text at all", () => {
    const line = fc.oneof(fc.constantFrom("diff --git a/x b/x", 'diff --git "a/\\303" "b/\\303"', "--- a/x", "+++ b/x", "+++ /dev/null", "@@ -1,3 +1 @@", "@@ -0,0 +999999999 @@", "rename from a", "-", "+", " ", "\\"), fc.string());
    fc.assert(fc.property(fc.array(line, { maxLength: 30 }), (lines) => {
      const text = lines.join("\n");
      for (const file of readUnifiedDiff(text)) {
        expect(file.path.length).toBeGreaterThan(0);
        const marks = (file.patch ?? "").split("\n").filter((one) => !one.startsWith("@@"));
        expect(marks.filter((one) => one.startsWith("+"))).toHaveLength(file.additions);
        expect(marks.filter((one) => one.startsWith("-"))).toHaveLength(file.deletions);
      }
    }), { numRuns: 500 });
  });

  test("keeps a review to a size a page can show, and says when it left files out", () => {
    const many = Array.from({ length: MAX_CHANGED_FILES + 1 }, (_, index) => newFile(`src/${index}.ts`, "x\n"));
    expect(changedFiles(many, "")).toMatchObject({ incomplete: true });
    expect(changedFiles(many, "").files).toHaveLength(MAX_CHANGED_FILES);
    expect(changedFiles([...many.slice(0, 2), newFile("docs/a.md"), newFile("../up")], "src")).toEqual({ files: many.slice(0, 2) });
    const [long] = changedFiles([newFile("long.txt", "y".repeat(500_000)), newFile("a.ts")], "").files;
    expect(long).toEqual({ path: "long.txt", status: "added", additions: 1, deletions: 0 });
    expect(changedFiles([{ path: "b", previousPath: "../a", status: "renamed", additions: 0, deletions: 0 }], "").files).toEqual([{ path: "b", status: "renamed", additions: 0, deletions: 0 }]);
  });
});
