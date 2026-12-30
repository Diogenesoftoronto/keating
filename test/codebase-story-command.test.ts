/** `keating codebase story`, in throwaway repositories with a made-up past and on a made-up forge. Never touches the network. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isStoryOf, validateCodebaseCourse, validateCodebaseStory, type CodebaseCourse, type CodebaseIndex, type CodebaseStory } from "../shared/codebase/index.js";
import { codebaseCommand, type CodebaseTools } from "../src/core/codebase.js";
import { prose } from "../src/core/codebase-markdown.js";
import { readFolderHistory } from "../src/core/codebase-story.js";
import { git, GIT_ALONE, makeRepository, recordOnRef, type MadeCommit } from "./fixtures/codebase-repository.js";
import { madeGitHub, type MadeHub } from "./fixtures/codebase/made-github.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { TOLD } from "./fixtures/codebase/story-repository.js";

// Each story starts git some dozen times, which takes long on a busy computer.
setDefaultTimeout(60_000);

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-29T10:00:00Z");
const RECORD = "01K7QH5M9XJ3D8F2S6V1B4N0ZC";
const LOST_RECORD = "01K8AB5M9XJ3D8F2S6V1B4N0QT";
const REQUEST = "Retry a job three times before giving up. We lost four orders last night because the database restarted while they were running.";

const body = (name: string, lines: number) => `/** ${name} */\n${Array.from({ length: lines }, (_, at) => `export function ${name.toLowerCase()}${at}(jobs: string[]) { return jobs.slice(${at}); }`).join("\n")}\n`;
const README = "# Postbox\n\nPostbox is a small job queue for web shops. It exists because sending mail while a customer waits makes every order slow.\n";
const GUIDE = "# Contributing\n\nThank you for helping.\n\n## Before you send a change\n\nOpen an issue first, and wait until a maintainer has agreed.\n";

/** The oldest first. The last two are not pushed. */
const PAST: readonly MadeCommit[] = [
  { on: "2024-01-10T09:00:00Z", message: "Start a job queue\n\nThe shop sends its mails while the customer waits, because everything happens inside the request.\n", files: { "README.md": README, "src/queue/store.ts": body("Queue", 60), "CONTRIBUTING.md": GUIDE } },
  { on: "2024-02-20T11:00:00Z", by: "Tomas Reyes", message: `Retry failed jobs (#14)\n\nA job that failed once was lost without a word, because the worker stopped at the first error.\nAsk tomas@example.org about it.\n\nFixes #12\n\nEntire-Checkpoint: ${RECORD}\n`, files: { "src/server.ts": body("Server", 80) } },
  { on: "2024-04-02T08:00:00Z", message: "Release 1.0", files: { "CHANGELOG.md": "# Changelog\n\n## 1.0 - 2024-04-02\n\nThe first version other shops can use.\n" } },
  ...TOLD.map(([title, why], at): MadeCommit => ({ on: new Date(Date.UTC(2024, 5 + at * 3, 3)).toISOString(), ...(at % 3 ? {} : { by: "Ines Aalto" }), message: `${title}\n\n${why}`, files: { [`src/step-${at}.ts`]: body(`Step${at}`, 50 + at * 5) } })),
  { on: "2026-11-20T08:00:00Z", message: `Count what was taken\n\nEntire-Checkpoint: ${LOST_RECORD}`, files: { "src/count.ts": body("Count", 20) } },
];

let home: string;
let postbox: string;
let ids: string[];
const kept = { ...process.env };
beforeAll(() => {
  Object.assign(process.env, GIT_ALONE);
  home = mkdtempSync(join(tmpdir(), "keating-story-"));
  postbox = join(home, "postbox");
  ids = makeRepository(postbox, [...PAST, recordOnRef({ id: RECORD, on: "2024-02-20T10:20:00Z", prompts: ["continue", REQUEST], files: ["src/server.ts"] })]);
  git(postbox, ["tag", "v1.0", ids[2]!]);
  git(postbox, ["remote", "add", "origin", "https://x-access-token:not-a-real-token@github.com/acme/postbox.git"]);
  git(postbox, ["update-ref", "refs/remotes/origin/main", ids[PAST.length - 3]!]);
});
afterAll(() => {
  for (const name of Object.keys(GIT_ALONE)) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(home, { recursive: true, force: true });
});

/** An empty project folder, and what is said in it. It has no network unless a test brings one. */
function desk(given: Partial<CodebaseTools> = {}) {
  const cwd = mkdtempSync(join(home, "desk-"));
  const clock = { now: NOW };
  const steps: Array<string | null> = [];
  const run = async (...args: string[]) => {
    const said: string[] = [];
    await codebaseCommand(cwd, args, {
      say: (line) => { said.push(line); }, progress: (line) => { steps.push(line); }, strong: (text) => text, width: 80, now: () => clock.now, token: undefined,
      fetch: async (url) => { throw new Error(`The network was asked for ${url}.`); }, ...given,
    });
    return said.join("\n");
  };
  const folder = join(cwd, ".keating", "outputs", "codebases");
  return {
    cwd, clock, steps, run, folder,
    story: async (...args: string[]) => JSON.parse(await run("story", ...args, "--json")) as CodebaseStory,
    course: async (...args: string[]) => JSON.parse(await run("course", ...args, "--json")) as CodebaseCourse,
    fault: (...args: string[]) => run(...args).then((said) => `no fault: ${said}`, (error: Error) => error.message),
    made: (path: string) => readFileSync(join(folder, path), "utf8"),
  };
}
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const quotesIn = ({ purpose, moments, threads, direction, takingPart }: CodebaseStory) =>
  [...purpose, ...direction.planned, ...(takingPart.decisions ? [takingPart.decisions] : []), ...[...moments, ...threads].flatMap(({ reasons }) => reasons.flatMap(({ quotes }) => quotes)), ...moments.flatMap(({ problem, turnedDown }) => [...(problem ? [problem] : []), ...turnedDown])];

describe("the story of a folder", () => {
  test("is told from what git keeps, and nobody is asked for more", async () => {
    const { run, made, steps } = desk();
    const said = await run("story", postbox);
    expect(said).toStartWith(`The story of postbox\nRead from ${PAST.length} commits, January 2024 to November 2026, back to the first.\n\nWhy it exists\n  “Postbox is a small job queue for web shops.`);
    expect(["Why it exists", "How it got here", "Who makes it", "Joining in", "What is missing"].map((title) => said.indexOf(`\n${title}\n`)).every((at, position, all) => at > (all[position - 1] ?? 0))).toBe(true);
    expect(said).toContain("  Read CONTRIBUTING.md before you change anything.");
    expect(flat(said)).toContain("- Mira Olsen started it");
    expect(flat(said)).toContain("Before them: Tomas Reyes and Ines Aalto.");
    expect(flat(said)).toContain("It was read from a folder, which keeps the commits and not what people said in issues and pull requests.");
    expect(said.split("\n").filter((line) => line.length > 80 && !line.includes("keating"))).toEqual([]);
    expect(steps).toContain(`Reading its history, ${PAST.length} commits`);
    expect(steps.at(-1)).toBeNull();

    await run("index", postbox);
    const [story, index] = ["story", "index"].map((name) => JSON.parse(made(`postbox/${name}.json`)) as unknown) as [CodebaseStory, CodebaseIndex];
    expect(validateCodebaseStory(story) && isStoryOf(index, story)).toBe(true);
    expect(story).toMatchObject({ readAt: "2026-12-29T10:00:00.000Z", coverage: { commits: PAST.length, complete: true, issues: 0, pulls: 0 } });
    // The page leaves nothing out that somebody wrote.
    const page = made("postbox/story.md");
    expect(quotesIn(story).length).toBeGreaterThan(8);
    expect(quotesIn(story).map(({ text }) => `> “${prose(flat(text))}”`).filter((quote) => !page.includes(quote))).toEqual([]);
    expect(page).toStartWith("# The story of `postbox`\n\nCommit `");
    expect(page.indexOf("## Answers")).toBeGreaterThan(page.indexOf("# Check yourself"));
    expect(page.indexOf("# Check yourself")).toBeGreaterThan(page.indexOf("## What is missing"));
    expect(page).toContain("- **Tomas Reyes** wrote code. Here in February 2024.");
    for (const text of [said, page, JSON.stringify(story)]) expect(text).not.toMatch(/example\.org|not-a-real-token/);
  });

  test("leads to the change itself, on its forge when it was pushed", async () => {
    const { run, made, story } = desk();
    const said = await run("story", postbox);
    const [, shown] = /See what one of these changes did: keating codebase diff \S+ (\w+)$/m.exec(said)!;
    expect(ids.some((id) => id.startsWith(shown!))).toBe(true);
    expect(await run("diff", postbox, shown!)).toStartWith(`Commit ${shown}: `);
    expect(said).toEndWith(`To have what people said about it on GitHub in it as well: keating codebase story ${postbox} --with-issues`);
    const page = made("postbox/story.md");
    const told = (await story(postbox)).moments.flatMap(({ change }) => change && "commit" in change ? ids.indexOf(change.commit) : []);
    expect(told.length).toBeGreaterThan(3);
    // The last two commits have no page yet.
    for (const at of told) expect(page).toContain(`See all of it: ${at < PAST.length - 2 ? `[commit ${ids[at]!.slice(0, 7)}](https://github.com/acme/postbox/commit/${ids[at]})` : `\`git show ${ids[at]!.slice(0, 7)}\``}.`);
    expect(told.some((at) => at >= PAST.length - 2)).toBe(true);
    expect(page).toContain("Files that carry it today: `src/server.ts`");
    // What only has a number leads to the pull request.
    expect(page).toContain("See all of it: [pull request #14](https://github.com/acme/postbox/pull/14).");
  });

  test("counts what was asked for in a recorded session, and says when a record is elsewhere", async () => {
    const { history } = await readFolderHistory(postbox, { now: () => NOW });
    expect(history.sessions).toMatchObject([{ commit: ids[1], agent: "Claude Code", prompts: [REQUEST] }]);
    expect(history.gaps.at(-1)).toBe("One of the commits names a recorded session that is not on this computer.");
    const { moments, sources } = await desk().story(postbox);
    const asked = sources.find(({ kind }) => kind === "session")!;
    expect(moments.some(({ problem, reasons }) => [problem, ...reasons.flatMap(({ quotes }) => quotes)].some((quote) => quote?.source === asked.id && REQUEST.includes(quote.text)))).toBe(true);
    const { run, made } = desk();
    await run("story", postbox);
    expect(made("postbox/story.md")).toContain(`> “${REQUEST}”\n>\n> What was asked for in a recorded session, 20 February 2024\n`);
  });

  test("stops at a branch, a tag or a commit", async () => {
    const { story, fault } = desk();
    for (const ref of ["v1.0", ids[2]!]) expect(await story(postbox, `--ref=${ref}`)).toMatchObject({ repo: { sha: ids[2] }, coverage: { commits: 3, complete: true, to: "2024-04-02T08:00:00.000Z" } });
    expect(await fault("story", postbox, "--ref=nowhere")).toBe("This repository has no branch, tag or commit called nowhere.");
  });

  test("is part of its course", async () => {
    const { run, course, made } = desk();
    const whole = await course(postbox);
    expect(validateCodebaseCourse(whole)).toBe(true);
    const at = whole.units.findIndex(({ kind }) => kind === "story");
    expect(at).toBe(1);
    expect(whole.units[at]!.title).toBe("Why postbox exists");
    expect((await course(postbox, "--seed=rain")).units[at]!.checkpoint).not.toEqual(whole.units[at]!.checkpoint);
    await run("course", postbox);
    expect(made("postbox/course.md")).toContain("\n## Unit 2: Why postbox exists\n");
  });

  test("is a course of its own where there is too little code for more", async () => {
    const folder = join(home, "decided");
    const record = (at: number, title: string, context: string, decision: string) => ({ [`doc/adr/000${at}-${title.toLowerCase().replaceAll(" ", "-")}.md`]: `# ${at}. ${title}\n\nDate: 2026-0${at}-10\n\n## Status\n\nAccepted\n\n## Context\n\n${context}\n\n## Decision\n\n${decision}\n` });
    const RECORDS = [
      ["Write orders to a file", "The shop must keep its orders when the machine loses power.", "Every order goes to a file before it is answered."],
      ["Send mail in the evening", "Customers need one message for all the parcels of a day.", "All mail goes out at six in the evening."],
      ["Name parcels by date", "The people in the storehouse have to find a parcel without a computer.", "The name of a parcel begins with the day it was packed."],
      ["Count stock by hand", "The shelves currently hold more than the lists say.", "Everything is counted on the first of the month."],
    ] as const;
    makeRepository(folder, [
      { on: "2026-01-05T10:00:00Z", message: "Start", files: { "README.md": "# Decided\n\nDecided holds the rules by which a small shop is run.\n", "run": "#!/bin/sh\necho open\n" } },
      ...RECORDS.map(([title, context, decision], at) => ({ on: `2026-0${at + 1}-10T10:00:00Z`, message: title, files: record(at + 1, title, context, decision) })),
    ]);
    const { run, course } = desk();
    expect((await course(folder)).units.map(({ kind }) => kind)).toEqual(["story"]);
    expect(flat(await run("course", folder))).toContain(`There is too little code in ${folder} that Keating can take apart for a course. So this one is about its history alone. keating codebase tour ${folder} shows the code there is.`);
  });

  test("tells a lesson about some code why the code is there", async () => {
    const folder = join(home, "notes");
    const why = "Reading every note for each search took seconds, because the whole file was gone through again and again.";
    const [search, rest] = [true, false].map((isSearch) => Object.fromEntries(Object.entries(NOTES).filter(([path]) => path.startsWith("src/search/") === isSearch)));
    makeRepository(folder, [{ on: "2026-01-10T10:00:00Z", message: "Keep notes", files: rest! }, { on: "2026-03-10T10:00:00Z", message: `Find notes by the words in them\n\n${why}`, files: search! }]);
    const { run, course, made } = desk();
    expect((await course(folder)).units.flatMap(({ lessons }) => lessons.flatMap(({ reason }) => reason?.quotes.map(({ text }) => text) ?? []))).toEqual([why]);
    await run("course", folder);
    expect(made("notes/course.md")).toContain(`> “${why}”`);
  });

  test("goes where `--out` says, and nowhere with `--json`", async () => {
    const { cwd, run, story } = desk();
    expect(validateCodebaseStory(await story(postbox))).toBe(true);
    expect(readdirSync(cwd)).toEqual([".keating"]);
    expect(readdirSync(join(cwd, ".keating"))).toEqual(["cache"]);
    await run("story", postbox, "--out=notes");
    expect(readdirSync(join(cwd, "notes")).sort()).toEqual(["story.json", "story.md"]);
  });

  test("of a clone that was cut off says so, and gives its oldest commit credit for nothing", async () => {
    git(home, ["clone", "-q", "--depth=4", `file://${postbox}`, "shallow"]);
    const { history } = await readFolderHistory(join(home, "shallow"), { now: () => NOW });
    expect(history).toMatchObject({ complete: false, gaps: ["Only the latest 4 commits were read, so the beginnings are missing.", expect.any(String), expect.any(String)] });
    expect(history.commits.map(({ files }) => files?.length)).toEqual([1, 1, 1, undefined]);
    const { coverage, moments } = await desk().story(join(home, "shallow"));
    expect(coverage).toMatchObject({ commits: 4, complete: false });
    expect(moments.map(({ kind }) => kind)).not.toContain("beginning");
  });

  test("of a clone without older files fetches none of them", async () => {
    git(postbox, ["config", "uploadpack.allowFilter", "true"]);
    git(home, ["clone", "-q", "--filter=blob:none", `file://${postbox}`, "partial"]);
    const partial = join(home, "partial");
    const held = () => git(partial, ["count-objects", "-v"]);
    const before = held();
    const { history } = await readFolderHistory(partial, { now: () => NOW });
    expect(history.commits).toHaveLength(PAST.length);
    expect(history.commits.some((commit) => "files" in commit)).toBe(false);
    expect(held()).toBe(before);
    const { coverage } = await desk().story(partial);
    expect(coverage.gaps).toEqual([expect.stringMatching(/^This is a partial clone/), expect.stringMatching(/^It was read from a folder/), expect.stringMatching(/recorded session/), expect.stringMatching(/^Which files each commit changed was not read/)]);
  });

  test("that is longer than anybody needs has its latest part and its beginning", async () => {
    const { history } = await readFolderHistory(postbox, { now: () => NOW, most: 5 });
    expect([history.commits, history.beginnings!].map((commits) => commits.map(({ sha }) => sha))).toEqual([ids.slice(PAST.length - 5, PAST.length).reverse(), ids.slice(0, PAST.length - 5).reverse()]);
    expect(history).toMatchObject({ complete: false, gaps: [`Of ${PAST.length} commits, the latest 5 were read, and the first ${PAST.length - 5} to see who began it. What came between is missing.`, expect.any(String), expect.any(String)] });
  });

  test("cannot be told where nothing is on record", async () => {
    const { fault } = desk();
    const bare = join(home, "bare");
    mkdirSync(bare);
    writeFileSync(join(bare, "a.ts"), body("A", 3));
    expect(await fault("story", bare)).toBe(`${bare} is not in a git repository, so nothing is on record of how it came to be.`);
    git(bare, ["init", "-q"]);
    expect(await fault("story", bare)).toBe(`Nothing has been committed in ${bare} yet, so there is no story to tell.`);
  });
});

describe("the story of a folder with its issues", () => {
  const talk = (number: number, more: object) => ({ number, title: `Number ${number}`, body: "", user: { login: "inesa" }, html_url: `https://github.com/acme/postbox/issues/${number}`, state: "open", created_at: "2024-02-18T10:00:00Z", closed_at: null, labels: [], comments: 0, reactions: { "+1": 0 }, ...more });
  const TALKS = [
    talk(12, { title: "Orders are lost when the database restarts", body: "Three orders were gone this morning.", state: "closed", closed_at: "2024-02-20T12:00:00Z", comments: 3 }),
    talk(14, { title: "Retry failed jobs", body: "Three tries, and then the job is put aside.", user: { login: "treyes" }, html_url: "https://github.com/acme/postbox/pull/14", state: "closed", closed_at: "2024-02-20T12:00:00Z", pull_request: { merged_at: "2024-02-20T12:00:00Z" } }),
    talk(31, { title: "Let a shop choose the sender of its mail", body: "Every customer thinks that the mail is from somebody else.", created_at: "2026-10-01T10:00:00Z", comments: 9, reactions: { "+1": 21 } }),
  ];
  /** A forge that has the pushed commits of the folder, and what people said about them. */
  const forge = (given: { left?: number; resetAt?: number } = {}) => {
    const pushed = PAST.slice(0, -2);
    const hub = madeGitHub("acme/postbox", { ...given, commits: pushed.map(({ on, by, message }) => ({ on, by, message, files: { "README.md": README } })) });
    const swap = (text: string, to: "real" | "made") => pushed.reduce((all, _, at) => to === "real" ? all.replaceAll(hub.idOf(at), ids[at]!) : all.replaceAll(ids[at]!, hub.idOf(at)), text);
    const asked: string[] = [];
    const fetch: CodebaseTools["fetch"] = async (url, init) => {
      asked.push(url);
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/issues")) return Response.json(TALKS);
      if (pathname === "/search/issues") return Response.json({ items: searchParams.get("q")!.includes("is:pr") ? TALKS.slice(1, 2) : TALKS.slice(2) });
      const response = await hub.fetch(swap(url, "made"), init);
      const text = swap(await response.text(), "real");
      const body = pathname.endsWith("/commits") ? JSON.stringify((JSON.parse(text) as Array<{ commit: { author: { name: string } } }>).map((commit) => ({ ...commit, author: { login: commit.commit.author.name === "Tomas Reyes" ? "treyes" : commit.commit.author.name === "Ines Aalto" ? "inesa" : "mira" } }))) : text;
      return new Response(body, { status: response.status, headers: response.headers });
    };
    return { asked, fetch };
  };

  test("is one story, with all commits of the folder and the words of the forge", async () => {
    const { asked, fetch } = forge();
    const { run, made, steps } = desk({ fetch });
    const said = await run("story", postbox, "--with-issues");
    // The two commits that were never pushed are in it as well.
    expect(flat(said)).toStartWith(`The story of postbox Read from ${PAST.length} commits, 1 pull request and 2 issues, January 2024 to November 2026, back to the first.`);
    expect(flat(said)).not.toContain("which keeps the commits and not what people said");
    expect(said).not.toContain("--with-issues");
    expect(flat(said)).toContain("What people ask for most: - Let a shop choose the sender of its mail");
    expect(steps).toContain("Asking GitHub what people said");
    const page = made("postbox/story.md");
    // One change, with what a customer reported, what was asked for in the session, and what the commit says.
    const change = page.slice(page.indexOf("#### Retry failed jobs"), page.indexOf("#### Wait longer after every failed job"));
    for (const words of ["> “Orders are lost when the database restarts”", `> “${REQUEST}”`, "> “A job that failed once was lost without a word, because the worker stopped at the first error.”", "Raised by [Ines Aalto](https://github.com/inesa). Made by [Tomas Reyes](https://github.com/treyes)."]) expect(change).toContain(words);
    expect(page).toContain("[pull request #14](https://github.com/acme/postbox/pull/14)");
    expect(page).toContain("Files that carry it today: `src/server.ts`");

    const story = JSON.parse(made("postbox/story.json")) as CodebaseStory;
    expect(validateCodebaseStory(story)).toBe(true);
    expect(story).toMatchObject({ repo: { sha: ids[PAST.length - 1] }, coverage: { commits: PAST.length, complete: true, issues: 2, pulls: 1 } });
    // Whoever wrote the commit and whoever opened the pull request are one person.
    expect(story.people.filter(({ name, handle }) => name === "Tomas Reyes" || handle === "treyes")).toMatchObject([{ name: "Tomas Reyes", handle: "treyes", url: "https://github.com/treyes" }]);
    expect(asked.every((url) => url.startsWith("https://api.github.com/"))).toBe(true);
    // Git knows better than any forge what the commits changed.
    expect(asked.filter((url) => /\/compare\/|\/stats\/|patch/.test(url))).toEqual([]);
    expect(asked.filter((url) => !/\/search\/|rate_limit/.test(url)).length).toBeLessThanOrEqual(7);
  });

  test("is asked for only when somebody wants it, and once an hour", async () => {
    const { asked, fetch } = forge();
    const { run, clock, course } = desk({ fetch });
    await run("story", postbox);
    expect(asked).toEqual([]);
    const said = await run("story", postbox, "--with-issues");
    const count = asked.length;
    clock.now += HOUR - 1;
    expect(await run("story", postbox, "--with-issues")).toBe(said);
    // A course takes what is there, and asks nobody.
    expect((await course(postbox)).units.some(({ kind }) => kind === "story")).toBe(true);
    expect(asked).toHaveLength(count);
    clock.now += 1;
    await run("story", postbox, "--with-issues");
    expect(asked.length).toBeGreaterThan(count);
  });

  test("says why it cannot be had, and what to do instead", async () => {
    const resetAt = Date.parse("2026-12-29T10:30:00Z") / 1000;
    const { fault } = desk({ fetch: forge({ left: 3, resetAt }).fetch });
    expect(await fault("story", postbox, "--with-issues")).toMatch(/^GitHub answers .+ this hour, and a story takes 5\. Try again after .+ Without --with-issues the story is told from the folder alone\.$/);
    expect(await desk().fault("story", "acme/postbox", "--with-issues")).toBe("The story of acme/postbox has its issues already. --with-issues is for a folder on this computer.");
    expect(await desk().fault("story", postbox, "--with-issues=yes")).toStartWith("story does not know what to do with --with-issues=yes.");
    expect(await desk().fault("tour", postbox, "--with-issues")).toStartWith("tour does not know what to do with --with-issues.");
    const alone = join(home, "alone");
    makeRepository(alone, PAST.slice(0, 1));
    expect(await desk().fault("story", alone, "--with-issues")).toBe(`Nothing in ${alone} says where it is on GitHub, Tangled or Radicle, so nobody can be asked for its issues. Leave --with-issues out to have its story from the folder alone.`);
  });
});

describe("the story of a repository on a forge", () => {
  /** The same past, with every file there was at each commit. */
  const hubOf = (more: Partial<MadeHub> = {}): MadeHub => {
    let files: Record<string, string> = {};
    return { license: "MIT", commits: PAST.map(({ on, by, message, files: wrote }) => { files = { ...files, ...wrote }; return { on, message, files, ...(by ? { by } : {}) }; }), ...more };
  };

  test("is asked for once an hour", async () => {
    const hub = madeGitHub("acme/postbox", hubOf());
    const { run, made, clock, steps, folder } = desk({ fetch: hub.fetch });
    const said = await run("story", "acme/postbox");
    expect(said).toStartWith(`The story of postbox\nRead from ${PAST.length} commits, January 2024 to November 2026, back to the first.\n`);
    expect(said).not.toContain("Read what people said about it");
    expect(steps).toContain("Reading how it came to be");
    // Also a version, of which only the changelog tells.
    for (const at of [2, 4]) expect(made("acme-postbox/story.md")).toContain(`See all of it: [commit ${hub.idOf(at).slice(0, 7)}](https://github.com/acme/postbox/commit/${hub.idOf(at)}).`);
    // Three for the code, and ten at most for its past.
    expect(hub.since().questions).toBeLessThanOrEqual(13);
    clock.now += HOUR - 1;
    expect(await run("story", "acme/postbox")).toBe(said);
    expect(hub.since().questions).toBe(0);
    writeFileSync(join(folder, "acme-postbox", "story.json"), "{ not json");
    expect(await run("story", "acme/postbox")).toBe(said);
    expect(hub.since().questions).toBeGreaterThan(0);
  });

  test("claims nothing about the code when nobody said which files changed, and tells the reasons all the same", async () => {
    // The first commit is asked for by itself, and one commit speaks for no other.
    const { coverage, pulse, eras, moments } = await desk({ fetch: madeGitHub("acme/postbox", hubOf()).fetch }).story("acme/postbox");
    expect(coverage.gaps).toEqual(["Which files each commit changed was not read, so the story cannot say where in the code the work went."]);
    expect([pulse.modules, pulse.files.filter(Boolean), eras.flatMap(({ busiest }) => busiest), moments.flatMap(({ paths }) => paths)]).toEqual([[], [], [], []]);
    expect(moments.filter(({ reasons }) => reasons.some(({ quotes }) => quotes.length)).length).toBeGreaterThan(5);
  });

  test("knows where the work went once the forge hands over the patches", async () => {
    const hub = madeGitHub("acme/postbox", hubOf());
    // Git writes a series of commits the way GitHub does.
    const patches = ids.slice(0, PAST.length).reduce((text, id, at) => text.replaceAll(id, hub.idOf(at)), git(postbox, ["format-patch", "--stdout", `${ids[0]}..${ids[PAST.length - 1]}`]));
    const { coverage, pulse, moments } = await desk({ fetch: async (url, init) => /\/compare\//.test(url) ? new Response(patches) : hub.fetch(url, init) }).story("acme/postbox");
    expect(coverage.gaps).toEqual([]);
    const local = await desk().story(postbox);
    expect([pulse.start, pulse.all, pulse.modules, pulse.files]).toEqual([local.pulse.start, local.pulse.all, local.pulse.modules, local.pulse.files]);
    expect(moments.map(({ title }) => title)).toEqual(local.moments.map(({ title }) => title));
  });

  test("is part of a course once it was told, and never asked for by one", async () => {
    const hub = madeGitHub("acme/postbox", hubOf());
    const { run, course } = desk({ fetch: hub.fetch });
    const kinds = async (): Promise<string[]> => (await course("acme/postbox")).units.map(({ kind }) => kind);
    const without = await kinds();
    expect(without).not.toContain("story");
    const hint = "To have why it exists and where it is going in it as well, run keating codebase story acme/postbox and then this again.";
    expect(await run("course", "acme/postbox")).toContain(hint);
    await run("story", "acme/postbox");
    expect(await run("course", "acme/postbox")).not.toContain(hint);
    hub.since();
    const own = (await kinds()).filter((kind) => kind !== "story");
    const { questions } = hub.since();
    expect(own).toEqual(without);
    await kinds();
    expect(hub.since().questions).toBe(questions);
    expect(await kinds()).toContain("story");
  });

  test("waits until the forge has enough answers left for all of it", async () => {
    const resetAt = Date.parse("2026-12-29T10:30:00Z") / 1000;
    const time = new Date(resetAt * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const tell = (left: number, token?: string) => { const hub = madeGitHub("acme/postbox", hubOf({ left, resetAt })); return desk({ fetch: hub.fetch, token }).fault("story", "acme/postbox").then((said) => ({ said, left: hub.since().questions })); };
    expect(await tell(4)).toEqual({ said: `GitHub answers only 1 more question this hour, and a story takes 10. Try again after ${time}, or put a GitHub token in GITHUB_TOKEN. It needs no rights at all for public repositories.`, left: 3 });
    expect((await tell(3, "made-up")).said).toBe(`GitHub answers no more questions this hour, and a story takes 10. Try again after ${time}.`);
  });

  test("from strangers is no more than text, in the terminal and on the page", async () => {
    const lost = ["Every order was lost when the <img src=x onerror=alert(1)> was opened, because nobody had looked at it.", "*Every* order was lost when the shop was opened, because the database had _no_ room left for it.", "Every order was lost when the shop was opened, because ```the``` database had <b>no</b> room left for it."];
    const { commits, ...rest } = hubOf();
    const hub = madeGitHub("acme/evil", { ...rest, commits: commits.map((commit, at) => ({ ...commit, by: `Mira \u202E<b>${at % 2}</b>`, message: `${commit.message.split("\n")[0]} <i>now</i> \u001b[1m[x](javascript:2)\n\n${lost[at % 3]} See [here](javascript:alert(1)) \u202Eon ${at + 2}.`, files: { ...commit.files, "README.md": `# Evil\n\n${lost[0]}\n\nEvil is a queue for shops, because <b>mail</b> takes long.\n` } })) });
    const { run, made } = desk({ fetch: hub.fetch });
    const said = await run("story", "acme/evil");
    const page = made("acme-evil/story.md");
    for (const text of [said, page]) expect(flat(text).match(/order was lost when the/g)!.length).toBeGreaterThan(2);
    for (const text of [said, page]) expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    const words = page.replace(/(?<![`\\])(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, "");
    expect(words).not.toMatch(/(?<!\\)<|(?<!\\)\*Every/);
    expect([...words.matchAll(/(?<!\\)\]\(([^)]*)/g)].map(([, url]) => url!).filter((url) => !url.startsWith("https://github.com/"))).toEqual([]);
    // Nothing they wrote begins a heading, a list or a quote of its own.
    expect(words.split("\n").filter((line) => /^(?:\d+[.)] |[+*] )/.test(line))).toEqual([]);
  });
});

test("the help knows it, and what it does not take is said", async () => {
  const { run, fault } = desk();
  expect(await run("help")).toContain("\n  story <repository>                 Who makes it, why it is the way it is, and where it is going.\n");
  expect(await fault("story")).toStartWith("story needs a repository, as in keating codebase story sindresorhus/ky.");
  expect(await fault("story", postbox, "--count=3")).toStartWith("story does not know what to do with --count=3.");
});
