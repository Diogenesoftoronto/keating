/** What the story makes of a history from a forge that names who looks after a repository, and calls changes by ids instead of numbers. */
import { describe, expect, test } from "bun:test";
import { buildStory, numbersIn, type HistoryCommit, type HistoryDiscussion, type RepositoryHistory, type RepoIdentity } from "../shared/codebase/index.js";
import { cleanWords } from "../shared/codebase/plain.js";
import { gather } from "../shared/codebase/story/changes.js";
import { index } from "./fixtures/codebase/story-repository.js";

const built = await index();
const sha = (seed: number) => seed.toString(16).padStart(4, "0").repeat(10);
const RID = "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG";
const [PATCH, ISSUE] = ["b".repeat(40), "1f".repeat(20)];

const commit = (seed: number, message: string, more: Partial<HistoryCommit> = {}): HistoryCommit =>
  ({ sha: sha(seed), message, author: "Juno Ek", handle: null, coAuthors: [], date: `2026-03-${String(seed).padStart(2, "0")}T10:00:00Z`, parents: seed > 1 ? 1 : 0, ...more });
const talk = (kind: "pull" | "issue", number: string | number, title: string, body: string, more: Partial<HistoryDiscussion> = {}): HistoryDiscussion =>
  ({ kind, number, title, body, author: "juno", url: `https://radicle.network/nodes/oak.radicle.garden/${RID}/patches/${number}`, openedAt: "2026-03-02T09:00:00Z", closedAt: null, state: kind === "pull" ? "merged" : "open", labels: [], comments: 0, support: 0, ...more });
const past = (commits: HistoryCommit[], more: Partial<RepositoryHistory> = {}): RepositoryHistory =>
  ({ commits: commits.sort((a, b) => a.date < b.date ? 1 : -1), complete: true, discussions: [], releases: [], sessions: [], readAt: "2026-04-01T00:00:00Z", gaps: [], ...more });
const from = (kind: RepoIdentity["kind"]) => ({ ...built.index, repo: { ...built.index.repo, kind, owner: null, id: RID } });
const tell = (history: RepositoryHistory) => buildStory(from("radicle"), built.files, history);
/** The newest piece of work in a history, as the builder sees it before it chooses what to tell. */
const newest = (history: RepositoryHistory, kind: RepoIdentity["kind"] = "radicle") => gather(from(kind), built.files, history).changes.at(-1)!;
const roles = (story: ReturnType<typeof tell>) => Object.fromEntries(story.people.map(({ name, roles }) => [name, roles]));

describe("who looks after a repository", () => {
  /** Nine changes in a month by one person are enough to look like the one who carries it. */
  const busy = Array.from({ length: 9 }, (_, at) => commit(at + 1, `Teach the queue its trick ${at + 1}`, { handle: "juno" }));

  test("is judged from the work where nobody is named, and is what the forge says where somebody is", () => {
    expect(roles(tell(past(busy)))).toEqual({ "Juno Ek": ["started", "maintains", "writes"] });
    const named = tell(past(busy, { keepers: ["Wren"], accounts: { Wren: "https://radicle.network/nodes/oak.radicle.garden/users/did:key:z6MkWren" } }));
    expect(roles(named)).toEqual({ "Juno Ek": ["started", "writes"], Wren: ["maintains"] });
    // Nothing in the record is theirs, so there is no time to give.
    expect(named.people.find(({ name }) => name === "Wren")).toMatchObject({ handle: "Wren", since: null, latest: null, url: "https://radicle.network/nodes/oak.radicle.garden/users/did:key:z6MkWren", areas: [] });
  });

  test("a program on the list is not a person who looks after it", () => {
    expect(roles(tell(past(busy, { keepers: ["juno", "helper.did.bot"] })))).toEqual({ "Juno Ek": ["started", "maintains", "writes"] });
  });

  test("an account has the page that the forge gives it, and no other", () => {
    const pages = { juno: "https://example.org/people/juno" };
    expect(tell(past(busy, { accounts: pages })).people[0]!.url).toBe("https://example.org/people/juno");
    expect(tell(past(busy, { accounts: { other: "https://example.org/people/other" } })).people[0]!.url).toBeNull();
    // Names that every object answers to are not accounts.
    expect(tell(past([commit(1, "Begin", { handle: "constructor" })], { accounts: pages })).people[0]!.url).toBeNull();
  });

  test("taking in a change adds to what an account did and leaves its owner's name alone", () => {
    const story = tell(past([...busy, commit(12, "Sort the mail", { author: "Bo Li", handle: "permadeath.com", appliedBy: "juno.example.org" }), commit(13, "Weigh the mail", { handle: "juno.example.org", date: "2026-02-01T10:00:00Z" })]));
    expect(story.people.map(({ name, handle }) => [name, handle])).toContainEqual(["Juno Ek", "juno.example.org"]);
    expect(story.people.some(({ name }) => name === "juno.example.org")).toBe(false);
  });
});

describe("a change that came through a request", () => {
  const why = "Orders were lost whenever the queue was restarted, because it only kept them in memory.";
  const made = commit(5, "Keep the queue on disk");

  test("is known by the commit it became, and brings its words along", () => {
    const { pull, discussion } = newest(past([commit(1, "Begin"), made], { discussions: [talk("pull", PATCH, "Keep the queue on disk", why, { mergeCommit: made.sha })] }));
    expect({ pull, body: discussion?.body }).toEqual({ pull: PATCH, body: why });
  });

  test("a number in a message belongs to another forge, except where numbers are how changes are named", () => {
    const history = () => past([commit(1, "Begin"), commit(5, "Keep the queue on disk (#7)")], { discussions: [talk("pull", 7, "Keep the queue on disk", why)] });
    expect(newest(history(), "radicle")).toMatchObject({ pull: null, discussion: null });
    expect(newest(history(), "tangled")).toMatchObject({ pull: null, discussion: null });
    expect(newest(history(), "github")).toMatchObject({ pull: "7", discussion: { body: why } });
  });

  test("settles the issue its description names, unless that was opened afterwards", () => {
    const history = (openedAt: string) => past([commit(1, "Begin"), made], { discussions: [
      talk("pull", PATCH, "Keep the queue on disk", `${why}\n\nCloses: https://radicle.network/nodes/oak.radicle.garden/rad%3Az6QuhJTtgFCZGyQZhRMZmZKJ3SVG/issues/${ISSUE}.`, { mergeCommit: made.sha }),
      talk("issue", ISSUE, "Orders are gone after a restart", "After a restart the shop had no orders.", { author: "wren", openedAt }),
    ] });
    expect(newest(history("2026-03-01T00:00:00Z")).closes).toEqual([ISSUE]);
    expect(newest(history("2026-03-20T00:00:00Z")).closes).toEqual([]);
  });
});

describe("addresses instead of numbers", () => {
  const at = (what: string, id: string, host = "app.radicle.xyz") => `https://${host}/nodes/seed.radicle.garden/rad%3Az2UcCU1LgMshWvXj6hXSDDrwB8q8M/${what}/${id}`;

  test("an issue that a message closes is told from one it only mentions", () => {
    expect(numbersIn(`Closes: ${at("issues", ISSUE)}.\n\nSee ${at("patches", PATCH)}`)).toEqual({ closes: [ISSUE], mentions: [PATCH] });
    expect(numbersIn(`This was asked for in ${at("issues", ISSUE)}`)).toEqual({ closes: [], mentions: [ISSUE] });
    expect(numbersIn(`Fixes #12 and ${at("issues", ISSUE)}`)).toEqual({ closes: ["12"], mentions: [ISSUE] });
    // Shorter or longer than an id, or not an address at all.
    expect(numbersIn(`Closes ${at("issues", ISSUE.slice(1))} and ${at("issues", `${ISSUE}0`)} and ${ISSUE}`)).toEqual({ closes: [], mentions: [] });
  });

  test("the id of a repository stays in an address, however the address is written, and a key goes", () => {
    const written = [at("issues", ISSUE), "https://tangled.org/did%3Aplc%3Afpp3tb3sxtikwyfxt3pi7gdl/issues/4", "https://tangled.org/did:plc:fpp3tb3sxtikwyfxt3pi7gdl/issues/4", "rad:z2UcCU1LgMshWvXj6hXSDDrwB8q8M"];
    for (const address of written) expect(cleanWords(address)).toBe(address);
    expect(cleanWords("token%3Az2UcCU1LgMshWvXj6hXSDDrwB8q8M")).not.toContain("DDrwB8q8M");
  });

  test("a long text without an end is read quickly", () => {
    const start = performance.now();
    numbersIn(`closes ${"https://a/issues/".repeat(20_000)}`);
    numbersIn("fixes ".repeat(40_000));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
