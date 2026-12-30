/** The walkthrough of a change: which steps it makes and in what order, that all it says is so, and what it calls out of date. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex, type BuiltIndex } from "../shared/codebase/build.js";
import { buildChangeWalkthrough, type ChangeSide } from "../shared/codebase/changes.js";
import { checkCitation } from "../shared/codebase/cite.js";
import { diffIndexes } from "../shared/codebase/diff.js";
import { buildQuestions } from "../shared/codebase/questions.js";
import { createMemorySource } from "../shared/codebase/source.js";
import { buildTour } from "../shared/codebase/tour.js";
import type { ChangeStep, ChangeWalkthrough, Citation } from "../shared/codebase/types.js";
import { validateChangeWalkthrough } from "../shared/codebase/validate.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

type Files = Readonly<Record<string, string>>;
const build = (files: Files, name = "jotter"): Promise<BuiltIndex> => buildCodebaseIndex(createMemorySource({ files, name }));

/** What must hold of any walkthrough: it is well formed, its lines are those of the two commits, and its words are whole. */
function check(older: ChangeSide | undefined, newer: ChangeSide, walkthrough: ChangeWalkthrough): void {
  expect(validateChangeWalkthrough(walkthrough)).toBe(true);
  for (const { before, after, what, why, title, path, module } of walkthrough.steps) {
    if (before) expect(checkCitation(older!.index, before, older!.files.get(before.path))).toEqual({ ok: true, excerptChecked: true });
    if (after) expect(checkCitation(newer.index, after, newer.files.get(after.path))).toEqual({ ok: true, excerptChecked: true });
    const side = after ? newer : older!;
    expect(side.index.modules[side.index.files.find((file) => file.path === path)!.module]!.path).toBe(module);
    for (const text of [title, what, why]) {
      expect(text).not.toMatch(/undefined|\[object| {2}\S|\.\.(?!\.)|NaN/);
      expect(text.split("`").length % 2).toBe(1);
    }
    expect(what).toMatch(/[.!?”]$/);
  }
}

/** The walkthrough from one set of files to another, checked. */
async function change(before: Files | undefined, after: Files): Promise<ChangeWalkthrough> {
  const [older, newer] = [before && await build(before), await build(after)];
  const walkthrough = buildChangeWalkthrough(older, newer);
  check(older, newer, walkthrough);
  return walkthrough;
}
const titles = ({ steps }: ChangeWalkthrough) => steps.map(({ kind, title }) => `${kind}: ${title}`);

describe("the change of a small project", () => {
  test("starts with what others have to follow, and keeps what belongs together side by side", async () => {
    const walkthrough = await change(NOTES, NOTES_NEXT);
    expect(titles(walkthrough)).toEqual([
      "signature: `rankNotes` takes one more argument",
      "modified: `main` now calls `listNotes` and `Notebook.all`",
      "added: `src/terminal/list.ts` is new",
      "modified: `splitWords` no longer uses `STOP_WORDS`",
      "modified: One line of `Options` changed",
      "modified: One line of `readOptions` changed",
      "modified: One line of `scoreNote` changed",
      "moved: `format.ts` moved to `src/terminal`",
      "modified: One line of `test/rank.test.ts` changed",
      "modified: One line of `test/words.test.ts` changed",
    ]);
    expect(walkthrough.title).toBe("What changed in jotter");
    expect(walkthrough.summary).toBe("`rankNotes` takes one more argument. `main` now calls `listNotes` and `Notebook.all`. `src/terminal/list.ts` is new. 9 files changed: 1 new, 1 moved and 7 edited.");
    const [rank, main, , stop] = walkthrough.steps as [ChangeStep, ChangeStep, ChangeStep, ChangeStep];
    expect(rank.what).toStartWith("`rankNotes` takes `least` as well. It was declared as `function rankNotes(notes: Note[], query: string[], now = Date.now()): Note[]`.");
    expect(rank.why).toBe("`least` comes before `now`, so a call that passes `now` has to change. `Notebook.find` calls it on line 34 of `src/notebook.ts`. `test/rank.test.ts` checks it, and that test changed too.");
    expect(rank.excerpts.before!.split("\n")[1]).toContain("query: string[], now = Date.now()");
    expect(rank.excerpts.after!.split("\n")[1]).toContain("least = 1, now = Date.now()");
    expect(main.what).toContain("`Notebook.all` is new with that change. Its comment says: “Every note in the order it was added.”");
    expect(stop.what).toContain("`STOP_WORDS` is gone with that change.");
    expect(walkthrough.affected.modules).toEqual(["src", "src/search", "src/terminal", "test"]);
  });

  test("names the stops and questions whose lines are no longer there", async () => {
    const [older, newer] = [await build(NOTES), await build(NOTES_NEXT)];
    const tour = buildTour(older.index, older.files);
    const questions = buildQuestions(older.index, older.files, { tour });
    const { affected } = buildChangeWalkthrough(older, newer, { tour, questions });
    const movedTo = new Map(diffIndexes(older.index, newer.index).files.moved.map(({ from, to }) => [from, to]));
    const isGone = ({ path, startLine, endLine }: Citation) => {
      const lines = older.files.get(path)!.split("\n").slice(startLine - 1, endLine).join("\n");
      return !`\n${newer.files.get(movedTo.get(path) ?? path) ?? ""}\n`.includes(`\n${lines}\n`);
    };
    expect(affected.stops).toEqual(tour.stops.filter(({ citation }) => isGone(citation)).map(({ id }) => id));
    expect(affected.questions).toEqual(questions.questions.filter(({ citations }) => citations.some(isGone)).map(({ id }) => id));
    expect(affected.stops.length).toBeGreaterThan(0);
    expect(affected.stops.length).toBeLessThan(tour.stops.length);
  });

  test("tells a first commit as a beginning", async () => {
    const walkthrough = await change(undefined, NOTES);
    expect([walkthrough.from, walkthrough.title]).toEqual([null, "How jotter began"]);
    expect(walkthrough.summary).toStartWith("The first commit has 19 files with 245 lines of code.");
    expect(walkthrough.steps[0]!.title).toBe("`jot` starts here");
    expect(walkthrough.steps.every(({ before, kind }) => before === null && (kind === "entry-point" || kind === "added"))).toBe(true);
  });

  test("has nothing to tell when nothing changed", async () => {
    const same = await change(NOTES, NOTES);
    expect([same.steps, same.summary, same.affected]).toEqual([[], "Nothing in the files that the index reads has changed.", { modules: [], stops: [], questions: [] }]);
  });

  test("makes do with the older text of the files that changed, and with none", async () => {
    const [older, newer] = [await build(NOTES), await build(NOTES_NEXT)];
    const { files } = diffIndexes(older.index, newer.index);
    const changed = [...files.modified, ...files.removed, ...files.moved.map(({ from }) => from)];
    const some = { index: older.index, files: new Map(changed.map((path) => [path, older.files.get(path)!])) };
    const partly = buildChangeWalkthrough(some, newer);
    check(some, newer, partly);
    expect(titles(partly)).toEqual(titles(buildChangeWalkthrough(older, newer)));
    const bare = { index: older.index, files: new Map<string, string>() };
    const without = buildChangeWalkthrough(bare, newer);
    check(bare, newer, without);
    expect(titles(without).slice(0, 1)).toEqual(["signature: `rankNotes` takes one more argument"]);
    expect(without.steps.every(({ before }) => before === null)).toBe(true);
  });
});

describe("what a step says about a declaration", () => {
  const cases: Array<[name: string, path: string, before: string, after: string, title: string, why: string]> = [
    ["one more argument that every call needs", "src/add.ts", "export function add(a: number, b: number) {\n  return a + b;\n}\n\nexport const three = () => add(1, 2);\n", "export function add(a: number, b: number, c: number) {\n  return a + b + c;\n}\n\nexport const three = () => add(1, 2, 0);\n", "`add` takes one more argument", "Every call has to pass `c` now."],
    ["one argument that may be left out", "src/add.ts", "export function add(a: number, b: number) {\n  return a + b;\n}\n\nexport const three = () => add(1, 2);\n", "export function add(a: number, b: number, c = 0) {\n  return a + b + c;\n}\n\nexport const three = () => add(1, 2);\n", "`add` takes one more argument", "A call may leave `c` out, so old calls still work."],
    ["one that every call needs beside one that may be left out", "src/add.ts", "export function add(a: number, by = 1) {\n  return a + by;\n}\n\nexport const three = () => add(1, 2);\n", "export function add(a: number, c: Map<string, number>, by = 1) {\n  return a + c.size + by;\n}\n\nexport const three = () => add(1, new Map(), 2);\n", "`add` takes one more argument", "Every call has to pass `c` now."],
    ["a head too long for the index", "src/add.ts", `export function add(${Array.from({ length: 12 }, (_, at) => `argument${at}: number`).join(", ")}) {\n  return argument0;\n}\n\nexport const three = () => add(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);\n`, `export function add(${Array.from({ length: 12 }, (_, at) => `argument${at}: number`).join(", ")}, scale?: number) {\n  return argument0;\n}\n\nexport const three = () => add(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);\n`, "`add` takes one more argument", "A call may leave `scale` out, so old calls still work."],
    ["one argument less, in Python", "pkg/add.py", "def add(a, b, scale):\n    return (a + b) * scale\n\n\ndef three():\n    return add(1, 2, 1)\n", "def add(a, b):\n    return a + b\n\n\ndef three():\n    return add(1, 2)\n", "`add` takes one argument less", "A call that still passes it has to change."],
    ["another order, in Go", "add.go", "package add\n\nfunc Join(name string, sep string) string {\n\treturn name + sep\n}\n\nfunc All() string {\n\treturn Join(\"a\", \",\")\n}\n", "package add\n\nfunc Join(sep string, name string) string {\n\treturn name + sep\n}\n\nfunc All() string {\n\treturn Join(\",\", \"a\")\n}\n", "`Join` takes its arguments in another order", "A call that keeps the old order passes the wrong things."],
    ["another result, in Rust", "src/lib.rs", "pub fn find(name: &str) -> usize {\n    name.len()\n}\n\npub fn twice() -> usize {\n    find(\"a\") * 2\n}\n", "pub fn find(name: &str) -> Option<usize> {\n    Some(name.len())\n}\n\npub fn twice() -> usize {\n    find(\"a\").unwrap_or(0) * 2\n}\n", "`find` gives back something else", "Whoever uses the result has to handle the new kind."],
    ["waiting for the result", "src/load.ts", "export function load(path: string) {\n  return path;\n}\n\nexport function all() {\n  return load(\"a\");\n}\n", "export async function load(path: string) {\n  return path;\n}\n\nexport async function all() {\n  return await load(\"a\");\n}\n", "`load` now has to be waited for", "Whoever calls it gets a promise first, and the result later."],
    ["another value", "src/limits.ts", "/** Most tries. */\nexport const TRIES = 3;\n\nexport function isOver(count: number) {\n  return count > TRIES;\n}\n", "/** Most tries. */\nexport const TRIES = 5;\n\nexport function isOver(count: number) {\n  return count > TRIES;\n}\n", "`TRIES` has another value", "`isOver` uses it on line 5 of the same file."],
    ["a new name", "src/area.ts", "export function area(width: number, height: number) {\n  const size = width * height;\n  return size;\n}\n", "export function surface(width: number, height: number) {\n  const size = width * height;\n  return size;\n}\n", "`area` is now called `surface`", "Code that uses the old name has to change with it."],
    ["a check more", "src/half.ts", "export function half(size: number) {\n  const rest = size / 2;\n  return rest;\n}\n", "export function half(size: number) {\n  const rest = size / 2;\n  if (rest < 1) {\n    return 0;\n  }\n  return rest;\n}\n", "`half` checks one more thing", ""],
    ["only a comment", "src/half.ts", "/** Half of it. */\nexport function half(size: number) {\n  return size / 2;\n}\n", "/** One half of a size. */\nexport function half(size: number) {\n  return size / 2;\n}\n", "`half` is explained differently", ""],
    ["only the comment of a Python function", "pkg/half.py", "def half(size):\n    \"\"\"Half of it.\"\"\"\n    return size / 2\n", "def half(size):\n    \"\"\"One half of a size.\n\n    Rounded down.\n    \"\"\"\n    return size / 2\n", "`half` is explained differently", ""],
    ["only where the lines break and how far they are set in, in Python", "pkg/half.py", "def half(size, by):\n    if size:\n        return size / by\n    return max(size, by)\n", "def half(size, by):\n  if size:\n    return size / by\n  return max(\n    size, by)\n", "`half` is explained differently", ""],
    ["a line in the middle of a text", "pkg/store.py", "def wipe(db, owner):\n    db.execute(\"\"\"\n        DELETE FROM accounts\n        WHERE closed = 1\n        AND owner = ?\n    \"\"\", (owner,))\n    db.commit()\n", "def wipe(db, owner):\n    db.execute(\"\"\"\n        DELETE FROM accounts\n        WHERE owner = ?\n    \"\"\", (owner,))\n    db.commit()\n", "2 lines of `wipe` changed", ""],
    ["a line of a template", "src/bill.ts", "export function bill(total: number) {\n  return `\n    You owe ${total} euros.\n    Pay within 14 days.\n  `;\n}\n", "export function bill(total: number) {\n  return `\n    You owe ${total} euros.\n    Pay within 3 days.\n  `;\n}\n", "One line of `bill` changed", ""],
    ["a call that left its loop, in Python", "pkg/close.py", "def close(names):\n    for name in names:\n        print(name)\n        names.clear()\n", "def close(names):\n    for name in names:\n        print(name)\n    names.clear()\n", "One line of `close` changed", ""],
    ["a space inside a text", "src/price.ts", "export function price(kind: string) {\n  if (kind === \"notebook\") return 12;\n  return kind === \" \" ? 0 : 2;\n}\n", "export function price(kind: string) {\n  if (kind === \"note book\") return 12;\n  return kind === \" \" ? 0 : 2;\n}\n", "One line of `price` changed", ""],
    ["a field more, in Java", "src/Box.java", "/** Holds what is sent to a customer. */\npublic class Box {\n    private int width;\n\n    public int size() {\n        return width;\n    }\n}\n", "/** Holds what is sent to a customer. */\npublic class Box {\n    private int width;\n    private int height;\n\n    public int size() {\n        return width;\n    }\n}\n", "`Box` now holds `height`", "Its job: “Holds what is sent to a customer.”"],
    ["one more form, in Java", "src/Box.java", "public class Box {\n    public int size(int by) {\n        return by * 2;\n    }\n}\n", "public class Box {\n    public int size(int by) {\n        return by * 2;\n    }\n\n    public int size(String name) {\n        return name.length();\n    }\n}\n", "`Box.size` has one more form", ""],
  ];
  for (const [name, path, before, after, title, why] of cases) {
    test(name, async () => {
      const { steps } = await change({ [path]: before }, { [path]: after });
      const step = steps.find((one) => one.title === title);
      expect(steps.map((one) => one.title)).toContain(title);
      expect(step!.why).toContain(why);
    });
  }

  test("two new forms of one function are two steps", async () => {
    const form = (type: string) => `\n    public int size(${type} by) {\n        int count = Tools.count(by);\n        return count * 2;\n    }\n`;
    const { steps } = await change({ "src/Box.java": `public class Box {${form("int")}}\n` }, { "src/Box.java": `public class Box {${["int", "String", "Widget"].map(form).join("")}}\n` });
    expect(steps.filter(({ title }) => title === "`Box.size` has one more form").length).toBe(2);
    expect(steps.map(({ what }) => what).join("\n")).toContain("`public int size(Widget by)`");
  });

  test("a long function is shown where it changed, both sides alike", async () => {
    const long = (at60: string) => `export function report(rows: string[]) {\n${Array.from({ length: 90 }, (_, at) => at === 60 ? at60 : `  rows.push("${at}");`).join("\n")}\n  return rows;\n}\n`;
    const { steps: [step] } = await change({ "src/report.ts": long(`  rows.push("sixty");`) }, { "src/report.ts": long(`  if (rows.length > 60) rows.push("many");\n  rows.sort();`) });
    expect(step!.excerpts.before).toContain(`rows.push("sixty");`);
    expect(step!.excerpts.after).toContain(`rows.push("many");\n  rows.sort();`);
    const [before, after] = [step!.excerpts.before!.split("\n"), step!.excerpts.after!.split("\n")];
    expect([before[0], before.at(-1)]).toEqual([after[0]!, after.at(-1)!]);
    expect(after.length).toBeLessThanOrEqual(40);
  });

  test("a moved function, a new package and a new circle", async () => {
    const helper = `/** Cut a text to a length. */\nexport function shorten(text: string, length: number): string {\n  const rest = text.slice(0, length);\n  return rest.trim();\n}\n`;
    const { steps } = await change(
      { "src/main.ts": `import { shorten } from "./text.js";\n\nexport function main(words: string[]) {\n  return shorten(words.join(" "), 10);\n}\n`, "src/text.ts": `${helper}\nexport const WIDE = 80;\n`, "src/lib/cut.ts": "export const SHORT = 10;\n" },
      { "src/main.ts": `import { shorten } from "./lib/cut.js";\nimport chalk from "chalk";\n\nexport function main(words: string[]) {\n  return chalk.red(shorten(words.join(" "), 10));\n}\n`, "src/text.ts": `import { SHORT } from "./lib/cut.js";\n\nexport const WIDE = 80 + SHORT;\n`, "src/lib/cut.ts": `import { WIDE } from "../text.js";\n\nexport const SHORT = 10;\n\n${helper.replace("length);", "Math.min(WIDE, length));")}` },
    );
    const by = (kind: string) => steps.filter((step) => step.kind === kind);
    expect(by("moved").map(({ title }) => title)).toEqual(["`shorten` moved to `cut.ts`"]);
    expect(by("moved")[0]!.what).toBe("`shorten` is declared in `src/lib/cut.ts` now, and no longer in `src/text.ts`.");
    expect(by("dependency").map(({ what }) => what)).toEqual(["`src/main.ts` imports `chalk` on line 2. The project did not use that package before."]);
    expect(steps.map(({ why }) => why).join(" ")).toContain("`src/lib/cut.ts` and `src/text.ts` now need each other, so none of them can be understood alone.");
  });
});

test("walkthroughs of random changes are well formed, true and the same every time", async () => {
  await fc.assert(fc.asyncProperty(randomRepository, randomRepository, fc.boolean(), async (before, after, isWhole) => {
    const [older, newer] = [await build(before, "random"), await build(isWhole ? after : { ...before, ...after }, "random")];
    const tour = buildTour(older.index, older.files);
    const walkthrough = buildChangeWalkthrough(older, newer, { tour });
    check(older, newer, walkthrough);
    expect(JSON.stringify(buildChangeWalkthrough(older, newer, { tour }))).toBe(JSON.stringify(walkthrough));
    check(undefined, newer, buildChangeWalkthrough(undefined, newer));
  }), { numRuns: 120 });
}, 60_000);

test("a damaged walkthrough is refused", async () => {
  const whole = buildChangeWalkthrough(await build(NOTES), await build(NOTES_NEXT));
  const { steps } = whole;
  const [first, second] = steps as [ChangeStep, ChangeStep];
  expect(validateChangeWalkthrough(JSON.parse(JSON.stringify(whole)))).toBe(true);
  for (const bad of [
    null, [], {}, { ...whole, extra: 1 }, { ...whole, schemaVersion: 99 }, { ...whole, from: "main" }, { ...whole, from: "0".repeat(40) }, { ...whole, steps: [first, first] },
    { ...whole, steps: [{ ...first, excerpts: {} }] }, { ...whole, steps: [{ ...first, before: null }] }, { ...whole, steps: [{ ...first, excerpts: { ...first.excerpts, after: `${first.excerpts.after} ` } }] },
    { ...whole, steps: [{ ...second, path: "../secret" }] }, { ...whole, steps: [{ ...second, before: null, after: null, excerpts: {} }] }, { ...whole, affected: { modules: [], stops: [] } },
  ]) expect(validateChangeWalkthrough(bad)).toBe(false);
});
