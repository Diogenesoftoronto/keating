/** Questions about a change: every key worked out a second time from both commits, one question beside each step, and nothing asked that the change did not decide. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { validateUiDocument } from "../packages/learner-contracts/src/ui.js";
import { buildCodebaseIndex, type BuiltIndex } from "../shared/codebase/build.js";
import { buildChangeQuestions, type BuildChangeQuestionsOptions } from "../shared/codebase/change-questions.js";
import { buildChangeWalkthrough, type ChangeSide } from "../shared/codebase/changes.js";
import { createMemorySource } from "../shared/codebase/source.js";
import type { ChangeStep, CodebaseQuestion, QuestionBank } from "../shared/codebase/types.js";
import { validateQuestionBank } from "../shared/codebase/validate.js";
import { createChangeOracle } from "./fixtures/codebase/change-oracle.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { createOracle } from "./fixtures/codebase/question-oracle.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

type Files = Readonly<Record<string, string>>;
const build = (files: Files): Promise<BuiltIndex> => buildCodebaseIndex(createMemorySource({ files, name: "jotter" }));

/** The bank about a change, once its keys have been worked out again. */
function ask(older: ChangeSide | undefined, newer: ChangeSide, options?: BuildChangeQuestionsOptions): QuestionBank {
  const bank = buildChangeQuestions(older, newer, buildChangeWalkthrough(older, newer), options);
  expect(validateQuestionBank(bank)).toBe(true);
  expect(bank.questions.flatMap(older ? createChangeOracle(older, newer) : createOracle(newer.index, newer.files))).toEqual([]);
  return bank;
}
const formOf = ({ id, kind }: CodebaseQuestion) => id.slice(kind.length + 1).replace(/-[0-9a-f]+$/, "");
/** The right choices, in words. */
const answer = ({ question: { choices = [], correctAnswer, correctAnswers = [] } }: CodebaseQuestion) => choices.filter(({ id }) => correctAnswers.includes(id) || id === correctAnswer).map(({ label }) => label);
const [NOTES_BEFORE, NOTES_AFTER] = [await build(NOTES), await build(NOTES_NEXT)];
const { steps } = buildChangeWalkthrough(NOTES_BEFORE, NOTES_AFTER);
/** Whether a question shows lines of a step: how the reader finds the one to put beside it. */
const isBeside = ({ citations }: CodebaseQuestion, { path, after }: ChangeStep) => citations.some((cited) => cited.path === path && (!after || (cited.startLine <= after.endLine && cited.endLine >= after.startLine)));

describe("the questions about a small change", () => {
  test("have true keys, whatever the seed", () => {
    const forms = new Set<string>();
    for (const seed of ["keating", "another", "third", "fourth", "fifth"]) {
      const { questions } = ask(NOTES_BEFORE, NOTES_AFTER, { seed, count: 200 });
      expect(questions.length).toBeGreaterThan(50);
      for (const one of questions) forms.add(formOf(one));
    }
    for (const form of ["old-calls", "declared", "calls-now", "line-came", "line-went", "look", "look-files", "came", "went", "file-came", "went-to", "followed", "reaches", "happened"]) expect([form, forms.has(form)]).toEqual([form, true]);
  });

  test("start with one for each step, and that one is the first to show its lines", () => {
    const { questions } = ask(NOTES_BEFORE, NOTES_AFTER);
    expect(questions).toHaveLength(3 * steps.length);
    expect(questions.slice(0, steps.length).map(({ stepId }) => stepId).sort()).toEqual(steps.map(({ id }) => id).sort());
    for (const step of steps) expect([step.title, questions.find((one) => isBeside(one, step))?.stepId]).toEqual([step.title, step.id]);
    // Only the last one is about all of the change.
    expect(questions.filter(({ stepId }) => stepId === undefined).map(formOf)).toEqual(["happened"]);
    expect(questions.at(-1)!.stepId).toBeUndefined();
    expect(questions.every(({ stopId }) => stopId === null)).toBe(true);
  });

  test("ask what someone has to know who works with the change", () => {
    const { questions } = ask(NOTES_BEFORE, NOTES_AFTER, { count: 200 });
    const about = (form: string, words: string) => { const found = questions.find((one) => formOf(one) === form && one.question.prompt.includes(words)); return found && [found.question.prompt, answer(found)]; };
    expect(about("old-calls", "rankNotes")).toEqual(["`rankNotes` takes `least` now. Which calls written before this change have to change as well?", ["Only a call that passes `now` has to change, because `least` comes before it."]]);
    expect(about("declared", "rankNotes")).toEqual(["How is `rankNotes` declared after this change?", ["`function rankNotes(notes: Note[], query: string[], least = 1, now = Date.now()): Note[]`"]]);
    expect(about("followed", "format.ts")).toEqual(["`src/format.ts` is `src/terminal/format.ts` now. Which of these files had to change because of that?", ["`src/cli.ts`"]]);
    expect(about("reaches", "cli.ts")).toEqual(["`src/cli.ts` needs one of these files now, directly or through others, and did not need it before this change. Which one?", ["`src/terminal/list.ts`"]]);
    expect(about("went", "words.ts")).toEqual(["Which of these did this change take out of `src/search/words.ts`?", ["`STOP_WORDS`"]]);
    const { items, choices, correctMatches } = questions.at(-1)!.question;
    expect(Object.fromEntries(items!.map((item, at) => [item, choices!.find(({ id }) => id === correctMatches![at])!.label]))).toEqual({
      "`rankNotes`": "It takes other arguments.", "`Notebook.all`": "It is new.", "`formatNote`": "It is in another file.", "`readOptions`": "It is called the same way, but works differently inside.", "`Notebook.add`": "Nothing in it changed.",
    });
  });

  test("ask what a function no longer does, where it went, what it is called now and what a constant holds", async () => {
    const trim = "/** Cut the blank ends off a line. */\nexport function trimLine(line: string): string {\n  return line.trim();\n}\n";
    const pad = "/** Fill a line up with blanks. */\nexport function padLine(line: string, width: number): string {\n  const missing = width - line.length;\n  return missing > 0 ? line + \" \".repeat(missing) : line;\n}\n";
    const count = (name: string) => `/** How many words a line has. */\nexport function ${name}(line: string): number {\n  const words = line.split(" ");\n  return words.filter((word) => word !== "").length;\n}\n`;
    const fold = (body: string) => `export function foldLine(line: string): string {\n  const least = 4;\n  return ${body};\n}\n`;
    const older = await build({
      "src/lines.ts": `${trim}\n${pad}\n${count("countWords")}`, "src/tabs.ts": "export const TAB = 8;\n\nexport function tabs(line: string): number {\n  return Math.floor(line.length / TAB);\n}\n",
      "src/fold.ts": `import { padLine, trimLine } from "./lines.js";\n\n${fold("padLine(trimLine(line), least)")}`,
    });
    const newer = await build({
      "src/lines.ts": `${trim}\n${count("wordCount")}`, "src/tabs.ts": `${pad}\nexport const TAB = 4;\n\nexport function tabs(line: string): number {\n  return Math.floor(line.length / TAB);\n}\n`,
      "src/fold.ts": `import { padLine } from "./tabs.js";\n\n${fold("padLine(line, least)")}`,
    });
    const { questions } = ask(older, newer, { count: 200 });
    const about = (form: string) => { const found = questions.find((one) => formOf(one) === form); return found && [found.question.prompt, answer(found)]; };
    expect(about("calls-no-more")).toEqual(["Which of these did `foldLine` call before this change, and no longer does?", ["`trimLine`"]]);
    expect(about("moved")).toEqual(["Which file declares `padLine` after this change?", ["`src/tabs.ts`"]]);
    expect(about("renamed")).toEqual(["This change gave `countWords` another name. What is it called now?", ["`wordCount`"]]);
    expect(about("value")).toEqual(["Which value does `TAB` have after this change?", ["`4`"]]);
  });

  test("cite the newer commit first, and the older one only for what is gone from it", () => {
    const { questions, repo } = ask(NOTES_BEFORE, NOTES_AFTER, { count: 200 });
    expect(repo.sha).toBe(NOTES_AFTER.index.repo.sha);
    expect(questions.every(({ citations }) => citations[0]!.sha === repo.sha)).toBe(true);
    const sides = new Set(questions.flatMap(({ citations }) => citations.map(({ sha }) => sha)));
    expect(sides).toEqual(new Set([NOTES_BEFORE.index.repo.sha, NOTES_AFTER.index.repo.sha]));
    // The other way round files go away, and only the older commit can show those.
    const back = ask(NOTES_AFTER, NOTES_BEFORE, { count: 200 });
    expect(back.questions.filter(({ citations }) => citations[0]!.sha !== back.repo.sha).map(formOf)).toEqual(["file-went"]);
  });

  test("are the same every time, other ones for another seed, and as many as asked for", () => {
    const walkthrough = buildChangeWalkthrough(NOTES_BEFORE, NOTES_AFTER);
    const make = (options?: BuildChangeQuestionsOptions) => buildChangeQuestions(NOTES_BEFORE, NOTES_AFTER, walkthrough, options);
    expect(JSON.stringify(make())).toBe(JSON.stringify(make({ seed: "keating" })));
    expect(make({ seed: "another" }).questions.map(({ id }) => id)).not.toEqual(make().questions.map(({ id }) => id));
    for (const count of [0, 1, 4, 12]) expect(ask(NOTES_BEFORE, NOTES_AFTER, { count }).questions).toHaveLength(count);
    const all = make({ count: 100_000 }).questions;
    expect(all.length).toBeLessThanOrEqual(200);
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  });

  test("fit the shared question model", () => {
    const { questions } = ask(NOTES_BEFORE, NOTES_AFTER);
    expect(validateUiDocument({
      schemaVersion: 1, id: "quiz", revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      nodes: [{ type: "quiz", id: "quiz", title: "Quiz", questions: questions.map(({ question }) => question) }],
    })).toBe(true);
    const bank = ask(NOTES_BEFORE, NOTES_AFTER);
    expect(validateQuestionBank({ ...bank, questions: [{ ...bank.questions[0]!, stepId: "a step" }] })).toBe(false);
  });
});

/** How a language writes a function whose parameters are given, and the parameters of the table below. */
interface Writing { path: string; write: (parameters: string) => string; text: string; width: string; freeWidth?: string; mark: string; freeMark?: string }
const WRITINGS: Readonly<Record<string, Writing>> = {
  typescript: { path: "text.ts", write: (all) => `export function fold(${all}): string {\n  return text;\n}\n`, text: "text: string", width: "width: number", freeWidth: "width = 40", mark: "mark: string", freeMark: "mark = \"\"" },
  python: { path: "text.py", write: (all) => `def fold(${all}):\n    return text\n`, text: "text", width: "width", freeWidth: "width=40", mark: "mark", freeMark: "mark=\"\"" },
  go: { path: "text.go", write: (all) => `package text\n\nfunc fold(${all}) string {\n\treturn text\n}\n`, text: "text string", width: "width int", mark: "mark string" },
  rust: { path: "text.rs", write: (all) => `pub fn fold(${all}) -> String {\n    text.to_string()\n}\n`, text: "text: &str", width: "width: usize", mark: "mark: &str" },
  c: { path: "text.c", write: (all) => `char *fold(${all}) {\n  return text;\n}\n`, text: "char *text", width: "int width", mark: "char *mark" },
  java: { path: "Text.java", write: (all) => `class Text {\n  static String fold(${all}) {\n    return text;\n  }\n}\n`, text: "String text", width: "int width", mark: "String mark" },
  csharp: { path: "Text.cs", write: (all) => `static class Text {\n  public static string fold(${all}) {\n    return text;\n  }\n}\n`, text: "string text", width: "int width", freeWidth: "int width = 40", mark: "string mark", freeMark: "string mark = \"\"" },
  php: { path: "text.php", write: (all) => `<?php\nfunction fold(${all}): string {\n  return $text;\n}\n`, text: "string $text", width: "int $width", freeWidth: "int $width = 40", mark: "string $mark", freeMark: "string $mark = ''" },
  kotlin: { path: "Text.kt", write: (all) => `fun fold(${all}): String {\n  return text\n}\n`, text: "text: String", width: "width: Int", freeWidth: "width: Int = 40", mark: "mark: String", freeMark: "mark: String = \"\"" },
  swift: { path: "Text.swift", write: (all) => `func fold(${all}) -> String {\n  return text\n}\n`, text: "_ text: String", width: "width: Int", freeWidth: "width: Int = 40", mark: "mark: String", freeMark: "mark: String = \"\"" },
  ruby: { path: "text.rb", write: (all) => `def fold(${all})\n  text\nend\n`, text: "text", width: "width", freeWidth: "width = 40", mark: "mark", freeMark: "mark = \"\"" },
  javascript: { path: "text.js", write: (all) => `export function fold(${all}) {\n  return text;\n}\n`, text: "text", width: "width", freeWidth: "width = 40", mark: "mark", freeMark: "mark = \"\"" },
};

describe("which calls a change breaks", () => {
  const oldCalls = async (before: Files, after: Files) => {
    const found = ask(await build(before), await build(after), { count: 60 }).questions.find((one) => formOf(one) === "old-calls");
    return found ? answer(found)[0]! : null;
  };

  test.each(Object.keys(WRITINGS))("is answered by the rules of %s", async (language) => {
    const { path, write, text, width, freeWidth, mark, freeMark } = WRITINGS[language]!;
    const change = (before: readonly string[], after: readonly string[]) => oldCalls({ [path]: write(before.join(", ")) }, { [path]: write(after.join(", ")) });
    // JavaScript lets a call pass too much or too little.
    const isLoose = language === "javascript";
    const needed = isLoose ? null : "Every call has to change. It has to pass `mark` as well.";
    expect(await change([text, width], [text, width, mark])).toBe(needed);
    expect(await change([text, width], [text, mark, width])).toBe(needed);
    // PHP drops what a call passes too much.
    expect(await change([text, width], [text])).toBe(isLoose || language === "php" ? null : "Every call has to change, because every call passes `width`.");
    expect(await change([width, text], [text])).toBe(isLoose ? null : "Every call has to change, because every call passes `width`.");
    if (!freeWidth || !freeMark) return;
    expect(await change([text, width], [text, width, freeMark])).toBe(isLoose ? null : "No call has to change. A call may leave out `mark`.");
    // Where a call can name its arguments, or often does, their order says nothing.
    const isNamed = /^(?:kotlin|swift|ruby)$/.test(language);
    expect(await change([text, freeWidth], [text, freeMark, freeWidth])).toBe(isLoose || isNamed ? null : `Only a call that passes \`width\`${/^(?:python|php|csharp)$/.test(language) ? " by its place" : ""} has to change, because \`mark\` comes before it.`);
    expect(await change([text, freeWidth], [text])).toBe(isLoose || language === "php" ? null : "Only a call that passes `width` has to change.");
  });

  test("is not asked where more than the arguments decides it", async () => {
    const typescript = (all: string) => `export function fold(${all}): string {\n  return text;\n}\n`;
    // Another type, a name that changed, a last parameter that takes the rest, and one with a value that nobody can leave out.
    expect(await oldCalls({ "a.ts": typescript("text: string") }, { "a.ts": typescript("text: string | null, width: number") })).toBeNull();
    expect(await oldCalls({ "a.ts": typescript("text: string, width: number") }, { "a.ts": typescript("text: string, columns: number") })).toBeNull();
    expect(await oldCalls({ "a.ts": typescript("text: string, width: number, ...marks: string[]") }, { "a.ts": typescript("text: string, ...marks: string[]") })).toBeNull();
    expect(await oldCalls({ "a.ts": typescript("text: string, width: number") }, { "a.ts": typescript("text: string, mark = \"\", width: number") })).toBeNull();
    // One name for several functions, so that an old call may mean another one.
    const java = (...all: string[]) => `class Text {\n${all.map((one) => `  static String fold(${one}) {\n    return text;\n  }\n`).join("")}}\n`;
    expect(await oldCalls({ "Text.java": java("String text") }, { "Text.java": java("String text, int width", "String text") })).toBeNull();
    // Python: what stands behind a star is passed by name.
    expect(await oldCalls({ "a.py": "def fold(text, *, width=40):\n    return text\n" }, { "a.py": "def fold(text, mark=\"\", *, width=40):\n    return text\n" })).toBeNull();
  });

  test("offers no wrong answer that is true as well", async () => {
    // Every call passes `text`, so "only a call that passes `text`" would be all of them.
    const bank = ask(await build({ "a.ts": "export function fold(text: string): string {\n  return text;\n}\n" }), await build({ "a.ts": "export function fold(mark: string, text: string): string {\n  return text;\n}\n" }), { count: 60 });
    expect(bank.questions.find((one) => formOf(one) === "old-calls")!.question.choices!.map(({ label }) => label).sort()).toEqual([
      "Every call has to change. It has to pass `mark` as well.", "No call has to change. A call may leave out `mark`.", "Only a call that passes no value has to change.",
    ]);
  });
});

describe("a change that can only be seen in part", () => {
  test("a first commit is asked about as it is", () => {
    const { questions } = ask(undefined, NOTES_AFTER);
    const first = buildChangeWalkthrough(undefined, NOTES_AFTER);
    expect(questions).toHaveLength(Math.min(40, 3 * first.steps.length));
    // A file that only passes things on and a page of text leave nothing to ask.
    expect(first.steps.filter(({ id }) => !questions.some(({ stepId }) => stepId === id)).map(({ title }) => title)).toEqual(["`src/index.ts` is new", "`README.md` is new"]);
    for (const { question } of questions) expect(question.prompt).not.toMatch(/this change|before/);
  });

  test("where nothing changed, there is nothing to ask", async () => {
    const same = await build(NOTES);
    expect(ask(NOTES_BEFORE, same).questions).toEqual([]);
    expect(ask(undefined, await build({})).questions).toEqual([]);
  });

  test("texts that are not at hand cost questions, not truth", () => {
    const changed = new Set(steps.flatMap(({ path, before }) => [path, ...(before ? [before.path] : [])]));
    const some = (side: BuiltIndex) => ({ index: side.index, files: new Map([...side.files].filter(([path]) => changed.has(path))) });
    const none = (side: BuiltIndex) => ({ index: side.index, files: new Map<string, string>() });
    const count = (older: ChangeSide, newer: ChangeSide) => {
      const bank = buildChangeQuestions(older, newer, buildChangeWalkthrough(older, newer), { count: 200 });
      expect(validateQuestionBank(bank)).toBe(true);
      return bank.questions.length;
    };
    const full = count(NOTES_BEFORE, NOTES_AFTER);
    expect(count(some(NOTES_BEFORE), some(NOTES_AFTER))).toBeGreaterThan(full / 3);
    expect(count(none(NOTES_BEFORE), NOTES_AFTER)).toBeGreaterThan(full / 4);
    expect(count(none(NOTES_BEFORE), none(NOTES_AFTER))).toBeLessThan(full / 4);
  });
});

describe("any two commits", () => {
  test("give questions whose keys hold", async () => {
    await fc.assert(fc.asyncProperty(randomRepository, randomRepository, fc.constantFrom("other", "over", "moved"), async (before, after, how) => {
      const next = how === "other" ? after : how === "over" ? { ...before, ...after }
        : Object.fromEntries(Object.entries(before).map(([path, text], at) => [at % 2 ? path : `moved/${path}`, at % 3 ? text : `${text}\n${Object.values(after)[0]}`]));
      const [older, newer] = [await build(before), await build(next)];
      ask(older, newer, { count: 60 });
      ask(undefined, newer, { count: 20 });
    }), { numRuns: 60 });
  }, 60_000);

  test("nothing is asked that a second thing of the same name makes half true", async () => {
    const head = "a: number, limit = 10): number {\n  if (a >= limit && a !== 0) return";
    const long = (name: string, calls = "alpha") => `export function ${name}(${head} ${calls}(a - 1, limit);\n  return a;\n}`;
    const short = (name: string) => `export function ${name}(a, b) { return a < b; }`;
    const python = (name: string) => `def ${name}(a):\n    return a`;
    const pairs: Array<[what: string, before: Files, after: Files]> = [
      ["two forms of a function before", { "a.ts": `${short("beta")}\n${long("beta")}` }, { "a.ts": long("beta", "index") }],
      ["two forms of a function after", { "a.ts": long("index") }, { "a.ts": `${short("index")}\n# alpha\n\nAbout alpha.\n${long("index")}` }],
      ["a function moved, and a heading with its name", { "a.ts": `${short("store")}\n${long("alpha")}` }, { "index.ts": short("store"), "a.md": "# store\n\nAbout store and more.", "a.ts": short("util") }],
      ["a function in one file became two in others", { "examples/util.js": "", "a.ts": long("index", "index"), "a.c": long("index") }, { "examples/util.js": long("index"), "a.ts": "" }],
      ["a function that is a method now", { "store.java": python("alpha") }, { "store.java": `class A {\n${short("alpha")}\n${python("delta")}\n${short("alpha")}\n${long("util")}` }],
      ["a helper of a test", { "a.ts": long("alpha") }, { "test/a.java": long("alpha"), "a.ts": `${short("alpha")}\n${short("beta")}`, "gamma.ts": long("index") }],
      ["a function renamed, and another with its old name", { "kit/a.ts": long("main") }, { "kit/a.ts": long("alpha"), "a.py": `${python("store")}\n${python("main")}` }],
      ["a head with a comment in it", { "a.py": "class A {\n# alpha\n\nAbout alpha and more." }, { "a.py": `class A {\n# alpha\n\nAbout alpha and more.\n${python("alpha")}` }],
    ];
    for (const [, before, after] of pairs) ask(await build(before), await build(after), { count: 60 });
  });

  test("a package that an example or another language had already did not come with the change", async () => {
    // `json` comes with Python, and `path` was in an example.
    const packages = async (before: Files, after: Files) => ask(await build(before), await build(after), { count: 60 }).questions.filter((one) => formOf(one).startsWith("package-")).map(({ question }) => question.prompt);
    const [python, script] = [{ "a.py": "import alpha\nfrom gamma import thing\nfrom json import thing" }, { "a.ts": 'import { json } from "json";\nimport alpha from "alpha";\nimport gamma from "gamma";' }];
    expect(await packages(python, { ...python, ...script })).toEqual([]);
    const known = { "b.ts": 'import { beta } from "beta";\nimport { gamma } from "gamma";', "examples/a.ts": 'import path from "react";' };
    expect(await packages(known, { ...known, "a.ts": 'import { useState } from "react";' })).toEqual([]);
    expect(await packages({ "b.ts": known["b.ts"] }, { "b.ts": known["b.ts"], "a.ts": 'import { useState } from "react";' })).toEqual(["Which of these packages does the project use now, and did not use before this change?"]);
  });

  test("a declaration that only reads differently, because of a line before it, did not change", async () => {
    const line = "export function store(a, b) { return a < b; }";
    const { questions } = ask(await build({ "alpha.java": line }), await build({ "alpha.java": `*\n${line}` }), { count: 60 });
    expect(questions.filter((one) => formOf(one) === "declared")).toEqual([]);
  });

  test("a helper of a test that shares its name with a function is told apart from it", async () => {
    const helper = "export function open(path: string): string {\n  return path.trim();\n}\n";
    const own = (more: string) => `/** Open the store at a place. */\nexport function open(place: string${more}): string {\n  return place.toLowerCase();\n}\n`;
    const use = (more: string) => `import { open } from "./store.js";\n\nexport function start(): string {\n  return open("here"${more});\n}\n\nexport function stop(): number {\n  return 1;\n}\n\nexport function pause(): number {\n  return 2;\n}\n`;
    const check = (more: string) => `${helper}\ntest("opens", () => {\n  expect(open("a${more}")).toBe("a");\n});\n`;
    const { questions } = ask(await build({ "src/store.ts": own(""), "src/start.ts": use(""), "test/store.test.ts": check("") }), await build({ "src/store.ts": own(", isNew: boolean"), "src/start.ts": use(", true"), "test/store.test.ts": check(" ") }), { count: 60 });
    const prompts = questions.filter(({ question }) => question.prompt.includes("`open`")).map(({ question, module, citations }) => [question.prompt.includes("`open` in `test/store.test.ts`"), citations[0]!.path === "test/store.test.ts" || module === "test"] as const);
    expect(prompts.length).toBeGreaterThan(2);
    for (const [saysTest, isTest] of prompts) expect(saysTest).toBe(isTest);
  });
});
