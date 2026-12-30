/** The past of a GitHub repository, read from recorded replies about micrograd. Never touches the network. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildCodebaseIndex, buildStory, createGitHubHistoryReader, createMemorySource, RepoSourceError, validateCodebaseStory } from "../shared/codebase/index.js";
import { recorded, replay, type Replies, type Reply } from "./fixtures/codebase/replay.js";

const API = "https://api.github.com/repos/karpathy/micrograd";
const NOW = Date.parse("2026-12-29T19:00:00Z");
const KEPT = recorded("history/github-micrograd");
const [COMMITS, ISSUES, RELEASES, COUNTS] = [`${API}/commits?per_page=100`, `${API}/issues?state=all&sort=comments&direction=desc&per_page=60`, `${API}/releases?per_page=50`, `${API}/stats/contributors`];
const COMPARED = Object.keys(KEPT).find((url) => url.includes("/compare/"))!;
const json = (url: string) => structuredClone((KEPT[url] as Reply).json) as any;
const reader = (fetch: ReturnType<typeof replay>["fetch"]) => createGitHubHistoryReader({ owner: "karpathy", repo: "micrograd" }, { fetch, now: () => NOW });

const read = async (changed: Replies = {}) => {
  const { fetch, asked } = replay({ ...KEPT, ...changed });
  return { history: await reader(fetch).read(), asked };
};
const { history, asked } = await read();
const commit = (start: string) => history.commits.find(({ sha }) => sha.startsWith(start))!;

describe("the past of a GitHub repository", () => {
  test("is read whole in five questions and three searches, when it is short", () => {
    expect([asked.filter((url) => url.startsWith(API)).length, asked.filter((url) => url.includes("/search/")).length]).toEqual([5, 3]);
    expect(history).toMatchObject({ complete: true, readAt: "2026-12-29T19:00:00.000Z", accounts: "https://github.com/", releases: [], sessions: [], gaps: [] });
    expect(history.commits).toHaveLength(25);
    expect(history.commits.at(-1)).toMatchObject({ message: "haha", author: "Andrej Karpathy", handle: "karpathy", parents: 0, url: "https://github.com/karpathy/micrograd/commit/0401485fe6922d879706f38a1b36f4a916716673" });
    expect(history.discussions.map(({ kind, number, state }) => `${kind} ${number} ${state}`).sort()).toEqual(["issue 37 open", "issue 40 open", "issue 67 open", "pull 5 merged", "pull 8 open"]);
    expect(history).not.toHaveProperty("beginnings");
  });

  test("is asked only for what people said, when the commits are at hand", async () => {
    const { fetch, asked: urls } = replay(KEPT);
    const talking = createGitHubHistoryReader({ owner: "karpathy", repo: "micrograd", onlyTalk: true }, { fetch, now: () => NOW });
    expect([talking.cost, reader(fetch).cost]).toEqual([5, 10]);
    const talked = await talking.read();
    expect(urls.filter((url) => url.startsWith(API))).toEqual([COMMITS, RELEASES, ISSUES]);
    expect(talked).toMatchObject({ discussions: history.discussions, gaps: [] });
    // The accounts behind the commits come with them.
    expect(talked.commits.map(({ sha, handle }) => [sha, handle])).toEqual(history.commits.map(({ sha, handle }) => [sha, handle]));
  });

  test("says which files a commit changed, and which it made", () => {
    // The comparison leaves out the commit it starts from, so the first one is asked for by itself.
    expect(commit("0401485").files!.length).toBeGreaterThan(1);
    expect(commit("0401485").files!.every(({ isNew }) => isNew)).toBe(true);
    expect(commit("315dda3").files).toEqual([{ path: "test/test_engine.py", previousPath: expect.any(String) as unknown as string, additions: expect.any(Number) as unknown as number, deletions: expect.any(Number) as unknown as number }]);
    // The files of a merge are in the commits it brought.
    expect(commit("96454a4")).toMatchObject({ parents: 2 });
    expect(commit("96454a4")).not.toHaveProperty("files");
    expect(commit("980c5c6")).toMatchObject({ handle: "bpesquet", mergedIn: commit("96454a4").sha });
  });

  test("makes a short story of a short past", async () => {
    const { sha, raw } = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/codebase/github-micrograd.json"), "utf8")) as { sha: string; raw: Record<string, string> };
    const { index, files } = await buildCodebaseIndex(createMemorySource({ name: "micrograd", files: raw, sha }));
    const story = buildStory(index, files, history);
    expect(validateCodebaseStory(story)).toBe(true);
    expect(story.coverage).toEqual({ commits: 25, complete: true, issues: 3, pulls: 2, from: "2020-04-13T04:36:00.000Z", to: "2026-08-03T04:04:01.000Z", gaps: [] });
    // The latest commit is signed with the account's name, and the name somebody uses now is their name.
    expect(story.people.find(({ handle }) => handle === "karpathy")).toMatchObject({ name: "karpathy", kind: "person", url: "https://github.com/karpathy", roles: ["started", "maintains", "writes", "documents"] });
    expect(story.purpose.some(({ text }) => text.includes("backpropagation"))).toBe(true);
    // "haha" and "fix typo" explain nothing, and the story makes nothing of them.
    expect(story.moments.length).toBeLessThan(4);
    expect(story.direction.wanted.map((id) => story.sources.find((source) => source.id === id)!.title)).toContain("Rename engine.py to value.py");
  });

  test("of a longer one has the latest commits, the first ones, and GitHub's own count of those between", async () => {
    const all = json(COMMITS) as unknown[];
    const counts = [{ author: { login: "karpathy" }, weeks: [{ w: 1586649600, c: 12 }, { w: 1587254400, c: 0 }, { w: 1785628800, c: 1 }] }];
    const long = { [COMMITS]: { json: all.slice(0, 10), headers: { link: `<${API}/commits?per_page=100&page=2>; rel="next", <${API}/commits?per_page=100&page=40>; rel="last"` } }, [`${COMMITS}&page=40`]: { json: all.slice(-5) } };
    /** GitHub begins to count when it is first asked, and answers 202 until it has: `after` says how often. */
    const tell = async (after: number) => {
      const { fetch } = replay({ ...KEPT, ...long });
      let questions = 0;
      const longer = await reader(async (url, init) => {
        if (url !== COUNTS) return fetch(url, init);
        questions += 1;
        return questions > after ? Response.json(counts) : Response.json({}, { status: 202 });
      }).read();
      return { longer, questions };
    };
    const { longer, questions } = await tell(1);
    expect(questions).toBe(2);
    expect(longer).toMatchObject({ complete: false, activity: [{ handle: "karpathy", weeks: [["2020-04-12", 12], ["2026-08-02", 1]] }] });
    expect([longer.commits.length, longer.beginnings!.length, longer.beginnings!.at(-1)!.message]).toEqual([10, 5, "haha"]);
    expect(longer.gaps[0]).toBe("Only the latest 10 and the first 5 of 3,905 commits were read. What came between is told from releases, discussions and the changelog.");

    const late = await tell(Infinity);
    expect(late.questions).toBe(2);
    expect(late.longer).not.toHaveProperty("activity");
    // This recording has no comparison that begins in the middle.
    expect(late.longer.gaps).toEqual(["Only the latest 10 of 3,905 commits were read, so the beginnings are missing.", "GitHub was still counting how the work was spread over the years. It is usually ready a minute later.", expect.stringMatching(/^Which files each commit changed was not read/)]);
  });

  test("keeps what was read when something else fails, and says what is missing", async () => {
    const used = await read({ [ISSUES]: { status: 403, headers: { "x-ratelimit-remaining": "0" }, json: {} } });
    expect(used.history.commits).toHaveLength(25);
    expect(used.history.gaps).toEqual(["GitHub's limit for this hour was used up before it could be asked for the most discussed issues."]);
    const refused = await read({ [COMPARED]: { status: 403, json: {} } });
    expect(refused.history.gaps).toEqual(["Which files each commit changed was not read, so the story cannot say where in the code the work went.", "GitHub did not answer when it was asked for which files the commits changed."]);
    // The first commit speaks for no other.
    expect(refused.history.commits.some((one) => "files" in one)).toBe(false);
    await expect(read({ [COMMITS]: { status: 404, json: {} } })).rejects.toBeInstanceOf(RepoSourceError);
  });

  test("dates a version by its commit, also when its page was made a year later", async () => {
    const page = (tag: string, created: string, published: string, more: object = {}) => ({ tag_name: tag, name: tag, body: "", html_url: `https://github.com/karpathy/micrograd/releases/tag/${tag}`, created_at: created, published_at: published, author: { login: "karpathy" }, ...more });
    const { history: { releases } } = await read({ [RELEASES]: { json: [page("v2", "2021-05-01T10:00:00Z", "2021-05-02T10:00:00Z"), page("v1", "2020-05-01T10:00:00Z", "2021-05-03T10:00:00Z"), page("next", "2021-06-01T10:00:00Z", "2021-05-20T10:00:00Z"), page("v3", "2021-07-01T10:00:00Z", "2021-07-01T10:00:00Z", { draft: true })] } });
    // A tag that was moved to a later commit came out when its page did.
    expect(releases.map(({ tag, date }) => `${tag} ${date.slice(0, 10)}`)).toEqual(["v2 2021-05-01", "v1 2020-05-01", "next 2021-05-20"]);
  });

  test("hears what people replied to the two discussions that settled most", async () => {
    const talks = json(ISSUES) as any[];
    const settled = (number: number, comments: number, state = "closed") => ({ ...talks[1], number, comments, state, closed_at: "2022-01-01T00:00:00Z", html_url: `https://github.com/karpathy/micrograd/issues/${number}` });
    const replies = (number: number) => `${API}/issues/${number}/comments?per_page=60`;
    const said = [{ user: { login: "ada" }, created_at: "2021-01-02T00:00:00Z", body: "Write to ada@example.org, or use a list." }, { user: { login: "dependabot[bot]" }, created_at: "2021-01-03T00:00:00Z", body: "Bump" }, { user: { login: "bo" }, created_at: "never", body: "No date" }];
    const { history: { discussions }, asked: urls } = await read({ [ISSUES]: { json: [settled(101, 30), settled(102, 20), settled(103, 8), settled(104, 5), settled(105, 40, "open")] }, [replies(101)]: { json: said }, [replies(102)]: { json: [] } });
    expect(urls.filter((url) => url.includes("/comments?"))).toEqual([replies(101), replies(102)]);
    const [first, second] = [101, 102].map((number) => discussions.find((one) => one.number === number)!);
    expect(first!.replies).toEqual([{ author: "ada", body: "Write to [address removed], or use a list.", date: "2021-01-02T00:00:00Z" }]);
    expect(second).not.toHaveProperty("replies");
  });
});
