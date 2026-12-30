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
import { askAbout, buildQuestions } from "../shared/codebase/questions.js";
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

/** The questions of one form about one function, with the right answer first. */
async function asked(form: string, name: string, files: Readonly<Record<string, string>>) {
  const { index, files: texts } = await build(files);
  const project = projectOf(index, texts);
  const examiner = new Examiner(project, "seed", index.files.flatMap(({ category }, at) => category === "source" ? [at] : []));
  return index.files.flatMap((_, file) => project.symbols(file).filter((symbol) => symbol.name === name).flatMap((symbol) => askAbout(examiner, { file, symbol }, false))).filter((one) => one.form === form)
    .map(({ code, question: { prompt, explanation = "", choices = [], correctAnswer, correctAnswers = [] } }) => ({ code, prompt, explanation, right: choices.filter(({ id }) => id === correctAnswer || correctAnswers.includes(id)).map(({ label }) => label), labels: choices.map(({ label }) => label) }));
}

describe("a function is asked about only for what it does itself", () => {
  const TOOLS = `def abort():\n    print("no")\n\ndef option(name):\n    print(name)\n\ndef confirm(text):\n    print(text)\n\ndef finish(text):\n    print(text)\n`;
  test("the calls of a function that it only defines are not its own", async () => {
    const files = { "pkg/tools.py": TOOLS, "pkg/ask.py": `from .tools import abort, confirm, finish, option\n\ndef confirming(names):\n    """Ask before going on."""\n    def callback(value):\n        if not value:\n            abort()\n    found = option(callback)\n    finish(found)\n    return confirm(found)\n` };
    const [first] = await asked("first", "confirming", files);
    expect(first!.right).toEqual(["`option`"]);
    expect(first!.labels).not.toContain("`abort`");
    expect((await asked("calls", "confirming", files)).flatMap(({ labels }) => labels)).not.toContain("`abort`");
    expect((await asked("who", "abort", files)).flatMap(({ right }) => right)).not.toContain("`confirming`");
  });

  test("nothing is asked about the first call when a function is handed over before it", async () => {
    const files = { "src/tools.ts": ["load", "clean", "store", "count", "rank"].map((name) => `export function ${name}(row: string) {\n  return row;\n}\n`).join("\n"), "src/run.ts": `import { clean, load, store } from "./tools.js";\n\nexport function runAll(rows: string[]) {\n  rows.forEach((row) => {\n    load(row);\n  });\n  clean("a");\n  return store("b");\n}\n` };
    expect(await asked("first", "runAll", files)).toEqual([]);
    expect((await asked("calls", "runAll", files))[0]!.right.sort()).toEqual(["`clean`", "`load`", "`store`"]);
  });

  test("a `return` in a callback ends the callback, and a `break` in a `switch` no loop", async () => {
    const files = { "src/use.ts": `export function useAll(fns: Array<() => void>, path: string) {\n  if (!path) return "nowhere";\n  fns.forEach(function (fn) {\n    if (!fn) {\n      return path;\n    }\n    fn();\n  });\n  for (const fn of fns) {\n    if (fn.length > 2) continue;\n    switch (fn.name) {\n      case "a":\n        if (path.length > 9) break;\n        fn();\n    }\n  }\n  return "done";\n}\n` };
    const found = await asked("outcome", "useAll", files);
    expect(found.map(({ prompt, right, explanation }) => [/checks `(.*?)` on/.exec(prompt)![1], right[0], explanation.includes("Nothing below it runs")])).toEqual([["!path", 'It returns `"nowhere"`.', true], ["fn.length > 2", "It skips the rest of this round of the loop.", false]]);
  });

  test("handing back nothing is no wrong answer where it is the same as the right one", async () => {
    const python = await asked("outcome", "keep", { "pkg/keep.py": `def keep(book, books):\n    if book in books:\n        return\n    books.append(book)\n    return None\n` });
    expect(python[0]!.right).toEqual(["It returns at once, with nothing to hand back."]);
    expect(python[0]!.labels).not.toContain("It returns `None`.");
    const ruby = await asked("outcome", "clear", { "lib/drawer.rb": `class Drawer\n  def clear(coins)\n    return nil if coins.size == 0\n    return if coins.size > 100\n    coins.clear\n  end\nend\n` });
    expect(ruby.length).toBeGreaterThan(0);
    for (const { labels } of ruby) { expect(labels.filter((label) => /nil|nothing to hand back/.test(label))).toHaveLength(1); expect(labels.join()).not.toContain(" if "); }
  });
});

describe("a question about a condition shows the code down to it, with what follows left blank", () => {
  const labelsOf = (found: ReadonlyArray<{ labels: string[] }>) => found.flatMap(({ labels }) => labels);

  test("the lines are those of the file, and none of them gives the answer", async () => {
    const files = { "src/rank.ts": `const LIMIT = 9;\n\n/** Returns an empty list when there is nothing to rank. */\nexport function rankAll(notes: string[], words: string[]) {\n  const wanted = words.filter(Boolean);\n  if (!wanted.length) return []; // nothing to rank\n  if (notes.length > LIMIT) {\n    throw new RangeError("too many notes");\n  }\n  return notes.map((note) => note.length);\n}\n` };
    const [empty, many] = await asked("outcome", "rankAll", files);
    expect(empty!.code).toEqual({ path: "src/rank.ts", language: "typescript", startLine: 4, text: "export function rankAll(notes: string[], words: string[]) {\n  const wanted = words.filter(Boolean);\n  if (!wanted.length) ______" });
    expect(many!.code!.text).toEndWith("  if (notes.length > LIMIT) {\n    ______");
    // Something stands in the gap, no loop is there to go on with, and one error is enough.
    for (const label of ["It carries on with the line below.", "It leaves the loop.", "It skips the rest of this round of the loop."]) expect(labelsOf([empty!, many!])).not.toContain(label);
    expect(empty!.labels).toContain('It throws `RangeError("too many notes")`.');
    expect(empty!.labels).not.toContain("It throws an error.");
  });

  test("a docstring is left out, for it may say what comes back", async () => {
    const [found] = await asked("outcome", "keep", { "pkg/keep.py": `def keep(book: str, books: dict[str, int]) -> int | None:\n    """Put a book on the shelf: returns None when it is there already.\n\n    More words.\n    """\n    # Look first.\n    known = books.get(book)\n    if known:\n        return None\n    books[book] = 1\n    return books[book]\n` });
    expect(found!.code).toMatchObject({ startLine: 7, text: "    known = books.get(book)\n    if known:\n        ______" });
    const [plain] = await asked("outcome", "keep", { "pkg/keep.py": `def keep(book, books):\n    if book in books:\n        return 1\n    books.append(book)\n    return 2\n` });
    expect(plain!.code).toMatchObject({ startLine: 1, text: "def keep(book, books):\n    if book in books:\n        ______" });
  });

  test("both ways out are blank where one line holds them, and the condition stays where it stands", async () => {
    const [script] = await asked("outcome", "nameOf", { "src/name.ts": `export function nameOf(isNew: boolean, name: string) {\n  return isNew ? name.trim() : name;\n}\n\nexport function other(name: string) {\n  if (!name) return null;\n  return name.length;\n}\n` });
    expect(script!.code!.text).toEndWith("\n  return isNew ? ______ : ______");
    expect(script!.right).toEqual(["It returns `name.trim()`."]);
    expect(script!.labels.filter((label) => !label.startsWith("It returns `"))).toEqual([]);
    const [python] = await asked("outcome", "name_of", { "pkg/name.py": `def name_of(is_new, name):\n    return name.strip() if is_new else name\n\ndef other(name):\n    if not name:\n        return None\n    return len(name)\n` });
    expect(python!.code!.text).toEndWith("\n    return ______ if is_new else ______");
    const [ruby] = await asked("outcome", "clear", { "lib/drawer.rb": `class Drawer\n  def clear(coins)\n    return [] if coins.size > 100\n    coins.clear\n  end\nend\n` });
    expect(ruby!.code!.text).toEndWith("\n    ______ if coins.size > 100");
  });

  test("of a long function it shows a stretch that begins where one begins", async () => {
    const long = (gap: string) => ({ "src/long.ts": `export function walk(rows: string[]) {\n${Array.from({ length: 30 }, (_, at) => at === 14 ? gap : `  rows.push("${at}");\n`).join("")}  if (rows.length > 40) {\n    return "long";\n  }\n  return "short";\n}\n` });
    const [parted] = await asked("outcome", "walk", long("\n"));
    expect([parted!.code!.startLine, parted!.code!.text.split("\n")[0]]).toEqual([17, '  rows.push("15");']);
    const [nested] = await asked("outcome", "walk", long('  rows.push(\n    "a",\n    "b",\n  );\n'));
    expect([nested!.code!.startLine, nested!.code!.text.split("\n")[0]]).toEqual([20, '  rows.push("15");']);
    for (const { code } of [parted!, nested!]) { expect(code!.text.split("\n").length).toBeLessThanOrEqual(20); expect(code!.text).toEndWith("  if (rows.length > 40) {\n    ______"); }
  });
});

test("what has to be given to create something leaves out what a call may leave out", async () => {
  const [python] = await asked("arguments", "__init__", { "nn.py": `class Neuron:\n    def __init__(self, nin, nonlin=True):\n        self.nin = nin\n\nclass Layer:\n    def __init__(self, nin, nout, **kwargs):\n        self.nin = nin\n\ndef scale(rows, by):\n    return rows\n\ndef train(model, steps):\n    return model\n` });
  expect([python!.right, python!.labels.includes("`nin` and `nonlin`")]).toEqual([["`nin`"], true]);
  expect(python!.explanation).toEndWith("A call may leave out `nonlin`.");
  const [script] = await asked("arguments", "constructor", { "src/error.ts": `export class NetworkError extends Error {\n  constructor(request: Request, options?: { cause: Error }) {\n    super("no");\n  }\n}\nexport function send(request: Request, body: string) {\n  return body;\n}\nexport function read(path: string, limit: number) {\n  return path;\n}\n` });
  expect(script!.right).toEqual(["`request`"]);
});

test("a folder is no wrong answer when a folder in it is the right one, or when it lies in the one asked about", async () => {
  const uses = (name: string, ...from: string[]) => `${from.map((path) => `import { ${path.split("/").pop()} } from "${path}.js";`).join("\n")}\n\nexport function ${name}(a: number) {\n  return ${from.map((path) => `${path.split("/").pop()}(a)`).join(" + ") || "a"};\n}\n`;
  const { index: built, files } = await build({
    "src/base/one.ts": uses("one"), "src/base/deep/two.ts": uses("two"), "src/app/run.ts": uses("run", "../base/one"), "src/app/inner/walk.ts": uses("walk", "../../base/deep/two"), "src/shop/buy.ts": uses("buy", "../base/deep/two"),
    "src/mail/send.ts": uses("send", "../time/clock"), "src/time/clock.ts": uses("clock"), "src/draw/line.ts": uses("line", "../time/clock"),
  });
  // So few files are one module; here every folder is one.
  const paths = [...new Set(built.files.map(({ path }) => path.slice(0, path.lastIndexOf("/"))))];
  const own = built.files.map(({ path }) => paths.indexOf(path.slice(0, path.lastIndexOf("/"))));
  const index = { ...built, files: built.files.map((file, at) => ({ ...file, module: own[at]! })), modules: paths.map((path, module) => ({ ...built.modules[0]!, path, dependsOn: [...new Set(built.files.flatMap(({ imports }, at) => own[at] === module ? imports.map(({ to }) => own[to]!) : []))].filter((to) => to !== module).map((to) => ({ to, edges: 1 })) })) };
  const examiner = new Examiner(projectOf(index, files), "seed", index.files.map((_, at) => at));
  const read = (path: string, isReversed: boolean) => { const { choices = [], correctAnswer } = examiner.dependsOnModule(paths.indexOf(path), isReversed)?.question ?? {}; return choices.map(({ id, label }) => `${id === correctAnswer ? "+" : "-"}${label.replaceAll("`", "")}`).sort(); };
  // `src/shop` uses `src/base/deep`, which lies in `src/base`.
  expect(read("src/base", true)).toEqual(["+src/app", "-src/draw", "-src/mail", "-src/time"]);
  expect(read("src/base/deep", true)[0]).toMatch(/^\+src\/(?:app\/inner|shop)$/);
  expect(read("src/base/deep", true)).not.toContain("-src/app");
});

test("two files that need each other are not said to need each other one way only", async () => {
  const uses = (name: string, ...from: string[]) => `${from.map((one) => `import { ${one} } from "./${one}.js";\n`).join("")}\nexport function ${name}(a: number): number {\n  return ${from.map((one) => `${one}(a)`).join(" + ") || "a"};\n}\n`;
  const explained = async (...back: string[]) => {
    const { index, files } = await build({ "src/walk.ts": uses("walk", "step"), "src/step.ts": uses("step", ...back), "src/run.ts": uses("run", "walk"), "src/jump.ts": uses("jump", "walk"), "src/rest.ts": uses("rest") });
    const examiner = new Examiner(projectOf(index, files), "seed", index.files.map((_, at) => at));
    return examiner.dependsOnFile(index.files.findIndex(({ path }) => path === "src/walk.ts"))!.question.explanation;
  };
  expect(await explained()).toContain("The dependence never runs the other way round.");
  expect(await explained("walk")).not.toContain("other way round");
});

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
