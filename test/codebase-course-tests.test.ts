/** What a course asks out of the tests of a repository, whatever they are written for, and what it makes of a project of one file. */
import { describe, expect, test } from "bun:test";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { classifyPath } from "../shared/codebase/classify.js";
import { CourseCode } from "../shared/codebase/course-code.js";
import { expectations, explainTest, readingOfTest } from "../shared/codebase/course-tests.js";
import { buildCourse, courseLessons, courseProblems, GAP, unitActivities, validateCodebaseCourse, type QuestionActivity } from "../shared/codebase/course.js";
import { buildQuestions } from "../shared/codebase/questions.js";
import { createMemorySource } from "../shared/codebase/source.js";
import { buildTour } from "../shared/codebase/tour.js";
import { FLAGON } from "./fixtures/codebase/flagon.js";

const build = (files: Readonly<Record<string, string>>, name = "sample") => buildCodebaseIndex(createMemorySource({ files, name }));
async function read(files: Readonly<Record<string, string>>, name?: string) {
  const { index, files: texts } = await build(files, name);
  const maker = { code: new CourseCode(index, texts), seed: "keating" };
  return { index, texts, maker, asked: (path: string) => expectations(maker, maker.code.file(path)!) };
}
const right = ({ question: { question } }: QuestionActivity) => question.choices!.find((choice) => choice.id === question.correctAnswer)!.label;
const shown = (one: QuestionActivity) => one.question.code!.text;

/** The function of `FLAGON`, run as it is written. */
const flagon = new Function(`${FLAGON["src/index.js"]!.replace("export default function", "return function")}`)() as (...given: unknown[]) => unknown;

describe("the value a test insists on", () => {
  test("is the only choice that lets the test pass", async () => {
    const { asked } = await read(FLAGON, "flagon");
    const questions = [...asked("test/alias.js"), ...asked("test/index.js")];
    expect(questions.length).toBeGreaterThanOrEqual(3);
    for (const one of questions) {
      const { question, code } = one.question;
      const passes = (label: string): boolean => {
        const seen: boolean[] = [];
        const t = { same: (a: unknown, b: unknown) => { seen.push(Bun.deepEquals(a, b, true)); }, is: (a: unknown, b: unknown) => { seen.push(Object.is(a, b)); }, end() {} };
        const lines = code!.text.replace(GAP, label.replace(/`/g, "")).split("\n");
        // What is shown stops at the gap, and begins below the name of the test when that would tell.
        const body = `${/^test\(/.test(lines[0]!) ? lines.slice(1).join("\n") : lines.join("\n")}`;
        new Function("t", "flagon", body)(t, flagon);
        return seen.length > 0 && seen.every(Boolean);
      };
      expect(question.choices!.filter(({ label }) => passes(label)).map(({ id }) => id), code!.text).toEqual([question.correctAnswer!]);
      expect(FLAGON[code!.path]!.split("\n")[one.question.citations[0]!.startLine - 1]).toContain(right(one).replace(/`/g, ""));
    }
  });

  const src = { "package.json": `{ "name": "sample" }`, "src/slug.js": "export function slug(text) {\n  return text.trim().toLowerCase().replace(/ +/g, \"-\");\n}\nexport function size(text) {\n  return { letters: text.length, words: text.split(\" \").length };\n}\n" };
  test.each([
    ["ava", `import test from "ava";\nimport { slug, size } from "../src/slug.js";\n\ntest("makes a slug", t => {\n\tconst made = slug("Red Apple");\n\tt.is(made, "red-apple");\n});\n\ntest("counts", t => {\n\tt.deepEqual(size("red apple"), { letters: 9, words: 2 });\n});\n`, ["`\"red-apple\"`", "`{ letters: 9, words: 2 }`"]],
    ["node:test", `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { slug, size } from "../src/slug.js";\n\ntest("makes a slug", () => {\n  assert.equal(slug("Red Apple"), "red-apple");\n  assert.equal(slug(" b "), "b");\n});\n\ntest("counts", () => {\n  const { letters } = size("red apple");\n  assert.strictEqual(letters, 9);\n});\n`, ["`\"red-apple\"`", "`9`"]],
    ["node:assert by name", `import { it } from "node:test";\nimport { deepStrictEqual, strictEqual } from "node:assert";\nimport { slug, size } from "../src/slug.js";\n\nit("makes a slug", () => {\n  strictEqual(slug("Red Apple"), "red-apple");\n  strictEqual(slug("A B C"), "a-b-c");\n});\n\nit("counts", () => {\n  deepStrictEqual(size("red apple"), { letters: 9, words: 2 });\n});\n`, ["`{ letters: 9, words: 2 }`"]],
    ["expect", `import { slug, size } from "../src/slug.js";\n\ndescribe("text", () => {\n  it("counts", () => {\n    const found = size("red apple");\n    expect(found).toEqual({ letters: 9, words: 2 });\n  });\n});\n`, ["`{ letters: 9, words: 2 }`"]],
  ])("is found in tests for %s", async (_, text, wanted) => {
    const { asked, maker, index } = await read({ ...src, "test/slug.test.js": text });
    const questions = asked("test/slug.test.js");
    expect(questions.map(right)).toEqual(expect.arrayContaining(wanted));
    for (const one of questions) {
      expect(shown(one).split(GAP)).toHaveLength(2);
      expect(validateCodebaseCourse({ ...buildCourse(index, new Map(Object.entries({ ...src, "test/slug.test.js": text }))) })).toBe(true);
    }
    // The same tests are something to read, and to say what they would catch.
    const file = maker.code.file("src/slug.js")!;
    const block = maker.code.symbols(file).flatMap((symbol) => readingOfTest(maker, { file, symbol }) ?? [])[0]!;
    expect(block.read.citation.path).toBe("test/slug.test.js");
    if (block.to - block.from >= 3) expect(explainTest(maker, block)!.points.length).toBeGreaterThanOrEqual(2);
  });

  test("is found in Python and Rust tests, whichever side it stands on", async () => {
    const python = await read({
      "pyproject.toml": `[project]\nname = "sample"\n`, "sample/__init__.py": "", "sample/text.py": "def slug(text):\n    return text.strip().lower().replace(' ', '-')\n\n\ndef size(text):\n    return len(text), text.count(' ')\n",
      "tests/test_text.py": "import unittest\n\nfrom sample.text import size, slug\n\n\ndef test_slug():\n    made = slug('Red Apple')\n    assert made == 'red-apple'\n    assert slug('A b') == 'a-b'\n    assert slug('C') == 'c'\n\n\nclass TestSize(unittest.TestCase):\n    def test_size(self):\n        self.assertEqual((9, 1), size('red apple'))\n",
    });
    expect(python.asked("tests/test_text.py").map(right)).toEqual(expect.arrayContaining(["`'red-apple'`", "`(9, 1)`"]));
    const rust = await read({
      "Cargo.toml": `[package]\nname = "sample"\n`, "src/lib.rs": "pub fn double(value: u32) -> u32 {\n    value * 2\n}\n",
      "tests/double.rs": "use sample::double;\n\n#[test]\nfn doubles() {\n    let made = double(21);\n    assert_eq!(made, 42);\n}\n",
    });
    expect(rust.asked("tests/double.rs").map(right)).toEqual(["`42`"]);
  });

  test("is not asked for where the screen does not show what it depends on", async () => {
    const top = `import { slug, size } from "../src/slug.js";\nimport { start } from "./helper.js";\n\nconst given = "Red Apple";\nfunction prepared(text) { return text + "!"; }\n\n`;
    const cases: Record<string, string> = {
      "a value above the test": `test("a", () => {\n  expect(slug(given)).toBe("red-apple");\n});\n`,
      "a helper of the tests": `test("a", () => {\n  const text = prepared("Red");\n  expect(slug(text)).toBe("red!");\n});\n`,
      "a helper in another file": `test("a", () => {\n  const text = start("Red");\n  expect(slug(text)).toBe("red");\n});\n`,
      "a test that is left out": `test.skip("a", () => {\n  expect(slug("Red Apple")).toBe("red-apple");\n});\n`,
      "a test for many inputs": `test.each([["a", "a"]])("a", (text) => {\n  expect(slug(text)).toBe("red-apple");\n});\n`,
      "what a runner hands over": `test("a", ({ page }) => {\n  const made = slug(page);\n  expect(made).toBe("red-apple");\n});\n`,
      "a value that is worked out": `test("a", () => {\n  expect(slug("Red Apple")).toBe(slug("red apple"));\n});\n`,
      "nothing of the program": `test("a", () => {\n  expect("Red".length).toBe(3);\n});\n`,
    };
    for (const [why, text] of Object.entries(cases)) {
      const { asked } = await read({ ...src, "test/helper.js": "export const start = (text) => text;\n", "test/slug.test.js": top + text + `\ntest("others", () => {\n  expect(size("x y").words).toBe(2);\n});\n` });
      expect(asked("test/slug.test.js").map(right), why).toEqual(["`2`"]);
    }
  });

  test("does not stand in the name that is shown above it", async () => {
    const { asked } = await read({ ...src, "test/slug.test.js": `import { size } from "../src/slug.js";\n\ntest("counts 9 letters", () => {\n  const found = size("red apple");\n  expect(found.letters).toBe(9);\n});\n` });
    const [one] = asked("test/slug.test.js");
    expect(shown(one!)).toBe(`  const found = size("red apple");\n  expect(found.letters).toBe(${GAP});`);
    expect(one!.question.code!.startLine).toBe(4);
  });
});

test("a test file is known by the names that runners look for", () => {
  for (const path of ["test.js", "tests.mjs", "test.ts", "packages/kit/test.js", "test-shapes.js", "src/shape_test.ts", "test/index.js"]) expect(classifyPath(path).category, path).toBe("test");
  // A command that is called "test" is a part of the program.
  for (const path of ["src/commands/test.ts", "src/testing.ts", "src/latest.js"]) expect(classifyPath(path).category, path).toBe("source");
});

describe("a project of one file", () => {
  test("gets a course that says what it is for, has its code read and asks what comes out", async () => {
    const { index, texts } = await read(FLAGON, "flagon");
    const tour = buildTour(index, texts);
    const questions = buildQuestions(index, texts, { tour });
    const course = buildCourse(index, texts, { tour, questions });
    expect(validateCodebaseCourse(course)).toBe(true);
    expect(courseProblems(course, index, texts)).toEqual([]);
    expect(course.units.map((unit) => unit.title)).toEqual(["What flagon does"]);
    const [unit] = course.units;
    const read_ = courseLessons(course).flatMap(({ lesson }) => lesson.activities).flatMap((one) => one.kind === "read" ? [one.citation.path] : []);
    expect(read_).toEqual(expect.arrayContaining(["README.md", "src/index.js", "test/alias.js"]));
    expect(unitActivities(unit!).some((one) => one.id.startsWith("expects-"))).toBe(true);
    // A change among so few files leaves nothing to predict, so nobody is told to wait for one.
    expect(unitActivities(unit!).some((one) => one.kind === "change")).toBe(false);
  });

  test("ends in a plan for a function that others of the same file call, and promises only what its units hold", async () => {
    const step = (name: string, doc: string, body: string) => `/* ${doc} */\nint ${name}(int *rows, int count) {\n${body}  return count;\n}\n`;
    const files = {
      "README.md": "# Tally\n\nTally counts the rows of a table and keeps their sum.\n", "Makefile": "tally: tally.c\n\tcc -o tally tally.c\n",
      "tally.c": `#include <stdio.h>\n\n${[
        step("settle", "Bring the sum of a table up to date.", "  int sum = 0;\n  for (int at = 1; at < count; at++) sum += rows[at];\n  if (sum < 0) return -1;\n  rows[0] = sum;\n"),
        step("widen", "Make every row one larger.", "  if (count > 99) return 99;\n  for (int at = 1; at < count; at++) rows[at] += 1;\n  settle(rows, count);\n"),
        step("halve", "Take away half of every row.", "  if (count < 2) return 0;\n  for (int at = 1; at < count; at++) rows[at] /= 2;\n  settle(rows, count);\n"),
        step("turn", "Put the rows in the opposite order.", "  for (int a = 1, b = count - 1; a < b; a++, b--) { int kept = rows[a]; rows[a] = rows[b]; rows[b] = kept; }\n  settle(rows, count);\n"),
        step("print", "Write the table to the screen, one row to a line.", "  for (int at = 0; at < count; at++) printf(\"%d\\n\", rows[at]);\n  if (rows[0] > 1000) puts(\"large\");\n"),
      ].join("\n")}\nint main(void) {\n  int rows[4] = {0, 1, 2, 3};\n  widen(rows, 4);\n  halve(rows, 4);\n  turn(rows, 4);\n  print(rows, 4);\n  return 0;\n}\n`,
    };
    const { index, texts } = await read(files, "tally");
    const tour = buildTour(index, texts);
    const course = buildCourse(index, texts, { tour, questions: buildQuestions(index, texts, { tour }) });
    expect(courseProblems(course, index, texts)).toEqual([]);
    const last = course.units.at(-1)!;
    expect(last.kind).toBe("change");
    const plan = last.lessons.flatMap(({ activities }) => activities).flatMap((one) => one.kind === "explain" ? [one] : [])[0]!;
    expect(plan.prompt).toStartWith("You want `settle` to take one more argument");
    expect(plan.points.map(({ text }) => text)).toContain("Then change what calls it in the same file: `widen` on line 16, `halve` on line 24 and `turn` on line 31.");
    expect(course.promise).toEndWith("tell what a change would touch, and plan one yourself.");
    // One without such a unit does not promise it.
    const small = await read(FLAGON, "flagon");
    const way = buildTour(small.index, small.texts);
    expect(buildCourse(small.index, small.texts, { tour: way, questions: buildQuestions(small.index, small.texts, { tour: way }) }).promise).toBe("When you finish, you can explain how flagon works and find your way in its code.");
  });

  test("a function that has no name is called the way its users call it", async () => {
    const { index, texts } = await read(FLAGON, "flagon");
    const tour = buildTour(index, texts);
    const course = buildCourse(index, texts, { tour, questions: buildQuestions(index, texts, { tour }) });
    const written = JSON.stringify(course.units.map((unit) => [unit.title, unit.outcome, unit.lessons.map(({ title, aim, activities }) => [title, aim, activities.map((one) => "title" in one ? one.title : "")])]));
    expect(written).not.toContain("default");
    expect(written).toContain("How `flagon` is tested");
  });
});
