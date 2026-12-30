/** The story of a repository: read from git, told in one document, true to what was read. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { asShown, buildStory, buildStoryQuestions, buildStoryUnits, checkCitation, courseProblems, createGitLogParser, isStoryOf, parseGitLog, parseGitTags, stepAt, validateCodebaseStory, validateQuestionBank, type BuiltIndex, type CodebaseStory, type HistoryCommit, type HistoryDiscussion, type RepositoryHistory } from "../shared/codebase/index.js";
import { storyToMarkdown } from "../src/core/codebase-story.js";
import { cleanWords } from "../shared/codebase/plain.js";
import { withoutReferences } from "../shared/codebase/story/text.js";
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
  expect(validateCodebaseStory(one)).toBe(true);
  expect(isStoryOf(built.index, one)).toBe(true);
  const sources = new Map(one.sources.map((source) => [source.id, source]));
  const people = new Set(one.people.map(({ id }) => id));
  const modules = one.pulse.modules.length;
  expect(sources.size).toBe(one.sources.length);
  expect(people.size).toBe(one.people.length);
  const said = (id: string): string[] => {
    const source = sources.get(id)!;
    // A link whose address stands elsewhere in a document is quoted without its brackets.
    if (source.citation) return [withoutReferences(files.get(source.citation.path)!).replaceAll("\r\n", "\n").split("\n").slice(source.citation.startLine - 1, source.citation.endLine).join("\n")];
    const name = id.slice(id.indexOf(":") + 1);
    return [
      ...[...read.commits, ...read.beginnings ?? []].filter((commit) => commit.sha === name).map(({ message }) => message),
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
  // Whatever it says, its questions can be asked, and they rest on words that somebody wrote.
  const questions = buildStoryQuestions(one, built.index);
  expect(validateQuestionBank({ schemaVersion: 1, repo: one.repo, seed: "keating", questions })).toBe(true);
  const stated = new Set([...one.moments, ...one.threads].flatMap((told) => [...("problem" in told && told.problem ? [told.problem] : []), ...("turnedDown" in told ? told.turnedDown : []), ...told.reasons.filter(({ basis }) => basis !== "inferred").flatMap(({ quotes }) => quotes)]).map(({ text }) => text));
  const titles = new Set(one.sources.map(({ title }) => title));
  for (const { id, quotes = [] } of questions) for (const { text } of quotes) expect((id.startsWith("why-order") ? titles : stated).has(text)).toBe(true);
  // Its units hold together as a course of their own, however little there is.
  const units = buildStoryUnits(one, built.index, questions, built.files).map(({ unit }) => unit);
  expect(courseProblems({ schemaVersion: 1, repo: one.repo, seed: "keating", title: "Postbox", promise: "Say why it exists.", units }, built.index, built.files)).toEqual([]);
  // Eras cover the record from end to end, each beginning where the one before it stopped.
  expect(one.eras.length).toBeLessThanOrEqual(7);
  one.eras.forEach((era, at) => {
    if (at) expect(era.from).toBe(one.eras[at - 1]!.to);
    expect(era.from <= era.to).toBe(true);
    for (const id of era.joined) expect(people.has(id)).toBe(true);
    for (const id of era.moments) expect(ids.has(id)).toBe(true);
  });
  if (one.coverage.commits) { expect(one.eras[0]!.from).toBe(one.coverage.from!); expect(one.eras.at(-1)!.to).toBe(one.coverage.to!); expect(one.eras.flatMap(({ moments }) => moments).sort()).toEqual([...ids].sort()); }
  const counted = one.pulse.all.reduce((sum, count) => sum + count, 0);
  // Where the source only counted, it left out merges, and it can have counted more than was read.
  if (read.complete || !read.activity?.some(({ weeks }) => weeks.length)) expect(counted).toBe(one.coverage.commits);
  else expect(counted).toBeGreaterThanOrEqual(read.commits.filter(({ parents }) => parents < 2).length);
  if (one.pulse.filesFrom !== undefined) for (const steps of [...one.pulse.modules, ...one.pulse.files.flatMap((file) => file ? [Array.from({ length: one.pulse.filesFrom! }, (_, step) => file.changes.some((at, position) => position % 2 === 0 && at === step) ? 1 : 0)] : [])]) expect(steps.slice(0, one.pulse.filesFrom).some(Boolean)).toBe(false);
  for (const steps of one.pulse.modules) expect(steps).toHaveLength(one.pulse.all.length);
  expect(modules === 0 || modules === built.index.modules.length).toBe(true);
  const parts = one.direction.parts;
  expect(parts.length).toBeLessThanOrEqual(9);
  expect(new Set(parts.map(({ module }) => module)).size).toBe(parts.length);
  for (const { module, text } of parts) { expect(built.index.modules.some(({ path }) => path === module)).toBe(true); expect(text).toMatch(/^[A-Z`].{10,320}\.$/); }
  expect(one.threads.length).toBeLessThanOrEqual(12);
  expect(new Set(one.threads.map(({ id }) => id)).size).toBe(one.threads.length);
  one.threads.forEach(({ title, from, to, people: makers, modules: parts, reasons, changes }, at) => {
    if (at) expect(to <= one.threads[at - 1]!.to).toBe(true);
    expect(from <= to).toBe(true);
    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThanOrEqual(62);
    for (const id of makers) expect(people.has(id)).toBe(true);
    for (const part of parts) expect(built.index.modules.some(({ path }) => path === part)).toBe(true);
    expect(changes.length).toBeGreaterThan(0);
    for (const id of changes) expect(sources.get(id)!.kind).toMatch(/^(?:commit|pull)$/);
    // Only what somebody said is a reason to go on with something.
    for (const { basis, quotes } of reasons) { expect(basis).not.toBe("inferred"); expect(quotes.length).toBeGreaterThan(0); }
  });
  expect(one.foundations.length).toBeLessThanOrEqual(24);
  expect(new Set(one.foundations.map(({ id }) => id)).size).toBe(one.foundations.length);
  for (const { url, citations } of one.foundations) { expect(url).toStartWith("https://"); for (const citation of citations) expect(checkCitation(built.index, citation, files.get(citation.path))).toEqual({ ok: true, excerptChecked: true }); }
  const { owners, firstIssues } = one.takingPart;
  for (const id of [...one.direction.wanted, ...firstIssues]) expect(sources.get(id)).toMatchObject({ kind: "issue", state: "open" });
  expect(Math.max(one.direction.wanted.length, one.direction.planned.length, firstIssues.length)).toBeLessThanOrEqual(6);
  for (const { people: keepers, paths } of owners) { expect(paths.length).toBeLessThanOrEqual(400); for (const id of keepers) expect(people.has(id)).toBe(true); }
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
  test("tells why it exists in its makers' words", async () => {
    const readme = "Postbox is a small job queue for web shops. It exists because sending mail while a customer waits makes every order slow.";
    // Why one of its first abilities was added says nothing about the whole.
    expect(story.purpose.map(({ text }) => text)).toEqual([readme]);
    const said = async (first: string, second: string, more = "") => {
      const { index: made, files } = await index({ ...FILES, "README.md": FILES["README.md"]! + more });
      return buildStory(made, files, history(COMMITS.map((commit) => ({ ...commit, message: commit.sha === sha(1) ? first : commit.sha === sha(2) ? second : commit.message })))).purpose.map(({ text }) => text);
    };
    const linter = "Pin the linter\n\nThe goal is to stop the linter from changing its mind every week.";
    expect(await said("Initial commit", linter)).toEqual([readme]);
    expect(await said("Initial commit\n\nI needed a queue that runs without a database.", linter)).toEqual([readme, "I needed a queue that runs without a database."]);
    expect(await said("Initial commit", "Add a queue\n\nThe goal of this project is to answer a customer at once.")).toEqual([readme, "The goal of this project is to answer a customer at once."]);
    // "It" is the other project here, and the sentence that says so cannot be quoted.
    const other = "\n## More\n\nSee [bigqueue](https://example.com/big), which holds a million jobs. It is designed to be the complete queue in one file, because that is easier to read.\n";
    expect(await said("Initial commit", "Add a queue", other)).toEqual([readme]);
  });

  test("does not take the issue of another repository for one of its own", () => {
    const onGitHub = { ...built.index, repo: { ...built.index.repo, kind: "github" as const, owner: "acme" } };
    const told = (fixes: string) => buildStory(onGitHub, built.files, {
      ...history([{ sha: sha(15), parents: [sha(14)], date: "2025-05-20T12:00:00Z", message: `Work around a stream bug\n\nFixes ${fixes}`, files: ["200 30 src/server.ts"] }, ...COMMITS]),
      discussions: [{ kind: "issue", number: 123, title: "Orders are sent twice", body: "Every order is sent twice when the shop is slow, because the worker forgets what it has sent.", author: "zoe", url: "https://github.com/acme/postbox/issues/123", openedAt: "2024-01-01T00:00:00Z", closedAt: null, state: "closed", labels: [], comments: 9, support: 5 }],
    });
    for (const own of ["#123", "https://github.com/acme/postbox/issues/123", "https://github.com/Acme/Postbox/issues/123"]) expect(told(own).moments.find(({ title }) => title === "Work around a stream bug")!.problem?.source).toBe("issue:123");
    const other = told("https://github.com/nodejs/node/issues/123");
    expect(other.people.map(({ name }) => name)).not.toContain("zoe");
    expect(JSON.stringify(other)).not.toContain("Orders are sent twice");
  });

  test("ties a problem to the change that answered it, and says who did what", () => {
    const kept = moment("pull-21");
    expect(kept).toMatchObject({ title: "Keep jobs in order when a worker dies", modules: ["src", "test"], change: { commit: sha(11) } });
    // Neither its title nor a report calls it a bug, whatever its message says about jobs that were lost.
    expect(kept.reasons[0]).toMatchObject({ kind: "design", basis: "stated" });
    expect(kept.problem).toEqual({ text: "Jobs were lost when a worker crashed, because they were removed from the queue\nbefore they had finished. They now stay until the worker says so.", source: `commit:${sha(9)}` });
    expect(kept.reasons[0]!.quotes).toEqual([{ text: "Jobs stay in the queue until a worker says they are done, so that a crash cannot lose them", source: "document:CHANGELOG.md#13" }]);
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

  test("joins a name to the account that spells it, and leaves other names apart", () => {
    const opened = (author: string) => buildStory(built.index, built.files, { ...history(), discussions: [{
      kind: "pull", number: 21, title: "Keep jobs in order when a worker dies", body: "", author, url: "https://github.com/acme/postbox/pull/21", openedAt: "2024-02-27T10:00:00Z", closedAt: "2024-03-01T10:00:00Z", state: "merged", labels: [], comments: 0, support: 0,
    }] }).people.map(({ name, handle }) => [name, handle]);
    expect(opened("AdaWriter")).toContainEqual(["Ada Writer", "AdaWriter"]);
    expect(opened("AdaWriter")).toHaveLength(3);
    expect(opened("awriter")).toContainEqual(["Ada Writer", null]);
    expect(opened("awriter")).toHaveLength(4);
  });

  test("says that something broke only when it did", () => {
    const kind = (message: string) => buildStory(built.index, built.files, history([{ sha: sha(15), parents: [sha(14)], date: "2025-05-20T12:00:00Z", message, files: ["200 30 src/server.ts"] }, ...COMMITS])).moments.at(-1)!.kind;
    expect(kind("Fix the colour of the badge\n\nThe badge was grey because the class was misspelled. Also adds a regression test so that the colour stays blue.")).toBe("fix");
    expect(kind("Fix the name of the page\n\nThe name was misspelled because nobody read it aloud, which was never a regression.")).toBe("fix");
    expect(kind("Fix the order of the jobs\n\nThere was a regression in 2.0 which put every job at the end, because the list was read twice.")).toBe("incident");
  });

  test("dates a version by itself and not by what led up to it, and counts from the one before", async () => {
    const release = (tag: string, date: string, body = "") => ({ tag, title: tag, date, body, url: `https://github.com/acme/postbox/releases/tag/${tag}`, author: null });
    const { index: made, files } = await index({ "README.md": "# Postbox\n", "src/server.ts": FILES["src/server.ts"]! });
    const told = buildStory(made, files, { ...history(), releases: [
      release("v3.0.0-0", "2024-11-02T10:00:00Z", "- Workers may soon share one connection\n"), release("v3.0.0", "2025-05-10T10:00:00Z", "- All workers now share one connection\n"), release("v4.0.0-0", "2025-05-12T10:00:00Z", "- Nothing is ready\n"), release("v1.0.0", "2023-04-02T10:00:00Z", "- Jobs can be added\n"),
    ] }).moments.filter(({ kind }) => kind === "release");
    expect(told.map(({ id, date }) => [id, date])).toEqual([["release-1.0", "2023-04-02T10:00:00.000Z"], ["release-3.0", "2025-05-10T10:00:00.000Z"]]);
    expect(told[1]!.reasons[0]!.quotes[0]!.text).toBe("All workers now share one connection");
    const young = buildStory(made, files, { ...history(), releases: [release("v0.3.0", "2025-05-20T09:00:00Z", "- The page now shows the waiting jobs of every shop\n"), release("v0.2.0", "2025-05-20T09:00:00Z", "- Jobs can be added over HTTP\n"), release("v0.1.0", "2023-04-02T10:00:00Z", "- Jobs can be added\n")] });
    expect(young.moments.filter(({ kind }) => kind === "release").map(({ id, reasons }) => [id, reasons[0]?.text])).toEqual([
      ["release-0.1", "The first version, three months and three commits after the beginning."], ["release-0.2", "It came two years and nine commits after version 0.1."], ["release-0.3", "From the notes for this version."],
    ]);
  });

  test("follows a file through its renames back to where it began", () => {
    const file = built.index.files.findIndex(({ path }) => path === "src/queue/store.ts");
    const { changes, fixes } = story.pulse.files[file]!;
    expect(changes[0]).toBe(stepAt(story.pulse, "2023-01-20T10:00:00Z"));
    expect(changes.filter((_, at) => at % 2).reduce((sum, count) => sum + count, 0)).toBe(5);
    expect(fixes).toBe(1);
  });

  test("marks a quote that was cut, and its page shows the mark", () => {
    const read = history();
    const long = `A letter that nobody could deliver ${"was put back at the end of the queue and tried again and again ".repeat(8)}because nothing ever counted how often it had failed`;
    const told = buildStory(built.index, built.files, { ...read, commits: read.commits.map((one) => one.sha === sha(9) ? { ...one, message: `${one.message.split("\n")[0]}\n\n${long}.` } : one) });
    const cut = quotesOf(told).filter(({ source }) => source === `commit:${sha(9)}`);
    expect(cut.length).toBeGreaterThan(0);
    for (const quote of cut) expect([quote.isCutBefore, quote.isCutAfter]).toContain(true);
    expect(validateCodebaseStory(told)).toBe(true);
    expect(validateCodebaseStory({ ...told, purpose: told.purpose.map((quote) => ({ ...quote, isCutAfter: false as never })) })).toBe(false);
    expect(storyToMarkdown(told, built.index, [], { link: () => null, change: () => null })).toContain(asShown(cut[0]!).replace(/\s+/g, " "));
    // Words that nobody cut carry no mark.
    expect(quotesOf(story).filter((quote) => quote.isCutBefore || quote.isCutAfter)).toEqual([]);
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

describe("a repository of which only a part was read", () => {
  /** What a visitor without a token gets: the latest commits, the first ones, and a count of what came between. */
  const partly = (more: Partial<RepositoryHistory> = {}): RepositoryHistory => {
    const { commits, ...rest } = history();
    const latest = commits.slice(0, 6).map((commit) => commit.sha === sha(10) ? { ...commit, files: commit.files!.map((file) => ({ ...file, isNew: true as const })) } : commit);
    return {
      ...rest, complete: false, commits: latest, beginnings: commits.slice(-2).map(({ files, ...commit }) => { void files; return { ...commit, handle: "adawriter" }; }),
      activity: [{ handle: "adawriter", weeks: [["2023-01-08", 1], ["2023-01-15", 1], ["2023-04-02", 9], ["2023-07-02", 14], ["2024-01-07", 3]] }, { handle: "bofix", weeks: [["2024-02-25", 2]] }, { handle: "cleo", weeks: [["2023-07-02", 6], ["2023-09-03", 2]] }],
      discussions: [{
        kind: "pull", number: 12, title: "Let a job wait", body: "Shops send some mail the next morning. A job can now carry a time, so that nobody has to keep a timer running.", author: "cleo", url: "https://github.com/acme/postbox/pull/12",
        openedAt: "2023-07-03T10:00:00Z", closedAt: "2023-07-06T10:00:00Z", state: "merged", labels: [], comments: 4, support: 0,
      }], ...more,
    };
  };
  const onGitHub = { ...built.index, repo: { ...built.index.repo, kind: "github" as const, owner: "acme" } };
  const whole = buildStory(onGitHub, built.files, partly());

  test("covers its whole life, and says from when on the files are known", () => {
    check(whole, partly(), built.files);
    expect(whole.coverage).toMatchObject({ from: "2023-01-10T10:00:00.000Z", complete: false, commits: 8 });
    expect(whole.pulse.step).toBe("month");
    expect(whole.pulse.all.slice(0, 7)).toEqual([2, 0, 0, 9, 0, 0, 20]);
    expect(whole.pulse.filesFrom).toBe(stepAt(whole.pulse, "2024-02-27T10:00:00Z"));
    expect(whole.eras[0]!.summary).toMatch(/^At least /);
  });

  test("gives every run of work an id of its own, also when one number stands on two commits", () => {
    const landed = (at: number, day: string, title: string, path: string): HistoryCommit => ({ sha: String(at).repeat(40), message: `${title} (#7)\n\nJobs were lost, because nobody tried a second time.`, author: "Ada Writer", handle: null, coAuthors: [], date: `2025-${day}T10:00:00.000Z`, parents: at > 1 ? 1 : 0, files: [{ path, additions: 90, deletions: 10 }] });
    const told = buildStory(built.index, built.files, { ...history(), releases: [], commits: [landed(2, "05-01", "Fix the reply to a shop", "src/server.ts"), landed(1, "02-05", "Fix jobs that are lost", "src/queue/store.ts")] });
    expect(told.threads.map(({ id }) => id).sort()).toEqual(["thread-pull-7", "thread-pull-7-2"]);
    expect(validateCodebaseStory(told)).toBe(true);
  });

  test("a word far too long for a title gives no name to a run of work", () => {
    const word = `Q${"abc".repeat(90)}`;
    const landed = (at: number, day: string): HistoryCommit => ({ sha: String(at).repeat(40), message: `Fix the ${word} in part ${at}`, author: "Ada Writer", handle: null, coAuthors: [], date: `2025-${day}T10:00:00.000Z`, parents: at > 1 ? 1 : 0, files: [{ path: "src/queue/store.ts", additions: 9, deletions: 1 }] });
    const told = buildStory(built.index, built.files, { ...history(), releases: [], commits: [landed(4, "05-04"), landed(3, "05-03"), landed(2, "05-02"), landed(1, "05-01")] });
    expect(told.threads.length).toBeGreaterThan(0);
    for (const { title } of told.threads) expect(title.length).toBeLessThan(80);
    expect(validateCodebaseStory(told)).toBe(true);
  });

  test("knows one name in two spellings, and two names that look alike", () => {
    const named = (...names: string[]) => buildStory(built.index, built.files, { ...history(), discussions: [], releases: [], commits: names.map((author, at) => ({ sha: String(at + 1).repeat(40), message: `Change ${at}`, author, handle: null, coAuthors: [], date: `2025-05-0${9 - at}T10:00:00.000Z`, parents: at === names.length - 1 ? 0 : 1 })) }).people.map(({ name }) => name).sort();
    expect(named("Lukas Pühringer", "Lukas Puehringer", "Michał Górny", "Michal Gorny", "José García", "Jose Garcia")).toEqual(["José García", "Lukas Pühringer", "Michał Górny"]);
    expect(named("Jan Müller", "Jan Muller", "かき", "がき")).toHaveLength(4);
  });

  test("calls no version the first, or a new one, on the strength of a late page", () => {
    // Without its changelog, which knows better.
    const files = new Map([...built.files].filter(([path]) => path !== "CHANGELOG.md"));
    const tell = (...versions: Array<[tag: string, date: string]>) => buildStory(built.index, files, { ...history(), releases: versions.map(([tag, date]) => ({ tag, title: tag, body: "- Jobs can wait for a day, because shops close at night.", url: null, date, author: null })) })
      .moments.filter(({ id }) => id.startsWith("release-")).map(({ id, title }) => [id, /first release/.test(title)]);
    expect(tell(["v1.0", "2023-04-02T10:00:00Z"], ["v2.0", "2024-03-10T10:05:00Z"])).toEqual([["release-1.0", false], ["release-2.0", false]]);
    // The page of 1.2 was made after the one of 2.0, and nobody tagged what came before 1.2.
    expect(tell(["v2.0", "2024-03-10T10:05:00Z"], ["v1.2", "2024-03-12T10:00:00Z"]).map(([id]) => id)).toEqual(["release-2.0"]);
    expect(tell(["v1.2", "2023-04-02T10:00:00Z"], ["v2.0", "2024-03-10T10:05:00Z"]).map(([id]) => id)).toEqual(["release-2.0"]);
    expect(tell(["v1.0", "2023-04-02T10:00:00Z"]).length).toBeGreaterThan(0);
  });

  test("tells of the years between from releases and from pull requests known only by their page", () => {
    expect(whole.moments.map(({ id }) => id)).toEqual(expect.arrayContaining(["beginning", "release-1.0", "pull-12", "pull-21", "release-2.0"]));
    const waiting = whole.moments.find(({ id }) => id === "pull-12")!;
    expect(waiting).toMatchObject({ change: { pull: 12 }, modules: [], paths: [], people: [{ person: "cleo", part: "made" }] });
    expect(waiting.reasons[0]).toMatchObject({ basis: "stated", quotes: [{ source: "pull:12" }] });
    expect(waiting.reasons[0]!.quotes[0]!.text).toContain("so that nobody has to keep a timer running");
    expect(whole.purpose.map(({ source }) => source)).toContain("document:README.md#3");
    // Nobody counted the commits between two versions, so nobody says how many there were.
    expect(whole.moments.find(({ id }) => id === "release-2.0")!.reasons[0]!.text).not.toContain("commit");
  });

  test("calls nothing new that may have been there before, and nobody a newcomer who may have come earlier", () => {
    expect(whole.eras.flatMap(({ appeared }) => appeared)).toEqual(["test"]);
    expect(whole.eras.flatMap(({ joined }) => joined).sort()).toEqual(["adawriter", "bofix", "cleo"]);
    const { activity, ...without } = partly();
    void activity;
    const latest = buildStory(onGitHub, built.files, without);
    check(latest, without, built.files);
    // Without a count of the time between, the story begins where the unbroken part of the record does.
    expect(latest.coverage).toMatchObject({ from: "2024-02-27T10:00:00.000Z", commits: 6 });
    expect(latest.pulse.filesFrom).toBeUndefined();
    expect(latest.eras.flatMap(({ joined }) => joined)).toEqual([]);
    expect(latest.eras.flatMap(({ appeared }) => appeared)).toEqual(["test"]);
    expect(latest.moments.map(({ id }) => id)).not.toContain("beginning");
    expect(latest.people.find(({ id }) => id === "adawriter")?.roles[0]).toBe("started");
  });

  test("does not mistake an old date on a patch for the beginning of the record", () => {
    const read = partly({ activity: undefined, beginnings: undefined });
    const old = { ...read, commits: read.commits.map((commit, at) => at === 3 ? { ...commit, date: "2016-05-01T00:00:00Z" } : commit) };
    expect(buildStory(built.index, built.files, old).coverage.from).toBe("2024-02-27T10:00:00.000Z");
  });
});

test("a README says what it is for under a heading of its own, in bold, or with a link in it", async () => {
  const purposeOf = async (readme: string) => { const other = await index({ ...FILES, "README.md": readme }); return buildStory(other.index, other.files, history()).purpose.map(({ text }) => text).filter((text) => readme.includes(text)); };
  expect(await purposeOf("postbox (pb)\n------------\npostbox is a small queue that sends mail for web shops.\n\n[![Build](https://example.com/b.svg)](https://example.com/b)\n")).toEqual(["postbox is a small queue that sends mail for web shops."]);
  expect(await purposeOf("# Postbox\n\n**A small, quiet queue that sends mail for [web shops](https://example.com/shops).**\n")).toEqual(["**A small, quiet queue that sends mail for [web shops](https://example.com/shops).**"]);
  expect(await purposeOf("# Postbox\n\n[Postbox](https://example.com) is a framework for sending mail while nobody has to wait.\n\n- [`postbox.api`](https://example.com/api), designed to provide easy access to the queue.\n")).toEqual(["[Postbox](https://example.com) is a framework for sending mail while nobody has to wait."]);
});

test("a link by reference is quoted as its words", () => {
  const document = "It runs on [WSGI], with [Jinja][] and [the toolkit][Werkzeug]. See [1], [a page](https://example.com) and `[WSGI]`.\n\n[wsgi]: https://wsgi.example\n[Jinja]: https://jinja.example\n[werkzeug]: https://w.example\n[1]: https://one.example\n";
  expect(withoutReferences(document).split("\n")[0]).toBe("It runs on WSGI, with Jinja and the toolkit. See [1], [a page](https://example.com) and `[WSGI]`.");
  expect(withoutReferences(document).split("\n")).toHaveLength(document.split("\n").length);
  expect(withoutReferences("An [option] in brackets.")).toBe("An [option] in brackets.");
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
  files: fc.option(fc.array(fc.record({ path, additions: fc.nat(500), deletions: fc.nat(500), isNew: fc.option(fc.constant(true as const), { nil: undefined }) }), { maxLength: 6 }), { nil: undefined }),
}), { maxLength: 60 }).map((list) => list.map(({ files, ...one }, at) => ({ ...one, sha: sha(at + 1), ...(files ? { files } : {}) })));
const beginnings = commits.map((list) => list.slice(0, 8).map((one, at) => ({ ...one, sha: sha(at + 1000) })));
const activity = fc.array(fc.record({
  handle: fc.constantFrom("ada", "bo", "dependabot[bot]", "constructor", "someone-else"),
  weeks: fc.array(fc.tuple(fc.oneof(when.map((time) => time.slice(0, 10)), fc.constantFrom("", "1970-01-01", "9999-12-31")), fc.nat(90)), { maxLength: 20 }).map((weeks) => weeks.sort((a, b) => a[0] < b[0] ? -1 : 1)),
}), { maxLength: 4 });
const discussion: fc.Arbitrary<HistoryDiscussion> = fc.record({
  kind: fc.constantFrom("issue" as const, "pull" as const), number: fc.integer({ min: 1, max: 30 }), title: text, body: text, author: fc.option(fc.constantFrom("ada", "bo", "stranger")), url: fc.constantFrom("https://github.com/a/b/issues/1?utm_source=x", "javascript:alert(1)", ""),
  openedAt: when, closedAt: fc.option(when), state: fc.constantFrom("open" as const, "closed" as const, "merged" as const), labels: fc.array(fc.constantFrom("bug", "enhancement", "good first issue", "x".repeat(400)), { maxLength: 3 }), comments: fc.nat(300), support: fc.nat(300),
  replies: fc.array(fc.record({ author: fc.option(fc.constantFrom("bo", "other")), body: text, date: when }), { maxLength: 3 }),
});

describe("any history at all", () => {
  test("gives a story that is true to it, without an address, a key or a hidden character", () => {
    fc.assert(fc.property(commits, fc.uniqueArray(discussion, { maxLength: 8, selector: ({ number }) => number }), fc.boolean(), fc.option(beginnings, { nil: undefined }), fc.option(activity, { nil: undefined }), (list, discussions, complete, early, counts) => {
      const read: RepositoryHistory = { commits: list, complete, ...(early ? { beginnings: early } : {}), ...(counts ? { activity: counts } : {}), discussions, releases: [{ tag: "v1.0", title: "One", body: list[0]?.message ?? "", url: "https://example.com/1", date: "2020-01-01T00:00:00Z", author: "ada" }], sessions: list[0] ? [{ id: "s1", commit: list[0].sha, date: "2020-01-01T00:00:00Z", prompts: [list[0].message], agent: "Claude", url: null }] : [], readAt: "2026-01-01T00:00:00Z", gaps: ["Mail me at a@example.com"] };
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
