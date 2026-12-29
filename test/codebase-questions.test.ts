/** The question bank: every key worked out a second time from the text, seeded changes that keep the code whole, and banks that follow a tour. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { validateUiDocument } from "../packages/learner-contracts/src/ui.js";
import { analyseText, readCode } from "../shared/codebase/analyse/index.js";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { languageOfPath } from "../shared/codebase/classify.js";
import { mutationsOf } from "../shared/codebase/mutations.js";
import { projectOf } from "../shared/codebase/project.js";
import { Examiner, isOnlyOrder } from "../shared/codebase/question-forms.js";
import { buildQuestions } from "../shared/codebase/questions.js";
import { createMemorySource } from "../shared/codebase/source.js";
import { buildTour } from "../shared/codebase/tour.js";
import { validateQuestionBank } from "../shared/codebase/validate.js";
import { MUTATION_SAMPLES } from "./fixtures/codebase/mutation-samples.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { createOracle } from "./fixtures/codebase/question-oracle.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

const build = (files: Readonly<Record<string, string>>, name = "jotter") => buildCodebaseIndex(createMemorySource({ files, name }));
const LANGUAGES = await Promise.all([...new Bun.Glob("*.txt").scanSync(`${import.meta.dir}/fixtures/codebase/languages`)].filter((name) => !name.includes("outline")).sort()
  .map(async (name) => [name.replace(/^\w+\.|\.txt$/g, ""), await Bun.file(`${import.meta.dir}/fixtures/codebase/languages/${name}`).text()] as const));

describe("the bank of a small project", () => {
  test("has a true key for every question, by a second reading of the text", async () => {
    const { index, files } = await build(NOTES);
    const oracle = createOracle(index, files);
    for (const seed of ["keating", "another", "third"]) {
      const bank = buildQuestions(index, files, { seed, count: 400 });
      expect(validateQuestionBank(bank)).toBe(true);
      expect(bank.questions.length).toBeGreaterThan(100);
      expect(bank.questions.flatMap(oracle)).toEqual([]);
    }
  });

  test("fits the shared question model and holds every kind", async () => {
    const { index, files } = await build(NOTES);
    const bank = buildQuestions(index, files, { tour: buildTour(index, files) });
    expect(bank.questions).toHaveLength(60);
    // A quiz in the shared model holds at most 32 questions.
    for (const questions of [bank.questions.slice(0, 32), bank.questions.slice(32)]) {
      expect(validateUiDocument({
        schemaVersion: 1, id: "quiz", revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
        nodes: [{ type: "quiz", id: "quiz", title: "Quiz", questions: questions.map(({ question }) => question) }],
      })).toBe(true);
    }
    const tally = (of: (one: typeof bank.questions[number]) => string) => Object.fromEntries([...new Set(bank.questions.map(of))].sort().map((key) => [key, bank.questions.filter((one) => of(one) === key).length]));
    expect(Object.keys(tally(({ kind }) => kind))).toEqual(["bug-hunt", "locate", "read", "structure", "trace"]);
    expect(Math.min(...Object.values(tally(({ kind }) => kind)))).toBeGreaterThan(4);
    expect(Object.keys(tally(({ difficulty }) => difficulty))).toEqual(["easy", "hard", "medium"]);
    expect(Object.keys(tally(({ question }) => question.kind)).sort()).toEqual(["matching", "multi_select", "multiple_choice", "ordering"]);
  });

  test("never says that something put off runs when its line is reached", async () => {
    const steps = ["openStore", "readRows", "cleanRows", "writeReport", "closeStore"];
    const { index, files } = await build({
      "go.mod": "module example.org/app\n",
      "steps.go": `package app\n\n${steps.map((name) => `func ${name}(given string) string {\n\treturn given + "${name}"\n}\n`).join("\n")}`,
      "run.go": `package app\n\nfunc Load(path string) string {\n\tstore := openStore(path)\n\tdefer closeStore(store)\n\trows := readRows(store)\n\tclean := cleanRows(rows)\n\treturn writeReport(clean)\n}\n\nfunc Save(path string) string {\n\tdefer func() {\n\t\topenStore(path)\n\t\tcloseStore(path)\n\t}()\n\trows := readRows(path)\n\tclean := cleanRows(rows)\n\treturn writeReport(clean)\n}\n`,
    });
    const asked = ["keating", "another", "third"].flatMap((seed) => buildQuestions(index, files, { seed, count: 400 }).questions).map(({ question }) => question);
    const orders = asked.filter(({ prompt }) => prompt.includes("In which order do these calls come?"));
    expect(orders.length).toBeGreaterThan(0);
    for (const { correctAnswers } of orders) expect(correctAnswers).not.toContain("`closeStore`");
    const firsts = asked.filter(({ prompt }) => /call first\?|the first it calls/.test(prompt));
    expect(firsts.length).toBeGreaterThan(0);
    for (const { choices, correctAnswer } of firsts) expect(choices!.find(({ id }) => id === correctAnswer)!.label).not.toBe("`closeStore`");
  });

  test("gives every stop of the tour questions to ask beside it", async () => {
    const { index, files } = await build(NOTES);
    const tour = buildTour(index, files);
    const { questions } = buildQuestions(index, files, { tour });
    const asked = tour.stops.map((stop) => [stop.kind, questions.filter(({ stopId, code }) => stopId === stop.id && !code).length] as const);
    for (const [kind, count] of asked) expect([kind, count >= (kind === "orientation" ? 0 : kind === "tests" ? 1 : 2)]).toEqual([kind, true]);
    // Without a tour there is nothing to tie a question to.
    expect(new Set(buildQuestions(index, files).questions.map(({ stopId }) => stopId))).toEqual(new Set([null]));
  });

  test("is the same every time, and another seed asks in another way", async () => {
    const { index, files } = await build(NOTES);
    const whole = buildQuestions(index, files);
    expect(JSON.stringify(buildQuestions(index, new Map([...files].reverse())))).toBe(JSON.stringify(whole));
    const other = buildQuestions(index, files, { seed: "tomorrow" });
    const prompts = new Set(whole.questions.map(({ question }) => question.prompt + JSON.stringify(question.choices ?? question.items)));
    expect(other.questions.filter(({ question }) => prompts.has(question.prompt + JSON.stringify(question.choices ?? question.items))).length).toBeLessThan(other.questions.length / 4);
    expect(new Set([...whole.questions, ...other.questions].map(({ id }) => id)).size).toBe(whole.questions.length + other.questions.length);
  });

  test("a shorter bank is the start of a longer one, and kinds can be picked", async () => {
    const { index, files } = await build(NOTES);
    const ids = (options: Parameters<typeof buildQuestions>[2]) => buildQuestions(index, files, options).questions.map(({ id }) => id);
    expect(ids({ count: 12 })).toEqual(ids({}).slice(0, 12));
    expect(ids({ count: 0 })).toEqual([]);
    expect(new Set(buildQuestions(index, files, { kinds: ["trace", "bug-hunt"], count: 20 }).questions.map(({ kind }) => kind))).toEqual(new Set(["trace", "bug-hunt"]));
  });

  test("asks nothing about a file whose text it does not have", async () => {
    const { index, files } = await build(NOTES);
    const some = new Map([...files].filter(([path]) => path === "src/notebook.ts" || path === "src/cli.ts"));
    const { questions } = buildQuestions(index, some);
    expect(questions.length).toBeGreaterThan(3);
    expect(new Set(questions.flatMap(({ citations }) => citations.map(({ path }) => path)))).toEqual(new Set(["src/notebook.ts", "src/cli.ts"]));
    expect(buildQuestions(index, new Map()).questions).toEqual([]);
  });
});

test("any repository gets a valid bank with true keys", async () => {
  await fc.assert(fc.asyncProperty(randomRepository, fc.string({ maxLength: 8 }), async (contents, seed) => {
    const { index, files } = await build(contents, "random");
    const bank = buildQuestions(index, files, { seed, tour: buildTour(index, files) });
    expect(validateQuestionBank(bank)).toBe(true);
    expect(bank.questions.flatMap(createOracle(index, files))).toEqual([]);
  }), { numRuns: 60 });
}, 60_000);

async function changesTo(path: string, text: string) {
  const { index, files } = await build({ [path]: text });
  const project = projectOf(index, files);
  const examiner = new Examiner(project, "seed", [0]);
  return project.symbols(0).flatMap((symbol) => mutationsOf(examiner, { file: 0, symbol }).map((mutation) => ({ ...mutation, symbol })));
}

test.each(MUTATION_SAMPLES)("changes %s only where the result is wrong", async (path, text, changed) => {
  expect((await changesTo(path, text)).map(({ line, operator, mutated }) => `${line} ${operator}: ${mutated.trim()}`)).toEqual([...changed]);
});

test.each([...LANGUAGES.map(([extension, text]) => [`sample.${extension}`, text] as const), ...MUTATION_SAMPLES.map(([path, text]) => [path, text] as const)])("every change made to %s touches one line and keeps the file whole", async (path, text) => {
  const outline = (content: string) => JSON.stringify(analyseText(path, content).facts.symbols.map(({ name, kind, line, endLine, parent }) => [name, kind, line, endLine, parent]));
  const loose = (content: string) => { const { code, partner } = readCode(path, content, languageOfPath(path) ?? ""); return [...code].filter((char, at) => "()[]{}".includes(char) && partner[at] === -1).length; };
  const lines = text.split("\n");
  for (const { symbol, line, original, mutated, told } of await changesTo(path, text)) {
    expect(line).toBeGreaterThanOrEqual(symbol.line);
    expect(line).toBeLessThanOrEqual(symbol.endLine);
    expect(lines[line - 1]).toBe(original);
    expect(mutated).not.toBe(original);
    expect(mutated).not.toContain("\n");
    expect(told).toMatch(/^[a-z`].*[^.]$/);
    const changed = lines.map((one, row) => row === line - 1 ? mutated : one).join("\n");
    expect(outline(changed)).toBe(outline(text));
    expect(loose(changed)).toBe(loose(text));
  }
});

test("a bug near the end of a long function lies inside the lines that are shown", async () => {
  const filler = Array.from({ length: 70 }, (_, at) => `  total += weigh(items[${at}], "${at}");`);
  const text = ["/** Adds up what the items weigh, up to a limit. */", "export function totalWeight(items: string[], limit: number): number {", "  let total = 0;", ...filler, "  if (total >= limit) return limit;", "  return total;", "}", ""].join("\n");
  const { index, files } = await build({ "src/weight.ts": text });
  const hunts = buildQuestions(index, files, { kinds: ["bug-hunt"], count: 50 }).questions;
  expect(hunts.length).toBeGreaterThan(0);
  for (const { code, mutation } of hunts) {
    expect(code!.text.split("\n")).toHaveLength(40);
    expect(code!.text.split("\n")[mutation!.line - code!.startLine]).toBe(mutation!.mutated);
  }
  expect(hunts.some(({ mutation }) => mutation!.line === 74)).toBe(true);
});

test("an order is asked for only when no other one fits", () => {
  const leads = (...edges: string[]) => (from: string, to: string) => edges.includes(from + to);
  expect(isOnlyOrder(["a", "b", "c"], leads("ab", "bc"))).toBe(true);
  expect(isOnlyOrder(["a", "b", "c"], leads("ab", "bc", "ac"))).toBe(true);
  expect(isOnlyOrder(["a", "b", "c"], leads("ab", "bc", "ac", "cb"))).toBe(false);
  expect(isOnlyOrder(["a", "b", "c"], leads("ab"))).toBe(false);
});
