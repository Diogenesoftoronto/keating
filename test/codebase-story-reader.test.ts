import { describe, expect, test } from "bun:test";
import { createHistoryReader, storyDocuments, type CodebaseIndex, type FetchLike, type RepoIdentity } from "../shared/codebase/index.js";
import { replay } from "./fixtures/codebase/replay.js";

const SHA = "a".repeat(40);
const REPO: RepoIdentity = { kind: "github", owner: "acme", name: "serve", sha: SHA, subpath: "", committedAt: null };
const LIMIT = "https://api.github.com/rate_limit";
const RID = "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG";
const DID = "did:plc:fpp3tb3sxtikwyfxt3pi7gdl";

describe("the reader for a repository's past", () => {
  test("is there for a repository on a forge, and says whether its questions are counted", () => {
    expect(createHistoryReader(REPO)).toMatchObject({ name: "GitHub", cost: 10 });
    expect(createHistoryReader({ ...REPO, kind: "radicle", owner: null, id: RID })).toMatchObject({ name: "Radicle", cost: 0 });
    expect(createHistoryReader({ ...REPO, kind: "tangled", id: DID })).toMatchObject({ name: "Tangled", cost: 0 });
    expect(createHistoryReader({ ...REPO, kind: "local", owner: null })).toBeNull();
  });

  test("asks the seed that is known to hold a Radicle repository first, and shows a GitHub token to nobody but GitHub", async () => {
    const asked: Array<{ url: string; init: unknown }> = [];
    const fetch: FetchLike = async (url, init) => { asked.push({ url, init }); return new Response("", { status: 404 }); };
    await createHistoryReader({ ...REPO, kind: "radicle", owner: null, id: RID, host: "seed.example.org" }, { fetch, token: "secret" })!.read().catch(() => undefined);
    expect(asked[0]!.url).toBe(`https://seed.example.org/api/v1/repos/${RID}`);
    await createHistoryReader({ ...REPO, kind: "tangled", id: DID }, { fetch, token: "secret" })!.read().catch(() => undefined);
    expect(asked.some(({ url }) => url.startsWith("https://api.tangled.org/"))).toBe(true);
    expect(JSON.stringify(asked)).not.toContain("secret");
  });

  test("says how many questions are left before it asks any that count", async () => {
    const allowance = (json: unknown) => { const { fetch, asked } = replay({ [LIMIT]: { json } }); return createHistoryReader(REPO, { fetch })!.allowance().then((left) => ({ left, asked })); };
    expect(await allowance({ resources: { core: { limit: 60, remaining: 41, reset: 1_798_570_120, used: 19 }, search: { limit: 10, remaining: 0, reset: 1 } } })).toEqual({ left: { left: 41, most: 60, resetAt: 1_798_570_120_000 }, asked: [LIMIT] });
    for (const odd of [{}, [], { resources: null }, { resources: { core: [] } }, { resources: { core: { limit: 60, remaining: "many", reset: 1 } } }]) expect((await allowance(odd)).left).toBeNull();
  });

  test("never asks for more counted questions than it says", async () => {
    const commit = (sha: string, day: number, parents: string[]) => ({ sha, html_url: `https://github.com/acme/serve/commit/${sha}`, parents: parents.map((parent) => ({ sha: parent })), commit: { message: `Change ${day}`, author: { name: "Juno", date: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z` }, committer: { name: "Juno", date: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z` } } });
    const issue = (number: number) => ({ number, title: `Issue ${number}`, body: "It stops.", state: "closed", html_url: `https://github.com/acme/serve/issues/${number}`, created_at: "2026-01-01T00:00:00Z", closed_at: "2026-01-02T00:00:00Z", comments: 20, labels: [], user: { login: "wren" } });
    for (const pages of [1, 2, 3, 40]) {
      const { fetch, asked } = replay({}, (url) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname.endsWith("/commits") && !searchParams.has("path")) {
          const page = Number(searchParams.get("page") ?? 1);
          const shas = Array.from({ length: 3 }, (_, at) => (page * 100 + at).toString(16).padStart(40, "0"));
          return { json: shas.map((sha, at) => commit(sha, 28 - at, page === pages && at === 2 ? [] : [shas[at + 1] ?? ((page + 1) * 100).toString(16).padStart(40, "0")])), ...(page < pages ? { headers: { link: `<https://api.github.com/x?page=${pages}>; rel="last"` } } : {}) };
        }
        if (pathname.endsWith("/issues") || pathname.startsWith("/search/")) return { json: pathname.startsWith("/search/") ? { items: [issue(1), issue(2)] } : [issue(3), issue(4), issue(5)] };
        if (pathname.includes("/compare/")) return { text: "" };
        return { json: [] };
      });
      const reader = createHistoryReader(REPO, { fetch })!;
      const history = await reader.read();
      expect(history.complete).toBe(pages <= 3);
      const counted = asked.filter((url) => !url.includes("/search/"));
      expect(counted.length).toBeLessThanOrEqual(reader.cost);
      expect(new Set(asked).size).toBe(asked.length);
    }
  });
});

test("a copy without its text reads what tells the most first", () => {
  const files = ["docs/guide/start.md", "docs/adr/0002-check-first.md", "packages/a/CHANGELOG.md", "CHANGELOG.md", "README.md", "docs/index.md", "CONTRIBUTING.md", "src/server.ts"]
    .map((path) => ({ path, category: path.endsWith(".ts") ? "source" : "docs" })) as CodebaseIndex["files"];
  expect(storyDocuments({ files, readme: { path: "README.md", title: "serve", summary: "" } })).toEqual([
    "README.md", "CHANGELOG.md", "CONTRIBUTING.md", "packages/a/CHANGELOG.md", "docs/adr/0002-check-first.md", "docs/index.md", "docs/guide/start.md",
  ]);
});
