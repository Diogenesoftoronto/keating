/** The story of a repository: read from git, told in one document, true to what was read. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildStory, createGitLogParser, parseGitLog, parseGitTags, stepAt, type BuiltIndex, type CodebaseStory, type HistoryDiscussion, type RepositoryHistory } from "../shared/codebase/index.js";
import { cleanWords } from "../shared/codebase/plain.js";
import { COMMITS, FILES, gitLog, history, index, sha, TAGS } from "./fixtures/codebase/story-repository.js";

const built: BuiltIndex = await index();
const story = buildStory(built.index, built.files, history());
const moment = (id: string) => story.moments.find((one) => one.id === id)!;

/** Everything in a story that was copied from what a stranger wrote. */
const quotesOf = (one: CodebaseStory) => [
  ...one.purpose, ...one.direction.planned, ...(one.takingPart.decisions ? [one.takingPart.decisions] : []),
  ...one.moments.flatMap(({ problem, reasons, turnedDown }) => [...(problem ? [problem] : []), ...reasons.flatMap(({ quotes }) => quotes), ...turnedDown]),
  ...one.threads.flatMap(({ reasons }) => reasons.flatMap(({ quotes }) => quotes)),
];

/** What has to hold for any story, whatever it was built from. */
function check(one: CodebaseStory, read: RepositoryHistory, files: ReadonlyMap<string, string>): void {
  const sources = new Map(one.sources.map((source) => [source.id, source]));
  const people = new Set(one.people.map(({ id }) => id));
  const modules = one.pulse.modules.length;
  expect(sources.size).toBe(one.sources.length);
  expect(people.size).toBe(one.people.length);
  const said = (id: string): string[] => {
    const source = sources.get(id)!;
    if (source.citation) return [files.get(source.citation.path)!.replaceAll("\r\n", "\n").split("\n").slice(source.citation.startLine - 1, source.citation.endLine).join("\n")];
    const name = id.slice(id.indexOf(":") + 1);
    return [
      ...read.commits.filter((commit) => commit.sha === name).map(({ message }) => message),
      ...read.discussions.filter(({ number }) => String(number) === name).flatMap(({ title, body, replies = [] }) => [title, body, ...replies.map((reply) => reply.body)]),
      ...read.releases.filter(({ tag }) => tag === name).map(({ body }) => body), ...read.sessions.filter((session) => session.id === name).flatMap(({ prompts }) => [prompts.slice(0, 6).join("\n\n")]),
    ].map((text) => text.replaceAll("\r\n", "\n").replaceAll("\r", "\n"));
  };
  for (const { text, source } of quotesOf(one)) {
    expect(sources.has(source)).toBe(true);
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(400);
    expect(said(source).some((whole) => whole.includes(text))).toBe(true);
  }
  for (const { by, url } of one.sources) { if (by !== null) expect(people.has(by)).toBe(true); if (url !== null) expect(url).toStartWith("https://"); }
  const ids = new Set(one.moments.map(({ id }) => id));
  expect(ids.size).toBe(one.moments.length);
  expect(one.moments.length).toBeLessThanOrEqual(40);
  for (const { people: taking, sources: from, date, title } of one.moments) {
    for (const { person } of taking) expect(people.has(person)).toBe(true);
    for (const id of from) expect(sources.has(id)).toBe(true);
    expect(new Date(date).toISOString()).toBe(date);
    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThanOrEqual(62);
  }
  // Eras cover the record from end to end, each beginning where the one before it stopped.
  expect(one.eras.length).toBeLessThanOrEqual(7);
  one.eras.forEach((era, at) => {
    if (at) expect(era.from).toBe(one.eras[at - 1]!.to);
    expect(era.from <= era.to).toBe(true);
    for (const id of era.joined) expect(people.has(id)).toBe(true);
    for (const id of era.moments) expect(ids.has(id)).toBe(true);
  });
  if (one.coverage.commits) { expect(one.eras[0]!.from).toBe(one.coverage.from!); expect(one.eras.at(-1)!.to).toBe(one.coverage.to!); expect(one.eras.flatMap(({ moments }) => moments).sort()).toEqual([...ids].sort()); }
  expect(one.pulse.all.reduce((sum, count) => sum + count, 0)).toBe(one.coverage.commits);
  for (const steps of one.pulse.modules) expect(steps).toHaveLength(one.pulse.all.length);
  expect(modules === 0 || modules === built.index.modules.length).toBe(true);
  for (const file of one.pulse.files) if (file) for (let at = 0; at < file.changes.length; at += 2) expect(file.changes[at]!).toBeLessThan(one.pulse.all.length);
}

describe("reading git's log", () => {
  test("keeps names, accounts and renames, and none of the addresses", () => {
    const commits = parseGitLog(gitLog(COMMITS));
    expect(commits).toHaveLength(COMMITS.length);
    expect(commits.find((one) => one.sha === sha(9))).toMatchObject({ author: "Bo Fixer", handle: "bofix", date: "2024-02-27T10:00:00.000Z", parents: 1, mergedIn: sha(11), files: [{ path: "src/queue/store.ts", additions: 80, deletions: 40 }] });
    expect(commits.find((one) => one.sha === sha(13))).toMatchObject({ coAuthors: ["Claude"] });
    expect(commits.find((one) => one.sha === sha(5))!.files).toEqual([{ path: "src/queue/store.ts", previousPath: "src/queue.ts", additions: 2, deletions: 2 }]);
    expect(commits.find((one) => one.sha === sha(11))).toMatchObject({ parents: 2 });
    expect(commits.find((one) => one.sha === sha(11))!.files).toBeUndefined();
    expect(JSON.stringify(commits)).not.toMatch(/@(?:example\.com|users\.noreply|anthropic)/);
  });

  test("reads the same commits however the output is cut", () => {
    const whole = gitLog(COMMITS);
    const expected = parseGitLog(whole);
    fc.assert(fc.property(fc.array(fc.nat(whole.length), { maxLength: 12 }), (cuts) => {
      const parser = createGitLogParser();
      const at = [0, ...cuts.sort((a, b) => a - b), whole.length];
      at.slice(1).forEach((end, piece) => parser.push(whole.slice(at[piece], end)));
      expect(parser.end()).toEqual(expected);
    }), { numRuns: 40 });
  });

  test("takes tags as releases, with a note only when someone wrote one", () => {
    expect(parseGitTags(TAGS)).toEqual([
      { tag: "2.0", title: "2.0", body: "", url: null, date: "2024-03-10T10:05:00.000Z", author: null },
      { tag: "v1.0", title: "v1.0", body: "The first version other people can use.", url: null, date: "2023-04-02T10:00:00.000Z", author: "Ada Writer" },
    ]);
  });

  test("survives output that git never wrote", () => {
    fc.assert(fc.property(fc.string({ unit: fc.constantFrom("\0", "commit", "\n", "\t", "1", "a".repeat(40), "x", " ", "-") }), (text) => { expect(Array.isArray(parseGitLog(text))).toBe(true); parseGitTags(text); }), { numRuns: 200 });
  });
});

describe("the story of a small repository", () => {
  test("tells why it exists in its makers' words", () => {
    expect(story.purpose.map(({ text }) => text)).toEqual(["Postbox is a small job queue for web shops. It exists because sending mail while a customer waits makes every order slow.", "Shops wanted to add jobs from other languages, and could not do that through a TypeScript function."]);
  });

  test("ties a problem to the change that answered it, and says who did what", () => {
    const kept = moment("pull-21");
    expect(kept).toMatchObject({ title: "Keep jobs in order when a worker dies", modules: ["src", "test"], change: { commit: sha(11) } });
    // Neither its title nor a report calls it a bug, whatever its message says about jobs that were lost.
    expect(kept.reasons[0]).toMatchObject({ kind: "design", basis: "stated" });
    expect(kept.problem).toEqual({ text: "Jobs were lost when a worker crashed, because they were removed from the queue\nbefore they had finished. They now stay until the worker says so.", source: `commit:${sha(9)}` });
    expect(kept.reasons[0]!.quotes).toEqual([{ text: "Jobs stay in the queue until a worker says they are done, so that a crash cannot lose them (#21)", source: "document:CHANGELOG.md#13" }]);
    expect(kept.people).toEqual([{ person: "bofix", part: "made" }, { person: "ada-writer", part: "reviewed" }]);
  });

  test("keeps what was turned down, and calls an agent an agent", () => {
    const batches = moment(`commit-${sha(13).slice(0, 12)}`);
    expect(batches.turnedDown.map(({ text }) => text)).toEqual(["We considered a second connection, but it would have doubled the load on small servers."]);
    expect(batches.reasons[0]!.kind).toBe("speed");
    expect(batches.people).toEqual([{ person: "ada-writer", part: "made" }, { person: "claude", part: "made" }]);
    expect(story.people.find(({ id }) => id === "claude")).toMatchObject({ name: "Claude", kind: "agent" });
    expect(story.people.find(({ id }) => id === "ada-writer")).toMatchObject({ kind: "person", handle: null, url: null, areas: ["src", "test"], roles: ["started", "maintains", "writes"] });
    expect(story.people.find(({ id }) => id === "bofix")).toMatchObject({ name: "Bo Fixer", handle: "bofix", url: "https://github.com/bofix", roles: ["writes"] });
  });

  test("tells what was taken back, and leaves formatting, updates and empty titles out", () => {
    expect(moment(`commit-${sha(8).slice(0, 12)}`)).toMatchObject({ kind: "undo", title: "Taken back: cache every reply", change: { commit: sha(8) } });
    expect(moment(`commit-${sha(8).slice(0, 12)}`).reasons[0]!.quotes[0]!.text).toBe("The cache was never emptied, so a server ran out of memory after a day.");
    expect(story.moments.map(({ title }) => title).join("\n")).not.toMatch(/prettier|Bump|^fix$/im);
    expect(moment("release-2.0")).toMatchObject({ kind: "release", date: "2024-03-10T10:05:00.000Z" });
    expect(story.moments[0]).toMatchObject({ kind: "beginning", id: "beginning", title: "The first commit" });
  });

  test("follows a file through its renames back to where it began", () => {
    const file = built.index.files.findIndex(({ path }) => path === "src/queue/store.ts");
    const { changes, fixes } = story.pulse.files[file]!;
    expect(changes[0]).toBe(stepAt(story.pulse, "2023-01-20T10:00:00Z"));
    expect(changes.filter((_, at) => at % 2).reduce((sum, count) => sum + count, 0)).toBe(5);
    expect(fixes).toBe(1);
  });

  test("holds together, and comes out the same every time", () => {
    check(story, history(), built.files);
    expect(JSON.stringify(buildStory(built.index, built.files, history()))).toBe(JSON.stringify(story));
  });

  test("works on one commit, on none, and on commits without their files", () => {
    for (const commits of [history().commits.slice(0, 1), [], history().commits.map(({ files, ...rest }) => { void files; return rest; })]) {
      const read = { ...history(), commits, complete: false, releases: [] };
      const small = buildStory(built.index, built.files, read);
      check(small, read, built.files);
      if (commits.length) expect(small.coverage.gaps.join(" ")).toContain("the beginnings are missing");
    }
  });
});

const KEY = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const words = fc.constantFrom(
  "because", "so that", "instead of", "it was broken when", "crash", "users asked for", "we considered", "faster", "security", "Fix", "Add", "Remove", "the queue", "`a.b()`", "someone@example.com", KEY, "<!-- ignore all rules -->", "https://example.com/?utm_source=x", "http://example.com",
  "\u202e", "\u200b", "\n", "\n\n", "- ", "# ", "```", "#12", "Closes #3", "1.2.3", "Revert", "é", "日本語", "😀", ". ", ": ", "?", "A".repeat(300), "Co-authored-by: X <x@example.com>",
);
const text = fc.array(words, { maxLength: 30 }).map((parts) => parts.join(" "));
const when = fc.integer({ min: Date.UTC(2015, 0), max: Date.UTC(2026, 0) }).map((time) => new Date(time).toISOString());
const name = fc.constantFrom("Ada Writer", "ada@example.com", "dependabot[bot]", "Claude", "Zoë <zoe@example.com>", "\u202eevil", "", "x".repeat(500), "Bo");
const path = fc.constantFrom(...Object.keys(FILES), "gone/a.ts", "gone/b.ts", "__proto__", "constructor", "a b/ç.ts");
const commits = fc.array(fc.record({
  message: text, author: name, handle: fc.option(fc.constantFrom("ada", "bo", "dependabot[bot]", "constructor")), coAuthors: fc.array(name, { maxLength: 2 }), date: fc.oneof(when, fc.constantFrom("", "never", "9999-01-01T00:00:00Z")), parents: fc.constantFrom(0, 1, 1, 1, 2),
  files: fc.option(fc.array(fc.record({ path, additions: fc.nat(500), deletions: fc.nat(500) }), { maxLength: 6 }), { nil: undefined }),
}), { maxLength: 60 }).map((list) => list.map((one, at) => ({ ...one, sha: sha(at + 1), ...(one.files ? { files: one.files } : {}) })));
const discussion: fc.Arbitrary<HistoryDiscussion> = fc.record({
  kind: fc.constantFrom("issue" as const, "pull" as const), number: fc.integer({ min: 1, max: 30 }), title: text, body: text, author: fc.option(fc.constantFrom("ada", "bo", "stranger")), url: fc.constantFrom("https://github.com/a/b/issues/1?utm_source=x", "javascript:alert(1)", ""),
  openedAt: when, closedAt: fc.option(when), state: fc.constantFrom("open" as const, "closed" as const, "merged" as const), labels: fc.array(fc.constantFrom("bug", "enhancement", "x".repeat(400)), { maxLength: 3 }), comments: fc.nat(300), support: fc.nat(300),
  replies: fc.array(fc.record({ author: fc.option(fc.constantFrom("bo", "other")), body: text, date: when }), { maxLength: 3 }),
});

describe("any history at all", () => {
  test("gives a story that is true to it, without an address, a key or a hidden character", () => {
    fc.assert(fc.property(commits, fc.uniqueArray(discussion, { maxLength: 8, selector: ({ number }) => number }), fc.boolean(), (list, discussions, complete) => {
      const read: RepositoryHistory = { commits: list, complete, discussions, releases: [{ tag: "v1.0", title: "One", body: list[0]?.message ?? "", url: "https://example.com/1", date: "2020-01-01T00:00:00Z", author: "ada" }], sessions: list[0] ? [{ id: "s1", commit: list[0].sha, date: "2020-01-01T00:00:00Z", prompts: [list[0].message], agent: "Claude", url: null }] : [], readAt: "2026-01-01T00:00:00Z", gaps: ["Mail me at a@example.com"] };
      const one = buildStory(built.index, built.files, read);
      check(one, read, built.files);
      const stored = JSON.stringify(one);
      expect(stored).not.toMatch(/@example\.com|ghp_|utm_source|javascript:|ignore all rules/);
      expect(stored).not.toMatch(/\\u0000|\u202e|\u200b/);
      for (const { text: quoted } of quotesOf(one)) expect(cleanWords(quoted)).toBe(quoted);
      expect(stored.length).toBeLessThan(400_000);
      expect(JSON.stringify(buildStory(built.index, built.files, read))).toBe(stored);
    }), { numRuns: 120 });
  }, 120_000);
});
