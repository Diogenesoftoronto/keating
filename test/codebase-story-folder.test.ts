/** The story of one folder of a repository: what is about it, what is not, and what it is called. In a made-up repository of two packages, and never on the network. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fc from "fast-check";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCodebaseIndex, buildStory, createHistoryReader, createMemorySource, isStoryOf, validateCodebaseStory,
  type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type HistoryDiscussion, type RepositoryHistory,
} from "../shared/codebase/index.js";
import { codebaseCommand } from "../src/core/codebase.js";
import { readFolderHistory } from "../src/core/codebase-story.js";
import { git, GIT_ALONE, makeRepository, type MadeCommit } from "./fixtures/codebase-repository.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { recorded, replay, type Reply } from "./fixtures/codebase/replay.js";
import { TOLD } from "./fixtures/codebase/story-repository.js";

// Each story starts git some dozen times, which takes long on a busy computer.
setDefaultTimeout(60_000);

const body = (name: string, lines: number) => `/** ${name} */\n${Array.from({ length: lines }, (_, at) => `export function ${name.toLowerCase()}${at}(jobs: string[]) { return jobs.slice(${at}); }`).join("\n")}\n`;
const day = (month: number, date = 10) => new Date(Date.UTC(2025, month, date, 10)).toISOString();
const QUEUE = JSON.stringify({ name: "@shop/queue", description: "Keeps the jobs of a shop in order and runs them when nobody is waiting." }, null, 2);

/** The oldest first. `own` marks what belongs to `packages/queue`. */
const PAST: ReadonlyArray<MadeCommit & { own?: true }> = [
  { on: day(0), by: "Ines Aalto", message: "Start the web page\n\nThe shop had no page of its own, because everybody came through the market.", files: { "README.md": "# Shop\n\nShop sells things on the web, because the market takes a third.\n", "CONTRIBUTING.md": "# Contributing\n\nOpen an issue first.\n", "web/src/a.ts": body("A", 150), "web/src/b.ts": body("B", 150), "web/src/c.ts": body("C", 150) } },
  { on: day(1), by: "Ines Aalto", message: "Write prices the way people read them\n\nPrices had five digits behind the point, so that nobody knew what they paid.", files: { "web/src/format.ts": body("Format", 60) }, own: true },
  { on: day(2), message: "Add a queue\n\nThe page was white while the shop sent its mail, because both happened in one request.", files: { "packages/queue/package.json": QUEUE, "packages/queue/src/queue.ts": body("Queue", 90) }, own: true },
  { on: day(3), by: "Tomas Reyes", message: "Add a page builder (#5)\n\nEvery page was written by hand, because nothing could build one.", files: { "packages/page/package.json": JSON.stringify({ name: "@shop/page" }), "packages/page/src/page.ts": body("Page", 200) } },
  { on: day(4), message: "Move the formatter to the queue\n\nMails need the same prices as the page.", moves: [["web/src/format.ts", "packages/queue/src/format.ts"]], own: true },
  // The old name is used again, by a file that has nothing to do with the queue.
  { on: day(5), by: "Ines Aalto", message: "Print labels\n\nLabels were written by hand, because the printer spoke another language.", files: { "web/src/format.ts": body("Label", 40) } },
  { on: day(5, 20), by: "Ines Aalto", message: "Print larger labels", files: { "web/src/format.ts": body("Label", 90) } },
  { on: day(6), message: "Retry a job that failed (#7)\n\nA job that failed once was lost without a word, because the worker stopped at the first error.\n\nFixes #6", files: { "packages/queue/src/retry.ts": body("Retry", 80) }, own: true },
  { on: day(7), by: "Tomas Reyes", message: "Show a page while another one is built (#8)\n\nVisitors saw nothing for a second, because the page was built in front of them.", files: { "packages/page/src/show.ts": body("Show", 120) } },
  { on: day(8), message: "Release queue 2.0", files: { "packages/queue/CHANGELOG.md": "# Changelog\n\n## 2.0 - 2025-09-10\n\n- Jobs that fail are tried again, because the network is not always there.\n" }, own: true },
  { on: day(9), by: "Ines Aalto", message: "Take the web page away\n\nAll of it is built by the page builder now.", files: { "README.md": "# Shop\n\nShop sells things on the web, because the market takes a third.\n\nEach part has a folder.\n" } },
  { on: day(10), by: "Tomas Reyes", message: "Build pages twice as fast\n\nBuilding took a minute, because every page was read from the disk again.", files: { "packages/page/src/page.ts": body("Page", 260) } },
];
const OWN = PAST.flatMap(({ own }, at) => own ? [at] : []);

let home: string;
let shop: string;
let ids: string[];
const kept = { ...process.env };
beforeAll(() => {
  Object.assign(process.env, GIT_ALONE);
  home = mkdtempSync(join(tmpdir(), "keating-folder-"));
  shop = join(home, "shop");
  ids = makeRepository(shop, PAST);
  // `makeRepository` only writes, so what was taken away is a commit of its own, just before the last two.
  git(shop, ["checkout", "-q", ids[8]!]);
  git(shop, ["config", "user.name", "Ines Aalto"]);
  git(shop, ["config", "user.email", "ines@example.org"]);
  git(shop, ["checkout", "-q", "main"]);
  git(shop, ["rm", "-rq", "web"]);
  const gone = { GIT_AUTHOR_DATE: day(10, 20), GIT_COMMITTER_DATE: day(10, 20) };
  Object.assign(process.env, gone);
  git(shop, ["commit", "-q", "-m", "Remove what is left of the web page\n\nNobody opened it any more, because the new pages took its place."]);
  for (const name of Object.keys(gone)) delete process.env[name];
  git(shop, ["tag", "v1.0", ids[6]!]);
  git(shop, ["tag", "queue-v2.0", ids[9]!]);
  mkdirSync(join(shop, "scratch"));
  writeFileSync(join(shop, "scratch", "notes.ts"), body("Notes", 5));
  writeFileSync(join(shop, ".git", "info", "exclude"), "scratch\n");
});
afterAll(() => {
  for (const name of Object.keys(GIT_ALONE)) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(home, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<{ said: string; made(path: string): string }> {
  const cwd = mkdtempSync(join(home, "desk-"));
  const said: string[] = [];
  await codebaseCommand(cwd, args, { say: (line) => { said.push(line); }, progress: () => undefined, strong: (text) => text, width: 80, now: () => Date.parse("2026-01-05T10:00:00Z"), token: undefined, fetch: async (url) => { throw new Error(`The network was asked for ${url}.`); } });
  return { said: said.join("\n"), made: (path) => readFileSync(join(cwd, ".keating", "outputs", "codebases", path), "utf8") };
}
const data = async <T>(...args: string[]) => JSON.parse((await run(...args, "--json")).said) as T;
const folderOf = (name: string) => join(shop, "packages", name);
const flat = (text: string) => text.replace(/\s+/g, " ");
/** Every path of the code that a story names. */
const placesIn = ({ eras, moments, threads, direction, people, takingPart }: CodebaseStory) => [
  ...eras.flatMap(({ busiest, appeared, removed }) => [...busiest, ...appeared, ...removed]), ...moments.flatMap(({ modules, paths }) => [...modules, ...paths]), ...threads.flatMap(({ modules }) => modules),
  ...direction.parts.map(({ module }) => module), ...people.flatMap(({ areas }) => areas), ...[takingPart.guide, takingPart.conduct].flatMap((path) => path ?? []),
];

describe("the story of a folder", () => {
  test("counts what changed the folder, or a file before it was moved there, and nothing else", async () => {
    const story = await data<CodebaseStory>("story", folderOf("queue"));
    expect(validateCodebaseStory(story)).toBe(true);
    expect(story.coverage).toMatchObject({ commits: OWN.length, complete: true, from: day(1).replace(".000Z", ".000Z") });
    expect(story.pulse.all.reduce((sum, count) => sum + count, 0)).toBe(OWN.length);
    const own = new Set(OWN.map((at) => `commit:${ids[at]}`));
    expect(story.sources.filter(({ kind, id }) => kind === "commit" && !own.has(id))).toEqual([]);
    expect(story.moments.flatMap(({ change }) => change && "commit" in change && !own.has(`commit:${change.commit}`) ? [change] : [])).toEqual([]);
    // The formatter was written for the page, by somebody who never touched the queue. What bears its old name now is another file.
    expect(story.people.map(({ name, roles }) => `${name}: ${roles.includes("started")}`).sort()).toEqual(["Ines Aalto: false", "Mira Olsen: true"]);
    expect(story.moments.map(({ title }) => title)).toEqual(expect.arrayContaining(["Write prices the way people read them", "The folder appears: add a queue", "Retry a job that failed"]));
    const formatter = story.pulse.files[(await data<CodebaseIndex>("index", folderOf("queue"))).files.findIndex(({ path }) => path === "packages/queue/src/format.ts")]!;
    expect(formatter.changes.filter((_, at) => at % 2).reduce((sum, count) => sum + count, 0)).toBe(2);
  });

  test("names no part outside it: nothing there can arrive or go away", async () => {
    const [queue, page, whole] = [await data<CodebaseStory>("story", folderOf("queue")), await data<CodebaseStory>("story", folderOf("page")), await data<CodebaseStory>("story", shop)];
    for (const [story, folder] of [[queue, "packages/queue"], [page, "packages/page"]] as const) {
      expect(placesIn(story).length).toBeGreaterThan(2);
      expect(placesIn(story).filter((path) => path !== folder && !path.startsWith(`${folder}/`))).toEqual([]);
      expect(story.folder).toBe(folder);
      // That a change to the folder touched the folder is no news.
      expect(story.eras.map(({ summary }) => summary).join(" ")).not.toContain(`\`${folder}\``);
      expect(story.people.flatMap(({ areas }) => areas)).not.toContain(folder);
      expect(JSON.stringify(story.eras)).not.toMatch(/\bweb\b/i);
    }
    // The whole repository still tells it.
    expect(whole.eras.flatMap(({ removed }) => removed)).toEqual(["web"]);
    expect(whole).not.toHaveProperty("folder");
    expect(whole.coverage.commits).toBe(PAST.length + 1);
  });

  test("knows its own versions, and what it says of itself", async () => {
    const { moments, purpose, takingPart, coverage } = await data<CodebaseStory>("story", folderOf("queue"));
    expect(moments.filter(({ id }) => id.startsWith("release-")).map(({ id }) => id)).toEqual(["release-2.0"]);
    expect(purpose.map(({ text }) => text)).toEqual(["Keeps the jobs of a shop in order and runs them when nobody is waiting.", "The page was white while the shop sent its mail, because both happened in one request."]);
    // The guide at the top is about the whole, and was not read.
    expect(takingPart).toMatchObject({ guide: null, decisions: null });
    expect(coverage.gaps).toContain("Nothing in this folder says how to join in. The repository around it may, but only the folder was read.");
  });

  test("goes on to the end of the record, although the folder was left alone before that", async () => {
    const { coverage, eras, threads } = await data<CodebaseStory>("story", folderOf("queue"));
    expect(coverage.to).toBe("2025-11-20T10:00:00.000Z");
    expect(eras.at(-1)!.to).toBe("2025-11-20T10:00:00.000Z");
    expect(threads.filter(({ open }) => open)).toEqual([]);
  });

  test("is called after the folder, in the terminal and on the page", async () => {
    const { said, made } = await run("story", folderOf("queue"));
    expect(flat(said)).toStartWith(`The story of packages/queue in shop Read from ${OWN.length} commits to this folder, February 2025 to November 2025, back to the first. `);
    expect(made("shop-packages-queue/story.md")).toStartWith("# The story of `packages/queue` in `shop`\n");
  });

  test("is part of a course that is called after the folder too", async () => {
    const desk = join(home, "desk");
    const inside = (files: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(files).map(([path, text]) => [`packages/notes/${path}`, text]));
    makeRepository(desk, [
      { on: day(0), by: "Ines Aalto", message: "Start a desk", files: { "README.md": "# Desk\n\nDesk holds everything a writer needs.\n" } },
      { on: day(1), message: "Keep notes", files: inside(NOTES) },
      ...TOLD.map(([title, why], at): MadeCommit => ({ on: day(2 + at), message: `${title}\n\n${why}`, files: { [`packages/notes/src/step-${at}.ts`]: body(`Step${at}`, 60) } })),
      { on: day(11), by: "Tomas Reyes", message: "Sharpen the pencils\n\nNobody could read them, because they were blunt.", files: { "pencils.ts": body("Pencil", 90) } },
    ]);
    const { said, made } = await run("course", join(desk, "packages", "notes"));
    expect(said).toStartWith("A course in packages/notes of desk: ");
    const course = JSON.parse(made("desk-packages-notes/course.json")) as CodebaseCourse;
    expect(course.title).toBe("packages/notes in desk, from the inside");
    expect(course.units[0]!.outcome).toStartWith("say what `packages/notes` is for, ");
    expect(course.units.filter(({ kind }) => kind === "story").map(({ title }) => title)).toContain("Why `packages/notes` exists");
    // Nobody who worked elsewhere is met, and the desk itself is never the subject.
    expect(JSON.stringify(course)).not.toMatch(/Ines Aalto|Tomas Reyes|\b(?:what|how|why|started|in) desk\b(?!, from the inside)/i);
  });

  test("belongs to that folder and to nothing else", async () => {
    const [index, whole] = [await data<CodebaseIndex>("index", folderOf("queue")), await data<CodebaseIndex>("index", shop)];
    const story = await data<CodebaseStory>("story", folderOf("queue"));
    expect([isStoryOf(index, story), isStoryOf(whole, story)]).toEqual([true, false]);
    // One that was kept from before folders were told apart is about the whole.
    const { folder: _folder, ...old } = story;
    expect(isStoryOf(index, old)).toBe(false);
  });

  test("cannot be told of a folder that no commit has changed", async () => {
    const fault = await run("story", join(shop, "scratch")).then(() => "no fault", (error: Error) => error.message);
    expect(fault).toBe(`No commit has changed ${join(shop, "scratch")}, so nothing is on record of how it came to be.`);
    // A course can be had all the same, and no word of the repository around it is in it.
    expect(JSON.stringify(await data<CodebaseCourse>("course", join(shop, "scratch")))).not.toContain("Ines Aalto");
  });

  test("in a clone without older files is asked for by the folder's name", async () => {
    git(shop, ["config", "uploadpack.allowFilter", "true"]);
    git(home, ["clone", "-q", "--filter=blob:none", `file://${shop}`, "partial"]);
    const { history, subpath } = await readFolderHistory(join(home, "partial", "packages", "queue"), { now: () => Date.parse("2026-01-05T10:00:00Z") });
    expect([subpath, history.folder]).toEqual(["packages/queue", "packages/queue"]);
    // Git knows without the files themselves which commits changed the folder, and not what became of a file elsewhere.
    expect(history.commits.map(({ sha }) => sha)).toEqual(OWN.filter((at) => at > 1).map((at) => ids[at]!).reverse());
    const { coverage } = await data<CodebaseStory>("story", join(home, "partial", "packages", "queue"));
    expect(coverage).toMatchObject({ commits: OWN.length - 1, complete: true });
  });
});

test("whatever a history holds, the story of a folder stays inside it", async () => {
  const [inside, outside] = [["packages/queue/src/queue.ts", "packages/queue/src/retry.ts", "packages/queue/src/gone.ts", "packages/queue/test/queue.test.ts"], ["packages/page/src/page.ts", "web/src/a.ts", "README.md", "packages/queue2/a.ts"]];
  const { index, files } = await buildCodebaseIndex(createMemorySource({ name: "shop", sha: "d".repeat(40), subpath: "packages/queue", files: { "packages/queue/README.md": "# Queue\n\nQueue keeps the jobs of a shop, because nobody wants to wait.\n", [inside[0]!]: body("Queue", 60), [inside[1]!]: body("Retry", 40), [inside[3]!]: body("Check", 20) } }));
  const file = fc.record({ path: fc.constantFrom(...inside, ...outside), from: fc.option(fc.constantFrom(...inside, ...outside), { nil: undefined }), additions: fc.nat(400), deletions: fc.nat(400) });
  const commit = fc.record({ files: fc.option(fc.uniqueArray(file, { maxLength: 4, selector: ({ path }) => path }), { nil: undefined, freq: 6 }), author: fc.constantFrom("Mira Olsen", "Tomas Reyes", "Ines Aalto"), message: fc.constantFrom("Retry (#7)\n\nJobs were lost, because nobody tried again.", "Tidy up", "Paint it blue\n\nFixes #9"), days: fc.nat(20), isMerge: fc.boolean() });
  fc.assert(fc.property(fc.array(commit, { maxLength: 24 }), fc.boolean(), fc.boolean(), (all, complete, isListed) => {
    let time = Date.UTC(2025, 0, 1);
    const commits = all.map(({ files: changed, author, message, days, isMerge }, at) => {
      time += days * 86_400_000;
      const parents = at ? isMerge ? 2 : 1 : 0;
      return { sha: (at + 1).toString(16).padStart(40, "0"), message, author, handle: null, coAuthors: [], date: new Date(time).toISOString(), parents, ...(changed && parents < 2 ? { files: changed.map(({ path, from, ...lines }) => ({ path, ...lines, ...(from && from !== path ? { previousPath: from } : {}) })) } : {}) };
    }).reverse();
    const talk = (number: number, kind: HistoryDiscussion["kind"]): HistoryDiscussion => ({ kind, number, title: `Talk ${number}`, body: "", author: `writer-${number}`, url: `https://github.com/acme/shop/issues/${number}`, openedAt: "2025-01-01T00:00:00Z", closedAt: null, state: "open", labels: [], comments: 9, support: 9 });
    const story = buildStory(index, files, { commits, complete, ...(isListed ? { folder: "packages/queue" } : {}), discussions: [talk(7, "pull"), talk(9, "issue"), talk(11, "issue")], releases: [], sessions: [], readAt: "2027-01-01T00:00:00Z", gaps: [], keepers: ["writer-11", "writer-7"] });
    expect(validateCodebaseStory(story)).toBe(true);
    expect(isStoryOf(index, story)).toBe(true);
    expect(placesIn(story).filter((path) => path !== "packages/queue" && !path.startsWith("packages/queue/"))).toEqual([]);
    expect(story.pulse.all.reduce((sum, count) => sum + count, 0)).toBe(story.coverage.commits);
    // Nobody names number 11, so nobody is met through it.
    expect(JSON.stringify(story)).not.toContain("writer-11");
    if (!isListed && !commits.some((one) => one.files?.some(({ path, previousPath }) => inside.includes(path) || inside.includes(previousPath ?? "")))) expect(story.coverage.commits).toBe(0);
  }), { numRuns: 120 });
});

describe("the story of a folder on a forge", () => {
  const API = "https://api.github.com/repos/acme/shop";
  const SHA = "c".repeat(40);
  const NOW = Date.parse("2026-01-05T10:00:00Z");
  const UNSAID = "Nothing in this folder says how to join in. The repository around it may, but only the folder was read.";
  const own = [...OWN].reverse().filter((at) => at > 1);
  const listing = () => own.map((at) => ({ sha: ids[at], html_url: `https://github.com/acme/shop/commit/${ids[at]}`, commit: { message: PAST[at]!.message, author: { name: "Mira Olsen", date: PAST[at]!.on }, committer: { name: "Mira Olsen", date: PAST[at]!.on } }, author: { login: "mira" }, parents: [{ sha: ids[at - 1] }] }));
  const talk = (number: number, title: string, more: object = {}) => ({ number, title, body: "It happens every night, because the backup takes the connection.", html_url: `https://github.com/acme/shop/issues/${number}`, user: { login: `user-${number}` }, state: "closed", created_at: day(5), closed_at: day(6), comments: 2, labels: [], reactions: { "+1": 1 }, ...more });
  const built = () => buildCodebaseIndex(createMemorySource({ name: "shop", sha: SHA, subpath: "packages/queue", committedAt: day(10, 20), files: { "packages/queue/package.json": QUEUE, "packages/queue/src/queue.ts": body("Queue", 90), "packages/queue/src/retry.ts": body("Retry", 80) } }));

  test("asks GitHub for the commits to the folder, and tells only what one of them names", async () => {
    const { fetch, asked } = replay({}, (url) => {
      if (url.startsWith(`${API}/commits?`)) return { json: listing() };
      if (url.includes("is%3Apr%20is%3Amerged")) return { json: { items: [talk(7, "Retry a job that failed", { pull_request: { merged_at: day(6) } }), talk(8, "Show a page", { pull_request: { merged_at: day(7) } })] } };
      if (url.startsWith(`${API}/issues?`)) return { json: [talk(6, "Jobs are lost at night"), talk(9, "The page is blue", { state: "open", closed_at: null, comments: 40 })] };
      return { status: 404, text: "" };
    });
    const { index, files } = await built();
    const repo = { ...index.repo, kind: "github" as const, owner: "acme" };
    const history = await createHistoryReader(repo, { fetch, now: () => NOW })!.read();
    expect(asked[0]).toBe(`${API}/commits?per_page=100&sha=${SHA}&path=packages%2Fqueue`);
    // A comparison and GitHub's count are of the whole repository.
    expect(asked.filter((url) => /\/compare\/|\/stats\//.test(url))).toEqual([]);
    const story = buildStory({ ...index, repo }, files, history);
    expect(validateCodebaseStory(story)).toBe(true);
    expect(story.coverage).toMatchObject({ commits: own.length, complete: true, pulls: 1, issues: 1 });
    expect(story.sources.flatMap(({ kind, id }) => kind === "pull" || kind === "issue" ? [id] : []).sort()).toEqual(["issue:6", "pull:7"]);
    expect(story.people.map(({ name }) => name)).not.toContain("user-9");
    expect(story.coverage.gaps).toEqual([
      "GitHub lists what changed this folder under the name it has now. What its files went through before they were moved here is missing.",
      "Which files each commit changed was not read, so the story cannot say where in the code the work went.",
      "Of the issues and pull requests, only those are told that a commit to this folder names.",
      UNSAID,
    ]);
  });

  test("says so when the forge does not tell which files a commit changed", async () => {
    const { index, files } = await built();
    const history: RepositoryHistory = {
      commits: PAST.map(({ on, message, by = "Mira Olsen" }, at) => ({ sha: ids[at]!, message, author: by, handle: null, coAuthors: [], date: on, parents: at ? 1 : 0 })).reverse(),
      complete: true, discussions: [], releases: [], sessions: [], readAt: new Date(NOW).toISOString(), gaps: [],
    };
    const { coverage, people, moments, purpose } = buildStory(index, files, history);
    expect(coverage).toMatchObject({ commits: 0, complete: false, from: null, gaps: ["No commit says here which files it changed, so nobody can tell which of them changed this folder.", UNSAID] });
    expect([people, moments]).toEqual([[], []]);
    expect(purpose).toHaveLength(1);
    // Of those that say it, the folder has its share.
    const some = history.commits.map((commit, at) => at < 6 ? { ...commit, files: at === 2 || at === 4 ? [{ path: "packages/queue/src/retry.ts", additions: 80, deletions: 0 }] : [{ path: "packages/page/src/show.ts", additions: 9, deletions: 0 }] } : commit);
    const partly = buildStory(index, files, { ...history, commits: some });
    expect(partly.coverage).toMatchObject({ commits: 2, complete: false, gaps: [`Which files were changed is known for 6 of ${PAST.length} commits. The others are left out, because nobody can tell whether they changed this folder.`, UNSAID] });
  });

  test("on Tangled uses the patches where they reach back to the first commit, and asks by path where they do not", async () => {
    const KEPT = recorded("tangled-reviewer");
    const first = Object.keys(KEPT).find((url) => url.includes("org.tangled.temp.git.listCommits"))!;
    const [id, sha] = [new URL(first).searchParams.get("repo")!, /[0-9a-f]{40}/.exec(first)![0]];
    const read = async (subpath: string, isBroken: boolean) => {
      const { fetch, asked } = replay({ ...KEPT }, (url): Reply => /[?&]path=/.test(url) ? { json: { commits: ((KEPT[first] as Reply).json as { commits: unknown[] }).commits.slice(0, 3) } } : { status: 404, text: "" });
      const reader = createHistoryReader({ kind: "tangled", owner: "permadeath.com", name: "reviewer", id, sha, subpath }, { fetch: (url, init) => isBroken && url.includes("formatPatch") ? Promise.resolve(new Response("", { status: 404 })) : fetch(url, init), now: () => NOW })!;
      return { history: await reader.read(), byPath: asked.filter((url) => /[?&]path=/.test(url)) };
    };
    const whole = await read("src", false);
    expect(whole.byPath).toEqual([]);
    expect(whole.history).not.toHaveProperty("folder");
    const asked = await read("src", true);
    expect(asked.byPath).toHaveLength(1);
    expect(asked.history).toMatchObject({ folder: "src", complete: true });
    expect(asked.history.commits).toHaveLength(3);
    expect((await read("", true)).byPath).toEqual([]);
  });
});
