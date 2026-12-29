/** `keating codebase why`, in throwaway repositories with a made-up past. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkpointPlaces, readSessions } from "../shared/codebase/index.js";
import { codebaseCommand } from "../src/core/codebase.js";
import { openRecords, openRepository } from "../src/core/codebase-git.js";
import { codebaseWhyCommand, whyHere, type ChangeReason, type WhyAnswer } from "../src/core/codebase-why.js";
import { git, GIT_ALONE, makeRepository, recordOnBranch, recordOnRef } from "./fixtures/codebase-repository.js";
import { madeGitHub, type MadeHub } from "./fixtures/codebase/made-github.js";

// Each answer starts git some dozen times, which takes long on a busy computer.
setDefaultTimeout(60_000);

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
    expect(await why(queue, "src/queue.js:8-10")).toBe(`src/queue.js, lines 8 to 10

Retry failed jobs
  ${day(1)}, Tomas Reyes, 1 March 2025, lines 8 to 9
  What was asked for (Claude Code, 1 March 2025):
    Retry a job three times before giving up. We lost four orders last night
    because the database restarted while they were running.
  The commit message says:
    A job that failed once was lost without a word, because the worker stopped
    at the first error.
  Pull request #14: https://github.com/acme/queue/pull/14
  Issue #12: https://github.com/acme/queue/issues/12

Start a job queue
  ${day(0)}, Mira Olsen, 3 February 2025, line 10
  The commit message says:
    The shop sends its mails while the customer waits, because everything
    happens inside the request.`);
  });

  test("finds the record on a ref of its own, and shows no address from it", async () => {
    const answer = await whyHere(join(queue, "src"), "queue.js:5");
    expect(answer).toMatchObject({ path: "src/queue.js", lines: { startLine: 5, endLine: 5 }, declares: null, commit: ids[5], repository: "https://github.com/acme/queue", uncommitted: [], missingRecords: [] });
    expect(answer.changes).toHaveLength(1);
    expect(answer.changes[0]).toMatchObject({ commit: ids[3], author: "Ines Aalto", lines: [{ startLine: 5, endLine: 5 }], isFirst: false, hasReason: true, url: `https://github.com/acme/queue/commit/${ids[3]}` });
    expect(answer.changes[0]!.said).toEqual([{ label: "What was asked for", id: `session:${NEW_RECORD}-0`, kind: "session", source: "Asked of Codex", by: null, date: "2025-04-02T07:30:00.000Z", url: null, quotes: [`${URGENT} Write to [address removed] when it is done.`] }]);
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

describe("why a function is there", () => {
  const FAIL = `Queue.fail, lines 7 to 9 of src/queue.js\n\nWhy it is here:\n\nRetry failed jobs\n  `;

  test("is found by its name, or by its lines, and begins with the change it came with", async () => {
    // It came when the file had another name.
    const said = await why(queue, "src/queue.js:fail");
    expect(said).toStartWith(`${FAIL}${day(1)}, Tomas Reyes, 1 March 2025\n  The file was called src/jobs.js then.\n  What was asked for`);
    expect(said).not.toContain("changed since");
    for (const place of ["queue.js:Queue.fail", "queue.js:Queue::fail", "queue.js:7-9"]) expect(await why(join(queue, "src"), place)).toBe(said);
    const add = await why(queue, "src/queue.js:add");
    const order = ["Queue.add, lines 3 to 6 of src/queue.js", "Why it is here:\n\nStart a job queue\n", "because everything", "Why it changed since:\n\nTake urgent jobs first\n", ", lines 4 to 5\n", URGENT.slice(0, 40)];
    expect(order.map((part) => add.indexOf(part))).toEqual(order.map((part) => add.indexOf(part)).toSorted((a, b) => a - b));
    expect(add.indexOf(order[0]!)).toBe(0);
  });

  test("is answered although none of the lines it came with are left, and tells which are older than it", async () => {
    const shop = join(home, "shop");
    const made = makeRepository(shop, [
      { on: "2025-02-03T09:00:00Z", message: "Draw a square", files: { "a.js": "const EDGE = 1;\nfunction draw(size) {\n  const paint = priceOfPaintFor(size * size);\n  return paint;\n}\n" } },
      { on: "2025-02-04T09:00:00Z", message: "Say what a square costs\n\nCustomers left because they saw no price before they ordered.", files: { "a.js": "const EDGE = 1;\nfunction draw(size) {\n  return costs(size);\n}\nfunction costs(size) {\n  const paint = priceOfPaintFor(size * size);\n  return paint;\n}\n" } },
      { on: "2025-02-05T09:00:00Z", message: "Draw larger squares", files: { "a.js": "export const EDGE = 20;\nfunction draw(size) {\n  return costs(size);\n}\nexport function costs(size) {\n  const paint = priceOfPaintFor(size * size);\n  return paint;\n}\n" } },
    ]);
    const wrote = ({ changes }: WhyAnswer) => changes.map(({ commit, lines, isFirst }) => [made.indexOf(commit) + 1, lines?.map(({ startLine, endLine }) => `${startLine}-${endLine}`).join(), isFirst]);
    const edge = await whyHere(shop, "a.js:EDGE");
    expect([edge.declares, wrote(edge)]).toEqual([{ name: "EDGE", cameWith: made[0]! }, [[3, "1-1", false], [1, "", true]]]);
    const costs = await whyHere(shop, "a.js:costs");
    expect([costs.declares, wrote(costs)]).toEqual([{ name: "costs", cameWith: made[1]! }, [[3, "5-5", false], [2, "", false], [1, "6-8", true]]]);
    const said = await why(shop, "a.js:costs");
    const order = ["Why it is here:\n\nSay what a square costs\n", "Why it changed since:\n\nDraw larger squares\n", "Some of its lines are older than that:\n\nDraw a square\n"];
    expect(order.map((part) => said.indexOf(part) > 0)).toEqual([true, true, true]);
    expect(order.map((part) => said.indexOf(part))).toEqual(order.map((part) => said.indexOf(part)).toSorted((a, b) => a - b));

    // One that nobody has committed yet did not come with anything.
    appendFileSync(join(shop, "a.js"), "function bill() {\n  return costs(EDGE);\n}\n");
    expect(await whyHere(shop, "a.js:bill")).toMatchObject({ declares: { name: "bill", cameWith: null }, changes: [], uncommitted: [{ startLine: 9, endLine: 11 }] });
    expect(await why(shop, "a.js:bill")).toBe("bill, lines 9 to 11 of a.js\n\nLines 9 to 11 are not committed yet.");
  });

  test("says what there is when the name fits nothing, or too much", async () => {
    const names = join(home, "names");
    makeRepository(names, [{ on: "2025-02-03T09:00:00Z", message: "Start", files: {
      "a.ts": "export class Door {\n  open() {\n    return 1;\n  }\n}\nexport class Shop {\n  open() {\n    return 2;\n  }\n}\nexport function close(at: string): void;\nexport function close(at: string, by?: string): void {\n  at = by ?? at;\n}\n",
      "b.py": Array.from({ length: 12 }, (_, at) => `def part_${at}():\n    return ${at}\n`).join("\n"), "notes.txt": "open\n",
    } }]);
    const fails = (place: string) => why(names, place).then(() => "no error", (error: Error) => error.message);
    expect(await fails("a.ts:open")).toBe("a.ts declares open more than once. Ask for Door.open or Shop.open.");
    expect(await fails("a.ts:Door.close")).toBe("a.ts declares no Door.close. It has Door, Shop and close.");
    expect(await fails("b.py:missing")).toBe("b.py declares no missing. It has part_0, part_1, part_2, part_3, part_4, part_5, part_6 and 5 more.");
    expect(await fails("notes.txt:open")).toBe("Keating finds nothing declared in notes.txt. Ask about its lines: notes.txt:3-9.");
    // Of several ways to call it, the one with the code is meant.
    expect((await whyHere(names, "a.ts:close")).lines).toEqual({ startLine: 12, endLine: 14 });
  });
});

describe("why a file is there", () => {
  test("follows it to its earlier name, and tells what it came with before what changed since", async () => {
    const said = await why(queue, "src/queue.js");
    const order = ["src/queue.js\n\nWhy it is here:\n\nStart a job queue\n", "\n  The file was called src/jobs.js then.\n", "because everything", "\n\nIt got the name it has now on 5 March 2025: Call it by its name\n\nWhy it changed since, 5 times:", "Take urgent jobs first\n", "Retry failed jobs\n", REQUEST.slice(0, 40), "Keating found no reason in 3 of them:", ": Count what was taken", ": Run the formatter", ", 5 March 2025: Call it by its name"];
    expect(order.map((part) => said.indexOf(part))).toEqual(order.map((part) => said.indexOf(part)).toSorted((a, b) => a - b));
    expect(said.indexOf(order[0]!)).toBe(0);
    for (const line of said.split("\n")) if (!line.includes("git fetch")) expect(line.length).toBeLessThanOrEqual(80);
    const { changes, renamed } = await whyHere(queue, "src/queue.js");
    expect([changes.map(({ path }) => path), renamed]).toEqual([[...Array(4).fill("src/queue.js"), "src/jobs.js", "src/jobs.js"], { commit: ids[2]!, title: "Call it by its name", date: changes[3]!.date }]);
    expect((await whyHere(queue, "src/queue.js:3")).renamed).toBeNull();
  });

  test("a record that is elsewhere is named, with the command that would bring it here", async () => {
    expect(await why(queue, "src/queue.js")).toEndWith(`1 change names a recorded session that is not on this computer. If the project\nshares its records, this brings it here:\n  git fetch origin refs/entire/checkpoints/QT/${LOST_RECORD}:refs/entire/checkpoints/QT/${LOST_RECORD}`);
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
    expect(lines.replace(/\s+/g, " ")).toContain('It was made for the same request as "Retry failed jobs", which is told with that change.');
    const file = await why(twice, "a.js");
    expect(file).toContain(`The same request also led to ${made[1]!.slice(0, 7)}.`);
    expect(file).toEndWith("It changed once since, for the same request.");
  });
});

describe("why a change was made, above what it did", () => {
  /** What `keating codebase diff` prints and writes, in a folder of its own. It has no network unless a test brings one. */
  async function diff(args: readonly string[], fetch: ReturnType<typeof madeGitHub>["fetch"] = async (url) => { throw new Error(`The network was asked for ${url}.`); }) {
    const cwd = mkdtempSync(join(home, "desk-"));
    const run = async (...more: string[]) => {
      const lines: string[] = [];
      await codebaseCommand(cwd, ["diff", ...args, ...more], { say: (line) => { lines.push(line); }, progress: () => undefined, strong: (text) => text, width: 80, token: undefined, fetch });
      return lines.join("\n");
    };
    const said = await run(`--out=${cwd}`);
    return { said, page: existsSync(join(cwd, "changes.md")) ? readFileSync(join(cwd, "changes.md"), "utf8") : "", why: (JSON.parse(await run("--json")) as { why: ChangeReason | null }).why };
  }

  test("in a folder it tells the request, then the message, each with who said it and when", async () => {
    const { said, page, why } = await diff([queue, ids[1]!]);
    expect(said).toStartWith(`Commit ${day(1)}: Retry failed jobs (#14)

Why it was made
  What was asked for (Claude Code, 1 March 2025):
    Retry a job three times before giving up. We lost four orders last night
    because the database restarted while they were running.
  The commit message says (Tomas Reyes, 1 March 2025):
    A job that failed once was lost without a word, because the worker stopped
    at the first error.
  Pull request #14: https://github.com/acme/queue/pull/14
  Issue #12: https://github.com/acme/queue/issues/12

What it did
  `);
    expect(page).toStartWith(`# Commit ${day(1)}: Retry failed jobs (#14)

## Why it was made

What was asked for (Claude Code, 1 March 2025):

> “${REQUEST}”

The commit message says (Tomas Reyes, 1 March 2025):

> “A job that failed once was lost without a word, because the worker stopped at the first error.”

[Pull request #14](https://github.com/acme/queue/pull/14), [Issue #12](https://github.com/acme/queue/issues/12)

## What it did

`);
    expect(why).toMatchObject({ title: "Retry failed jobs (#14)", commit: ids[1], hasReason: true, silence: null, guess: null, missingRecords: [] });
    expect(why!.said.map(({ kind, by }) => [kind, by])).toEqual([["session", null], ["commit", "Tomas Reyes"]]);
  });

  test("a record that is elsewhere is named, with the command that would bring it here", async () => {
    const { said } = await diff([queue, "main"]);
    expect(said).toContain(`  It names a recorded session that is not on this computer. If the project\n  shares its records, this brings it here:\n    git fetch origin refs/entire/checkpoints/QT/${LOST_RECORD}:refs/entire/checkpoints/QT/${LOST_RECORD}\n\nWhat it did\n`);
    expect(said).not.toContain("\u001b");
  });

  test("a merge is called by what it brought in, and the commits it brought in speak for it", async () => {
    const merged = join(home, "merged");
    const made = makeRepository(merged, [
      { on: "2025-02-03T09:00:00Z", message: "Start a list", files: { "list.js": "export const list = [];\n" } },
      { ref: "refs/heads/side", from: 0, by: "Ines Aalto", on: "2025-02-04T09:00:00Z", message: "Keep the list sorted\n\nNobody found a name in it, because the names stood in the order they came in.", files: { "sort.js": "export function sort(list) {\n  return [...list].sort();\n}\n" } },
      { ref: "refs/heads/side", by: "Ines Aalto", on: "2025-02-05T09:00:00Z", message: "Fix a typo", files: { "sort.js": "export function sorted(list) {\n  return [...list].sort();\n}\n" } },
      { on: "2025-02-06T09:00:00Z", message: "Merge pull request #3 from ines/sorted\n\nShow names in their order", merges: 2, files: { "sort.js": "export function sorted(list) {\n  return [...list].sort();\n}\n" } },
      { on: "2025-02-07T09:00:00Z", message: "Merge pull request #4 from ines/names", files: { "list.js": "export const list = [\"a\"];\n" } },
    ]);
    const { said } = await diff([merged, made[3]!]);
    expect(said).toStartWith(`Commit ${made[3]!.slice(0, 7)}: Show names in their order

Why it was made
  The commit message says (Ines Aalto, 4 February 2025, commit ${made[1]!.slice(0, 7)}):
    Nobody found a name in it, because the names stood in the order they came
    in.

What it did
`);
    // Without a title in it, the message has nothing better than its first line.
    expect((await diff([merged, "main"])).said).toStartWith(`Commit ${made[4]!.slice(0, 7)}: Merge pull request #4 from ines/names\n\nWhy it was made\n  The commit says no more than that.\n`);
    // The first commit of all has nothing before it.
    expect((await diff([merged, made[0]!])).said).toStartWith(`Commit ${made[0]!.slice(0, 7)}: Start a list\n\nWhy it was made\n  The commit says no more than that.\n`);
  });

  test("there is no one reason behind all that happened between two states, or behind what is not committed yet", async () => {
    const between = await diff([queue, ids[0]!, "main"]);
    expect(between.why).toBeNull();
    for (const text of [between.said, between.page]) expect(text).not.toMatch(/Why it was made|What it did/);
    const lines = join(queue, "src", "queue.js");
    appendFileSync(lines, "export const queue = new Queue();\n");
    try {
      const { said, why } = await diff([queue]);
      expect(said).toStartWith("What is not committed yet\n`");
      expect(why).toBeNull();
    } finally { writeFileSync(lines, counted); }
  });

  const OPEN: MadeHub = {
    commits: [
      { message: "Start a job queue", on: "2025-02-03T09:00:00Z", files: { "src/queue.js": start } },
      { message: "Try a job again", on: "2025-03-01T11:00:00Z", by: "Tomas Reyes", files: { "src/queue.js": retried } },
    ],
    pulls: { 14: { title: "Retry failed jobs", body: "Jobs are tried three times now, so that a short outage does not lose any of them.\n\nFixes #12", from: 0, to: 1 } },
  };
  const lost = "We lost four orders last night. Every job that is running when the database restarts fails, and is never tried again.\nMail ines@example.org about it.";
  const issue = { number: 12, title: "Orders vanish when the database restarts", body: lost, html_url: "https://github.com/acme/queue/issues/12", user: { login: "ines" }, state: "closed", created_at: "2025-02-26T08:00:00Z", closed_at: null, comments: 4 };
  /** The made-up GitHub, with an issue on it. */
  const withIssue = (hub: ReturnType<typeof madeGitHub>, body: object = issue): typeof hub.fetch => async (url, init) => url.endsWith("/issues/12") ? new Response(JSON.stringify(body)) : hub.fetch(url, init);

  test("on a forge it tells the problem first, then what its author says", async () => {
    const hub = madeGitHub("acme/queue", OPEN);
    const { said, page, why } = await diff(["acme/queue", "14"], withIssue(hub));
    expect(said).toStartWith(`Pull request #14: Retry failed jobs

Why it was made
  The problem it answers (ines, 26 February 2025):
    We lost four orders last night. Every job that is running when the database
    restarts fails, and is never tried again. Mail [address removed] about it.
  The pull request says (mira, 1 March 2025):
    Jobs are tried three times now, so that a short outage does not lose any of
    them.
  Pull request #14: https://github.com/acme/queue/pull/14
  Issue #12: https://github.com/acme/queue/issues/12

What it did
`);
    expect(why).toMatchObject({ title: "Retry failed jobs", commit: null, said: [{ id: "issue:12", url: issue.html_url }, { id: "pull:14" }] });
    expect(page).toContain("\n## Why it was made\n\nThe problem it answers (ines, 26 February 2025):\n\n> “We lost four orders");
    expect(said + page).not.toContain("example.org");
  });

  test("on a forge that answers no more it still tells what the change did, and claims nothing about why", async () => {
    const tell = async (state: MadeHub) => {
      const hub = madeGitHub("acme/queue", state);
      const lines: string[] = [];
      await codebaseCommand(mkdtempSync(join(home, "desk-")), ["diff", "acme/queue", hub.idOf(1)], { say: (line) => { lines.push(line); }, progress: () => undefined, strong: (text) => text, width: 80, token: undefined, fetch: hub.fetch });
      return { said: lines.join("\n").split("\n").slice(0, 6), questions: hub.since().questions };
    };
    const { said, questions } = await tell(OPEN);
    expect(said.slice(1, 4)).toEqual(["", "Why it was made", "  Nobody wrote down why this was done."]);
    // Everything is answered but the last question, which is about the reason.
    expect((await tell({ ...OPEN, left: questions - 1 })).said.slice(1, 4)).toEqual(["", "Why it was made", "  The commit says no more than that."]);
  });

  test("a stranger's words stay words, in the terminal and on the page", async () => {
    const [trouble, answer] = ["It broke because nobody looked at", "Jobs are tried three times now, so that a short outage loses none of"].map((words) => `${words} <img src=x onerror=alert(1)> or [here](javascript:alert(1)) *ever* again.`);
    const hub = madeGitHub("acme/queue", { ...OPEN, pulls: { 14: { ...OPEN.pulls![14]!, title: "Retry\u001b[31m failed\u202E <b>jobs</b>", body: `- ${answer}\n\nFixes #12` } } });
    const { said, page } = await diff(["acme/queue", "14"], withIssue(hub, { ...issue, body: `1. ${trouble}` }));
    for (const text of [said, page]) {
      for (const words of ["It broke because nobody looked at", "so that a short outage"]) expect(text).toContain(words);
      expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    }
    const top = page.slice(0, page.indexOf("## What it did"));
    expect(top.split("\n").filter((line) => /^(?:#|>|[-+*] |\d+[.)] )/.test(line)).every((line) => /^(?:# Pull request|## Why|> “)/.test(line))).toBe(true);
    expect(top).not.toMatch(/(?<!\\)<|(?<!\\)\*ever/);
    expect([...top.matchAll(/(?<!\\)\]\(([^)]*)/g)].map(([, url]) => url)).toEqual(["https://github.com/acme/queue/pull/14", "https://github.com/acme/queue/issues/12"]);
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
  expect(await why(queue, "--help")).toStartWith("Usage: keating codebase why <file>[:<name>|:<line>[-<line>]]");
});
