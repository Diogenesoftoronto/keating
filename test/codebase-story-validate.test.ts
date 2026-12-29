/** What a story from storage or the gallery has to be before a page may rely on it. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex, buildStory, createMemorySource, isStoryOf, validateCodebaseStory, type CodebaseStory, type HistoryDiscussion, type RepositoryHistory } from "../shared/codebase/index.js";
import { COMMITS, FILES, history, index, sha, type MadeCommit } from "./fixtures/codebase/story-repository.js";

const files: Record<string, string> = {
  ...FILES,
  "CONTRIBUTING.md": "# Contributing\n\n## How we decide\n\nPlease open an issue before you start on a new feature. Two of us have to agree that the problem is real.\n",
  ".github/CODEOWNERS": "* @bofix\n",
  "ROADMAP.md": "# Roadmap\n\n## Next\n\n- Show how long each job has waited, so that a shop sees trouble early\n",
  "src/queue/retry.ts": "/** Tries again after the time that the Retry-After field names, see RFC 9110 section 10.2.3. */\nexport function retry(times: number) {\n  return times + 1;\n}\n",
};
const issue = (number: number, title: string, more: Partial<HistoryDiscussion>): HistoryDiscussion => ({
  kind: "issue", number, title, body: "", author: "cleo", url: `https://github.com/acme/postbox/issues/${number}`, openedAt: "2025-03-01T10:00:00Z", closedAt: null, state: "open", labels: [], comments: 9, support: 12, ...more,
});
/** What was done last, so that there is something going on. */
const latest = [
  "Wait longer after every failed job\n\nA shop that was down got a thousand requests a minute, so that it could not come back.", "Stop trying a failed job after a day", "Wait as long as the shop asks for",
  "Count how often a job was tried", "Keep the reason why a job failed", "Try a failed job again\n\nMost failures are over in a minute, and until now a person had to start the job by hand.",
].map((message, at): MadeCommit => ({ sha: sha(20 - at), parents: [sha(19 - at)], date: `2025-05-${20 - at}T12:00:00Z`, message, files: ["30 4 src/queue/retry.ts"] }));
const built = await index(files);
const read: RepositoryHistory = { ...history([...latest, ...COMMITS]), discussions: [issue(30, "Let a job repeat every night", {}), issue(31, "Explain the settings", { labels: ["good first issue"], support: 0, comments: 1 })] };
const story = buildStory(built.index, built.files, read);

/** The story with something changed in it. */
function altered(change: (copy: CodebaseStory) => void): unknown {
  const copy = structuredClone(story);
  change(copy);
  return copy;
}

/** Every object in a value, looking at the first few items of each list. */
function objectsIn(value: unknown, path = "story"): Array<[path: string, value: Record<string, unknown>]> {
  if (Array.isArray(value)) return value.slice(0, 3).flatMap((item, at) => objectsIn(item, `${path}[${at}]`));
  if (typeof value !== "object" || value === null) return [];
  return [[path, value as Record<string, unknown>], ...Object.entries(value).flatMap(([key, item]) => objectsIn(item, `${path}.${key}`))];
}
const OPTIONAL = new Set(["state", "citation", "filesFrom"]);

describe("a stored story", () => {
  test("passes as it was built, and as it comes back from storage", () => {
    const { purpose, people, sources, eras, moments, threads, direction, foundations, takingPart } = story;
    // Every part of it has something to check.
    const parts = { purpose, people, sources, eras, moments, threads, parts: direction.parts, wanted: direction.wanted, planned: direction.planned, foundations, owners: takingPart.owners, firstIssues: takingPart.firstIssues };
    expect(Object.entries(parts).flatMap(([name, { length }]) => length ? [] : [name])).toEqual([]);
    expect(takingPart.decisions).not.toBeNull();
    expect(sources.some(({ citation }) => citation) && sources.some(({ state }) => state)).toBe(true);
    expect(validateCodebaseStory(story)).toBe(true);
    expect(validateCodebaseStory(JSON.parse(JSON.stringify(story)))).toBe(true);
  });

  test("has every part it needs, and no other", () => {
    const copy = structuredClone(story);
    const letThrough: string[] = [];
    for (const [path, object] of objectsIn(copy)) {
      object["extra"] = 1;
      if (validateCodebaseStory(copy)) letThrough.push(`${path} with something extra`);
      delete object["extra"];
      for (const [key, value] of Object.entries(object)) {
        delete object[key];
        if (validateCodebaseStory(copy) !== OPTIONAL.has(key)) letThrough.push(`${path} without ${key}`);
        // A value of the wrong kind is no better than none.
        object[key] = typeof value === "number" ? "one" : 7;
        if (validateCodebaseStory(copy)) letThrough.push(`${path}.${key} as ${JSON.stringify(object[key])}`);
        object[key] = value;
      }
    }
    expect(letThrough).toEqual([]);
    expect(validateCodebaseStory(copy)).toBe(true);
  });

  const wrong: Array<[what: string, change: (copy: CodebaseStory) => void]> = [
    ["a source by somebody who is not there", ({ sources }) => { sources.find(({ by }) => by)!.by = "nobody"; }],
    ["a quote from nowhere", ({ purpose }) => { purpose[0]!.source = "commit:gone"; }],
    ["a problem from nowhere", ({ moments }) => { moments.find(({ problem }) => problem)!.problem!.source = "issue:404"; }],
    ["a reason from nowhere", ({ moments }) => { moments.find(({ reasons }) => reasons[0]?.quotes.length)!.reasons[0]!.quotes[0]!.source = "issue:404"; }],
    ["a turning point made by nobody", ({ moments }) => { moments.find(({ people }) => people.length)!.people[0]!.person = "nobody"; }],
    ["a turning point read from nowhere", ({ moments }) => { moments[0]!.sources.push("pull:404"); }],
    ["a stretch of time with an unknown turning point", ({ eras }) => { eras[0]!.moments.push("pull-404"); }],
    ["a stretch of time joined by nobody", ({ eras }) => { eras[0]!.joined.push("nobody"); }],
    ["work by nobody", ({ threads }) => { threads[0]!.people.push("nobody"); }],
    ["work made of issues", ({ threads }) => { threads[0]!.changes.push("issue:30"); }],
    ["work made of nothing", ({ threads }) => { threads[0]!.changes = []; }],
    ["a wish that is no issue", ({ direction, sources }) => { direction.wanted = [sources.find(({ kind }) => kind === "commit")!.id]; }],
    ["a first issue that is not there", ({ takingPart }) => { takingPart.firstIssues = ["issue:404"]; }],
    ["a part looked after by nobody", ({ takingPart }) => { takingPart.owners[0]!.people = ["nobody"]; }],
    ["two people with one id", ({ people }) => { people.push({ ...people[0]! }); }],
    ["two sources with one id", ({ sources }) => { sources.push({ ...sources[0]! }); }],
    ["two turning points with one id", ({ moments }) => { moments.push({ ...moments.at(-1)! }); }],
    ["a part with two directions", ({ direction }) => { direction.parts.push({ ...direction.parts[0]! }); }],
    ["a link without encryption", ({ sources }) => { sources.find(({ url }) => url)!.url = "http://example.com/"; }],
    ["a link that runs a script", ({ foundations }) => { foundations[0]!.url = "javascript:alert(1)"; }],
    ["a link with a name and a password", ({ sources }) => { sources.find(({ url }) => url)!.url = "https://a:b@example.com/"; }],
    ["a reason that nobody gave and that is not marked as a guess", ({ moments }) => { moments.find(({ reasons }) => reasons[0]?.basis === "stated")!.reasons[0]!.quotes = []; }],
    ["a quote that is too long", ({ purpose }) => { purpose[0]!.text = "a".repeat(401); }],
    ["a quote that says nothing", ({ purpose }) => { purpose[0]!.text = " \n "; }],
    ["a quote with a letter nobody can see", ({ purpose }) => { purpose[0]!.text = "Read this\u202e backwards"; }],
    ["a title on two lines", ({ moments }) => { moments[0]!.title = "One\ntwo"; }],
    ["a story of forty-one turning points", ({ moments }) => { for (let at = 0; moments.length < 41; at += 1) moments.push({ ...moments.at(-1)!, id: `more-${at}` }); }],
    ["turning points that run backwards", ({ moments }) => { moments.reverse(); }],
    ["stretches of time with a gap between them", ({ eras }) => { const last = eras.at(-1)!; eras.push({ ...last, id: "later", from: "2030-01-01T00:00:00Z", to: "2030-02-01T00:00:00Z" }); }],
    ["a record that ends before it begins", ({ coverage }) => { coverage.to = "2001-01-01T00:00:00Z"; }],
    ["a record with a beginning and no end", ({ coverage }) => { coverage.to = null; }],
    ["a month that begins on the second", ({ pulse }) => { pulse.start = "2023-01-02"; pulse.step = "month"; }],
    ["a week that begins on a Tuesday", ({ pulse }) => { pulse.start = "2023-01-03"; pulse.step = "week"; }],
    ["a day that does not exist", ({ pulse }) => { pulse.start = "2023-19-01"; }],
    ["a module with a step too few", ({ pulse }) => { pulse.modules[0]!.pop(); }],
    ["a file that changed after the end", ({ pulse }) => { pulse.files.find(Boolean)!.changes = [pulse.all.length, 1]; }],
    ["a file that changed backwards", ({ pulse }) => { pulse.files.find(Boolean)!.changes = [3, 1, 2, 1]; }],
    ["a step without a count", ({ pulse }) => { pulse.files.find(Boolean)!.changes = [1]; }],
    ["a file with more fixes than changes", ({ pulse }) => { pulse.files.find(Boolean)!.fixes = 1000; }],
    ["a file known before anybody looked", ({ pulse }) => { pulse.filesFrom = pulse.all.length; }],
    ["lines of another commit", ({ foundations }) => { foundations[0]!.citations[0]!.sha = sha(1); }],
    ["lines that end before they begin", ({ sources }) => { const cited = sources.find(({ citation }) => citation)!.citation!; cited.startLine = cited.endLine + 1; }],
    ["a path that leaves the repository", ({ takingPart }) => { takingPart.guide = "../../etc/passwd"; }],
    ["a change that is a pull request and a commit", ({ moments }) => { moments[0]!.change = { pull: 1, commit: sha(1) }; }],
    ["another version of the format", (copy) => { (copy as { schemaVersion: number }).schemaVersion = 2; }],
  ];
  test.each(wrong)("is refused with %s", (_, change) => {
    expect(validateCodebaseStory(altered(change))).toBe(false);
  });

  test("is refused when it is anything else, without a crash", () => {
    fc.assert(fc.property(fc.oneof(fc.anything(), fc.anything().map((value) => ({ ...story, moments: value })), fc.anything().map((value) => ({ ...story, pulse: value }))), (value) => { expect(validateCodebaseStory(value)).toBe(false); }), { numRuns: 300 });
  });

  test("belongs to the index it was built from, and to no other", async () => {
    expect(isStoryOf(built.index, story)).toBe(true);
    expect(isStoryOf({ ...built.index, repo: { ...built.index.repo, sha: sha(1) } }, story)).toBe(false);
    expect(isStoryOf({ ...built.index, files: built.index.files.slice(1) }, story)).toBe(false);
    expect(isStoryOf({ ...built.index, modules: built.index.modules.map((module) => module.path === "src" ? { ...module, path: "source" } : module) }, story)).toBe(false);
    const older = await index();
    expect(isStoryOf(older.index, story)).toBe(false);
  });
});

test("a repository whose folders have hostile names still gets a whole story", async () => {
  const names = ["\u202eevil", "a`b", "<!-- x -->", "x".repeat(250), "y".repeat(250), "日本語のフォルダー", "a b", "__proto__", "src"];
  const folder = fc.uniqueArray(fc.constantFrom(...names), { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/"));
  await fc.assert(fc.asyncProperty(fc.uniqueArray(folder, { minLength: 1, maxLength: 5 }), fc.array(folder, { maxLength: 3 }), async (here, gone) => {
    const paths = here.flatMap((path) => [`${path}/one.ts`, `${path}/two.ts`]);
    const old = gone.flatMap((path) => ["a", "b", "c"].map((name) => `${path}/../old/${name}.ts`)).concat(["old\u200b/a.ts", "old\u200b/b.ts", "old\u200b/c.ts", "bad\u0007/a.ts", "bad\u0007/b.ts", "bad\u0007/c.ts"]);
    const { index: odd, files: texts } = await buildCodebaseIndex(createMemorySource({ name: "odd", sha: sha(500), committedAt: "2024-12-30T10:00:00Z", files: Object.fromEntries(paths.map((path) => [path, `${"export const a = 1;\n".repeat(80)}`])) }));
    const commits = Array.from({ length: 48 }, (_, at) => ({
      sha: sha(499 - at), message: at % 5 ? "Add more of it, because people asked for it at length" : "Fix it", author: "Ada", handle: null, coAuthors: [], parents: at === 47 ? 0 : 1, date: new Date(Date.UTC(2024, 11, 30) - at * 9 * 86_400_000).toISOString(),
      files: (at < 24 ? paths : old).map((path) => ({ path, additions: 40, deletions: at === 24 ? 400 : 0 })),
    }));
    const told = buildStory(odd, texts, { commits, complete: true, discussions: [], releases: [], sessions: [], readAt: "2025-01-01T00:00:00Z", gaps: [] });
    expect(validateCodebaseStory(told)).toBe(true);
    expect(isStoryOf(odd, told)).toBe(true);
    expect(told.eras.map(({ title }) => title).join("\n")).not.toMatch(/[\u200b\u202e]/);
    for (const { title } of told.eras) expect(title.length).toBeLessThanOrEqual(80);
  }), { numRuns: 25 });
}, 30_000);
