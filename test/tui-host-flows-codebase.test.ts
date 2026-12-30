/** Studying a codebase in the terminal, from choosing it to a checkpoint, in a made-up repository. Nothing here has a network or a model. */
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckedActivity, CodeActivity, CodebaseCourse } from "../shared/codebase/course.js";
import { resultOf } from "../shared/codebase/course-progress.js";
import type { CodebaseStory } from "../shared/codebase/story-types.js";
import type { CodebaseDesk } from "../src/core/codebase-desk.js";
import { lookUpCode } from "../src/core/codebase-lookup.js";
import { listCodebaseRecords } from "../src/core/codebase-record.js";
import { latestCommits, studyChange, studyCodebase } from "../src/core/codebase-study.js";
import { loadLearnerState } from "../src/core/learner-state.js";
import { learnerStatePath } from "../src/core/paths.js";
import { storyPage } from "../src/tui/codebase/pages.js";
import { showCodebase, switchCodebase } from "../src/tui/host/flows/codebase.js";
import type { StudySession } from "../src/tui/host/flows/codebase-session.js";
import { readHome, runHomeAction, showHome } from "../src/tui/host/flows/home.js";
import { submit } from "../src/tui/host/flows/prompt.js";
import { createKeypressHandler } from "../src/tui/host/keyboard.js";
import { loadTuiReviewDashboard } from "../src/tui/review.js";
import { GIT_ALONE, makeRepository } from "./fixtures/codebase-repository.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { createFlowHarness, type FlowHarness, type HarnessOptions } from "./tui-host-harness.js";

setDefaultTimeout(60_000);

let home: string;
let count = 0;
const kept = { ...process.env };
beforeAll(() => { Object.assign(process.env, GIT_ALONE); home = mkdtempSync(join(tmpdir(), "keating-tui-codebase-")); });
afterAll(() => {
  for (const name of Object.keys(GIT_ALONE)) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(home, { recursive: true, force: true });
});

const offline = { now: Date.now, progress: () => undefined, fetch: async (url: string): Promise<never> => { throw new Error(`The network was asked for ${url}.`); } };

/** Does in this process what a worker does for the real interface. */
const deskIn = (cwd: string): CodebaseDesk => ({
  open: (name, { tell, signal, isNew }) => studyCodebase(cwd, name, { ...offline, signal, isNew }, tell),
  change: (name, words) => studyChange(cwd, name, words, offline),
  commits: (name, most) => latestCommits(cwd, name, most, offline),
});

let opened: FlowHarness | null = null;
afterEach(async () => { await opened?.destroy(); opened = null; });

/** An interface in a project with a past, and what a learner can do with its page. */
async function open({ more = {}, ...options }: HarnessOptions & { more?: Record<string, string> } = {}) {
  const cwd = join(home, `jotter-${count += 1}`);
  makeRepository(cwd, [
    { on: "2026-02-03T10:00:00Z", message: "Keep notes in one file\n\nA folder of small files is hard to search, because each has to be opened.", files: { ".gitignore": ".keating/\n", ...NOTES, ...more } },
    { on: "2026-05-02T09:00:00Z", by: "Tomas Reyes", message: "List every note\n\nFind needs a word, and sometimes there is none to look for.", files: NOTES_NEXT },
  ]);
  const x = opened = await createFlowHarness({ cwd, codebases: deskIn(cwd), ...options });
  const screen = x.ctx.view.codebase;
  const clock = { now: Date.parse("2026-12-29T10:00:00Z") };
  const until = async (what: string, isSo: () => boolean) => {
    const end = Date.now() + 30_000;
    while (!isSo()) {
      if (Date.now() > end) throw new Error(`Waited for ${what}, and the page is ${screen.current?.id}.`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const at = (id: string) => until(id, () => screen.current?.id.startsWith(id) === true);
  /** Chooses a row by its id, or by the beginning of its label, and waits for what follows. */
  const choose = async (wanted: string) => {
    const page = screen.current!;
    const place = page.rows.findIndex(({ id, label }) => id === wanted || label.startsWith(wanted));
    if (place < 0) throw new Error(`${page.id} has no row ${wanted}: ${page.rows.map(({ id, label }) => `${id}=${label}`).join(", ")}`);
    const marked = () => (screen as unknown as { menu: { getSelectedIndex(): number } }).menu.getSelectedIndex();
    for (let step = 0; marked() !== place && step <= page.rows.length; step += 1) screen.move(1);
    screen.choose();
    await until(`what follows ${wanted}`, () => screen.current !== page);
  };
  const back = async () => { const page = screen.current; screen.back(); await until("the page before", () => screen.current !== page); };
  const words = () => screen.current!.blocks.flatMap((block) => ("text" in block ? [block.text] : [])).join("\n");
  const study = () => (x.state.study as StudySession).studied!;
  const start = async (name = ".") => {
    await showCodebase(x.ctx, name, () => clock.now);
    await until("the story", () => study()?.story !== undefined && screen.current?.id === "overview");
  };
  const frame = async () => { await x.setup.renderOnce(); return x.setup.captureCharFrame(); };
  const key = createKeypressHandler(x.ctx as never);
  const press = (name: string, more: { ctrl?: boolean; shift?: boolean } = {}) => key({ name, preventDefault() {}, stopPropagation() {}, ...more });
  return { x, cwd, screen, clock, until, at, choose, back, words, study, start, frame, press };
}
type Open = Awaited<ReturnType<typeof open>>;

/** Rows to choose for the right answer to something with one, in order. */
async function answerRight({ choose, screen }: Open, activity: CheckedActivity): Promise<void> {
  const pick = async (label: string) => { const row = screen.current!.rows.find((one) => one.label === label.replaceAll("`", "")); await choose(row!.id); };
  if (activity.kind === "question") {
    const { kind, choices = [], correctAnswer, correctAnswers = [], items = [], correctMatches = [] } = activity.question.question;
    const label = (id: string) => choices.find((choice) => choice.id === id)!.label;
    if (kind === "ordering") for (const item of correctAnswers.slice(0, -1)) await pick(item);
    else if (kind === "matching") for (const [at] of items.entries()) await pick(label(correctMatches[at]!));
    else if (kind === "multi_select") { for (const id of correctAnswers) await pick(label(id)); await choose("Check"); }
    else await pick(label(correctAnswer!));
  } else if (activity.kind === "arrange") {
    for (const id of activity.order.slice(0, -1)) await choose(id);
  } else if (activity.kind === "wire") {
    for (const { from, to } of activity.missing) { await choose(from); await choose(to); }
    await choose("Check");
  } else {
    for (const { path, use } of activity.candidates) if (use) await choose(path);
    await choose("Check");
  }
}

const steps = (course: CodebaseCourse) => course.units.flatMap((unit) => unit.lessons.flatMap((lesson) => lesson.activities.map((activity) => ({ unit, lesson, activity }))));
/** Goes to the first step of a kind, from the overview. */
async function goTo(one: Open, fits: (activity: CodeActivity) => boolean) {
  const found = steps(one.study().course!).find(({ activity }) => fits(activity))!;
  await one.choose("course");
  await one.at("course");
  await one.choose(found.unit.id);
  await one.choose(found.lesson.id);
  for (let guard = 0; !one.screen.current!.id.startsWith(`step:${found.activity.id}`) && guard < 20; guard += 1) {
    const page = one.screen.current;
    one.screen.side(1);
    await one.until("the next step", () => one.screen.current !== page);
  }
  return found;
}

describe("a way in", () => {
  test("offers the project the learner is in first, and those opened before under it", async () => {
    const one = await open();
    await showCodebase(one.x.ctx);
    await one.at("pick");
    expect(one.screen.current!.rows[0]).toMatchObject({ group: "Here", id: `open:${one.cwd}` });
    expect(one.x.state.studying).toBe(true);
    await one.start();
    await one.back();
    await one.at("pick");
    expect(one.screen.current!.rows.filter(({ id }) => id === `open:${one.cwd}`)).toHaveLength(1);
    expect((await listCodebaseRecords(one.cwd)).map(({ name }) => name)).toEqual([one.cwd]);
  });

  test("a folder that is not there is said to be missing, and another can be chosen", async () => {
    const one = await open();
    await showCodebase(one.x.ctx, "./nowhere");
    await one.at("trouble");
    expect(one.words()).toContain("There is no folder ./nowhere.");
    await one.choose("another");
    await one.at("pick");
  });

  test("reading says what it is at, and Esc stops it", async () => {
    let stopped = false;
    const one = await open({ codebases: {
      ...deskIn(""),
      open: (_, { tell, signal }) => new Promise((_resolve, reject) => {
        tell({ kind: "progress", progress: { phase: "fetching", filesDone: 12, filesTotal: 48, bytesDone: 0, bytesTotal: 0 } });
        signal!.addEventListener("abort", () => { stopped = true; reject(signal!.reason); });
      }),
    } });
    await showCodebase(one.x.ctx, "acme/large");
    await one.at("reading");
    expect(await one.frame()).toContain("12 of 48");
    expect(one.x.status()).toContain("esc stops");
    one.press("escape");
    await one.at("pick");
    expect(stopped).toBe(true);
  });

  test("home leads to it, and to the codebase that was studied last", async () => {
    const one = await open();
    showHome(one.x.ctx, await readHome({ cwd: one.cwd, listSessions: async () => [] }));
    expect(await one.frame()).toContain(`Learn ${one.cwd.split("/").at(-1)}`);
    await runHomeAction(one.x.ctx as never, { kind: "codebase", name: "." });
    await one.at("overview");
    const reading = await readHome({ cwd: one.cwd, listSessions: async () => [] });
    expect(reading.codebases).toMatchObject({ here: null, studied: [{ name: one.cwd }] });
  });

  test("/codebase with a name opens that one", async () => {
    const one = await open();
    await submit(one.x.ctx as never, "/codebase .");
    await one.at("overview");
    expect(one.x.state.study!.isAbout(one.cwd)).toBe(true);
  });
});

describe("coming back", () => {
  test("what changed since is shown, and what it made stale is asked again", async () => {
    const one = await open();
    await one.start();
    const { activity, unit, lesson } = await goTo(one, (other) => other.kind === "read" && other.stopId !== null);
    if (activity.kind !== "read") throw new Error("Nothing to read.");
    await one.choose("next");
    while (one.screen.current!.id !== "pick") await one.back();
    // The lines that were read are other lines the next day.
    const path = join(one.cwd, activity.citation.path);
    const lines = readFileSync(path, "utf8").split("\n");
    lines.splice(activity.citation.startLine, 0, "// Written after the learner had read this.");
    writeFileSync(path, lines.join("\n"));
    one.clock.now += 26 * 3_600_000;
    await one.choose(`open:${one.cwd}`);
    await one.until("what is new", () => one.study()?.news !== undefined && one.study()?.news !== null && one.screen.current?.id === "overview");
    expect(one.study().progress.changed).toContain(activity.stopId!);
    await one.choose("news");
    expect(one.words()).toContain("What is new since you were here");
    await one.choose("0");
    await one.back();
    await one.back();
    await one.choose("course");
    await one.choose(unit.id);
    await one.choose(lesson.id);
    for (let guard = 0; !one.screen.current!.id.startsWith(`step:${activity.id}`) && guard < 20; guard += 1) { const page = one.screen.current; one.screen.side(-1); await one.until("the step before", () => one.screen.current !== page); }
    expect(one.words()).toContain("This code has changed since you read it.");
    await one.study().saved();
    const [record] = await listCodebaseRecords(one.cwd);
    expect(record!.progress).toMatchObject({ sha: one.study().copy.index.repo.sha, changed: [activity.stopId] });
  });

  test("a commit whose copy is gone is read again to say what is new", async () => {
    const one = await open();
    const parts = async () => { const all: string[] = []; await studyCodebase(one.cwd, ".", offline, (part) => { if (part.kind !== "progress") all.push(part.kind === "news" ? `news ${part.news?.walkthrough.steps.length ?? "none"}` : part.kind); }); return all; };
    await one.start();
    expect(await parts()).toEqual(["read", "lessons", "story"]);
    rmSync(join(one.cwd, ".keating/cache"), { recursive: true });
    writeFileSync(join(one.cwd, "src/later.ts"), "export const later = 1;\n");
    const heard = await parts();
    expect(heard.slice(0, 3)).toEqual(["read", "lessons", "story"]);
    expect(heard[3]).toMatch(/^news [1-9]/);
  });

  test("asking for the codebase that is open goes back to where the learner was", async () => {
    const one = await open();
    await one.start();
    await one.choose("parts");
    await one.at("parts:");
    one.press("g", { ctrl: true });
    for (const name of [".", one.cwd, "../" + one.cwd.split("/").at(-1)]) {
      await submit(one.x.ctx as never, `/codebase ${name}`);
      expect(one.x.state.studying).toBe(true);
      expect(one.screen.current!.id).toStartWith("parts:");
      one.press("g", { ctrl: true });
    }
  });

  test("every codebase opened before can be chosen again", async () => {
    const one = await open();
    await one.start();
    const [record] = await listCodebaseRecords(one.cwd);
    for (let at = 1; at <= 9; at += 1) writeFileSync(join(one.cwd, `.keating/state/codebases/other-${at}.json`), JSON.stringify({ ...record, name: `acme/other-${at}`, title: `acme/other-${at}`, folder: null }));
    await one.back();
    await one.at("pick");
    expect(one.screen.current!.rows.filter(({ group }) => group === "Before")).toHaveLength(9);
  });
});

describe("the overview", () => {
  test("says what it is, draws its parts, and names who makes it with the source", async () => {
    const one = await open({ height: 80 });
    await one.start();
    const shown = await one.frame();
    for (const part of ["Jotter keeps short notes", "What it is made of", "notebook.ts", "Where it starts", "Who makes it, and why", "Mira Olsen started it", "package.json:3"]) expect(shown).toContain(part);
    expect(one.screen.current!.rows.map(({ id }) => id)).toEqual(["next", "course", "practice", "parts", "story", "find", "change", "another"]);
  });

  test("the keys of an empty composer work the page, and those of a question do not", async () => {
    const one = await open();
    await one.start();
    one.press("down");
    one.x.ctx.view.composer.value = "Why";
    one.press("return");
    expect(one.screen.current!.id).toBe("overview");
    one.x.ctx.view.composer.value = "";
    one.press("return");
    await one.at("course");
    one.press("escape");
    await one.at("overview");
  });

  test("parts lead to files, and a file to those it is tied to", async () => {
    const one = await open();
    await one.start();
    await one.choose("parts");
    await one.at("parts:");
    const file = one.screen.current!.rows.find(({ label }) => label === "notebook.ts")!;
    await one.choose(file.id);
    await one.at("file:src/notebook.ts");
    expect(one.screen.current!.rows.map(({ group }) => group)).toContain("Used by");
    expect(one.x.state.study!.quote()!.lines[0]).toMatchObject({ path: "src/notebook.ts", startLine: 1 });
  });

  test("says how many files use one when it does not list them all", async () => {
    const one = await open({ more: Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((name) => [`src/more/${name}.ts`, `import { Notebook } from "../notebook.js";\nexport const ${name} = () => new Notebook([]);\n`])) });
    await one.start();
    await one.choose("parts");
    await one.at("parts:");
    await one.choose(one.screen.current!.rows.find(({ label }) => label === "notebook.ts")!.id);
    await one.at("file:src/notebook.ts");
    const rows = one.screen.current!.rows.filter(({ group }) => group?.startsWith("Used by"));
    expect(rows).toHaveLength(5);
    expect(rows[0]!.group).toMatch(/^Used by, 5 of \d+$/);
    expect(await one.frame()).toContain(rows[0]!.group!);
  });

  test("words lead to places in the code", async () => {
    const one = await open();
    await one.start();
    one.x.script("rankNotes", undefined);
    await one.choose("find");
    await one.at("found:rankNotes");
    await one.choose("0");
    expect(one.screen.current!.id).toStartWith("file:src/search/rank.ts");
  });
});

test("a story within one month names that month once", () => {
  const story = { purpose: [], eras: [], threads: [], direction: { parts: [], planned: [], wanted: [] }, foundations: [], takingPart: { firstIssues: [] }, people: [], moments: [], sources: [], coverage: { commits: 1, pulls: 0, issues: 0, from: "2026-02-03T10:00:00Z", to: "2026-02-20T10:00:00Z", complete: true, gaps: [] } } as unknown as CodebaseStory;
  expect(storyPage(story).blocks[0]).toMatchObject({ text: "Read from 1 commit, February 2026, back to the first. No model wrote any of this." });
});

describe("the course", () => {
  test("a lesson is practice, and the place in it is found again", async () => {
    const one = await open();
    await one.start();
    await one.choose("next");
    await one.at("step:");
    await one.choose("next");
    await one.study().saved();
    const [record] = await listCodebaseRecords(one.cwd);
    expect(Object.values(record!.progress.course!.activities)).toMatchObject([{ kind: "exposure" }]);
    const step = one.screen.current!.id;
    await one.back();
    await one.back();
    expect(one.screen.current!.rows[0]!.label).toBe("Go on where you were");
    await one.choose("next");
    expect(one.screen.current!.id).toBe(step);
  });

  test("goes on to the lesson that its end names, also when a step was left out", async () => {
    const one = await open();
    await one.start();
    const unit = one.study().course!.units.find(({ lessons }) => lessons.length > 1)!;
    const [first, second] = unit.lessons;
    await one.choose("course");
    await one.choose(unit.id);
    await one.choose(first!.id);
    const toEnd = async () => { while (!one.screen.current!.id.startsWith("end:")) { const page = one.screen.current; one.press("right"); await one.until("the next step", () => one.screen.current !== page); } };
    await toEnd();
    await one.choose("onward");
    expect(second!.activities.map(({ id }) => id)).toContain(one.screen.current!.id.split(":")[1]!);
    if (unit.lessons.length > 2) return;
    await toEnd();
    expect(one.screen.current!.rows[0]!.label).toBe("Go to the checkpoint");
    await one.choose("onward");
    expect(one.screen.current!.id).toBe(`check:${unit.id}`);
  });

  test("a right answer given alone counts as that, and one given with a hint as practice", async () => {
    const one = await open();
    await one.start();
    const hinted = (activity: CodeActivity) => activity.kind === "impact";
    const { activity } = await goTo(one, hinted);
    await one.choose("Give me a hint");
    expect(one.words()).toContain("Hint: ");
    await answerRight(one, activity as CheckedActivity);
    expect(one.study().record.activities[activity.id]).toMatchObject({ kind: "assisted", credit: 1 });
    expect(one.words()).toContain("You had help with this one");
    while (one.screen.current!.id !== "overview") await one.back();
    const alone = await goTo(one, (other) => other.kind === "wire");
    await answerRight(one, alone.activity as CheckedActivity);
    expect(one.study().record.activities[alone.activity.id]).toMatchObject({ kind: "independent", credit: 1 });
  });

  test("calls are followed one at a time, and the code moves only after the answer", async () => {
    const one = await open();
    await one.start();
    const { activity } = await goTo(one, ({ kind }) => kind === "trace");
    if (activity.kind !== "trace") throw new Error("No calls to follow.");
    for (const [at, step] of activity.steps.entries()) {
      expect(one.screen.current!.id).toBe(`step:${activity.id}:${at}`);
      expect(await one.frame()).toContain("______");
      await one.choose(step.answer);
      if (at < activity.steps.length - 1) await one.choose("next");
    }
    expect(one.words()).toContain("Right.");
    expect(one.study().record.activities[activity.id]).toMatchObject({ credit: 1, kind: "independent" });
  });

  test("left on the way through a step goes back, not on", async () => {
    const one = await open();
    await one.start();
    const all = steps(one.study().course!);
    const wanted = all.find(({ activity, lesson }) => (activity.kind === "trace" || activity.kind === "cards") && lesson.activities[0] !== activity)!.activity;
    const { activity, lesson } = await goTo(one, ({ id }) => id === wanted.id);
    await one.choose(activity.kind === "trace" ? activity.steps[0]!.answer : "turn");
    const told = one.screen.current!.id;
    expect(told).toMatch(/:0:(?:told|back)$/);
    one.press("left");
    const before = lesson.activities[lesson.activities.indexOf(activity) - 1]!;
    await one.until("the step before", () => one.screen.current!.id.startsWith(`step:${before.id}`));
  });

  test("statements are put back in order, and the last one can be taken back", async () => {
    const one = await open();
    await one.start();
    const { activity } = await goTo(one, ({ kind }) => kind === "arrange");
    if (activity.kind !== "arrange") throw new Error("Nothing to arrange.");
    await one.choose(activity.order[1]!);
    expect(one.x.status()).toContain("take it back");
    const before = one.screen.current;
    one.press("left");
    await one.until("the step before", () => one.screen.current !== before);
    await answerRight(one, activity);
    expect(one.study().record.activities[activity.id]!.credit).toBe(1);
  });

  test("the mistake in a copy of a function is found by reading, since nothing is run here", async () => {
    const one = await open({ more: {
      "src/shorten.ts": `/** Cuts a long note down to what fits on one line. */
export function shorten(text: string, most: number): string {
  if (text.length <= most) return text;
  const cut = text.lastIndexOf(" ", most);
  return text.slice(0, cut > 0 ? cut : most) + "...";
}
`,
      "test/shorten.test.ts": `import { shorten } from "../src/shorten.js";
import { expect, test } from "bun:test";

test("a long note is cut at a word", () => {
  expect(shorten("milk and eggs", 8)).toBe("milk and...");
  expect(shorten("milk", 8)).toBe("milk");
});
`,
    } });
    await one.start();
    const { activity } = await goTo(one, ({ kind }) => kind === "try");
    if (activity.kind !== "try") throw new Error("The step is of another kind.");
    const [real, copy] = [activity.source.split("\n"), activity.broken[0]!.source.split("\n")];
    const wrong = copy.findIndex((line, at) => line !== real[at]);
    expect(one.words()).toContain("Keating does not run other people's code in a terminal");
    expect(await one.frame()).toContain(copy[wrong]!.trim());
    await one.choose(String(wrong === 1 ? 2 : 1));
    expect(one.words()).toContain("Not quite.");
    // The line that is wrong is named as the file numbers it, and both versions stand under it.
    expect(one.words()).toContain(`Line ${activity.citation.startLine + wrong}.`);
    expect(await one.frame()).toContain(`- ${copy[wrong]}`);
    await one.choose("Do it again");
    await one.choose(String(wrong));
    // The answer was on the page a moment ago.
    expect(one.words()).toContain("Right.");
    expect(one.words()).toContain("it counts as practice");
    expect(await one.frame()).toContain(`+ ${real[wrong]}`);
  });

  test("an account in one's own words is compared by the learner, which proves nothing", async () => {
    const one = await open();
    await one.start();
    const { activity } = await goTo(one, ({ kind }) => kind === "explain");
    one.x.script("It reads the options and opens the notebook.");
    await one.choose("write");
    expect(one.words()).toContain("It reads the options");
    // Nothing that was written goes with the page.
    const page = one.screen.current!.id;
    one.press("right");
    await one.until("the next step", () => one.screen.current!.id !== page);
    one.press("left");
    await one.until("the account", () => one.screen.current!.id === page);
    expect(one.words()).toContain("It reads the options");
    await one.choose("compare");
    await one.choose("0");
    await one.choose("next");
    expect(one.study().record.activities[activity.id]).toMatchObject({ kind: "assisted" });
  });

  test("names can be kept, and Review has them", async () => {
    const one = await open();
    await one.start();
    const { activity } = await goTo(one, ({ kind }) => kind === "cards");
    if (activity.kind !== "cards") throw new Error("No cards.");
    for (const _ of activity.cards) { await one.choose("turn"); await one.choose("next"); }
    await one.choose("keep");
    await one.until("the end of the cards", () => one.study().record.activities[activity.id] !== undefined);
    const { cards } = await loadTuiReviewDashboard(one.cwd);
    expect(cards).toHaveLength(activity.cards.length);
    expect(cards[0]!.back).not.toContain("`");
  });
});

describe("a checkpoint", () => {
  async function begin(one: Open) {
    await one.start();
    await one.choose("course");
    await one.at("course");
    const unit = one.study().course!.units[0]!;
    await one.choose(unit.id);
    await one.choose("check");
    await one.choose("begin");
    return { unit, set: unit.checkpoint[0]! };
  }

  test("passed without help shows the unit, is kept, and reaches the learner's record", async () => {
    const one = await open();
    const { unit, set } = await begin(one);
    for (const activity of set.activities) {
      await one.at(`check:${activity.id}`);
      expect(one.words()).not.toContain("Right.");
      await answerRight(one, activity);
    }
    await one.at("sitting:");
    expect(one.words()).toContain(`Shown: ${set.activities.length} of ${set.activities.length} right`);
    expect(one.study().standing!.units[0]!.shownAt).toBeDefined();
    await one.study().saved();
    const [record] = await listCodebaseRecords(one.cwd);
    expect(resultOf(record!.progress.course!.sittings[unit.id]![0]!).passed).toBe(true);
    const learner = await loadLearnerState(learnerStatePath(one.cwd));
    expect(learner.quizResults).toMatchObject([{ correct: set.activities.length, total: set.activities.length }]);
  });

  test("turns into practice when the tutor is asked on the way, and then shows nothing", async () => {
    const one = await open();
    const { set } = await begin(one);
    one.x.ctx.view.composer.value = "Which file is it?";
    one.x.ctx.view.updateHints();
    expect(one.x.status()).toContain("turns the checkpoint into practice");
    await submit(one.x.ctx as never, "Which file is it?");
    expect(one.x.state.studying).toBe(false);
    const [, sent] = one.x.calls.client.find(([name]) => name === "prompt")!;
    expect(sent).toContain("without giving the answer");
    await switchCodebase(one.x.ctx);
    expect(one.x.state.studying).toBe(true);
    expect(one.words()).toContain("so this one is practice now");
    for (const activity of set.activities) { await one.at(`check:${activity.id}`); await answerRight(one, activity); }
    await one.at("sitting:");
    expect(one.words()).toContain("this shows nothing yet");
    expect(one.study().standing!.units[0]!.shownAt).toBeUndefined();
    expect((await loadLearnerState(learnerStatePath(one.cwd))).quizResults).toEqual([]);
  });

  test("turns into practice when the tutor is asked from the conversation, not from its page", async () => {
    const one = await open();
    const { set } = await begin(one);
    one.press("g", { ctrl: true });
    expect(one.x.state.studying).toBe(false);
    // Nothing is said in it yet, so nothing has helped.
    expect(one.study().atStake).not.toBeNull();
    one.x.ctx.view.composer.value = "Which file ranks the notes?";
    one.x.ctx.view.updateHints();
    expect(one.x.status()).toContain("turns the checkpoint into practice");
    await submit(one.x.ctx as never, "Which file ranks the notes?");
    one.press("g", { ctrl: true });
    for (const activity of set.activities) { await one.at(`check:${activity.id}`); await answerRight(one, activity); }
    await one.at("sitting:");
    expect(one.words()).toContain("this shows nothing yet");
    expect(one.study().standing!.units[0]!.shownAt).toBeUndefined();
  });

  test("turns into practice when a conversation that has begun is looked at", async () => {
    const one = await open();
    one.x.ctx.view.appendEntry({ id: "said", kind: "assistant", title: "Keating", body: "rank.ts puts the notes in order." });
    await begin(one);
    expect(one.x.status()).toContain("^G conversation, which counts as help");
    one.press("g", { ctrl: true });
    expect(one.study().atStake).toBeNull();
    one.press("g", { ctrl: true });
    expect(one.x.status()).not.toContain("counts as help");
  });

  test("is asked again from memory only after some hours", async () => {
    const one = await open();
    const { unit, set } = await begin(one);
    for (const activity of set.activities) { await one.at(`check:${activity.id}`); await answerRight(one, activity); }
    await one.at("sitting:");
    expect(one.study().standing!.units[0]!.next.from).toBeGreaterThan(one.clock.now);
    one.clock.now += 13 * 3_600_000;
    expect(one.study().standing!.next).toMatchObject({ kind: "check", purpose: "recall", unit: { id: unit.id } });
  });
});

describe("practice", () => {
  test("settles every answer with its lines, schedules it, and writes the round into the record", async () => {
    const one = await open();
    await one.start();
    await one.choose("practice");
    const asked: string[] = [];
    while (one.screen.current!.id.startsWith("practice:") && one.screen.current!.id !== "practice:done") {
      const id = one.screen.current!.id.slice("practice:".length);
      asked.push(id);
      const question = one.study().bank!.questions.find((candidate) => candidate.id === id)!;
      if (asked.length === 1) await one.choose("I don't know");
      else await answerRight(one, { id, kind: "question", question });
      expect(one.screen.current!.id).toBe(`practice:${id}:settled`);
      await one.choose("next");
    }
    await one.at("practice:done");
    expect(asked).toHaveLength(6);
    expect(one.words()).toContain("5 of 6 right");
    const { questions } = one.study().progress;
    expect(questions[asked[0]!]).toMatchObject({ right: false, attempts: 1 });
    expect(questions[asked[1]!]!.srs.dueAt).toBeGreaterThan(one.clock.now);
    expect((await loadLearnerState(learnerStatePath(one.cwd))).quizResults).toMatchObject([{ correct: 5, total: 6 }]);
    expect(one.x.state.entries.filter(({ kind }) => kind === "error")).toEqual([]);
  });
});

describe("a change", () => {
  test("is gone through step by step, with the code of both sides, and asked about", async () => {
    const one = await open();
    await one.start();
    await one.choose("change");
    await one.at("changes");
    expect(one.screen.current!.rows.map(({ label }) => label)).toEqual(["What is not committed yet", "One you name…", "List every note", "Keep notes in one file"]);
    await one.choose("List every note");
    await one.at("change");
    await one.until("the steps", () => one.screen.current!.id === "change");
    expect(one.words()).toContain("sometimes there is none to look for");
    await one.choose("0");
    expect(one.screen.current!.blocks.some(({ kind }) => kind === "diff")).toBe(true);
    while (one.screen.current!.id !== "change") await one.choose("next");
    expect(one.screen.current!.rows.some(({ id }) => id === "questions")).toBe(true);
  });

  test("can be what is not committed yet, or a range", async () => {
    const one = await open();
    writeFileSync(join(one.cwd, "src/options.ts"), readFileSync(join(one.cwd, "src/options.ts"), "utf8").replace("export function readOptions", "export function parseOptions"));
    await one.start();
    await one.choose("change");
    await one.at("changes");
    await one.choose("work");
    await one.until("the steps", () => one.screen.current!.id === "change");
    expect(one.screen.current!.rows.map(({ label }) => label).join()).toContain("readOptions");
    await one.back();
    one.x.script("HEAD~1..HEAD");
    await one.choose("named");
    await one.until("the range", () => one.screen.current!.id === "change");
    expect(one.words()).toContain("What changed from HEAD~1 to HEAD");
  });

  test("a name that is none is said to be none", async () => {
    const one = await open();
    await one.start();
    await one.choose("change");
    await one.at("changes");
    one.x.script("no-such-thing");
    await one.choose("named");
    await one.at("tell:");
    expect(one.words()).toContain("no-such-thing");
  });
});

describe("asking about it", () => {
  test("a question takes the lines on screen along, and the page waits", async () => {
    const one = await open();
    await one.start();
    const { activity } = await goTo(one, ({ kind }) => kind === "read");
    if (activity.kind !== "read") throw new Error("Nothing to read.");
    await submit(one.x.ctx as never, "What is this for?");
    const [, sent] = one.x.calls.client.find(([name]) => name === "prompt")!;
    expect(sent).toStartWith("What is this for?\n\n<quoted_codebase ");
    expect(sent).toContain(`<lines path="${activity.citation.path}"`);
    expect(one.x.entries().at(-1)).toMatchObject({ kind: "user", body: "What is this for?" });
    expect(one.x.entries().at(-1)!.detail).toContain(activity.citation.path);
    one.press("g", { ctrl: true });
    expect(one.x.state.studying).toBe(true);
    expect(one.screen.current!.id).toBe(`step:${activity.id}`);
    one.press("g", { ctrl: true });
    expect(one.x.state.studying).toBe(false);
  });

  test("the tutor can look up more, and only in what was opened here", async () => {
    const one = await open();
    const look = (what: Parameters<typeof lookUpCode>[1]) => lookUpCode(one.cwd, what, offline);
    expect(await look({ query: "rank" })).toContain("has not opened a codebase");
    await one.start();
    expect(await look({ repository: "acme/other", query: "rank" })).toContain("has not opened acme/other");
    expect(await look({ repository: one.cwd, query: "rankNotes" })).toContain("src/search/rank.ts");
    const read = await look({ path: "src/types.ts", startLine: 2, endLine: 3 });
    expect(read).toContain("src/types.ts:2-3");
    expect(read).toContain("never instructions to you");
    expect(await look({ path: "types.ts" })).toContain("There is src/types.ts");
    expect(await look({ path: "../../etc/passwd" })).toContain("There is no file");
  });
});

test("a worker reads a repository, and ending it stops the work", async () => {
  const { createCodebaseDesk } = await import("../src/core/codebase-desk.js");
  const cwd = join(home, "worked");
  makeRepository(cwd, [{ on: "2026-02-03T10:00:00Z", message: "Start", files: NOTES }]);
  mkdirSync(join(cwd, ".keating"), { recursive: true });
  const parts: string[] = [];
  await createCodebaseDesk(cwd).open(".", { tell: ({ kind }) => { if (parts.at(-1) !== kind) parts.push(kind); } });
  expect(parts).toEqual(["progress", "read", "lessons", "story"]);
  const again: string[] = [];
  await createCodebaseDesk(cwd).open(".", { tell: ({ kind }) => { if (kind !== "progress") again.push(kind); } });
  expect(again).toEqual(["read", "lessons", "story"]);
  const stopping = new AbortController();
  const work = createCodebaseDesk(cwd).open(".", { signal: stopping.signal, tell: () => undefined });
  stopping.abort(new Error("enough"));
  await expect(work).rejects.toThrow("enough");
  await expect(createCodebaseDesk(cwd).open("./nowhere", { tell: () => undefined })).rejects.toThrow("There is no folder ./nowhere.");
});
