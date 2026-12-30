/** A course made from an index: it asks only what the code settles, never shows an answer before asking, and fits one file as well as a thousand. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { gradeQuestionResponse } from "../packages/learner-contracts/src/objective-quiz.js";
import type { UiQuestion, UiQuestionGroupResponse } from "../packages/learner-contracts/src/ui.js";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { arrange, callOrder, impact, longestChain, reading, readingOfExample, trace, whereIs, whoCalls, type Maker } from "../shared/codebase/course-activities.js";
import { CourseCode, type Site } from "../shared/codebase/course-code.js";
import { literalArguments, tryIt } from "../shared/codebase/course-try.js";
import {
  arrowKey, buildCourse, courseLessons, courseProblems, givesAway, gradeArrange, gradeImpact, gradeWire, isChecked, lessonOfStop, minutesFor, overlaps, passMark, restsOn, shows, stopsTaught, studyTime, unitActivities, validateCodebaseCourse,
  type ArrangeActivity, type CheckedActivity, type CodeActivity, type CodebaseCourse, type CourseUnit, type TraceActivity,
} from "../shared/codebase/course.js";
import { seededRandom, shortHash } from "../shared/codebase/hash.js";
import { buildQuestions } from "../shared/codebase/questions.js";
import { createMemorySource } from "../shared/codebase/source.js";
import { buildTour } from "../shared/codebase/tour.js";
import type { CodebaseIndex, CodebaseTour, QuestionBank, TourStopKind } from "../shared/codebase/types.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { RUNNABLE_NOTES } from "./fixtures/codebase/runnable-notes.js";

const build = (files: Readonly<Record<string, string>>, name = "sample") => buildCodebaseIndex(createMemorySource({ files, name }));
const kindsOf = (activities: readonly CodeActivity[]) => activities.map((one) => one.kind);
/** The name a choice shows as code. */
const named = (label: string) => label.replace(/`/g, "");

/** A repository that hangs together: every file does a little work and hands the rest to files before it. */
function synthetic(files: number, folders: number, functions: number, seed: string, language: "ts" | "py" = "ts"): Record<string, string> {
  const random = seededRandom(seed);
  const pick = (below: number) => Math.floor(random() * below);
  const verbs = ["read", "fold", "merge", "score", "route", "clean", "count", "split", "store", "match"];
  const nouns = ["Note", "Order", "Page", "Token", "Queue", "Row", "User", "Path", "Frame", "Index"];
  const made: Record<string, string> = {
    "README.md": "# Sample\n\nSample works through rows and keeps what it finds.\n",
    ...(language === "ts" ? { "package.json": `{ "name": "sample", "main": "src/area0/file0.ts" }\n` } : { "pyproject.toml": `[project]\nname = "sample"\n` }),
  };
  const known: Array<{ file: number; name: string }> = [];
  const folderOf = (file: number) => `area${file % folders}`;
  for (let file = files - 1; file >= 0; file -= 1) {
    const uses = known.length ? [...new Set(Array.from({ length: 1 + pick(3) }, () => known[pick(known.length)]!))] : [];
    const names = Array.from({ length: functions }, (_, at) => `${verbs[pick(10)]}${nouns[pick(10)]}${file}x${at}`);
    const calls = uses.map(({ name }) => name);
    if (language === "ts") {
      const imports = uses.map((use) => `import { ${use.name} } from "${folderOf(use.file) === folderOf(file) ? "." : `../${folderOf(use.file)}`}/file${use.file}.js";`);
      made[`src/${folderOf(file)}/file${file}.ts`] = `${imports.join("\n")}\n\n${names.map((name, at) => `/** Works out part ${at} of what area ${file} keeps for ${nouns[pick(10)]!.toLowerCase()} number ${pick(90)}. */
export function ${name}(rows: number[], limit: number): number {
  if (rows.length > limit) throw new Error("too many");
  const kept = rows.filter((row) => row > ${pick(9)});
  const total = kept.reduce((sum, row) => sum + row, ${at});
${[...calls, ...names.slice(0, at)].slice(0, 3).map((call, row) => `  const part${row} = ${call}(kept, total + ${row});`).join("\n")}
  const result = total + ${Math.min(3, calls.length + at) > 0 ? "part0" : "limit"};
  return result * ${1 + pick(5)};
}
`).join("\n")}`;
    } else {
      const imports = uses.map((use) => `from sample.${folderOf(use.file)}.file${use.file} import ${use.name}`);
      made[`sample/${folderOf(file)}/file${file}.py`] = `${imports.join("\n")}\n\n\n${names.map((name, at) => `def ${name}(rows, limit):
    """Work out part ${at} of what area ${file} keeps for ${nouns[pick(10)]!.toLowerCase()} number ${pick(90)}."""
    if len(rows) > limit:
        raise ValueError("too many")
    kept = [row for row in rows if row > ${pick(9)}]
    total = sum(kept) + ${at}
${[...calls, ...names.slice(0, at)].slice(0, 3).map((call, row) => `    part${row} = ${call}(kept, total + ${row})`).join("\n")}
    result = total + ${Math.min(3, calls.length + at) > 0 ? "part0" : "limit"}
    return result * ${1 + pick(5)}
`).join("\n\n")}`;
    }
    for (const name of names) known.push({ file, name });
  }
  for (let file = 0; file < Math.min(files, 6); file += 1) {
    const { name } = known.find((one) => one.file === file)!;
    if (language === "ts") made[`test/file${file}.test.ts`] = `import { ${name} } from "../src/${folderOf(file)}/file${file}.js";\n\ntest("adds up", () => {\n  const rows = [1, 20, 30];\n  const total = ${name}(rows, 5);\n  expect(total).toBeGreaterThan(0);\n  expect(${name}([12, 14], 9)).toBeGreaterThan(3);\n});\n`;
    else made[`tests/test_file${file}.py`] = `from sample.${folderOf(file)}.file${file} import ${name}\n\n\ndef test_adds_up():\n    rows = [1, 20, 30]\n    total = ${name}(rows, 5)\n    assert total > 0\n    assert ${name}([12, 14], 9) > 3\n`;
  }
  return made;
}

/** What someone who knows the code would answer. */
function rightAnswer(question: UiQuestion): UiQuestionGroupResponse {
  const questionId = question.id;
  switch (question.kind) {
    case "multiple_choice": return { questionId, type: "choice", optionIds: [question.correctAnswer!] };
    case "multi_select": return { questionId, type: "choice", optionIds: [...question.correctAnswers!] };
    case "matching": return { questionId, type: "rows", rows: question.items!.map((item, at) => ({ item, optionId: question.correctMatches![at]! })) as never };
    case "ordering": return { questionId, type: "order", items: [...question.correctAnswers!] };
    default: throw new Error(`No answer known for ${question.kind}.`);
  }
}
function creditOf(activity: CheckedActivity, right: boolean): number {
  switch (activity.kind) {
    case "question": return right ? gradeQuestionResponse(activity.question.question, rightAnswer(activity.question.question))! : 0;
    case "arrange": return gradeArrange(activity, right ? activity.order : activity.blocks.map((block) => block.id));
    case "impact": return gradeImpact(activity, activity.candidates.filter(({ use }) => Boolean(use) === right).map(({ path }) => path));
    case "wire": return gradeWire(activity, right ? activity.missing : []);
  }
}

/** Everything a course promises, checked against the texts it was made from. */
function expectSoundCourse(course: CodebaseCourse, index: CodebaseIndex, files: ReadonlyMap<string, string>): void {
  expect(validateCodebaseCourse(JSON.parse(JSON.stringify(course)))).toBe(true);
  expect(courseProblems(course, index, files)).toEqual([]);
  const everything = course.units.flatMap(unitActivities);
  // Every citation is real, read here without the code that made it.
  for (const range of everything.flatMap((one) => [...shows(one), ...restsOn(one)])) {
    const lines = files.get(range.path)?.split("\n");
    expect(lines).toBeDefined();
    expect(range.startLine).toBeGreaterThanOrEqual(1);
    expect(range.endLine).toBeLessThanOrEqual(lines!.length);
    if ("excerptHash" in range) expect(range.excerptHash).toBe(shortHash(lines!.slice(range.startLine - 1, range.endLine).join("\n")));
  }
  for (const { lesson } of courseLessons(course)) {
    expect(lesson.activities.some((one) => one.kind !== "read" && one.kind !== "cards")).toBe(true);
    expect(lesson.minutes).toBeLessThanOrEqual(10);
    lesson.activities.forEach((one, at) => {
      // One line of a function does not show the order of its steps.
      const shown = lesson.activities.slice(0, at).flatMap(shows).filter((range) => one.kind !== "arrange" || range.endLine > range.startLine);
      for (const range of shown) expect(restsOn(one).some((line) => overlaps(range, line))).toBe(false);
    });
  }
  // Nothing is asked twice, in a unit, its checkpoint or anywhere else.
  expect(new Set(everything.map((one) => one.id)).size).toBe(everything.length);
  for (const unit of course.units) {
    expect(unit.lessons.length).toBeGreaterThan(0);
    expect(unit.checkpoint.length).toBeGreaterThan(0);
    for (const set of unit.checkpoint) {
      expect(set.activities.length).toBeGreaterThanOrEqual(3);
      const credit = (right: boolean) => set.activities.reduce((sum, one) => sum + creditOf(one, right), 0);
      expect(credit(true)).toBe(set.activities.length);
      expect(credit(true)).toBeGreaterThanOrEqual(passMark(set.activities.length));
      expect(credit(false)).toBeLessThan(passMark(set.activities.length));
    }
  }
}

describe("a course for a small project", () => {
  test("has units for finding the way, following the code, its tests and a change", async () => {
    const { index, files } = await build(NOTES, "jotter");
    const course = buildCourse(index, files);
    expectSoundCourse(course, index, files);
    expect(course.units.map((unit) => unit.kind)).toEqual(["orientation", "path", "part", "change"]);
    const path = course.units.find((unit) => unit.kind === "path")!;
    const followed = path.lessons[0]!.activities[0] as TraceActivity;
    expect(followed.kind).toBe("trace");
    // The name that leads on is nowhere on the screen while it is asked for.
    for (const step of followed.steps) {
      const right = named(step.choices.find((choice) => choice.id === step.answer)!.label);
      expect(step.code.text).not.toMatch(new RegExp(`(?<![\\w$])${right}(?![\\w$])`));
      expect(files.get(step.citation.path)!.split("\n")[step.line - 1]).toContain(right);
    }
  });

  test("says what a lesson holds, and names units after what they teach", async () => {
    const { index, files } = await build(NOTES, "jotter");
    for (const { unit, lesson } of courseLessons(buildCourse(index, files))) {
      expect(lesson.aim).toMatch(/^[A-Z].*\.$/);
      expect(unit.outcome).not.toMatch(/\.$|undefined|null/);
      expect(lesson.title).not.toMatch(/undefined|null/);
      // Where a trace ends is the answer to its last step.
      for (const one of lesson.activities) if (one.kind === "trace") for (const words of [lesson.title, lesson.aim, unit.outcome]) expect(words).not.toContain(`\`${one.end.symbol}\``);
    }
  });

  test("the lesson about one run begins with following it, whatever other units would like to ask", async () => {
    const { index, files } = await build(RUNNABLE_NOTES, "jotter");
    const tour = buildTour(index, files);
    for (const seed of ["keating", "another", "third"]) {
      const { units } = buildCourse(index, files, { tour, questions: buildQuestions(index, files, { tour }), seed });
      expect(kindsOf(units.find((unit) => unit.kind === "path")!.lessons[0]!.activities)[0], seed).toBe("trace");
    }
  });

  test("a program that answers requests is followed from one, and what is read lies on the way", async () => {
    const files = synthetic(18, 3, 3, "requests");
    const [first, second] = Object.entries(files).flatMap(([path, text]) => /^src\/area\d\/file[1-9]\.ts$/.test(path) && /= \w+\(kept/.test(text) ? [{ path, name: /export function (\w+)/.exec(text)![1]! }] : []);
    const handler = (method: string, { path, name }: { path: string; name: string }) => `import { ${name} } from "../../../${path.replace(/^src\//, "").replace(/\.ts$/, ".js")}";\n\nexport async function ${method}(request: Request) {\n  const rows: number[] = await request.json();\n  if (!rows.length) return new Response("empty", { status: 400 });\n  const total = ${name}(rows, 9);\n  return Response.json({ total });\n}\n`;
    for (const [folder, method, target] of [["notes", "POST", first!], ["pages", "GET", second!], ["users", "PUT", second!]] as const) files[`src/app/api/${folder}/route.ts`] = handler(method, target);
    const { index, files: texts } = await build(files);
    const course = buildCourse(index, texts, { tour: buildTour(index, texts) });
    expectSoundCourse(course, index, texts);
    const path = course.units.find((unit) => unit.kind === "path")!;
    expect(path.title).toBe("Follow one request from start to end");
    const [followed, ...rest] = path.lessons.flatMap((lesson) => lesson.activities);
    const { steps, end } = followed as TraceActivity;
    expect(steps[0]!.symbol).toMatch(/^(?:GET|POST|PUT)$/);
    // Or one call away from it.
    const code = new CourseCode(index, texts);
    const way = [...steps, end].map(({ citation }) => code.functionAt(code.file(citation.path)!, citation.startLine)!);
    const near = new Set([...way, ...way.flatMap((site) => code.calls(site).map(({ target }) => target))].map(({ file }) => index.files[file]!.path));
    const read = rest.flatMap((one) => one.kind === "read" ? [one.citation.path] : []);
    expect(read.length).toBeGreaterThan(0);
    for (const one of read) expect(near).toContain(one);
  });

  test("another seed asks other questions about the same units", async () => {
    const { index, files } = await build(synthetic(12, 3, 3, "seeds"));
    const [one, other] = ["one", "other"].map((seed) => buildCourse(index, files, { seed }));
    expect(other!.units.map((unit) => unit.id)).toEqual(one!.units.map((unit) => unit.id));
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(one));
    expectSoundCourse(other!, index, files);
  });
});

describe("whatever the repository", () => {
  test("the course is sound, and the same every time", async () => {
    await fc.assert(fc.asyncProperty(
      fc.record({ files: fc.integer({ min: 1, max: 18 }), folders: fc.integer({ min: 1, max: 4 }), functions: fc.integer({ min: 1, max: 4 }), seed: fc.string({ maxLength: 8 }), language: fc.constantFrom("ts" as const, "py" as const) }),
      async ({ files: count, folders, functions, seed, language }) => {
        const { index, files } = await build(synthetic(count, folders, functions, seed, language));
        const course = buildCourse(index, files, { seed });
        expectSoundCourse(course, index, files);
        expect(JSON.stringify(buildCourse(index, files, { seed }))).toBe(JSON.stringify(course));
        // The order in which texts arrive makes no difference.
        expect(JSON.stringify(buildCourse(index, new Map([...files].reverse()), { seed }))).toBe(JSON.stringify(course));
      },
      // Three files whose README, manifest and names give nothing to ask about.
    ), { numRuns: 30, examples: [[{ files: 3, folders: 1, functions: 2, seed: " ", language: "ts" }]] });
  }, 60_000);

  test("one file gets a course of a size that fits it, or none", async () => {
    const { index, files } = await build({ "README.md": "# Tiny\n", "index.ts": `export const add = (a: number, b: number) => a + b;\n` }, "tiny");
    const course = buildCourse(index, files);
    expect(course.units).toEqual([]);
    expect(course.promise).toContain("too little code");
    expect(validateCodebaseCourse(course)).toBe(true);
    const single = await build({ "README.md": "# Single\n\nOne file.\n", "lib.ts": synthetic(1, 1, 9, "single")["src/area0/file0.ts"]! }, "single");
    const small = buildCourse(single.index, single.files);
    expectSoundCourse(small, single.index, single.files);
    expect(small.units.length).toBeGreaterThan(0);
    expect(small.units.length).toBeLessThanOrEqual(3);
  });

  test("a repository without any code gets an empty course", async () => {
    const { index, files } = await build({ "README.md": "# Words\n\nOnly words.\n", "docs/a.md": "# A\n" }, "words");
    expect(buildCourse(index, files).units).toEqual([]);
  });

  test("a thousand files still make eight units at most, in a few seconds", async () => {
    const { index, files } = await build(synthetic(1000, 40, 3, "large"));
    const started = performance.now();
    const course = buildCourse(index, files);
    expect(performance.now() - started).toBeLessThan(8000);
    expect(course.units.length).toBeGreaterThanOrEqual(4);
    expect(course.units.length).toBeLessThanOrEqual(8);
    expect(courseLessons(course).length).toBeLessThanOrEqual(32);
    expectSoundCourse(course, index, files);
  }, 60_000);
});

describe("a tour and a question bank", () => {
  /** Stops over real functions, one of each kind the tour has. */
  function tourOf(index: CodebaseIndex, files: ReadonlyMap<string, string>): CodebaseTour {
    const code = new CourseCode(index, files);
    const kinds: TourStopKind[] = ["orientation", "layout", "entry", "spine", "spine", "module", "module", "cross-cutting", "tests", "change"];
    const sites = index.files.flatMap((file, at) => file.category === "source" ? code.functions(at) : []);
    return {
      schemaVersion: 1, repo: { owner: null, name: index.repo.name, sha: index.repo.sha },
      stops: kinds.map((kind, at) => {
        const site = sites[at * 2]!;
        const { path } = index.files[site.file]!;
        const file = kind === "orientation" ? index.files.findIndex((one) => one.path === "README.md") : site.file;
        const [from, to] = kind === "orientation" ? [1, 3] : [site.symbol.line, site.symbol.endLine];
        return {
          id: `stop-${at}`, kind, title: `Stop ${at}`, path: index.files[file]!.path, startLine: from, endLine: to, symbols: kind === "orientation" ? [] : [site.symbol.name], why: "Read this.",
          module: index.modules[index.files[file]!.module]!.path, prerequisites: [], next: [], citation: code.cite(file, from, to)!, excerpt: files.get(path)!.split("\n").slice(from - 1, to).join("\n"),
        };
      }),
    };
  }

  test("a stop is read where its file belongs, so an old link finds it, or in no lesson at all", async () => {
    const { index, files } = await build(synthetic(24, 4, 3, "tour"));
    const tour = tourOf(index, files);
    const course = buildCourse(index, files, { tour });
    expectSoundCourse(course, index, files);
    const read = tour.stops.flatMap((stop) => { const found = lessonOfStop(course, stop.id); return found ? [{ stop, ...found }] : []; });
    expect(read.map(({ stop }) => stop.kind)).toEqual(expect.arrayContaining(["orientation", "layout"]));
    for (const { stop, unit, lesson } of read) {
      expect(lesson.activities.some((one) => one.kind === "read" && one.stopId === stop.id)).toBe(true);
      if (stop.kind === "orientation" || stop.kind === "layout") expect(unit.kind).toBe("orientation");
      if (unit.kind === "part") expect(unit.modules).toContain(stop.module);
    }
    expect(lessonOfStop(course, "nowhere")).toBeNull();
    // What is marked as part of the course is what a lesson reads, and nothing else.
    expect(stopsTaught(course, tour).map(({ id }) => id).sort()).toEqual(read.map(({ stop }) => stop.id).sort());
    expect(stopsTaught(course, tour)[0]).toEqual(read[0]!.stop);
    expect(stopsTaught(course, { stops: [] })).toEqual([]);
    // The film of a unit shows what its lessons have the learner read.
    expect(course.units.flatMap((unit) => unit.film ?? []).sort()).toEqual(read.map(({ stop }) => stop.id).sort());
    // Of a tour made for the repository, lessons read most.
    const { stops } = buildTour(index, files);
    const taught = buildCourse(index, files, { tour: { ...tour, stops } });
    expect(stops.filter((stop) => lessonOfStop(taught, stop.id)).length).toBeGreaterThan(stops.length / 2);
  });

  test("an export without a name is called the same wherever a learner meets it", async () => {
    const named = synthetic(14, 2, 3, "nameless");
    const first = Object.entries(named).flatMap(([path, text]) => path.startsWith("src/") ? [/export function (\w+)/.exec(text)![1]!] : []);
    const nameless = Object.fromEntries(Object.entries(named).map(([path, text]) => [path, first.reduce((made, name) => made.replace(`export function ${name}(`, "export default function (").replace(`import { ${name} }`, `import ${name}`), text)]));
    const { index, files } = await build(nameless);
    const tour = buildTour(index, files);
    const questions = buildQuestions(index, files, { tour });
    // The index, the tour and the bank can only say "default".
    expect(JSON.stringify([tour, questions])).toContain("`default`");
    const course = buildCourse(index, files, { tour, questions });
    expectSoundCourse(course, index, files);
    expect(JSON.stringify(course)).not.toMatch(/`default[`.]/);
    expect(JSON.stringify(course)).toMatch(/`file\d+`/);
  });

  test("bank questions are asked at most once, and a lesson never follows the lines that answer them", async () => {
    const { index, files } = await build(synthetic(16, 3, 3, "bank"));
    const code = new CourseCode(index, files);
    const bank: QuestionBank = {
      schemaVersion: 1, repo: { owner: null, name: index.repo.name, sha: index.repo.sha }, seed: "bank",
      questions: index.files.flatMap((file, at) => file.category !== "source" ? [] : code.functions(at).map((site, row) => ({
        id: `bank-${at}-${row}`, kind: "read" as const, difficulty: "medium" as const, stopId: null, module: index.modules[file.module]!.path, citations: [code.citeSite(site)!],
        code: code.excerpt(at, site.symbol.line, site.symbol.endLine)!,
        question: { id: `bank-${at}-${row}`, kind: "multiple_choice" as const, level: "comprehension" as const, prompt: `What does \`${site.symbol.name}\` refuse?`, choices: [{ id: "a", label: "Too many rows" }, { id: "b", label: "An empty list" }], correctAnswer: "a", explanation: "It throws." },
      }))),
    };
    const course = buildCourse(index, files, { questions: bank });
    expectSoundCourse(course, index, files);
    const asked = course.units.flatMap(unitActivities).filter((one) => one.id.startsWith("bank-"));
    expect(asked.length).toBeGreaterThan(5);
  });
});

describe("what gives an answer away", () => {
  const sha = "a".repeat(40);
  const cite = (path: string, startLine: number, endLine = startLine) => ({ path, startLine, endLine, sha, excerptHash: "0".repeat(16) });
  const read = (path: string, from: number, to: number, why = ""): CodeActivity => ({ id: "read-1", kind: "read", stopId: null, title: "Read", why, symbols: [], citation: cite(path, from, to) });
  const ask = (label: string, path: string, line: number, kind: "locate" | "trace" = "trace", explanation = "It is."): CodeActivity => ({
    id: "q", kind: "question", question: { id: "q", kind, difficulty: "easy", stopId: null, module: "src", citations: [cite(path, line)], question: { id: "q", kind: "multiple_choice", level: "recall", prompt: "Which?", choices: [{ id: "a", label }, { id: "b", label: "other" }], correctAnswer: "a", explanation } },
  });

  test("lines that were on the screen", () => {
    expect(givesAway([read("src/a.ts", 1, 9)], ask("run", "src/a.ts", 9))).toBe(true);
    expect(givesAway([read("src/a.ts", 1, 8)], ask("run", "src/a.ts", 9))).toBe(false);
    expect(givesAway([read("src/b.ts", 1, 90)], ask("run", "src/a.ts", 9))).toBe(false);
  });

  test("a sentence with the right name in it", () => {
    expect(givesAway([read("src/b.ts", 1, 2, "It hands over to `run`.")], ask("run", "src/a.ts", 9))).toBe(true);
    expect(givesAway([read("src/b.ts", 1, 2, "It hands over to `runner`, or to `re-run`.")], ask("run", "src/a.ts", 9))).toBe(false);
  });

  test("a file only when it is named together with what was asked for", () => {
    const where = ask("src/a.ts", "src/a.ts", 9, "locate", "`run` is defined in `src/a.ts`, on line 9.");
    expect(givesAway([read("src/b.ts", 1, 2, "`stop` is in `src/a.ts`.")], where)).toBe(false);
    expect(givesAway([read("src/b.ts", 1, 2, "`run` is in `src/a.ts`.")], where)).toBe(true);
  });
});

describe("reading code for a course", () => {
  async function reader(files: Record<string, string>): Promise<{ maker: Maker; site: (path: string, name: string) => Site }> {
    const built = await build(files);
    const code = new CourseCode(built.index, built.files);
    return {
      maker: { code, seed: "test" },
      site: (path, name) => { const file = code.file(path)!; return { file, symbol: code.symbols(file).find((one) => one.name === name)! }; },
    };
  }
  const called = (maker: Maker, site: Site) => maker.code.calls(site).map(({ name, target }) => `${name}@${maker.code.files[target.file]!.path}:${target.symbol.line}`);

  test("a call is placed only when the text settles where it goes", async () => {
    const { maker, site } = await reader({
      "src/store.ts": `export class Store {\n  save(text: string) {\n    return text;\n  }\n}\nexport function open(path: string) {\n  return path;\n}\n`,
      "src/again.ts": `export { open } from "./store.js";\n`,
      "src/run.ts": `import { Store } from "./store.js";\nimport { open } from "./again.js";\n\nexport function run(other: any) {\n  const store = new Store();\n  store.save(open("a"));\n  other.save("b");\n}\n\nexport function shadowed(open: (path: string) => string) {\n  return open("a");\n}\n`,
    });
    expect(called(maker, site("src/run.ts", "run"))).toEqual(["Store@src/store.ts:1", "save@src/store.ts:2", "open@src/store.ts:6"]);
    expect(called(maker, site("src/run.ts", "shadowed"))).toEqual([]);
  });

  test("a plan says what it is a plan for, whatever came before it", async () => {
    const { index, files } = await buildCodebaseIndex(createMemorySource({ files: NOTES, name: "jotter" }));
    const plans = courseLessons(buildCourse(index, files)).flatMap(({ lesson }) => lesson.activities).flatMap((one) => one.kind === "explain" && one.prompt.includes("Write your plan") ? [one.prompt] : []);
    expect(plans.length).toBeGreaterThan(0);
    for (const prompt of plans) expect(prompt).toMatch(/^You want (?:`[^`]+` to take one more argument, and everything that calls it has to pass it|to give `[^`]+` a clearer name, and nothing may still use the old one)\. Write your plan\./);
  });

  test("a method is called the way its own language writes it", async () => {
    const store = `/// Keeps rows in the order they came.
pub struct Store { rows: Vec<u32>, most: usize }

impl Store {
    /// Takes one row in and forgets the oldest one when there is no room.
    pub fn keep(&mut self, row: u32) -> usize {
        let place = self.place_for(row);
        if self.rows.len() >= self.most {
            self.drop_oldest();
        }
        self.rows.insert(place, row);
        self.rows.len()
    }

    /// Finds where a row belongs.
    fn place_for(&self, row: u32) -> usize {
        let mut at = 0;
        while at < self.rows.len() && self.rows[at] < row {
            at += 1;
        }
        self.checked(at)
    }

    /// Makes sure that a place is inside the store.
    fn checked(&self, at: usize) -> usize {
        let last = self.rows.len();
        if at > last {
            return last;
        }
        at
    }

    /// Lets go of the row that came first.
    fn drop_oldest(&mut self) {
        let first = 0;
        if self.rows.is_empty() {
            return;
        }
        self.rows.remove(first);
    }
}
`;
    const { maker, site } = await reader({ "Cargo.toml": `[package]\nname = "rows"\nversion = "0.1.0"\n`, "src/lib.rs": store });
    const { prompt } = whoCalls(maker, site("src/lib.rs", "drop_oldest"), [0, 1])!.question.question;
    expect(prompt).toStartWith("One of these functions calls `Store::drop_oldest`.");
    expect(reading(maker, site("src/lib.rs", "place_for"))!.title).toStartWith("`Store::place_for`");
  });

  test("private methods, Go receivers and Ruby's bare calls are followed", async () => {
    const { maker, site } = await reader({
      "src/app.ts": `export class App {\n  fetch(path: string) {\n    return this.#dispatch(path);\n  }\n\n  #dispatch(path: string) {\n    return path;\n  }\n}\n`,
      "go.mod": "module example.org/app\n",
      "app.go": `package app\n\ntype App struct{}\n\nfunc (a *App) Run() error {\n\treturn a.start()\n}\n\nfunc (a *App) start() error {\n\treturn nil\n}\n\nfunc NewApp(folder string) (*App, error) {\n\treturn &App{}, nil\n}\n\nfunc Main() error {\n\tapp, err := NewApp("notes")\n\tif err != nil {\n\t\treturn err\n\t}\n\treturn app.Run()\n}\n`,
      "lib/app.rb": `class App\n  def call!(env)\n    route = 1\n    invoke { dispatch! }\n    respond\n    route\n  end\n\n  def dispatch!\n    nil\n  end\n\n  def respond\n    nil\n  end\n\n  def route\n    nil\n  end\n\n  def route!\n    nil\n  end\n\n  def filter\n    run :respond\n    dispatch!\n  end\nend\n`,
    });
    expect(called(maker, site("src/app.ts", "fetch"))).toEqual(["#dispatch@src/app.ts:6"]);
    expect(called(maker, site("app.go", "Run"))).toEqual(["start@app.go:9"]);
    expect(called(maker, site("app.go", "Main"))).toEqual(["NewApp@app.go:13", "Run@app.go:5"]);
    expect(called(maker, site("lib/app.rb", "call!"))).toEqual(["dispatch!@lib/app.rb:9", "respond@lib/app.rb:13"]);
    // `:respond` is the name of something, not a call to it.
    expect(called(maker, site("lib/app.rb", "filter"))).toEqual(["dispatch!@lib/app.rb:9"]);
  });

  test("an export without a name goes by that of its file, and a method called default keeps its own", async () => {
    const { maker, site } = await reader({
      "lib/parse.js": `module.exports = function (text) {\n  const rows = text.split("&");\n  return rows.map((row) => row.trim());\n};\n`,
      "lib/stringify.js": `function stringify(row) {\n  return row.join("=");\n}\n\nmodule.exports = function (rows) {\n  const parts = rows.map(stringify);\n  return parts.join("&");\n};\n`,
      "lib/run.js": `const read = require("./parse");\n\nfunction run(text) {\n  return read(text);\n}\n\nmodule.exports = { run };\n`,
      "lib/argument.js": `class Argument {\n  default(value) {\n    this.value = value;\n    return this;\n  }\n}\n\nmodule.exports = { Argument };\n`,
      "src/options.rs": `pub struct Options {\n    pub width: u32,\n}\n\nimpl Default for Options {\n    fn default() -> Options {\n        Options { width: 80 }\n    }\n}\n`,
    });
    const names = (path: string) => maker.code.symbols(maker.code.file(path)!).map(({ name, parent }) => parent ? `${parent}.${name}` : name);
    expect(names("lib/parse.js")).toEqual(["parse"]);
    expect(names("lib/stringify.js")).toEqual(["stringify", "stringify.js"]);
    expect(names("lib/argument.js")).toContain("Argument.default");
    expect(names("src/options.rs")).toContain("Options.default");
    // The file that takes it calls it something else again.
    expect(called(maker, site("lib/run.js", "run"))).toEqual(["read@lib/parse.js:1"]);
    expect(maker.code.users(site("lib/parse.js", "parse")).map(({ file }) => maker.code.files[file]!.path)).toEqual(["lib/run.js"]);
    expect([reading(maker, site("lib/parse.js", "parse"))!.title, reading(maker, site("lib/run.js", "run"))!.title]).toEqual(["What `parse.js` exports", "`run` in `run.js`"]);
  });

  test("the way through goes where the work is done, not where it is longest", async () => {
    const busy = (name: string, next: string) => `export function ${name}(rows: string[]) {\n${Array.from({ length: 14 }, (_, at) => `  if (rows.length > ${at * 3}) rows.push(String(${at}));`).join("\n")}\n  return ${next};\n}\n`;
    const { maker, site } = await reader({
      "src/run.ts": `import { note } from "./note.js";\nimport { store } from "./store.js";\n\nexport function run(rows: string[]) {\n  note(rows);\n  return store(rows);\n}\n`,
      "src/note.ts": `const pad = (text: string) => {\n  return text + " ";\n};\nconst mark = (text: string) => {\n  return pad(text);\n};\nconst stamp = (text: string) => {\n  return mark(text);\n};\nexport function note(rows: string[]) {\n  return stamp(rows.join());\n}\n`,
      "src/store.ts": `import { write } from "./write.js";\n\n${busy("store", "write(rows)")}`,
      "src/write.ts": busy("write", "rows.length"),
    });
    const { hops, end } = longestChain(maker, site("src/run.ts", "run"))!;
    expect([...hops.map((hop) => hop.site.symbol.name), end.symbol.name]).toEqual(["run", "store", "write"]);
  });

  test("a C header has nothing to explain in what it only announces", async () => {
    const { maker } = await reader({
      "tally.h": "#ifndef TALLY_H\n#define TALLY_H\n\nstruct tally {\n  int total;\n  int rows;\n};\n\nstruct shelf;\n\nint (tally_sum) (struct tally *all, int rows);\nvoid tally_clear(struct tally *all,\n                 int rows);\n\nstatic inline int tally_rows(const struct tally *all) {\n  return all->rows;\n}\n\n#endif\n",
      "tally.c": "#include \"tally.h\"\n\nint tally_sum(struct tally *all, int rows) {\n  all->total += rows;\n  return all->total;\n}\n\nvoid tally_clear(struct tally *all, int rows) {\n  all->rows = rows;\n}\n",
    });
    const at = (path: string) => maker.code.files.findIndex((file) => file.path === path);
    const names = (sites: ReadonlyArray<{ symbol: { name: string } }>) => sites.map(({ symbol }) => symbol.name);
    expect(maker.code.files[at("tally.h")]!.symbols.map(({ name }) => name)).toEqual(expect.arrayContaining(["tally_sum", "tally_clear", "tally_rows"]));
    expect(names(maker.code.functions(at("tally.h")))).toEqual(["tally_rows"]);
    expect(names(maker.code.telling(at("tally.h")))).toEqual(["tally_rows", "tally"]);
    expect(names(maker.code.telling(at("tally.c")))).toEqual(["tally_sum", "tally_clear"]);
  });

  test("the example of a README is the one that uses the project, not the one that installs it", async () => {
    const example = async (...blocks: string[]) => {
      const { maker } = await reader({ "README.md": `# Sample\n\nSample folds text.\n\n${blocks.join("\n\n")}\n`, "package.json": `{ "name": "sample" }\n`, "src/index.ts": "export const fold = (text: string) => text;\n" });
      const found = readingOfExample(maker);
      return found && maker.code.lines(maker.code.file("README.md")!)!.slice(found.citation.startLine - 1, found.citation.endLine).join("\n");
    };
    const install = "## Install\n\n```sh\nnpm install sample\n```";
    const program = "Give it a text:\n\n```js\nimport { fold } from \"sample\";\nfold(\"a long line\");\n```";
    expect(await example(install, `## Usage\n\n${program}`)).toBe(program);
    expect(await example(install, "## Usage\n\n```sh\nsample notes.txt --width 40\n```")).toBe("```sh\nsample notes.txt --width 40\n```");
    expect(await example(install)).toBeNull();
  });

  test("steps that could change places stay together, so one order is right", async () => {
    const { maker, site } = await reader({
      "src/fold.ts": `export function fold(text: string, width: number) {\n  if (!text) throw new Error("empty");\n  const words = text.split(" ");\n  const first = 1;\n  const second = 2;\n  const lines = group(words, width, first, second);\n  const joined = lines.join("\\n");\n  return joined;\n}\n\nfunction group(words: string[], width: number, first: number, second: number) {\n  return [words.join(" "), String(width + first + second)];\n}\n`,
    });
    const made = arrange(maker, site("src/fold.ts", "fold"))!;
    const written = made.order.map((id) => made.blocks.find((block) => block.id === id)!.text);
    expect(written.map((block) => block.trim().split("\n").length)).toEqual([1, 3, 1, 1, 1].slice(0, written.length));
    expect(written.find((block) => block.includes("const first"))).toContain("const second");
    expect(made.blocks.map(({ id }) => id)).not.toEqual(made.order);
    expect(gradeArrange(made, made.order)).toBe(1);
    expect(gradeArrange(made, [...made.order].reverse())).toBe(0);
    expect(gradeArrange(made, made.order.slice(1))).toBe(0);
    expect([made.head, ...written, made.tail].join("\n").replace(/\n+$/, "")).toBe(maker.code.lines(site("src/fold.ts", "fold").file)!.slice(0, 9).join("\n"));
  });

  test("a function that is declared further down can be used before it, so it never stands in a block of its own", async () => {
    const { maker, site } = await reader({
      "src/fold.ts": `export function fold(text: string, width: number) {\n  const words = text.split(" ");\n  const lines = group(words);\n  function group(all: string[]) {\n    return [all.join(" ")];\n  }\n  const cut = lines.map((line) => line.slice(0, width));\n  const joined = cut.join("\\n");\n  const whole = joined.trim();\n  return whole;\n}\n`,
      "src/wrap.ts": `export function wrap(text: string) {\n  const words = text.split(" ");\n  function group(all: string[]) {\n    return [all.join(" "), String(words.length)];\n  }\n  const lines = group(words);\n  const joined = lines.join("\\n");\n  const whole = joined.trim();\n  return whole;\n}\n`,
    });
    for (const name of ["fold", "wrap"]) {
      const made = arrange(maker, site(`src/${name}.ts`, name))!;
      expect(made.blocks.filter(({ text }) => text.trim().startsWith("function")), name).toEqual([]);
      expect(made.blocks.some(({ text }) => text.includes("function group")), name).toBe(true);
    }
  });

  test("calls are put in the order they run in, or not asked about", async () => {
    const steps = ["openStore", "readRows", "cleanRows", "writeReport", "closeStore"];
    const { maker, site } = await reader({
      "src/steps.ts": steps.map((name) => `export function ${name}(given: string) {\n  return given + "${name}";\n}\n`).join("\n"),
      "src/run.ts": `import { ${steps.join(", ")} } from "./steps.js";\n\nexport function plain(path: string) {\n  const store = openStore(path);\n  const rows = readRows(store);\n  const report = writeReport(rows);\n  return closeStore(report);\n}\n\nexport function nested(path: string) {\n  const store = openStore(path);\n  writeReport(\n    cleanRows(\n      readRows(store),\n    ),\n  );\n  closeStore(store);\n}\n`,
      "go.mod": "module example.org/app\n",
      "app.go": `package app\n\n${steps.map((name) => `func ${name}(given string) string {\n\treturn given\n}\n`).join("\n")}\nfunc Run(path string) string {\n\tstore := openStore(path)\n\tdefer closeStore(store)\n\trows := readRows(store)\n\tclean := cleanRows(rows)\n\tgo writeReport(clean)\n\treturn clean\n}\n`,
    });
    const asked = (path: string, name: string) => callOrder(maker, site(path, name))?.question.question.correctAnswers;
    expect(asked("src/run.ts", "plain")).toEqual(["`openStore`", "`readRows`", "`writeReport`", "`closeStore`"]);
    // What stands inside another call runs before it, whatever line it is on.
    expect(asked("src/run.ts", "nested")).toBeUndefined();
    expect(asked("app.go", "Run")).toEqual(["`openStore`", "`readRows`", "`cleanRows`"]);
  });

  test("blocks with the same text can stand in for one another", () => {
    const activity = { blocks: [{ id: "a", text: "x += 1" }, { id: "b", text: "x += 1" }, { id: "c", text: "return x" }], order: ["a", "b", "c"] } as ArrangeActivity;
    expect(gradeArrange(activity, ["b", "a", "c"])).toBe(1);
    expect(gradeArrange(activity, ["c", "a", "b"])).toBe(0);
  });

  test("a change reaches the files that take the name, and no others", async () => {
    const files = synthetic(14, 2, 2, "impact");
    const { index, files: texts } = await build(files);
    const maker: Maker = { code: new CourseCode(index, texts), seed: "impact" };
    const made = index.files.flatMap((file, at) => file.category === "source" ? maker.code.functions(at) : []).flatMap((site) => impact(maker, site) ?? []);
    expect(made.length).toBeGreaterThan(3);
    for (const activity of made) {
      for (const { path, use, about } of activity.candidates) {
        expect(new RegExp(`\\b${activity.symbol}\\b`).test(files[path]!)).toBe(use !== null);
        expect(about).not.toMatch(new RegExp(`\\b${activity.symbol}\\b`));
      }
      expect(gradeImpact(activity, activity.candidates.map(({ path }) => path))).toBeLessThan(1);
    }
  });

  test("questions about names leave the name out", async () => {
    const { index, files } = await build(synthetic(14, 2, 2, "names"));
    const maker: Maker = { code: new CourseCode(index, files), seed: "names" };
    const sites = index.files.flatMap((file, at) => file.category === "source" ? maker.code.functions(at) : []);
    for (const site of sites) {
      const where = whereIs(maker, site);
      if (where) expect(where.question.question.choices!.filter(({ label }) => maker.code.symbols(maker.code.file(named(label))!).some((one) => one.name === site.symbol.name)).map(({ id }) => id)).toEqual([where.question.question.correctAnswer!]);
      const callers = whoCalls(maker, site, sites.map((one) => one.file));
      if (callers) expect(callers.question.question.choices).toHaveLength(callers.question.question.choices!.length);
    }
    expect(sites.some((site) => trace(maker, site) !== null)).toBe(true);
  });
});

describe("a function to try", () => {
  const files = {
    "src/words.ts": `const SHORT = 2;\n\nfunction clean(word: string): string {\n  return word.trim().toLowerCase();\n}\n\n/** Count the long words of a text. */\nexport function countWords(text: string, least = SHORT): number {\n  let count = 0;\n  for (const word of text.split(" ")) {\n    if (clean(word).length > least) count += 1;\n  }\n  return count;\n}\n\nexport function stamp(text: string): string {\n  const now = Date.now();\n  const label = text + now;\n  return label;\n}\n`,
    "test/words.test.ts": `import { countWords, stamp } from "../src/words.js";\n\ntest("counts", () => {\n  expect(countWords("a long walk")).toBe(2);\n  expect(countWords("one two three", 3)).toBe(1);\n  expect(countWords(process.argv[2]!)).toBe(0);\n  expect(stamp("a")).toBe("a");\n  expect(stamp("b")).toBe("b");\n});\n`,
  };

  test("comes with what it needs and inputs the repository uses itself", async () => {
    const { index, files: texts } = await build(files);
    const maker: Maker = { code: new CourseCode(index, texts), seed: "try" };
    const site = (name: string) => maker.code.functions(maker.code.file("src/words.ts")!).find(({ symbol }) => symbol.name === name)!;
    const made = tryIt(maker, site("countWords"))!;
    expect(made.cases.map(({ args }) => args)).toEqual([["a long walk"], ["one two three", 3]]);
    expect(made.helpers).toContain("function clean");
    expect(made.helpers).toContain("const SHORT = 2;");
    expect(made.helpers).not.toContain("stamp");
    const script = new Bun.Transpiler({ loader: "ts" });
    const run = (source: string) => made.cases.map(({ args }) => (new Function(`${script.transformSync(`${made.helpers}\n${source}`)}\nreturn countWords;`)() as (...given: unknown[]) => unknown)(...args));
    expect(run(made.source)).toEqual([2, 1]);
    expect(made.broken.length).toBeGreaterThan(0);
    expect(made.broken.some(({ source }) => JSON.stringify(run(source)) !== JSON.stringify([2, 1]))).toBe(true);
    // The clock makes a result that no reader could predict.
    expect(tryIt(maker, site("stamp"))).toBeNull();
  });

  test("reads plain values only", () => {
    expect(literalArguments(`"a", 'b\\n', 3, -1.5, true, null, [1, [2]], { a: 1, "b c": [] },`)).toEqual(["a", "b\n", 3, -1.5, true, null, [1, [2]], { a: 1, "b c": [] }]);
    for (const text of ["name", "`a${b}`", "() => 1", "{ ...rest }", "1 + 2", "{ __proto__: 1 }", "'open", "[1", "new Map()"]) expect(literalArguments(text)).toBeNull();
    fc.assert(fc.property(fc.array(fc.jsonValue({ maxDepth: 3 }), { maxLength: 4 }), (values) => {
      const plain = JSON.stringify(values);
      fc.pre(!/__proto__|\\/.test(plain));
      expect(literalArguments(plain.slice(1, -1))).toEqual(JSON.parse(plain));
    }));
  });
});

describe("a stored course", () => {
  test("is refused when it was changed in a way that breaks it", async () => {
    const { index, files } = await build(synthetic(20, 3, 3, "tamper"));
    const course = buildCourse(index, files);
    const changed = (change: (copy: CodebaseCourse) => void) => { const copy = structuredClone(course); change(copy); return validateCodebaseCourse(copy); };
    const find = <K extends CodeActivity["kind"]>(copy: CodebaseCourse, kind: K) => copy.units.flatMap(unitActivities).find((one): one is Extract<CodeActivity, { kind: K }> => one.kind === kind)!;
    expect(changed(() => {})).toBe(true);
    expect(changed((copy) => { (copy as { schemaVersion: number }).schemaVersion = 2; })).toBe(false);
    expect(changed((copy) => { (copy.units[0] as unknown as Record<string, unknown>).extra = 1; })).toBe(false);
    expect(changed((copy) => { copy.units[0]!.checkpoint = []; })).toBe(false);
    expect(changed((copy) => { copy.units[0]!.lessons[0]!.activities = []; })).toBe(false);
    expect(changed((copy) => { copy.units[1]!.id = copy.units[0]!.id; })).toBe(false);
    expect(changed((copy) => { find(copy, "trace").steps[0]!.answer = "z"; })).toBe(false);
    expect(changed((copy) => { const step = find(copy, "trace").steps[0]!; step.code.text += `\n${named(step.choices.find((choice) => choice.id === step.answer)!.label)}()`; })).toBe(false);
    expect(changed((copy) => { find(copy, "arrange").order.pop(); })).toBe(false);
    expect(changed((copy) => { for (const one of find(copy, "impact").candidates) one.use = null; })).toBe(false);
    expect(changed((copy) => { const one = find(copy, "read"); one.citation.path = "../../etc/passwd"; })).toBe(false);
    expect(changed((copy) => { const set = copy.units[0]!.checkpoint[0]!; set.activities.push(set.activities[0]!); })).toBe(false);
    for (const value of [null, undefined, 3, "course", [], {}]) expect(validateCodebaseCourse(value)).toBe(false);
  });

  test("is held against the code it was made from", async () => {
    const repository = synthetic(20, 3, 3, "problems");
    const { index, files } = await build(repository);
    const course = buildCourse(index, files);
    const path = [...files.keys()].find((one) => course.units.flatMap(unitActivities).some((activity) => activity.kind === "read" && activity.citation.path === one && one.endsWith(".ts")))!;
    expect(courseProblems(course, index, new Map([...files, [path, files.get(path)!.replace(/const/g, "let")]]))).not.toEqual([]);
    // Reading moved in front of a question about the same lines is caught.
    const spoiled = structuredClone(course);
    const { lesson } = courseLessons(spoiled).find((one) => one.lesson.activities.some(isChecked) && one.lesson.activities.some((activity) => activity.kind === "read"))!;
    const asked = lesson.activities.find(isChecked)!;
    const [first] = lesson.activities.flatMap((one) => one.kind === "read" ? [one] : []);
    const cited = restsOn(asked)[0]!;
    const code = new CourseCode(index, files);
    first!.citation = code.cite(code.file(cited.path)!, cited.startLine, cited.endLine)!;
    lesson.activities = [first!, ...lesson.activities.filter((one) => one !== first)];
    expect(courseProblems(spoiled, index, files)).toContain(`${lesson.id} shows the answer to ${asked.id} before asking it.`);
  });
});

test("arrows count once, and drawing them all is not an answer", () => {
  const arrow = (from: string, to: string) => ({ from, to, citation: null as never });
  const activity = { kind: "wire", id: "w", prompt: "", nodes: [], given: [arrow("a", "b")], missing: [arrow("b", "c"), arrow("c", "d")] } as Parameters<typeof gradeWire>[0];
  expect(gradeWire(activity, [arrow("b", "c"), arrow("c", "d")])).toBe(1);
  expect(gradeWire(activity, [arrow("b", "c"), arrow("b", "c"), arrow("a", "b")])).toBe(0.5);
  expect(gradeWire(activity, [arrow("b", "c"), arrow("c", "d"), arrow("a", "c"), arrow("d", "a"), arrow("b", "d")])).toBe(0);
  expect(arrowKey(arrow("a", "b"))).toBe("a>b");
});

test("the length of a course is told in words that anyone can plan with", () => {
  const taking = (...minutes: number[]) => studyTime(...minutes.map((one) => ({ lessons: [{ minutes: one }] }) as CourseUnit));
  expect([taking(1), taking(10, 15), taking(60), taking(45, 45), taking(173)]).toEqual(["1 minute", "25 minutes", "about an hour", "about 1 and a half hours", "about 3 hours"]);
});

test("a longer excerpt takes longer to read", () => {
  const read = (endLine: number): CodeActivity => ({ id: "r", kind: "read", stopId: null, title: "", why: "", symbols: [], citation: { path: "a", startLine: 1, endLine, sha: "", excerptHash: "" } });
  expect(minutesFor(read(60))).toBeGreaterThan(minutesFor(read(6)));
  expect(kindsOf([read(1)])).toEqual(["read"]);
});
