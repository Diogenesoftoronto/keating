/** `keating codebase why`, in throwaway repositories with a made-up past. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkpointPlaces, readSessions } from "../shared/codebase/index.js";
import { openRecords, openRepository } from "../src/core/codebase-git.js";
import { codebaseWhyCommand, whyHere, type WhyAnswer } from "../src/core/codebase-why.js";
import { git, GIT_ALONE, makeRepository, recordOnBranch, recordOnRef } from "./fixtures/codebase-repository.js";

const OLD_RECORD = "a3b2c4d5e6f7";
const NEW_RECORD = "01K7QH5M9XJ3D8F2S6V1B4N0ZC";
const LOST_RECORD = "01K8AB5M9XJ3D8F2S6V1B4N0QT";
const REQUEST = "Retry a job three times before giving up. We lost four orders last night because the database restarted while they were running.";
const URGENT = "Let urgent jobs go first, because a mail with a new password cannot wait behind the newsletter.";

const start = "export class Queue {\n  add(job) {\n    this.jobs.push(job);\n  }\n  next() {\n    return this.jobs.shift();\n  }\n}\n";
const retried = start.replace("  next() {", "  fail(job) {\n    if (job.tries < 3) this.add(job);\n  }\n  next() {");
const urgent = retried.replace("    this.jobs.push(job);", "    if (job.urgent) this.jobs.unshift(job);\n    else this.jobs.push(job);");
const tidy = urgent.replaceAll("  ", "    ").replace("export class Queue {", "export class Queue\n{");
const counted = tidy.replace("return this.jobs.shift();", "this.taken += 1;\n        return this.jobs.shift();");

let home: string;
let queue: string;
let ids: string[];
const kept = { ...process.env };

beforeAll(() => {
  Object.assign(process.env, GIT_ALONE);
  home = mkdtempSync(join(tmpdir(), "keating-why-"));
  queue = join(home, "queue");
  /*
   *  1 export class Queue             formatter
   *  2 {
   *  3     add(job) {                 start
   *  4         if (job.urgent) …      urgent
   *  5         else this.jobs.push…   urgent
   *  6     }                          start
   *  7     fail(job) {                retries
   *  8         if (job.tries < 3) …   retries
   *  9     }                          retries
   * 10     next() {                   start
   * 11         this.taken += 1;       count
   * 12         return …               start
   */
  ids = makeRepository(queue, [
    { on: "2025-02-03T09:00:00Z", message: "Start a job queue\n\nThe shop sends its mails while the customer waits, because everything happens inside the request.\n", files: { "src/jobs.js": start, "README.md": "# Queue\n" } },
    { on: "2025-03-01T11:00:00Z", by: "Tomas Reyes", message: `Retry failed jobs (#14)\n\nA job that failed once was lost without a word, because the worker stopped at the first error.\nAsk tomas@example.org about it.\n\nFixes #12\n\nEntire-Checkpoint: ${OLD_RECORD}\n`, files: { "src/jobs.js": retried } },
    { on: "2025-03-05T11:00:00Z", message: "Call it by its name", moves: [["src/jobs.js", "src/queue.js"]] },
    { on: "2025-04-02T08:00:00Z", by: "Ines Aalto", message: `Take urgent jobs first\n\nEntire-Checkpoint: ${NEW_RECORD}\n`, files: { "src/queue.js": urgent } },
    { on: "2025-05-01T08:00:00Z", message: "Run the formatter", files: { "src/queue.js": tidy } },
    { on: "2025-06-01T08:00:00Z", message: `Count what was taken\n\nThe \u001b[31mshop\u001b[0m likes numbers.\n\nEntire-Checkpoint: ${LOST_RECORD}\n`, files: { "src/queue.js": counted } },
    recordOnBranch({ id: OLD_RECORD, on: "2025-03-01T10:20:00Z", prompts: ["continue", REQUEST], files: ["src/jobs.js"] }),
    recordOnRef({ id: NEW_RECORD, on: "2025-04-02T07:30:00Z", prompts: [`${URGENT} Write to ines@example.org when it is done.`], files: ["src/queue.js"], agent: "Codex" }, "zc"),
  ]);
  git(queue, ["remote", "add", "origin", "https://x-access-token:not-a-real-token@github.com/acme/queue.git"]);
  // The last two commits have not been pushed.
  git(queue, ["update-ref", "refs/remotes/origin/main", ids[3]!]);
});
afterAll(() => {
  for (const name of Object.keys(GIT_ALONE)) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(home, { recursive: true, force: true });
});

/** What the command prints. */
async function why(cwd: string, ...args: string[]): Promise<string> {
  const lines: string[] = [];
  await codebaseWhyCommand(cwd, args, { say: (line) => { lines.push(line); }, width: 80, strong: (text) => text });
  return lines.join("\n");
}
const day = (at: number) => ids[at]!.slice(0, 7);

describe("why some lines are there", () => {
  test("says what was asked for apart from what the commit says, with who, when and where to read on", async () => {
    // The formatter moved a line, and the project says to look past that commit.
    writeFileSync(join(queue, ".git-blame-ignore-revs"), `# layout only\n${ids[4]}\n`);
    expect(await why(queue, "src/queue.js:7-8")).toBe(`src/queue.js, lines 7 to 8

Retry failed jobs
  ${day(1)}, Tomas Reyes, 1 March 2025, lines 7 to 8
  What was asked for (Claude Code, 1 March 2025):
    Retry a job three times before giving up. We lost four orders last night
    because the database restarted while they were running.
  The commit message says:
    A job that failed once was lost without a word, because the worker stopped
    at the first error.
  Pull request 14: https://github.com/acme/queue/pull/14
  Issue 12: https://github.com/acme/queue/issues/12`);
  });

  test("finds the record on a ref of its own, and shows no address from it", async () => {
    const answer = await whyHere(join(queue, "src"), "queue.js:5");
    expect(answer).toMatchObject({ path: "src/queue.js", lines: { startLine: 5, endLine: 5 }, commit: ids[5], repository: "https://github.com/acme/queue", uncommitted: [], missingRecords: [] });
    expect(answer.changes).toHaveLength(1);
    expect(answer.changes[0]).toMatchObject({ commit: ids[3], author: "Ines Aalto", lines: [{ startLine: 5, endLine: 5 }], isFirst: false, hasReason: true, url: `https://github.com/acme/queue/commit/${ids[3]}` });
    expect(answer.changes[0]!.said).toEqual([{ label: "What was asked for", kind: "session", source: "Asked of Codex", by: null, date: "2025-04-02T07:30:00.000Z", quotes: [`${URGENT} Write to [address removed] when it is done.`] }]);
  });

  test("lines nobody has committed yet are named, and the rest is told", async () => {
    const lines = join(queue, "src", "queue.js");
    appendFileSync(lines, "export const queue = new Queue();\n");
    try {
      const said = await why(queue, "src/queue.js:14-40");
      expect(said).toContain("Start a job queue\n");
      expect(said).toEndWith("Line 15 is not committed yet.");
    } finally { writeFileSync(lines, counted); }
  });
});

describe("why a file is there", () => {
  test("follows it to its earlier name, and tells what it came with before what changed since", async () => {
    const said = await why(queue, "src/queue.js");
    const order = ["src/queue.js\n\nWhy it is here:\n\nStart a job queue\n", "because everything", "Why it changed since, 5 times:", "Take urgent jobs first\n", "Retry failed jobs\n", REQUEST.slice(0, 40), "Keating found no reason in 3 of them:", ": Count what was taken", ": Run the formatter", ": Call it by its name"];
    expect(order.map((part) => said.indexOf(part))).toEqual(order.map((part) => said.indexOf(part)).toSorted((a, b) => a - b));
    expect(said.indexOf(order[0]!)).toBe(0);
    for (const line of said.split("\n")) if (!line.includes("git fetch")) expect(line.length).toBeLessThanOrEqual(80);
  });

  test("a record that is elsewhere is named, with the command that would bring it here", async () => {
    expect(await why(queue, "src/queue.js")).toEndWith(`1 change names a recorded session that is not on this computer. If the project\nshares its records, this brings the latest here:\n  git fetch origin refs/entire/checkpoints/QT/${LOST_RECORD}:refs/entire/checkpoints/QT/${LOST_RECORD}`);
    mkdirSync(join(queue, ".entire"), { recursive: true });
    writeFileSync(join(queue, ".entire", "settings.json"), JSON.stringify({ strategy_options: { checkpoint_remote: { provider: "github", repo: "acme/queue-records" } } }));
    try {
      expect((await whyHere(queue, "src/queue.js")).missingRecords).toEqual([{ id: LOST_RECORD, commit: ids[5]!, fetch: `git fetch https://github.com/acme/queue-records.git refs/entire/checkpoints/QT/${LOST_RECORD}:refs/entire/checkpoints/QT/${LOST_RECORD}` }]);
    } finally { rmSync(join(queue, ".entire"), { recursive: true }); }
  });

  test("nothing in it can reach further than the words: no address, no key and no control characters", async () => {
    const everything = await why(queue, "src/queue.js", "--json") + await why(queue, "src/queue.js", "--all") + await why(queue, "src/queue.js:1-14");
    expect(everything).not.toMatch(/@example\.org|not-a-real-token|\u001b/);
    // What was not pushed has no page to link to.
    const { changes } = JSON.parse(await why(queue, "--json", "src/queue.js")) as WhyAnswer;
    expect(changes.map(({ url }) => url !== null)).toEqual([false, false, true, true, true, true]);
  });
});

describe("without recorded sessions", () => {
  test("the commit messages speak, as what they are, and nothing is said about sessions", async () => {
    const plain = join(home, "plain");
    const long = Array.from({ length: 14 }, (_, at) => ({ on: new Date(Date.UTC(2025, 1, at + 2)).toISOString(), message: at % 2 ? `Add line ${at}` : `Add line ${at}\n\nThe page broke without line ${at}, because the script looks for it.`, files: { "list.txt": Array.from({ length: at + 1 }, (_, line) => `line ${line}\n`).join("") } }));
    makeRepository(plain, long);
    expect(await why(plain, "list.txt:2-3")).toBe(`list.txt, lines 2 to 3

Add line 2
  ${git(plain, ["log", "--format=%h", "--abbrev=7", "--grep=Add line 2$"])}, Mira Olsen, 4 February 2025, line 3
  The commit message says:
    The page broke without line 2, because the script looks for it.

Add line 1
  ${git(plain, ["log", "--format=%h", "--abbrev=7", "--grep=Add line 1$"])}, Mira Olsen, 3 February 2025, line 2
  The commit says no more than that.
  Keating's guess: This looks like something new: it adds one line in one file.`);
    const file = await why(plain, "list.txt");
    expect(file).toContain("3 older changes are not shown. Add --all to see them.");
    expect(file).not.toMatch(/session|asked for|Entire/);
    const whole = await why(plain, "list.txt", "--all");
    expect(whole).not.toContain("not shown");
    expect(whole.match(/The commit message says/g)).toHaveLength(7);
    // A long stretch of lines is told as briefly as a file.
    expect((await why(plain, "list.txt:1-14")).match(/The commit message says/g)).toHaveLength(5);
  });

  test("a request behind several changes is told once", async () => {
    const twice = join(home, "twice");
    const record = "01K7QH5M9XJ3D8F2S6V1B4N0AB", other = "01K7QH5M9XJ3D8F2S6V1B4N0CD";
    const made = makeRepository(twice, [
      { on: "2025-02-03T09:00:00Z", message: `Retry failed jobs\n\nEntire-Checkpoint: ${record}`, files: { "a.js": "retry();\n" } },
      { on: "2025-02-04T09:00:00Z", message: `Count the tries of a job\n\nEntire-Checkpoint: ${other}`, files: { "a.js": "retry();\ncount();\n" } },
      ...[record, other].map((id) => recordOnRef({ id, on: "2025-02-03T08:00:00Z", prompts: [REQUEST], files: ["a.js"] })),
    ]);
    const lines = await why(twice, "a.js:1-2");
    expect(lines.match(/What was asked for/g)).toHaveLength(1);
    expect(lines).toContain('It was made for the same request as "Retry failed jobs", which is told below.');
    const file = await why(twice, "a.js");
    expect(file).toContain(`The same request also led to ${made[1]!.slice(0, 7)}.`);
    expect(file).toEndWith("It changed once since, for the same request.");
  });
});

test("the records are read from either place, and only what is here is held", async () => {
  const repository = await openRepository(join(queue, "src"));
  expect(repository).toMatchObject({ prefix: "src/", head: ids[5], remote: "origin", home: { owner: "acme", repo: "queue" } });
  const records = await openRecords(repository);
  expect(await records.held([OLD_RECORD, NEW_RECORD, LOST_RECORD])).toEqual(new Set([NEW_RECORD, OLD_RECORD]));
  const place = checkpointPlaces(NEW_RECORD)[0]!;
  expect((await records.read(place.ref, "0/prompt.txt", { last: 1000 }))!.text).toContain(URGENT);
  expect(await records.read(place.ref, "0/prompt.txt", { last: 5 })).toEqual({ text: "done.", cut: true });
  expect(await records.read(place.ref, "1/prompt.txt", { last: 5 })).toBeNull();
  const sessions = await readSessions([{ sha: ids[1]!, message: `Retry failed jobs\n\nEntire-Checkpoint: ${OLD_RECORD}`, date: "2025-03-01T11:00:00Z" }], records.read);
  expect(sessions).toMatchObject([{ commit: ids[1], agent: "Claude Code", url: null, prompts: [REQUEST] }]);
});

test("says what is wrong when it cannot answer, and how to ask", async () => {
  const fails = (...args: string[]) => why(queue, ...args).then(() => "no error", (error: Error) => error.message);
  writeFileSync(join(queue, "new.js"), "1\n");
  writeFileSync(join(queue, "odd:12"), "1\n");
  writeFileSync(join(home, "outside.txt"), "1\n");
  expect(await fails("src/nope.js:3")).toBe("There is no file src/nope.js here.");
  expect(await fails("src")).toBe("src is a folder. Name a file in it.");
  expect(await fails("src/queue.js:400")).toBe("src/queue.js has only 14 lines.");
  expect(await fails("src/queue.js:9-3")).toStartWith("Lines are counted from 1");
  expect(await fails("new.js")).toBe("new.js is not committed yet, so git cannot say why it is there.");
  expect(await fails("odd:12")).toBe("odd:12 is not committed yet, so git cannot say why it is there.");
  expect(await fails("../outside.txt")).toBe("../outside.txt is not in a git repository, so there is no history to read.");
  expect(await fails()).toBe("why needs a file. Run keating codebase why --help.");
  expect(await fails("--depth", "src/queue.js")).toBe("why does not know what to do with --depth. Run keating codebase why --help.");
  expect(await fails("src/queue.js", "README.md")).toBe("why does not know what to do with README.md. Run keating codebase why --help.");
  expect(await why(queue, "--help")).toStartWith("Usage: keating codebase why <path>[:<line>[-<line>]]");
});
