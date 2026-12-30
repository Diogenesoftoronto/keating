/** `keating codebase`: what each command asks for, says and writes, in made-up folders and on made-up forges. Never touches the network. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { courseLessons, courseProblems, validateCodebaseCourse, validateCodebaseIndex, type ChangeWalkthrough, type CodeActivity, type CodebaseCourse, type CodebaseIndex, type QuestionBank, type SearchResult } from "../shared/codebase/index.js";
import { codebaseCommand, type CodebaseTools } from "../src/core/codebase.js";
import { code, linked, prose } from "../src/core/codebase-markdown.js";
import { listArtifacts } from "../src/core/project.js";
import { git, GIT_ALONE, makeRepository } from "./fixtures/codebase-repository.js";
import { madeGitHub, type MadeHub } from "./fixtures/codebase/made-github.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { recorded, replay } from "./fixtures/codebase/replay.js";

// A course of a folder starts git some dozen times, which takes long on a busy computer.
setDefaultTimeout(60_000);

let home: string;
const kept = { ...process.env };
beforeAll(() => { Object.assign(process.env, GIT_ALONE); home = mkdtempSync(join(tmpdir(), "keating-codebase-")); });
afterAll(() => {
  for (const name of Object.keys(GIT_ALONE)) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(home, { recursive: true, force: true });
});

const HOUR = 3_600_000;
/** An empty project folder, and what is said in it. It has no network unless a test brings one. */
function desk(given: Partial<CodebaseTools> = {}) {
  const cwd = mkdtempSync(join(home, "desk-"));
  const clock = { now: Date.parse("2026-12-29T10:00:00Z") };
  const steps: Array<string | null> = [];
  const run = async (...args: string[]) => {
    const said: string[] = [];
    await codebaseCommand(cwd, args, {
      say: (line) => { said.push(line); }, progress: (line) => { steps.push(line); }, strong: (text) => text, width: 80, now: () => clock.now, token: undefined,
      fetch: async (url) => { throw new Error(`The network was asked for ${url}.`); }, ...given,
    });
    return said.join("\n");
  };
  return {
    cwd, clock, steps, run,
    data: async <T>(...args: string[]) => JSON.parse(await run(...args, "--json")) as T,
    /** What a command that cannot be done says. */
    fault: (...args: string[]) => run(...args).then((said) => `no fault: ${said}`, (error: Error) => error.message),
    made: (path: string) => readFileSync(join(cwd, ".keating", "outputs", "codebases", path), "utf8"),
    folders: () => existsSync(join(cwd, ".keating", "outputs")) ? readdirSync(join(cwd, ".keating", "outputs", "codebases")).sort() : [],
  };
}

const jotter = (): MadeHub => ({
  license: "MIT", commits: [
    { message: "Keep notes", on: "2026-11-01T10:00:00Z", files: NOTES },
    { message: "List every note\n\nPeople asked for it.", on: "2026-11-20T10:00:00Z", files: NOTES_NEXT },
  ],
});
const write = (root: string, files: Readonly<Record<string, string>>) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); } };
/** The example project in a folder of its own, with its two states as commits. */
function shelf(name: string) {
  const folder = join(home, name);
  const gone = Object.keys(NOTES).filter((path) => !Object.hasOwn(NOTES_NEXT, path));
  const ids = makeRepository(folder, [{ on: "2026-11-01T10:00:00Z", message: "Keep notes", files: { ...NOTES } }, { on: "2026-11-20T10:00:00Z", message: "List every note", files: { ...NOTES_NEXT }, moves: gone.map((path) => [path, "src/terminal/format.ts"] as const) }]);
  return { folder, ids };
}
/** Markdown without its blocks of code and its code spans. */
/** What a Markdown reader takes for more than code. Code stands between two runs of backticks of the same length, and an escaped one begins none. */
const outsideCode = (page: string) => page.replace(/^(`{3,})[^\n]*\n[\s\S]*?\n\1$/gm, "").replace(/(?<![`\\])(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, "");

describe("a repository on a forge", () => {
  test("is read with three questions, and told in words", async () => {
    const hub = madeGitHub("acme/jotter", jotter());
    const { run, made, steps } = desk({ fetch: hub.fetch });
    const said = await run("index", "acme/jotter");
    expect(said.split("\n").slice(0, 5)).toEqual([
      "jotter, by acme", "Jotter keeps short notes in one file and finds them again by word.", "",
      `Commit ${hub.idOf(1).slice(0, 7)} of 20 November 2026. Licence: MIT.`, expect.stringMatching(/^\d+ files with \d+ lines of code and tests, all of it TypeScript\.$/) as unknown as string,
    ]);
    for (const part of ["Where it starts\n  src/cli.ts", "What it is made of\n", "What most of it depends on\n", "It uses yaml.", "keating codebase tour acme/jotter"]) expect(said).toContain(part);
    expect(said).toContain("The whole index: .keating/outputs/codebases/acme-jotter/index.json");
    expect(said.split("\n").filter((line) => line.length > 80)).toEqual([]);
    const index: unknown = JSON.parse(made("acme-jotter/index.json"));
    expect(validateCodebaseIndex(index)).toBe(true);
    expect((index as CodebaseIndex).repo).toMatchObject({ kind: "github", owner: "acme", name: "jotter", sha: hub.idOf(1) });
    expect(hub.since().questions).toBe(3);
    expect(steps).toContain("Finding the commit");
    expect(steps.some((step) => /^Reading files, \d+ of \d+$/.test(step ?? ""))).toBe(true);
    expect(steps.at(-1)).toBeNull();
  });

  test("is not asked again within the hour, except by `index`", async () => {
    const state = jotter();
    const hub = madeGitHub("acme/jotter", state);
    const { run, clock } = desk({ fetch: hub.fetch });
    await run("tour", "acme/jotter");
    expect(hub.since().files.length).toBeGreaterThan(10);
    clock.now += HOUR - 1;
    for (const command of [["tour", "acme/jotter"], ["quiz", "acme/jotter"], ["search", "acme/jotter", "words"]]) await run(...command);
    expect(hub.since()).toMatchObject({ questions: 0, files: [] });
    clock.now += 2;
    // Nothing is new, so two questions settle it and no file is read.
    await run("tour", "acme/jotter");
    expect(hub.since()).toMatchObject({ questions: 2, files: [] });
    state.commits.push({ message: "Greet", on: "2026-12-01T10:00:00Z", files: { ...NOTES_NEXT, "src/greet.ts": "/** Say hello. */\nexport const greet = () => \"hello\";\n" } });
    expect(await run("search", "acme/jotter", "greet")).toBe("Nothing in jotter matches greet.");
    // Only what is new is read.
    expect(await run("index", "acme/jotter")).toContain("of 1 December 2026");
    expect(hub.since()).toMatchObject({ questions: 3, files: ["src/greet.ts"] });
    expect(await run("search", "acme/jotter", "greet")).toStartWith("src/greet.ts:");
  });

  test("is taken apart anew once Keating has learned more, without its files being read again", async () => {
    const hub = madeGitHub("acme/jotter", jotter());
    const { cwd, run } = desk({ fetch: hub.fetch });
    const said = await run("index", "acme/jotter");
    const cache = join(cwd, ".keating", "cache", "codebases");
    const [name] = readdirSync(cache);
    const held = JSON.parse(readFileSync(join(cache, name!), "utf8"));
    writeFileSync(join(cache, name!), JSON.stringify({ ...held, index: { ...held.index, analyser: held.index.analyser - 1, readme: { ...held.index.readme, summary: "What an older Keating said." } } }));
    hub.since();
    expect(await run("index", "acme/jotter")).toBe(said);
    expect(hub.since().files).toEqual([]);
  });

  test("a commit named in full is read once, and a branch by its name", async () => {
    const hub = madeGitHub("acme/jotter", { ...jotter(), refs: { "v1.0": 0 } });
    const { run, clock } = desk({ fetch: hub.fetch });
    const old = hub.idOf(0);
    expect(await run("index", "acme/jotter", "--ref", old)).toContain(`Go on with: keating codebase tour acme/jotter --ref=${old}`);
    hub.since();
    clock.now += 1000 * HOUR;
    expect(await run("tour", "acme/jotter", `--ref=${old}`)).toContain("of 1 November 2026.");
    expect(hub.since().questions).toBe(0);
    expect(await run("index", "acme/jotter", "--ref=v1.0")).toContain("of 1 November 2026.");
    expect(await run("index", `https://github.com/acme/jotter/tree/${old}/src/search`)).toStartWith("jotter, by acme, folder src/search\n");
  });

  test("a token goes along when there is one", async () => {
    const hub = madeGitHub("acme/jotter", jotter());
    await desk({ fetch: hub.fetch, token: "made-up" }).run("index", "acme/jotter");
    expect(hub.since().tokens.sort()).toEqual(["Bearer made-up", null] as never);
    await desk({ fetch: hub.fetch }).run("index", "acme/jotter");
    expect(hub.since().tokens).toEqual([null]);
  });

  test("can be on Tangled or Radicle, and is spoken of in their words", async () => {
    const tangled = desk({ fetch: replay(recorded("tangled-args")).fetch as never });
    expect(await tangled.run("index", "https://tangled.org/bomb.sh/args")).toStartWith("args, by bomb.sh\n");
    await tangled.run("tour", "https://tangled.org/bomb.sh/args");
    expect(tangled.made("tangled-bomb-sh-args/tour.md")).toMatch(/\]\(https:\/\/tangled\.org\/did:plc:fpp3tb3sxtikwyfxt3pi7gdl\/blob\/0db73d47\w+\/src\/index\.ts#L\d+/);
    expect(await tangled.fault("diff", "https://tangled.org/bomb.sh/args")).toStartWith("diff needs to know which change. ");

    const radicle = desk({ fetch: replay(recorded("radicle-rad-ci")).fetch as never });
    expect(await radicle.run("index", "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG")).toStartWith("rad-ci\n");
    expect(radicle.folders()).toEqual(["radicle-rad-ci"]);
    const said = [await tangled.fault("diff", "https://tangled.org/bomb.sh/args"), await radicle.fault("diff", "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG"), await desk().fault("diff", "acme/jotter")];
    expect(new Set(said).size).toBe(3);
    expect(said[1]).toContain("patch");
    expect(said[2]).toContain("pull request");
    expect(said.slice(0, 2).join()).not.toMatch(/github/i);
  });
});

describe("a folder on this computer", () => {
  test("is told by its commit, or as it is now, and its files are seen by `keating artifacts`", async () => {
    const { folder } = shelf("told");
    const { run, cwd, folders } = desk();
    expect(await run("index", folder)).toContain("\nCommit ");
    write(folder, { "src/draft.ts": "/** Not finished. */\nexport const draft = 1;\n" });
    expect(await run("index", folder)).toContain("\nThe files as they are now, with changes that are not committed. Licence: MIT.\n");
    expect(await run("search", folder, "draft")).toStartWith("src/draft.ts:");
    expect(folders()).toEqual(["told"]);
    expect((await listArtifacts(cwd)).map(({ path }) => path)).toContain(join(".keating", "outputs", "codebases", "told", "index.json"));
    // A part of it is a project of its own, without a licence of its own to miss.
    const part = await run("index", join(folder, "src", "search"));
    expect(part).toStartWith("told, folder src/search\n");
    expect(part).not.toContain("licence");
  });

  test("needs no git, and a file that cannot be read is passed over", async () => {
    const folder = join(home, "plain");
    write(folder, { "tool.py": "def turn(wheel):\n    return wheel + 1\n\n\nprint(turn(3))\n", "secret.py": "KEY = 1\n" });
    chmodSync(join(folder, "secret.py"), 0o000);
    const said = await desk().run("index", folder);
    chmodSync(join(folder, "secret.py"), 0o600);
    expect(said).toContain("\nThe files as they are now. It has no licence file.\n");
    // Whoever is allowed everything reads this file too.
    if (process.getuid?.() !== 0) expect(said).toContain("could not be read");
    expect(await desk().run("index", folder)).not.toContain("could not be read");
  });
});

describe("a tour", () => {
  test("is told stop by stop, and written with the code of each", async () => {
    const hub = madeGitHub("acme/jotter", jotter());
    const { run, made } = desk({ fetch: hub.fetch });
    const said = await run("tour", "acme/jotter");
    const page = made("acme-jotter/tour.md");
    const count = Number(/^A tour of jotter in (\d+) stops$/m.exec(said)?.[1]);
    expect(count).toBeGreaterThan(5);
    const headings = page.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toHaveLength(count);
    expect(headings.map((line) => line.slice(3).split(".")[0])).toEqual(headings.map((_, at) => String(at + 1)));
    expect(page).toContain(`](https://github.com/acme/jotter/blob/${hub.idOf(1)}/src/cli.ts#L`);
    // Every excerpt stands in the file it is said to come from.
    const shown = [...page.matchAll(/^\[`([^`]+)`, lines? (\d+)[^\n]*\n\n[^\n]+\n\n```\w*\n([\s\S]*?)\n```$/gm)];
    expect(shown.length).toBeGreaterThan(5);
    for (const [, path, line, code] of shown) expect(NOTES_NEXT[path!]!.split("\n").slice(Number(line) - 1).join("\n")).toStartWith(code!);
    expect(said).toContain("With the code of every stop: .keating/outputs/codebases/acme-jotter/tour.md");
  });
});

describe("a quiz", () => {
  test("has all its answers behind all its questions, and each letter means the right choice", async () => {
    const hub = madeGitHub("acme/jotter", jotter());
    const { run, made } = desk({ fetch: hub.fetch });
    const said = await run("quiz", "acme/jotter", "--count=40");
    const page = made("acme-jotter/quiz.md");
    const { questions } = JSON.parse(made("acme-jotter/quiz.json")) as QuestionBank;
    expect(said).toStartWith(`${questions.length} questions about jotter: `);
    expect(questions.length).toBeGreaterThan(30);
    const [asked, answered, ...more] = page.split("\n## Answers\n");
    expect(more).toEqual([]);
    const blocks = asked!.split(/^### \d+\. /m).slice(1);
    const answers = answered!.split(/^\*\*\d+\.\*\* /m).slice(1);
    expect([blocks.length, answers.length]).toEqual([questions.length, questions.length]);
    const plain = (text: string) => text.replace(/\\([\\*_[\]<])/g, "$1").trim();
    const forms = new Set<string>();
    questions.forEach(({ question, kind, code }, at) => {
      forms.add(kind === "bug-hunt" ? kind : question.kind!);
      const [block, answer] = [blocks[at]!, answers[at]!.split("  \n")[0]!];
      const labels = new Map([...block.matchAll(/^([A-Z])\. (.*?)(?: {2})?$/gm)].map(([, letter, label]) => [letter!, plain(label!)]));
      const labelOf = (id: string | undefined) => question.choices!.find((choice) => choice.id === id)!.label;
      if (kind === "bug-hunt") {
        const line = Number(/^Line (\d+)$/.exec(answer)?.[1]);
        expect(question.correctAnswer).toBe(`L${line}`);
        expect(block).toContain(`${line}  ${code!.text.split("\n")[line - code!.startLine]}`);
      } else if (question.kind === "ordering") expect(plain(answer)).toBe(question.correctAnswers!.join(", then "));
      else if (question.kind === "matching") expect([...answer.matchAll(/ is ([A-Z])(?:, |$)/g)].map(([, letter]) => labels.get(letter!)!)).toEqual(question.correctMatches!.map((id) => labelOf(id)));
      else {
        const right = [...plain(answer).matchAll(/(?:^|; )([A-Z]): /g)].map(([, letter]) => labels.get(letter!)!);
        expect(right.sort()).toEqual((question.correctAnswers ?? [question.correctAnswer]).map(labelOf).sort());
      }
      expect(plain(answers[at]!)).toContain(question.explanation!);
      expect(asked).not.toContain(question.explanation!);
    });
    expect(forms.size).toBeGreaterThan(3);
  });

  test("takes a number, a kind and a seed", async () => {
    const { folder } = shelf("asked");
    const { data } = desk();
    const [first, other, again, traced] = [await data<QuestionBank>("quiz", folder, "--count=5"), await data<QuestionBank>("quiz", folder, "--count", "5", "--seed", "rain"), await data<QuestionBank>("quiz", folder, "--count=5"), await data<QuestionBank>("quiz", folder, "--kind=trace")];
    expect([first, other].map(({ questions }) => questions.length)).toEqual([5, 5]);
    expect(again).toEqual(first);
    expect(other.questions).not.toEqual(first.questions);
    expect(new Set(traced.questions.map(({ kind }) => kind))).toEqual(new Set(["trace"]));
    expect((await data<QuestionBank>("quiz", folder)).questions.length).toBe(20);
  });
});

describe("a course", () => {
  /** What the course asks about a change that really happened. */
  const changeOf = (course: CodebaseCourse) => courseLessons(course).flatMap(({ lesson }) => lesson.activities).find((one) => one.kind === "change")!.change;

  test("is one page with every answer at its end, and the same as data", async () => {
    const hub = madeGitHub("acme/jotter", jotter());
    const { run, made } = desk({ fetch: hub.fetch });
    const said = await run("course", "acme/jotter");
    const course = JSON.parse(made("acme-jotter/course.json")) as CodebaseCourse;
    expect(validateCodebaseCourse(course)).toBe(true);
    expect(said).toStartWith(`A course in jotter: ${course.units.length} units, `);
    expect(said).toContain("\n1. Find your way around\n   You will be able to say what jotter is for");
    expect(said).toContain("Run keating web, and open /code/acme/jotter?view=course there.");
    const index = await desk({ fetch: hub.fetch }).data<CodebaseIndex>("index", "acme/jotter");
    expect(courseProblems(course, index, new Map(Object.entries(NOTES_NEXT)))).toEqual([]);

    const page = made("acme-jotter/course.md");
    const [asked, answered, ...more] = page.split("\n## Answers\n");
    expect(more).toEqual([]);
    // Whatever asks something has a number, and its answer has the same one.
    const numbers = [...asked!.matchAll(/^#### (\d+)\. /gm)].map(([, number]) => Number(number));
    expect(numbers).toEqual(numbers.map((_, at) => at + 1));
    expect([...answered!.matchAll(/^\*\*(\d+)\.\*\* /gm)].map(([, number]) => Number(number))).toEqual(numbers);
    // Here nothing small ever happened, so the learner is asked to look for a change, and nobody knows the answer.
    const posed = (activities: readonly CodeActivity[]) => activities.filter((one) => one.kind !== "read" && !(one.kind === "change" && !one.change));
    const inOrder = [...course.units.flatMap(({ lessons, checkpoint: [first] }) => posed([...lessons.flatMap(({ activities }) => activities), ...first!.activities])), ...course.units.flatMap(({ checkpoint }) => posed(checkpoint.slice(1).flatMap(({ activities }) => activities)))];
    expect(numbers).toHaveLength(inOrder.length);
    // Each is told under its number, and nothing in its own unit says so above it.
    const plain = (text: string) => text.replace(/\\([\\*_[\]<])/g, "$1");
    const answers = answered!.split(/^\*\*\d+\.\*\* /m).slice(1);
    inOrder.forEach((one, at) => {
      const why = one.kind === "question" ? one.question.question.explanation! : one.kind === "arrange" || one.kind === "impact" ? one.explanation : undefined;
      if (!why) return;
      expect(plain(answers[at]!)).toContain(why);
      const above = asked!.slice(0, asked!.indexOf(`\n#### ${at + 1}. `));
      expect(plain(above.slice(above.lastIndexOf("\n## ")))).not.toContain(why);
    });
    // The first checkpoint of a unit ends it. The others come after all units.
    const headings = [...asked!.matchAll(/^##+ (Unit \d+|Checkpoint of unit \d+|More checkpoints|Unit \d+, \w+ checkpoint)/gm)].map(([, heading]) => heading);
    expect(headings.slice(0, 2 * course.units.length + 1)).toEqual([...course.units.flatMap((_, at) => [`Unit ${at + 1}`, `Checkpoint of unit ${at + 1}`]), "More checkpoints"]);
    expect(headings).toHaveLength(course.units.length + 1 + course.units.reduce((sum, unit) => sum + unit.checkpoint.length, 0));
    // The code to read is the code of that commit.
    const shown = [...page.matchAll(/^\[`([^`]+)`, lines? (\d+)[^\n]*\]\(https:\/\/github\.com\/acme\/jotter\/blob\/([0-9a-f]{40})\/[^\n]*\n\n[^\n]+\n\n```\w*\n([\s\S]*?)\n```$/gm)];
    expect(shown.length).toBeGreaterThan(5);
    for (const [, path, line, sha, code] of shown) { expect(sha).toBe(hub.idOf(1)); expect(NOTES_NEXT[path!]!.split("\n").slice(Number(line) - 1).join("\n")).toStartWith(code!); }
  });

  test("asks about a change that really happened, on a forge and in a folder", async () => {
    const state = jotter();
    state.commits.push({ message: "Shorten the longest note", on: "2026-12-02T10:00:00Z", files: { ...NOTES_NEXT, "src/types.ts": NOTES_NEXT["src/types.ts"]!.replace("2000", "500") } }, { message: "Bump yaml", on: "2026-12-03T10:00:00Z", files: { ...NOTES_NEXT, "src/types.ts": NOTES_NEXT["src/types.ts"]!.replace("2000", "500"), "docs/format.md": "Other words.\n" } });
    const hub = madeGitHub("acme/jotter", state);
    const online = desk({ fetch: hub.fetch });
    await online.run("course", "acme/jotter");
    // Three questions for the repository, one for its commits, and one for the commit that is looked at.
    expect(hub.since().questions).toBe(5);
    const change = changeOf(JSON.parse(online.made("acme-jotter/course.json")) as CodebaseCourse)!;
    expect(change).toMatchObject({ from: hub.idOf(1), to: hub.idOf(2), title: "Shorten the longest note" });
    expect(change.files.filter(({ touched }) => touched).map(({ path }) => path)).toEqual(["src/types.ts"]);
    const page = online.made("acme-jotter/course.md");
    expect(page).toContain("> “Shorten the longest note”");
    expect(page.indexOf(`[commit \`${hub.idOf(2).slice(0, 7)}\`](https://github.com/acme/jotter/commit/${hub.idOf(2)})`)).toBeGreaterThan(page.indexOf("\n## Answers\n"));

    const folder = join(home, "coursed");
    makeRepository(folder, state.commits.slice(1, 3).map(({ message, on, files }) => ({ message, on, files: { ...files } })));
    const local = desk();
    await local.run("course", folder);
    const told = changeOf(JSON.parse(local.made("coursed/course.json")) as CodebaseCourse)!;
    expect([told.title, told.files.filter(({ touched }) => touched)]).toEqual([change.title, change.files.filter(({ touched }) => touched)]);
    expect(local.made("coursed/course.md")).toContain(`\`git show ${told.to.slice(0, 7)}\``);
  });

  test("does without one where there is none to ask about, and says why when it could not look", async () => {
    // Its only commits are the first and a very large one.
    const { folder } = shelf("quiet");
    const { run, made, data } = desk();
    await run("course", folder);
    expect(made("quiet/course.md")).toContain("Find a small change that really happened here. `git log --oneline` lists what changed");
    // Without git there is no past to look into, and the page does not send anybody there.
    const bare = join(home, "bare");
    write(bare, NOTES_NEXT);
    await run("course", bare);
    expect(changeOf(await data<CodebaseCourse>("course", bare))).toBeNull();
    expect(made("bare/course.md")).not.toContain("really happened");
    const hub = madeGitHub("acme/jotter", { ...jotter(), left: 3 });
    const said = await desk({ fetch: hub.fetch }).run("course", "acme/jotter");
    expect(said.replace(/\s+/g, " ")).toContain("is used up for now. Try again in a while, or put a GitHub token in GITHUB_TOKEN. It needs no rights at all for public repositories. So the last unit asks you to look for a change yourself.");
  });

  test("is the same each time, and another one with another seed", async () => {
    const { folder } = shelf("seeded");
    const { data, folders } = desk();
    const [first, again, other] = [await data<CodebaseCourse>("course", folder), await data<CodebaseCourse>("course", folder), await data<CodebaseCourse>("course", folder, "--seed=rain")];
    expect(again).toEqual(first);
    expect(other.units.map(({ checkpoint }) => checkpoint)).not.toEqual(first.units.map(({ checkpoint }) => checkpoint));
    expect(folders()).toEqual([]);
  });
});

describe("a search", () => {
  test("shows places, best first, and no more than asked for", async () => {
    const { folder } = shelf("searched");
    const { run, data } = desk();
    const said = await run("search", folder, "splitWords");
    expect(said).toStartWith("src/search/words.ts:");
    expect(said.split("\n").filter((line) => /^\S+:\d+/.test(line)).length).toBeLessThanOrEqual(10);
    expect(await data<SearchResult[]>("search", folder, "note", "--limit=3")).toHaveLength(3);
    expect(await run("search", folder, "every", "word", "of", "a", "note")).toContain("src/search/word-index.ts:");
    expect(await run("search", folder, "zebra")).toBe("Nothing in searched matches zebra.");
  });
});

describe("a change", () => {
  interface Told { title: string; walkthrough: ChangeWalkthrough; questions: QuestionBank }

  test("on a forge can be meant in every way people write it", async () => {
    const state = jotter();
    state.commits.push({ message: "Shorten the limit", on: "2026-12-02T10:00:00Z", files: { ...NOTES_NEXT, "src/types.ts": NOTES_NEXT["src/types.ts"]!.replace("2000", "500") } });
    const hub = madeGitHub("acme/jotter", { ...state, refs: { "v1.0": 0, listing: 1 }, pulls: { 12: { title: "List every note", body: "People asked for it.", from: 0, to: 1 } } });
    const { data, run, made } = desk({ fetch: hub.fetch });
    const between = async (...args: string[]) => { const { title, walkthrough: { from, to } } = await data<Told>("diff", ...args); return [title, ...[from, to].map((id): number => [0, 1, 2].find((at) => hub.idOf(at) === id) ?? -1)]; };
    const pull = ["Pull request #12: List every note", 0, 1];
    for (const words of [["acme/jotter", "#12"], ["acme/jotter", "12"], ["https://github.com/acme/jotter/pull/12"]]) expect(await between(...words)).toEqual(pull);
    const commit = [`Commit ${hub.idOf(1).slice(0, 7)}: List every note`, 0, 1];
    for (const words of [["acme/jotter", hub.idOf(1)], ["acme/jotter", hub.idOf(1).slice(0, 8)], [`https://github.com/acme/jotter/commit/${hub.idOf(1)}`], ["acme/jotter", "listing"]]) expect(await between(...words)).toEqual(commit);
    expect(await between("acme/jotter", "v1.0", "main")).toEqual(["What changed from v1.0 to main", 0, 2]);
    // The older side is read for what differs, and no more.
    hub.since();
    const fresh = desk({ fetch: hub.fetch });
    const said = await fresh.run("diff", "acme/jotter", "listing", "main");
    expect(hub.since().files.filter((path) => path === "src/cli.ts")).toHaveLength(1);
    expect(said).toStartWith("What changed from listing to main\n");
    expect(said).toContain("src/types.ts, line");
    expect(await run("diff", "acme/jotter", "12")).toContain("With the code before and after, and ");
    const page = made("acme-jotter/changes.md");
    expect(page).toStartWith("# Pull request #12: List every note\n");
    expect(page.indexOf("## Answers")).toBeGreaterThan(page.indexOf("# Check yourself"));
    expect(page).toContain(`/blob/${hub.idOf(0)}/src/search/words.ts#L`);
    expect(page).toContain(`/blob/${hub.idOf(1)}/src/search/words.ts#L`);
  });

  test("on a forge is read once, and its older side made from it", async () => {
    const hub = madeGitHub("acme/jotter", { ...jotter(), pulls: { 12: { title: "List every note", from: 0, to: 1 } } });
    const [quick, whole] = [desk({ fetch: hub.fetch }), desk({ fetch: hub.fetch })];
    const told = await quick.data<Told>("diff", "acme/jotter", "12");
    const asked = hub.since();
    expect(asked.files.sort()).toEqual([...new Set(asked.files)].sort());
    expect(asked.files.filter((path) => !Object.hasOwn(NOTES_NEXT, path))).toEqual([]);
    // The same two commits, each read by itself.
    const read = await whole.data<Told>("diff", "acme/jotter", hub.idOf(0), hub.idOf(1));
    expect(told.walkthrough).toEqual(read.walkthrough);
    expect(told.questions).toEqual(read.questions);
  });

  test("in a folder is what is not committed yet, one commit, or all between two", async () => {
    const { folder, ids } = shelf("changed");
    const { data, run, fault } = desk();
    expect(await run("diff", folder)).toBe("What is not committed yet: nothing that Keating reads is different.");
    write(folder, { "src/types.ts": NOTES_NEXT["src/types.ts"]!.replace("2000", "500") });
    const now = await data<Told>("diff", folder);
    expect(now.walkthrough.steps).toHaveLength(1);
    expect(now.walkthrough.steps[0]!.excerpts).toEqual({ before: expect.stringContaining("2000") as never, after: expect.stringContaining("500") as never });
    expect((await data<Told>("diff", folder, ids[1]!.slice(0, 8))).title).toBe(`Commit ${ids[1]!.slice(0, 7)}: List every note`);
    expect((await data<Told>("diff", folder, ids[0]!, "main")).walkthrough).toMatchObject({ from: ids[0]!, to: ids[1]! });
    // The first commit has nothing before it.
    const first = await data<Told>("diff", folder, ids[0]!);
    expect(first.title).toBe(`Commit ${ids[0]!.slice(0, 7)}: Keep notes`);
    expect(first.walkthrough.steps.length).toBeGreaterThan(0);
    expect(await fault("diff", folder, "nowhere")).toBe("This repository has no branch, tag or commit called nowhere.");
    git(folder, ["checkout", "-q", "--", "."]);
  }, 30_000);
});

describe("what is written", () => {
  test("goes where `--out` says, and nowhere with `--json`", async () => {
    const { folder } = shelf("written");
    const { cwd, run, data, folders } = desk();
    await run("tour", folder, "--out=notes/jotter");
    expect(readdirSync(join(cwd, "notes", "jotter"))).toEqual(["tour.md"]);
    for (const command of ["index", "tour", "quiz", "course", "diff"]) expect(Object.keys(await data<object>(command, folder)).length).toBeGreaterThan(1);
    expect(folders()).toEqual([]);
  });

  test("of what was read, the eight newest are kept, out of git's sight, and a damaged one is read again", async () => {
    const { cwd, run, clock } = desk();
    const cache = join(cwd, ".keating", "cache", "codebases");
    for (let at = 0; at < 10; at += 1) {
      const folder = join(home, `small-${at}`);
      write(folder, { "a.ts": `export const a = ${at};\n` });
      await run("index", folder);
      clock.now += 1000;
      await Bun.sleep(5);
    }
    expect(readdirSync(cache)).toHaveLength(8);
    expect(readFileSync(join(cwd, ".keating", "cache", ".gitignore"), "utf8")).toBe("*\n");
    for (const name of readdirSync(cache)) writeFileSync(join(cache, name), "{ not json");
    expect(await run("index", join(home, "small-9"))).toContain("1 file with 1 line");
  });

  test("from a stranger's repository, nothing reaches the terminal or the page as more than text", async () => {
    // A run of backticks begins no code that one backtick could end, whatever it looks like.
    const evil = "Evil \u001b[31mred\u001b[0m\u202Etxt <img src=x onerror=alert(1)> [click](javascript:alert(1)) *bold* ```<img src=x onerror=alert(2)>` ```[click](javascript:alert(2))`";
    const files = { "README.md": `# Evil\n\n${evil}\n`, "a.ts": `import { b } from "./b.js";\n/** ${evil} */\nexport function run() { return b("\`\`\`\u001b]0;title\u0007"); }\nrun();\n`, "b.ts": `/** ${evil} */\nexport const b = (text: string) => text;\n`, "c`<img src=x onerror=alert(3)>`.ts": `/** ${evil} */\nexport function c(text: string) {\n  const parts = text.split("");\n  return parts.join("-");\n}\n` };
    const hub = madeGitHub("acme/evil", { commits: [{ message: `Start ${evil}`, on: "2026-11-01T10:00:00Z", files: { "b.ts": files["b.ts"] } }, { message: `Go on ${evil}`, on: "2026-11-02T10:00:00Z", files }] });
    const { run, made, folders } = desk({ fetch: hub.fetch });
    const said = [await run("index", "acme/evil"), await run("tour", "acme/evil"), await run("quiz", "acme/evil"), await run("search", "acme/evil", "evil"), await run("diff", "acme/evil", hub.idOf(1))].join("\n");
    expect(said).toContain("Evil");
    const pages = ["tour.md", "quiz.md", "changes.md"].map((name) => made(`acme-evil/${name}`));
    expect(pages.join("\n")).toContain("c&#96;&#60;img src&#61;x");
    for (const text of [said, ...pages]) expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    for (const page of pages) {
      const words = outsideCode(page);
      expect(words).not.toMatch(/(?<!\\)<|(?<!\\)\*bold/);
      // Every link that works is one of Keating's own.
      expect([...words.matchAll(/(?<!\\)\]\(([^)]*)/g)].every(([, url]) => url!.startsWith("https://github.com/acme/evil/"))).toBe(true);
    }
    for (const page of [pages[0]!, pages[2]!]) expect(page).toMatch(/\n````\w+\n/);
    expect(pages[1]).toContain("\n\n1 question about commit");
    expect(folders()).toEqual(["acme-evil"]);
  });

  test("text from a repository is no more than text on a page, wherever it stands", () => {
    expect(prose("Calls `run` and ```<b>`, or ``x``")).toBe("Calls `run` and \\`\\`\\`\\<b>\\`, or \\`\\`x\\`\\`");
    // What spans two paragraphs is no code either.
    expect(prose("`a\n\n<img src=x>`")).toBe("`a <img src=x>`");
    for (const [text, safe] of [["# Title", "\\# Title"], ["- one", "\\- one"], ["12. May", "12\\. May"], ["> said", "\\> said"], ["~~~", "\\~\\~\\~"], ["snake_case and _this_", "snake_case and \\_this\\_"]] as const) expect(prose(text)).toBe(safe);
    expect([code("src/a.ts"), code("a`<b>`.ts")]).toEqual(["`src/a.ts`", "a&#96;&#60;b&#62;&#96;&#46;ts"]);
    expect(linked("[x](javascript:1)", "https://example.org/a)(b")).toBe("[&#91;x&#93;(javascript:1)](https://example.org/a%29%28b)");
  });

  test("a course about a stranger's repository is no way in either", async () => {
    const evil = "\u001b[31mred\u001b[0m\u202Etxt <img src=x onerror=alert(1)> [click](javascript:alert(1)) *bold* ```<img src=x onerror=alert(2)>` ``` # Heading";
    // The words of the comments, the readme and the commits are theirs.
    const files = Object.fromEntries(Object.entries(NOTES_NEXT).map(([path, text]) => [path, text.replace(/\/\*\* (?=\w)/g, `/** ${evil} `).replace(/^Jotter keeps/m, `${evil} Jotter keeps`)]));
    const hub = madeGitHub("acme/evil", { commits: [{ message: "Start", on: "2026-11-01T10:00:00Z", files }, { message: `Shorten the ${evil}`, on: "2026-11-02T10:00:00Z", files: { ...files, "src/types.ts": files["src/types.ts"]!.replace("2000", "500") } }] });
    const { run, made } = desk({ fetch: hub.fetch });
    const said = await run("course", "acme/evil");
    const page = made("acme-evil/course.md");
    expect(page).toContain("> “Shorten the \\[31mred");
    for (const text of [said, page]) expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    const words = outsideCode(page);
    expect(words).not.toMatch(/(?<!\\)<|(?<!\\)\*bold/);
    expect([...words.matchAll(/(?<!\\)\]\(([^)]*)/g)].every(([, url]) => url!.startsWith("https://github.com/acme/evil/"))).toBe(true);
  });
});

describe("what cannot be done", () => {
  test("says what to do instead", async () => {
    const { folder } = shelf("mistaken");
    const { run, fault } = desk();
    for (const args of [[], ["--help"], ["help"], ["quiz", "--help"]]) expect(await run(...args)).toStartWith("Usage: keating codebase <command> <repository>");
    const cases: Array<[string[], RegExp]> = [
      [["read", "."], /^codebase has no command read\. Run keating codebase --help\.$/],
      [["tour"], /^tour needs a repository, as in keating codebase tour sindresorhus\/ky\./],
      [["tour", folder, "more"], /^tour does not know what to do with more\./],
      [["tour", folder, "--count=3"], /^tour does not know what to do with --count=3\./],
      [["quiz", folder, "--count=0"], /^--count needs a number from 1 to 200\.$/],
      [["quiz", folder, "--count"], /^--count needs a value\./],
      [["quiz", folder, "--kind=poem"], /^There are no questions of the kind poem\. Choose from locate, structure, trace, read, bug-hunt\.$/],
      [["search", folder], /^search needs something to look for, as in keating codebase search \S+ retry\.$/],
      [["index", "./nowhere"], /^There is no folder \.\/nowhere\.$/],
      [["index", "not a repository"], /^not a repository is no folder here, and no address of a repository\. /],
      [["index", join(folder, "README.md")], /README\.md is a file\. Name the folder of its project, or ask keating codebase why /],
      [["index", folder, "--ref=nowhere"], /^This repository has no branch, tag or commit called nowhere\.$/],
      [["diff", folder, "a", "b", "c"], /^diff does not know what to do with c\./],
    ];
    for (const [args, message] of cases) expect(await fault(...args)).toMatch(message);
    const empty = join(home, "empty");
    mkdirSync(empty);
    expect(await fault("index", empty)).toBe(`There is nothing in ${empty} that Keating can read.`);
    write(join(home, "tiny"), { "a.txt": "one line\n" });
    expect(await fault("quiz", join(home, "tiny"))).toMatch(/^There is (?:nothing|too little code) in /);
    write(join(home, "settings-only"), { "a.json": "{}\n" });
    expect(await fault("tour", join(home, "settings-only"))).toBe(`There is nothing in ${join(home, "settings-only")} to stop at on a tour.`);
  });

  test("says when a repository is in a language that Keating cannot take apart", async () => {
    const folder = join(home, "game");
    write(folder, { "README.md": "# Game\n\nA game of falling blocks.\n", ...Object.fromEntries(Array.from({ length: 6 }, (_, at) => [`src/part${at}.lua`, `local M = {}\nfunction M.run(a)\n  return a + ${at}\nend\nreturn M\n`])) });
    const { run, fault } = desk();
    const index = await run("index", folder);
    expect(index).toContain("Keating cannot take Lua apart yet.");
    // Nothing is known of what depends on what.
    expect(index).not.toContain("What most of it depends on");
    expect((await run("tour", folder)).replace(/\s+/g, " ")).toContain("Keating cannot take Lua apart yet, so this tour shows only what stands around that code.");
    for (const command of ["quiz", "course"]) expect(await fault(command, folder)).toContain("Most of it is Lua, and that is not among the languages it can read yet.");
  });

  test("because the forge says no, is told with a way out", async () => {
    const resetAt = Date.parse("2026-12-29T10:30:00Z") / 1000;
    const time = new Date(resetAt * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const used = madeGitHub("acme/jotter", { ...jotter(), left: 1, resetAt });
    expect(await desk({ fetch: used.fetch }).fault("index", "acme/jotter")).toBe(`GitHub's request limit for visitors without a token is used up for now. Try again after ${time}, or put a GitHub token in GITHUB_TOKEN. It needs no rights at all for public repositories.`);
    expect(await desk({ fetch: used.fetch, token: "made-up" }).fault("index", "acme/jotter")).toBe(`GitHub's request limit for this token is used up for now. Try again after ${time}.`);
    expect(await desk({ fetch: used.fetch }).fault("index", "acme/other")).toBe("acme/other does not exist, or is private. If it is yours, name the folder you have it in, or put a token that may read it in GITHUB_TOKEN.");
    const huge = madeGitHub("acme/huge", { ...jotter(), isHuge: true });
    expect(await desk({ fetch: huge.fetch }).fault("index", "acme/huge")).toBe("acme/huge has more files than GitHub lists at once. Choose a folder in it, by its link:\n  https://github.com/acme/huge/tree/HEAD/docs\n  https://github.com/acme/huge/tree/HEAD/src\n  https://github.com/acme/huge/tree/HEAD/test");
    const hub = madeGitHub("acme/jotter", { ...jotter(), refs: { "v1.0": 0 } });
    expect(await desk({ fetch: hub.fetch }).fault("diff", "acme/jotter", "nowhere")).toBe("acme/jotter has nothing named nowhere.");
    expect(await desk({ fetch: hub.fetch }).fault("diff", "acme/jotter", "99")).toBe("acme/jotter has nothing named pull request 99.");
  });
});

describe("in the terminal", () => {
  const typed = async (...args: string[]) => {
    const run = Bun.spawn(["bun", join(import.meta.dir, "..", "src", "cli", "main.ts"), "codebase", ...args], { cwd: home, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
    const [said, complained, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
    return { said, complained, code };
  };

  test("the commands are there, and `why` with them", async () => {
    const { folder } = shelf("typed");
    const [found, wrong, reason] = await Promise.all([typed("search", folder, "splitWords", "--json"), typed("nonsense"), typed("why", join(folder, "src", "terminal", "list.ts"))]);
    expect(found).toMatchObject({ code: 0, complained: "" });
    expect((JSON.parse(found.said) as SearchResult[])[0]).toMatchObject({ path: "src/search/words.ts", symbol: "splitWords" });
    expect(wrong.code).toBe(1);
    expect(wrong.complained).toContain("codebase has no command nonsense.");
    expect(reason.said).toContain("List every note");
  }, 30_000);
});
