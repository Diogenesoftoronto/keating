/** Repository sources: in memory, and GitHub over recorded and hand-made replies. Never touches the network. */
import { describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { createGitHubSource, type FetchLike } from "../shared/codebase/github.js";
import { sha256Hex, shortHash, utf8Length } from "../shared/codebase/hash.js";
import { createMemorySource, isSafeRepoPath, RepoSourceError, type RepoSource } from "../shared/codebase/source.js";

const recording = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/codebase/github-micrograd.json"), "utf8")) as { sha: string; api: Record<string, unknown>; raw: Record<string, string> };
const API = "https://api.github.com/repos/karpathy/micrograd";
const RAW = `https://raw.githubusercontent.com/karpathy/micrograd/${recording.sha}`;

type Reply = { status?: number; headers?: Record<string, string>; body: unknown } | Error;

/** A `fetch` answering from a table, and the requests it was sent. */
function fakeFetch(replies: Record<string, Reply | Reply[]>) {
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch: FetchLike = async (url, init) => {
    init?.signal?.throwIfAborted();
    requests.push({ url, headers: init?.headers ?? {} });
    const listed = replies[url];
    const reply = Array.isArray(listed) ? listed.length > 1 ? listed.shift()! : listed[0]! : listed ?? { status: 404, body: { message: "Not Found" } };
    if (reply instanceof Error) throw reply;
    const { status = 200, headers = {}, body } = reply;
    return {
      ok: status >= 200 && status < 300, status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () => typeof body === "string" ? body : JSON.stringify(body),
    };
  };
  return { fetch, requests };
}

const recorded = () => fakeFetch(Object.fromEntries([
  ...Object.entries(recording.api).map(([url, body]) => [url, { body }]),
  ...Object.entries(recording.raw).map(([path, body]) => [`${RAW}/${path}`, { body }]),
]));

async function failure(work: Promise<unknown>): Promise<RepoSourceError> {
  try { await work; } catch (error) { if (error instanceof RepoSourceError) return error; throw error; }
  throw new Error("expected a RepoSourceError");
}

describe("hashing", () => {
  test("agrees with Node's SHA-256 and UTF-8 on any text", () => {
    fc.assert(fc.property(fc.string({ maxLength: 300, unit: "binary" }), (text) => {
      expect(sha256Hex(text)).toBe(createHash("sha256").update(text).digest("hex"));
      expect(utf8Length(text)).toBe(Buffer.byteLength(text));
      expect(shortHash(text)).toBe(sha256Hex(text).slice(0, 16));
    }), { numRuns: 300 });
  });
});

describe("GitHub source", () => {
  test("describes, lists and reads a real repository in three API calls", async () => {
    const { fetch, requests } = recorded();
    const source = createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch });
    expect(await source.describe()).toEqual({
      kind: "github", owner: "karpathy", name: "micrograd", sha: recording.sha, subpath: "", committedAt: "2026-08-03T04:04:01Z",
      ref: null, defaultBranch: "master", homepage: null, license: "MIT",
      description: "A tiny scalar-valued autograd engine and a neural net library on top of it with PyTorch-like API",
    });
    const files = await source.listFiles();
    expect(files.map((file) => file.path)).toContain("micrograd/engine.py");
    expect(files.every((file) => isSafeRepoPath(file.path) && /^[0-9a-f]{40}$/.test(file.blob!) && file.size >= 0)).toBe(true);
    expect(files.some((file) => file.path === "micrograd")).toBe(false);
    expect(await source.readText("micrograd/engine.py")).toBe(recording.raw["micrograd/engine.py"]!);
    expect(requests.filter(({ url }) => url.startsWith(API))).toHaveLength(3);
    expect(requests.every(({ headers }) => !("Authorization" in headers) && !("User-Agent" in headers))).toBe(true);
  });

  test("reads a snapshot's file with one raw request and no API call", async () => {
    const { fetch, requests } = recorded();
    const source = createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: recording.sha }, { fetch });
    expect(await source.readText("setup.py")).toContain("micrograd");
    expect(requests.map(({ url }) => url)).toEqual([`${RAW}/setup.py`]);
  });

  test("sends the token to the API and never to the raw host", async () => {
    const { fetch, requests } = recorded();
    const source = createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch, token: "secret-token" });
    await source.describe();
    await source.readText("setup.py");
    for (const { url, headers } of requests) expect(headers.Authorization).toBe(url.startsWith(API) ? "Bearer secret-token" : undefined as never);
  });

  test("lists recent commits, newest first", async () => {
    const source = createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch: recorded().fetch });
    const commits = await source.listCommits!(5);
    expect(commits[0]).toEqual({ sha: recording.sha, subject: "link to microgpt", author: "karpathy", date: "2026-08-03T04:04:01Z" });
    expect(commits.length).toBe(5);
    // Of a commit that is known, only its history is asked for: visitors have sixty questions an hour.
    const { fetch, requests } = recorded();
    expect(await createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: recording.sha }, { fetch }).listCommits!(5)).toEqual(commits);
    expect(requests).toHaveLength(1);
  });

  test("a used-up quota says when it returns", async () => {
    const limited = { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" }, body: { message: "API rate limit exceeded" } };
    const { fetch } = fakeFetch({ [API]: limited, [`${API}/commits/HEAD`]: limited });
    const error = await failure(createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch }).describe());
    expect(error.detail).toEqual({ code: "rate_limited", resetAt: 1_900_000_000_000, authenticated: false });
    const raw = fakeFetch({ [`${RAW}/a.py`]: { status: 429, headers: { "retry-after": "30" }, body: "" } });
    const detail = (await failure(createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: recording.sha }, { fetch: raw.fetch }).readText("a.py"))).detail;
    expect(detail.code === "rate_limited" && detail.resetAt! - Date.now()).toBeGreaterThan(25_000);
  });

  test("GitHub's limit on many questions at once is told from a repository it keeps closed", async () => {
    const refused = (message: string) => failure(createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch: fakeFetch(Object.fromEntries([API, `${API}/commits/HEAD`].map((url) => [url, { status: 403, headers: { "x-ratelimit-remaining": "41", "x-ratelimit-reset": "1900000000" }, body: { message } }]))).fetch }).describe());
    const { detail, message } = await refused("You have exceeded a secondary rate limit. Please wait a few minutes before you try again.");
    expect(message).toBe("GitHub is asking visitors to slow down.");
    expect(detail.code === "rate_limited" && detail.resetAt! - Date.now()).toBeWithin(50_000, 61_000);
    expect((await refused("Repository access blocked")).detail).toEqual({ code: "forbidden" });
  });

  test("missing, private and empty repositories are told apart from refused ones", async () => {
    const open = (replies: Record<string, Reply>, ref: string | null = null) => createGitHubSource({ owner: "karpathy", repo: "micrograd", ref }, { fetch: fakeFetch(replies).fetch });
    expect((await failure(open({}).describe())).detail).toEqual({ code: "not_found", what: "repository" });
    expect((await failure(open({ [API]: { body: recording.api[API] } }, "nope").describe())).detail).toEqual({ code: "not_found", what: "ref" });
    expect((await failure(open({ [API]: { body: recording.api[API] }, [`${API}/commits/HEAD`]: { status: 409, body: {} } }).describe())).message).toContain("no commits yet");
    expect((await failure(open({ [API]: { status: 451, body: {} }, [`${API}/commits/HEAD`]: { status: 451, body: {} } }).describe())).detail.code).toBe("forbidden");
    expect((await failure(open({ [API]: { body: "<html>" }, [`${API}/commits/HEAD`]: { body: "<html>" } }).describe())).detail.code).toBe("invalid_response");
    expect((await failure(open({}, recording.sha).readText("gone.py"))).detail).toEqual({ code: "not_found", what: "path" });
    expect((await failure(open({}, recording.sha).readText("../../etc/passwd"))).detail).toEqual({ code: "not_found", what: "path" });
  });

  test("a tree too large to list names folders that can be indexed on their own", async () => {
    const tree = `${API}/git/trees/${recording.sha}`;
    const { fetch } = fakeFetch({
      [`${API}/commits/HEAD`]: { body: recording.api[`${API}/commits/HEAD`] },
      [`${tree}?recursive=1`]: { body: { sha: "x", truncated: true, tree: [{ path: "arch", mode: "040000", type: "tree" }] } },
      [tree]: { body: { sha: "x", truncated: false, tree: [{ path: "net", type: "tree" }, { path: "arch", type: "tree" }, { path: "README", type: "blob" }] } },
    });
    expect((await failure(createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch }).listFiles())).detail).toEqual({ code: "tree_truncated", directories: ["arch", "net"] });
  });

  test("limits a listing to a folder and keeps repository paths; links and what may be run are marked", async () => {
    const { fetch } = fakeFetch({
      [`${API}/commits/HEAD`]: { body: recording.api[`${API}/commits/HEAD`] },
      [`${API}/git/trees/${recording.sha}:docs/a%20b?recursive=1`]: { body: { sha: "x", truncated: false, tree: [
        { path: "x.md", mode: "100644", type: "blob", sha: recording.sha, size: 4 }, { path: "in", mode: "040000", type: "tree" },
        { path: "link", mode: "120000", type: "blob", size: 3 }, { path: "sub", mode: "160000", type: "commit" }, { path: "../evil", mode: "100644", type: "blob", size: 1 }, { path: "make", mode: "100755", type: "blob", size: 9 },
      ] } },
    });
    expect(await createGitHubSource({ owner: "karpathy", repo: "micrograd", subpath: "docs/a b" }, { fetch }).listFiles()).toEqual([
      { path: "docs/a b/x.md", size: 4, blob: recording.sha }, { path: "docs/a b/link", size: 3, link: true }, { path: "docs/a b/sub", size: 0, link: true }, { path: "docs/a b/make", size: 9, runs: true },
    ]);
  });

  test("a branch name containing slashes is told apart from the folder after it", async () => {
    const replies = {
      [API]: { body: recording.api[API] },
      [`${API}/git/matching-refs/heads/feature/`]: { body: [{ ref: "refs/heads/feature/log" }, { ref: "refs/heads/feature/login" }] },
      [`${API}/commits/feature/login`]: { body: recording.api[`${API}/commits/HEAD`] },
    };
    const folder = createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: "feature", subpath: "login/src/core", refPath: "feature/login/src/core" }, { fetch: fakeFetch(replies).fetch });
    expect(await folder.describe()).toMatchObject({ ref: "feature/login", subpath: "src/core" });
    const file = createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: "feature", refPath: "feature/login/setup.py" }, { fetch: fakeFetch(replies).fetch });
    expect(await file.describe()).toMatchObject({ ref: "feature/login", subpath: "" });
  });

  test("retries a dropped connection and a server error, then gives up with a typed error", async () => {
    const url = `${RAW}/setup.py`;
    const { fetch, requests } = fakeFetch({ [url]: [new TypeError("fetch failed"), { status: 502, body: "" }, { body: "ok" }] });
    expect(await createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: recording.sha }, { fetch }).readText("setup.py")).toBe("ok");
    expect(requests).toHaveLength(3);
    const down = fakeFetch({ [url]: { status: 503, body: "" } });
    expect((await failure(createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: recording.sha }, { fetch: down.fetch }).readText("setup.py"))).detail).toEqual({ code: "network", status: 503, host: "raw.githubusercontent.com" });
  });

  test("gives up on a GitHub that never answers, or stops half way, without asking it again", async () => {
    const later = globalThis.setTimeout;
    const hurry = spyOn(globalThis, "setTimeout").mockImplementation(((work: () => void, wait = 0) => later(work, wait / 500)) as typeof setTimeout);
    try {
      const silent: FetchLike = (_, init) => new Promise((_resolve, refuse) => { init!.signal!.addEventListener("abort", () => refuse(init!.signal!.reason)); });
      const halting: FetchLike = async () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode("{")) }));
      for (const [reply, said] of [[silent, "GitHub did not answer."], [halting, "GitHub stopped answering half way."]] as const) {
        let asked = 0;
        const { detail, message } = await failure(createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: recording.sha }, { fetch: (...question) => { asked += 1; return reply(...question); } }).readText("setup.py"));
        expect([detail.code, message, asked]).toEqual(["network", said, 1]);
      }
    } finally { hurry.mockRestore(); }
  });

  test("an abort rejects with the caller's reason and the source can be used again", async () => {
    const source = createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch: recorded().fetch });
    const controller = new AbortController();
    const reason = new Error("the learner went back");
    controller.abort(reason);
    await expect(source.describe(controller.signal)).rejects.toBe(reason);
    expect((await source.describe()).sha).toBe(recording.sha);
  });

  test("a pull request compares its head with the point where it left the base branch", async () => {
    const [base, head, mergeBase] = ["a", "b", "c"].map((digit) => digit.repeat(40));
    const { fetch } = fakeFetch({
      [`${API}/pulls/7`]: { body: { title: "Add tanh", body: "Closes #3", state: "closed", merged_at: "2026-01-02T03:04:05Z", created_at: "2026-01-01T00:00:00Z", user: { login: "someone" }, base: { sha: base }, head: { sha: head, repo: { full_name: "someone/micrograd" } } } },
      [`${API}/compare/${base}...${head}`]: { body: { merge_base_commit: { sha: mergeBase }, files: [
        { filename: "micrograd/engine.py", status: "modified", additions: 9, deletions: 1, patch: "@@ -1 +1 @@" },
        { filename: "new.py", status: "renamed", previous_filename: "old.py", additions: 0, deletions: 0 },
      ] } },
    });
    expect(await createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch }).readChange!({ pull: 7 })).toEqual({
      kind: "pull", number: 7, title: "Add tanh", body: "Closes #3", author: "someone", date: "2026-01-02T03:04:05Z",
      url: "https://github.com/karpathy/micrograd/pull/7", state: "merged", from: mergeBase!, to: head!,
      files: [{ path: "micrograd/engine.py", status: "modified", additions: 9, deletions: 1, patch: "@@ -1 +1 @@" }, { path: "new.py", previousPath: "old.py", status: "renamed", additions: 0, deletions: 0 }],
    });
    expect((await failure(createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch }).readChange!({ pull: 8 }))).message).toContain("pull request 8");
  });

  test("a commit compares with its first parent", async () => {
    const url = `${API}/commits/${recording.sha}`;
    const { fetch } = fakeFetch({ [url]: { body: recording.api[`${API}/commits/HEAD`] } });
    const change = await createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch }).readChange!({ commit: recording.sha });
    expect(change).toMatchObject({ kind: "commit", number: null, title: "link to microgpt", state: null, from: "c911406e5ace8742e5841a7e0df113ecb5d54685", to: recording.sha });
    expect(change.files.map((file) => [file.path, file.status])).toEqual([["README.md", "modified"]]);
    expect(change.files[0]!.patch).toContain("+### Training a GPT");
    expect(change.commits).toMatchObject([{ sha: recording.sha, message: "link to microgpt", parents: 1 }]);
  });

  test("keeps addresses and keys out of the words of a change and of the list of commits", async () => {
    const [sha, base, head] = ["a", "b", "c"].map((digit) => digit.repeat(40)) as [string, string, string];
    const key = `ghp_${"a1B2".repeat(9)}`;
    const said = `Longer words.\n\nReported-by: Bob <bob@home.example>\nkey ${key}`;
    const commit = { sha, commit: { message: `Fix it for jane@corp.example\n\n${said}`, author: { name: "jane@corp.example", date: "2026-01-01T00:00:00Z" }, committer: { date: "2026-01-01T00:00:00Z" } }, parents: [], files: [] };
    const source = createGitHubSource({ owner: "karpathy", repo: "micrograd", ref: sha }, { fetch: fakeFetch({
      [`${API}/commits?sha=${sha}&per_page=3`]: { body: [commit] }, [`${API}/commits/${sha}`]: { body: commit },
      [`${API}/pulls/7`]: { body: { title: "Ask jane@corp.example", body: said, state: "open", created_at: "2026-01-01T00:00:00Z", base: { sha: base }, head: { sha: head } } },
      [`${API}/compare/${base}...${head}`]: { body: { merge_base_commit: { sha: base }, files: [] } },
    }).fetch });
    expect(await source.listCommits!(3)).toEqual([{ sha, subject: "Fix it for …", author: null, date: "2026-01-01T00:00:00Z" }]);
    const body = "Longer words.\n\nReported-by: Bob <[address removed]>\nkey [key removed]";
    expect(await source.readChange!({ commit: sha })).toMatchObject({ title: "Fix it for …", author: null, body });
    expect(await source.readChange!({ pull: 7 })).toMatchObject({ title: "Ask …", body });
  });

  test("a pull request keeps the last hundred of its commits, with their whole messages", async () => {
    const [base, head] = ["a", "b"].map((digit) => digit.repeat(40));
    const id = (index: number) => index.toString(16).padStart(40, "0");
    const commits = Array.from({ length: 130 }, (_, index) => ({ sha: id(index), parents: [{ sha: id(index + 1) }], commit: { message: `Step ${index}\n\nEntire-Checkpoint: a3b2c4d5e6f7`, author: { name: "Someone", date: "2026-01-02T03:04:05Z" }, committer: null } }));
    const { fetch, requests } = fakeFetch({
      [`${API}/pulls/7`]: { body: { title: "Many steps", body: null, state: "open", created_at: "2026-01-01T00:00:00Z", base: { sha: base }, head: { sha: head } } },
      [`${API}/compare/${base}...${head}`]: { body: { merge_base_commit: { sha: base }, files: [], commits: [...commits, { sha: "not a commit" }] } },
    });
    const change = await createGitHubSource({ owner: "karpathy", repo: "micrograd" }, { fetch }).readChange!({ pull: 7 });
    expect(change.commits!.map(({ sha }) => sha)).toEqual(commits.slice(-100).map(({ sha }) => sha));
    expect(change.commits![0]).toMatchObject({ message: "Step 30\n\nEntire-Checkpoint: a3b2c4d5e6f7", author: "Someone", date: "2026-01-02T03:04:05Z" });
    expect(requests.length).toBe(2);
  });

  test("refuses a target that parseRepoRef would not produce", () => {
    for (const target of [{ owner: "a/b", repo: "c" }, { owner: "a", repo: ".." }, { owner: "a", repo: "b", ref: "x y" }, { owner: "a", repo: "b", subpath: "../c" }]) expect(() => createGitHubSource(target)).toThrow(TypeError);
  });
});

describe("in-memory source", () => {
  const files = { "src/a.ts": "export const a = 1;\n", "docs/b.md": "# B\n", "../escape": "x", "/abs": "x" };
  const paths = async (source: RepoSource) => (await source.listFiles()).map((file) => file.path);

  test("serves safe paths only, with an id that follows the content", async () => {
    const source = createMemorySource({ files, name: "demo" });
    expect(await paths(source)).toEqual(["src/a.ts", "docs/b.md"]);
    const { sha, kind, owner } = await source.describe();
    expect({ kind, owner }).toEqual({ kind: "memory", owner: null });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect((await createMemorySource({ files: Object.fromEntries(Object.entries(files).reverse()) }).describe()).sha).toBe(sha);
    expect((await createMemorySource({ files: { ...files, "src/a.ts": "export const a = 2;\n" } }).describe()).sha).not.toBe(sha);
    expect((await failure(source.readText("nope.ts"))).detail).toEqual({ code: "not_found", what: "path" });
  });
  test("takes a text for a program when its first line says what runs it", async () => {
    expect(await createMemorySource({ files: { "bin/tides": "#!/bin/sh\n", "data/tides": "3 5 8\n" } }).listFiles()).toEqual([{ path: "bin/tides", size: 10, runs: true }, { path: "data/tides", size: 6 }]);
  });
  test("limits itself to a subpath", async () => expect(await paths(createMemorySource({ files, subpath: "/src/" }))).toEqual(["src/a.ts"]));
});
